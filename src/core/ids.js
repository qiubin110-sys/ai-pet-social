/** 生成短 ID，前缀用于区分对象类型。Node 与 Cloudflare Workers 通用。 */
export function newId(prefix = 'id') {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

/** 简单深拷贝，避免外部直接改到内存对象。 */
export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 截断文本，防止日志/摘要过长。 */
export function clip(text, max = 120) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
