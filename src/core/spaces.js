import { newId } from './ids.js';
import { httpError } from './errors.js';
import { requireText, sanitizeOneLine, stripUnsafeChars } from './moderation.js';
import { looksLikePromptInjection } from './prompt-guard.js';

/**
 * 「我的空间」：用户自己的目标、习惯、心情与共同回忆卡片。
 * 这些内容只属于主人和宠物，一对一可见，不会进入串门或房间快照。
 */
export const SPACE_TYPES = ['goal', 'habit', 'mood', 'memory'];
export const SPACE_MOODS = ['😊', '🥰', '😌', '😐', '😔', '😤', '😴', '🤔'];
const MAX_CARDS = 24;
const MAX_ENTRIES = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

function dayKey(nowMs) {
  const d = new Date(Number(nowMs) + CST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function dayKeyOffset(day, offset) {
  const m = String(day || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + offset));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function cleanText(value, field, maxChars, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || String(value).trim() === '')) return '';
  const raw = optional
    ? requireText(value, { field, maxChars, moderation: true, allowEmpty: true })
    : requireText(value, { field, maxChars, moderation: true });
  const clean = sanitizeOneLine(raw, maxChars);
  if (looksLikePromptInjection(clean)) throw httpError(400, `${field}无法保存，请换一种说法`);
  return clean;
}

function cleanLongText(value, field, maxChars = 200) {
  const raw = requireText(value, { field, maxChars, moderation: true });
  const clean = stripUnsafeChars(raw).replace(/\s+/g, ' ').trim();
  if (!clean) throw httpError(400, `${field}不能为空`);
  if (looksLikePromptInjection(clean)) throw httpError(400, `${field}无法保存，请换一种说法`);
  return clean;
}

function validateDueDate(value) {
  if (value === undefined || value === null || String(value).trim() === '') return '';
  const raw = String(value).trim();
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw httpError(400, '目标日期格式应为 YYYY-MM-DD');
  const check = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (check.getUTCFullYear() !== Number(m[1]) || check.getUTCMonth() !== Number(m[2]) - 1 || check.getUTCDate() !== Number(m[3])) {
    throw httpError(400, '目标日期不正确');
  }
  return raw;
}

export function ensureSpaces(raw) {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  s.version = 1;
  s.cards = Array.isArray(s.cards) ? s.cards.filter((c) => c && c.id && SPACE_TYPES.includes(c.type) && typeof c.title === 'string') : [];
  for (const card of s.cards) {
    if (!Array.isArray(card.checkins)) card.checkins = [];
    if (!Array.isArray(card.entries)) card.entries = [];
    if (typeof card.pinned !== 'boolean') card.pinned = false;
    if (card.type === 'goal' && !['active', 'done', 'paused'].includes(card.status)) card.status = 'active';
    if (card.type === 'habit' && !['active', 'paused'].includes(card.status)) card.status = 'active';
  }
  return s;
}

