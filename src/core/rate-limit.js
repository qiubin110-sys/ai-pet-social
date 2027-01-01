import { httpError } from './errors.js';

/** 按用户 / 按 IP 的短窗口频率限制（与每日额度叠加，不替代每日额度）。 */
export const DEFAULT_RATE_LIMITS = {
  registerIp: { limit: 10, windowMs: 10 * 60 * 1000 },
  loginIp: { limit: 30, windowMs: 10 * 60 * 1000 },
  loginAccount: { limit: 20, windowMs: 10 * 60 * 1000 },
  chatUser: { limit: 12, windowMs: 60 * 1000 },
  chatIp: { limit: 30, windowMs: 60 * 1000 },
  sttUser: { limit: 10, windowMs: 60 * 1000 },
  sttIp: { limit: 24, windowMs: 60 * 1000 },
  visitUser: { limit: 6, windowMs: 60 * 1000 },
  visitIp: { limit: 12, windowMs: 60 * 1000 },
  searchUser: { limit: 60, windowMs: 60 * 1000 },
  searchIp: { limit: 120, windowMs: 60 * 1000 },
  settingsUser: { limit: 20, windowMs: 60 * 1000 },
  settingsIp: { limit: 40, windowMs: 60 * 1000 },
};

export function resolveRateLimits(env = {}) {
  const limits = {};
  for (const [key, rule] of Object.entries(DEFAULT_RATE_LIMITS)) limits[key] = { ...rule };
  if (env && env.RATE_LIMITS_JSON) {
    try {
      const parsed = JSON.parse(String(env.RATE_LIMITS_JSON));
      for (const key of Object.keys(limits)) {
        const override = parsed && parsed[key];
        if (!override) continue;
        const limit = Number(override.limit);
        const windowMs = Number(override.windowMs);
        if (Number.isFinite(limit) && limit >= 1) limits[key].limit = Math.floor(limit);
        if (Number.isFinite(windowMs) && windowMs >= 1) limits[key].windowMs = Math.floor(windowMs);
      }
    } catch {
      // 配置错误时退回安全默认值
    }
  }
  return limits;
}

/** 本地 Node 服务使用的内存版限流存储，语义与 D1 版一致。 */
export function createMemoryRateLimitStore() {
  const table = new Map();
  return {
    async consumeRateLimit(key, limit, windowMs) {
      const now = Date.now();
      if (table.size > 2000) {
        for (const [k, v] of table) if (v.resetAt <= now) table.delete(k);
      }
      const row = table.get(key);
      if (!row || row.resetAt <= now) {
        table.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterSec: 0 };
      }
      if (row.count >= limit) {
        return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((row.resetAt - now) / 1000)) };
      }
      row.count += 1;
      return { allowed: true, remaining: Math.max(0, limit - row.count), retryAfterSec: 0 };
    },
  };
}

export function createRateLimiter({ consume, limits }) {
  return {
    async hit(scope, bucket) {
      const rule = limits[scope];
      if (!rule) return { allowed: true, remaining: 0, retryAfterSec: 0 };
      const key = `${scope}:${bucket}`;
      return consume(key, rule.limit, rule.windowMs);
    },
  };
}

/** 依次检查多组限制；任一超限抛 429（带 Retry-After 秒数）。 */
export async function enforceRateLimits(limiter, pairs) {
  for (const [scope, bucket] of pairs) {
    if (bucket === undefined || bucket === null || bucket === '') continue;
    const result = await limiter.hit(scope, bucket);
    if (!result.allowed) {
      throw httpError(429, '操作太频繁，请稍后再试', { retryAfter: result.retryAfterSec || 60 });
    }
  }
}

/** IP 等标识先做单向哈希再入库，避免在限流表里保存原始 IP。 */
export async function hashIdentifier(value) {
  const encoder = new TextEncoder();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(String(value || 'unknown')));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 10; i += 1) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}
