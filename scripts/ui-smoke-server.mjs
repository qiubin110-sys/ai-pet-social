/**
 * UI 冒烟专用本地服务：不调用真实大模型和真实 data 目录。
 * 用法：node scripts/ui-smoke-server.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';

const port = Number(process.env.SMOKE_PORT || 8787);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pet-smoke-'));
const fakeProvider = {
  name: 'fake',
  label: '冒烟测试模型',
  async chatOwner({ text }) {
    return `（测试回复）收到：${text}`;
  },
  async roomTurn() {
    return '你好呀，今天也来串门啦。';
  },
  async summarizeRoom() {
    return { headline: '一次轻松的串门', points: ['互相打了招呼'], shared: ['喜欢安静的下午'], memory: '今天认识了一个新朋友' };
  },
};

const instance = createServer({
  dataDir,
  port,
  provider: fakeProvider,
  turnDelayMs: 120,
  maxTurns: 3,
  inviteCode: '',
});

await new Promise((resolve) => instance.server.listen(port, '127.0.0.1', resolve));
console.log(`ui-smoke server listening on http://127.0.0.1:${port}/ data=${dataDir}`);

async function shutdown() {
  try { await instance.close(); } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
