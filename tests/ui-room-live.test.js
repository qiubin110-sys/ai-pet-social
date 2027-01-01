import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

test('房间页默认停在“我的房间”，直播台是房内第二个页签', () => {
  const room = sliceBetween(html, 'data-view="room"', 'data-view="friends"');
  assert.ok(room.includes('data-room-tab="mine"'));
  assert.match(room, /class="room-seg active" data-room-tab="mine"/);
  assert.ok(room.includes('data-room-tab="live"'));
  assert.ok(room.includes('data-room-pane="mine"'));
  assert.match(room, /class="room-pane active" data-room-pane="mine"/);
  assert.ok(room.includes('data-room-pane="live"'));
  assert.match(room, /class="room-pane" data-room-pane="live"[^>]*hidden/);
  assert.ok(room.includes('id="roomLiveEntry"'), '我的房间里保留直播台入口卡');
  assert.ok(room.includes('id="roomLiveHistory"'));
  assert.ok(room.includes('id="roomLiveHistoryCard"'));
  assert.ok(room.includes('id="roomLiveNow"'));
  assert.ok(room.includes('id="watchFeed"'));
  assert.ok(room.includes('id="watchPauseBtn"'));
  assert.ok(room.includes('id="recallBtn"'));
  assert.ok(room.includes('id="finishBtn"'));
  assert.ok(room.includes('id="watchSummary"'));
});

test('舞台内部页签切换与视图映射：room 永远回“我的房间”，watch 映射到直播台', () => {
  assert.match(js, /var roomTab = 'mine';/);
  assert.match(js, /function setRoomTab\(tab\)/);
  assert.match(js, /function applyRoomTab\(\)/);
  assert.match(js, /function renderRoomLive\(\)/);
  assert.match(js, /if \(view === 'watch'\) \{\s*roomTab = 'live';\s*watchShowLive = true;\s*watchReplay = null;\s*\} else if \(view === 'room'\) \{\s*roomTab = 'mine';\s*\}/);
  assert.match(js, /var visibleView = view === 'watch' \? 'room' : view;/);
  assert.match(js, /if \(view === 'watch'\) \{\s*renderRoomLive\(\);\s*scrollFeedToBottom\(\);\s*\}/);
});

test('串门记录来自回执与事件兜底，直播中优先看直播，没有直播自动回放最新一场', () => {
  assert.match(js, /function collectRoomHistory\(\)/);
  assert.match(js, /role === 'host' \? 'host' : 'visitor'/);
  assert.match(js, /'visit:' \+ \(v\.id \|\| v\.visitId/);
  assert.match(js, /'room:' \+ roomId/);
  assert.match(js, /'daily:' \+ daily\.roomId/);
  assert.match(js, /function getLiveRoomInfo\(\)/);
  assert.match(js, /if \(!live\) \{\s*if \(watchShowLive\) \{\s*watchReplay = history\[0\] \|\| null;\s*\} else if \(watchReplay\) \{\s*var sameKey = history\.find\(function \(h\) \{ return h\.key === watchReplay\.key; \}\);\s*if \(sameKey\) watchReplay = sameKey;\s*\}\s*\} else if \(watchShowLive\) \{\s*watchReplay = null;\s*\}/);
  assert.match(js, /data-watch-history="' \+ idx \+ '"/);
  assert.match(js, /data-watch-live="1"/);
});

test('回放按房间摘要切出对应会话片段，回看历史时不混入新直播事件', () => {
  assert.match(js, /function watchReplaySummaryFor\(roomId, targetIso, targetSummary\)/);
  assert.match(js, /function transcriptEventsForWatch\(\)/);
  assert.match(js, /var prevSummary = idx > 0 \? summaries\[idx - 1\] : null;/);
  assert.match(js, /var startSeq = prevSummary \? prevSummary\.seq : -Infinity;/);
  assert.match(js, /var endSeq = anchor\.seq;/);
  assert.match(js, /正在回看历史串门时，不把新的直播事件追加到回放里/);
  assert.match(js, /if \(watchReplay\) \{\s*renderRoomLive\(\);\s*return;\s*\}/);
  assert.match(js, /data-again-room="/);
  assert.match(js, /data-again-name="/);
  assert.match(js, /data-again-owner="/);
  assert.match(js, /againRoomId = again\.getAttribute\('data-again-room'\) \|\| activeRoomId;/);
});

test('直播台布局：回放舞台在上，串门记录在下，点记录跳回上方回放', () => {
  const live = sliceBetween(html, 'id="roomLivePane"', 'data-view="friends"');
  const stageIdx = live.indexOf('id="roomWatchPanel"');
  const historyIdx = live.indexOf('id="roomLiveHistoryCard"');
  assert.ok(stageIdx >= 0 && historyIdx >= 0 && stageIdx < historyIdx, '回放舞台必须排在串门记录之前');
  assert.ok(live.includes('点一条记录，回到上面看这场串门回放'), '串门记录区应说明点击会回到上方看回放');
  assert.ok(live.includes('点下面的串门记录'), '无回放时的提示应与记录位于下方的新布局一致');
  assert.match(js, /function scrollWatchStageToTop\(\)/);
  assert.match(js, /var historyBtn = target\.closest\('\[data-watch-history\]'\);\s*if \(historyBtn\) \{[\s\S]*?renderRoomLive\(\);\s*scrollWatchStageToTop\(\);\s*scrollFeedToBottom\(\);/);
  assert.match(js, /if \(live && watchReplay\) \{[\s\S]*?data-watch-live="1"[\s\S]*?点这里回到直播/);
  assert.match(css, /#roomLiveNow:not\(:empty\)\s*\{\s*margin-top:\s*12px;\s*\}/);
  assert.match(css, /\.live-history-tip\s*\{/);
});

test('房间折叠区与直播台样式：页签隐藏逻辑、直播入口、历史列表、回放舞台', () => {
  assert.match(css, /\.room-segment\s*\{/);
  assert.match(css, /\.room-seg\.active\s*\{/);
  assert.match(css, /\.room-pane\[hidden\], #roomWatchPanel\[hidden\], \.watch-actions\[hidden\]\s*\{\s*display: none !important;/);
  assert.match(css, /\.room-live-entry\s*\{/);
  assert.match(css, /\.live-history-item\s*\{/);
  assert.match(css, /\.watch-stage\s*\{/);
  assert.match(css, /\.room-fold > summary\s*\{/);
});
