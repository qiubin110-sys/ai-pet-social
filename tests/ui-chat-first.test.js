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

test('聊天优先：首页只留头像与名字的极简顶栏，全屏聊天和聊天内待确认卡', () => {
  const home = sliceBetween(html, 'data-view="home"', 'data-view="room"');
  assert.ok(home.includes('id="homeTop"'));
  assert.ok(home.includes('id="homePetBtn"'));
  assert.ok(home.includes('data-open-drawer'), '左上角保留抽屉菜单按钮');
  assert.ok(home.includes('id="knockBellBtn"'));
  assert.ok(!home.includes('id="homeStatusLine"'), '顶部不再放状态小字');
  assert.ok(!home.includes('id="homeSpaceBtn"'), '手账入口移到底栏');
  assert.ok(!home.includes('id="companionTag"'), '陪伴天数收进头像身份页');
  assert.ok(!home.includes('id="statusPulse"'));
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

test('底部导航收成聊天 / 房间 / 它的手账三项，设置收进左上角抽屉，直播台并入房间页', () => {
  const nav = sliceBetween(html, '<nav class="tabbar"', '</nav>');
  assert.equal((nav.match(/class="tab(?:\s+active)?"/g) || []).length, 3);
  assert.ok(nav.includes('data-go="home"'));
  assert.ok(nav.includes('data-go="room"'));
  assert.ok(nav.includes('data-go="life"'));
  assert.ok(!nav.includes('data-go="settings"'), '设置不再占底栏');
  assert.ok(!nav.includes('data-go="watch"'));
  assert.ok(nav.includes('id="watchDot"'), '串门进行中小红点挂在房间 tab 上');
  assert.ok(nav.includes('<span>聊天</span>'));
  assert.ok(nav.includes('<span>房间'));
  assert.ok(nav.includes('<span>它的手账</span>'));

  const drawer = sliceBetween(html, 'id="drawerMask"', '<nav class="tabbar"');
  assert.ok(drawer.includes('id="drawerSettingsBtn"') || drawer.includes('data-go="settings"'), '设置入口在抽屉里');
  assert.ok(drawer.includes('id="drawerIdentityBtn"'));
  assert.ok(drawer.includes('data-go="life"'));

  const room = sliceBetween(html, 'data-view="room"', 'data-view="friends"');
  assert.ok(room.includes('data-room-tab="mine"'));
  assert.ok(room.includes('data-room-tab="live"'));
  assert.ok(room.includes('data-room-pane="mine"'));
  assert.ok(room.includes('data-room-pane="live"'));
  assert.ok(room.includes('id="roomLiveEntry"'));
  assert.ok(room.includes('id="roomLiveHistory"'));
  assert.ok(room.includes('id="watchFeed"'));
  assert.ok(room.includes('id="watchPauseBtn"'));
  assert.ok(!html.includes('data-view="watch"'), '不再有独立顶层旁观台页');
  assert.match(js, /var visibleView = view === 'watch' \? 'room' : view;/);
  assert.match(js, /function setRoomTab\(/);
  assert.match(js, /function renderRoomLive\(/);
  assert.match(js, /function collectRoomHistory\(/);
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

test('设置彻底列表化，人设与记忆合并进头像身份页，权限与记录放在设置', () => {
  const room = sliceBetween(html, 'data-view="room"', 'data-view="friends"');
  assert.ok(!room.includes('roomTrust'), '权限与记录不再放在房间');
  assert.ok(room.includes('id="roomSkillsFold"'));
  assert.ok(html.includes('id="trustMask"'));
  assert.ok(html.includes('id="trustContent"'));
  assert.match(js, /function openTrustSheet\(/);
  assert.match(js, /function renderTrustSheet\(/);
  assert.match(js, /#openTrustSheetBtn/);
  assert.ok(!sliceBetween(js, 'function renderLifeJournal(', 'function renderTrustSheet(').includes('有效授权'), '手账页不再混入授权审计');

  const settings = sliceBetween(html, 'data-view="settings"', 'id="drawerMask"');
  for (const title of ['宠物与陪伴', '权限与安全', '应用与账号']) {
    assert.ok(settings.includes(title), '设置缺少分组 ' + title);
  }
  assert.ok(settings.includes('id="openTrustSheetBtn"'));
  assert.ok(settings.includes('权限与记录'));
  assert.ok(settings.includes('id="settingsBackBtn"'));
  assert.ok(settings.includes('id="openPetProfileBtn"'));
  assert.ok(settings.includes('id="openPrefsBtn"'));
  assert.ok(settings.includes('id="openNotifySettingsBtn"'));
  assert.ok(settings.includes('id="openAboutSheetBtn"'));
  assert.ok(settings.includes('id="openInviteSheetBtn"'));
  assert.ok(settings.includes('id="openFeedbackBtn"'));
  assert.ok(!settings.includes('id="openPersonaBtn"'), '人设入口移到身份页');
  assert.ok(!settings.includes('id="openOwnerMemoryBtn"'), '记忆入口移到身份页');
  assert.ok(!settings.includes('id="ttsToggle"'), '通知开关进二级弹层');
  assert.ok(!settings.includes('id="settingsPersonaTagline"'));
  assert.ok(!settings.includes('id="settingsPetName"'));
  assert.ok(!settings.includes('id="savePersonaBtn"'));
  assert.ok(html.includes('id="personaMask"'));
  assert.ok(html.includes('id="petProfileMask"'));
  assert.ok(html.includes('id="settingsPersonaTagline"'));
  assert.ok(html.includes('id="settingsPetName"'));
  assert.ok(html.includes('id="savePersonaBtn"'));
  assert.ok(html.includes('id="savePetBtn"'));

  const identity = sliceBetween(html, 'id="petStatusMask"', 'id="petProfileMask"');
  assert.ok(identity.includes('id="identityEditPetBtn"'));
  assert.ok(identity.includes('id="openPersonaBtn"'));
  assert.ok(identity.includes('id="openOwnerMemoryBtn"'));
  assert.ok(identity.includes('id="companionTag"'));
  assert.ok(identity.includes('id="identityPersonaSummary"'));
  assert.ok(identity.includes('id="identityMemorySummary"'));

  const notifySheet = sliceBetween(html, 'id="notifySettingsMask"', 'id="aboutSettingsMask"');
  assert.ok(notifySheet.includes('id="ttsToggle"'));
  assert.ok(notifySheet.includes('id="knockPermissionBtn"'));
  assert.ok(notifySheet.includes('id="autoVisitToggle"'));
  const aboutSheet = sliceBetween(html, 'id="aboutSettingsMask"', 'id="inviteMask"');
  assert.ok(aboutSheet.includes('id="checkUpdateBtn"'));
  assert.ok(aboutSheet.includes('id="installUpdateBtn"'));
  assert.ok(aboutSheet.includes('id="settingsModelLabel"'));
  assert.ok(aboutSheet.includes('id="resetDataBtn"'));
  const inviteSheet = sliceBetween(html, 'id="inviteMask"', 'id="toast"');
  assert.ok(inviteSheet.includes('id="shareInviteBtn"'));
  assert.ok(inviteSheet.includes('id="settingsInviteHint"'));

  assert.match(js, /function openPersonaSheet\(/);
  assert.match(js, /function openPetProfileSheet\(/);
  assert.match(js, /function renderIdentitySummaries\(/);
  assert.match(js, /identityPersonaSummary/);
  assert.match(js, /identityMemorySummary/);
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
  assert.match(css, /\.drawer-mask\s*\{/);
  assert.match(css, /\.room-segment\s*\{/);
  assert.match(css, /\.identity-mask\s*\{/);
  assert.match(css, /\.settings-row-btn\s*\{/);
});

test('房间页以宠物交流为先：访客簿前置，默认能力不再展示权限字段，权限与记录移到设置', () => {
  const room = sliceBetween(html, 'data-view="room"', 'data-view="life"');
  const visitorPos = room.indexOf('访客簿');
  const membersPos = room.indexOf('房间里现在有谁');
  assert.ok(visitorPos >= 0 && membersPos > visitorPos, '访客簿应排在房间成员之前');
  assert.match(room, /让它去串门/);
  assert.doesNotMatch(room, /权限与记录/);
  assert.doesNotMatch(html, /大权限/);
  assert.doesNotMatch(js, /大权限/);
  assert.doesNotMatch(room, /默认能力直接用，不用授权/);
  assert.doesNotMatch(room, /查天气、搜网页、读网页这些默认只读能力/);
  assert.doesNotMatch(room, /点右侧状态标签可以学会或取消/);
  assert.match(room, /本来就会的/);
  assert.doesNotMatch(js, /权限：' \+ esc\(\(s\.permissions/);
  assert.match(js, /bigPermissionAreas/);
  assert.match(js, /trust-area-list/);
  assert.match(js, /去设置处理/);
  assert.doesNotMatch(js, /去房间处理/);
  assert.match(css, /\.trust-area-list\s*\{/);
});
