/**
 * Planlama > Is emri: gerceklesen uretim paneli ve "Uretime baslat" / "Bitir" pencereleri (C asamasi).
 *
 * Baslat/bitir bir insan eylemidir (ortak hesapla fabrika PC'sinde); ADET telemetriden gelir: is emrinin penceresi
 * [baslangic, bitis] ve tezgahi icin sayilan parcalar. Program eslemesi adedi belirlemez, yalniz capraz denetimdir.
 * Bu modul yalniz gosterim ve istek gonderir; hesaplar sunucuda (backend/planning/progress.js).
 */
import { escapeHtml, stateOf } from './format.js';
import { api, post } from './lib-common.js';
import { cellText, fmtNum, dateTimeText, openModal, chip, fmtDec, rememberedPerson, rememberPerson, parseInput, gramToKg, isAdminRole, machineOptions } from './planning-common.js';
import { openIssueCard } from './planning-card.js';
import { openGkkPicker } from './planning-gkk.js';
import { createFirstApproval } from './planning-approvals.js';

/** "Listeden seç…" düğmeli GKK alanı: ustalar hammaddenin GK numarasını takip formundan bulup yazar. */
const gkkField = (value = '', label = 'GKK rapor no') =>
  `<label class="fld fld-touch"><span>${escapeHtml(label)}</span><span class="fld-row"><input name="gkkReportNo" value="${escapeHtml(value ?? '')}" maxlength="40" autocomplete="off">` +
  '<button type="button" class="icon-btn icon-btn-sm" data-act="gkk-pick" title="Hammaddeye uyan GK numaralarını listeler">Listeden seç…</button></span></label>';

/** GKK "Listeden seç…" düğmesini bağlar. @param {HTMLFormElement} form @param {object} w iş emri */
function wireGkkPick(form, w) {
  form.querySelector('[data-act="gkk-pick"]')?.addEventListener('click', () => {
    const e = form.elements;
    openGkkPicker({
      erpMaterial: e.usedMaterial?.value.trim() || w.usedMaterial || w.material || '', stockCode: w.stockCode, current: e.gkkReportNo.value.trim(),
      onPick: (no) => { e.gkkReportNo.value = no; },
    });
  });
}

/**
 * Başlatma penceresi: GKK alanı boşsa ya da yazılı numara artık listede yoksa hammaddenin güncel numarası kendiliğinden gelir. "Kullanılan
 * hammadde" değişirse öneri ona göre yenilenir; ustanın kendi yazdığı numaraya dokunulmaz.
 */
function wireGkkSuggest(form, w) {
  const e = form.elements;
  const hint = document.createElement('small');
  hint.className = 'hint';
  e.gkkReportNo.closest('.fld').append(hint);
  let suggested = null;
  const apply = (no) => {
    suggested = no;
    e.gkkReportNo.value = no ?? '';
    hint.textContent = no ? 'GKK listesindeki güncel numara.' : 'Bu hammadde için GKK listesinde kayıt bulunamadı.';
  };
  if (!w.gkkReportNo || w.gkkCheck?.known === false) {
    if (w.gkkCheck?.current || !w.gkkReportNo) apply(w.gkkCheck?.current ?? null);
  }
  let seq = 0;
  e.usedMaterial.addEventListener('change', async () => {
    const my = ++seq;
    const before = e.gkkReportNo.value.trim();
    if (before !== '' && before !== (suggested ?? w.gkkReportNo)) return; // usta kendisi yazdı/seçti
    let no = null;
    try {
      const q = new URLSearchParams({ erpMaterial: e.usedMaterial.value.trim() || w.usedMaterial || w.material || '', stockCode: w.stockCode ?? '', limit: 1 });
      no = (await api(`/api/planning/gkk?${q}`)).matches.find((x) => x.match !== 'islemli')?.reportNo ?? null;
    } catch { /* öneri alınamadı: başka hammaddenin numarası kalmasın diye alan boşalır */ }
    if (my === seq && e.gkkReportNo.value.trim() === before) apply(no);
  });
}

const PROGRAM_CHIP = Object.freeze({
  esli: (p) => chip('ok', '✓', 'eşli'),
  'baska-urun': (p) => chip('bad', '✕', `başka ürüne eşli${p.stockCode ? ` → ${p.stockCode}` : ''}`),
  'esli-degil': () => chip('none', '?', 'eşlenmemiş'),
  yok: () => chip('none', '—', 'program yok'),
});
const BASIS_LABEL = Object.freeze({ aralik: 'parçalar arası süreyle', cevrim: 'ölçülen çevrimle', plan: 'planlanan çevrimle' });
const dayText = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('tr-TR'); };
const sec = (v) => (v === null || v === undefined ? '<span class="is-null">—</span>' : `${fmtDec(v, 1)} sn`);

