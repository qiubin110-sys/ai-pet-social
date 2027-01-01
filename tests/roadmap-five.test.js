import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import {
  addReminder,
  completeReminder,
  parseReminderIntent,
  evaluateProactive,
  buildCompanionView,
  shanghaiParts,
} from '../src/core/companion.js';
import {
  createTrustRequest,
  decideTrustRequest,
  ensureTrust,
} from '../src/core/trust.js';
import { makeSkillFetchStub } from './helpers/skill-fetch-stub.js';

const fakeProvider = {
  name: 'fake',
  label: '测试模型',
  async chatOwner({ text }) { return `回声：${text}`; },
  async roomTurn() { return '你好呀'; },
  async summarizeRoom() { return { headline: '测试摘要', points: ['要点'], shared: [], memory: '记住这次聊天' }; },
};

const quietProvider = {
  name: 'spy',
  label: '测试模型',
  async chatOwner() { return '嗯，我在听。'; },
  async roomTurn() { return '你好呀'; },
  async summarizeRoom() { return { headline: '聊了聊', points: ['聊了聊'], shared: [], memory: '记住了' }; },
};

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

function newApp({ nowMs = () => Date.parse('2027-01-02T00:00:00Z'), trustGating = false, fetchImpl } = {}) {
  const stub = fetchImpl ? null : makeSkillFetchStub();
  const app = createApp({
    persist: false,
    turnDelayMs: 0,
    provider: fakeProvider,
    now: nowMs,
    trustGating,
    ...(fetchImpl ? { fetchImpl } : { fetchImpl: stub.fetchImpl }),
  });
  app.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });
  return { app, calls: stub ? stub.calls : [] };
}

test('阶段1 主动陪伴：自然语言提醒解析、到点幂等送达、首页状态由真实提醒驱动', async () => {
  let current = Date.parse('2027-01-02T00:00:00Z'); // 上海 08:00
  const { app } = newApp({ nowMs: () => current });
  const parsed = parseReminderIntent('提醒我上午9点开会', current);
  assert.equal(parsed.needsTime, false);
  assert.equal(parsed.text, '开会');
  assert.equal(parsed.dueAt, '2027-01-02T01:00:00.000Z');
  assert.equal(parseReminderIntent('提醒我半小时后喝水', current).dueAt, '2027-01-02T00:30:00.000Z');
  assert.equal(parseReminderIntent('提醒我明天下午3点交报告', current).dueAt, '2027-01-03T07:00:00.000Z');
  assert.equal(parseReminderIntent('提醒我买牛奶', current).needsTime, true);
  assert.equal(parseReminderIntent('今天有点累', current), null);

  // 关掉其他主动项，单独验证提醒
  app.updateCompanion({ action: 'updatePreferences', preferences: { morning: false, evening: false, memoryFollowup: false, importantDates: false } });
  const created = await app.chat('提醒我上午9点开会');
  assert.match(created.reply, /我记下了/);
  assert.match(created.reply, /1月2日 09:00/);
  let snap = app.snapshot();
  assert.equal(snap.companion.reminders.length, 1);
  assert.equal(snap.companion.homeStatus.kind, 'reminder');

  assert.equal(app.checkProactive().events.length, 0, '未到点不提醒');
  current = Date.parse('2027-01-02T01:00:00Z'); // 09:00
  const delivered = app.checkProactive();
  assert.equal(delivered.events.length, 1);
  assert.equal(delivered.events[0].kind, 'reminder');
  assert.match(delivered.events[0].message, /提醒你：开会/);
  assert.ok(app.pet.chatLog.some((m) => m.proactive && m.kind === 'reminder'));
  assert.equal(app.checkProactive().events.length, 0, '同一提醒只送达一次');

  // 完成提醒 + 添加重要日子 → 首页状态改为倒计时
  const reminderId = app.snapshot().companion.reminders[0].id;
  app.updateCompanion({ action: 'completeReminder', id: reminderId });
  app.updateCompanion({ action: 'updatePreferences', preferences: { importantDates: true } });
  app.updateCompanion({ action: 'addDate', title: '我们的纪念日', date: '01-04' });
  const dateEvents = app.checkProactive();
  assert.ok(dateEvents.events.some((e) => e.kind === 'importantDate'));
  snap = app.snapshot();
  assert.equal(snap.companion.homeStatus.kind, 'date');
  assert.match(snap.companion.homeStatus.title, /我们的纪念日/);
});

