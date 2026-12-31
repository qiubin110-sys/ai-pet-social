package com.qiubin.aipet;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;

/**
 * 原生后台敲门提醒：前台服务定时轮询 /api/knock-watch，
 * 有新的敲门提醒时发系统通知，并通过通知角标让桌面图标显示未读提醒。
 * 不依赖 FCM / google-services.json，旧包没有该服务时网页端仍会在 App 内提醒。
 */
public class KnockNotifyService extends Service {
    public static final String PREFS = "knock_notify_prefs";
    public static final String KEY_TOKEN = "token";
    public static final String KEY_BASE_URL = "baseUrl";
    public static final String KEY_CONFIGURED_AT = "configuredAt";
    public static final String KEY_SEEN_IDS = "seenIds";
    public static final String KEY_POSTED_IDS = "postedIds";

    private static final String CHANNEL_ALERTS = "knock_alerts";
    private static final String CHANNEL_WATCH = "knock_watch";
    private static final int WATCH_NOTIFICATION_ID = 9109;
    private static final long POLL_INTERVAL_MS = 8000L;
    private static final long MAX_SKEW_MS = 120000L;

    private volatile boolean running = false;
    private Thread workerThread = null;

    public static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel alerts = new NotificationChannel(
                CHANNEL_ALERTS,
                "敲门提醒",
                NotificationManager.IMPORTANCE_HIGH
        );
        alerts.setDescription("有人来你的房间串门时提醒你");
        alerts.enableVibration(true);
        alerts.setShowBadge(true);
        manager.createNotificationChannel(alerts);
        NotificationChannel watch = new NotificationChannel(
                CHANNEL_WATCH,
                "后台守护",
                NotificationManager.IMPORTANCE_LOW
        );
        watch.setDescription("连宠在后台留意敲门声");
        watch.setShowBadge(false);
        watch.setSound(null, null);
        watch.enableVibration(false);
        manager.createNotificationChannel(watch);
    }

    public static boolean areNotificationsEnabled(Context context) {
        try {
            return NotificationManagerCompat.from(context).areNotificationsEnabled();
        } catch (Exception e) {
            return false;
        }
    }

    public static void openNotificationSettings(Context context) {
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + context.getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } catch (Exception ignored) {}
    }

    public static void start(Context context) {
        try {
            Intent intent = new Intent(context, KnockNotifyService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ContextCompat.startForegroundService(context, intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception ignored) {}
    }

    public static void stop(Context context) {
        try {
            context.stopService(new Intent(context, KnockNotifyService.class));
        } catch (Exception ignored) {}
    }

    /** JS 同步未读数：清零时撤掉系统通知，让桌面角标也跟着消失。 */
    public static void syncUnread(Context context, int count) {
        if (count <= 0) {
            cancelPosted(context);
        }
    }

    private static void cancelPosted(Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            Set<String> ids = new HashSet<>(prefs.getStringSet(KEY_POSTED_IDS, Collections.emptySet()));
            NotificationManagerCompat manager = NotificationManagerCompat.from(context);
            for (String raw : ids) {
                try {
                    manager.cancel(Integer.parseInt(raw));
                } catch (Exception ignored) {}
            }
            prefs.edit().putStringSet(KEY_POSTED_IDS, new HashSet<>()).apply();
        } catch (Exception ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels(this);
        try {
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_WATCH)
                    .setSmallIcon(R.drawable.ic_stat_knock)
                    .setContentTitle("连宠在守护你的房间")
                    .setContentText("有人来敲门时会在通知栏提醒你")
                    .setOngoing(true)
                    .setShowWhen(false)
                    .setPriority(NotificationCompat.PRIORITY_LOW)
                    .setCategory(NotificationCompat.CATEGORY_SERVICE)
                    .setContentIntent(buildOpenIntent());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(WATCH_NOTIFICATION_ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(WATCH_NOTIFICATION_ID, builder.build());
            }
        } catch (Exception ignored) {}
        startWorker();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startWorker();
        return START_STICKY;
    }

    private void startWorker() {
        if (running && workerThread != null && workerThread.isAlive()) return;
        running = true;
        workerThread = new Thread(new Runnable() {
            @Override
            public void run() {
                pollLoop();
            }
        }, "knock-notify-watch");
        workerThread.setDaemon(true);
        workerThread.start();
    }

    @Override
    public void onDestroy() {
        running = false;
        if (workerThread != null) {
            workerThread.interrupt();
            workerThread = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private PendingIntent buildOpenIntent() {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, WATCH_NOTIFICATION_ID, launch, flags);
    }

    private void pollLoop() {
        while (running) {
            try {
                pollOnce();
            } catch (Exception ignored) {}
            try {
                Thread.sleep(POLL_INTERVAL_MS);
            } catch (InterruptedException e) {
                break;
            }
        }
    }

    private void pollOnce() throws Exception {
        SharedPreferences prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String token = prefs.getString(KEY_TOKEN, "");
        String baseUrl = prefs.getString(KEY_BASE_URL, "");
        if (token == null || token.isEmpty() || baseUrl == null || baseUrl.isEmpty()) return;
        JSONObject res = postWatch(baseUrl, token);
        if (res == null || !res.optBoolean("ok", false)) return;
        int unread = Math.max(0, res.optInt("unread", 0));
        JSONArray items = res.optJSONArray("items");
        if (unread <= 0) {
            cancelPosted(this);
            return;
        }
        if (items == null) return;
        long configuredAt = prefs.getLong(KEY_CONFIGURED_AT, 0L);
        Set<String> seen = new HashSet<>(prefs.getStringSet(KEY_SEEN_IDS, Collections.emptySet()));
        Set<String> posted = new HashSet<>(prefs.getStringSet(KEY_POSTED_IDS, Collections.emptySet()));
        boolean changed = false;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id", "");
            if (id.isEmpty() || seen.contains(id)) continue;
            long createdMs = parseTime(item.optString("createdAt", ""));
            if (configuredAt > 0 && createdMs > 0 && createdMs + MAX_SKEW_MS < configuredAt) {
                seen.add(id);
                changed = true;
                continue;
            }
            seen.add(id);
            changed = true;
            int nid = notificationId(id);
            postKnock(item, nid, unread);
            posted.add(String.valueOf(nid));
        }
        if (changed) {
            if (seen.size() > 120) {
                Set<String> trimmed = new HashSet<>();
                int n = 0;
                for (String id : seen) {
                    trimmed.add(id);
                    if (++n >= 80) break;
                }
                seen = trimmed;
            }
            prefs.edit().putStringSet(KEY_SEEN_IDS, seen).putStringSet(KEY_POSTED_IDS, posted).commit();
        }
    }

    private int notificationId(String id) {
        int hash = ("knock:" + id).hashCode();
        if (hash == 0) hash = 9101;
        return Math.abs(hash);
    }

    private long parseTime(String value) {
        if (value == null || value.isEmpty()) return 0L;
        String[] patterns = new String[] {
                "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
                "yyyy-MM-dd'T'HH:mm:ss'Z'",
                "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
                "yyyy-MM-dd'T'HH:mm:ssXXX"
        };
        for (String pattern : patterns) {
            try {
                SimpleDateFormat fmt = new SimpleDateFormat(pattern, Locale.US);
                if (pattern.endsWith("'Z'")) fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
                java.util.Date date = fmt.parse(value);
                if (date != null) return date.getTime();
            } catch (Exception ignored) {}
        }
        return 0L;
    }

    private void postKnock(JSONObject item, int nid, int unread) {
        try {
            String title = item.optString("title", "有人来敲门啦");
            String body = item.optString("body", "");
            Intent launch = new Intent(this, MainActivity.class);
            launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            launch.putExtra("knock_open", true);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, nid, launch, flags);
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ALERTS)
                    .setSmallIcon(R.drawable.ic_stat_knock)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_SOCIAL)
                    .setNumber(Math.max(1, unread))
                    .setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL)
                    .setContentIntent(pi);
            NotificationManagerCompat.from(this).notify(nid, builder.build());
        } catch (Exception ignored) {}
    }

    private JSONObject postWatch(String baseUrl, String token) throws Exception {
        String cleanBase = baseUrl;
        while (cleanBase.endsWith("/")) cleanBase = cleanBase.substring(0, cleanBase.length() - 1);
        URL url = new URL(cleanBase + "/api/knock-watch");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(6000);
        conn.setReadTimeout(6000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        JSONObject req = new JSONObject();
        req.put("token", token);
        try (OutputStream os = conn.getOutputStream()) {
            os.write(req.toString().getBytes(StandardCharsets.UTF_8));
        }
        int code = conn.getResponseCode();
        InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        StringBuilder sb = new StringBuilder();
        if (stream != null) {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) sb.append(line);
            }
        }
        conn.disconnect();
        if (code != 200) return null;
        return new JSONObject(sb.toString());
    }
}
