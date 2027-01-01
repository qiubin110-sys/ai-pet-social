import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { ensureTrust, buildTrustView } from '../src/core/trust.js';
import { registerOrderProvider, createOrderProvider } from '../src/core/order-provider.js';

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

function onboardedApp({ env = {}, now }) {
  const app = createApp({
    persist: false,
    turnDelayMs: 0,
    provider: fakeProvider,
    env,
    ...(now ? { now } : {}),
  });
  app.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });
  return app;
}

test('订单入口默认未接入：如实返回预留状态，不伪造候选/订单/跳转，并保留状态快照', async () => {
  const app = onboardedApp({ env: { ORDER_PROVIDER: 'none' } });
  let snap = app.snapshot();
  assert.equal(snap.orderEntry.configured, false);
  assert.equal(snap.orderEntry.available, false);
  assert.equal(snap.orderEntry.provider.id, 'none');
  assert.match(snap.orderEntry.message, /订单入口已经预留/);
  assert.ok(snap.orderEntry.steps.includes('去官方小程序下单支付'));
  assert.equal(JSON.stringify(snap.orderEntry).includes('handoffToken'), false);

  const intent = await app.orderIntent({ text: '我想买牛奶' });
  assert.equal(intent.configured, false);
  assert.equal(intent.status, 'provider_not_configured');
  assert.deepEqual(intent.candidates, []);
  assert.match(intent.message, /第三方平台还没有接入/);
  snap = app.snapshot();
  assert.equal(snap.orderEntry.recentIntents[0].text, '我想买牛奶');
  assert.equal(snap.trust.pending.length, 0);

  assert.throws(() => app.orderConfirm({ candidateId: 'cand_missing' }), (err) => err.status === 409 && /还没有接入/.test(err.message));
  await assert.rejects(() => app.orderHandoff({ orderId: 'ord_missing', token: 'nope' }), (err) => err.status === 404);
});

