import { createApp } from './app.js';
import { createProvider } from './llm/provider.js';
import { D1UserStore, MemoryStore } from './store/d1-user-store.js';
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
import { httpError, publicErrorMessage, statusForError } from './core/errors.js';
import { getOrderProvider, publicOrderProviderView } from './core/order-provider.js';
import { LIMITS, countChars, requireText } from './core/moderation.js';
import {
  classifyRegistrationInvite,
  ensureInviteForUser,
  inviteCodeProblem,
  inviteMaxUses,
  publicInviteInfo,
  resolvePublicBaseUrl,
} from './core/invite.js';
import { resolveDailyQuota } from './core/quota.js';
import { needsMemoryCompaction } from './core/memory.js';
import { buildSemanticScores, createEmbeddingClient, syncMemoryVectors } from './llm/embeddings.js';
import {
  createRateLimiter,
  enforceRateLimits,
  hashIdentifier,
  resolveRateLimits,
} from './core/rate-limit.js';

const COOKIE_NAME = 'pet_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const AUTH_BODY_LIMIT = 16 * 1024;
const SMALL_BODY_LIMIT = 16 * 1024;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

function sessionCookie(token) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    'Secure',
  ];
  return parts.join('; ');
}

function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`;
}

async function readJson(request, limit = 1024 * 1024) {
  const len = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(len) && len > limit) throw httpError(413, '请求体过大');
  const text = await request.text();
  if (!text) return {};
  if (text.length > limit) throw httpError(413, '请求体过大');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw httpError(400, 'JSON 格式错误');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw httpError(400, '请求格式错误');
  }
  return data;
}

function clientIp(request) {
  const direct = request.headers.get('cf-connecting-ip');
  if (direct) return direct.trim();
  const xff = request.headers.get('x-forwarded-for') || '';
  const first = xff.split(',')[0].trim();
  return first || 'unknown';
}

function validHostRoomId(roomId) {
  if (typeof roomId !== 'string' || roomId.length > LIMITS.ROOM_ID_MAX_CHARS) return null;
  const match = roomId.match(/^ext:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{1,80})$/);
  return match ? { hostUserId: match[1], hostRoomId: match[2] } : null;
}

function createRuntimeApp(env, initialState) {
  const store = new MemoryStore(initialState);
  const app = createApp({
    store,
    provider: createProvider(env, { allowMock: false }),
    env,
    turnDelayMs: 0,
    maxTurns: Number(env.ROOM_MAX_TURNS || 6),
  });
  return { app, store };
}

function scheduleWaitUntil(ctx, promise) {
  const safe = Promise.resolve(promise).catch((err) => {
    console.error('background memory task failed:', err && err.message ? err.message : err);
  });
  if (ctx && typeof ctx.waitUntil === 'function') {
    try {
      ctx.waitUntil(safe);
      return;
    } catch {
      // fall through to detached promise
    }
  }
  void safe;
}

/**
 * 聊天回复完成并释放用户锁之后的后台记忆维护：
 *  1) 较早的个人记忆异步归档摘要（先保存摘要再裁原文）；
 *  2) 若配置了 embedding，增量同步 D1 memory_vectors（不塞进 state_json）并清理陈旧向量；
 * 自己重新拿锁、重新读最新状态再写回，拿不到锁就跳过，绝不阻塞/覆盖正在进行的聊天。
 */
async function runMemoryMaintenance(userStore, userId, env) {
  if (!(await userStore.acquireLock(userId, 90000))) return;
  try {
    const state = await userStore.loadUserState(userId);
    if (!state || state.onboarded !== true) return;
    const { app } = createRuntimeApp(env, state);
    const owner = app.agents.get(app.ownerAgentId);
    if (!owner) return;
    if (needsMemoryCompaction(owner)) {
      const outcome = await app.compactMemory();
      if (outcome && outcome.compacted) {
        await userStore.saveUserState(userId, app.serialize());
      }
    }
    const embedder = createEmbeddingClient(env);
    if (embedder) {
      try {
        await syncMemoryVectors({ embedder, userStore, userId, agent: owner });
      } catch (err) {
        // embedding 失败静默回退关键词排序，不阻断记忆维护和聊天
        console.warn('memory vector sync skipped:', err && err.message ? err.message : err);
      }
    }
  } catch (err) {
    console.error('memory maintenance failed:', err && err.message ? err.message : err);
  } finally {
    await userStore.releaseLock(userId).catch(() => {});
  }
}

/** 串行写回 D1，保证后产生的状态不会被先产生的状态覆盖。 */
function createPersister(userStore, userId) {
  let chain = Promise.resolve();
  let lastJson = null;
  let lastError = null;

  function queue(snapshot) {
    let json;
    try {
      json = JSON.stringify(snapshot);
    } catch (err) {
      lastError = err;
      return chain;
    }
    if (json === lastJson) return chain;
    lastJson = json;
    const copy = JSON.parse(json);
    chain = chain
      .then(() => userStore.saveUserState(userId, copy))
      .catch((err) => {
        lastError = err;
        console.error('D1 save failed:', err && err.message ? err.message : err);
      });
    return chain;
  }

  return {
    queue,
    wait: () => chain,
    error: () => lastError,
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return jsonResponse({ error: '路径格式错误' }, 400);
    }

    if (!pathname.startsWith('/api/')) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Not Found', { status: 404 });
    }

    const method = request.method;
    const userStore = new D1UserStore(env.DB);
    const sharedProvider = createProvider(env, { allowMock: false });
    const embedder = createEmbeddingClient(env);
    const rateLimiter = createRateLimiter({
      limits: resolveRateLimits(env),
      consume: (key, limit, windowMs) => userStore.consumeRateLimit(key, limit, windowMs),
    });
    let ipHashPromise = null;
    const getIpHash = () => {
      if (!ipHashPromise) ipHashPromise = hashIdentifier(clientIp(request));
      return ipHashPromise;
    };
    const limit = (pairs) => enforceRateLimits(rateLimiter, pairs);

    async function currentAuth() {
      const cookies = parseCookies(request.headers.get('cookie') || '');
      const token = cookies[COOKIE_NAME];
      if (!token) return null;
      const tokenHash = await hashToken(token);
      const session = await userStore.findSession(tokenHash);
      if (!session) return null;
      const user = await userStore.findUserById(session.userId);
      if (!user) return null;
      return { user, token, tokenHash };
    }

    async function handleDailyVisit() {
      if (!(await userStore.acquireLock(userId, 200000))) {
        return jsonResponse({ ok: true, skipped: 'busy', daily: null });
      }
      try {
        const initialState = await userStore.loadUserState(userId);
        if (!initialState || initialState.onboarded !== true) {
          return jsonResponse({ ok: true, skipped: 'not_onboarded', daily: null });
        }
        const today = shanghaiDay(Date.now());
        const { app } = createRuntimeApp(env, initialState);
        const snap0 = app.snapshot();
        const meta = app.getInternalMeta();
        if (meta.daily && meta.daily.day === today) {
          if (meta.lastOpenedDay !== today) {
            app.setLastOpenedDay(today);
            await userStore.saveUserState(userId, app.serialize());
          }
          return jsonResponse({ ok: true, daily: meta.daily, skipped: 'done' });
        }
        const prevOpened = meta.lastOpenedDay || shanghaiDay(meta.onboardedAt || Date.now());
        const paused = shouldPauseAutoVisit({ lastOpenedDay: prevOpened, today });
        app.setLastOpenedDay(today);
        if (meta.settings.autoVisit === false) {
          await userStore.saveUserState(userId, app.serialize());
          return jsonResponse({ ok: true, skipped: 'disabled', daily: null });
        }
        if (paused) {
          const d = buildHomeDaily({ day: today, reason: 'paused' });
          app.setDaily(d);
          await userStore.saveUserState(userId, app.serialize());
          return jsonResponse({ ok: true, daily: d, skipped: 'paused' });
        }
        let choose = null;
        let host = null;
        let records = [];
        try {
          records = await userStore.listOtherStates(userId, 80);
          const candidates = buildDailyCandidates(records, { excludeUserId: userId });
          const rows = await userStore.listVisits(userId, 30).catch(() => []);
          const visits = (Array.isArray(rows) ? rows : [])
            .map((r) => publicVisit(r, userId))
            .filter((v) => v && v.role === 'visitor');
          const ownRoom = snap0.rooms.find((r) => r.isPrimary) || snap0.rooms[0] || null;
          choose = chooseDailyRoom({
            ownTags: (ownRoom && ownRoom.tags) || [],
            candidates,
            visits,
            now: Date.now(),
          });
          if (choose) {
            const record = records.find((r) => (r.userId || r.user_id) === choose.userId);
            const hostState = record && parseStateRecord(record);
            host = extractHostRoom(hostState);
            if (!host) choose = null;
          }
        } catch {
          choose = null;
        }
        if (!choose) {
          const d = buildHomeDaily({ day: today, reason: 'empty' });
          app.setDaily(d);
          await userStore.saveUserState(userId, app.serialize());
          return jsonResponse({ ok: true, daily: d, skipped: 'home' });
        }
        const startSeq = app.journal.seq;
        try {
          app.upsertRemoteRoom({ hostUserId: choose.userId, hostAgent: host.hostAgent, hostRoom: host.hostRoom });
          const persister = createPersister(userStore, userId);
          app.journal.subscribe(() => {
            persister.queue(app.serialize());
          });
          const visitId = newId('v');
          await notifyHostKnock(userStore, {
            visitId,
            hostUserId: choose.userId,
            visitorUserId: userId,
            visitorAgent: app.agents.get(app.ownerAgentId),
            roomId: choose.roomId,
            roomName: host.hostRoom.name || choose.roomName,
            createdAt: new Date().toISOString(),
          });
          const result = await app.visit(choose.roomId, app.ownerAgentId);
          const donePromise = Promise.resolve(result.done);
          const timeoutMs = Math.max(10000, Number(env.DAILY_VISIT_TIMEOUT_MS || 90000));
          const outcome = await Promise.race([
            donePromise.then(() => 'done'),
            sleep(timeoutMs).then(() => 'timeout'),
          ]);
          if (outcome !== 'done') {
            const session = app.engine.sessions.get(choose.roomId);
            if (session) session.cancelled = true;
            donePromise.catch(() => {});
            const d = buildHomeDaily({ day: today, reason: 'failed' });
            app.setDaily(d);
            await persister.queue(app.serialize()).catch(() => {});
            await persister.wait().catch(() => {});
            await userStore.saveUserState(userId, app.serialize());
            return jsonResponse({ ok: true, daily: d, skipped: 'failed' });
          }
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
            happenedAt: summary.endedAt || new Date().toISOString(),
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
              createdAt: summary.endedAt || new Date().toISOString(),
            });
          } catch {
            // 回执失败不影响今日动态
          }
          await persister.queue(app.serialize()).catch(() => {});
          await persister.wait().catch(() => {});
          await userStore.saveUserState(userId, app.serialize());
          return jsonResponse({ ok: true, daily });
        } catch {
          const session = app.engine.sessions.get(choose.roomId);
          if (session) session.cancelled = true;
          const d = buildHomeDaily({ day: today, reason: 'failed' });
          app.setDaily(d);
          await userStore.saveUserState(userId, app.serialize()).catch(() => {});
          return jsonResponse({ ok: true, daily: d, skipped: 'failed' });
        }
      } finally {
        await userStore.releaseLock(userId).catch(() => {});
      }
    }

    async function startSession(user) {
      const token = randomHex(32);
      const tokenHash = await hashToken(token);
      await userStore.createSession({
        userId: user.id,
        tokenHash,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      return token;
    }

    try {
      // ---------- 公开接口 ----------
      if (pathname === '/api/health' && method === 'GET') {
        return jsonResponse({
          ok: true,
          mode: sharedProvider.name,
          label: sharedProvider.label,
          multiUser: true,
          runtime: 'worker',
          inviteRequired: Boolean(String(env.INVITE_CODE || '').trim()),
          semanticMemory: Boolean(embedder),
          semanticModel: embedder ? embedder.model : '',
          voiceInput: voiceInputAvailable(env),
          orderProvider: publicOrderProviderView(getOrderProvider(env)),
        });
      }

      if (pathname === '/api/app/version' && method === 'GET') {
        return jsonResponse({
          ok: true,
          versionCode: APP_VERSION.versionCode,
          versionName: APP_VERSION.versionName,
          notes: APP_VERSION.notes,
          releasedAt: APP_VERSION.releasedAt,
          apkUrl: new URL(APP_VERSION.apkPath, url.origin).toString(),
          apkSha256: APP_VERSION.apkSha256 || '',
        });
      }

      if (pathname === '/api/auth/me' && method === 'GET') {
        const auth = await currentAuth();
        if (!auth) return jsonResponse({ ok: false, authenticated: false, error: '请先登录' }, 401);
        return jsonResponse({
          ok: true,
          authenticated: true,
          user: { id: auth.user.id, username: auth.user.username },
          runtime: 'worker',
        });
      }

      if (pathname === '/api/auth/register' && method === 'POST') {
        await limit([['registerIp', await getIpHash()]]);
        const body = await readJson(request, AUTH_BODY_LIMIT);
        const username = validateUsername(body.username);
        const password = validatePassword(body.password);
        const expectedInvite = String(env.INVITE_CODE || '').trim();
        const providedInvite = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
        const inviteChoice = classifyRegistrationInvite({ provided: providedInvite, master: expectedInvite });
        if (inviteChoice.kind === 'missing' || inviteChoice.kind === 'invalid') {
          return jsonResponse({ error: '邀请码不正确' }, 403);
        }
        let personalInvite = null;
        if (inviteChoice.kind === 'personal') {
          const row = await userStore.findInviteCodeByCode(inviteChoice.code);
          if (inviteCodeProblem(row, Date.now())) return jsonResponse({ error: '邀请码不正确' }, 403);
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
          const lockKey = 'invite:' + inviteChoice.code;
          if (!(await userStore.acquireLock(lockKey, 60000))) {
            return jsonResponse({ error: '邀请码正在校验，请稍后再试' }, 409);
          }
          try {
            const row = await userStore.findInviteCodeByCode(inviteChoice.code);
            if (inviteCodeProblem(row, Date.now())) return jsonResponse({ error: '邀请码不正确' }, 403);
            if (await userStore.findUserByUsername(username)) {
              const err = new Error('这个用户名已经被注册了');
              err.code = 'USERNAME_TAKEN';
              throw err;
            }
            user = await userStore.createUser({
              username,
              passwordHash,
              invite: { code: row.code, inviterUserId: row.ownerUserId },
            });
          } finally {
            await userStore.releaseLock(lockKey).catch(() => {});
          }
        } else {
          user = await userStore.createUser({ username, passwordHash });
        }
        const token = await startSession(user);
        const { app } = createRuntimeApp(env, null);
        const state = await stateWithVisits(app.snapshot(), userStore, user.id);
        return jsonResponse(
          {
            ok: true,
            user: { id: user.id, username: user.username },
            state,
            runtime: 'worker',
          },
          200,
          { 'Set-Cookie': sessionCookie(token) },
        );
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        await limit([['loginIp', await getIpHash()]]);
        const body = await readJson(request, AUTH_BODY_LIMIT);
        if (typeof body.username !== 'string' || typeof body.password !== 'string') {
          return jsonResponse({ error: '用户名或密码不正确' }, 401);
        }
        const username = normalizeUsername(body.username);
        await limit([['loginAccount', username || 'unknown']]);
        const password = body.password;
        const user = await userStore.findUserByUsername(username);
        const valid = user ? await verifyPassword(password, user.passwordHash) : await verifyPasswordDummy(password);
        if (!valid) {
          return jsonResponse({ error: '用户名或密码不正确' }, 401);
        }
        await userStore.touchLogin(user.id);
        const token = await startSession(user);
        const initialState = await userStore.loadUserState(user.id);
        const { app } = createRuntimeApp(env, initialState);
        const state = await stateWithVisits(app.snapshot(), userStore, user.id);
        return jsonResponse(
          {
            ok: true,
            user: { id: user.id, username: user.username },
            state,
            runtime: 'worker',
          },
          200,
          { 'Set-Cookie': sessionCookie(token) },
        );
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        const auth = await currentAuth();
        if (auth) await userStore.deleteSession(auth.tokenHash);
        return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
      }

      // 原生 App 后台轮询敲门提醒（设备 token 绑定，不走登录 Cookie）
      if (pathname === '/api/knock-watch' && method === 'POST') {
        const body = await readJson(request, SMALL_BODY_LIMIT);
        const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
        if (!isValidDeviceToken(rawToken)) return jsonResponse({ error: '设备未绑定' }, 401);
        const tokenHash = await hashToken(rawToken);
        const device = await userStore.findNotificationDevice(tokenHash);
        if (!device) return jsonResponse({ error: '设备未绑定' }, 401);
        await userStore.touchNotificationDevice(tokenHash).catch(() => {});
        const rows = await userStore.listUnreadKnockNotifications(device.userId, 10).catch(() => []);
        const items = (Array.isArray(rows) ? rows : []).map(publicKnockNotification).filter(Boolean);
        const unread = await countUnreadKnockNotifications(userStore, device.userId);
        return jsonResponse({ ok: true, unread, items });
      }

      // ---------- 以下 API 均需登录 ----------
      if (!pathname.startsWith('/api/')) return jsonResponse({ error: '接口不存在' }, 404);
      const auth = await currentAuth();
      if (!auth) return jsonResponse({ error: '请先登录' }, 401);
      const userId = auth.user.id;

      if (pathname === '/api/stream' && method === 'GET') {
        // Worker 无状态，云端由前端轮询 /api/events；保留接口给出明确提示
        return jsonResponse({ ok: false, error: '云端版本请使用 /api/events 轮询', runtime: 'worker' }, 410);
      }

      if (pathname === '/api/notifications' && method === 'GET') {
        const limit = Math.max(1, Math.min(30, Number(url.searchParams.get('limit') || 20) || 20));
        const items = await listPublicKnockNotifications(userStore, userId, limit);
        const unread = await countUnreadKnockNotifications(userStore, userId);
        return jsonResponse({ ok: true, unread, items });
      }

      if (pathname === '/api/notifications/read' && method === 'POST') {
        const body = await readJson(request, SMALL_BODY_LIMIT);
        const ids = Array.isArray(body.ids) ? body.ids : null;
        const unread = await userStore.markKnockNotificationsRead(userId, ids);
        return jsonResponse({ ok: true, unread });
      }

      if (pathname === '/api/notifications/device' && method === 'POST') {
        const body = await readJson(request, SMALL_BODY_LIMIT);
        const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
        if (!isValidDeviceToken(rawToken)) return jsonResponse({ error: '设备标识不正确' }, 400);
        const tokenHash = await hashToken(rawToken);
        await userStore.upsertNotificationDevice({
          tokenHash,
          userId,
          platform: normalizeDevicePlatform(body.platform),
        });
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/notifications/device/revoke' && method === 'POST') {
        const body = await readJson(request, SMALL_BODY_LIMIT);
        const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
        if (isValidDeviceToken(rawToken)) {
          await userStore.revokeNotificationDevice(await hashToken(rawToken), userId);
        }
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/stt' && method === 'POST') {
        await limit([['sttUser', userId], ['sttIp', await getIpHash()]]);
        if (!voiceInputAvailable(env)) {
          return jsonResponse({ error: '语音输入暂不可用，请稍后再试' }, 503);
        }
        const body = await readJson(request, VOICE_BODY_LIMIT);
        const audio = normalizeVoiceAudio(body.audio);
        try {
          const result = await transcribeVoiceAudio(env.AI, audio);
          return jsonResponse({ ok: true, text: result.text, model: result.model });
        } catch (err) {
          console.warn('voice stt failed:', err && err.message ? err.message : err);
          return jsonResponse({ error: '语音识别失败，请再试一遍' }, 502);
        }
      }

      if (pathname === '/api/events' && method === 'GET') {
        const since = Math.max(0, Math.floor(Number(url.searchParams.get('since') || 0) || 0));
        const initialState = await userStore.loadUserState(userId);
        if (!initialState) {
          const { app } = createRuntimeApp(env, null);
          const snap = app.snapshot();
          return jsonResponse({ ok: true, events: [], activeChatting: false, activeRoomId: snap.activeRoomId });
        }
        const { app } = createRuntimeApp(env, initialState);
        const snapshot = app.snapshot();
        return jsonResponse({
          ok: true,
          events: app.journal.since(since),
          activeChatting: snapshot.activeChatting,
          activeRoomId: snapshot.activeRoomId,
        });
      }

      if (pathname === '/api/invite/me' && method === 'GET') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const row = await ensureInviteForUser({
          userStore,
          userId,
          maxUses: inviteMaxUses(env),
          now: Date.now(),
        });
        const baseUrl = resolvePublicBaseUrl(env, url.origin);
        return jsonResponse({ ok: true, invite: publicInviteInfo(row, { baseUrl, now: Date.now() }) });
      }

      if (pathname === '/api/state' && method === 'GET') {
        const initialState = await userStore.loadUserState(userId);
        const { app } = createRuntimeApp(env, initialState);
        const state = await stateWithVisits(app.snapshot(), userStore, userId);
        return jsonResponse(state);
      }

      if (pathname === '/api/settings/preferences' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.updateSettings(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/settings/room' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.updateRoomSettings(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      const visitReadMatch = pathname.match(/^\/api\/visits\/([^/]+)\/read$/);
      if (visitReadMatch && method === 'POST') {
        const visitId = visitReadMatch[1];
        if (!visitId || visitId.length > 120) return jsonResponse({ error: '回执不存在' }, 404);
        let row = null;
        try {
          row = await userStore.markVisitRead(visitId, userId);
        } catch (err) {
          console.error('read visit failed:', err && err.message ? err.message : err);
        }
        if (!row) return jsonResponse({ error: '回执不存在' }, 404);
        return jsonResponse({ ok: true, visit: publicVisit(row, userId) });
      }

      if (pathname === '/api/pet/daily' && method === 'POST') {
        return await handleDailyVisit();
      }

      if (pathname === '/api/onboarding' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.completeOnboarding(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/settings/pet' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.updatePetProfile(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/settings/owner-memory' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.updateOwnerMemory(body);
          await userStore.saveUserState(userId, app.serialize());
          if (body && body.action === 'clear' && typeof userStore.clearMemoryVectors === 'function') {
            await userStore.clearMemoryVectors(userId).catch(() => {});
          }
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/companion' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.updateCompanion(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/companion/check' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = app.checkProactive();
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(outcome.snapshot, userStore, userId);
          return jsonResponse({ ok: true, events: outcome.events, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/spaces' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.spaceAction(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/settings/persona' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.updatePersona(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/trust/request' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = await app.decideTrust(body.id, body.decision);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(outcome.snapshot, userStore, userId);
          return jsonResponse({ ok: true, request: outcome.request, executed: outcome.executed, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/trust/revoke' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = app.revokeTrust(body.id);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(outcome.snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/trust/revoke-all' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = app.revokeAllTrust();
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(outcome.snapshot, userStore, userId);
          return jsonResponse({ ok: true, revoked: outcome.count, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/order/intent' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = await app.orderIntent(body);
          await userStore.saveUserState(userId, app.serialize());
          const { snapshot, ...payload } = outcome;
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, ...payload, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/order/confirm' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = app.orderConfirm(body);
          await userStore.saveUserState(userId, app.serialize());
          const { snapshot, ...payload } = outcome;
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, ...payload, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/order/handoff' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = await app.orderHandoff(body);
          await userStore.saveUserState(userId, app.serialize());
          const { snapshot, ...payload } = outcome;
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, ...payload, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/connectors' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const snapshot = app.connectorAction(body);
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(snapshot, userStore, userId);
          return jsonResponse({ ok: true, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/connectors/export' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const outcome = app.exportConnector(body.kind, { confirm: body.confirm === true });
          await userStore.saveUserState(userId, app.serialize());
          const state = await stateWithVisits(outcome.snapshot, userStore, userId);
          return jsonResponse({ ok: true, filename: outcome.filename, mime: outcome.mime, content: outcome.content, state });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/feedback' && method === 'GET') {
        const rows = await userStore.listFeedback(userId, FEEDBACK_LIST_LIMIT);
        const items = (rows || []).map(publicFeedback).filter(Boolean);
        return jsonResponse({ ok: true, feedback: items, items });
      }

      if (pathname === '/api/feedback' && method === 'POST') {
        const body = await readJson(request, SMALL_BODY_LIMIT);
        const ua = String(request.headers.get('user-agent') || '');
        const fallbackPlatform = /android/i.test(ua) ? 'android' : /iphone|ipad|ios/i.test(ua) ? 'ios' : 'web';
        const context = extractFeedbackContext(body, {
          page: 'unknown',
          appVersion: APP_VERSION.versionName,
          platform: fallbackPlatform,
          userAgent: ua,
        });
        const record = buildFeedbackRecord({
          userId,
          content: body.content,
          type: body.type,
          context,
          nowMs: Date.now(),
        });
        const saved = await userStore.createFeedbackWithDailyLimit(record, FEEDBACK_DAILY_LIMIT);
        if (!saved) {
          return jsonResponse({ error: `今天的反馈次数已达上限（最多 ${FEEDBACK_DAILY_LIMIT} 条），明天再来吧` }, 429);
        }
        return jsonResponse({ ok: true, feedback: publicFeedback(saved) });
      }

      const deleteFeedbackMatch = pathname.match(/^\/api\/feedback\/([^/]+)$/);
      if (deleteFeedbackMatch && method === 'DELETE') {
        const feedbackId = deleteFeedbackMatch[1];
        if (!feedbackId || feedbackId.length > 80) return jsonResponse({ error: '反馈不存在' }, 404);
        const row = await userStore.deleteFeedback(feedbackId, userId);
        if (!row) return jsonResponse({ error: '反馈不存在' }, 404);
        return jsonResponse({ ok: true, deleted: true, id: feedbackId });
      }

      if (pathname === '/api/chat' && method === 'POST') {
        await limit([['chatUser', userId], ['chatIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        const cleanText = requireText(body.text, {
          field: '消息',
          maxChars: LIMITS.CHAT_MAX_CHARS,
          moderation: true,
        });
        if (!(await userStore.acquireLock(userId, 120000))) {
          return jsonResponse({ error: '房间正在聊天中，等它们聊完再和宠物说话吧' }, 409);
        }
        let chatPayload = null;
        let shouldCompact = false;
        try {
          const quota = resolveDailyQuota(env);
          if (!(await userStore.consumeQuota(userId, 'chatCount', quota.chatCount))) {
            return jsonResponse({ error: '今天的聊天额度用完了，明天再来吧' }, 429);
          }
          const ua = String(request.headers.get('user-agent') || '');
          const fallbackPlatform = /android/i.test(ua) ? 'android' : /iphone|ipad|ios/i.test(ua) ? 'ios' : 'web';
          const feedbackContext = extractFeedbackContext(body, {
            page: 'unknown',
            appVersion: APP_VERSION.versionName,
            platform: fallbackPlatform,
            userAgent: ua,
          });
          const initialState = await userStore.loadUserState(userId);
          // 配置了 embedding 时先算问题向量与已有记忆的语义相似度；失败静默回退到关键词+重要度+新近度
          let semanticScores = null;
          if (embedder) {
            try {
              semanticScores = await buildSemanticScores({ embedder, userStore, userId, query: cleanText });
            } catch (err) {
              console.warn('semantic memory recall skipped:', err && err.message ? err.message : err);
            }
          }
          const { app } = createRuntimeApp(env, initialState);
          const result = await app.chat(cleanText, {
            semanticScores,
            clientContext: feedbackContext,
            onFeedback: async (draft) => {
              try {
                const record = buildFeedbackRecord({
                  userId,
                  content: draft.content,
                  type: draft.type,
                  context: feedbackContext,
                  nowMs: Date.now(),
                });
                const saved = await userStore.createFeedbackWithDailyLimit(record, FEEDBACK_DAILY_LIMIT);
                if (!saved) {
                  console.warn('feedback auto-save skipped: daily limit reached');
                  return { ok: false, reason: 'daily_limit' };
                }
                return { ok: true, id: record.id };
              } catch (err) {
                // 自动记录失败只记日志，不影响宠物正常回复，也不要说已反馈
                console.error('feedback auto-save failed:', err && err.message ? err.message : err);
                return { ok: false, reason: 'error' };
              }
            },
          });
          await userStore.saveUserState(userId, app.serialize());
          shouldCompact = needsMemoryCompaction(app.agents.get(app.ownerAgentId));
          chatPayload = { ok: true, ...result };
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
        if (shouldCompact || embedder) {
          scheduleWaitUntil(ctx, runMemoryMaintenance(userStore, userId, env));
        }
        return jsonResponse(chatPayload);
      }

      if (pathname === '/api/proposals' && method === 'GET') {
        const initialState = await userStore.loadUserState(userId);
        const { app } = createRuntimeApp(env, initialState);
        return jsonResponse({ ok: true, proposals: app.skills.proposals });
      }

      const decisionMatch = pathname.match(/^\/api\/proposals\/([^/]+)\/decision$/);
      if (decisionMatch && method === 'POST') {
        if (decisionMatch[1].length > 80) return jsonResponse({ error: '申请不存在' }, 404);
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        const body = await readJson(request, SMALL_BODY_LIMIT);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const proposal = app.decideProposal(decisionMatch[1], Boolean(body.approve));
          if (!proposal) return jsonResponse({ error: '申请不存在' }, 404);
          await userStore.saveUserState(userId, app.serialize());
          return jsonResponse({ ok: true, proposal });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      const skillActionMatch = pathname.match(/^\/api\/skills\/([^/]+)\/(learn|revoke)$/);
      if (skillActionMatch && method === 'POST') {
        let skillId = '';
        try {
          skillId = decodeURIComponent(skillActionMatch[1]);
        } catch (err) {
          return jsonResponse({ error: '技能不存在' }, 400);
        }
        if (!skillId || skillId.length > 80) return jsonResponse({ error: '技能不存在' }, 404);
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          const action = skillActionMatch[2];
          const result = action === 'learn' ? app.learnSkill(skillId) : app.revokeSkill(skillId);
          if (!result) return jsonResponse({ error: '技能不存在' }, 404);
          await userStore.saveUserState(userId, app.serialize());
          return jsonResponse({ ok: true, ...result });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      if (pathname === '/api/rooms/search' && method === 'GET') {
        await limit([['searchUser', userId], ['searchIp', await getIpHash()]]);
        const q = url.searchParams.get('q') || '';
        if (countChars(q) > LIMITS.SEARCH_QUERY_MAX_CHARS) {
          return jsonResponse({ error: '搜索词太长了' }, 400);
        }
        const records = await userStore.listOtherStates(userId, 80);
        const results = searchDirectory(records, q, { excludeUserId: userId });
        return jsonResponse({ ok: true, results });
      }

      const visitMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/visit$/);
      if (visitMatch && method === 'POST') {
        const roomId = visitMatch[1];
        if (typeof roomId !== 'string' || roomId.length > LIMITS.ROOM_ID_MAX_CHARS) {
          return jsonResponse({ error: '房间不存在' }, 404);
        }
        if (!String(roomId).startsWith('ext:')) {
          return jsonResponse({ error: '请从串门搜索里选择别人公开的房间' }, 400);
        }
        const parsed = validHostRoomId(roomId);
        if (!parsed || parsed.hostUserId === userId) {
          return jsonResponse({ error: '房间不存在' }, 404);
        }
        const hostUserId = parsed.hostUserId;
        // 先把锁拿到手：聊天中重复点、锁冲突都直接 409，不消耗串门频率次数
        if (!(await userStore.acquireLock(userId, 180000))) {
          return jsonResponse({ error: '房间正在聊天中，等它们聊完再来吧' }, 409);
        }
        try {
          const [initialState, hostState] = await Promise.all([
            userStore.loadUserState(userId),
            userStore.loadUserState(hostUserId),
          ]);
          if (!initialState || initialState.onboarded !== true) {
            return jsonResponse({ error: '请先完成宠物配置' }, 400);
          }
          const host = extractHostRoom(hostState, { allowClosed: true });
          if (!host) return jsonResponse({ error: '对方的房间暂时不接待访客' }, 404);
          // 只允许访问房主当前真正公开的主房间（防止拿不存在的房间 id 刷接口/白扣次数）
          if (roomId !== `ext:${hostUserId}:${host.hostRoom.id}`) {
            return jsonResponse({ error: '房间不存在' }, 404);
          }
          if (host.hostRoom.admission === 'closed') {
            return jsonResponse({ error: '房主暂不接待访客' }, 403);
          }
          const room = (initialState?.rooms || []).find((r) => r.id === roomId);
          if (room && room.status === 'chatting') {
            return jsonResponse({ error: '房间正在聊天中，等它们聊完再来吧' }, 409);
          }
          // 前置校验都通过之后才扣限流次数：404/409/400 等失败请求不消耗串门次数
          await limit([['visitUser', userId], ['visitIp', await getIpHash()]]);
          const quota = resolveDailyQuota(env);
          if (!(await userStore.consumeQuota(userId, 'roomTurns', quota.roomTurns))) {
            return jsonResponse({ error: '今天的串门额度用完了，明天再来吧' }, 429);
          }
          await userStore.clearControl(userId);
          const { app } = createRuntimeApp(env, initialState);
          // 把对方公开的房间名片与房主 AI 快照注入当前用户运行时
          app.upsertRemoteRoom({ hostUserId, hostAgent: host.hostAgent, hostRoom: host.hostRoom });
          const persister = createPersister(userStore, userId);
          app.journal.subscribe(() => {
            persister.queue(app.serialize());
          });
          const visitId = newId('v');
          await notifyHostKnock(userStore, {
            visitId,
            hostUserId,
            visitorUserId: userId,
            visitorAgent: app.agents.get(app.ownerAgentId),
            roomId,
            roomName: host.hostRoom.name || '',
            createdAt: new Date().toISOString(),
          });
          const startTs = Date.now();
          const startSeq = app.journal.seq;
          const result = await app.visit(roomId, app.ownerAgentId);
          let done = false;
          const donePromise = Promise.resolve(result.done).then(() => {
            done = true;
          });
          while (!done) {
            await Promise.race([donePromise, sleep(450)]);
            if (done) break;
            const control = await userStore.getControl(userId).catch(() => null);
            if (control && control.ts >= startTs && control.roomId === roomId) {
              if (control.action === 'recall') app.recall(roomId, app.ownerAgentId);
              if (control.action === 'finish') app.finish(roomId);
              await userStore.clearControl(userId).catch(() => {});
            }
          }
          await donePromise;
          app.auditAction('room.visit', {
            summary: `去「${host.hostRoom.name || '朋友的房间'}」串门`,
            target: roomId,
            status: 'success',
          });
          await persister.queue(app.serialize());
          await persister.wait();
          if (persister.error()) throw persister.error();
          try {
            const summary = app.engine.latestSummary(roomId, { sinceSeq: startSeq });
            if (summary) {
              await writeVisitReceipts(userStore, {
                visitId,
                hostUserId,
                visitorUserId: userId,
                hostAgent: host.hostAgent,
                visitorAgent: app.agents.get(app.ownerAgentId),
                roomId,
                roomName: host.hostRoom.name || result.roomName,
                summary: summary.summary,
                notes: summary.notes || [],
                createdAt: summary.endedAt || new Date().toISOString(),
              });
            }
          } catch {
            // 回执写入失败不影响串门主流程返回
          }
          return jsonResponse({ ok: true, roomId: result.roomId, roomName: result.roomName });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      const recallMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/recall$/);
      if (recallMatch && method === 'POST') {
        if (recallMatch[1].length > LIMITS.ROOM_ID_MAX_CHARS) return jsonResponse({ error: '房间不存在' }, 404);
        const current = await userStore.loadUserState(userId);
        const activeChatting = Boolean(current && Array.isArray(current.rooms) && current.rooms.some((r) => r && r.status === 'chatting'));
        if (!activeChatting) return jsonResponse({ error: '当前没有进行中的聊天' }, 409);
        await userStore.setControl(userId, {
          action: 'recall',
          roomId: recallMatch[1],
          agentId: null,
          ts: Date.now(),
        });
        return jsonResponse({ ok: true });
      }

      const finishMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/finish$/);
      if (finishMatch && method === 'POST') {
        if (finishMatch[1].length > LIMITS.ROOM_ID_MAX_CHARS) return jsonResponse({ error: '房间不存在' }, 404);
        const current = await userStore.loadUserState(userId);
        const activeChatting = Boolean(current && Array.isArray(current.rooms) && current.rooms.some((r) => r && r.status === 'chatting'));
        if (!activeChatting) return jsonResponse({ error: '当前没有进行中的聊天' }, 409);
        await userStore.setControl(userId, {
          action: 'finish',
          roomId: finishMatch[1],
          ts: Date.now(),
        });
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/reset' && method === 'POST') {
        await limit([['settingsUser', userId], ['settingsIp', await getIpHash()]]);
        if (!(await userStore.acquireLock(userId, 60000))) {
          return jsonResponse({ error: '宠物正在忙，等它忙完再试' }, 409);
        }
        try {
          const initialState = await userStore.loadUserState(userId);
          const { app } = createRuntimeApp(env, initialState);
          await app.reset();
          await userStore.saveUserState(userId, app.serialize());
          await userStore.clearControl(userId).catch(() => {});
          return jsonResponse({ ok: true });
        } finally {
          await userStore.releaseLock(userId).catch(() => {});
        }
      }

      return jsonResponse({ error: '接口不存在' }, 404);
    } catch (err) {
      const status = statusForError(err);
      if (status >= 500) console.error('Worker error:', err && err.stack ? err.stack : err);
      const headers = err && err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : {};
      return jsonResponse({ error: publicErrorMessage(err, status) }, status, headers);
    }
  },
};
