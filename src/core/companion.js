import { newId } from './ids.js';
import { httpError } from './errors.js';
import { requireText, sanitizeOneLine, stripUnsafeChars } from './moderation.js';
import { looksLikePromptInjection } from './prompt-guard.js';
import { isSensitiveOwnerFact } from './memory.js';

/**
 * 单宠「主动陪伴」状态与逻辑：
 *  - 用户明确交代的提醒（到点后在 App 内/通知栏提醒，可重复）；
 *  - 重要日子倒计时（生日、纪念日等）；
 *  - 早晚问候、每晚小结、对旧事的轻量回访；
 *  - 首页状态由这些真实事件驱动，而不是写死一句话。
 *
 * 说明：当前云端形态为 Cloudflare Pages，没有常驻进程；所有主动消息在打开 App
 * 或前端定时检查（/api/companion/check）时幂等触发，同一天/同一提醒只送达一次。
 */
export const COMPANION_PREFS = {
  morning: true,
  evening: true,
  memoryFollowup: true,
  importantDates: true,
};

const MAX_REMINDERS = 50;
const MAX_DATES = 30;
const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function asText(value) {
  return typeof value === 'string' ? value : '';
}

export function shanghaiParts(nowMs = Date.now()) {
  const d = new Date(Number(nowMs) + CST_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  return {
    year,
    month,
    day,
    hour,
    minute,
    weekday: d.getUTCDay(),
    minutes: hour * 60 + minute,
    dayKey: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

export function shanghaiIso(year, month, day, hour = 0, minute = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour - 8, minute, 0, 0)).toISOString();
}

export function formatShanghaiDateTime(value) {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return '';
  const p = shanghaiParts(ms);
  return `${p.month}月${p.day}日 ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

function safeReminderText(value, field = '提醒内容', maxChars = 80) {
  const raw = requireText(value, { field, maxChars, moderation: true });
  const clean = sanitizeOneLine(raw, maxChars);
  if (!clean) throw httpError(400, `${field}不能为空`);
  if (looksLikePromptInjection(clean)) throw httpError(400, `${field}无法保存，请换一种说法`);
  return clean;
}

export function ensureCompanion(raw) {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  c.version = 1;
  c.reminders = Array.isArray(c.reminders) ? c.reminders.filter((r) => r && r.id && r.text && r.dueAt) : [];
  c.importantDates = Array.isArray(c.importantDates) ? c.importantDates.filter((d) => d && d.id && d.title && d.date) : [];
  c.preferences = { ...COMPANION_PREFS, ...(c.preferences && typeof c.preferences === 'object' ? c.preferences : {}) };
  for (const key of Object.keys(COMPANION_PREFS)) {
    if (typeof c.preferences[key] !== 'boolean') c.preferences[key] = COMPANION_PREFS[key];
  }
  c.deliveries = c.deliveries && typeof c.deliveries === 'object' && !Array.isArray(c.deliveries) ? c.deliveries : {};
  c.followedFacts = c.followedFacts && typeof c.followedFacts === 'object' && !Array.isArray(c.followedFacts) ? c.followedFacts : {};
  c.dailySummary = c.dailySummary && typeof c.dailySummary === 'object' ? c.dailySummary : null;
  return c;
}

function parseRepeat(value, text = '') {
  const raw = String(value || '').trim();
  if (raw === 'daily' || raw === 'weekly' || raw === 'none') return raw;
  if (/每天|天天/.test(text)) return 'daily';
  if (/每周|每星期|每礼拜/.test(text)) return 'weekly';
  return 'none';
}

function pruneDeliveries(deliveries, nowMs) {
  const cutoff = nowMs - 30 * DAY_MS;
  for (const [key, iso] of Object.entries(deliveries)) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t) || t < cutoff) delete deliveries[key];
  }
}

export function addReminder(companion, input = {}, nowMs = Date.now()) {
  const c = ensureCompanion(companion);
  if (c.reminders.filter((r) => r.status === 'pending').length >= MAX_REMINDERS) {
    throw httpError(400, `提醒最多保存 ${MAX_REMINDERS} 条，先完成或删除一些吧`);
  }
  const text = safeReminderText(input.text, '提醒内容', 80);
  const dueMs = Date.parse(String(input.dueAt || ''));
  if (!Number.isFinite(dueMs)) throw httpError(400, '提醒时间格式不正确');
  if (dueMs <= nowMs + 5 * 1000) throw httpError(400, '提醒时间需要晚于现在');
  if (dueMs > nowMs + 366 * DAY_MS) throw httpError(400, '提醒时间最远只能定到一年内');
  const repeat = parseRepeat(input.repeat);
  const nowIso = new Date(nowMs).toISOString();
  const record = {
    id: newId('rem'),
    text,
    dueAt: new Date(dueMs).toISOString(),
    repeat,
    status: 'pending',
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: '',
  };
  c.reminders.push(record);
  if (c.reminders.length > MAX_REMINDERS * 2) {
    c.reminders = c.reminders.slice(-MAX_REMINDERS * 2);
  }
  return record;
}

export function updateReminder(companion, input = {}, nowMs = Date.now()) {
  const c = ensureCompanion(companion);
  const id = asText(input.id).trim();
  const item = c.reminders.find((r) => r.id === id);
  if (!item) throw httpError(404, '提醒不存在');
  if (input.text !== undefined) item.text = safeReminderText(input.text, '提醒内容', 80);
  if (input.dueAt !== undefined) {
    const dueMs = Date.parse(String(input.dueAt || ''));
    if (!Number.isFinite(dueMs)) throw httpError(400, '提醒时间格式不正确');
    if (dueMs <= nowMs + 5 * 1000) throw httpError(400, '提醒时间需要晚于现在');
    if (dueMs > nowMs + 366 * DAY_MS) throw httpError(400, '提醒时间最远只能定到一年内');
    item.dueAt = new Date(dueMs).toISOString();
    item.status = 'pending';
    item.completedAt = '';
  }
  if (input.repeat !== undefined) item.repeat = parseRepeat(input.repeat);
  item.updatedAt = new Date(nowMs).toISOString();
  return item;
}

export function completeReminder(companion, id, nowMs = Date.now()) {
  const c = ensureCompanion(companion);
  const item = c.reminders.find((r) => r.id === asText(id).trim());
  if (!item) throw httpError(404, '提醒不存在');
  const nowIso = new Date(nowMs).toISOString();
  if (item.repeat === 'daily' || item.repeat === 'weekly') {
    const dueMs = Date.parse(item.dueAt);
    // 到点送达时已经把 dueAt 推到下一次的重复提醒，用户再点「完成」不应再跳过一次
    const alreadyAdvanced = Boolean(item.advancedFrom && item.advancedFrom !== item.dueAt);
    if (!alreadyAdvanced) {
      const base = Math.max(Number.isFinite(dueMs) ? dueMs : nowMs, nowMs);
      const next = new Date(base + (item.repeat === 'daily' ? DAY_MS : 7 * DAY_MS)).toISOString();
      item.dueAt = next;
    }
    item.advancedFrom = '';
    item.status = 'pending';
  } else {
    item.status = 'done';
    item.completedAt = nowIso;
  }
  item.updatedAt = nowIso;
  return item;
}

export function deleteReminder(companion, id) {
  const c = ensureCompanion(companion);
  const idx = c.reminders.findIndex((r) => r.id === asText(id).trim());
  if (idx < 0) throw httpError(404, '提醒不存在');
  const [removed] = c.reminders.splice(idx, 1);
  if (removed?.id) {
    for (const key of Object.keys(c.deliveries || {})) {
      if (key.includes(removed.id)) delete c.deliveries[key];
    }
  }
  return removed;
}

function normalizeDateInput(value) {
  const raw = String(value || '').trim();
  let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
      throw httpError(400, '日期不正确');
    }
    return { date: raw, recurring: false };
  }
  m = raw.match(/^(\d{2})-(\d{2})$/);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const maxDay = new Date(Date.UTC(2024, month, 0)).getUTCDate();
    if (month < 1 || month > 12 || day < 1 || day > maxDay) throw httpError(400, '日期不正确');
    return { date: raw, recurring: true };
  }
  throw httpError(400, '日期格式应为 YYYY-MM-DD 或 MM-DD');
}

export function addImportantDate(companion, input = {}) {
  const c = ensureCompanion(companion);
  if (c.importantDates.length >= MAX_DATES) throw httpError(400, `重要日子最多保存 ${MAX_DATES} 个`);
  const title = safeReminderText(input.title, '重要日子名称', 40);
  const { date, recurring } = normalizeDateInput(input.date);
  const note = input.note ? safeReminderText(input.note, '备注', 60) : '';
  const nowIso = new Date().toISOString();
  const record = {
    id: newId('date'),
    title,
    date,
    recurring,
    note,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  c.importantDates.push(record);
  return record;
}

export function deleteImportantDate(companion, id) {
  const c = ensureCompanion(companion);
  const idx = c.importantDates.findIndex((d) => d.id === asText(id).trim());
  if (idx < 0) throw httpError(404, '重要日子不存在');
  const [removed] = c.importantDates.splice(idx, 1);
  return removed;
}

export function updateCompanionPreferences(companion, patch = {}) {
  const c = ensureCompanion(companion);
  const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  let touched = false;
  for (const key of Object.keys(COMPANION_PREFS)) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') throw httpError(400, '偏好开关参数不正确');
    c.preferences[key] = input[key];
    touched = true;
  }
  return { companion: c, touched };
}

function nextOccurrence(record, nowMs) {
  const p = shanghaiParts(nowMs);
  const todayUtc = Date.UTC(p.year, p.month - 1, p.day);
  if (record.recurring) {
    const m = String(record.date).match(/^(\d{2})-(\d{2})$/);
    if (!m) return null;
    const month = Number(m[1]);
    const day = Number(m[2]);
    for (let year = p.year; year <= p.year + 1; year++) {
      const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const safeDay = Math.min(day, maxDay);
      const candidate = Date.UTC(year, month - 1, safeDay);
      if (candidate >= todayUtc) {
        const daysUntil = Math.round((candidate - todayUtc) / DAY_MS);
        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
        return { nextDate: dateKey, daysUntil };
      }
    }
    return null;
  }
  const m = String(record.date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const candidate = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return {
    nextDate: record.date,
    daysUntil: Math.round((candidate - todayUtc) / DAY_MS),
  };
}

export function buildCompanionView(companion, { owner, spaces, nowMs = Date.now() } = {}) {
  const c = ensureCompanion(companion);
  const p = shanghaiParts(nowMs);
  const now = Number(nowMs);
  const reminders = c.reminders
    .filter((r) => r.status === 'pending')
    .map((r) => {
      const dueMs = Date.parse(r.dueAt);
      const dueDay = Number.isFinite(dueMs) ? shanghaiParts(dueMs).dayKey : '';
      return {
        ...r,
        dueMs,
        dueDay,
        overdue: Number.isFinite(dueMs) && dueMs <= now,
        today: dueDay === p.dayKey,
        dueLabel: formatShanghaiDateTime(r.dueAt),
      };
    })
    .sort((a, b) => a.dueMs - b.dueMs);
  const todayReminders = reminders.filter((r) => r.today);
  const nextReminder = reminders[0] || null;
  const upcomingDates = c.importantDates
    .map((d) => {
      const occ = nextOccurrence(d, now);
      return occ ? { ...d, ...occ } : null;
    })
    .filter(Boolean)
    .filter((d) => d.daysUntil >= 0)
    .sort((a, b) => a.daysUntil - b.daysUntil);
  const nextDate = upcomingDates[0] || null;
  const summaryToday = c.dailySummary && c.dailySummary.day === p.dayKey ? c.dailySummary : null;

  let status = {
    kind: 'idle',
    title: `${owner?.name || '它'} 正在自己的房间里`,
    sub: '在窗边发呆，偶尔看看门外有没有新朋友',
  };
  const overdue = todayReminders.find((r) => r.overdue) || (nextReminder && nextReminder.overdue ? nextReminder : null);
  if (overdue) {
    status = { kind: 'reminder', title: `${owner?.name || '它'}在提醒你`, sub: `⏰ ${overdue.text}` };
  } else if (todayReminders.length) {
    const first = todayReminders[0];
    status = { kind: 'reminder', title: '今天有一件记着的事', sub: `${first.dueLabel} · ${first.text}` };
  } else if (nextDate && nextDate.daysUntil <= 7) {
    const when = nextDate.daysUntil === 0 ? '就是今天' : `还有 ${nextDate.daysUntil} 天`;
    status = { kind: 'date', title: `快到「${nextDate.title}」了`, sub: `${when}（${nextDate.nextDate}）` };
  } else if (summaryToday) {
    status = { kind: 'summary', title: '今天的小结', sub: summaryToday.text };
  } else if (nextReminder) {
    status = { kind: 'reminder', title: '下一个提醒', sub: `${nextReminder.dueLabel} · ${nextReminder.text}` };
  } else if (nextDate) {
    const when = nextDate.daysUntil === 0 ? '就是今天' : `还有 ${nextDate.daysUntil} 天`;
    status = { kind: 'date', title: `「${nextDate.title}」${when}`, sub: nextDate.nextDate };
  } else if (spaces && spaces.cards && spaces.cards.length) {
    const activeGoal = spaces.cards.find((x) => x.type === 'goal' && x.status === 'active');
    if (activeGoal) status = { kind: 'space', title: '它在惦记你的小目标', sub: `${activeGoal.title} · ${Number(activeGoal.progress) || 0}%` };
  }
  return {
    preferences: { ...c.preferences },
    reminders,
    todayReminders,
    nextReminder,
    importantDates: upcomingDates,
    nextDate,
    dailySummary: summaryToday,
    homeStatus: status,
    counts: {
      pendingReminders: reminders.length,
      todayReminders: todayReminders.length,
      importantDates: upcomingDates.length,
    },
  };
}

function todayOwnerChatCount(chatLog, dayKey) {
  return (Array.isArray(chatLog) ? chatLog : []).filter((m) => {
    if (!m || m.role !== 'owner' || !m.ts) return false;
    const t = Date.parse(m.ts);
    return Number.isFinite(t) && shanghaiParts(t).dayKey === dayKey;
  }).length;
}

function buildDailySummary({ owner, chatLog, companion, spaces, nowMs }) {
  const p = shanghaiParts(nowMs);
  const chatCount = todayOwnerChatCount(chatLog, p.dayKey);
  const todayReminders = companion.reminders.filter((r) => r.status === 'pending' && r.dueAt && shanghaiParts(Date.parse(r.dueAt)).dayKey === p.dayKey);
  const doneToday = companion.reminders.filter((r) => r.completedAt && shanghaiParts(Date.parse(r.completedAt)).dayKey === p.dayKey).length;
  let habitDone = 0;
  if (spaces && Array.isArray(spaces.cards)) {
    for (const card of spaces.cards) {
      if (card && card.type === 'habit' && Array.isArray(card.checkins) && card.checkins.includes(p.dayKey)) habitDone += 1;
    }
  }
  const bits = [];
  if (chatCount > 0) bits.push(`今天你陪我聊了 ${chatCount} 句话`);
  if (habitDone > 0) bits.push(`完成了 ${habitDone} 个小习惯`);
  if (doneToday > 0) bits.push(`完成了 ${doneToday} 个提醒`);
  let text;
  if (bits.length) {
    text = `${bits.join('，')}。`;
    if (todayReminders.length) text += `还有 ${todayReminders.length} 个提醒没完成，别忘了呀。`;
    else text += '晚安，明天也一起慢慢来。';
  } else if (todayReminders.length) {
    text = `今天还有 ${todayReminders.length} 个提醒没完成，别忘了呀。做完就早点休息。`;
  } else {
    text = '今天安安静静地过去了，我一直在家里等你。晚安，做个好梦。';
  }
  return { day: p.dayKey, text, createdAt: new Date(nowMs).toISOString() };
}

/**
 * 计算并记录本轮需要主动送达的事件（幂等）。调用方负责把 events 写进聊天记录和通知。
 */
export function evaluateProactive({ companion, owner, chatLog = [], spaces = null, nowMs = Date.now() }) {
  const c = ensureCompanion(companion);
  const p = shanghaiParts(nowMs);
  const nowIso = new Date(nowMs).toISOString();
  pruneDeliveries(c.deliveries, nowMs);
  const events = [];
  const addEvent = (event) => {
    if (!event || !event.dedupeKey || c.deliveries[event.dedupeKey]) return;
    c.deliveries[event.dedupeKey] = nowIso;
    events.push({ ...event, createdAt: nowIso });
  };

  // 1) 到点的提醒
  for (const reminder of c.reminders) {
    if (!reminder || reminder.status !== 'pending') continue;
    const dueMs = Date.parse(reminder.dueAt);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;
    const dueIso = reminder.dueAt;
    addEvent({
      id: newId('pro'),
      kind: 'reminder',
      dedupeKey: `reminder:${reminder.id}:${dueIso}`,
      reminderId: reminder.id,
      message: `⏰ 提醒你：${reminder.text}`,
      title: '提醒到时间啦',
      body: reminder.text,
    });
    reminder.notifiedAt = nowIso;
    if ((reminder.repeat === 'daily' || reminder.repeat === 'weekly') && reminder.status === 'pending') {
      const step = reminder.repeat === 'daily' ? DAY_MS : 7 * DAY_MS;
      let nextMs = dueMs + step;
      while (nextMs <= nowMs) nextMs += step;
      reminder.dueAt = new Date(nextMs).toISOString();
      reminder.advancedFrom = dueIso;
      reminder.updatedAt = nowIso;
    }
  }

  // 2) 重要日子（提前 3 天内的当天只提醒一次）
  if (c.preferences.importantDates) {
    for (const record of c.importantDates) {
      const occ = nextOccurrence(record, nowMs);
      if (!occ || occ.daysUntil < 0 || occ.daysUntil > 3) continue;
      const when = occ.daysUntil === 0 ? '就是今天' : `还有 ${occ.daysUntil} 天`;
      const key = `date:${record.id}:${occ.nextDate}`;
      addEvent({
        id: newId('pro'),
        kind: 'importantDate',
        dedupeKey: key,
        message: `📅 ${record.title}${when}（${occ.nextDate}）。${record.note ? record.note : '我替你记着呢。'}`,
        title: `${record.title}快到啦`,
        body: `${when}（${occ.nextDate}）`,
      });
    }
  }

  // 3) 早晨问候
  if (c.preferences.morning && p.minutes >= 7 * 60 && p.minutes < 11 * 60) {
    const key = `morning:${p.dayKey}`;
    addEvent({
      id: newId('pro'),
      kind: 'morning',
      dedupeKey: key,
      message: `早安呀，${owner?.name || '我'}已经醒啦。今天也一起慢慢来，有什么想做的可以先告诉我。`,
      title: `${owner?.name || '它'}跟你说早安`,
      body: '今天也一起慢慢来。',
    });
  }

  // 4) 对旧事的轻量回访（只回访至少 12 小时前、且 7 天内没回访过的日常了解）
  if (c.preferences.memoryFollowup) {
    const facts = Array.isArray(owner?.memory?.facts) ? owner.memory.facts : [];
    let candidate = null;
    for (const fact of facts) {
      if (!fact || typeof fact.text !== 'string' || fact.text.trim().length < 3) continue;
      if (isSensitiveOwnerFact(fact.text) || looksLikePromptInjection(fact.text)) continue;
      const ts = Date.parse(fact.updatedAt || fact.ts || '');
      if (!Number.isFinite(ts) || nowMs - ts < 12 * 60 * 60 * 1000) continue;
      const last = Date.parse(c.followedFacts[fact.id] || '');
      if (Number.isFinite(last) && nowMs - last < 7 * DAY_MS) continue;
      candidate = fact;
      break;
    }
    if (candidate) {
      const key = `followup:${p.dayKey}`;
      if (!c.deliveries[key]) {
        const snippet = clipText(candidate.text, 42);
        addEvent({
          id: newId('pro'),
          kind: 'memoryFollowup',
          dedupeKey: key,
          message: `忽然想起你说过「${snippet}」，后来怎么样了？`,
          title: '它想起一件事',
          body: '后来怎么样了？',
        });
        c.followedFacts[candidate.id] = nowIso;
      }
    }
  }

  // 5) 晚间小结
  if (c.preferences.evening && p.minutes >= 20 * 60) {
    const key = `evening:${p.dayKey}`;
    if (!c.deliveries[key]) {
      const summary = buildDailySummary({ owner, chatLog, companion: c, spaces, nowMs });
      c.dailySummary = summary;
      addEvent({
        id: newId('pro'),
        kind: 'evening',
        dedupeKey: key,
        message: `今天的小结：${summary.text}`,
        title: `${owner?.name || '它'}的今日小结`,
        body: summary.text,
      });
    }
  }

  return events;
}

function clipText(text, maxChars) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1))}…`;
}

/**
 * 解析「提醒我……」自然语言；返回 null 表示普通聊天，不拦截。
 */
export function parseReminderIntent(text, nowMs = Date.now()) {
  let raw = stripUnsafeChars(String(text || '')).trim();
  if (!raw) return null;
  raw = raw.replace(/^[^，,：:]{1,16}[，,：:]\s*/, (m) => (/提醒|记得|叫我/.test(m) ? m : ''));
  const prefix = raw.match(/^(?:请|麻烦)?(?:你)?(?:记得)?(?:提醒我|帮我提醒|提醒一下我|定个提醒|设个提醒|叫我)[：:，,\s]*(.*)$/);
  if (!prefix) return null;
  let body = (prefix[1] || '').trim();
  if (!body || /^(?:一下|吧|吗|呀|啊)?[？?。!！]*$/.test(body)) {
    return { needsTime: true, text: '', message: '好呀，要我什么时候提醒你？可以这样说：「提醒我明天上午9点开会」，或者到首页右上角「手账」里直接添加提醒。' };
  }
  const p = shanghaiParts(nowMs);
  let repeat = 'none';
  if (/每天|天天/.test(body)) repeat = 'daily';
  else if (/每周|每星期|每礼拜/.test(body)) repeat = 'weekly';
  body = body.replace(/每天|天天|每周|每星期|每礼拜/g, ' ');

  let dueMs = null;
  let matchedTime = '';
  const relative = body.match(/(半|\d+)\s*(分钟|小时|天)后/);
  if (relative) {
    matchedTime = relative[0];
    const n = relative[1] === '半' ? 0.5 : Number(relative[1]);
    const unitMs = relative[2] === '分钟' ? 60 * 1000 : relative[2] === '小时' ? 60 * 60 * 1000 : DAY_MS;
    dueMs = nowMs + n * unitMs;
  } else {
    const dateWord = body.match(/今天|明天|后天|大后天/);
    const periodWord = body.match(/凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里/);
    const timeMatch = body.match(/(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(?:(半)|(\d{1,2})\s*分?)?)/);
    if (timeMatch) {
      matchedTime = [dateWord?.[0], periodWord?.[0], timeMatch[0]].filter(Boolean).join('');
      let hour = Number(timeMatch[1]);
      let minute = timeMatch[3] ? 30 : Number(timeMatch[2] || timeMatch[4] || 0);
      if (hour > 23 || minute > 59) return { needsTime: true, text: body, message: '这个时间我没看懂，能换成「明天上午9点」这样的说法吗？' };
      const period = periodWord?.[0] || '';
      if (period === '下午' || period === '傍晚' || period === '晚上' || period === '夜里') {
        if (hour < 12) hour += 12;
      } else if (period === '中午') {
        if (hour < 11) hour += 12;
      } else if (period === '凌晨' && hour === 12) {
        hour = 0;
      }
      let dayOffset = 0;
      if (dateWord) {
        dayOffset = dateWord[0] === '今天' ? 0 : dateWord[0] === '明天' ? 1 : dateWord[0] === '后天' ? 2 : 3;
      }
      let due = Date.UTC(p.year, p.month - 1, p.day + dayOffset, hour - 8, minute, 0);
      if (!dateWord && due <= nowMs) due += DAY_MS;
      dueMs = due;
    }
  }

  let content = body;
  if (matchedTime) content = content.replace(matchedTime, ' ');
  if (dateWordText(matchedTime)) content = content.replace(dateWordText(matchedTime), ' ');
  // 清掉时间附近残留的日期/时段词与连接词
  content = content
    .replace(/今天|明天|后天|大后天|凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里/g, ' ')
    .replace(/^(?:记得|要|去|一下|在|于|到)+/g, ' ')
    .replace(/(?:的时候|时|要|去|记得)+$/g, ' ')
    .replace(/[，,。.!！?？：:；;\s]+/g, ' ')
    .trim();
  if (!matchedTime || !Number.isFinite(dueMs)) {
    return { needsTime: true, text: content, message: `好呀，要我什么时候提醒你「${content || '这件事'}」？加上时间更好，比如「提醒我明天上午9点${content || '这件事'}」。` };
  }
  if (dueMs <= nowMs + 5 * 1000) {
    return { needsTime: true, text: content, message: '这个时间已经过去啦，换一个之后的时刻吧。' };
  }
  if (dueMs > nowMs + 366 * DAY_MS) {
    return { needsTime: true, text: content, message: '提醒时间最远只能定到一年内。' };
  }
  return {
    needsTime: false,
    text: content || '该做这件事啦',
    dueAt: new Date(dueMs).toISOString(),
    repeat,
  };
}

function dateWordText(matched) {
  const m = String(matched || '').match(/今天|明天|后天|大后天/);
  return m ? m[0] : '';
}
