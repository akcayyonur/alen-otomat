package com.alenotomat.tablet;

public final class ShellNavigationTest {
    private static final String BASE = "http://192.168.1.50:3000";

    public static void main(String[] args) {
        check(ShellNavigation.allows(BASE, BASE + "/#/planlama/tezgahbasi"));
        check(ShellNavigation.allows(BASE, BASE + "/api/library/export.zip?library=ortak"));
        check(ShellNavigation.allows(BASE, "about:blank"));
        check(ShellNavigation.allows(BASE, "blob:" + BASE + "/3f0c"));
        check(!ShellNavigation.allows(BASE, "blob:http://kotu.example/3f0c"));
        check(!ShellNavigation.allows(BASE, "https://fonts.googleapis.com/"));
        check(!ShellNavigation.allows(BASE, "http://192.168.1.50/"));
        check(!ShellNavigation.allows(BASE, "tel:0000"));
        check(!ShellNavigation.allows(BASE, "intent://x#Intent;end"));
        check(!ShellNavigation.allows(BASE, "javascript:alert(1)"));
        check(!ShellNavigation.allows(BASE, "file:///sdcard/a.html"));
        check(!ShellNavigation.allows(BASE, null));

        check(ShellNavigation.isAppDocument(BASE, BASE));
        check(ShellNavigation.isAppDocument(BASE, BASE + "/"));
        check(ShellNavigation.isAppDocument(BASE, BASE + "/#/uygulamalar"));
        check(ShellNavigation.isAppDocument(BASE, BASE + "/index.html?x=1"));
        check(!ShellNavigation.isAppDocument(BASE, BASE + "/api/health"));
        check(!ShellNavigation.isAppDocument(BASE, "http://baska:3000/"));
        check(!ShellNavigation.isAppDocument(BASE, "chrome-error://chromewebdata/"));
        check(!ShellNavigation.isAppDocument(BASE, null));
        check(!ShellNavigation.isAppDocument(null, BASE));
        System.out.println("ShellNavigationTest gecti");
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
