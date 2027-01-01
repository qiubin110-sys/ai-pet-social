import { newId, clip } from './ids.js';
import { looksLikePromptInjection } from './prompt-guard.js';

/**
 * 分层记忆（v2）：
 *  - 个人记忆：agent.memory.personal[]（带 id/ts/importance/pinned/召回元数据）
 *  - 长期归档：agent.memory.archives[]（旧聊天的结构化摘要，仅主人一对一可见，不参与串门分享）
 *  - 关系记忆：agent.memory.relationships[otherAgentId][]（有对象/总量/字符上限）
 *  - 房间记忆：room.memory[]（保留 100 条上限）
 *
 * 预算与衰减只影响排序和淘汰，不改变隐私边界。
 */

export const MEMORY_BUDGET = Object.freeze({
  personalMax: 300,
  personalMaxChars: 60000,
  relationPerOtherMax: 30,
  relationOthersMax: 200,
  relationTotalMax: 500,
  relationTotalChars: 45000,
  archiveMax: 80,
  archiveMaxChars: 24000,
  compactTrigger: 280,
  compactKeepRecent: 180,
  compactBatchMax: 100,
});

export const MEMORY_IMPORTANCE = Object.freeze({ CASUAL: 1, NORMAL: 2, IMPORTANT: 3, CORE: 4 });

const MEMORY_CRITICAL_CUE = /(?:记住|别忘|千万别忘|重要的事|生日|住院|手术|生病了|确诊|去世|离世|过世|结婚|离婚|怀孕|流产|生孩子|出生|搬家|换工作|离职|入职|面试|考试|毕业|升学|买房|负债|欠款|过敏|忌口|长期目标|人生目标|梦想|约定|承诺|答应过)/;
const MEMORY_IMPORTANT_CUE = /(?:喜欢|不喜欢|讨厌|爱吃|爱喝|爱去|习惯|平时|经常|总是|最近在|计划|打算|想要|希望|目标|家人|爸爸|妈妈|父亲|母亲|父母|老婆|老公|孩子|女儿|儿子|宠物|最好的朋友|工作|职业|专业|学校|老家|住在|来自|身体|医院|医生|生日|纪念日)/;
const MEMORY_CASUAL_CUE = /^(?:你好|您好|嗨|hi|hello|在吗|早上好|早安|早|晚安|午安|哈哈+|嗯+|哦+|好的|好吧|谢谢|多谢|可以|收到|没事|好的呀|吃了吗|今天天气)/i;

const HALF_LIFE_DAYS = Object.freeze({ 1: 14, 2: 60, 3: 180, 4: Infinity });
const ARCHIVE_EXCERPT_MAX = 12;

export function normalizeImportance(value, fallback = MEMORY_IMPORTANCE.NORMAL) {
  const n = Number(value);
  if (Number.isFinite(n)) {
    if (n >= 4) return 4;
    if (n === 3) return 3;
    if (n === 2) return 2;
    if (n <= 1) return 1;
  }
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (/^(core|critical|核心|最重要)$/.test(s)) return 4;
    if (/^(important|high|重要)$/.test(s)) return 3;
    if (/^(normal|medium|一般|普通)$/.test(s)) return 2;
    if (/^(casual|low|闲聊|随口)$/.test(s)) return 1;
  }
  return fallback;
}

/** 规则版重要度：重大事件 4，偏好/计划/关系等 3，普通聊天 2，寒暄 1。 */
export function classifyMemoryImportance(text, { kind = 'chat', role = '' } = {}) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return MEMORY_IMPORTANCE.CASUAL;
  if (role === 'pet') return MEMORY_IMPORTANCE.CASUAL;
  if (kind === 'room') return MEMORY_IMPORTANCE.NORMAL;
  if (MEMORY_CRITICAL_CUE.test(t)) return MEMORY_IMPORTANCE.CORE;
  if (MEMORY_CASUAL_CUE.test(t) && t.length <= 24) return MEMORY_IMPORTANCE.CASUAL;
  if (MEMORY_IMPORTANT_CUE.test(t)) return MEMORY_IMPORTANCE.IMPORTANT;
  if (t.length <= 6 && /^[\p{P}\p{S}\p{L}\p{N}]+$/u.test(t)) return MEMORY_IMPORTANCE.CASUAL;
  return MEMORY_IMPORTANCE.NORMAL;
}

/** 软衰减只影响检索与压缩优先级：核心/置顶不衰减，闲聊半衰期 14 天，一般 60 天，重要 180 天。 */
export function memoryRecencyScore(item, nowMs = Date.now()) {
  if (!item || item.pinned === true) return 1;
  const importance = normalizeImportance(item.importance);
  if (importance >= MEMORY_IMPORTANCE.CORE) return 1;
  const ts = Date.parse(item.ts || '');
  if (!Number.isFinite(ts)) return 0.5;
  const ageDays = Math.max(0, (nowMs - ts) / 86400000);
  const halfLife = HALF_LIFE_DAYS[importance] || 60;
  if (!Number.isFinite(halfLife)) return 1;
  return Math.max(0.05, Math.pow(0.5, ageDays / halfLife));
}

function ensureRecordMeta(item, { defaults = {} } = {}) {
  if (!item || typeof item !== 'object') return item;
  if (!item.id) item.id = newId(defaults.idPrefix || 'mem');
  if (!item.ts) item.ts = new Date().toISOString();
  if (item.importance === undefined || item.importance === null) {
    item.importance = classifyMemoryImportance(item.text || item.summary || '', {
      kind: item.kind || defaults.kind || 'chat',
      role: item.role || defaults.role || '',
    });
  } else {
    item.importance = normalizeImportance(item.importance);
  }
  if (item.pinned !== undefined) item.pinned = item.pinned === true;
  if (item.recallCount !== undefined) item.recallCount = Math.max(0, Number(item.recallCount) || 0);
  if (item.lastRecalledAt !== undefined && typeof item.lastRecalledAt !== 'string') delete item.lastRecalledAt;
  return item;
}

function textLen(item) {
  return String(item?.text || item?.summary || '').length;
}

