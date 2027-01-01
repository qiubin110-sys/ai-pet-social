import { randomHex } from '../core/auth.js';

/**
 * Cloudflare D1 用户/会话/状态存储。
 * 只使用 D1 的 prepare/bind API，不依赖 Node 内置模块，可在 Worker 中运行。
 */
export class D1UserStore {
  constructor(db) {
    this.db = db;
  }

  async findUserByUsername(username) {
    return this.db
      .prepare('SELECT id, username, password_hash AS passwordHash, created_at AS createdAt, last_login_at AS lastLoginAt FROM users WHERE username = ?')
      .bind(username)
      .first();
  }

  async findUserById(id) {
    return this.db
      .prepare('SELECT id, username, password_hash AS passwordHash, created_at AS createdAt, last_login_at AS lastLoginAt FROM users WHERE id = ?')
      .bind(id)
      .first();
  }

  async createUser({ username, passwordHash, invite = null }) {
    const existing = await this.findUserByUsername(username);
    if (existing) {
      const err = new Error('这个用户名已经被注册了');
      err.code = 'USERNAME_TAKEN';
      throw err;
    }
    const now = new Date().toISOString();
    const user = {
      id: `usr_${randomHex(8)}`,
      username,
      passwordHash,
      createdAt: now,
      lastLoginAt: now,
    };
    const insertUser = this.db
      .prepare('INSERT INTO users (id, username, password_hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)')
      .bind(user.id, user.username, user.passwordHash, user.createdAt, user.lastLoginAt);
    try {
      if (invite && invite.code) {
        // 注册、邀请绑定与次数递增同批提交；调用方已持有该邀请码的互斥锁，避免并发超发
        const batch = [
          insertUser,
          this.db
            .prepare('INSERT INTO invite_bindings (invitee_user_id, inviter_user_id, invite_code, bound_at) VALUES (?, ?, ?, ?)')
            .bind(user.id, invite.inviterUserId, invite.code, now),
          this.db
            .prepare('UPDATE invite_codes SET used_count = used_count + 1 WHERE code = ? AND active = 1 AND used_count < max_uses')
            .bind(invite.code),
        ];
        if (typeof this.db.batch === 'function') {
          await this.db.batch(batch);
        } else {
          for (const statement of batch) await statement.run();
        }
      } else {
        await insertUser.run();
      }
    } catch (err) {
      if (/UNIQUE|constraint/i.test(String(err && err.message))) {
        const e = new Error('这个用户名已经被注册了');
        e.code = 'USERNAME_TAKEN';
        throw e;
      }
      throw err;
    }
    return user;
  }

  async findInviteCodeByCode(code) {
    return this.db
      .prepare(
        'SELECT code, owner_user_id AS ownerUserId, max_uses AS maxUses, used_count AS usedCount, active, expires_at AS expiresAt, created_at AS createdAt ' +
          'FROM invite_codes WHERE code = ?',
      )
      .bind(code)
      .first();
  }

  async findInviteCodeByOwner(ownerUserId) {
    return this.db
      .prepare(
        'SELECT code, owner_user_id AS ownerUserId, max_uses AS maxUses, used_count AS usedCount, active, expires_at AS expiresAt, created_at AS createdAt ' +
          'FROM invite_codes WHERE owner_user_id = ?',
      )
      .bind(ownerUserId)
      .first();
  }

  async createInviteCode({ code, ownerUserId, maxUses, createdAt }) {
    await this.db
      .prepare('INSERT INTO invite_codes (code, owner_user_id, max_uses, used_count, active, expires_at, created_at) VALUES (?, ?, ?, 0, 1, NULL, ?)')
      .bind(code, ownerUserId, maxUses, createdAt)
      .run();
  }

  async getInviteBinding(inviteeUserId) {
    return this.db
      .prepare('SELECT invitee_user_id AS inviteeUserId, inviter_user_id AS inviterUserId, invite_code AS inviteCode, bound_at AS boundAt FROM invite_bindings WHERE invitee_user_id = ?')
      .bind(inviteeUserId)
      .first();
  }

