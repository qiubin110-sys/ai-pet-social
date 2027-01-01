import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');

test('移动端键盘弹出时收起顶部身份条和底栏，让聊天输入框留在键盘上方', () => {
  const homeStart = html.indexOf('data-view="home"');
  const homeEnd = html.indexOf('data-view="room"', homeStart);
  const homeHtml = html.slice(homeStart, homeEnd);
  assert.ok(homeHtml.includes('id="chatInput"'));
  assert.ok(homeHtml.indexOf('class="home-top"') < homeHtml.indexOf('class="card chat-card"'));
  assert.ok(homeHtml.includes('id="chatForm"'));
  assert.ok(!homeHtml.includes('class="pet-stage"'), '首页不再展示大型宠物展台');
  assert.ok(!homeHtml.includes('class="status-card"'), '首页不再常驻大状态卡');

  assert.match(css, /html\.keyboard-open \.connbar\s*\{\s*display: none !important;\s*\}/);
  assert.match(css, /html\.keyboard-open \.tabbar\s*\{\s*display: none !important;\s*\}/);
  assert.match(css, /html\.keyboard-open \.view\[data-view="home"\] \.home-top,[\s\S]*?\.knock-banner\s*\{\s*display: none !important;\s*\}/);
  assert.match(css, /html\.keyboard-open \.view\[data-view="home"\]\.active\s*\{[^}]*padding-bottom: calc\(10px \+ var\(--safe-bottom\)\);/);
  assert.match(css, /html\.keyboard-open \.view\[data-view="home"\] \.chat-card\s*\{[^}]*min-height: 0;/);
  assert.match(css, /html\.keyboard-open \.view\[data-view="home"\] \.chat-list\s*\{[^}]*min-height: 36px;/);
});

test('聊天输入框聚焦/失焦与视口变化会切换键盘态并保持输入框可见', () => {
  assert.ok(js.includes("chatInputEl.addEventListener('focus'"));
  assert.ok(js.includes("chatInputEl.addEventListener('blur'"));
  assert.ok(js.includes("chatInputEl.addEventListener('input'"));
  assert.ok(js.includes("window.visualViewport.addEventListener('resize', handleViewportChange)"));
  assert.ok(js.includes("window.addEventListener('resize', handleViewportChange)"));
  assert.ok(js.includes("root.classList.toggle('keyboard-open', next)"));
  assert.ok(js.includes('homeView.scrollTop = homeView.scrollHeight'));
  assert.ok(js.includes('function isCompactKeyboardEnv()'));
  assert.ok(js.includes("window.matchMedia('(hover: none) and (pointer: coarse)')"));
  assert.ok(js.includes("document.documentElement.classList.contains('native-app')"));
  assert.match(js, /function setView\(view\) \{[\s\S]*?if \(view !== 'home' && document\.documentElement\.classList\.contains\('keyboard-open'\)\) \{\s*setChatKeyboardOpen\(false\);/);
});