test('阶段1 主动陪伴：早晚问候与每日小结按天幂等，旧事回访可单独触发', () => {
  let current = Date.parse('2027-01-02T00:00:00Z'); // 上海 08:00
  const { app } = newApp({ nowMs: () => current });
  const morning = app.checkProactive();
  assert.ok(morning.events.some((e) => e.kind === 'morning'));
  assert.equal(app.checkProactive().events.some((e) => e.kind === 'morning'), false, '早晨问候同一天只发一次');

  current = Date.parse('2027-01-02T12:30:00Z'); // 上海 20:30
  const evening = app.checkProactive();
  assert.ok(evening.events.some((e) => e.kind === 'evening'));
  const summary = app.snapshot().companion.dailySummary;
  assert.ok(summary && summary.day === '2027-01-02');
  assert.match(summary.text, /今天/);
  assert.equal(app.checkProactive().events.length, 0, '晚间小结同一天只发一次');

  // 旧事回访：至少 12 小时前的日常了解，其他主动项关闭时仍可单独触发
  const nowMs = Date.parse('2027-01-03T12:00:00Z');
  const companion = ensureCompanionLike();
  const events = evaluateProactive({
    companion,
    owner: {
      name: '团子',
      memory: { facts: [{ id: 'f1', text: '正在准备一场重要考试', updatedAt: '2027-01-02T00:00:00Z' }] },
    },
    chatLog: [],
    spaces: null,
    nowMs,
  });
  assert.ok(events.some((e) => e.kind === 'memoryFollowup'));
  assert.equal(events.some((e) => e.kind === 'memoryFollowup'), true);
});

function ensureCompanionLike() {
  return { version: 1, reminders: [], importantDates: [], preferences: { morning: false, evening: false, memoryFollowup: true, importantDates: false }, deliveries: {}, followedFacts: {} };
}

test('阶段1 主动陪伴：提醒模块校验时间与重复规则', () => {
  const now = Date.parse('2027-01-02T00:00:00Z');
  const c = ensureCompanionLike();
  assert.throws(() => addReminder(c, { text: '过去', dueAt: '2027-01-01T00:00:00Z' }, now), /晚于现在/);
  assert.throws(() => addReminder(c, { text: '太远', dueAt: '2028-02-01T00:00:00Z' }, now), /一年内/);
  const r = addReminder(c, { text: '喝水', dueAt: '2027-01-02T01:00:00Z', repeat: 'daily' }, now);
  assert.equal(r.repeat, 'daily');
  assert.equal(shanghaiParts(Date.parse(r.dueAt)).hour, 9);
  // 到点送达后重复提醒自动推到明天；此时点完成不应再跳到后天
  c.preferences = { morning: false, evening: false, memoryFollowup: false, importantDates: false };
  const dueMs = Date.parse('2027-01-02T01:00:00Z');
  const ev = evaluateProactive({ companion: c, owner: { name: '团子' }, chatLog: [], spaces: null, nowMs: dueMs });
  assert.ok(ev.some((e) => e.kind === 'reminder'));
  assert.equal(r.dueAt, '2027-01-03T01:00:00.000Z');
  const completed = completeReminder(c, r.id, dueMs);
  assert.equal(completed.dueAt, '2027-01-03T01:00:00.000Z');
});

