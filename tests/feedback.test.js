import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { createApp } from '../src/app.js';
import { JsonUserStore } from '../src/store/user-store.js';
import {
  FEEDBACK_DAILY_LIMIT,
  buildFeedbackRecord,
  detectFeedbackIntent,
  publicFeedback,
  validateFeedbackContent,
} from '../src/core/feedback.js';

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
  ];
  for (const [text, type] of triggered) {
    const intent = detectFeedbackIntent(text);
    assert.ok(intent, `应触发：${text}`);
    assert.equal(intent.type, type);
    assert.equal(intent.content, text, '反馈草稿只保存当前这句原文');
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
  ];
  for (const text of ordinary) {
    assert.equal(detectFeedbackIntent(text), null, `普通聊天不应触发：${text}`);
  }

  const { provider } = makeSpyProvider('嗯，我在听。');
  const app = createApp({ persist: false, turnDelayMs: 0, provider });
  app.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });

  const normal = await app.chat('今天有点累');
  assert.equal(normal.reply, '嗯，我在听。', '普通聊天回复风格和内容保持不变');
  assert.equal(normal.feedbackPrompt, undefined);

  const issue = await app.chat('App 闪退了');
  assert.ok(issue.feedbackPrompt, '明确说 App 问题时返回待确认草稿');
  assert.equal(issue.feedbackPrompt.content, 'App 闪退了');
  assert.equal(issue.feedbackPrompt.type, 'bug');
  assert.match(issue.reply, /反馈给开发者/);
  assert.ok(issue.message && issue.message.id, '返回对应的宠物消息 ID 供确认条挂载');
  assert.ok(issue.feedbackPrompt.summary.includes('App 闪退了'));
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

test('聊天触发反馈必须用户确认：聊天返回草稿但不自动提交，普通聊天不触发', async () => {
  const srv = await startTestServer();
  try {
    const user = await registerOnboard(srv.base, 'fb_chat_1');
    const before = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(before.data.feedback.length, 0);

    const chat = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: 'App 一直转圈进不去' },
    });
    assert.equal(chat.res.status, 200, JSON.stringify(chat.data));
    assert.ok(chat.data.feedbackPrompt);
    assert.equal(chat.data.feedbackPrompt.content, 'App 一直转圈进不去');
    assert.equal(chat.data.feedbackPrompt.type, 'bug');
    assert.match(chat.data.reply, /反馈给开发者/);
    const afterChat = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(afterChat.data.feedback.length, 0, '禁止自动提交，必须用户点确认后才写入');

    const normalChat = await api(srv.base, '/api/chat', {
      method: 'POST',
      cookie: user.cookie,
      body: { text: '今天心情很平静' },
    });
    assert.equal(normalChat.res.status, 200);
    assert.equal(normalChat.data.feedbackPrompt, undefined, '普通聊天不触发确认条');
    assert.equal(normalChat.data.reply, '好的呀', '普通聊天回复不被改变');

    const confirm = await api(srv.base, '/api/feedback', {
      method: 'POST',
      cookie: user.cookie,
      body: {
        content: chat.data.feedbackPrompt.content,
        type: chat.data.feedbackPrompt.type,
        page: 'home',
        appVersion: '1.3.0',
        platform: 'web',
      },
    });
    assert.equal(confirm.res.status, 200);
    assert.equal(confirm.data.feedback.content, 'App 一直转圈进不去');
    const afterConfirm = await api(srv.base, '/api/feedback', { cookie: user.cookie });
    assert.equal(afterConfirm.data.feedback.length, 1);
    assert.ok(!JSON.stringify(afterConfirm.data.feedback[0]).includes('今天心情很平静'), '只保存确认的那句反馈原文，不保存完整聊天记录');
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
  assert.equal(rec.day, '2027-01-01', '按 Asia/Shanghai 自然日计日（UTC 16:30 已是次日 00:30）');
  assert.equal(publicFeedback(rec).userId, 'usr_unit');
});

test('Worker / D1 / schema 接线：feedback 表、D1 方法、Node 与 Worker 路由一致', () => {
  const root = process.cwd();
  const schema = fs.readFileSync(path.join(root, 'db/schema.sql'), 'utf8');
  const d1 = fs.readFileSync(path.join(root, 'src/store/d1-user-store.js'), 'utf8');
  const nodeStore = fs.readFileSync(path.join(root, 'src/store/user-store.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');

  assert.match(schema, /CREATE TABLE IF NOT EXISTS feedback \(/);
  for (const col of ['id TEXT PRIMARY KEY', 'user_id TEXT NOT NULL', 'content TEXT NOT NULL', 'type TEXT NOT NULL', 'status TEXT NOT NULL', 'page TEXT NOT NULL', 'app_version TEXT NOT NULL', 'platform TEXT NOT NULL', 'day TEXT NOT NULL', 'created_at TEXT NOT NULL', 'updated_at TEXT NOT NULL']) {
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
});

test('前端结构：聊天输入区无反馈按钮，确认条/设置入口/弹层/我的反馈列表/删除入口齐全', () => {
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

  // 设置页入口与底部弹层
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

  // 前端逻辑：确认条、确认才提交、算了关闭、已反馈防重复、列表状态与删除
  assert.ok(appJs.includes('res.feedbackPrompt'));
  assert.ok(appJs.includes('data-feedback-confirm="1"'));
  assert.ok(appJs.includes('data-feedback-submit="1"'));
  assert.ok(appJs.includes('data-feedback-dismiss="1"'));
  assert.ok(appJs.includes('反馈给开发者'));
  assert.ok(appJs.includes('算了'));
  assert.ok(appJs.includes('已反馈 · #'));
  assert.ok(appJs.includes('submitPendingFeedback'));
  assert.ok(appJs.includes('dismissPendingFeedback'));
  assert.ok(appJs.includes('data-delete-feedback'));
  assert.ok(appJs.includes("pendingFeedback = null;\n    renderChat();"), '点「算了」只关闭确认条');
  assert.ok(appJs.includes('feedbackSubmitBusy'), '提交中/已提交防重复点击');
  for (const label of ['待处理', '处理中', '已修复', '暂不处理']) {
    assert.ok(appJs.includes(label), `缺少反馈状态文案：${label}`);
  }
  const submitChatStart = appJs.indexOf('function submitChat(text) {');
  const submitChatEnd = appJs.indexOf('function decideProposal(', submitChatStart);
  const submitChatBody = appJs.slice(submitChatStart, submitChatEnd);
  assert.ok(submitChatBody.includes('res.feedbackPrompt'));
  assert.ok(!submitChatBody.includes('/api/feedback'), '聊天收到回应时不能自动提交反馈');
  assert.ok(!submitChatBody.includes('submitPendingFeedback('), '聊天收到回应时不能自动触发确认提交');

  // 样式存在
  assert.ok(css.includes('.feedback-confirm'));
  assert.ok(css.includes('.feedback-sheet'));
  assert.ok(css.includes('.feedback-item'));
  assert.ok(css.includes('.msg-col'));
});
