import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { JsonUserStore } from '../src/store/user-store.js';
import { buildVisitReceipts, parseVisitRow, publicVisit } from '../src/core/visit-receipts.js';
import {
  buildDailyCandidates,
  buildHomeDaily,
  chooseDailyRoom,
  computeCompanionDays,
  shanghaiDay,
  shouldPauseAutoVisit,
} from '../src/core/daily.js';
import { createApp } from '../src/app.js';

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

async function registerOnboard(base, username, { petName = '团子', theme = 'study', roomName = '' } = {}) {
  const reg = await api(base, '/api/auth/register', { method: 'POST', body: { username, password: 'secret123' } });
  assert.equal(reg.res.status, 200, `register ${username}: ${JSON.stringify(reg.data)}`);
  const ob = await api(base, '/api/onboarding', {
    method: 'POST',
    cookie: reg.cookie,
    body: {
      petName,
      avatar: '🐱',
      personality: 'curious',
      theme,
      roomName: roomName || `${petName}的书房`,
    },
  });
  assert.equal(ob.res.status, 200, `onboarding ${username}: ${JSON.stringify(ob.data)}`);
  return { cookie: reg.cookie, userId: reg.data.user.id, state: ob.data.state };
}

function makeSpyProvider() {
  const calls = { chatOwner: 0, roomTurn: 0, summarizeRoom: 0 };
  const provider = {
    name: 'spy',
    label: '测试模型',
    async chatOwner() {
      calls.chatOwner += 1;
      return '好的呀';
    },
    async roomTurn({ agent }) {
      calls.roomTurn += 1;
      return `${agent.name}：今天聊得真开心`;
    },
    async summarizeRoom() {
      calls.summarizeRoom += 1;
      return { headline: '聊了聊喜欢的书', points: ['交换了喜欢的书'], shared: ['书'], memory: '记住了朋友喜欢书' };
    },
  };
  return { provider, calls };
}