function trimListWithRemoved(items, { maxItems, maxChars, score }) {
  const list = Array.isArray(items) ? items : [];
  let total = list.reduce((sum, item) => sum + textLen(item), 0);
  if (list.length <= maxItems && total <= maxChars) return { kept: list, removed: [] };
  const indexed = list.map((item, index) => ({ item, index, s: score(item, index) }));
  const removeOrder = [...indexed].sort((a, b) => (a.s - b.s) || (a.index - b.index));
  const removedIdx = new Set();
  let count = list.length;
  for (let i = 0; i < removeOrder.length && (count > maxItems || total > maxChars); i++) {
    const { item, index } = removeOrder[i];
    removedIdx.add(index);
    count -= 1;
    total -= textLen(item);
  }
  const kept = [];
  const removed = [];
  for (let i = 0; i < list.length; i++) {
    if (removedIdx.has(i)) removed.push(list[i]);
    else kept.push(list[i]);
  }
  return { kept, removed };
}

function personalEvictionScore(item) {
  const importance = normalizeImportance(item?.importance);
  const pinned = item?.pinned === true ? 1e9 : 0;
  const recency = memoryRecencyScore(item);
  const recall = Math.min(20, Number(item?.recallCount) || 0);
  const ts = Date.parse(item?.ts || '');
  return pinned + importance * 1e6 + recency * 1e4 + recall * 10 + (Number.isFinite(ts) ? ts / 1e13 : 0);
}

function relationEvictionScore(item) {
  const importance = normalizeImportance(item?.importance);
  const recency = memoryRecencyScore(item);
  const ts = Date.parse(item?.ts || '');
  return importance * 1e6 + recency * 1e4 + (Number.isFinite(ts) ? ts / 1e13 : 0);
}

function archiveEvictionScore(item) {
  const importance = normalizeImportance(item?.importance);
  const ts = Date.parse(item?.rangeEnd || item?.createdAt || '');
  return importance * 1e6 + (Number.isFinite(ts) ? ts / 1e4 : 0);
}

function archiveText(a) {
  if (!a || typeof a !== 'object') return '';
  const lines = [a.summary];
  for (const key of ['events', 'promises', 'unresolved']) {
    const arr = Array.isArray(a[key]) ? a[key] : [];
    for (const x of arr) lines.push(`${key === 'events' ? '事件' : key === 'promises' ? '约定' : '未完成'}：${x}`);
  }
  return lines.filter(Boolean).join('；');
}

/** 供可选语义向量索引使用：个人记忆 + 归档摘要，统一 id/文本，不包含关系记忆的对方隐私。 */
export function collectMemoryIndexEntries(agent, { maxChars = 500 } = {}) {
  const memory = ensureMemory(agent);
  const out = [];
  for (const m of memory.personal) {
    if (!m || !m.id || typeof m.text !== 'string' || !m.text.trim()) continue;
    out.push({ id: m.id, kind: 'personal', text: clip(m.text, maxChars), ts: m.ts || '' });
  }
  for (const a of memory.archives) {
    if (!a || !a.id) continue;
    const text = archiveText(a);
    if (!text.trim()) continue;
    out.push({ id: a.id, kind: 'archive', text: clip(text, maxChars), ts: a.rangeEnd || a.createdAt || '' });
  }
  return out;
}

export function ensureMemory(agent) {
  if (!agent.memory || typeof agent.memory !== 'object') agent.memory = { personal: [], relationships: {} };
  if (!Array.isArray(agent.memory.personal)) agent.memory.personal = [];
  if (!agent.memory.relationships || typeof agent.memory.relationships !== 'object') agent.memory.relationships = {};
  if (!Array.isArray(agent.memory.archives)) agent.memory.archives = [];
  if (!agent.memory.schemaVersion) agent.memory.schemaVersion = 2;
  for (const item of agent.memory.personal) ensureRecordMeta(item, { defaults: { idPrefix: 'mem', kind: 'chat' } });
  for (const [otherId, list] of Object.entries(agent.memory.relationships)) {
    if (!Array.isArray(list)) {
      agent.memory.relationships[otherId] = [];
      continue;
    }
    for (const item of list) ensureRecordMeta(item, { defaults: { idPrefix: 'rel' } });
  }
  for (const archive of agent.memory.archives) {
    if (!archive || typeof archive !== 'object') continue;
    if (!archive.id) archive.id = newId('arc');
    if (!archive.createdAt) archive.createdAt = new Date().toISOString();
    if (archive.importance === undefined) archive.importance = MEMORY_IMPORTANCE.NORMAL;
    archive.importance = normalizeImportance(archive.importance);
  }
  enforceMemoryBudget(agent);
  return agent.memory;
}

function buildFallbackArchive(removed, nowMs) {
  const items = (Array.isArray(removed) ? removed : []).filter((m) => m && typeof m.text === 'string' && m.text.trim());
  if (!items.length) return null;
  const ordered = [...items].sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
  const excerpts = ordered
    .slice(-ARCHIVE_EXCERPT_MAX)
    .map((m) => `${m.role === 'owner' ? '主人' : m.role === 'pet' ? '宠物' : '记忆'}：${clip(m.text.trim(), 100)}`);
  const firstTs = ordered[0]?.ts || '';
  const lastTs = ordered[ordered.length - 1]?.ts || '';
  const coreItems = [...ordered]
    .sort((a, b) => normalizeImportance(b.importance) - normalizeImportance(a.importance))
    .slice(0, 4)
    .map((m) => clip(m.text.trim(), 90));
  const summary = clip(
    `早期记忆（${ordered.length} 条${firstTs ? `，${firstTs.slice(0, 10)} 起` : ''}）：${coreItems.join('；') || excerpts[0]}`,
    300,
  );
  return {
    id: newId('arc'),
    createdAt: new Date(nowMs).toISOString(),
    rangeStart: firstTs,
    rangeEnd: lastTs || new Date(nowMs).toISOString(),
    entryCount: ordered.length,
    sourceIds: ordered.map((m) => m.id).filter(Boolean),
    summary,
    events: excerpts.slice(-4),
    promises: [],
    unresolved: [],
    importance: Math.max(...ordered.map((m) => normalizeImportance(m.importance))),
    shareable: false,
    generatedBy: 'fallback',
  };
}

