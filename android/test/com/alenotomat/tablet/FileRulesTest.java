package com.alenotomat.tablet;

import java.util.Arrays;
import java.util.Collections;

public final class FileRulesTest {
    public static void main(String[] args) {
        mimeTypes();
        dispositions();
        sanitizing();
        pickerTypes();
        System.out.println("FileRulesTest gecti");
    }

    private static void mimeTypes() {
        equal("text/csv", FileRules.baseMime("text/csv; charset=utf-16le"));
        equal(FileRules.GENERIC, FileRules.baseMime(null));
        equal(FileRules.GENERIC, FileRules.baseMime("  "));
        equal(FileRules.PDF, FileRules.mimeFor("application/octet-stream", "Resim.PDF"));
        equal("application/msword", FileRules.mimeFor("", "etiket.doc"));
        equal(FileRules.GENERIC, FileRules.mimeFor(FileRules.GENERIC, "SR001.013"));
        check(FileRules.isPdf("application/pdf", null));
        check(!FileRules.isPdf("application/msword", "a.pdf"));
    }

    private static void dispositions() {
        equal("cizimler-1.pdf", FileRules.nameFromDisposition("inline; filename=\"cizimler-1.pdf\""));
        equal("Nİ049 şablon.doc", FileRules.nameFromDisposition(
                "attachment; filename=\"N_049 _ablon.doc\"; filename*=UTF-8''N%C4%B0049%20%C5%9Fablon.doc"));
        equal("SR001.001 (2)", FileRules.nameFromDisposition("attachment; filename=\"SR001.001 (2)\""));
        equal("a.csv", FileRules.nameFromDisposition("attachment; filename=a.csv"));
        equal("a+b.txt", FileRules.nameFromDisposition("attachment; filename*=UTF-8''a+b.txt"));
        // Bozuk filename* degerinde sade filename kullanilir.
        equal("yedek.pdf", FileRules.nameFromDisposition("inline; filename=\"yedek.pdf\"; filename*=UTF-8''%Z"));
        check(FileRules.nameFromDisposition("inline") == null);
        check(FileRules.nameFromDisposition(null) == null);
        equal("export.zip", FileRules.fileName(null, "http://a:3000/api/library/export.zip?library=ortak", "application/zip"));
        equal("7.pdf", FileRules.fileName(null, "http://a:3000/api/planning/gkk-files/7", "application/pdf"));
        equal("SR001.013", FileRules.fileName("attachment; filename=\"SR001.013\"", "http://a/x", FileRules.GENERIC));
        equal("is emri.pdf", FileRules.fileName(null, "http://a/is%20emri.pdf#view=FitH", "application/pdf"));
    }

    private static void sanitizing() {
        equal("_.._etc_passwd", FileRules.sanitize("../../etc/passwd"));
        check(!FileRules.sanitize("..gizli").startsWith("."));
        equal("a_b_c_.csv", FileRules.sanitize("a:b|c?.csv"));
        equal("indirilen-dosya", FileRules.sanitize("  ...  "));
        equal("indirilen-dosya", FileRules.sanitize(null));
        char[] longName = new char[300];
        Arrays.fill(longName, 'ş');
        String shortened = FileRules.sanitize(new String(longName) + ".pdf");
        check(shortened.endsWith(".pdf"));
        check(shortened.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= 180);
    }

    private static void pickerTypes() {
        equal(Arrays.asList(FileRules.PDF), FileRules.pickerTypes(new String[] {"application/pdf", ".pdf"}));
        equal(Arrays.asList("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                FileRules.pickerTypes(new String[] {".xlsx"}));
        equal(Arrays.asList("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        "text/csv", "text/comma-separated-values", "text/plain"),
                FileRules.pickerTypes(new String[] {".xlsx,.csv,text/csv,.txt"}));
        equal(Collections.emptyList(), FileRules.pickerTypes(new String[] {""}));
        equal(Collections.emptyList(), FileRules.pickerTypes(new String[] {".pdf", ".bilinmeyen"}));
        equal(Collections.emptyList(), FileRules.pickerTypes(null));
    }

    private static void equal(Object expected, Object actual) {
        if (!expected.equals(actual)) throw new AssertionError("beklenen " + expected + " / gelen " + actual);
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
