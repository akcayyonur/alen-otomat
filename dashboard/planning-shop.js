/**
 * Planlama > Tezgah başı: fabrika bilgisayarındaki OPERATÖR ekranı (ortak hesap) ve yönetici için aynı görünüm.
 *
 * Tezgah başına bir kart: canlı durum, ÇALIŞAN PROGRAM (iş emri bağlı olmasa da: ne zamandır, kaç parça, hangi ürün; iş emri yukarıdan "İş emrini bağla" ile bağlanır), üretimdeki iş emri ve ilerlemesi, "İş emrini düzenle" (ilk onay rapor no, ölçülen net gramaj...), sırada bekleyen iş emirleri ("Başlat"), "Bitir" ve
 * duruş nedenleri. Duruşun SÜRESİ telemetriden gelir; operatör yalnız NEDENİ seçer (dakika yazmaz). Bir duruş birden çok nedene bölünebilir.
 * Ürün tanıtım kartı (tek adım): kasa dolunca usta iş emrinde "Ürün tanıtım kartı bas" der, kartı kasaya atıp kasayı paketlemeye yollar
 * (kart numarasını sistem verir; iş emri bittikten sonra da basılabilir). Kesin adet Paketleme bölümünde girilir.
 * Büyük dokunmatik düğmeler (tablet gelince aynı ekran). Veri 10 sn'de bir tazelenir.
 */
import { escapeHtml, stateOf } from './format.js';
import { api, post } from './lib-common.js';
import { del, cellText, fmtNum, fmtDec, openModal, chip, debounce, rememberedPerson, rememberPerson, canWrite, isAdminRole, sectionClosed, truncCell, woStatusChip, DASH } from './planning-common.js';
import { openStartDialog, openFinishDialog, openEditFieldsDialog, openPauseDialog, openResumeDialog, openSampleStartDialog, sampleChip } from './planning-production.js';
import { openCrateCard, openIssueCard } from './planning-card.js';
import { openMeasureDialog, openMeasureReport } from './planning-measure.js';
import { openWorkOrderForm } from './planning-wo-form.js';
import { createFirstApproval } from './planning-approvals.js';
import { handleSecondPassAction } from './planning-second-pass.js';
import { openShopSetup } from './planning-setup-card.js';

