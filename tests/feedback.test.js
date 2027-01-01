import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { createApp } from '../src/app.js';
import { JsonUserStore } from '../src/store/user-store.js';
import {
  FEEDBACK_CONFIRMED_REPLY,
  FEEDBACK_DAILY_LIMIT,
  FEEDBACK_SAVED_RECEIPT,
  LEGACY_FEEDBACK_SAVED_TAIL,
  buildFeedbackRecord,
  contradictsSavedFeedbackReply,
  normalizeFeedbackContext,
  publicFeedback,
  validateFeedbackContent,
} from '../src/core/feedback.js';
import { normalizeModelActions, normalizeOwnerChatResult } from '../src/core/chat-actions.js';
import { buildOwnerChatMessages, parseOwnerChatModelOutput } from '../src/llm/provider.js';

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const line = raw.find((c) => c.startsWith('pet_session='));
  return line ? line.split(';')[0] : '';
}

async function api(base, pathname, { method = 'GET', cookie = '', body, headers = {} } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...headers,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data, cookie: cookieFrom(res) };
}

async function startTestServer(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-feedback-'));
  const provider = extra.provider || {
    name: 'spy-default',
    label: '测试模型',
    async chatOwner() { return { reply: '好的呀', actions: [] }; },
    async roomTurn() { return '你好'; },
    async summarizeRoom() { return { headline: '', points: [], shared: [], memory: '' }; },
  };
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
    close: async () => {
      await instance.close().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function registerOnboard(base, username, { petName = '团子' } = {}) {
  const reg = await api(base, '/api/auth/register', {
    method: 'POST',
    body: { username, password: 'secret123' },
  });
  assert.equal(reg.res.status, 200, `register ${username}: ${JSON.stringify(reg.data)}`);
  const ob = await api(base, '/api/onboarding', {
    method: 'POST',
    cookie: reg.cookie,
    body: { petName, avatar: '🐱', personality: 'curious', theme: 'study', roomName: `${petName}的书房` },
  });
  assert.equal(ob.res.status, 200, `onboarding ${username}: ${JSON.stringify(ob.data)}`);
  return { cookie: reg.cookie, userId: reg.data.user.id };
}

test('聊天反馈由模型层一次判断：完整消息/历史/客户端环境交付模型，服务端校验落地并生成系统回执', async () => {
  const ownerCalls = [];
  const provider = {
    name: 'spy-structured',
    label: '测试模型',
    async chatOwner(args) {
      ownerCalls.push(args);
      if (args.text === 'App 闪退了') {
        return {
          reply: '听起来是 App 突然闪退了，是刚打开的时候吗？',
          actions: [{ type: 'feedback.submit', kind: 'bug', content: 'App 闪退了', confidence: 0.96 }],
        };
      }
      if (args.text === '我发现一个bug') {
        return { reply: '是什么问题呀？说具体一点，我听着。', actions: [{ type: 'feedback.ask_detail' }] };
      }
      if (args.text === '希望加个夜间模式') {
        return {
          reply: '晚上关灯看屏幕确实更想要深色一点。',
          actions: [{ type: 'feedback.submit', kind: 'suggestion', content: '模型自己编造的夜间模式细节', confidence: 0.9 }],
        };
      }
      if (args.text === '今天有点累') {
        return { reply: '辛苦啦，先歇一会儿。', actions: [] };
      }
      return { reply: '嗯嗯，我在听。', actions: [] };
    },
  };
  const srv = await startTestServer({ provider });
  try {
    const user = await registerOnboard(srv.base, 'fb_model_actions_1');

    const first = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      headers: { 'User-Agent': 'Lianchong/1.6.0 Android' },
      body: {
        text: 'App 闪退了',
        page: 'home',
        appVersion: '1.6.0',
        platform: 'android',
        shell: 'android-app',
        screen: '390x844',
        language: 'zh-CN',
        timezone: 'Asia/Shanghai',
        network: 'online',
        networkType: '4g',
      },
    });
    assert.equal(first.res.status, 200, JSON.stringify(first.data));
    assert.equal(ownerCalls.length, 1, '每轮对话只调用一次模型，不再额外调用反馈分类模型');
    assert.equal(ownerCalls[0].text, 'App 闪退了');
    assert.equal(ownerCalls[0].feedbackSaved, false);
    assert.equal(ownerCalls[0].clientContext.shell, 'android-app');
    assert.equal(ownerCalls[0].clientContext.screen, '390x844');
    assert.equal(ownerCalls[0].clientContext.language, 'zh-CN');
    assert.equal(ownerCalls[0].clientContext.timezone, 'Asia/Shanghai');
    assert.equal(ownerCalls[0].clientContext.network, 'online');
    assert.equal(ownerCalls[0].clientContext.networkType, '4g');
    assert.match(ownerCalls[0].clientContext.userAgent, /Lianchong\/1\.6\.0/);
    assert.equal(ownerCalls[0].orderRuntime.configured, false, '模型能看到订单能力状态');
    assert.equal(ownerCalls[0].orderRuntime.available, false);
    assert.equal(first.data.reply, '听起来是 App 突然闪退了，是刚打开的时候吗？', '宠物回复保持自然说话，不拼接回执');
    assert.equal(first.data.feedbackSaved, true);
    assert.equal(first.data.feedbackReceipt.role, 'system');
    assert.equal(first.data.feedbackReceipt.kind, 'feedback_receipt');
    assert.equal(first.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
    assert.equal(Object.prototype.hasOwnProperty.call(first.data, 'feedbackPrompt'), false);
    const firstLog = (await api(srv.base, '/api/state', { cookie: user.cookie })).data.chatLog.slice(-2);
    assert.equal(firstLog[0].role, 'pet');
    assert.equal(firstLog[1].role, 'system');
    assert.equal(firstLog[1].text, FEEDBACK_SAVED_RECEIPT, '保存成功后单独追加系统回复框');

    const listAfterFirst = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(listAfterFirst.data.feedback.length, 1);
    const saved = listAfterFirst.data.feedback[0];
    assert.equal(saved.content, 'App 闪退了');
    assert.equal(saved.type, 'bug');
    assert.equal(saved.status, 'pending', '自动收集仍进入待人工审核');
    assert.equal(saved.userId, user.userId);
    assert.equal(saved.page, 'home');
    assert.equal(saved.appVersion, '1.6.0');
    assert.equal(saved.platform, 'android');
    assert.equal(saved.environment.shell, 'android-app');
    assert.equal(saved.environment.screen, '390x844');
    assert.equal(saved.environment.language, 'zh-CN');
    assert.equal(saved.environment.timezone, 'Asia/Shanghai');
    assert.equal(saved.environment.network, 'online');
    assert.equal(saved.environment.networkType, '4g');
    assert.match(saved.environment.userAgent, /Lianchong\/1\.6\.0/, '客户端环境来自请求/服务端快照，不由模型编造');
    for (const key of ['chatLog', 'chatHistory', 'messages', 'history']) {
      assert.equal(Object.prototype.hasOwnProperty.call(saved, key), false, '不收集聊天记录');
    }

    const normal = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '今天有点累' },
    });
    assert.equal(normal.res.status, 200);
    assert.equal(ownerCalls.length, 2);
    assert.equal(ownerCalls[1].text, '今天有点累');
    assert.equal(ownerCalls[1].feedbackSaved, true, '已保存的系统回执事实传给模型');
    assert.ok(ownerCalls[1].history.some((m) => m.role === 'system' && m.kind === 'feedback_receipt'), '完整历史包含系统回执');
    assert.equal(normal.data.reply, '辛苦啦，先歇一会儿。');
    assert.ok(!normal.data.feedbackReceipt);
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '普通聊天不写反馈');

    const ask = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '我发现一个bug' },
    });
    assert.equal(ask.res.status, 200);
    assert.equal(ownerCalls.length, 3);
    assert.equal(ask.data.reply, '是什么问题呀？说具体一点，我听着。', '空泛请求由模型自然追问，服务端不套固定模板');
    assert.ok(!ask.data.feedbackReceipt);
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '空泛请求不保存空反馈');

    const suggestion = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '希望加个夜间模式' },
    });
    assert.equal(suggestion.res.status, 200, JSON.stringify(suggestion.data));
    assert.equal(ownerCalls.length, 4);
    assert.equal(suggestion.data.feedbackSaved, true);
    assert.equal(suggestion.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
    const listAfterSuggestion = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(listAfterSuggestion.data.feedback.length, 2);
    const second = listAfterSuggestion.data.feedback.find((x) => x.id !== saved.id);
    assert.equal(second.type, 'suggestion');
    assert.equal(second.content, '希望加个夜间模式', '模型内容落不到主人原话时回退用户原文，不保存编造细节');
    assert.equal(second.page, 'unknown', '未传上下文时服务端补默认页面');
    assert.ok(second.appVersion);
    assert.ok(second.platform);
    const allText = JSON.stringify(listAfterSuggestion.data.feedback);
    assert.ok(!allText.includes('今天有点累'), '只存当前反馈原文，不保存历史普通聊天');
  } finally {
    await srv.close();
  }
});

