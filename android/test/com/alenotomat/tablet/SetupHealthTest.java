package com.alenotomat.tablet;

import com.alenotomat.tablet.SetupHealth.Result;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;

/** Gercek HTTP ile, yalniz bu bilgisayardaki gecici bir sunucuya karsi. */
public final class SetupHealthTest {
    public static void main(String[] args) throws IOException {
        check(SetupHealth.isHealthy(200, "{\"ok\":true}"));
        check(SetupHealth.isHealthy(200, " {\"ok\": true, \"messages\": 3}"));
        check(!SetupHealth.isHealthy(200, "{\"ok\":false}"));
        check(!SetupHealth.isHealthy(200, "<html>\"ok\":true</html>"));
        check(!SetupHealth.isHealthy(401, "{\"ok\":true}"));
        check(!SetupHealth.isHealthy(200, null));

        check(serve(200, "{\"ok\":true}", null) == Result.OK);
        check(serve(200, "<html>yonlendirici</html>", null) == Result.WRONG_SERVER);
        check(serve(404, "yok", null) == Result.WRONG_SERVER);
        // Yonlendirme izlenmez: hedef saglikli cevap verse de kabul edilmez.
        check(serve(302, "", "/saglikli") == Result.WRONG_SERVER);

        int closedPort;
        try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            closedPort = socket.getLocalPort();
        }
        check(SetupHealth.check("http://127.0.0.1:" + closedPort, 3000) == Result.UNREACHABLE);
        check(SetupHealth.check("http://yok.invalid:3000", 3000) == Result.UNKNOWN_HOST);
        check(SetupHealth.check("http://127.0.0.1:99999", 1000) == Result.UNREACHABLE);

        // Baglantiyi kabul edip hic cevap vermeyen sunucu.
        try (ServerSocket silent = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            check(SetupHealth.check("http://127.0.0.1:" + silent.getLocalPort(), 500) == Result.TIMEOUT);
        }
        System.out.println("SetupHealthTest gecti");
    }

    private static Result serve(int status, String body, String location) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/saglikli", exchange -> {
            byte[] bytes = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, bytes.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(bytes);
            }
        });
        server.createContext("/api/health", exchange -> {
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            if (location != null) exchange.getResponseHeaders().set("Location", location);
            exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(bytes);
            }
        });
        server.start();
        try {
            return SetupHealth.check("http://127.0.0.1:" + server.getAddress().getPort(), 3000);
        } finally {
            server.stop(0);
        }
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
