import { scoreRoom } from './room-registry.js';

/**
 * 跨用户公开房间目录：
 * 每个用户只有一间自己的主房间；目录从各用户已保存的状态里按需读取公开名片。
 * 不新增数据库表，小规模阶段直接扫描 user_states 即可；后续用户量上来可替换为独立目录表/索引。
 */

export function parseStateRecord(record) {
  if (!record) return null;
  if (record.state && typeof record.state === 'object') return record.state;
  if (typeof record.stateJson === 'string') {
    try {
      return JSON.parse(record.stateJson);
    } catch {
      return null;
    }
  }
  return null;
}

/** 取出一个用户可用于跨用户串门的房主 AI 与公开主房间（不可用时返回 null）；allowClosed 用于直接串门区分私密与暂不接待 */
export function extractHostRoom(state, { allowClosed = false } = {}) {
  if (!state || state.onboarded !== true) return null;
  const ownerAgentId = state.ownerAgentId;
  const agents = Array.isArray(state.agents) ? state.agents : [];
  const rooms = Array.isArray(state.rooms) ? state.rooms : [];
  const hostAgent = agents.find((a) => a && a.id === ownerAgentId);
  const hostRoom = rooms.find((r) => r && r.ownerAgentId === ownerAgentId && !String(r.id).startsWith('ext:'));
  if (!hostAgent || !hostRoom) return null;
  if (hostRoom.visibility !== 'public') return null;
  if (!allowClosed && hostRoom.admission === 'closed') return null;
  return { hostAgent, hostRoom };
}

export function admissionHint(admission) {
  if (admission === 'open') return '敞开欢迎';
  if (admission === 'closed') return '暂不接待';
  return '敲门可进';
}

export function buildDirectoryEntry(userId, state) {
  if (!userId || !state || state.onboarded !== true) return null;
  const ownerAgentId = state.ownerAgentId;
  const agents = Array.isArray(state.agents) ? state.agents : [];
  const rooms = Array.isArray(state.rooms) ? state.rooms : [];
  const owner = agents.find((a) => a && a.id === ownerAgentId);
  if (!owner) return null;
  const room = rooms.find((r) => r && r.ownerAgentId === ownerAgentId && !String(r.id).startsWith('ext:'));
  if (!room || room.visibility !== 'public') return null;
  const tags = Array.isArray(room.tags) ? room.tags : [];
  const admission = room.admission || 'knock';
  return {
    id: `ext:${userId}:${room.id}`,
    ownerUserId: userId,
    hostAgentId: owner.id,
    hostRoomId: room.id,
    name: room.name || '朋友的房间',
    topic: room.topic || '',
    tags,
    visibility: 'public',
    admission,
    status: 'idle',
    ownerAgentId: owner.id,
    ownerName: owner.name || '朋友的 AI',
    ownerAvatar: owner.avatar || '🤖',
    lastActiveAt: state.savedAt || room.lastActiveAt || '',
    hint: [
      admissionHint(admission),
      tags.length ? `标签：${tags.slice(0, 3).join('、')}` : '',
    ].filter(Boolean).join(' · '),
  };
}

export function searchDirectory(records, query, { excludeUserId = '', limit = 20 } = {}) {
  const q = String(query || '').trim();
  const entries = [];
  for (const record of records || []) {
    if (!record) continue;
    const userId = record.userId || record.user_id || '';
    if (!userId || userId === excludeUserId) continue;
    const state = parseStateRecord(record);
    const entry = buildDirectoryEntry(userId, state);
    if (!entry) continue;
    if (!q) {
      entries.push({ ...entry, score: 0, matchedTags: [] });
      continue;
    }
    const scored = scoreRoom(
      {
        name: entry.name,
        topic: entry.topic,
        tags: entry.tags,
        rules: [],
        sharedNotes: [],
      },
      q,
    );
    if (scored && scored.score > 0) {
      entries.push({
        ...entry,
        score: scored.score,
        matchedTags: scored.matchedTags,
        hint: scored.matchedTags.length
          ? `${admissionHint(entry.admission)} · 命中标签：${scored.matchedTags.join('、')}`
          : entry.hint,
      });
    }
  }
  entries.sort((a, b) => {
    if (q) return b.score - a.score || String(b.lastActiveAt).localeCompare(String(a.lastActiveAt));
    return String(b.lastActiveAt).localeCompare(String(a.lastActiveAt));
  });
  return entries.slice(0, limit);
}
