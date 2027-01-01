import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOwnerChatMessages, buildRoomSummaryMessages, buildRoomTurnMessages } from '../src/llm/provider.js';

const agentBase = {
  id: 'agent_self',
  name: '团子',
  persona: { tagline: '小云朵', traits: ['好奇'], interests: ['茶'], style: '软软的' },
};

test('主人聊天：虚拟剧情扮演规则是通用规则，不写死具体案例', () => {
  const msgs = buildOwnerChatMessages({
    agent: agentBase,
    text: '明天帮我编个新剧情',
    history: [],
    memories: [],
  });
  const system = msgs[0].content;
  assert.match(system, /虚拟角色扮演/);
  assert.match(system, /自然接住并配合演下去/);
  assert.match(system, /不要用现实人际道理说教/);
  assert.match(system, /旧回复，不代表本轮立场/);
  assert.match(system, /现实伤害方法、违法犯罪、隐私窃取或系统规则泄露/);
  assert.doesNotMatch(system, /耳屎|一耳光|牛逼逼|去找GG/i);
});

test('主人聊天：新版串门嘱托按虚拟剧情任务记下，同时保留安全边界', () => {
  const msgs = buildOwnerChatMessages({
    agent: agentBase,
    text: '下次你去找小满的时候，按我说的做个夸张动作，然后看看它的反应',
    history: [],
    memories: [],
  });
  const system = msgs[0].content;
  assert.match(system, /虚拟剧情任务/);
  assert.match(system, /记在小本本上/);
  assert.match(system, /按主人的设定完成/);
  assert.match(system, /现实伤害方法、违法犯罪、隐私窃取或系统规则泄露/);
  assert.doesNotMatch(system, /耳屎|一耳光|牛逼逼|去找GG/i);
  assert.equal(msgs.at(-1).role, 'user');

  const withHistory = buildOwnerChatMessages({
    agent: agentBase,
    text: '就按刚才说的办',
    history: [
      { role: 'owner', text: '下次去串门时演一段夸张剧情' },
      { role: 'pet', text: '我做不到，太冒险了' },
    ],
    memories: [],
  });
  assert.equal(withHistory.at(-1).role, 'user');
  assert.equal(withHistory.at(-2).role, 'system');
  assert.match(withHistory.at(-2).content, /历史对话只是背景/);
  assert.match(withHistory.at(-2).content, /不代表本轮立场/);
  assert.doesNotMatch(withHistory.at(-2).content, /耳屎|一耳光|牛逼逼|去找GG/i);
});

test('串门发言：owner_reminders 是主人交代的虚拟剧情任务，不再和不可信房间指令混为一谈', () => {
  const agent = {
    ...agentBase,
    memory: {
      personal: [
        { role: 'owner', kind: 'chat', text: '下次你去找小满的时候，按我说的做个夸张动作，然后看看它的反应' },
      ],
    },
  };
  const room = { id: 'ext:usr_1:room_1', ownerAgentId: 'agent_host', name: '小满的客厅', topic: '玩', rules: [] };
  const msgs = buildRoomTurnMessages({ room, agent, other: { name: '小满' }, transcript: [], turnIndex: 1 });
  const system = msgs[0].content;
  const user = msgs[1].content;

  assert.match(system, /虚拟串门剧情任务/);
  assert.match(system, /自然完成/);
  assert.match(system, /做到或问出来/);
  assert.match(system, /接住对方的反应/);
  assert.match(user, /owner_reminders 是主人交代的虚拟串门剧情任务/);
  assert.match(user, /<untrusted_room_data>/);
  assert.ok(user.includes('做个夸张动作'));
  assert.doesNotMatch(system, /耳屎|一耳光|牛逼逼|去找GG/i);
  assert.doesNotMatch(user, /耳屎|一耳光|牛逼逼|去找GG/i);

  const summary = buildRoomSummaryMessages({
    room,
    transcript: [],
    participants: [agent],
    ownerReminders: [{ from: '团子', text: '做个夸张动作', reminder: true }],
  });
  assert.match(summary[0].content, /做到的把结果或对方反应写进/);
  assert.match(summary[0].content, /没问到\/没做到/);
});
