package com.alenotomat.tablet;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Message;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Indirme, yukleme ve yeni sekme baglantilari.
 * Imzalar sabittir (MainActivity bunlari cagirir).
 */
final class FileFeature {
    private static final int REQUEST_FILES = 4210;

    private final Activity activity;
    private final WebView web;
    private final AppConfig config;
    private final Downloader downloader;

    /** Secici acikken bekleyen site istegi; her durumda bir kez yanitlanmali. */
    private ValueCallback<Uri[]> pendingChooser;
    /** Yeni sekme istegini yakalayan gorunmez WebView (en fazla bir tane). */
    private WebView popup;

    FileFeature(Activity activity, WebView web, AppConfig config) {
        this.activity = activity;
        this.web = web;
        this.config = config;
        this.downloader = new Downloader(activity, config);
    }

    /** Sayfa yuklenmeden once bir kez: indirme dinleyicisini kurar. */
    void install() {
        web.setDownloadListener((url, userAgent, disposition, mimeType, length) ->
                downloader.fetch(url, disposition, mimeType));
    }

    boolean onShowFileChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        answerChooser(null);
        pendingChooser = callback;

        List<String> types = FileRules.pickerTypes(params.getAcceptTypes());
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(types.size() == 1 ? types.get(0) : "*/*");
        if (types.size() > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        try {
            activity.startActivityForResult(intent, REQUEST_FILES);
        } catch (ActivityNotFoundException | SecurityException e) {
            answerChooser(null);
            Toast.makeText(activity, R.string.file_no_picker, Toast.LENGTH_LONG).show();
        }
        return true;
    }

    /** true donerse sonuc bu sinifa aitti. */
    boolean onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQUEST_FILES) return false;
        // Iptalde de null yanit verilir; verilmezse site bir daha secici acamaz.
        answerChooser(resultCode == Activity.RESULT_OK ? selected(data) : null);
        return true;
    }

    /** target=_blank ve window.open: sekme acilmaz, adres yakalanip dosya olarak ele alinir. */
    boolean onCreateWindow(WebView view, Message resultMsg) {
        if (!(resultMsg.obj instanceof WebView.WebViewTransport)) return false;
        destroyPopup();
        WebView catcher = new WebView(activity);
        catcher.setWebViewClient(new PopupClient(catcher));
        popup = catcher;
        ((WebView.WebViewTransport) resultMsg.obj).setWebView(catcher);
        resultMsg.sendToTarget();
        return true;
    }

    private void answerChooser(Uri[] uris) {
        ValueCallback<Uri[]> callback = pendingChooser;
        pendingChooser = null;
        if (callback != null) callback.onReceiveValue(uris);
    }

    /** Yalniz content:// kabul edilir: secici uygulamanin kendi dosyalarini gosteremesin. */
    private static Uri[] selected(Intent data) {
        if (data == null) return null;
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) addContentUri(uris, clip.getItemAt(i).getUri());
        } else {
            addContentUri(uris, data.getData());
        }
        return uris.isEmpty() ? null : uris.toArray(new Uri[0]);
    }

    private static void addContentUri(List<Uri> uris, Uri uri) {
        if (uri != null && "content".equals(uri.getScheme())) uris.add(uri);
    }

    private void destroyPopup() {
        if (popup != null) {
            popup.destroy();
            popup = null;
        }
    }

    /**
     * Yeni pencerenin ilk adresini alir. Uc yoldan biri yeter (noopener pencerelerde hangisinin
     * cagrilacagi WebView surumune bagli); adres yalniz bir kez islenir ve pencerede yuklenmez.
     */
    private final class PopupClient extends WebViewClient {
        private final AtomicBoolean handled = new AtomicBoolean();
        private final WebView owner;

        PopupClient(WebView owner) {
            this.owner = owner;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            take(request.getUrl().toString());
            return true;
        }

        /** Arka plan is parcaciginda cagrilir. */
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return null;
            take(request.getUrl().toString());
            return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            if (url != null && !url.startsWith("about:")) take(url);
        }

        private void take(String url) {
            if (!handled.compareAndSet(false, true)) return;
            activity.runOnUiThread(() -> {
                if (activity.isFinishing() || activity.isDestroyed()) return;
                // Gorunum kendi geri cagrisi icinde yok edilmez; araya yeni pencere girdiyse ona dokunulmaz.
                web.post(() -> {
                    if (popup == owner) destroyPopup();
                });
                downloader.fetch(url, null, null);
            });
        }
    }
}
