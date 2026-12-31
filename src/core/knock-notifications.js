import { clipChars, sanitizeOneLine } from './moderation.js';

/**
 * 敲门提醒：别人来房主的房间串门/敲门时，给房主写一条站内提醒。
 * - 发生在串门开始时（不是聊完才写回执），保证房主能及时在通知栏 / App 图标看到；
 * - 只带公开的访客宠物名片与房间名，不带聊天内容；
 * - 每个用户只保留最近 50 条，由存储层裁剪。
 */
export const KNOCK_RETENTION = 50;
export const KNOCK_STATE_LIMIT = 20;

export function buildKnockNotification({
  visitId,
  hostUserId,
  visitorUserId,
  visitorAgent,
  roomId,
  roomName,
  createdAt,
}) {
  const visitorName = sanitizeOneLine(visitorAgent?.name || '朋友', 24) || '朋友';
  const visitorAvatar =
    typeof visitorAgent?.avatar === 'string' && visitorAgent.avatar ? visitorAgent.avatar.slice(0, 16) : '🤖';
  const cleanRoomName = sanitizeOneLine(roomName || '房间', 60) || '房间';
  const at = createdAt || new Date().toISOString();
  const safeVisitId = clipChars(String(visitId || ''), 80) || `v_${Date.now()}`;
  return {
    id: `knock:${safeVisitId}`,
    userId: hostUserId,
    type: 'knock',
    visitId: safeVisitId,
    visitorUserId: visitorUserId || '',
    visitorName,
    visitorAvatar,
    roomId: clipChars(String(roomId || ''), 120),
    roomName: cleanRoomName,
    title: `${visitorAvatar} ${visitorName}来敲门啦`,
    body: `${visitorName}来「${cleanRoomName}」串门了，快去看看吧`,
    createdAt: at,
    readAt: null,
  };
}

/** 写入一条房主敲门提醒；失败不影响串门主流程。 */
export async function notifyHostKnock(userStore, payload) {
  if (!userStore || typeof userStore.insertKnockNotification !== 'function') return null;
  if (!payload || !payload.hostUserId || payload.hostUserId === payload.visitorUserId) return null;
  let row;
  try {
    row = buildKnockNotification(payload);
  } catch {
    return null;
  }
  try {
    await userStore.insertKnockNotification(row);
  } catch {
    // 提醒写入失败不能阻断串门
  }
  return row;
}

export function parseKnockRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    type: row.type || 'knock',
    visitId: row.visitId !== undefined ? row.visitId : row.visit_id || '',
    visitorName: row.visitorName !== undefined ? row.visitorName : row.visitor_name || '朋友',
    visitorAvatar:
      row.visitorAvatar !== undefined
        ? row.visitorAvatar
        : row.visitor_avatar || (typeof row.visitorAvatar === 'string' ? row.visitorAvatar : '🤖'),
    roomId: row.roomId !== undefined ? row.roomId : row.room_id || '',
    roomName: row.roomName !== undefined ? row.roomName : row.room_name || '房间',
    title: row.title || '有人来敲门啦',
    body: row.body || '',
    createdAt: row.createdAt !== undefined ? row.createdAt : row.created_at || '',
    readAt: row.readAt !== undefined ? row.readAt : row.read_at || null,
  };
}

export function publicKnockNotification(row) {
  const parsed = parseKnockRow(row);
  if (!parsed) return null;
  const title = sanitizeOneLine(parsed.title, 80) || '有人来敲门啦';
  const body = sanitizeOneLine(parsed.body, 140);
  return {
    ...parsed,
    visitorName: sanitizeOneLine(parsed.visitorName, 24) || '朋友',
    visitorAvatar: typeof parsed.visitorAvatar === 'string' && parsed.visitorAvatar ? parsed.visitorAvatar.slice(0, 16) : '🤖',
    roomName: sanitizeOneLine(parsed.roomName, 60) || '房间',
    title,
    body,
    unread: !parsed.readAt,
  };
}

export async function listPublicKnockNotifications(userStore, userId, limit = KNOCK_STATE_LIMIT) {
  if (!userStore || typeof userStore.listKnockNotifications !== 'function') return [];
  try {
    const rows = await userStore.listKnockNotifications(userId, limit);
    return (Array.isArray(rows) ? rows : []).map(publicKnockNotification).filter(Boolean);
  } catch {
    return [];
  }
}

export async function countUnreadKnockNotifications(userStore, userId) {
  if (!userStore || typeof userStore.countUnreadKnockNotifications !== 'function') return 0;
  try {
    return Math.max(0, Number(await userStore.countUnreadKnockNotifications(userId)) || 0);
  } catch {
    return 0;
  }
}

export function isValidDeviceToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{24,128}$/.test(token);
}

export function normalizeDevicePlatform(platform) {
  const value = String(platform || '').trim().toLowerCase();
  return ['android', 'ios', 'web'].includes(value) ? value : 'android';
}
