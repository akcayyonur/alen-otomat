package com.alenotomat.tablet;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * Ayar ekrani PIN'i: tuzlu ozet olarak saklanir ("tuz:ozet", onaltilik), koda ya da duz metne yazilmaz.
 * Amac ustanin yanlislikla ayar degistirmesini onlemek; tablete fiziksel erisimi olan biri uygulama
 * verisini silebilir. Android'e bagimli degildir.
 */
public final class SetupPin {
    public static final int FREE_ATTEMPTS = 5;
    public static final long LOCK_MS = 30_000;

    private static final int ITERATIONS = 20_000;
    private static final int SALT_BYTES = 16;

    private SetupPin() { }

    /** 4-8 rakam. */
    public static boolean isValid(String pin) {
        return pin != null && pin.matches("[0-9]{4,8}");
    }

    public static String record(String pin) {
        byte[] salt = new byte[SALT_BYTES];
        new SecureRandom().nextBytes(salt);
        return toHex(salt) + ":" + toHex(hash(pin, salt));
    }

    public static boolean matches(String pin, String record) {
        if (pin == null || pin.isEmpty() || record == null) return false;
        int split = record.indexOf(':');
        if (split <= 0) return false;
        byte[] salt = fromHex(record.substring(0, split));
        byte[] expected = fromHex(record.substring(split + 1));
        if (salt == null || expected == null) return false;
        return MessageDigest.isEqual(expected, hash(pin, salt));
    }

    /** Art arda yanlis denemeden sonra kalan bekleme suresi (ms); 0 = denenebilir. */
    public static long lockRemaining(int failures, long lastFailureMs, long nowMs) {
        if (failures < FREE_ATTEMPTS) return 0;
        long elapsed = nowMs - lastFailureMs;
        // Saat geri alinmissa sonsuza dek kilitli kalmasin.
        if (elapsed < 0) return 0;
        return Math.max(0, LOCK_MS - elapsed);
    }

    private static byte[] hash(String pin, byte[] salt) {
        try {
            PBEKeySpec spec = new PBEKeySpec(pin.toCharArray(), salt, ITERATIONS, 256);
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("PIN ozeti hesaplanamadi", e);
        }
    }

    private static String toHex(byte[] bytes) {
        StringBuilder text = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) text.append(String.format("%02x", b & 0xff));
        return text.toString();
    }

    private static byte[] fromHex(String text) {
        if (text.isEmpty() || text.length() % 2 != 0 || !text.matches("[0-9a-f]+")) return null;
        byte[] bytes = new byte[text.length() / 2];
        for (int i = 0; i < bytes.length; i++) {
            bytes[i] = (byte) Integer.parseInt(text.substring(i * 2, i * 2 + 2), 16);
        }
        return bytes;
    }
}
