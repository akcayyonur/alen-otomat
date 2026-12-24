package com.alenotomat.tablet;

import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;

/**
 * WebView'in baski bagdastiricisini sarar: CSS kenar bosluklarini korur ve yazdirma penceresi
 * kapandiginda (onFinish) haber verir.
 */
final class PrintWebAdapter extends PrintDocumentAdapter {
    private final PrintDocumentAdapter inner;
    private final int marginMils;
    private final Runnable onClosed;

    PrintWebAdapter(PrintDocumentAdapter inner, int marginMils, Runnable onClosed) {
        this.inner = inner;
        this.marginMils = marginMils;
        this.onClosed = onClosed;
    }

    @Override
    public void onStart() {
        inner.onStart();
    }

    @Override
    public void onLayout(PrintAttributes oldAttributes, PrintAttributes newAttributes,
            CancellationSignal cancellationSignal, LayoutResultCallback callback, Bundle extras) {
        inner.onLayout(PrintPaper.withMargins(oldAttributes, marginMils),
                PrintPaper.withMargins(newAttributes, marginMils), cancellationSignal, callback, extras);
    }

    @Override
    public void onWrite(PageRange[] pages, ParcelFileDescriptor destination,
            CancellationSignal cancellationSignal, WriteResultCallback callback) {
        inner.onWrite(pages, destination, cancellationSignal, callback);
    }

    @Override
    public void onFinish() {
        try {
            inner.onFinish();
        } finally {
            onClosed.run();
        }
    }
}
