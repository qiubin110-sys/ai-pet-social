import { newId, clip } from './ids.js';

/**
 * 分层记忆（演示版用 JSON 存储，真实版可换向量库 / Mem0 / Graphiti）：
 *  - 个人记忆：agent.memory.personal[]
 *  - 关系记忆：agent.memory.relationships[otherAgentId][]
 *  - 房间记忆：room.memory[]
 */

export function ensureMemory(agent) {
  if (!agent.memory) agent.memory = { personal: [], relationships: {} };
  if (!Array.isArray(agent.memory.personal)) agent.memory.personal = [];
  if (!agent.memory.relationships) agent.memory.relationships = {};
  return agent.memory;
}

export function addPersonalMemory(agent, entry) {
  const memory = ensureMemory(agent);
  const item = {
    id: newId('mem'),
    ts: new Date().toISOString(),
    kind: entry.kind || 'chat',
    text: clip(entry.text, 400),
    ...(entry.roomId ? { roomId: entry.roomId } : {}),
    ...(entry.role ? { role: entry.role } : {}),
  };
  memory.personal.push(item);
  if (memory.personal.length > 300) memory.personal.splice(0, memory.personal.length - 300);
  return item;
}

export function addRelationshipMemory(agent, otherId, entry) {
  const memory = ensureMemory(agent);
  if (!memory.relationships[otherId]) memory.relationships[otherId] = [];
  const item = {
    id: newId('rel'),
    ts: new Date().toISOString(),
    otherId,
    text: clip(entry.text, 300),
    ...(entry.roomId ? { roomId: entry.roomId } : {}),
  };
  memory.relationships[otherId].push(item);
  return item;
}

export function addRoomMemory(room, entry) {
  if (!Array.isArray(room.memory)) room.memory = [];
  const item = {
    id: newId('rmem'),
    ts: new Date().toISOString(),
    summary: entry.summary,
    participants: entry.participants || [],
  };
  room.memory.push(item);
  if (room.memory.length > 100) room.memory.splice(0, room.memory.length - 100);
  return item;
}

/** 极简相关度：中文二元字 + 英文单词重叠，够 MVP 用。 */
export function textOverlap(a, b) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const tokens = (s) => {
    const out = new Set();
    const n = norm(s);
    for (const word of n.split(/\s+/)) {
      if (!word) continue;
      if (/^[a-z0-9]+$/.test(word)) {
        if (word.length > 1) out.add(word);
      } else {
        for (let i = 0; i < word.length - 1; i++) out.add(word.slice(i, i + 2));
      }
    }
    return out;
  };
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const t of ta) if (tb.has(t)) hit += 1;
  return hit / Math.sqrt(ta.size * tb.size);
}

export function relevantMemories(agent, query, limit = 3) {
  const memory = ensureMemory(agent);
  const scored = memory.personal
    .map((m) => ({ m, score: textOverlap(query, m.text) + (m.role === 'owner' ? 0.05 : 0) }))
    .filter((x) => x.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map((x) => x.m);
}

export function getRelationshipMemories(agent, otherId) {
  return ensureMemory(agent).relationships[otherId] || [];
}
