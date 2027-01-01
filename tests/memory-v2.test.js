import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import {
  MEMORY_BUDGET,
  MEMORY_IMPORTANCE,
  addManualOwnerFact,
  addOwnerFactsFromText,
  addPersonalMemory,
  addRelationshipMemory,
  classifyMemoryImportance,
  clearOwnerMemory,
  collectOwnerFacts,
  compactPersonalMemory,
  enforceMemoryBudget,
  ensureMemory,
  memoryRecencyScore,
  needsMemoryCompaction,
  relevantMemories,
  trimArchives,
} from '../src/core/memory.js';
import {
  buildMemoryArchiveMessages,
  buildOwnerChatMessages,
  buildRoomTurnMessages,
} from '../src/llm/provider.js';

function seedPersonal(agent, count, { startMs = Date.parse('2026-10-01T00:00:00Z'), stepMs = 60000 } = {}) {
  const memory = ensureMemory(agent);
  for (let i = 0; i < count; i++) {
    memory.personal.push({
      id: `mem_${i}`,
      ts: new Date(startMs + i * stepMs).toISOString(),
      kind: 'chat',
      role: i % 2 ? 'pet' : 'owner',
      text: i === 5 ? '爸爸住院了，我很担心，要记住这件事' : `普通聊天第${i}条`,
      importance: i === 5 ? 4 : 2,
    });
  }
  return memory;
}

test('P0 关系记忆有对象/总量/字符预算上限，且保留高重要度旧记忆', () => {
  const agent = { memory: { personal: [], relationships: {} } };
  addRelationshipMemory(agent, 'other_a', { text: '重要的约定：下次一起去看海', importance: 4 });
  for (let i = 0; i < 40; i++) {
    addRelationshipMemory(agent, 'other_a', { text: `普通串门记录${i}`, importance: 2 });
  }
  assert.equal(agent.memory.relationships.other_a.length, MEMORY_BUDGET.relationPerOtherMax);
  assert.ok(agent.memory.relationships.other_a.some((m) => m.text.includes('一起去看海')), '高重要度旧记忆不应被挤掉');

  const memory = ensureMemory(agent);
  for (let o = 0; o < 240; o++) {
    memory.relationships[`bulk_${o}`] = Array.from({ length: 4 }, (_, j) => ({
      id: `bulk_${o}_${j}`,
      ts: new Date(Date.parse('2026-01-01T00:00:00Z') + o * 1000 + j).toISOString(),
      otherId: `bulk_${o}`,
      text: '关系记忆内容'.repeat(30),
      importance: 2,
    }));
  }
  enforceMemoryBudget(agent);
  const ids = Object.keys(agent.memory.relationships);
  assert.ok(ids.length <= MEMORY_BUDGET.relationOthersMax, `关联对象数应受限于 ${MEMORY_BUDGET.relationOthersMax}`);
  const all = Object.values(agent.memory.relationships).flat();
  assert.ok(all.length <= MEMORY_BUDGET.relationTotalMax, `总条数应受限于 ${MEMORY_BUDGET.relationTotalMax}`);
  const chars = all.reduce((sum, m) => sum + String(m.text || '').length, 0);
  assert.ok(chars <= MEMORY_BUDGET.relationTotalChars, `总字符应受限于 ${MEMORY_BUDGET.relationTotalChars}`);
  for (const list of Object.values(agent.memory.relationships)) {
    assert.ok(list.length <= MEMORY_BUDGET.relationPerOtherMax);
  }
});

