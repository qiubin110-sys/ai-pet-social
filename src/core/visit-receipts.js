import { clipChars, sanitizeOneLine } from './moderation.js';
import { countUnreadKnockNotifications, listPublicKnockNotifications } from './knock-notifications.js';

/**
 * 串门回执（访客簿 / 带回的纸条 / 朋友页）：
 * - 一场串门给房主和访客各写一条回执，按 visit id 幂等（id = visit:<visitId>:host|visitor）；
 * - 只带摘要、共享笔记和公开名片，不带完整 transcript，不带访客个人记忆；
 * - 每个用户只保留最近 30 条，由存储层裁剪。
 */
export const VISIT_RETENTION = 30;
export const VISIT_STATE_LIMIT = 20;

function safeSummary(summary) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const points = (Array.isArray(s.points) ? s.points : [])
    .slice(0, 12)
    .map((p) => sanitizeOneLine(p, 160))
    .filter(Boolean);
  const shared = (Array.isArray(s.shared) ? s.shared : [])
    .slice(0, 8)
    .map((p) => sanitizeOneLine(p, 60))
    .filter(Boolean);
  return {
    headline: sanitizeOneLine(s.headline || '', 160),
    points,
    shared,
    memory: sanitizeOneLine(s.memory || '', 200),
  };
}

function safeNotes(notes) {
  return (Array.isArray(notes) ? notes : [])
    .slice(0, 12)
    .map((n) => {
      const item = typeof n === 'string' ? { text: n } : n && typeof n === 'object' ? n : null;
      if (!item) return null;
      const text = clipChars(String(item.text || '').trim(), 120);
      if (!text) return null;
      return {
        text,
        byName: sanitizeOneLine(item.byName || item.by || '', 24) || '',
        ts: typeof item.ts === 'string' ? item.ts : '',
      };
    })
    .filter(Boolean);
}

function safeAgentCard(agent, fallbackName = 'AI') {
  return {
    name: sanitizeOneLine(agent?.name || fallbackName, 24) || fallbackName,
    avatar: typeof agent?.avatar === 'string' && agent.avatar ? agent.avatar.slice(0, 16) : '🤖',
  };
}

/** 为一场串门生成两条回执：房主视角一条、访客视角一条。 */
export function buildVisitReceipts({
  visitId,
  hostUserId,
  visitorUserId,
  hostAgent,
  visitorAgent,
  roomId,
  roomName,
  summary,
  notes,
  createdAt,
}) {
  const at = createdAt || new Date().toISOString();
  const baseSummary = safeSummary(summary);
  const hostCard = safeAgentCard(hostAgent, '房主');
  const visitorCard = safeAgentCard(visitorAgent, '访客');
  const summaryJson = JSON.stringify({
    ...baseSummary,
    visitId,
    hostName: hostCard.name,
    hostAvatar: hostCard.avatar,
    visitorName: visitorCard.name,
    visitorAvatar: visitorCard.avatar,
  });
  const notesJson = JSON.stringify(safeNotes(notes));
  const common = {
    hostUserId,
    visitorUserId,
    visitorAgentName: visitorCard.name,
    visitorAgentAvatar: visitorCard.avatar,
    roomId,
    roomName: sanitizeOneLine(roomName || '朋友的房间', 60) || '朋友的房间',
    summaryJson,
    notesJson,
    createdAt: at,
    readAt: null,
  };
  return [
    { id: `visit:${visitId}:host`, viewerUserId: hostUserId, ...common },
    { id: `visit:${visitId}:visitor`, viewerUserId: visitorUserId, ...common },
  ];
}

/** 写回执：失败不影响串门主流程；每条独立 try，幂等由存储层 INSERT OR IGNORE 保证。 */
export async function writeVisitReceipts(userStore, payload) {
  if (!userStore || typeof userStore.insertVisitReceipt !== 'function') return { written: 0 };
  let rows;
  try {
    rows = buildVisitReceipts(payload);
  } catch {
    return { written: 0 };
  }
  let written = 0;
  for (const row of rows) {
    try {
      await userStore.insertVisitReceipt(row);
      written += 1;
    } catch {
      // 回执写入失败不影响串门结果
    }
  }
  return { written };
}