test('阶段2 我的空间：聊天生成目标/习惯/心情/共同回忆，卡片可打卡、更新与删除', async () => {
  let current = Date.parse('2027-01-02T00:00:00Z');
  const { app } = newApp({ nowMs: () => current });
  await app.chat('帮我建一个目标：每天跑步三公里');
  await app.chat('建一个习惯：早起喝水');
  await app.chat('记录心情：今天阳光很好，心情不错');
  await app.chat('记一个共同回忆：第一次一起看海');
  let snap = app.snapshot();
  assert.equal(snap.spaces.cards.length, 4);
  assert.deepEqual(snap.spaces.counts, { total: 4, goals: 1, habits: 1, moods: 1, memories: 1 });
  const goal = snap.spaces.cards.find((c) => c.type === 'goal');
  const habit = snap.spaces.cards.find((c) => c.type === 'habit');
  const mood = snap.spaces.cards.find((c) => c.type === 'mood');
  const memory = snap.spaces.cards.find((c) => c.type === 'memory');
  assert.equal(goal.title, '每天跑步三公里');
  assert.equal(habit.checkins.length, 0);
  assert.equal(mood.entries[0].note, '今天阳光很好，心情不错');
  assert.equal(memory.entries[0].text, '第一次一起看海');

  snap = app.spaceAction({ action: 'checkin', id: habit.id });
  assert.equal(snap.spaces.cards.find((c) => c.id === habit.id).checkedToday, true);
  assert.equal(snap.spaces.cards.find((c) => c.id === habit.id).streak, 1);
  snap = app.spaceAction({ action: 'update', id: goal.id, progress: 100 });
  assert.equal(snap.spaces.cards.find((c) => c.id === goal.id).status, 'done');
  snap = app.spaceAction({ action: 'moodAdd', id: mood.id, mood: '😌', note: '晚上很放松' });
  assert.equal(snap.spaces.cards.find((c) => c.id === mood.id).entryCount, 2);
  snap = app.spaceAction({ action: 'delete', id: memory.id });
  assert.equal(snap.spaces.cards.length, 3);
});

test('阶段3 默认能力与大权限：只读能力直接执行并记账，不再需要授权；大权限只能逐次确认', async () => {
  const { app, calls } = newApp({ trustGating: true });

  // 网页搜索是默认能力：明确请求就直接执行，不产生待确认或授权
  const search = await app.chat('帮我搜索一下成都美食');
  assert.equal(search.usedSkill.id, 'web.search');
  assert.equal(search.trustRequest, undefined);
  assert.ok(calls.length >= 1, '默认能力应直接发起搜索');
  let snap = app.snapshot();
  assert.deepEqual(snap.trust.levels.map((l) => l.code), ['L0', 'L2']);
  assert.equal(snap.trust.levels.find((l) => l.code === 'L2').label, '权限');
  assert.equal(snap.trust.pending.length, 0);
  assert.equal(snap.trust.grants.length, 0);
  assert.ok(snap.trust.defaultCapabilities.some((c) => c.action === 'web.search'));
  assert.ok(!snap.trust.actionCatalog.some((c) => c.action === 'web.search'));
  assert.ok(snap.trust.audit.some((a) => a.action === 'web.search' && a.level === 'L0' && a.status === 'success'));

  // 读取网页同样是默认能力，直接返回正文
  const browse = await app.chat('帮我读一下这个网页 https://example.com/article');
  assert.equal(browse.usedSkill.id, 'web.browse');
  assert.equal(browse.trustRequest, undefined);
  assert.match(browse.reply, /测试文章标题/);
  assert.ok(app.snapshot().trust.audit.some((a) => a.action === 'web.browse' && a.level === 'L0' && a.status === 'success'));

  // 天气也是默认能力：直接执行并产生审计
  const weather = await app.chat('帮我查一下今天成都天气怎么样？');
  assert.equal(weather.usedSkill.id, 'weather.lookup');
  assert.equal(weather.trustRequest, undefined);
  assert.ok(app.snapshot().trust.audit.some((a) => a.action === 'weather.lookup' && a.status === 'success'));

  // 旧版把网页搜索/串门放进授权目录：升级时清掉旧授权和待确认，只保留真正的大权限。
  const legacy = ensureTrust({
    version: 1,
    grants: [
      { id: 'g_web', action: 'web.search', scope: 'always', title: '网页搜索' },
      { id: 'g_visit', action: 'room.visit', scope: 'always', title: '串门' },
      { id: 'g_export', action: 'calendar.export', scope: 'day', title: '导出日程' },
    ],
    requests: [
      { id: 'r_web', action: 'web.search', status: 'pending' },
      { id: 'r_export', action: 'calendar.export', status: 'approved' },
    ],
    audit: [],
  });
  assert.equal(legacy.version, 2);
  assert.deepEqual(legacy.grants.map((g) => g.action), ['calendar.export']);
  assert.deepEqual(legacy.requests.map((r) => r.id), ['r_export']);
  assert.throws(() => createTrustRequest(legacy, { action: 'web.search', summary: '搜索' }), /默认能力不需要授权/);

  // 大权限（导出个人数据）只能逐次允许或取消
  const req = createTrustRequest(legacy, { action: 'calendar.export', summary: '导出日历', target: '个人日历文件' });
  assert.throws(() => decideTrustRequest(legacy, req.id, 'day'), /逐次允许/);
  assert.throws(() => decideTrustRequest(legacy, req.id, 'always'), /逐次允许/);
  const onceReq = decideTrustRequest(legacy, req.id, 'once');
  assert.equal(onceReq.status, 'approved');
});

