package com.alenotomat.tablet;

/**
 * PDF sayfalarinin alt alta yerlesimi (yakinlastirma 1 iken, piksel). Her sayfa gorunum
 * genisligine sigdirilir. Android'e bagimli degildir.
 */
final class PdfLayout {
    final int viewWidth;
    final int gap;
    /** Sayfanin ekrandaki genisligi (yakinlastirma 1). */
    final float pageWidth;
    private final float[] tops;
    private final float[] heights;
    private final float totalHeight;

    PdfLayout(int[] widthsPt, int[] heightsPt, int viewWidth, int gap) {
        this.viewWidth = viewWidth;
        this.gap = gap;
        pageWidth = Math.max(1, viewWidth - 2 * gap);
        tops = new float[widthsPt.length];
        heights = new float[widthsPt.length];
        float y = gap;
        for (int i = 0; i < widthsPt.length; i++) {
            tops[i] = y;
            heights[i] = pageWidth * Math.max(1, heightsPt[i]) / Math.max(1, widthsPt[i]);
            y += heights[i] + gap;
        }
        totalHeight = y;
    }

    int count() {
        return tops.length;
    }

    float top(int page) {
        return tops[page];
    }

    float height(int page) {
        return heights[page];
    }

    float totalHeight() {
        return totalHeight;
    }

    /** y'den (yerlesim koordinati) asagida kalan ilk sayfa; yoksa count(). */
    int firstVisible(float y) {
        int low = 0;
        int high = tops.length;
        while (low < high) {
            int mid = (low + high) >>> 1;
            if (tops[mid] + heights[mid] <= y) low = mid + 1;
            else high = mid;
        }
        return low;
    }

    /** Kaydirmayi icerigin icinde tutar; icerik gorunumden kucukse 0. */
    static float clamp(float scroll, float content, float view) {
        float max = Math.max(0, content - view);
        return Math.max(0, Math.min(scroll, max));
    }

    /** Yakinlastirirken parmaklarin altindaki nokta yerinde kalsin. */
    static float zoomAround(float scroll, float focus, float oldZoom, float newZoom) {
        return (scroll + focus) * newZoom / oldZoom - focus;
    }
}
