package com.alenotomat.tablet;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Uygulama ici PDF goruntuleyici: sunucudan oturumla indirir, gosterir, yazdirir.
 * Gecici dosya pencere kapaninca silinir. intentFor imzasi sabittir.
 */
public class PdfViewerActivity extends Activity {
    static final String EXTRA_URL = "url";
    static final String EXTRA_TITLE = "title";

    private static final String TAG = "AlenPdf";
    private static final String FOLDER = "pdf";
    /** Coken bir oturumdan kalan gecici dosyalar bu yasi gecince silinir. */
    private static final long STALE_MS = 6 * 60 * 60 * 1000L;

    /** url: ayarli sunucudaki mutlak PDF adresi. title: null olabilir. */
    static Intent intentFor(Context context, String url, String title) {
        return new Intent(context, PdfViewerActivity.class)
                .putExtra(EXTRA_URL, url)
                .putExtra(EXTRA_TITLE, title);
    }

    /** Kullaniciya gosterilecek Turkce hata. */
    private static final class LoadFailure extends Exception {
        final int message;

        LoadFailure(int message) {
            this.message = message;
        }
    }

    /** PdfRenderer'a dokunan tek is parcacigi (indirme de burada, silmeden once bitsin diye). */
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    private String url;
    private String title;
    private FrameLayout content;
    private LinearLayout status;
    private TextView statusText;
    private Button retry;
    private Button printButton;
    private Button zoomIn;
    private Button zoomOut;
    private PdfPagesView pages;
    private volatile boolean closed;

    // Asagidaki alanlar yalniz worker is parcaciginda yazilir/kapatilir.
    private File file;
    private ParcelFileDescriptor descriptor;
    private PdfRenderer renderer;

