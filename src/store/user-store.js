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
    this.visitsFile = path.join(dataDir, 'visits.json');
    this.usersDir = path.join(dataDir, 'users');
    this.legacyStateFile = path.join(dataDir, 'state.json');
    this.auth = { version: 1, users: [], sessions: [], legacyClaimedBy: null };
    this.visits = [];
    this.loadAuth();
    this.loadVisits();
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

  stateFileFor(userId) {
    return path.join(this.usersDir, `${userId}.json`);
  }

  async findUserByUsername(username) {
    return this.auth.users.find((u) => u.username === username) || null;
  }

  async findUserById(id) {
    return this.auth.users.find((u) => u.id === id) || null;
  }

  async createUser({ username, passwordHash }) {
    if (this.auth.users.some((u) => u.username === username)) {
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
    this.auth.users.push(user);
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
