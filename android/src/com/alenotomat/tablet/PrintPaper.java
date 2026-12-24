package com.alenotomat.tablet;

import android.print.PrintAttributes;

/** PaperKind'in Android karsiliklari. */
final class PrintPaper {
    private PrintPaper() { }

    static PrintAttributes.MediaSize media(PaperKind.Size size, boolean landscape) {
        PrintAttributes.MediaSize media;
        switch (size) {
            case A3:
                media = PrintAttributes.MediaSize.ISO_A3;
                break;
            case A5:
                media = PrintAttributes.MediaSize.ISO_A5;
                break;
            default:
                media = PrintAttributes.MediaSize.ISO_A4;
        }
        return landscape ? media.asLandscape() : media.asPortrait();
    }

    /** Yazdirma penceresi bu kagit secili acilir (yazici destekliyorsa). */
    static PrintAttributes attributes(PaperKind paper) {
        return new PrintAttributes.Builder()
                .setMediaSize(media(paper.size, paper.landscape))
                .build();
    }

    /**
     * Kenar bosluklarini en az sayfanin CSS'teki kadar yapar. Yazdirma penceresi yazicinin kendi
     * (cogu zaman daha dar) bosluklarini gonderir; WebView duzeni bunlara gore kurdugu icin
     * masaustundeki gorunum ancak boyle korunur.
     */
    static PrintAttributes withMargins(PrintAttributes source, int minMils) {
        if (source == null) return null;
        PrintAttributes.Builder builder = new PrintAttributes.Builder();
        if (source.getMediaSize() != null) builder.setMediaSize(source.getMediaSize());
        if (source.getResolution() != null) builder.setResolution(source.getResolution());
        if (source.getColorMode() != 0) builder.setColorMode(source.getColorMode());
        if (source.getDuplexMode() != 0) builder.setDuplexMode(source.getDuplexMode());
        PrintAttributes.Margins old = source.getMinMargins();
        if (old == null) old = PrintAttributes.Margins.NO_MARGINS;
        builder.setMinMargins(new PrintAttributes.Margins(
                Math.max(old.getLeftMils(), minMils),
                Math.max(old.getTopMils(), minMils),
                Math.max(old.getRightMils(), minMils),
                Math.max(old.getBottomMils(), minMils)));
        return builder.build();
    }
}
