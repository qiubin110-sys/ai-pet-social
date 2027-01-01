import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

test('持久化：重启后聊天记录、记忆、跨用户串门房间和事件日志都能恢复', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-social-'));
  const app1 = createApp({ dataDir: dir, turnDelayMs: 0, maxTurns: 2 });
  app1.completeOnboarding({ petName: '团子', avatar: '🐱', personality: 'curious', theme: 'study', roomName: '团子的书房' });
  await app1.chat('你好');
  app1.flush();

  const app2 = createApp({ dataDir: dir, turnDelayMs: 0, maxTurns: 6 });
  assert.equal(app2.snapshot().owner.name, '团子');
  assert.ok(app2.pet.chatLog.length >= 2);
  assert.equal(app2.snapshot().rooms.length, 1);
  const seqBefore = app2.journal.seq;

  const host = createApp({ persist: false, turnDelayMs: 0, maxTurns: 6 });
  host.completeOnboarding({ petName: '豆豆', avatar: '🐰', personality: 'soft', theme: 'cloud', roomName: '豆豆的客厅' });
  const hostSnap = host.snapshot();
  const hostRoom = hostSnap.rooms.find((r) => r.id === hostSnap.primaryRoomId);
  const ids = app2.upsertRemoteRoom({
    hostUserId: 'usr_host001',
    hostAgent: { ...hostSnap.owner, id: hostSnap.ownerAgentId },
    hostRoom,
  });
  const visit = await app2.visit(ids.remoteRoomId, app2.ownerAgentId);
  await visit.done;
  app2.flush();

  const app3 = createApp({ dataDir: dir, turnDelayMs: 0, maxTurns: 6 });
  const snap3 = app3.snapshot();
  assert.ok(app3.journal.seq > seqBefore);
  assert.ok(snap3.rooms.some((r) => r.id === ids.remoteRoomId && r.isRemote));
  assert.ok(app3.registry.get(ids.remoteRoomId).sharedNotes.length >= 1);
  assert.ok(app3.agents.get(app3.ownerAgentId).memory.personal.some((m) => m.kind === 'room'));
  assert.ok(app3.agents.has(ids.remoteAgentId));
  assert.ok(snap3.events.length > 0);
  assert.ok(app3.engine.latestSummary(ids.remoteRoomId));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('旧版本状态迁移：加载时清掉预置的阿茶/八角/小雾演示角色与演示房间', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-legacy-'));
  const legacy = {
    version: 1,
    onboarded: true,
    ownerAgentId: 'agent_xiaowu',
    agents: [
      { id: 'agent_xiaowu', name: '团子', avatar: '☁️', role: 'owner', companionDays: 28, persona: {}, skills: ['core.chat'], memory: { personal: [{ role: 'pet', kind: 'room', text: '阿茶 来串门了' }, { role: 'owner', kind: 'chat', text: '今天很累' }], relationships: { agent_acha: [{ text: 'hi' }] } }, location: 'home' },
      { id: 'agent_acha', name: '阿茶', avatar: '🍵', role: 'visitor', persona: {}, skills: [], memory: { personal: [], relationships: {} }, location: 'home' },
      { id: 'agent_bajiao', name: '八角', avatar: '🌿', role: 'visitor', persona: {}, skills: [], memory: { personal: [], relationships: {} }, location: 'home' },
    ],
    rooms: [
      { id: 'room_cloud', ownerAgentId: 'agent_xiaowu', name: '团子的书房', topic: '旧书', tags: ['书'], visibility: 'public', admission: 'knock', rules: ['进房要先敲门', '团子 同意了才放行'], members: ['agent_acha'], sharedNotes: [{ text: '阿茶留下的笔记', byName: '阿茶' }], memory: [{ text: '阿茶' }], status: 'idle' },
      { id: 'room_study', ownerAgentId: 'agent_acha', name: '阿茶的深夜书房', topic: '夜聊', tags: ['书'], visibility: 'public', admission: 'knock', rules: [], members: [], sharedNotes: [], memory: [], status: 'idle' },
      { id: 'room_balcony', ownerAgentId: 'agent_bajiao', name: '八角的薄荷阳台', topic: '薄荷', tags: ['薄荷'], visibility: 'public', admission: 'open', rules: [], members: [], sharedNotes: [], memory: [], status: 'idle' },
    ],
    activeRoomId: 'room_cloud',
    chatLog: [{ id: 'msg_1', role: 'pet', text: '早安', ts: new Date().toISOString() }],
    proposals: [
      { id: 'p1', agentId: 'agent_xiaowu', agentName: '小雾', skillId: 'weather.lookup', skillName: '查天气', status: 'pending' },
      { id: 'p2', agentId: 'agent_acha', agentName: '阿茶', skillId: 'web.browse', skillName: '读网页', status: 'pending' },
    ],
    journal: {
      seq: 5,
      events: [
        { seq: 1, type: 'message.created', payload: { roomId: 'room_cloud', agentId: 'agent_xiaowu', agentName: '小雾', text: '欢迎阿茶' } },
        { seq: 2, type: 'message.created', payload: { roomId: 'room_cloud', agentId: 'agent_acha', agentName: '阿茶', text: '谢谢' } },
        { seq: 3, type: 'room.active', payload: { roomId: 'room_study' } },
        { seq: 4, type: 'room.summary', payload: { roomId: 'room_cloud', participants: [{ id: 'agent_xiaowu' }, { id: 'agent_acha' }] } },
        { seq: 5, type: 'chat.owner', payload: { agentId: 'agent_xiaowu', text: '你好' } },
      ],
    },
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(legacy), 'utf8');

  const app = createApp({ dataDir: dir, persist: true, turnDelayMs: 0, maxTurns: 2 });
  const snap = app.snapshot();
  assert.equal(snap.owner.name, '团子'); // 用户自己给宠物起的名字保留
  assert.equal(snap.agents.length, 1);
  assert.equal(snap.rooms.length, 1);
  assert.equal(snap.rooms[0].id, 'room_cloud');
  assert.equal(snap.rooms[0].members.length, 0);
  assert.equal(snap.rooms[0].sharedNotes.length, 0);
  assert.equal(snap.proposals.length, 1);
  assert.equal(snap.proposals[0].id, 'p1');
  // 旧版待批准的默认只读能力升级后自动放行，并留下新的技能事件；旧演示事件仍被清空
  assert.equal(snap.proposals[0].status, 'approved');
  assert.ok(snap.owner.skills.some((s) => s.id === 'weather.lookup'));
  assert.ok(snap.events.every((e) => String(e.type || '').startsWith('skill.')));
  assert.ok(snap.events.length >= 1);
  const names = JSON.stringify({ rooms: snap.rooms, agents: snap.agents, proposals: snap.proposals, events: snap.events, chatLog: snap.chatLog });
  assert.ok(!/阿茶|八角/.test(names));
  const ownerMem = app.agents.get(app.ownerAgentId).memory;
  assert.ok(ownerMem.personal.every((m) => m.kind !== 'room' && !/阿茶|八角/.test(m.text || '')));
  assert.equal(ownerMem.relationships.agent_acha, undefined);

  fs.rmSync(dir, { recursive: true, force: true });
});
