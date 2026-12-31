import { newId, clip } from './ids.js';
import { looksLikePromptInjection } from './prompt-guard.js';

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
  memory.ownerProfileResetAt = ownerNowIso();
  memory.ownerProfileResetChatCount = Array.isArray(memory.personal) ? memory.personal.length : 0;
  return true;
}

/** 供主人对话与串门提示词使用：默认只返回最近 max 条可分享短句；includePrivate=true 时才包含「仅自己知道」。 */
export function collectOwnerFacts(agent, { max = 8, includePrivate = false } = {}) {
  const facts = backfillOwnerFacts(agent);
  const limit = Math.max(1, Number(max) || 8);
  return facts
    .filter((f) => f && String(f.text || '').trim())
    .filter((f) => includePrivate || f.shareable !== false)
    .map((f) => String(f.text || '').trim())
    .filter((text) => !isSensitiveOwnerFact(text) && !looksLikePromptInjection(text))
    .slice(-limit);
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
