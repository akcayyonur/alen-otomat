package com.alenotomat.tablet;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.text.InputType;
import android.widget.EditText;
import android.widget.FrameLayout;

/** Ayar ekraninin PIN kapisi ve PIN kaydi. */
final class SetupGate {
    private static final String KEY_PIN = "shell.pin";
    private static final String KEY_FAILURES = "shell.pinFailures";
    private static final String KEY_LAST_FAILURE = "shell.pinLastFailure";

    private SetupGate() { }

    static boolean hasPin(AppConfig config) {
        return config.preferences().getString(KEY_PIN, null) != null;
    }

    static void savePin(AppConfig config, String pin) {
        config.preferences().edit()
                .putString(KEY_PIN, SetupPin.record(pin))
                .remove(KEY_FAILURES)
                .remove(KEY_LAST_FAILURE)
                .apply();
    }

    /**
     * PIN dogruysa openSettings calisir. "Sayfayi yenile" PIN istemez: takilan sayfa icin tek care.
     * @return acilan pencere; PIN yoksa null (ayarlar dogrudan acilir).
     */
    static AlertDialog show(Activity activity, AppConfig config, Runnable openSettings, Runnable reload) {
        if (!hasPin(config)) {
            openSettings.run();
            return null;
        }
        EditText input = new EditText(activity);
        input.setSingleLine();
        input.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        input.setHint(R.string.shell_pin_hint);
        FrameLayout frame = new FrameLayout(activity);
        int side = ShellViews.dp(activity, 24);
        frame.setPadding(side, 0, side, 0);
        frame.addView(input);

        AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle(R.string.shell_pin_title)
                .setMessage(R.string.shell_pin_message)
                .setView(frame)
                .setPositiveButton(R.string.shell_pin_open, null)
                .setNegativeButton(R.string.shell_cancel, null)
                .setNeutralButton(R.string.shell_pin_reload, (d, which) -> reload.run())
                .create();
        dialog.show();
        ShellViews.keepCase(dialog);
        // Yanlis PIN'de pencere acik kalsin diye tiklama sonradan baglanir.
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String error = verify(activity, config, input.getText().toString());
            if (error == null) {
                dialog.dismiss();
                openSettings.run();
            } else {
                input.setText("");
                input.setError(error);
            }
        });
        input.requestFocus();
        return dialog;
    }

    /** null = dogru; aksi halde gosterilecek hata. */
    private static String verify(Activity activity, AppConfig config, String pin) {
        SharedPreferences prefs = config.preferences();
        int failures = prefs.getInt(KEY_FAILURES, 0);
        long now = System.currentTimeMillis();
        long wait = SetupPin.lockRemaining(failures, prefs.getLong(KEY_LAST_FAILURE, 0), now);
        if (wait > 0) return activity.getString(R.string.shell_pin_locked, (int) Math.ceil(wait / 1000.0));
        if (SetupPin.matches(pin, prefs.getString(KEY_PIN, null))) {
            prefs.edit().remove(KEY_FAILURES).remove(KEY_LAST_FAILURE).apply();
            return null;
        }
        prefs.edit().putInt(KEY_FAILURES, failures + 1).putLong(KEY_LAST_FAILURE, now).apply();
        return activity.getString(R.string.shell_pin_wrong);
    }
}