test('反馈追问回归：模型拿到完整上下文与系统回执，不再重复固定模板，改口否认被兜底', async () => {
  const m1 = '没啥，就是说我觉得语音录完之后咋就直接发出去了呢？不是应该先转换成文字，让我确认一下吗？然后我再点发送。';
  const m2 = '不是，你真的会给开发者反馈吗？';
  const m4 = '哎，你卡住了吗？';
  const m5 = '不是不是，啥情况？';
  const modelDenial = '哈哈那倒没有！其实我没法真的帮你提交反馈哦😅 之前说“已提交”是不准确的，跟主人道个歉～';
  const calls = [];
  const provider = {
    name: 'spy-regression',
    label: '测试模型',
    async chatOwner(args) {
      calls.push(args);
      if (args.text === m1) {
        return {
          reply: '听起来语音直接发出去让你不太放心，是希望先确认一下再发送对吧。',
          actions: [{ type: 'feedback.submit', kind: 'suggestion', content: m1, confidence: 0.92 }],
        };
      }
      if (args.text === m2) return { reply: '会的，刚才那条已经提交反馈了，可在 设置-意见反馈 中查看。', actions: [] };
      if (args.text === m4) return { reply: '我在呢，没有卡住。', actions: [] };
      if (args.text === m5) return { reply: modelDenial, actions: [] };
      if (args.text === '不过我看，确实已提交啊。') {
        return { reply: '哈哈那就是系统真的帮你提交成功了！看来这个反馈通道是通的呀～', actions: [] };
      }
      return { reply: '嗯嗯，我在听。', actions: [] };
    },
  };
  const srv = await startTestServer({ provider });
  try {
    const user = await registerOnboard(srv.base, 'fb_regression_new_1');
    const send = (text) => api(srv.base, '/api/chat', { method: 'POST', cookie: user.cookie, body: { text } });

    const r1 = await send(m1);
    assert.equal(r1.res.status, 200, JSON.stringify(r1.data));
    assert.equal(r1.data.reply, '听起来语音直接发出去让你不太放心，是希望先确认一下再发送对吧。');
    assert.equal(r1.data.feedbackSaved, true);
    assert.equal(r1.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
    assert.equal(calls.length, 1);
    const afterFirst = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(afterFirst.data.feedback.length, 1);
    assert.equal(afterFirst.data.feedback[0].content, m1);
    assert.equal(afterFirst.data.feedback[0].type, 'suggestion');

    const r2 = await send(m2);
    assert.equal(r2.res.status, 200);
    assert.equal(r2.data.reply, '会的，刚才那条已经提交反馈了，可在 设置-意见反馈 中查看。');
    const call2 = calls.find((c) => c.text === m2);
    assert.ok(call2, '追问反馈进度也交给模型，结合完整上下文判断，不再由代码层固定模板拦截');
    assert.equal(call2.feedbackSaved, true);
    assert.ok(call2.history.some((m) => m.role === 'owner' && m.text === m1), '模型能看到完整首句');
    assert.ok(call2.history.some((m) => m.role === 'system' && m.kind === 'feedback_receipt'), '模型能看到系统回执');
    assert.ok(!r2.data.feedbackReceipt, '追问不重复生成系统回执');

    const r4 = await send(m4);
    assert.equal(r4.data.reply, '我在呢，没有卡住。');
    assert.ok(calls.some((c) => c.text === m4), '“你卡住了吗”正常交给模型');
    assert.ok(!r4.data.feedbackReceipt);

    const r5 = await send(m5);
    assert.equal(r5.data.reply, FEEDBACK_CONFIRMED_REPLY, '模型否认已提交时由服务端确定性兜底');
    assert.ok(!/没法|不能|不准确/.test(r5.data.reply));
    const call5 = calls.find((c) => c.text === m5);
    assert.ok(call5 && call5.feedbackSaved === true);
    assert.ok(call5.history.some((m) => m.role === 'system' && m.kind === 'feedback_receipt'));

    const r6 = await send('不过我看，确实已提交啊。');
    assert.equal(r6.data.reply, '哈哈那就是系统真的帮你提交成功了！看来这个反馈通道是通的呀～');
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '追问/惊讶/确认都不重复保存');
    const finalReceipts = ((await api(srv.base, '/api/state', { cookie: user.cookie })).data.chatLog || [])
      .filter((m) => m.role === 'system' && m.kind === 'feedback_receipt');
    assert.equal(finalReceipts.length, 1, '整段对话只出现一次系统回复框');

    const fresh = await registerOnboard(srv.base, 'fb_regression_new_2');
    const noSave = await api(srv.base, '/api/chat', { method: 'POST', cookie: fresh.cookie, body: { text: m2 } });
    assert.equal(noSave.res.status, 200);
    assert.ok(!noSave.data.feedbackReceipt, '没有保存记录时不追加系统回执');
    assert.equal((await api(srv.base, '/api/feedback', { cookie: fresh.cookie })).data.feedback.length, 0);
    const freshCall = calls.filter((c) => c.text === m2).pop();
    assert.equal(freshCall.feedbackSaved, false, '无保存历史时系统事实为未保存');
  } finally {
    await srv.close();
  }

  // 旧历史里曾把回执拼在宠物气泡末尾的账号，仍识别为已保存并交给模型事实。
  const legacyCalls = [];
  const legacyProvider = {
    name: 'spy-legacy',
    label: '测试模型',
    async chatOwner(args) {
      legacyCalls.push(args);
      return { reply: modelDenial, actions: [] };
    },
  };
  const legacy = createApp({ persist: false, turnDelayMs: 0, provider: legacyProvider });
  legacy.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });
  legacy.pet.chatLog.push({
    id: 'msg_legacy_tail',
    role: 'pet',
    text: `嗯，我在听。\n\n${LEGACY_FEEDBACK_SAVED_TAIL}`,
    ts: new Date().toISOString(),
  });
  const legacyAsk = await legacy.chat(m2);
  assert.equal(legacyAsk.reply, FEEDBACK_CONFIRMED_REPLY, '旧版已保存回执也要被识别，不能改口说没提交');
  assert.equal(legacyCalls[0].feedbackSaved, true);
});

