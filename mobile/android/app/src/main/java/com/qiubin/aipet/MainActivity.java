package com.qiubin.aipet;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static boolean pendingKnockOpen = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(AppSharePlugin.class);
        registerPlugin(KnockNotifyPlugin.class);
        super.onCreate(savedInstanceState);
        KnockNotifyService.ensureChannels(this);
        Intent intent = getIntent();
        if (intent != null && intent.getBooleanExtra("knock_open", false)) {
            pendingKnockOpen = true;
        }
        if (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 9301);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra("knock_open", false)) {
            pendingKnockOpen = true;
        }
    }

    public static boolean consumeKnockOpen() {
        boolean value = pendingKnockOpen;
        pendingKnockOpen = false;
        return value;
    }
}
