import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { createApp } from '../src/app.js';
import { JsonUserStore } from '../src/store/user-store.js';
import {
  FEEDBACK_ALREADY_SAVED_REPLY,
  FEEDBACK_ASK_DETAIL_REPLY,
  FEEDBACK_CONFIRMED_REPLY,
  FEEDBACK_DAILY_LIMIT,
  FEEDBACK_DELIVERED_REPLY,
  FEEDBACK_NOT_SAVED_REPLY,
  FEEDBACK_SAVED_RECEIPT,
  LEGACY_FEEDBACK_SAVED_TAIL,
  buildFeedbackRecord,
  contradictsSavedFeedbackReply,
  detectFeedbackIntent,
  feedbackIntentFromClassifier,
  isFeedbackDeliveryQuestion,
  isFeedbackSubmitFollowUp,
  publicFeedback,
  validateFeedbackContent,
} from '../src/core/feedback.js';
import {
  buildFeedbackClassifierMessages,
  buildOwnerChatMessages,
} from '../src/llm/provider.js';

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

function makeSpyProvider(reply = '好的呀') {
  const calls = { chatOwner: [] };
  return {
    calls,
    provider: {
      name: 'spy',
      label: '测试模型',
      async chatOwner(args) {
        calls.chatOwner.push(args);
        return typeof reply === 'function' ? reply(args) : reply;
      },
      async roomTurn() { return '你好'; },
      async summarizeRoom() { return { headline: '', points: [], shared: [], memory: '' }; },
    },
  };
}

async function startTestServer(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-feedback-'));
  const { provider, calls } = extra.provider
    ? { provider: extra.provider, calls: null }
    : makeSpyProvider();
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

test('聊天反馈意图：明确说 App 问题/建议才触发，普通生活情绪与房间社交聊天不触发', async () => {
  const triggered = [
    ['App 闪退了', 'bug'],
    ['闪退了', 'bug'],
    ['崩溃了', 'bug'],
    ['白屏了', 'bug'],
    ['报错了', 'bug'],
    ['有bug', 'bug'],
    ['App 刚才一直转圈', 'bug'],
    ['这个按钮不好用', 'bug'],
    ['找不到入口', 'bug'],
    ['这个页面卡住了', 'bug'],
    ['保存宠物资料后访客簿被清空了', 'bug'],
    ['这个网页我打不开', 'bug'],
    ['这个页面打不开', 'bug'],
    ['App 进不去', 'bug'],
    ['设置页的按钮点不了', 'bug'],
    ['App 卡住了', 'bug'],
    ['客户端转圈圈', 'bug'],
    ['设置页点不了', 'bug'],
    ['我提个建议，能不能加个夜间模式', 'suggestion'],
    ['希望增加深色模式', 'suggestion'],
    ['我发现一个bug，设置页按钮点不了', 'bug'],
    ['我要报一个bug，它闪退了', 'bug'],
    ['AI智能体的技能学会了之后，无法取消。', 'bug'],
    ['AI宠物的本事不能学习，也不能取消。', 'bug'],
    ['技能学会了之后取消不了', 'bug'],
    ['这个功能不能使用', 'bug'],
  ];
  for (const [text, type] of triggered) {
    const intent = detectFeedbackIntent(text);
    assert.ok(intent, `应触发：${text}`);
    assert.equal(intent.kind, 'feedback');
    assert.equal(intent.type, type);
    assert.equal(intent.content, text, '反馈草稿只保存当前这句原文');
  }
  const vague = [
    '提交bug', '提交 bug', '我要提交bug', '我想反馈', '报个bug',
    '提交一个bug', '提交一个 bug', '我要报一个bug', '我发现一个bug', '我发现了一个bug', '我遇到一个bug',
    '那我提个bug。', '那我提个bug吧',
  ];
  for (const text of vague) {
    const intent = detectFeedbackIntent(text);
    assert.ok(intent, `空泛反馈请求应识别为追问：${text}`);
    assert.equal(intent.kind, 'ask_detail', text);
    assert.equal(intent.type, null, text);
    assert.equal(intent.content, text);
  }
  const ordinary = [
    '我今天卡住了',
    '这道题把我卡住了',
    '他说的话让我卡住了',
    '这门课我进不去',
    '今天点不了外卖',
    '我一直转圈圈是催眠自己',
    '今天天气真好',
    '我今天有点难过',
    '你的房间好漂亮',
    '今天和朋友聊天很开心',
    '我家狗狗一直转圈圈追尾巴',
    '我工作卡住了，不知道怎么推进',
    '周末去散步吧',
    '建议你多喝热水',
    '你能不能陪我聊聊',
    '能不能加个微信',
    '我们加个好友一起玩吧',
    '我打开心扉慢慢聊，感觉很不错',
    '你的宠物朋友真可爱',
    '帮我打开这个网页看看',
    '你能登录我的抖音吗',
    '今天好累',
    '我不能取消明天的约会',
    '这门课我学不会',
    '我家宠物不能吃巧克力',
    '我今天不能聊天了',
  ];
  for (const text of ordinary) {
    assert.equal(detectFeedbackIntent(text), null, `普通聊天不应触发：${text}`);
  }

  const { provider } = makeSpyProvider('嗯，我在听。');
  const app = createApp({ persist: false, turnDelayMs: 0, provider });
  app.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });

  const drafts = [];
  const normal = await app.chat('今天有点累', { onFeedback: async (d) => { drafts.push(d); return { ok: true }; } });
  assert.equal(normal.reply, '嗯，我在听。', '普通聊天回复风格和内容保持不变');
  assert.equal(Object.prototype.hasOwnProperty.call(normal, 'feedbackPrompt'), false);
  assert.equal(drafts.length, 0, '普通聊天不写反馈');

  const issue = await app.chat('App 闪退了', { onFeedback: async (d) => { drafts.push(d); return { ok: true }; } });
  assert.equal(drafts.length, 1, '明确 App 问题自动记录当前句');
  assert.equal(drafts[0].content, 'App 闪退了');
  assert.equal(drafts[0].type, 'bug');
  assert.equal(issue.reply, '嗯，我在听。', '宠物回复保持纯聊天，不再把回执拼进气泡');
  assert.equal(issue.feedbackSaved, true);
  assert.equal(issue.feedbackReceipt.role, 'system');
  assert.equal(issue.feedbackReceipt.kind, 'feedback_receipt');
  assert.equal(issue.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
  const issueLog = app.snapshot().chatLog.slice(-2);
  assert.equal(issueLog[0].role, 'pet');
  assert.equal(issueLog[0].text, '嗯，我在听。');
  assert.equal(issueLog[1].role, 'system');
  assert.equal(issueLog[1].text, FEEDBACK_SAVED_RECEIPT, '反馈保存成功后在聊天记录里单独追加系统回复框');
  assert.equal(Object.prototype.hasOwnProperty.call(issue, 'feedbackPrompt'), false, '不再返回待确认草稿');

  const ask = await app.chat('我发现一个bug', { onFeedback: async (d) => { drafts.push(d); return { ok: true }; } });
  assert.equal(ask.reply, FEEDBACK_ASK_DETAIL_REPLY, '空泛请求只追问具体问题');
  assert.equal(drafts.length, 1, '空泛请求不保存空反馈');
  assert.equal(Object.prototype.hasOwnProperty.call(ask, 'feedbackPrompt'), false);

  const originalError = console.error;
  console.error = () => {};
  try {
    const failed = await app.chat('设置页的按钮点不了', { onFeedback: async () => { throw new Error('disk full'); } });
    assert.equal(failed.reply, '嗯，我在听。', '写入异常不阻断聊天，也不追加已反馈文案');
    assert.equal(failed.feedbackSaved, undefined);
    assert.equal(failed.feedbackReceipt, undefined);
    assert.ok(!failed.reply.includes(FEEDBACK_SAVED_RECEIPT));
    assert.equal(Object.prototype.hasOwnProperty.call(failed, 'feedbackPrompt'), false);
  } finally {
    console.error = originalError;
  }
});

