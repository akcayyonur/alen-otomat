package com.alenotomat.tablet;

import android.app.Activity;
import android.graphics.Insets;
import android.os.Build;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;

/**
 * Tam ekran (durum ve gezinme cubugu gizli, kenardan kaydirinca gecici gorunur). Klavye acilinca icerik
 * klavyenin ustune sigacak sekilde daralir. Android 10'da cubuklar gizlenmez: orada tam ekran ile
 * klavyeye gore daralma birlikte calismiyor.
 */
final class ShellWindow {
    private ShellWindow() { }

    /** setContentView'dan SONRA cagrilir. */
    static void apply(Activity activity, View root) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        activity.getWindow().setDecorFitsSystemWindows(false);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.ime()
                    | WindowInsets.Type.displayCutout());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsets.CONSUMED;
        });
        hideBars(activity);
    }

    /** Pencere odagi her dondugunde yeniden cagrilir (baska pencereler cubuklari geri getirebilir). */
    static void hideBars(Activity activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return;
        WindowInsetsController controller = activity.getWindow().getInsetsController();
        if (controller == null) return;
        controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsets.Type.systemBars());
    }
}
