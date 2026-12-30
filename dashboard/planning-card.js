/**
 * Ürün Tanıtım Kartı ve iş emrindeki kart/kasa listesi.
 *
 * AKIŞ (tek adım): makine üretti, ürün kasaya doldu; usta o üretimin iş emrine girer ve BİR kart bastırır, kartı kasaya atıp kasayı
 * paketlemeye yollar. Kartı SİSTEM basar (kendi numarasıyla, düz kâğıda) ve iş emrine bağlıdır. Kart bir TABLO'dur:
 *   ALEN ÜRÜN KODU · MÜŞTERİ ÜRÜN KODU · TARİH · MAKİNA NO · İŞ EMRİ NO · GKK RAPOR NO · İLK ONAY NO   (+ küçük KART NO: paketleme kartı bununla bulur)
 * İLK ONAY NO iş emrinin "ilk onay rapor no" alanından gelir (İlk onay numarası al akışıyla yazılır); burada yalnız gösterilir, bu pencereden değişmez.
 * Her basış bir KASA kaydıdır: o kasaya girdiğini tahmin ettiğimiz adet (önceki karttan bu yana tezgahın saydığı) ve tezgah sayacı arka planda
 * tutulur; kartta MİKTAR YOK. Kesin adet paketlemede girilir (Paketleme bölümü). Ret/hurda sistemde tutulmaz.
 * İŞLEM İŞARETLERİ: kartta YIKAMA / KURUTMA / TAVLAMA satırları vardır, her birinde iki kutu ("gidecek" ve "yapıldı"); kartı basarken usta tikler,
 * işaretler kasa kaydıyla saklanır ve kartta basılır.
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import { cellText, fmtNum, dateTimeText, openModal, chip, rememberedPerson, sectionClosed, printModal } from './planning-common.js';
import { openMeasureSheet } from './planning-measure.js';

/** Kartın işlem satırları (backend/planning/card-steps.js ile AYNI liste; `card-steps.test.js` eşitliği sınar). */
export const CARD_STEPS = Object.freeze([
  Object.freeze({ key: 'wash', label: 'YIKAMA', to: 'Yıkamaya gidecek', done: 'Yıkandı' }),
  Object.freeze({ key: 'dry', label: 'KURUTMA', to: 'Kurutmaya gidecek', done: 'Kurutuldu' }),
  Object.freeze({ key: 'anneal', label: 'TAVLAMA', to: 'Tavlamaya gidecek', done: 'Tavlandı' }),
]);
const emptySteps = () => Object.fromEntries(CARD_STEPS.flatMap((s) => [[`${s.key}To`, false], [`${s.key}Done`, false]]));

/**
 * "Hata sebebi / Yeniden işlem adedi / Hurda adedi" alan üçlüsü — kart basma formunda (henüz kaydedilmemiş `st`
 * state'i) ve "Sorun bildir/düzenle…" penceresinde (var olan kasa kaydı) AYNI üç alan, yalnız değer kaynağı
 * farklı; ikisi de bu fonksiyonu çağırır (2026-11-26, kod incelemesinde bulunan tekrarı gidermek için çıkarıldı).
 * @param {{issueReason?: string|null, reworkQty?: string|number|null, scrapQty?: string|number|null}} values
 */
function issueFieldsHtml(values) {
  const v = (x) => (x == null ? '' : String(x));
  return (
    `<label class="fld"><span>Hata sebebi</span><textarea name="issueReason" maxlength="300" rows="2">${escapeHtml(v(values.issueReason))}</textarea></label>` +
    `<label class="fld"><span>Yeniden işlem adedi</span><input name="reworkQty" type="number" min="0" step="1" value="${escapeHtml(v(values.reworkQty))}"></label>` +
    `<label class="fld"><span>Hurda adedi</span><input name="scrapQty" type="number" min="0" step="1" value="${escapeHtml(v(values.scrapQty))}"></label>`
  );
}