/** Numune iş emri rozeti (numune formundan açılan iş emri); normal iş emrinde boş metin. */
export const sampleChip = (w) => (w?.sampleId == null ? '' : chip('info', '◆', `Numune ${w.sampleCode ?? ''}`.trim()));

/** Uyari listesi: [{level: 'warn'|'info', text}] ya da duz metin dizisi. */
export function warningsHtml(items) {
  const list = items.map((w) => (typeof w === 'string' ? { level: 'warn', text: w } : w));
  if (list.length === 0) return '';
  return `<ul class="checks">${list.map((w) =>
    `<li class="check ${w.level === 'warn' ? 'check-warn' : 'check-info'}"><span class="check-ic" aria-hidden="true">${w.level === 'warn' ? '▲' : 'ℹ'}</span><div>${escapeHtml(w.text)}</div></li>`).join('')}</ul>`;
}

/** Numune: ilk N adedin olculen ortalama cevrimi; fark varsa urun kartina yazma ONERISI (dugme, onayli). */
function sampleHtml(s, w) {
  const state = s.complete
    ? (s.measuredAvgSec == null ? 'tamamlandı, çevrim süresi ölçülemedi' : `tamamlandı: ölçülen ortalama çevrim <b>${fmtDec(s.measuredAvgSec, 1)} sn</b> (planlanan ${s.plannedSec == null ? '—' : `${fmtDec(s.plannedSec, 1)} sn`})`)
    : `sürüyor: ${fmtNum(s.doneQty)} / ${fmtNum(s.qty)} adet${s.measuredAvgSec != null ? ` · şimdilik ortalama ${fmtDec(s.measuredAvgSec, 1)} sn` : ''}`;
  const suggest = s.suggestSec != null
    ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="sample-write" data-sec="${s.suggestSec}" data-code="${escapeHtml(w.stockCode)}">Ürün kartına yaz (${fmtDec(s.suggestSec, 1)} sn)…</button>`
    : (s.complete && s.measuredAvgSec != null ? ' <small class="hint">planlananla uyumlu, öneri yok</small>' : '');
  return `<p class="pl-sample"><b>Numune (ilk ${fmtNum(s.qty)} adet)</b> ${state}.${suggest}</p>`;
}

/** @param {object} w /api/planning/work-orders/:no yaniti (progress ile) */
export function progressHtml(w) {
  const p = w.progress;
  if (!p) return '<section class="pl-prog" data-role="progress"><p class="hint">Henüz üretime başlatılmadı: adet, iş emri başlatılınca tezgahın sayacından sayılır.</p></section>';
  const pct = p.pct ?? 0;
  const over = p.overBy > 0;
  const meterText = `${fmtNum(p.produced)} / ${fmtNum(w.targetQty)} adet · %${fmtDec(pct, 1)}${over ? ` · ${fmtNum(p.overBy)} fazla` : p.remaining > 0 ? ` · kalan ${fmtNum(p.remaining)}` : ''}`;
  const kpi = (label, value) => `<div class="pl-kpi"><span class="pl-kpi-l">${label}</span><span class="pl-kpi-v">${value}</span></div>`;
  // termin durumu IKI AYRI hal, birbirini DISLAR: "gecti" (kirmizi, termin tarihi coktan gecmis - eta hesaplanamasa bile) daha agir, "riskli" (turuncu, henuz gecmedi ama mevcut hizla +1 gun asilacak)
  const terminChip = p.overdue ? ` ${chip('bad', '✕', 'termini geçmiş')}` : p.eta?.lateRisk ? ` ${chip('warn', '◔', 'termin riski')}` : '';
  const eta = `${p.eta ? `${escapeHtml(dateTimeText(p.eta.ms))} <small class="hint">(${BASIS_LABEL[p.eta.basis]})</small>` : '<span class="is-null">—</span>'}${terminChip}`;
  return (
    '<section class="pl-prog" data-role="progress">' +
    `<h4 class="sub">Üretim · ${p.source === 'elle' || p.source === 'elle-adet' ? `adet elle girildi ${chip('warn', '✎', 'elle girildi')}` : p.frozen ? 'kapanışta dondurulmuş sonuç' : 'canlı (10 sn\'de bir tazelenir)'}</h4>` +
    (p.source === 'elle'
      ? `<p class="hint">Bitiş: ${escapeHtml(dateTimeText(p.to))} · adet telemetriden sayılmadı${p.note ? ` · ${escapeHtml(p.note)}` : ''}</p>`
      : `<p class="hint">${escapeHtml(dateTimeText(p.from))} → ${p.open ? 'şimdi' : escapeHtml(dateTimeText(p.to))} · ${escapeHtml(w.machineId)}</p>`) +
    `<div class="pl-meter" role="img" aria-label="${escapeHtml(meterText)}"><span class="${over ? 'is-over' : ''}" style="width:${Math.min(100, pct)}%"></span></div>` +
    `<p class="pl-meter-t"><b>${escapeHtml(meterText)}</b></p>` +
    (p.byMachine
      ? `<p class="hint">Tezgahlara göre: ${p.byMachine.map((x) => `${escapeHtml(x.machineId)}: <b>${fmtNum(x.qty)}</b> adet`).join(' · ')}` +
        `${p.byMachine.reduce((a, x) => a + x.qty, 0) !== p.produced ? ' (tezgah sayımı; adet elle girildi)' : ''}</p>`
      : '') +
    '<div class="pl-kpis">' +
    kpi('Planlanan çevrim', sec(p.cycle.plannedSec)) + kpi('Ölçülen çevrim', sec(p.cycle.measuredAvgSec)) + kpi('Parçalar arası', sec(p.cycle.intervalSec)) +
    (p.open ? kpi('Tahmini bitiş', eta) : '') + '</div>' +
    (p.sample ? sampleHtml(p.sample, w) : '') +
    '<p class="hint">Ölçülen çevrim kontrolcünün çevrim sayacıdır; parçalar arası süre duruş ve yükleme kaybını da içerir (aradaki fark gizlenmez).</p>' +
    (p.live ? `<p class="hint">Tezgah şu an: <b>${escapeHtml(stateOf(p.live.state).icon)} ${escapeHtml(stateOf(p.live.state).label)}</b> · program <span class="mono">${escapeHtml(p.live.program ?? '—')}</span> ` +
      `${(PROGRAM_CHIP[p.live.programStatus] ?? PROGRAM_CHIP.yok)({})}</p>` : '') +
    (p.shifts.length
      ? '<table class="tbl tbl-pl"><thead><tr><th>Üretim günü</th><th>Vardiya</th><th class="num">Adet</th></tr></thead><tbody>' +
        p.shifts.map((s) => `<tr><td>${escapeHtml(dayText(s.date))}</td><td>${escapeHtml(s.label)}</td><td class="num">${fmtNum(s.qty)}</td></tr>`).join('') + '</tbody></table>'
      : '') +
    (p.programs.length
      ? '<table class="tbl tbl-pl"><thead><tr><th>Program</th><th class="num">Adet</th><th>Eşleme</th></tr></thead><tbody>' +
        p.programs.map((g) => `<tr><td class="mono">${cellText(g.program)}</td><td class="num">${fmtNum(g.qty)}</td><td>${(PROGRAM_CHIP[g.status] ?? PROGRAM_CHIP.yok)(g)}</td></tr>`).join('') + '</tbody></table>'
      : '') +
    warningsHtml(p.warnings) +
    '</section>'
  );
}

/* ----------------------------------------------------- baslat / bitir pencereleri */

const nowLocalHint = 'Boş bırakın: şimdi. Unuttuysanız en fazla 72 saat geriye alabilirsiniz; adet başlangıçtan itibaren sayılır.';

/**
 * "Bu tezgahta baslatiyorum": tezgah, (istege bagli geriye alinmis) baslangic, yapan kisi ve iş emrinin elle doldurulan alanlari.
 * @param {string} no @param {(w: object) => void} [onDone]
 * @param {{machineId?: string, startAt?: number|null, startNote?: string}} [opts] machineId: tezgah basindaki kartin tezgahi (varsayilan: is emrindeki tezgah).
 *   startAt (ms): baslangic zamani onceden doldurulur (ör. tezgahta calisan programin basladigi an: is emri YUKARIDAN baglanirken sayim o andan baslar);
 *   72 saat sinirindan eskiyse en eskiye alinir. startNote: pencerede gosterilen aciklama.
 */
export async function openStartDialog(no, onDone = () => {}, { machineId = null, startAt = null, startNote = '' } = {}) {
  const m = openModal({ title: `Üretime başlat · ${no}` });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let meta;
  let w;
  try {
    [meta, w] = await Promise.all([api('/api/planning/summary'), api(`/api/planning/work-orders/${encodeURIComponent(no)}`)]);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (w.status !== 'planlandi') {
    m.body.innerHTML = '<p class="notice notice-sim">Bu iş emri artık "planlandı" durumunda değil; listeyi yenileyin.</p>';
    return;
  }
  // fld-touch: bu pencere Tezgah basi'ndaki operatorun en sik actigi pencere (ayrica admin'in Is emri duzenle'sinden
  // de acilir) - DESIGN.md'nin operator-yuzeyi 44px dokunma kurali burada da gecerli.
  const fld = (name, label, extra = '') => `<label class="fld fld-touch"><span>${escapeHtml(label)}</span><input name="${name}" autocomplete="off"${extra}></label>`;
  m.body.innerHTML =
    `<p class="pl-wohead"><b class="mono">${escapeHtml(w.no)}</b> · ${escapeHtml(w.stockCode)} ${escapeHtml(w.productName ?? '')} · hedef ${fmtNum(w.targetQty)} adet</p>` +
    '<form autocomplete="off"><div class="fld-grid">' +
    `<label class="fld fld-touch"><span>Tezgah (bu tezgahta başlatıyorum)</span><select name="machineId" required>${(machineId ?? w.machineId) ? '' : '<option value="">— tezgah seçin —</option>'}${meta.machines.map((x) =>
      `<option value="${escapeHtml(x.id)}"${x.id === (machineId ?? w.machineId) ? ' selected' : ''}>${escapeHtml(x.id)}${x.name && x.name !== x.id ? ` · ${escapeHtml(x.name)}` : ''}</option>`).join('')}</select></label>` +
    `<label class="fld fld-touch"><span>Başlangıç zamanı</span><input name="startAt" type="datetime-local"><small class="hint">${nowLocalHint}</small></label>` +
    fld('person', 'Yapan kişi (isteğe bağlı)', ' maxlength="60"') +
    fld('usedMaterial', 'Kullanılan hammadde (gerçek)', ` maxlength="80" placeholder="${escapeHtml(w.material ?? '')}"`) +
    gkkField(w.gkkReportNo ?? '', 'GKK rapor no (hammadde)') + fld('firstApprovalNo', 'İlk onay rapor no (boş bırakılabilir)', ' maxlength="40"') +
    '</div><p class="hint">İlk onay rapor no ve ölçülen net gramaj ilk parça yapılıp ölçülünce belli olur: şimdi boş bırakın, sonra Tezgah başı ekranındaki <b>"İlk onay numarası al"</b> ya da <b>"İş emrini düzenle"</b> ile girin.</p>' +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">Üretime başlat</button></div></form>';
  const form = m.body.querySelector('form');
  if (startAt != null) {
    const earliest = Date.now() - 72 * 3_600_000 + 5 * 60_000; // sunucu 72 saatten eskiyi reddeder
    const at = Math.max(startAt, earliest);
    const d = new Date(at);
    const p2 = (n) => String(n).padStart(2, '0');
    form.elements.startAt.value = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
    const hint = form.elements.startAt.closest('.fld').querySelector('small');
    hint.textContent = `${startNote}${at > startAt ? ' (72 saat sınırı nedeniyle en erken kabul edilen zamana alındı)' : ''} Sayım bu andan itibaren yapılır; gerekirse değiştirin. Boş bırakırsanız şimdi.`;
  }
  form.elements.person.value = rememberedPerson();
  form.elements.person.focus();
  wireGkkPick(form, w);
  wireGkkSuggest(form, w);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    const e = form.elements;
    rememberPerson(e.person.value);
    try {
      const r = await post(`/api/planning/work-orders/${encodeURIComponent(no)}/start`, {
        machineId: e.machineId.value, ...(e.startAt.value ? { startAt: e.startAt.value } : {}), person: e.person.value,
        fields: { usedMaterial: e.usedMaterial.value, gkkReportNo: e.gkkReportNo.value, firstApprovalNo: e.firstApprovalNo.value },
      });
      m.body.innerHTML =
        `<div class="notice"><b>Üretime başlatıldı:</b> <span class="mono">${escapeHtml(r.no)}</span> · ${escapeHtml(r.machineId)} · ${escapeHtml(dateTimeText(r.startedAt))}` +
        `${r.startTotal != null ? ` · tezgah sayacı ${fmtNum(r.startTotal)}` : ''}</div>` +
        warningsHtml(r.warnings ?? []) +
        '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="close">Kapat</button></div>';
      onDone(r);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/**
 * Numune formunu bu tezgahta üretime başlat (Tezgah başı): tezgah karttan sabit, üretilecek adet zorunlu.
 * Sunucu numune için iş emrini açıp aynı anda başlatır.
 * @param {object} sample /api/planning/shop/samples öğesi
 * @param {{machineId: string, machineName?: string}} machine
 * @param {(w: object) => void} [onDone]
 */
export function openSampleStartDialog(sample, { machineId, machineName = '' }, onDone = () => {}) {
  const m = openModal({ title: `Numune üretimine başlat · ${sample.code}` });
  const machineText = machineName && machineName !== machineId ? `${machineId} · ${machineName}` : machineId;
  const product = [sample.stockCode, sample.productName].filter(Boolean).join(' ');
  m.body.innerHTML =
    `<p class="pl-wohead">${sampleChip({ sampleId: sample.id, sampleCode: sample.code })} <b>${cellText(sample.customer)}</b>${product ? ` · ${escapeHtml(product)}` : ''}</p>` +
    (sample.woStatus === 'bitti' ? `<p class="notice">Bu numune daha önce üretildi${sample.woNo ? ` (iş emri <span class="mono">${escapeHtml(sample.woNo)}</span>)` : ''}.</p>` : '') +
    '<form autocomplete="off"><div class="fld-grid">' +
    `<label class="fld fld-touch"><span>Tezgah</span><input name="machine" value="${escapeHtml(machineText)}" disabled></label>` +
    `<label class="fld fld-touch"><span>Üretilecek adet</span><input name="targetQty" inputmode="numeric" required autocomplete="off" value="${escapeHtml(sample.suggestedQty ?? '')}">` +
    `${sample.sampleQty ? `<small class="hint">Numune formunda yazan miktar: ${escapeHtml(sample.sampleQty)}</small>` : ''}</label>` +
    '<label class="fld fld-touch"><span>Yapan kişi (isteğe bağlı)</span><input name="person" maxlength="60" autocomplete="off"></label>' +
    `<label class="fld fld-touch"><span>Başlangıç zamanı</span><input name="startAt" type="datetime-local"><small class="hint">${nowLocalHint}</small></label>` +
    '</div><p class="notice notice-sim" data-role="err" hidden></p>' +
    '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">Üretime başlat</button></div></form>';
  const form = m.body.querySelector('form');
  const e = form.elements;
  e.person.value = rememberedPerson();
  (e.targetQty.value ? e.person : e.targetQty).focus();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    const raw = e.targetQty.value.trim();
    // "1.500" binlik yazımı kabul; "1,5" / "1.5" gibi bir değer sessizce 15 sayılmasın
    const qty = /^(\d+|\d{1,3}(\.\d{3})+)$/.test(raw) ? Number(raw.replace(/\./g, '')) : NaN;
    if (!(qty > 0)) {
      err.textContent = 'Üretilecek adet 0\'dan büyük bir tam sayı olmalı.';
      err.hidden = false;
      e.targetQty.focus();
      return;
    }
    btn.disabled = true;
    rememberPerson(e.person.value);
    try {
      const r = await post(`/api/planning/shop/samples/${encodeURIComponent(sample.id)}/start`, {
        machineId, targetQty: qty, person: e.person.value, ...(e.startAt.value ? { startAt: e.startAt.value } : {}),
      });
      m.body.innerHTML =
        `<div class="notice"><b>Numune üretime başlatıldı:</b> <span class="mono">${escapeHtml(r.no)}</span> · ${escapeHtml(r.machineId)} · ${escapeHtml(dateTimeText(r.startedAt))}` +
        `${r.startTotal != null ? ` · tezgah sayacı ${fmtNum(r.startTotal)}` : ''}</div>` +
        warningsHtml(r.warnings ?? []) +
        '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="close">Kapat</button></div>';
      onDone(r);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/**
 * Bitir: o ana kadar sayilan adet gosterilir; onaylaninca sonuc dondurulur (hedef sapmasi uyarilir).
 * @param {string} no @param {(w: object) => void} [onDone]
 */
export async function openFinishDialog(no, onDone = () => {}) {
  const m = openModal({ title: `İş emrini bitir · ${no}` });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let w;
  try {
    w = await api(`/api/planning/work-orders/${encodeURIComponent(no)}`);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (w.status !== 'uretimde') {
    m.body.innerHTML = '<p class="notice notice-sim">Bu iş emri üretimde değil; listeyi yenileyin.</p>';
    return;
  }
  const p = w.progress;
  m.body.innerHTML =
    `<p class="pl-wohead">${sampleChip(w)} <b class="mono">${escapeHtml(w.no)}</b> · ${escapeHtml(w.stockCode)} ${escapeHtml(w.productName ?? '')} · ${escapeHtml(w.machineId)}</p>` +
    `<p class="notice">Şu ana kadar <b>${fmtNum(p?.produced ?? 0)}</b> adet sayıldı (hedef ${fmtNum(w.targetQty)}${p && p.remaining > 0 ? `, kalan ${fmtNum(p.remaining)}` : ''}). ` +
    'Bitirince bu sonuç dondurulur; sonradan gelen veri değiştirmez (yanlışsa "Üretime geri al" vardır).</p>' +
    warningsHtml(p?.warnings ?? []) +
    '<form autocomplete="off"><div class="fld-grid">' +
    '<label class="fld fld-touch"><span>Bitiş zamanı</span><input name="endAt" type="datetime-local"><small class="hint">Boş bırakın: şimdi. Bitirmeyi unuttuysanız gerçek bitiş zamanını girin; adet o ana kadar sayılır.</small></label>' +
    '<label class="fld fld-touch"><span>Yapan kişi (isteğe bağlı)</span><input name="person" maxlength="60" autocomplete="off"></label>' +
    (isAdminRole() ? '<label class="fld fld-touch"><span>Adet (elle, isteğe bağlı)</span><input name="qty" inputmode="numeric" autocomplete="off"><small class="hint">Boş bırakın: tezgah sayacından gelen adet. Doldurursan telemetri adedi yerine bu adet kaydedilir (tezgah sayımı geçmişte saklanır).</small></label>' : '') + '</div>' +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    `<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">${w.sampleId != null ? 'Numuneyi bitir' : 'İş emrini bitir'}</button></div></form>`;
  const form = m.body.querySelector('form');
  form.elements.person.value = rememberedPerson();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    rememberPerson(form.elements.person.value);
    try {
      const r = await post(`/api/planning/work-orders/${encodeURIComponent(no)}/finish`, {
        ...(form.elements.endAt.value ? { endAt: form.elements.endAt.value } : {}), person: form.elements.person.value,
        ...(form.elements.qty?.value.trim() ? { qty: Number(form.elements.qty.value.trim().replace(/\./g, '').replace(',', '.')) } : {}),
      });
      m.body.innerHTML =
        `<div class="notice"><b>Bitirildi:</b> <span class="mono">${escapeHtml(r.no)}</span> · <b>${fmtNum(r.progress?.produced ?? 0)}</b> adet (hedef ${fmtNum(r.targetQty)})</div>` +
        warningsHtml(r.warnings ?? []) +
        '<p class="hint">Son kasa dolduysa kartını şimdi basabilirsiniz (iş emri bittikten sonra da Tezgah başı ekranından basılır).</p>' +
        '<div class="dt-actions"><button type="button" class="icon-btn" data-act="card">Son kasa için ürün tanıtım kartı bas</button><button type="button" class="icon-btn btn-primary" data-act="close">Kapat</button></div>';
      m.body.querySelector('[data-act="card"]').addEventListener('click', () => { m.close(); openIssueCard(r.no, () => onDone(r)); });
      onDone(r);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/**
 * Duraklat (ara verme): acil bir siparis gelince tezgahi ona ayirmak icin. Tezgah SERBEST kalir (baska is emri
 * baslatilabilir); bu is emrinde sayim duraklama anina kadar dondurulur, "Devam ettir" ile ayni tezgahta kaldigi
 * yerden surer (duraklama araligindaki uretim bu is emrine SAYILMAZ).
 * @param {string} no @param {(w: object) => void} [onDone]
 */
export async function openPauseDialog(no, onDone = () => {}) {
  const m = openModal({ title: `Duraklat · ${no}` });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let w;
  try {
    w = await api(`/api/planning/work-orders/${encodeURIComponent(no)}`);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (w.status !== 'uretimde') {
    m.body.innerHTML = '<p class="notice notice-sim">Bu iş emri üretimde değil; listeyi yenileyin.</p>';
    return;
  }
  const p = w.progress;
  m.body.innerHTML =
    `<p class="pl-wohead"><b class="mono">${escapeHtml(w.no)}</b> · ${escapeHtml(w.stockCode)} ${escapeHtml(w.productName ?? '')} · ${escapeHtml(w.machineId)}</p>` +
    `<p class="notice">Şu ana kadar <b>${fmtNum(p?.produced ?? 0)}</b> adet sayıldı. Duraklatınca ${escapeHtml(w.machineId)} SERBEST kalır ` +
    '(başka bir iş emri başlatılabilir); bu süre bu iş emrine sayılmaz. "Devam ettir" ile aynı tezgahta kaldığı yerden sürer.</p>' +
    '<form autocomplete="off"><div class="fld-grid">' +
    '<label class="fld fld-touch pl-wide"><span>Not (isteğe bağlı, ör. "acil sipariş")</span><input name="note" maxlength="300" autocomplete="off"></label></div>' +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">Duraklat</button></div></form>';
  const form = m.body.querySelector('form');
  form.elements.note.focus();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    try {
      const r = await post(`/api/planning/work-orders/${encodeURIComponent(no)}/pause`, { note: form.elements.note.value });
      m.body.innerHTML =
        `<div class="notice"><b>Duraklatıldı:</b> <span class="mono">${escapeHtml(r.no)}</span> · ${escapeHtml(r.machineId)} serbest kaldı.</div>` +
        warningsHtml(r.warnings ?? []) +
        '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="close">Kapat</button></div>';
      onDone(r);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/**
 * Devam ettir: duraklatilmis bir is emrini AYNI tezgahta yeniden uretimde yapar (farkli tezgaha tasima bu
 * pencerede YOK - "Tezgahi duzelt" ayri bir islemdir).
 * @param {string} no @param {(w: object) => void} [onDone]
 */
export async function openResumeDialog(no, onDone = () => {}, { machineId = null } = {}) {
  const m = openModal({ title: `Devam ettir · ${no}` });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let w;
  let meta;
  try {
    [meta, w] = await Promise.all([api('/api/planning/summary'), api(`/api/planning/work-orders/${encodeURIComponent(no)}`)]);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (w.status !== 'duraklatildi') {
    m.body.innerHTML = '<p class="notice notice-sim">Bu iş emri duraklatılmış değil; listeyi yenileyin.</p>';
    return;
  }
  const p = w.progress;
  const last = w.pauses?.at(-1);
  const oldQty = p?.byMachine?.find((x) => x.machineId === w.machineId)?.qty ?? p?.produced ?? 0;
  m.body.innerHTML =
    `<p class="pl-wohead"><b class="mono">${escapeHtml(w.no)}</b> · ${escapeHtml(w.stockCode)} ${escapeHtml(w.productName ?? '')} · ${escapeHtml(w.machineId)}</p>` +
    `<p class="notice">Şu ana kadar <b>${fmtNum(p?.produced ?? 0)}</b> adet sayıldı (hedef ${fmtNum(w.targetQty)})` +
    `${last?.from ? ` · ${escapeHtml(dateTimeText(last.from))} itibarıyla duraklatılmıştı` : ''}${last?.reason ? ` · ${escapeHtml(last.reason)}` : ''}. ` +
    'Seçilen tezgah boşsa (başka iş emri üretimde değilse) orada devam eder, sayım kaldığı yerden sürer.</p>' +
    '<div class="notice" data-role="move" hidden></div>' +
    '<form autocomplete="off"><div class="fld-grid">' +
    `<label class="fld fld-touch"><span>Tezgah</span><select name="machineId" required>${machineOptions(meta.machines, machineId ?? w.machineId)}</select></label>` +
    '<label class="fld fld-touch"><span>Devam zamanı</span><input name="resumeAt" type="datetime-local"><small class="hint">Boş bırakın: şimdi. Unuttuysanız en fazla 72 saat geriye alabilirsiniz.</small></label>' +
    '<label class="fld fld-touch"><span>Yapan kişi (isteğe bağlı)</span><input name="person" maxlength="60" autocomplete="off"></label></div>' +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">Devam ettir</button></div></form>';
  const form = m.body.querySelector('form');
  form.elements.person.value = rememberedPerson();
  const showMove = () => {
    const box = m.body.querySelector('[data-role="move"]');
    const target = form.elements.machineId.value;
    box.hidden = !target || target === w.machineId;
    if (box.hidden) return;
    box.innerHTML = `${chip('info', '⇄', 'tezgah değişiyor')} ${escapeHtml(w.machineId)}'de sayılan <b>${fmtNum(oldQty)}</b> adet korunur; bundan sonrası ${escapeHtml(target)}'den sayılır.` +
      (p?.uncarded > 0 ? `<br>${chip('warn', '▲', 'kartsız adet')} ${escapeHtml(w.machineId)}'de kartı basılmamış <b>${fmtNum(p.uncarded)}</b> adet var: devam ettirmeden önce "Ürün tanıtım kartı bas" ile kartını yazdırın.` : '');
  };
  form.elements.machineId.addEventListener('change', showMove);
  showMove();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    rememberPerson(form.elements.person.value);
    try {
      const r = await post(`/api/planning/work-orders/${encodeURIComponent(no)}/resume`, {
        machineId: form.elements.machineId.value,
        ...(form.elements.resumeAt.value ? { resumeAt: form.elements.resumeAt.value } : {}), person: form.elements.person.value,
      });
      m.body.innerHTML =
        `<div class="notice"><b>Devam ettirildi:</b> <span class="mono">${escapeHtml(r.no)}</span> · ${escapeHtml(r.machineId)}</div>` +
        warningsHtml(r.warnings ?? []) +
        '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="close">Kapat</button></div>';
      onDone(r);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/**
 * TEZGAH BAŞINDAN İŞ EMRİ DÜZENLEME (operatör): ilk parça yapıldıktan sonra belli olan değerler (ilk onay rapor no, ölçülen net gramaj, GKK rapor no)
 * ile kullanılan hammadde ve açıklama. Planlama alanları (hedef, tezgah, ağırlık, süre...) buradan değişmez: yönetici ister.
 * @param {string} no @param {(w: object) => void} [onDone]
 */
export async function openEditFieldsDialog(no, onDone = () => {}) {
  const m = openModal({ title: `İş emrini düzenle · ${no}` });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let w;
  try {
    w = await api(`/api/planning/work-orders/${encodeURIComponent(no)}`);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (w.status === 'iptal') {
    m.body.innerHTML = '<p class="notice notice-sim">İptal edilmiş iş emri değiştirilemez.</p>';
    return;
  }
  const gram = (kg) => (kg === null || kg === undefined ? '' : String(Number((kg * 1000).toFixed(4))).replace('.', ','));
  const dec = (v) => (v === null || v === undefined ? '' : String(v).replace('.', ','));
  const fld = (name, label, value, extra = '') => `<label class="fld fld-touch"><span>${escapeHtml(label)}</span><input name="${name}" autocomplete="off" value="${escapeHtml(value ?? '')}"${extra}></label>`;
  m.body.innerHTML =
    `<p class="pl-wohead"><b class="mono">${escapeHtml(w.no)}</b> · ${escapeHtml(w.stockCode)} ${escapeHtml(w.productName ?? '')} · ${escapeHtml(w.machineId ?? '')}</p>` +
    '<p class="hint">İlk parça yapılıp ölçülünce <b>ilk onay rapor no</b>, <b>ölçülen net gramaj</b> ve <b>ölçülen üretim süresi</b> buradan girilir. Değişiklikler iş emri geçmişine yazılır.</p>' +
    '<form autocomplete="off"><div class="fld-grid">' +
    `<label class="fld fld-touch"><span>İlk onay rapor no</span><span class="fld-row"><input name="firstApprovalNo" value="${escapeHtml(w.firstApprovalNo ?? '')}" maxlength="40" autocomplete="off">` +
    '<button type="button" class="icon-btn icon-btn-sm" data-act="approval-new" title="Sıradaki ilk onay numarasını verir ve iş emrine yazar">Numara al…</button></span></label>' +
    fld('measuredNetG', 'Ölçülen net gramaj (gram)', gram(w.measuredNetKg), ' inputmode="decimal"') +
    fld('measuredCycle', 'Ölçülen üretim süresi (sn)', dec(w.measuredCycleSec), ' inputmode="decimal"') +
    gkkField(w.gkkReportNo ?? '') +
    fld('usedMaterial', 'Kullanılan hammadde (gerçek)', w.usedMaterial, ` maxlength="80" placeholder="${escapeHtml(w.material ?? '')}"`) +
    `<label class="fld fld-touch pl-wide"><span>Açıklama</span><input name="note" maxlength="500" value="${escapeHtml(w.note ?? '')}"></label></div>` +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">Kaydet</button></div></form>';
  const form = m.body.querySelector('form');
  form.elements.firstApprovalNo.focus();
  wireGkkPick(form, w);
  // Numara alınınca sunucu iş emrine yazar; alanı da doldur (kaydet'e basınca aynı değer gider)
  form.querySelector('[data-act="approval-new"]').addEventListener('click', () => {
    createFirstApproval(w.no, (a) => {
      form.elements.firstApprovalNo.value = a.code;
      w.firstApprovalNo = a.code;
      if (a.measuredNetKg != null) { form.elements.measuredNetG.value = gram(a.measuredNetKg); w.measuredNetKg = a.measuredNetKg; }
      if (a.measuredCycleSec != null) { form.elements.measuredCycle.value = dec(a.measuredCycleSec); w.measuredCycleSec = a.measuredCycleSec; }
      onDone(a);
    });
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    const e = form.elements;
    try {
      const r = await post(`/api/planning/work-orders/${encodeURIComponent(no)}/fields`, {
        fields: {
          firstApprovalNo: e.firstApprovalNo.value, gkkReportNo: e.gkkReportNo.value, usedMaterial: e.usedMaterial.value, note: e.note.value,
          measuredNetKg: gramToKg(parseInput(e.measuredNetG.value)), measuredCycleSec: parseInput(e.measuredCycle.value),
        },
      });
      m.close();
      onDone(r);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}