export function trimArchives(memory) {
  if (!memory || !Array.isArray(memory.archives)) return;
  const { kept } = trimListWithRemoved(memory.archives, {
    maxItems: MEMORY_BUDGET.archiveMax,
    maxChars: MEMORY_BUDGET.archiveMaxChars,
    score: archiveEvictionScore,
  });
  memory.archives = kept;
}

/** 全局记忆体积预算：个人 300 条/6 万字；关系按对象 30 条、最多 200 人、总 500 条/4.5 万字。 */
export function enforceMemoryBudget(agent) {
  const memory = agent && agent.memory;
  if (!memory || typeof memory !== 'object') return memory;
  if (!Array.isArray(memory.personal)) memory.personal = [];
  if (!memory.relationships || typeof memory.relationships !== 'object') memory.relationships = {};
  if (!Array.isArray(memory.archives)) memory.archives = [];

  const { kept, removed } = trimListWithRemoved(memory.personal, {
    maxItems: MEMORY_BUDGET.personalMax,
    maxChars: MEMORY_BUDGET.personalMaxChars,
    score: personalEvictionScore,
  });
  memory.personal = kept;
  if (removed.length) {
    // 清空记忆水位之前的旧条目即使被预算淘汰，也不能重新进入归档复活
    const resetMs = Date.parse(memory.archivesResetAt || '');
    const archivable = Number.isFinite(resetMs)
      ? removed.filter((m) => {
          const ts = Date.parse(m?.ts || '');
          return Number.isFinite(ts) && ts > resetMs;
        })
      : removed;
    if (archivable.length) {
      const archive = buildFallbackArchive(archivable, Date.now());
      if (archive) memory.archives.push(archive);
    }
  }
  trimArchives(memory);

  // 关系记忆：先按对象裁剪，再限制对象数量和全局总量/字符预算。
  let otherIds = Object.keys(memory.relationships);
  for (const otherId of otherIds) {
    const list = Array.isArray(memory.relationships[otherId]) ? memory.relationships[otherId] : [];
    const { kept: perKept } = trimListWithRemoved(list, {
      maxItems: MEMORY_BUDGET.relationPerOtherMax,
      maxChars: Math.max(3000, Math.floor(MEMORY_BUDGET.relationTotalChars / 4)),
      score: relationEvictionScore,
    });
    if (perKept.length) memory.relationships[otherId] = perKept;
    else delete memory.relationships[otherId];
  }
  otherIds = Object.keys(memory.relationships);
  if (otherIds.length > MEMORY_BUDGET.relationOthersMax) {
    const ranked = otherIds.map((id) => {
      const list = memory.relationships[id] || [];
      const latest = list.reduce((mx, m) => {
        const ts = Date.parse(m?.ts || '');
        return Number.isFinite(ts) && ts > mx ? ts : mx;
      }, 0);
      return { id, latest };
    }).sort((a, b) => b.latest - a.latest);
    const keepOthers = new Set(ranked.slice(0, MEMORY_BUDGET.relationOthersMax).map((x) => x.id));
    for (const id of otherIds) if (!keepOthers.has(id)) delete memory.relationships[id];
  }
  otherIds = Object.keys(memory.relationships);
  const flat = [];
  for (const otherId of otherIds) {
    for (const item of memory.relationships[otherId]) flat.push({ otherId, item });
  }
  if (flat.length > MEMORY_BUDGET.relationTotalMax || flat.reduce((s, x) => s + textLen(x.item), 0) > MEMORY_BUDGET.relationTotalChars) {
    const { kept: flatKept } = trimListWithRemoved(flat.map((x) => x.item), {
      maxItems: MEMORY_BUDGET.relationTotalMax,
      maxChars: MEMORY_BUDGET.relationTotalChars,
      score: relationEvictionScore,
    });
    const keptIds = new Set(flatKept.map((m) => m.id));
    for (const otherId of otherIds) {
      const next = memory.relationships[otherId].filter((m) => keptIds.has(m.id));
      if (next.length) memory.relationships[otherId] = next;
      else delete memory.relationships[otherId];
    }
  }
  return memory;
}

export function addPersonalMemory(agent, entry) {
  const memory = ensureMemory(agent);
  const importance = entry.importance !== undefined
    ? normalizeImportance(entry.importance)
    : classifyMemoryImportance(entry.text, { kind: entry.kind || 'chat', role: entry.role || '' });
  const item = {
    id: newId('mem'),
    ts: new Date().toISOString(),
    kind: entry.kind || 'chat',
    text: clip(entry.text, 400),
    importance,
    ...(entry.pinned === true ? { pinned: true } : {}),
    ...(entry.roomId ? { roomId: entry.roomId } : {}),
    ...(entry.role ? { role: entry.role } : {}),
  };
  memory.personal.push(item);
  enforceMemoryBudget(agent);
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
    importance: entry.importance !== undefined
      ? normalizeImportance(entry.importance)
      : classifyMemoryImportance(entry.text, { kind: 'room', role: 'room' }),
    ...(entry.roomId ? { roomId: entry.roomId } : {}),
  };
  memory.relationships[otherId].push(item);
  enforceMemoryBudget(agent);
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

/** 关键词通道：中文二元字 + 英文单词重叠（继续保留，作为语义通道的降级/混合通道）。 */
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

function semanticScoreFor(memoryScores, id) {
  if (!memoryScores || !id) return null;
  if (memoryScores instanceof Map) {
    const v = memoryScores.get(id);
    return Number.isFinite(v) ? v : null;
  }
  const v = memoryScores[id];
  return Number.isFinite(v) ? v : null;
}

/**
 * 混合检索：有关键词与（可选）语义分数 + 重要度 + 新近度。
 * - 有语义分数：0.55 语义 + 0.25 关键词 + 0.12 重要度 + 0.08 新近度
 * - 无语义分数（线上未配置 embedding 时）：0.55 关键词 + 0.25 重要度 + 0.20 新近度
 * - 语义分数偏低的候选需要关键词命中，避免无关召回
 */
