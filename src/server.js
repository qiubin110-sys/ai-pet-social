import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { JsonStore } from './store/json-store.js';
import { JsonUserStore } from './store/user-store.js';
import { createProvider } from './llm/provider.js';
import { searchDirectory, extractHostRoom, parseStateRecord } from './core/room-directory.js';
import { newId } from './core/ids.js';
import { listPublicVisits, publicVisit, stateWithVisits, writeVisitReceipts } from './core/visit-receipts.js';
import {
  countUnreadKnockNotifications,
  isValidDeviceToken,
  listPublicKnockNotifications,
  normalizeDevicePlatform,
  notifyHostKnock,
  publicKnockNotification,
} from './core/knock-notifications.js';
import {
  buildDailyCandidates,
  buildHomeDaily,
  buildVisitedDaily,
  chooseDailyRoom,
  shanghaiDay,
  shouldPauseAutoVisit,
} from './core/daily.js';
import { APP_VERSION } from './core/app-version.js';
import {
  VOICE_BODY_LIMIT,
  normalizeVoiceAudio,
  transcribeVoiceAudio,
  voiceInputAvailable,
} from './core/voice-stt.js';
import {
  FEEDBACK_DAILY_LIMIT,
  FEEDBACK_LIST_LIMIT,
  buildFeedbackRecord,
  extractFeedbackContext,
  publicFeedback,
} from './core/feedback.js';
import {
  hashPassword,
  verifyPassword,
  verifyPasswordDummy,
  validateUsername,
  validatePassword,
  normalizeUsername,
  randomHex,
  hashToken,
  parseCookies,
  safeEqualString,
} from './core/auth.js';
import { httpError, publicErrorMessage, statusForError } from './core/errors.js';
import { getOrderProvider, publicOrderProviderView } from './core/order-provider.js';
import { needsMemoryCompaction } from './core/memory.js';
import { LIMITS, countChars, requireText } from './core/moderation.js';
import {
  classifyRegistrationInvite,
  ensureInviteForUser,
  inviteCodeProblem,
  inviteMaxUses,
  publicInviteInfo,
  resolvePublicBaseUrl,
} from './core/invite.js';
import {
  createMemoryRateLimitStore,
  createRateLimiter,
  enforceRateLimits,
  hashIdentifier,
  resolveRateLimits,
} from './core/rate-limit.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.join(__dirname, 'web');
const COOKIE_NAME = 'pet_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