test('Node 反馈接口：登录权限、内容校验、自动上下文、用户隔离与删除自己的反馈', async () => {
  const srv = await startTestServer();
  try {
    // 未登录全部拒绝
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
      body: { content: 'App 闪退了，根本进不去', type: 'bug', page: 'home', appVersion: '1.3.0', platform: 'android' },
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
    assert.ok(!Number.isNaN(Date.parse(fb.createdAt)), '自动附带时间');
    for (const key of ['chatLog', 'chatHistory', 'messages', 'history']) {
      assert.equal(Object.prototype.hasOwnProperty.call(fb, key), false, '不收集聊天记录');
    }

    // 不传上下文时服务端补默认值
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

test('聊天自动记录反馈：明确问题写入并回复已记下，普通聊天不写，空泛请求只追问、下一句具体描述才写', async () => {
  const srv = await startTestServer();
  try {
    const user = await registerOnboard(srv.base, 'fb_chat_1');
    const before = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(before.data.feedback.length, 0);

    const chat = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: 'App 闪退了', page: 'settings', appVersion: '1.9.9', platform: 'android' },
    });
    assert.equal(chat.res.status, 200, JSON.stringify(chat.data));
    assert.equal(Object.prototype.hasOwnProperty.call(chat.data, 'feedbackPrompt'), false, '返回体不再包含待确认草稿');
    assert.equal(chat.data.reply, '好的呀', '宠物回复保持纯聊天，不再拼接回执');
    assert.equal(chat.data.feedbackSaved, true);
    assert.equal(chat.data.feedbackReceipt.role, 'system');
    assert.equal(chat.data.feedbackReceipt.kind, 'feedback_receipt');
    assert.equal(chat.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
    assert.ok(!/要不要|可以吗/.test(chat.data.reply), '自动记录后不再反问要不要');
    const stateAfterChat = await api(srv.base, '/api/state', { cookie: user.cookie });
    const receiptInState = (stateAfterChat.data.chatLog || []).slice(-2);
    assert.equal(receiptInState[0].role, 'pet');
    assert.equal(receiptInState[1].role, 'system');
    assert.equal(receiptInState[1].text, FEEDBACK_SAVED_RECEIPT, '系统回复框随聊天记录返回，刷新后仍显示');
    const afterChat = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(afterChat.data.feedback.length, 1, '明确 App 问题自动写入 feedback');
    const saved = afterChat.data.feedback[0];
    assert.equal(saved.content, 'App 闪退了', '只保存当前这句原文');
    assert.equal(saved.type, 'bug');
    assert.equal(saved.page, 'settings');
    assert.equal(saved.appVersion, '1.9.9');
    assert.equal(saved.platform, 'android');
    assert.equal(saved.userId, user.userId);
    for (const key of ['chatLog', 'chatHistory', 'messages', 'history']) {
      assert.equal(Object.prototype.hasOwnProperty.call(saved, key), false, '不保存聊天记录');
    }

    const normalChat = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '今天心情很平静' },
    });
    assert.equal(normalChat.res.status, 200);
    assert.equal(Object.prototype.hasOwnProperty.call(normalChat.data, 'feedbackPrompt'), false);
    assert.equal(normalChat.data.reply, '好的呀', '普通聊天回复不被改变');

    const historyChat = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '我昨天去公园散步了' },
    });
    assert.equal(historyChat.data.reply, '好的呀');
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '普通聊天不写反馈');

    for (const vague of ['提交bug', '提交 bug', '我要提交bug', '我想反馈', '报个bug', '提交一个bug', '我要报一个bug', '我发现一个bug']) {
      const ask = await api(srv.base, '/api/chat', {
        method: 'POST',
        cookie: user.cookie,
        body: { text: vague },
      });
      assert.equal(ask.res.status, 200, vague);
      assert.equal(ask.data.reply, FEEDBACK_ASK_DETAIL_REPLY, `${vague} 只追问具体问题`);
      assert.equal(Object.prototype.hasOwnProperty.call(ask.data, 'feedbackPrompt'), false);
    }
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '空泛请求不保存空反馈');

    const followUp = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '我发现一个bug，设置页按钮点不了' },
    });
    assert.equal(followUp.res.status, 200);
    assert.equal(followUp.data.reply, '好的呀', '反馈句的宠物回复同样不拼接回执');
    assert.equal(followUp.data.feedbackSaved, true);
    assert.equal(followUp.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
    const afterFollowUp = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(afterFollowUp.data.feedback.length, 2, '下一句具体描述才自动写入');
    const second = afterFollowUp.data.feedback.find((x) => x.id !== saved.id);
    assert.equal(second.content, '我发现一个bug，设置页按钮点不了');
    assert.equal(second.type, 'bug');
    assert.equal(second.page, 'unknown', '未传上下文时服务端补默认页面');
    assert.ok(second.appVersion, '未传版本时服务端补默认版本');
    assert.ok(second.platform, '未传平台时服务端补默认平台');

    const allText = JSON.stringify(afterFollowUp.data.feedback);
    assert.ok(!allText.includes('今天心情很平静') && !allText.includes('我昨天去公园散步了'), '只存当前反馈句，不保存历史聊天');
    assert.ok(!allText.includes('提交bug'), '空泛请求原文不入库');
  } finally {
    await srv.close();
  }
});

