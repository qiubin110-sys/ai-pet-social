import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'src/web/app.js'), 'utf8');

test('登录推广页安装引导：Android 下载 APK，iOS 展示添加到主屏幕步骤', () => {
  const start = html.indexOf('<section class="auth-install web-download-entry" id="authInstall"');
  const end = html.indexOf('</section>', start);
  assert.ok(start > 0 && end > start);
  const guide = html.slice(start, end);

  assert.ok(guide.includes('web-download-entry'));
  assert.ok(guide.includes('id="androidDownloadBtn"'));
  assert.ok(guide.includes('href="/download/ai-pet-social.apk"'));
  assert.ok(guide.includes('下载 Android 安装包'));
  assert.ok(guide.includes('iPhone 用户：添加到主屏幕使用'));
  assert.ok(guide.includes('Safari'));
  assert.ok(guide.includes('分享按钮'));
  assert.ok(guide.includes('添加到主屏幕'));
  assert.ok(guide.includes('后续版本自动更新'));
  assert.ok(guide.includes('id="installCopyLinkBtn"'));
  assert.ok(guide.includes('id="installInAppTip"'));
  assert.ok(guide.includes('微信 / 抖音内置浏览器'));
});

test('安装引导按设备类型和在 App 内浏览器切换展示，Standalone PWA 下隐藏', () => {
  // 头部在首屏渲染前识别 iOS / Android / 微信抖音内置浏览器
  assert.ok(html.includes("root.classList.add('device-ios')"));
  assert.ok(html.includes("root.classList.add('device-android')"));
  assert.ok(html.includes("root.classList.add('inapp-browser')"));
  assert.ok(html.includes("window.navigator.standalone === true"));
  assert.match(html, /iPhone\|iPad\|iPod/);
  assert.match(html, /MacIntel/);
  assert.match(html, /MicroMessenger\|aweme\|douyin\|bytedancewebview/);

  // iOS 只展示 PWA 步骤，Android 只展示 APK 下载
  assert.match(css, /html\.device-ios \.install-android-pane\s*\{\s*display: none;\s*\}/);
  assert.match(css, /html\.device-android \.install-ios-pane\s*\{\s*display: none;\s*\}/);
  assert.match(css, /html\.inapp-browser \.install-inapp-tip\s*\{\s*display: block;\s*\}/);
  assert.match(css, /html\.native-app \.web-download-entry\s*\{\s*display: none !important;\s*\}/);

  // 复制链接按钮写入剪贴板，并给 iOS 提示用 Safari 打开
  assert.ok(js.includes("var installCopyBtn = $('#installCopyLinkBtn');"));
  assert.ok(js.includes('copyInviteText(window.location.href)'));
  assert.ok(js.includes('请到 Safari 粘贴打开'));
  assert.ok(js.includes('window.navigator.standalone === true'));
});