async function startTestServer(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-daily-'));
  const { provider, calls } = extra.provider ? { provider: extra.provider, calls: null } : makeSpyProvider();
  const serverExtra = { ...extra };
  delete serverExtra.provider;
  const instance = createServer({
    dataDir: dir,
    provider,
    turnDelayMs: 0,
    maxTurns: 2,
    inviteCode: '',
    ...serverExtra,
  });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    dir,
    calls,
    provider,
    close: async () => {
      await instance.close().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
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

test('回执幂等、按用户裁剪 30 条、归属权限与隐私字段', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-receipt-'));
  try {
    const store = new JsonUserStore({ dataDir: dir });
    const payload = {
      visitId: 'v_test_1',
      hostUserId: 'usr_host',
      visitorUserId: 'usr_guest',
      hostAgent: { name: '测试豆', avatar: '🐱' },
      visitorAgent: { name: '汤圆', avatar: '🐰' },
      roomId: 'ext:usr_host:room_1',
      roomName: '测试豆的云朵客厅',
      summary: { headline: '聊了聊天气', points: ['天气晴'], shared: ['茶'], memory: '记住了测试豆' },
      notes: [{ text: '喜欢雨天', byName: '测试豆', ts: '2026-12-31T00:00:00.000Z' }],
      createdAt: '2026-12-31T00:00:01.000Z',
    };
    const rows = buildVisitReceipts(payload);
    assert.equal(rows.length, 2);
    // 重复写入不重复插入
    await store.insertVisitReceipt(rows[0]);
    await store.insertVisitReceipt(rows[0]);
    await store.insertVisitReceipt(rows[1]);
    await store.insertVisitReceipt(rows[1]);
    const hostList = await store.listVisits('usr_host', 50);
    const guestList = await store.listVisits('usr_guest', 50);
    assert.equal(hostList.length, 1);
    assert.equal(guestList.length, 1);

    // 隐私边界：只有摘要、共享笔记、公开名片，不带 transcript / 个人记忆
    const publicHost = publicVisit(hostList[0], 'usr_host');
    assert.equal(publicHost.role, 'host');
    assert.equal(publicHost.visitorName, '汤圆');
    assert.equal(publicHost.hostName, '测试豆');
    assert.deepEqual(publicHost.notes.map((n) => n.text), ['喜欢雨天']);
    assert.ok(!('transcript' in publicHost));
    assert.ok(!('personal' in publicHost));
    assert.ok(!JSON.stringify(publicHost).includes('personal'));
    assert.ok(!JSON.stringify(publicHost).includes('transcript'));
    const rawRow = JSON.stringify(parseVisitRow(hostList[0]));
    assert.ok(!rawRow.includes('transcript'));

    // 归属权限：别人不能标记我的回执，属于自己的可以已读且两视角独立
    assert.equal(await store.markVisitRead(rows[0].id, 'usr_other'), null);
    assert.equal(await store.markVisitRead(rows[0].id, 'usr_guest'), null);
    const readHost = await store.markVisitRead(rows[0].id, 'usr_host');
    assert.ok(readHost.readAt);
    assert.equal((await store.listVisits('usr_guest', 50))[0].readAt, null);
    const readGuest = await store.markVisitRead(rows[1].id, 'usr_guest');
    assert.ok(readGuest.readAt);

    // 每用户裁剪到最近 30 条（按时间新的保留）
    for (let i = 0; i < 35; i += 1) {
      const at = new Date(Date.parse('2027-01-01T00:00:00.000Z') + i * 1000).toISOString();
      const batch = buildVisitReceipts({
        ...payload,
        visitId: `v_trim_${i}`,
        createdAt: at,
      });
      await store.insertVisitReceipt(batch[0]);
    }
    const trimmed = await store.listVisits('usr_host', 50);
    assert.equal(trimmed.length, 30);
    const ids = trimmed.map((r) => r.id);
    assert.ok(ids.includes('visit:v_trim_34:host'));
    assert.ok(!ids.includes('visit:v_trim_0:host'));
    assert.ok(!ids.includes('visit:v_test_1:host'));
    // 其他用户不受影响
    assert.equal((await store.listVisits('usr_guest', 50)).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('串门结束写回执：房主访客各一条、不改房主 user_states、归属已读独立', async () => {
  const srv = await startTestServer({ maxTurns: 6 });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const bobby = await registerOnboard(srv.base, 'bobby', { petName: '汤圆', theme: 'study', roomName: '汤圆的书房' });
    await api(srv.base, '/api/chat', { method: 'POST', cookie: bobby.cookie, body: { text: '只想告诉主人的秘密：ABCDEFG' } });

    const hostStatePath = path.join(srv.dir, 'users', `${alice.userId}.json`);
    const hostStateBefore = fs.readFileSync(hostStatePath, 'utf8');
    const roomId = `ext:${alice.userId}:${alice.state.primaryRoomId}`;
    const visit = await api(srv.base, `/api/rooms/${encodeURIComponent(roomId)}/visit`, {
      method: 'POST',
      cookie: bobby.cookie,
      body: {},
    });
    assert.equal(visit.res.status, 200, JSON.stringify(visit.data));

    // 等串门结束并写回执
    const hostVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host');
      return list.length ? list : null;
    });
    const hostReceipt = hostVisits[0];
    assert.equal(hostReceipt.unread, true);
    assert.equal(hostReceipt.friendName, '汤圆');
    assert.ok(hostReceipt.summary.headline.includes('聊了聊') || hostReceipt.summary.headline.length > 0);
    assert.ok(hostReceipt.notes.length >= 1, '应带上本场串门的共享笔记');
    assert.ok(!JSON.stringify(hostReceipt).includes('ABCDEFG'), '回执不能带访客个人记忆');

    const guestSt = await api(srv.base, '/api/state', { cookie: bobby.cookie });
    const guestReceipt = (guestSt.data.visits || []).find((v) => v.role === 'visitor');
    assert.ok(guestReceipt);
    assert.equal(guestReceipt.roomName, '测试豆的云朵客厅');
    assert.equal(guestReceipt.hostName, '测试豆');
    assert.equal(guestReceipt.unread, true);

    // 房主 user_states 文件不被回执写入改动
    assert.equal(fs.readFileSync(hostStatePath, 'utf8'), hostStateBefore);

    // 归属权限：访客不能标记房主的回执，房主可标记自己的；两边已读互不影响
    const deny = await api(srv.base, `/api/visits/${encodeURIComponent(hostReceipt.id)}/read`, {
      method: 'POST',
      cookie: bobby.cookie,
      body: {},
    });
    assert.equal(deny.res.status, 404);
    const okRead = await api(srv.base, `/api/visits/${encodeURIComponent(hostReceipt.id)}/read`, {
      method: 'POST',
      cookie: alice.cookie,
      body: {},
    });
    assert.equal(okRead.res.status, 200);
    assert.ok(okRead.data.visit.readAt);
    const guestSt2 = await api(srv.base, '/api/state', { cookie: bobby.cookie });
    assert.ok(guestSt2.data.visits.find((v) => v.role === 'visitor').unread, '房主已读不应影响访客视角');
  } finally {
    await srv.close();
  }
});

test('每日动态纯规则：自然日、暂停、陪伴天数、选房（标签重合、24h 排除、暂不接待）', () => {
  assert.equal(shanghaiDay('2026-12-31T15:59:59Z'), '2026-12-31');
  assert.equal(shanghaiDay('2026-12-31T16:00:00Z'), '2027-01-01');
  assert.equal(shouldPauseAutoVisit({ lastOpenedDay: '2027-01-01', today: '2027-01-05' }), true);
  assert.equal(shouldPauseAutoVisit({ lastOpenedDay: '2027-01-01', today: '2027-01-04' }), false);
  assert.equal(shouldPauseAutoVisit({ lastOpenedDay: '', today: '2027-01-05' }), false);
  assert.equal(computeCompanionDays('2026-12-30T02:00:00Z', Date.parse('2027-01-01T02:00:00Z')), 3);
  assert.equal(computeCompanionDays('2026-12-31T02:00:00Z', Date.parse('2026-12-31T10:00:00Z')), 1);

  const now = Date.parse('2027-01-01T04:00:00Z');
  const candidates = [
    { roomId: 'r_low', roomName: '低重合', hostName: 'A', admission: 'knock', tags: ['茶'], lastActiveAt: '2027-01-01T03:00:00Z' },
    { roomId: 'r_high_recent', roomName: '刚去过', hostName: 'B', admission: 'open', tags: ['书', '音乐', '夜聊'], lastActiveAt: '2027-01-01T03:30:00Z' },
    { roomId: 'r_closed', roomName: '暂不接待', hostName: 'C', admission: 'closed', tags: ['书', '音乐', '夜聊', '安静'], lastActiveAt: '2027-01-01T03:40:00Z' },
    { roomId: 'r_high_ok', roomName: '高重合', hostName: 'D', admission: 'knock', tags: ['书', '音乐', '夜聊', '安静'], lastActiveAt: '2026-12-31T20:00:00Z' },
  ];
  const visits = [{ roomId: 'r_high_recent', createdAt: new Date(now - 60 * 60 * 1000).toISOString() }];
  const picked = chooseDailyRoom({ ownTags: ['书', '音乐', '夜聊', '安静'], candidates, visits, now });
  assert.equal(picked.roomId, 'r_high_ok');
  // 超过 24 小时可以去
  const pickedLater = chooseDailyRoom({
    ownTags: ['书', '音乐', '夜聊', '安静'],
    candidates: candidates.filter((c) => c.roomId === 'r_high_recent'),
    visits: [{ roomId: 'r_high_recent', createdAt: new Date(now - 25 * 60 * 60 * 1000).toISOString() }],
    now,
  });
  assert.equal(pickedLater.roomId, 'r_high_recent');
  // 无房返回 null
  assert.equal(chooseDailyRoom({ ownTags: ['书'], candidates: [], visits: [], now }), null);

  // 候选构建：排除自己、未 onboarding、私密/不可见房间
  const a = createApp({ persist: false });
  a.completeOnboarding({ petName: '小书', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '小书的书房' });
  const stateA = a.serialize();
  const stateB = JSON.parse(JSON.stringify(stateA));
  stateB.ownerAgentId = 'agent_b';
  stateB.agents = stateB.agents.map((x) => ({ ...x, id: x.id === stateA.ownerAgentId ? 'agent_b' : x.id }));
  stateB.rooms[0].ownerAgentId = 'agent_b';
  stateB.rooms[0].visibility = 'private';
  const built = buildDailyCandidates([{ userId: 'usr_a', state: stateA }, { userId: 'usr_b', state: stateB }], { excludeUserId: 'usr_a' });
  assert.equal(built.length, 0, '自己与私密房间不应进入候选');
  const builtSelf = buildDailyCandidates([{ userId: 'usr_a', state: stateA }], { excludeUserId: 'usr_other' });
  assert.equal(builtSelf.length, 1);
  assert.equal(builtSelf[0].roomId, `ext:usr_a:${stateA.rooms[0].id}`);
});

test('每日动态：无房降级不调模型、同一天幂等、不占手动串门限流、选房优先标签重合并写回执', async () => {
  const clock = { now: Date.parse('2026-12-31T04:00:00Z') };
  const srv = await startTestServer({ now: () => clock.now });
  try {
    // 只有自己：无房可去 → 今天在家，不调模型
    const alice = await registerOnboard(srv.base, 'alice', { petName: '小书', theme: 'study', roomName: '小书的书房' });
    const first = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(first.res.status, 200);
    assert.equal(first.data.ok, true);
    assert.equal(first.data.daily.status, 'home');
    assert.equal(first.data.daily.day, '2026-12-31');
    assert.equal(srv.calls.roomTurn, 0);
    assert.equal(srv.calls.summarizeRoom, 0);
    const again = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(again.data.daily.happenedAt, first.data.daily.happenedAt);
    assert.equal(srv.calls.roomTurn, 0);
  } finally {
    await srv.close();
  }

  const clock2 = { now: Date.parse('2026-12-31T04:00:00Z') };
  const srv2 = await startTestServer({
    now: () => clock2.now,
    env: {
      RATE_LIMITS_JSON: JSON.stringify({
        visitUser: { limit: 1, windowMs: 60000 },
        visitIp: { limit: 100, windowMs: 60000 },
      }),
    },
  });
  try {
    const alice = await registerOnboard(srv2.base, 'alice', { petName: '小书', theme: 'study', roomName: '小书的书房' });
    // 云朵房间标签只重合「音乐」；同主题书房重合度更高
    const cloud = await registerOnboard(srv2.base, 'cloudy', { petName: '小云', theme: 'cloud', roomName: '小云的云朵客厅' });
    const study = await registerOnboard(srv2.base, 'study', { petName: '阿书', theme: 'study', roomName: '阿书的书房' });
    assert.ok(cloud.userId && study.userId);

    const daily = await api(srv2.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(daily.res.status, 200);
    assert.equal(daily.data.daily.status, 'visited');
    assert.equal(daily.data.daily.hostName, '阿书', '应优先选标签重合度更高的房间');
    assert.equal(daily.data.daily.roomName, '阿书的书房');
    assert.ok(daily.data.daily.summary.headline);
    assert.ok(srv2.calls.roomTurn > 0);

    // 同一天再次请求：幂等，不重复出门
    const turnsAfterFirst = srv2.calls.roomTurn;
    const sameDay = await api(srv2.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(sameDay.data.skipped, 'done');
    assert.equal(sameDay.data.daily.happenedAt, daily.data.daily.happenedAt);
    assert.equal(srv2.calls.roomTurn, turnsAfterFirst);

    // /api/state 带今日动态、陪伴天数和回执；房主访客簿也有
    const stA = await api(srv2.base, '/api/state', { cookie: alice.cookie });
    assert.equal(stA.data.daily.status, 'visited');
    assert.equal(stA.data.owner.companionDays, 1);
    assert.ok((stA.data.visits || []).some((v) => v.role === 'visitor' && v.roomName === '阿书的书房'));
    const stHost = await api(srv2.base, '/api/state', { cookie: study.cookie });
    assert.ok((stHost.data.visits || []).some((v) => v.role === 'host' && v.friendName === '小书'));

    // 手动串门限流 visitUser=1：每日动态不占次数，手动第一次仍 200；等它空闲后第二次才 429
    const roomId = `ext:${study.userId}:${study.state.primaryRoomId}`;
    const manual1 = await api(srv2.base, `/api/rooms/${encodeURIComponent(roomId)}/visit`, {
      method: 'POST',
      cookie: alice.cookie,
      body: {},
    });
    assert.equal(manual1.res.status, 200, JSON.stringify(manual1.data));
    await waitFor(async () => {
      const st = await api(srv2.base, '/api/state', { cookie: alice.cookie });
      return st.data.activeChatting ? null : true;
    });
    const manual2 = await api(srv2.base, `/api/rooms/${encodeURIComponent(roomId)}/visit`, {
      method: 'POST',
      cookie: alice.cookie,
      body: {},
    });
    assert.equal(manual2.res.status, 429);
  } finally {
    await srv2.close();
  }
});

test('每日动态：开关关闭不触发；连续 3 天未打开暂停、当天幂等不烧 token、次日恢复', async () => {
  const clock = { now: Date.parse('2026-12-31T04:00:00Z') };
  const srv = await startTestServer({ now: () => clock.now });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '小书', theme: 'study', roomName: '小书的书房' });
    await registerOnboard(srv.base, 'bobby', { petName: '小豆', theme: 'study', roomName: '小豆的书房' });

    // 开关关闭：不发车、不调模型
    const pref = await api(srv.base, '/api/settings/preferences', {
      method: 'POST',
      cookie: alice.cookie,
      body: { autoVisit: false },
    });
    assert.equal(pref.res.status, 200);
    assert.equal(pref.data.state.settings.autoVisit, false);
    const disabled = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(disabled.data.skipped, 'disabled');
    assert.equal(disabled.data.daily, null);
    assert.equal(srv.calls.roomTurn, 0);
    const stOff = await api(srv.base, '/api/state', { cookie: alice.cookie });
    assert.equal(stOff.data.settings.autoVisit, false);

    // 打开开关：当天正常出门
    await api(srv.base, '/api/settings/preferences', { method: 'POST', cookie: alice.cookie, body: { autoVisit: true } });
    const day1 = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(day1.data.daily.status, 'visited');
    const turnsDay1 = srv.calls.roomTurn;
    assert.ok(turnsDay1 > 0);

    // 连续 3 天未打开（相差 4 天）：当天暂停自动串门，不调模型，落一条「今天在家」
    clock.now = Date.parse('2027-01-04T04:00:00Z');
    const paused = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(paused.data.skipped, 'paused');
    assert.equal(paused.data.daily.status, 'home');
    assert.equal(paused.data.daily.reason, 'paused');
    assert.equal(srv.calls.roomTurn, turnsDay1);
    // 同一天重复请求仍幂等，不会绕开暂停
    const pausedAgain = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(pausedAgain.data.skipped, 'done');
    assert.equal(srv.calls.roomTurn, turnsDay1);

    // 次日恢复自动串门
    clock.now = Date.parse('2027-01-05T04:00:00Z');
    const resumed = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(resumed.data.daily.status, 'visited');
    assert.ok(srv.calls.roomTurn > turnsDay1);
  } finally {
    await srv.close();
  }
});

test('体验修复关键逻辑：无会话召回/收尾被拒绝；前端关键修复点存在', async () => {
  const srv = await startTestServer();
  try {
    const alice = await registerOnboard(srv.base, 'alice');
    const roomId = alice.state.primaryRoomId;
    const recall = await api(srv.base, `/api/rooms/${encodeURIComponent(roomId)}/recall`, {
      method: 'POST',
      cookie: alice.cookie,
      body: {},
    });
    assert.equal(recall.res.status, 409);
    assert.match(recall.data.error, /没有进行中/);
    const finish = await api(srv.base, `/api/rooms/${encodeURIComponent(roomId)}/finish`, {
      method: 'POST',
      cookie: alice.cookie,
      body: {},
    });
    assert.equal(finish.res.status, 409);

    const health = await api(srv.base, '/api/health');
    assert.equal(health.data.inviteRequired, false);
  } finally {
    await srv.close();
  }

  const root = process.cwd();
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
  const schema = fs.readFileSync(path.join(root, 'db/schema.sql'), 'utf8');
  // ① 访客簿 / 带回的纸条 / 朋友子页
  assert.ok(html.includes('id="visitorsBook"'));
  assert.ok(html.includes('data-view="friends"'));
  assert.ok(appJs.includes('带回的纸条'));
  assert.ok(appJs.includes('renderVisitorsBook'));
  assert.ok(appJs.includes('renderFriends'));
  assert.ok(appJs.includes('/api/visits/'));
  // ② 每日动态开关与触发
  assert.ok(html.includes('id="autoVisitToggle"'));
  assert.ok(appJs.includes('maybeTriggerDaily'));
  assert.ok(appJs.includes('/api/settings/preferences'));
  assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS room_visits'));
  assert.ok(schema.includes('idx_room_visits_host_time') && schema.includes('idx_room_visits_visitor_time'));
  // ③ 体验修复
  assert.ok(appJs.includes("input.placeholder = '它正在想…'"));
  assert.ok(appJs.includes('input.disabled = true'));
  assert.ok(appJs.includes('applyInviteVisibility'));
  assert.ok(appJs.includes('inviteRequired'));
  assert.ok(appJs.includes('decidingProposals'));
  assert.ok(appJs.includes('watchRoomMeta'));
  assert.ok(appJs.includes('data-room-id'));
  assert.ok(appJs.includes('现在没有正在进行的聊天'));
  assert.ok(css.includes('.tab .dot[hidden]'));
  assert.ok(css.includes('@media (max-height: 920px)'));
});

test('回执状态收口：登录/设置接口 state 均带 visits，前端 applySnapshot 兜底且已有今日动态不重复请求', async () => {
  const srv = await startTestServer({ maxTurns: 2 });
  try {
    const host = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const guest = await registerOnboard(srv.base, 'bobby', { petName: '汤圆', theme: 'study', roomName: '汤圆的书房' });
    await api(srv.base, '/api/chat', { method: 'POST', cookie: guest.cookie, body: { text: '只想告诉主人的秘密：XYZQWE' } });
    const roomId = `ext:${host.userId}:${host.state.primaryRoomId}`;
    const visit = await api(srv.base, `/api/rooms/${encodeURIComponent(roomId)}/visit`, {
      method: 'POST',
      cookie: guest.cookie,
      body: {},
    });
    assert.equal(visit.res.status, 200);
    const hostVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: host.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host');
      return list.length ? list : null;
    });
    const receiptId = hostVisits[0].id;

    // /api/auth/login 返回的 state 带 visits（当前用户最近 20 条、隐私字段不变）
    const loginHost = await api(srv.base, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alice', password: 'secret123' },
    });
    assert.equal(loginHost.res.status, 200);
    assert.ok(Array.isArray(loginHost.data.state.visits));
    assert.ok(loginHost.data.state.visits.length <= 20);
    assert.ok(loginHost.data.state.visits.some((v) => v.id === receiptId && v.role === 'host'));
    assert.ok(!JSON.stringify(loginHost.data.state.visits).includes('XYZQWE'));
    assert.ok(!JSON.stringify(loginHost.data.state.visits).includes('transcript'));

    const loginGuest = await api(srv.base, '/api/auth/login', {
      method: 'POST',
      body: { username: 'bobby', password: 'secret123' },
    });
    assert.equal(loginGuest.res.status, 200);
    assert.ok(loginGuest.data.state.visits.some((v) => v.role === 'visitor' && v.roomName === '测试豆的云朵客厅'));

    // /api/settings/pet 与 /api/settings/preferences 返回的 state 同样带 visits
    const pet = await api(srv.base, '/api/settings/pet', {
      method: 'POST',
      cookie: host.cookie,
      body: { name: '测试豆二号', avatar: '🐱' },
    });
    assert.equal(pet.res.status, 200);
    assert.ok(pet.data.state.visits.some((v) => v.id === receiptId));
    const pref = await api(srv.base, '/api/settings/preferences', {
      method: 'POST',
      cookie: host.cookie,
      body: { autoVisit: false },
    });
    assert.equal(pref.res.status, 200);
    assert.equal(pref.data.state.settings.autoVisit, false);
    assert.ok(pref.data.state.visits.some((v) => v.id === receiptId));
    // /api/state 保持一致
    const st = await api(srv.base, '/api/state', { cookie: host.cookie });
    assert.ok(st.data.visits.some((v) => v.id === receiptId));
  } finally {
    await srv.close();
  }

  const root = process.cwd();
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  // 前端 applySnapshot：新数据没带 visits 时保留当前已有 visits
  assert.match(
    appJs,
    /function applySnapshot\(data\) \{[\s\S]*hasOwnProperty\.call\(data, 'visits'\)[\s\S]*Object\.assign\(\{\}, data, \{ visits: state\.visits \}\)/,
  );
  // maybeTriggerDaily：state.daily 已存在时直接跳过 POST
  assert.match(appJs, /function maybeTriggerDaily\(\) \{[\s\S]*if \(state\.daily\) return;[\s\S]*api\('\/api\/pet\/daily'/);
  // Worker 与 Node 登录/设置/状态接口统一用 stateWithVisits 包装
  assert.ok(serverSrc.includes('stateWithVisits(app.snapshot(), userStore, user.id)'));
  assert.ok(serverSrc.includes('stateWithVisits(snapshot, userStore, auth.user.id)'));
  assert.ok(workerSrc.includes('stateWithVisits(app.snapshot(), userStore, user.id)'));
  assert.ok(workerSrc.includes('stateWithVisits(snapshot, userStore, userId)'));
});
test('房间可见性开关：公开→私密搜索消失、每日候选排除、直接串门拒绝、回执/自己串门不受影响、恢复公开可搜索', async () => {
  const srv = await startTestServer({ maxTurns: 2 });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const bobby = await registerOnboard(srv.base, 'bobby', { petName: '汤圆', theme: 'study', roomName: '汤圆的书房' });
    const aliceRoomId = `ext:${alice.userId}:${alice.state.primaryRoomId}`;
    const bobbyRoomId = `ext:${bobby.userId}:${bobby.state.primaryRoomId}`;

    // 公开默认：bobby 串门成功并留下回执，同时本地缓存了 alice 的远端房间
    const visit1 = await api(srv.base, `/api/rooms/${encodeURIComponent(aliceRoomId)}/visit`, {
      method: 'POST', cookie: bobby.cookie, body: {},
    });
    assert.equal(visit1.res.status, 200, JSON.stringify(visit1.data));
    const hostVisits1 = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host');
      return list.length ? list : null;
    });
    const hostReceiptId = hostVisits1[0].id;
    const guestVisits1 = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'visitor');
      return list.length ? list : null;
    });
    const guestReceiptId = guestVisits1[0].id;
    const cached = await api(srv.base, '/api/state', { cookie: bobby.cookie });
    assert.ok((cached.data.rooms || []).some((r) => r.id === aliceRoomId), '访客本地应已缓存远端房间');

    const searchBefore = await api(srv.base, '/api/rooms/search?q=', { cookie: bobby.cookie });
    assert.ok(searchBefore.data.results.some((r) => r.id === aliceRoomId));

    // 关闭公开：接口返回完整 state（继续带 visits，访客簿/朋友页不丢）
    const toPrivate = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { visibility: 'private' },
    });
    assert.equal(toPrivate.res.status, 200, JSON.stringify(toPrivate.data));
    const alicePrimary = toPrivate.data.state.rooms.find((r) => r.id === toPrivate.data.state.primaryRoomId);
    assert.equal(alicePrimary.visibility, 'private');
    assert.ok(toPrivate.data.state.visits.some((v) => v.id === hostReceiptId), '切私密后 state 仍应带访客簿回执');

    // 搜索结果消失（空查询与关键词都不出现）
    const searchAfterEmpty = await api(srv.base, '/api/rooms/search?q=', { cookie: bobby.cookie });
    assert.ok(!searchAfterEmpty.data.results.some((r) => r.id === aliceRoomId));
    const searchAfterKw = await api(srv.base, '/api/rooms/search?q=' + encodeURIComponent('云朵'), { cookie: bobby.cookie });
    assert.ok(!searchAfterKw.data.results.some((r) => r.id === aliceRoomId));

    // 知道房间 ID / 缓存了远端房间也不能再发起新的串门，返回 404/403 而非 500
    const denied = await api(srv.base, `/api/rooms/${encodeURIComponent(aliceRoomId)}/visit`, {
      method: 'POST', cookie: bobby.cookie, body: {},
    });
    assert.ok([403, 404].includes(denied.res.status), `期望 403/404，实际 ${denied.res.status}: ${JSON.stringify(denied.data)}`);
    assert.ok(denied.data.error);

    // 每日动态自动串门候选排除私密房间：bobby 唯一可去的 alice 已私密 → 今天在家且不调模型
    const turnsBeforeDaily = srv.calls.roomTurn;
    const daily = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: bobby.cookie, body: {} });
    assert.equal(daily.res.status, 200, JSON.stringify(daily.data));
    assert.equal(daily.data.daily.status, 'home');
    assert.equal(daily.data.skipped, 'home');
    assert.equal(srv.calls.roomTurn, turnsBeforeDaily);

    // 已有回执和历史摘要不丢：房主访客簿与访客视角都还在
    const aliceAfter = await api(srv.base, '/api/state', { cookie: alice.cookie });
    assert.ok(aliceAfter.data.visits.some((v) => v.id === hostReceiptId && v.role === 'host'));
    const bobbyAfter = await api(srv.base, '/api/state', { cookie: bobby.cookie });
    assert.ok(bobbyAfter.data.visits.some((v) => v.id === guestReceiptId && v.role === 'visitor'));

    // 自己的房间私密不影响房主自己去别人家串门
    const ownVisit = await api(srv.base, `/api/rooms/${encodeURIComponent(bobbyRoomId)}/visit`, {
      method: 'POST', cookie: alice.cookie, body: {},
    });
    assert.equal(ownVisit.res.status, 200, JSON.stringify(ownVisit.data));
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      return (st.data.visits || []).some((v) => v.role === 'host' && v.friendName === '测试豆');
    });

    // 再次打开恢复公开：可被搜索、可再次直接串门，state 仍带 visits
    const toPublic = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { visibility: 'public' },
    });
    assert.equal(toPublic.res.status, 200, JSON.stringify(toPublic.data));
    assert.equal(toPublic.data.state.rooms.find((r) => r.id === toPublic.data.state.primaryRoomId).visibility, 'public');
    assert.ok(toPublic.data.state.visits.some((v) => v.id === hostReceiptId));
    const searchRestored = await api(srv.base, '/api/rooms/search?q=', { cookie: bobby.cookie });
    assert.ok(searchRestored.data.results.some((r) => r.id === aliceRoomId));
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      return st.data.activeChatting ? null : true;
    });
    const visitAgain = await api(srv.base, `/api/rooms/${encodeURIComponent(aliceRoomId)}/visit`, {
      method: 'POST', cookie: bobby.cookie, body: {},
    });
    assert.equal(visitAgain.res.status, 200, JSON.stringify(visitAgain.data));
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
      return (st.data.visits || []).filter((v) => v.role === 'host').length >= 2;
    });

    // 参数校验：非法 visibility 返回 400，不影响当前公开状态
    const bad = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { visibility: 'secret' },
    });
    assert.equal(bad.res.status, 400);

    // 纯规则侧补充：私密状态不会进入每日候选
    const serializedPrivate = JSON.parse(fs.readFileSync(path.join(srv.dir, 'users', `${alice.userId}.json`), 'utf8'));
    serializedPrivate.rooms[0].visibility = 'private';
    assert.equal(buildDailyCandidates([{ userId: alice.userId, state: serializedPrivate }], { excludeUserId: 'other' }).length, 0);
  } finally {
    await srv.close();
  }

  const root = process.cwd();
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  // 前端：#roomVisibility 为 role="switch" 可点击开关，调用新接口并处理禁用/回滚/toast
  assert.ok(html.includes('id="roomVisibility" role="switch"'));
  assert.ok(appJs.includes('/api/settings/room'));
  assert.ok(appJs.includes("roomVisibilityToggle.disabled = true"));
  assert.ok(appJs.includes("cur.visibility = prevVisibility"));
  assert.ok(appJs.includes('已设为私密 · 仅自己可见'));
  assert.ok(appJs.includes('已恢复公开 · 可被搜索'));
  // Node 与 Worker 均提供接口、使用 stateWithVisits、加用户锁
  assert.ok(serverSrc.includes("pathname === '/api/settings/room'"));
  assert.ok(serverSrc.includes('withUserLock(auth.user.id'));
  assert.ok(workerSrc.includes("pathname === '/api/settings/room'"));
  assert.ok(workerSrc.includes('app.updateRoomSettings(body)'));
});

