/**
 * Planlama > Hurda analizi: İKİ sekme (2026-12-16, kullanıcı isteği) — "Analiz" (2026-12-09'dan beri değişmedi)
 * ve "Miktarlar" (yeni). Bu dosyanın en altındaki `renderScrap(host)` yalnız bu iki sekme arasındaki ÜST DÜZEY
 * geçişi yönetir; her sekmenin kendi içeriği kendi `host` alt-bölmesine (`topBody`) bağımsızca monte edilir —
 * "Analiz" sekmesinin kodu (`renderScrapAnalysis`) AŞAĞIDA HİÇ DEĞİŞMEDEN duruyor, yalnız parametre adı (`host`)
 * artık dış `renderScrap`'in verdiği alt-bölmeye işaret ediyor.
 *
 * **Analiz** (2026-12-09, kullanıcı isteği): üretimde Hurda Girişi'ne (karantina) çekilen hurda ile paketlemede
 * fark edilen hurda BİRLEŞTİRİLİR. Hesaplar sunucuda (`backend/planning/scrap.js` `groupScrapByProduct`,
 * `planning.js` `scrapReport`); bu ekran yalnız gösterir ve Excel'e (CSV) aktarır.
 *
 * Kullanıcının kendi örneği: "3000 adet yapılmış, 300 hurda çıkmış, hurda oranı %10, bunun 100 tanesi
 * paketlemede 200 tanesi üretimde fark edilmiş" — ÜRÜN BAZINDA toplanır (aynı ürünün seçili aralıktaki TÜM
 * bitmiş iş emirleri birlikte), yalnız TOPLAM üretilen adedi eşiği (varsayılan 2000) aşan ürünler listelenir.
 *
 * Çevrim karşılaştırma'daki AYNI iki görünümlü desen: "Ürün bazlı" (varsayılan, aranabilir + onay kutusuyla
 * seçilir) ve "İş emri bazlı" (seçili ürün(ler)in TEK TEK hangi iş emrinden ne kadar hurda geldiği — drill-down).
 *
 * **Miktarlar** (2026-12-16, kullanıcı isteği; TARİH ARALIĞI 2026-12-17'de eklendi): her ürün için ÜÇ ayrı
 * başlık — Paketleme (paketleme formunun kendi hurda sütunu) · Üretim ve Müşteri (Hurda Girişi/karantina
 * kayıtlarının "uygunsuzluk tespit yeri" serbest metin alanına göre ikiye ayrılmış parti miktarı + hurda miktarı
 * çifti). Hesap sunucuda (`backend/planning/scrap.js` `groupScrapQuantities`, `planning.js`
 * `scrapQuantitiesReport`) — iş emrine bağlı olup olmadığına BAKMAZ (Hurda Girişi kayıtlarının çoğu hiç iş
 * emrine bağlanmıyor), ama "Analiz"deki AYNI tarih aralığı seçicisiyle süzülür (paketleme satırının KENDİ
 * vardiya gününe, Hurda Girişi kaydının GİRİŞ tarihine göre); tezgah/eşik filtresi yine YOK. "Analiz"den
 * TAMAMEN BAĞIMSIZ bir hesaptır (farklı sekme, farklı uç, farklı varsayılan aralık seçimi — ikisi aynı anda
 * farklı tarih aralığında olabilir).
 */
import { escapeHtml, matchesSearch } from './format.js';
import { api } from './lib-common.js';
import { cellText, fmtNum, fmtDec, truncCell, RANGE_PRESETS } from './planning-common.js';

const pctCell = (v) => (v == null ? cellText(null) : `${fmtDec(v, 1)}%`);
const dtText = (ms) => (ms ? new Date(ms).toLocaleDateString('tr-TR') : cellText(null));

/** Üst düzey sekme geçişi: "Analiz" (varsayılan, değişmedi) ↔ "Miktarlar" (yeni). Her sekme kendi `topBody`
 * alt-bölmesine BAĞIMSIZ monte edilir; sekme değiştirince (Ürün bazlı/İş emri bazlı alt-sekmelerindeki AYNI
 * desen) içerik yeniden çekilir — DOM'da tutulup yalnız gizlenmez.
 * @param {HTMLElement} host */