/** İşaretli kutuların okunur metni ("Yıkamaya gidecek · Kurutuldu"); hiçbiri işaretli değilse boş. */
export const stepsText = (steps) => (steps ? CARD_STEPS.flatMap((s) => [steps[`${s.key}To`] ? s.to : null, steps[`${s.key}Done`] ? s.done : null]).filter(Boolean).join(' · ') : '');

/** Tablo hücresi için işaretli işlemler (metin; renge bağlı değil). */
export const stepsCell = (steps, reject = false) => {
  const t = [reject ? 'RET' : '', stepsText(steps)].filter(Boolean).join(' · ');
  return t ? `<span class="hint" style="margin:0">${escapeHtml(t)}</span>` : '<span class="is-null">—</span>';
};

const plain = (v) => (v === null || v === undefined ? '' : String(v));
const sign = (n) => (n === null || n === undefined ? '' : n > 0 ? `+${fmtNum(n)}` : fmtNum(n));
const dateText = (ms) => new Date(ms).toLocaleDateString('tr-TR');

/** Kasa durum rozeti (ikon + etiket). */
export const crateStateChip = (state) => ({
  acik: chip('info', '▶', 'açık'),
  kapali: chip('none', '◔', 'paketleme bekliyor'),
  paketlendi: chip('ok', '✓', 'paketlendi'),
  ret: chip('bad', '▲', 'ret: paketlemeye gitmez'),
  iptal: chip('bad', '✕', 'iptal'),
}[state] ?? chip('none', '?', String(state)));

/** Küçük uyarı listesi (planning-production.js'e bağımlı olmamak için burada). */
const warningsList = (list) => (list?.length ? `<ul class="pl-warns">${list.map((x) => `<li class="notice">${escapeHtml(x)}</li>`).join('')}</ul>` : '');

/** Kartın işlem satırları: her satırda iki kutu (gidecek / yapıldı); işaretli kutuda ✓ var, boş kutu çerçeveli (siyah-beyaz baskıda da ayırt edilir). */
function stepRows(steps) {
  const opt = (label, on) => `<span class="pl-c-opt" role="img" aria-label="${escapeHtml(label)}: ${on ? 'işaretli' : 'işaretsiz'}"><i class="pl-c-box${on ? ' is-on' : ''}" aria-hidden="true"></i>${escapeHtml(label)}</span>`;
  return CARD_STEPS.map((s) => `<tr class="pl-c-step"><th scope="row">${s.label}</th><td>${opt(s.to, steps[`${s.key}To`])}${opt(s.done, steps[`${s.key}Done`])}</td></tr>`).join('');
}

/** "ÜRÜN RET" kutusu: ret edilen kasa PAKETLEMEYE GİTMEZ (tekrar işleme ya da hurdaya ayrılır); kartta açıkça yazar. */
function rejectRow(on) {
  const label = 'Ürün ret edildi (paketlemeye gitmez)';
  return `<tr class="pl-c-step pl-c-reject${on ? ' is-on' : ''}"><th scope="row">ÜRÜN RET</th><td><span class="pl-c-opt" role="img" aria-label="${label}: ${on ? 'işaretli' : 'işaretsiz'}">` +
    `<i class="pl-c-box${on ? ' is-on' : ''}" aria-hidden="true"></i>${label}</span></td></tr>`;
}

/**
 * Kart: 7 alanlı tablo + 3 işlem satırı (yıkama, kurutma, tavlama) + ÜRÜN RET kutusu + problem olduğunda yazılan
 * 3 alan (hata sebebi, yeniden işlem adedi, hurda adedi; 2026-11-24, kullanıcı isteği — boşsa boş satır olarak basılır,
 * usta sorunu daha sonra "Sorun bildir/düzenle…" ile de kaydedebilir). `cardNo` yoksa (önizleme) "basılınca verilir" yazılır.
 * @param {{cardNo?: string|null, stockCode?: string|null, customerCode?: string|null, machineId?: string|null, woNo?: string|null,
 *          gkkReportNo?: string|null, firstApprovalNo?: string|null, issuedAt?: number|null, closedAt?: number|null, state?: string,
 *          issueReason?: string|null, reworkQty?: number|null, scrapQty?: number|null}} c
 */
