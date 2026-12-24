package com.alenotomat.tablet;

/**
 * Sayfaya eklenen JavaScript. Android'e bagimli degildir.
 *
 * WebView'de window.print() hicbir sey yapmaz; burada degistirilip AlenApp.print(sayfaAdi, baslik)
 * cagirilir. Site "afterprint" olayini yalniz yazdirma penceresi kapaninca almali: motorun kendi
 * gonderebilecegi (isTrusted) olaylar yutulur, uygulama __alenPrintDone() ile kendisi gonderir.
 * Aksi halde kagit degistirilip sayfa yeniden hazirlanirken baski gorunumu erken kapanabilir.
 * DIKKAT: window uzerindeki dinleyiciler KAYIT SIRASIYLA calisir (yakalama bayragi one gecirmez);
 * yutma, betik sitenin dinleyicisinden (printModal, tiklaninca) once eklendigi icin islir.
 *
 * Birden cok kez calistirilabilir (ikincisi bir sey yapmaz).
 */
final class PrintScript {
    private PrintScript() { }

    static final String DONE = "window.__alenPrintDone && window.__alenPrintDone();";

    static final String SOURCE = String.join("\n",
            "(function () {",
            "  if (window.__alenPrintDone || !window.AlenApp) return;",
            "  window.addEventListener('afterprint', function (e) {",
            "    if (e.isTrusted) e.stopImmediatePropagation();",
            "  }, true);",
            "  window.__alenPrintDone = function () {",
            "    window.dispatchEvent(new Event('afterprint'));",
            "  };",
            "  window.print = function () {",
            "    var open = document.querySelectorAll('dialog.pl-form-dlg[open]');",
            "    var top = open.length ? open[open.length - 1] : null;",
            "    var page = '';",
            "    var title = document.title;",
            "    if (top) {",
            "      if (top.querySelector('.pl-card')) page = 'kart';",
            "      else if (top.querySelector('.pl-pk')) page = 'paket';",
            "      else if (top.querySelector('.pl-ms')) page = 'olcu';",
            "      var h = top.querySelector('h3');",
            "      if (h) title = h.textContent;",
            "    }",
            "    window.AlenApp.print(page, String(title));",
            "  };",
            "})();");
}
