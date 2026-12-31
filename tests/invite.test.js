import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { JsonUserStore } from '../src/store/user-store.js';
import {
  DEFAULT_INVITE_MAX_USES,
  buildInviteShareContent,
  classifyRegistrationInvite,
  generateInviteCode,
  inviteCodeProblem,
  inviteMaxUses,
  isValidPersonalInviteCode,
  normalizeInviteCode,
  publicInviteInfo,
} from '../src/core/invite.js';
import { resolveDailyQuota } from '../src/core/quota.js';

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

async function register(base, username, inviteCode) {
  return api(base, '/api/auth/register', {
    method: 'POST',
    body: { username, password: 'secret123', ...(inviteCode !== undefined ? { inviteCode } : {}) },
  });
}

test('邀请码纯函数：8 位无易混字符、格式校验、总码优先与额度解析默认值', () => {
  for (let i = 0; i < 30; i += 1) {
    const code = generateInviteCode();
    assert.equal(code.length, 8);
    assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    assert.equal(isValidPersonalInviteCode(code), true);
    assert.equal(isValidPersonalInviteCode(code.toLowerCase()), true);
  }
  assert.equal(normalizeInviteCode(' abcd-2345 '), 'ABCD2345');
  assert.equal(isValidPersonalInviteCode('ABCD234'), false);
  assert.equal(isValidPersonalInviteCode('ABCDI234'), false);
  assert.deepEqual(classifyRegistrationInvite({ provided: ' beta-2026 ', master: 'beta-2026' }), { kind: 'master', code: 'beta-2026' });
  assert.deepEqual(classifyRegistrationInvite({ provided: 'abcd-2345', master: 'beta-2026' }), { kind: 'personal', code: 'ABCD2345' });
  assert.deepEqual(classifyRegistrationInvite({ provided: '', master: 'beta-2026' }), { kind: 'missing', code: '' });
  assert.deepEqual(classifyRegistrationInvite({ provided: 'wrong', master: 'beta-2026' }), { kind: 'invalid', code: 'WRONG' });
  assert.deepEqual(classifyRegistrationInvite({ provided: '', master: '' }), { kind: 'none', code: '' });

  assert.equal(inviteMaxUses({}), DEFAULT_INVITE_MAX_USES);
  assert.equal(inviteMaxUses({ INVITE_MAX_USES: '2' }), 2);
  assert.equal(inviteMaxUses({ INVITE_MAX_USES: '0' }), 1);
  assert.equal(inviteMaxUses({ INVITE_MAX_USES: '999' }), 50);
  assert.equal(inviteMaxUses({ INVITE_MAX_USES: 'abc' }), DEFAULT_INVITE_MAX_USES);

  const row = { code: 'ABCD2345', ownerUserId: 'usr_owner', maxUses: 2, usedCount: 1, active: 1, expiresAt: null };
  assert.equal(inviteCodeProblem(row), '');
  assert.equal(inviteCodeProblem({ ...row, usedCount: 2 }), 'used_up');
  assert.equal(inviteCodeProblem({ ...row, active: 0 }), 'inactive');
  assert.equal(inviteCodeProblem({ ...row, expiresAt: '2020-01-01T00:00:00.000Z' }), 'expired');
  const info = publicInviteInfo(row, { baseUrl: 'https://invite.test/app', now: Date.now() });
  assert.equal(info.code, 'ABCD2345');
  assert.equal(info.remaining, 1);
  assert.equal(info.available, true);
  assert.equal(info.shareUrl, 'https://invite.test/?invite=ABCD2345');
  assert.match(info.shareText, /邀请码：ABCD2345/);
  assert.match(info.shareText, /https:\/\/invite\.test\/\?invite=ABCD2345/);
  assert.deepEqual(buildInviteShareContent({ code: 'ABCD2345', baseUrl: 'https://invite.test' }).shareUrl, 'https://invite.test/?invite=ABCD2345');

  assert.deepEqual(resolveDailyQuota({}), { chatCount: 80, roomTurns: 12 });
  assert.deepEqual(resolveDailyQuota({ CHAT_DAILY_LIMIT: '100', ROOM_DAILY_LIMIT: '20' }), { chatCount: 100, roomTurns: 20 });
});

