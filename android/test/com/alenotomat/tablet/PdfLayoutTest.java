package com.alenotomat.tablet;

public final class PdfLayoutTest {
    public static void main(String[] args) {
        // Iki sayfa: A4 dikey ve A4 yatay; gorunum 1020, bosluk 10 -> sayfa genisligi 1000.
        PdfLayout layout = new PdfLayout(new int[] {595, 842}, new int[] {842, 595}, 1020, 10);
        check(layout.count() == 2);
        check(near(layout.pageWidth, 1000));
        check(near(layout.top(0), 10));
        check(near(layout.height(0), 1000f * 842 / 595));
        check(near(layout.top(1), 10 + layout.height(0) + 10));
        check(near(layout.height(1), 1000f * 595 / 842));
        check(near(layout.totalHeight(), layout.top(1) + layout.height(1) + 10));

        check(layout.firstVisible(0) == 0);
        check(layout.firstVisible(layout.top(0) + layout.height(0) - 1) == 0);
        check(layout.firstVisible(layout.top(0) + layout.height(0) + 1) == 1);
        check(layout.firstVisible(layout.totalHeight() + 5) == 2);

        check(near(PdfLayout.clamp(-5, 1000, 400), 0));
        check(near(PdfLayout.clamp(900, 1000, 400), 600));
        check(near(PdfLayout.clamp(50, 300, 400), 0));

        // Parmagin altindaki icerik noktasi yakinlastirmadan sonra ayni ekran noktasinda kalir.
        float scroll = 200;
        float focus = 300;
        float next = PdfLayout.zoomAround(scroll, focus, 1f, 2.5f);
        check(near((scroll + focus) / 1f, (next + focus) / 2.5f));

        // Bozuk (0 boyutlu) sayfa bolme hatasi vermez.
        PdfLayout broken = new PdfLayout(new int[] {0}, new int[] {0}, 10, 10);
        check(broken.pageWidth >= 1 && broken.height(0) > 0);
        System.out.println("PdfLayoutTest gecti");
    }

    private static boolean near(float a, float b) {
        return Math.abs(a - b) < 0.01f;
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