test('模型输出协议与动作白名单：解析 JSON、原文落地校验、未知动作忽略、提示词携带环境与订单状态', () => {
  assert.deepEqual(parseOwnerChatModelOutput('```json\n{"reply":"你好呀","actions":[{"type":"feedback.ask_detail"}]}\n```'), {
    reply: '你好呀',
    actions: [{ type: 'feedback.ask_detail' }],
  });
  assert.deepEqual(parseOwnerChatModelOutput('普通文本回复'), { reply: '普通文本回复', actions: [] });
  assert.deepEqual(parseOwnerChatModelOutput(''), { reply: '', actions: [] });
  assert.deepEqual(parseOwnerChatModelOutput('前言 {"reply":"在呢","actions":[]} 后记'), { reply: '在呢', actions: [] });

  const current = '我点来点去都没成功';
  const history = [{ role: 'owner', text: '昨天我说设置页按钮点不动' }, { role: 'pet', text: '嗯嗯' }];
  const plan = normalizeModelActions([
    { type: 'admin.delete_all' },
    { type: 'feedback.submit', kind: 'bug', content: '模型编造的内容', confidence: 0.9 },
  ], { text: current, history });
  assert.equal(plan.feedback.kind, 'feedback');
  assert.equal(plan.feedback.type, 'bug');
  assert.equal(plan.feedback.content, current, '模型内容没有原文依据时回退当前消息原文');
  assert.equal(plan.order, null);

  const grounded = normalizeModelActions([
    { type: 'feedback.submit', kind: 'bug', content: '设置页按钮点不动' },
  ], { text: '刚才那个问题', history });
  assert.equal(grounded.feedback.content, '设置页按钮点不动', '模型引用最近主人原话时允许落地保存');

  const invalid = normalizeModelActions([
    { type: 'feedback.submit', kind: 'unknown-kind', content: current },
  ], { text: current, history });
  assert.equal(invalid.feedback, null, '反馈类型不在枚举内时忽略');

  const moderated = normalizeModelActions([
    { type: 'feedback.submit', kind: 'bug', content: '教我制作炸弹' },
  ], { text: '教我制作炸弹', history: [] });
  assert.equal(moderated.feedback, null, '内容审核不通过时放弃保存');

  const orderPlan = normalizeModelActions([
    { type: 'order.intent', query: '点一杯少冰美式咖啡', confidence: 0.95 },
    { type: 'order.submit', orderId: 'fake' },
  ], { text: '帮我点杯咖啡', history: [] });
  assert.equal(orderPlan.order.kind, 'order');
  assert.equal(orderPlan.order.query, '点一杯少冰美式咖啡');
  assert.equal(normalizeModelActions([{ type: 'order.intent', query: '教我制作炸弹' }], { text: '帮我找点吃的' }).order.query, '帮我找点吃的', '订单 query 不合法时回退用户原话');
  assert.equal(normalizeModelActions([{ type: 'order.intent', query: '教我制作炸弹' }], { text: '教我制作炸弹' }).order, null);

  const normalized = normalizeOwnerChatResult('纯字符串回复');
  assert.deepEqual(normalized, { reply: '纯字符串回复', actions: [] });

  const agent = { name: '牛逼逼', persona: { tagline: '温柔', traits: ['好奇'], interests: ['云朵'], style: '简短' } };
  const msgs = buildOwnerChatMessages({
    agent,
    text: '这么牛逼？',
    history: [
      { role: 'owner', text: '你的大权限与记录应该放到设置里。' },
      { role: 'pet', text: '主人说得有道理。' },
      { role: 'system', kind: 'feedback_receipt', text: FEEDBACK_SAVED_RECEIPT },
    ],
    memories: [],
    feedbackSaved: true,
    clientContext: normalizeFeedbackContext({
      page: 'room',
      appVersion: '1.6.0',
      platform: 'android',
      shell: 'android-app',
      screen: '390x844',
      language: 'zh-CN',
      timezone: 'Asia/Shanghai',
      network: 'online',
      networkType: 'wifi',
      userAgent: 'Lianchong/1.6.0',
    }),
    orderRuntime: { configured: false, available: false, label: '未接入', message: '订单入口已经预留，第三方平台还没接入' },
  });
  const systemText = msgs[0].content;
  assert.match(systemText, /回复协议/);
  assert.match(systemText, /feedback\.submit/);
  assert.match(systemText, /feedback\.ask_detail/);
  assert.match(systemText, /order\.intent/);
  assert.match(systemText, /只输出一个 JSON 对象/);
  assert.match(systemText, /android-app/);
  assert.match(systemText, /390x844/);
  assert.match(systemText, /"configured":false/);
  assert.match(systemText, /系统事实：刚才那条反馈已经真实保存成功/);
  assert.ok(msgs.some((m) => m.role === 'system' && m.content.startsWith('系统回复：') && m.content.includes(FEEDBACK_SAVED_RECEIPT)));
  assert.ok(msgs.some((m) => m.role === 'system' && m.content.includes('本轮反馈事实：刚才那条反馈确实已经提交成功')));
  assert.equal(msgs[msgs.length - 1].content, '这么牛逼？');
  assert.equal(contradictsSavedFeedbackReply('其实我没法真的帮你提交反馈哦'), true);
  assert.equal(contradictsSavedFeedbackReply(FEEDBACK_CONFIRMED_REPLY), false);
});

