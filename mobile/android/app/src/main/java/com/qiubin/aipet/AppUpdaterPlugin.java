package com.qiubin.aipet;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.List;
import java.util.Locale;

/** APP 内更新：读取当前版本、在 App 内下载安装包并校验 SHA-256，然后调起系统安装器。 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String UPDATE_EVENT = "downloadProgress";
    private static final long MAX_APK_BYTES = 80L * 1024L * 1024L;
    private static final Object UPDATE_LOCK = new Object();
    private static boolean updateRunning = false;

    private static class UpdateException extends Exception {
        final String code;

        UpdateException(String message, String code) {
            super(message);
            this.code = code;
        }
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionName", info.versionName == null ? "" : info.versionName);
            ret.put("versionCode", code);
            ret.put("packageName", getContext().getPackageName());
            ret.put("canInstall", canRequestPackageInstalls());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取版本信息失败", e);
        }
    }

    /** 兼容旧版前端：仅打开外部下载地址。新版前端改用 downloadAndInstall。 */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("缺少下载地址");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url.trim()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("打开下载链接失败", e);
        }
    }

    /**
     * 在 App 内下载 APK 并调起系统安装器。
     * 参数：url、versionName、versionCode、sha256（可选但生产必传）。
     * 进度通过 downloadProgress 事件上报：phase=permission/downloading/verifying。
     */
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url", "");
        String versionName = call.getString("versionName", "");
        Integer versionCode = call.getInt("versionCode", 0);
        String sha256 = call.getString("sha256", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("缺少安装包地址", "MISSING_URL");
            return;
        }
        if (versionName == null) versionName = "";
        if (versionCode == null) versionCode = 0;
        if (sha256 == null) sha256 = "";
        sha256 = sha256.trim().toLowerCase(Locale.ROOT);
        if (!sha256.isEmpty() && !sha256.matches("[0-9a-f]{64}")) {
            call.reject("安装包校验值格式不正确", "INVALID_SHA256");
            return;
        }

        synchronized (UPDATE_LOCK) {
            if (updateRunning) {
                call.reject("已有更新正在下载，请稍候", "BUSY");
                return;
            }
            updateRunning = true;
        }

        if (!canRequestPackageInstalls()) {
            emitState("permission", 0, 0, 0);
            try {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())
                );
                if (getActivity() == null) {
                    throw new IllegalStateException("Activity not available");
                }
                startActivityForResult(call, intent, "installPermissionResult");
            } catch (Exception e) {
                releaseUpdateLock();
                call.reject("无法打开安装权限设置，请稍后重试", "PERMISSION_SETTINGS_FAILED", e);
            }
            return;
        }

        launchDownloadThread(call, url.trim(), versionName, versionCode, sha256);
    }

    @ActivityCallback
    private void installPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            releaseUpdateLock();
            return;
        }
        if (!canRequestPackageInstalls()) {
            releaseUpdateLock();
            call.reject("需要允许「连宠」安装未知应用后再试", "INSTALL_PERMISSION_DENIED");
            return;
        }
        String url = call.getString("url", "");
        String versionName = call.getString("versionName", "");
        Integer versionCode = call.getInt("versionCode", 0);
        String sha256 = call.getString("sha256", "");
        launchDownloadThread(
                call,
                url == null ? "" : url.trim(),
                versionName == null ? "" : versionName,
                versionCode == null ? 0 : versionCode,
                sha256 == null ? "" : sha256.trim().toLowerCase(Locale.ROOT)
        );
    }

    private void launchDownloadThread(PluginCall call, String url, String versionName, int versionCode, String sha256) {
        new Thread(() -> performDownloadAndInstall(call, url, versionName, versionCode, sha256), "AppUpdater").start();
    }

    private void performDownloadAndInstall(PluginCall call, String url, String versionName, int versionCode, String sha256) {
        File tempFile = null;
        try {
            if (url.isEmpty()) throw new UpdateException("缺少安装包地址", "MISSING_URL");
            File dir = new File(getContext().getCacheDir(), "updates");
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建更新缓存目录");
            String safeName = versionCode > 0 ? ("lianchong-" + versionCode + ".apk") : "lianchong-update.apk";
            File apkFile = new File(dir, safeName);
            pruneOldUpdates(dir, apkFile);

            boolean reuse = apkFile.exists() && apkFile.length() > 0 && (sha256.isEmpty() || sha256(apkFile).equalsIgnoreCase(sha256));
            if (!reuse) {
                if (apkFile.exists() && !apkFile.delete()) throw new IOException("无法清理旧安装包");
                tempFile = new File(dir, safeName + ".part");
                if (tempFile.exists() && !tempFile.delete()) throw new IOException("无法清理临时文件");
                downloadToFile(url, tempFile);
                emitState("verifying", 100, tempFile.length(), tempFile.length());
                if (!sha256.isEmpty()) {
                    String actual = sha256(tempFile);
                    if (!actual.equalsIgnoreCase(sha256)) {
                        throw new UpdateException("安装包校验失败，请重试", "CHECKSUM_MISMATCH");
                    }
                }
                if (!isLikelyApk(tempFile)) {
                    throw new UpdateException("下载的安装包无效，请重试", "INVALID_APK");
                }
                if (apkFile.exists() && !apkFile.delete()) throw new IOException("无法保存新安装包");
                if (!tempFile.renameTo(apkFile)) throw new IOException("无法保存安装包");
                tempFile = null;
            } else {
                emitState("verifying", 100, apkFile.length(), apkFile.length());
            }

            if (!canRequestPackageInstalls()) {
                throw new UpdateException("需要允许「连宠」安装未知应用后再试", "INSTALL_PERMISSION_DENIED");
            }
            launchInstaller(apkFile);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("launched", true);
            ret.put("versionCode", versionCode);
            ret.put("versionName", versionName);
            ret.put("bytes", apkFile.length());
            releaseUpdateLock();
            resolveOnUi(call, ret);
        } catch (UpdateException e) {
            releaseUpdateLock();
            if (tempFile != null) tempFile.delete();
            rejectOnUi(call, e.getMessage(), e.code, e);
        } catch (Exception e) {
            releaseUpdateLock();
            if (tempFile != null) tempFile.delete();
            String msg = e.getMessage();
            if (msg == null || msg.trim().isEmpty()) msg = "网络异常，请检查网络后重试";
            rejectOnUi(call, "下载更新失败：" + msg, "DOWNLOAD_FAILED", e);
        }
    }

    private void downloadToFile(String urlString, File target) throws IOException, UpdateException {
        HttpURLConnection conn = null;
        URL current = new URL(urlString);
        for (int redirects = 0; redirects <= 5; redirects++) {
            if (!"https".equalsIgnoreCase(current.getProtocol())) {
                throw new UpdateException("仅支持 HTTPS 更新地址", "INSECURE_URL");
            }
            conn = (HttpURLConnection) current.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(60000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream, */*");
            conn.setRequestProperty("User-Agent", "LianchongAppUpdater/1.0 (Android)");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                conn = null;
                if (location == null || location.trim().isEmpty()) {
                    throw new UpdateException("更新下载跳转地址无效", "REDIRECT_INVALID");
                }
                current = new URL(current, location.trim());
                continue;
            }
            if (code != 200) {
                conn.disconnect();
                conn = null;
                throw new UpdateException("更新下载失败（HTTP " + code + "）", "HTTP_" + code);
            }
            break;
        }
        if (conn == null) {
            throw new UpdateException("更新下载跳转次数过多", "TOO_MANY_REDIRECTS");
        }

        long total = conn.getContentLengthLong();
        if (total > MAX_APK_BYTES) {
            conn.disconnect();
            throw new UpdateException("安装包大小异常", "APK_TOO_LARGE");
        }
        long downloaded = 0;
        int lastPercent = -1;
        byte[] buffer = new byte[8192];
        InputStream input = null;
        FileOutputStream output = null;
        try {
            input = conn.getInputStream();
            output = new FileOutputStream(target);
            int read;
            long lastReport = 0;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
                downloaded += read;
                if (downloaded > MAX_APK_BYTES) {
                    throw new UpdateException("安装包大小异常", "APK_TOO_LARGE");
                }
                long now = System.currentTimeMillis();
                int percent = total > 0 ? (int) Math.min(100, (downloaded * 100L) / total) : -1;
                if ((total > 0 && percent != lastPercent) || (total <= 0 && now - lastReport > 150)) {
                    lastPercent = percent;
                    lastReport = now;
                    emitState("downloading", percent, downloaded, total);
                }
            }
            output.flush();
            if (downloaded <= 0) throw new IOException("安装包内容为空");
            if (total > 0 && downloaded != total) throw new IOException("下载未完成，请重试");
            emitState("downloading", 100, downloaded, total > 0 ? total : downloaded);
        } finally {
            if (output != null) try { output.close(); } catch (IOException ignored) {}
            if (input != null) try { input.close(); } catch (IOException ignored) {}
            conn.disconnect();
        }
    }

    private void pruneOldUpdates(File dir, File keep) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (!f.equals(keep)) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    private static boolean isLikelyApk(File file) {
        if (file.length() < 1024) return false;
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] header = new byte[4];
            return input.read(header) == 4
                    && header[0] == 0x50 && header[1] == 0x4B
                    && header[2] == 0x03 && header[3] == 0x04;
        } catch (IOException e) {
            return false;
        }
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) digest.update(buffer, 0, read);
        }
        byte[] hash = digest.digest();
        StringBuilder hex = new StringBuilder(hash.length * 2);
        for (byte b : hash) hex.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return hex.toString();
    }

    private boolean canRequestPackageInstalls() {
        if (Build.VERSION.SDK_INT < 26) return true;
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    private void launchInstaller(File apkFile) throws Exception {
        Context context = getContext();
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apkFile);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.setClipData(ClipData.newRawUri("apk", uri));
        List<ResolveInfo> matches = context.getPackageManager().queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
        for (ResolveInfo match : matches) {
            context.grantUriPermission(match.activityInfo.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        Activity activity = getActivity();
        if (activity != null) activity.startActivity(intent);
        else context.startActivity(intent);
    }

    private void emitState(String phase, int progress, long downloaded, long total) {
        JSObject data = new JSObject();
        data.put("phase", phase);
        data.put("progress", progress);
        data.put("downloaded", downloaded);
        data.put("total", total);
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> notifyListeners(UPDATE_EVENT, data));
        } else {
            notifyListeners(UPDATE_EVENT, data);
        }
    }

    private void resolveOnUi(PluginCall call, JSObject ret) {
        Activity activity = getActivity();
        if (activity != null) activity.runOnUiThread(() -> call.resolve(ret));
        else call.resolve(ret);
    }

    private void rejectOnUi(PluginCall call, String message, String code, Exception ex) {
        Activity activity = getActivity();
        if (activity != null) activity.runOnUiThread(() -> call.reject(message, code, ex));
        else call.reject(message, code, ex);
    }

    private void releaseUpdateLock() {
        synchronized (UPDATE_LOCK) {
            updateRunning = false;
        }
    }
}