  async touchLogin(userId) {
    const now = new Date().toISOString();
    await this.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now, userId).run();
    const user = await this.findUserById(userId);
    if (user) user.lastLoginAt = now;
    return user;
  }

  async createSession({ userId, tokenHash, expiresAt }) {
    const now = new Date().toISOString();
    await this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
    await this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(tokenHash, userId, now, new Date(expiresAt).toISOString())
      .run();
  }

  async findSession(tokenHash) {
    const session = await this.db
      .prepare('SELECT token_hash AS tokenHash, user_id AS userId, created_at AS createdAt, expires_at AS expiresAt FROM sessions WHERE token_hash = ?')
      .bind(tokenHash)
      .first();
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= Date.now()) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return session;
  }

  async deleteSession(tokenHash) {
    await this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }

  async loadUserState(userId) {
    const row = await this.db
      .prepare('SELECT state_json AS stateJson FROM user_states WHERE user_id = ?')
      .bind(userId)
      .first();
    if (!row || !row.stateJson) return null;
    try {
      return JSON.parse(row.stateJson);
    } catch {
      return null;
    }
  }

  async saveUserState(userId, state) {
    const json = JSON.stringify(state);
    const now = new Date().toISOString();
    await this.db
      .prepare(
        'INSERT INTO user_states (user_id, state_json, updated_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT(user_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at',
      )
      .bind(userId, json, now)
      .run();
  }

  /** 跨用户房间目录：读取除当前用户以外其他用户的状态（按最近更新排序） */
  async listOtherStates(excludeUserId, limit = 80) {
    const res = await this.db
      .prepare(
        'SELECT user_id AS userId, state_json AS stateJson, updated_at AS updatedAt ' +
          'FROM user_states WHERE user_id != ? ORDER BY updated_at DESC LIMIT ?',
      )
      .bind(excludeUserId, Math.max(1, Math.min(200, Number(limit) || 80)))
      .all();
    return (res && res.results) || [];
  }

  async getControl(userId) {
    const row = await this.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .bind(`control:${userId}`)
      .first();
    if (!row || !row.value) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  }

  async setControl(userId, control) {
    await this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind(`control:${userId}`, JSON.stringify(control))
      .run();
  }

  async clearControl(userId) {
    await this.db.prepare('DELETE FROM meta WHERE key = ?').bind(`control:${userId}`).run();
  }

  /** 轻量用户级互斥锁（存 meta 表，带过期时间）：避免串门进行中聊天/重置把状态覆盖。 */
  async acquireLock(userId, ttlMs = 180000) {
    const key = `lock:${userId}`;
    const now = Date.now();
    const value = JSON.stringify({ ts: now, until: now + ttlMs });
    const first = await this.db
      .prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)')
      .bind(key, value)
      .run();
    if (first.meta && first.meta.changes === 1) return true;
    const row = await this.db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
    if (!row || !row.value) return false;
    let existing = null;
    try {
      existing = JSON.parse(row.value);
    } catch {
      existing = null;
    }
    if (existing && Number(existing.until) > now) return false;
    const removed = await this.db
      .prepare('DELETE FROM meta WHERE key = ? AND value = ?')
      .bind(key, row.value)
      .run();
    if (!removed.meta || removed.meta.changes !== 1) return false;
    const retry = await this.db
      .prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)')
      .bind(key, value)
      .run();
    return Boolean(retry.meta && retry.meta.changes === 1);
  }

  async releaseLock(userId) {
    await this.db.prepare('DELETE FROM meta WHERE key = ?').bind(`lock:${userId}`).run();
  }

  async consumeQuota(userId, field, limit) {
    const day = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await this.db
      .prepare('INSERT INTO usage_daily (user_id, day, chat_count, room_turns) VALUES (?, ?, 0, 0) ON CONFLICT(user_id, day) DO NOTHING')
      .bind(userId, day)
      .run();
    const row = await this.db
      .prepare('SELECT chat_count AS chatCount, room_turns AS roomTurns FROM usage_daily WHERE user_id = ? AND day = ?')
      .bind(userId, day)
      .first();
    const current = Number(row ? row[field] : 0) || 0;
    if (current >= limit) return false;
    const column = field === 'chatCount' ? 'chat_count' : 'room_turns';
    await this.db
      .prepare(`UPDATE usage_daily SET ${column} = ${column} + 1 WHERE user_id = ? AND day = ?`)
      .bind(userId, day)
      .run();
    return true;
  }

  /** 写入一条串门回执（按 id 幂等），并把该用户回执裁剪到最近 30 条 */
  async insertVisitReceipt(row) {
    const viewerUserId = row.viewerUserId || row.viewer_user_id;
    const hostUserId = row.hostUserId || row.host_user_id;
    const visitorUserId = row.visitorUserId || row.visitor_user_id;
    const summaryJson = row.summaryJson !== undefined ? row.summaryJson : row.summary_json || '{}';
    const notesJson = row.notesJson !== undefined ? row.notesJson : row.notes_json || '[]';
    const createdAt = row.createdAt || row.created_at || new Date().toISOString();
    await this.db
      .prepare(
        'INSERT OR IGNORE INTO room_visits ' +
          '(id, host_user_id, visitor_user_id, viewer_user_id, visitor_agent_name, visitor_agent_avatar, room_id, room_name, summary_json, notes_json, created_at, read_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        row.id,
        hostUserId,
        visitorUserId,
        viewerUserId,
        row.visitorAgentName || row.visitor_agent_name || '',
        row.visitorAgentAvatar || row.visitor_agent_avatar || '',
        row.roomId || row.room_id || '',
        row.roomName || row.room_name || '',
        typeof summaryJson === 'string' ? summaryJson : JSON.stringify(summaryJson),
        typeof notesJson === 'string' ? notesJson : JSON.stringify(notesJson),
        createdAt,
        row.readAt || row.read_at || null,
      )
      .run();
    await this.trimVisits(viewerUserId, 30);
  }

  async trimVisits(viewerUserId, keep = 30) {
    const res = await this.db
      .prepare(
        'SELECT id FROM room_visits WHERE viewer_user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET ?',
      )
      .bind(viewerUserId, Math.max(0, keep))
      .all();
    const extra = (res && res.results) || [];
    for (const item of extra) {
      await this.db.prepare('DELETE FROM room_visits WHERE id = ?').bind(item.id).run();
    }
  }

  async listVisits(viewerUserId, limit = 20) {
    const res = await this.db
      .prepare(
        'SELECT id, host_user_id AS hostUserId, visitor_user_id AS visitorUserId, viewer_user_id AS viewerUserId, ' +
          'visitor_agent_name AS visitorAgentName, visitor_agent_avatar AS visitorAgentAvatar, ' +
          'room_id AS roomId, room_name AS roomName, summary_json AS summaryJson, notes_json AS notesJson, ' +
          'created_at AS createdAt, read_at AS readAt ' +
          'FROM room_visits WHERE viewer_user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .bind(viewerUserId, Math.max(1, Math.min(50, Number(limit) || 20)))
      .all();
    return (res && res.results) || [];
  }

  /** 标记回执已读：只能操作属于自己的回执，不存在或不属于当前用户返回 null */
  async markVisitRead(id, viewerUserId) {
    const row = await this.db
      .prepare(
        'SELECT id, host_user_id AS hostUserId, visitor_user_id AS visitorUserId, viewer_user_id AS viewerUserId, ' +
          'visitor_agent_name AS visitorAgentName, visitor_agent_avatar AS visitorAgentAvatar, ' +
          'room_id AS roomId, room_name AS roomName, summary_json AS summaryJson, notes_json AS notesJson, ' +
          'created_at AS createdAt, read_at AS readAt ' +
          'FROM room_visits WHERE id = ?',
      )
      .bind(id)
      .first();
    if (!row || row.viewerUserId !== viewerUserId) return null;
    if (!row.readAt) {
      const now = new Date().toISOString();
      await this.db
        .prepare('UPDATE room_visits SET read_at = ? WHERE id = ? AND viewer_user_id = ?')
        .bind(now, id, viewerUserId)
        .run();
      row.readAt = now;
    }
    return row;
  }

  /* ================= 敲门提醒（Cloudflare D1 knock_notifications） ================= */

  async insertKnockNotification(row) {
    if (!row || !row.id || !row.userId) return;
    const createdAt = row.createdAt || new Date().toISOString();
    await this.db
      .prepare(
        'INSERT OR IGNORE INTO knock_notifications ' +
          '(id, user_id, type, visitor_user_id, visitor_name, visitor_agent_avatar, room_id, room_name, visit_id, title, body, created_at, read_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        row.id,
        row.userId,
        row.type || 'knock',
        row.visitorUserId || '',
        row.visitorName || '',
        row.visitorAvatar || '',
        row.roomId || '',
        row.roomName || '',
        row.visitId || '',
        row.title || '有人来敲门啦',
        row.body || '',
        createdAt,
        row.readAt || null,
      )
      .run();
    const res = await this.db
      .prepare(
        'SELECT id FROM knock_notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET ?',
      )
      .bind(row.userId, 50)
      .all();
    const extra = (res && res.results) || [];
    for (const item of extra) {
      await this.db.prepare('DELETE FROM knock_notifications WHERE id = ? AND user_id = ?').bind(item.id, row.userId).run();
    }
  }

  async listKnockNotifications(userId, limit = 20) {
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    const res = await this.db
      .prepare(
        'SELECT id, user_id AS userId, type, visitor_user_id AS visitorUserId, visitor_name AS visitorName, ' +
          'visitor_agent_avatar AS visitorAvatar, room_id AS roomId, room_name AS roomName, visit_id AS visitId, ' +
          'title, body, created_at AS createdAt, read_at AS readAt ' +
          'FROM knock_notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .bind(userId, max)
      .all();
    return (res && res.results) || [];
  }

  async listUnreadKnockNotifications(userId, limit = 10) {
    const max = Math.max(1, Math.min(50, Number(limit) || 10));
    const res = await this.db
      .prepare(
        'SELECT id, user_id AS userId, type, visitor_user_id AS visitorUserId, visitor_name AS visitorName, ' +
          'visitor_agent_avatar AS visitorAvatar, room_id AS roomId, room_name AS roomName, visit_id AS visitId, ' +
          'title, body, created_at AS createdAt, read_at AS readAt ' +
          'FROM knock_notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .bind(userId, max)
      .all();
    return (res && res.results) || [];
  }

  async countUnreadKnockNotifications(userId) {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS count FROM knock_notifications WHERE user_id = ? AND read_at IS NULL')
      .bind(userId)
      .first();
    return Number(row && row.count) || 0;
  }

  async markKnockNotificationsRead(userId, ids = null) {
    const now = new Date().toISOString();
    if (Array.isArray(ids) && ids.length) {
      const clean = ids.slice(0, 50).map((id) => String(id || '').slice(0, 120)).filter(Boolean);
      for (const id of clean) {
        await this.db
          .prepare('UPDATE knock_notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL')
          .bind(now, id, userId)
          .run();
      }
    } else {
      await this.db
        .prepare('UPDATE knock_notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
        .bind(now, userId)
        .run();
    }
    return this.countUnreadKnockNotifications(userId);
  }

  async upsertNotificationDevice({ tokenHash, userId, platform = 'android', now = new Date().toISOString() }) {
    if (!tokenHash || !userId) return;
    await this.db
      .prepare(
        'INSERT INTO notification_devices (token_hash, user_id, platform, created_at, last_seen_at, revoked_at) ' +
          'VALUES (?, ?, ?, ?, ?, NULL) ' +
          'ON CONFLICT(token_hash) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, ' +
          'last_seen_at = excluded.last_seen_at, revoked_at = NULL',
      )
      .bind(tokenHash, userId, platform, now, now)
      .run();
  }

  async findNotificationDevice(tokenHash) {
    const row = await this.db
      .prepare(
        'SELECT token_hash AS tokenHash, user_id AS userId, platform, created_at AS createdAt, ' +
          'last_seen_at AS lastSeenAt, revoked_at AS revokedAt FROM notification_devices WHERE token_hash = ?',
      )
      .bind(tokenHash)
      .first();
    if (!row || row.revokedAt) return null;
    return row;
  }

  async touchNotificationDevice(tokenHash) {
    await this.db
      .prepare('UPDATE notification_devices SET last_seen_at = ? WHERE token_hash = ?')
      .bind(new Date().toISOString(), tokenHash)
      .run();
  }

  async revokeNotificationDevice(tokenHash, userId) {
    await this.db
      .prepare('UPDATE notification_devices SET revoked_at = ? WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL')
      .bind(new Date().toISOString(), tokenHash, userId)
      .run();
  }

  /* ================= 意见反馈（Cloudflare D1 feedback 表） ================= */

  async countFeedbackForDay(userId, day) {
    if (!userId || !day) return 0;
    const row = await this.db
      .prepare('SELECT COUNT(*) AS count FROM feedback WHERE user_id = ? AND day = ?')
      .bind(userId, day)
      .first();
    return Number(row && row.count) || 0;
  }

  async insertFeedback(row) {
    await this.db
      .prepare(
        'INSERT INTO feedback (id, user_id, content, type, status, resolution, page, app_version, platform, environment_json, day, created_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        row.id,
        row.userId,
        row.content,
        row.type || 'bug',
        row.status || 'pending',
        row.resolution || '',
        row.page || '',
        row.appVersion || '',
        row.platform || '',
        row.environmentJson || row.environment_json || '{}',
        row.day || '',
        row.createdAt,
        row.updatedAt || row.createdAt,
      )
      .run();
    return { ...row };
  }

  /** 原子写入并强制单用户每日上限，超出时返回 null（Worker 转成 429）。 */
  async createFeedbackWithDailyLimit(row, dailyLimit = 10) {
    const limitSafe = Math.max(1, Math.floor(Number(dailyLimit) || 10));
    const res = await this.db
      .prepare(
        'INSERT INTO feedback (id, user_id, content, type, status, resolution, page, app_version, platform, environment_json, day, created_at, updated_at) ' +
          'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ' +
          'WHERE (SELECT COUNT(*) FROM feedback WHERE user_id = ? AND day = ?) < ?',
      )
      .bind(
        row.id,
        row.userId,
        row.content,
        row.type || 'bug',
        row.status || 'pending',
        row.resolution || '',
        row.page || '',
        row.appVersion || '',
        row.platform || '',
        row.environmentJson || row.environment_json || '{}',
        row.day || '',
        row.createdAt,
        row.updatedAt || row.createdAt,
        row.userId,
        row.day || '',
        limitSafe,
      )
      .run();
    const changed = Number(res && res.meta && res.meta.changes);
    if (!changed) return null;
    return { ...row };
  }

  async listFeedback(userId, limit = 20) {
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    const res = await this.db
      .prepare(
        'SELECT id, user_id AS userId, content, type, status, resolution, page, app_version AS appVersion, platform, environment_json AS environmentJson, day, ' +
          'created_at AS createdAt, updated_at AS updatedAt ' +
          'FROM feedback WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .bind(userId, max)
      .all();
    return (res && res.results) || [];
  }

  /** 删除自己的反馈：不存在或不属于当前用户返回 null。 */
  async deleteFeedback(id, userId) {
    const row = await this.db
      .prepare(
        'SELECT id, user_id AS userId, content, type, status, resolution, page, app_version AS appVersion, platform, environment_json AS environmentJson, day, ' +
          'created_at AS createdAt, updated_at AS updatedAt FROM feedback WHERE id = ? AND user_id = ?',
      )
      .bind(id, userId)
      .first();
    if (!row || row.userId !== userId) return null;
    await this.db.prepare('DELETE FROM feedback WHERE id = ? AND user_id = ?').bind(id, userId).run();
    return row;
  }

  /** 短窗口频率限制（D1 rate_limits 表）；与 consumeQuota 的每日额度相互独立、叠加生效。 */
  async consumeRateLimit(key, limit, windowMs) {
    const now = Date.now();
    const limitSafe = Math.max(1, Math.floor(Number(limit) || 1));
    const windowSafe = Math.max(1000, Math.floor(Number(windowMs) || 60000));
    const row = await this.db
      .prepare('SELECT count, reset_at AS resetAt FROM rate_limits WHERE key = ?')
      .bind(key)
      .first();
    if (!row || Number(row.resetAt) <= now) {
      await this.db
        .prepare(
          'INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ' +
            'ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at',
        )
        .bind(key, now + windowSafe)
        .run();
      return { allowed: true, remaining: Math.max(0, limitSafe - 1), retryAfterSec: 0 };
    }
    const count = Number(row.count) || 0;
    if (count >= limitSafe) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((Number(row.resetAt) - now) / 1000)),
      };
    }
    await this.db.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
    return { allowed: true, remaining: Math.max(0, limitSafe - count - 1), retryAfterSec: 0 };
  }

  /** 可选语义检索向量表：独立于 user_states.state_json，按用户+记忆 id 存储。 */
  async listMemoryVectors(userId) {
    const res = await this.db
      .prepare('SELECT memory_id, model, dim, vector, updated_at FROM memory_vectors WHERE user_id = ?')
      .bind(userId)
      .all();
    return (res && res.results) || [];
  }

  async upsertMemoryVectors(userId, rows = []) {
    const list = Array.isArray(rows) ? rows.filter((r) => r && r.memoryId && r.vector) : [];
    if (!list.length) return 0;
    const now = new Date().toISOString();
    const stmts = list.map((row) =>
      this.db
        .prepare(
          'INSERT INTO memory_vectors (user_id, memory_id, model, dim, vector, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
            'ON CONFLICT(user_id, memory_id) DO UPDATE SET model = excluded.model, dim = excluded.dim, ' +
            'vector = excluded.vector, updated_at = excluded.updated_at',
        )
        .bind(userId, row.memoryId, String(row.model || ''), Number(row.dim) || 0, String(row.vector || ''), row.updatedAt || now),
    );
    if (typeof this.db.batch === 'function') {
      await this.db.batch(stmts);
    } else {
      for (const stmt of stmts) await stmt.run();
    }
    return list.length;
  }

  async deleteMemoryVectors(userId, memoryIds = []) {
    const ids = Array.isArray(memoryIds) ? memoryIds.filter(Boolean).slice(0, 400) : [];
    if (!ids.length) return 0;
    const placeholders = ids.map(() => '?').join(', ');
    const res = await this.db
      .prepare(`DELETE FROM memory_vectors WHERE user_id = ? AND memory_id IN (${placeholders})`)
      .bind(userId, ...ids)
      .run();
    return Number(res && res.meta && res.meta.changes) || 0;
  }

  async clearMemoryVectors(userId) {
    const res = await this.db.prepare('DELETE FROM memory_vectors WHERE user_id = ?').bind(userId).run();
    return Number(res && res.meta && res.meta.changes) || 0;
  }
}

/** 请求内临时存储：状态来自 D1，写回由 Worker 显式控制。 */
export class MemoryStore {
  constructor(initialState) {
    this.initialState = initialState || null;
    this.latest = this.initialState;
  }

  load() {
    return this.initialState;
  }

  scheduleSave(getData) {
    // 只保留最新快照；真正的 D1 写回由 Worker 的 persist 队列负责
    try {
      this.latest = getData();
    } catch {
      // ignore
    }
  }

  flush(getData) {
    if (getData) this.latest = getData;
  }
}