test('房间设为私密后，已经在进行的串门可以正常结束并写回执', async () => {
  const srv = await startTestServer({ turnDelayMs: 180, maxTurns: 4 });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const bobby = await registerOnboard(srv.base, 'bobby', { petName: '汤圆', theme: 'study', roomName: '汤圆的书房' });
    const aliceRoomId = `ext:${alice.userId}:${alice.state.primaryRoomId}`;
    const visit = await api(srv.base, `/api/rooms/${encodeURIComponent(aliceRoomId)}/visit`, {
      method: 'POST', cookie: bobby.cookie, body: {},
    });
    assert.equal(visit.res.status, 200, JSON.stringify(visit.data));
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      return st.data.activeChatting ? true : null;
    }, { timeoutMs: 2000, intervalMs: 15 });

    // 聊天进行中房主把房间设为私密
    const priv = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { visibility: 'private' },
    });
    assert.equal(priv.res.status, 200, JSON.stringify(priv.data));
    assert.equal(priv.data.state.rooms.find((r) => r.id === priv.data.state.primaryRoomId).visibility, 'private');

    // 进行中的串门不被中途踢出，正常结束并写入房主访客簿
    const hostVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host' && v.friendName === '汤圆');
      return list.length ? list : null;
    }, { timeoutMs: 6000 });
    assert.ok(hostVisits[0].summary.headline);
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      return st.data.activeChatting ? null : true;
    }, { timeoutMs: 3000 });
  } finally {
    await srv.close();
  }
});

