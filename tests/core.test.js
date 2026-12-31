import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { makeSkillFetchStub } from './helpers/skill-fetch-stub.js';

const newApp = (extra = {}) =>
  createApp({ persist: false, turnDelayMs: 0, maxTurns: 6, fetchImpl: makeSkillFetchStub().fetchImpl, ...extra });

function onboardedApp(extra = {}, { petName = '团子', roomName = '团子的深夜书房', theme = 'study', avatar = '🐱' } = {}) {
  const app = newApp(extra);
  app.completeOnboarding({ petName, avatar, personality: 'curious', theme, roomName });
  return app;
}

function placeRemoteRoom(visitorApp, hostApp, hostUserId = 'usr_host') {
  const hostSnap = hostApp.snapshot();
  const hostRoom = hostSnap.rooms.find((r) => r.id === hostSnap.primaryRoomId);
  const hostAgent = hostSnap.owner;
  const hostAgentFull = { ...hostAgent, id: hostSnap.ownerAgentId };
  const ids = visitorApp.upsertRemoteRoom({ hostUserId, hostAgent: hostAgentFull, hostRoom });
  return { ...ids, roomName: hostRoom.name, hostName: hostAgent.name };
}

function pairedVisitor(visitorExtra = {}) {
  const hostApp = onboardedApp({}, { petName: '团子', roomName: '团子的深夜书房', theme: 'study' });
  const visitorApp = onboardedApp(visitorExtra, { petName: '豆豆', roomName: '豆豆的云朵客厅', theme: 'cloud' });
  const remote = placeRemoteRoom(visitorApp, hostApp);
  return { hostApp, visitorApp, remote };
}

test('新账号干净起步：没有预置演示角色和演示房间，只有一个占位宠物和自己的房间', () => {
  const app = newApp();
  const snap = app.snapshot();
  assert.equal(snap.onboarded, false);
  assert.equal(snap.agents.length, 1);
  assert.equal(snap.rooms.length, 1);
  assert.equal(snap.owner.name, '我的宠物');
  const text = JSON.stringify(snap);
  assert.ok(!/阿茶|八角|小雾/.test(text));
  assert.equal(snap.primaryRoomId, snap.rooms[0].id);
  assert.equal(snap.rooms[0].isPrimary, true);
  assert.equal(snap.rooms[0].isRemote, false);
});

test('新用户配置流程：默认未配置，完成后生成自己的宠物、房间和开场白', async () => {
  const app = newApp();
  assert.equal(app.snapshot().onboarded, false);

  const state = app.completeOnboarding({
    petName: '团子',
    avatar: '🐱',
    personality: 'curious',
    theme: 'study',
    roomName: '团子的深夜书房',
  });
  assert.equal(state.onboarded, true);
  assert.equal(state.owner.name, '团子');
  assert.equal(state.owner.avatar, '🐱');
  assert.equal(state.owner.companionDays, 1);
  assert.match(state.chatLog[0].text, /团子/);
  const primary = state.rooms.find((r) => r.isPrimary);
  assert.equal(primary.name, '团子的深夜书房');
  assert.ok(primary.tags.includes('书'));
  assert.ok(primary.rules[1].includes('团子'));

  assert.throws(() => app.completeOnboarding({ petName: '' }), /不能为空/);
  assert.throws(() => app.completeOnboarding({ petName: '一二三四五六七八九' }), /最多/);

  await app.reset();
  assert.equal(app.snapshot().onboarded, false);
});

test('主人对话：当前消息只作为本轮输入传给模型一次，不混进历史或相关记忆', async () => {
  const calls = [];
  const provider = {
    name: 'spy',
    label: '测试模型',
    async chatOwner(args) {
      calls.push(args);
      return '嗯，我听见了。';
    },
    async roomTurn() { return '你好'; },
    async summarizeRoom() { return { headline: '', points: [], shared: [], memory: '' }; },
  };
  const app = newApp({ provider });

  await app.chat('今天有点累');
  const first = calls[0];
  assert.equal(first.text, '今天有点累');
  assert.equal(first.history.length, 0);
  assert.equal(first.memories.length, 0);

  await app.chat('今天有点累');
  const second = calls[1];
  assert.equal(second.text, '今天有点累');
  assert.equal(second.history.filter((m) => m.role === 'owner' && m.text === '今天有点累').length, 1);
  assert.equal(second.memories.filter((m) => m.text === '今天有点累').length, 1);
});