test('聊天反馈语义兜底：规则未命中也自动记录；分类失败不影响聊天；提示词禁止编造已提交', async () => {
  // 模型分类结果只取 kind/type，保存内容始终是用户原话
  const normalized = feedbackIntentFromClassifier('```json\n{"kind":"bug","content":"模型改写的假内容"}\n```', '我点来点去都没成功');
  assert.equal(normalized.kind, 'feedback');
  assert.equal(normalized.type, 'bug');
  assert.equal(normalized.content, '我点来点去都没成功');
  assert.equal(feedbackIntentFromClassifier('{"kind":"none"}', '今天心情很好'), null);
  assert.equal(feedbackIntentFromClassifier('{"kind":"ask_detail"}', '不是，你真的会给开发者反馈吗？'), null, '分类器不再接管 ask_detail');
  assert.equal(feedbackIntentFromClassifier('不是 JSON', '随便一句'), null);

  const ownerMsgs = buildOwnerChatMessages({
    agent: { name: '团子', persona: { tagline: '温柔', traits: ['好奇'], interests: ['云朵'], style: '简短' } },
    text: '我的问题一直没解决',
    history: [],
    memories: [],
  });
  assert.match(ownerMsgs[0].content, /不要自己说/);
  assert.match(ownerMsgs[0].content, /开发者/);
  assert.match(ownerMsgs[0].content, /不要向主人解释你不能提交/);
  const clsMsgs = buildFeedbackClassifierMessages('AI宠物的本事不能学习，也不能取消。');
  assert.match(clsMsgs[0].content, /反馈分类器/);
  assert.match(clsMsgs[0].content, /"bug\|suggestion\|other\|none"/, '分类器输出枚举不再包含 ask_detail');
  assert.ok(!clsMsgs[0].content.includes('ask_detail'), '分类器提示词不再出现 ask_detail');
  assert.match(clsMsgs[1].content, /<user_message>/);

  const historyMsgs = buildOwnerChatMessages({
    agent: { name: '团子', persona: { tagline: '温柔', traits: ['好奇'], interests: ['云朵'], style: '简短' } },
    text: '哎，你卡住了吗？',
    history: [
      { role: 'owner', text: 'App 闪退了' },
      { role: 'pet', text: '嗯嗯，我在听。' },
      { role: 'system', kind: 'feedback_receipt', text: FEEDBACK_SAVED_RECEIPT },
    ],
    memories: [],
  });
  assert.equal(historyMsgs.length, 6, '系统回复框以 system 角色进入模型历史，另带系统事实与专项提醒');
  assert.equal(historyMsgs[1].content, 'App 闪退了');
  assert.equal(historyMsgs[2].role, 'assistant');
  assert.equal(historyMsgs[2].content, '嗯嗯，我在听。');
  assert.equal(historyMsgs[3].role, 'system');
  assert.ok(historyMsgs[3].content.includes(FEEDBACK_SAVED_RECEIPT), '模型必须看到权威的系统回执，不能再被旧错误历史带偏');
  assert.equal(historyMsgs[4].role, 'system');
  assert.match(historyMsgs[4].content, /本轮反馈事实：刚才那条反馈确实已经提交成功/);
  assert.equal(historyMsgs[5].role, 'user');
  assert.equal(historyMsgs[5].content, '哎，你卡住了吗？');
  assert.match(historyMsgs[0].content, /系统事实：刚才那条反馈已经真实保存成功/);

  assert.equal(detectFeedbackIntent('我点来点去都没成功'), null, '该句不在本地规则词表里，用于验证模型兜底');
  assert.equal(isFeedbackSubmitFollowUp('可以了，你提交给开发者吧。'), true);
  assert.equal(isFeedbackSubmitFollowUp('帮我提交给开发者吧'), true);
  assert.equal(isFeedbackSubmitFollowUp('开发者什么时候修这个bug'), false);
  assert.equal(isFeedbackDeliveryQuestion('不是，你真的会给开发者反馈吗？'), true);
  assert.equal(isFeedbackDeliveryQuestion('我是说刚才我说到这个录音的问题，你真的会给开发者反馈吗？'), true);
  assert.equal(isFeedbackDeliveryQuestion('提交了吗？'), false, '没有上下文时不能把普通“提交了吗”当作反馈追问');
  assert.equal(isFeedbackDeliveryQuestion('提交了吗？', { recentFeedbackSaved: true }), true, '刚保存反馈后追问“提交了吗”按反馈进度处理');
  assert.equal(isFeedbackDeliveryQuestion('哎，你卡住了吗？'), false);
  assert.equal(isFeedbackDeliveryQuestion('可以了，你提交给开发者吧。'), false);

  const provider = {
    name: 'spy-classifier',
    label: '测试模型',
    async chatOwner() { return '嗯嗯，我在听。'; },
    async classifyFeedback({ text }) {
      return feedbackIntentFromClassifier(
        text === '我点来点去都没成功' ? '{"kind":"bug"}' : '{"kind":"none"}',
        text,
      );
    },
  };
  const srv = await startTestServer({ provider });
  try {
    const user = await registerOnboard(srv.base, 'fb_llm_fallback');
    const miss = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '我点来点去都没成功', page: 'home', appVersion: '1.3.0', platform: 'android' },
    });
    assert.equal(miss.res.status, 200, JSON.stringify(miss.data));
    assert.equal(miss.data.reply, '嗯嗯，我在听。', '模型补判为反馈后宠物回复不拼接回执');
    assert.equal(miss.data.feedbackSaved, true);
    assert.equal(miss.data.feedbackReceipt.role, 'system');
    assert.equal(miss.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
    const afterMiss = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(afterMiss.data.feedback.length, 1, '本地规则漏掉的句子由模型兜底写入');
    assert.equal(afterMiss.data.feedback[0].content, '我点来点去都没成功', '保存用户原话而不是模型生成内容');
    assert.equal(afterMiss.data.feedback[0].type, 'bug');
    assert.equal(afterMiss.data.feedback[0].page, 'home');

    const confirm = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '可以了，你提交给开发者吧。' },
    });
    assert.equal(confirm.res.status, 200);
    assert.equal(confirm.data.reply, FEEDBACK_ALREADY_SAVED_REPLY, '紧接着催促提交时确认此前已记录，不调用模型编造');
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '催促语不重复保存反馈');

    const casual = await api(srv.base, '/api/chat', { method: 'POST', cookie: user.cookie, body: { text: '今天心情很好' } });
    assert.equal(casual.res.status, 200);
    assert.equal(casual.data.reply, '嗯嗯，我在听。', '分类为 none 的普通聊天不改回复、不追加已记下');
    assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '普通聊天不写反馈');

    provider.classifyFeedback = async () => { throw new Error('classifier down'); };
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const degraded = await api(srv.base, '/api/chat', { method: 'POST', cookie: user.cookie, body: { text: '我点来点去都没成功' } });
      assert.equal(degraded.res.status, 200, '语义分类失败时聊天仍正常');
      assert.equal(degraded.data.reply, '嗯嗯，我在听。', '分类失败不追加已反馈文案');
      assert.equal((await api(srv.base, '/api/feedback', { cookie: user.cookie })).data.feedback.length, 1, '分类失败不写反馈');
    } finally {
      console.warn = originalWarn;
    }
  } finally {
    await srv.close();
  }
});