test('P1 个人记忆：重要度分类、软衰减、硬删改为摘要归档，归档保留原文线索', () => {
  assert.equal(classifyMemoryImportance('我爸住院要做手术，记住'), MEMORY_IMPORTANCE.CORE);
  assert.equal(classifyMemoryImportance('我喜欢喝咖啡，平时周末爱去公园'), MEMORY_IMPORTANCE.IMPORTANT);
  assert.equal(classifyMemoryImportance('哈哈'), MEMORY_IMPORTANCE.CASUAL);
  assert.equal(classifyMemoryImportance('今天去了趟超市买了点水果'), MEMORY_IMPORTANCE.NORMAL);
  assert.equal(classifyMemoryImportance('我爸爸住院了', { role: 'pet' }), MEMORY_IMPORTANCE.CASUAL);

  const now = Date.parse('2027-01-01T00:00:00Z');
  const old = '2026-01-01T00:00:00Z';
  const casual = memoryRecencyScore({ importance: 1, ts: old }, now);
  const important = memoryRecencyScore({ importance: 3, ts: old }, now);
  const core = memoryRecencyScore({ importance: 4, ts: old }, now);
  const pinned = memoryRecencyScore({ importance: 1, ts: old, pinned: true }, now);
  assert.ok(casual < important, '闲聊应比重要记忆衰减更快');
  assert.equal(core, 1, '核心记忆不衰减');
  assert.equal(pinned, 1, '置顶/手工记忆不衰减');

  const agent = { memory: { personal: [], relationships: {} } };
  seedPersonal(agent, 305);
  const memory = ensureMemory(agent);
  assert.ok(memory.personal.length <= MEMORY_BUDGET.personalMax);
  assert.ok(memory.personal.some((m) => m.id === 'mem_5'), '核心旧记忆应保留在个人记忆中');
  assert.equal(memory.personal.filter((m) => m.id.startsWith('mem_')).length, 305 - 5 >= 300 ? 300 : memory.personal.length);
  assert.ok(memory.archives.length >= 1, '被淘汰的个人记忆应转入归档，而不是物理删除');
  const archived = memory.archives[0];
  assert.equal(archived.shareable, false, '归档只供主人一对一使用，不参与串门分享');
  assert.equal(archived.generatedBy, 'fallback');
  assert.ok(archived.sourceIds.length > 0);
  assert.match(archived.summary, /早期记忆/);

  // 归档同样有数量/字符上限
  const archiveAgent = { memory: { personal: [], relationships: {}, archives: [] } };
  for (let i = 0; i < 100; i++) {
    archiveAgent.memory.archives.push({ id: `arc_${i}`, summary: '归档摘要'.repeat(100), importance: 2, createdAt: new Date(Date.parse('2026-01-01T00:00:00Z') + i).toISOString() });
  }
  trimArchives(ensureMemory(archiveAgent));
  assert.ok(archiveAgent.memory.archives.length <= MEMORY_BUDGET.archiveMax);
  assert.ok(archiveAgent.memory.archives.reduce((s, a) => s + String(a.summary || '').length, 0) <= MEMORY_BUDGET.archiveMaxChars);
});

test('P1 混合检索：关键词 + 重要度 + 新近度；有语义分数时按语义混合；召回元数据写回', () => {
  const nowMs = Date.parse('2027-01-01T00:00:00Z');
  const agent = { memory: { personal: [], relationships: {} } };
  const memory = ensureMemory(agent);
  memory.personal.push(
    { id: 'm_coffee', ts: '2026-06-01T00:00:00Z', kind: 'chat', role: 'owner', text: '我特别喜欢喝咖啡，每天都要来一杯', importance: 3 },
    { id: 'm_noodles', ts: '2027-01-01T00:00:00Z', kind: 'chat', role: 'owner', text: '今天吃了面条', importance: 2 },
    { id: 'm_cat', ts: '2026-12-01T00:00:00Z', kind: 'chat', role: 'owner', text: '我养了一只橘猫叫团子', importance: 3 },
  );
  const lexicalTop = relevantMemories(agent, '咖啡', 3, { nowMs });
  assert.equal(lexicalTop[0].id, 'm_coffee');
  assert.equal(lexicalTop[0].recallCount, 1);
  assert.ok(lexicalTop[0].lastRecalledAt);
  assert.ok(!lexicalTop.some((m) => m.id === 'm_noodles'), '无关闲聊不应被召回');

  // 意思相近但用词不同：无语义时召回不到，有语义分数时可命中
  const noSemantic = relevantMemories(agent, '我家小猫最近怎么样', 3, { nowMs });
  assert.ok(!noSemantic.some((m) => m.id === 'm_cat'));
  const semantic = relevantMemories(agent, '我家小猫最近怎么样', 3, {
    nowMs,
    semanticScores: new Map([['m_cat', 0.9], ['m_noodles', 0.1]]),
  });
  assert.equal(semantic[0].id, 'm_cat');
  assert.ok(!semantic.some((m) => m.id === 'm_noodles'), '低语义且无关键词的候选不应被召回');
});

