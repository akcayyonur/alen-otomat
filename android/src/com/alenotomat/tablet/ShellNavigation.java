package com.alenotomat.tablet;

import java.net.URI;
import java.net.URISyntaxException;

/** Hangi adreslerin acilabilecegi. Android'e bagimli degildir (test.ps1 ile sinanir). */
public final class ShellNavigation {
    private ShellNavigation() { }

    /** Yalniz ayarli sunucu (ve onun urettigi blob:) ile bos sayfa. */
    public static boolean allows(String base, String url) {
        if (url == null) return false;
        if (url.equals("about:blank")) return true;
        String target = url.startsWith("blob:") ? url.substring("blob:".length()) : url;
        return ServerUrls.sameOrigin(base, target);
    }

    /** Sitenin kendi belgesi mi ("/" ya da "/index.html"; # ve ? onemsiz)? */
    public static boolean isAppDocument(String base, String url) {
        if (url == null || !ServerUrls.sameOrigin(base, url)) return false;
        try {
            String path = new URI(url).getPath();
            return path == null || path.isEmpty() || path.equals("/") || path.equals("/index.html");
        } catch (URISyntaxException e) {
            return false;
        }
    }
}
