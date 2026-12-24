package com.alenotomat.tablet;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.os.SystemClock;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

/**
 * Yazdirma ve "AlenApp" JavaScript koprusu. Koprude iki komut var: print ve openPdf.
 * Ikisi de yalniz ayarli sunucudaki sayfa acikken calisir.
 */
final class PrintFeature {
    private static final String TAG = "AlenPrint";
    /** Sayfa yuklenirken betigi yeniden deneme araligi ve en fazla deneme sayisi. */
    private static final long RETRY_MS = 700;
    private static final int RETRY_LIMIT = 40;
    private static final long OPEN_GUARD_MS = 1000;

    private final Activity activity;
    private final WebView web;
    private final AppConfig config;

    /** Acik yazdirma penceresinin kimligi; kapaninca null. Yalniz ana is parcaciginda. */
    private Object session;
    private int loadNumber;
    private long lastOpenAt;

    PrintFeature(Activity activity, WebView web, AppConfig config) {
        this.activity = activity;
        this.web = web;
        this.config = config;
    }

    /** Sayfa yuklenmeden once bir kez: JavaScript koprusunu kurar. */
    void install() {
        web.addJavascriptInterface(new Bridge(this), "AlenApp");
    }

    void onPageStarted(String url) {
        // onPageFinished, yavas bir kaynak (ornegin dis yazi tipi) yuzunden gecikebilir:
        // o sure icinde "Yazdir"a basilirsa bos kalmasin diye betik araliklarla denenir.
        retryInject(++loadNumber, 0);
    }

    void onPageFinished(String url) {
        loadNumber++;
        inject();
    }

    private void retryInject(int load, int attempt) {
        if (attempt >= RETRY_LIMIT) return;
        web.postDelayed(() -> {
            if (load != loadNumber || activity.isDestroyed()) return;
            inject();
            retryInject(load, attempt + 1);
        }, RETRY_MS);
    }

    private void inject() {
        if (onOurServer()) web.evaluateJavascript(PrintScript.SOURCE, null);
    }

    private boolean onOurServer() {
        return ServerUrls.sameOrigin(config.baseUrl(), web.getUrl());
    }

    private void print(String pageName, String title) {
        if (activity.isFinishing() || activity.isDestroyed() || !onOurServer()) return;
        // Yazdirma penceresi ondeyken (uygulama odakta degil) ikinci istek yok sayilir. Uygulama
        // odaktaysa eski oturum kapanmis demektir (haber gelmemis olsa bile), yenisi acilir.
        if (session != null && !activity.hasWindowFocus()) return;

        PaperKind paper = PaperKind.fromPageName(pageName);
        String job = PdfRules.jobName(title);
        Object current = new Object();
        session = current;
        try {
            PrintDocumentAdapter adapter = new PrintWebAdapter(
                    web.createPrintDocumentAdapter(job), paper.marginMils(), () -> closed(current));
            PrintManager manager = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
            manager.print(job, adapter, PrintPaper.attributes(paper));
        } catch (RuntimeException e) {
            Log.w(TAG, "Yazdirma penceresi acilamadi", e);
            Toast.makeText(activity, R.string.print_failed, Toast.LENGTH_LONG).show();
            closed(current);
        }
    }

    /** Yazdirma penceresi kapandi (basildi ya da vazgecildi): siteye "afterprint" gonderilir. */
    private void closed(Object finished) {
        if (session != finished) return;
        session = null;
        if (!activity.isDestroyed()) web.evaluateJavascript(PrintScript.DONE, null);
    }

    private void openPdf(String url, String title) {
        if (activity.isFinishing() || activity.isDestroyed() || !onOurServer()) return;
        String absolute = ServerUrls.resolve(config.baseUrl(), url);
        if (absolute == null || !ServerUrls.sameOrigin(config.baseUrl(), absolute)) {
            Toast.makeText(activity, R.string.pdf_foreign_address, Toast.LENGTH_LONG).show();
            return;
        }
        long now = SystemClock.elapsedRealtime();
        if (now - lastOpenAt < OPEN_GUARD_MS) return; // cift dokunus iki pencere acmasin
        lastOpenAt = now;
        try {
            activity.startActivity(PdfViewerActivity.intentFor(activity, absolute, title));
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "PDF goruntuleyici acilamadi", e);
        }
    }

    /**
     * Sayfanin gorebildigi nesne (window.AlenApp). Cagrilar WebView'in kendi is parcaciginda gelir;
     * isin tamami ana is parcacigina aktarilir.
     */
    public static final class Bridge {
        private final PrintFeature owner;

        Bridge(PrintFeature owner) {
            this.owner = owner;
        }

        @JavascriptInterface
        public void print(String pageName, String title) {
            owner.activity.runOnUiThread(() -> owner.print(pageName, title));
        }

        @JavascriptInterface
        public void openPdf(String url, String title) {
            owner.activity.runOnUiThread(() -> owner.openPdf(url, title));
        }
    }
}
