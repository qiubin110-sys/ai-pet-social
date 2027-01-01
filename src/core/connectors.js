import { newId } from './ids.js';
import { httpError } from './errors.js';
import { requireText, sanitizeOneLine, stripUnsafeChars } from './moderation.js';
import { looksLikePromptInjection } from './prompt-guard.js';

/**
 * 低风险本地连接器：日程、备忘录，以及导出为 .ics / Markdown。
 * 不连接外部账号、不写入第三方服务；导出个人数据属于 L2 动作，由授权层要求逐次确认。
 */
const MAX_EVENTS = 100;
const MAX_NOTES = 100;
const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

function cleanLine(value, field, maxChars, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || String(value).trim() === '')) return '';
  const raw = optional
    ? requireText(value, { field, maxChars, moderation: true, allowEmpty: true })
    : requireText(value, { field, maxChars, moderation: true });
  const clean = sanitizeOneLine(raw, maxChars);
  if (looksLikePromptInjection(clean)) throw httpError(400, `${field}无法保存，请换一种说法`);
  return clean;
}

function cleanBody(value, field, maxChars) {
  const raw = requireText(value, { field, maxChars, moderation: true });
  const clean = stripUnsafeChars(raw).trim();
  if (!clean) throw httpError(400, `${field}不能为空`);
  if (looksLikePromptInjection(clean)) throw httpError(400, `${field}无法保存，请换一种说法`);
  return clean;
}

function parseIso(value, field) {
  const ms = Date.parse(String(value || ''));
  if (!Number.isFinite(ms)) throw httpError(400, `${field}格式不正确`);
  return ms;
}

export function ensureConnectors(raw) {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  c.version = 1;
  c.calendar = Array.isArray(c.calendar) ? c.calendar.filter((e) => e && e.id && e.title && e.startAt) : [];
  c.notes = Array.isArray(c.notes) ? c.notes.filter((n) => n && n.id && n.title) : [];
  return c;
}

export function addCalendarEvent(connectors, input = {}, nowMs = Date.now()) {
  const c = ensureConnectors(connectors);
  if (c.calendar.length >= MAX_EVENTS) throw httpError(400, `日程最多保存 ${MAX_EVENTS} 条`);
  const title = cleanLine(input.title, '日程标题', 60);
  const startMs = parseIso(input.startAt, '开始时间');
  const endMs = input.endAt ? parseIso(input.endAt, '结束时间') : startMs + 60 * 60 * 1000;
  if (endMs < startMs) throw httpError(400, '结束时间不能早于开始时间');
  if (endMs - startMs > 30 * 24 * 60 * 60 * 1000) throw httpError(400, '单个日程不能超过 30 天');
  const note = input.note ? cleanBody(input.note, '日程备注', 200) : '';
  const nowIso = new Date(nowMs).toISOString();
  const record = {
    id: newId('cal'),
    title,
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    note,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  c.calendar.push(record);
  return record;
}

export function deleteCalendarEvent(connectors, id) {
  const c = ensureConnectors(connectors);
  const idx = c.calendar.findIndex((e) => e.id === String(id || '').trim());
  if (idx < 0) throw httpError(404, '日程不存在');
  const [removed] = c.calendar.splice(idx, 1);
  return removed;
}

function cleanTags(tags) {
  if (tags === undefined || tags === null) return [];
  if (!Array.isArray(tags)) throw httpError(400, '标签格式不正确');
  const out = [];
  const seen = new Set();
  for (const raw of tags) {
    if (typeof raw !== 'string') throw httpError(400, '标签格式不正确');
    const clean = cleanLine(raw, '标签', 12, { optional: true });
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 6) break;
  }
  return out;
}