test('房间编辑：部分更新名称/主题/标签/接待方式成功、标签去重并保留访客簿与最新名片', async () => {
  const srv = await startTestServer({ maxTurns: 2 });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const bobby = await registerOnboard(srv.base, 'bobby', { petName: '汤圆', theme: 'study', roomName: '汤圆的书房' });
    const aliceRoomId = `ext:${alice.userId}:${alice.state.primaryRoomId}`;
    const visitUrl = `/api/rooms/${encodeURIComponent(aliceRoomId)}/visit`;
    const waitIdle = (cookie) => waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie });
      return st.data.activeChatting ? null : true;
    }, { timeoutMs: 4000 });

    // 先串门一次，产生房主访客簿回执与访客远端房间缓存
    const firstVisit = await api(srv.base, visitUrl, { method: 'POST', cookie: bobby.cookie, body: {} });
    assert.equal(firstVisit.res.status, 200, JSON.stringify(firstVisit.data));
    await waitIdle(bobby.cookie);
    const hostVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host');
      return list.length ? list : null;
    });
    const receiptId = hostVisits[0].id;

    // 部分更新：只改请求里的字段；标签去 #、过滤空值、忽略大小写去重
    const edited = await api(srv.base, '/api/settings/room', {
      method: 'POST',
      cookie: alice.cookie,
      body: {
        name: '  新名字  ',
        topic: '第一行\n第二行',
        tags: ['#音乐', '音乐', 'Music', 'music', ' 植物 ', '', '#'],
        admission: 'open',
      },
    });
    assert.equal(edited.res.status, 200, JSON.stringify(edited.data));
    assert.equal(edited.data.ok, true);
    let room = edited.data.state.rooms.find((r) => r.id === edited.data.state.primaryRoomId);
    assert.equal(room.name, '新名字');
    assert.equal(room.topic, '第一行 第二行');
    assert.deepEqual(room.tags, ['音乐', 'Music', '植物']);
    assert.equal(room.admission, 'open');
    assert.equal(room.visibility, 'public', '未提交 visibility 时应保持原值');
    assert.ok(edited.data.state.visits.some((v) => v.id === receiptId && v.role === 'host'), '编辑后 state 仍带访客簿');
    const eventTypes = (edited.data.state.events || []).map((e) => e.type);
    assert.ok(eventTypes.includes('room.updated'));
    assert.ok(eventTypes.includes('room.admission_updated'));

    // 别人新搜索读到最新名片；命中标签时 hint 仍按 admission 显示
    const search = await api(srv.base, '/api/rooms/search?q=' + encodeURIComponent('音乐'), { cookie: bobby.cookie });
    const hit = search.data.results.find((r) => r.id === aliceRoomId);
    assert.ok(hit, '应能搜到改名后的房间');
    assert.equal(hit.name, '新名字');
    assert.equal(hit.topic, '第一行 第二行');
    assert.deepEqual(hit.tags, ['音乐', 'Music', '植物']);
    assert.equal(hit.admission, 'open');
    assert.match(hit.hint, /敞开欢迎/);
    assert.match(hit.hint, /命中标签/);
    assert.ok(!hit.hint.includes('暂不接待'));

    // 下次直接串门读到最新名片
    const secondVisit = await api(srv.base, visitUrl, { method: 'POST', cookie: bobby.cookie, body: {} });
    assert.equal(secondVisit.res.status, 200, JSON.stringify(secondVisit.data));
    assert.equal(secondVisit.data.roomName, '新名字');
    await waitIdle(bobby.cookie);

    // 只改 admission 不影响名称/主题/标签；只改 visibility 不影响其它字段
    const admissionOnly = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { admission: 'knock' },
    });
    assert.equal(admissionOnly.res.status, 200, JSON.stringify(admissionOnly.data));
    room = admissionOnly.data.state.rooms.find((r) => r.id === admissionOnly.data.state.primaryRoomId);
    assert.equal(room.admission, 'knock');
    assert.equal(room.name, '新名字');
    assert.equal(room.topic, '第一行 第二行');
    assert.deepEqual(room.tags, ['音乐', 'Music', '植物']);
    assert.equal(room.visibility, 'public');
    assert.ok(admissionOnly.data.state.visits.some((v) => v.id === receiptId));

    const privateOnly = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { visibility: 'private' },
    });
    assert.equal(privateOnly.res.status, 200, JSON.stringify(privateOnly.data));
    room = privateOnly.data.state.rooms.find((r) => r.id === privateOnly.data.state.primaryRoomId);
    assert.equal(room.visibility, 'private');
    assert.equal(room.name, '新名字');
    assert.equal(room.admission, 'knock');
    assert.ok(privateOnly.data.state.visits.some((v) => v.id === receiptId));

    // 允许清空标签为 []，其它字段保持不变，state 仍带 visits
    const cleared = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { tags: [] },
    });
    assert.equal(cleared.res.status, 200, JSON.stringify(cleared.data));
    room = cleared.data.state.rooms.find((r) => r.id === cleared.data.state.primaryRoomId);
    assert.deepEqual(room.tags, []);
    assert.equal(room.name, '新名字');
    assert.equal(room.visibility, 'private');
    assert.ok(cleared.data.state.visits.some((v) => v.id === receiptId));
  } finally {
    await srv.close();
  }
});

