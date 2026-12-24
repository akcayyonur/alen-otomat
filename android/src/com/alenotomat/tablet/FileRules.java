package com.alenotomat.tablet;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Indirme ve yukleme kurallari (dosya adi, tur). Android'e bagimli degildir (test.ps1 ile sinanir). */
final class FileRules {
    static final String PDF = "application/pdf";
    static final String GENERIC = "application/octet-stream";
    private static final String FALLBACK_NAME = "indirilen-dosya";
    /** Dosya adi siniri (UTF-8 bayt): depolama 255 bayta izin verir, "(1)" gibi ekler icin pay birakilir. */
    private static final int MAX_NAME_BYTES = 180;

    private static final Pattern EXTENDED = Pattern.compile(
            "(?:^|;)\\s*filename\\*\\s*=\\s*([\\w-]+)'[^']*'([^;]+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern PLAIN = Pattern.compile(
            "(?:^|;)\\s*filename\\s*=\\s*(?:\"((?:\\\\.|[^\"\\\\])*)\"|([^;]+))", Pattern.CASE_INSENSITIVE);

    private static final String[][] TYPES = {
        {"pdf", PDF},
        {"csv", "text/csv"},
        {"txt", "text/plain"},
        {"zip", "application/zip"},
        {"xls", "application/vnd.ms-excel"},
        {"xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"},
        {"doc", "application/msword"},
        {"docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
    };

    private FileRules() { }

    /** "text/csv; charset=utf-16le" -> "text/csv". Bos ise genel tur. */
    static String baseMime(String contentType) {
        if (contentType == null) return GENERIC;
        int semicolon = contentType.indexOf(';');
        String mime = (semicolon < 0 ? contentType : contentType.substring(0, semicolon))
                .trim().toLowerCase(Locale.ROOT);
        return mime.indexOf('/') > 0 ? mime : GENERIC;
    }

    static String extensionOf(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    /** Sunucu genel tur verdiyse uzantidan bulunur; yoksa sunucunun turu korunur. */
    static String mimeFor(String contentType, String name) {
        String mime = baseMime(contentType);
        if (!mime.equals(GENERIC)) return mime;
        String byExtension = typeForExtension(extensionOf(name));
        return byExtension == null ? mime : byExtension;
    }

    /** Uygulama ici goruntuleyicide mi acilacak? */
    static boolean isPdf(String contentType, String name) {
        return PDF.equals(mimeFor(contentType, name));
    }

    /** Content-Disposition icindeki ad; filename* (UTF-8, Turkce harfler) once gelir. Yoksa null. */
    static String nameFromDisposition(String header) {
        if (header == null) return null;
        Matcher extended = EXTENDED.matcher(header);
        if (extended.find()) {
            String decoded = percentDecode(extended.group(2).trim(), extended.group(1));
            if (decoded != null && !decoded.isEmpty()) return decoded;
        }
        Matcher plain = PLAIN.matcher(header);
        if (plain.find()) {
            String value = plain.group(1) != null
                    ? plain.group(1).replaceAll("\\\\(.)", "$1")
                    : plain.group(2).trim();
            if (!value.isEmpty()) return value;
        }
        return null;
    }

    /** Kaydedilecek ad: baslik, yoksa adresin son parcasi; her durumda temizlenmis. */
    static String fileName(String disposition, String url, String contentType) {
        String name = nameFromDisposition(disposition);
        if (name == null) name = lastSegment(url);
        name = sanitize(name);
        if (extensionOf(name).isEmpty()) {
            String extension = extensionForType(baseMime(contentType));
            if (extension != null) name = name + "." + extension;
        }
        return name;
    }

    /** Yol ayraclari ve dosya sisteminin kabul etmedigi karakterler atilir, uzunluk sinirlanir. */
    static String sanitize(String name) {
        if (name == null) return FALLBACK_NAME;
        StringBuilder out = new StringBuilder(name.length());
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            boolean bad = c < 32 || c == 127 || "\\/:*?\"<>|".indexOf(c) >= 0;
            out.append(bad ? '_' : c);
        }
        String clean = out.toString().trim();
        while (clean.startsWith(".")) clean = clean.substring(1).trim();
        if (clean.isEmpty()) return FALLBACK_NAME;
        return shorten(clean);
    }

    /**
     * input accept listesinden secicide gosterilecek turler. Bos liste = her dosya
     * (liste bos ya da tanimadigimiz bir deger var: kullanici dosyasini secebilsin).
     */
    static List<String> pickerTypes(String[] accept) {
        Set<String> types = new LinkedHashSet<>();
        if (accept != null) {
            for (String entry : accept) {
                if (entry == null) continue;
                for (String part : entry.split(",")) {
                    String value = part.trim().toLowerCase(Locale.ROOT);
                    if (value.isEmpty()) continue;
                    String mime = value.startsWith(".") ? typeForExtension(value.substring(1))
                            : value.indexOf('/') > 0 ? value : null;
                    if (mime == null) return new ArrayList<>();
                    types.add(mime);
                    // Android CSV dosyalarini iki turden biriyle bildirebiliyor.
                    if (mime.equals("text/csv")) types.add("text/comma-separated-values");
                }
            }
        }
        return new ArrayList<>(types);
    }

    private static String typeForExtension(String extension) {
        for (String[] type : TYPES) {
            if (type[0].equals(extension)) return type[1];
        }
        return null;
    }

    private static String extensionForType(String mime) {
        for (String[] type : TYPES) {
            if (type[1].equals(mime)) return type[0];
        }
        return null;
    }

    private static String lastSegment(String url) {
        if (url == null) return null;
        int end = url.length();
        int query = url.indexOf('?');
        if (query >= 0) end = query;
        int hash = url.indexOf('#');
        if (hash >= 0 && hash < end) end = hash;
        String path = url.substring(0, end);
        String segment = path.substring(path.lastIndexOf('/') + 1);
        String decoded = percentDecode(segment, "UTF-8");
        return decoded == null ? segment : decoded;
    }

    /** URLDecoder kullanilmaz: o "+" isaretini bosluga cevirir. Gecersizse null. */
    private static String percentDecode(String text, String charset) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '%') {
                if (i + 2 >= text.length()) return null;
                int high = Character.digit(text.charAt(i + 1), 16);
                int low = Character.digit(text.charAt(i + 2), 16);
                if (high < 0 || low < 0) return null;
                bytes.write(high * 16 + low);
                i += 2;
            } else {
                if (c > 127) return null;
                bytes.write(c);
            }
        }
        boolean latin = "ISO-8859-1".equalsIgnoreCase(charset);
        return new String(bytes.toByteArray(), latin ? StandardCharsets.ISO_8859_1 : StandardCharsets.UTF_8);
    }

    private static String shorten(String name) {
        if (utf8Length(name) <= MAX_NAME_BYTES) return name;
        int dot = name.lastIndexOf('.');
        String extension = dot > 0 && name.length() - dot <= 8 ? name.substring(dot) : "";
        String stem = name.substring(0, name.length() - extension.length());
        while (utf8Length(stem) + utf8Length(extension) > MAX_NAME_BYTES) {
            stem = stem.substring(0, stem.offsetByCodePoints(stem.length(), -1));
        }
        return stem.trim() + extension;
    }

    private static int utf8Length(String text) {
        return text.getBytes(StandardCharsets.UTF_8).length;
    }
}
