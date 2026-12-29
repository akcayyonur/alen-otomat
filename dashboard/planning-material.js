/**
 * Planlama > Hammadde (yalnız yönetici): hammadde İHTİYACI, gerçekleşen SARFİYAT ve Mikro sarfiyat fişi takibi (D aşaması).
 *
 * Sarfiyat TEORİKTİR: tezgahın işlediği tüm parça (sayaç) × brüt gramaj, kg olarak; çubuk sayısı (BOY) bilgidir. Mikro'ya yazma API'si doğrulanana
 * kadar fiş ELLE girilir: burada kesilecek fiş listelenir, ofis Mikro'ya girer ve "girildi" işaretler (evrak no ile); girilen iş emri tekrar işaretlenemez
 * (çift fiş olmasın). Hesaplar sunucuda (backend/planning/material.js); ekran ve CSV aynı sayıları kullanır.
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import { cellText, fmtNum, fmtDec, dateText, dateTimeText, openModal, chip, woStatusChip, sectionClosed, truncCell, debounce, parseInput, canWrite, put, RANGE_PRESETS as PRESETS } from './planning-common.js';
import { showMikroStatus, runMikroRefresh } from './planning-mikro.js';

const kg = (v) => (v == null ? '<span class="is-null">—</span>' : `${fmtDec(v, 3)}`);

/**
 * Sayım sonrası yakalama'nın "Sayım anı" alanı eskiden her sayfa yüklemesinde (F5) BOŞ başlıyordu
 * (`st.catchUpCutoff: ''`, yalnız bellekte) — kullanıcı her seferinde elle yeniden yazmak zorunda kalıyordu
 * ve BİR DAKİKA bile farklı bir değer yazsa (ör. "12:01" yerine "15:07") `material-catchup.js`'in
 * `(cutoffMs, materialKey)` bazlı takibi TAMAMEN FARKLI, bağımsız bir defter sayıyordu — daha önce "Virman
 * fişi kes…" ile gönderilmiş hammaddeler YENİ cutoff'ta hiç gönderilmemiş gibi görünüyordu (gerçek bir kullanım
 * hatası, kullanıcı fabrika PC'sinde fark edip bildirdi, 2026-12-15). Artık "Sayım anı" `localStorage`'da
 * hatırlanır (`rememberedPerson`/`rememberPerson` ile AYNI desen, `planning-common.js`) — sayfa yenilense de
 * AYNI cutoff kullanılmaya devam eder, "Kalan (kg)"/"✓ gönderildi" izleme kopmaz. Değiştirmek hâlâ mümkün
 * (elle farklı bir tarih/saat yazılırsa o da hatırlanır) — yalnız KASITSIZ drift önleniyor.
 */
const CATCHUP_CUTOFF_KEY = 'cnc-pl-sayim-ani';
function rememberedCutoff() {
  try { return localStorage.getItem(CATCHUP_CUTOFF_KEY) ?? ''; } catch { return ''; }
}
function rememberCutoff(value) {
  try {
    if (value) localStorage.setItem(CATCHUP_CUTOFF_KEY, value);
    else localStorage.removeItem(CATCHUP_CUTOFF_KEY);
  } catch { /* gizli sekme */ }
}

/** Hammadde adının yanında: alternatif / planlıdan farklı uyarısı (ikon + etiket). */
const materialFlag = (r) => (r.isAlt ? ` ${chip('info', 'ℹ', 'alternatif hammadde')}` : r.differs ? ` ${chip('bad', '▲', 'planlıdan farklı')}` : '');

/** Rezervasyon durum rozeti ("ayrıldı/tüketildi/serbest bırakıldı"). @param {object|null} r `w.reservation`, @param {string} status `w.status` */
function reservationTile(r, status) {
  if (!r) {
    if (status !== 'uretimde' && status !== 'bitti') return '';
    // Nedeni burada kesin bilinmez: baslatilirken agirlik/hammadde kodu eksik olabilir, YA DA bu is emri bu ozellik eklenmeden once baslatilmis olabilir (yukseltme sonrasi eski uretimdeki is emirleri).
    return '<div class="pl-kpi"><span class="pl-kpi-l">Hammadde ayırma</span><span class="pl-kpi-v"><span class="is-null">ayrılmadı</span> <small class="hint">ağırlık/hammadde kodu eksikti ya da bu iş emri bu özellikten önce başlatılmıştı</small></span></div>';
  }
  const v = r.status === 'ayrildi'
    ? `${chip('info', '▶', 'ayrıldı')} <b>${kg(r.reservedKg)} kg</b> <small class="hint">üretime ayrıldı</small>`
    : r.status === 'tuketildi'
      ? `${chip('ok', '✓', 'tüketildi')} <b>${kg(r.consumedKg)} kg</b> <small class="hint">${r.consumedSource === 'paketleme' ? 'paketlemeden' : 'sayaçtan'}</small>`
      : `${chip('none', '↺', 'serbest bırakıldı')} <small class="hint">${kg(r.reservedKg)} kg hiç kullanılmadı</small>`;
  return `<div class="pl-kpi"><span class="pl-kpi-l">Hammadde ayırma</span><span class="pl-kpi-v">${v}</span></div>`;
}

/** İş emri ayrıntısındaki "Hammadde" paneli. @param {object} w /api/planning/work-orders/:no yanıtı (consumption ile) */
export function materialPanelHtml(w) {
  const c = w.consumption;
  if (!c || c.qty == null) return '<section class="pl-prog" data-role="material" hidden></section>';
  const fis = c.fis ?? {};
  // Hammadde bolumu bu kurulumda kapaliysa Mikro fisi isaretlenemez: "bekliyor" hep orada kalirdi, bu yuzden o kutu gosterilmez (kg ve cubuk bilgi olarak kalir).
  const fisTile = sectionClosed('hammadde') || w.sampleId != null ? '' : ( // numune: sarfiyat fisi yok
    `<div class="pl-kpi"><span class="pl-kpi-l">Mikro sarfiyat fişi</span><span class="pl-kpi-v">${fis.status === 'girildi'
      ? `${chip('ok', '✓', 'girildi')} ${fis.docNo ? escapeHtml(fis.docNo) : ''} <small class="hint">${kg(fis.kg)} kg · ${escapeHtml(dateTimeText(fis.at))}</small>`
      : fis.status === 'bekliyor' ? chip('none', '◔', 'bekliyor') : '<span class="is-null">iş emri bitince</span>'}</span></div>`);
  return (
    '<section class="pl-prog" data-role="material">' +
    '<h4 class="sub">Hammadde · sarfiyat</h4>' +
    `<p class="hint">${c.qtySource === 'paketleme' ? 'Gerçek sarfiyat: paketlemedeki (sevk edilen + hurda) adet × brüt gramaj.' : 'Sarfiyat teoriktir: tezgahın işlediği tüm parça (sayaç) × brüt gramaj; çubuk tartımı değil.'}</p>` +
    '<div class="pl-kpis">' +
    `<div class="pl-kpi"><span class="pl-kpi-l">Hammadde</span><span class="pl-kpi-v">${cellText(c.material)}${materialFlag(c)}</span></div>` +
    `<div class="pl-kpi"><span class="pl-kpi-l">Adet${c.qtySource === 'paketleme' ? ' (paketleme)' : ' (sayaç)'}</span><span class="pl-kpi-v">${fmtNum(c.qty)}${c.qtySource === 'paketleme' ? ` <small class="hint">${fmtNum(c.packedQty)} sevk + ${fmtNum(c.scrapQty)} hurda</small>` : ''}</span></div>` +
    `<div class="pl-kpi"><span class="pl-kpi-l">Sarfiyat</span><span class="pl-kpi-v">${c.kg == null ? '<span class="is-null">—</span> <small class="hint">brüt ağırlık yok</small>' : `${kg(c.kg)} kg`}</span></div>` +
    `<div class="pl-kpi"><span class="pl-kpi-l">Çubuk (BOY)</span><span class="pl-kpi-v">${c.bars == null ? '<span class="is-null">—</span>' : fmtDec(c.bars, 2)}</span></div>` +
    `<div class="pl-kpi"><span class="pl-kpi-l">Beklenen talaş</span><span class="pl-kpi-v">${c.scrapKg == null ? '<span class="is-null">—</span>' : `${kg(c.scrapKg)} kg`}</span></div>` +
    reservationTile(w.reservation, w.status) +
    fisTile +
    '</div></section>'
  );
}

/** Hammadde grubunun ihtiyacı; gruptaki tüm iş emirleri ağırlıksızsa bilinmiyor (0 değil). */
const groupNeed = (g) => (g.unknownKg === g.orders ? null : g.kg);

/** Hammaddenin elde yetip yetmediği "bilinmiyor" ise nedeni. */
const unknownReason = (r) => (!r.material ? 'hammadde yazılı değil' : r.kg == null ? 'brüt ağırlık yok' : 'stokta kodu yok');

/** İş emrinin sonucu: yeterli / N kg eksik / bilinmiyor (nedeni title'da). */
function coverageCell(r) {
  if (r.coverage === 'yeterli') return chip('ok', '✓', 'yeterli');
  if (r.coverage === 'kismen' || r.coverage === 'yok') {
    const label = r.shortKg == null ? 'eksik' : `${fmtDec(r.shortKg, 3)} kg eksik`;
    return chip('bad', r.coverage === 'yok' ? '✕' : '▲', label);
  }
  return `<span class="is-null" title="${escapeHtml(unknownReason(r))}">—</span>`;
}

/**
 * İş emri ayrıntısındaki "Hammadde durumu" paneli: yalnız hesap, Mikro'ya yazmaz.
 * @param {{no: string, row: object|null, group: object|null}|null} need GET /api/planning/material/need/:no
 */
export function materialNeedPanelHtml(need) {
  const r = need?.row;
  if (!r) return '<section class="pl-prog" data-role="material-need" hidden></section>';
  const g = need.group;
  const tile = (label, value, sub = '') => `<div class="pl-kpi"><span class="pl-kpi-l">${label}</span><span class="pl-kpi-v">${value}</span>${sub ? `<small class="hint">${sub}</small>` : ''}</div>`;
  const withUnit = (v) => (v == null ? kg(v) : `${kg(v)} kg`);
  const stock = g?.availableKg;
  let stockSub = '';
  if (stock == null) stockSub = r.material ? 'stokta kodu yok' : 'hammadde yazılı değil';
  else if (g.rezervKg) stockSub = `Merkez ${kg(g.stockKg)} + Rezerv ${kg(g.rezervKg)}`;
  else stockSub = 'Merkez';
  const totalSub = g ? `${fmtNum(g.orders)} iş emri${g.unknownKg ? ` · +${fmtNum(g.unknownKg)} ağırlıksız` : ''}` : '';
  let resultSub = '';
  if (r.coverage === 'bilinmiyor') resultSub = unknownReason(r);
  else if (r.availableBeforeKg != null) resultSub = `bu iş emrine kalan stok ${kg(r.availableBeforeKg)} kg`;
  return (
    '<section class="pl-prog" data-role="material-need">' +
    '<h4 class="sub">Hammadde durumu</h4>' +
    `<p class="hint">Hammadde: <b class="mono">${cellText(r.material)}</b>. Stok son "Mikro'dan yenile" anındaki değerdir.</p>` +
    '<div class="pl-kpis">' +
    tile('Bu iş emrinin ihtiyacı', withUnit(r.kg)) +
    tile('Eldeki stok', withUnit(stock), stockSub) +
    tile('Tüm açık iş emirleri', withUnit(g ? groupNeed(g) : null), totalSub) +
    tile('Sonuç (bu iş emri)', coverageCell(r), resultSub) +
    '</div></section>'
  );
}

