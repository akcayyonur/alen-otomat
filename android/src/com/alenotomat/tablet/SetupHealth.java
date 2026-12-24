package com.alenotomat.tablet;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.util.regex.Pattern;

/**
 * "Baglantiyi dene": /api/health cevabi {"ok":true} mu? Henuz kaydedilmemis adres de denenebildigi
 * icin SessionHttp kullanilmaz; cerez GONDERILMEZ, yonlendirme izlenmez.
 * Engelleyen cagridir (arka plan is parcaciginda). Android'e bagimli degildir.
 */
public final class SetupHealth {
    public enum Result { OK, WRONG_SERVER, TIMEOUT, UNKNOWN_HOST, UNREACHABLE }

    private static final Pattern OK_FIELD = Pattern.compile("\"ok\"\\s*:\\s*true");
    private static final int MAX_BODY = 4096;

    private SetupHealth() { }

    public static boolean isHealthy(int status, String body) {
        return status == 200 && body != null && body.trim().startsWith("{") && OK_FIELD.matcher(body).find();
    }

    /** baseUrl: ServerUrls.normalize ciktisi. */
    public static Result check(String baseUrl, int timeoutMs) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(baseUrl + "/api/health").openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(timeoutMs);
            connection.setReadTimeout(timeoutMs);
            int status = connection.getResponseCode();
            if (status != 200) return Result.WRONG_SERVER;
            try (InputStream in = connection.getInputStream()) {
                return isHealthy(status, read(in)) ? Result.OK : Result.WRONG_SERVER;
            }
        } catch (SocketTimeoutException e) {
            return Result.TIMEOUT;
        } catch (UnknownHostException e) {
            return Result.UNKNOWN_HOST;
        } catch (IOException | RuntimeException e) {
            // RuntimeException: gecersiz port gibi adres hatalari da "ulasilamadi" sayilir.
            return Result.UNREACHABLE;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[512];
        int count;
        while (out.size() < MAX_BODY && (count = in.read(buffer)) > 0) out.write(buffer, 0, count);
        return out.toString("UTF-8");
    }
}
