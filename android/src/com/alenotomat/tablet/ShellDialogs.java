package com.alenotomat.tablet;

import android.app.Activity;
import android.app.AlertDialog;
import android.text.InputType;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Sayfanin alert / confirm / prompt pencereleri, Turkce dugmelerle. Her sonuc tam bir kez cevaplanir
 * (pencere hangi yoldan kapanirsa kapansin); cevapsiz kalirsa sayfa donar.
 */
final class ShellDialogs {
    private final Activity activity;
    private AlertDialog current;

    ShellDialogs(Activity activity) {
        this.activity = activity;
    }

    void alert(String message, JsResult result) {
        if (activity.isFinishing()) {
            result.cancel();
            return;
        }
        AlertDialog dialog = builder()
                .setMessage(message)
                .setPositiveButton(R.string.shell_ok, null)
                .create();
        dialog.setOnDismissListener(d -> result.confirm());
        show(dialog);
    }

    /** confirm() ve "sayfadan ayril" sorusu. */
    void confirm(String message, JsResult result) {
        if (activity.isFinishing()) {
            result.cancel();
            return;
        }
        boolean[] accepted = {false};
        AlertDialog dialog = builder()
                .setMessage(message)
                .setPositiveButton(R.string.shell_ok, (d, which) -> accepted[0] = true)
                .setNegativeButton(R.string.shell_cancel, null)
                .create();
        dialog.setOnDismissListener(d -> {
            if (accepted[0]) result.confirm();
            else result.cancel();
        });
        show(dialog);
    }

    void prompt(String message, String defaultValue, JsPromptResult result) {
        if (activity.isFinishing()) {
            result.cancel();
            return;
        }
        LinearLayout content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        int side = ShellViews.dp(activity, 24);
        content.setPadding(side, ShellViews.dp(activity, 8), side, 0);

        TextView label = new TextView(activity);
        label.setText(message);
        label.setTextSize(17);
        content.addView(label);

        EditText input = new EditText(activity);
        input.setSingleLine();
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setImeOptions(EditorInfo.IME_ACTION_DONE);
        input.setText(defaultValue == null ? "" : defaultValue);
        input.selectAll();
        content.addView(input, ShellViews.fullWidth(activity, 8));

        ScrollView scroll = new ScrollView(activity);
        scroll.addView(content);

        String[] answer = {null};
        AlertDialog dialog = builder()
                .setView(scroll)
                .setPositiveButton(R.string.shell_ok, (d, which) -> answer[0] = input.getText().toString())
                .setNegativeButton(R.string.shell_cancel, null)
                .create();
        dialog.setOnDismissListener(d -> {
            if (answer[0] != null) result.confirm(answer[0]);
            else result.cancel();
        });
        input.setOnEditorActionListener((view, actionId, event) -> {
            if (actionId != EditorInfo.IME_ACTION_DONE) return false;
            answer[0] = input.getText().toString();
            dialog.dismiss();
            return true;
        });
        if (dialog.getWindow() != null) {
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE
                    | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        input.requestFocus();
        show(dialog);
    }

    void dismiss() {
        if (current != null && current.isShowing()) current.dismiss();
        current = null;
    }

    private AlertDialog.Builder builder() {
        return new AlertDialog.Builder(activity).setTitle(R.string.app_name);
    }

    private void show(AlertDialog dialog) {
        // Yanlislikla disina dokunmak "Vazgec" sayilmasin.
        dialog.setCanceledOnTouchOutside(false);
        current = dialog;
        dialog.show();
        ShellViews.keepCase(dialog);
    }
}