/** @param {HTMLElement} host */
export async function renderMaterial(host) {
  const now = new Date();
  const st = { view: 'sarfiyat', onlyShort: false, preset: 'ay', from:PRESETS[1].range(now)[0], to: PRESETS[1].range(now)[1], fis: 'bekleyen', data: null, need: null, stock: null, quarantine: null, sayim: null, selected: new Set(), seq: 0, catchUp: null, catchUpCutoff: rememberedCutoff() };
  host.innerHTML =
    '<div class="seg pl-tabs" role="group" aria-label="Hammadde bölümleri" data-role="views">' +
    '<button type="button" data-view="sarfiyat">Sarfiyat ve fiş</button><button type="button" data-view="ihtiyac">İhtiyaç</button><button type="button" data-view="stok">Depo stoğu</button>' +
    '<button type="button" data-view="sayim">Sayım</button><button type="button" data-view="karantina">Karantina</button></div>' +
    '<div class="pl-bar"><button type="button" class="icon-btn" data-act="transfer-dialog">Depolar arası sevkiyat (Mikro)…</button>' +
    // Genel-amaçlı, bos formlu virman fisi (2026-12-01, kullanici bulgusu "nereden yapicam" - eskiden bu dialog
    // yalniz Sarfiyat ve fis tablosundaki bir is emri satirinin "Virman fisi kes…" dugmesinden, o is emrinin
    // hammaddesi/kg'si ONCEDEN DOLU acilabiliyordu; Mikro'da hic hareketi olmayan/sayimla bulunan bagimsiz bir
    // hammadde icin (is emrine bagli olmayan) tek giris yolu yoktu. Ayni openStockMoveDialog('virman', {}) - bos
    // baslangicla - var olan "virman-dialog" olay dinleyicisi zaten bunu destekliyor, yeni kod gerekmedi.
    '<button type="button" class="icon-btn" data-act="virman-dialog">Sarfiyat (virman) fişi kes (Mikro)…</button>' +
    '<button type="button" class="icon-btn btn-primary" data-act="hammadde-mikro-refresh">Mikro\'dan yenile</button><p class="hint-meta" data-role="mikro-status"></p></div>' +
    '<div data-role="body"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);
  showMikroStatus(host);

  const setViewButtons = () => {
    for (const b of host.querySelectorAll('[data-view]')) {
      const on = b.dataset.view === st.view;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  };

  /* ------------------------------------------------------------ sarfiyat */
  const qs = () => new URLSearchParams({ from: st.from, to: st.to, fis: st.fis }).toString();

  function consumptionHtml() {
    const d = st.data;
    const t = d.totals;
    const tile = (label, value, sub = '') => `<div class="pl-kpi"><span class="pl-kpi-l">${label}</span><span class="pl-kpi-v">${value}</span>${sub ? `<small class="hint">${sub}</small>` : ''}</div>`;
    return (
      '<div class="pl-bar">' +
      '<div class="seg" role="group" aria-label="Tarih aralığı">' + PRESETS.map((p) => `<button type="button" data-preset="${p.key}" class="${st.preset === p.key ? 'is-on' : ''}">${p.label}</button>`).join('') + '</div>' +
      `<label class="fld-inline">Başlangıç <input type="date" data-role="from" value="${escapeHtml(st.from)}"></label>` +
      `<label class="fld-inline">Bitiş <input type="date" data-role="to" value="${escapeHtml(st.to)}"></label>` +
      `<a class="icon-btn" href="/api/planning/material/consumption.csv?${qs()}&view=hammadde" download>CSV · hammadde bazlı</a>` +
      `<a class="icon-btn" href="/api/planning/material/consumption.csv?${qs()}&view=is-emri" download>CSV · iş emri bazlı</a></div>` +
      '<p class="hint">Bitiş tarihi bu aralıkta olan <b>biten</b> iş emirleri. Adet, iş emri bitince dondurulan sayaç adedidir; sarfiyat teoriktir (sayaç × brüt gramaj). ' +
      '"Girildi…" artık Mikro\'ya GERÇEKTEN virman fişi gönderir ve işaretler; hammadde/sarfiyat farklıysa önce "Virman fişi kes (Mikro)…" ile elle gönderin.</p>' +
      '<div class="pl-kpis">' +
      tile('Sarfiyat', `${kg(t.kg)} kg`, `${fmtNum(t.orders)} iş emri · ${fmtNum(t.qty)} adet`) + tile('Çubuk (BOY)', fmtDec(t.bars, 2)) + tile('Beklenen talaş', `${kg(t.scrapKg)} kg`) +
      tile('Fişi bekleyen', `${kg(t.pendingKg)} kg`, `${fmtNum(t.pendingOrders)} iş emri`) + '</div>' +
      (t.noWeight > 0 ? `<p class="notice notice-sim"><b>${t.noWeight} iş emrinde brüt ağırlık yok</b>: sarfiyatları hesaplanamadı (toplama girmedi). İş emri ayrıntısından ağırlığı girin ya da fişe kg'ı elle yazın.</p>` : '') +
      (t.differs > 0 ? `<p class="notice"><b>${t.differs} iş emrinde kullanılan hammadde planlıdan farklı</b> (satırlarda işaretli): fişi doğru hammaddeye kesin.</p>` : '') +
      '<h4 class="sub">Hammadde bazında</h4>' +
      (d.byMaterial.length === 0 ? '<p class="empty">Bu aralıkta biten iş emri yok.</p>' :
        '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Hammadde</th><th class="num">İş emri</th><th class="num">Adet</th><th class="num">Sarfiyat (kg)</th><th class="num">Çubuk</th><th class="num">Beklenen talaş (kg)</th><th class="num">Fişi bekleyen (kg)</th></tr></thead><tbody>' +
        d.byMaterial.map((g) => `<tr><td class="mono trunc-wide"${truncCell(g.material)}><b>${cellText(g.material)}</b></td><td class="num">${fmtNum(g.orders)}</td><td class="num">${fmtNum(g.qty)}</td><td class="num"><b>${kg(g.kg)}</b>${g.unknownKg ? ` <small class="hint">+${g.unknownKg} ağırlıksız</small>` : ''}</td>` +
          `<td class="num">${fmtDec(g.bars, 2)}</td><td class="num">${kg(g.scrapKg)}</td><td class="num">${g.pendingKg > 0 ? `<b>${kg(g.pendingKg)}</b>` : '0'}</td></tr>`).join('') + '</tbody></table></div>') +
      `<h4 class="sub">İş emri bazında <label class="fld-inline">Durum <select data-role="fis"><option value="tumu"${st.fis === 'tumu' ? ' selected' : ''}>Tümü</option><option value="bekleyen"${st.fis === 'bekleyen' ? ' selected' : ''}>Fişi bekleyenler</option><option value="girildi"${st.fis === 'girildi' ? ' selected' : ''}>Gönderilenler</option></select></label>${t.hidden > 0 ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="show-hidden">Gizlenenler (${t.hidden})…</button>` : ''}</h4>` +
      (d.rows.length === 0 ? '' :
        (canWrite('hammadde')
          ? `<div class="pl-bar"><button type="button" class="icon-btn btn-primary" data-act="mark"${st.selected.size === 0 ? ' disabled' : ''}>Seçilenleri Mikro'ya girildi işaretle (${st.selected.size})…</button>` +
            `<button type="button" class="icon-btn" data-act="hide-selected"${st.selected.size === 0 ? ' disabled' : ''}>Seçilenleri gizle (${st.selected.size})…</button>` +
            '<button type="button" class="icon-btn" data-act="select-pending">Fişi bekleyenlerin hepsini seç</button><button type="button" class="icon-btn" data-act="select-none">Seçimi temizle</button></div>'
          : '') +
        '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th></th><th>İş emri</th><th>Bitiş</th><th>Tezgah</th><th>Ürün</th><th>Hammadde</th><th class="num">Adet</th><th class="num">Sarfiyat (kg)</th><th class="num">Çubuk</th><th class="num">Talaş (kg)</th><th>Mikro fişi</th><th></th></tr></thead><tbody>' +
        d.rows.map((r) => {
          const done = r.fis.status === 'girildi';
          const yazabilir = canWrite('hammadde');
          return `<tr data-no="${escapeHtml(r.no)}"><td>${done || !yazabilir ? '' : `<input type="checkbox" data-role="pick" aria-label="${escapeHtml(r.no)} seç"${st.selected.has(r.no) ? ' checked' : ''}>`}</td>` +
            `<td class="mono"><b>${escapeHtml(r.no)}</b></td><td>${escapeHtml(dateTimeText(r.finishedAt))}</td><td class="mono">${escapeHtml(r.machineId)}</td>` +
            `<td class="prod-cell"><span class="mono">${escapeHtml(r.stockCode)}</span> <span class="prod-name"${truncCell(r.productName)}>${cellText(r.productName)}</span></td><td class="mono trunc-wide"${truncCell(r.material)}>${cellText(r.material)}${materialFlag(r)}</td><td class="num">${fmtNum(r.produced)}</td>` +
            `<td class="num"><b>${kg(r.kg)}</b></td><td class="num">${r.bars == null ? cellText(null) : fmtDec(r.bars, 2)}</td><td class="num">${kg(r.scrapKg)}</td>` +
            `<td>${done ? `${chip('ok', '✓', 'girildi')} ${r.fis.docNo ? `<span class="mono">${escapeHtml(r.fis.docNo)}</span>` : ''}<br><small class="hint">${kg(r.fis.kg)} kg</small>` : chip('none', '◔', 'bekliyor')}</td>` +
            `<td class="nowrap">${!yazabilir ? '' : done ? '<button type="button" class="icon-btn icon-btn-sm" data-act="undo">Geri al</button>' : '<button type="button" class="icon-btn icon-btn-sm" data-act="mark-one">Girildi…</button>'}` +
            `${r.kg != null && yazabilir ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="virman-dialog" data-material="${escapeHtml(r.material ?? '')}" data-kg="${r.kg}">Virman fişi kes (Mikro)…</button>` : ''}` +
            `${!done && yazabilir ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="hide-one">Gizle…</button>` : ''}</td></tr>`;
        }).join('') + '</tbody></table></div>') +
      (d.inProgress.length === 0 ? '' :
        '<h4 class="sub">Üretimdeki iş emirleri (henüz fiş yok)</h4><div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>İş emri</th><th>Tezgah</th><th>Ürün</th><th>Hammadde</th><th class="num">Şimdiye kadar adet</th><th class="num">Sarfiyat (kg)</th></tr></thead><tbody>' +
        d.inProgress.map((r) => `<tr><td class="mono"><b>${escapeHtml(r.no)}</b></td><td class="mono">${escapeHtml(r.machineId)}</td><td class="prod-cell"><span class="mono">${escapeHtml(r.stockCode)}</span> <span class="prod-name"${truncCell(r.productName)}>${cellText(r.productName)}</span></td>` +
          `<td class="mono trunc-wide"${truncCell(r.material)}>${cellText(r.material)}${materialFlag(r)}</td><td class="num">${fmtNum(r.produced)}</td><td class="num">${kg(r.kg)}</td></tr>`).join('') + '</tbody></table></div>')
    );
  }

  async function loadConsumption() {
    const my = ++st.seq;
    try {
      const d = await api(`/api/planning/material/consumption?${qs()}`);
      if (my !== st.seq || st.view !== 'sarfiyat') return;
      st.data = d;
      st.selected = new Set([...st.selected].filter((no) => d.rows.some((r) => r.no === no && r.fis.status !== 'girildi')));
      $('body').innerHTML = consumptionHtml();
    } catch (err) {
      if (my === st.seq) $('body').innerHTML = `<p class="notice notice-sim">Sarfiyat alınamadı: ${escapeHtml(err.message)}</p>`;
    }
  }

  /* ------------------------------------------------------------- ihtiyaç */
  /** Hammadde grubunun sonucu: fazla / eksik / tam / bilinmiyor. */
  function balanceChip(g) {
    if (g.key === '—') return chip('none', '?', 'hammadde yazılı değil');
    if (g.availableKg == null) return chip('none', '?', 'stokta kodu yok');
    if (g.balanceKg == null) return chip('none', '?', 'brüt ağırlık yok'); // stok biliniyor, ihtiyaç hesaplanamıyor
    if (g.balanceKg < 0) return chip('bad', '▲', `${fmtDec(-g.balanceKg, 3)} kg eksik`);
    if (g.balanceKg > 0) return chip('ok', '✓', `${fmtDec(g.balanceKg, 3)} kg fazla`);
    return chip('ok', '✓', 'tam yetiyor');
  }

  function needHtml() {
    const n = st.need;
    const t = n.totals;
    const groups = st.onlyShort ? n.byMaterial.filter((g) => g.shortKg > 0) : n.byMaterial;
    const rows = st.onlyShort ? n.rows.filter((r) => r.shortKg > 0) : n.rows;
    const hasRezerv = n.byMaterial.some((g) => g.rezervKg != null && g.rezervKg !== 0);
    const altHint = (r) => (r.altMaterial ? `<br><small class="hint">alternatif: ${escapeHtml(r.altMaterial)}</small>` : '');
    const matTitle = (r) => truncCell(r.altMaterial ? `${r.material ?? '—'} (alternatif: ${r.altMaterial})` : r.material);
    const emptyText = n.byMaterial.length === 0 ? 'Açık iş emri yok.' : 'Eksik görünen kayıt yok.';
    return (
      '<p class="hint">Açık iş emirlerinin (planlanan, üretimde, duraklatılan) <b>tamamı</b> için gereken hammadde. ' +
      'Stok son "Mikro\'dan yenile" anındaki değerdir; sarfiyat fişi kesilmemiş işlerin harcadığı henüz düşmemiştir. Bu ekran Mikro\'ya hiçbir şey yazmaz.</p>' +
      `<div class="pl-kpis"><div class="pl-kpi"><span class="pl-kpi-l">Toplam ihtiyaç</span><span class="pl-kpi-v">${kg(t.kg)} kg</span><small class="hint">${fmtNum(t.orders)} iş emri</small></div>` +
      `<div class="pl-kpi"><span class="pl-kpi-l">Eksik hammadde</span><span class="pl-kpi-v">${fmtNum(t.short)}</span><small class="hint">toplam ${kg(t.shortKg)} kg eksik</small></div>` +
      `<div class="pl-kpi"><span class="pl-kpi-l">Eksiği olan iş emri</span><span class="pl-kpi-v">${fmtNum(t.shortOrders)}</span></div></div>` +
      (t.noWeight > 0 ? `<p class="notice notice-sim"><b>${t.noWeight} iş emrinde brüt ağırlık yok</b>: ihtiyaca katılmadı, "fazla" görünen miktar kesin değil.</p>` : '') +
      (t.noMaterial > 0 ? `<p class="notice notice-sim"><b>${t.noMaterial} iş emrinde hammadde yazılı değil</b>: ürün kartını tamamlayın.</p>` : '') +
      (t.noStock > 0 ? `<p class="notice"><b>${t.noStock} hammaddenin kodu depo stoğunda yok</b>: Depo stoğu sekmesinden kontrol edin.</p>` : '') +
      `<div class="pl-bar"><label class="chk"><input type="checkbox" data-role="only-short"${st.onlyShort ? ' checked' : ''}> Yalnız eksikler</label></div>` +
      '<h4 class="sub">Hammadde bazında</h4>' +
      (hasRezerv && groups.length > 0 ? '<p class="hint">Durum, Merkez + Rezerv toplamına göre hesaplanır.</p>' : '') +
      (groups.length === 0 ? `<p class="empty">${emptyText}</p>` :
        `<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Hammadde</th><th class="num">İş emri</th><th class="num">İhtiyaç (kg)</th><th class="num">Merkez'de (kg)</th>${hasRezerv ? '<th class="num">Rezerv\'de (kg)</th>' : ''}<th>Durum</th><th class="num">Çubuk (BOY)</th></tr></thead><tbody>` +
        groups.map((g) => `<tr><td class="mono trunc-wide"${truncCell(g.material)}><b>${cellText(g.material)}</b></td><td class="num">${fmtNum(g.orders)}</td>` +
          `<td class="num"><b>${kg(groupNeed(g))}</b>${g.unknownKg ? ` <small class="hint">+${g.unknownKg} ağırlıksız</small>` : ''}</td>` +
          `<td class="num">${kg(g.stockKg)}</td>${hasRezerv ? `<td class="num">${kg(g.rezervKg)}</td>` : ''}` +
          `<td class="nowrap">${balanceChip(g)}</td><td class="num">${fmtDec(g.bars, 2)}</td></tr>`).join('') + '</tbody></table></div>') +
      '<h4 class="sub">İş emri bazında</h4>' +
      '<p class="hint">Stok sırayla dağıtılır: önce başlamış olanlar, sonra iş emri numarası küçük olanlar. "Kalan stok", önceki iş emirleri payını aldıktan sonra bu iş emrine kalandır.</p>' +
      (rows.length === 0 ? `<p class="empty">${emptyText}</p>` :
        '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th>Hammadde</th><th>İş emri</th><th class="num">İhtiyaç (kg)</th><th class="num">Kalan stok (kg)</th><th>Sonuç</th><th>Durum</th><th>Tezgah</th><th>Ürün</th><th class="num">Hedef</th><th>Termin</th></tr></thead><tbody>' +
        // sonuç sütunu dar ekranda da kaydırmadan görünsün: hesap sütunları solda, iş emri bilgileri sağda
        rows.map((r) => `<tr><td class="mono trunc-wide"${matTitle(r)}>${cellText(r.material)}${altHint(r)}</td><td class="mono"><b>${escapeHtml(r.no)}</b></td>` +
          `<td class="num"><b>${kg(r.kg)}</b></td><td class="num">${kg(r.availableBeforeKg)}</td><td class="nowrap">${coverageCell(r)}</td>` +
          `<td>${woStatusChip(r.status)}</td><td class="mono nowrap">${cellText(r.machineId)}</td><td class="prod-cell"><span class="mono">${escapeHtml(r.stockCode)}</span> <span class="prod-name"${truncCell(r.productName)}>${cellText(r.productName)}</span></td>` +
          `<td class="num">${fmtNum(r.targetQty)}</td><td>${dateText(r.dueDate)}</td></tr>`).join('') + '</tbody></table></div>')
    );
  }

  async function loadNeed() {
    try {
      st.need = await api('/api/planning/material/need');
      if (st.view === 'ihtiyac') $('body').innerHTML = needHtml();
    } catch (err) {
      $('body').innerHTML = `<p class="notice notice-sim">İhtiyaç alınamadı: ${escapeHtml(err.message)}</p>`;
    }
  }

  /* --------------------------------------------------------- depo stogu */
  function stockHtml() {
    const d = st.stock;
    const t = d.totals;
    const hasRezerv = d.rows.some((r) => r.rezervKg != null && r.rezervKg !== 0);
    return (
      '<p class="hint">Mikro\'daki hammadde deposu (<b>MERKEZ depo</b>; Rezerv Hammadde\'de stok varsa ayrı sütunda görünür), canlı "Mikro\'dan yenile" ya da Kaynak klasöründen gelen son görüntü. Geçici depo bitmiş ürün akışınındır, hammaddede sayılmaz. ' +
      'Burada gösterilen, Mikro\'daki GÜNCEL stoktur (ekip sarfiyat fişini zaten doğrudan Mikro\'ya giriyor).</p>' +
      `<div class="pl-kpis"><div class="pl-kpi"><span class="pl-kpi-l">${hasRezerv ? 'Merkez stoğu' : 'Toplam stok'}</span><span class="pl-kpi-v">${kg(t.freeKg)} kg</span><small class="hint">${fmtNum(t.materials)} hammadde</small></div>` +
      (hasRezerv ? `<div class="pl-kpi"><span class="pl-kpi-l">Rezerv stoğu</span><span class="pl-kpi-v">${kg(t.rezervKg)} kg</span></div>` : '') + '</div>' +
      (d.rows.length === 0 ? '<p class="empty">Depo stoğu henüz içeri alınmadı ("Mikro\'dan yenile" ya da Kaynak klasöründen "Kaynak dosyadan yenile").</p>' :
        `<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Hammadde</th><th class="num">${hasRezerv ? 'Merkez\'de (kg)' : 'Mikro\'daki stok (kg)'}</th>${hasRezerv ? '<th class="num">Rezerv\'de (kg)</th>' : ''}</tr></thead><tbody>` +
        d.rows.map((r) => `<tr><td class="prod-cell"><span class="mono"><b>${cellText(r.materialKey)}</b></span>${r.name ? ` <span class="prod-name"${truncCell(r.name)}>${cellText(r.name)}</span>` : ''}${r.stockKg == null && r.rezervKg == null ? ` ${chip('bad', '▲', 'depoda eşleşmedi')}` : ''}</td>` +
          `<td class="num"><b>${kg(r.stockKg)}</b>${r.stockKg != null && r.stockKg < 0 ? ` ${chip('bad', '▼', 'eksi')}` : ''}</td>` +
          `${hasRezerv ? `<td class="num">${kg(r.rezervKg)}${r.rezervKg != null && r.rezervKg < 0 ? ` ${chip('bad', '▼', 'eksi')}` : ''}</td>` : ''}</tr>`).join('') + '</tbody></table></div>') +
      catchUpHtml()
    );
  }

  /**
   * Sayım sonrası yakalama (2026-12-14, kullanıcı isteği): bir fiziksel sayımın (ör. 1 Aralık) ANINDAN SONRA gerçekten
   * üretilen hammaddeyi, sayımdan ÖNCE başlayıp SONRA biten bir iş emrinin TOPLAMINI değil, yalnız sayım SONRASI kısmını
   * sayarak hesaplar (bkz. backend/planning/planning.js materialCatchUp). Salt hesap/inceleme — Mikro'ya hiçbir şey yazmaz;
   * sonuç buradan "Sarfiyat (virman) fişi kes (Mikro)…" ile hammadde bazında elle gönderilir.
   */
  function catchUpHtml() {
    const r = st.catchUp;
    return (
      '<h4 class="sub">Sayım sonrası yakalama</h4>' +
      '<p class="hint">Bir fiziksel sayımın (ör. 1 Aralık) ANINDAN SONRA gerçekten üretilen hammaddeyi hesaplar. ' +
      '"Sarfiyat ve fiş"ten farkı: sayımdan ÖNCE başlayıp SONRA biten bir iş emrinin TOPLAMINI değil, yalnız sayım SONRASI üretilen kısmı sayar ' +
      '— sayım öncesi kısım zaten sayılan Mikro stoğuna yansımıştı, ikinci kez düşülmez. Yalnız bu andan SONRA biten iş emirleri dahil edilir. Hesabın kendisi Mikro\'ya hiçbir şey yazmaz; ama "Virman fişi kes…" ile gönderdiğiniz kg sistemde KAYDEDİLİR — aynı hammaddeyi ikinci kez göndermeniz istenmez, "Kalan (kg)" her seferinde geriye kalanı gösterir.</p>' +
      '<div class="pl-bar"><label class="fld-inline">Sayım anı <input type="datetime-local" data-role="catchup-cutoff" value="' + escapeHtml(st.catchUpCutoff) + '"></label>' +
      '<button type="button" class="icon-btn btn-primary" data-act="catchup-calc">Hesapla</button>' +
      (!r || !canWrite('hammadde') ? '' : '<button type="button" class="icon-btn" data-act="reconcile-dialog">Eşleşmeyen gönderimleri bul (Mikro\'dan)…</button>') +
      '</div>' +
      (!r ? '' :
        '<div class="pl-kpis"><div class="pl-kpi"><span class="pl-kpi-l">Kalan (gönderilmemiş)</span><span class="pl-kpi-v">' + kg(r.totals.remainingKg) + ' kg</span>' +
          `<small class="hint">${fmtNum(r.totals.orders)} iş emri · ${fmtNum(r.totals.spanning)}'i sayımı aşıyor` +
          `${r.totals.sentKg > 0 ? ` · ${kg(r.totals.sentKg)} kg zaten gönderildi (${kg(r.totals.kg)} kg'ın toplam ihtiyacından)` : ''}` +
          `${r.totals.insufficient > 0 ? ` · ${fmtNum(r.totals.insufficient)} hammaddede Merkez'de yeterli stok görünmüyor` : ''}</small></div></div>` +
        (r.totals.insufficient === 0 ? '' :
          '<p class="notice notice-sim">▲ Aşağıda "eksik" işaretli hammaddelerde, en son bilinen Mikro bakiyesi kalan kg\'dan az. ' +
          '<b>Virman fişini yine de kesmeyi deneyebilirsiniz — Merkez Depo\'nun kendi eksi stok koruması var</b> (2026-12-15\'te gerçek bir denemeyle kanıtlandı: Merkez bakiyeyi aşan bir çıkan virman temiz bir hatayla reddedildi, hiçbir şey yazılmadı). ' +
          'Bu koruma yalnız Merkez Depo\'ya özel bir Mikro ayarı (`dep_EksiyeDusurenStkHar`) — diğer depolar (Geçici, Hurda, Karantina, Rezerv Hammadde) bu korumaya sahip DEĞİL, oralarda negatif bakiye sessizce yazılabilir (gerçek bir olayla kanıtlandı, Rezerv Hammadde\'de iki kez yaşandı) — ama bu panel her zaman Merkez\'den gönderir. ' +
          'Reddedilirse: (1) "Mikro\'dan yenile" ile bu an itibarıyla gerçek bakiyeyi tazeleyin — aşağıdaki sayı önceki senkrondan kalma olabilir; (2) bu hammaddenin son günlerdeki yeni teslimatları Mikro\'ya GİRİŞ fişi olarak işlenmiş mi kontrol edin (henüz girilmediyse ÖNCE o girilmeli); (3) gerçekten eksikse, yalnız elinizdeki kadarını gönderip kalanı sonraya bırakabilirsiniz (virman penceresinde kg\'yi elle düşürün).</p>') +
        (r.byMaterial.length === 0 ? '<p class="empty">Bu andan sonra biten iş emri yok.</p>' :
          '<div class="table-wrap" data-role="byMaterialWrap"><table class="tbl tbl-pl"><thead><tr><th>Hammadde</th><th class="num">İş emri</th><th class="num">Merkez\'de şu an (kg)</th><th class="num">Kalan (kg)</th><th></th></tr></thead><tbody>' +
          r.byMaterial.map((g) => {
            const subs = g.sentMaterials?.length ? g.sentMaterials.join(', ') : '';
            const matTitle = subs ? `${g.material} → ${subs}` : g.material;
            const matCell = `<b>${cellText(g.material)}</b>${subs ? ` → <span class="mono">${escapeHtml(subs)}</span>` : ''}`;
            const actCell = g.remainingKg > 0
              ? (canWrite('hammadde') ? `<button type="button" class="icon-btn icon-btn-sm" data-act="virman-dialog" data-material="${escapeHtml(g.material ?? '')}" data-kg="${g.remainingKg}" data-catchup-cutoff="${r.cutoffMs}">Virman fişi kes (Mikro)…</button>` : '')
              : (g.sentKg > 0 ? chip('ok', '✓', 'tamamı gönderildi') : '');
            return `<tr><td class="mono"${truncCell(matTitle)}>${matCell}</td><td class="num">${fmtNum(g.orders)}</td>` +
              `<td class="num">${g.stockKg == null ? '<span class="is-null">—</span>' : kg(g.stockKg)}</td>` +
              `<td class="num"><b>${kg(g.remainingKg)}</b>${g.shortKg > 0 ? ` ${chip('bad', '▲', `${kg(g.shortKg)} kg eksik`)}` : ''}${g.sentKg > 0 ? ` ${chip('ok', '✓', `${kg(g.sentKg)} kg gönderildi`)}` : ''}</td>` +
              `<td>${actCell}</td></tr>`;
          }).join('') + '</tbody></table></div>') +
        '<h4 class="sub">İş emri bazında</h4>' +
        (r.rows.length === 0 ? '' :
          '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th>İş emri</th><th>Tezgah</th><th>Ürün</th><th>Hammadde</th><th class="num">Toplam adet</th><th class="num">Sayım sonrası adet</th><th class="num">Yakalanacak (kg)</th><th></th></tr></thead><tbody>' +
          r.rows.map((x) => `<tr><td class="mono"><b>${escapeHtml(x.no)}</b></td><td class="mono">${escapeHtml(x.machineId)}</td><td class="prod-cell"><span class="mono">${escapeHtml(x.stockCode)}</span> <span class="prod-name"${truncCell(x.productName)}>${cellText(x.productName)}</span></td>` +
            `<td class="mono"${truncCell(x.material)}>${cellText(x.material)}</td><td class="num">${fmtNum(x.totalProduced)}</td><td class="num"><b>${fmtNum(x.sinceCutoffQty)}</b></td><td class="num">${kg(x.kg)}</td>` +
            `<td>${x.spansCutoff ? chip('warn', '◀▶', 'sayımı aşıyor') : ''}</td></tr>`).join('') + '</tbody></table></div>'))
    );
  }

  async function loadCatchUp() {
    const raw = $('catchup-cutoff')?.value ?? st.catchUpCutoff;
    st.catchUpCutoff = raw;
    rememberCutoff(raw); // sayfa yenilense de AYNI sayım anı kullanılsın - bkz. CATCHUP_CUTOFF_KEY'in dosya basi notu
    if (!raw) { window.alert('Önce sayımın yapıldığı tarih ve saati girin.'); return; }
    const cutoffMs = new Date(raw).getTime();
    if (!Number.isFinite(cutoffMs)) { window.alert('Geçerli bir tarih/saat girin.'); return; }
    try {
      st.catchUp = await api(`/api/planning/material/catch-up?cutoffMs=${cutoffMs}`);
      if (st.view === 'stok') {
        // Virman gonderince (catchup modundaki dialog "Gonder"den sonra bunu cagirir) `$('body').innerHTML`
        // TUM "Hammadde bazinda" tablosunu (`.table-wrap`, kendi 460px ic kaydirmasi) YENIDEN KURAR - eski
        // kaydirma konumu kaybolurdu (kullanici her virman'dan sonra listede kaldigi yere tekrar inmek zorunda
        // kaliyordu, 2026-12-15, fabrika PC'sinden bildirdi). Siparisler ekranindaki AYNI kok nedenin duzeltmesi
        // (bkz. CLAUDE.md "Siparisler ekraninda cok satirli bir siparişte..."): eski scrollTop'u al, yeniden
        // kurduktan SONRA ayni konuma geri koy.
        const oldWrap = $('body').querySelector('[data-role="byMaterialWrap"]');
        const scrollTop = oldWrap?.scrollTop ?? 0;
        $('body').innerHTML = stockHtml();
        const newWrap = $('body').querySelector('[data-role="byMaterialWrap"]');
        if (newWrap) newWrap.scrollTop = scrollTop;
      }
    } catch (err) { window.alert(err.message); }
  }

  async function loadStock() {
    try {
      st.stock = await api('/api/planning/material/stock');
      if (st.view === 'stok') $('body').innerHTML = stockHtml();
      // Hatırlanan bir "Sayım anı" varsa (bkz. CATCHUP_CUTOFF_KEY) sayfa yenilendiğinde "Hesapla"ya basmaya
      // gerek kalmadan otomatik hesaplanır - "gönderildi" rozetleri ve "Kalan (kg)" kaldığı yerden görünür.
      if (st.catchUpCutoff && !st.catchUp) await loadCatchUp();
    } catch (err) {
      $('body').innerHTML = `<p class="notice notice-sim">Depo stoğu alınamadı: ${escapeHtml(err.message)}</p>`;
    }
  }

  /* ------------------------------------------------------------ hammadde sayimi (fiziksel sayim -> onay -> Mikro) */

  const SAYIM_MATCH_CHIP = {
    tam: (l) => chip('ok', '✓', l.matchedStockCode),
    belirsiz: (l) => chip('warn', '▲', `belirsiz (${fmtNum(l.candidateCount)} aday)`),
    yok: () => chip('bad', '✕', 'eşleşmedi'),
  };
  const SAYIM_STATUS_CHIP = { bekliyor: chip('warn', '◔', 'bekliyor'), onaylandi: chip('ok', '✓', 'onaylandı'), reddedildi: chip('bad', '✕', 'reddedildi') };
  const SAYIM_SENT_CHIP = { gonderilmedi: '', basarisiz: chip('bad', '✕', 'gönderilemedi'), gonderildi: chip('ok', '✓', 'gönderildi') };

  function sayimHtml() {
    const rows = st.sayim ?? [];
    return (
      '<p class="hint">Fiziksel sayımın Excel dosyasını yükleyin: her satır bir hammadde — sayılan kg, bilinen depo stoğuyla (Depo stoğu sekmesi) karşılaştırılır. ' +
      'Onaylanan farklar Mikro\'ya stok virman fişiyle yazılır; başarılı gönderimden hemen sonra Depo stoğu sekmesi GÜNCEL kg\'ı gösterir.</p>' +
      '<div class="pl-bar"><button type="button" class="icon-btn btn-primary" data-act="sayim-upload">Sayım dosyası yükle…</button></div>' +
      (rows.length === 0 ? '<p class="empty">Henüz sayım yüklenmedi.</p>' :
        '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Dosya</th><th>Depo</th><th class="num">Bekliyor</th><th class="num">Onaylandı</th><th class="num">Reddedildi</th><th>Yüklendi</th><th></th></tr></thead><tbody>' +
        rows.map((b) => `<tr class="pl-row" data-id="${b.id}" tabindex="0"><td class="trunc"${truncCell(b.filename)}>${cellText(b.filename)}</td>` +
          `<td>${cellText(b.depotName)} <span class="hint">(${b.depotNo})</span></td><td class="num">${fmtNum(b.counts.bekliyor)}</td><td class="num">${fmtNum(b.counts.onaylandi)}</td>` +
          `<td class="num">${fmtNum(b.counts.reddedildi)}</td><td>${escapeHtml(dateTimeText(b.createdAt))}</td>` +
          `<td><button type="button" class="icon-btn icon-btn-sm" data-act="sayim-sil" data-id="${b.id}" data-name="${escapeHtml(b.filename ?? '')}" data-total="${b.counts.bekliyor + b.counts.onaylandi + b.counts.reddedildi}">Sil…</button></td></tr>`).join('') + '</tbody></table></div>')
    );
  }

  async function loadSayim() {
    try {
      st.sayim = (await api('/api/planning/material/stock-count')).batches;
      if (st.view === 'sayim') $('body').innerHTML = sayimHtml();
    } catch (err) {
      $('body').innerHTML = `<p class="notice notice-sim">Sayım listesi alınamadı: ${escapeHtml(err.message)}</p>`;
    }
  }

  /** Sayım Excel'i yükleme penceresi: depo seçimi ZORUNLU (fiziksel sayımın yapıldığı depo; Depo stoğu'nun
   * hangi depoyu/depoları yansıttığı kesin değildir, bu yüzden varsayılmaz — admin bilinçli seçer). */
  function openStockCountUploadDialog(onDone) {
    const m = openModal({ title: 'Sayım dosyası yükle' });
    const dst = { depots: null };
    let busy = false;
    let error = null;

    function draw() {
      const depotOpt = (dst.depots ?? []).map((d) => `<option value="${d.depotNo}">${escapeHtml(d.name)} (${d.depotNo})</option>`).join('');
      m.body.innerHTML =
        '<p class="hint">Fiziksel sayımın yapıldığı depoyu seçin, sonra Excel dosyasını yükleyin. Her satır bir hammadde: stok kodu + sayılan miktar (kg).</p>' +
        '<form autocomplete="off"><div class="fld-grid">' +
        `<label class="fld"><span>Depo *</span><select name="depotNo" required${busy ? ' disabled' : ''}><option value="">Seçin…</option>${depotOpt}</select></label>` +
        `<label class="fld pl-wide"><span>Not (isteğe bağlı)</span><input name="note" maxlength="200"${busy ? ' disabled' : ''}></label>` +
        '</div>' +
        `<input type="file" accept=".xlsx" name="file"${busy ? ' disabled' : ''}>` +
        (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
        '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button></div></form>';
    }

    async function loadDepots() {
      try { dst.depots = (await api('/api/planning/material/mikro/depots')).items; } catch (err) { error = err.message; }
      draw();
    }

    draw();
    loadDepots();
    m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) m.close(); });
    m.body.addEventListener('change', async (ev) => {
      if (ev.target.name === 'file') {
        const file = ev.target.files?.[0];
        if (!file) return;
        const form = m.body.querySelector('form');
        const depotNo = form.elements.depotNo.value;
        if (!depotNo) { error = 'Önce depo seçin.'; draw(); form.elements.file.value = ''; return; }
        const depotName = dst.depots.find((d) => String(d.depotNo) === depotNo)?.name ?? '';
        busy = true; error = null; draw();
        try {
          const params = new URLSearchParams({ depotNo, depotName, filename: file.name ?? '', note: form.elements.note.value });
          const batch = await api(`/api/planning/material/stock-count?${params}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer() });
          m.close();
          openStockCountBatchDialog(batch.id, onDone);
          return;
        } catch (e) { error = e.message; }
        busy = false; draw();
      }
    });
  }

  /** Bir sayımın satırlarını gösterir: eşleşme + bilinen/sayılan kg + fark; satır başına düzelt/onayla/reddet (bekleyen)
   * ya da önizle/gönder (onaylı). Toplu: tam eşleşenleri onayla, onaylı farkları tümünü gönder. */
  function openStockCountBatchDialog(id, onDone) {
    const m = openModal({ title: 'Hammadde sayımı', wide: true });
    m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
    let b = null;
    let error = null;
    let busyAll = false;

    function diffCell(l) {
      if (l.diffKg == null) return '<span class="is-null">—</span>';
      if (l.diffKg === 0) return '<span class="hint">fark yok</span>';
      return l.diffKg > 0 ? `${chip('info', '▲', 'giren')} +${fmtDec(Math.abs(l.diffKg), 3)}` : `${chip('warn', '▼', 'çıkan')} −${fmtDec(Math.abs(l.diffKg), 3)}`;
    }

    function actions(l) {
      const attr = `data-id="${l.id}"`;
      if (l.status === 'bekliyor') {
        const approveBtn = l.matchStatus === 'tam'
          ? `<button type="button" class="icon-btn icon-btn-sm" data-act="approve" ${attr}>Onayla</button>`
          : `<button type="button" class="icon-btn icon-btn-sm" data-act="pick" ${attr}>Hammadde seç ve onayla…</button>`;
        return `${approveBtn} <button type="button" class="icon-btn icon-btn-sm" data-act="edit" ${attr}>Düzenle…</button> ` +
          `<button type="button" class="icon-btn icon-btn-sm" data-act="reject" ${attr}>Reddet</button>`;
      }
      if (l.status === 'onaylandi' && l.sent.status !== 'gonderildi' && l.diffKg != null && l.diffKg !== 0) {
        return `<button type="button" class="icon-btn icon-btn-sm" data-act="mikro" ${attr}>Mikro'ya gönder…</button>`;
      }
      return '';
    }

    function draw() {
      const approved = b.lines.filter((l) => l.status === 'onaylandi');
      const canSendCount = approved.filter((l) => l.sent.status !== 'gonderildi' && l.diffKg != null && l.diffKg !== 0).length;
      const canApproveCount = b.lines.filter((l) => l.status === 'bekliyor' && l.matchStatus === 'tam').length;
      m.body.innerHTML =
        `<p class="pl-wohead"><b>${cellText(b.filename)}</b> · ${cellText(b.depotName)} <span class="hint">(depo ${b.depotNo})</span></p>` +
        (b.note ? `<p class="hint">${cellText(b.note)}</p>` : '') +
        '<p class="hint">Fark = sayılan − <b>bu sayımın deposuna özel</b> bilinen depo stoğu; bilinen stoğun ne zaman tazelendiği ("Mikro\'dan yenile" ya da Kaynak dosyadan yenile) her satırda görünür — göndermeden önce taze olduğundan emin olun.</p>' +
        (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
        '<p class="pl-bar">' +
        (canApproveCount > 0 ? `<button type="button" class="icon-btn" data-act="approve-matched">Tam eşleşenleri toplu onayla (${canApproveCount})…</button>` : '') +
        (canSendCount > 0 ? `<button type="button" class="icon-btn btn-primary" data-act="send-all"${busyAll ? ' disabled' : ''}>Onaylı ${canSendCount} farkı Mikro'ya gönder…</button>` : '') +
        '</p>' +
        (b.lines.length === 0 ? '<p class="empty">Satır okunamadı.</p>' :
          '<div class="table-wrap table-wrap-tall"><table class="tbl tbl-pl"><thead><tr><th>#</th><th>Kod</th><th>Ad</th><th class="num">Sayılan (kg)</th>' +
          '<th class="num">Bilinen (kg)</th><th>Fark</th><th>Eşleşme</th><th>Durum</th><th>Mikro</th><th>İşlem</th></tr></thead><tbody>' +
          b.lines.map((l) =>
            `<tr><td>${l.rowNo}</td><td class="mono">${cellText(l.rawCode)}</td><td class="trunc"${truncCell(l.rawName)}>${cellText(l.rawName)}</td>` +
            `<td class="num">${l.countedKg == null ? '<span class="is-null">—</span>' : fmtDec(l.countedKg, 3)}</td>` +
            `<td class="num">${l.knownKg == null ? '<span class="is-null">—</span>' : `${fmtDec(l.knownKg, 3)} <small class="hint">${escapeHtml(dateTimeText(l.knownAt))}</small>`}</td>` +
            `<td>${diffCell(l)}</td><td>${(SAYIM_MATCH_CHIP[l.matchStatus] ?? (() => cellText(l.matchStatus)))(l)}</td>` +
            `<td>${SAYIM_STATUS_CHIP[l.status] ?? l.status}</td><td>${SAYIM_SENT_CHIP[l.sent.status] ?? ''}${l.sent.error ? `<br><small class="hint">${escapeHtml(l.sent.error)}</small>` : ''}</td>` +
            `<td class="nowrap">${actions(l)}</td></tr>`).join('') + '</tbody></table></div>');
    }

    async function reload() { b = await api(`/api/planning/material/stock-count/${id}`); draw(); }

    async function run(fn) {
      error = null;
      try { await fn(); onDone(); } catch (e) { error = e.message; }
      await reload();
    }

    (async () => { try { b = await api(`/api/planning/material/stock-count/${id}`); draw(); } catch (e) { m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(e.message)}</p>`; } })();

    m.body.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-act]');
      if (!btn) return;
      const { act, id: lineId } = btn.dataset;
      if (act === 'approve') run(() => post(`/api/planning/material/stock-count/lines/${lineId}/approve`, {}));
      else if (act === 'reject') run(() => post(`/api/planning/material/stock-count/lines/${lineId}/reject`, {}));
      else if (act === 'pick') openSayimMaterialPicker((stockCode) => run(() => post(`/api/planning/material/stock-count/lines/${lineId}/approve`, { stockCode })));
      else if (act === 'edit') openSayimLineEditDialog(b.lines.find((x) => x.id === Number(lineId)), () => run(() => Promise.resolve()));
      else if (act === 'mikro') openSayimSendDialog(Number(lineId), () => run(() => Promise.resolve()));
      else if (act === 'approve-matched') run(() => post(`/api/planning/material/stock-count/${id}/approve-matched`, {}));
      else if (act === 'send-all') {
        if (!window.confirm('Onaylı tüm farkları SIRAYLA Mikro\'ya gönder? Her biri AYRI bir stok virman fişi olarak gider, geri alınamaz.')) return;
        busyAll = true; draw();
        run(async () => {
          const r = await post(`/api/planning/material/stock-count/${id}/send-all`, {});
          if (r.failed > 0) error = `${r.sent} satır gönderildi, ${r.failed} satır başarısız oldu (satırlardaki hata mesajlarına bakın).`;
        }).finally(() => { busyAll = false; });
      }
    });
  }

  /** Bekleyen bir satırın sayılan kg'ını düzeltir (çıkarım kesin değildir). */
  function openSayimLineEditDialog(line, onSaved) {
    const m = openModal({ title: `Satır #${line.rowNo}'ı düzenle` });
    m.body.innerHTML =
      '<form autocomplete="off"><div class="fld-grid">' +
      `<label class="fld"><span>Sayılan miktar (kg)</span><input name="countedKg" inputmode="decimal" value="${line.countedKg == null ? '' : escapeHtml(String(line.countedKg).replace('.', ','))}"></label></div>` +
      '<p class="notice notice-sim" data-role="err" hidden></p>' +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">Kaydet</button></div></form>';
    const form = m.body.querySelector('form');
    form.elements.countedKg.focus();
    m.body.querySelector('[data-act="close"]').addEventListener('click', () => m.close());
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const err = m.body.querySelector('[data-role="err"]');
      const btn = form.querySelector('[type="submit"]');
      err.hidden = true; btn.disabled = true;
      try {
        const v = form.elements.countedKg.value.trim();
        await put(`/api/planning/material/stock-count/lines/${line.id}`, { countedKg: v === '' ? null : v.replace(',', '.') });
        m.close();
        onSaved();
      } catch (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; }
    });
  }

  /** Eşleşmemiş/belirsiz bir satır için Mikro'da (HM%) canlı hammadde arama — "Depolar arası sevkiyat" penceresiyle AYNI uç. */
  function openSayimMaterialPicker(onPick) {
    const m = openModal({ title: 'Hangi hammadde?' });
    m.body.innerHTML = '<input type="search" class="pl-search" data-role="q" placeholder="Kod ya da ad ara…" aria-label="Hammadde ara"><div data-role="res" class="pl-picker"><p class="empty">Aramaya başlayın.</p></div>';
    const q = m.body.querySelector('[data-role="q"]');
    const res = m.body.querySelector('[data-role="res"]');
    const search = debounce(async () => {
      const txt = q.value.trim();
      if (txt === '') { res.innerHTML = '<p class="empty">Aramaya başlayın.</p>'; return; }
      try {
        const r = await api(`/api/planning/material/mikro/materials?${new URLSearchParams({ q: txt, limit: 30 })}`);
        res.innerHTML = r.items.length === 0 ? '<p class="empty">Eşleşen hammadde yok.</p>' :
          '<table class="tbl"><tbody>' + r.items.map((x) => `<tr class="pl-row" data-code="${escapeHtml(x.stockCode)}" tabindex="0"><td class="mono">${escapeHtml(x.stockCode)}</td><td>${cellText(x.name)}</td></tr>`).join('') + '</tbody></table>' +
          '<p class="hint">Not: hammadde <b>bu sayımın deposunda</b> Depo stoğunda henüz kayıtlı değilse (o depo hiç "Mikro\'dan yenile" ya da "Kaynak dosyadan yenile" görmedi) bu listede çıksa bile seçilemez.</p>';
      } catch (err) { res.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`; }
    }, 300);
    q.addEventListener('input', search);
    const choose = (ev) => { const row = ev.target.closest?.('.pl-row'); if (!row) return; m.close(); onPick(row.dataset.code); };
    res.addEventListener('click', choose);
    q.focus();
  }

  /** Onaylı bir satır için Mikro'ya gönder: önce "Önizle" ile tam gövdeyi gösterir, sonra "Gönder". */
  function openSayimSendDialog(lineId, onDone) {
    const m = openModal({ title: 'Mikro\'ya gönder (stok virman fişi)' });
    const st2 = { preview: null, busy: false, error: null, sent: null };

    function draw() {
      m.body.innerHTML =
        (st2.error ? `<p class="notice notice-sim">${escapeHtml(st2.error)}</p>` : '') +
        (st2.preview
          ? (st2.preview.writeEnabled
              ? '<p class="notice">Mikro\'ya gerçek yazma AÇIK: "Gönder" gerçekten fiş oluşturur.</p>'
              : '<p class="notice notice-sim">Mikro\'ya gerçek yazma şu an KAPALI (yönetici ile birlikte doğrulanana kadar): "Gönder" yine de denenir ama 409 ile reddedilir.</p>') +
            `<p class="hint"><b>Gönderilecek gövde</b> (${escapeHtml(st2.preview.endpoint)}):</p><pre class="code-view">${escapeHtml(JSON.stringify(st2.preview.body, null, 2))}</pre>`
          : '<p class="hint">Yükleniyor…</p>') +
        (st2.sent ? `<p class="notice${st2.sent.ok ? '' : ' notice-sim'}">${escapeHtml(st2.sent.text)}</p>` : '') +
        '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button>' +
        `<button type="button" class="icon-btn btn-primary" data-act="send"${st2.busy || !st2.preview ? ' disabled' : ''}>Gönder</button></div>`;
    }

    async function loadPreview() {
      try { st2.preview = await api(`/api/planning/material/stock-count/lines/${lineId}/preview`); } catch (err) { st2.error = err.message; }
      draw();
    }

    async function send() {
      st2.busy = true; st2.error = null; draw();
      try { await post(`/api/planning/material/stock-count/lines/${lineId}/send`, {}); st2.sent = { ok: true, text: 'Gönderildi.' }; onDone(); }
      catch (err) { st2.sent = { ok: false, text: err.message }; }
      st2.busy = false; draw();
    }

    m.body.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-act="close"]')) { m.close(); return; }
      if (ev.target.closest('[data-act="send"]')) send();
    });
    draw();
    loadPreview();
  }

  /* ------------------------------------------------- hammadde karantinasi (yanlis teslimat) */

  const Q_STATUS_CHIP = {
    'aktarilamadi': (r) => chip('bad', '✕', 'aktarılamadı'),
    'karantinada': () => chip('warn', '◔', 'karantinada'),
    'iade-edildi': () => chip('ok', '✓', 'iade edildi'),
  };

  function quarantineHtml() {
    const rows = st.quarantine;
    const yazabilir = canWrite('hammadde');
    return (
      '<p class="hint">Tedarikçi yanlış hammadde gönderdiğinde: "Karantinaya aktar…" Merkez depodaki miktarı Mikro\'da Karantina depoya (Depolar Arası Sevk Fişi) aktarır. ' +
      'Tedarikçiye geri gönderilince "İade et…" aynı miktarı Karantina depodan sarf (stok virman) fişiyle tamamen düşer.</p>' +
      (yazabilir ? '<div class="pl-bar"><button type="button" class="icon-btn btn-primary" data-act="q-transfer-dialog">Karantinaya aktar…</button></div>' : '') +
      (rows.length === 0 ? '<p class="empty">Karantinaya aktarılmış hammadde yok.</p>' :
        '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Hammadde</th><th class="num">Kilo</th><th>Not</th><th>Durum</th><th>Tarih</th><th></th></tr></thead><tbody>' +
        rows.map((r) => {
          const lastErr = r.status === 'aktarilamadi' ? r.transfer.error : r.return?.status === 'basarisiz' ? r.return.error : null;
          const evrak = r.status === 'iade-edildi' && r.return?.evrakSira ? `<br><small class="hint">iade evrak ${r.return.evrakSeri ? `${escapeHtml(r.return.evrakSeri)}-` : ''}${escapeHtml(r.return.evrakSira)}</small>`
            : r.status !== 'aktarilamadi' && r.transfer.evrakSira ? `<br><small class="hint">sevk evrak ${r.transfer.evrakSeri ? `${escapeHtml(r.transfer.evrakSeri)}-` : ''}${escapeHtml(r.transfer.evrakSira)}</small>` : '';
          return `<tr data-id="${r.id}"><td class="prod-cell"><span class="mono"><b>${escapeHtml(r.stockCode)}</b></span>${r.stockName ? ` <span class="prod-name"${truncCell(r.stockName)}>${cellText(r.stockName)}</span>` : ''}</td>` +
            `<td class="num">${kg(r.kg)}</td><td class="trunc"${truncCell(r.note)}>${cellText(r.note)}</td>` +
            `<td>${Q_STATUS_CHIP[r.status](r)}${lastErr ? `<br><small class="hint">${escapeHtml(lastErr)}</small>` : ''}${evrak}</td>` +
            `<td>${escapeHtml(dateTimeText(r.createdAt))}</td>` +
            `<td class="nowrap">${!yazabilir ? '' : (r.status === 'aktarilamadi' ? '<button type="button" class="icon-btn icon-btn-sm" data-act="q-retry">Yeniden dene…</button>' : '') +
              (r.status === 'karantinada' ? '<button type="button" class="icon-btn icon-btn-sm" data-act="q-return">İade et…</button>' : '') +
              (r.status !== 'karantinada' ? '<button type="button" class="icon-btn icon-btn-sm" data-act="q-delete">Sil</button>' : '')}</td></tr>`;
        }).join('') + '</tbody></table></div>')
    );
  }

  async function loadQuarantine() {
    try {
      const r = await api('/api/planning/material/quarantine');
      st.quarantine = r.items;
      if (st.view === 'karantina') $('body').innerHTML = quarantineHtml();
    } catch (err) {
      $('body').innerHTML = `<p class="notice notice-sim">Karantina listesi alınamadı: ${escapeHtml(err.message)}</p>`;
    }
  }

  /** "Karantinaya aktar…" penceresi: hammadde ara (Mikro'dan canlı) + kilo + not, "Önizle" ile Depolar Arası Sevk
   * Fişi'nin tam gövdesi gösterilir (gerçek gönderme `MIKRO_WRITE_ENABLED` olmadan KAPALI), "Gönder" hem kaydı
   * oluşturur hem Mikro'ya hemen gönderir. */
  function openMaterialQuarantineDialog() {
    const m = openModal({ title: 'Karantinaya aktar (Mikro)', wide: true });
    const dst = { material: null };
    m.body.innerHTML =
      '<form autocomplete="off"><div class="fld-grid">' +
      '<label class="fld pl-wide"><span>Hammadde (Mikro stok kodu)</span><input data-role="matQ" placeholder="Kod ya da ad ara…" autocomplete="off"></label>' +
      '<div class="pl-pick-result" data-role="matResult" hidden></div><div data-role="matList"></div>' +
      '<label class="fld"><span>Kilo</span><input data-role="kg" inputmode="decimal"></label>' +
      '<label class="fld pl-wide"><span>Not (isteğe bağlı, ör. tedarikçi/sipariş)</span><input data-role="note" maxlength="300"></label>' +
      '</div><p class="notice notice-sim" data-role="err" hidden></p>' +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="button" class="icon-btn btn-primary" data-act="preview">Önizle</button></div>' +
      '<div data-role="preview"></div></form>';

    function selectMaterial(mat) {
      dst.material = mat;
      const res = m.body.querySelector('[data-role="matResult"]');
      res.hidden = false;
      res.innerHTML = `${chip('ok', '✓', 'seçildi')} <span class="mono">${escapeHtml(mat.stockCode)}</span> · ${escapeHtml(mat.name)} <button type="button" class="icon-btn icon-btn-sm" data-act="mat-clear">Değiştir</button>`;
      m.body.querySelector('[data-role="matList"]').innerHTML = '';
      m.body.querySelector('[data-role="matQ"]').value = '';
    }

    const searchMaterials = debounce(async (q) => {
      const list = m.body.querySelector('[data-role="matList"]');
      if (!list) return;
      if (q.trim() === '') { list.innerHTML = ''; return; }
      list.innerHTML = '<p class="empty">Aranıyor…</p>';
      try {
        const r = await api(`/api/planning/material/mikro/materials?${new URLSearchParams({ q, limit: 20 })}`);
        if (!m.body.contains(list)) return;
        if (r.items.length === 0) { list.innerHTML = '<p class="empty">Eşleşen hammadde yok.</p>'; return; }
        list.dataset.cache = JSON.stringify(r.items);
        list.innerHTML = '<div class="table-wrap"><table class="tbl tbl-pl"><tbody>' +
          r.items.map((x) => `<tr class="pl-row" data-act="mat-pick" data-code="${escapeHtml(x.stockCode)}" tabindex="0"><td class="mono">${escapeHtml(x.stockCode)}</td><td class="trunc"${truncCell(x.name)}>${cellText(x.name)}</td><td class="num">${cellText(x.unit)}</td></tr>`).join('') +
          '</tbody></table></div>';
      } catch (err) {
        list.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
      }
    }, 300);

    function currentInput() {
      return { stockCode: dst.material?.stockCode, stockName: dst.material?.name, kg: parseInput(m.body.querySelector('[data-role="kg"]').value), note: m.body.querySelector('[data-role="note"]').value };
    }

    function previewHtml(p) {
      return (
        (p.writeEnabled
          ? '<p class="notice">Mikro\'ya gerçek yazma AÇIK: "Gönder" gerçekten fiş oluşturur ve kalıcı bir karantina kaydı açar.</p>'
          : '<p class="notice notice-sim">Mikro\'ya gerçek yazma şu an KAPALI (inceleme/onay aşaması): "Gönder" yine de kaydı oluşturur ama Mikro\'ya hiçbir şey gitmez, kayıt "aktarılamadı" görünür ve sonra yeniden denenebilir.</p>') +
        `<pre class="code-view">${escapeHtml(JSON.stringify(p.body, null, 2))}</pre>` +
        '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="send">Gönder</button></div>'
      );
    }

    m.body.addEventListener('input', (ev) => { if (ev.target.dataset.role === 'matQ') searchMaterials(ev.target.value); });
    m.body.addEventListener('click', async (ev) => {
      if (ev.target.closest('[data-act="mat-pick"]')) {
        const row = ev.target.closest('[data-act="mat-pick"]');
        const items = JSON.parse(m.body.querySelector('[data-role="matList"]').dataset.cache ?? '[]');
        const found = items.find((x) => x.stockCode === row.dataset.code);
        if (found) selectMaterial(found);
        return;
      }
      if (ev.target.closest('[data-act="mat-clear"]')) {
        dst.material = null;
        const res = m.body.querySelector('[data-role="matResult"]');
        res.hidden = true;
        res.innerHTML = '';
        return;
      }
      const err = m.body.querySelector('[data-role="err"]');
      if (ev.target.closest('[data-act="preview"]')) {
        err.hidden = true;
        if (!dst.material) { err.textContent = 'Önce hammadde seçin (arama sonuçlarından tıklayın).'; err.hidden = false; return; }
        try {
          // Merkez(1)->Karantina(5): backend/planning/product-depot.js MERKEZ_DEPO_NO / quarantine-depot.js
          // KARANTINA_DEPO_NO ile AYNI, sabit depo numaraları (gerçek `DEPOLAR` tablosundan, CLAUDE.md'de belgeli).
          // `POST /api/planning/material/quarantine` zaten bunları sunucuda sabit kullanır; bu yalnız önizleme.
          const p = await post('/api/planning/material/mikro/transfer-preview', { fromDepotNo: 1, toDepotNo: 5, ...currentInput() });
          m.body.querySelector('[data-role="preview"]').innerHTML = previewHtml(p);
        } catch (e) { err.textContent = e.message; err.hidden = false; }
        return;
      }
      const sendBtn = ev.target.closest('[data-act="send"]');
      if (sendBtn) {
        err.hidden = true;
        sendBtn.disabled = true;
        try {
          await post('/api/planning/material/quarantine', currentInput());
          m.close();
          await loadQuarantine();
        } catch (e) {
          m.body.querySelector('[data-role="preview"]').innerHTML += `<p class="notice notice-sim">${escapeHtml(e.message)} <small class="hint">Kayıt yine de oluşturuldu, "Karantina" listesinde "Yeniden dene…" ile tekrar denenebilir.</small></p>`;
          sendBtn.disabled = false;
          await loadQuarantine();
        }
      }
    });
  }

  /* --------------------------------------------------------------- fiş */
  /**
   * Mikro'ya girildi işaretle: tek ya da toplu. Varsayılan (kutu işaretli): her iş emri için ÖNCE Merkez
   * depodan ÇIKAN sarfiyat virman fişi GERÇEKTEN Mikro'ya GÖNDERİLİR, SONRA işaretlenir (2026-12-21, kullanıcı
   * isteği) — "Girildi…" artık "siz Mikro'ya elle girdikten sonra işaretleyin" demek DEĞİL. Kutu kapatılırsa
   * (hammadde ya da sarfiyat MİKTARI sistemin hesapladığından farklıysa, "Virman fişi kes (Mikro)…" ile zaten
   * doğru değerle ELLE gönderildiyse) eski, salt yerel davranışa döner: Mikro'ya hiçbir şey göndermeden yalnız
   * işaretler (çift gönderim olmasın diye).
   */
  function openMarkDialog(nos) {
    const single = nos.length === 1 ? st.data.rows.find((r) => r.no === nos[0]) : null;
    const m = openModal({ title: `Mikro sarfiyat fişi · ${nos.length} iş emri` });
    const rows = st.data.rows.filter((r) => nos.includes(r.no));
    const total = rows.reduce((a, r) => a + (r.kg ?? 0), 0);
    const BTN_GONDER = 'Virman fişini gönder ve işaretle';
    const BTN_YEREL = 'Yalnız girildi işaretle (Mikro\'ya gönderme)';
    m.body.innerHTML =
      `<p class="notice">Varsayılan: önce Merkez depodan <b>çıkan</b> sarfiyat virman fişi Mikro'ya GERÇEKTEN gönderilir, sonra iş emri işaretlenir (bir daha işaretlenemez — çift fiş olmasın). ` +
      `Hammadde ya da sarfiyat <b>farklıysa</b>, önce "Virman fişi kes (Mikro)…" ile doğru değerle elle gönderip, aşağıdaki kutuyu kapatarak yalnız işaretleyin. ` +
      `Toplam hesaplanan sarfiyat: <b>${kg(Math.round(total * 1000) / 1000)} kg</b> (${rows.map((r) => escapeHtml(r.no)).join(', ')}).</p>` +
      '<form autocomplete="off"><div class="fld-grid">' +
      '<label class="fld"><input type="checkbox" name="sendVirman" checked> <span>Virman fişini de gönder (Merkez depodan çıkan, Mikro\'ya GERÇEKTEN yazılır)</span></label>' +
      '<label class="fld"><span>Mikro evrak no (isteğe bağlı — boş = Mikro\'nun verdiği gerçek evrak no)</span><input name="docNo" maxlength="40"></label>' +
      (single ? `<label class="fld"><span>Fişe yazılan kg (boş = hesaplanan${single.kg == null ? '; brüt ağırlık yok: girin' : ''})</span><input name="kg" inputmode="decimal" placeholder="${single.kg == null ? '' : fmtDec(single.kg, 3)}"></label>` : '') +
      '<label class="fld pl-wide"><span>Not (isteğe bağlı)</span><input name="note" maxlength="200"></label></div>' +
      `<p class="notice notice-sim" data-role="err" hidden></p><div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">${BTN_GONDER}</button></div></form>`;
    const form = m.body.querySelector('form');
    const submitBtn = form.querySelector('[type="submit"]');
    form.elements.sendVirman.addEventListener('change', () => { submitBtn.textContent = form.elements.sendVirman.checked ? BTN_GONDER : BTN_YEREL; });
    form.elements.docNo.focus();
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const err = m.body.querySelector('[data-role="err"]');
      const btn = form.querySelector('[type="submit"]');
      err.hidden = true;
      btn.disabled = true;
      try {
        const r = await post('/api/planning/material/fis', {
          orders: nos, docNo: form.elements.docNo.value, note: form.elements.note.value, sendVirman: form.elements.sendVirman.checked,
          ...(single && form.elements.kg.value.trim() !== '' ? { kg: form.elements.kg.value } : {}),
        });
        st.selected.clear();
        await loadConsumption();
        if (r.failed && r.failed.length > 0) {
          // Kismi basari (bazisi virman gonderilemedi, BEKLIYOR kaldi) - hata FIRLATILMAZ, burada bilgi verilir;
          // formu TEKRAR gondermek (ayni nos ile) basarili olanlara "fis-exists" cikartir, bu yuzden pencere
          // yalniz "Kapat"a donusur - kalanlar listeden TEKRAR secilip yeniden denenir.
          err.innerHTML = `<b>${r.marked} iş emri işaretlendi, ${r.failed.length} iş emri BEKLİYOR kaldı</b> (virman gönderilemedi):<br>` +
            r.failed.map((f) => `${escapeHtml(f.no)}: ${escapeHtml(f.error)}`).join('<br>');
          err.hidden = false;
          [...form.elements].forEach((el) => { el.disabled = true; });
          btn.disabled = false;
          btn.type = 'button';
          btn.textContent = 'Kapat';
          btn.addEventListener('click', () => m.close(), { once: true });
        } else {
          m.close();
        }
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
        btn.disabled = false;
      }
    });
  }

  /**
   * "Gizlenenler" incelemesi: seçili tarih aralığındaki (st.from/to), gizlenmiş iş emirlerini listeler, tek tek ya
   * da toplu "Geri göster" ile sarfiyat/fiş listesine döndürür. İş emri KAYDI zaten hiç silinmedi — bu yalnız
   * `fis_excluded_at`'i temizler (bkz. backend/planning/planning.js#unhideConsumption).
   */
  function openHiddenConsumptionDialog() {
    const m = openModal({ title: 'Gizlenenler', wide: true });
    const draw = (rows) => {
      m.body.innerHTML = rows.length === 0 ? '<p class="empty">Bu aralıkta gizlenmiş iş emri yok.</p>' :
        `<div class="pl-bar"><button type="button" class="icon-btn btn-primary" data-act="unhide-all">Hepsini geri göster (${rows.length})</button></div>` +
        '<div class="table-wrap"><table class="tbl"><thead><tr><th>İş emri</th><th>Bitiş</th><th>Ürün</th><th>Hammadde</th><th class="num">Sarfiyat (kg)</th><th></th></tr></thead><tbody>' +
        rows.map((r) => `<tr data-no="${escapeHtml(r.no)}"><td class="mono"><b>${escapeHtml(r.no)}</b></td><td>${escapeHtml(dateTimeText(r.finishedAt))}</td>` +
          `<td class="prod-cell"><span class="mono">${escapeHtml(r.stockCode)}</span> <span class="prod-name"${truncCell(r.productName)}>${cellText(r.productName)}</span></td>` +
          `<td class="mono trunc-wide"${truncCell(r.material)}>${cellText(r.material)}</td><td class="num">${kg(r.kg)}</td>` +
          '<td><button type="button" class="icon-btn icon-btn-sm" data-act="unhide-one">Geri göster</button></td></tr>').join('') + '</tbody></table></div>';
    };
    const load = async () => {
      try { draw((await api(`/api/planning/material/consumption?${qs()}&hidden=1`)).rows); }
      catch (e) { m.body.innerHTML = `<p class="notice notice-sim">${escapeHtml(e.message)}</p>`; }
    };
    m.body.innerHTML = '<p class="hint">Yükleniyor…</p>';
    load();
    m.body.addEventListener('click', async (ev) => {
      const act = ev.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'unhide-one') {
        const no = ev.target.closest('tr[data-no]').dataset.no;
        try { await post('/api/planning/material/consumption/unhide', { orders: [no] }); await load(); await loadConsumption(); } catch (e) { window.alert(e.message); }
      } else if (act === 'unhide-all') {
        const nos = [...m.body.querySelectorAll('tr[data-no]')].map((tr) => tr.dataset.no);
        try { await post('/api/planning/material/consumption/unhide', { orders: nos }); await load(); await loadConsumption(); } catch (e) { window.alert(e.message); }
      }
    });
  }

  /* ------------------------------------- depolar arasi sevkiyat / sarfiyat (virman) fisi: Mikro YAZMA (G asamasi) */

  /**
   * Depolar arası sevkiyat ya da sarfiyat (virman) fişi penceresi: depo(lar) + hammadde (Mikro'dan canlı arama) +
   * kilo seçilir, "Önizle" ile gönderilecek tam içerik gösterilir (gerçek Mikro yazması `MIKRO_WRITE_ENABLED`
   * olmadan KAPALI — "Gönder" o zaman devre dışı kalır, sunucu da 409 ile reddeder).
   * @param {'transfer'|'virman'} kind
   * @param {{fromDepotNo?: number, toDepotNo?: number, depotNo?: number, stockQuery?: string, kg?: number, note?: string}} [initial]
   */
  function openStockMoveDialog(kind, initial = {}) {
    const isTransfer = kind === 'transfer';
    // Sayim sonrasi yakalama panelinden acildiysa (initial.catchupCutoffMs dolu): gonderim HER ZAMAN Merkez(1) +
    // Cikan'a gider (sunucu tarafinda sabit, bkz. material-catchup.js) - Depo/Yon secimlerini EDITLENEBILIR
    // birakmak yanlis bir izlenim verirdi (secse de secmese de ayni yere gidecekti), bu yuzden kilitli gosterilir.
    const catchupMode = !isTransfer && initial.catchupCutoffMs != null;
    const m = openModal({ title: isTransfer ? 'Depolar arası sevkiyat (Mikro)' : 'Sarfiyat (virman) fişi kes (Mikro)', wide: true });
    const dst = { depots: null, material: null };

    function fieldsHtml() {
      const depotOpt = (v) => dst.depots.map((d) => `<option value="${d.depotNo}"${String(d.depotNo) === String(v) ? ' selected' : ''}>${escapeHtml(d.name)} (${d.depotNo})</option>`).join('');
      return (
        '<form autocomplete="off"><div class="fld-grid">' +
        (isTransfer
          ? `<label class="fld"><span>Kaynak depo</span><select data-role="from"><option value="">Seçin…</option>${depotOpt(initial.fromDepotNo)}</select></label>` +
            `<label class="fld"><span>Hedef depo</span><select data-role="to"><option value="">Seçin…</option>${depotOpt(initial.toDepotNo)}</select></label>`
          : `<label class="fld"><span>Depo</span><select data-role="depot"${catchupMode ? ' disabled title="Sayım sonrası yakalama her zaman Merkez depoyu kullanır"' : ''}><option value="">Seçin…</option>${depotOpt(initial.depotNo)}</select></label>` +
            `<label class="fld"><span>Yön</span><select data-role="direction"${catchupMode ? ' disabled title="Sayım sonrası yakalama her zaman çıkan (sarfiyat) gönderir"' : ''}><option value="cikan"${(initial.direction ?? 'cikan') === 'cikan' ? ' selected' : ''}>Çıkan (sarfiyat)</option><option value="giren"${initial.direction === 'giren' ? ' selected' : ''}>Giren</option></select></label>`) +
        '<label class="fld pl-wide"><span>Hammadde (Mikro stok kodu)</span>' +
        `<input data-role="matQ" placeholder="Kod ya da ad ara…" value="${escapeHtml(initial.stockQuery ?? '')}" autocomplete="off"></label>` +
        '<div class="pl-pick-result" data-role="matResult" hidden></div><div data-role="matList"></div>' +
        `<label class="fld"><span>Kilo</span><input data-role="kg" inputmode="decimal" value="${initial.kg != null ? escapeHtml(String(initial.kg)) : ''}"></label>` +
        (!isTransfer && !catchupMode
          ? `<label class="fld"><span>Mikro belge no (isteğe bağlı — iş emri no yazılırsa Mikro'dan bakınca da görünür)</span><input data-role="belgeNo" maxlength="40" value="${escapeHtml(initial.belgeNo ?? '')}"></label>`
          : '') +
        (catchupMode
          ? '<label class="fld pl-wide"><span>Farklı bir hammadde ile mi gönderiyorsunuz? (opsiyonel)</span>' +
            '<input data-role="actualMaterial" placeholder="Gerçek/ikame stok kodu — boş bırakılırsa yukarıdaki hammadde ile gönderilir" autocomplete="off">' +
            '<small class="hint">Üretimde nominal hammadde yerine farklı bir kod kullanıldıysa (iş emrine hiç yazılmamış bir ikame), Mikro\'ya buraya yazdığınız GERÇEK kod gider; ekranda yine de yukarıdaki satırın altında "gönderildi" görünür.</small></label>' +
            '<div data-role="actualMatList"></div>'
          : '') +
        `<label class="fld pl-wide"><span>Not (isteğe bağlı)</span><input data-role="note" maxlength="200" value="${escapeHtml(initial.note ?? '')}"></label>` +
        '</div><p class="notice notice-sim" data-role="err" hidden></p>' +
        '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button>' +
        (isTransfer
          ? '<button type="button" class="icon-btn btn-primary" data-act="preview">Önizle</button>'
          : '<button type="button" class="icon-btn btn-primary" data-act="send">Gönder</button>') +
        '</div>' +
        '<div data-role="preview"></div></form>'
      );
    }

    function selectMaterial(mat) {
      dst.material = mat;
      const res = m.body.querySelector('[data-role="matResult"]');
      res.hidden = false;
      res.innerHTML = `${chip('ok', '✓', 'seçildi')} <span class="mono">${escapeHtml(mat.stockCode)}</span> · ${escapeHtml(mat.name)} <button type="button" class="icon-btn icon-btn-sm" data-act="mat-clear">Değiştir</button>`;
      m.body.querySelector('[data-role="matList"]').innerHTML = '';
      m.body.querySelector('[data-role="matQ"]').value = '';
    }

    const makeMatSearch = (listRole, pickAct) => debounce(async (q) => {
      const list = m.body.querySelector(`[data-role="${listRole}"]`);
      if (!list) return;
      if (q.trim() === '') { list.innerHTML = ''; return; }
      list.innerHTML = '<p class="empty">Aranıyor…</p>';
      try {
        const r = await api(`/api/planning/material/mikro/materials?${new URLSearchParams({ q, limit: 20 })}`);
        if (!m.body.contains(list)) return;
        if (r.items.length === 0) { list.innerHTML = '<p class="empty">Eşleşen hammadde yok.</p>'; return; }
        list.dataset.cache = JSON.stringify(r.items);
        list.innerHTML = '<div class="table-wrap"><table class="tbl tbl-pl"><tbody>' +
          r.items.map((x) => `<tr class="pl-row" data-act="${pickAct}" data-code="${escapeHtml(x.stockCode)}" tabindex="0"><td class="mono">${escapeHtml(x.stockCode)}</td><td class="trunc"${truncCell(x.name)}>${cellText(x.name)}</td><td class="num">${cellText(x.unit)}</td></tr>`).join('') +
          '</tbody></table></div>';
      } catch (err) {
        list.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
      }
    }, 300);
    const searchMaterials = makeMatSearch('matList', 'mat-pick');
    const searchActualMaterials = makeMatSearch('actualMatList', 'actual-mat-pick');

    function currentInput() {
      const kgVal = parseInput(m.body.querySelector('[data-role="kg"]').value);
      const note = m.body.querySelector('[data-role="note"]').value;
      const stockCode = dst.material?.stockCode;
      if (isTransfer) return { fromDepotNo: m.body.querySelector('[data-role="from"]').value, toDepotNo: m.body.querySelector('[data-role="to"]').value, stockCode, kg: kgVal, note };
      const belgeNo = m.body.querySelector('[data-role="belgeNo"]')?.value;
      return { depotNo: m.body.querySelector('[data-role="depot"]').value, direction: m.body.querySelector('[data-role="direction"]').value, stockCode, kg: kgVal, note, ...(belgeNo ? { belgeNo } : {}) };
    }

    function previewHtml(p) {
      return (
        (p.writeEnabled
          ? '<p class="notice">Mikro\'ya gerçek yazma AÇIK: "Gönder" gerçekten fiş oluşturur.</p>'
          : '<p class="notice notice-sim">Mikro\'ya gerçek yazma şu an KAPALI (inceleme/onay aşaması): bu yalnız önizlemedir, hiçbir şey gönderilmiyor.</p>') +
        '<p class="hint">Bazı alanlar (evrak tipi/tip/cins, seri, tutar) gerçek Mikro verisinden gözlenen bir örüntüye dayanıyor; göndermeden önce yönetici ile kontrol edin.</p>' +
        `<pre class="code-view">${escapeHtml(JSON.stringify(p.body, null, 2))}</pre>` +
        (kind === 'virman' ? '<p class="hint">Not: bu gönderim, "Sarfiyat ve fiş" sekmesindeki eski "elle girildi" işaretini DEĞİŞTİRMEZ; istenirse orayı da ayrıca işaretleyin.</p>' : '') +
        `<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="send"${p.writeEnabled ? '' : ' disabled title="Mikro yazma kapalı"'}>Gönder</button></div>`
      );
    }

    async function loadDepots() {
      try {
        const r = await api('/api/planning/material/mikro/depots');
        dst.depots = r.items;
        m.body.innerHTML = fieldsHtml();
        if (initial.stockQuery) {
          selectMaterial({ stockCode: initial.stockQuery, name: initial.stockQuery, unit: '' });
        }
      } catch (err) {
        m.body.innerHTML = `<p class="notice notice-sim">Depo listesi alınamadı: ${escapeHtml(err.message)}</p>`;
      }
    }

    m.body.innerHTML = '<p class="empty">Depo listesi yükleniyor…</p>';
    m.body.addEventListener('input', (ev) => {
      if (ev.target.dataset.role === 'matQ') searchMaterials(ev.target.value);
      else if (ev.target.dataset.role === 'actualMaterial') searchActualMaterials(ev.target.value);
    });
    m.body.addEventListener('click', async (ev) => {
      if (ev.target.closest('[data-act="mat-pick"]')) {
        const row = ev.target.closest('[data-act="mat-pick"]');
        const items = JSON.parse(m.body.querySelector('[data-role="matList"]').dataset.cache ?? '[]');
        const found = items.find((x) => x.stockCode === row.dataset.code);
        if (found) selectMaterial(found);
        return;
      }
      if (ev.target.closest('[data-act="actual-mat-pick"]')) {
        const row = ev.target.closest('[data-act="actual-mat-pick"]');
        const inp = m.body.querySelector('[data-role="actualMaterial"]');
        if (inp) inp.value = row.dataset.code;
        const list = m.body.querySelector('[data-role="actualMatList"]');
        if (list) list.innerHTML = '';
        return;
      }
      if (ev.target.closest('[data-act="mat-clear"]')) {
        dst.material = null;
        const res = m.body.querySelector('[data-role="matResult"]');
        res.hidden = true;
        res.innerHTML = '';
        return;
      }
      const err = m.body.querySelector('[data-role="err"]');
      if (ev.target.closest('[data-act="preview"]')) {
        err.hidden = true;
        if (!dst.material) { err.textContent = 'Önce hammadde seçin (arama sonuçlarından tıklayın).'; err.hidden = false; return; }
        try {
          const url = isTransfer ? '/api/planning/material/mikro/transfer-preview' : '/api/planning/material/mikro/virman-preview';
          const p = await post(url, currentInput());
          m.body.querySelector('[data-role="preview"]').innerHTML = previewHtml(p);
        } catch (e) { err.textContent = e.message; err.hidden = false; }
        return;
      }
      const sendBtn = ev.target.closest('[data-act="send"]');
      if (sendBtn) {
        err.hidden = true;
        if (!dst.material) { err.textContent = 'Önce hammadde seçin (arama sonuçlarından tıklayın).'; err.hidden = false; return; }
        sendBtn.disabled = true;
        try {
          // "Sayım sonrası yakalama" panelinden (catchupCutoffMs dolu) açıldıysa AYRI, TAKİP EDİLEN bir uca gider
          // (material-catchup.js) — bu hammadde+sayım için GÖNDERİLEN kg kaydedilir, bir sonraki "Hesapla" bunu
          // "Kalan (kg)"dan düşer (aynı hammaddeyi yanlışlıkla ikinci kez göndermek engellenmiş olur).
          if (!isTransfer && initial.catchupCutoffMs != null) {
            const { kg: kgVal, note } = currentInput();
            const actualMaterial = m.body.querySelector('[data-role="actualMaterial"]')?.value?.trim() || undefined;
            await post('/api/planning/material/catch-up/virman-send', { cutoffMs: initial.catchupCutoffMs, material: dst.material.stockCode, kg: kgVal, note, actualMaterial });
            await loadCatchUp();
          } else {
            const url = isTransfer ? '/api/planning/material/mikro/transfer-send' : '/api/planning/material/mikro/virman-send';
            await post(url, currentInput());
          }
          m.body.querySelector('[data-role="preview"]').innerHTML = '<p class="notice">Gönderildi.</p>';
        } catch (e) {
          err.textContent = e.message;
          err.hidden = false;
          sendBtn.disabled = false;
        }
      }
    });
    loadDepots();
  }

  /**
   * "Eşleşmeyen gönderimleri bul (Mikro'dan)" (2026-12-15, kullanıcı isteği): Mikro'da GERÇEKTEN gönderilmiş ama
   * bu sayımın defterine hiç yazılmamış virman kayıtlarını (kg'a göre) bulur — sayım anı değişmişken ya da
   * hammadde değiştirilerek gönderilmişken olur. Hiçbir aday otomatik uygulanmaz: kullanıcı TOPLU olarak gözden
   * geçirip TEK "Tümünü onayla" ile onaylar (kullanıcının kendi tercihi: tek tek değil, toplu). Belirsiz olanlar
   * (birden fazla aday) yalnız BİLGİ olarak gösterilir, elle çözülmesi gerekir.
   */
  function openReconcileDialog() {
    const m = openModal({ title: "Eşleşmeyen gönderimleri bul (Mikro'dan)", wide: true });
    const cutoffMs = st.catchUp?.cutoffMs;
    let found = null;

    function render() {
      if (!found) return '<p class="empty">Yükleniyor…</p>';
      const parts = ['<p class="hint">Mikro\'da GERÇEKTEN gönderilmiş ama bu sayımın defterine hiç yazılmamış virman kayıtları, kg\'a göre eşleştirildi — ' +
        '"sayım anı" değişmişken ya da hammadde değiştirilerek (ikame) gönderilmişken olur. Hiçbiri Mikro\'ya YENİDEN gitmez, yalnız kendi takip defterimiz düzelir.</p>'];
      if (found.candidates.length === 0) {
        parts.push('<p class="empty">Eşleşmeyen bir gönderim bulunamadı.</p>');
      } else {
        parts.push(
          '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Hammadde (nominal)</th><th>Gönderilen kod</th><th class="num">Kg</th><th>Evrak</th></tr></thead><tbody>' +
          found.candidates.map((c) => `<tr><td class="mono">${escapeHtml(c.nominalMaterial)}</td>` +
            `<td class="mono">${c.sentMaterial ? escapeHtml(c.sentMaterial) : '<span class="hint">(aynı kod)</span>'}</td>` +
            `<td class="num">${kg(c.kg)}</td><td class="mono">${escapeHtml(c.evrakSeri)}-${escapeHtml(c.evrakSira)}</td></tr>`).join('') +
          '</tbody></table></div>' +
          `<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="apply-all">Tümünü onayla (${found.candidates.length})</button></div>`,
        );
      }
      if (found.ambiguousSends.length > 0) {
        parts.push('<h4 class="sub">Belirsiz gönderimler (birden fazla satırla eşleşiyor — elle çözülmeli, otomatik eklenmedi)</h4>' +
          '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Gönderilen kod</th><th class="num">Kg</th><th>Evrak</th><th>Olası satırlar</th></tr></thead><tbody>' +
          found.ambiguousSends.map((s) => `<tr><td class="mono">${escapeHtml(s.material)}</td><td class="num">${kg(s.kg)}</td>` +
            `<td class="mono">${escapeHtml(s.evrakSeri)}-${escapeHtml(s.evrakSira)}</td><td>${s.candidateMaterials.map((x) => escapeHtml(x)).join(', ')}</td></tr>`).join('') +
          '</tbody></table></div>');
      }
      if (found.ambiguousRows.length > 0) {
        parts.push('<h4 class="sub">Belirsiz satırlar (birden fazla gönderimle eşleşiyor — elle çözülmeli, otomatik eklenmedi)</h4>' +
          '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Hammadde</th><th class="num">Kalan (kg)</th><th>Olası gönderimler</th></tr></thead><tbody>' +
          found.ambiguousRows.map((rr) => `<tr><td class="mono">${escapeHtml(rr.nominalMaterial)}</td><td class="num">${kg(rr.nominalKg)}</td>` +
            `<td>${rr.candidateSends.map((s) => `${escapeHtml(s.material)} (${escapeHtml(s.evrakSeri)}-${escapeHtml(s.evrakSira)})`).join(', ')}</td></tr>`).join('') +
          '</tbody></table></div>');
      }
      return parts.join('');
    }

    async function load() {
      m.body.innerHTML = "<p class=\"empty\">Mikro'dan okunuyor…</p>";
      try {
        found = await api(`/api/planning/material/catch-up/reconcile?cutoffMs=${cutoffMs}`);
        m.body.innerHTML = render();
      } catch (err) {
        m.body.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
      }
    }

    m.body.addEventListener('click', async (ev) => {
      if (!ev.target.closest('[data-act="apply-all"]')) return;
      const btn = ev.target.closest('[data-act="apply-all"]');
      btn.disabled = true;
      try {
        const r = await post('/api/planning/material/catch-up/reconcile', { cutoffMs, matches: found.candidates });
        m.close();
        await loadCatchUp();
        window.alert(`${r.applied} eşleşme kaydedildi${r.skipped > 0 ? ` (${r.skipped} zaten kayıtlıydı, atlandı)` : ''}.`);
      } catch (err) {
        window.alert(err.message);
        btn.disabled = false;
      }
    });
    load();
  }

  /* -------------------------------------------------------------- olaylar */
  async function show(view) {
    st.view = view;
    setViewButtons();
    $('body').innerHTML = '<p class="empty">Yükleniyor…</p>';
    if (view === 'sarfiyat') await loadConsumption();
    else if (view === 'stok') await loadStock();
    else if (view === 'sayim') await loadSayim();
    else if (view === 'karantina') await loadQuarantine();
    else await loadNeed();
  }

  host.onclick = async (ev) => {
    const view = ev.target.closest('[data-view]')?.dataset.view;
    if (view) { await show(view); return; }
    const preset = ev.target.closest('[data-preset]')?.dataset.preset;
    if (preset) {
      const p = PRESETS.find((x) => x.key === preset);
      [st.from, st.to] = p.range(new Date());
      st.preset = preset;
      await loadConsumption();
      return;
    }
    if (st.view === 'sayim') {
      const row = ev.target.closest('.pl-row[data-id]');
      if (row && !ev.target.closest('[data-act]')) { openStockCountBatchDialog(Number(row.dataset.id), loadSayim); return; }
    }
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const no = ev.target.closest('tr[data-no]')?.dataset.no;
    if (act === 'transfer-dialog') openStockMoveDialog('transfer', {});
    else if (act === 'hammadde-mikro-refresh') runMikroRefresh({ onDone: () => { showMikroStatus(host); show(st.view); } });
    else if (act === 'catchup-calc') await loadCatchUp();
    else if (act === 'reconcile-dialog') openReconcileDialog();
    else if (act === 'sayim-upload') openStockCountUploadDialog(loadSayim);
    else if (act === 'sayim-sil') {
      const btn = ev.target.closest('[data-act="sayim-sil"]');
      const id = btn.dataset.id;
      if (!window.confirm(`"${btn.dataset.name || 'bu sayım'}" dosyası (${btn.dataset.total} satır) KALICI olarak silinsin mi? Mikro'ya hiçbir şey yazılmadı; bu yalnız bu listeden/taslaklardan siler.`)) return;
      try { await api(`/api/planning/material/stock-count/${id}`, { method: 'DELETE' }); await loadSayim(); }
      catch (e) { window.alert(e.message); }
    }
    else if (act === 'virman-dialog') {
      const btn = ev.target.closest('[data-act="virman-dialog"]');
      const kgAttr = btn.dataset.kg;
      const cutoffAttr = btn.dataset.catchupCutoff;
      const catchupCutoffMs = cutoffAttr === '' || cutoffAttr == null ? undefined : Number(cutoffAttr);
      openStockMoveDialog('virman', {
        stockQuery: btn.dataset.material, kg: kgAttr === '' || kgAttr == null ? undefined : Number(kgAttr), note: no ? `İş emri ${no} sarfiyatı` : '',
        belgeNo: no || undefined, // Mikro'nun "Belge No" alanı: hangi iş emrinden geldiği Mikro'dan da görülebilsin diye (2026-12-21)
        depotNo: catchupCutoffMs != null ? 1 : undefined, // Merkez: yalnız catch-up'tan açılınca ön-seçili + kilitli (bkz. fieldsHtml catchupMode)
        // "Sayım sonrası yakalama" panelinden açıldıysa: gönderim bu hammadde+sayım için TAKİP EDİLİR (material-catchup.js) -
        // normal/genel "Sarfiyat (virman) fişi kes" düğmesinden (bu alan hiç verilmez) FARKLI, ayrı bir gönderim ucu kullanılır.
        catchupCutoffMs,
      });
    } else if (act === 'mark-one') openMarkDialog([no]);
    else if (act === 'mark') openMarkDialog([...st.selected]);
    else if (act === 'select-pending') { st.selected = new Set(st.data.rows.filter((r) => r.fis.status !== 'girildi').map((r) => r.no)); $('body').innerHTML = consumptionHtml(); }
    else if (act === 'select-none') { st.selected.clear(); $('body').innerHTML = consumptionHtml(); }
    else if (act === 'undo') {
      if (!window.confirm(`${no} için "Mikro fişi girildi" işareti geri alınsın mı? (Mikro'daki fişi silmez; yalnız bu ekrandaki işareti kaldırır.)`)) return;
      try { await post('/api/planning/material/fis/undo', { orders: [no] }); await loadConsumption(); } catch (e) { window.alert(e.message); }
    } else if (act === 'hide-one') {
      if (!window.confirm(`${no} bu sarfiyat/fiş listesinden gizlensin mi? (İş emri, kasa/kart, ölçümler vb. SİLİNMEZ — yalnız bu rapordan ve "Fişi bekleyenlerin hepsini seç"ten çıkar; "Gizlenenler" ile geri getirilebilir.)`)) return;
      try { await post('/api/planning/material/consumption/hide', { orders: [no] }); st.selected.delete(no); await loadConsumption(); } catch (e) { window.alert(e.message); }
    } else if (act === 'hide-selected') {
      if (!window.confirm(`Seçilen ${st.selected.size} iş emri bu sarfiyat/fiş listesinden gizlensin mi? (İş emirleri SİLİNMEZ — yalnız bu rapordan çıkar; "Gizlenenler" ile geri getirilebilir.)`)) return;
      try { await post('/api/planning/material/consumption/hide', { orders: [...st.selected] }); st.selected.clear(); await loadConsumption(); } catch (e) { window.alert(e.message); }
    } else if (act === 'show-hidden') openHiddenConsumptionDialog();
    else if (act === 'q-transfer-dialog') openMaterialQuarantineDialog();
    else if (act === 'q-retry' || act === 'q-return' || act === 'q-delete') {
      const id = ev.target.closest('tr[data-id]')?.dataset.id;
      if (!id) return;
      if (act === 'q-retry') {
        try { await post(`/api/planning/material/quarantine/${id}/retry-transfer`, {}); await loadQuarantine(); } catch (e) { window.alert(e.message); }
      } else if (act === 'q-return') {
        if (!window.confirm('Bu hammadde Karantina depodan sarf (stok virman, çıkan) fişiyle TAMAMEN düşülecek — Mikro\'nun defterinden çıkar, GERİ ALINAMAZ. Tedarikçiye gerçekten iade edildiyse onaylayın.')) return;
        try { await post(`/api/planning/material/quarantine/${id}/return`, {}); await loadQuarantine(); } catch (e) { window.alert(e.message); }
      } else {
        if (!window.confirm('Bu kayıt silinsin mi? (Yalnız bu listedeki kaydı siler; Mikro\'da gerçekleşmiş bir hareket varsa onu DEĞİŞTİRMEZ.)')) return;
        try { await api(`/api/planning/material/quarantine/${id}`, { method: 'DELETE' }); await loadQuarantine(); } catch (e) { window.alert(e.message); }
      }
    }
  };
  host.onchange = async (ev) => {
    const role = ev.target.dataset?.role;
    if (role === 'only-short') { // istemci tarafı süzgeç, yeni istek yok
      st.onlyShort = ev.target.checked;
      $('body').innerHTML = needHtml();
      host.querySelector('[data-role="only-short"]')?.focus();
    } else if (role === 'from' || role === 'to') {
      if (role === 'from') st.from = ev.target.value; else st.to = ev.target.value;
      st.preset = '';
      if (st.from && st.to) await loadConsumption();
    } else if (role === 'fis') { st.fis = ev.target.value; await loadConsumption(); }
    else if (role === 'pick') {
      const no = ev.target.closest('tr[data-no]').dataset.no;
      if (ev.target.checked) st.selected.add(no); else st.selected.delete(no);
      const btn = host.querySelector('[data-act="mark"]');
      if (btn) { btn.disabled = st.selected.size === 0; btn.textContent = `Seçilenleri Mikro'ya girildi işaretle (${st.selected.size})…`; }
    }
  };

  await show('sarfiyat');
}