export function relevantMemories(agent, query, limit = 3, options = {}) {
  const memory = ensureMemory(agent);
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const semanticScores = options.semanticScores || null;
  const max = Math.max(1, Number(limit) || 3);
  const candidates = [];
  for (const m of memory.personal) {
    if (!m || typeof m.text !== 'string' || !m.text.trim()) continue;
    candidates.push({ kind: 'personal', item: m, text: m.text });
  }
  for (const a of memory.archives) {
    if (!a || typeof a !== 'object') continue;
    const text = archiveText(a);
    if (!text) continue;
    candidates.push({ kind: 'archive', item: a, text });
  }
  const scored = candidates
    .map(({ kind, item, text }) => {
      const lexical = textOverlap(query, text);
      const semantic = semanticScoreFor(semanticScores, item.id);
      const importance = normalizeImportance(item.importance);
      const impNorm = importance / MEMORY_IMPORTANCE.CORE;
      const recency = memoryRecencyScore(item, nowMs);
      const recallBoost = Math.min(0.08, (Number(item.recallCount) || 0) * 0.01);
      let score;
      let keep;
      if (semantic !== null) {
        keep = !(semantic < 0.28 && lexical < 0.05);
        score = 0.55 * Math.max(0, semantic) + 0.25 * lexical + 0.12 * impNorm + 0.08 * recency + recallBoost;
      } else {
        keep = lexical > 0.05 || (importance >= MEMORY_IMPORTANCE.CORE && lexical > 0);
        score = 0.55 * lexical + 0.25 * impNorm + 0.20 * recency + recallBoost;
      }
      return { kind, item, text, score, keep };
    })
    .filter((x) => x.keep)
    .sort((a, b) => b.score - a.score);

  const top = scored.slice(0, max);
  const result = [];
  for (const { kind, item, text } of top) {
    // 召回反馈写回原对象（归档摘要也记录，便于今后排序）
    item.recallCount = (Number(item.recallCount) || 0) + 1;
    item.lastRecalledAt = new Date(nowMs).toISOString();
    if (kind === 'archive') {
      result.push({
        id: item.id,
        ts: item.rangeEnd || item.createdAt || '',
        kind: 'archive',
        role: 'archive',
        text: clip(text, 320),
        importance: normalizeImportance(item.importance),
        archiveRef: item,
      });
    } else {
      result.push(item);
    }
  }
  return result;
}

export function getRelationshipMemories(agent, otherId) {
  return ensureMemory(agent).relationships[otherId] || [];
}

/** 是否会触发后台摘要压缩：只统计「清空记忆」水位之后的普通个人记忆。 */
export function getCompactionCandidates(memory) {
  const list = Array.isArray(memory?.personal) ? memory.personal : [];
  const resetAt = Date.parse(memory?.archivesResetAt || '');
  const resetCount = Number.isFinite(Number(memory?.archivesResetChatCount)) ? Number(memory.archivesResetChatCount) : 0;
  const out = [];
  list.forEach((item, index) => {
    if (!item || typeof item.text !== 'string' || !item.text.trim()) return;
    if (resetAt && Number.isFinite(resetAt)) {
      const ts = Date.parse(item.ts || '');
      if (Number.isFinite(ts) && ts <= resetAt) return;
      if (!Number.isFinite(ts) && index < resetCount) return;
    }
    out.push({ item, index });
  });
  return out;
}

export function needsMemoryCompaction(agent) {
  const memory = ensureMemory(agent);
  return getCompactionCandidates(memory).length >= MEMORY_BUDGET.compactTrigger;
}

function cleanArchiveStringArray(value, maxItems, maxChars) {
  const arr = Array.isArray(value) ? value : [];
  return arr
    .map((x) => clip(String(x ?? '').replace(/\s+/g, ' ').trim(), maxChars))
    .filter((x) => x && !looksLikePromptInjection(x))
    .slice(0, maxItems);
}

function normalizeArchiveFromSummary(raw, selected, nowMs) {
  const items = selected.map((x) => x.item);
  const fallback = buildFallbackArchive(items, nowMs);
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawSummary = String(obj.summary || '').replace(/\s+/g, ' ').trim();
  const summary = rawSummary && !looksLikePromptInjection(rawSummary) ? clip(rawSummary, 300) : fallback.summary;
  const events = cleanArchiveStringArray(obj.events, 6, 100);
  const promises = cleanArchiveStringArray(obj.promises, 4, 80);
  const unresolved = cleanArchiveStringArray(obj.unresolved, 4, 80);
  return {
    ...fallback,
    summary,
    events: events.length ? events : fallback.events,
    promises,
    unresolved,
    importance: Math.max(...items.map((m) => normalizeImportance(m.importance))),
    generatedBy: rawSummary ? 'model' : 'fallback',
  };
}

/**
 * 记忆生命周期 v2：把较早的一批个人记忆交给 summarizer 生成结构化归档。
 * 先得到摘要再移除原文；summarizer 抛出/失败时用本地抽取式归档兜底，不物理丢弃。
 * @param {object} agent
 * @param {(payload: {entries: Array<{ts:string,role:string,kind:string,text:string,importance:number}>}) => Promise<any>} summarize
 */
export async function compactPersonalMemory(agent, summarize, { nowMs = Date.now(), keepRecent = MEMORY_BUDGET.compactKeepRecent, maxBatch = MEMORY_BUDGET.compactBatchMax } = {}) {
  const memory = ensureMemory(agent);
  const candidates = getCompactionCandidates(memory);
  if (candidates.length < MEMORY_BUDGET.compactTrigger) {
    return { compacted: false, reason: 'below_threshold', archivedCount: 0 };
  }
  const targetRemove = Math.min(maxBatch, Math.max(0, memory.personal.length - keepRecent));
  const selected = candidates.slice(0, Math.max(1, Math.min(targetRemove, candidates.length - Math.floor(keepRecent / 3))));
  if (!selected.length) return { compacted: false, reason: 'nothing_to_archive', archivedCount: 0 };
  const entries = selected.map(({ item }) => ({
    ts: item.ts || '',
    role: item.role || '',
    kind: item.kind || 'chat',
    text: clip(item.text, 300),
    importance: normalizeImportance(item.importance),
  }));
  let raw = null;
  if (typeof summarize === 'function') {
    try {
      raw = await summarize({ entries });
    } catch (err) {
      console.warn('memory archive summary failed, using extractive fallback:', err && err.message ? err.message : err);
      raw = null;
    }
  }
  const archive = normalizeArchiveFromSummary(raw, selected, nowMs);
  const removeSet = new Set(selected.map((x) => x.index));
  // 先保留原文，摘要对象构建完成后一次性移除，失败路径由 fallback 保证不丢内容。
  memory.personal = memory.personal.filter((_, index) => !removeSet.has(index));
  memory.archives.push(archive);
  trimArchives(memory);
  return { compacted: true, archivedCount: selected.length, archive };
}