test('订单入口适配层：候选 → 订单草稿 → order.submit 逐次确认 → 一次性令牌 handoff → 审计', async () => {
  let current = Date.parse('2027-01-02T01:00:00Z');
  let handoffCalls = 0;
  registerOrderProvider(createOrderProvider({
    id: 'test-order-entry',
    label: '测试订单平台',
    isConfigured: (env) => env.ORDER_PROVIDER === 'test-order-entry' && env.ORDER_TEST_KEY === 'ok',
    async searchCandidates({ text }) {
      if (!text.includes('咖啡')) return [];
      return [{ title: '冰美式', merchant: '测试咖啡店', amount: 18, currency: 'CNY', fulfillment: '到店自取', note: '少冰' }];
    },
    async buildHandoff({ order }) {
      handoffCalls += 1;
      return { type: 'url', url: `https://example.com/official-order/${order.id}` };
    },
  }));
  const env = { ORDER_PROVIDER: 'test-order-entry', ORDER_TEST_KEY: 'ok' };
  const app = onboardedApp({ env, now: () => current });
  let snap = app.snapshot();
  assert.equal(snap.orderEntry.configured, true);
  assert.equal(snap.orderEntry.available, true);
  assert.equal(snap.orderEntry.provider.label, '测试订单平台');

  const intent = await app.orderIntent({ text: '帮我点一杯冰美式咖啡' });
  assert.equal(intent.status, 'candidates');
  assert.equal(intent.candidates.length, 1);
  const candidate = intent.candidates[0];
  assert.ok(candidate.id);

  // 无候选匹配时如实追问，不伪造候选
  const unclear = await app.orderIntent({ text: '随便来点东西' });
  assert.equal(unclear.status, 'needs_clarification');
  assert.deepEqual(unclear.candidates, []);

  const confirm = app.orderConfirm({ candidateId: candidate.id, amountLimit: 25 });
  assert.equal(confirm.trustRequest.action, 'order.submit');
  assert.equal(confirm.trustRequest.level, 'L2');
  assert.equal(confirm.trustRequest.title, '提交订单');
  assert.match(confirm.trustRequest.target, /¥25/);
  assert.equal(confirm.order.status, 'pending_confirmation');
  const orderId = confirm.order.id;
  snap = app.snapshot();
  assert.equal(snap.orderEntry.recentOrders[0].status, 'pending_confirmation');
  assert.equal(snap.trust.pending.length, 1);
  assert.equal(snap.trust.pending[0].action, 'order.submit');

  // 未经大权限确认：伪造令牌被拒
  await assert.rejects(() => app.orderHandoff({ orderId, token: 'forged-token' }), (err) => err.status === 403);
  // 支付类大权限不提供“今天/一直允许”
  await assert.rejects(() => app.decideTrust(confirm.trustRequest.id, 'day'), /逐次允许/);

  const approved = await app.decideTrust(confirm.trustRequest.id, 'once');
  assert.equal(approved.executed.kind, 'order');
  assert.equal(approved.executed.orderId, orderId);
  assert.ok(approved.executed.handoffToken);
  assert.equal(approved.snapshot.orderEntry.recentOrders[0].status, 'confirmed');
  assert.equal(JSON.stringify(approved.snapshot).includes(approved.executed.handoffToken), false);

  const handoff = await app.orderHandoff({ orderId, token: approved.executed.handoffToken });
  assert.equal(handoff.handoff.type, 'url');
  assert.equal(handoff.handoff.url, `https://example.com/official-order/${orderId}`);
  assert.equal(handoff.order.status, 'handoff_issued');
  assert.equal(handoffCalls, 1);
  snap = app.snapshot();
  assert.ok(snap.trust.audit.some((a) => a.action === 'order.submit' && a.status === 'approved'));
  assert.ok(snap.trust.audit.some((a) => a.action === 'order.handoff' && a.status === 'success'));

  // 一次性令牌：重复使用被拒，不再次调用第三方
  await assert.rejects(() => app.orderHandoff({ orderId, token: approved.executed.handoffToken }), (err) => err.status === 409 && /用过/.test(err.message));
  assert.equal(handoffCalls, 1);

  // 取消确认：订单变为 denied，无令牌可用
  const intent2 = await app.orderIntent({ text: '再来一杯咖啡' });
  const confirm2 = app.orderConfirm({ candidateId: intent2.candidates[0].id });
  assert.equal(confirm2.order.amountLimit, 18);
  const denied = await app.decideTrust(confirm2.trustRequest.id, 'deny');
  assert.equal(denied.executed, null);
  assert.equal(denied.snapshot.orderEntry.recentOrders[0].status, 'denied');

  // 令牌过期：10 分钟后不能跳转
  const intent3 = await app.orderIntent({ text: '第三杯咖啡' });
  const confirm3 = app.orderConfirm({ candidateId: intent3.candidates[0].id, amountLimit: 20 });
  const approved3 = await app.decideTrust(confirm3.trustRequest.id, 'once');
  current += 11 * 60 * 1000;
  await assert.rejects(() => app.orderHandoff({ orderId: confirm3.order.id, token: approved3.executed.handoffToken }), (err) => err.status === 409 && /过期/.test(err.message));
});

test('订单入口动作与大权限目录：order.submit / payment.pay / account.authorize 均为 L2', () => {
  const view = buildTrustView(ensureTrust(null));
  for (const action of ['order.submit', 'payment.pay', 'account.authorize']) {
    const found = view.actionCatalog.find((a) => a.action === action);
    assert.ok(found, `缺少大权限动作 ${action}`);
    assert.equal(found.level, 'L2');
  }
});

