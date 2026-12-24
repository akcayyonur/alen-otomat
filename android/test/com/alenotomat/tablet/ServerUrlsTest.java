package com.alenotomat.tablet;

public final class ServerUrlsTest {
    public static void main(String[] args) {
        check("http://192.168.1.50:3000".equals(ServerUrls.normalize(" 192.168.1.50:3000/ ")));
        check("https://sunucu".equals(ServerUrls.normalize("https://SUNUCU/yol?x=1")));
        check(ServerUrls.normalize("ftp://a") == null);
        check(ServerUrls.normalize("") == null);
        check(ServerUrls.normalize("http://kim@a") == null);
        check(ServerUrls.sameOrigin("http://a:3000", "http://a:3000/api/x"));
        check(!ServerUrls.sameOrigin("http://a:3000", "http://a:3001/"));
        check(!ServerUrls.sameOrigin("http://a:3000", "http://a:3000@kotu.example/"));
        check(!ServerUrls.sameOrigin("http://a", "javascript:alert(1)"));
        check("http://a:3000/api/x".equals(ServerUrls.resolve("http://a:3000", "/api/x")));
        System.out.println("ServerUrlsTest gecti");
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