export function createServer({
  dataDir = path.join(__dirname, '..', 'data'),
  port = process.env.PORT || 8787,
  provider,
  env = process.env,
  turnDelayMs = 700,
  maxTurns = 6,
  inviteCode = env.INVITE_CODE || '',
  now = () => Date.now(),
} = {}) {
  const userStore = new JsonUserStore({ dataDir });
  const dailyInFlight = new Map();
  const userLocks = new Map();
  const nowMs = () => (typeof now === 'function' ? now() : Date.now());
  const sharedProvider = provider || createProvider(env);
  const apps = new Map();
  const appUnsubs = new Map();
  const sseClients = new Map(); // userId -> Set<{ res, tokenHash }>
  const rateLimitStore = createMemoryRateLimitStore();
  const rateLimiter = createRateLimiter({
    limits: resolveRateLimits(env),
    consume: (key, limit, windowMs) => rateLimitStore.consumeRateLimit(key, limit, windowMs),
  });

  async function clientIp(req) {
    const direct = req.headers['cf-connecting-ip'];
    if (direct) return String(direct).trim();
    const xff = String(req.headers['x-forwarded-for'] || '');
    const first = xff.split(',')[0].trim();
    if (first) return first;
    return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
  }

  async function limit(req, pairs) {
    let ipHash = null;
    const resolved = [];
    for (const [scope, bucket] of pairs) {
      if (bucket === 'ip') {
        if (!ipHash) ipHash = await hashIdentifier(await clientIp(req));
        resolved.push([scope, ipHash]);
      } else {
        resolved.push([scope, bucket]);
      }
    }
    await enforceRateLimits(rateLimiter, resolved);
  }

  function broadcastToUser(userId, event) {
    const clients = sseClients.get(userId);
    if (!clients) return;
    const payload = `event: app-event\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of [...clients]) {
      try {
        client.res.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  }

  function closeSseForToken(tokenHash) {
    for (const [userId, clients] of sseClients) {
      for (const client of [...clients]) {
        if (client.tokenHash === tokenHash) {
          try {
            client.res.end();
          } catch {
            // ignore
          }
          clients.delete(client);
        }
      }
      if (!clients.size) sseClients.delete(userId);
    }
  }

  async function getUserApp(userId) {
    if (apps.has(userId)) return apps.get(userId);
    const app = createApp({
      dataDir,
      store: new JsonStore(userStore.stateFileFor(userId)),
      provider: sharedProvider,
      env,
      turnDelayMs,
      maxTurns,
      now,
    });
    const unsubscribe = app.journal.subscribe((event) => broadcastToUser(userId, event));
    appUnsubs.set(userId, unsubscribe);
    apps.set(userId, app);
    return app;
  }

  /** 本地 Node 的用户级串行锁：同一用户的设置写入按请求顺序依次执行 */
  function withUserLock(userId, task) {
    const prev = userLocks.get(userId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const queued = prev.then(() => gate);
    userLocks.set(userId, queued);
    return prev.then(task).finally(() => {
      release();
      if (userLocks.get(userId) === queued) userLocks.delete(userId);
    });
  }

  function scheduleMemoryCompaction(userId) {
    void withUserLock(userId, async () => {
      const current = await getUserApp(userId);
      const owner = current.agents.get(current.ownerAgentId);
      if (!owner || !needsMemoryCompaction(owner)) return;
      const outcome = await current.compactMemory();
      if (outcome && outcome.compacted) current.flush();
    }).catch((err) => {
      console.error('memory compaction failed:', err && err.message ? err.message : err);
    });
  }

  /** 宠物每日动态：按 Asia/Shanghai 自然日每人最多 1 次，失败静默降级为「今天在家」 */
  async function runDailyVisit(userId) {
    const app = await getUserApp(userId);
    const snap = app.snapshot();
    if (!snap.onboarded) return { skipped: 'not_onboarded', daily: null };
    const today = shanghaiDay(nowMs());
    const meta = app.getInternalMeta();
    if (meta.daily && meta.daily.day === today) {
      if (meta.lastOpenedDay !== today) {
        app.setLastOpenedDay(today);
        app.flush();
      }
      return { daily: meta.daily, skipped: 'done' };
    }
    const prevOpened = meta.lastOpenedDay || shanghaiDay(meta.onboardedAt || nowMs());
    const paused = shouldPauseAutoVisit({ lastOpenedDay: prevOpened, today });
    app.setLastOpenedDay(today);
    if (meta.settings.autoVisit === false) {
      app.flush();
      return { skipped: 'disabled', daily: null };
    }
    if (paused) {
      const d = buildHomeDaily({ day: today, now: nowMs(), reason: 'paused' });
      app.setDaily(d);
      app.flush();
      return { daily: d, skipped: 'paused' };
    }
    const ownRoom = snap.rooms.find((r) => r.isPrimary) || snap.rooms[0] || null;
    let choose = null;
    let host = null;
    try {
      const records = await userStore.listOtherStates(userId, 80);
      const candidates = buildDailyCandidates(records, { excludeUserId: userId });
      const rows = await userStore.listVisits(userId, 30);
      const visits = rows.map((r) => publicVisit(r, userId)).filter((v) => v && v.role === 'visitor');
      choose = chooseDailyRoom({
        ownTags: (ownRoom && ownRoom.tags) || [],
        candidates,
        visits,
        now: nowMs(),
      });
      if (choose) {
        const record = records.find((r) => (r.userId || r.user_id) === choose.userId);
        const hostState = record && record.state && typeof record.state === 'object' ? record.state : parseStateRecord(record);
        host = extractHostRoom(hostState);
        if (!host) choose = null;
      }
    } catch {
      choose = null;
    }
    if (!choose) {
      const d = buildHomeDaily({ day: today, now: nowMs(), reason: 'empty' });
      app.setDaily(d);
      app.flush();
      return { daily: d, skipped: 'home' };
    }
    const startSeq = app.journal.seq;
    try {
      app.upsertRemoteRoom({ hostUserId: choose.userId, hostAgent: host.hostAgent, hostRoom: host.hostRoom });
      const visitId = newId('v');
      await notifyHostKnock(userStore, {
        visitId,
        hostUserId: choose.userId,
        visitorUserId: userId,
        visitorAgent: app.agents.get(app.ownerAgentId),
        roomId: choose.roomId,
        roomName: host.hostRoom.name || choose.roomName,
        createdAt: new Date(nowMs()).toISOString(),
      });
      const result = await app.visit(choose.roomId, app.ownerAgentId);
      let dailyTimer = null;
      const outcome = await Promise.race([
        Promise.resolve(result.done).then(() => 'done'),
        new Promise((resolve) => { dailyTimer = setTimeout(() => resolve('timeout'), 90000); }),
      ]).finally(() => { if (dailyTimer) clearTimeout(dailyTimer); });
      if (outcome !== 'done') throw new Error('daily visit timeout');
      const summary = app.engine.latestSummary(choose.roomId, { sinceSeq: startSeq });
      if (!summary) throw new Error('no summary');
      const daily = buildVisitedDaily({
        day: today,
        roomId: choose.roomId,
        roomName: host.hostRoom.name || result.roomName || choose.roomName,
        hostName: choose.hostName,
        hostAvatar: choose.hostAvatar,
        summary: summary.summary,
        notes: summary.notes || [],
        happenedAt: summary.endedAt || new Date(nowMs()).toISOString(),
      });
      app.setDaily(daily);
      app.auditAction('room.visit', {
        summary: `自己去「${daily.roomName}」串门`,
        target: choose.roomId,
        status: 'success',
      });
      try {
        await writeVisitReceipts(userStore, {
          visitId,
          hostUserId: choose.userId,
          visitorUserId: userId,
          hostAgent: host.hostAgent,
          visitorAgent: app.agents.get(app.ownerAgentId),
          roomId: choose.roomId,
          roomName: daily.roomName,
          summary: summary.summary,
          notes: summary.notes || [],
          createdAt: summary.endedAt || new Date(nowMs()).toISOString(),
        });
      } catch {
        // 回执失败不影响今日动态
      }
      app.flush();
      return { daily };
    } catch {
      const session = app.engine.sessions.get(choose.roomId);
      if (session) session.cancelled = true;
      const d = buildHomeDaily({ day: today, now: nowMs(), reason: 'failed' });
      app.setDaily(d);
      app.flush();
      return { daily: d, skipped: 'failed' };
    }
  }

  function isHttps(req) {
    return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
  }

  function setSessionCookie(req, res, token) {
    if (res.writableEnded) return;
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (isHttps(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(req, res) {
    const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (isHttps(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  async function currentAuth(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    if (!token) return null;
    const tokenHash = await hashToken(token);
    const session = await userStore.findSession(tokenHash);
    if (!session) return null;
    const user = await userStore.findUserById(session.userId);
    if (!user) return null;
    return { user, token, tokenHash };
  }

  async function startSession(req, res, user) {
    const token = randomHex(32);
    const tokenHash = await hashToken(token);
    await userStore.createSession({
      userId: user.id,
      tokenHash,
      expiresAt: Date.now() + SESSION_TTL_MS,
    });
    setSessionCookie(req, res, token);
    return token;
  }

  const heartbeat = setInterval(() => {
    for (const clients of sseClients.values()) {
      for (const client of [...clients]) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          clients.delete(client);
        }
      }
    }
  }, 15000);
  heartbeat.unref?.();

  const server = http.createServer(async (req, res) => {
    let url;
    let pathname;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return json(res, 400, { error: '路径格式错误' });
    }

    try {
      // ---------- 公开接口 ----------
      if (pathname === '/api/health' && req.method === 'GET') {
        return json(res, 200, {
          ok: true,
          mode: sharedProvider.name,
          label: sharedProvider.label,
          multiUser: true,
          runtime: 'node',
          inviteRequired: Boolean(String(inviteCode || '').trim()),
          orderProvider: publicOrderProviderView(getOrderProvider(env)),
        });
      }

      if (pathname === '/api/app/version' && req.method === 'GET') {
        return json(res, 200, {
          ok: true,
          versionCode: APP_VERSION.versionCode,
          versionName: APP_VERSION.versionName,
          notes: APP_VERSION.notes,
          releasedAt: APP_VERSION.releasedAt,
          apkUrl: APP_VERSION.apkPath,
          apkSha256: APP_VERSION.apkSha256 || '',
        });
      }

      if (pathname === '/api/auth/me' && req.method === 'GET') {
        const auth = await currentAuth(req);
        if (!auth) return json(res, 401, { ok: false, authenticated: false, error: '请先登录' });
        return json(res, 200, {
          ok: true,
          authenticated: true,
          user: { id: auth.user.id, username: auth.user.username },
        });
      }

      if (pathname === '/api/auth/register' && req.method === 'POST') {
        await limit(req, [['registerIp', 'ip']]);
        const body = await readJson(req, 16 * 1024);
        const username = validateUsername(body.username);
        const password = validatePassword(body.password);
        const expectedInvite = String(inviteCode || '').trim();
        const providedInvite = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
        const inviteChoice = classifyRegistrationInvite({ provided: providedInvite, master: expectedInvite });
        if (inviteChoice.kind === 'missing' || inviteChoice.kind === 'invalid') {
          return json(res, 403, { error: '邀请码不正确' });
        }
        let personalInvite = null;
        if (inviteChoice.kind === 'personal') {
          const row = await userStore.findInviteCodeByCode(inviteChoice.code);
          if (inviteCodeProblem(row, nowMs())) {
            return json(res, 403, { error: '邀请码不正确' });
          }
          personalInvite = row;
        }
        if (await userStore.findUserByUsername(username)) {
          const err = new Error('这个用户名已经被注册了');
          err.code = 'USERNAME_TAKEN';
          throw err;
        }
        const passwordHash = await hashPassword(password);
        let user;
        if (personalInvite) {
          user = await withUserLock('invite:' + inviteChoice.code, async () => {
            const row = await userStore.findInviteCodeByCode(inviteChoice.code);
            if (inviteCodeProblem(row, nowMs())) throw httpError(403, '邀请码不正确');
            if (await userStore.findUserByUsername(username)) {
              const err = new Error('这个用户名已经被注册了');
              err.code = 'USERNAME_TAKEN';
              throw err;
            }
            return userStore.createUser({
              username,
              passwordHash,
              invite: { code: row.code, inviterUserId: row.ownerUserId },
            });
          });
        } else {
          user = await userStore.createUser({ username, passwordHash });
        }
        await userStore.claimLegacyState(user.id);
        await startSession(req, res, user);
        const app = await getUserApp(user.id);
        const state = await stateWithVisits(app.snapshot(), userStore, user.id);
        return json(res, 200, {
          ok: true,
          user: { id: user.id, username: user.username },
          state,
        });
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        await limit(req, [['loginIp', 'ip']]);
        const body = await readJson(req, 16 * 1024);
        if (typeof body.username !== 'string' || typeof body.password !== 'string') {
          return json(res, 401, { error: '用户名或密码不正确' });
        }
        const username = normalizeUsername(body.username);
        await limit(req, [['loginAccount', username || 'unknown']]);
        const password = body.password;
        const user = await userStore.findUserByUsername(username);
        const valid = user ? await verifyPassword(password, user.passwordHash) : await verifyPasswordDummy(password);
        if (!valid) {
          return json(res, 401, { error: '用户名或密码不正确' });
        }
        await userStore.touchLogin(user.id);
        await startSession(req, res, user);
        const app = await getUserApp(user.id);
        const state = await stateWithVisits(app.snapshot(), userStore, user.id);
        return json(res, 200, {
          ok: true,
          user: { id: user.id, username: user.username },
          state,
        });
      }

      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        const auth = await currentAuth(req);
        if (auth) {
          await userStore.deleteSession(auth.tokenHash);
          closeSseForToken(auth.tokenHash);
        }
        clearSessionCookie(req, res);
        return json(res, 200, { ok: true });
      }

      // 原生 App 后台轮询敲门提醒（设备 token 绑定，不走登录 Cookie）
      if (pathname === '/api/knock-watch' && req.method === 'POST') {
        const body = await readJson(req, 16 * 1024);
        const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
        if (!isValidDeviceToken(rawToken)) return json(res, 401, { error: '设备未绑定' });
        const tokenHash = await hashToken(rawToken);
        const device = await userStore.findNotificationDevice(tokenHash);
        if (!device) return json(res, 401, { error: '设备未绑定' });
        await userStore.touchNotificationDevice(tokenHash).catch(() => {});
        const rows = await userStore.listUnreadKnockNotifications(device.userId, 10).catch(() => []);
        const items = (Array.isArray(rows) ? rows : []).map(publicKnockNotification).filter(Boolean);
        const unread = await countUnreadKnockNotifications(userStore, device.userId);
        return json(res, 200, { ok: true, unread, items });
      }

      // ---------- 以下 API 均需登录 ----------
      if (pathname.startsWith('/api/')) {
        const auth = await currentAuth(req);
        if (!auth) return json(res, 401, { error: '请先登录' });
        const app = await getUserApp(auth.user.id);

        if (pathname === '/api/stream' && req.method === 'GET') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          res.write(`retry: 2000\n\n`);
          res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, user: auth.user.username })}\n\n`);
          if (!sseClients.has(auth.user.id)) sseClients.set(auth.user.id, new Set());
          const client = { res, tokenHash: auth.tokenHash };
          sseClients.get(auth.user.id).add(client);
          req.on('close', () => {
            const set = sseClients.get(auth.user.id);
            if (!set) return;
            set.delete(client);
            if (!set.size) sseClients.delete(auth.user.id);
          });
          return;
        }

        if (pathname === '/api/notifications' && req.method === 'GET') {
          const limit = Math.max(1, Math.min(30, Number(url.searchParams.get('limit') || 20) || 20));
          const items = await listPublicKnockNotifications(userStore, auth.user.id, limit);
          const unread = await countUnreadKnockNotifications(userStore, auth.user.id);
          return json(res, 200, { ok: true, unread, items });
        }

        if (pathname === '/api/notifications/read' && req.method === 'POST') {
          const body = await readJson(req, 16 * 1024);
          const ids = Array.isArray(body.ids) ? body.ids : null;
          const unread = await userStore.markKnockNotificationsRead(auth.user.id, ids);
          return json(res, 200, { ok: true, unread });
        }

        if (pathname === '/api/notifications/device' && req.method === 'POST') {
          const body = await readJson(req, 16 * 1024);
          const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
          if (!isValidDeviceToken(rawToken)) return json(res, 400, { error: '设备标识不正确' });
          const tokenHash = await hashToken(rawToken);
          await userStore.upsertNotificationDevice({
            tokenHash,
            userId: auth.user.id,
            platform: normalizeDevicePlatform(body.platform),
          });
          return json(res, 200, { ok: true });
        }

        if (pathname === '/api/notifications/device/revoke' && req.method === 'POST') {
          const body = await readJson(req, 16 * 1024);
          const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
          if (isValidDeviceToken(rawToken)) {
            await userStore.revokeNotificationDevice(await hashToken(rawToken), auth.user.id);
          }
          return json(res, 200, { ok: true });
        }

        if (pathname === '/api/invite/me' && req.method === 'GET') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const row = await ensureInviteForUser({
            userStore,
            userId: auth.user.id,
            maxUses: inviteMaxUses(env),
            now: nowMs(),
          });
          const baseUrl = resolvePublicBaseUrl(env, url.origin);
          return json(res, 200, { ok: true, invite: publicInviteInfo(row, { baseUrl, now: nowMs() }) });
        }

        if (pathname === '/api/state' && req.method === 'GET') {
          const state = await stateWithVisits(app.snapshot(), userStore, auth.user.id);
          return json(res, 200, state);
        }

        if (pathname === '/api/settings/preferences' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = app.updateSettings(body);
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/settings/room' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const state = await withUserLock(auth.user.id, async () => {
            const userApp = await getUserApp(auth.user.id);
            const snapshot = userApp.updateRoomSettings(body);
            userApp.flush();
            return stateWithVisits(snapshot, userStore, auth.user.id);
          });
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/pet/daily' && req.method === 'POST') {
          let p = dailyInFlight.get(auth.user.id);
          if (!p) {
            p = runDailyVisit(auth.user.id).finally(() => dailyInFlight.delete(auth.user.id));
            dailyInFlight.set(auth.user.id, p);
          }
          const result = await p;
          return json(res, 200, { ok: true, ...result });
        }

        const readVisitMatch = pathname.match(/^\/api\/visits\/([^/]+)\/read$/);
        if (readVisitMatch && req.method === 'POST') {
          const visitId = readVisitMatch[1];
          if (!visitId || visitId.length > 120) return json(res, 404, { error: '回执不存在' });
          const row = await userStore.markVisitRead(visitId, auth.user.id);
          if (!row) return json(res, 404, { error: '回执不存在' });
          return json(res, 200, { ok: true, visit: publicVisit(row, auth.user.id) });
        }

        if (pathname === '/api/onboarding' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = app.completeOnboarding(body);
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/settings/pet' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = app.updatePetProfile(body);
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/settings/owner-memory' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = app.updateOwnerMemory(body);
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/companion' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = await withUserLock(auth.user.id, async () => app.updateCompanion(body));
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/companion/check' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const outcome = await withUserLock(auth.user.id, async () => app.checkProactive());
          app.flush();
          const state = await stateWithVisits(outcome.snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, events: outcome.events, state });
        }

        if (pathname === '/api/spaces' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = await withUserLock(auth.user.id, async () => app.spaceAction(body));
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/settings/persona' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = await withUserLock(auth.user.id, async () => app.updatePersona(body));
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/trust/request' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const outcome = await withUserLock(auth.user.id, () => app.decideTrust(body.id, body.decision));
          app.flush();
          const state = await stateWithVisits(outcome.snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, request: outcome.request, executed: outcome.executed, state });
        }

        if (pathname === '/api/trust/revoke' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const outcome = await withUserLock(auth.user.id, async () => app.revokeTrust(body.id));
          app.flush();
          const state = await stateWithVisits(outcome.snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/trust/revoke-all' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const outcome = await withUserLock(auth.user.id, async () => app.revokeAllTrust());
          app.flush();
          const state = await stateWithVisits(outcome.snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, revoked: outcome.count, state });
        }

        if (pathname === '/api/order/intent' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const outcome = await withUserLock(auth.user.id, async () => {
            const userApp = await getUserApp(auth.user.id);
            const result = await userApp.orderIntent(body);
            userApp.flush();
            return result;
          });
          const { snapshot, ...payload } = outcome;
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ...payload, state });
        }

        if (pathname === '/api/order/confirm' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const outcome = await withUserLock(auth.user.id, async () => {
            const userApp = await getUserApp(auth.user.id);
            const result = userApp.orderConfirm(body);
            userApp.flush();
            return result;
          });
          const { snapshot, ...payload } = outcome;
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, ...payload, state });
        }

        if (pathname === '/api/order/handoff' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const outcome = await withUserLock(auth.user.id, async () => {
            const userApp = await getUserApp(auth.user.id);
            const result = await userApp.orderHandoff(body);
            userApp.flush();
            return result;
          });
          const { snapshot, ...payload } = outcome;
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ...payload, state });
        }

        if (pathname === '/api/connectors' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const snapshot = await withUserLock(auth.user.id, async () => app.connectorAction(body));
          app.flush();
          const state = await stateWithVisits(snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, state });
        }

        if (pathname === '/api/connectors/export' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const outcome = await withUserLock(auth.user.id, async () => app.exportConnector(body.kind, { confirm: body.confirm === true }));
          app.flush();
          const state = await stateWithVisits(outcome.snapshot, userStore, auth.user.id);
          return json(res, 200, { ok: true, filename: outcome.filename, mime: outcome.mime, content: outcome.content, state });
        }

        if (pathname === '/api/feedback' && req.method === 'GET') {
          const rows = await userStore.listFeedback(auth.user.id, FEEDBACK_LIST_LIMIT);
          const items = rows.map(publicFeedback).filter(Boolean);
          return json(res, 200, { ok: true, feedback: items, items });
        }

        if (pathname === '/api/feedback' && req.method === 'POST') {
          const body = await readJson(req, 16 * 1024);
          const ua = String(req.headers['user-agent'] || '');
          const fallbackPlatform = /android/i.test(ua) ? 'android' : /iphone|ipad|ios/i.test(ua) ? 'ios' : 'web';
          const context = extractFeedbackContext(body, {
            page: 'unknown',
            appVersion: APP_VERSION.versionName,
            platform: fallbackPlatform,
            userAgent: ua,
          });
          const record = buildFeedbackRecord({
            userId: auth.user.id,
            content: body.content,
            type: body.type,
            context,
            nowMs: nowMs(),
          });
          const saved = await withUserLock(auth.user.id, async () => {
            const used = await userStore.countFeedbackForDay(auth.user.id, record.day);
            if (used >= FEEDBACK_DAILY_LIMIT) {
              throw httpError(429, `今天的反馈次数已达上限（最多 ${FEEDBACK_DAILY_LIMIT} 条），明天再来吧`);
            }
            await userStore.insertFeedback(record);
            return record;
          });
          return json(res, 200, { ok: true, feedback: publicFeedback(saved) });
        }

        const deleteFeedbackMatch = pathname.match(/^\/api\/feedback\/([^/]+)$/);
        if (deleteFeedbackMatch && req.method === 'DELETE') {
          const feedbackId = deleteFeedbackMatch[1];
          if (!feedbackId || feedbackId.length > 80) return json(res, 404, { error: '反馈不存在' });
          const row = await withUserLock(auth.user.id, () => userStore.deleteFeedback(feedbackId, auth.user.id));
          if (!row) return json(res, 404, { error: '反馈不存在' });
          return json(res, 200, { ok: true, deleted: true, id: feedbackId });
        }

        if (pathname === '/api/stt' && req.method === 'POST') {
          await limit(req, [['sttUser', auth.user.id], ['sttIp', 'ip']]);
          if (!voiceInputAvailable({ AI: env.AI })) {
            return json(res, 503, { error: '语音输入暂不可用，请稍后再试' });
          }
          const body = await readJson(req, VOICE_BODY_LIMIT);
          const audio = normalizeVoiceAudio(body.audio);
          try {
            const result = await transcribeVoiceAudio(env.AI, audio);
            return json(res, 200, { ok: true, text: result.text, model: result.model });
          } catch (err) {
            console.warn('voice stt failed:', err && err.message ? err.message : err);
            return json(res, 502, { error: '语音识别失败，请再试一遍' });
          }
        }

        if (pathname === '/api/chat' && req.method === 'POST') {
          await limit(req, [['chatUser', auth.user.id], ['chatIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const cleanText = requireText(body.text, {
            field: '消息',
            maxChars: LIMITS.CHAT_MAX_CHARS,
            moderation: true,
          });
          const ua = String(req.headers['user-agent'] || '');
          const fallbackPlatform = /android/i.test(ua) ? 'android' : /iphone|ipad|ios/i.test(ua) ? 'ios' : 'web';
          const feedbackContext = extractFeedbackContext(body, {
            page: 'unknown',
            appVersion: APP_VERSION.versionName,
            platform: fallbackPlatform,
            userAgent: ua,
          });
          const result = await app.chat(cleanText, {
            clientContext: feedbackContext,
            onFeedback: async (draft) => {
              try {
                const record = buildFeedbackRecord({
                  userId: auth.user.id,
                  content: draft.content,
                  type: draft.type,
                  context: feedbackContext,
                  nowMs: nowMs(),
                });
                return await withUserLock(auth.user.id, async () => {
                  const used = await userStore.countFeedbackForDay(auth.user.id, record.day);
                  if (used >= FEEDBACK_DAILY_LIMIT) {
                    console.warn('feedback auto-save skipped: daily limit reached');
                    return { ok: false, reason: 'daily_limit' };
                  }
                  await userStore.insertFeedback(record);
                  return { ok: true, id: record.id };
                });
              } catch (err) {
                // 自动记录失败只记日志，不影响宠物正常回复，也不要说已反馈
                console.error('feedback auto-save failed:', err && err.message ? err.message : err);
                return { ok: false, reason: 'error' };
              }
            },
          });
          scheduleMemoryCompaction(auth.user.id);
          return json(res, 200, { ok: true, ...result });
        }

        if (pathname === '/api/proposals' && req.method === 'GET') {
          return json(res, 200, { ok: true, proposals: app.skills.proposals });
        }

        const decisionMatch = pathname.match(/^\/api\/proposals\/([^/]+)\/decision$/);
        if (decisionMatch && req.method === 'POST') {
          if (decisionMatch[1].length > 80) return json(res, 404, { error: '申请不存在' });
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const body = await readJson(req, 16 * 1024);
          const proposal = app.decideProposal(decisionMatch[1], Boolean(body.approve));
          if (!proposal) return json(res, 404, { error: '申请不存在' });
          return json(res, 200, { ok: true, proposal });
        }

        const skillActionMatch = pathname.match(/^\/api\/skills\/([^/]+)\/(learn|revoke)$/);
        if (skillActionMatch && req.method === 'POST') {
          let skillId = '';
          try {
            skillId = decodeURIComponent(skillActionMatch[1]);
          } catch (err) {
            return json(res, 400, { error: '技能不存在' });
          }
          if (!skillId || skillId.length > 80) return json(res, 404, { error: '技能不存在' });
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          const action = skillActionMatch[2];
          const result = await withUserLock(auth.user.id, async () => {
            const userApp = await getUserApp(auth.user.id);
            const out = action === 'learn' ? userApp.learnSkill(skillId) : userApp.revokeSkill(skillId);
            if (!out) return null;
            userApp.flush();
            return out;
          });
          if (!result) return json(res, 404, { error: '技能不存在' });
          return json(res, 200, { ok: true, ...result });
        }

        if (pathname === '/api/rooms/search' && req.method === 'GET') {
          await limit(req, [['searchUser', auth.user.id], ['searchIp', 'ip']]);
          const q = url.searchParams.get('q') || '';
          if (countChars(q) > LIMITS.SEARCH_QUERY_MAX_CHARS) {
            return json(res, 400, { error: '搜索词太长了' });
          }
          const records = await userStore.listOtherStates(auth.user.id, 80);
          const results = searchDirectory(records, q, { excludeUserId: auth.user.id });
          return json(res, 200, { ok: true, results });
        }

        const visitMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/visit$/);
        if (visitMatch && req.method === 'POST') {
          const roomId = visitMatch[1];
          if (typeof roomId !== 'string' || roomId.length > LIMITS.ROOM_ID_MAX_CHARS) {
            return json(res, 404, { error: '房间不存在' });
          }
          if (!String(roomId).startsWith('ext:')) {
            return json(res, 400, { error: '请从串门搜索里选择别人公开的房间' });
          }
          const parsed = String(roomId).match(/^ext:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{1,80})$/);
          if (!parsed || parsed[1] === auth.user.id) {
            return json(res, 404, { error: '房间不存在' });
          }
          // 前置校验（已配置、房主存在、房间可访问、房间不在聊天中）都通过后才扣限流次数，
          // 404/409/400 等失败请求不消耗串门次数
          if (!app.snapshot().onboarded) return json(res, 400, { error: '请先完成宠物配置' });
          const hostUser = await userStore.findUserById(parsed[1]);
          if (!hostUser) return json(res, 404, { error: '房间不存在' });
          // 直接串门也强制读取房主最新落盘状态校验 visibility（不能只靠搜索页隐藏或访客缓存）
          const hostApp = await getUserApp(parsed[1]);
          const latestHostState = userStore.loadUserState(parsed[1]) || hostApp.serialize();
          const host = extractHostRoom(latestHostState, { allowClosed: true });
          if (!host) return json(res, 404, { error: '对方的房间暂时不接待访客' });
          if (roomId !== `ext:${parsed[1]}:${host.hostRoom.id}`) {
            return json(res, 404, { error: '房间不存在' });
          }
          if (host.hostRoom.admission === 'closed') {
            return json(res, 403, { error: '房主暂不接待访客' });
          }
          if (app.engine.isChatting(roomId)) {
            return json(res, 409, { error: '房间正在聊天中，等它们聊完再来吧' });
          }
          await limit(req, [['visitUser', auth.user.id], ['visitIp', 'ip']]);
          app.upsertRemoteRoom({ hostUserId: parsed[1], hostAgent: host.hostAgent, hostRoom: host.hostRoom });
          const visitId = newId('v');
          await notifyHostKnock(userStore, {
            visitId,
            hostUserId: parsed[1],
            visitorUserId: auth.user.id,
            visitorAgent: app.agents.get(app.ownerAgentId),
            roomId,
            roomName: host.hostRoom.name || '',
            createdAt: new Date(nowMs()).toISOString(),
          });
          const startSeq = app.journal.seq;
          const result = await app.visit(roomId, app.ownerAgentId);
          app.auditAction('room.visit', {
            summary: `去「${host.hostRoom.name || '朋友的房间'}」串门`,
            target: roomId,
            status: 'success',
          });
          app.flush();
          // 串门请求立即返回，前端通过事件旁观直播；串门结束时异步写回执（失败不影响主流程）
          Promise.resolve(result.done)
            .then(async () => {
              try {
                const summary = app.engine.latestSummary(roomId, { sinceSeq: startSeq });
                if (!summary) return;
                await writeVisitReceipts(userStore, {
                  visitId,
                  hostUserId: parsed[1],
                  visitorUserId: auth.user.id,
                  hostAgent: host.hostAgent,
                  visitorAgent: app.agents.get(app.ownerAgentId),
                  roomId,
                  roomName: host.hostRoom.name || result.roomName,
                  summary: summary.summary,
                  notes: summary.notes || [],
                  createdAt: summary.endedAt || new Date(nowMs()).toISOString(),
                });
              } catch {
                // 回执写入失败不影响串门主流程
              }
            })
            .catch(() => {});
          return json(res, 200, { ok: true, roomId: result.roomId, roomName: result.roomName });
        }

        const recallMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/recall$/);
        if (recallMatch && req.method === 'POST') {
          if (recallMatch[1].length > LIMITS.ROOM_ID_MAX_CHARS) return json(res, 404, { error: '房间不存在' });
          const result = app.recall(recallMatch[1]);
          if (result && result.ok === false) {
            return json(res, 409, { error: result.reason || '当前没有进行中的聊天' });
          }
          return json(res, 200, { ok: true, ...result });
        }

        const finishMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/finish$/);
        if (finishMatch && req.method === 'POST') {
          if (finishMatch[1].length > LIMITS.ROOM_ID_MAX_CHARS) return json(res, 404, { error: '房间不存在' });
          const result = app.finish(finishMatch[1]);
          if (result && result.ok === false) {
            return json(res, 409, { error: result.reason || '当前没有进行中的聊天' });
          }
          return json(res, 200, { ok: true, ...result });
        }

        if (pathname === '/api/reset' && req.method === 'POST') {
          await limit(req, [['settingsUser', auth.user.id], ['settingsIp', 'ip']]);
          await app.reset();
          app.flush();
          broadcastToUser(auth.user.id, { seq: 0, ts: new Date().toISOString(), type: 'app.reset', payload: {}, scope: 'system' });
          return json(res, 200, { ok: true });
        }

        return json(res, 404, { error: '接口不存在' });
      }

      // ---------- 静态文件（含 PWA 资源） ----------
      if (req.method === 'GET' || req.method === 'HEAD') {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.resolve(WEB_DIR, rel);
        if (!filePath.startsWith(path.resolve(WEB_DIR) + path.sep) && filePath !== path.resolve(WEB_DIR)) {
          return json(res, 403, { error: '禁止访问' });
        }
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Cache-Control': 'no-cache',
          });
          if (req.method === 'HEAD') return res.end();
          fs.createReadStream(filePath).pipe(res);
          return;
        }
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      const status = statusForError(err);
      if (status >= 500) console.error('Server error:', err && err.stack ? err.stack : err);
      const headers = err && err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : {};
      json(res, status, { error: publicErrorMessage(err, status) }, headers);
    }
  });

  async function close() {
    clearInterval(heartbeat);
    for (const clients of sseClients.values()) {
      for (const client of clients) {
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
    }
    sseClients.clear();
    for (const [userId, app] of apps) {
      const unsubscribe = appUnsubs.get(userId);
      if (unsubscribe) unsubscribe();
      app.flush();
    }
    apps.clear();
    appUnsubs.clear();
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, close, port, userStore };
}

function json(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > limit) {
        reject(httpError(413, '请求体过大'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return reject(httpError(400, 'JSON 格式错误'));
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return reject(httpError(400, '请求格式错误'));
      }
      resolve(data);
    });
    req.on('error', reject);
  });
}

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    // 命令行/系统环境变量优先，.env 只补缺省值
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  loadEnvFile(path.join(__dirname, '..', '.env'));
  const port = Number(process.env.PORT || 8787);
  const dataDir = process.env.PET_DATA_DIR || path.join(__dirname, '..', 'data');
  const { server, close } = createServer({
    dataDir,
    port,
    turnDelayMs: Number(process.env.TURN_DELAY_MS || 700),
    maxTurns: Number(process.env.MAX_TURNS || 10),
    inviteCode: process.env.INVITE_CODE || '',
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`端口 ${port} 已被占用：服务可能已经在运行，直接打开 http://127.0.0.1:${port}`);
      process.exit(0);
    }
    throw err;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`连宠（多用户 PWA 版）已启动：本机 http://127.0.0.1:${port}`);
    console.log(`数据目录：${dataDir}`);
    console.log('按 Ctrl+C 退出');
  });
  const shutdown = async () => {
    console.log('\n正在保存状态并退出…');
    await close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
