package com.alenotomat.tablet;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/** Sunucu adresi kurallari. Android'e bagimli degildir (test.ps1 ile sinanir). */
public final class ServerUrls {
    public static final String DEFAULT = "http://192.168.1.50:3000";

    private ServerUrls() { }

    /** "192.168.1.50:3000/" -> "http://192.168.1.50:3000". Gecersizse null. */
    public static String normalize(String input) {
        if (input == null) return null;
        String text = input.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "http://" + text;
        URI uri = parse(text);
        if (uri == null || uri.getHost() == null || uri.getUserInfo() != null) return null;
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) return null;
        String port = uri.getPort() < 0 ? "" : ":" + uri.getPort();
        return scheme + "://" + uri.getHost().toLowerCase(Locale.ROOT) + port;
    }

    /** Sema, ana makine ve kapi ayni mi? Sitenin disina cikisi engellemek icin. */
    public static boolean sameOrigin(String base, String url) {
        URI a = parse(base);
        URI b = parse(url);
        if (a == null || b == null || a.getHost() == null || b.getHost() == null) return false;
        if (b.getUserInfo() != null) return false;
        return a.getScheme() != null && a.getScheme().equalsIgnoreCase(b.getScheme())
                && a.getHost().equalsIgnoreCase(b.getHost())
                && portOf(a) == portOf(b);
    }

    /** Goreli adresi sunucu adresine gore tamamlar. Gecersizse null. */
    public static String resolve(String base, String url) {
        URI a = parse(base);
        URI b = parse(url);
        if (a == null || b == null) return null;
        if (b.isAbsolute()) return b.toString();
        return URI.create(a.toString() + "/").resolve(b).toString();
    }

    private static int portOf(URI uri) {
        if (uri.getPort() >= 0) return uri.getPort();
        return "https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80;
    }

    private static URI parse(String text) {
        if (text == null) return null;
        try {
            return new URI(text);
        } catch (URISyntaxException e) {
            return null;
        }
    }
}