const REFRESH_MS = 10_000;
const pad = (n) => String(n).padStart(2, '0');
const hm = (ms) => new Date(ms).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', hour12: false });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
/** Bugün değilse gün ile birlikte. */
const when = (ms) => (sameDay(ms, Date.now()) ? hm(ms) : `${new Date(ms).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' })} ${hm(ms)}`);
const dur = (ms) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} sa ${pad(m % 60)} dk` : `${m} dk`;
};
/** ms -> <input type="datetime-local"> değeri (yerel). */
const localDt = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const STATE_NOUN = Object.freeze({ IDLE: 'boşta', ALARM: 'alarm', OFF: 'kapalı' });
/** Programın hangi ürüne ait sayıldığı: eşleme kesin, diğerleri kural önerisi. */
const PRODUCT_HOW = Object.freeze({ esleme: 'programla eşli', kod: 'stok koduyla tanındı', 'musteri-kodu': 'müşteri ürün koduyla tanındı', ad: 'ürün adıyla tanındı, öneri' });

/* ============================================================ ana ekran */

/** @param {HTMLElement} host */
export async function renderShop(host) {
  const token = Symbol('shop');
  host.__shopToken = token;
  host.innerHTML =
    '<p class="hint" data-role="info">Yükleniyor…</p><div class="shop-grid" data-role="grid"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);
  let last = '';
  let data = null;
  const readOnly = !canWrite('tezgahbasi'); // yalniz okuyabilen rol: her şeyi görür, hiçbir şeyi değiştiremez (sunucu da reddeder)

  /** Üretimdeki iş emrinin GKK ve ilk onay numaraları (ustaların iş emrine yazdığı). */
  function refsBlock(a) {
    const approval = a.firstApprovalNo
      ? `<b class="mono">${escapeHtml(a.firstApprovalNo)}</b>`
      : (readOnly ? '<span class="is-null">yok</span>' : '<span class="is-null">alınmadı</span>');
    const g = a.gkkCheck ?? {};
    const eski = a.gkkReportNo && g.known === false ? ` ${chip('bad', '▲', g.current ? `listede yok, güncel: ${g.current}` : 'GKK listesinde yok')}` : '';
    return `<p class="hint shop-refs">GKK rapor no: ${a.gkkReportNo ? `<b class="mono">${escapeHtml(a.gkkReportNo)}</b>${eski}` : '<span class="is-null">yok</span>'}` +
      ` · İlk onay: ${approval}${a.material ? ` · hammadde <span class="mono">${escapeHtml(a.material)}</span>` : ''}</p>`;
  }

  /** Takım-uç-pens "Ayar bilgisi" düğmesi: çalışan programla ya da iş emrinin ürün koduyla. */
  const setupBtn = (attr, value, label = 'Ayar bilgisi') => (value
    ? `<button type="button" class="icon-btn shop-btn" data-act="setup" data-${attr}="${escapeHtml(value)}" title="Bu programda hangi yuvaya hangi takım, uç ve pens takılır">${label}</button>`
    : ''); // ürün kodu olmayan numune iş emrinde aranacak bir şey yok

  /** Numune iş emri satırı: "Numune S000001" rozeti + müşteri; normal iş emrinde boş. */
  const sampleLine = (x) => (x.sampleId == null ? '' : `<p class="shop-sample">${sampleChip(x)}${x.customer ? ` <b>${escapeHtml(x.customer)}</b>` : ''}</p>`);

  /** Üretimdeki iş emrinin kart satırı: basılan kart sayısı, son kart ve "Ürün tanıtım kartı bas". */
  function cardBlock(a) {
    const c = a.cards ?? { count: 0, last: null };
    const info = c.last
      ? `${fmtNum(c.count)} kart basıldı · son <b class="mono">${escapeHtml(c.last.cardNo)}</b> (${escapeHtml(when(c.last.at))})`
      : 'Bu iş emri için henüz kart basılmadı';
    const legacy = a.crate ? ` · açık kasa <span class="mono">${escapeHtml(a.crate.cardNo)}</span> (kart basılınca kapanır)` : '';
    const ms = a.measure ?? { rows: 0, last: null };
    const msInfo = ms.rows === 0 ? 'Ölçü kontrolü: ölçüler henüz tanımlı değil' : ms.last ? `Son ölçü ${when(ms.last)} (${escapeHtml(dur(data.now - ms.last))} önce)` : 'Ölçü kontrolü: henüz ölçüm girilmedi';
    const formBtn = `<button type="button" class="icon-btn shop-btn" data-act="wo-form" data-no="${escapeHtml(a.no)}" title="İş emri formu ve teknik resimler">İş emri formu</button>`;
    if (readOnly) {
      return `<div class="shop-crate"><p class="hint">${info}</p><p class="hint">${msInfo}</p>` +
        `<div class="shop-actions">${formBtn}${setupBtn('stock', a.stockCode)}<button type="button" class="icon-btn shop-btn" data-act="measure-report" data-no="${escapeHtml(a.no)}">Ölçü raporu</button>` +
        `${c.last ? `<button type="button" class="icon-btn shop-btn" data-act="crate-card" data-id="${c.last.id}">Son kartı göster</button>` : ''}</div></div>`;
    }
    return `<div class="shop-crate"><p class="hint">${info}${legacy}</p><p class="hint">${msInfo}</p>` +
      `<div class="shop-actions">${formBtn}${setupBtn('stock', a.stockCode)}<button type="button" class="icon-btn shop-btn" data-act="measure" data-no="${escapeHtml(a.no)}">Ölçü kontrolü</button>` +
      `<button type="button" class="icon-btn shop-btn" data-act="measure-report" data-no="${escapeHtml(a.no)}">Ölçü raporu</button>` +
      `<button type="button" class="icon-btn shop-btn btn-primary" data-act="card-issue" data-no="${escapeHtml(a.no)}">Ürün tanıtım kartı bas</button>` +
      `${c.last ? `<button type="button" class="icon-btn shop-btn" data-act="crate-card" data-id="${c.last.id}">Son kartı yeniden yazdır</button>` : ''}</div></div>`;
  }

  /** Tezgahta SU AN calisan program (is emri baglanmasa da): ad, ne zamandir, kac parca, hangi urun; is emri bagliysa capraz denetim. */
  function programBlock(m) {
    const p = m.program;
    if (!p || p.state === 'veri-yok') return '<p class="hint shop-program">Çalışan program bilinmiyor: tezgahtan veri gelmiyor.</p>';
    if (p.state === 'program-yok') return '<p class="hint shop-program">Çalışan program okunamıyor.</p>';
    const since = p.startedAt ? ` · <b>${escapeHtml(dur(data.now - p.startedAt))}</b>'dır (${escapeHtml(when(p.startedAt))}'den beri)` : '';
    const parts = p.parts != null ? ` · <b>${fmtNum(p.parts)}</b> parça${p.approx ? ' (yaklaşık)' : ''}` : '';
    const sub = p.subProgram ? ` · alt program <span class="mono">${escapeHtml(p.subProgram)}</span>` : '';
    const product = p.product
      ? `Ürün: <b class="mono">${escapeHtml(p.product.stockCode)}</b> ${cellText(p.product.name)} <span class="hint">(${escapeHtml(PRODUCT_HOW[p.product.how] ?? p.product.how)})</span>`
      : p.ambiguous.length ? `Ürün belirsiz: birden çok ürün bu koda uyuyor (${escapeHtml(p.ambiguous.join(', '))}); Program eşleme sekmesinden eşleyin.`
      : 'Ürün tanınmadı: Program eşleme sekmesinden eşleyin.';
    const mismatch = p.mismatch ? ` ${chip('bad', '▲', 'program başka ürüne ait')} <span class="hint">bağlı iş emri ${escapeHtml(p.mismatch.woStockCode)}</span>` : '';
    return `<div class="shop-program"><p><span aria-hidden="true">▶</span> Çalışan program: <b class="mono">${escapeHtml(p.name)}</b>${sub}${since}${parts}</p><p class="hint">${product}${mismatch}</p>` +
      `<div class="shop-actions">${setupBtn('program', p.name)}</div></div>`;
  }

  /** İş emri bağlı değilken: çalışan programa uyan bekleyen iş emirleri; "İş emrini bağla" sayımı programın başladığı andan başlatır. */
  function waitingBlock(m) {
    const w = m.program?.waiting ?? [];
    if (w.length === 0) return '';
    const start = m.program.startedAt;
    return '<p class="hint">Bu programa uyan bekleyen iş emirleri:</p><ul class="shop-planned">' + w.map((x) =>
      `<li><span><b class="mono">${escapeHtml(x.no)}</b> · <span class="mono">${escapeHtml(x.stockCode)}</span> · hedef ${fmtNum(x.targetQty)}` +
      `${x.machineId && x.machineId !== m.id ? ` · <span class="hint">${escapeHtml(x.machineId)} için planlı</span>` : ''}<br><span class="shop-prod">${cellText(x.productName)}</span></span>` +
      `<span class="shop-li-actions">${setupBtn('stock', x.stockCode, 'Ayar')}<button type="button" class="icon-btn shop-btn" data-act="wo-form" data-no="${escapeHtml(x.no)}" title="İş emri formu ve teknik resimler">Form</button>` +
      (readOnly ? '' : `<button type="button" class="icon-btn shop-btn btn-primary" data-act="bind" data-no="${escapeHtml(x.no)}"${start ? ` data-start="${start}"` : ''} data-program="${escapeHtml(m.program.name)}" title="Üretim sayımı programın başladığı andan itibaren (en fazla 72 saat geriye) yapılır">İş emrini bağla</button>`) + '</span></li>').join('') + '</ul>';
  }

  /**
   * İkinci geçiş (tak-çıkar): bitmiş bir iş emrinde aynı tezgahta aynı parçaların ikinci kez (diğer tarafının)
   * işlenmesini izler — `second-pass.js` ile AYNI kavram, Ürün Tanıtım Kartı'ndaki "Ek işlem var mı?"
   * (yıkama/kurutma/tavlama) ile KARIŞTIRILMASIN. Uyuşmazlık (mismatch) burada KALICI bir "▲" çipiyle gösterilir
   * (tek seferlik bir alert() değil, kart her tazelendiğinde — 10 sn'de bir — görünmeye devam eder).
   */
  function secondPassBlock(f) {
    const sp = f.secondPass;
    if (sp?.status === 'acik') {
      return `<p class="hint">İkinci geçiş (tak-çıkar): <b>${fmtNum(sp.countedQty)} adet</b> (canlı sayılıyor)${sp.note ? ` · ${escapeHtml(sp.note)}` : ''}</p>` +
        (readOnly ? '' : `<div class="shop-actions"><button type="button" class="icon-btn shop-btn btn-primary" data-act="sp-finish" data-id="${sp.id}">İkinci geçişi tamamla…</button>` +
          `<button type="button" class="icon-btn shop-btn" data-act="sp-cancel" data-id="${sp.id}">İptal…</button></div>`);
    }
    const badge = sp?.status === 'tamamlandi'
      ? `<p class="hint">${sp.mismatch
        ? chip('bad', '▲', `ikinci geçiş ${fmtNum(sp.countedQty)} adet — asıl üretilenle (${fmtNum(sp.asilUretilen)}) UYUŞMUYOR`)
        : chip('ok', '✓', `ikinci geçiş tamamlandı: ${fmtNum(sp.countedQty)} adet`)}</p>`
      : '';
    return badge + (readOnly ? '' : `<div class="shop-actions"><button type="button" class="icon-btn shop-btn" data-act="sp-start" data-no="${escapeHtml(f.no)}">İkinci geçiş (tak-çıkar) başlat…</button></div>`);
  }

  function cardHtml(m) {
    const live = m.live;
    const info = stateOf(live?.connected ? live.state : 'NO_DATA');
    const stateChip = `<span class="chip chip-${info.cls === 'run' ? 'ok' : info.cls === 'alarm' ? 'bad' : info.cls === 'idle' ? 'info' : 'none'}"><span aria-hidden="true">${info.icon}</span> ${escapeHtml(info.label)}</span>`;
    let body;
    if (m.active) {
      const a = m.active;
      const over = a.produced > a.targetQty;
      body =
        sampleLine(a) +
        `<p class="shop-wo"><b class="mono">${escapeHtml(a.no)}</b> · <span class="mono">${cellText(a.stockCode)}</span><br><span class="shop-prod">${cellText(a.productName)}</span></p>` +
        `<div class="pl-meter" role="img" aria-label="${fmtNum(a.produced)} / ${fmtNum(a.targetQty)} adet"><span class="${over ? 'is-over' : ''}" style="width:${Math.min(100, a.pct ?? 0)}%"></span></div>` +
        `<p class="pl-meter-t"><b>${fmtNum(a.produced)} / ${fmtNum(a.targetQty)} adet</b> · %${fmtDec(a.pct ?? 0, 0)}${a.remaining > 0 ? ` · kalan ${fmtNum(a.remaining)}` : ''}</p>` +
        // termin durumu IKI AYRI hal, birbirini DISLAR: "gecti" (kirmizi, termin tarihi coktan gecmis - eta hesaplanamasa bile) daha agir, "riskli" (turuncu, henuz gecmedi ama mevcut hizla +1 gun asilacak)
        `<p class="hint">başlangıç ${escapeHtml(when(a.startedAt))}${a.eta ? ` · tahmini bitiş ${escapeHtml(when(a.eta.ms))}` : ''}${a.overdue ? ` ${chip('bad', '✕', 'termini geçmiş')}` : a.eta?.lateRisk ? ` ${chip('warn', '◔', 'termin riski')}` : ''}${a.warnings > 0 ? ` ${chip('info', '▲', `${a.warnings} uyarı`)}` : ''}</p>` +
        refsBlock(a) +
        cardBlock(a) +
        (readOnly ? '' : `<div class="shop-actions"><button type="button" class="icon-btn shop-btn" data-act="edit-wo" data-no="${escapeHtml(a.no)}" title="İlk onay rapor no, ölçülen net gramaj, GKK rapor no...">İş emrini düzenle</button>` +
          `<button type="button" class="icon-btn shop-btn" data-act="approval-new" data-no="${escapeHtml(a.no)}" title="İlk parça ölçülüp onaylanınca sıradaki ilk onay numarasını verir">İlk onay numarası al</button>` +
          (isAdminRole() ? `<button type="button" class="icon-btn shop-btn" data-act="reassign" data-no="${escapeHtml(a.no)}" data-machine="${escapeHtml(m.id)}" title="Yanlışlıkla bu tezgaha bağlanmışsa doğru tezgaha taşır (yalnız yönetici)">Tezgahı düzelt…</button>` : '') +
          `<button type="button" class="icon-btn shop-btn" data-act="pause" data-no="${escapeHtml(a.no)}" title="Acil bir siparis icin tezgahi serbest birakir; adet duraklama anina kadar dondurulur">Duraklat…</button>` +
          `<button type="button" class="icon-btn shop-btn btn-primary" data-act="finish" data-no="${escapeHtml(a.no)}">${a.sampleId != null ? 'Numuneyi bitir' : 'İş emrini bitir'}</button></div>`);
    } else {
      const running = m.program?.state === 'calisiyor';
      const shown = new Set((m.program?.waiting ?? []).map((x) => x.no));
      const planned = m.planned.filter((x) => !shown.has(x.no)); // bagla listesinde zaten gosterilenler tekrarlanmaz
      body =
        `<p class="hint shop-none">${running ? '<b>İş emri bağlı değil.</b> Program çalışıyor; üretim, iş emri bağlanınca programın başladığı andan (en fazla 72 saat) geriye dönük sayılır.' : 'Bu tezgahta üretimde iş emri yok.'}</p>` +
        // Duraklatilmis (ara verilmis) bir is emri varsa - tezgah SERBEST olsa bile (baska is emri bekliyor/baslatilabilir
        // olsa bile) - bu BAGIMSIZ olarak gosterilir: tezgah ayni anda hem bos/baska ise acik hem duraklamis bir isi bekliyor olabilir.
        (m.paused
          ? `<div class="shop-crate">${sampleLine(m.paused)}<p class="hint">${chip('warn', '⏸', 'duraklatıldı')} <b class="mono">${escapeHtml(m.paused.no)}</b> · <b>${fmtNum(m.paused.produced)}</b> / ${fmtNum(m.paused.targetQty)} adet` +
            `${m.paused.pausedAt ? ` · ${escapeHtml(when(m.paused.pausedAt))}'den beri` : ''}${m.paused.pauseReason ? ` · ${escapeHtml(m.paused.pauseReason)}` : ''}</p>` +
            (readOnly ? '' : `<div class="shop-actions"><button type="button" class="icon-btn shop-btn btn-primary" data-act="resume" data-no="${escapeHtml(m.paused.no)}">Devam ettir…</button>` +
              `<button type="button" class="icon-btn shop-btn" data-act="card-issue" data-no="${escapeHtml(m.paused.no)}">Ürün tanıtım kartı bas</button></div>`) + '</div>'
          : '') +
        waitingBlock(m) +
        // Son kasa iş emri bittikten sonra da dolabilir: son 24 saatte biten iş emri için kart basılabilir.
        (m.finished
          ? `<div class="shop-crate">${sampleLine(m.finished)}<p class="hint">Son biten iş emri: <b class="mono">${escapeHtml(m.finished.no)}</b> · <span class="mono">${cellText(m.finished.stockCode)}</span> (${escapeHtml(when(m.finished.finishedAt))})</p>` +
            `<div class="shop-actions"><button type="button" class="icon-btn shop-btn" data-act="wo-form" data-no="${escapeHtml(m.finished.no)}">İş emri formu</button>` +
            (readOnly ? '' : `<button type="button" class="icon-btn shop-btn" data-act="card-issue" data-no="${escapeHtml(m.finished.no)}">Ürün tanıtım kartı bas</button>`) + '</div>' +
            secondPassBlock(m.finished) + '</div>'
          : '') +
        (planned.length
          ? `<ul class="shop-planned">${planned.slice(0, 3).map((w) =>
            `<li><span><b class="mono">${escapeHtml(w.no)}</b> · <span class="mono">${escapeHtml(w.stockCode)}</span> · hedef ${fmtNum(w.targetQty)}<br><span class="shop-prod">${cellText(w.productName)}</span></span>` +
            `<span class="shop-li-actions">${setupBtn('stock', w.stockCode, 'Ayar')}<button type="button" class="icon-btn shop-btn" data-act="wo-form" data-no="${escapeHtml(w.no)}" title="İş emri formu ve teknik resimler">Form</button>` +
            (readOnly ? '' : `<button type="button" class="icon-btn shop-btn btn-primary" data-act="start" data-no="${escapeHtml(w.no)}">Başlat</button>`) + '</span></li>').join('')}</ul>`
          : (shown.size > 0 ? '' : '<p class="hint">Bu tezgaha atanmış bekleyen iş emri yok.</p>')) +
        (readOnly ? '' : '<div class="shop-actions"><button type="button" class="icon-btn shop-btn" data-act="pick">Başka iş emri başlat…</button></div>' +
          '<div class="shop-actions"><button type="button" class="icon-btn shop-btn" data-act="pick-sample">Numune formu başlat…</button></div>');
    }
    const s = m.stops;
    const stopBtn = s.pending > 0
      ? `<button type="button" class="icon-btn shop-btn shop-stopbtn is-warn" data-act="stops"><span aria-hidden="true">▲</span> ${s.pending} duruşun nedeni ${readOnly ? 'girilmemiş' : 'bekliyor'} (${escapeHtml(dur(s.pendingMs))})</button>`
      : '<button type="button" class="icon-btn shop-btn shop-stopbtn" data-act="stops">Duruşlar</button>';
    const ongoing = s.ongoing != null ? `<p class="hint shop-ongoing"><span aria-hidden="true">❙❙</span> Şu an duruyor: ${escapeHtml(dur(data.now - s.ongoing))} (${escapeHtml(hm(s.ongoing))}'den beri)</p>` : '';
    return `<article class="shop-card${m.active ? ' is-running' : ''}" data-machine="${escapeHtml(m.id)}">` +
      `<header class="shop-head"><div><h3>${escapeHtml(m.name)}</h3><span class="mono hint">${escapeHtml(m.id)}</span></div>${stateChip}</header>` +
      `${programBlock(m)}${ongoing}${body}${stopBtn}</article>`;
  }

  function draw() {
    const key = JSON.stringify(data.machines);
    $('info').textContent = `Her ${REFRESH_MS / 1000} sn'de bir tazelenir · ${data.minStopMinutes} dk'dan uzun duruşların nedeni sorulur${sectionClosed('paketleme') ? '' : ` · paketleme bekleyen kasa: ${data.packing?.waiting ?? 0}`} · son güncelleme ${new Date(data.now).toLocaleTimeString('tr-TR', { hour12: false })}`;
    if (key === last) return; // değişmediyse yeniden çizme (düğmeler/odak yerinde kalsın)
    last = key;
    $('grid').innerHTML = data.machines.map(cardHtml).join('');
  }

  async function load() {
    try {
      data = await api('/api/planning/shop/overview');
      draw();
    } catch (err) {
      $('info').textContent = `Alınamadı: ${err.message}`;
    }
  }

  const refresh = () => load();
  host.onclick = async (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const machine = btn.closest('.shop-card')?.dataset.machine;
    const act = btn.dataset.act;
    if (act === 'start') openStartDialog(btn.dataset.no, refresh, { machineId: machine });
    else if (act === 'bind') {
      const at = Number(btn.dataset.start) || null;
      openStartDialog(btn.dataset.no, refresh, {
        machineId: machine, startAt: at,
        startNote: at ? `Tezgahta çalışan program ${btn.dataset.program}, ${when(at)} itibarıyla çalışıyor.` : '',
      });
    }
    else if (act === 'finish') openFinishDialog(btn.dataset.no, refresh);
    else if (act === 'pause') openPauseDialog(btn.dataset.no, refresh);
    else if (act === 'resume') openResumeDialog(btn.dataset.no, refresh);
    else if (act === 'edit-wo') openEditFieldsDialog(btn.dataset.no, refresh);
    else if (act === 'pick') openPicker(machine, refresh);
    else if (act === 'pick-sample') openSamplePicker(machine, data.machines.find((x) => x.id === machine)?.name ?? '', refresh);
    else if (act === 'setup') openShopSetup({ machineId: machine, program: btn.dataset.program, stockCode: btn.dataset.stock });
    else if (act === 'stops') openStopsDialog(machine, data.machines.find((x) => x.id === machine)?.name ?? machine, refresh, { readOnly });
    else if (act === 'card-issue') openIssueCard(btn.dataset.no, refresh);
    else if (act === 'measure') openMeasureDialog(btn.dataset.no, refresh);
    else if (act === 'measure-report') openMeasureReport(btn.dataset.no);
    else if (act === 'wo-form') openWorkOrderForm(btn.dataset.no);
    else if (act === 'approval-new') createFirstApproval(btn.dataset.no, refresh);
    else if (act === 'crate-card') openCrateCard(Number(btn.dataset.id));
    else if (act === 'reassign') openReassignDialog(btn.dataset.no, btn.dataset.machine, data.machines, refresh);
    else if (act?.startsWith('sp-')) await handleSecondPassAction(act, btn.dataset.id, { no: btn.dataset.no }, refresh);
  };

  await load();
  const timer = setInterval(() => {
    if (host.__shopToken !== token || !host.isConnected) { clearInterval(timer); return; }
    load();
  }, REFRESH_MS);
}