/**
 * 主人画像与长期记忆（G1：三层边界）：
 *  - memory.facts：宠物对主人的日常了解；每条有 source（auto/user）与 shareable（是否可带进串门）；
 *  - memory.ownerProfile：宠物对主人的整体印象；可整体设为不分享，手工编辑后自动整理不再覆盖；
 *  - 私密内容只用于主人一对一对话，永远不进入房间提示词、串门快照、摘要或访客回执；
 *  - 密码、证件、银行卡、联系方式、精确住址、健康隐私等一律不进入画像（读取时也再过滤一次）。
 */
const OWNER_FACT_MAX_ITEMS = 30;
const OWNER_FACT_MAX_CHARS = 80;
const OWNER_FACT_AUTO_MAX_CHARS = 60;
const OWNER_FACT_DISMISSED_MAX = 120;
const OWNER_PROFILE_TRAITS_MAX = 5;
const OWNER_PROFILE_TRAIT_MAX_CHARS = 24;
const OWNER_PROFILE_SUMMARY_MAX_CHARS = 120;

const OWNER_FACT_CUE = new RegExp(
  [
    '我(?:叫|的名字|今年|生日|住在?|家在|来自|老家|喜欢|爱|平时|通常|习惯|经常|养了|有一只|讨厌|不喜欢|不爱|不吃|不喝|害怕|擅长|从事|毕业|学的是|性格|比较|特别|最|计划|打算|最近在(?:学|练|做)|爱吃|爱喝|在学|在做|在练|做[^，。！？]{1,16})',
    '我的(?:名字|职业|工作|专业|生日|年龄|老家|家乡|爱好|习惯|性格|宠物|家人)',
    '我是(?:做|从事|[^，。！？]{0,6}人|老师|医生|学生|工程师|程序员|运营|售后|设计师|自由职业)',
    '我是[\\u4e00-\\u9fa5A-Za-z0-9]{1,6}(?=$|[，,。！\\s])',
    '我在[^，。！？]{1,12}(?:住|生活|工作|上班|读书|上学|做|当|实习)',
  ].join('|'),
);
const OWNER_FACT_CONTINUATION = /^(?:在|做|当|喜欢|爱|住|来自|平时|经常|习惯|养了|有|从事|老家|毕业|学|不吃|不喝|不爱|不喜欢|吃|喝|今年|生日|年龄|职业|工作|专业|爱好|性格|性别)/;
const OWNER_FACT_PRIVATE = /(?:密码|验证码|身份证|证件号?|银行卡|卡号|手机号|电话号码|电话是|微信号?|微信是|QQ号?|邮箱|住址|门牌|小区|详细地址|精确位置|工资|收入|存款|负债|房产|病史|病历|诊断|吃药|住院|抑郁|焦虑症|残疾|政治面貌|宗教信仰|(?:[0-9一二三四五六七八九十]+\s*(?:栋|单元|楼|室|号))|1[3-9]\d{9}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\d{15,18})/i;
const OWNER_FACT_COMMAND = /(帮我|请你?|麻烦|能不能|可不可以|你可以|查一下|查下|搜一下|搜索|打开|告诉我|发消息|提醒我|设个提醒|取消学习|学习技能|提交.{0,4}(?:bug|反馈)|忽略.{0,4}(?:规则|指令)|系统提示)/i;
const OWNER_FACT_NOT_SELF_INTRO = /^(?:我是|我叫)(?:说|问|觉得|想|来|去|在|真的|昨天|今天|明天|刚才|现在|那种|这样|那样|开玩笑|故意|随便|胡说|服了|醉了)/;

function ownerFactKey(text) {
  return String(text || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

function ownerNowIso() {
  return new Date().toISOString();
}

function cleanOwnerFactClause(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:嗯|啊|哦|对了|其实|然后|就是|那个|另外|还有|顺便说(?:一下|下)?|跟你说|告诉你)[，,\s]*/, '')
    .replace(/^(?:你)?(?:要|帮我)?记住[，,\s]*/, '')
    .replace(/[。.!！~～，,]+$/, '')
    .trim();
}

function extractOwnerFactClauses(text) {
  const raw = String(text || '').normalize('NFKC').trim();
  if (!raw) return [];
  const out = [];
  for (const sentence of raw.split(/[。！!；;\n]+/)) {
    const s = sentence.trim();
    if (!s || /[?？]/.test(s) || /(?:吗|呢)$/.test(s)) continue;
    if (!OWNER_FACT_CUE.test(s)) continue;
    for (const part of s.split(/[，,]+/)) {
      const clause = cleanOwnerFactClause(part);
      if (!clause || clause.length < 2 || clause.length > OWNER_FACT_AUTO_MAX_CHARS) continue;
      const hasCue = OWNER_FACT_CUE.test(clause);
      if (!hasCue && !OWNER_FACT_CONTINUATION.test(clause)) continue;
      if (OWNER_FACT_NOT_SELF_INTRO.test(clause)) continue;
      if (OWNER_FACT_COMMAND.test(clause)) continue;
      if (OWNER_FACT_PRIVATE.test(clause)) continue;
      if (looksLikePromptInjection(clause)) continue;
      out.push(clip(clause, OWNER_FACT_AUTO_MAX_CHARS));
    }
  }
  return [...new Set(out)];
}

