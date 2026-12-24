package com.alenotomat.tablet;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.pdf.PdfRenderer;
import android.util.Log;
import android.util.LruCache;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.widget.OverScroller;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;

/**
 * PDF sayfalari: kaydirma, iki parmakla yakinlastirma, cift dokunus.
 *
 * Bellek sinirli kalir: her sayfa icin en cok BASE_PIXELS'lik bir goruntu (LruCache) ve
 * yakinlastirilinca yalniz ekranda gorunen parca icin keskin bir goruntu uretilir.
 * PdfRenderer is parcacigi guvenli degildir ve ayni anda tek sayfa acilir: ona yalniz
 * verilen tek is parcacikli executor dokunur.
 */
final class PdfPagesView extends View {
    private static final String TAG = "AlenPdf";
    private static final float MAX_ZOOM = 5f;
    private static final float DOUBLE_TAP_ZOOM = 2.5f;
    private static final int BASE_PIXELS = 3_000_000;
    private static final int CACHE_BYTES = 64 * 1024 * 1024;
    private static final long SETTLE_MS = 180;

    /** Gorunen parcanin keskin goruntusu; area yerlesim koordinatindadir (yakinlastirma 1). */
    private static final class Detail {
        final Bitmap bitmap;
        final RectF area;

        Detail(Bitmap bitmap, RectF area) {
            this.bitmap = bitmap;
            this.area = area;
        }
    }

    private final PdfRenderer renderer;
    private final ExecutorService worker;
    private final int[] widths;
    private final int[] heights;
    private final Paint bitmapPaint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Paint pagePaint = new Paint();
    private final OverScroller scroller;
    private final GestureDetector gestures;
    private final ScaleGestureDetector pinch;
    private final LruCache<Integer, Bitmap> cache = new LruCache<Integer, Bitmap>(CACHE_BYTES) {
        @Override
        protected int sizeOf(Integer key, Bitmap value) {
            return value.getByteCount();
        }
    };
    private final Set<Integer> pending = new HashSet<>();
    private final Set<Integer> failed = new HashSet<>();
    private List<Detail> details = new ArrayList<>();

    private PdfLayout layout;
    private float zoom = 1f;
    private float scrollLeft;
    private float scrollTop;
    /** Yerlesim ya da konum degistikce artar; eski is sonuclari atilir. */
    private volatile int layoutNumber;
    private volatile int detailNumber;
    private volatile boolean released;

    private final Runnable renderDetail = this::requestDetail;