export async function renderScrap(host) {
  const st = { topView: 'analiz' };
  host.innerHTML =
    '<div class="seg pl-tabs" role="group" aria-label="Hurda analizi" data-role="top-views">' +
    '<button type="button" data-topview="analiz">Analiz</button><button type="button" data-topview="miktarlar">Miktarlar</button></div>' +
    '<div data-role="top-body"></div>';
  const topTabs = host.querySelector('[data-role="top-views"]');
  const topBody = host.querySelector('[data-role="top-body"]');
  function paintTopTabs() {
    for (const b of topTabs.querySelectorAll('[data-topview]')) {
      const on = b.dataset.topview === st.topView;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  async function mountTop() {
    paintTopTabs();
    if (st.topView === 'miktarlar') await renderScrapQuantities(topBody);
    else await renderScrapAnalysis(topBody);
  }
  // Üst sekme düğmeleri KENDİ kapsayıcısında dinlenir (host/topBody'de DEĞİL) - ic sekmelerin kendi
  // host.onclick=/host.onchange= atamalariyla (asagidaki renderScrapAnalysis/renderScrapQuantities) HİÇ
  // CAKISMAZ: biri property atamasi (her mount'ta YENIDEN YAZILIR), digeri ayri bir elemana bagli addEventListener.
  topTabs.addEventListener('click', async (ev) => {
    const tv = ev.target.closest('[data-topview]')?.dataset.topview;
    if (!tv || tv === st.topView) return;
    st.topView = tv;
    await mountTop();
  });
  await mountTop();
}

/** "Analiz" sekmesi — 2026-12-09'dan beri değişmedi (kullanıcı isteği: "hurda analizi ekranı var ya oradaki ekran
 * silinmesin"); `host` artık `renderScrap`'in verdiği `topBody` alt-bölmesi.
 * @param {HTMLElement} host */
async function renderScrapAnalysis(host) {
  const now = new Date();
  const st = {
    view: 'urun', preset: 'ay', from: RANGE_PRESETS[1].range(now)[0], to: RANGE_PRESETS[1].range(now)[1],
    machine: '', minProduced: 2000, search: '', selected: new Set(), products: null, orders: null, machines: [], seq: 0,
  };
  host.innerHTML =
    '<p class="hint">Üretimde Hurda Girişi\'ne (karantina) çekilen hurda ile paketlemede fark edilen hurda BİRLEŞTİRİLİR; ' +
    'toplam ÜRETİLEN adedi (hurda adedi değil) eşiği aşan ürünler listelenir. Hurda oranı = toplam hurda ÷ üretilen adet.</p>' +
    '<div class="seg pl-tabs" role="group" aria-label="Hurda analizi görünümleri" data-role="views">' +
    '<button type="button" data-view="urun">Ürün bazlı</button><button type="button" data-view="is-emri">İş emri bazlı</button></div>' +
    '<div data-role="controls"></div><div data-role="sel"></div><div data-role="body"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);
  try { st.machines = (await api('/api/planning/summary')).machines; } catch { /* tezgah süzgeci olmadan da çalışır */ }

  const qs = (withSelection) => new URLSearchParams({
    from: st.from, to: st.to, minProduced: String(st.minProduced),
    ...(st.machine ? { machine: st.machine } : {}), ...(withSelection && st.selected.size ? { stockCodes: [...st.selected].join(',') } : {}),
  }).toString();
  // CSV HER ZAMAN seciliyse yalniz secili urunleri indirir (2026-12-11, kullanici bulgusu: onay kutulari CSV'yi
  // hic etkilemiyordu - eskiden yalniz "is-emri" gorunumunde stockCodes gonderiliyordu). Hicbir sey secili
  // degilse qs() stockCodes'i zaten atlar, CSV esigi asan TUM urunleri (eskisi gibi) indirir.
  const csvHref = (view) => `/api/planning/scrap-report.csv?${qs(true)}&view=${view}`;
  const csvLabel = (view) => {
    const n = st.selected.size;
    if (view === 'is-emri') return n ? `iş emri bazlı (seçili ${n} ürün)` : 'iş emri bazlı (ürün seçilmedi)';
    return n ? `ürün bazlı (seçili ${n} ürün)` : 'ürün bazlı (tüm ürünler)';
  };

  function controls() {
    for (const b of host.querySelectorAll('[data-view]')) {
      const on = b.dataset.view === st.view;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    $('controls').innerHTML =
      '<div class="pl-bar">' +
      '<div class="seg" role="group" aria-label="Tarih aralığı">' + RANGE_PRESETS.map((p) => `<button type="button" data-preset="${p.key}" class="${st.preset === p.key ? 'is-on' : ''}">${p.label}</button>`).join('') + '</div>' +
      `<label class="fld-inline">Başlangıç <input type="date" data-role="from" value="${escapeHtml(st.from)}"></label>` +
      `<label class="fld-inline">Bitiş <input type="date" data-role="to" value="${escapeHtml(st.to)}"></label>` +
      `<label class="fld-inline">Tezgah <select data-role="machine"><option value="">Tümü</option>${st.machines.map((m) => `<option value="${escapeHtml(m.id)}"${st.machine === m.id ? ' selected' : ''}>${escapeHtml(m.id)}</option>`).join('')}</select></label>` +
      `<label class="fld-inline">Üretilen adet &gt; <input type="number" min="0" step="1" data-role="min-produced" value="${escapeHtml(String(st.minProduced))}" style="width:7ch"></label>` +
      `<a class="icon-btn" href="${csvHref(st.view)}" download>CSV · ${csvLabel(st.view)}</a>` +
      '</div>';
  }

  /** Seçili ürün çipleri: her iki görünümde de görünür. */
  function selectionBar() {
    if (st.selected.size === 0) { $('sel').innerHTML = ''; return; }
    const names = new Map((st.products ?? []).map((p) => [p.stockCode, p.productName]));
    $('sel').innerHTML = '<div class="pl-bar"><span class="hint">Seçili (' + st.selected.size + '):</span>' +
      [...st.selected].map((code) => `<span class="chip chip-none">${escapeHtml(code)}${names.get(code) ? ` <small>${escapeHtml(names.get(code))}</small>` : ''} <button type="button" class="chip-x" data-act="unselect" data-code="${escapeHtml(code)}" aria-label="${escapeHtml(code)} seçimini kaldır">×</button></span>`).join('') +
      '<button type="button" class="icon-btn icon-btn-sm" data-act="unselect-all">Seçimi temizle</button></div>';
  }

  /* ----------------------------------------------------------- ürün bazlı */
  function urun() {
    const rows = st.products ?? [];
    if (rows.length === 0) return `<p class="empty">Bu aralıkta üretilen adedi ${fmtNum(st.minProduced)}'den fazla ürün yok.</p>`;
    return (
      (rows.length > 1 ? `<div class="pl-bar"><input type="search" class="pl-search" data-role="search" value="${escapeHtml(st.search)}" placeholder="Stok kodu ya da ürün adı ara…" aria-label="Ürün bazında tabloda ara" autocomplete="off"></div>` : '') +
      '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th></th><th>Ürün</th><th class="num">İş emri</th><th class="num">Üretilen</th>' +
      '<th class="num">Paketleme hurda</th><th class="num">Üretim hurda</th><th class="num">Toplam hurda</th><th class="num">Hurda oranı</th></tr></thead><tbody>' +
      rows.map((p) => {
        const key = `${p.stockCode} ${p.productName ?? ''}`;
        return `<tr data-fkey="${escapeHtml(key)}"${st.search && !matchesSearch(key, st.search) ? ' hidden' : ''}>` +
          `<td><input type="checkbox" data-role="pick" data-code="${escapeHtml(p.stockCode)}" aria-label="${escapeHtml(p.stockCode)} seç"${st.selected.has(p.stockCode) ? ' checked' : ''}></td>` +
          `<td class="prod-cell"><span class="mono"><b>${escapeHtml(p.stockCode)}</b></span> <span class="prod-name"${truncCell(p.productName)}>${cellText(p.productName)}</span></td>` +
          `<td class="num">${fmtNum(p.orders)}</td><td class="num">${fmtNum(p.produced)}</td>` +
          `<td class="num">${fmtNum(p.packingScrap)}</td><td class="num">${fmtNum(p.quarantineScrap)}</td>` +
          `<td class="num">${fmtNum(p.totalScrap)}</td><td class="num">${pctCell(p.scrapRate)}</td></tr>`;
      }).join('') + '</tbody></table></div>'
    );
  }

  /* ------------------------------------------------------------ iş emri bazlı */
  function isEmri() {
    if (st.selected.size === 0) return '<p class="empty">Önce "Ürün bazlı" görünümünde, aşağıdaki tablodan bir ya da daha fazla ürün seçin (onay kutusu) — burada o ürünlerin TEK TEK iş emirleri görünür.</p>';
    const rows = st.orders ?? [];
    if (rows.length === 0) return '<p class="empty">Seçili ürün(ler) için bu aralıkta bitmiş iş emri yok.</p>';
    return (
      '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th>İş emri</th><th>Ürün</th><th>Tezgah</th><th>Bitiş</th><th class="num">Üretilen</th>' +
      '<th class="num">Paketleme hurda</th><th class="num">Üretim hurda</th><th class="num">Toplam hurda</th><th class="num">Hurda oranı</th></tr></thead><tbody>' +
      rows.map((x) => `<tr><td class="mono">${escapeHtml(x.no)}</td><td class="prod-cell"><span class="mono">${escapeHtml(x.stockCode)}</span> <span class="prod-name"${truncCell(x.productName)}>${cellText(x.productName)}</span></td>` +
        `<td>${cellText(x.machineId)}</td><td>${dtText(x.finishedAt)}</td><td class="num">${fmtNum(x.produced)}</td>` +
        `<td class="num">${fmtNum(x.packingScrap)}</td><td class="num">${fmtNum(x.quarantineScrap)}</td><td class="num">${fmtNum(x.totalScrap)}</td><td class="num">${pctCell(x.scrapRate)}</td></tr>`).join('') + '</tbody></table></div>'
    );
  }

  /* --------------------------------------------------------------- yükleme */
  async function load() {
    const my = ++st.seq;
    controls();
    selectionBar();
    $('body').innerHTML = '<p class="empty">Yükleniyor…</p>';
    try {
      if (st.view === 'is-emri') {
        if (st.selected.size === 0) { st.orders = []; $('body').innerHTML = isEmri(); return; }
        const d = await api(`/api/planning/scrap-report?${qs(true)}`);
        if (my !== st.seq) return;
        st.orders = d.orders;
        $('body').innerHTML = isEmri();
      } else {
        const d = await api(`/api/planning/scrap-report?${qs(false)}`);
        if (my !== st.seq) return;
        st.products = d.products;
        $('body').innerHTML = urun();
      }
    } catch (err) {
      if (my === st.seq) $('body').innerHTML = `<p class="notice notice-sim">Rapor alınamadı: ${escapeHtml(err.message)}</p>`;
    }
  }

  host.onclick = async (ev) => {
    const view = ev.target.closest('[data-view]')?.dataset.view;
    if (view) { st.view = view; await load(); return; }
    const preset = ev.target.closest('[data-preset]')?.dataset.preset;
    if (preset) {
      const p = RANGE_PRESETS.find((x) => x.key === preset);
      [st.from, st.to] = p.range(new Date());
      st.preset = preset;
      await load();
      return;
    }
    // "urun" gorunumunde yeniden cekmeye gerek yok (st.products degismedi) ama tabloyu YENIDEN CIZMEK gerekir:
    // aksi halde onay kutusu, chipten kaldirildiktan sonra da (st.selected guncellenmis olsa bile) ISARETLI
    // gorunmeye devam eder - DOM yalniz urun()'un kendi render'inde st.selected.has() ile kuruluyor. controls()
    // da yeniden cizilir: CSV baglantisi/etiketi secime gore degisti (bkz. csvHref/csvLabel).
    const uns = ev.target.closest('[data-act="unselect"]');
    if (uns) { st.selected.delete(uns.dataset.code); selectionBar(); controls(); if (st.view === 'is-emri') await load(); else $('body').innerHTML = urun(); return; }
    if (ev.target.closest('[data-act="unselect-all"]')) { st.selected.clear(); selectionBar(); controls(); if (st.view === 'is-emri') await load(); else $('body').innerHTML = urun(); }
  };
  host.onchange = async (ev) => {
    const role = ev.target.dataset?.role;
    if (role === 'from' || role === 'to') {
      if (role === 'from') st.from = ev.target.value; else st.to = ev.target.value;
      st.preset = '';
      if (st.from && st.to) await load();
    } else if (role === 'machine') { st.machine = ev.target.value; await load(); }
    else if (role === 'min-produced') {
      const n = Number(ev.target.value);
      st.minProduced = Number.isFinite(n) && n >= 0 ? n : 2000;
      await load();
    } else if (role === 'pick') {
      if (ev.target.checked) st.selected.add(ev.target.dataset.code); else st.selected.delete(ev.target.dataset.code);
      selectionBar();
      controls(); // CSV baglantisi/etiketi (secili N urun) hemen guncellensin
    }
  };
  // Urun bazli tablosunu zaten yuklu satirlar uzerinde suzer (sunucuya gitmez, yeniden cizim gerekmez; secimler bozulmaz).
  host.oninput = (ev) => {
    if (ev.target.dataset?.role !== 'search') return;
    st.search = ev.target.value;
    for (const tr of host.querySelectorAll('[data-fkey]')) tr.hidden = !matchesSearch(tr.dataset.fkey, st.search);
  };

  await load();
}

/**
 * "Miktarlar" sekmesi (2026-12-16, kullanıcı isteği; tarih aralığı 2026-12-17'de eklendi): ürün başına
 * Paketleme/Üretim/Müşteri AYRI sütunlarda, "Analiz"deki AYNI tarih aralığı seçicisiyle ("Analiz"den BAĞIMSIZ,
 * kendi `st`'si) süzülür. Tezgah/eşik filtresi, iş emri seçimi YOK — yalnız tarih. `host` `renderScrap`'in
 * verdiği `topBody` alt-bölmesi.
 * @param {HTMLElement} host
 */
async function renderScrapQuantities(host) {
  const now = new Date();
  const st = { preset: 'ay', from: RANGE_PRESETS[1].range(now)[0], to: RANGE_PRESETS[1].range(now)[1], search: '', products: null };
  host.innerHTML =
    '<p class="hint">Hurda Girişi\'ndeki (karantina) kayıtlar "uygunsuzluk tespit yeri" alanına göre Üretim/Müşteri\'ye ayrılır; ' +
    'paketlemede fark edilen hurda ayrı bir sütunda kalır — üçü AYRI gösterilir, toplanmaz (yalnız "Toplam hurda" sütunu üçünü toplar). ' +
    'İş emrine bağlı olsun olmasın HER kayıt sayılır; seçili tarih aralığındaki kayıtlar gösterilir (paketleme vardiya gününe, Hurda Girişi GİRİŞ tarihine göre).</p>' +
    '<div data-role="controls"></div><div data-role="body"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);

  const qs = () => new URLSearchParams({ from: st.from, to: st.to }).toString();

  function controls() {
    $('controls').innerHTML =
      '<div class="pl-bar">' +
      '<div class="seg" role="group" aria-label="Tarih aralığı">' + RANGE_PRESETS.map((p) => `<button type="button" data-preset="${p.key}" class="${st.preset === p.key ? 'is-on' : ''}">${p.label}</button>`).join('') + '</div>' +
      `<label class="fld-inline">Başlangıç <input type="date" data-role="from" value="${escapeHtml(st.from)}"></label>` +
      `<label class="fld-inline">Bitiş <input type="date" data-role="to" value="${escapeHtml(st.to)}"></label>` +
      `<a class="icon-btn" href="/api/planning/scrap-quantities.csv?${qs()}" download>CSV indir</a>` +
      '</div>';
  }

  function body() {
    const rows = st.products ?? [];
    if (rows.length === 0) return '<p class="empty">Henüz hiçbir üründe hurda yok.</p>';
    return (
      (rows.length > 1 ? `<div class="pl-bar"><input type="search" class="pl-search" data-role="search" value="${escapeHtml(st.search)}" placeholder="Stok kodu ya da ürün adı ara…" aria-label="Tabloda ara" autocomplete="off"></div>` : '') +
      '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead>' +
      '<tr><th rowspan="2">Ürün</th><th class="num" rowspan="2">Paketleme hurda</th><th class="ctr" colspan="2">Üretim</th><th class="ctr" colspan="2">Müşteri</th><th class="num" rowspan="2">Toplam hurda</th></tr>' +
      '<tr><th class="num">Parti miktarı</th><th class="num">Hurda miktarı</th><th class="num">Parti miktarı</th><th class="num">Hurda miktarı</th></tr>' +
      '</thead><tbody>' +
      rows.map((p) => {
        const key = `${p.stockCode ?? ''} ${p.productName ?? ''}`;
        // Karantina kaydının "ürün tanımı" bazen operatör tarafından stok koduyla birebir aynı yazılır
        // (bkz. CLAUDE.md §6 "Hurda Girişi"); o zaman adı ikinci kez göstermek yalnız gürültü olur.
        const nameDiffers = p.productName && p.productName !== p.stockCode;
        return `<tr data-fkey="${escapeHtml(key)}"${st.search && !matchesSearch(key, st.search) ? ' hidden' : ''}>` +
          `<td class="prod-cell"><span class="mono"><b>${cellText(p.stockCode)}</b></span>${nameDiffers ? ` <span class="prod-name"${truncCell(p.productName)}>${cellText(p.productName)}</span>` : ''}</td>` +
          `<td class="num">${fmtNum(p.paketlemeScrap)}</td>` +
          `<td class="num">${fmtNum(p.uretimBatchQty)}</td><td class="num">${fmtNum(p.uretimScrapQty)}</td>` +
          `<td class="num">${fmtNum(p.musteriBatchQty)}</td><td class="num">${fmtNum(p.musteriScrapQty)}</td>` +
          `<td class="num"><b>${fmtNum(p.totalScrap)}</b></td></tr>`;
      }).join('') + '</tbody></table></div>'
    );
  }

  async function load() {
    controls();
    $('body').innerHTML = '<p class="empty">Yükleniyor…</p>';
    try {
      const d = await api(`/api/planning/scrap-quantities?${qs()}`);
      st.products = d.products;
      $('body').innerHTML = body();
    } catch (err) {
      $('body').innerHTML = `<p class="notice notice-sim">Rapor alınamadı: ${escapeHtml(err.message)}</p>`;
    }
  }

  host.onclick = async (ev) => {
    const preset = ev.target.closest('[data-preset]')?.dataset.preset;
    if (!preset) return;
    const p = RANGE_PRESETS.find((x) => x.key === preset);
    [st.from, st.to] = p.range(new Date());
    st.preset = preset;
    await load();
  };
  host.onchange = async (ev) => {
    const role = ev.target.dataset?.role;
    if (role !== 'from' && role !== 'to') return;
    if (role === 'from') st.from = ev.target.value; else st.to = ev.target.value;
    st.preset = '';
    if (st.from && st.to) await load();
  };
  // Zaten yuklu satirlar uzerinde suzer (sunucuya gitmez; "Urun bazli" aramasiyla AYNI desen).
  host.oninput = (ev) => {
    if (ev.target.dataset?.role !== 'search') return;
    st.search = ev.target.value;
    for (const tr of host.querySelectorAll('[data-fkey]')) tr.hidden = !matchesSearch(tr.dataset.fkey, st.search);
  };

  await load();
}
