package com.alenotomat.tablet;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Log;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Sunucudan oturumla dosya alir: PDF ise goruntuleyiciyi acar, degilse "Indirilenler"e kaydeder
 * ve "Ac" diye sorar.
 * Butun genel yontemler ana is parcacigindan cagrilir.
 */
final class Downloader {
    private static final String TAG = "AlenDosya";
    /** Ayni PDF icin iki tetikleyici (indirme + yeni sekme) art arda gelirse tek goruntuleyici acilir. */
    private static final long REOPEN_GUARD_MS = 1500;

    private final Activity activity;
    private final AppConfig config;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Set<String> running = new HashSet<>();
    private String lastPdfUrl;
    private long lastPdfAt;

    Downloader(Activity activity, AppConfig config) {
        this.activity = activity;
        this.config = config;
    }

    /**
     * @param url         mutlak adres
     * @param disposition biliniyorsa Content-Disposition (indirme dinleyicisi), yoksa null
     * @param mimeType    biliniyorsa tur, yoksa null (yanit basliklarindan ogrenilir)
     */
    void fetch(String url, String disposition, String mimeType) {
        if (url == null || !ServerUrls.sameOrigin(config.baseUrl(), url)) {
            toast(activity.getString(R.string.file_blocked));
            return;
        }
        if (mimeType != null && FileRules.PDF.equals(FileRules.baseMime(mimeType))) {
            openPdf(url, FileRules.nameFromDisposition(disposition));
            return;
        }
        if (!running.add(url)) {
            toast(activity.getString(R.string.file_busy));
            return;
        }
        pool.execute(() -> download(url));
    }

    private void openPdf(String url, String title) {
        long now = android.os.SystemClock.elapsedRealtime();
        if (url.equals(lastPdfUrl) && now - lastPdfAt < REOPEN_GUARD_MS) return;
        lastPdfUrl = url;
        lastPdfAt = now;
        activity.startActivity(PdfViewerActivity.intentFor(activity, url, title));
    }

    /** Arka planda. Tur yanittan belli olur: urun dosyasi adresi PDF de Word de olabilir. */
    private void download(String url) {
        HttpURLConnection connection = null;
        try {
            connection = SessionHttp.open(config, url);
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                finish(url, errorText(status));
                return;
            }
            String disposition = connection.getHeaderField("Content-Disposition");
            String contentType = connection.getContentType();
            String name = FileRules.fileName(disposition, url, contentType);
            if (FileRules.isPdf(contentType, name)) {
                activity.runOnUiThread(() -> {
                    running.remove(url);
                    if (alive()) openPdf(url, name);
                });
                return;
            }
            activity.runOnUiThread(() -> toast(activity.getString(R.string.file_downloading)));
            save(url, connection, name, FileRules.mimeFor(contentType, name));
        } catch (IOException e) {
            Log.w(TAG, "indirme basarisiz", e);
            finish(url, activity.getString(R.string.file_error_network));
        } catch (RuntimeException e) {
            // MediaStore doluysa ya da adi kabul etmezse calisma zamani hatasi atar.
            Log.w(TAG, "kaydetme basarisiz", e);
            finish(url, activity.getString(R.string.file_error_storage));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void save(String url, HttpURLConnection connection, String name, String mime) throws IOException {
        ContentResolver resolver = activity.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (target == null) {
            finish(url, activity.getString(R.string.file_error_storage));
            return;
        }
        boolean complete = false;
        try {
            long expected = connection.getContentLengthLong();
            long copied = 0;
            try (InputStream in = connection.getInputStream();
                 OutputStream out = resolver.openOutputStream(target)) {
                if (out == null) throw new IOException("cikis akisi acilamadi");
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    copied += read;
                }
            }
            if (expected >= 0 && copied != expected) throw new IOException("dosya eksik indi");
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(target, done, null, null);
            complete = true;
        } finally {
            if (!complete) resolver.delete(target, null, null);
        }
        String savedName = displayName(resolver, target, name);
        activity.runOnUiThread(() -> {
            running.remove(url);
            askToOpen(target, mime, savedName);
        });
    }

    /** Ayni ad varsa Android "(1)" ekler: kullaniciya gercek ad gosterilir. */
    private static String displayName(ContentResolver resolver, Uri uri, String fallback) {
        try (Cursor cursor = resolver.query(uri, new String[] {MediaStore.MediaColumns.DISPLAY_NAME},
                null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) return cursor.getString(0);
        } catch (RuntimeException e) {
            Log.w(TAG, "ad okunamadi", e);
        }
        return fallback;
    }

    private void askToOpen(Uri uri, String mime, String name) {
        if (!alive()) return;
        new AlertDialog.Builder(activity)
                .setTitle(R.string.file_saved_title)
                .setMessage(activity.getString(R.string.file_saved_message, name))
                .setPositiveButton(R.string.file_open, (dialog, which) -> open(uri, mime))
                .setNegativeButton(R.string.file_close, null)
                .show();
    }

    private void open(Uri uri, String mime) {
        Intent view = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            activity.startActivity(view);
        } catch (ActivityNotFoundException | SecurityException e) {
            toast(activity.getString(R.string.file_no_app));
        }
    }

    private String errorText(int status) {
        if (status == 401) return activity.getString(R.string.file_error_session);
        if (status == 403) return activity.getString(R.string.file_error_forbidden);
        if (status == 404) return activity.getString(R.string.file_error_missing);
        return activity.getString(R.string.file_error_server, status);
    }

    private void finish(String url, String message) {
        activity.runOnUiThread(() -> {
            running.remove(url);
            toast(message);
        });
    }

    private void toast(String message) {
        if (alive()) Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
    }

    private boolean alive() {
        return !activity.isFinishing() && !activity.isDestroyed();
    }
}