test('阶段4 连接器：日程/备忘录本地增删与 ICS/Markdown 导出，导出走 L2 逐次确认', async () => {
  let current = Date.parse('2027-01-02T00:00:00Z');
  const { app } = newApp({ nowMs: () => current });
  app.updateCompanion({ action: 'addDate', title: '生日', date: '07-02' });
  app.updateCompanion({ action: 'addReminder', text: '交报告', dueAt: '2027-01-03T01:00:00Z' });
  let snap = app.connectorAction({ action: 'calendarAdd', title: '项目评审', startAt: '2027-01-03T02:00:00Z', endAt: '2027-01-03T03:00:00Z', note: '带上方案' });
  assert.equal(snap.connectors.calendar.length, 1);
  snap = app.connectorAction({ action: 'noteAdd', title: '会议要点', content: '确认下一版范围', tags: ['工作', '评审'] });
  assert.equal(snap.connectors.notes.length, 1);
  const noteId = snap.connectors.notes[0].id;
  snap = app.connectorAction({ action: 'noteUpdate', id: noteId, content: '确认下一版范围，周五前给结论', pinned: true });
  assert.equal(snap.connectors.notes[0].pinned, true);

  assert.throws(() => app.exportConnector('calendar', { confirm: false }), (err) => err.status === 409);
  const ics = app.exportConnector('calendar', { confirm: true });
  assert.match(ics.content, /BEGIN:VCALENDAR/);
  assert.match(ics.content, /SUMMARY:项目评审/);
  assert.match(ics.content, /BEGIN:VALARM/);
  assert.match(ics.content, /SUMMARY:生日/);
  const md = app.exportConnector('notes', { confirm: true });
  assert.match(md.content, /# 团子的备忘录/);
  assert.match(md.content, /确认下一版范围，周五前给结论/);

  snap = app.snapshot();
  assert.ok(snap.trust.audit.some((a) => a.action === 'calendar.export' && a.level === 'L2' && a.status === 'success'));
  assert.ok(snap.trust.audit.some((a) => a.action === 'notes.export' && a.status === 'success'));
});

test('阶段5 人格自定义：性格/兴趣/说话风格可编辑并立即进入快照与聊天提示词', () => {
  const { app } = newApp();
  const snap = app.updatePersona({
    tagline: '住在书房里的小机灵',
    style: '干脆、爱用短句，偶尔讲个冷笑话',
    traits: ['机灵', '嘴硬', '爱总结'],
    interests: ['科幻小说', '咖啡', '夜聊'],
  });
  assert.equal(snap.owner.persona.tagline, '住在书房里的小机灵');
  assert.deepEqual(snap.owner.persona.traits, ['机灵', '嘴硬', '爱总结']);
  assert.deepEqual(snap.owner.persona.interests, ['科幻小说', '咖啡', '夜聊']);
  assert.match(snap.owner.persona.style, /干脆/);
  assert.throws(() => app.updatePersona({ traits: Array.from({ length: 9 }, (_, i) => `特点${i}`) }), /最多 8 个/);
});

test('HTTP 路由：companion / spaces / persona / connectors / trust 端点均打通', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-five-'));
  const instance = createServer({ dataDir: dir, provider: quietProvider, turnDelayMs: 0, maxTurns: 4, inviteCode: '' });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const reg = await api(base, '/api/auth/register', { method: 'POST', body: { username: 'fiveuser', password: 'secret123' } });
    assert.equal(reg.res.status, 200);
    const cookie = reg.cookie;
    const onboard = await api(base, '/api/onboarding', { method: 'POST', cookie, body: { petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' } });
    assert.equal(onboard.res.status, 200);
    const state0 = onboard.data.state;
    assert.ok(state0.companion && state0.spaces && state0.trust && state0.connectors);

    const comp = await api(base, '/api/companion', { method: 'POST', cookie, body: { action: 'addReminder', text: '喝水', dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() } });
    assert.equal(comp.res.status, 200);
    assert.equal(comp.data.state.companion.reminders.length, 1);
    const check = await api(base, '/api/companion/check', { method: 'POST', cookie, body: {} });
    assert.equal(check.res.status, 200);
    assert.ok(Array.isArray(check.data.events));

    const space = await api(base, '/api/spaces', { method: 'POST', cookie, body: { action: 'add', type: 'goal', title: '读完一本书' } });
    assert.equal(space.res.status, 200);
    assert.equal(space.data.state.spaces.cards.length, 1);

    const persona = await api(base, '/api/settings/persona', { method: 'POST', cookie, body: { style: '温柔但很直接', traits: ['真诚'], interests: ['阅读'] } });
    assert.equal(persona.res.status, 200);
    assert.equal(persona.data.state.owner.persona.style, '温柔但很直接');

    const note = await api(base, '/api/connectors', { method: 'POST', cookie, body: { action: 'noteAdd', title: '购物清单', content: '牛奶和茶叶' } });
    assert.equal(note.res.status, 200);
    assert.equal(note.data.state.connectors.notes.length, 1);

    const denied = await api(base, '/api/connectors/export', { method: 'POST', cookie, body: { kind: 'notes' } });
    assert.equal(denied.res.status, 409);
    const exported = await api(base, '/api/connectors/export', { method: 'POST', cookie, body: { kind: 'notes', confirm: true } });
    assert.equal(exported.res.status, 200);
    assert.match(exported.data.content, /购物清单/);
    assert.equal(exported.data.state.trust.audit[0].action, 'notes.export');

    const revokeAll = await api(base, '/api/trust/revoke-all', { method: 'POST', cookie, body: {} });
    assert.equal(revokeAll.res.status, 200);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('前端接线：我的空间、授权卡、人格编辑、语音输入、朗读和动态形象均已接入', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
  const worker = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  assert.match(html, /data-view="life"/);
  assert.match(html, /id="homeTrustPending"/);
  assert.match(html, /id="chatVoiceBtn"/);
  assert.match(html, /id="savePersonaBtn"/);
  assert.match(html, /id="ttsToggle"/);
  assert.match(js, /function renderLife\(/);
  assert.match(js, /function runProactiveCheck\(/);
  assert.match(js, /function speakPetText\(/);
  assert.match(js, /SpeechRecognition \|\| window\.webkitSpeechRecognition/);
  assert.match(js, /\/api\/companion\/check/);
  assert.match(css, /is-thinking/);
  assert.match(css, /is-speaking/);
  for (const route of ['/api/companion', '/api/companion/check', '/api/spaces', '/api/settings/persona', '/api/trust/request', '/api/trust/revoke', '/api/trust/revoke-all', '/api/connectors', '/api/connectors/export']) {
    assert.ok(worker.includes(route), `Worker 缺少路由 ${route}`);
    assert.ok(server.includes(route), `Node 服务缺少路由 ${route}`);
  }
});