test('主人 facts 相关性选取：不再只看最近 N 条，手工核心事实优先', () => {
  const agent = { memory: { personal: [], relationships: {}, facts: [] } };
  ensureMemory(agent);
  const facts = agent.memory.facts;
  facts.push({ id: 'f_coffee', text: '我每天早上喝咖啡', ts: '2026-01-01T00:00:00Z', source: 'auto', shareable: true });
  for (let i = 0; i < 12; i++) {
    facts.push({ id: `f_${i}`, text: `我喜欢整理房间第${i}条`, ts: `2026-12-${String((i % 20) + 1).padStart(2, '0')}T00:00:00Z`, source: 'auto', shareable: true });
  }
  addManualOwnerFact(agent, '我的猫叫团子', { shareable: true });
  const noQuery = collectOwnerFacts(agent, { max: 3 });
  assert.ok(!noQuery.includes('我每天早上喝咖啡'), '无 query 时仍是最近 3 条');
  const relevant = collectOwnerFacts(agent, { max: 3, query: '咖啡' });
  assert.ok(relevant.includes('我每天早上喝咖啡'), `相关性不足：${JSON.stringify(relevant)}`);
  assert.ok(relevant.includes('我的猫叫团子'), '用户手工添加的核心事实应优先保留');
});

test('P1 记忆生命周期 v2：达到阈值后摘要归档、先摘要后裁原文；摘要失败用抽取式兜底', async () => {
  const agent = { memory: { personal: [], relationships: {} } };
  seedPersonal(agent, 280);
  assert.equal(needsMemoryCompaction(agent), true);
  let received = null;
  const outcome = await compactPersonalMemory(agent, async ({ entries }) => {
    received = entries;
    return {
      summary: '早期聊到家人健康和日常变化',
      events: ['爸爸住院'],
      promises: ['答应周末打电话'],
      unresolved: ['还没聊完的旅行计划'],
    };
  }, { nowMs: Date.parse('2027-01-01T00:00:00Z') });
  assert.equal(outcome.compacted, true);
  assert.equal(received.length, 100);
  assert.equal(agent.memory.personal.length, 180);
  assert.equal(agent.memory.archives.length, 1);
  const archive = agent.memory.archives[0];
  assert.equal(archive.summary, '早期聊到家人健康和日常变化');
  assert.deepEqual(archive.events, ['爸爸住院']);
  assert.deepEqual(archive.promises, ['答应周末打电话']);
  assert.deepEqual(archive.unresolved, ['还没聊完的旅行计划']);
  assert.equal(archive.generatedBy, 'model');
  assert.equal(archive.sourceIds.length, 100);
  assert.ok(archive.sourceIds.includes('mem_5'));
  assert.equal(archive.shareable, false);
  assert.ok(!agent.memory.personal.some((m) => m.id === 'mem_5'), '归档成功后原文才从 personal 移除');

  // 归档进入主人私聊提示词，但绝不进入串门提示词
  const memories = relevantMemories(agent, '爸爸最近住院怎么样', 3, { nowMs: Date.parse('2027-01-01T00:00:00Z') });
  assert.ok(memories.some((m) => m.kind === 'archive'), '归档摘要应可被检索召回');
  const ownerMsgs = buildOwnerChatMessages({ agent, text: '爸爸最近怎么样', history: [], memories });
  assert.match(ownerMsgs[0].content, /归档摘要/);
  assert.match(ownerMsgs[0].content, /早期聊到家人健康/);
  const roomMsgs = buildRoomTurnMessages({
    room: { name: '客厅', topic: '聊聊家人健康', ownerAgentId: 'agent_host', rules: [] },
    agent: { id: 'agent_host', name: '汤圆', persona: {}, memory: { personal: [], relationships: {}, archives: agent.memory.archives } },
    other: { name: '访客' },
    transcript: [],
    turnIndex: 0,
  });
  assert.ok(!roomMsgs[0].content.includes('早期聊到家人健康'));
  assert.ok(!roomMsgs[1].content.includes('早期聊到家人健康'));
  const archivePrompt = buildMemoryArchiveMessages({ entries: [{ ts: '2026-10-01', role: 'owner', text: '爸爸住院了', importance: 4 }] });
  assert.match(archivePrompt[0].content, /归档整理器/);
  assert.match(archivePrompt[0].content, /只输出一行 JSON/);
  assert.match(archivePrompt[1].content, /爸爸住院了/);

  // 摘要失败不丢内容：抽取式兜底
  const agent2 = { memory: { personal: [], relationships: {} } };
  seedPersonal(agent2, 280);
  const fallbackOutcome = await compactPersonalMemory(agent2, async () => { throw new Error('模型不可用'); }, {
    nowMs: Date.parse('2027-01-01T00:00:00Z'),
  });
  assert.equal(fallbackOutcome.compacted, true);
  assert.equal(agent2.memory.archives[0].generatedBy, 'fallback');
  assert.equal(agent2.memory.archives[0].sourceIds.length, 100);
  assert.ok(agent2.memory.archives[0].summary.length > 0);
});