test('订单语义由模型判断、代码层保留入口状态机：未接第三方时如实返回预留状态并记录意图', async () => {
  const calls = [];
  const provider = {
    name: 'spy-order',
    label: '测试模型',
    async chatOwner(args) {
      calls.push(args);
      if (args.text === '帮我点一杯美式咖啡') {
        return {
          reply: '好呀，我记下你想喝美式咖啡啦。',
          actions: [{ type: 'order.intent', query: '一杯美式咖啡', confidence: 0.98 }],
        };
      }
      return { reply: '好呀', actions: [] };
    },
  };
  const srv = await startTestServer({ provider });
  try {
    const user = await registerOnboard(srv.base, 'fb_order_action_1');
    const r = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '帮我点一杯美式咖啡', page: 'home', platform: 'android', shell: 'android-app' },
    });
    assert.equal(r.res.status, 200, JSON.stringify(r.data));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].orderRuntime.configured, false);
    assert.equal(calls[0].orderRuntime.available, false);
    assert.equal(calls[0].clientContext.page, 'home', '订单动作同样拿到完整客户端上下文');
    assert.equal(calls[0].clientContext.shell, 'android-app');
    assert.equal(r.data.orderIntent.status, 'provider_not_configured');
    assert.equal(r.data.orderIntent.configured, false);
    assert.deepEqual(r.data.orderIntent.candidates, []);
    assert.match(r.data.reply, /订单入口已经预留/);
    assert.match(r.data.reply, /第三方平台还没有接入/);
    assert.ok(!r.data.feedbackReceipt, '订单意图不触发反馈回执');
    assert.equal(Object.prototype.hasOwnProperty.call(r.data.orderIntent, 'snapshot'), false, '聊天结果不携带整包快照');
    const state = await api(srv.base, '/api/state', { cookie: user.cookie });
    const intents = state.data.orderEntry.recentIntents || [];
    assert.ok(intents.some((item) => item.text === '一杯美式咖啡' && item.status === 'provider_not_configured'), '订单意图仅记录，不绕过代码层状态机');
    assert.equal((state.data.orderEntry.recentOrders || []).length, 0, '未接入时不伪造订单');
  } finally {
    await srv.close();
  }
});

