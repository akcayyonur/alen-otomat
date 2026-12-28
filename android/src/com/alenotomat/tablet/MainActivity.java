package com.alenotomat.tablet;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

/**
 * Ana pencere: siteyi tam ekran acar. Yazdirma/PDF isi PrintFeature'da, dosya isleri FileFeature'da;
 * burada gezinme siniri, baglanti ekrani, pencereler, geri tusu ve gizli ayar girisi var.
 */
public class MainActivity extends Activity {
    private static final int REQUEST_FIRST_SETUP = 0x5E70;
    private static final String STATE_URL = "shell.url";
    private static final long PROBE_INTERVAL_MS = 5000;
    private static final int PROBE_TIMEOUT_MS = 4000;

    private final ShellLoadState loadState = new ShellLoadState();
    private final ShellBack back = new ShellBack();
    private final Handler handler = new Handler(Looper.getMainLooper());

    private AppConfig config;
    private FrameLayout root;
    private WebView web;
    private PrintFeature printFeature;
    private FileFeature fileFeature;
    private ShellStatusView status;
    private ShellDialogs dialogs;
    private ShellCornerPress corner;
    private AlertDialog pinDialog;

    /** WebView'e yuklenen sunucu adresi; henuz yukleme yoksa null. */
    private String loadedBase;
    /** Sitede en son gorulen adres (# dahil): tekrar denemede ayni ekrana donulur. */
    private String lastUrl;
    private boolean resumed;
    private boolean probing;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        config = new AppConfig(this);
        if (savedInstanceState != null) lastUrl = savedInstanceState.getString(STATE_URL);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        root = new FrameLayout(this);
        web = new WebView(this);
        status = new ShellStatusView(this, this::retry, this::openSettingsGate);
        root.addView(web, fill());
        root.addView(status, fill());
        setContentView(root);
        ShellWindow.apply(this, root);

        dialogs = new ShellDialogs(this);
        corner = new ShellCornerPress(root, this::onCornerHeld);
        configureSettings();

        printFeature = new PrintFeature(this, web, config);
        fileFeature = new FileFeature(this, web, config);
        printFeature.install();
        fileFeature.install();

