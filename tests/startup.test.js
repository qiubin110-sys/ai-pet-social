import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

test('启动回归：直接进入聊天主页，无「正在打开」启动层，未登录/未 onboarding 才切走', () => {
  const root = process.cwd();
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(root, 'src/web/sw.js'), 'utf8');

  // 第一帧直接就是聊天主页：没有 booting 类、没有启动层、没有「正在打开…」占位
  assert.match(html, /<div class="phone" id="phone">/);
  assert.match(html, /<section class="view active" data-view="home">/);
  assert.doesNotMatch(html, /boot-layer|boot-cloud|boot-text|booting|正在打开…/);
  assert.doesNotMatch(css, /\.boot-layer|\.phone\.booting|\.boot-cloud|\.boot-text|@keyframes boot-float/);
  assert.ok(!appJs.includes('booting'), '启动层逻辑应从 app.js 彻底移除');

  // 未登录/未完成 onboarding 时仍不露出主界面
  assert.match(css, /\.phone\.auth-locked \.screen,\s*\.phone\.auth-locked \.onboarding,\s*\.phone\.auth-locked \.tabbar \{ display: none !important; \}/);
  assert.match(css, /\.phone\.onboarding-locked \.screen,\s*\.phone\.onboarding-locked \.tabbar \{ display: none !important; \}/);

  // showAuth：先加 auth-locked 隐藏主界面，再显示登录页
  const showAuthBody = sliceBetween(appJs, 'function showAuth(mode) {', 'function hideAuth() {');
  const idxAddLock = showAuthBody.indexOf("phone.classList.add('auth-locked')");
  const idxShowAuth = showAuthBody.indexOf('screen.hidden = false');
  assert.ok(idxAddLock > 0 && idxShowAuth > idxAddLock, 'showAuth 必须先加 auth-locked，再显示登录页');

  // enterSession：不提前 hideAuth，先让聊天主页可见，等 /api/state 渲染完成后再同步刷新
  const enterBody = sliceBetween(appJs, 'function enterSession(user, initialState) {', '/** 打开 App 后异步触发每日动态检查');
  assert.ok(!enterBody.includes('hideAuth()'), 'enterSession 不应提前调用 hideAuth');
  assert.ok(enterBody.includes('refreshState().then(function () {\n      showSessionAfterRender();'), '无 state 时先展示聊天主页，等 /api/state 成功后再刷新');
  assert.ok(enterBody.indexOf('applySnapshot(initialState);') < enterBody.indexOf('showSessionAfterRender();'), 'login 返回完整 state 时先 applySnapshot 再显示界面');
  assert.ok(enterBody.includes('加载失败：'), 'state 加载失败要落到登录页并给出明确错误文案');

  // 渲染完成后在同一同步流程内收起登录页并解锁主界面
  const revealMainBody = sliceBetween(appJs, 'function revealMainAfterRender() {', 'function revealOnboardingAfterRender() {');
  assert.ok(revealMainBody.indexOf('hideAuth();') < revealMainBody.indexOf("phone.classList.remove('auth-locked')"));
  assert.ok(revealMainBody.includes("phone.classList.remove('onboarding-locked')"));
  const showSessionBody = sliceBetween(appJs, 'function showSessionAfterRender() {', 'function enterSession(user, initialState) {');
  assert.ok(showSessionBody.indexOf('setView(\'home\');') < showSessionBody.indexOf('revealMainAfterRender();'), '先切到主页再揭开主界面');
  assert.ok(showSessionBody.includes('revealOnboardingAfterRender();'));

  const revealObBody = sliceBetween(appJs, 'function revealOnboardingAfterRender() {', 'function showSessionAfterRender() {');
  assert.ok(revealObBody.includes("phone.classList.remove('auth-locked')"));
  assert.ok(revealObBody.includes("phone.classList.add('onboarding-locked')"), '未完成 onboarding 时只显示配置页');

  // applySnapshot：未 onboarding 时加锁；onboarding 完成后 renderAll 结束才解锁
  const applyBody = sliceBetween(appJs, 'function applySnapshot(data) {', 'function renderAll() {');
  assert.ok(applyBody.includes("phone.classList.add('onboarding-locked')"));
  const idxRenderAll = applyBody.indexOf('renderAll();');
  const idxUnlock = applyBody.indexOf("phone.classList.remove('onboarding-locked')");
  assert.ok(idxRenderAll > 0 && idxUnlock > idxRenderAll, 'applySnapshot 应先 renderAll 再移除 onboarding 遮罩');

  // finishOnboarding：返回完整 state 时先 applySnapshot 再显示主界面
  const finishBody = sliceBetween(appJs, 'function finishOnboarding() {', 'function renderTabs() {');
  assert.ok(finishBody.indexOf('applySnapshot(res.state);') < finishBody.indexOf('showSessionAfterRender();'));

  // 启动壳缓存升级到 v21（去掉启动层，首屏直接进聊天主页）
  assert.ok(swJs.includes("const CACHE_NAME = 'lianchong-v21';"));
  assert.ok(!swJs.includes("const CACHE_NAME = 'ai-pet-social-v4';"));
});

test('品牌一致：应用名统一为「连宠」', () => {
  const root = process.cwd();
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src/web/manifest.webmanifest'), 'utf8'));
  const inviteJs = fs.readFileSync(path.join(root, 'src/core/invite.js'), 'utf8');
  const capacitor = JSON.parse(fs.readFileSync(path.join(root, 'mobile/capacitor.config.json'), 'utf8'));
  const strings = fs.readFileSync(path.join(root, 'mobile/android/app/src/main/res/values/strings.xml'), 'utf8');
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

  assert.match(html, /<title>连宠<\/title>/);
  assert.match(html, /<h1>连宠<\/h1>/);
  assert.ok(html.includes('<b>连宠</b>'));
  assert.ok(html.includes('content="连宠"'));
  assert.ok(appJs.includes("document.title = o.name + ' · 连宠';"));
  assert.ok(appJs.includes('邀请你一起内测「连宠」'));
  assert.equal(manifest.name, '连宠');
  assert.equal(manifest.short_name, '连宠');
  assert.ok(inviteJs.includes('邀请你一起内测「连宠」'));
  assert.equal(capacitor.appName, '连宠');
  assert.match(strings, /<string name="app_name">连宠<\/string>/);
  assert.match(strings, /<string name="title_activity_main">连宠<\/string>/);
  assert.equal(packageJson.version, '1.5.1');
  assert.ok(!html.includes('AI 宠物社交'));
  assert.ok(!appJs.includes('AI 宠物社交'));
  assert.ok(!strings.includes('AI宠物社交'));
});