test('内测邀请码：懒生成专属码、分享链接、个人码注册绑定、次数耗尽与总码兜底', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-invite-'));
  const srv = await startTestServer(dir, {
    inviteCode: 'beta-2026',
    env: { INVITE_MAX_USES: '2', PUBLIC_APP_URL: 'https://invite.test' },
  });
  try {
    const unauth = await api(srv.base, '/api/invite/me');
    assert.equal(unauth.res.status, 401);

    assert.equal((await register(srv.base, 'noinvite')).res.status, 403);
    assert.equal((await register(srv.base, 'badinvite', 'NOTEXIST')).res.status, 403);

    const alice = await register(srv.base, 'alice', 'beta-2026');
    assert.equal(alice.res.status, 200);
    assert.equal(alice.data.user.username, 'alice');
    const aliceId = alice.data.user.id;

    const inviteA = await api(srv.base, '/api/invite/me', { cookie: alice.cookie });
    assert.equal(inviteA.res.status, 200);
    assert.equal(inviteA.data.ok, true);
    const codeA = inviteA.data.invite.code;
    assert.match(codeA, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    assert.equal(inviteA.data.invite.maxUses, 2);
    assert.equal(inviteA.data.invite.usedCount, 0);
    assert.equal(inviteA.data.invite.remaining, 2);
    assert.equal(inviteA.data.invite.available, true);
    assert.equal(inviteA.data.invite.shareUrl, `https://invite.test/?invite=${codeA}`);

    // 同一用户再次请求拿到同一个码
    const inviteA2 = await api(srv.base, '/api/invite/me', { cookie: alice.cookie });
    assert.equal(inviteA2.data.invite.code, codeA);

    // 个人码大小写/连字符视为同一个码
    const friendlyCode = `${codeA.slice(0, 4).toLowerCase()}-${codeA.slice(4).toLowerCase()}`;
    const bob = await register(srv.base, 'bob', friendlyCode);
    assert.equal(bob.res.status, 200);
    const bobId = bob.data.user.id;
    const bobBinding = await srv.userStore.getInviteBinding(bobId);
    assert.equal(bobBinding.inviterUserId, aliceId);
    assert.equal(bobBinding.inviteCode, codeA);
    const afterBob = await api(srv.base, '/api/invite/me', { cookie: alice.cookie });
    assert.equal(afterBob.data.invite.usedCount, 1);
    assert.equal(afterBob.data.invite.remaining, 1);

    // 其他用户只看到自己的码，不会拿到 alice 的码
    const inviteB = await api(srv.base, '/api/invite/me', { cookie: bob.cookie });
    assert.equal(inviteB.res.status, 200);
    assert.notEqual(inviteB.data.invite.code, codeA);
    assert.equal(inviteB.data.invite.usedCount, 0);

    // 用户名重复不消耗邀请码次数
    const duplicate = await register(srv.base, 'bob', codeA);
    assert.equal(duplicate.res.status, 409);
    const stillOne = await srv.userStore.findInviteCodeByCode(codeA);
    assert.equal(stillOne.usedCount, 1);

    // 第二个被邀请人成功，次数用满
    const charlie = await register(srv.base, 'charlie', codeA);
    assert.equal(charlie.res.status, 200);
    assert.equal((await srv.userStore.findInviteCodeByCode(codeA)).usedCount, 2);
    const usedUp = await api(srv.base, '/api/invite/me', { cookie: alice.cookie });
    assert.equal(usedUp.data.invite.usedCount, 2);
    assert.equal(usedUp.data.invite.remaining, 0);
    assert.equal(usedUp.data.invite.available, false);

    // 用满后不能再用，也不占用新用户名；总码仍可作为管理员兜底
    const dave = await register(srv.base, 'dave', codeA);
    assert.equal(dave.res.status, 403);
    assert.equal(dave.data.error, '邀请码不正确');
    const daveWithMaster = await register(srv.base, 'dave', 'beta-2026');
    assert.equal(daveWithMaster.res.status, 200);
    assert.equal(await srv.userStore.getInviteBinding(daveWithMaster.data.user.id), null);

    // 持久化到 invites.json，新实例重启后仍能读到邀请码与绑定关系
    const reopened = new JsonUserStore({ dataDir: dir });
    const persistedCode = await reopened.findInviteCodeByCode(codeA);
    assert.equal(persistedCode.ownerUserId, aliceId);
    assert.equal(persistedCode.usedCount, 2);
    const persistedBinding = await reopened.getInviteBinding(bobId);
    assert.equal(persistedBinding.inviterUserId, aliceId);
  } finally {
    await srv.close();
  }
});