/**
 * Yanlışlıkla yanlış tezgaha bağlanmış (üretimdeki) iş emrini doğru tezgaha taşır. Eski tezgahtaki sayım
 * kaybolur (sunucu uyarı döner); yeni tezgahta sayım şimdiden yeniden başlar.
 */
function openReassignDialog(no, currentId, machines, onDone) {
  const secenekler = machines.filter((x) => x.id !== currentId);
  const m = openModal({ title: `Tezgahı düzelt · ${no}` });
  m.body.innerHTML =
    `<p class="notice notice-sim">Bu iş emri şu an <b class="mono">${escapeHtml(currentId)}</b> tezgahında üretimde görünüyor. Yanlışlıkla bu tezgaha bağlandıysa doğru tezgahı seçin: ` +
    `<b>${escapeHtml(currentId)} tezgahındaki sayım kaybolur</b>, doğru tezgahta sayım şimdiden yeniden başlar.</p>` +
    '<form autocomplete="off"><label class="fld"><span>Doğru tezgah</span><select name="machineId">' +
    secenekler.map((x) => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.id)}${x.name && x.name !== x.id ? ` · ${escapeHtml(x.name)}` : ''}</option>`).join('') +
    '</select></label>' +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    '<div class="dt-actions"><button type="button" class="icon-btn" data-act="cancel">Vazgeç</button><button type="submit" class="icon-btn btn-primary">Tezgahı düzelt</button></div></form>';
  const form = m.body.querySelector('form');
  m.body.querySelector('[data-act="cancel"]').addEventListener('click', m.close);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const target = form.elements.machineId.value;
    if (!window.confirm(`${no} iş emri ${currentId} → ${target} tezgahına taşınsın mı? ${currentId}'teki sayım kaybolur.`)) return;
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    try {
      const r = await post(`/api/planning/work-orders/${encodeURIComponent(no)}/reassign-machine`, { machineId: target });
      m.close();
      if (r.warnings?.length) window.alert(r.warnings.join('\n'));
      onDone();
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/* ===================================================== başka iş emri seç */

/** Bu tezgahta başlatmak için bekleyen (planlandı), devam ettirmek için duraklatılmış bir iş emri seç. */
function openPicker(machineId, onDone) {
  const m = openModal({ title: `Bu tezgahta başlatılacak iş emri · ${machineId}`, wide: true });
  m.body.innerHTML =
    '<div class="pl-bar"><input type="search" class="pl-search" data-role="q" placeholder="İş emri no, ürün ya da müşteri sipariş no…" aria-label="İş emri ara" autocomplete="off"></div>' +
    '<div class="table-wrap" data-role="list"></div>';
  const list = m.body.querySelector('[data-role="list"]');
  let seq = 0;
  async function load() {
    const my = ++seq;
    const q = m.body.querySelector('[data-role="q"]').value.trim();
    try {
      // samples=0: numune iş emirleri buradan seçilmez, yalnız "Numune formu başlat…" ile
      const [paused, planned] = await Promise.all(['duraklatildi', 'planlandi'].map((status) =>
        api(`/api/planning/work-orders?${new URLSearchParams({ status, q, limit: 50, samples: 0 })}`)));
      if (my !== seq) return;
      const items = [...paused.items, ...planned.items];
      // duraklatılmışlar önce: ikon + etiket ve varsa duraklatma notu
      const pausedMark = (w) => {
        if (w.status !== 'duraklatildi') return '';
        const reason = w.pauses?.at(-1)?.reason;
        return `<br>${woStatusChip(w.status)}${reason ? ` <small class="hint">${escapeHtml(reason)}</small>` : ''}`;
      };
      list.innerHTML = items.length === 0 ? '<p class="empty">Bekleyen ya da duraklatılmış iş emri yok.</p>' :
        '<table class="tbl tbl-pl"><thead><tr><th>İş emri no</th><th>Ürün kodu</th><th>Ürün adı</th><th>Müşteri kodu</th><th class="num">Hedef</th><th>Tezgah</th></tr></thead><tbody>' + items.map((w) =>
          `<tr class="pl-row" data-no="${escapeHtml(w.no)}" data-status="${escapeHtml(w.status)}" tabindex="0"><td class="mono"><b>${escapeHtml(w.no)}</b>${pausedMark(w)}</td><td class="mono">${escapeHtml(w.stockCode)}</td>` +
          `<td class="trunc"${truncCell(w.productName)}>${cellText(w.productName)}</td><td class="mono">${cellText(w.customerCode)}</td>` +
          `<td class="num">${fmtNum(w.targetQty)}</td><td class="mono">${escapeHtml(w.machineId)}</td></tr>`).join('') + '</tbody></table>';
    } catch (err) {
      list.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
    }
  }
  const search = debounce(load, 250);
  m.body.addEventListener('input', (ev) => { if (ev.target.dataset?.role === 'q') search(); });
  const pick = (ev) => {
    const row = ev.target.closest('.pl-row');
    if (!row) return;
    m.close();
    const open = row.dataset.status === 'duraklatildi' ? openResumeDialog : openStartDialog;
    open(row.dataset.no, onDone, { machineId });
  };
  list.addEventListener('click', pick);
  list.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') pick(ev); });
  m.body.querySelector('[data-role="q"]').focus();
  load();
}

/* ===================================================== numune formu seç */

/** Numune formunu bu tezgahta üretmek için seç (liste sunucudan sıralı gelir: bu tezgaha yazılanlar önce). */
function openSamplePicker(machineId, machineName, onDone) {
  const m = openModal({ title: `Bu tezgahta başlatılacak numune formu · ${machineId}`, wide: true });
  m.body.innerHTML =
    '<div class="pl-bar"><input type="search" class="pl-search pl-search-big" data-role="q" placeholder="Numune kodu, müşteri ya da ürün…" aria-label="Numune formu ara" autocomplete="off"></div>' +
    '<div class="table-wrap" data-role="list"><p class="empty">Yükleniyor…</p></div>';
  const list = m.body.querySelector('[data-role="list"]');
  let seq = 0;
  let items = [];

  const marks = (s) => [
    s.machineId === machineId ? chip('info', '★', 'bu tezgaha yazılmış') : '',
    s.woStatus === 'bitti' ? chip('ok', '✓', 'daha önce üretildi') : s.woStatus && s.woStatus !== 'iptal' ? woStatusChip(s.woStatus) : '',
  ].filter(Boolean).join(' ');
  const product = (s) => (s.stockCode || s.productName
    ? `${s.stockCode ? `<span class="mono"><b>${escapeHtml(s.stockCode)}</b></span> ` : ''}${s.productName ? `<span class="shop-prod">${escapeHtml(s.productName)}</span>` : ''}`
    : DASH);

  async function load() {
    const my = ++seq;
    const q = m.body.querySelector('[data-role="q"]').value.trim();
    try {
      const r = await api(`/api/planning/shop/samples?${new URLSearchParams({ machine: machineId, q })}`);
      if (my !== seq) return;
      items = r.items;
      list.innerHTML = items.length === 0
        ? `<p class="empty">${q ? 'Eşleşen numune formu yok.' : 'Numune formu yok.'} Numune formları Planlama &gt; Numune takip ekranında açılır.</p>`
        : '<table class="tbl tbl-pl pl-touch-rows"><thead><tr><th>Numune</th><th>Müşteri</th><th>Ürün</th><th>Numune adedi</th><th></th></tr></thead><tbody>' + items.map((s, i) =>
          `<tr class="pl-row" data-i="${i}" tabindex="0"><td class="mono"><b>${escapeHtml(s.code)}</b></td><td>${cellText(s.customer)}</td>` +
          `<td>${product(s)}</td><td>${cellText(s.sampleQty)}</td><td>${marks(s)}</td></tr>`).join('') + '</tbody></table>';
    } catch (err) {
      if (my !== seq) return;
      items = [];
      list.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
    }
  }
  const search = debounce(load, 250);
  m.body.addEventListener('input', (ev) => { if (ev.target.dataset?.role === 'q') search(); });
  const pick = (ev) => {
    const row = ev.target.closest('.pl-row');
    const sample = row ? items[Number(row.dataset.i)] : null;
    if (!sample) return;
    m.close();
    openSampleStartDialog(sample, { machineId, machineName }, onDone);
  };
  list.addEventListener('click', pick);
  list.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); pick(ev); } });
  m.body.querySelector('[data-role="q"]').focus();
  load();
}

