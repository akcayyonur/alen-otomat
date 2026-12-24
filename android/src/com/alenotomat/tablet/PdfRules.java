package com.alenotomat.tablet;

import java.nio.charset.StandardCharsets;

/** PDF indirme ve yazdirma icin saf kurallar. Android'e bagimli degildir. */
final class PdfRules {
    private PdfRules() { }

    /** Indirilebilecek en buyuk dosya (form + teknik resimler icin fazlasiyla yeterli). */
    static final long MAX_BYTES = 200L * 1024 * 1024;

    enum Problem { SESSION, FORBIDDEN, NOT_FOUND, SERVER, OTHER }

    /** 200 icin null. Yonlendirme izlenmedigi icin 3xx "oturum" sayilir. */
    static Problem problemFor(int status) {
        if (status == 200) return null;
        if (status == 401 || (status >= 300 && status < 400)) return Problem.SESSION;
        if (status == 403) return Problem.FORBIDDEN;
        if (status == 404) return Problem.NOT_FOUND;
        if (status >= 500) return Problem.SERVER;
        return Problem.OTHER;
    }

    /** "%PDF-" imzasi ilk 1024 bayt icinde olmali. */
    static boolean looksLikePdf(byte[] head, int length) {
        if (head == null) return false;
        int size = Math.min(Math.min(length, head.length), 1024);
        if (size <= 0) return false;
        return new String(head, 0, size, StandardCharsets.ISO_8859_1).contains("%PDF-");
    }

    /** Yazdirma isinin / belgenin adi. Dosya adinda sorun cikaracak karakterler atilir. */
    static String jobName(String title) {
        String text = title == null ? "" : title;
        text = text.replaceFirst("^\\s*Yazd\u0131r\\s*\u00b7\\s*", "");
        text = text.replaceAll("[\\p{Cntrl}\\\\/:*?\"<>|]+", " ").replaceAll("\\s+", " ").trim();
        if (text.length() > 80) text = text.substring(0, 80).trim();
        return text.isEmpty() ? "Alen Otomat" : text;
    }
}