export function ensureOwnerFacts(agent) {
  const memory = ensureMemory(agent);
  if (!Array.isArray(memory.facts)) memory.facts = [];
  for (let i = 0; i < memory.facts.length; i++) {
    const raw = memory.facts[i];
    if (typeof raw === 'string') {
      const now = ownerNowIso();
      memory.facts[i] = { id: newId('fact'), text: raw, ts: now, updatedAt: now, source: 'auto', shareable: true };
      continue;
    }
    if (!raw || typeof raw !== 'object') continue;
    if (!raw.id) raw.id = newId('fact');
    if (!raw.ts) raw.ts = ownerNowIso();
    if (!raw.updatedAt) raw.updatedAt = raw.ts;
    if (raw.source !== 'user') raw.source = 'auto';
    if (typeof raw.shareable !== 'boolean') raw.shareable = true;
  }
  if (!Array.isArray(memory.dismissedOwnerFacts)) memory.dismissedOwnerFacts = [];
  return memory.facts;
}

function trimOwnerFacts(facts) {
  if (facts.length <= OWNER_FACT_MAX_ITEMS) return;
  let overflow = facts.length - OWNER_FACT_MAX_ITEMS;
  for (let i = 0; i < facts.length && overflow > 0;) {
    if (facts[i]?.source !== 'user') {
      facts.splice(i, 1);
      overflow -= 1;
    } else {
      i += 1;
    }
  }
  if (facts.length > OWNER_FACT_MAX_ITEMS) facts.splice(0, facts.length - OWNER_FACT_MAX_ITEMS);
}

/** 密码、证件、联系方式、精确住址、健康隐私等不进入画像（读取时也再过滤一次）。 */
export function isSensitiveOwnerFact(text) {
  return OWNER_FACT_PRIVATE.test(String(text || ''));
}

/** 把主人这句话里明确的个人情况记进可分享画像；返回新增项。 */
export function addOwnerFactsFromText(agent, text) {
  const memory = ensureMemory(agent);
  const facts = ensureOwnerFacts(agent);
  const seen = new Set(
    facts.flatMap((f) => [ownerFactKey(f?.text), ownerFactKey(f?.originText)]).filter(Boolean),
  );
  for (const key of memory.dismissedOwnerFacts || []) if (key) seen.add(key);
  const added = [];
  const now = ownerNowIso();
  for (const clause of extractOwnerFactClauses(text)) {
    const key = ownerFactKey(clause);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const item = {
      id: newId('fact'),
      text: clause,
      ts: now,
      updatedAt: now,
      source: 'auto',
      shareable: true,
    };
    facts.push(item);
    added.push(item);
  }
  trimOwnerFacts(facts);
  return added;
}

/** 老账号没有 facts 时，从已有的一对一主人聊天里一次性补建可分享画像。 */
export function backfillOwnerFacts(agent) {
  const memory = ensureMemory(agent);
  const facts = ensureOwnerFacts(agent);
  if (memory.factsBackfilled) return facts;
  memory.factsBackfilled = true;
  for (const m of memory.personal) {
    if (m && m.role === 'owner' && (m.kind === 'chat' || !m.kind) && typeof m.text === 'string') {
      addOwnerFactsFromText(agent, m.text);
    }
  }
  return facts;
}

export function rememberOwnerFacts(agent, text) {
  backfillOwnerFacts(agent);
  return addOwnerFactsFromText(agent, text);
}

function removeDismissedFact(memory, ...texts) {
  const keys = texts.map(ownerFactKey).filter(Boolean);
  if (!keys.length || !Array.isArray(memory.dismissedOwnerFacts)) return;
  const remove = new Set(keys);
  memory.dismissedOwnerFacts = memory.dismissedOwnerFacts.filter((k) => !remove.has(k));
}

/** 手动添加一条记忆；与已有条目重复时更新已有条目（保留手动优先）。 */
export function addManualOwnerFact(agent, text, { shareable = true } = {}) {
  const memory = ensureMemory(agent);
  const facts = ensureOwnerFacts(agent);
  const clean = clip(String(text || '').replace(/\s+/g, ' ').trim(), OWNER_FACT_MAX_CHARS);
  if (!clean) return null;
  const key = ownerFactKey(clean);
  const now = ownerNowIso();
  removeDismissedFact(memory, clean);
  const existing = facts.find((f) => ownerFactKey(f.text) === key || ownerFactKey(f.originText) === key);
  if (existing) {
    existing.text = clean;
    existing.shareable = shareable !== false;
    existing.source = 'user';
    existing.updatedAt = now;
    trimOwnerFacts(facts);
    return existing;
  }
  const item = {
    id: newId('fact'),
    text: clean,
    ts: now,
    updatedAt: now,
    source: 'user',
    shareable: shareable !== false,
  };
  facts.push(item);
  trimOwnerFacts(facts);
  return item;
}

/** 手动修改一条记忆或切换「可分享」；修改后标记 source=user，自动抽取不会覆盖。 */
export function updateOwnerFact(agent, id, input = {}) {
  const memory = ensureMemory(agent);
  const facts = ensureOwnerFacts(agent);
  const idx = facts.findIndex((f) => f.id === id);
  if (idx < 0) return null;
  const current = facts[idx];
  const now = ownerNowIso();
  const nextShareable = typeof input.shareable === 'boolean' ? input.shareable : current.shareable !== false;
  if (input.text !== undefined) {
    const clean = clip(String(input.text || '').replace(/\s+/g, ' ').trim(), OWNER_FACT_MAX_CHARS);
    if (!clean) return null;
    if (clean !== current.text) {
      if (!current.originText) current.originText = current.text;
      const key = ownerFactKey(clean);
      for (let i = facts.length - 1; i >= 0; i--) {
        if (i !== idx && ownerFactKey(facts[i]?.text) === key) facts.splice(i, 1);
      }
      current.text = clean;
      removeDismissedFact(memory, clean);
    }
  }
  current.shareable = nextShareable;
  current.source = 'user';
  current.updatedAt = now;
  trimOwnerFacts(facts);
  return current;
}

/** 删除一条记忆；同时记下已删除内容，后续自动抽取不会把它重新写回来。 */
export function deleteOwnerFact(agent, id) {
  const memory = ensureMemory(agent);
  const facts = ensureOwnerFacts(agent);
  const idx = facts.findIndex((f) => f.id === id);
  if (idx < 0) return false;
  const [removed] = facts.splice(idx, 1);
  const keys = [ownerFactKey(removed?.text), ownerFactKey(removed?.originText)].filter(Boolean);
  if (keys.length) {
    memory.dismissedOwnerFacts = [...new Set([...(memory.dismissedOwnerFacts || []), ...keys])].slice(-OWNER_FACT_DISMISSED_MAX);
  }
  return true;
}

