package com.alenotomat.tablet;

/** Betigin davranisi tarayicida sinanir; burada Java tarafiyla sozlesmesi denetlenir. */
public final class PrintScriptTest {
    public static void main(String[] args) {
        String script = PrintScript.SOURCE;
        check(script.contains("window.AlenApp.print("));
        check(script.contains("isTrusted"));
        check(script.contains("__alenPrintDone"));
        check(PrintScript.DONE.contains("__alenPrintDone"));
        // Betikteki her sayfa adi Java'da bir kagida karsilik gelmeli.
        for (String name : new String[] {"kart", "paket", "olcu"}) {
            check(script.contains("'" + name + "'"));
            check(PaperKind.fromPageName(name) != PaperKind.STANDARD);
        }
        check(count(script, '{') == count(script, '}'));
        check(count(script, '(') == count(script, ')'));
        System.out.println("PrintScriptTest gecti");
    }

    private static int count(String text, char c) {
        int n = 0;
        for (int i = 0; i < text.length(); i++) if (text.charAt(i) == c) n++;
        return n;
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("beklenen kosul saglanmadi");
    }
}