    PdfPagesView(Context context, PdfRenderer renderer, ExecutorService worker, int[] widths, int[] heights) {
        super(context);
        this.renderer = renderer;
        this.worker = worker;
        this.widths = widths;
        this.heights = heights;
        pagePaint.setColor(Color.WHITE);
        setBackgroundColor(Color.rgb(0x60, 0x60, 0x66));
        scroller = new OverScroller(context);
        gestures = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onDown(MotionEvent e) {
                scroller.forceFinished(true);
                return true;
            }

            @Override
            public boolean onScroll(MotionEvent first, MotionEvent current, float dx, float dy) {
                scrollTo2(scrollLeft + dx, scrollTop + dy);
                return true;
            }

            @Override
            public boolean onFling(MotionEvent first, MotionEvent current, float vx, float vy) {
                if (layout == null) return false;
                scroller.fling((int) scrollLeft, (int) scrollTop, (int) -vx, (int) -vy,
                        0, (int) Math.max(0, contentWidth() - getWidth()),
                        0, (int) Math.max(0, contentHeight() - getHeight()));
                postInvalidateOnAnimation();
                return true;
            }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                setZoom(zoom > 1.05f ? 1f : DOUBLE_TAP_ZOOM, e.getX(), e.getY());
                return true;
            }
        });
        pinch = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override
            public boolean onScale(ScaleGestureDetector detector) {
                setZoom(zoom * detector.getScaleFactor(), detector.getFocusX(), detector.getFocusY());
                return true;
            }
        });
        // "Cift dokun ve surukle" yakinlastirmasi cift dokunusla cakisir.
        pinch.setQuickScaleEnabled(false);
    }

    /** Dugmeyle yakinlastirma: ekranin ortasi yerinde kalir. */
    void zoomBy(float factor) {
        scroller.forceFinished(true);
        setZoom(zoom * factor, getWidth() / 2f, getHeight() / 2f);
    }

    /** Pencere kapanirken: bekleyen isler bir sey yapmaz. */
    void release() {
        released = true;
        removeCallbacks(renderDetail);
        cache.evictAll();
        details = new ArrayList<>();
    }

    private float contentWidth() {
        return layout.viewWidth * zoom;
    }

    private float contentHeight() {
        return layout.totalHeight() * zoom;
    }

    private void setZoom(float target, float focusX, float focusY) {
        if (layout == null) return;
        float next = Math.max(1f, Math.min(MAX_ZOOM, target));
        if (next == zoom) return;
        float left = PdfLayout.zoomAround(scrollLeft, focusX, zoom, next);
        float top = PdfLayout.zoomAround(scrollTop, focusY, zoom, next);
        zoom = next;
        scrollTo2(left, top);
    }

    private void scrollTo2(float left, float top) {
        if (layout == null) return;
        scrollLeft = PdfLayout.clamp(left, contentWidth(), getWidth());
        scrollTop = PdfLayout.clamp(top, contentHeight(), getHeight());
        settleLater();
        invalidate();
    }

    private void settleLater() {
        detailNumber++;
        removeCallbacks(renderDetail);
        postDelayed(renderDetail, SETTLE_MS);
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        pinch.onTouchEvent(event);
        gestures.onTouchEvent(event);
        return true;
    }

    @Override
    public void computeScroll() {
        if (scroller.computeScrollOffset()) {
            scrollTo2(scroller.getCurrX(), scroller.getCurrY());
            postInvalidateOnAnimation();
        }
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldWidth, int oldHeight) {
        if (w <= 0 || h <= 0) return;
        float position = layout == null ? 0 : scrollTop / contentHeight();
        boolean widthChanged = layout == null || layout.viewWidth != w;
        if (widthChanged) {
            int gap = Math.round(8 * getResources().getDisplayMetrics().density);
            layout = new PdfLayout(widths, heights, w, gap);
            layoutNumber++;
            cache.evictAll();
            pending.clear();
            failed.clear(); // bellek yetmedigi icin uretilemeyen sayfa yeni yerlesimde yeniden denenir
            details = new ArrayList<>();
        }
        scroller.forceFinished(true);
        scrollTo2(scrollLeft, position * contentHeight());
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (layout == null || released) return;
        RectF target = new RectF();
        float bottom = (scrollTop + getHeight()) / zoom;
        for (int i = layout.firstVisible(scrollTop / zoom); i < layout.count() && layout.top(i) < bottom; i++) {
            toScreen(layout.gap, layout.top(i), layout.pageWidth, layout.height(i), target);
            canvas.drawRect(target, pagePaint);
            Bitmap bitmap = cache.get(i);
            if (bitmap != null) canvas.drawBitmap(bitmap, null, target, bitmapPaint);
            else requestBase(i);
        }
        for (Detail detail : details) {
            toScreen(detail.area.left, detail.area.top, detail.area.width(), detail.area.height(), target);
            canvas.drawBitmap(detail.bitmap, null, target, bitmapPaint);
        }
    }

    private void toScreen(float x, float y, float width, float height, RectF out) {
        out.set(x * zoom - scrollLeft, y * zoom - scrollTop,
                (x + width) * zoom - scrollLeft, (y + height) * zoom - scrollTop);
    }

    /** Sayfanin yakinlastirmasiz goruntusunun genisligi: ekran genisligi, piksel siniriyla. */
    private int baseWidth(PdfLayout current, int page) {
        float width = current.pageWidth;
        float height = current.height(page);
        float scale = Math.min(1f, (float) Math.sqrt(BASE_PIXELS / (width * height)));
        return Math.max(1, Math.round(width * scale));
    }

    private void requestBase(int page) {
        if (failed.contains(page) || !pending.add(page)) return;
        PdfLayout current = layout;
        int number = layoutNumber;
        int width = baseWidth(current, page);
        int height = Math.max(1, Math.round(width * current.height(page) / current.pageWidth));
        submit(() -> {
            if (released || number != layoutNumber) return;
            Bitmap bitmap = render(page, width, height, null);
            post(() -> {
                if (released || number != layoutNumber) return;
                pending.remove(page);
                if (bitmap == null) failed.add(page);
                else cache.put(page, bitmap);
                invalidate();
                settleLater();
            });
        });
    }

    /** Goruntu yeterince keskin degilse, gorunen parcalari ekran cozunurlugunde uretir. */
    private void requestDetail() {
        if (layout == null || released) return;
        PdfLayout current = layout;
        int number = detailNumber;
        float scale = zoom;
        float left = scrollLeft / scale;
        float top = scrollTop / scale;
        float right = left + getWidth() / scale;
        float bottom = top + getHeight() / scale;

        List<int[]> jobs = new ArrayList<>();
        List<RectF> areas = new ArrayList<>();
        for (int i = current.firstVisible(top); i < current.count() && current.top(i) < bottom; i++) {
            if (current.pageWidth * scale <= baseWidth(current, i) * 1.05f) continue;
            RectF area = new RectF(current.gap, current.top(i),
                    current.gap + current.pageWidth, current.top(i) + current.height(i));
            if (!area.intersect(left, top, right, bottom)) continue;
            int width = Math.round(area.width() * scale);
            int height = Math.round(area.height() * scale);
            if (width < 1 || height < 1) continue;
            jobs.add(new int[] {i, width, height});
            areas.add(area);
        }
        if (jobs.isEmpty()) {
            if (!details.isEmpty()) {
                details = new ArrayList<>();
                invalidate();
            }
            return;
        }
        submit(() -> {
            List<Detail> ready = new ArrayList<>();
            for (int j = 0; j < jobs.size(); j++) {
                if (released || number != detailNumber) return;
                int page = jobs.get(j)[0];
                RectF area = areas.get(j);
                float pixelsPerPoint = current.pageWidth * scale / Math.max(1, widths[page]);
                Matrix matrix = new Matrix();
                matrix.setScale(pixelsPerPoint, pixelsPerPoint);
                matrix.postTranslate(-(area.left - current.gap) * scale, -(area.top - current.top(page)) * scale);
                Bitmap bitmap = render(page, jobs.get(j)[1], jobs.get(j)[2], matrix);
                if (bitmap != null) ready.add(new Detail(bitmap, area));
            }
            post(() -> {
                if (released || number != detailNumber) return;
                details = ready;
                invalidate();
            });
        });
    }

    /** Yalniz worker is parcaciginda cagrilir. */
    private Bitmap render(int page, int width, int height, Matrix transform) {
        try (PdfRenderer.Page source = renderer.openPage(page)) {
            Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            bitmap.eraseColor(Color.WHITE);
            source.render(bitmap, null, transform, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
            return bitmap;
        } catch (RuntimeException | OutOfMemoryError e) {
            Log.w(TAG, "Sayfa cizilemedi: " + (page + 1), e);
            return null;
        }
    }

    private void submit(Runnable job) {
        try {
            worker.execute(job);
        } catch (RejectedExecutionException e) {
            Log.d(TAG, "Pencere kapaniyor, cizim atlandi");
        }
    }
}
