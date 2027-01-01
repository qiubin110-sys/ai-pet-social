import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildRoomTurnMessages, MockProvider } from '../src/llm/provider.js';

const root = process.cwd();
const js = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
const swJs = fs.readFileSync(path.join(root, 'src/web/sw.js'), 'utf8');
const engineJs = fs.readFileSync(path.join(root, 'src/core/room-engine.js'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
const wrangler = fs.readFileSync(path.join(root, 'wrangler.toml'), 'utf8');

test('串门直播播放器：有思考时间、逐字输入、句间停顿，且按队列顺序播放', () => {
  assert.match(js, /var WATCH_THINK_MS = 1100;/);
  assert.match(js, /var WATCH_CHAR_MS = 46;/);
  assert.match(js, /var WATCH_PUNCT_MS = 140;/);
  assert.match(js, /var WATCH_MSG_GAP_MS = 480;/);
  assert.match(js, /var WATCH_SYS_MS = 560;/);
  assert.match(js, /var WATCH_SUMMARY_DELAY_MS = 800;/);
  assert.match(js, /var WATCH_SUMMARY_HOLD_MS = 1600;/);
  assert.match(js, /function createWatchPlayback\(roomId\)/);
  assert.match(js, /function enqueueWatchEvent\(ev\)/);
  assert.match(js, /function pumpWatchPlayback\(\)/);
  assert.match(js, /function pauseWatchPlayback\(\)/);
  assert.match(js, /function resumeWatchPlayback\(\)/);
  assert.match(js, /function startTypingStep\(pb, step\)/);
  assert.match(js, /function beginMessageTyping\(pb, step\)/);
  assert.match(js, /function typeNextWatchChar\(pb\)/);
  assert.match(js, /function startSummaryStep\(pb, step\)/);
  assert.match(js, /showTyping\(item\.agentName \|\| '它', 'speaking'\)/);
  assert.match(js, /bubble\.classList\.add\('typing-out'\)/);
  assert.match(js, /watchPlaybackDelay\(pb, WATCH_THINK_MS/);
  // 直播事件先入队；摘要必须排在前文之后，不能一到就立刻显示
  assert.match(js, /if \(watchPlayback && watchPlayback\.roomId === roomId\) \{\s*enqueueWatchEvent\(ev\);/);
  assert.match(js, /watchPlaybackDelay\(pb, WATCH_SUMMARY_DELAY_MS, function \(\) \{\s*renderLiveSummary\(step\.payload \|\| \{\}\);/);
  assert.match(js, /pb\.queue\.push\(\{ kind: 'summary', payload: p, event: ev \}\)/);
  // 自动重绘（如摘要触发的刷新）不能清空正在播放的舞台
  assert.match(js, /if \(watchPlayback && watchPlayback\.roomId === playbackRoomId && watchPlayback\.mounted\) \{\s*reconcileWatchPlaybackFromState\(\);/);
  assert.match(js, /if \(paused\) pauseWatchPlayback\(\);\s*else pumpWatchPlayback\(\);/);
  assert.match(js, /function reconcileWatchPlaybackFromState\(\)/);
  assert.match(js, /stopWatchPlayback\(\);/);
});

test('串门直播样式与缓存：逐字光标会闪、正在说话状态有样式，SW 缓存升到 v20', () => {
  assert.match(css, /\.watch-typing\.speaking\s*\{/);
  assert.match(css, /\.wmsg\.msg \.bubble\.typing-out::after\s*\{[\s\S]*?content:\s*'▍';[\s\S]*?animation:\s*blink/);
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.ok(swJs.includes("const CACHE_NAME = 'lianchong-v20';"));
});

test('串门默认轮数提升到 10 句：核心、入口、配置一致，提示词引导慢慢聊完整场', async () => {
  assert.match(engineJs, /constructor\(\{[^}]*maxTurns = 10 \}\)/);
  assert.match(engineJs, /totalTurns: this\.maxTurns/);
  assert.match(appJs, /const maxTurns = options\.maxTurns \?\? 10;/);
  assert.match(serverJs, /process\.env\.MAX_TURNS \|\| 10/);
  assert.match(wrangler, /ROOM_MAX_TURNS = "10"/);

  const agent = { id: 'a1', name: '汤圆', persona: { tagline: '小云朵', traits: ['好奇'], interests: ['茶'], style: '软软的' } };
  const msgs10 = buildRoomTurnMessages({
    room: { name: '云朵客厅', topic: '茶' },
    agent,
    other: { name: '豆豆' },
    transcript: [],
    turnIndex: 2,
    totalTurns: 10,
  });
  assert.match(msgs10[0].content, /整场一共约 10 句/);
  assert.match(msgs10[0].content, /不要前几句就道别或急着收尾/);
  assert.match(msgs10[0].content, /先接住对方刚说的话/);

  const msgs8 = buildRoomTurnMessages({
    room: { name: '云朵客厅', topic: '茶' },
    agent,
    other: { name: '豆豆' },
    transcript: [],
    turnIndex: 0,
    totalTurns: 8,
  });
  assert.match(msgs8[0].content, /整场一共约 8 句/);

  const mock = new MockProvider();
  const lines = [];
  for (let i = 0; i < 10; i++) {
    lines.push(await mock.roomTurn({ room: { name: '云朵客厅', topic: '茶' }, agent, other: { name: '豆豆' }, transcript: [], turnIndex: i, totalTurns: 10 }));
  }
  assert.equal(new Set(lines).size, 10, '10 句 Mock 台词应各不相同');
  assert.match(lines[9], /晚安/);
  assert.ok(lines.slice(0, 9).every((line) => !/晚安/.test(line)), '前 9 句不应提前道别');
});