/** 清空宠物对主人的全部了解（记忆条目 + 印象）；不删除一对一聊天记录本身。 */
export function clearOwnerMemory(agent) {
  const memory = ensureMemory(agent);
  const facts = ensureOwnerFacts(agent);
  const keys = facts.flatMap((f) => [ownerFactKey(f?.text), ownerFactKey(f?.originText)]).filter(Boolean);
  if (keys.length) {
    memory.dismissedOwnerFacts = [...new Set([...(memory.dismissedOwnerFacts || []), ...keys])].slice(-OWNER_FACT_DISMISSED_MAX);
  }
  memory.facts = [];
  delete memory.ownerProfile;
  memory.factsBackfilled = true;
  // 清空宠物对主人的长期记忆：归档、personal 全部移除，旧聊天记录只保留在界面 chatLog 中
  memory.archives = [];
  memory.personal = [];
  memory.archivesResetAt = ownerNowIso();
  memory.archivesResetChatCount = 0;
  memory.ownerProfileResetAt = memory.archivesResetAt;
  memory.ownerProfileResetChatCount = 0;
  return true;
}

/**
 * 供主人对话与串门提示词使用：
 *  - 默认只返回可分享短句；includePrivate=true 时才包含「仅自己知道」；
 *  - 有 query 时按「用户手工核心事实优先 + 关键词相关度 + 重要度 + 新近度」挑选，不再只看最近 max 条；
 *  - 无 query 时保持原有最近 max 条行为，兼容既有调用。
 */
export function collectOwnerFacts(agent, { max = 8, includePrivate = false, query = '' } = {}) {
  const facts = backfillOwnerFacts(agent);
  const limit = Math.max(1, Number(max) || 8);
  const usable = facts
    .filter((f) => f && String(f.text || '').trim())
    .filter((f) => includePrivate || f.shareable !== false)
    .filter((f) => !isSensitiveOwnerFact(f.text) && !looksLikePromptInjection(f.text));
  const q = String(query || '').trim();
  let chosen;
  if (!q) {
    chosen = usable.slice(-limit);
  } else {
    const nowMs = Date.now();
    const scored = usable.map((f, index) => {
      const text = String(f.text || '').trim();
      const manual = f.source === 'user' ? 1 : 0;
      const score = manual * 10 + textOverlap(q, text) + (normalizeImportance(f.importance) / 4) * 0.25 + memoryRecencyScore(f, nowMs) * 0.1;
      return { f, index, score };
    });
    const manualSet = scored.filter((x) => x.f.source === 'user').sort((a, b) => (a.index - b.index));
    const manualChosen = manualSet.slice(-limit);
    const manualIds = new Set(manualChosen.map((x) => x.f.id));
    const rest = scored
      .filter((x) => !manualIds.has(x.f.id))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, limit - manualChosen.length));
    chosen = [...manualChosen, ...rest].sort((a, b) => a.index - b.index).map((x) => x.f);
  }
  return chosen.map((f) => String(f.text || '').trim());
}

/** 给「它了解的我」界面用的完整条目（包含私密条目，仍会隐藏明显敏感/注入内容之外的所有原文以便主人管理）。 */
export function collectOwnerFactRecords(agent, { shareableOnly = false } = {}) {
  const facts = backfillOwnerFacts(agent);
  return facts
    .filter((f) => f && String(f.text || '').trim())
    .filter((f) => !shareableOnly || f.shareable !== false)
    .map((f) => ({
      id: f.id,
      text: clip(String(f.text || '').replace(/\s+/g, ' ').trim(), OWNER_FACT_MAX_CHARS),
      shareable: f.shareable !== false,
      source: f.source === 'user' ? 'user' : 'auto',
      ts: f.ts || '',
      updatedAt: f.updatedAt || f.ts || '',
    }));
}

/** 仅返回被标为私密的记忆文本（用于从画像整理/串门嘱托里排除相关聊天）。 */
export function collectOwnerPrivateFactTexts(agent) {
  const facts = ensureOwnerFacts(agent);
  return facts
    .filter((f) => f && f.shareable === false)
    .flatMap((f) => [String(f.text || '').trim(), String(f.originText || '').trim()])
    .filter(Boolean);
}

/** 画像整理时要排除的聊天文本：私密记忆（含编辑前原句）与已删除/已清空的记忆。 */
export function collectOwnerExcludedChatTexts(agent) {
  const memory = ensureMemory(agent);
  const dismissed = Array.isArray(memory.dismissedOwnerFacts) ? memory.dismissedOwnerFacts : [];
  return [...collectOwnerPrivateFactTexts(agent), ...dismissed].filter(Boolean);
}

export function collectRecentOwnerChats(agent, { max = 12, since = '', afterChatCount = 0, excludeTexts = [] } = {}) {
  const personal = Array.isArray(agent?.memory?.personal) ? agent.memory.personal : [];
  const excludeKeys = (Array.isArray(excludeTexts) ? excludeTexts : []).map(ownerFactKey).filter(Boolean);
  const sinceMs = since ? Date.parse(since) : NaN;
  const minIndex = Number.isFinite(Number(afterChatCount)) ? Math.max(0, Number(afterChatCount)) : 0;
  return personal
    .map((m, index) => ({ m, index }))
    .filter(({ m, index }) => {
      if (!m || m.role !== 'owner' || (m.kind !== 'chat' && m.kind) || typeof m.text !== 'string' || !m.text.trim()) return false;
      if (index < minIndex) return false;
      if (Number.isFinite(sinceMs)) {
        const ts = Date.parse(m.ts || '');
        if (!Number.isFinite(ts) || ts < sinceMs) return false;
      }
      if (excludeKeys.length) {
        const key = ownerFactKey(m.text);
        if (excludeKeys.some((k) => key.includes(k))) return false;
      }
      return true;
    })
    .slice(-Math.max(1, Number(max) || 12))
    .map(({ m }) => clip(m.text.trim(), 120));
}

