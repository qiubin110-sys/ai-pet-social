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

test('启动回归：首屏 booting 隐藏占位页，state 渲染完成前不揭开，未 onboarding 只显示配置页', () => {
  const root = process.cwd();
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(root, 'src/web/sw.js'), 'utf8');

  // 第一帧：手机壳自带 booting，启动层包含云朵图标与“正在打开…”
  assert.match(html, /<div class="phone booting" id="phone">/);
  assert.match(html, /<div class="boot-layer"[^>]*>[\s\S]*?☁️[\s\S]*?正在打开…[\s\S]*?<\/div>\s*<div class="connbar"/);
  // 主界面/底栏/登录/引导在 booting 时全部隐藏
  assert.match(css, /\.phone\.booting \.screen,\s*\.phone\.booting \.tabbar,\s*\.phone\.booting \.auth-screen,\s*\.phone\.booting \.onboarding \{ display: none !important; \}/);
  assert.match(css, /\.phone\.booting \.boot-layer \{ display: flex; \}/);
  // 未完成 onboarding 时不露出默认占位主界面
  assert.match(css, /\.phone\.onboarding-locked \.screen,\s*\.phone\.onboarding-locked \.tabbar \{ display: none !important; \}/);

  // showAuth：先移除 booting、保持 auth-locked，再显示登录页
  const showAuthBody = sliceBetween(appJs, 'function showAuth(mode) {', 'function hideAuth() {');
  const idxRemoveBoot = showAuthBody.indexOf("phone.classList.remove('booting')");
  const idxAddLock = showAuthBody.indexOf("phone.classList.add('auth-locked')");
  const idxShowAuth = showAuthBody.indexOf('screen.hidden = false');
  assert.ok(idxRemoveBoot > 0 && idxAddLock > idxRemoveBoot && idxShowAuth > idxAddLock, 'showAuth 必须先移除 booting、保持 auth-locked，再显示登录页');

  // enterSession：不再提前 hideAuth，也不在拿到 state 前移除 booting
  const enterBody = sliceBetween(appJs, 'function enterSession(user, initialState) {', '/** 打开 App 后异步触发每日动态检查');
  assert.ok(!enterBody.includes('hideAuth()'), 'enterSession 不应提前调用 hideAuth 露出占位页');
  assert.ok(!enterBody.includes("phone.classList.remove('booting')"), 'enterSession 不应在 applySnapshot/renderAll 前移除 booting');
  assert.ok(enterBody.includes('refreshState().then(function () {\n      showSessionAfterRender();'), '无 state 时保持 booting，等 /api/state 成功后再揭开');
  assert.ok(enterBody.indexOf('applySnapshot(initialState);') < enterBody.indexOf('showSessionAfterRender();'), 'login 返回完整 state 时先 applySnapshot 再显示界面');
  assert.ok(enterBody.includes('加载失败：'), 'state 加载失败要落到登录页并给出明确错误文案');

  // 渲染完成后再同一同步流程内移除 booting 与 auth-locked
  const revealMainBody = sliceBetween(appJs, 'function revealMainAfterRender() {', 'function revealOnboardingAfterRender() {');
  assert.ok(revealMainBody.indexOf('hideAuth();') < revealMainBody.indexOf("phone.classList.remove('booting')"));
  assert.ok(revealMainBody.includes("phone.classList.remove('auth-locked')"));
  assert.ok(revealMainBody.includes("phone.classList.remove('onboarding-locked')"));
  const showSessionBody = sliceBetween(appJs, 'function showSessionAfterRender() {', 'function enterSession(user, initialState) {');
  assert.ok(showSessionBody.indexOf('setView(\'home\');') < showSessionBody.indexOf('revealMainAfterRender();'), '先切到主页再揭开主界面');
  assert.ok(showSessionBody.includes('revealOnboardingAfterRender();'));

  const revealObBody = sliceBetween(appJs, 'function revealOnboardingAfterRender() {', 'function showSessionAfterRender() {');
  assert.ok(revealObBody.includes("phone.classList.remove('booting')"));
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

  // 启动壳缓存升级到 v16（默认能力/大权限与房间页收口）
  assert.ok(swJs.includes("const CACHE_NAME = 'lianchong-v16';"));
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
