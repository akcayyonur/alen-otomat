package com.alenotomat.tablet;

import android.app.AlertDialog;
import android.content.Context;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Kabuk ve kurulum ekranlarinin kodla kurulan gorunum yardimcilari. */
final class ShellViews {
    private ShellViews() { }

    static int dp(Context context, int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    static TextView text(Context context, int sp, int color) {
        TextView view = new TextView(context);
        view.setTextSize(sp);
        view.setTextColor(color);
        return view;
    }

    /** Buyuk harfe cevirme kapali: cihaz dili Turkce degilse "i" yanlis buyur. */
    static Button button(Context context, String label, Runnable action) {
        Button button = new Button(context);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(17);
        button.setMinHeight(dp(context, 52));
        button.setMinWidth(dp(context, 240));
        button.setOnClickListener(view -> action.run());
        return button;
    }

    static LinearLayout.LayoutParams spaced(Context context, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(context, topDp);
        return params;
    }

    static LinearLayout.LayoutParams fullWidth(Context context, int topDp) {
        LinearLayout.LayoutParams params = spaced(context, topDp);
        params.width = LinearLayout.LayoutParams.MATCH_PARENT;
        return params;
    }

    /** show()'dan sonra: pencere dugmelerindeki buyuk harfe cevirmeyi kapatir. */
    static void keepCase(AlertDialog dialog) {
        int[] ids = {AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE, AlertDialog.BUTTON_NEUTRAL};
        for (int id : ids) {
            Button button = dialog.getButton(id);
            if (button != null) button.setAllCaps(false);
        }
    }
}