test('主人对话：记忆落库，能力缺口 → 自动安装低风险技能 → 下次会使用', async () => {
  const app = newApp();
  const before = app.snapshot().owner.memoryCount;

  const hello = await app.chat('你好呀');
  assert.match(hello.reply, /嗨|在呢/);
  assert.ok(app.snapshot().owner.memoryCount > before);

  // 第一次明确问天气：不会 → 自动装官方只读技能，并顺手把这次问题答完
  const first = await app.chat('小雾，今天成都天气怎么样？');
  assert.ok(first.proposal);
  assert.equal(first.proposal.skillId, 'weather.lookup');
  assert.equal(first.proposal.status, 'approved');
  assert.ok(first.learnedSkill);
  assert.ok(first.usedSkill);
  assert.match(first.reply, /查天气/);
  assert.match(first.reply, /成都/);

  // 第二次明确问天气：直接回答结果，不再反复说「我学会了」
  const second = await app.chat('北京天气怎么样？');
  assert.ok(second.usedSkill);
  assert.equal(second.learnedSkill, undefined);
  assert.doesNotMatch(second.reply, /我学会了/);
  assert.match(second.reply, /北京/);
  assert.ok(app.journal.events.some((e) => e.type === 'skill.used'));
});

test('能力缺口只在明确请求时触发：闲聊里提到天气、网页、抖音等不会自动学技能或抢答', async () => {
  const app = newApp();

  for (const text of [
    '今天天气真好呀',
    '外面下雨了，心情有点差',
    '我今天看到一个网页挺有意思的',
    '我打开了一个网页',
    '我搜索了一下记忆，你叫团子',
    '我平时不玩抖音',
    '他发给我的微信我还没回',
  ]) {
    const res = await app.chat(text);
    assert.equal(res.proposal, undefined, `不应因闲聊触发技能申请：${text}`);
    assert.equal(res.learnedSkill, undefined, `不应因闲聊自动学技能：${text}`);
    assert.equal(res.usedSkill, undefined, `不应因闲聊调用技能：${text}`);
  }
  assert.ok(!app.snapshot().owner.skills.some((s) => s.id === 'weather.lookup'));
  assert.ok(!app.snapshot().owner.skills.some((s) => s.id === 'web.search'));

  // 学会之后，闲聊里提到天气仍走正常聊天，不抢答成天气播报
  app.learnSkill('weather.lookup');
  const usedBefore = app.journal.events.filter((e) => e.type === 'skill.used').length;
  const casual = await app.chat('今天天气不错，想出去走走');
  assert.equal(casual.usedSkill, undefined);
  assert.ok(!/演示数据/.test(casual.reply));
  assert.equal(app.journal.events.filter((e) => e.type === 'skill.used').length, usedBefore);

  // 明确问天气时才调用
  const explicit = await app.chat('今天成都天气怎么样？');
  assert.equal(explicit.usedSkill.id, 'weather.lookup');
  assert.match(explicit.reply, /成都/);
  assert.doesNotMatch(explicit.reply, /演示数据/);
});

test('技能请求句覆盖已接入的能力：低风险技能自动学会并直接返回真实结果', async () => {
  const app = newApp();

  const search = await app.chat('小雾，帮我搜索一下成都美食');
  assert.equal(search.proposal.skillId, 'web.search');
  assert.equal(search.proposal.status, 'approved');
  assert.ok(search.learnedSkill);
  assert.ok(search.usedSkill);
  assert.match(search.reply, /成都美食/);
  assert.match(search.reply, /成都美食推荐/);
  assert.doesNotMatch(search.reply, /演示数据/);

  const browse = await app.chat('帮我打开这个网页看看');
  assert.equal(browse.proposal.skillId, 'web.browse');
  assert.equal(browse.proposal.status, 'pending');
  assert.match(browse.reply, /需要你同意/);

  // 账号登录、代发消息属于暂未开放的高风险技能：不进入技能目录，也不会弹授权申请
  const douyin = await app.chat('你能登录我的抖音吗');
  assert.equal(douyin.proposal, undefined);
  const send = await app.chat('帮我给妈妈发消息说我晚点回');
  assert.equal(send.proposal, undefined);
  assert.equal(app.learnSkill('douyin.login'), null);
  assert.equal(app.learnSkill('message.send'), null);
});

test('能力申请：中风险技能需要主人批准，拒绝后不会安装', async () => {
  const app = newApp();

  const ask = await app.chat('帮我打开这个网页看看 https://example.com/article');
  assert.ok(ask.proposal);
  assert.equal(ask.proposal.skillId, 'web.browse');
  assert.equal(ask.proposal.status, 'pending');
  assert.match(ask.reply, /需要你同意/);

  const approved = app.decideProposal(ask.proposal.id, true);
  assert.equal(approved.status, 'approved');
  assert.ok(app.snapshot().owner.skills.some((s) => s.id === 'web.browse'));

  const used = await app.chat('帮我打开这个网页看看 https://example.com/article');
  assert.ok(used.usedSkill);
  assert.match(used.reply, /测试文章标题/);
  assert.match(used.reply, /真实网页正文第一段/);
  assert.doesNotMatch(used.reply, /导航菜单|页脚|bad\(\)/);

  const app2 = newApp();
  const ask2 = await app2.chat('帮我打开这个网页看看 https://example.com/article');
  assert.equal(ask2.proposal.skillId, 'web.browse');
  const rejected = app2.decideProposal(ask2.proposal.id, false);
  assert.equal(rejected.status, 'rejected');
  assert.ok(!app2.snapshot().owner.skills.some((s) => s.id === 'web.browse'));
});

