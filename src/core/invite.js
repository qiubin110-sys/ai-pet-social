import { safeEqualString } from './auth.js';

/**
 * 内测邀请码：
 * - 个人邀请码 8 位，去掉 I/O/0/1 等易混字符，绑定到邀请人 user_id；
 * - 环境变量 INVITE_CODE 继续作为管理员/兜底总码；
 * - 个人码默认每人最多邀请 5 人，每次成功注册才计数。
 */
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const INVITE_CODE_LENGTH = 8;
export const DEFAULT_INVITE_MAX_USES = 5;
export const MAX_INVITE_MAX_USES = 50;

export function inviteMaxUses(env = {}) {
  const raw = Number(env && env.INVITE_MAX_USES);
  if (!Number.isFinite(raw)) return DEFAULT_INVITE_MAX_USES;
  return Math.min(MAX_INVITE_MAX_USES, Math.max(1, Math.floor(raw)));
}

export function generateInviteCode(length = INVITE_CODE_LENGTH) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  // 字母表长度 32，和 256 整除，不存在取模偏差
  for (let i = 0; i < length; i += 1) out += INVITE_CODE_ALPHABET[bytes[i] & 31];
  return out;
}

export function normalizeInviteCode(value) {
  return String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function isValidPersonalInviteCode(value) {
  const code = normalizeInviteCode(value);
  if (code.length !== INVITE_CODE_LENGTH) return false;
  for (const ch of code) {
    if (!INVITE_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

/** 区分总邀请码、个人邀请码、无效和未填写；总码保留原有大小写敏感比较。 */
export function classifyRegistrationInvite({ provided, master } = {}) {
  const raw = typeof provided === 'string' ? provided.trim() : '';
  const expected = String(master || '').trim();
  if (!raw) return { kind: expected ? 'missing' : 'none', code: '' };
  if (expected && safeEqualString(raw, expected)) return { kind: 'master', code: raw };
  const normalized = normalizeInviteCode(raw);
  if (!isValidPersonalInviteCode(normalized)) return { kind: 'invalid', code: normalized };
  return { kind: 'personal', code: normalized };
}

export function inviteCodeProblem(row, now = Date.now()) {
  if (!row) return 'not_found';
  const active = row.active === undefined || row.active === null ? true : Boolean(Number(row.active));
  if (!active) return 'inactive';
  if (row.expiresAt) {
    const expires = Date.parse(row.expiresAt);
    if (Number.isFinite(expires) && expires <= now) return 'expired';
  }
  if (Number(row.usedCount || 0) >= Number(row.maxUses || 0)) return 'used_up';
  return '';
}

export function resolvePublicBaseUrl(env = {}, requestOrigin = '') {
  const configured = String((env && env.PUBLIC_APP_URL) || '').trim();
  if (configured) return configured;
  return String(requestOrigin || '').trim();
}

export function buildInviteShareContent({ code, baseUrl }) {
  let url;
  try {
    url = new URL('/', baseUrl || 'https://ai-pet-social.pages.dev');
  } catch {
    url = new URL('https://ai-pet-social.pages.dev/');
  }
  url.search = '';
  url.hash = '';
  url.searchParams.set('invite', code);
  const shareUrl = url.toString();
  return {
    shareUrl,
    shareText: `我在养一只只属于我的 AI 宠物，邀请你一起内测「AI 宠物社交」：${shareUrl}\n邀请码：${code}`,
  };
}

export function publicInviteInfo(row, { baseUrl = '', now = Date.now() } = {}) {
  const maxUses = Math.max(1, Number(row && row.maxUses) || DEFAULT_INVITE_MAX_USES);
  const usedCount = Math.max(0, Number(row && row.usedCount) || 0);
  const problem = inviteCodeProblem(row, now);
  const content = buildInviteShareContent({ code: row.code, baseUrl });
  return {
    code: row.code,
    shareUrl: content.shareUrl,
    shareText: content.shareText,
    maxUses,
    usedCount,
    remaining: Math.max(0, maxUses - Math.min(usedCount, maxUses)),
    available: !problem,
    expiresAt: row.expiresAt || null,
  };
}

/** 获取/懒生成当前用户的专属邀请码；同一用户并发请求时依靠唯一索引收敛到同一行。 */
export async function ensureInviteForUser({ userStore, userId, maxUses = DEFAULT_INVITE_MAX_USES, now = Date.now() }) {
  if (!userStore || !userId) throw new Error('缺少用户信息');
  const existing = await userStore.findInviteCodeByOwner(userId);
  if (existing) return existing;
  const limit = Math.min(MAX_INVITE_MAX_USES, Math.max(1, Math.floor(Number(maxUses) || DEFAULT_INVITE_MAX_USES)));
  const createdAt = new Date(now).toISOString();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateInviteCode();
    try {
      await userStore.createInviteCode({ code, ownerUserId: userId, maxUses: limit, createdAt });
      const created = await userStore.findInviteCodeByOwner(userId);
      if (created) return created;
    } catch (err) {
      const ownerRow = await userStore.findInviteCodeByOwner(userId).catch(() => null);
      if (ownerRow) return ownerRow;
      const message = String(err && err.message ? err.message : '');
      if (/UNIQUE|constraint|TAKEN/i.test(message) || (err && err.code === 'INVITE_CODE_TAKEN')) continue;
      throw err;
    }
  }
  throw new Error('生成邀请码失败，请稍后再试');
}