/* ============================================================ duruşlar */

let codesCache = null;
async function codes() {
  codesCache ??= await api('/api/planning/downtime-codes');
  return codesCache;
}

/** Bir tezgahın son 24 saatteki ölçülmüş duruşları; her biri için neden seç / kaldır. */
export async function openStopsDialog(machineId, name, onChanged = () => {}, { readOnly = false } = {}) {
  const m = openModal({ title: `Duruşlar · ${name}`, wide: true });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let r;
  try {
    r = await api(`/api/planning/shop/stops?${new URLSearchParams({ machine: machineId, hours: 24 })}`);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }

  function draw() {
    const stops = r.stops;
    m.body.innerHTML =
      `<p class="hint">Son 24 saatte ${r.minStopMinutes} dakikadan uzun ${stops.length} duruş. Süre tezgahtan ölçülür${readOnly ? '; nedenleri fabrika ekranında ustalar girer' : '; siz yalnız nedenini seçersiniz. Bir duruşu birden çok nedene bölebilirsiniz (ör. 40 dk çubuk değişimi + 20 dk ayarcı bekleme)'}.</p>` +
      (stops.length === 0 ? '<p class="empty">Nedeni sorulacak duruş yok.</p>' : stops.map((s, i) => {
        const parts = Object.entries(s.states).map(([k, v]) => `${STATE_NOUN[k] ?? k} ${dur(v)}`).join(' · ');
        const info = stateOf(s.dominant);
        return `<section class="stop${s.answered ? ' is-answered' : ''}" data-i="${i}">` +
          `<header class="stop-head"><b>${escapeHtml(when(s.from))} – ${s.ongoing ? 'şimdi' : escapeHtml(hm(s.to))}</b> · ${escapeHtml(dur(s.durationMs))} ` +
          `<span class="chip chip-${s.dominant === 'ALARM' ? 'bad' : 'info'}"><span aria-hidden="true">${info.icon}</span> ${escapeHtml(parts)}</span>` +
          `${s.ongoing ? ` ${chip('info', '❙❙', 'şu an sürüyor')}` : ''}</header>` +
          (s.reasons.length ? `<ul class="stop-reasons">${s.reasons.map((x) =>
            `<li><span class="chip chip-ok"><span aria-hidden="true">✓</span> <b>${escapeHtml(x.code)}</b> ${escapeHtml(x.name ?? '')}</span> <span class="hint">${escapeHtml(hm(x.from))}–${escapeHtml(hm(x.to))} (${escapeHtml(dur(x.to - x.from))})${x.person ? ` · ${escapeHtml(x.person)}` : ''}${x.note ? ` · ${escapeHtml(x.note)}` : ''}</span> ` +
            (readOnly ? '' : `<button type="button" class="icon-btn icon-btn-sm" data-act="remove" data-id="${x.id}">Kaldır</button>`) + '</li>').join('')}</ul>` : '') +
          (s.answered ? '' : `<p class="stop-open"><span aria-hidden="true">▲</span> Nedeni belirsiz: <b>${escapeHtml(dur(s.uncoveredMs))}</b> ` +
            (readOnly ? '' : `<button type="button" class="icon-btn shop-btn btn-primary" data-act="reason" data-i="${i}">Neden seç…</button>`) + '</p>') +
          '</section>';
      }).join(''));
  }

  async function reload() {
    r = await api(`/api/planning/shop/stops?${new URLSearchParams({ machine: machineId, hours: 24 })}`);
    draw();
    onChanged();
  }

  m.body.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn || readOnly) return;
    if (btn.dataset.act === 'reason') {
      const stop = r.stops[Number(btn.dataset.i)];
      openReasonPicker(machineId, stop, reload);
    } else if (btn.dataset.act === 'remove') {
      btn.disabled = true;
      try { await del(`/api/planning/shop/downtime-reasons/${btn.dataset.id}`); await reload(); } catch (e) { btn.disabled = false; window.alert(e.message); }
    }
  });
  draw();
}

