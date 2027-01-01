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

test('聊天优先：首页只保留紧凑宠物身份条、全屏聊天和聊天内待确认卡', () => {
  const home = sliceBetween(html, 'data-view="home"', 'data-view="room"');
  assert.ok(home.includes('id="homeTop"'));
  assert.ok(home.includes('id="homePetBtn"'));
  assert.ok(home.includes('id="homeStatusLine"'));
  assert.ok(home.includes('id="homeSpaceBtn"'));
  assert.match(home, /data-go="life"[^>]*aria-label="手账"[^>]*>📓 手账/);
  assert.ok(home.indexOf('class="home-top"') < home.indexOf('class="card chat-card"'));
  assert.ok(!home.includes('id="petSvg"'));
  assert.ok(!home.includes('class="pet-stage"'));
  assert.ok(!home.includes('class="status-card"'));
  assert.ok(!home.includes('id="petBubble"'));
  assert.ok(!home.includes('class="card-head"'), '聊天区不再套一层标题卡头');

  const chatCard = sliceBetween(home, '<div class="card chat-card">', '</section>');
  assert.ok(chatCard.includes('id="chatList"'));
  assert.ok(chatCard.includes('id="homeTrustPending"'));
  assert.ok(chatCard.indexOf('id="chatList"') < chatCard.indexOf('id="homeTrustPending"'));
  assert.ok(chatCard.indexOf('id="homeTrustPending"') < chatCard.indexOf('id="chatForm"'));
  assert.ok(chatCard.includes('id="chatInput"'));
  assert.ok(chatCard.includes('id="chatSendBtn"'));

  assert.match(js, /function openPetStatusSheet\(/);
  assert.match(js, /pending\.slice\(0, 1\)/);
  assert.ok(!js.includes("$('#chatPetName').textContent"));
  assert.ok(!js.includes("$('#petBubble').textContent"));
});

test('底部导航收成聊天 / 房间 / 设置三项，旁观台改成房间内回退的状态页', () => {
  const nav = sliceBetween(html, '<nav class="tabbar"', '</nav>');
  assert.equal((nav.match(/class="tab(?:\s+active)?"/g) || []).length, 3);
  assert.ok(nav.includes('data-go="home"'));
  assert.ok(nav.includes('data-go="room"'));
  assert.ok(nav.includes('data-go="settings"'));
  assert.ok(!nav.includes('data-go="watch"'));
  assert.ok(nav.includes('id="watchDot"'), '串门进行中小红点挂在房间 tab 上');
  assert.ok(nav.includes('<span>聊天</span>'));
  assert.ok(nav.includes('<span>房间'));

  const watch = sliceBetween(html, 'data-view="watch"', 'data-view="friends"');
  assert.match(watch, /data-go="room"[^>]*>‹ 回房间/);
  assert.match(js, /var tabView = view === 'watch' \? 'room' : view;/);
});

test('我的手账：拆成手账 / 日程与提醒两个页签，表单全部移入底部弹层', () => {
  const life = sliceBetween(html, 'data-view="life"', 'data-view="settings"');
  assert.ok(life.includes('id="lifeAddBtn"'));
  assert.ok(life.includes('data-life-tab="journal"'));
  assert.ok(life.includes('data-life-tab="schedule"'));
  assert.ok(life.includes('id="lifeContent"'));
  assert.ok(!life.includes('id="lifeReminderForm"'));
  assert.ok(!life.includes('id="lifeDateForm"'));
  assert.ok(!life.includes('id="lifeSpaceForm"'));
  assert.ok(!life.includes('id="lifeCalendarForm"'));
  assert.ok(!life.includes('id="lifeNoteForm"'));
  assert.ok(!life.includes('data-companion-pref'));
  assert.ok(!life.includes('data-companion-check-now'), '测试按钮不再出现在用户界面');

  assert.ok(html.includes('id="lifeSheetMask"'));
  assert.ok(html.includes('id="lifeSheetBody"'));
  assert.match(js, /function renderLifeJournal\(/);
  assert.match(js, /function renderLifeSchedule\(/);
  assert.match(js, /function renderLifeSheet\(/);
  assert.match(js, /function openLifeSheet\(/);
  assert.ok(!sliceBetween(js, 'function renderLifeJournal(', 'function renderLifeSchedule(').includes('lifeReminderForm'));
  assert.ok(sliceBetween(js, 'function renderLifeSchedule(', 'function renderTrustSheet(').includes('data-export-kind="calendar"'));
  assert.ok(sliceBetween(js, 'function renderLifeSchedule(', 'function renderTrustSheet(').includes('data-export-kind="notes"'));
});

test('授权与审计收回房间，设置页改为四组摘要行加底部弹层编辑', () => {
  const room = sliceBetween(html, 'data-view="room"', 'data-view="watch"');
  assert.ok(room.includes('id="roomTrustBtn"'));
  assert.ok(room.includes('id="roomTrustSummary"'));
  assert.ok(html.includes('id="trustMask"'));
  assert.ok(html.includes('id="trustContent"'));
  assert.match(js, /function openTrustSheet\(/);
  assert.match(js, /function renderTrustSheet\(/);
  assert.ok(!sliceBetween(js, 'function renderLifeJournal(', 'function renderTrustSheet(').includes('有效授权'), '手账页不再混入授权审计');

  const settings = sliceBetween(html, 'data-view="settings"', '<nav class="tabbar"');
  for (const title of ['账号与宠物', '陪伴与通知', '应用', '数据与关于']) {
    assert.ok(settings.includes(title), '设置缺少分组 ' + title);
  }
  assert.ok(settings.includes('id="openPetProfileBtn"'));
  assert.ok(settings.includes('id="openPersonaBtn"'));
  assert.ok(settings.includes('id="openPrefsBtn"'));
  assert.ok(settings.includes('id="openOwnerMemoryBtn"'));
  assert.ok(settings.includes('id="ttsToggle"'));
  assert.ok(settings.includes('id="openFeedbackBtn"'));
  assert.ok(!settings.includes('id="settingsPersonaTagline"'));
  assert.ok(!settings.includes('id="settingsPetName"'));
  assert.ok(!settings.includes('id="savePersonaBtn"'));
  assert.ok(html.includes('id="personaMask"'));
  assert.ok(html.includes('id="petProfileMask"'));
  assert.ok(html.includes('id="settingsPersonaTagline"'));
  assert.ok(html.includes('id="settingsPetName"'));
  assert.ok(html.includes('id="savePersonaBtn"'));
  assert.ok(html.includes('id="savePetBtn"'));
  assert.match(js, /function openPersonaSheet\(/);
  assert.match(js, /function openPetProfileSheet\(/);
  assert.match(js, /personaSummaryEl/);
  assert.match(js, /prefsSummaryEl/);
});

test('聊天优先样式：首页聊天填满剩余高度，键盘弹出只隐藏顶部身份条和底栏', () => {
  assert.match(css, /\.view\[data-view="home"\]\.active\s*\{[^}]*display: flex;[^}]*padding-bottom: 92px;/);
  assert.match(css, /\.view\[data-view="home"\] \.chat-card\s*\{[^}]*flex: 1 1 0;[^}]*overflow: hidden;[^}]*background: transparent;/);
  assert.match(css, /\.view\[data-view="home"\] \.chat-list\s*\{[^}]*flex: 1 1 0;[^}]*max-height: none;/);
  assert.match(css, /\.home-top\s*\{/);
  assert.match(css, /\.home-avatar\s*\{/);
  assert.match(css, /\.home-avatar\.is-thinking/);
  assert.match(css, /\.home-avatar\.is-speaking/);
  assert.match(css, /html\.keyboard-open \.view\[data-view="home"\] \.home-top,\s*html\.keyboard-open \.view\[data-view="home"\] \.knock-banner\s*\{\s*display: none !important;/);
  assert.match(css, /\.life-tabs\s*\{/);
  assert.match(css, /\.settings-entry\s*\{/);
  assert.match(css, /\.trust-sheet-section\s*\{/);
});
