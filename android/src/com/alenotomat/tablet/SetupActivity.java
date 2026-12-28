package com.alenotomat.tablet;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Sunucu adresi, baglanti denemesi, PIN ve surum. Ilk acilista ve PIN ile sonradan acilir. */
public class SetupActivity extends Activity {
    /** Ilk kurulumda kullanici geri cikti (MainActivity uygulamayi kapatir). */
    static final int RESULT_USER_EXIT = RESULT_FIRST_USER;

    // Sabit kimlikler: ekran donunce yazilanlar korunur.
    private static final int ID_ADDRESS = 1001;
    private static final int ID_PIN = 1002;
    private static final int ID_PIN_REPEAT = 1003;
    private static final int TEST_TIMEOUT_MS = 8000;

    private interface TestListener {
        void done(SetupHealth.Result result);
    }

    private AppConfig config;
    private boolean firstRun;
    private EditText address;
    private EditText pin;
    private EditText pinRepeat;
    private TextView testResult;
    private TextView error;
    private Button testButton;
    private Button saveButton;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        config = new AppConfig(this);
        firstRun = !config.isConfigured();
        setContentView(build());
    }

    private View build() {
        Context context = this;
        LinearLayout form = new LinearLayout(context);
        form.setOrientation(LinearLayout.VERTICAL);
        int pad = ShellViews.dp(context, 24);
        form.setPadding(pad, pad, pad, pad);

        TextView title = ShellViews.text(context, 26, Color.rgb(30, 30, 40));
        title.setText(firstRun ? R.string.setup_title_first : R.string.setup_title);
        form.addView(title);

        form.addView(label(R.string.setup_address_label), ShellViews.fullWidth(context, 24));
        address = new EditText(context);
        address.setId(ID_ADDRESS);
        address.setSingleLine();
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(config.baseUrl());
        form.addView(address, ShellViews.fullWidth(context, 4));

        testButton = ShellViews.button(context, getString(R.string.setup_test), this::testClicked);
        form.addView(testButton, ShellViews.spaced(context, 8));
        testResult = ShellViews.text(context, 16, Color.rgb(50, 50, 65));
        form.addView(testResult, ShellViews.fullWidth(context, 4));

        boolean hasPin = SetupGate.hasPin(config);
        form.addView(label(hasPin ? R.string.setup_pin_label_change : R.string.setup_pin_label_new),
                ShellViews.fullWidth(context, 24));
        pin = pinField(ID_PIN);
        form.addView(pin, ShellViews.fullWidth(context, 4));
        form.addView(label(R.string.setup_pin_repeat), ShellViews.fullWidth(context, 8));
        pinRepeat = pinField(ID_PIN_REPEAT);
        form.addView(pinRepeat, ShellViews.fullWidth(context, 4));
        TextView help = ShellViews.text(context, 14, Color.rgb(110, 110, 125));
        help.setText(R.string.setup_pin_help);
        form.addView(help, ShellViews.fullWidth(context, 4));

        error = ShellViews.text(context, 16, Color.rgb(180, 30, 30));
        error.setVisibility(View.GONE);
        form.addView(error, ShellViews.fullWidth(context, 16));

        saveButton = ShellViews.button(context, getString(R.string.setup_save), this::saveClicked);
        form.addView(saveButton, ShellViews.spaced(context, 16));
        if (!firstRun) {
            form.addView(ShellViews.button(context, getString(R.string.shell_cancel), this::finish),
                    ShellViews.spaced(context, 8));
            form.addView(ShellViews.button(context, getString(R.string.setup_change_home), this::openHomeSettings),
                    ShellViews.spaced(context, 32));
        }

        TextView version = ShellViews.text(context, 14, Color.rgb(110, 110, 125));
        version.setText(versionText());
        form.addView(version, ShellViews.fullWidth(context, 24));

        LinearLayout center = new LinearLayout(context);
        center.setGravity(Gravity.CENTER_HORIZONTAL);
        int maxWidth = ShellViews.dp(context, 600);
        boolean wide = getResources().getDisplayMetrics().widthPixels > maxWidth;
        center.addView(form, new LinearLayout.LayoutParams(
                wide ? maxWidth : LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        ScrollView scroll = new ScrollView(context);
        scroll.setFitsSystemWindows(true);
        scroll.addView(center);
        return scroll;
    }

    /** Android'in "ana ekran uygulamasi" secimi; o ekran yoksa genel ayarlar acilir. */
    private void openHomeSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_HOME_SETTINGS));
        } catch (ActivityNotFoundException e) {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
    }

    private TextView label(int text) {
        TextView view = ShellViews.text(this, 16, Color.rgb(50, 50, 65));
        view.setText(text);
        return view;
    }

    private EditText pinField(int id) {
        EditText field = new EditText(this);
        field.setId(id);
        field.setSingleLine();
        field.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        return field;
    }

    private String versionText() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            return getString(R.string.setup_version, info.versionName, info.getLongVersionCode());
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException("Kendi paketimiz bulunamadi", e);
        }
    }

    private void testClicked() {
        String url = normalizedAddress();
        if (url == null) return;
        address.setText(url);
        runTest(url, result -> { });
    }

    private String normalizedAddress() {
        String url = ServerUrls.normalize(address.getText().toString());
        if (url == null) showError(getString(R.string.setup_invalid_address));
        else error.setVisibility(View.GONE);
        return url;
    }

    private void runTest(String url, TestListener listener) {
        setBusy(true);
        testResult.setText(R.string.setup_testing);
        new Thread(() -> {
            SetupHealth.Result result = SetupHealth.check(url, TEST_TIMEOUT_MS);
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                setBusy(false);
                testResult.setText(messageOf(result));
                listener.done(result);
            });
        }, "setup-health").start();
    }

    /** Deneme surerken adres degistirilemez: denenen ile kaydedilen ayni kalsin. */
    private void setBusy(boolean busy) {
        testButton.setEnabled(!busy);
        saveButton.setEnabled(!busy);
        address.setEnabled(!busy);
    }

    private static int messageOf(SetupHealth.Result result) {
        switch (result) {
            case OK: return R.string.setup_result_ok;
            case WRONG_SERVER: return R.string.setup_result_wrong;
            case TIMEOUT: return R.string.setup_result_timeout;
            case UNKNOWN_HOST: return R.string.setup_result_unknown_host;
            default: return R.string.setup_result_unreachable;
        }
    }

    private void saveClicked() {
        String url = normalizedAddress();
        if (url == null) return;
        String newPin = pin.getText().toString();
        String repeat = pinRepeat.getText().toString();
        boolean changingPin = !SetupGate.hasPin(config) || !newPin.isEmpty() || !repeat.isEmpty();
        if (changingPin) {
            if (!SetupPin.isValid(newPin)) {
                showError(getString(R.string.setup_pin_invalid));
                return;
            }
            if (!newPin.equals(repeat)) {
                showError(getString(R.string.setup_pin_mismatch));
                return;
            }
        }
        address.setText(url);
        String pinToSave = changingPin ? newPin : null;
        runTest(url, result -> {
            if (result == SetupHealth.Result.OK) save(url, pinToSave);
            else askSaveAnyway(url, pinToSave);
        });
    }

    private void askSaveAnyway(String url, String pinToSave) {
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(R.string.app_name)
                .setMessage(R.string.setup_save_unreachable)
                .setPositiveButton(R.string.setup_save_anyway, (d, which) -> save(url, pinToSave))
                .setNegativeButton(R.string.shell_cancel, null)
                .show();
        ShellViews.keepCase(dialog);
    }

    private void save(String url, String newPin) {
        if (newPin != null) SetupGate.savePin(config, newPin);
        config.setBaseUrl(url);
        setResult(RESULT_OK);
        finish();
    }

    private void showError(String message) {
        error.setText(message);
        error.setVisibility(View.VISIBLE);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (firstRun) setResult(RESULT_USER_EXIT);
        finish();
    }
}
