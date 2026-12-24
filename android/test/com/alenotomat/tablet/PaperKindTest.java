package com.alenotomat.tablet;

public final class PaperKindTest {
    public static void main(String[] args) {
        check(PaperKind.fromPageName("kart") == PaperKind.CARD);
        check(PaperKind.fromPageName("paket") == PaperKind.PACKING);
        check(PaperKind.fromPageName("olcu") == PaperKind.MEASURE);
        check(PaperKind.fromPageName("") == PaperKind.STANDARD);
        check(PaperKind.fromPageName(null) == PaperKind.STANDARD);
        check(PaperKind.fromPageName("baska") == PaperKind.STANDARD);

        check(PaperKind.CARD.size == PaperKind.Size.A5 && !PaperKind.CARD.landscape);
        check(PaperKind.PACKING.size == PaperKind.Size.A4 && PaperKind.PACKING.landscape);
        check(PaperKind.MEASURE.size == PaperKind.Size.A4 && PaperKind.MEASURE.landscape);
        check(PaperKind.STANDARD.size == PaperKind.Size.A4 && !PaperKind.STANDARD.landscape);
        check(PaperKind.CARD.marginMils() == 315);
        check(PaperKind.STANDARD.marginMils() == 394);

        check(PaperKind.sizeForPage(595, 842) == PaperKind.Size.A4);
        check(PaperKind.sizeForPage(842, 595) == PaperKind.Size.A4);
        check(PaperKind.sizeForPage(420, 595) == PaperKind.Size.A5);
        check(PaperKind.sizeForPage(1191, 842) == PaperKind.Size.A3);
        check(PaperKind.sizeForPage(612, 792) == PaperKind.Size.A4); // Letter cizimler
        check(PaperKind.sizeForPage(0, 0) == PaperKind.Size.A4);
        System.out.println("PaperKindTest gecti");
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