export function addNote(connectors, input = {}, nowMs = Date.now()) {
  const c = ensureConnectors(connectors);
  if (c.notes.length >= MAX_NOTES) throw httpError(400, `备忘录最多保存 ${MAX_NOTES} 条`);
  const title = cleanLine(input.title, '备忘录标题', 40);
  const content = cleanBody(input.content || input.text || '', '备忘录内容', 1000);
  const tags = cleanTags(input.tags);
  const nowIso = new Date(nowMs).toISOString();
  const record = {
    id: newId('note'),
    title,
    content,
    tags,
    pinned: Boolean(input.pinned),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  c.notes.push(record);
  return record;
}

export function updateNote(connectors, input = {}, nowMs = Date.now()) {
  const c = ensureConnectors(connectors);
  const id = String(input.id || '').trim();
  const note = c.notes.find((n) => n.id === id);
  if (!note) throw httpError(404, '备忘录不存在');
  if (input.title !== undefined) note.title = cleanLine(input.title, '备忘录标题', 40);
  if (input.content !== undefined) note.content = cleanBody(input.content, '备忘录内容', 1000);
  if (input.tags !== undefined) note.tags = cleanTags(input.tags);
  if (input.pinned !== undefined) note.pinned = Boolean(input.pinned);
  note.updatedAt = new Date(nowMs).toISOString();
  return note;
}

export function deleteNote(connectors, id) {
  const c = ensureConnectors(connectors);
  const idx = c.notes.findIndex((n) => n.id === String(id || '').trim());
  if (idx < 0) throw httpError(404, '备忘录不存在');
  const [removed] = c.notes.splice(idx, 1);
  return removed;
}

export function buildConnectorsView(connectors, nowMs = Date.now()) {
  const c = ensureConnectors(connectors);
  const calendar = c.calendar
    .slice()
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  const notes = c.notes
    .slice()
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return {
    calendar,
    notes,
    counts: { calendar: calendar.length, notes: notes.length },
    today: shanghaiDay(nowMs),
  };
}

function shanghaiDay(nowMs) {
  const d = new Date(Number(nowMs) + CST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function icsEscape(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function icsUtc(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}${String(d.getUTCSeconds()).padStart(2, '0')}Z`;
}

function icsDate(day) {
  return String(day || '').replace(/-/g, '');
}

function nextYearlyOccurrence(mmdd, nowMs) {
  const m = String(mmdd || '').match(/^(\d{2})-(\d{2})$/);
  if (!m) return '';
  const p = new Date(Number(nowMs) + CST_OFFSET_MS);
  const today = Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
  for (let year = p.getUTCFullYear(); year <= p.getUTCFullYear() + 1; year++) {
    const month = Number(m[1]);
    const day = Math.min(Number(m[2]), new Date(Date.UTC(year, month, 0)).getUTCDate());
    const candidate = Date.UTC(year, month - 1, day);
    if (candidate >= today) return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return '';
}

/**
 * 导出 .ics：包含手动日程、提醒（带 VALARM 提前 0 分钟提醒）和重要日子（全天事件）。
 */
export function buildCalendarIcs({ connectors, companion, owner, nowMs = Date.now() }) {
  const c = ensureConnectors(connectors);
  const comp = companion && typeof companion === 'object' ? companion : { reminders: [], importantDates: [] };
  const stamp = icsUtc(new Date(nowMs).toISOString());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Lianchong//Companion Calendar//ZH',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${icsEscape(`${owner?.name || '连宠'}的日程`)}`,
  ];
  for (const ev of c.calendar) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${icsEscape(ev.id)}@lianchong.local`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${icsUtc(ev.startAt)}`);
    lines.push(`DTEND:${icsUtc(ev.endAt)}`);
    lines.push(`SUMMARY:${icsEscape(ev.title)}`);
    if (ev.note) lines.push(`DESCRIPTION:${icsEscape(ev.note)}`);
    lines.push('END:VEVENT');
  }
  for (const reminder of Array.isArray(comp.reminders) ? comp.reminders : []) {
    if (!reminder || reminder.status !== 'pending' || !reminder.dueAt) continue;
    const startMs = Date.parse(reminder.dueAt);
    if (!Number.isFinite(startMs)) continue;
    const endIso = new Date(startMs + 15 * 60 * 1000).toISOString();
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${icsEscape(reminder.id)}@lianchong.local`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${icsUtc(reminder.dueAt)}`);
    lines.push(`DTEND:${icsUtc(endIso)}`);
    lines.push(`SUMMARY:${icsEscape(`提醒：${reminder.text}`)}`);
    if (reminder.repeat === 'daily') lines.push('RRULE:FREQ=DAILY');
    else if (reminder.repeat === 'weekly') lines.push('RRULE:FREQ=WEEKLY');
    lines.push('BEGIN:VALARM');
    lines.push('TRIGGER:-PT0M');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${icsEscape(reminder.text)}`);
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }
  for (const item of Array.isArray(comp.importantDates) ? comp.importantDates : []) {
    if (!item || !item.title || !item.date) continue;
    let day = '';
    let yearly = false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
      day = item.date;
    } else if (/^\d{2}-\d{2}$/.test(item.date)) {
      day = nextYearlyOccurrence(item.date, nowMs);
      yearly = true;
    }
    if (!day) continue;
    const nextDay = new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${icsEscape(item.id)}@lianchong.local`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART;VALUE=DATE:${icsDate(day)}`);
    lines.push(`DTEND;VALUE=DATE:${icsDate(nextDay)}`);
    lines.push(`SUMMARY:${icsEscape(item.title)}`);
    if (item.note) lines.push(`DESCRIPTION:${icsEscape(item.note)}`);
    if (yearly) lines.push('RRULE:FREQ=YEARLY');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export function buildNotesMarkdown({ connectors, owner, nowMs = Date.now() }) {
  const c = ensureConnectors(connectors);
  const stamp = new Date(nowMs).toISOString();
  const out = [`# ${owner?.name || '连宠'}的备忘录`, '', `导出时间：${stamp}`, ''];
  if (!c.notes.length) {
    out.push('_还没有备忘录_');
    return out.join('\n');
  }
  for (const note of c.notes) {
    out.push(`## ${note.title}`);
    if (note.tags && note.tags.length) out.push(`标签：${note.tags.map((t) => `#${t}`).join(' ')}`);
    out.push(`更新时间：${note.updatedAt}`, '', note.content, '');
  }
  return out.join('\n');
}