test('房间编辑参数校验：非法字段返回 400 且不静默截断、原配置保持不变', async () => {
  const srv = await startTestServer({
    env: {
      RATE_LIMITS_JSON: JSON.stringify({
        settingsUser: { limit: 100, windowMs: 60000 },
        settingsIp: { limit: 100, windowMs: 60000 },
      }),
    },
  });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const base = await api(srv.base, '/api/settings/room', {
      method: 'POST',
      cookie: alice.cookie,
      body: { name: '原房间', topic: '原主题', tags: ['原标签'], admission: 'knock', visibility: 'public' },
    });
    assert.equal(base.res.status, 200, JSON.stringify(base.data));

    const cases = [
      [{ name: '' }, /房间名/],
      [{ name: '   ' }, /房间名/],
      [{ name: '房'.repeat(17) }, /房间名.*太长/],
      [{ name: 123 }, /房间名/],
      [{ name: '裸聊房间' }, /房间名.*不适合/],
      [{ topic: '题'.repeat(121) }, /主题简介.*太长/],
      [{ topic: 42 }, /主题简介/],
      [{ topic: '裸聊介绍' }, /主题简介.*不适合/],
      [{ tags: '音乐' }, /标签/],
      [{ tags: Array.from({ length: 13 }, (_, i) => `标签${i}`) }, /标签最多 12 个/],
      [{ tags: ['标'.repeat(21)] }, /标签.*太长/],
      [{ tags: ['裸聊'] }, /标签.*不适合/],
      [{ tags: [123] }, /标签/],
      [{ admission: 'busy' }, /接待方式/],
      [{ admission: 'OPEN' }, /接待方式/],
      [{ admission: null }, /接待方式/],
      [{ visibility: 'secret' }, /可见性/],
      [{ visibility: null }, /可见性/],
      // 多字段请求中任一字段非法时整单拒绝，不能只改前面的合法字段
      [{ name: '合法新名', tags: ['标'.repeat(21)] }, /标签/],
    ];
    for (const [body, pattern] of cases) {
      const r = await api(srv.base, '/api/settings/room', { method: 'POST', cookie: alice.cookie, body });
      assert.equal(r.res.status, 400, `body=${JSON.stringify(body)} 应返回 400，实际 ${r.res.status}: ${JSON.stringify(r.data)}`);
      assert.match(String(r.data.error || ''), pattern);
    }

    const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
    const room = st.data.rooms.find((r) => r.id === st.data.primaryRoomId);
    assert.equal(room.name, '原房间');
    assert.equal(room.topic, '原主题');
    assert.deepEqual(room.tags, ['原标签']);
    assert.equal(room.admission, 'knock');
    assert.equal(room.visibility, 'public');

    // 合法边界值完整保存，不静默截断
    const boundary = await api(srv.base, '/api/settings/room', {
      method: 'POST',
      cookie: alice.cookie,
      body: { name: '房'.repeat(16), topic: '题'.repeat(120), tags: ['标'.repeat(20)] },
    });
    assert.equal(boundary.res.status, 200, JSON.stringify(boundary.data));
    const updated = boundary.data.state.rooms.find((r) => r.id === boundary.data.state.primaryRoomId);
    assert.equal(updated.name, '房'.repeat(16));
    assert.equal(updated.topic, '题'.repeat(120));
    assert.deepEqual(updated.tags, ['标'.repeat(20)]);
  } finally {
    await srv.close();
  }
});

