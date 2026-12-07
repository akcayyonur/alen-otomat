/**
 * İkinci geçiş (tak-çıkar) — bitmiş bir iş emrinde aynı tezgahta aynı parçaların ikinci kez (diğer tarafının)
 * işlenmesini izleyen panel. `backend/planning/second-pass.js` ile AYNI isim/kavram; Ürün Tanıtım Kartı'ndaki
 * "Ek işlem var mı?" (yıkama/kurutma/tavlama) ile KARIŞTIRILMASIN — o CNC DIŞI bir post-process, bu AYNI
 * tezgahta ikinci bir CNC geçişi. İş emrinin üretilen adedine (`result.produced`) HİÇ dokunmaz, yalnız
 * bilgi/izlenebilirlik amaçlıdır — `planning-workorders.js`'teki iş emri ayrıntısında kullanılır.
 */
import { escapeHtml } from './format.js';
import { post } from './lib-common.js';
import { dateTimeText, fmtNum, chip } from './planning-common.js';

const STATUS_CHIP = Object.freeze({
  acik: chip('warn', '◔', 'açık'),
  tamamlandi: chip('ok', '✓', 'tamamlandı'),
  iptal: chip('none', '✕', 'iptal'),
});

/** @param {object} w getWorkOrder() yanıtı (secondPasses dahil) */
export function secondPassHtml(w) {
  const list = w.secondPasses ?? [];
  if (w.status !== 'bitti' && list.length === 0) return '';
  const open = list.find((r) => r.status === 'acik');
  const row = (r) => {
    const detail = r.status === 'acik'
      ? `<b>${fmtNum(r.countedQty)} adet</b> (canlı sayılıyor)`
      : r.status === 'tamamlandi'
        ? `<b>${fmtNum(r.countedQty)} adet</b> · bitti ${escapeHtml(dateTimeText(r.endedAt))}`
        : `iptal: ${escapeHtml(r.cancelReason ?? '')}`;
    const actions = r.status === 'acik'
      ? `<span class="pl-bar"><button type="button" class="icon-btn icon-btn-sm" data-act="sp-refresh" data-id="${r.id}">Yenile</button>` +
        `<button type="button" class="icon-btn icon-btn-sm" data-act="sp-finish" data-id="${r.id}">Tamamla…</button>` +
        `<button type="button" class="icon-btn icon-btn-sm" data-act="sp-cancel" data-id="${r.id}">İptal…</button></span>`
      : '';
    return `<li>${STATUS_CHIP[r.status] ?? r.status} <span class="mono">${escapeHtml(dateTimeText(r.startedAt))}</span> · ${detail}` +
      (r.note ? ` · ${escapeHtml(r.note)}` : '') + (actions ? `<br>${actions}` : '') + '</li>';
  };
  const asil = w.result?.produced ?? w.progress?.produced ?? null;
  return `<section class="dr-box" data-role="second-pass">
    <h4 class="sub">İkinci geçiş (tak-çıkar)</h4>
    <p class="hint">Aynı tezgahta aynı parçaların ikinci kez (diğer tarafının) işlenmesini izler${asil != null ? ` — asıl üretilen adet (${fmtNum(asil)}) bundan ETKİLENMEZ` : ''}, yalnız bilgi/izlenebilirlik amaçlıdır.</p>
    ${list.length ? `<ul class="pl-events">${list.map(row).join('')}</ul>` : ''}
    ${w.status === 'bitti' && !open ? '<button type="button" class="icon-btn" data-act="sp-start">İkinci geçiş (tak-çıkar) başlat…</button>' : ''}
  </section>`;
}

/**
 * `sp-*` eylemlerini işler — çağıran (planning-workorders.js) kendi TEK `m.body.addEventListener('click', ...)`
 * dağıtıcısının içinden, `act` zaten `sp-` ile başlıyorsa çağırır (dialog başına İKİNCİ bir listener EKLEMEZ).
 * @param {string} act @param {string|undefined} id @param {{no:string}} w @param {() => Promise<void>} onChanged
 * @returns {boolean} bu eylemi işlediyse true (çağıran başka bir şey yapmasın diye)
 */
export async function handleSecondPassAction(act, id, w, onChanged) {
  if (act === 'sp-start') {
    const note = window.prompt('Not (isteğe bağlı):', '');
    if (note === null) return true; // vazgecildi
    try { await post(`/api/planning/work-orders/${encodeURIComponent(w.no)}/second-pass`, { note: note || null }); await onChanged(); }
    catch (e) { window.alert(e.message); }
    return true;
  }
  if (act === 'sp-refresh') { await onChanged(); return true; }
  if (act === 'sp-finish') {
    if (!window.confirm('İkinci geçişi tamamlandı olarak işaretle? Bu, iş emrinin üretilen adedini DEĞİŞTİRMEZ.')) return true;
    try { await post(`/api/planning/second-pass/${id}/finish`, {}); await onChanged(); }
    catch (e) { window.alert(e.message); }
    return true;
  }
  if (act === 'sp-cancel') {
    const reason = window.prompt('İptal nedeni (zorunlu):', '');
    if (!reason) return true;
    try { await post(`/api/planning/second-pass/${id}/cancel`, { reason }); await onChanged(); }
    catch (e) { window.alert(e.message); }
    return true;
  }
  return false;
}
