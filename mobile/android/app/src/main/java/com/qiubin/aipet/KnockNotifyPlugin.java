package com.qiubin.aipet;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 敲门提醒原生桥接：绑定设备 token、启动后台守护服务、同步未读角标、打开系统通知设置。 */
@CapacitorPlugin(name = "KnockNotify")
public class KnockNotifyPlugin extends Plugin {

    @PluginMethod
    public void configure(PluginCall call) {
        String token = call.getString("token");
        String baseUrl = call.getString("baseUrl");
        if (token == null || token.trim().isEmpty() || baseUrl == null || baseUrl.trim().isEmpty()) {
            call.reject("缺少设备标识或服务地址");
            return;
        }
        Context context = getContext();
        SharedPreferences prefs = context.getSharedPreferences(KnockNotifyService.PREFS, Context.MODE_PRIVATE);
        String oldToken = prefs.getString(KnockNotifyService.KEY_TOKEN, "");
        SharedPreferences.Editor editor = prefs.edit()
                .putString(KnockNotifyService.KEY_TOKEN, token.trim())
                .putString(KnockNotifyService.KEY_BASE_URL, baseUrl.trim());
        if (oldToken == null || !oldToken.equals(token.trim())) {
            KnockNotifyService.syncUnread(context, 0);
            editor.putLong(KnockNotifyService.KEY_CONFIGURED_AT, System.currentTimeMillis());
            editor.remove(KnockNotifyService.KEY_SEEN_IDS);
            editor.remove(KnockNotifyService.KEY_POSTED_IDS);
        }
        editor.apply();
        KnockNotifyService.ensureChannels(context);
        KnockNotifyService.start(context);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("granted", KnockNotifyService.areNotificationsEnabled(context));
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context context = getContext();
        context.getSharedPreferences(KnockNotifyService.PREFS, Context.MODE_PRIVATE)
                .edit()
                .remove(KnockNotifyService.KEY_TOKEN)
                .remove(KnockNotifyService.KEY_BASE_URL)
                .remove(KnockNotifyService.KEY_SEEN_IDS)
                .apply();
        KnockNotifyService.syncUnread(context, 0);
        KnockNotifyService.stop(context);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", KnockNotifyService.areNotificationsEnabled(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        KnockNotifyService.openNotificationSettings(getContext());
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void syncUnread(PluginCall call) {
        Integer count = call.getInt("count", 0);
        KnockNotifyService.syncUnread(getContext(), count == null ? 0 : count);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void consumeOpen(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("open", MainActivity.consumeKnockOpen());
        call.resolve(ret);
    }
}
