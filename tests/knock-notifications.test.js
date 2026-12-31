import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const line = raw.find((c) => c.startsWith('pet_session='));
  return line ? line.split(';')[0] : '';
}

async function api(base, pathname, { method = 'GET', cookie = '', body } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data, cookie: cookieFrom(res) };
}

async function registerOnboard(base, username, { petName = '团子', avatar = '🐱', theme = 'study' } = {}) {
  const reg = await api(base, '/api/auth/register', { method: 'POST', body: { username, password: 'secret123' } });
  assert.equal(reg.res.status, 200, `register ${username}: ${JSON.stringify(reg.data)}`);
  const ob = await api(base, '/api/onboarding', {
    method: 'POST',
    cookie: reg.cookie,
    body: { petName, avatar, personality: 'curious', theme, roomName: `${petName}的书房` },
  });
  assert.equal(ob.res.status, 200, `onboarding ${username}: ${JSON.stringify(ob.data)}`);
  return { cookie: reg.cookie, userId: reg.data.user.id, state: ob.data.state };
}

function makeProvider({ delayMs = 0 } = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    name: 'spy',
    label: '测试模型',
    async chatOwner() { return '好的呀'; },
    async roomTurn({ agent }) { if (delayMs) await sleep(delayMs); return `${agent.name}：今天聊得真开心`; },
    async summarizeRoom() {
      return { headline: '聊了聊喜欢的书', points: ['交换了喜欢的书'], shared: ['书'], memory: '记住了朋友喜欢书' };
    },
  };
}

async function waitFor(fn, { timeoutMs = 3000, intervalMs = 30 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('waitFor timeout');
}

async function startServer(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-knock-'));
  const instance = createServer({
    dataDir: dir,
    provider: makeProvider({ delayMs: extra.delayMs || 0 }),
    turnDelayMs: 0,
    maxTurns: 2,
    inviteCode: '',
    ...extra,
  });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      await instance.close().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('敲门提醒：别人来串门开始时写入房主提醒，支持查看/设备轮询/标记已读，且不泄露给访客', async () => {
  const srv = await startServer({ delayMs: 150 });
  try {
    const host = await registerOnboard(srv.base, 'hostuser', { petName: '阿茶', avatar: '☁️', theme: 'cloud' });
    const guest = await registerOnboard(srv.base, 'guestuser', { petName: '团子', avatar: '🐱', theme: 'study' });

    const search = await api(srv.base, '/api/rooms/search?q=', { cookie: guest.cookie });
    assert.equal(search.res.status, 200);
    const room = (search.data.results || []).find((r) => r.ownerName === '阿茶');
    assert.ok(room, '访客应该能搜到房主的公开房间');

    const visit = await api(srv.base, `/api/rooms/${encodeURIComponent(room.id)}/visit`, {
      method: 'POST',
      cookie: guest.cookie,
      body: { visitorId: guest.state.ownerAgentId },
    });
    assert.equal(visit.res.status, 200, JSON.stringify(visit.data));

    // 串门请求刚返回时（对话还在进行），房主就应该已经收到“来敲门”提醒
    const hostState = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: host.cookie });
      return st.data.knockUnread > 0 ? st.data : null;
    });
    assert.equal(hostState.knockUnread, 1);
    assert.equal(hostState.notifications.length, 1);
    const notice = hostState.notifications[0];
    assert.equal(notice.visitorName, '团子');
    assert.equal(notice.visitorAvatar, '🐱');
    assert.equal(notice.roomName, '阿茶的书房');
    assert.equal(notice.title, '🐱 团子来敲门啦');
    assert.match(notice.body, /阿茶的书房/);
    assert.equal(notice.unread, true);

    const list = await api(srv.base, '/api/notifications?limit=20', { cookie: host.cookie });
    assert.equal(list.res.status, 200);
    assert.equal(list.data.unread, 1);
    assert.equal(list.data.items[0].id, notice.id);

    // 访客自己看不到房主的敲门提醒
    const guestState = await api(srv.base, '/api/state', { cookie: guest.cookie });
    assert.equal(guestState.data.knockUnread, 0);
    assert.equal((guestState.data.notifications || []).length, 0);

    // 原生后台设备绑定 + 轮询
    const deviceToken = 'a'.repeat(48);
    const bind = await api(srv.base, '/api/notifications/device', {
      method: 'POST',
      cookie: host.cookie,
      body: { token: deviceToken, platform: 'android' },
    });
    assert.equal(bind.res.status, 200);
    const watch = await api(srv.base, '/api/knock-watch', { method: 'POST', body: { token: deviceToken } });
    assert.equal(watch.res.status, 200);
    assert.equal(watch.data.unread, 1);
    assert.equal(watch.data.items[0].id, notice.id);

    const badWatch = await api(srv.base, '/api/knock-watch', { method: 'POST', body: { token: 'b'.repeat(48) } });
    assert.equal(badWatch.res.status, 401);

    // 标记已读后 unread 清零，设备轮询也不再返回
    const read = await api(srv.base, '/api/notifications/read', { method: 'POST', cookie: host.cookie, body: {} });
    assert.equal(read.res.status, 200);
    assert.equal(read.data.unread, 0);
    const afterState = await api(srv.base, '/api/state', { cookie: host.cookie });
    assert.equal(afterState.data.knockUnread, 0);
    assert.equal(afterState.data.notifications[0].unread, false);
    const watchAfter = await api(srv.base, '/api/knock-watch', { method: 'POST', body: { token: deviceToken } });
    assert.equal(watchAfter.data.unread, 0);
    assert.equal(watchAfter.data.items.length, 0);

    // 注销设备后不能继续轮询
    const revoke = await api(srv.base, '/api/notifications/device/revoke', {
      method: 'POST',
      cookie: host.cookie,
      body: { token: deviceToken },
    });
    assert.equal(revoke.res.status, 200);
    const watchRevoked = await api(srv.base, '/api/knock-watch', { method: 'POST', body: { token: deviceToken } });
    assert.equal(watchRevoked.res.status, 401);

    // 等串门结束，确认回执也正常写入（同一 visitId 不重复产生第二条敲门提醒）
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: host.cookie });
      return (st.data.visits || []).some((v) => v.role === 'host');
    });
    const finalState = await api(srv.base, '/api/state', { cookie: host.cookie });
    assert.equal((finalState.data.notifications || []).length, 1);
  } finally {
    await srv.close();
  }
});

