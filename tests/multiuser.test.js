import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { hashPassword, verifyPassword, validateUsername, validatePassword } from '../src/core/auth.js';

const fakeProvider = {
  name: 'fake',
  label: '测试模型',
  async chatOwner({ text }) { return `回声：${text}`; },
  async roomTurn() { return '你好呀'; },
  async summarizeRoom() { return { headline: '测试摘要', points: ['要点'], shared: [], memory: '记住这次聊天' }; },
};

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const line = raw.find((c) => c.startsWith('pet_session='));
  return line ? line.split(';')[0] : '';
}

async function startTestServer(dataDir, extra = {}) {
  const instance = createServer({
    dataDir,
    provider: fakeProvider,
    turnDelayMs: 0,
    maxTurns: 2,
    inviteCode: '',
    ...extra,
  });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  return { ...instance, base: `http://127.0.0.1:${port}`, close: instance.close };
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

test('认证基础：PBKDF2 密码哈希可验证，非法用户名/密码会被拒绝', async () => {
  const stored = await hashPassword('secret123');
  assert.match(stored, /^pbkdf2\$100000\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.equal(await verifyPassword('secret123', stored), true);
  const legacy = await hashPassword('secret123', 'ab'.repeat(16), 120000);
  assert.equal(await verifyPassword('secret123', legacy), true);
  assert.equal(await verifyPassword('wrong', stored), false);
  assert.equal(validateUsername('  Alice_01 '), 'alice_01');
  assert.throws(() => validateUsername('a'), /2～20/);
  assert.throws(() => validatePassword('123'), /至少 6 位/);
});

test('多用户：账号隔离、登录/退出、重启后数据仍在', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-multi-'));
  let srv = await startTestServer(dir, { inviteCode: 'beta-2026' });
  try {
    // 健康检查与 PWA 静态资源无需登录即可访问
    const health = await api(srv.base, '/api/health');
    assert.equal(health.data.ok, true);
    assert.equal(health.data.multiUser, true);
    const manifestRes = await fetch(srv.base + '/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') || '', /manifest\+json/);
    const swRes = await fetch(srv.base + '/sw.js');
    assert.equal(swRes.status, 200);
    const iconRes = await fetch(srv.base + '/icons/icon-192.png');
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type') || '', /image\/png/);

    // 未登录不能访问业务接口
    const unauth = await api(srv.base, '/api/state');
    assert.equal(unauth.res.status, 401);

    // 邀请码校验
    const badInvite = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', password: 'secret123', inviteCode: 'wrong' },
    });
    assert.equal(badInvite.res.status, 403);

    // 注册用户 A
    const regA = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', password: 'secret123', inviteCode: 'beta-2026' },
    });
    assert.equal(regA.res.status, 200);
    assert.equal(regA.data.state.onboarded, false);
    const cookieA = regA.cookie;
    assert.ok(cookieA.startsWith('pet_session='));

    const obA = await api(srv.base, '/api/onboarding', {
      method: 'POST',
      cookie: cookieA,
      body: { petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' },
    });
    assert.equal(obA.data.state.owner.name, '团子');
    const chatA = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: cookieA,
      body: { text: '你好' },
    });
    assert.equal(chatA.res.status, 200);
    assert.equal(chatA.data.reply, '回声：你好');

    // 注册用户 B：完全独立，看不到 A 的宠物和聊天
    const regB = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'bob', password: 'secret456', inviteCode: 'beta-2026' },
    });
    assert.equal(regB.res.status, 200);
    const cookieB = regB.cookie;
    assert.notEqual(cookieB, cookieA);
    assert.equal(regB.data.state.onboarded, false);
    assert.equal(regB.data.state.owner.name, '我的宠物');
    assert.equal(regB.data.state.agents.length, 1);
    assert.equal(regB.data.state.rooms.length, 1);
    assert.ok(!/阿茶|八角|小雾/.test(JSON.stringify(regB.data.state)));
    assert.equal(regB.data.state.chatLog.length, 0);

    const obB = await api(srv.base, '/api/onboarding', {
      method: 'POST',
      cookie: cookieB,
      body: { petName: '豆豆', avatar: '🐰', personality: 'soft', theme: 'cloud', roomName: '豆豆的客厅' },
    });
    assert.equal(obB.data.state.owner.name, '豆豆');
    const stateA = await api(srv.base, '/api/state', { cookie: cookieA });
    assert.equal(stateA.data.owner.name, '团子');
    assert.ok(stateA.data.chatLog.some((m) => m.text === '你好'));

    // 退出后旧 cookie 失效
    const logoutA = await api(srv.base, '/api/auth/logout', { method: 'POST', cookie: cookieA, body: {} });
    assert.equal(logoutA.res.status, 200);
    const afterLogout = await api(srv.base, '/api/state', { cookie: cookieA });
    assert.equal(afterLogout.res.status, 401);

    // 关闭后重启，重新登录仍能恢复 A 的数据
    await srv.close();
    srv = await startTestServer(dir, { inviteCode: 'beta-2026' });
    const loginA = await api(srv.base, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alice', password: 'secret123' },
    });
    assert.equal(loginA.res.status, 200);
    assert.equal(loginA.data.state.owner.name, '团子');
    assert.ok(loginA.data.state.chatLog.some((m) => m.text === '你好'));

    const wrongLogin = await api(srv.base, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alice', password: 'bad-password' },
    });
    assert.equal(wrongLogin.res.status, 401);
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('跨用户串门 + 设置 + 版本接口：B 能搜到并访问 A 的公开房间，A 改宠物资料生效', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-e2e-'));
  const srv = await startTestServer(dir);
  try {
    const regA = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', password: 'secret123' },
    });
    const cookieA = regA.cookie;
    const obA = await api(srv.base, '/api/onboarding', {
      method: 'POST',
      cookie: cookieA,
      body: { petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的深夜书房' },
    });
    assert.equal(obA.data.state.rooms.length, 1);
    assert.equal(obA.data.state.agents.length, 1);

    const regB = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'bob', password: 'secret456' },
    });
    const cookieB = regB.cookie;
    await api(srv.base, '/api/onboarding', {
      method: 'POST',
      cookie: cookieB,
      body: { petName: '豆豆', avatar: '🐰', personality: 'soft', theme: 'cloud', roomName: '豆豆的云朵客厅' },
    });

    // B 搜 room 能发现 A 的公开房间（空搜索也能列出别人的公开房间）
    const all = await api(srv.base, '/api/rooms/search?q=', { cookie: cookieB });
    assert.equal(all.res.status, 200);
    const target = all.data.results.find((r) => r.ownerName === '团子');
    assert.ok(target, '应搜到团子的房间');
    assert.ok(target.id.startsWith('ext:'));
    assert.match(target.id, /:room_/);

    const byTag = await api(srv.base, '/api/rooms/search?q=' + encodeURIComponent('书'), { cookie: cookieB });
    assert.ok(byTag.data.results.some((r) => r.id === target.id));

    // A 自己搜不到自己的房间
    const selfSearch = await api(srv.base, '/api/rooms/search?q=', { cookie: cookieA });
    assert.ok(!selfSearch.data.results.some((r) => r.ownerName === '团子'));

    // B 去 A 的房间串门
    const visit = await api(srv.base, '/api/rooms/' + encodeURIComponent(target.id) + '/visit', {
      method: 'POST',
      cookie: cookieB,
      body: { visitorId: 'whatever' },
    });
    assert.equal(visit.res.status, 200);
    assert.equal(visit.data.roomName, '团子的深夜书房');
    // 等房间聊完
    for (let i = 0; i < 40; i++) {
      const st = await api(srv.base, '/api/state', { cookie: cookieB });
      if (st.data.activeChatting === false && st.data.summary) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const stateB = await api(srv.base, '/api/state', { cookie: cookieB });
    const remoteRoom = stateB.data.rooms.find((r) => r.id === target.id);
    assert.ok(remoteRoom, 'B 的状态里应保留串门过的朋友房间');
    assert.equal(remoteRoom.isRemote, true);
    assert.equal(remoteRoom.ownerName, '团子');
    assert.ok(stateB.data.summary);

    // 自己的主房间不能直接 visit
    const selfVisit = await api(srv.base, '/api/rooms/' + encodeURIComponent(stateB.data.primaryRoomId) + '/visit', {
      method: 'POST',
      cookie: cookieB,
      body: {},
    });
    assert.equal(selfVisit.res.status, 400);

    // 设置页：A 修改宠物资料，房间名和规则同步
    const saved = await api(srv.base, '/api/settings/pet', {
      method: 'POST',
      cookie: cookieA,
      body: { name: '汤圆', avatar: '🦊' },
    });
    assert.equal(saved.res.status, 200);
    assert.equal(saved.data.state.owner.name, '汤圆');
    assert.equal(saved.data.state.owner.avatar, '🦊');
    const primary = saved.data.state.rooms.find((r) => r.id === saved.data.state.primaryRoomId);
    assert.match(primary.name, /汤圆/);
    assert.ok(primary.rules.some((r) => r.includes('汤圆')));
    // B 再次搜索应看到更新后的房间名和房主名
    const again = await api(srv.base, '/api/rooms/search?q=', { cookie: cookieB });
    const updated = again.data.results.find((r) => r.id === target.id);
    assert.equal(updated.ownerName, '汤圆');
    assert.match(updated.name, /汤圆/);

    // 版本接口公开可访问
    const version = await api(srv.base, '/api/app/version');
    assert.equal(version.res.status, 200);
    assert.equal(version.data.versionName, '1.5.1');
    assert.equal(version.data.versionCode, 11);
    assert.ok(version.data.apkUrl.includes('ai-pet-social.apk'));
    assert.match(version.data.apkSha256, /^[0-9a-f]{64}$/);
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('旧单机数据迁移：首个注册账号继承 data/state.json，第二个账号保持全新', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-legacy-'));
  const legacyApp = createApp({ dataDir: dir, persist: true, provider: fakeProvider, turnDelayMs: 0, maxTurns: 2 });
  legacyApp.completeOnboarding({ petName: '老用户宠物', avatar: '🐼', personality: 'chill', theme: 'balcony', roomName: '老房间' });
  legacyApp.flush();

  const srv = await startTestServer(dir);
  try {
    const first = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'owner1', password: 'secret123' },
    });
    assert.equal(first.data.state.onboarded, true);
    assert.equal(first.data.state.owner.name, '老用户宠物');

    const second = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'owner2', password: 'secret123' },
    });
    assert.equal(second.data.state.onboarded, false);
    assert.equal(second.data.state.owner.name, '我的宠物');
    assert.equal(second.data.state.agents.length, 1);
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
