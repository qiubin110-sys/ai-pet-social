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

/**
 * 判断一句话是不是主人在交代「下次串门时帮忙问/记得做」的嘱托。
 * 这类话要留给串门时带上，不能被「查天气」之类的技能分支提前截胡；
 * 单纯的「帮我查天气」不算嘱托，仍走原来的技能逻辑。
 */
export function isVisitReminder(text) {
  const t = String(text || '').normalize('NFKC').trim();
  if (!t) return false;
  const hasVisit = /(串门|去.{0,6}(房间|做客|别人家)|到.{0,6}(房间|别人家))/.test(t);
  const hasFuture = /(下次|下回|改天|回头|待会儿?|一会儿|之后|以后|再去|明天|过几天|哪天)/.test(t);
  const hasFollowUp = /(记得|帮我|别忘|一定要|顺便|想着)/.test(t);
  const asks = /问|打听/.test(t);
  if (hasVisit && (hasFuture || asks || hasFollowUp)) return true;
  if (hasFuture && hasFollowUp && asks) return true;
  return false;
}

const REMINDER_PRIORITY = /(串门|下次|问|记得|帮我|打听|别忘)/;

/**
 * 收集某个 AI 自己的主人最近聊天嘱托（只读该 agent 自己的 personal 记忆）：
 *  - 只取 role=owner、kind=chat 的消息（不含宠物的回复、房间记忆、别人的消息）；
 *  - 最近若干条里优先保留含「串门/下次/问/记得/帮我」等字样的嘱托，去重；
 *  - 返回按时间从旧到新排序，最多 max 条（默认 8）。
 */
export function collectOwnerReminders(agent, { max = 8, maxPriority = 6, scan = 40 } = {}) {
  const personal = Array.isArray(agent?.memory?.personal) ? agent.memory.personal : [];
  const ownerChats = personal.filter(
    (m) => m && m.role === 'owner' && (m.kind === 'chat' || !m.kind) && typeof m.text === 'string' && m.text.trim(),
  );
  const startIdx = Math.max(0, ownerChats.length - scan);
  const recent = ownerChats
    .slice(startIdx)
    .map((m, i) => ({ m, order: startIdx + i }))
    .reverse(); // 从新到旧

  const seen = new Set();
  const priority = [];
  const rest = [];
  for (const { m, order } of recent) {
    const key = String(m.text).normalize('NFKC').replace(/\s+/g, '').trim();
    if (!key || seen.has(key)) continue;
    const important = isVisitReminder(m.text) || REMINDER_PRIORITY.test(m.text);
    if (important && priority.length < maxPriority) {
      seen.add(key);
      priority.push({ text: String(m.text).trim(), order });
    } else if (rest.length < max) {
      seen.add(key);
      rest.push({ text: String(m.text).trim(), order });
    }
    if (priority.length >= maxPriority && rest.length >= max) break;
  }
  const chosen = [...priority, ...rest.slice(0, Math.max(0, max - priority.length))];
  chosen.sort((a, b) => a.order - b.order);
  return chosen.map(({ text }) => ({ text, reminder: isVisitReminder(text) }));
}
