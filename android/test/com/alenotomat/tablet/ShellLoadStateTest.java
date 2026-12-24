package com.alenotomat.tablet;

import com.alenotomat.tablet.ShellLoadState.Screen;

public final class ShellLoadStateTest {
    public static void main(String[] args) {
        firstLoad();
        firstLoadFailsThenRecovers();
        reloadAfterSuccess();
        addressChange();
        System.out.println("ShellLoadStateTest gecti");
    }

    private static void firstLoad() {
        ShellLoadState state = new ShellLoadState();
        check(state.screen() == Screen.NONE);
        state.begin();
        state.pageStarted();
        check(state.screen() == Screen.CONNECTING);
        check(!state.pageFinished());
        check(state.screen() == Screen.NONE);
        // Ayni belgede ikinci "bitti" haberi (# gecisi) durumu bozmaz.
        check(!state.pageFinished());
    }

    private static void firstLoadFailsThenRecovers() {
        ShellLoadState state = new ShellLoadState();
        state.begin();
        state.pageStarted();
        state.failed();
        check(state.screen() == Screen.UNREACHABLE);
        // Hata sayfasinin kendi haberleri basari sayilmaz.
        state.pageStarted();
        check(!state.pageFinished());
        check(state.isFailed());
        state.begin();
        check(state.screen() == Screen.CONNECTING);
        check(state.pageFinished());
        check(state.screen() == Screen.NONE);
    }

    private static void reloadAfterSuccess() {
        ShellLoadState state = new ShellLoadState();
        state.begin();
        state.pageFinished();
        state.pageStarted();
        check(state.screen() == Screen.NONE); // acik sayfa yenilenirken ortulmez
        check(!state.pageFinished());
        state.pageStarted();
        state.failed();
        check(state.screen() == Screen.UNREACHABLE);
        state.begin();
        check(state.screen() == Screen.CONNECTING); // hata sayfasi gorunmesin
        check(state.pageFinished());
    }

    private static void addressChange() {
        ShellLoadState state = new ShellLoadState();
        state.begin();
        state.pageFinished();
        state.reset();
        state.begin();
        check(state.screen() == Screen.CONNECTING);
        check(state.pageFinished()); // eski sunucunun gecmisi temizlenmeli
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