export function cardHtml(c) {
  const machineNo = (/(\d+)\s*$/.exec(c.machineId ?? '') ?? [])[1];
  const when = c.issuedAt ?? c.closedAt ?? Date.now();
  const row = (label, value, cls = '') => `<tr><th scope="row">${label}</th><td class="${cls}">${value === '' || value == null ? '&nbsp;' : escapeHtml(value)}</td></tr>`;
  return (
    '<div class="pl-card">' +
    `<div class="pl-c-head"><div class="pl-c-title">ÜRÜN TANITIM KARTI</div><div class="pl-c-no"><span class="pl-c-label">KART NO:</span> <b>${c.cardNo ? escapeHtml(c.cardNo) : '<i class="pl-c-pending">basılınca verilir</i>'}</b></div></div>` +
    '<table class="pl-c-table"><tbody>' +
    row('ALEN ÜRÜN KODU', plain(c.stockCode)) +
    row('MÜŞTERİ ÜRÜN KODU', plain(c.customerCode)) +
    row('TARİH', dateText(when)) +
    row('MAKİNA NO', machineNo ? String(Number(machineNo)) : plain(c.machineId)) +
    row('İŞ EMRİ NO', plain(c.woNo)) +
    row('GKK RAPOR NO', plain(c.gkkReportNo), 'pl-c-gkk') +
    row('İLK ONAY NO', plain(c.firstApprovalNo)) +
    stepRows(c.steps ?? emptySteps()) +
    rejectRow(!!c.reject) +
    row('HATA SEBEBİ', plain(c.issueReason)) +
    row('YENİDEN İŞLEM ADEDİ', c.reworkQty == null ? '' : plain(c.reworkQty)) +
    row('HURDA ADEDİ', c.scrapQty == null ? '' : plain(c.scrapQty)) +
    '</tbody></table>' +
    `<p class="pl-c-foot">EYS.FR.001 · Sistemden basıldı ${escapeHtml(new Date(when).toLocaleString('tr-TR', { hour12: false }))}${c.state === 'iptal' ? ' · İPTAL EDİLDİ' : ''}</p>` +
    '</div>'
  );
}

/** Tarayıcının yazdır penceresini açar (yalnız kart basılır; A5 dikey). Ortak `printModal()` (planning-common.js) ile AYNI. */
const printNow = printModal;

/**
 * ÜRÜN TANITIM KARTI BAS: iş emrinin kartını önizler; "Kartı oluştur ve yazdır" ile kasa kaydı + kart numarası verilir ve yazdırma açılır.
 * Önizleme aşamasında sunucuya HİÇBİR ŞEY yazılmaz (yanlışlıkla dokunma kart harcamasın).
 * @param {string} woNo
 * @param {(card?: object) => void} [onDone] kart basılınca (ekranları tazelemek için)
 */