test('敲门提醒：暂不接待返回 403 时不写入提醒；schema 含提醒表与索引', async () => {
  const srv = await startServer();
  try {
    const host = await registerOnboard(srv.base, 'closedhost', { petName: '阿茶', theme: 'cloud' });
    const guest = await registerOnboard(srv.base, 'guest2', { petName: '团子', theme: 'study' });
    const search = await api(srv.base, '/api/rooms/search?q=', { cookie: guest.cookie });
    const room = (search.data.results || []).find((r) => r.ownerName === '阿茶');
    assert.ok(room);
    const closed = await api(srv.base, '/api/settings/room', {
      method: 'POST',
      cookie: host.cookie,
      body: { admission: 'closed' },
    });
    assert.equal(closed.res.status, 200);
    const visit = await api(srv.base, `/api/rooms/${encodeURIComponent(room.id)}/visit`, {
      method: 'POST',
      cookie: guest.cookie,
      body: { visitorId: guest.state.ownerAgentId },
    });
    assert.equal(visit.res.status, 403);
    const state = await api(srv.base, '/api/state', { cookie: host.cookie });
    assert.equal(state.data.knockUnread, 0);
    assert.equal((state.data.notifications || []).length, 0);

    const schema = fs.readFileSync(path.resolve('db/schema.sql'), 'utf8');
    assert.match(schema, /CREATE TABLE IF NOT EXISTS knock_notifications/);
    assert.match(schema, /CREATE TABLE IF NOT EXISTS notification_devices/);
    assert.match(schema, /idx_knock_notifications_user_unread/);
    const migration = fs.readFileSync(path.resolve('db/migrations/20261231-knock-notifications.sql'), 'utf8');
    assert.match(migration, /CREATE TABLE IF NOT EXISTS notification_devices/);
  } finally {
    await srv.close();
  }
});