test('反馈追问回归：真实对话回放不重复模板、不误存反馈、不出现双回执或否认回执', async () => {
  const m1 = '没啥，就是说我觉得语音录完之后咋就直接发出去了呢？不是应该先转换成文字，让我确认一下吗？然后我再点发送。';
  const m2 = '不是，你真的会给开发者反馈吗？';
  const m3 = '我是说刚才我说到这个录音的问题，你真的会给开发者反馈吗？';
  const m4 = '哎，你卡住了吗？';
  const m5 = '不是不是，啥情况？';
  const replyByText = new Map([
    [m1, '听起来语音直接发出去让你不太放心，是希望先确认一下再发送对吧。'],
    [m4, '我在呢，没有卡住。'],
    [m5, '刚才回复有点乱，可能是对反馈的回应不太对，我们继续聊录音的事。'],
  ]);
  const chatCalls = [];
  const classifyCalls = [];
  const provider = {
    name: 'spy-regression',
    label: '测试模型',
    async chatOwner({ text }) {
      chatCalls.push(text);
      return replyByText.get(text) || '嗯嗯，我在听。';
    },
    async classifyFeedback({ text }) {
      classifyCalls.push(text);
      if (text.includes('语音录完')) return feedbackIntentFromClassifier('{"kind":"suggestion"}', text);
      // 模拟旧分类器误判：即使返回 ask_detail，也不能再劫持宠物回复或触发固定模板
      if (text.includes('开发者') || text.includes('卡住')) return feedbackIntentFromClassifier('{"kind":"ask_detail"}', text);
      return null;
    },
  };
  const srv = await startTestServer({ provider });
  try {
    const user = await registerOnboard(srv.base, 'fb_regression_1');
    const send = (text) => api(srv.base, '/api/chat', { method: 'POST', cookie: user.cookie, body: { text } });

    const r1 = await send(m1);
    assert.equal(r1.res.status, 200, JSON.stringify(r1.data));
    assert.equal(r1.data.reply, replyByText.get(m1), '首句交给聊天模型正常回应，不被反馈模板替换');
    assert.equal(r1.data.feedbackSaved, true);
    assert.equal(r1.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);
    assert.ok(!r1.data.reply.includes('反馈给开发者') && !r1.data.reply.includes('小本本'), '宠物正文不自己提反馈回执');
    assert.equal(chatCalls.length, 1);
    assert.equal(classifyCalls.length, 1);

    const afterFirst = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(afterFirst.data.feedback.length, 1);
    assert.equal(afterFirst.data.feedback[0].content, m1);
    assert.equal(afterFirst.data.feedback[0].type, 'suggestion');

    const r2 = await send(m2);
    assert.equal(r2.data.reply, FEEDBACK_DELIVERED_REPLY, '追问是否真的反馈时按已保存状态确定性回答');
    assert.equal(Object.prototype.hasOwnProperty.call(r2.data, 'feedbackReceipt'), false);
    const r3 = await send(m3);
    assert.equal(r3.data.reply, FEEDBACK_DELIVERED_REPLY);
    assert.equal(classifyCalls.length, 1, '追问反馈进度不再交给无语境语义分类器');
    assert.equal(chatCalls.length, 1);

    const r4 = await send(m4);
    assert.notEqual(r4.data.reply, r3.data.reply, '“你卡住了吗”不再返回第 3 次重复固定模板');
    assert.equal(r4.data.reply, replyByText.get(m4), '正常交给聊天模型回应');
    assert.equal(Object.prototype.hasOwnProperty.call(r4.data, 'feedbackReceipt'), false);
    const r5 = await send(m5);
    assert.equal(r5.data.reply, replyByText.get(m5));
    assert.ok(!/没办法.*反馈|不能.*反馈|不能.*提交/.test(r5.data.reply), '模型回复不得否认此前已提交的反馈');

    const finalList = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(finalList.data.feedback.length, 1, '后续追问、卡住、啥情况都不新增反馈');
    const finalState = await api(srv.base, '/api/state', { cookie: user.cookie });
    const receipts = (finalState.data.chatLog || []).filter((m) => m.role === 'system' && m.kind === 'feedback_receipt');
    assert.equal(receipts.length, 1, '整段对话只出现 1 次系统回复框');
    assert.equal(receipts[0].text, FEEDBACK_SAVED_RECEIPT);

    const fresh = await registerOnboard(srv.base, 'fb_regression_2');
    const noSave = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: fresh.cookie,
      body: { text: '你真的会给开发者反馈吗？' },
    });
    assert.equal(noSave.data.reply, FEEDBACK_NOT_SAVED_REPLY, '没有保存记录时不得说已提交');
    assert.equal(Object.prototype.hasOwnProperty.call(noSave.data, 'feedbackReceipt'), false);
  } finally {
    await srv.close();
  }

  // 旧历史里曾把回执拼在宠物气泡末尾的账号，追问时也识别为已保存
  const legacy = createApp({ persist: false, turnDelayMs: 0, provider });
  legacy.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });
  legacy.pet.chatLog.push({
    id: 'msg_legacy_tail',
    role: 'pet',
    text: `嗯，我在听。\n\n${LEGACY_FEEDBACK_SAVED_TAIL}`,
    ts: new Date().toISOString(),
  });
  const legacyAsk = await legacy.chat('不是，你真的会给开发者反馈吗？');
  assert.equal(legacyAsk.reply, FEEDBACK_DELIVERED_REPLY, '旧版已保存回执也要被识别，不能改口说没提交');
});

