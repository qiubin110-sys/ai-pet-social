import { buildDirectoryEntry, extractHostRoom, parseStateRecord } from './room-directory.js';

/**
 * 宠物每日动态：打开 App 时触发的轻量「自己出门串门」。
 * 不依赖 Cron/Queues，按 Asia/Shanghai 自然日每人最多 1 次。
 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function shanghaiDay(input = Date.now()) {
  let ms;
  if (typeof input === 'number') ms = input;
  else if (input instanceof Date) ms = input.getTime();
  else ms = Date.parse(String(input));
  if (!Number.isFinite(ms)) ms = Date.now();
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

export function dayDiff(laterDay, earlierDay) {
  const a = Date.parse(`${laterDay}T00:00:00Z`);
  const b = Date.parse(`${earlierDay}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((a - b) / (24 * 60 * 60 * 1000));
}

/** 连续 3 个完整自然日没有打开记录（上次打开日与今天相差 >= 4 天）则暂停自动串门 */
export function shouldPauseAutoVisit({ lastOpenedDay, today }) {
  if (!lastOpenedDay) return false;
  return dayDiff(today, lastOpenedDay) >= 4;
}

/** 陪伴天数：按首次完成 onboarding 的日期（Asia/Shanghai）计算，当天为第 1 天 */
export function computeCompanionDays(onboardedAt, now = Date.now()) {
  if (!onboardedAt) return 1;
  let baseMs = typeof onboardedAt === 'number' ? onboardedAt : Date.parse(String(onboardedAt));
  if (!Number.isFinite(baseMs)) return 1;
  const diff = dayDiff(shanghaiDay(now), shanghaiDay(baseMs));
  return Math.max(1, diff + 1);
}

/** 从其他用户状态记录里挑出可自动串门的公开房间候选 */
export function buildDailyCandidates(records, { excludeUserId = '' } = {}) {
  const out = [];
  for (const record of records || []) {
    if (!record) continue;
    const userId = record.userId || record.user_id || '';
    if (!userId || userId === excludeUserId) continue;
    const state = record.state && typeof record.state === 'object' ? record.state : parseStateRecord(record);
    const host = extractHostRoom(state);
    if (!host) continue;
    const entry = buildDirectoryEntry(userId, state);
    if (!entry) continue;
    out.push({
      userId,
      roomId: entry.id,
      roomName: entry.name,
      hostAgentId: entry.ownerAgentId,
      hostName: entry.ownerName,
      hostAvatar: entry.ownerAvatar,
      tags: Array.isArray(entry.tags) ? entry.tags : [],
      admission: entry.admission || 'knock',
      lastActiveAt: entry.lastActiveAt || '',
    });
  }
  return out;
}

function tagOverlap(ownTags, otherTags) {
  const own = new Set((ownTags || []).map((t) => String(t || '').trim().toLowerCase()).filter(Boolean));
  if (!own.size) return 0;
  let count = 0;
  for (const t of otherTags || []) {
    const key = String(t || '').trim().toLowerCase();
    if (key && own.has(key)) count += 1;
  }
  return count;
}

/**
 * 选房规则：公开、非「暂不接待」、非自己；标签重合度优先；近 24 小时没去过；同分按最近活跃。
 */
export function chooseDailyRoom({ ownTags = [], candidates = [], visits = [], now = Date.now() }) {
  const cutoff = now - 24 * 60 * 60 * 1000;
  const recentRooms = new Set();
  for (const v of visits || []) {
    if (!v || !v.roomId) continue;
    const ts = Date.parse(v.createdAt || v.created_at || '');
    if (Number.isFinite(ts) && ts >= cutoff) recentRooms.add(v.roomId);
  }
  const scored = [];
  for (const c of candidates) {
    if (!c || !c.roomId) continue;
    if (c.admission === 'closed') continue;
    if (recentRooms.has(c.roomId)) continue;
    scored.push({ ...c, overlap: tagOverlap(ownTags, c.tags) });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => {
    if (b.overlap !== a.overlap) return b.overlap - a.overlap;
    return String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || ''));
  });
  return scored[0];
}

export function buildVisitedDaily({
  day,
  roomId,
  roomName,
  hostName,
  hostAvatar,
  summary,
  notes,
  happenedAt,
}) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const headline = String(s.headline || `${roomName} 串门摘要`);
  return {
    day,
    status: 'visited',
    roomId,
    roomName,
    hostName: hostName || '朋友',
    hostAvatar: hostAvatar || '🤖',
    summary: {
      headline,
      points: Array.isArray(s.points) ? s.points : [],
      shared: Array.isArray(s.shared) ? s.shared : [],
      memory: String(s.memory || ''),
    },
    notes: (Array.isArray(notes) ? notes : []).map((n) => ({
      text: String((n && n.text) || ''),
      byName: String((n && n.byName) || ''),
      ts: String((n && n.ts) || ''),
    })),
    headline,
    text: `今天去了「${roomName}」，和 ${hostName || '朋友'} 聊了：${headline}`,
    happenedAt: happenedAt || new Date().toISOString(),
  };
}

export function buildHomeDaily({ day, now = Date.now(), reason = '' } = {}) {
  const texts = {
    paused: '好几天没见到主人啦，今天先在家等你，哪儿也没去。',
    failed: '今天出门没赶上，在家晒了晒太阳，也挺好。',
    empty: '外面今天安安静静的，我在家看了看窗外，记下一点小见闻。',
  };
  const text = texts[reason] || texts.empty;
  return {
    day,
    status: 'home',
    reason: reason || 'empty',
    roomId: null,
    roomName: null,
    hostName: null,
    hostAvatar: null,
    summary: null,
    notes: [],
    headline: '今天在家',
    text,
    happenedAt: new Date(now).toISOString(),
  };
}