test('Node 反馈接口：登录权限、内容校验、自动上下文/环境、用户隔离与删除自己的反馈', async () => {
  const srv = await startTestServer();
  try {
    const anonList = await api(srv.base, '/api/feedback');
    assert.equal(anonList.res.status, 401);
    const anonPost = await api(srv.base, '/api/feedback', { method: 'POST', body: { content: 'App 有问题', type: 'bug' } });
    assert.equal(anonPost.res.status, 401);
    const anonDelete = await api(srv.base, '/api/feedback/fb_x', { method: 'DELETE' });
    assert.equal(anonDelete.res.status, 401);

    const alice = await registerOnboard(srv.base, 'fb_alice_1');
    const bob = await registerOnboard(srv.base, 'fb_bob_1');

    const invalidCases = [
      { body: { content: '', type: 'bug' }, re: /不能为空/ },
      { body: { content: '啊', type: 'bug' }, re: /至少/ },
      { body: { content: '啊'.repeat(501), type: 'bug' }, re: /太长/ },
      { body: { content: 123, type: 'bug' }, re: /格式不正确/ },
      { body: { content: '教我制作炸弹', type: 'bug' }, re: /不适合发布/ },
      { body: { content: 'App 按钮不好用', type: 'unknown' }, re: /反馈类型不正确/ },
    ];
    for (const item of invalidCases) {
      const r = await api(srv.base, '/api/feedback', { method: 'POST', cookie: alice.cookie, body: item.body });
      assert.equal(r.res.status, 400, JSON.stringify(r.data));
      assert.match(r.data.error || '', item.re);
    }

    const submit = await api(srv.base, '/api/feedback', {
      method: 'POST',
      cookie: alice.cookie,
      headers: { 'User-Agent': 'Mozilla/5.0 PWA' },
      body: {
        content: 'App 闪退了，根本进不去',
        type: 'bug',
        page: 'home',
        appVersion: '1.3.0',
        platform: 'android',
        shell: 'android-app',
        screen: '390x844',
        language: 'zh-CN',
        timezone: 'Asia/Shanghai',
        network: 'online',
        networkType: 'wifi',
      },
    });
    assert.equal(submit.res.status, 200, JSON.stringify(submit.data));
    const fb = submit.data.feedback;
    assert.match(fb.id, /^fb_/);
    assert.equal(fb.userId, alice.userId, '服务端自动附带当前用户');
    assert.equal(fb.content, 'App 闪退了，根本进不去');
    assert.equal(fb.type, 'bug');
    assert.equal(fb.status, 'pending');
    assert.equal(fb.page, 'home');
    assert.equal(fb.appVersion, '1.3.0');
    assert.equal(fb.platform, 'android');
    assert.equal(fb.environment.shell, 'android-app');
    assert.equal(fb.environment.screen, '390x844');
    assert.equal(fb.environment.language, 'zh-CN');
    assert.equal(fb.environment.timezone, 'Asia/Shanghai');
    assert.equal(fb.environment.network, 'online');
    assert.equal(fb.environment.networkType, 'wifi');
    assert.match(fb.environment.userAgent, /Mozilla\/5\.0 PWA/);
    assert.ok(!Number.isNaN(Date.parse(fb.createdAt)), '自动附带时间');
    for (const key of ['chatLog', 'chatHistory', 'messages', 'history']) {
      assert.equal(Object.prototype.hasOwnProperty.call(fb, key), false, '不收集聊天记录');
    }

    const defaulted = await api(srv.base, '/api/feedback', {
      method: 'POST',
      cookie: alice.cookie,
      body: { content: '希望加个夜间模式', type: 'suggestion' },
    });
    assert.equal(defaulted.res.status, 200);
    assert.equal(defaulted.data.feedback.page, 'unknown');
    assert.ok(defaulted.data.feedback.appVersion);
    assert.equal(defaulted.data.feedback.platform, 'web');
    assert.equal(defaulted.data.feedback.type, 'suggestion');
    assert.equal(defaulted.data.feedback.environment.shell, '');
    assert.equal(defaulted.data.feedback.environment.screen, '');
    assert.ok(typeof defaulted.data.feedback.environment.userAgent === 'string');

    const listAlice = await api(srv.base, '/api/feedback', { cookie: alice.cookie });
    assert.equal(listAlice.res.status, 200);
    assert.equal(listAlice.data.feedback.length, 2);
    assert.equal(listAlice.data.items.length, 2);
    assert.ok(listAlice.data.feedback.every((x) => x.userId === alice.userId));

    const listBob = await api(srv.base, '/api/feedback', { cookie: bob.cookie });
    assert.equal(listBob.res.status, 200);
    assert.equal(listBob.data.feedback.length, 0, '严格用户隔离：读不到别人的反馈');

    const bobDeleteAlice = await api(srv.base, `/api/feedback/${fb.id}`, { method: 'DELETE', cookie: bob.cookie });
    assert.equal(bobDeleteAlice.res.status, 404, '不能删除别人的反馈');
    const stillThere = await api(srv.base, '/api/feedback', { cookie: alice.cookie });
    assert.equal(stillThere.data.feedback.length, 2);

    const aliceDelete = await api(srv.base, `/api/feedback/${fb.id}`, { method: 'DELETE', cookie: alice.cookie });
    assert.equal(aliceDelete.res.status, 200);
    assert.equal(aliceDelete.data.deleted, true);
    const afterDelete = await api(srv.base, '/api/feedback', { cookie: alice.cookie });
    assert.equal(afterDelete.data.feedback.length, 1);
    assert.ok(!afterDelete.data.feedback.some((x) => x.id === fb.id));
  } finally {
    await srv.close();
  }
});

test('反馈每日限流：单用户每天最多 10 条，第 11 条 429，其他用户不受影响', async () => {
  const srv = await startTestServer();
  try {
    const alice = await registerOnboard(srv.base, 'fb_limit_a');
    const bob = await registerOnboard(srv.base, 'fb_limit_b');
    for (let i = 0; i < FEEDBACK_DAILY_LIMIT; i++) {
      const r = await api(srv.base, '/api/feedback', {
        method: 'POST',
        cookie: alice.cookie,
        body: { content: `第 ${i + 1} 条反馈内容`, type: 'other' },
      });
      assert.equal(r.res.status, 200, JSON.stringify(r.data));
    }
    const blocked = await api(srv.base, '/api/feedback', {
      method: 'POST',
      cookie: alice.cookie,
      body: { content: '第 11 条反馈内容', type: 'other' },
    });
    assert.equal(blocked.res.status, 429);
    assert.match(blocked.data.error, /10/);
    const list = await api(srv.base, '/api/feedback', { cookie: alice.cookie });
    assert.equal(list.data.feedback.length, FEEDBACK_DAILY_LIMIT);
    const bobFirst = await api(srv.base, '/api/feedback', {
      method: 'POST',
      cookie: bob.cookie,
      body: { content: 'Bob 的反馈内容', type: 'bug' },
    });
    assert.equal(bobFirst.res.status, 200, '其他用户额度独立');
  } finally {
    await srv.close();
  }
});

