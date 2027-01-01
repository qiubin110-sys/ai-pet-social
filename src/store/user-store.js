import fs from 'node:fs';
import path from 'node:path';
import { randomHex } from '../core/auth.js';
import { JsonStore } from './json-store.js';

/**
 * 本地开发用的多用户存储：
 * - data/auth.json：账号、会话哈希（不存明文 Session Token）
 * - data/users/<userId>.json：每个用户一份独立的 AI 宠物状态
 * 与未来 Cloudflare D1 适配层保持相同的账号/会话/状态语义。
 */
export class JsonUserStore {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.authFile = path.join(dataDir, 'auth.json');
    this.invitesFile = path.join(dataDir, 'invites.json');
    this.visitsFile = path.join(dataDir, 'visits.json');
    this.feedbackFile = path.join(dataDir, 'feedback.json');
    this.notificationsFile = path.join(dataDir, 'knock_notifications.json');
    this.devicesFile = path.join(dataDir, 'notification_devices.json');
    this.usersDir = path.join(dataDir, 'users');
    this.legacyStateFile = path.join(dataDir, 'state.json');
    this.auth = { version: 1, users: [], sessions: [], legacyClaimedBy: null };
    this.inviteCodes = [];
    this.inviteBindings = [];
    this.visits = [];
    this.feedback = [];
    this.knockNotifications = [];
    this.notificationDevices = [];
    this.loadAuth();
    this.loadInvites();
    this.loadVisits();
    this.loadFeedback();
    this.loadKnockNotifications();
    this.loadNotificationDevices();
  }

  loadKnockNotifications() {
    try {
      if (!fs.existsSync(this.notificationsFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.notificationsFile, 'utf8'));
      this.knockNotifications = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed && parsed.notifications)
          ? parsed.notifications
          : [];
    } catch {
      this.knockNotifications = [];
    }
  }

  saveKnockNotifications() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.notificationsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, notifications: this.knockNotifications }), 'utf8');
    fs.renameSync(tmp, this.notificationsFile);
  }

  loadNotificationDevices() {
    try {
      if (!fs.existsSync(this.devicesFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.devicesFile, 'utf8'));
      this.notificationDevices = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed && parsed.devices)
          ? parsed.devices
          : [];
    } catch {
      this.notificationDevices = [];
    }
  }

  saveNotificationDevices() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.devicesFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, devices: this.notificationDevices }), 'utf8');
    fs.renameSync(tmp, this.devicesFile);
  }

  loadFeedback() {
    try {
      if (!fs.existsSync(this.feedbackFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.feedbackFile, 'utf8'));
      this.feedback = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.feedback) ? parsed.feedback : [];
    } catch {
      this.feedback = [];
    }
  }

  saveFeedback() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.feedbackFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, feedback: this.feedback }), 'utf8');
    fs.renameSync(tmp, this.feedbackFile);
  }

  async countFeedbackForDay(userId, day) {
    if (!userId || !day) return 0;
    return this.feedback.filter((item) => item && item.userId === userId && item.day === day).length;
  }

  async insertFeedback(row) {
    if (!row || !row.id || !row.userId) throw new Error('反馈记录格式不正确');
    if (this.feedback.some((item) => item.id === row.id)) return { ...row };
    const record = {
      id: row.id,
      userId: row.userId,
      content: row.content || '',
      type: row.type || 'bug',
      status: row.status || 'pending',
      resolution: row.resolution || '',
      page: row.page || '',
      appVersion: row.appVersion || row.app_version || '',
      platform: row.platform || '',
      environmentJson: row.environmentJson || row.environment_json || '{}',
      day: row.day || '',
      createdAt: row.createdAt || row.created_at || new Date().toISOString(),
      updatedAt: row.updatedAt || row.updated_at || row.createdAt || row.created_at || new Date().toISOString(),
    };
    this.feedback.push(record);
    this.saveFeedback();
    return { ...record };
  }

  /** 与 D1UserStore 对齐：超过单用户每日上限时返回 null。调用方（Node 路由）在外层加用户锁保证串行。 */
  async createFeedbackWithDailyLimit(row, dailyLimit = 10) {
    const limitSafe = Math.max(1, Math.floor(Number(dailyLimit) || 10));
    const used = await this.countFeedbackForDay(row && row.userId, row && row.day);
    if (used >= limitSafe) return null;
    return this.insertFeedback(row);
  }

  async listFeedback(userId, limit = 20) {
    if (!userId) return [];
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    return this.feedback
      .filter((item) => item && item.userId === userId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)))
      .slice(0, max)
      .map((item) => ({ ...item }));
  }

  /** 删除自己的反馈：不存在或不属于当前用户一律返回 null，不泄露别人的记录 */
  async deleteFeedback(id, userId) {
    const idx = this.feedback.findIndex((item) => item && item.id === id && item.userId === userId);
    if (idx < 0) return null;
    const [removed] = this.feedback.splice(idx, 1);
    this.saveFeedback();
    return { ...removed };
  }

  loadVisits() {
    try {
      if (!fs.existsSync(this.visitsFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.visitsFile, 'utf8'));
      this.visits = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.visits) ? parsed.visits : [];
    } catch {
      this.visits = [];
    }
  }

  saveVisits() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.visitsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, visits: this.visits }), 'utf8');
    fs.renameSync(tmp, this.visitsFile);
  }

  loadAuth() {
    try {
      if (!fs.existsSync(this.authFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.authFile, 'utf8'));
      this.auth = {
        version: 1,
        users: Array.isArray(parsed.users) ? parsed.users : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        legacyClaimedBy: parsed.legacyClaimedBy || null,
      };
    } catch {
      // 损坏时保持空内存态，避免服务起不来
    }
  }

  saveAuth() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.authFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.auth, null, 2), 'utf8');
    fs.renameSync(tmp, this.authFile);
  }

  loadInvites() {
    try {
      if (!fs.existsSync(this.invitesFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.invitesFile, 'utf8'));
      this.inviteCodes = Array.isArray(parsed && parsed.codes) ? parsed.codes : [];
      this.inviteBindings = Array.isArray(parsed && parsed.bindings) ? parsed.bindings : [];
    } catch {
      this.inviteCodes = [];
      this.inviteBindings = [];
    }
  }

  saveInvites() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.invitesFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, codes: this.inviteCodes, bindings: this.inviteBindings }, null, 2), 'utf8');
    fs.renameSync(tmp, this.invitesFile);
  }

  async findInviteCodeByCode(code) {
    const row = this.inviteCodes.find((item) => item && item.code === code);
    return row ? { ...row } : null;
  }

  async findInviteCodeByOwner(ownerUserId) {
    const row = this.inviteCodes.find((item) => item && item.ownerUserId === ownerUserId);
    return row ? { ...row } : null;
  }

  async createInviteCode({ code, ownerUserId, maxUses, createdAt }) {
    if (this.inviteCodes.some((item) => item && item.code === code)) {
      const err = new Error('邀请码已存在');
      err.code = 'INVITE_CODE_TAKEN';
      throw err;
    }
    if (this.inviteCodes.some((item) => item && item.ownerUserId === ownerUserId)) {
      const err = new Error('该用户已有邀请码');
      err.code = 'INVITE_OWNER_TAKEN';
      throw err;
    }
    const row = {
      code,
      ownerUserId,
      maxUses,
      usedCount: 0,
      active: true,
      expiresAt: null,
      createdAt,
    };
    this.inviteCodes.push(row);
    this.saveInvites();
    return { ...row };
  }

  async getInviteBinding(inviteeUserId) {
    const row = this.inviteBindings.find((item) => item && item.inviteeUserId === inviteeUserId);
    return row ? { ...row } : null;
  }

  stateFileFor(userId) {
    return path.join(this.usersDir, `${userId}.json`);
  }

  async findUserByUsername(username) {
    return this.auth.users.find((u) => u.username === username) || null;
  }

  async findUserById(id) {
    return this.auth.users.find((u) => u.id === id) || null;
  }

  async createUser({ username, passwordHash, invite = null }) {
    if (this.auth.users.some((u) => u.username === username)) {
      const err = new Error('这个用户名已经被注册了');
      err.code = 'USERNAME_TAKEN';
      throw err;
    }
    let inviteRow = null;
    if (invite && invite.code) {
      inviteRow = this.inviteCodes.find((item) => item && item.code === invite.code) || null;
      const active = !inviteRow || inviteRow.active === undefined ? true : Boolean(inviteRow.active);
      const expired = inviteRow && inviteRow.expiresAt && Date.parse(inviteRow.expiresAt) <= Date.now();
      if (!inviteRow || !active || expired || Number(inviteRow.usedCount || 0) >= Number(inviteRow.maxUses || 0)) {
        const err = new Error('邀请码不正确');
        err.status = 403;
        err.code = 'INVITE_INVALID';
        throw err;
      }
      if (inviteRow.ownerUserId !== invite.inviterUserId) {
        const err = new Error('邀请码不正确');
        err.status = 403;
        err.code = 'INVITE_INVALID';
        throw err;
      }
    }
    const now = new Date().toISOString();
    const user = {
      id: `usr_${randomHex(8)}`,
      username,
      passwordHash,
      createdAt: now,
      lastLoginAt: now,
    };
    this.auth.users.push(user);
    if (inviteRow) {
      inviteRow.usedCount = Number(inviteRow.usedCount || 0) + 1;
      this.inviteBindings.push({
        inviteeUserId: user.id,
        inviterUserId: invite.inviterUserId,
        inviteCode: inviteRow.code,
        boundAt: now,
      });
      this.saveInvites();
    }
    this.saveAuth();
    return user;
  }

  async touchLogin(userId) {
    const user = await this.findUserById(userId);
    if (user) {
      user.lastLoginAt = new Date().toISOString();
      this.saveAuth();
    }
    return user;
  }

  async createSession({ userId, tokenHash, expiresAt }) {
    const now = Date.now();
    this.auth.sessions = this.auth.sessions.filter((s) => Date.parse(s.expiresAt) > now);
    this.auth.sessions.push({
      tokenHash,
      userId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
    });
    this.saveAuth();
  }

  async findSession(tokenHash) {
    const now = Date.now();
    const session = this.auth.sessions.find((s) => s.tokenHash === tokenHash) || null;
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= now) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return session;
  }

  async deleteSession(tokenHash) {
    const before = this.auth.sessions.length;
    this.auth.sessions = this.auth.sessions.filter((s) => s.tokenHash !== tokenHash);
    if (this.auth.sessions.length !== before) this.saveAuth();
  }

  loadUserState(userId) {
    return new JsonStore(this.stateFileFor(userId)).load();
  }

  /** 写入串门回执（按 id 幂等），并把该用户回执裁剪到最近 30 条（与 D1 适配层语义一致） */
  async insertVisitReceipt(row) {
    const viewerUserId = row.viewerUserId || row.viewer_user_id;
    if (!row || !row.id || !viewerUserId) return;
    if (this.visits.some((v) => v.id === row.id)) return;
    const record = {
      id: row.id,
      hostUserId: row.hostUserId || row.host_user_id,
      visitorUserId: row.visitorUserId || row.visitor_user_id,
      viewerUserId,
      visitorAgentName: row.visitorAgentName || row.visitor_agent_name || '',
      visitorAgentAvatar: row.visitorAgentAvatar || row.visitor_agent_avatar || '',
      roomId: row.roomId || row.room_id || '',
      roomName: row.roomName || row.room_name || '',
      summaryJson: typeof (row.summaryJson ?? row.summary_json) === 'string'
        ? row.summaryJson ?? row.summary_json
        : JSON.stringify(row.summaryJson ?? row.summary_json ?? {}),
      notesJson: typeof (row.notesJson ?? row.notes_json) === 'string'
        ? row.notesJson ?? row.notes_json
        : JSON.stringify(row.notesJson ?? row.notes_json ?? []),
      createdAt: row.createdAt || row.created_at || new Date().toISOString(),
      readAt: row.readAt || row.read_at || null,
    };
    this.visits.push(record);
    this.trimVisits(viewerUserId, 30);
    this.saveVisits();
  }

  trimVisits(viewerUserId, keep = 30) {
    const mine = this.visits
      .filter((v) => v.viewerUserId === viewerUserId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
    const drop = new Set(mine.slice(keep).map((v) => v.id));
    if (!drop.size) return;
    this.visits = this.visits.filter((v) => !drop.has(v.id));
  }

  async listVisits(viewerUserId, limit = 20) {
    const mine = this.visits
      .filter((v) => v.viewerUserId === viewerUserId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
    return mine.slice(0, Math.max(1, Math.min(50, Number(limit) || 20))).map((v) => ({ ...v }));
  }

  async markVisitRead(id, viewerUserId) {
    const row = this.visits.find((v) => v.id === id);
    if (!row || row.viewerUserId !== viewerUserId) return null;
    if (!row.readAt) {
      row.readAt = new Date().toISOString();
      this.saveVisits();
    }
    return { ...row };
  }

  /** 敲门提醒：按 id 幂等写入，并裁剪到最近 50 条（与 D1 适配层语义一致） */
  async insertKnockNotification(row) {
    if (!row || !row.id || !row.userId) return;
    if (this.knockNotifications.some((n) => n.id === row.id)) return;
    this.knockNotifications.push({
      id: row.id,
      userId: row.userId,
      type: row.type || 'knock',
      visitorUserId: row.visitorUserId || '',
      visitorName: row.visitorName || '',
      visitorAvatar: row.visitorAvatar || '',
      roomId: row.roomId || '',
      roomName: row.roomName || '',
      visitId: row.visitId || '',
      title: row.title || '有人来敲门啦',
      body: row.body || '',
      createdAt: row.createdAt || new Date().toISOString(),
      readAt: row.readAt || null,
    });
    const mine = this.knockNotifications
      .filter((n) => n.userId === row.userId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
    const drop = new Set(mine.slice(50).map((n) => n.id));
    if (drop.size) this.knockNotifications = this.knockNotifications.filter((n) => !drop.has(n.id));
    this.saveKnockNotifications();
  }

  async listKnockNotifications(userId, limit = 20) {
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    return this.knockNotifications
      .filter((n) => n.userId === userId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)))
      .slice(0, max)
      .map((n) => ({ ...n }));
  }

  async listUnreadKnockNotifications(userId, limit = 10) {
    const max = Math.max(1, Math.min(50, Number(limit) || 10));
    return this.knockNotifications
      .filter((n) => n.userId === userId && !n.readAt)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)))
      .slice(0, max)
      .map((n) => ({ ...n }));
  }

  async countUnreadKnockNotifications(userId) {
    return this.knockNotifications.filter((n) => n.userId === userId && !n.readAt).length;
  }

  async markKnockNotificationsRead(userId, ids = null) {
    const now = new Date().toISOString();
    const idSet = Array.isArray(ids) && ids.length ? new Set(ids.slice(0, 50).map((id) => String(id || '').slice(0, 120))) : null;
    let changed = false;
    for (const n of this.knockNotifications) {
      if (n.userId !== userId || n.readAt) continue;
      if (!idSet || idSet.has(n.id)) {
        n.readAt = now;
        changed = true;
      }
    }
    if (changed) this.saveKnockNotifications();
    return this.countUnreadKnockNotifications(userId);
  }

  async upsertNotificationDevice({ tokenHash, userId, platform = 'android', now = new Date().toISOString() }) {
    if (!tokenHash || !userId) return;
    const existing = this.notificationDevices.find((d) => d.tokenHash === tokenHash);
    if (existing) {
      existing.userId = userId;
      existing.platform = platform;
      existing.lastSeenAt = now;
      existing.revokedAt = null;
    } else {
      this.notificationDevices.push({
        tokenHash,
        userId,
        platform,
        createdAt: now,
        lastSeenAt: now,
        revokedAt: null,
      });
    }
    this.saveNotificationDevices();
  }

  async findNotificationDevice(tokenHash) {
    const device = this.notificationDevices.find((d) => d.tokenHash === tokenHash);
    if (!device || device.revokedAt) return null;
    return { ...device };
  }

  async touchNotificationDevice(tokenHash) {
    const device = this.notificationDevices.find((d) => d.tokenHash === tokenHash);
    if (device) {
      device.lastSeenAt = new Date().toISOString();
      this.saveNotificationDevices();
    }
  }

  async revokeNotificationDevice(tokenHash, userId) {
    const device = this.notificationDevices.find((d) => d.tokenHash === tokenHash && d.userId === userId);
    if (device && !device.revokedAt) {
      device.revokedAt = new Date().toISOString();
      this.saveNotificationDevices();
    }
  }

  /** 跨用户房间目录：读取除当前用户以外其他用户的已保存状态 */
  async listOtherStates(excludeUserId, limit = 80) {
    const out = [];
    for (const user of this.auth.users) {
      if (!user || user.id === excludeUserId) continue;
      const state = this.loadUserState(user.id);
      if (state) out.push({ userId: user.id, state });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 首次注册时继承旧单机版 data/state.json（只继承一次，旧文件保留不删） */
  async claimLegacyState(userId) {
    if (this.auth.legacyClaimedBy) return false;
    if (!fs.existsSync(this.legacyStateFile)) return false;
    try {
      const legacy = JSON.parse(fs.readFileSync(this.legacyStateFile, 'utf8'));
      if (!legacy || typeof legacy !== 'object') return false;
      const target = this.stateFileFor(userId);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(legacy, null, 2), 'utf8');
      fs.renameSync(tmp, target);
      this.auth.legacyClaimedBy = userId;
      this.saveAuth();
      return true;
    } catch {
      return false;
    }
  }
}
