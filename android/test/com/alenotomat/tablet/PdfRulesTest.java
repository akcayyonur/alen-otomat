package com.alenotomat.tablet;

import java.nio.charset.StandardCharsets;

public final class PdfRulesTest {
    public static void main(String[] args) {
        check(PdfRules.problemFor(200) == null);
        check(PdfRules.problemFor(302) == PdfRules.Problem.SESSION);
        check(PdfRules.problemFor(401) == PdfRules.Problem.SESSION);
        check(PdfRules.problemFor(403) == PdfRules.Problem.FORBIDDEN);
        check(PdfRules.problemFor(404) == PdfRules.Problem.NOT_FOUND);
        check(PdfRules.problemFor(500) == PdfRules.Problem.SERVER);
        check(PdfRules.problemFor(204) == PdfRules.Problem.OTHER);

        check(pdf("%PDF-1.4\n..."));
        check(pdf("\r\n%PDF-1.7"));
        check(!pdf("<!doctype html>"));
        check(!pdf("{\"error\":\"x\"}"));
        check(!PdfRules.looksLikePdf(null, 10));
        check(!PdfRules.looksLikePdf(new byte[8], 0));

        check("GKK rapor numaraları".equals(PdfRules.jobName("Yazdır · GKK rapor numaraları")));
        check("İş emri formu · 2026001110".equals(PdfRules.jobName("İş emri formu · 2026001110")));
        check("a b c".equals(PdfRules.jobName(" a/b:\n c ")));
        check("Alen Otomat".equals(PdfRules.jobName(null)));
        check("Alen Otomat".equals(PdfRules.jobName("  \\ / ")));
        StringBuilder longTitle = new StringBuilder();
        for (int i = 0; i < 200; i++) longTitle.append('x');
        check(PdfRules.jobName(longTitle.toString()).length() == 80);
        System.out.println("PdfRulesTest gecti");
    }

    private static boolean pdf(String text) {
        byte[] bytes = text.getBytes(StandardCharsets.ISO_8859_1);
        return PdfRules.looksLikePdf(bytes, bytes.length);
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
