package com.alenotomat.tablet;

/**
 * Ana sayfanin yuklenme durumu. "Sunucuya ulasilamiyor" ekrani yalniz bir ANA CERCEVE yuklemesi
 * basarisiz olunca cikar (o anda eski belge zaten hata sayfasiyla degismistir); canli veri ya da
 * form isteklerindeki kopmalar buraya hic ugramaz, acik form silinmez.
 * Android'e bagimli degildir.
 */
public final class ShellLoadState {
    public enum Screen { NONE, CONNECTING, UNREACHABLE }

    private enum State { IDLE, LOADING, LOADED, FAILED }

    private State state = State.IDLE;
    private boolean everLoaded;
    private boolean recovering;

    /** Uygulama kendisi yukleme baslatiyor (ilk acilis, tekrar deneme, adres degisimi). */
    public void begin() {
        if (state == State.FAILED) recovering = true;
        state = State.LOADING;
    }

    /** Adres degisti: eski sunucunun bilgisi gecersiz, yeni sayfa acilinca eski gecmis de temizlenmeli. */
    public void reset() {
        state = State.IDLE;
        everLoaded = false;
        recovering = true;
    }

    /** onPageStarted. Hata durumundan yalniz begin() cikarir (hata sayfasi basari sayilmasin). */
    public void pageStarted() {
        if (state == State.LOADED) state = State.LOADING;
    }

    public void failed() {
        state = State.FAILED;
    }

    /**
     * onPageFinished.
     * @return true: hatadan ya da adres degisiminden sonraki ilk basarili yukleme (gecmis temizlenmeli).
     */
    public boolean pageFinished() {
        if (state != State.LOADING) return false;
        state = State.LOADED;
        everLoaded = true;
        boolean wasRecovering = recovering;
        recovering = false;
        return wasRecovering;
    }

    public boolean isFailed() {
        return state == State.FAILED;
    }

    public Screen screen() {
        if (state == State.FAILED) return Screen.UNREACHABLE;
        // Daha once acilmis sayfa yenilenirken uzeri ortulmez. Kurtarma denemesinde ortulu kalir.
        if (state == State.LOADING && (!everLoaded || recovering)) return Screen.CONNECTING;
        return Screen.NONE;
    }
}