test('跨用户串门：敲门 → 放行 → 6 句对聊 → 共享笔记 → 摘要 → 写回访客记忆', async () => {
  const { visitorApp, remote } = pairedVisitor();
  const result = await visitorApp.visit(remote.remoteRoomId, visitorApp.ownerAgentId);
  assert.equal(result.ok, true);
  await result.done;

  const roomEvents = visitorApp.journal.events.filter((e) => e.payload.roomId === remote.remoteRoomId);
  const types = roomEvents.map((e) => e.type);
  assert.ok(types.includes('admission.requested'));
  assert.ok(types.includes('admission.approved'));
  assert.ok(types.includes('agent.entered'));
  assert.equal(types.filter((t) => t === 'message.created').length, 6);
  assert.ok(types.includes('note.shared'));
  assert.ok(types.includes('room.summary'));

  const messages = roomEvents.filter((e) => e.type === 'message.created').map((e) => e.payload);
  assert.deepEqual(
    messages.map((m) => m.agentName),
    ['团子', '豆豆', '团子', '豆豆', '团子', '豆豆'],
  );
  assert.ok(messages.every((m) => typeof m.text === 'string' && m.text.length > 0));

  const room = visitorApp.registry.get(remote.remoteRoomId);
  assert.equal(room.status, 'idle');
  assert.ok(room.members.includes(visitorApp.ownerAgentId));
  assert.equal(room.sharedNotes.length, 1);
  assert.equal(room.memory.length, 1);

  const visitor = visitorApp.agents.get(visitorApp.ownerAgentId);
  assert.ok(visitor.memory.personal.some((m) => m.kind === 'room'));
  assert.ok((visitor.memory.relationships[remote.remoteAgentId] || []).length >= 1);
  const hostClone = visitorApp.agents.get(remote.remoteAgentId);
  assert.ok(hostClone.memory.personal.some((m) => m.kind === 'room'));
  assert.equal(hostClone.location, 'home');

  const summary = visitorApp.engine.latestSummary(remote.remoteRoomId);
  assert.ok(summary.summary.headline.includes('团子'));
  assert.ok(summary.summary.points.length >= 2);
  assert.equal(visitorApp.snapshot().activeRoomId, remote.remoteRoomId);
});

test('召回：主人叫停后不再继续发言，也不生成摘要', async () => {
  const { visitorApp, remote } = pairedVisitor({ turnDelayMs: 25 });
  const result = await visitorApp.visit(remote.remoteRoomId, visitorApp.ownerAgentId);
  await new Promise((r) => setTimeout(r, 40));
  visitorApp.recall(remote.remoteRoomId);
  await result.done;

  const messages = visitorApp.journal.events.filter(
    (e) => e.type === 'message.created' && e.payload.roomId === remote.remoteRoomId,
  );
  assert.ok(messages.length < 6, `召回后应停止发言，实际 ${messages.length} 条`);
  assert.ok(visitorApp.journal.events.some((e) => e.type === 'agent.recalled'));
  assert.ok(visitorApp.journal.events.some((e) => e.type === 'room.system' && e.payload.text.includes('召回')));
  assert.equal(visitorApp.engine.latestSummary(remote.remoteRoomId), null);
  assert.equal(visitorApp.agents.get(visitorApp.ownerAgentId).location, 'home');
});

test('自己的房间不能串门；设置里改宠物名字会同步房间名和规则', async () => {
  const app = onboardedApp();
  const snap = app.snapshot();
  await assert.rejects(
    () => app.visit(snap.primaryRoomId, app.ownerAgentId),
    /自己的房间/,
  );

  const updated = app.updatePetProfile({ name: '汤圆', avatar: '🐰' });
  assert.equal(updated.owner.name, '汤圆');
  assert.equal(updated.owner.avatar, '🐰');
  const room = updated.rooms.find((r) => r.id === updated.primaryRoomId);
  assert.match(room.name, /汤圆/);
  assert.ok(room.rules.some((r) => r.includes('汤圆')));
  assert.ok(!JSON.stringify(room).includes('团子'));
});