export function addSpaceCard(spaces, input = {}, nowMs = Date.now()) {
  const s = ensureSpaces(spaces);
  if (s.cards.length >= MAX_CARDS) throw httpError(400, `小空间最多放 ${MAX_CARDS} 张卡片，先删掉一些吧`);
  const type = String(input.type || '').trim();
  if (!SPACE_TYPES.includes(type)) throw httpError(400, '卡片类型不正确');
  const nowIso = new Date(nowMs).toISOString();
  const day = dayKey(nowMs);
  let title;
  if (type === 'mood') title = cleanText(input.title || '今天的心情', '卡片标题', 30);
  else if (type === 'memory') title = cleanText(input.title || '我们的共同回忆', '卡片标题', 30);
  else title = cleanText(input.title || '我的目标', '卡片标题', 30);
  const note = input.note ? cleanLongText(input.note, '备注', 200) : '';
  const card = {
    id: newId('card'),
    type,
    title,
    note,
    pinned: Boolean(input.pinned),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  if (type === 'goal') {
    card.progress = 0;
    card.status = 'active';
    card.dueDate = validateDueDate(input.dueDate);
    if (note) card.title = title;
  } else if (type === 'habit') {
    card.checkins = [];
    card.status = 'active';
  } else if (type === 'mood') {
    card.entries = [];
    const initial = input.entryText || input.text || '';
    if (String(initial).trim()) {
      const entryText = cleanLongText(initial, '心情内容', 200);
      const mood = SPACE_MOODS.includes(String(input.mood || '')) ? String(input.mood) : '🙂';
      card.entries.push({ id: newId('mood'), day, mood, note: entryText, createdAt: nowIso });
    }
  } else if (type === 'memory') {
    card.entries = [];
    const initial = input.entryText || input.text || '';
    if (String(initial).trim()) {
      const entryText = cleanLongText(initial, '回忆内容', 200);
      card.entries.push({ id: newId('mem'), day, text: entryText, createdAt: nowIso });
    }
  }
  s.cards.push(card);
  return card;
}

export function updateSpaceCard(spaces, input = {}, nowMs = Date.now()) {
  const s = ensureSpaces(spaces);
  const id = String(input.id || '').trim();
  const idx = s.cards.findIndex((c) => c.id === id);
  if (idx < 0) throw httpError(404, '这张卡片不存在');
  const card = s.cards[idx];
  const action = String(input.action || 'update').trim();
  const nowIso = new Date(nowMs).toISOString();
  const day = dayKey(nowMs);

  if (action === 'delete') {
    s.cards.splice(idx, 1);
    return { deleted: true, id };
  }
  if (action === 'checkin' && card.type === 'habit') {
    const set = new Set(Array.isArray(card.checkins) ? card.checkins : []);
    if (set.has(day)) set.delete(day);
    else set.add(day);
    card.checkins = [...set].sort().slice(-366);
    card.updatedAt = nowIso;
    return card;
  }
  if (action === 'moodAdd' && card.type === 'mood') {
    const note = cleanLongText(input.note || input.text || '', '心情内容', 200);
    const mood = SPACE_MOODS.includes(String(input.mood || '')) ? String(input.mood) : '🙂';
    card.entries = Array.isArray(card.entries) ? card.entries : [];
    card.entries.push({ id: newId('mood'), day, mood, note, createdAt: nowIso });
    if (card.entries.length > MAX_ENTRIES) card.entries = card.entries.slice(-MAX_ENTRIES);
    card.updatedAt = nowIso;
    return card;
  }
  if (action === 'memoryAdd' && card.type === 'memory') {
    const text = cleanLongText(input.text || input.entryText || '', '回忆内容', 200);
    card.entries = Array.isArray(card.entries) ? card.entries : [];
    card.entries.push({ id: newId('mem'), day, text, createdAt: nowIso });
    if (card.entries.length > MAX_ENTRIES) card.entries = card.entries.slice(-MAX_ENTRIES);
    card.updatedAt = nowIso;
    return card;
  }
  if (action !== 'update') throw httpError(400, '卡片操作不正确');

  if (input.title !== undefined) card.title = cleanText(input.title, '卡片标题', 30);
  if (input.note !== undefined) card.note = input.note ? cleanLongText(input.note, '备注', 200) : '';
  if (input.pinned !== undefined) card.pinned = Boolean(input.pinned);
  if (card.type === 'goal') {
    if (input.progress !== undefined) {
      const n = Number(input.progress);
      if (!Number.isFinite(n)) throw httpError(400, '目标进度不正确');
      card.progress = Math.max(0, Math.min(100, Math.round(n)));
      if (card.progress >= 100) card.status = 'done';
    }
    if (input.status !== undefined) {
      if (!['active', 'done', 'paused'].includes(input.status)) throw httpError(400, '目标状态不正确');
      card.status = input.status;
      if (input.status === 'done' && input.progress === undefined) card.progress = 100;
    }
    if (input.dueDate !== undefined) card.dueDate = validateDueDate(input.dueDate);
  } else if (card.type === 'habit') {
    if (input.status !== undefined) {
      if (!['active', 'paused'].includes(input.status)) throw httpError(400, '习惯状态不正确');
      card.status = input.status;
    }
  } else {
    if (input.entryText !== undefined && String(input.entryText).trim()) {
      if (card.type === 'mood') return updateSpaceCard(s, { id, action: 'moodAdd', note: input.entryText, mood: input.mood }, nowMs);
      if (card.type === 'memory') return updateSpaceCard(s, { id, action: 'memoryAdd', text: input.entryText }, nowMs);
    }
  }
  card.updatedAt = nowIso;
  return card;
}

function habitStreak(checkins, nowMs) {
  const set = new Set(Array.isArray(checkins) ? checkins : []);
  const today = dayKey(nowMs);
  let cursor = set.has(today) ? today : dayKeyOffset(today, -1);
  let streak = 0;
  while (set.has(cursor) && streak < 366) {
    streak += 1;
    cursor = dayKeyOffset(cursor, -1);
  }
  return streak;
}

export function buildSpacesView(spaces, nowMs = Date.now()) {
  const s = ensureSpaces(spaces);
  const today = dayKey(nowMs);
  const cards = s.cards.map((card) => {
    const copy = { ...card };
    if (card.type === 'habit') {
      copy.checkedToday = Array.isArray(card.checkins) && card.checkins.includes(today);
      copy.streak = habitStreak(card.checkins, nowMs);
    }
    if (card.type === 'goal') {
      copy.progress = Math.max(0, Math.min(100, Number(card.progress) || 0));
    }
    if (card.type === 'mood' || card.type === 'memory') {
      copy.entries = (Array.isArray(card.entries) ? card.entries : []).slice().reverse();
      copy.entryCount = copy.entries.length;
    }
    return copy;
  });
  return {
    cards,
    counts: {
      total: cards.length,
      goals: cards.filter((c) => c.type === 'goal').length,
      habits: cards.filter((c) => c.type === 'habit').length,
      moods: cards.filter((c) => c.type === 'mood').length,
      memories: cards.filter((c) => c.type === 'memory').length,
    },
    today,
  };
}

/**
 * 解析聊天里的「目标 / 习惯 / 心情 / 共同回忆」命令；普通聊天返回 null。
 */
export function parseSpaceIntent(text) {
  const clean = stripUnsafeChars(String(text || '')).trim();
  if (!clean) return null;
  let m = clean.match(/^(?:帮我|请)?\s*(?:新建|创建|添加|建一个|加一个|建个|加个|记一个|记一条|记下|记录|写个|写一条)\s*(?:一个|一条|个)?\s*(目标|习惯|心情记录|心情|共同回忆|回忆)\s*[：:，,\s]+(.+)$/);
  if (!m) m = clean.match(/^(目标|习惯|心情记录|心情|共同回忆|回忆)\s*[：:]\s*(.+)$/);
  if (!m) return null;
  const rawType = m[1];
  const content = m[2].trim();
  if (!content) return null;
  const type = rawType === '目标' ? 'goal' : rawType === '习惯' ? 'habit' : rawType === '心情' || rawType === '心情记录' ? 'mood' : 'memory';
  return { type, text: content };
}
