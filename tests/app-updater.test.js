import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('App 内置更新：原生插件下载并校验安装包后调起系统安装器', () => {
  const plugin = read('mobile/android/app/src/main/java/com/qiubin/aipet/AppUpdaterPlugin.java');
  const manifest = read('mobile/android/app/src/main/AndroidManifest.xml');
  const filePaths = read('mobile/android/app/src/main/res/xml/file_paths.xml');
  const appJs = read('src/web/app.js');
  const html = read('src/web/index.html');
  const css = read('src/web/styles.css');

  // 原生插件：只允许 HTTPS，App 内下载、校验 SHA-256、FileProvider 交给系统安装器
  assert.match(plugin, /public void downloadAndInstall\(PluginCall call\)/);
  assert.match(plugin, /HttpURLConnection/);
  assert.match(plugin, /"https"\.equalsIgnoreCase\(current\.getProtocol\(\)\)/);
  assert.match(plugin, /MessageDigest\.getInstance\("SHA-256"\)/);
  assert.match(plugin, /CHECKSUM_MISMATCH/);
  assert.match(plugin, /isLikelyApk/);
  assert.match(plugin, /FileProvider\.getUriForFile/);
  assert.match(plugin, /application\/vnd\.android\.package-archive/);
  assert.match(plugin, /Settings\.ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(plugin, /@ActivityCallback/);
  assert.match(plugin, /canRequestPackageInstalls\(\)/);
  assert.match(plugin, /notifyListeners\(UPDATE_EVENT/);

  // Android 清单：安装未知应用权限 + Android 11+ 包可见性声明；FileProvider 已可共用缓存目录
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /application\/vnd\.android\.package-archive/);
  assert.match(filePaths, /<cache-path\s+name="my_cache_images"\s+path="\."\s*\/>/);

  // 前端：设置页走内置下载进度，不再出现「打开下载链接」网页跳转；仅旧外壳保留兜底
  assert.doesNotMatch(html, /打开下载链接/);
  assert.match(html, /id="updateProgress"/);
  assert.match(css, /\.update-progress\s*\{/);
  assert.match(css, /@keyframes updateSlide/);
  assert.match(appJs, /typeof plug\.downloadAndInstall === 'function'/);
  assert.match(appJs, /plug\.downloadAndInstall\(payload\)/);
  assert.match(appJs, /addListener\('downloadProgress'/);
  assert.doesNotMatch(appJs, /打开下载链接/);
});

test('版本接口携带与线上 APK 一致的 SHA-256 校验值', () => {
  const versionSrc = read('src/core/app-version.js');
  const hashMatch = versionSrc.match(/apkSha256:\s*'([0-9a-f]{64})'/);
  assert.ok(hashMatch, 'app-version.js 必须带 64 位小写 SHA-256');
  assert.match(versionSrc, /versionCode:\s*11/);
  assert.match(versionSrc, /versionName:\s*'1\.5\.1'/);
  assert.match(read('src/worker.js'), /apkSha256:\s*APP_VERSION\.apkSha256/);
  assert.match(read('src/server.js'), /apkSha256:\s*APP_VERSION\.apkSha256/);
  assert.match(read('mobile/android/app/build.gradle'), /versionCode 11/);
  assert.match(read('mobile/android/app/build.gradle'), /versionName "1\.5\.1"/);
});
