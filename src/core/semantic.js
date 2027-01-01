/**
 * 语义检索的轻量向量工具：
 *  - 向量以 base64 Float32Array 存在 D1 独立表 memory_vectors（不塞进 user_states.state_json）；
 *  - 同时兼容 Node 与 Cloudflare Workers（只用 atob/btoa、TextEncoder 等标准 API）。
 */

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(String(text || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function encodeVector(vector) {
  const nums = Array.isArray(vector) ? vector : Array.from(vector || []);
  if (!nums.length) return '';
  const f32 = new Float32Array(nums.length);
  for (let i = 0; i < nums.length; i++) {
    const n = Number(nums[i]);
    f32[i] = Number.isFinite(n) ? n : 0;
  }
  return bytesToBase64(new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength));
}

export function decodeVector(encoded) {
  try {
    if (!encoded || typeof encoded !== 'string') return [];
    const bytes = base64ToBytes(encoded);
    if (bytes.length === 0 || bytes.length % 4 !== 0) return [];
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    const f32 = new Float32Array(copy.buffer);
    const out = new Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const n = f32[i];
      if (!Number.isFinite(n)) return [];
      out[i] = n;
    }
    return out;
  } catch {
    return [];
  }
}

export function cosineSimilarity(a, b) {
  const x = Array.isArray(a) ? a : [];
  const y = Array.isArray(b) ? b : [];
  const n = Math.min(x.length, y.length);
  if (!n) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const va = Number(x[i]) || 0;
    const vb = Number(y[i]) || 0;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  if (na <= 0 || nb <= 0) return 0;
  const score = dot / Math.sqrt(na * nb);
  return Math.max(-1, Math.min(1, score));
}

/** 把余弦相似度（通常 0.2~0.9）归一到 0~1，只用于排序展示。 */
export function normalizeCosineScore(score) {
  const s = Number(score);
  if (!Number.isFinite(s)) return 0;
  return Math.max(0, Math.min(1, (s + 1) / 2));
}