export async function openIssueCard(woNo, onDone = null) {
  const m = openModal({ title: 'Ürün tanıtım kartı', wide: true });
  m.dlg.classList.add('pl-form-dlg');
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let w;
  try {
    w = await api(`/api/planning/work-orders/${encodeURIComponent(woNo)}`);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">İş emri alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (w.status !== 'uretimde' && w.status !== 'bitti' && w.status !== 'duraklatildi') {
    m.body.innerHTML = '<p class="notice notice-sim">Kart yalnız üretimdeki, duraklatılmış ya da bitmiş iş emri için basılır.</p>';
    return;
  }
  // "Ek işlem var mı?" (2026-11-06, kullanıcı isteği): kart basmadan önce VAR/YOK açıkça seçilmeli - boş geçilemez.
  // **2026-11-18'de DÜZELTİLDİ (kullanıcı isteği): "Ek işlem" YIKAMA/KURUTMA/TAVLAMA ile AYNI ŞEY DEĞİL** — bu
  // kutular artık "Ek işlem var mı?" cevabından TAMAMEN BAĞIMSIZ, her zaman işaretlenebilir ("Yok" seçiliyken de).
  // Eskiden "Yok" seçilince kutular kilitlenip sıfırlanıyordu; bu YANLIŞTI, kaldırıldı.
  // Bu ürünün geçmiş kartlarında yıkama/kurutma/tavlama'ya GİDECEK işaretlenmişse (cardStepDefaults) önerilen
  // cevap otomatik VAR + o kutular tikli gelir (ör. SR001.001 hep yıkanıyorsa kutu hep tikli gelsin), kullanıcı
  // isterse kapatabilir; geçmiş yoksa (ilk kart) BOŞ başlar, bilinçli bir seçim zorunlu.
  const dflt = w.cardStepDefaults ?? { washTo: false, dryTo: false, annealTo: false };
  const hasDefault = dflt.washTo || dflt.dryTo || dflt.annealTo;
  const st = {
    card: null, gkk: w.gkkReportNo ?? '', busy: false, error: null, reject: false,
    ekIslem: hasDefault ? 'var' : null,
    steps: { ...emptySteps(), washTo: dflt.washTo, dryTo: dflt.dryTo, annealTo: dflt.annealTo },
    issueReason: '', reworkQty: '', scrapQty: '',
  };
  const preview = () => ({
    cardNo: null, stockCode: w.stockCode, customerCode: w.customerCode, machineId: w.machineId, woNo: w.no, gkkReportNo: st.gkk, firstApprovalNo: w.firstApprovalNo,
    steps: st.steps, reject: st.reject, issueReason: st.issueReason, reworkQty: st.reworkQty === '' ? null : st.reworkQty, scrapQty: st.scrapQty === '' ? null : st.scrapQty,
  });

  /**
   * İşlem kutuları: "Ek işlem var mı?" (VAR/YOK, zorunlu bir ayrı alan — AŞAĞIDAKİ YIKAMA/KURUTMA/TAVLAMA
   * kutularını ETKİLEMEZ, ikisi bağımsızdır), ardından her işlem için "gidecek" ve "yapıldı" (her zaman açık).
   */
  const stepsBox = () => {
    return '<fieldset class="pl-steps"><legend>Kartta işaretlenecekler</legend>' +
      '<div class="pl-steps-row pl-steps-ek"><b>Ek işlem var mı? *</b>' +
      `<label class="pl-steps-opt"><input type="radio" name="ekIslem" value="var"${st.ekIslem === 'var' ? ' checked' : ''}> Var</label>` +
      `<label class="pl-steps-opt"><input type="radio" name="ekIslem" value="yok"${st.ekIslem === 'yok' ? ' checked' : ''}> Yok</label></div>` +
      CARD_STEPS.map((s) =>
        `<div class="pl-steps-row"><b>${s.label}</b>` +
        `<label class="pl-steps-opt"><input type="checkbox" name="${s.key}To"${st.steps[`${s.key}To`] ? ' checked' : ''}> ${escapeHtml(s.to)}</label>` +
        `<label class="pl-steps-opt"><input type="checkbox" name="${s.key}Done"${st.steps[`${s.key}Done`] ? ' checked' : ''}> ${escapeHtml(s.done)}</label></div>`).join('') +
      '<div class="pl-steps-row pl-steps-reject"><b>ÜRÜN RET</b>' +
      `<label class="pl-steps-opt"><input type="checkbox" name="reject"${st.reject ? ' checked' : ''}> Ürün ret edildi (paketlemeye gitmez)</label></div>` +
      '<p class="hint" data-role="steps-hint"></p>' +
      '<p class="hint"><b>Problem olduğunda (varsa) aşağıya yazın</b> — boşsa kartta boş çıkar, kart basıldıktan sonra da "Sorun bildir/düzenle…" ile girilebilir.</p>' +
      issueFieldsHtml(st) +
      '</fieldset>';
  };
  /** Aynı işlem için hem "gidecek" hem "yapıldı" işaretliyse uyarır (engellemez); ek işlem henüz seçilmediyse zorunlu olduğunu hatırlatır. */
  const stepsHint = () => [
    ...(st.ekIslem === null ? ['"Ek işlem var mı?" seçilmeden kart basılamaz.'] : []),
    ...(st.reject ? ['RET işaretli: bu kasa paketlemeye gitmeyecek (Paketleme listesine düşmez); tekrar işleme ya da hurdaya ayrılacak.'] : []),
    ...CARD_STEPS.filter((s) => st.steps[`${s.key}To`] && st.steps[`${s.key}Done`]).map((s) => `${s.label}: hem "${s.to}" hem "${s.done}" işaretli, doğru mu?`),
  ].join(' ');

  function draw() {
    const c = st.card ?? preview();
    const controls = st.card
      ? (st.card.reject
        ? `<div class="notice notice-sim"><b class="mono">${escapeHtml(st.card.cardNo)}</b> RET olarak basıldı. Kartı kasaya atın; bu kasa <b>paketlemeye GİTMEZ</b> (tekrar işleme ya da hurdaya ayrılır).</div>`
        : `<div class="notice"><b class="mono">${escapeHtml(st.card.cardNo)}</b> basıldı. Kartı kasaya atın ve kasayı paketlemeye gönderin.</div>`) + `${warningsList(st.card.warnings)}` +
        '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="print">Yeniden yazdır</button>' +
        '<button type="button" class="icon-btn" data-act="sheet">Ölçü kontrol föyünü yazdır…</button>' +
        '<button type="button" class="icon-btn" data-act="report-issue">Sorun bildir/düzenle…</button>' +
        '<button type="button" class="icon-btn" data-act="void">Yanlış basıldı: iptal et…</button>' +
        '<button type="button" class="icon-btn" data-act="close">Kapat</button></div>'
      : '<p class="hint">Kartta bu alanlar basılır. Kasa dolduysa kartı oluşturun, kasaya atın. Kasa yıkamaya, kurutmaya ya da tavlamaya gidecekse veya bu işlemler yapıldıysa aşağıdan işaretleyin.</p>' +
        stepsBox() +
        (w.gkkReportNo ? '' : '<label class="fld"><span>GKK rapor no (boşsa kartta boş çıkar; yazarsanız iş emrine de işlenir)</span><input name="gkk" maxlength="40" autocomplete="off"></label>') +
        (st.error ? `<p class="notice notice-sim">${escapeHtml(st.error)}</p>` : '') +
        `<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="button" class="icon-btn btn-primary" data-act="issue"${st.busy || st.ekIslem === null ? ' disabled' : ''}>${st.busy ? 'Basılıyor…' : 'Kartı oluştur ve yazdır'}</button></div>`;
    m.body.innerHTML = `<div class="pl-form-actions">${controls}</div><div data-role="card">${cardHtml(c)}</div>`;
    const hint = m.body.querySelector('[data-role="steps-hint"]');
    if (hint) hint.textContent = stepsHint();
  }
  draw();

  // GKK yazılırken yalnız kartın hücresi güncellenir (yeniden çizme odağı kaybettirir).
  // İşlem kutuları: yalnız kartın kendisi güncellenir (yeniden çizme tik odağını bozar)
  m.body.addEventListener('change', (ev) => {
    const name = ev.target.name;
    if (name === 'ekIslem') {
      st.ekIslem = ev.target.value; // 'var' | 'yok' — YIKAMA/KURUTMA/TAVLAMA kutularını ETKİLEMEZ, sıfırlamaz
      draw(); // yalniz "Kartı oluştur" butonunun etkinligi degisiyor - tam yeniden ciz
      return;
    }
    if (ev.target.type !== 'checkbox' || !(name in st.steps || name === 'reject')) return;
    if (name === 'reject') st.reject = ev.target.checked;
    else st.steps[name] = ev.target.checked;
    const card = m.body.querySelector('[data-role="card"]');
    if (card) card.innerHTML = cardHtml(preview());
    const hint = m.body.querySelector('[data-role="steps-hint"]');
    if (hint) hint.textContent = stepsHint();
  });
  m.body.addEventListener('input', (ev) => {
    const name = ev.target.name;
    if (name === 'gkk') {
      st.gkk = ev.target.value;
      const cell = m.body.querySelector('.pl-c-gkk');
      if (cell) cell.textContent = st.gkk.trim() === '' ? ' ' : st.gkk;
      return;
    }
    if (name === 'issueReason' || name === 'reworkQty' || name === 'scrapQty') {
      st[name] = ev.target.value;
      const card = m.body.querySelector('[data-role="card"]');
      if (card) card.innerHTML = cardHtml(preview());
    }
  });
  m.body.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') { m.close(); return; }
    if (act === 'print') { printNow(); return; }
    if (act === 'sheet' && st.card) { m.close(); openMeasureSheet(st.card.id); return; }
    if (act === 'report-issue' && st.card) { openCrateIssueDialog(st.card, (updated) => { st.card = updated; draw(); }); return; }
    if (act === 'issue' && !st.busy) {
      st.busy = true;
      st.error = null;
      draw();
      try {
        const gkk = st.gkk.trim();
        st.card = await post(`/api/planning/work-orders/${encodeURIComponent(woNo)}/cards`, {
          person: rememberedPerson(), steps: st.steps, reject: st.reject,
          issueReason: st.issueReason, reworkQty: st.reworkQty, scrapQty: st.scrapQty,
          // "Ek işlem var mı?" VAR işaretlenince ürün kartına KALICI yazılır (2026-12-03, kullanıcı kararı,
          // bkz. CLAUDE.md §6 "Verimlilik ek işlem düzeltmesi"); "Yok" GÖNDERİLMEZ (var olan işareti SİLMEZ, sunucu da "hayır" gönderilmesini hiçbir şeye saymaz).
          ...(st.ekIslem === 'var' ? { hasExtraProcess: true } : {}),
          ...(gkk !== '' && gkk !== (w.gkkReportNo ?? '') ? { gkkReportNo: gkk } : {}),
        });
        onDone?.(st.card);
        st.busy = false;
        draw();
        // DOGRUDAN cagrilir, setTimeout ile DEGIL (2026-11-25). iPhone/Safari'de hala sorunlu olabilir - bkz.
        // planning-common.js printModal()'daki ve CLAUDE.md "Mobilde otomatik yazdirma" bolumundeki not: bir
        // onceki duzeltme denemesi (dialog'u non-modal'a indirme) GERI ALINDI, baska bir bozukluk cikardi.
        printNow();
      } catch (err) {
        st.busy = false;
        st.error = `Kart basılamadı: ${err.message}`;
        draw();
      }
    } else if (act === 'void' && st.card) {
      const why = window.prompt('Kart neden iptal ediliyor? (en az 3 karakter)', 'Yanlış basıldı');
      if (!why) return;
      try {
        await post(`/api/planning/crates/${st.card.id}/void`, { reason: why });
        onDone?.();
        m.close();
      } catch (err) {
        window.alert(err.message);
      }
    }
  });
}

