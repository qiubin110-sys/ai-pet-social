/**
 * 跨运行时认证工具：Node 22 与 Cloudflare Workers 都可用的 Web Crypto 实现。
 * 密码用 PBKDF2-SHA256 加盐存储；会话令牌只在创建时返回给浏览器，服务端只存 SHA-256 哈希。
 */

const encoder = new TextEncoder();

export function bytesToHex(bytes) {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex || '');
  if (clean.length % 2 !== 0) throw new Error('无效的十六进制字符串');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomHex(byteCount = 32) {
  const bytes = new Uint8Array(byteCount);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

export function validateUsername(value) {
  if (typeof value !== 'string') throw new Error('用户名需要 2～20 个字符');
  const username = normalizeUsername(value);
  if (username.length < 2 || username.length > 20) {
    throw new Error('用户名需要 2～20 个字符');
  }
  if (!/^[a-z0-9_\u4e00-\u9fa5.-]+$/.test(username)) {
    throw new Error('用户名只能用中文、字母、数字、下划线、点或短横线');
  }
  return username;
}

export function validatePassword(value) {
  if (typeof value !== 'string') throw new Error('密码格式不正确');
  const password = value;
  if (password.length < 6) throw new Error('密码至少 6 位');
  if (password.length > 72) throw new Error('密码最多 72 位');
  return password;
}

// Cloudflare Workers 的 Web Crypto 对 PBKDF2 迭代次数上限为 100000；
// 哈希串里会记录实际迭代次数，因此旧的 120000 次本地哈希仍可正常校验。
export async function hashPassword(password, saltHex = randomHex(16), iterations = 100000) {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return `pbkdf2$${iterations}$${saltHex}$${bytesToHex(new Uint8Array(bits))}`;
}

export function safeEqualString(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

const safeEqual = safeEqualString;

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000 || iterations > 1000000) return false;
  const candidate = await hashPassword(password, parts[2], iterations);
  return safeEqual(candidate, stored);
}

/** 用户不存在时也跑一次同成本 PBKDF2，避免通过响应时间枚举用户名。 */
export async function verifyPasswordDummy(password) {
  await hashPassword(typeof password === 'string' ? password : '', '00'.repeat(16), 100000);
  return false;
}

export async function hashToken(token) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(String(token || '')));
  return bytesToHex(new Uint8Array(digest));
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}
