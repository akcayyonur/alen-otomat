package com.alenotomat.tablet;

public final class SetupPinTest {
    public static void main(String[] args) {
        check(SetupPin.isValid("0000"));
        check(SetupPin.isValid("12345678"));
        check(!SetupPin.isValid("123"));
        check(!SetupPin.isValid("123456789"));
        check(!SetupPin.isValid("12a4"));
        check(!SetupPin.isValid(""));
        check(!SetupPin.isValid(null));

        String record = SetupPin.record("2468");
        check(record.matches("[0-9a-f]{32}:[0-9a-f]{64}")); // tuz:ozet, duz PIN degil
        check(SetupPin.matches("2468", record));
        check(!SetupPin.matches("2469", record));
        check(!SetupPin.matches("", record));
        check(!SetupPin.matches(null, record));
        check(!SetupPin.matches("2468", null));
        check(!SetupPin.matches("2468", "bozuk"));
        check(!SetupPin.matches("2468", ":abcd"));
        check(!SetupPin.matches("2468", "abc:defg"));
        check(!record.equals(SetupPin.record("2468"))); // tuz her seferinde farkli

        check(SetupPin.lockRemaining(4, 1000, 1000) == 0);
        check(SetupPin.lockRemaining(5, 1000, 1000) == SetupPin.LOCK_MS);
        check(SetupPin.lockRemaining(5, 1000, 11000) == SetupPin.LOCK_MS - 10000);
        check(SetupPin.lockRemaining(7, 1000, 1000 + SetupPin.LOCK_MS) == 0);
        check(SetupPin.lockRemaining(9, 100000, 1000) == 0); // saat geri alinmis
        System.out.println("SetupPinTest gecti");
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
