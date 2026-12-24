package com.alenotomat.tablet;

import android.content.Context;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

/** Sayfanin uzerini orten "baglaniliyor" ve "sunucuya ulasilamiyor" ekrani. */
final class ShellStatusView extends LinearLayout {
    private final ProgressBar progress;
    private final TextView title;
    private final TextView body;
    private final TextView autoRetry;
    private final Button retry;

    ShellStatusView(Context context, Runnable onRetry, Runnable onAddress) {
        super(context);
        setOrientation(VERTICAL);
        setGravity(Gravity.CENTER);
        setBackgroundColor(Color.WHITE);
        // Alttaki sayfaya dokunma gecmesin.
        setClickable(true);
        int pad = ShellViews.dp(context, 32);
        setPadding(pad, pad, pad, pad);

        progress = new ProgressBar(context);
        addView(progress);
        title = ShellViews.text(context, 24, Color.rgb(30, 30, 40));
        title.setGravity(Gravity.CENTER);
        addView(title, ShellViews.spaced(context, 16));
        body = ShellViews.text(context, 17, Color.rgb(70, 70, 85));
        body.setGravity(Gravity.CENTER);
        body.setMaxWidth(ShellViews.dp(context, 640));
        addView(body, ShellViews.spaced(context, 12));
        retry = ShellViews.button(context, context.getString(R.string.shell_retry), onRetry);
        addView(retry, ShellViews.spaced(context, 24));
        // Adres yanlissa "baglaniliyor" uzun surer; ayar dugmesi o sirada da gorunur.
        addView(ShellViews.button(context, context.getString(R.string.shell_address), onAddress),
                ShellViews.spaced(context, 8));
        autoRetry = ShellViews.text(context, 14, Color.rgb(120, 120, 135));
        autoRetry.setText(R.string.shell_auto_retry);
        addView(autoRetry, ShellViews.spaced(context, 16));
        setVisibility(GONE);
    }

    void show(ShellLoadState.Screen screen, String baseUrl) {
        if (screen == ShellLoadState.Screen.NONE) {
            setVisibility(GONE);
            return;
        }
        boolean failed = screen == ShellLoadState.Screen.UNREACHABLE;
        progress.setVisibility(failed ? View.GONE : View.VISIBLE);
        title.setText(failed ? R.string.shell_unreachable_title : R.string.shell_connecting);
        body.setText(failed ? getContext().getString(R.string.shell_unreachable_body, baseUrl) : baseUrl);
        int actions = failed ? View.VISIBLE : View.GONE;
        retry.setVisibility(actions);
        autoRetry.setVisibility(actions);
        setVisibility(VISIBLE);
        bringToFront();
    }
}
