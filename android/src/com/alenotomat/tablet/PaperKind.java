package com.alenotomat.tablet;

/**
 * Basilacak kagidin turu. Sitenin styles.css'indeki adlandirilmis sayfalarla ayni:
 * kart = A5 dikey, paket ve olcu = A4 yatay, gerisi A4 dikey. WebView CSS'teki sayfa boyutunu
 * uygulamadigi icin boyutu Android'e uygulama bildirir. Android'e bagimli degildir.
 */
enum PaperKind {
    /** Urun tanitim karti, ilk onay etiketi. */
    CARD(Size.A5, false, 8),
    /** Paketleme formu (@page paket). */
    PACKING(Size.A4, true, 8),
    /** Olcu foyu / raporu (@page olcu). */
    MEASURE(Size.A4, true, 8),
    /** Diger her sey (@page: A4 dikey, 10 mm). */
    STANDARD(Size.A4, false, 10);

    enum Size { A3, A4, A5 }

    final Size size;
    final boolean landscape;
    private final int marginMm;

    PaperKind(Size size, boolean landscape, int marginMm) {
        this.size = size;
        this.landscape = landscape;
        this.marginMm = marginMm;
    }

    /** CSS'teki @page kenar boslugu, Android'in birimiyle (inc'in binde biri). */
    int marginMils() {
        return Math.round(marginMm * 1000f / 25.4f);
    }

    /** PrintScript'in bildirdigi sayfa adi: "kart", "paket", "olcu" ya da bos. */
    static PaperKind fromPageName(String name) {
        if ("kart".equals(name)) return CARD;
        if ("paket".equals(name)) return PACKING;
        if ("olcu".equals(name)) return MEASURE;
        return STANDARD;
    }

    /** PDF sayfasinin (punto) boyutuna en yakin kagit; yon ayrica en/boydan bulunur. */
    static Size sizeForPage(int widthPt, int heightPt) {
        int longSide = Math.max(widthPt, heightPt);
        if (longSide <= 0) return Size.A4;
        // Uzun kenarlar: A5 = 595, A4 = 842, A3 = 1191 punto.
        if (longSide < 718) return Size.A5;
        if (longSide < 1016) return Size.A4;
        return Size.A3;
    }
}