export function parseVisitRow(row) {
  if (!row) return null;
  const rawSummary = row.summaryJson !== undefined ? row.summaryJson : row.summary_json;
  const rawNotes = row.notesJson !== undefined ? row.notesJson : row.notes_json;
  let summaryObj = {};
  try {
    summaryObj = typeof rawSummary === 'string' ? JSON.parse(rawSummary) : rawSummary || {};
  } catch {
    summaryObj = {};
  }
  let notes = [];
  try {
    const parsed = typeof rawNotes === 'string' ? JSON.parse(rawNotes) : rawNotes || [];
    notes = safeNotes(parsed);
  } catch {
    notes = [];
  }
  const summary = safeSummary(summaryObj);
  return {
    id: row.id,
    hostUserId: row.hostUserId !== undefined ? row.hostUserId : row.host_user_id,
    visitorUserId: row.visitorUserId !== undefined ? row.visitorUserId : row.visitor_user_id,
    viewerUserId: row.viewerUserId !== undefined ? row.viewerUserId : row.viewer_user_id,
    visitorAgentName: row.visitorAgentName !== undefined ? row.visitorAgentName : row.visitor_agent_name,
    visitorAgentAvatar: row.visitorAgentAvatar !== undefined ? row.visitorAgentAvatar : row.visitor_agent_avatar,
    roomId: row.roomId !== undefined ? row.roomId : row.room_id,
    roomName: row.roomName !== undefined ? row.roomName : row.room_name,
    summary,
    hostName: sanitizeOneLine(summaryObj.hostName || '', 24) || '房主',
    hostAvatar: typeof summaryObj.hostAvatar === 'string' && summaryObj.hostAvatar ? summaryObj.hostAvatar.slice(0, 16) : '🤖',
    visitorName: sanitizeOneLine(summaryObj.visitorName || row.visitorAgentName || '', 24) || '访客',
    visitorAvatar:
      typeof summaryObj.visitorAvatar === 'string' && summaryObj.visitorAvatar
        ? summaryObj.visitorAvatar.slice(0, 16)
        : typeof (row.visitorAgentAvatar || row.visitor_agent_avatar) === 'string'
          ? row.visitorAgentAvatar || row.visitor_agent_avatar
          : '🤖',
    visitId: typeof summaryObj.visitId === 'string' ? summaryObj.visitId : '',
    notes,
    createdAt: row.createdAt !== undefined ? row.createdAt : row.created_at,
    readAt: row.readAt !== undefined ? row.readAt : row.read_at || null,
  };
}

/** 转成给前端的状态项：区分房主视角/访客视角，不含 transcript 与个人记忆。 */
export function publicVisit(row, viewerUserId) {
  const parsed = parseVisitRow(row);
  if (!parsed) return null;
  const isHost = parsed.hostUserId === viewerUserId && parsed.viewerUserId === viewerUserId;
  const role = isHost ? 'host' : parsed.visitorUserId === viewerUserId ? 'visitor' : null;
  if (!role) return null;
  const friendId = isHost ? parsed.visitorUserId : parsed.hostUserId;
  return {
    id: parsed.id,
    role,
    visitId: parsed.visitId,
    roomId: parsed.roomId,
    roomName: parsed.roomName,
    hostName: parsed.hostName,
    hostAvatar: parsed.hostAvatar,
    visitorName: parsed.visitorName,
    visitorAvatar: parsed.visitorAvatar,
    friendId,
    friendName: isHost ? parsed.visitorName : parsed.hostName,
    friendAvatar: isHost ? parsed.visitorAvatar : parsed.hostAvatar,
    summary: parsed.summary,
    notes: parsed.notes,
    createdAt: parsed.createdAt,
    readAt: parsed.readAt,
    unread: !parsed.readAt,
  };
}

export async function listPublicVisits(userStore, viewerUserId, limit = VISIT_STATE_LIMIT) {
  if (!userStore || typeof userStore.listVisits !== 'function') return [];
  try {
    const rows = await userStore.listVisits(viewerUserId, limit);
    return (Array.isArray(rows) ? rows : [])
      .map((r) => publicVisit(r, viewerUserId))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** 统一的「当前用户 state + 最近 20 条回执」响应包装，登录/设置/状态接口共用 */
export async function stateWithVisits(snapshot, userStore, userId, limit = VISIT_STATE_LIMIT) {
  const visits = await listPublicVisits(userStore, userId, limit);
  const [notifications, knockUnread] = await Promise.all([
    listPublicKnockNotifications(userStore, userId, 20),
    countUnreadKnockNotifications(userStore, userId),
  ]);
  return { ...snapshot, visits, notifications, knockUnread };
}
