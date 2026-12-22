/**
 * Planlama > Çevrim karşılaştırma (Analiz, 2026-12-11, kullanıcı isteği): Mikro'dan gelen "planlanan saniye"
 * (ürün kartı) ile tezgahın kendi çevrim sayacından ÖLÇÜLEN "gerçekleşen saniye"yi (ölçülen çevrim; duruş/ara
 * dahil DEĞİL, Verimlilik'in `measuredCycleSec`'iyle AYNI kaynak) yan yana koyar. Hesaplar sunucuda
 * (backend/planning/efficiency.js `productDayRows`/`productRows`, `planning.js` `cycleCompareReport`); bu
 * ekran yalnız gösterir ve Excel'e (CSV) aktarır.
 *
 * İki ayrı görünüm anahtarı (kullanıcı kararı): "Ürün bazlı" (seçili tarih aralığındaki TÜM ürünler, bir
 * satırda özet) ve "Gün bazlı" (seçili ürün(ler) için gün gün kırılım). Ürün seçimi AYRI bir arama kutusu/
 * çoklu-seçici İCAT EDİLMEDİ: "Ürün bazlı" tablosunun kendisi zaten aranabilir (Verimlilik'in Ürün sekmesindeki
 * `matchesSearch` deseni) ve her satırın onay kutusu (Hammadde ekranının "Seçilenleri işaretle" deseni) "Gün
 * bazlı"ya aktarılacak ürünleri seçer — hem "bir ürün aratıp seç" hem "15 ürün seç" aynı tabloda çalışır.
 */
import { escapeHtml, matchesSearch } from './format.js';
import { api } from './lib-common.js';
import { cellText, fmtNum, fmtDec, truncCell, RANGE_PRESETS } from './planning-common.js';

const sec = (v) => (v == null ? cellText(null) : fmtDec(v, 1));
/** Fark = ölçülen - planlanan: pozitif = gerçekte planlanandan UZUN surdu, negatif = KISA surdu. Isaret metnin kendisinde, renk/ikon GEREKMEZ. */
const diffSec = (planned, measured) => (planned == null || measured == null ? null : Math.round((measured - planned) * 100) / 100);
const diffPct = (planned, measured) => (planned > 0 && measured != null ? Math.round(((measured - planned) / planned) * 1000) / 10 : null);
const diffCell = (planned, measured) => {
  const d = diffSec(planned, measured);
  const p = diffPct(planned, measured);
  if (d == null) return cellText(null);
  const cls = d > 0 ? 'is-over' : d < 0 ? 'is-under' : '';
  return `<span class="cc-diff ${cls}">${d > 0 ? '+' : ''}${fmtDec(d, 1)} sn${p != null ? ` (${p > 0 ? '+' : ''}${fmtDec(p, 1)}%)` : ''}</span>`;
};

