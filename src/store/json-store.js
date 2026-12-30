/**
 * MVP 的本地持久化：整份状态存成一个 JSON 文件（data/state.json）。
 * 不静态导入 node:fs，方便同一份 app 核心代码直接被 Cloudflare Worker 打包；
 * 只有本地 Node 环境真正用到 JsonStore 时才通过 process.getBuiltinModule 取 fs。
 */
function nodeFs() {
  const proc = globalThis.process;
  if (!proc || typeof proc.getBuiltinModule !== 'function') {
    throw new Error('当前运行时没有本地文件系统');
  }
  return proc.getBuiltinModule('node:fs');
}

function dirnameOf(filePath) {
  const normalized = String(filePath).replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx <= 0 ? (idx === 0 ? '/' : '.') : normalized.slice(0, idx);
}

export class JsonStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.timer = null;
  }

  load() {
    try {
      const fs = nodeFs();
      if (!fs.existsSync(this.filePath)) return null;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  saveSync(data) {
    const fs = nodeFs();
    fs.mkdirSync(dirnameOf(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  scheduleSave(getData, delayMs = 150) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.saveSync(getData());
      } catch {
        // 持久化失败不影响主流程
      }
    }, delayMs);
    this.timer.unref?.();
  }

  flush(getData) {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (getData) this.saveSync(getData);
  }
}