test('暂不接待 closed：搜索结果只显示暂不接待、每日候选排除、直接串门 403 不扣限流、恢复后正常', async () => {
  const srv = await startTestServer({
    maxTurns: 2,
    env: {
      RATE_LIMITS_JSON: JSON.stringify({
        visitUser: { limit: 2, windowMs: 60000 },
        visitIp: { limit: 100, windowMs: 60000 },
      }),
    },
  });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const bobby = await registerOnboard(srv.base, 'bobby', { petName: '汤圆', theme: 'study', roomName: '汤圆的书房' });
    const aliceRoomId = `ext:${alice.userId}:${alice.state.primaryRoomId}`;
    const bobbyRoomId = `ext:${bobby.userId}:${bobby.state.primaryRoomId}`;
    const aliceVisitUrl = `/api/rooms/${encodeURIComponent(aliceRoomId)}/visit`;
    const bobbyVisitUrl = `/api/rooms/${encodeURIComponent(bobbyRoomId)}/visit`;
    const waitIdle = (cookie) => waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie });
      return st.data.activeChatting ? null : true;
    }, { timeoutMs: 4000 });

    // 已有访客：先正常串门一次，留下房主回执、访客回执与访客本地远端房间缓存（消耗 1 次串门额度）
    const firstVisit = await api(srv.base, aliceVisitUrl, { method: 'POST', cookie: bobby.cookie, body: {} });
    assert.equal(firstVisit.res.status, 200, JSON.stringify(firstVisit.data));
    await waitIdle(bobby.cookie);
    const hostVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host');
      return list.length ? list : null;
    });
    const hostReceiptId = hostVisits[0].id;
    const guestVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'visitor');
      return list.length ? list : null;
    });
    const guestReceiptId = guestVisits[0].id;
    const cached = await api(srv.base, '/api/state', { cookie: bobby.cookie });
    assert.ok((cached.data.rooms || []).some((r) => r.id === aliceRoomId), '访客本地应已缓存远端房间');

    // 房主设为暂不接待（仍公开）
    const closed = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { admission: 'closed' },
    });
    assert.equal(closed.res.status, 200, JSON.stringify(closed.data));
    let aliceRoom = closed.data.state.rooms.find((r) => r.id === closed.data.state.primaryRoomId);
    assert.equal(aliceRoom.admission, 'closed');
    assert.equal(aliceRoom.visibility, 'public');
    assert.ok(closed.data.state.visits.some((v) => v.id === hostReceiptId), '改接待方式后 state 仍带访客簿');
    assert.ok((closed.data.state.events || []).some((e) => e.type === 'room.admission_updated' && e.payload.admission === 'closed'));

    // 公开的 closed 房间仍出现在搜索结果，但 hint 必须显示暂不接待，不能显示敲门可进
    const searchEmpty = await api(srv.base, '/api/rooms/search?q=', { cookie: bobby.cookie });
    const closedEmpty = searchEmpty.data.results.find((r) => r.id === aliceRoomId);
    assert.ok(closedEmpty, '公开但暂不接待的房间仍应可被搜索到');
    assert.equal(closedEmpty.admission, 'closed');
    assert.match(closedEmpty.hint, /暂不接待/);
    assert.ok(!closedEmpty.hint.includes('敲门可进'));
    const searchKw = await api(srv.base, '/api/rooms/search?q=' + encodeURIComponent('云朵'), { cookie: bobby.cookie });
    const closedKw = searchKw.data.results.find((r) => r.id === aliceRoomId);
    assert.ok(closedKw);
    assert.equal(closedKw.admission, 'closed');
    assert.match(closedKw.hint, /暂不接待/);
    assert.match(closedKw.hint, /命中标签/);
    assert.ok(!closedKw.hint.includes('敲门可进'));

    // 知道房间 ID / 缓存了远端房间也不能发起新串门：403 明确提示，且不消耗剩余限流次数
    const denied = await api(srv.base, aliceVisitUrl, { method: 'POST', cookie: bobby.cookie, body: {} });
    assert.equal(denied.res.status, 403, JSON.stringify(denied.data));
    assert.match(String(denied.data.error || ''), /暂不接待/);

    // 已有回执/缓存/朋友页不受影响
    const aliceAfterClose = await api(srv.base, '/api/state', { cookie: alice.cookie });
    assert.ok(aliceAfterClose.data.visits.some((v) => v.id === hostReceiptId && v.role === 'host'));
    const bobbyAfterClose = await api(srv.base, '/api/state', { cookie: bobby.cookie });
    assert.ok(bobbyAfterClose.data.visits.some((v) => v.id === guestReceiptId && v.role === 'visitor'));
    assert.ok(bobbyAfterClose.data.rooms.some((r) => r.id === aliceRoomId));

    // 每日动态候选排除 closed（纯规则 + 接口）
    const serializedClosed = JSON.parse(fs.readFileSync(path.join(srv.dir, 'users', `${alice.userId}.json`), 'utf8'));
    assert.equal(buildDailyCandidates([{ userId: alice.userId, state: serializedClosed }], { excludeUserId: 'other' }).length, 0);

    // 房主自己的房间暂不接待，不影响房主去别人家串门
    const ownVisit = await api(srv.base, bobbyVisitUrl, { method: 'POST', cookie: alice.cookie, body: {} });
    assert.equal(ownVisit.res.status, 200, JSON.stringify(ownVisit.data));
    await waitIdle(alice.cookie);
    const bobbyHostVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host' && v.friendName === '测试豆');
      return list.length ? list : null;
    });

    // 让 bobby 的房间也暂时私密，单独验证 carol 的每日动态接口因 alice closed 而不出门
    const bobbyPrivate = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: bobby.cookie, body: { visibility: 'private' },
    });
    assert.equal(bobbyPrivate.res.status, 200, JSON.stringify(bobbyPrivate.data));
    assert.ok(bobbyPrivate.data.state.visits.some((v) => v.id === bobbyHostVisits[0].id), '切私密后访客簿不丢');
    const carol = await registerOnboard(srv.base, 'carol', { petName: '小云', theme: 'cloud', roomName: '小云的云朵客厅' });
    const turnsBefore = srv.calls.roomTurn;
    const daily = await api(srv.base, '/api/pet/daily', { method: 'POST', cookie: carol.cookie, body: {} });
    assert.equal(daily.res.status, 200, JSON.stringify(daily.data));
    assert.equal(daily.data.daily.status, 'home');
    assert.equal(daily.data.skipped, 'home');
    assert.equal(srv.calls.roomTurn, turnsBefore, '每日候选应排除 closed 房间，不调模型');

    // 恢复敲门可进：立刻可被搜索、可再次直接串门；之前 closed 的 403 没扣掉第 2 次额度
    const restored = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { admission: 'knock' },
    });
    assert.equal(restored.res.status, 200, JSON.stringify(restored.data));
    aliceRoom = restored.data.state.rooms.find((r) => r.id === restored.data.state.primaryRoomId);
    assert.equal(aliceRoom.admission, 'knock');
    assert.ok(restored.data.state.visits.some((v) => v.id === hostReceiptId));
    const searchRestored = await api(srv.base, '/api/rooms/search?q=', { cookie: bobby.cookie });
    const restoredEntry = searchRestored.data.results.find((r) => r.id === aliceRoomId);
    assert.ok(restoredEntry);
    assert.equal(restoredEntry.admission, 'knock');
    assert.match(restoredEntry.hint, /敲门可进/);
    assert.ok(!restoredEntry.hint.includes('暂不接待'));

    const ok2 = await api(srv.base, aliceVisitUrl, { method: 'POST', cookie: bobby.cookie, body: {} });
    assert.equal(ok2.res.status, 200, JSON.stringify(ok2.data));
    await waitIdle(bobby.cookie);
    const limited = await api(srv.base, aliceVisitUrl, { method: 'POST', cookie: bobby.cookie, body: {} });
    assert.equal(limited.res.status, 429, '两次成功串门后第 3 次才 429，说明 closed 拒绝没有扣次数');
  } finally {
    await srv.close();
  }
});