test('已提交反馈后宠物不得改口否认：系统回执进入模型上下文 + 否认回复被确定性兜底', async () => {
  const modelDenial = '哈哈那倒没有！其实我没法真的帮你提交反馈哦😅 之前说“已提交”是不准确的，跟主人道个歉～不过你对产品交互的观察真的很到位，想去设置-意见反馈里说说吗？🐰';
  assert.equal(contradictsSavedFeedbackReply(modelDenial), true);
  assert.equal(contradictsSavedFeedbackReply('我觉得之前说已提交不准确，抱歉。'), true);
  assert.equal(contradictsSavedFeedbackReply('好的，刚才那条已经提交反馈了，可在 设置-意见反馈 中查看。'), false);
  assert.equal(contradictsSavedFeedbackReply('哈哈那就是系统真的帮你提交成功了！'), false);

  const ownerCalls = [];
  const provider = {
    name: 'spy-denial-regression',
    label: '测试模型',
    async chatOwner(args) {
      ownerCalls.push(args);
      if (args.text === '这么牛逼？') return modelDenial;
      if (args.text === '不过我看，确实已提交啊。') return '哈哈那就是系统真的帮你提交成功了！看来这个反馈通道是通的呀～';
      return '主人说得有道理！权限管理放设置里确实更合理。';
    },
    async classifyFeedback({ text }) {
      if (text.includes('大权限')) return feedbackIntentFromClassifier('{"kind":"suggestion"}', text);
      return null;
    },
  };
  const srv = await startTestServer({ provider });
  try {
    const user = await registerOnboard(srv.base, 'fb_denial_regression');
    const send = (text) => api(srv.base, '/api/chat', { method: 'POST', cookie: user.cookie, body: { text } });
    const r1 = await send('你的大权限与记录。怎么会放在房间里呢？首先权限就应该叫权限。不应该叫什么大权限。其次，权限应该放在设置里。');
    assert.equal(r1.res.status, 200, JSON.stringify(r1.data));
    assert.equal(r1.data.feedbackSaved, true);
    assert.equal(r1.data.feedbackReceipt.text, FEEDBACK_SAVED_RECEIPT);

    const r2 = await send('你真的能提交吗？');
    assert.equal(r2.data.reply, FEEDBACK_DELIVERED_REPLY);
    assert.equal(ownerCalls.filter((c) => c.text === '你真的能提交吗？').length, 0, '追问本身仍走确定性回复，不交给模型');

    const r3 = await send('这么牛逼？');
    assert.equal(r3.res.status, 200, JSON.stringify(r3.data));
    assert.equal(r3.data.reply, FEEDBACK_CONFIRMED_REPLY, '模型受旧历史影响否认已提交时，必须改为确定性的已提交确认');
    assert.ok(!/没法|不能|不准确/.test(r3.data.reply));
    const call = ownerCalls.find((c) => c.text === '这么牛逼？');
    assert.ok(call, '普通感叹仍交给聊天模型');
    assert.equal(call.feedbackSaved, true, '已保存反馈的事实要传给模型');
    assert.ok(call.history.some((m) => m.role === 'system' && m.kind === 'feedback_receipt'), '模型历史要保留系统回执原文');

    const msgs = buildOwnerChatMessages({
      agent: { name: '牛逼逼', persona: { tagline: '', traits: [], interests: [], style: '' } },
      text: '这么牛逼？',
      history: call.history,
      memories: [],
      feedbackSaved: true,
    });
    assert.ok(msgs.some((m) => m.role === 'system' && m.content.startsWith('系统回复：') && m.content.includes(FEEDBACK_SAVED_RECEIPT)));
    assert.match(msgs[0].content, /系统事实：刚才那条反馈已经真实保存成功/);
    assert.ok(msgs.some((m) => m.role === 'system' && m.content.includes('本轮反馈事实：刚才那条反馈确实已经提交成功')));

    const r4 = await send('不过我看，确实已提交啊。');
    assert.equal(r4.data.reply, '哈哈那就是系统真的帮你提交成功了！看来这个反馈通道是通的呀～');
    const list = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(list.data.feedback.length, 1, '后续感叹与确认都不重复保存反馈');
    assert.equal(list.data.feedback[0].content, '你的大权限与记录。怎么会放在房间里呢？首先权限就应该叫权限。不应该叫什么大权限。其次，权限应该放在设置里。');
  } finally {
    await srv.close();
  }
});

