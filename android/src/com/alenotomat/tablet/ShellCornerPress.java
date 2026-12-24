package com.alenotomat.tablet;

import android.os.Handler;
import android.os.Looper;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;

/**
 * Sol ust koseye 2 saniye basili tutma (gizli ayar girisi). Kisa dokunuslar sayfaya aynen gider;
 * sure dolunca cagiran sayfadaki dokunusu iptal eder ve parmak kalkana kadar olaylar yutulur.
 */
final class ShellCornerPress {
    private static final long HOLD_MS = 2000;
    private static final int CORNER_DP = 64;

    private final View root;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable trigger;
    private final int size;
    private final int slop;
    private float downX;
    private float downY;
    private boolean fired;

    ShellCornerPress(View root, Runnable onHeld) {
        this.root = root;
        this.trigger = () -> {
            fired = true;
            onHeld.run();
        };
        size = ShellViews.dp(root.getContext(), CORNER_DP);
        slop = ViewConfiguration.get(root.getContext()).getScaledTouchSlop();
    }

    /** @return true: olay sayfaya iletilmemeli. */
    boolean consumes(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                cancel();
                fired = false;
                downX = event.getX();
                downY = event.getY();
                float x = downX - root.getPaddingLeft();
                float y = downY - root.getPaddingTop();
                if (x >= 0 && y >= 0 && x <= size && y <= size) handler.postDelayed(trigger, HOLD_MS);
                return false;
            case MotionEvent.ACTION_MOVE:
                if (Math.abs(event.getX() - downX) > slop || Math.abs(event.getY() - downY) > slop) cancel();
                return fired;
            case MotionEvent.ACTION_POINTER_DOWN:
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                cancel();
                return fired;
            default:
                return fired;
        }
    }

    void cancel() {
        handler.removeCallbacks(trigger);
    }
}
