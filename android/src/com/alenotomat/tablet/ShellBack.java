package com.alenotomat.tablet;

/** Geri tusu kurallari. Android'e bagimli degildir. */
public final class ShellBack {
    /**
     * Sayfadaki en ustteki acik dialog'u Esc'e basilmis gibi kapatir; dialog yoksa false doner.
     * Modal pencerede ekranin kosesi en ustteki pencerenin fonudur (ust katman sirasi DOM sirasindan
     * farkli olabilir); bulunamazsa DOM'daki son acik dialog alinir. "cancel" olayini engelleyen
     * pencere (mesgul, ya da kendisi kapatan) oldugu gibi birakilir.
     */
    public static final String CLOSE_TOP_DIALOG =
            "(function(){"
            + "var el=document.elementFromPoint(1,1);"
            + "var d=el&&el.closest?el.closest('dialog[open]'):null;"
            + "if(!d){var all=document.querySelectorAll('dialog[open]');d=all.length?all[all.length-1]:null;}"
            + "if(!d)return false;"
            + "var ev=new Event('cancel',{cancelable:true});"
            + "if(d.dispatchEvent(ev)&&d.open)d.close();"
            + "return true;"
            + "})()";

    private static final long EXIT_WINDOW_MS = 2000;

    private long lastExitPress = -EXIT_WINDOW_MS;

    /** Gidilecek yer yokken: true ise ikinci basis (uygulama arkaya alinabilir), false ise uyar. */
    public boolean confirmExit(long nowMs) {
        boolean second = nowMs - lastExitPress < EXIT_WINDOW_MS;
        lastExitPress = second ? -EXIT_WINDOW_MS : nowMs;
        return second;
    }
}
