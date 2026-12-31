import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { makeSkillFetchStub } from './helpers/skill-fetch-stub.js';

const fakeProvider = {
  name: 'fake',
  label: '测试模型',
  async chatOwner({ text }) { return `回声：${text}`; },
  async roomTurn() { return '你好呀'; },
  async summarizeRoom() { return { headline: '测试摘要', points: ['要点'], shared: [], memory: '记住这次聊天' }; },
};

function newApp() {
  const app = createApp({
    persist: false,
    turnDelayMs: 0,
    maxTurns: 6,
    fetchImpl: makeSkillFetchStub().fetchImpl,
  });
  app.completeOnboarding({
    petName: '团子',
    avatar: '🐱',
    personality: 'curious',
    theme: 'study',
    roomName: '团子的深夜书房',
  });
  return app;
}

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const line = raw.find((c) => c.startsWith('pet_session='));
  return line ? line.split(';')[0] : '';
}

async function startTestServer(dataDir) {
  const instance = createServer({
    dataDir,
    provider: fakeProvider,
    turnDelayMs: 0,
    maxTurns: 2,
    inviteCode: '',
  });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  return { ...instance, base: `http://127.0.0.1:${port}` };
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

test('技能学习与取消：低风险技能可直接学会、可取消，取消后对话会重新触发学习', async () => {
  const app = newApp();

  const learned = app.learnSkill('weather.lookup');
  assert.equal(learned.learned, true);
  assert.equal(learned.pending, false);
  assert.equal(learned.proposal.status, 'approved');
  assert.ok(app.snapshot().owner.skills.some((s) => s.id === 'weather.lookup'));

  const again = app.learnSkill('weather.lookup');
  assert.equal(again.alreadyLearned, true);
  assert.equal(again.proposal, null);

  const revoked = app.revokeSkill('weather.lookup');
  assert.equal(revoked.removed, true);
  assert.ok(!app.snapshot().owner.skills.some((s) => s.id === 'weather.lookup'));
  assert.ok(app.journal.events.some((e) => e.type === 'skill.revoked' && e.payload.skillId === 'weather.lookup'));

  const chat = await app.chat('小雾，今天成都天气怎么样？');
  assert.equal(chat.proposal.skillId, 'weather.lookup');
  assert.equal(chat.proposal.status, 'approved');
  assert.ok(chat.learnedSkill);
  assert.ok(app.snapshot().owner.skills.some((s) => s.id === 'weather.lookup'));
});

test('技能学习与取消：需要授权的技能先申请，可取消申请或批准；核心能力不可取消', () => {
  const app = newApp();

  const requested = app.learnSkill('web.browse');
  assert.equal(requested.learned, false);
  assert.equal(requested.pending, true);
  assert.equal(requested.proposal.status, 'pending');
  assert.ok(!app.snapshot().owner.skills.some((s) => s.id === 'web.browse'));
  assert.equal(app.snapshot().skillsCatalog.find((s) => s.id === 'web.browse').pending, true);

  const duplicate = app.learnSkill('web.browse');
  assert.equal(duplicate.alreadyPending, true);
  assert.equal(duplicate.proposal.id, requested.proposal.id);

  const cancelled = app.revokeSkill('web.browse');
  assert.equal(cancelled.cancelledPending, true);
  assert.equal(cancelled.removed, false);
  assert.equal(cancelled.proposal.status, 'rejected');
  assert.equal(app.snapshot().skillsCatalog.find((s) => s.id === 'web.browse').pending, false);

  const requestedAgain = app.learnSkill('web.browse');
  assert.equal(requestedAgain.pending, true);
  const approved = app.decideProposal(requestedAgain.proposal.id, true);
  assert.equal(approved.status, 'approved');
  assert.ok(app.snapshot().owner.skills.some((s) => s.id === 'web.browse'));

  const revoked = app.revokeSkill('web.browse');
  assert.equal(revoked.removed, true);
  assert.ok(!app.snapshot().owner.skills.some((s) => s.id === 'web.browse'));

  const notInstalled = app.revokeSkill('message.send');
  assert.equal(notInstalled, null);
  assert.equal(app.learnSkill('douyin.login'), null);
  assert.equal(app.revokeSkill('message.send'), null);

  assert.equal(app.learnSkill('core.chat'), null);
  assert.equal(app.revokeSkill('core.chat'), null);
  assert.equal(app.learnSkill('not.exist'), null);
  assert.equal(app.revokeSkill('not.exist'), null);
});

test('技能接口：学习、取消申请、取消学习、未知技能 404 全链路可用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-skills-'));
  const srv = await startTestServer(dir);
  try {
    const reg = await api(srv.base, '/api/auth/register', {
      method: 'POST',
      body: { username: 'skilltester', password: 'secret123' },
    });
    assert.equal(reg.res.status, 200);
    const cookie = reg.cookie;

    const ob = await api(srv.base, '/api/onboarding', {
      method: 'POST',
      cookie,
      body: { petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' },
    });
    assert.equal(ob.res.status, 200);

    const learn = await api(srv.base, '/api/skills/weather.lookup/learn', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(learn.res.status, 200);
    assert.equal(learn.data.learned, true);
    assert.equal(learn.data.skill.name, '查天气');

    const state1 = await api(srv.base, '/api/state', { cookie });
    assert.ok(state1.data.owner.skills.some((s) => s.id === 'weather.lookup'));

    const pending = await api(srv.base, '/api/skills/web.browse/learn', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(pending.res.status, 200);
    assert.equal(pending.data.pending, true);
    assert.equal(pending.data.proposal.status, 'pending');

    const cancelPending = await api(srv.base, '/api/skills/web.browse/revoke', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(cancelPending.res.status, 200);
    assert.equal(cancelPending.data.cancelledPending, true);

    const revoke = await api(srv.base, '/api/skills/weather.lookup/revoke', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(revoke.res.status, 200);
    assert.equal(revoke.data.removed, true);

    const state2 = await api(srv.base, '/api/state', { cookie });
    assert.ok(!state2.data.owner.skills.some((s) => s.id === 'weather.lookup'));

    const unknown = await api(srv.base, '/api/skills/not.exist/learn', {
      method: 'POST',
      cookie,
      body: {},
    });
    assert.equal(unknown.res.status, 404);
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('前端技能行与 Worker 路由都包含学习/取消入口', () => {
  const web = fs.readFileSync(new URL('../src/web/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/web/styles.css', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');
  const worker = fs.readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.match(web, /data-skill-learn/);
  assert.match(web, /data-skill-revoke/);
  assert.match(web, /skill-state toggle/);
  assert.match(web, /stateText = has \? '已学会' : \(pending \? '待批准' : '未学'\)/);
  assert.doesNotMatch(web, /skill-row-side/);
  assert.doesNotMatch(web, /skill-action-btn/);
  assert.match(css, /\.skill-state\.toggle/);
  assert.match(html, /点右侧状态标签可以学会或取消/);
  assert.match(worker, /\/api\\\/skills\\\/\(\[\^\/\]\+\)\\\/\(learn\|revoke\)/);
});

test('首页不展示技能和闲聊快捷按钮，已学会技能在「它的本事」里提供试试入口', () => {
  const root = process.cwd();
  const web = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const skills = fs.readFileSync(path.join(root, 'src/core/skills.js'), 'utf8');

  // 首页不再出现问天气/读网页/随便聊聊快捷气泡，相关旧逻辑清理干净
  assert.doesNotMatch(html, /homeChips|data-chip|问天气（自动学）|读网页（要批准）|随便聊聊/);
  assert.doesNotMatch(web, /homeChips|data-chip/);
  assert.doesNotMatch(css, /\.chips\b|\.chip\b/);

  // 技能目录带示例问题；房间技能行只在已学会时出现轻量「试试」文字入口，不自动发送
  assert.match(skills, /examplePrompt: '今天成都天气怎么样？'/);
  assert.match(skills, /examplePrompt: '帮我搜索一下：'/);
  assert.match(skills, /examplePrompt: '帮我读一下这个网页：'/);
  assert.match(web, /data-skill-try/);
  assert.match(web, /var tryBtn = has && examplePrompt/);
  assert.match(css, /\.skill-try\s*\{/);
  const tryStart = web.indexOf('function useSkillExample(skillId) {');
  const tryEnd = web.indexOf('function learnSkill(skillId) {', tryStart);
  const tryBody = web.slice(tryStart, tryEnd);
  assert.ok(tryStart >= 0 && tryEnd > tryStart);
  assert.ok(tryBody.includes("setView('home')"));
  assert.ok(tryBody.includes('input.value = skill.examplePrompt'));
  assert.ok(tryBody.includes('input.focus()'));
  assert.ok(!tryBody.includes('submitChat'), '试试入口只填入示例，不自动发送');

  // 首页改为纵向弹性布局，聊天卡吃掉剩余高度且底部仅留底栏间距
  assert.match(css, /\.view\[data-view="home"\]\.active\s*\{[^}]*display: flex;[^}]*padding-bottom: 92px;/);
  assert.match(css, /\.view\[data-view="home"\] \.chat-card\s*\{[^}]*flex: 1 1 0;/);
  assert.match(css, /\.view\[data-view="home"\] \.chat-list\s*\{[^}]*flex: 1 1 0;[^}]*max-height: none;/);
});