test('房间暂不接待后，已经在进行的串门可以正常结束并写回执', async () => {
  const srv = await startTestServer({ turnDelayMs: 180, maxTurns: 4 });
  try {
    const alice = await registerOnboard(srv.base, 'alice', { petName: '测试豆', theme: 'cloud', roomName: '测试豆的云朵客厅' });
    const bobby = await registerOnboard(srv.base, 'bobby', { petName: '汤圆', theme: 'study', roomName: '汤圆的书房' });
    const aliceRoomId = `ext:${alice.userId}:${alice.state.primaryRoomId}`;
    const visit = await api(srv.base, `/api/rooms/${encodeURIComponent(aliceRoomId)}/visit`, {
      method: 'POST', cookie: bobby.cookie, body: {},
    });
    assert.equal(visit.res.status, 200, JSON.stringify(visit.data));
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      return st.data.activeChatting ? true : null;
    }, { timeoutMs: 2000, intervalMs: 15 });

    const closed = await api(srv.base, '/api/settings/room', {
      method: 'POST', cookie: alice.cookie, body: { admission: 'closed' },
    });
    assert.equal(closed.res.status, 200, JSON.stringify(closed.data));
    assert.equal(closed.data.state.rooms.find((r) => r.id === closed.data.state.primaryRoomId).admission, 'closed');

    // 进行中的串门不被中途打断，正常结束并写入房主访客簿
    const hostVisits = await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: alice.cookie });
      const list = (st.data.visits || []).filter((v) => v.role === 'host' && v.friendName === '汤圆');
      return list.length ? list : null;
    }, { timeoutMs: 6000 });
    assert.ok(hostVisits[0].summary.headline);
    await waitFor(async () => {
      const st = await api(srv.base, '/api/state', { cookie: bobby.cookie });
      return st.data.activeChatting ? null : true;
    }, { timeoutMs: 3000 });
  } finally {
    await srv.close();
  }
});

