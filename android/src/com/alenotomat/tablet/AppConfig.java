package com.alenotomat.tablet;

import android.content.Context;
import android.content.SharedPreferences;

/** Tablette saklanan ayarlar. */
public final class AppConfig {
    private static final String KEY_URL = "baseUrl";
    private final SharedPreferences prefs;

    public AppConfig(Context context) {
        prefs = context.getApplicationContext().getSharedPreferences("app", Context.MODE_PRIVATE);
    }

    public boolean isConfigured() {
        return prefs.contains(KEY_URL);
    }

    public String baseUrl() {
        return prefs.getString(KEY_URL, ServerUrls.DEFAULT);
    }

    public void setBaseUrl(String normalizedUrl) {
        prefs.edit().putString(KEY_URL, normalizedUrl).apply();
    }

    /** Kabuk ajani kendi ayarlari (ornegin PIN) icin kullanir. */
    public SharedPreferences preferences() {
        return prefs;
    }
}