    // Ana is parcaciginda, yukleme bitince.
    private File printFile;
    private int pageCount;
    private int firstWidth;
    private int firstHeight;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        url = getIntent().getStringExtra(EXTRA_URL);
        title = getIntent().getStringExtra(EXTRA_TITLE);
        if (title == null || title.trim().isEmpty()) title = getString(R.string.pdf_title);
        setContentView(buildLayout());
        load();
    }

    private View buildLayout() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);
        root.setFitsSystemWindows(true);

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(12), dp(6), dp(12), dp(6));

        TextView heading = new TextView(this);
        heading.setText(title);
        heading.setTextSize(18);
        heading.setTextColor(Color.BLACK);
        heading.setSingleLine(true);
        heading.setEllipsize(TextUtils.TruncateAt.END);
        bar.addView(heading, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        zoomOut = button(bar, R.string.pdf_zoom_out, v -> zoom(1 / 1.5f));
        zoomOut.setContentDescription(getString(R.string.pdf_zoom_out_label));
        zoomIn = button(bar, R.string.pdf_zoom_in, v -> zoom(1.5f));
        zoomIn.setContentDescription(getString(R.string.pdf_zoom_in_label));
        printButton = button(bar, R.string.pdf_print, v -> print());
        button(bar, R.string.pdf_close, v -> finish());
        root.addView(bar);

        content = new FrameLayout(this);
        root.addView(content, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        status = new LinearLayout(this);
        status.setOrientation(LinearLayout.VERTICAL);
        status.setGravity(Gravity.CENTER);
        status.setPadding(dp(32), dp(32), dp(32), dp(32));
        statusText = new TextView(this);
        statusText.setTextSize(18);
        statusText.setGravity(Gravity.CENTER);
        statusText.setTextColor(Color.DKGRAY);
        status.addView(statusText);
        retry = button(status, R.string.pdf_retry, v -> load());
        content.addView(status, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return root;
    }

    private Button button(LinearLayout parent, int label, View.OnClickListener onClick) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(16);
        button.setMinHeight(dp(52));
        button.setMinimumHeight(dp(52));
        button.setOnClickListener(onClick);
        parent.addView(button, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return button;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void zoom(float factor) {
        if (pages != null) pages.zoomBy(factor);
    }

    private void setReady(boolean ready) {
        printButton.setEnabled(ready);
        zoomIn.setEnabled(ready);
        zoomOut.setEnabled(ready);
    }

    private void load() {
        setReady(false);
        status.setVisibility(View.VISIBLE);
        statusText.setText(R.string.pdf_loading);
        retry.setVisibility(View.GONE);
        AppConfig config = new AppConfig(this);
        File folder = new File(getCacheDir(), FOLDER);
        worker.execute(() -> {
            if (closed) return;
            try {
                closeDocument(true);
                removeStale(folder);
                file = download(config, folder);
                if (file == null) return; // pencere kapandi
                openDocument();
            } catch (LoadFailure e) {
                fail(e.message);
            } catch (IOException e) {
                Log.w(TAG, "PDF indirilemedi", e);
                fail(R.string.pdf_error_network);
            } catch (RuntimeException | OutOfMemoryError e) {
                Log.w(TAG, "PDF acilamadi", e);
                fail(R.string.pdf_error_broken);
            }
        });
    }

    private File download(AppConfig config, File folder) throws IOException, LoadFailure {
        if (url == null || !ServerUrls.sameOrigin(config.baseUrl(), url)) {
            throw new LoadFailure(R.string.pdf_foreign_address);
        }
        HttpURLConnection connection = SessionHttp.open(config, url);
        File target = null;
        boolean complete = false;
        try {
            PdfRules.Problem problem = PdfRules.problemFor(connection.getResponseCode());
            if (problem != null) throw new LoadFailure(messageFor(problem));
            if (!folder.isDirectory() && !folder.mkdirs()) throw new LoadFailure(R.string.pdf_error_storage);
            target = File.createTempFile("belge", ".pdf", folder);
            try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(target)) {
                byte[] buffer = new byte[64 * 1024];
                long total = 0;
                int read;
                boolean checked = false;
                while ((read = in.read(buffer)) >= 0) {
                    if (closed) return null;
                    if (read == 0) continue;
                    // Ilk parca cok kisa gelebilir; imza o zaman sonda dosyadan anlasilir (PdfRenderer reddeder).
                    if (!checked && read >= 5) {
                        if (!PdfRules.looksLikePdf(buffer, read)) throw new LoadFailure(R.string.pdf_error_not_pdf);
                        checked = true;
                    }
                    total += read;
                    if (total > PdfRules.MAX_BYTES) throw new LoadFailure(R.string.pdf_error_too_big);
                    out.write(buffer, 0, read);
                }
                if (total == 0) throw new LoadFailure(R.string.pdf_error_not_pdf);
            }
            complete = true;
            return target;
        } finally {
            connection.disconnect();
            if (!complete) delete(target);
        }
    }

    private static int messageFor(PdfRules.Problem problem) {
        switch (problem) {
            case SESSION:
                return R.string.pdf_error_session;
            case FORBIDDEN:
                return R.string.pdf_error_forbidden;
            case NOT_FOUND:
                return R.string.pdf_error_missing;
            case SERVER:
                return R.string.pdf_error_server;
            default:
                return R.string.pdf_error_network;
        }
    }

    /** Worker is parcaciginda: belgeyi acar, sayfa boyutlarini okur, gorunumu kurar. */
    private void openDocument() throws IOException, LoadFailure {
        descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        try {
            renderer = new PdfRenderer(descriptor);
        } catch (IOException | SecurityException e) {
            Log.w(TAG, "PDF bozuk ya da sifreli", e);
            throw new LoadFailure(R.string.pdf_error_broken);
        }
        int count = renderer.getPageCount();
        if (count <= 0) throw new LoadFailure(R.string.pdf_error_broken);
        int[] widths = new int[count];
        int[] heights = new int[count];
        for (int i = 0; i < count; i++) {
            try (PdfRenderer.Page page = renderer.openPage(i)) {
                widths[i] = page.getWidth();
                heights[i] = page.getHeight();
            }
        }
        PdfRenderer opened = renderer;
        File ready = file;
        runOnUiThread(() -> {
            if (closed) return;
            pages = new PdfPagesView(this, opened, worker, widths, heights);
            content.addView(pages, 0, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            status.setVisibility(View.GONE);
            printFile = ready;
            pageCount = count;
            firstWidth = widths[0];
            firstHeight = heights[0];
            setReady(true);
        });
    }

    private void fail(int message) {
        closeDocument(true);
        runOnUiThread(() -> {
            if (closed) return;
            status.setVisibility(View.VISIBLE);
            statusText.setText(message);
            retry.setVisibility(View.VISIBLE);
        });
    }

    private void print() {
        if (printFile == null || !printFile.isFile()) return;
        String job = PdfRules.jobName(title);
        PrintAttributes attributes = new PrintAttributes.Builder()
                .setMediaSize(PrintPaper.media(PaperKind.sizeForPage(firstWidth, firstHeight), firstWidth > firstHeight))
                .build();
        try {
            PrintManager manager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
            manager.print(job, new PdfFilePrintAdapter(printFile, job, pageCount, getString(R.string.print_failed)),
                    attributes);
        } catch (RuntimeException e) {
            Log.w(TAG, "Yazdirma penceresi acilamadi", e);
            Toast.makeText(this, R.string.print_failed, Toast.LENGTH_LONG).show();
        }
    }

    /** Yalniz worker is parcaciginda. */
    private void closeDocument(boolean deleteFile) {
        if (renderer != null) {
            renderer.close();
            renderer = null;
        }
        if (descriptor != null) {
            try {
                descriptor.close();
            } catch (IOException e) {
                Log.d(TAG, "Dosya zaten kapali", e);
            }
            descriptor = null;
        }
        if (deleteFile) {
            delete(file);
            file = null;
        }
    }

    private static void delete(File target) {
        if (target != null && target.exists() && !target.delete()) {
            Log.w(TAG, "Gecici dosya silinemedi: " + target.getName());
        }
    }

    private static void removeStale(File folder) {
        File[] files = folder.listFiles();
        if (files == null) return;
        long limit = System.currentTimeMillis() - STALE_MS;
        for (File old : files) {
            if (old.lastModified() < limit) delete(old);
        }
    }

    @Override
    protected void onDestroy() {
        closed = true;
        if (pages != null) pages.release();
        // Sistem pencereyi yeniden kurmak icin yok ediyorsa dosya, yazdirma surebilecegi icin kalir
        // (6 saat sonra temizlenir).
        boolean deleteFile = isFinishing();
        worker.execute(() -> closeDocument(deleteFile));
        worker.shutdown();
        super.onDestroy();
    }
}
