package com.alenotomat.tablet;

import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** Indirilen PDF'i yazdirma sistemine oldugu gibi verir (yeniden cizilmez). */
final class PdfFilePrintAdapter extends PrintDocumentAdapter {
    private final File file;
    private final String name;
    private final int pageCount;
    private final String errorText;

    PdfFilePrintAdapter(File file, String name, int pageCount, String errorText) {
        this.file = file;
        this.name = name;
        this.pageCount = pageCount;
        this.errorText = errorText;
    }

    @Override
    public void onLayout(PrintAttributes oldAttributes, PrintAttributes newAttributes,
            CancellationSignal cancellationSignal, LayoutResultCallback callback, Bundle extras) {
        if (cancellationSignal.isCanceled()) {
            callback.onLayoutCancelled();
            return;
        }
        PrintDocumentInfo info = new PrintDocumentInfo.Builder(name + ".pdf")
                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(pageCount)
                .build();
        callback.onLayoutFinished(info, !newAttributes.equals(oldAttributes));
    }

    @Override
    public void onWrite(PageRange[] pages, ParcelFileDescriptor destination,
            CancellationSignal cancellationSignal, WriteResultCallback callback) {
        Handler main = new Handler(Looper.getMainLooper());
        new Thread(() -> {
            boolean complete = false;
            // Android belgesi: yazma bitince hedef tanitici da kapatilmali (en son kapanir).
            try (ParcelFileDescriptor target = destination;
                    InputStream in = new FileInputStream(file);
                    OutputStream out = new FileOutputStream(target.getFileDescriptor())) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while (!cancellationSignal.isCanceled() && (read = in.read(buffer)) >= 0) {
                    out.write(buffer, 0, read);
                }
                complete = !cancellationSignal.isCanceled();
            } catch (IOException e) {
                Log.w("AlenPdf", "PDF yazdirmaya aktarilamadi", e);
                main.post(() -> callback.onWriteFailed(errorText));
                return;
            }
            boolean done = complete;
            main.post(() -> {
                // Dosya tumuyle yazildi; secilen sayfalari yazdirma sistemi kendisi ayirir.
                if (done) callback.onWriteFinished(new PageRange[] {PageRange.ALL_PAGES});
                else callback.onWriteCancelled();
            });
        }, "pdf-yazdir").start();
    }
}