test('聊天自动记录反馈：每日上限后不再写入且不阻断聊天、不说已反馈', async () => {
  const srv = await startTestServer();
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
    assert.equal(chat.data.reply, '好的呀');
    assert.ok(!chat.data.feedbackSaved, '未写入时不说已反馈');
    assert.ok(!chat.data.feedbackReceipt, '未写入时不追加系统回复框');
    assert.ok(!chat.data.reply.includes(FEEDBACK_SAVED_RECEIPT), '未写入时不说已反馈');
    assert.equal(Object.prototype.hasOwnProperty.call(chat.data, 'feedbackPrompt'), false);
    const list = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(list.data.feedback.length, FEEDBACK_DAILY_LIMIT, '自动记录复用每日 10 条限制');
  } finally {
    await srv.close();
  }
});

test('本地反馈存储：用户隔离、最近 20 条、归属删除与持久化', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-feedback-store-'));
  try {
    const store = new JsonUserStore({ dataDir: dir });
    for (let i = 0; i < 25; i++) {
      const ts = Date.parse('2026-12-31T00:00:00.000Z') + i * 1000;
      const row = buildFeedbackRecord({
        userId: 'usr_a',
        content: `反馈 ${i}`,
        type: i % 2 ? 'suggestion' : 'bug',
        context: { page: 'settings', appVersion: '1.3.0', platform: 'web' },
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
    const listB = await store.listFeedback('usr_b');
    assert.equal(listB.length, 1);

    const wrongDelete = await store.deleteFeedback(listA[0].id, 'usr_b');
    assert.equal(wrongDelete, null);
    const ownDelete = await store.deleteFeedback(listA[0].id, 'usr_a');
    assert.ok(ownDelete && ownDelete.id === listA[0].id);
    assert.equal((await store.listFeedback('usr_a', 50)).length, 24);

    const reloaded = new JsonUserStore({ dataDir: dir });
    assert.equal((await reloaded.listFeedback('usr_a', 50)).length, 24);
    assert.equal((await reloaded.listFeedback('usr_b', 50)).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('反馈内容校验单元：长度边界与敏感词', () => {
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
});

test('Worker / D1 / schema 接线：feedback 表、D1 方法、Node 与 Worker 路由一致', () => {
  const root = process.cwd();
  const schema = fs.readFileSync(path.join(root, 'db/schema.sql'), 'utf8');
  const d1 = fs.readFileSync(path.join(root, 'src/store/d1-user-store.js'), 'utf8');
  const nodeStore = fs.readFileSync(path.join(root, 'src/store/user-store.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');

  assert.match(schema, /CREATE TABLE IF NOT EXISTS feedback \(/);
  for (const col of ['id TEXT PRIMARY KEY', 'user_id TEXT NOT NULL', 'content TEXT NOT NULL', 'type TEXT NOT NULL', 'status TEXT NOT NULL', "resolution TEXT NOT NULL DEFAULT ''", 'page TEXT NOT NULL', 'app_version TEXT NOT NULL', 'platform TEXT NOT NULL', 'day TEXT NOT NULL', 'created_at TEXT NOT NULL', 'updated_at TEXT NOT NULL']) {
    assert.ok(schema.includes(col), `feedback 表缺少字段：${col}`);
  }
  assert.match(schema, /CREATE INDEX IF NOT EXISTS idx_feedback_user_time ON feedback\(user_id, created_at\)/);
  assert.match(schema, /CREATE INDEX IF NOT EXISTS idx_feedback_user_day ON feedback\(user_id, day\)/);

  for (const method of ['countFeedbackForDay', 'insertFeedback', 'createFeedbackWithDailyLimit', 'listFeedback', 'deleteFeedback']) {
    assert.ok(d1.includes(method), `D1UserStore 缺少 ${method}`);
    assert.ok(nodeStore.includes(method), `JsonUserStore 缺少 ${method}`);
  }
  assert.ok(d1.includes('FROM feedback WHERE user_id = ?'));
  assert.ok(d1.includes('DELETE FROM feedback WHERE id = ? AND user_id = ?'));

  for (const src of [workerSrc, serverSrc]) {
    assert.ok(src.includes("pathname === '/api/feedback' && req.method === 'GET'") || src.includes("pathname === '/api/feedback' && method === 'GET'"));
    assert.ok(src.includes("pathname === '/api/feedback' && req.method === 'POST'") || src.includes("pathname === '/api/feedback' && method === 'POST'"));
    assert.ok(src.includes('/^\\/api\\/feedback\\/([^/]+)$/'));
    assert.ok(src.includes('FEEDBACK_DAILY_LIMIT'));
    assert.ok(src.includes('publicFeedback'));
  }
  assert.ok(workerSrc.includes('createFeedbackWithDailyLimit(record, FEEDBACK_DAILY_LIMIT)'));
  assert.ok(serverSrc.includes('countFeedbackForDay(auth.user.id, record.day)'));
  // 反馈接口保持登录鉴权（位于需登录的 /api/ 分支之后）
  assert.ok(serverSrc.indexOf("if (pathname === '/api/feedback'") > serverSrc.indexOf("if (pathname.startsWith('/api/'))"));
  assert.ok(workerSrc.indexOf("if (pathname === '/api/feedback'") > workerSrc.indexOf('const userId = auth.user.id'));

  // 聊天自动记录：Node 与 Worker 都传入 onFeedback 写入当前句并补上下文，不再返回 feedbackPrompt
  for (const src of [workerSrc, serverSrc]) {
    assert.ok(src.includes('app.chat(cleanText, {'), '聊天调用需传入反馈回调');
    assert.ok(src.includes('onFeedback:'), '缺少 onFeedback 自动写入回调');
    assert.ok(src.includes('extractFeedbackContext(body,'), '聊天需提取前端上下文并提供兜底');
    assert.ok(src.includes('buildFeedbackRecord({'), '自动写入复用统一校验与记录构造');
    assert.ok(src.includes("page: 'unknown'"), '上下文缺省页面兜底');
    assert.ok(src.includes('FEEDBACK_DAILY_LIMIT'), '自动写入复用每日上限');
    assert.ok(!src.includes('feedbackPrompt'), '服务端不再返回待确认草稿');
  }
  const petSrc = fs.readFileSync(path.join(root, 'src/core/pet-service.js'), 'utf8');
  assert.ok(petSrc.includes('FEEDBACK_SAVED_RECEIPT'));
  assert.ok(petSrc.includes('FEEDBACK_ASK_DETAIL_REPLY'));
  assert.ok(petSrc.includes('LEGACY_FEEDBACK_SAVED_TAIL'));
  assert.ok(petSrc.includes('options.onFeedback'));
  assert.ok(!petSrc.includes('_withFeedbackNotice'));
  assert.ok(!petSrc.includes('feedbackPrompt'));
});

test('前端结构：聊天窗口无任何反馈确认条/按钮，输入区无反馈入口，设置页意见反馈与我的反馈保留', () => {
  const root = process.cwd();
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');

  // 聊天输入区保持原样：没有常驻反馈按钮/图标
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

  // 设置页入口与底部弹层保留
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

  // 前端逻辑：聊天内不再渲染确认条、不提交反馈、不处理 feedbackPrompt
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
  assert.ok(submitChatBody.includes('feedbackContextPayload(currentView || \'home\')'), '聊天请求携带 page/appVersion/platform 上下文');
  assert.ok(!submitChatBody.includes('/api/feedback'), '聊天不会在前端直接提交反馈');
  assert.ok(!submitChatBody.includes('feedbackPrompt'));
  const payloadStart = appJs.indexOf('function feedbackContextPayload(page) {');
  const payloadBody = appJs.slice(payloadStart, appJs.indexOf('function formatFeedbackTime(', payloadStart));
  for (const key of ['page:', 'appVersion:', 'platform:']) {
    assert.ok(payloadBody.includes(key), `聊天上下文缺少字段：${key}`);
  }

  // 设置页手动提交、状态、删除与列表仍在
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
  // 样式：删除聊天确认条样式，保留设置页反馈弹层样式
  assert.ok(!css.includes('.feedback-confirm'));
  assert.ok(!css.includes('.feedback-attached'));
  assert.ok(!css.includes('.msg-col'));
  assert.ok(css.includes('.feedback-sheet'));
  assert.ok(css.includes('.feedback-item'));
  assert.ok(appJs.includes('处理说明：'), '我的反馈展示处理说明');
  assert.ok(css.includes('.feedback-item-resolution'));
});