/** @param {HTMLElement} host */
export async function renderCycleCompare(host) {
  const now = new Date();
  const st = { view: 'urun', preset: 'ay', from: RANGE_PRESETS[1].range(now)[0], to: RANGE_PRESETS[1].range(now)[1], machine: '', search: '', selected: new Set(), products: null, days: null, machines: [], seq: 0 };
  host.innerHTML =
    '<p class="hint">"Gerçekleşen" = tezgahın kendi çevrim sayacından ölçülen çevrim süresi (duruş/bekleme dahil değil); "planlanan" Mikro\'dan gelen ürün kartı süresidir.</p>' +
    '<div class="seg pl-tabs" role="group" aria-label="Çevrim karşılaştırma görünümleri" data-role="views">' +
    '<button type="button" data-view="urun">Ürün bazlı</button><button type="button" data-view="gun">Gün bazlı</button></div>' +
    '<div data-role="controls"></div><div data-role="sel"></div><div data-role="body"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);
  try { st.machines = (await api('/api/planning/summary')).machines; } catch { /* tezgah süzgeci olmadan da çalışır */ }

  const qs = (withSelection) => new URLSearchParams({
    from: st.from, to: st.to, ...(st.machine ? { machine: st.machine } : {}), ...(withSelection && st.selected.size ? { stockCodes: [...st.selected].join(',') } : {}),
  }).toString();
  // CSV HER ZAMAN seciliyse yalniz secili urunleri indirir (2026-12-11, kullanici bulgusu: onay kutulari CSV'yi
  // hic etkilemiyordu - eskiden yalniz "gun" gorunumunde stockCodes gonderiliyordu). Hicbir sey secili degilse
  // qs() stockCodes'i zaten atlar, CSV tum urunleri (eskisi gibi) indirir.
  const csvHref = (view) => `/api/planning/cycle-compare.csv?${qs(true)}&view=${view}`;
  const csvLabel = (view) => {
    const n = st.selected.size;
    if (view === 'gun') return n ? `gün bazlı (seçili ${n} ürün)` : 'gün bazlı (ürün seçilmedi)';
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
      `<a class="icon-btn" href="${csvHref(st.view)}" download>CSV · ${csvLabel(st.view)}</a>` +
      '</div>';
  }

  /** Seçili ürün çipleri: her iki görünümde de görünür — "Gün bazlı"ya geçmeden de hangi ürünlerin seçili olduğu görülsün. */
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
    if (rows.length === 0) return '<p class="empty">Bu aralıkta üretim yok.</p>';
    return (
      (rows.length > 1 ? `<div class="pl-bar"><input type="search" class="pl-search" data-role="search" value="${escapeHtml(st.search)}" placeholder="Stok kodu ya da ürün adı ara…" aria-label="Ürün bazında tabloda ara" autocomplete="off"></div>` : '') +
      '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th></th><th>Ürün</th><th class="num">Adet</th><th class="num">Planlanan (sn)</th><th class="num">Ölçülen (sn)</th><th>Fark</th></tr></thead><tbody>' +
      rows.map((p) => {
        const key = `${p.stockCode} ${p.productName ?? ''}`;
        return `<tr data-fkey="${escapeHtml(key)}"${st.search && !matchesSearch(key, st.search) ? ' hidden' : ''}>` +
          `<td><input type="checkbox" data-role="pick" data-code="${escapeHtml(p.stockCode)}" aria-label="${escapeHtml(p.stockCode)} seç"${st.selected.has(p.stockCode) ? ' checked' : ''}></td>` +
          `<td class="prod-cell"><span class="mono"><b>${escapeHtml(p.stockCode)}</b></span> <span class="prod-name"${truncCell(p.productName)}>${cellText(p.productName)}</span></td>` +
          `<td class="num">${fmtNum(p.qty)}</td><td class="num">${sec(p.plannedSec)}</td><td class="num">${sec(p.measuredCycleSec)}</td><td>${diffCell(p.plannedSec, p.measuredCycleSec)}</td></tr>`;
      }).join('') + '</tbody></table></div>'
    );
  }

  /* ------------------------------------------------------------ gün bazlı */
  function gun() {
    if (st.selected.size === 0) return '<p class="empty">Önce "Ürün bazlı" görünümünde, aşağıdaki tablodan bir ya da daha fazla ürün seçin (onay kutusu) — burada o ürünlerin gün gün kırılımı görünür.</p>';
    const rows = st.days ?? [];
    if (rows.length === 0) return '<p class="empty">Seçili ürün(ler) için bu aralıkta üretim yok.</p>';
    return (
      '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th>Tarih</th><th>Ürün</th><th class="num">Adet</th><th class="num">Planlanan (sn)</th><th class="num">Ölçülen (sn)</th><th>Fark</th></tr></thead><tbody>' +
      rows.map((x) => `<tr><td>${escapeHtml(x.date)}</td><td class="prod-cell"><span class="mono">${escapeHtml(x.stockCode)}</span> <span class="prod-name"${truncCell(x.productName)}>${cellText(x.productName)}</span></td>` +
        `<td class="num">${fmtNum(x.qty)}</td><td class="num">${sec(x.plannedSec)}</td><td class="num">${sec(x.measuredCycleSec)}</td><td>${diffCell(x.plannedSec, x.measuredCycleSec)}</td></tr>`).join('') + '</tbody></table></div>'
    );
  }

  /* --------------------------------------------------------------- yükleme */
  async function load() {
    const my = ++st.seq;
    controls();
    selectionBar();
    $('body').innerHTML = '<p class="empty">Yükleniyor…</p>';
    try {
      if (st.view === 'gun') {
        if (st.selected.size === 0) { st.days = []; $('body').innerHTML = gun(); return; }
        const d = await api(`/api/planning/cycle-compare?${qs(true)}`);
        if (my !== st.seq) return;
        st.days = d.days;
        $('body').innerHTML = gun();
      } else {
        const d = await api(`/api/planning/cycle-compare?${qs(false)}`);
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
    // gorunmeye devam eder - DOM yalniz urun()'un kendi render'inda st.selected.has() ile kuruluyor. controls()
    // da yeniden cizilir: CSV baglantisi/etiketi secime gore degisti (bkz. csvHref/csvLabel).
    const uns = ev.target.closest('[data-act="unselect"]');
    if (uns) { st.selected.delete(uns.dataset.code); selectionBar(); controls(); if (st.view === 'gun') await load(); else $('body').innerHTML = urun(); return; }
    if (ev.target.closest('[data-act="unselect-all"]')) { st.selected.clear(); selectionBar(); controls(); if (st.view === 'gun') await load(); else $('body').innerHTML = urun(); }
  };
  host.onchange = async (ev) => {
    const role = ev.target.dataset?.role;
    if (role === 'from' || role === 'to') {
      if (role === 'from') st.from = ev.target.value; else st.to = ev.target.value;
      st.preset = '';
      if (st.from && st.to) await load();
    } else if (role === 'machine') { st.machine = ev.target.value; await load(); }
    else if (role === 'pick') {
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