/** İki adım: kod seç (büyük düğmeler, gruplu) -> süre/not/kişi -> kaydet. */
async function openReasonPicker(machineId, stop, onSaved) {
  const m = openModal({ title: 'Duruş nedeni seç' });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let cfg;
  try {
    cfg = await codes();
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  const gap = stop.uncovered[0] ?? { from: stop.from, to: stop.to };
  const st = { tab: 'sik' };

  function pickStep() {
    const tabs = [{ id: 'sik', label: 'Sık kullanılanlar' }, ...cfg.groups.map((g) => ({ id: g.id, label: g.label }))];
    const list = st.tab === 'sik' ? cfg.codes.filter((c) => c.frequent) : cfg.codes.filter((c) => c.group === st.tab);
    m.body.innerHTML =
      `<p class="hint">${escapeHtml(when(gap.from))} – ${escapeHtml(hm(gap.to))} (${escapeHtml(dur(gap.to - gap.from))}) için neden:</p>` +
      `<div class="seg shop-tabs" role="group" aria-label="Neden grupları">${tabs.map((t) =>
        `<button type="button" data-tab="${t.id}" aria-pressed="${t.id === st.tab}"${t.id === st.tab ? ' class="is-on"' : ''}>${escapeHtml(t.label)}</button>`).join('')}</div>` +
      `<div class="shop-codes">${list.map((c) =>
        `<button type="button" class="shop-code" data-code="${escapeHtml(c.code)}"><b class="mono">${escapeHtml(c.code)}</b><span>${escapeHtml(c.name)}</span></button>`).join('')}</div>`;
  }

  function formStep(code) {
    m.body.innerHTML =
      `<p class="notice"><b class="mono">${escapeHtml(code.code)}</b> · ${escapeHtml(code.name)}</p>` +
      '<form autocomplete="off"><div class="fld-grid">' +
      `<label class="fld fld-touch"><span>Başlangıç</span><input name="from" type="datetime-local" value="${localDt(gap.from)}"></label>` +
      `<label class="fld fld-touch"><span>Bitiş</span><input name="to" type="datetime-local" value="${localDt(gap.to)}"></label>` +
      '<label class="fld fld-touch"><span>Yapan kişi (isteğe bağlı)</span><input name="person" maxlength="60"></label>' +
      '<label class="fld fld-touch"><span>Not (isteğe bağlı)</span><input name="note" maxlength="200"></label></div>' +
      '<p class="hint">Süre tezgahtan ölçüldü; yalnız duruşun bir kısmı bu nedenle ise bitişi öne çekin, kalan kısım için sonra başka neden seçersiniz.</p>' +
      '<p class="notice notice-sim" data-role="err" hidden></p>' +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="back">Geri</button><button type="submit" class="icon-btn btn-primary">Kaydet</button></div></form>';
    const form = m.body.querySelector('form');
    form.elements.person.value = rememberedPerson();
    const dirty = new Set();
    form.addEventListener('input', (ev) => { if (ev.target.name === 'from' || ev.target.name === 'to') dirty.add(ev.target.name); });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const err = m.body.querySelector('[data-role="err"]');
      const btn = form.querySelector('[type="submit"]');
      err.hidden = true;
      btn.disabled = true;
      // dokunulmamış saatler tam (saniyeli) değerleriyle gider: dakikaya yuvarlama durus sınırını aşmasın
      const from = dirty.has('from') ? new Date(form.elements.from.value).getTime() : gap.from;
      const to = dirty.has('to') ? new Date(form.elements.to.value).getTime() : gap.to;
      try {
        rememberPerson(form.elements.person.value);
        await post('/api/planning/shop/downtime-reasons', { machineId, from, to, code: code.code, person: form.elements.person.value, note: form.elements.note.value });
        m.close();
        await onSaved();
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
        btn.disabled = false;
      }
    });
  }

  m.body.addEventListener('click', (ev) => {
    const tab = ev.target.closest('[data-tab]')?.dataset.tab;
    if (tab) { st.tab = tab; pickStep(); return; }
    const code = ev.target.closest('[data-code]')?.dataset.code;
    if (code) { formStep(cfg.codes.find((c) => c.code === code)); return; }
    if (ev.target.closest('[data-act="back"]')) pickStep();
  });
  pickStep();
}