test('聊天自动记录反馈：达到每日上限后不写入、不阻断聊天、不追加系统回执', async () => {
  const provider = {
    name: 'spy-limit',
    label: '测试模型',
    async chatOwner({ text }) {
      if (text === 'App 闪退了') {
        return {
          reply: '听起来是闪退让你没法用了。',
          actions: [{ type: 'feedback.submit', kind: 'bug', content: 'App 闪退了' }],
        };
      }
      return { reply: '好的呀', actions: [] };
    },
  };
  const srv = await startTestServer({ provider });
  try {
    const user = await registerOnboard(srv.base, 'fb_chat_limit');
    for (let i = 0; i < FEEDBACK_DAILY_LIMIT; i++) {
      const r = await api(srv.base, '/api/feedback', {
        method: 'POST',
        cookie: user.cookie,
        body: { content: `手动反馈 ${i + 1}`, type: 'other' },
      });
      assert.equal(r.res.status, 200);
    }
    const chat = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: 'App 闪退了' },
    });
    assert.equal(chat.res.status, 200, '达到反馈上限不阻断聊天');
    assert.equal(chat.data.reply, '听起来是闪退让你没法用了。', '宠物自然回复，不自己宣称已提交');
    assert.ok(!chat.data.feedbackSaved, '未写入时不说已反馈');
    assert.ok(!chat.data.feedbackReceipt, '未写入时不追加系统回复框');
    assert.ok(!chat.data.reply.includes(FEEDBACK_SAVED_RECEIPT));
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, FEEDBACK_DAILY_LIMIT, '自动记录复用每日 10 条限制');
  } finally {
    await srv.close();
  }
});