/**
 * Kasada PROBLEM bildir/düzelt (2026-11-24, kullanıcı isteği): hata sebebi, yeniden işlem adedi, hurda adedi —
 * üçü de isteğe bağlı, kart basıldıktan SONRA da açılır (çoğu zaman sorun vardiya değişince fark edilir). Boş
 * bırakılan alan TEMİZLENİR (form mevcut değerle dolu açılır, kısmi gönderim yok).
 * @param {{id:number, cardNo:string, issueReason?:string|null, reworkQty?:number|null, scrapQty?:number|null}} crate
 * @param {(updated: object) => void} [onUpdated]
 */
export function openCrateIssueDialog(crate, onUpdated = null) {
  const m = openModal({ title: `${crate.cardNo} · sorun bildir` });
  m.body.innerHTML =
    '<p class="hint">Problem olduğunda (sıkı/gevşek geçen mastar, kusurlu parça…) buraya yazın; boş bırakılan alan temizlenir.</p>' +
    issueFieldsHtml(crate) +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="button" class="icon-btn btn-primary" data-act="save">Kaydet</button></div>';
  const err = m.body.querySelector('[data-role="err"]');
  m.body.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') { m.close(); return; }
    if (act !== 'save') return;
    try {
      const updated = await post(`/api/planning/crates/${crate.id}/issue`, {
        issueReason: m.body.querySelector('[name="issueReason"]').value,
        reworkQty: m.body.querySelector('[name="reworkQty"]').value,
        scrapQty: m.body.querySelector('[name="scrapQty"]').value,
      });
      onUpdated?.(updated);
      m.close();
    } catch (e) {
      err.hidden = false;
      err.textContent = e.message;
    }
  });
}

