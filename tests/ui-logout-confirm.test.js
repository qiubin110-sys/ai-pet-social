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

function ruleBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}'));
  assert.ok(match, `missing CSS rule: ${selector}`);
  return match[1];
}

test('退出登录需要二次确认：先弹确认层，点“退出登录”不会直接退出账号', () => {
  assert.match(js, /settingsLogoutBtn\.addEventListener\('click', openLogoutConfirm\)/);
  assert.doesNotMatch(js, /settingsLogoutBtn\.addEventListener\('click', logout\)/);
  assert.match(js, /logoutConfirmBtn\.addEventListener\('click', logout\)/);
  assert.match(js, /function openLogoutConfirm\(\) \{[\s\S]*?mask\.classList\.add\('open'\);[\s\S]*?mask\.setAttribute\('aria-hidden', 'false'\);/);
  assert.match(js, /function closeLogoutConfirm\(\) \{[\s\S]*?mask\.classList\.remove\('open'\);[\s\S]*?mask\.setAttribute\('aria-hidden', 'true'\);/);
  assert.match(js, /function logout\(\) \{\s*if \(logoutBusy\) return;\s*logoutBusy = true;\s*closeLogoutConfirm\(\);/);
  assert.match(js, /api\('\/api\/auth\/logout', \{ method: 'POST', body: \{\} \}\)/);
});

test('退出确认层：默认焦点落在取消按钮，点取消、点遮罩都只关闭确认层不退出', () => {
  assert.match(js, /if \(cancelBtn\) \{\s*try \{ cancelBtn\.focus\(\{ preventScroll: true \}\); \} catch \(e\) \{\}\s*\}/);
  assert.match(js, /logoutCancelBtn\.addEventListener\('click', closeLogoutConfirm\)/);
  assert.match(js, /logoutConfirmMask\.addEventListener\('click', function \(e\) \{\s*if \(e\.target === logoutConfirmMask\) closeLogoutConfirm\(\);/);
  const showAuthBody = sliceBetween(js, 'function showAuth(mode) {', 'function hideAuth() {');
  assert.match(showAuthBody, /var logoutConfirmMask = \$\('#logoutConfirmMask'\);[\s\S]*?logoutConfirmMask\.classList\.remove\('open'\);[\s\S]*?logoutConfirmMask\.setAttribute\('aria-hidden', 'true'\);/);
});

test('退出确认层结构：标题与说明齐全，取消在前且是主按钮，确认退出在后且是弱化文字按钮', () => {
  const modal = sliceBetween(html, 'id="logoutConfirmMask"', '<div class="toast"');
  assert.match(modal, /class="sheet logout-confirm-sheet" role="dialog" aria-modal="true"/);
  assert.ok(modal.includes('要退出登录吗？'));
  assert.ok(modal.includes('退出后需要重新输入账号和密码才能回来。'));
  const cancelIdx = modal.indexOf('id="logoutCancelBtn"');
  const confirmIdx = modal.indexOf('id="logoutConfirmBtn"');
  assert.ok(cancelIdx > 0 && confirmIdx > cancelIdx, '取消按钮应排在确认退出之前');
  assert.match(modal, /class="primary-btn logout-cancel-btn" id="logoutCancelBtn">取消<\/button>/);
  assert.match(modal, /class="logout-confirm-btn" id="logoutConfirmBtn">确认退出<\/button>/);
});

test('退出确认层样式：取消醒目（主按钮满宽），确认退出低调（透明小字弱色），且不用毛玻璃', () => {
  const actions = ruleBody('.logout-confirm-actions');
  assert.match(actions, /flex-direction:\s*column/);
  const primary = ruleBody('.logout-confirm-actions .primary-btn');
  assert.match(primary, /width:\s*100%/);
  assert.match(primary, /padding:\s*14px/);
  assert.match(primary, /font-size:\s*15px/);
  const confirm = ruleBody('.logout-confirm-btn');
  assert.match(confirm, /background:\s*transparent/);
  assert.match(confirm, /color:\s*#b0a4bd/);
  assert.match(confirm, /font-size:\s*12px/);
  assert.doesNotMatch(ruleBody('.logout-confirm-sheet'), /backdrop-filter/);
});