test('HTTP 路由：order intent / confirm / trust / handoff 与健康检查状态打通', async () => {
  registerOrderProvider(createOrderProvider({
    id: 'test-order-http',
    label: 'HTTP 测试平台',
    isConfigured: (env) => env.ORDER_PROVIDER === 'test-order-http' && env.ORDER_TEST_HTTP_KEY === 'ok',
    async searchCandidates() {
      return [{ title: '牛奶', merchant: '测试超市', amount: 12.5, fulfillment: '送到家' }];
    },
    async buildHandoff({ order }) {
      return { type: 'url', url: `https://example.com/http-order/${order.id}` };
    },
  }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-order-'));
  const instance = createServer({
    dataDir: dir,
    provider: fakeProvider,
    turnDelayMs: 0,
    maxTurns: 4,
    inviteCode: '',
    env: { ORDER_PROVIDER: 'test-order-http', ORDER_TEST_HTTP_KEY: 'ok' },
  });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${instance.server.address().port}`;
  try {
    const health = await api(base, '/api/health');
    assert.equal(health.data.orderProvider.id, 'test-order-http');
    assert.equal(health.data.orderProvider.configured, true);

    const reg = await api(base, '/api/auth/register', { method: 'POST', body: { username: 'orderuser', password: 'secret123' } });
    assert.equal(reg.res.status, 200);
    const cookie = reg.cookie;
    const onboard = await api(base, '/api/onboarding', { method: 'POST', cookie, body: { petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' } });
    assert.equal(onboard.res.status, 200);
    assert.equal(onboard.data.state.orderEntry.configured, true);

    const intent = await api(base, '/api/order/intent', { method: 'POST', cookie, body: { text: '帮我买牛奶' } });
    assert.equal(intent.res.status, 200);
    assert.equal(intent.data.status, 'candidates');
    assert.equal(intent.data.candidates.length, 1);
    const candidateId = intent.data.candidates[0].id;

    const confirm = await api(base, '/api/order/confirm', { method: 'POST', cookie, body: { candidateId } });
    assert.equal(confirm.res.status, 200);
    assert.equal(confirm.data.trustRequest.action, 'order.submit');
    assert.equal(confirm.data.state.trust.pending.length, 1);

    const approved = await api(base, '/api/trust/request', { method: 'POST', cookie, body: { id: confirm.data.trustRequest.id, decision: 'once' } });
    assert.equal(approved.res.status, 200);
    assert.equal(approved.data.executed.kind, 'order');
    assert.ok(approved.data.executed.handoffToken);

    const handoff = await api(base, '/api/order/handoff', { method: 'POST', cookie, body: { orderId: confirm.data.order.id, token: approved.data.executed.handoffToken } });
    assert.equal(handoff.res.status, 200);
    assert.equal(handoff.data.handoff.url, `https://example.com/http-order/${confirm.data.order.id}`);
    assert.equal(handoff.data.state.orderEntry.recentOrders[0].status, 'handoff_issued');

    const replay = await api(base, '/api/order/handoff', { method: 'POST', cookie, body: { orderId: confirm.data.order.id, token: approved.data.executed.handoffToken } });
    assert.equal(replay.res.status, 409);
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('前端订单入口与文档接线：聊天旁入口、未接入说明、接口路由均已预留', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
  const worker = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  assert.match(html, /id="chatOrderBtn"/);
  assert.match(html, /id="orderMask"/);
  assert.match(html, /id="orderSheetContent"/);
  assert.match(html, /订单入口/);
  assert.match(js, /function renderOrderSheet\(/);
  assert.match(js, /订单入口已预留/);
  assert.match(js, /\/api\/order\/intent/);
  assert.match(js, /\/api\/order\/confirm/);
  assert.match(js, /\/api\/order\/handoff/);
  assert.match(js, /lianchong:order-handoff/);
  assert.match(css, /\.order-status-card/);
  for (const route of ['/api/order/intent', '/api/order/confirm', '/api/order/handoff']) {
    assert.ok(worker.includes(route), `Worker 缺少路由 ${route}`);
    assert.ok(server.includes(route), `Node 服务缺少路由 ${route}`);
  }
  assert.ok(worker.includes('orderProvider: publicOrderProviderView(getOrderProvider(env))'));
  assert.ok(server.includes('orderProvider: publicOrderProviderView(getOrderProvider(env))'));
  assert.ok(fs.existsSync(path.join(root, 'docs/ORDER-PROVIDER.md')));
});