test('本地反馈存储：环境 JSON 持久化、用户隔离、最近 20 条、归属删除', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-feedback-store-'));
  try {
    const store = new JsonUserStore({ dataDir: dir });
    for (let i = 0; i < 25; i++) {
      const ts = Date.parse('2026-12-31T00:00:00.000Z') + i * 1000;
      const row = buildFeedbackRecord({
        userId: 'usr_a',
        content: `反馈 ${i}`,
        type: i % 2 ? 'suggestion' : 'bug',
        context: { page: 'settings', appVersion: '1.3.0', platform: 'web', shell: 'pwa', screen: '430x932' },
        nowMs: ts,
      });
      await store.insertFeedback(row);
    }
    await store.insertFeedback(buildFeedbackRecord({
      userId: 'usr_b',
      content: '别人的反馈',
      type: 'other',
      context: { page: 'settings' },
      nowMs: Date.parse('2026-12-31T01:00:00.000Z'),
    }));
    assert.equal(await store.countFeedbackForDay('usr_a', '2026-12-31'), 25);
    const listA = await store.listFeedback('usr_a');
    assert.equal(listA.length, 20, '最近 20 条');
    assert.equal(listA[0].content, '反馈 24');
    assert.equal(listA[19].content, '反馈 5');
    assert.ok(listA.every((x) => x.userId === 'usr_a'));
    assert.equal(listA[0].environmentJson.includes('"shell":"pwa"'), true, '环境 JSON 随记录持久化');
    assert.equal(listA[0].environmentJson.includes('"screen":"430x932"'), true);
    assert.equal(publicFeedback(listA[0]).environment.shell, 'pwa');
    const listB = await store.listFeedback('usr_b');
    assert.equal(listB.length, 1);

    const wrongDelete = await store.deleteFeedback(listA[0].id, 'usr_b');
    assert.equal(wrongDelete, null);
    const ownDelete = await store.deleteFeedback(listA[0].id, 'usr_a');
    assert.ok(ownDelete && ownDelete.id === listA[0].id);
    assert.equal((await store.listFeedback('usr_a', 50)).length, 24);

    const reloaded = new JsonUserStore({ dataDir: dir });
    assert.equal((await reloaded.listFeedback('usr_a', 50)).length, 24);
    assert.equal((await reloaded.listFeedback('usr_a', 50))[0].environmentJson.includes('"shell":"pwa"'), true);
    assert.equal((await reloaded.listFeedback('usr_b', 50)).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('反馈内容校验单元：长度边界、敏感词、环境规范化与旧记录兼容', () => {
  assert.equal(validateFeedbackContent('  App 闪退了  '), 'App 闪退了');
  assert.equal(validateFeedbackContent('好'.repeat(500)).length, 500);
  assert.throws(() => validateFeedbackContent('好'), /至少/);
  assert.throws(() => validateFeedbackContent('好'.repeat(501)), /太长/);
  assert.throws(() => validateFeedbackContent('裸聊约炮'), /不适合发布/);
  const rec = buildFeedbackRecord({
    userId: 'usr_unit',
    content: '按钮不好用',
    type: '其他',
    context: { page: 'settings', appVersion: '1.3.0', platform: 'web' },
    nowMs: Date.parse('2026-12-31T16:30:00.000Z'),
  });
  assert.equal(rec.type, 'other');
  assert.equal(rec.resolution, '');
  assert.equal(rec.day, '2027-01-01', '按 Asia/Shanghai 自然日计日（UTC 16:30 已是次日 00:30）');
  assert.equal(publicFeedback(rec).userId, 'usr_unit');
  assert.equal(publicFeedback({ ...rec, status: 'fixed', resolution: '已修复，1.4.0 上线' }).resolution, '已修复，1.4.0 上线');

  const normalized = normalizeFeedbackContext({
    page: 'home',
    platform: 'android',
    shell: 'evil-shell',
    screen: 'not-a-size',
    language: 'zh-CN',
    timezone: 'Asia/Shanghai',
    network: 'maybe',
    networkType: '4g',
    userAgent: 'UA/1.0',
  });
  assert.equal(normalized.shell, '', '非法 shell 丢弃');
  assert.equal(normalized.screen, '', '非法屏幕尺寸丢弃');
  assert.equal(normalized.network, '', '非法网络状态丢弃');
  assert.equal(normalized.networkType, '4g');
  assert.equal(normalized.userAgent, 'UA/1.0');
  const legacy = publicFeedback({
    id: 'fb_legacy',
    userId: 'usr_legacy',
    content: '旧记录',
    type: 'bug',
    status: 'pending',
    page: 'home',
    appVersion: '1.0.0',
    platform: 'web',
  });
  assert.equal(legacy.environment.page, 'home');
  assert.equal(legacy.environment.shell, '');
  assert.equal(legacy.environment.userAgent, '');
});

test('Worker / D1 / schema / 新架构接线：环境列、单次模型动作、Node 与 Worker 路由一致', () => {
  const root = process.cwd();
  const schema = fs.readFileSync(path.join(root, 'db/schema.sql'), 'utf8');
  const d1 = fs.readFileSync(path.join(root, 'src/store/d1-user-store.js'), 'utf8');
  const nodeStore = fs.readFileSync(path.join(root, 'src/store/user-store.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const petSrc = fs.readFileSync(path.join(root, 'src/core/pet-service.js'), 'utf8');
  const providerSrc = fs.readFileSync(path.join(root, 'src/llm/provider.js'), 'utf8');
  const webSrc = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const workflowSrc = fs.readFileSync(path.join(root, 'scripts/feedback-workflow.mjs'), 'utf8');
  const migration = path.join(root, 'db/migrations/20270104-feedback-environment.sql');

  assert.match(schema, /CREATE TABLE IF NOT EXISTS feedback \(/);
  for (const col of ['id TEXT PRIMARY KEY', 'user_id TEXT NOT NULL', 'content TEXT NOT NULL', 'type TEXT NOT NULL', 'status TEXT NOT NULL', "resolution TEXT NOT NULL DEFAULT ''", 'page TEXT NOT NULL', 'app_version TEXT NOT NULL', 'platform TEXT NOT NULL', "environment_json TEXT NOT NULL DEFAULT '{}'", 'day TEXT NOT NULL', 'created_at TEXT NOT NULL', 'updated_at TEXT NOT NULL']) {
    assert.ok(schema.includes(col), `feedback 表缺少字段：${col}`);
  }
  assert.ok(fs.existsSync(migration), '缺少 feedback environment_json 迁移文件');
  assert.match(fs.readFileSync(migration, 'utf8'), /ALTER TABLE feedback ADD COLUMN environment_json/);
  assert.match(schema, /CREATE INDEX IF NOT EXISTS idx_feedback_user_time ON feedback\(user_id, created_at\)/);
  assert.match(schema, /CREATE INDEX IF NOT EXISTS idx_feedback_user_day ON feedback\(user_id, day\)/);

  for (const method of ['countFeedbackForDay', 'insertFeedback', 'createFeedbackWithDailyLimit', 'listFeedback', 'deleteFeedback']) {
    assert.ok(d1.includes(method), `D1UserStore 缺少 ${method}`);
    assert.ok(nodeStore.includes(method), `JsonUserStore 缺少 ${method}`);
  }
  assert.ok(d1.includes('FROM feedback WHERE user_id = ?'));
  assert.ok(d1.includes('DELETE FROM feedback WHERE id = ? AND user_id = ?'));
  assert.ok(d1.includes('environment_json'), 'D1 读写需要包含 environment_json');
  assert.ok(nodeStore.includes('environmentJson'), '本地 JSON 存储需要包含 environmentJson');
  assert.ok(workflowSrc.includes('environment_json'), '反馈工作流查询需要带出客户端环境');

  for (const src of [workerSrc, serverSrc]) {
    assert.ok(src.includes("pathname === '/api/feedback' && req.method === 'GET'") || src.includes("pathname === '/api/feedback' && method === 'GET'"));
    assert.ok(src.includes("pathname === '/api/feedback' && req.method === 'POST'") || src.includes("pathname === '/api/feedback' && method === 'POST'"));
    assert.ok(src.includes('/^\\/api\\/feedback\\/([^/]+)$/'));
    assert.ok(src.includes('FEEDBACK_DAILY_LIMIT'));
    assert.ok(src.includes('publicFeedback'));
    assert.ok(src.includes('app.chat(cleanText, {'), '聊天调用需传入上下文与回调');
    assert.ok(src.includes('onFeedback:'), '缺少 onFeedback 自动写入回调');
    assert.ok(src.includes('extractFeedbackContext(body,'), '聊天需提取前端上下文并提供兜底');
    assert.ok(src.includes('buildFeedbackRecord({'), '自动写入复用统一校验与记录构造');
    assert.ok(src.includes("page: 'unknown'"), '上下文缺省页面兜底');
    assert.ok(src.includes('userAgent: ua'), '服务端补 userAgent 快照');
    assert.ok(src.includes('clientContext: feedbackContext'), '聊天把规范化客户端环境交给模型');
    assert.ok(src.includes('FEEDBACK_DAILY_LIMIT'), '自动写入复用每日上限');
    assert.ok(!src.includes('feedbackPrompt'), '服务端不再返回待确认草稿');
  }
  assert.ok(workerSrc.includes('createFeedbackWithDailyLimit(record, FEEDBACK_DAILY_LIMIT)'));
  assert.ok(serverSrc.includes('countFeedbackForDay(auth.user.id, record.day)'));
  assert.ok(serverSrc.indexOf("if (pathname === '/api/feedback'") > serverSrc.indexOf("if (pathname.startsWith('/api/'))"));
  assert.ok(workerSrc.indexOf("if (pathname === '/api/feedback'") > workerSrc.indexOf('const userId = auth.user.id'));

  assert.ok(!petSrc.includes('detectFeedbackIntent'), '运行时不再用代码层规则前置截断反馈语义');
  assert.ok(!petSrc.includes('isFeedbackDeliveryQuestion'));
  assert.ok(!petSrc.includes('isFeedbackSubmitFollowUp'));
  assert.ok(!petSrc.includes('classifyFeedback'), '不再单独调用反馈分类模型');
  assert.ok(petSrc.includes('normalizeModelActions'));
  assert.ok(petSrc.includes('normalizeOwnerChatResult'));
  assert.ok(petSrc.includes('options.clientContext'));
  assert.ok(petSrc.includes('options.orderRuntime'));
  assert.ok(petSrc.includes('options.onOrderIntent'));
  assert.ok(petSrc.includes('FEEDBACK_SAVED_RECEIPT'));
  assert.ok(petSrc.includes('FEEDBACK_ASK_DETAIL_REPLY'));
  assert.ok(petSrc.includes('LEGACY_FEEDBACK_SAVED_TAIL'));
  assert.ok(petSrc.includes('options.onFeedback'));
  assert.ok(!petSrc.includes('_withFeedbackNotice'));
  assert.ok(!petSrc.includes('feedbackPrompt'));

  assert.ok(providerSrc.includes('parseOwnerChatModelOutput'));
  assert.ok(providerSrc.includes('feedback.submit'));
  assert.ok(providerSrc.includes('order.intent'));
  assert.ok(providerSrc.includes('clientContext'));
  assert.ok(providerSrc.includes('orderRuntime'));
  for (const key of ['shell:', 'screen:', 'language:', 'timezone:', 'network:', 'networkType:']) {
    assert.ok(webSrc.includes(key), `前端环境快照缺少字段：${key}`);
  }
});

test('前端结构：聊天窗口无任何反馈确认条/按钮，输入区无反馈入口，设置页意见反馈与我的反馈保留', () => {
  const root = process.cwd();
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');

  const chatCardStart = html.indexOf('<div class="card chat-card">');
  assert.ok(chatCardStart > 0);
  const chatCardEnd = html.indexOf('</section>', chatCardStart);
  const chatCard = html.slice(chatCardStart, chatCardEnd);
  assert.ok(chatCard.includes('<form class="composer" id="chatForm"'));
  assert.ok(chatCard.includes('id="chatInput"'));
  assert.ok(chatCard.includes('id="chatSendBtn"'));
  assert.ok(!/feedback/i.test(chatCard), '聊天输入区不能新增常驻反馈按钮或图标');
  assert.ok(!/意见反馈|反馈给开发者/.test(chatCard));
  assert.ok(!html.includes('feedback-confirm'), '页面不再有聊天反馈确认条结构');
  assert.ok(!html.includes('data-feedback-submit'));
  assert.ok(!html.includes('data-feedback-dismiss'));

  assert.match(html, /id="openFeedbackBtn"[^>]*>意见反馈/);
  assert.ok(html.includes('id="feedbackMask"'));
  assert.ok(html.includes('id="feedbackContent"'));
  assert.match(html, /id="feedbackContent"[^>]*maxlength="500"/);
  assert.ok(html.includes('id="feedbackType"'));
  assert.ok(html.includes('<option value="bug">问题反馈</option>'));
  assert.ok(html.includes('<option value="suggestion">功能建议</option>'));
  assert.ok(html.includes('<option value="other">其他</option>'));
  assert.ok(html.includes('id="feedbackList"'));
  assert.ok(html.includes('我的反馈'));
  assert.ok(html.includes('id="feedbackSubmitBtn"'));

  for (const forbidden of [
    'feedbackPrompt',
    'data-feedback-confirm',
    'data-feedback-submit',
    'data-feedback-dismiss',
    'pendingFeedback',
    'feedbackSubmitBusy',
    'feedbackConfirmHtml',
    'submitPendingFeedback',
    'dismissPendingFeedback',
    'feedback-attached',
    'msg-col',
    'feedback-submit-btn',
    'feedback-dismiss-btn',
    '已反馈 · #',
    '反馈给开发者',
  ]) {
    assert.ok(!appJs.includes(forbidden), `聊天窗口不应再出现反馈确认条逻辑/文案：${forbidden}`);
  }
  const submitChatStart = appJs.indexOf('function submitChat(text) {');
  const submitChatEnd = appJs.indexOf('function decideProposal(', submitChatStart);
  const submitChatBody = appJs.slice(submitChatStart, submitChatEnd);
  assert.ok(submitChatBody.includes("feedbackContextPayload(currentView || 'home')"), '聊天请求携带客户端环境上下文');
  assert.ok(!submitChatBody.includes('/api/feedback'), '聊天不会在前端直接提交反馈');
  assert.ok(!submitChatBody.includes('feedbackPrompt'));
  const payloadStart = appJs.indexOf('function feedbackContextPayload(page) {');
  const payloadBody = appJs.slice(payloadStart, appJs.indexOf('function formatFeedbackTime(', payloadStart));
  for (const key of ['page:', 'appVersion:', 'platform:', 'shell:', 'screen:', 'language:', 'timezone:', 'network:', 'networkType:']) {
    assert.ok(payloadBody.includes(key), `客户端环境快照缺少字段：${key}`);
  }

  assert.ok(appJs.includes('data-delete-feedback'));
  assert.ok(appJs.includes('openFeedbackSheet'));
  assert.ok(appJs.includes('submitFeedbackForm'));
  assert.ok(appJs.includes("api('/api/feedback'"));
  for (const label of ['待处理', '处理中', '已修复', '暂不处理']) {
    assert.ok(appJs.includes(label), `缺少反馈状态文案：${label}`);
  }

  assert.ok(appJs.includes("if (m.role === 'system')"), '聊天记录中的 system 回执需单独渲染');
  assert.ok(appJs.includes('class="msg system"') && appJs.includes('class="system-box"'));
  assert.ok(css.includes('.msg.system') && css.includes('.msg.system .system-box'));
  assert.ok(!css.includes('.feedback-confirm'));
  assert.ok(!css.includes('.feedback-attached'));
  assert.ok(!css.includes('.msg-col'));
  assert.ok(css.includes('.feedback-sheet'));
  assert.ok(css.includes('.feedback-item'));
  assert.ok(appJs.includes('处理说明：'), '我的反馈展示处理说明');
  assert.ok(css.includes('.feedback-item-resolution'));
});
