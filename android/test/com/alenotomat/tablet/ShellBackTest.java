package com.alenotomat.tablet;

public final class ShellBackTest {
    public static void main(String[] args) {
        ShellBack back = new ShellBack();
        check(!back.confirmExit(100));      // ilk basis: yalniz uyari (saat sifira yakin olsa bile)
        check(back.confirmExit(1500));      // 2 sn icinde ikinci basis
        check(!back.confirmExit(1600));     // sayac sifirlandi
        check(!back.confirmExit(5000));     // arada uzun sure gecti
        check(back.confirmExit(6999));
        System.out.println("ShellBackTest gecti");
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
