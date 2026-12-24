package com.alenotomat.tablet;

import android.webkit.CookieManager;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;

/** WebView'in oturum cereziyle sunucudan dosya cekmek icin tek yer. */
public final class SessionHttp {
    private SessionHttp() { }

    /**
     * Baglantiyi acar (henuz okumaz). Cerez yalniz ayarli sunucuya gonderilir.
     * Yonlendirme takip edilmez: cerez baska adrese sizmasin.
     */
    public static HttpURLConnection open(AppConfig config, String url) throws IOException {
        if (!ServerUrls.sameOrigin(config.baseUrl(), url)) {
            throw new IOException("Adres ayarli sunucuya ait degil");
        }
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(60000);
        String cookie = CookieManager.getInstance().getCookie(url);
        if (cookie != null) connection.setRequestProperty("Cookie", cookie);
        return connection;
    }
}