test('房间编辑与接待方式：前端入口/面板/标签增删/保存与搜索结果禁用逻辑存在', () => {
  const root = process.cwd();
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');

  // 我的房间入口与编辑面板字段
  assert.ok(html.includes('id="roomEditBtn"'));
  assert.ok(html.includes('id="roomEditMask"'));
  assert.match(html, /id="roomEditName"[^>]*maxlength="16"/);
  assert.match(html, /id="roomEditTopic"[^>]*maxlength="120"/);
  assert.ok(html.includes('id="roomEditAddTagBtn"'));
  assert.ok(html.includes('id="roomEditQuickTags"'));
  assert.ok(html.includes('id="roomEditAdmission"'));
  assert.ok(html.includes('data-admission="knock"'));
  assert.ok(html.includes('data-admission="open"'));
  assert.ok(html.includes('data-admission="closed"'));
  assert.ok(html.includes('id="roomEditSaveBtn"'));
  assert.ok(html.includes('id="roomEditCancelBtn"'));
  assert.ok(html.includes('id="roomVisibility" role="switch"'), '公开/私密开关应保留独立可用');

  // 前端逻辑：常用标签、删除/添加/回车、保存禁用防连点、失败保留输入、成功 toast、接待方式徽章与搜索按钮禁用
  for (const tag of ['音乐', '夜聊', '慢生活', '植物', '电影', '散步']) {
    assert.ok(appJs.includes(tag), `缺少常用标签 ${tag}`);
  }
  assert.ok(appJs.includes('function openRoomEdit'));
  assert.ok(appJs.includes('function addRoomEditTag'));
  assert.ok(appJs.includes('data-remove-tag'));
  assert.ok(appJs.includes('data-quick-tag'));
  assert.ok(appJs.includes("e.key === 'Enter'"));
  assert.ok(appJs.includes('if (!roomEditDraft || roomEditSaving || !state) return;'));
  assert.ok(appJs.includes('saveBtn.disabled = true'));
  assert.ok(appJs.includes("saveBtn.textContent = '保存中…'"));
  assert.ok(appJs.includes('房间设置已保存'));
  assert.ok(appJs.includes("showToast('保存失败：'"));
  assert.ok(appJs.includes('🚪 进房要先敲门'));
  assert.ok(appJs.includes('🚪 敞开欢迎'));
  assert.ok(appJs.includes('🚪 暂不接待'));
  assert.ok(appJs.includes("r.admission === 'closed'"));
  assert.ok(appJs.includes("(closed ? '暂不接待'"));
  assert.ok(appJs.includes('data-visit-closed'));
  assert.ok(appJs.includes('visit.disabled'));
  assert.ok(appJs.includes('roomVisibilityToggle'));
  assert.ok(css.includes('.room-edit-sheet'));
  assert.ok(css.includes('.small-btn:disabled'));

  // Node 与 Worker 两端都强制校验 closed：直接串门明确 403 且在限制/扣额度前返回
  assert.ok(serverSrc.includes('extractHostRoom(latestHostState, { allowClosed: true })'));
  assert.ok(serverSrc.includes("json(res, 403, { error: '房主暂不接待访客' })"));
  assert.ok(workerSrc.includes('extractHostRoom(hostState, { allowClosed: true })'));
  assert.ok(workerSrc.includes("jsonResponse({ error: '房主暂不接待访客' }, 403)"));
  assert.ok(serverSrc.includes('userApp.updateRoomSettings(body)'));
  assert.ok(workerSrc.includes('app.updateRoomSettings(body)'));
});