        web.setWebViewClient(new ShellWebClient());
        web.setWebChromeClient(new ShellChromeClient());
    }

    private void configureSettings() {
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setSupportMultipleWindows(true);
        // Site bazi PDF'leri sunucu cevabindan SONRA window.open ile acar; dokunus sayilmadigi icin
        // engellenmesin. Yalniz kendi sunucumuz yuklenir (ShellNavigation).
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        // content:// erisimi acik kalir: secilen dosyanin yuklenirken okunabilmesi gerekir.
        settings.setAllowFileAccess(false);
        settings.setGeolocationEnabled(false);
        // Sayfanin viewport etiketi Chrome'daki gibi uygulanir; iki parmakla yakinlastirma acik.
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
    }

    private static FrameLayout.LayoutParams fill() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    // --- yasam dongusu ----------------------------------------------------------------------------

    @Override
    protected void onResume() {
        super.onResume();
        if (isFinishing()) return;
        resumed = true;
        ShellWindow.hideBars(this);
        if (!config.isConfigured()) {
            startActivityForResult(new Intent(this, SetupActivity.class), REQUEST_FIRST_SETUP);
        } else if (!config.baseUrl().equals(loadedBase)) {
            openConfiguredServer();
        } else if (loadState.isFailed()) {
            scheduleProbe(0);
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        corner.cancel();
        handler.removeCallbacksAndMessages(null);
        super.onPause();
    }

    @Override
    protected void onStop() {
        // Oturum cerezi tablet aniden kapansa da korunsun.
        CookieManager.getInstance().flush();
        super.onStop();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString(STATE_URL, lastUrl);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (pinDialog != null) pinDialog.dismiss();
        dialogs.dismiss();
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) ShellWindow.hideBars(this);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQUEST_FIRST_SETUP) {
            // Kayit olduysa onResume yukler; kullanici geri ciktiysa uygulama kapanir.
            if (resultCode == SetupActivity.RESULT_USER_EXIT) finish();
            return;
        }
        if (!fileFeature.onActivityResult(requestCode, resultCode, data)) {
            super.onActivityResult(requestCode, resultCode, data);
        }
    }

    // --- yukleme ve baglanti ----------------------------------------------------------------------

    private void openConfiguredServer() {
        boolean addressChanged = loadedBase != null;
        loadedBase = config.baseUrl();
        if (addressChanged) {
            loadState.reset();
            lastUrl = null;
        }
        load();
    }

    private void load() {
        handler.removeCallbacksAndMessages(null);
        loadState.begin();
        updateStatus();
        String target = ShellNavigation.isAppDocument(loadedBase, lastUrl) ? lastUrl : loadedBase + "/";
        // Ayni adrese loadUrl, "#/..." varsa yalniz sayfa ici gecis sayilir ve hicbir sey yenilenmez.
        if (target.equals(web.getUrl())) web.reload();
        else web.loadUrl(target);
    }

    private void retry() {
        if (loadedBase != null) load();
    }

    private void fail() {
        loadState.failed();
        updateStatus();
        scheduleProbe(PROBE_INTERVAL_MS);
    }

    private void updateStatus() {
        status.show(loadState.screen(), loadedBase);
    }

    /** Sunucu yeniden cevap verince sayfa kendiliginden yuklenir. */
    private void scheduleProbe(long delayMs) {
        handler.removeCallbacksAndMessages(null);
        if (!resumed) return;
        handler.postDelayed(this::probe, delayMs);
    }

    private void probe() {
        if (!resumed || !loadState.isFailed()) return;
        // Onceki deneme suruyorsa o bitince yenisi planlanir.
        if (probing) return;
        probing = true;
        String base = loadedBase;
        new Thread(() -> {
            boolean healthy = SetupHealth.check(base, PROBE_TIMEOUT_MS) == SetupHealth.Result.OK;
            runOnUiThread(() -> {
                probing = false;
                if (isDestroyed() || !resumed || !loadState.isFailed() || !base.equals(loadedBase)) return;
                if (healthy) load();
                else scheduleProbe(PROBE_INTERVAL_MS);
            });
        }, "shell-probe").start();
    }

    // --- ayarlar, geri tusu -----------------------------------------------------------------------

    private void onCornerHeld() {
        // Sayfadaki basili tutma (metin secme vb.) iptal edilir.
        long now = SystemClock.uptimeMillis();
        MotionEvent cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0, 0, 0);
        super.dispatchTouchEvent(cancel);
        cancel.recycle();
        openSettingsGate();
    }

    private void openSettingsGate() {
        if (isFinishing() || (pinDialog != null && pinDialog.isShowing())) return;
        pinDialog = SetupGate.show(this, config,
                () -> startActivity(new Intent(this, SetupActivity.class)),
                this::retry);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        if (corner != null && corner.consumes(event)) return true;
        return super.dispatchTouchEvent(event);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (status.getVisibility() == ViewGroup.VISIBLE) {
            exitOrWarn();
            return;
        }
        web.evaluateJavascript(ShellBack.CLOSE_TOP_DIALOG, closed -> {
            if (isDestroyed() || "true".equals(closed)) return;
            if (web.canGoBack()) web.goBack();
            else exitOrWarn();
        });
    }

    /** Uygulama su anda tabletin secili ana ekrani mi. */
    private boolean isHomeScreen() {
        Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
        ResolveInfo info = getPackageManager().resolveActivity(home, PackageManager.MATCH_DEFAULT_ONLY);
        return info != null && info.activityInfo != null && getPackageName().equals(info.activityInfo.packageName);
    }

    /** Iki kez basinca uygulama kapanmaz, arkaya alinir: acik form kaybolmaz. */
    private void exitOrWarn() {
        // Ana ekranin arkasinda bir sey yok: geri tusu burada hicbir sey yapmaz.
        if (isHomeScreen()) return;
        if (back.confirmExit(SystemClock.elapsedRealtime())) moveTaskToBack(true);
        else Toast.makeText(this, R.string.shell_exit_hint, Toast.LENGTH_SHORT).show();
    }

    // --- WebView ----------------------------------------------------------------------------------

    private final class ShellWebClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (ShellNavigation.allows(config.baseUrl(), request.getUrl().toString())) return false;
            if (request.isForMainFrame()) {
                Toast.makeText(MainActivity.this, R.string.shell_blocked_address, Toast.LENGTH_LONG).show();
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            loadState.pageStarted();
            updateStatus();
            printFeature.onPageStarted(url);
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            // Dis yazi tipi gibi yavas kaynaklar beklenmeden sayfa gosterilir.
            if (!loadState.isFailed()) status.show(ShellLoadState.Screen.NONE, loadedBase);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (loadState.pageFinished()) view.clearHistory();
            updateStatus();
            printFeature.onPageFinished(url);
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            if (ShellNavigation.isAppDocument(loadedBase, url)) lastUrl = url;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) fail();
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && response.getStatusCode() >= 500
                    && ShellNavigation.isAppDocument(loadedBase, request.getUrl().toString())) {
                fail();
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler sslHandler, SslError error) {
            sslHandler.cancel();
            if (ShellNavigation.isAppDocument(loadedBase, error.getUrl())) fail();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Islenmezse uygulama coker. Eski WebView kullanilamaz: pencere yeniden kurulur.
            Toast.makeText(MainActivity.this, R.string.shell_renderer_restarted, Toast.LENGTH_LONG).show();
            lastUrl = null; // cokerten sayfaya donulurse surekli yeniden cokme dongusu olur
            recreate();
            return true;
        }
    }

    private final class ShellChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            return fileFeature.onShowFileChooser(callback, params);
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            return fileFeature.onCreateWindow(view, resultMsg);
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            dialogs.alert(message, result);
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            dialogs.confirm(message, result);
            return true;
        }

        @Override
        public boolean onJsBeforeUnload(WebView view, String url, String message, JsResult result) {
            dialogs.confirm(message, result);
            return true;
        }

        @Override
        public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                                  JsPromptResult result) {
            dialogs.prompt(message, defaultValue, result);
            return true;
        }
    }
}