test('内测邀请码并发注册：同一邀请码限额 2 次时并发 5 个请求只成功 2 个', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-invite-race-'));
  const srv = await startTestServer(dir, {
    inviteCode: 'beta-2026',
    env: { INVITE_MAX_USES: '2', PUBLIC_APP_URL: 'https://invite.test' },
  });
  try {
    const owner = await register(srv.base, 'owner', 'beta-2026');
    assert.equal(owner.res.status, 200);
    const invite = await api(srv.base, '/api/invite/me', { cookie: owner.cookie });
    const code = invite.data.invite.code;
    const results = await Promise.all(
      ['guest1', 'guest2', 'guest3', 'guest4', 'guest5'].map((name) => register(srv.base, name, code)),
    );
    const okCount = results.filter((r) => r.res.status === 200).length;
    const denied = results.filter((r) => r.res.status === 403 && r.data.error === '邀请码不正确').length;
    assert.equal(okCount, 2);
    assert.equal(denied, 3);
    const row = await srv.userStore.findInviteCodeByCode(code);
    assert.equal(row.usedCount, 2);
    assert.equal(srv.userStore.inviteBindings.filter((b) => b.inviteCode === code).length, 2);
    // 未被接受的用户名仍可正常使用总码注册
    const rejectedNames = ['guest1', 'guest2', 'guest3', 'guest4', 'guest5'].filter((name, idx) => results[idx].res.status === 403);
    assert.ok(rejectedNames.length === 3);
    const retry = await register(srv.base, rejectedNames[0], 'beta-2026');
    assert.equal(retry.res.status, 200);
  } finally {
    await srv.close();
  }
});

test('开放模式兼容：本地未配置邀请码时仍可不填注册，也可填写有效个人邀请码建立绑定', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-invite-open-'));
  const srv = await startTestServer(dir, {
    inviteCode: '',
    env: { INVITE_MAX_USES: '5', PUBLIC_APP_URL: 'https://invite.test' },
  });
  try {
    const openUser = await register(srv.base, 'openuser');
    assert.equal(openUser.res.status, 200);
    assert.equal(await srv.userStore.getInviteBinding(openUser.data.user.id), null);
    const invite = await api(srv.base, '/api/invite/me', { cookie: openUser.cookie });
    const invited = await register(srv.base, 'invited', invite.data.invite.code);
    assert.equal(invited.res.status, 200);
    const binding = await srv.userStore.getInviteBinding(invited.data.user.id);
    assert.equal(binding.inviterUserId, openUser.data.user.id);
    // 开放模式下若显式填了无效邀请码，仍然明确拒绝
    const bad = await register(srv.base, 'badopen', 'INVALID');
    assert.equal(bad.res.status, 403);
  } finally {
    await srv.close();
  }
});

test('邀请码接线：schema/迁移、D1/Worker/前端关键入口齐全且不破坏邀请制', () => {
  const root = process.cwd();
  const schema = fs.readFileSync(path.join(root, 'db/schema.sql'), 'utf8');
  const migration = fs.readFileSync(path.join(root, 'db/migrations/20261231-invite-beta.sql'), 'utf8');
  const d1 = fs.readFileSync(path.join(root, 'src/store/d1-user-store.js'), 'utf8');
  const worker = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const wrangler = fs.readFileSync(path.join(root, 'wrangler.toml'), 'utf8');

  for (const sql of [schema, migration]) {
    assert.match(sql, /invite_codes/);
    assert.match(sql, /owner_user_id/);
    assert.match(sql, /invite_bindings/);
    assert.match(sql, /inviter_user_id/);
    assert.match(sql, /invitee_user_id/);
  }
  assert.match(d1, /findInviteCodeByOwner/);
  assert.match(d1, /createInviteCode/);
  assert.match(d1, /getInviteBinding/);
  assert.match(d1, /invite_bindings/);
  assert.match(worker, /'\/api\/invite\/me'/);
  assert.match(worker, /classifyRegistrationInvite/);
  assert.match(worker, /ensureInviteForUser/);
  assert.match(worker, /resolveDailyQuota\(env\)/);
  assert.match(server, /'\/api\/invite\/me'/);
  assert.match(server, /ensureInviteForUser/);
  assert.match(html, /id="shareInviteBtn"/);
  assert.match(html, /id="settingsInviteHint"/);
  assert.match(html, /id="authInviteHint"/);
  assert.match(appJs, /captureInviteFromUrl/);
  assert.match(appJs, /shareInviteApp/);
  assert.match(appJs, /AppShare/);
  assert.match(appJs, /navigator\.share/);
  assert.match(appJs, /clearInviteFromUrl/);
  assert.match(wrangler, /PUBLIC_APP_URL = "https:\/\/ai-pet-social\.pages\.dev"/);
  assert.match(wrangler, /INVITE_MAX_USES = "5"/);
  // 邀请制仍开启的总码逻辑保留
  assert.match(worker, /inviteRequired: Boolean\(String\(env\.INVITE_CODE \|\| ''\)\.trim\(\)\)/);
  assert.match(server, /inviteRequired: Boolean\(String\(inviteCode \|\| ''\)\.trim\(\)\)/);
});