/** Basılmış bir kartı (kasa kaydını) yeniden göster ve yazdır (kayıp/yırtık kart; aynı numara). @param {number} id kasa kimliği */
export async function openCrateCard(id) {
  const m = openModal({ title: 'Ürün tanıtım kartı', wide: true });
  m.dlg.classList.add('pl-form-dlg');
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let c;
  try {
    c = await api(`/api/planning/crates/${encodeURIComponent(id)}`);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Kart alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  const draw = () => {
    m.body.innerHTML =
      '<div class="dt-actions pl-form-actions"><button type="button" class="icon-btn btn-primary" data-act="print">Yazdır</button>' +
      '<button type="button" class="icon-btn" data-act="sheet">Ölçü kontrol föyü…</button>' +
      '<button type="button" class="icon-btn" data-act="report-issue">Sorun bildir/düzenle…</button></div>' +
      '<p class="hint pl-form-actions">Kart A5 dikey basılır. Aynı kart numarası yeniden basılır; kayıp kart için de bu kullanılır.</p>' +
      cardHtml({ ...c, issuedAt: c.closedAt ?? c.openedAt });
    m.body.querySelector('[data-act="print"]').addEventListener('click', printNow);
    m.body.querySelector('[data-act="sheet"]').addEventListener('click', () => { m.close(); openMeasureSheet(id); });
    m.body.querySelector('[data-act="report-issue"]').addEventListener('click', () => {
      openCrateIssueDialog(c, (updated) => { c = { ...c, ...updated }; draw(); });
    });
  };
  draw();
}

/** İş emri ayrıntısındaki "Kartlar" paneli: kart no, basılma zamanı, tezgah sayacı, sayılan (tahmin), paketlenen, fark. @param {object} w iş emri (crates ile) */
export function cratesHtml(w) {
  const c = w.crates;
  const canIssue = w.status === 'uretimde' || w.status === 'bitti' || w.status === 'duraklatildi';
  if (!c || (c.items.length === 0 && !canIssue)) return '<section class="pl-prog" data-role="crates" hidden></section>';
  const t = c.totals;
  const packing = !sectionClosed('paketleme'); // paketleme bu kurulumda kapaliysa kesin adet / fark / "paketleme bekliyor" gosterilmez
  const stateChip = (k) => (!packing && k.state === 'kapali' ? chip('ok', '✓', 'kart basıldı') : crateStateChip(k.state));
  const issueCell = (k) => {
    const parts = [k.issueReason ? escapeHtml(k.issueReason) : null, k.reworkQty != null ? `yeniden işlem ${fmtNum(k.reworkQty)}` : null, k.scrapQty != null ? `hurda ${fmtNum(k.scrapQty)}` : null].filter(Boolean);
    return parts.length ? `<span class="hint" style="margin:0">${parts.join(' · ')}</span>` : '<span class="is-null">—</span>';
  };
  const rows = c.items.map((k) =>
    `<tr><td class="mono"><b>${escapeHtml(k.cardNo)}</b></td><td>${k.closedAt ? escapeHtml(dateTimeText(k.closedAt)) : '<span class="is-null">açık kasa</span>'}</td>` +
    `<td class="num">${k.startTotal == null ? cellText(null) : escapeHtml(plain(k.startTotal))} → ${k.endTotal == null ? (k.state === 'acik' ? '…' : cellText(null)) : escapeHtml(plain(k.endTotal))}</td>` +
    `<td class="num">${k.countedQty == null ? cellText(null) : `~${fmtNum(k.countedQty)}`}</td>` +
    `${packing ? `<td class="num">${k.packedQty == null ? cellText(null) : fmtNum(k.packedQty)}</td><td class="num">${k.packDiff == null ? cellText(null) : escapeHtml(sign(k.packDiff))}</td>` : ''}` +
    `<td>${stepsCell(k.steps, k.reject)}</td><td>${issueCell(k)}</td><td>${stateChip(k)}</td>` +
    `<td class="nowrap"><button type="button" class="icon-btn icon-btn-sm" data-act="crate-card" data-id="${k.id}">Kart</button> <button type="button" class="icon-btn icon-btn-sm" data-act="crate-sheet" data-id="${k.id}">Ölçü föyü</button> <button type="button" class="icon-btn icon-btn-sm" data-act="crate-issue" data-id="${k.id}">Sorun…</button>` +
    `${k.state === 'paketlendi' ? '' : ` <button type="button" class="icon-btn icon-btn-sm" data-act="crate-void" data-id="${k.id}" data-card="${escapeHtml(k.cardNo)}">İptal…</button>`}</td></tr>`).join('');
  return (
    '<section class="pl-prog" data-role="crates">' +
    '<div class="dt-block-head"><h4 class="sub">Ürün tanıtım kartları</h4>' +
    `${canIssue ? `<div class="dt-actions">${w.status === 'duraklatildi' ? '' : '<button type="button" class="icon-btn" data-act="measure">Ölçü kontrolü…</button>'}<button type="button" class="icon-btn btn-primary" data-act="issue-card">Ürün tanıtım kartı bas…</button></div>` : ''}</div>` +
    `<p class="hint">Her kart bir kasadır. <b>Sayılan</b> adet, önceki karttan bu yana tezgahın sayacından hesaplanır (tahmin)${packing ? '; <b>kesin</b> adet paketlemede girilir; fark gizlenmez' : ''}.</p>` +
    (c.items.length === 0 ? '<p class="empty">Henüz kart basılmadı.</p>'
      : `<table class="tbl tbl-pl"><thead><tr><th>Kart no</th><th>Basıldı</th><th class="num">Tezgah sayacı</th><th class="num">Sayılan</th>${packing ? '<th class="num">Paketlenen</th><th class="num">Fark</th>' : ''}<th>İşlem</th><th>Sorun</th><th>Durum</th><th></th></tr></thead>` +
        `<tbody>${rows}</tbody></table>` +
        `<p class="hint">${fmtNum(t.count)} kart · sayılan ~${fmtNum(t.counted)}${packing ? ` · paketlenen ${fmtNum(t.packed)}${t.unpacked > 0 ? ` · <b>${t.unpacked} kasa paketleme bekliyor</b>` : ''}` : ''}${t.rejected > 0 ? ` · <b>${t.rejected} kasa RET</b> (paketlemeye gitmedi)` : ''}` +
        `${t.unassigned != null && t.unassigned > 0 ? ` · kasaya atanmayan ~${fmtNum(t.unassigned)} adet (henüz kart basılmamış)` : ''}</p>`) +
    (packing && w.packing?.rows > 0
      ? `<p class="hint"><b>Paketleme formu:</b> ${fmtNum(w.packing.rows)} satır · ${fmtNum(w.packing.boxes)} koli · <b>${fmtNum(w.packing.pieces)}</b> adet${w.packing.scrap > 0 ? ` · hurda ${fmtNum(w.packing.scrap)}` : ''}</p>` : '') +
    '</section>'
  );
}