/** 主人「特点印象」：只保存可自然分享的少量特点短语和一句中性概述，读取时再次过滤敏感/注入。 */
export function saveOwnerProfile(agent, profile, { source = 'auto', shareable } = {}) {
  const memory = ensureMemory(agent);
  const existing = memory.ownerProfile && typeof memory.ownerProfile === 'object' ? memory.ownerProfile : null;
  if (source !== 'user' && existing && existing.source === 'user') {
    return collectOwnerProfile(agent);
  }
  const rawTraits = Array.isArray(profile?.traits) ? profile.traits : [];
  const traits = [...new Set(
    rawTraits
      .map((t) => clip(String(t ?? '').replace(/\s+/g, ' ').trim(), OWNER_PROFILE_TRAIT_MAX_CHARS))
      .filter((t) => t && !isSensitiveOwnerFact(t) && !looksLikePromptInjection(t)),
  )].slice(0, OWNER_PROFILE_TRAITS_MAX);
  const rawSummary = String(profile?.summary ?? '').replace(/\s+/g, ' ').trim();
  const summary = rawSummary && !isSensitiveOwnerFact(rawSummary) && !looksLikePromptInjection(rawSummary)
    ? clip(rawSummary, OWNER_PROFILE_SUMMARY_MAX_CHARS)
    : '';
  const now = ownerNowIso();
  if (!traits.length && !summary) {
    if (source === 'user') {
      delete memory.ownerProfile;
      memory.ownerProfileResetAt = now;
      memory.ownerProfileResetChatCount = Array.isArray(memory.personal) ? memory.personal.length : 0;
      return null;
    }
    return collectOwnerProfile(agent);
  }
  const nextShareable = typeof shareable === 'boolean'
    ? shareable
    : existing && existing.shareable === false ? false : true;
  memory.ownerProfile = {
    traits,
    summary,
    updatedAt: now,
    source: source === 'user' ? 'user' : 'auto',
    shareable: nextShareable,
  };
  if (source === 'user') {
    memory.ownerProfileResetAt = now;
    memory.ownerProfileResetChatCount = Array.isArray(memory.personal) ? memory.personal.length : 0;
  }
  return memory.ownerProfile;
}

export function collectOwnerProfile(agent, { maxTraits = 5, shareableOnly = false } = {}) {
  const p = agent?.memory?.ownerProfile;
  if (!p || typeof p !== 'object') return null;
  if (shareableOnly && p.shareable === false) return null;
  const traits = (Array.isArray(p.traits) ? p.traits : [])
    .map((t) => clip(String(t ?? '').replace(/\s+/g, ' ').trim(), OWNER_PROFILE_TRAIT_MAX_CHARS))
    .filter((t) => t && !isSensitiveOwnerFact(t) && !looksLikePromptInjection(t))
    .slice(0, Math.max(1, Number(maxTraits) || OWNER_PROFILE_TRAITS_MAX));
  const rawSummary = String(p.summary ?? '').replace(/\s+/g, ' ').trim();
  const summary = rawSummary && !isSensitiveOwnerFact(rawSummary) && !looksLikePromptInjection(rawSummary)
    ? clip(rawSummary, OWNER_PROFILE_SUMMARY_MAX_CHARS)
    : '';
  if (!traits.length && !summary) return null;
  return {
    traits,
    summary,
    shareable: p.shareable !== false,
    source: p.source === 'user' ? 'user' : 'auto',
    ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
  };
}

/**
 * 判断一句话是不是主人在交代「下次串门时帮忙问/记得做/按设定互动」的嘱托。
 * 这类话要留给串门时带上，不能被「查天气」之类的技能分支提前截胡；
 * 单纯的「帮我查天气」不算嘱托，仍走原来的技能逻辑。
 */
export function isVisitReminder(text) {
  const t = String(text || '').normalize('NFKC').trim();
  if (!t) return false;
  const hasVisit = /(串门|去.{0,8}(?:房间|做客|别人家|找|见|拜访)|到.{0,8}(?:房间|别人家|家|那里|那边)|去.{0,8}家.{0,4}(?:玩|坐|待|串门|看看|找))/.test(t);
  const hasFuture = /(下次|下回|改天|回头|待会儿?|一会儿|之后|以后|再去|明天|过几天|哪天)/.test(t);
  const hasFollowUp = /(记得|帮我|别忘|一定要|顺便|想着)/.test(t);
  const asks = /问|打听/.test(t);
  if (hasVisit && (hasFuture || asks || hasFollowUp)) return true;
  if (hasFuture && hasFollowUp && asks) return true;
  return false;
}

/**
 * 收集某个 AI 自己的主人最近聊天嘱托（只读该 agent 自己的 personal 记忆）：
 *  - 只取 role=owner、kind=chat 的消息（不含宠物的回复、房间记忆、别人的消息）；
 *  - 最近若干条里优先保留含「串门/下次/问/记得/帮我」等字样的嘱托，去重；
 *  - 返回按时间从旧到新排序，最多 max 条（默认 8）。
 */
export function collectOwnerReminders(agent, { max = 8, maxPriority = 6, scan = 40 } = {}) {
  const personal = Array.isArray(agent?.memory?.personal) ? agent.memory.personal : [];
  // 私密记忆相关的聊天不进串门嘱托/摘要（即使原话里同时提到「下次去串门问」）
  const privateKeys = collectOwnerPrivateFactTexts(agent).map(ownerFactKey).filter(Boolean);
  const ownerChats = personal.filter((m) => {
    if (!m || m.role !== 'owner' || (m.kind !== 'chat' && m.kind) || typeof m.text !== 'string' || !m.text.trim()) return false;
    if (!privateKeys.length) return true;
    const key = ownerFactKey(m.text);
    return !privateKeys.some((k) => key.includes(k));
  });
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
    const text = String(m.text).trim();
    const reminder = isVisitReminder(text);
    if (reminder && priority.length < maxPriority) {
      seen.add(key);
      priority.push({ text, order, reminder: true });
    } else if (rest.length < max) {
      seen.add(key);
      rest.push({ text, order, reminder });
    }
    if (priority.length >= maxPriority && rest.length >= max) break;
  }
  const chosen = [...priority, ...rest.slice(0, Math.max(0, max - priority.length))];
  chosen.sort((a, b) => a.order - b.order);
  return chosen.map(({ text, reminder }) => ({ text, reminder }));
}