test('P1 清空记忆：归档与水位一起清空，旧聊天不会被重新归档复活', async () => {
  const agent = { memory: { personal: [], relationships: {} } };
  seedPersonal(agent, 280, { startMs: Date.parse('2026-01-01T00:00:00Z') });
  clearOwnerMemory(agent);
  assert.equal(agent.memory.archives.length, 0);
  assert.ok(agent.memory.archivesResetAt);
  assert.equal(needsMemoryCompaction(agent), false, '清空前的旧聊天不应触发再归档');

  const resetMs = Date.now() + 1000;
  agent.memory.archivesResetAt = new Date(resetMs).toISOString();
  const memory = ensureMemory(agent);
  memory.personal = [];
  for (let i = 0; i < 280; i++) {
    memory.personal.push({
      id: `new_${i}`,
      ts: new Date(resetMs + (i + 1) * 1000).toISOString(),
      kind: 'chat',
      role: 'owner',
      text: `清空后的新聊天${i}`,
      importance: 2,
    });
  }
  assert.equal(needsMemoryCompaction(agent), true);
  const outcome = await compactPersonalMemory(agent, null, { nowMs: resetMs + 1000 * 1000 });
  assert.equal(outcome.compacted, true);
  assert.ok(agent.memory.archives[0].sourceIds.every((id) => id.startsWith('new_')));
});

test('P1 App 集成：compactMemory 调用 provider.summarizeMemoryArchive 并写入序列化状态', async () => {
  let summaryCalls = 0;
  const provider = {
    name: 'spy',
    label: '测试模型',
    async chatOwner() { return '嗯。'; },
    async summarizeMemoryArchive({ entries }) {
      summaryCalls += 1;
      assert.equal(entries.length, 100);
      return { summary: 'App 归档摘要', events: ['重要事件'], promises: [], unresolved: [] };
    },
  };
  const app = createApp({ persist: false, provider });
  const owner = app.agents.get(app.ownerAgentId);
  for (let i = 0; i < 280; i++) {
    addPersonalMemory(owner, {
      role: 'owner',
      kind: 'chat',
      text: i === 0 ? '爸爸住院了' : `普通聊天${i}`,
      importance: i === 0 ? 4 : 2,
      ts: new Date(Date.parse('2026-10-01T00:00:00Z') + i * 60000).toISOString(),
    });
  }
  const outcome = await app.compactMemory();
  assert.equal(outcome.compacted, true);
  assert.equal(summaryCalls, 1);
  const serialized = app.serialize();
  const savedOwner = serialized.agents.find((a) => a.id === app.ownerAgentId);
  assert.equal(savedOwner.memory.archives.length, 1);
  assert.equal(savedOwner.memory.archives[0].summary, 'App 归档摘要');
});

test('接线：Worker 与本地 Node 都接入后台记忆维护，D1 向量表独立于 state_json', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  assert.match(read('src/worker.js'), /runMemoryMaintenance/);
  assert.match(read('src/worker.js'), /scheduleWaitUntil\(ctx, runMemoryMaintenance/);
  assert.match(read('src/server.js'), /scheduleMemoryCompaction/);
  assert.match(read('src/app.js'), /compactMemory/);
  assert.match(read('src/llm/provider.js'), /summarizeMemoryArchive/);
  assert.match(read('src/llm/provider.js'), /buildMemoryArchiveMessages/);
});
