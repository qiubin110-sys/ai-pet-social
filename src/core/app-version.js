/** 应用版本信息：APP 内“检查更新”以此为准，发布新 APK 时与 android/app/build.gradle 同步递增。 */
export const APP_VERSION = {
  versionCode: 9,
  versionName: '1.4.4',
  releasedAt: '2027-01-01',
  notes: '1.4.4 App 内置更新：在应用内直接下载新版本安装包并校验 SHA-256，下载完成后调起系统安装界面，不再跳转浏览器；首次升级到 1.4.4 后，后续版本都可直接在 App 内更新。',
  apkPath: '/download/ai-pet-social.apk',
  apkSha256: '6712613b8a5a0a10ba8bebc40260a70040325df0c719623bfe27457aa387fc99',
};
