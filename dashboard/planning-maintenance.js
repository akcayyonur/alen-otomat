/**
 * Planlama > Bakım (EYS.FR.016 "Bakım Kayıt Formu" + Bakım Sicil Kartları): makine tipi → bakım kalemi
 * (periyodu YÖNETİCİ ayarlar, usta yalnızca tik atar) → makine (asset) başına tik/rutin/arızi kayıt geçmişi.
 * `products` ile BAĞLANMAZ. İki seviyeli açılır/kapanır liste — kütüphane ekranının "klasöre göre grupla"
 * mekaniğiyle AYNI (`dashboard/library-view.js`): native `<details class="grp">`, açık/kapalı durum bir
 * `Set`te hatırlanır. Durum rengi (tamam/yaklaşıyor/gecikti) sunucuda hesaplanır (`backend/planning/maintenance.js`
 * `nextDueAt`/`dueStatus`); burada yalnız ikon+etiket+renk birlikte gösterilir (CLAUDE.md §7).
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import { put, del, cellText, fmtNum, dateText, dateTimeText, debounce, openModal, chip, canWrite, isAdminRole, isoDate, printModal } from './planning-common.js';

const FORM_NO = 'EYS.FR.016';

const DUE_CHIP = Object.freeze({
  tamam: chip('ok', '✓', 'tamam'),
  yaklasiyor: chip('warn', '◔', 'yaklaşıyor'),
  gecikti: chip('bad', '✕', 'gecikti'),
});
const ROW_CLASS = Object.freeze({ tamam: 'pl-done', yaklasiyor: 'pl-waiting', gecikti: 'pl-rejected' });
const UNIT_LABEL = Object.freeze({ vardiya: 'Vardiya', gun: 'Gün', hafta: 'Hafta', ay: 'Ay', yil: 'Yıl' });
const REQUIRES_LABEL = Object.freeze({ hayir: 'Kayıt tutulmaz', degisimde: 'Değişim olursa not', her_zaman: 'Her zaman kayıt' });
const MONTH_NAMES = Object.freeze(['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık']);
/** Bir kaydın GERÇEKTEN ne zaman oluştuğu (`createdAt`) — `doneOn` yalnız TARİH tutar (kağıt formla aynı), saat buradan gelir (ör. otomatik tikte rastgele seçilen saat). */
const timeText = (ms) => (ms == null ? '—' : new Date(ms).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }));

function assetLabel(a) {
  const parts = [];
  if (a.sicilNo) parts.push(a.sicilNo);
  if (a.assetNo) parts.push(`No ${a.assetNo}`);
  const bm = [a.brand, a.model].filter(Boolean).join(' ');
  if (bm) parts.push(bm);
  return parts.length ? parts.join(' · ') : `Makine #${a.id}`;
}

/** Bir kalemin periyodunu insan okur metne çevirir (sunucudaki `parsePeriodText`'in TERS yönü — yalnız gösterim). */
function periodText(it) {
  if (!it.periodUnit) return 'Periyot tanımsız';
  if (it.anchorMonths?.length) {
    const months = it.anchorMonths.map((m) => MONTH_NAMES[m - 1]).join('-');
    return it.periodUnit === 'yil' ? `Yıllık (${months})` : `${it.periodEvery} ayda bir (${months})`;
  }
  if (it.periodUnit === 'vardiya') return it.timesPerPeriod > 1 ? `Vardiyada ${it.timesPerPeriod} kez` : 'Her vardiya';
  if (it.periodUnit === 'gun') return it.timesPerPeriod > 1 ? `Günde ${it.timesPerPeriod} kez` : 'Günlük';
  if (it.periodUnit === 'hafta') return it.timesPerPeriod > 1 ? `Haftada ${it.timesPerPeriod} kez` : 'Haftalık';
  if (it.periodUnit === 'ay') return it.periodEvery > 1 ? `${it.periodEvery} ayda bir` : (it.timesPerPeriod > 1 ? `Ayda ${it.timesPerPeriod} kez` : 'Aylık');
  if (it.periodUnit === 'yil') return it.periodEvery > 1 ? `${it.periodEvery} yılda bir` : 'Yıllık';
  return '—';
}

/* ============================================================================================== liste */

/** @param {HTMLElement} host */
export async function renderMaintenance(host) {
  const st = { q: '', types: [], openTypes: new Set(), openAssets: new Set(), seq: 0 };
  host.innerHTML =
    '<div class="pl-bar"><input type="search" class="pl-search" data-role="q" placeholder="Makine tipi, sicil no, marka/model ara…" aria-label="Bakım ara">' +
    (isAdminRole() ? '<button type="button" class="icon-btn" data-act="import-maintenance">Excel\'den içeri aktar…</button>' : '') +
    (isAdminRole() ? '<button type="button" class="icon-btn" data-act="new-type">Yeni tip ekle…</button>' : '') +
    (isAdminRole() ? '<button type="button" class="icon-btn btn-primary" data-act="new-asset">Yeni makine ekle…</button>' : '') +
    // Vardiya belirle (2026-12-11, kullanici istegi): "tik atan kisi" admin yerine o anki vardiyanin GERCEK
    // isim(ler)inden gelsin - bkz. maintenance.js#personForShift. Otomatik tik anahtarinin aksine BU ekranda
    // (kullanicinin acikca istedigi yer).
    (isAdminRole() ? '<button type="button" class="icon-btn" data-act="shift-roster">Vardiya belirle…</button>' : '') +
    '</div>' +
    // Otomatik tik anahtari artik burada DEGIL: Telemetri > Ayarlar ekranina tasindi (2026-11-24, kullanici istegi)
    // - orasi zaten tek "yonetici ayarlari" sayfasi, bu ekranin kendi ayri bir Ayarlar'i yok (bkz. config-view.js).
    '<p class="hint" data-role="count"></p><div data-role="list"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);

  const itemsTable = (a) => {
    const canEdit = canWrite('bakim');
    return '<table class="tbl tbl-pl"><thead><tr><th>Bakım</th><th>Periyot</th><th>Sorumlu</th><th>Durum</th><th>Son yapılan</th><th></th></tr></thead><tbody>' +
      a.items.map((it) => `<tr class="${ROW_CLASS[it.status] ?? ''}">` +
        `<td>${escapeHtml(it.description)}${it.timingNote ? `<br><small class="hint">${escapeHtml(it.timingNote)}</small>` : ''}</td>` +
        `<td>${escapeHtml(periodText(it))}</td><td>${cellText(it.responsible)}</td>` +
        `<td>${it.status ? DUE_CHIP[it.status] : chip('none', '–', 'periyot tanımsız')}</td>` +
        `<td>${it.lastDoneOn ? `${dateText(it.lastDoneOn)}${it.lastDoneBy ? ` · ${escapeHtml(it.lastDoneBy)}` : ''}` : cellText(null)}</td>` +
        `<td>${canEdit ? `<button type="button" class="icon-btn icon-btn-sm" data-act="tick" data-asset="${a.id}" data-item="${it.id}">Tik at</button> ` : ''}` +
        `<button type="button" class="icon-btn icon-btn-sm" data-act="history" data-asset="${a.id}" data-item="${it.id}">Geçmiş</button></td></tr>`).join('') +
      '</tbody></table>';
  };

  const assetBlock = (a, open) => {
    const canEdit = canWrite('bakim');
    const badge = a.worstStatus ? DUE_CHIP[a.worstStatus] : '';
    return `<details class="grp mnt-asset" data-asset="${a.id}"${open ? ' open' : ''}>` +
      `<summary><b>${escapeHtml(assetLabel(a))}</b> ${a.active === 'pasif' ? chip('none', '–', 'pasif') : ''} ${badge}</summary>` +
      '<div class="grp-body">' +
      '<div class="dt-actions lib-grp-actions">' +
      (canEdit ? `<button type="button" class="icon-btn icon-btn-sm" data-act="free-log" data-kind="rutin" data-asset="${a.id}">Rutin bakım kaydı ekle…</button>` +
        `<button type="button" class="icon-btn icon-btn-sm" data-act="free-log" data-kind="arizi" data-asset="${a.id}">Arızi bakım kaydı ekle…</button>` : '') +
      (isAdminRole() ? `<button type="button" class="icon-btn icon-btn-sm" data-act="edit-asset" data-asset="${a.id}">Düzenle…</button>` : '') +
      '</div>' +
      (a.items.length === 0 ? '<p class="empty">Bu tip için bakım kalemi tanımlı değil.</p>' : itemsTable(a)) +
      '</div></details>';
  };

  function draw() {
    const types = st.types;
    if (types.length === 0) {
      $('count').textContent = st.q ? 'Eşleşen makine yok.' : `Henüz makine yok.${isAdminRole() ? ' "Excel\'den içeri aktar…" ya da "Yeni makine ekle…" ile başlayın.' : ''}`;
      $('list').innerHTML = '';
      return;
    }
    const totalAssets = types.reduce((n, t) => n + t.assets.length, 0);
    $('count').textContent = `${fmtNum(types.length)} makine tipi · ${fmtNum(totalAssets)} makine`;
    const searching = !!st.q;
    $('list').innerHTML = types.map((t) => {
      const open = searching || st.openTypes.has(t.id);
      const badge = t.worstStatus ? DUE_CHIP[t.worstStatus] : '';
      return `<details class="grp mnt-grp" data-type="${t.id}"${open ? ' open' : ''}>` +
        `<summary><b>${escapeHtml(t.name)}</b> <span class="hint">· ${fmtNum(t.assets.length)} makine</span> ${badge}</summary>` +
        '<div class="grp-body">' +
        (isAdminRole() ? '<div class="dt-actions lib-grp-actions">' +
          `<button type="button" class="icon-btn icon-btn-sm" data-act="edit-plan" data-type="${t.id}">Bu tipin bakım planını düzenle…</button>` +
          `<button type="button" class="icon-btn icon-btn-sm" data-act="new-asset" data-type="${t.id}">Yeni makine ekle…</button></div>` : '') +
        (t.assets.length === 0 ? '<p class="empty">Bu tipte henüz makine yok.</p>' : t.assets.map((a) => assetBlock(a, searching || st.openAssets.has(a.id))).join('')) +
        '</div></details>';
    }).join('');
  }

  async function load() {
    const seq = ++st.seq;
    $('count').innerHTML = 'Yükleniyor…';
    try {
      const r = await api(`/api/planning/maintenance?${new URLSearchParams({ q: st.q })}`);
      if (seq !== st.seq) return;
      st.types = r.types;
      draw();
    } catch (err) {
      if (seq !== st.seq) return;
      $('count').innerHTML = `Bakım verisi alınamadı: ${escapeHtml(err.message)} <button type="button" class="icon-btn icon-btn-sm" data-act="retry">Yeniden dene</button>`;
    }
  }

  const findAsset = (id) => {
    for (const t of st.types) { const a = t.assets.find((x) => x.id === id); if (a) return { type: t, asset: a }; }
    return null;
  };
  const findItem = (assetId, itemId) => {
    const hit = findAsset(assetId);
    return hit ? { ...hit, item: hit.asset.items.find((x) => x.id === itemId) } : null;
  };

  const search = debounce((value) => { st.q = value.trim(); load(); }, 250);
  host.oninput = (ev) => { if (ev.target.dataset?.role === 'q') search(ev.target.value); };
  host.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (d.matches?.('details.mnt-grp')) { const id = Number(d.dataset.type); if (d.open) st.openTypes.add(id); else st.openTypes.delete(id); }
    else if (d.matches?.('details.mnt-asset')) { const id = Number(d.dataset.asset); if (d.open) st.openAssets.add(id); else st.openAssets.delete(id); }
  }, true);
  host.onclick = (ev) => {
    if (ev.target.closest('[data-act="retry"]')) { load(); return; }
    if (ev.target.closest('[data-act="import-maintenance"]')) { openImportDialog(load); return; }
    if (ev.target.closest('[data-act="new-type"]')) { openTypeCreateDialog(load); return; }
    if (ev.target.closest('[data-act="shift-roster"]')) { openShiftRosterDialog(); return; }
    const newAssetBtn = ev.target.closest('[data-act="new-asset"]');
    if (newAssetBtn) { openAssetDialog(null, st.types, load, { defaultTypeId: newAssetBtn.dataset.type ? Number(newAssetBtn.dataset.type) : null }); return; }
    const editPlanBtn = ev.target.closest('[data-act="edit-plan"]');
    if (editPlanBtn) { const t = st.types.find((x) => x.id === Number(editPlanBtn.dataset.type)); if (t) openTypePlanDialog(t, load); return; }
    const editAssetBtn = ev.target.closest('[data-act="edit-asset"]');
    if (editAssetBtn) { const hit = findAsset(Number(editAssetBtn.dataset.asset)); if (hit) openAssetDialog(hit.asset, st.types, load); return; }
    const tickBtn = ev.target.closest('[data-act="tick"]');
    if (tickBtn) { const hit = findItem(Number(tickBtn.dataset.asset), Number(tickBtn.dataset.item)); if (hit?.item) openTickDialog(hit.asset, hit.item, load); return; }
    const historyBtn = ev.target.closest('[data-act="history"]');
    if (historyBtn) { const hit = findItem(Number(historyBtn.dataset.asset), Number(historyBtn.dataset.item)); if (hit?.item) openHistoryDialog(hit.asset, hit.item, hit.type); return; }
    const freeLogBtn = ev.target.closest('[data-act="free-log"]');
    if (freeLogBtn) { const hit = findAsset(Number(freeLogBtn.dataset.asset)); if (hit) openFreeLogDialog(hit.asset, freeLogBtn.dataset.kind, load); }
  };
  await load();
}

/* ============================================================================================== vardiya kadrosu */

/**
 * "Vardiya belirle…" (yalnız admin, 2026-12-11, kullanıcı isteği): her 2 haftada bir, admin önümüzdeki dönemde
 * gündüz/gece vardiyasında kimlerin çalıştığını buraya yazar (her satıra bir isim). "Kontrol" tiki atılırken
 * "Kim" alanı artık bu kadrodan, o anki vardiyaya göre otomatik doldurulur — hiçbir form ayrıca isim SORMAZ
 * (ortak/paylaşılan hesapta gerçekte kim tıkladığı bilinemediği için en iyi yaklaşıklık budur). AYNI GÜN
 * düzeltme: bir vardiyadaki TÜM isimler birden gösterilmiyor (kullanıcı: "hepsi çıkıyor, biri çıkmalı sadece") —
 * her tikte o vardiyanın kadrosundan RASTGELE TEK bir isim seçilir (`backend/planning/maintenance.js#personForShift`).
 */
function openShiftRosterDialog() {
  const m = openModal({ title: 'Vardiya belirle' });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let roster = null;
  let busy = false;
  let error = null;

  function draw() {
    const ta = (name, label, names) =>
      `<label class="fld pl-wide"><span>${label}</span><textarea name="${name}" rows="5" placeholder="Her satıra bir isim…" ${busy ? 'disabled' : ''}>${escapeHtml((names ?? []).join('\n'))}</textarea></label>`;
    m.body.innerHTML =
      '<p class="hint">Önümüzdeki dönemde gündüz ve gece vardiyasında kimler çalışıyorsa buraya (her satıra bir isim) yazın. "Kontrol" tiki atılırken "Kim" alanı artık bu kadrodan, o anki vardiyaya göre otomatik doldurulur (birden fazla isim varsa her tikte o vardiyadan rastgele biri seçilir).</p>' +
      '<form autocomplete="off">' +
      ta('gunduz', 'Gündüz vardiyası (07–19)', roster.gunduz) +
      ta('gece', 'Gece vardiyası (19–07)', roster.gece) +
      (roster.updatedAt ? `<p class="hint">Son güncelleme: ${dateTimeText(roster.updatedAt)}${roster.updatedBy ? ` · ${escapeHtml(roster.updatedBy)}` : ''}</p>` : '') +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      `<button type="submit" class="icon-btn btn-primary"${busy ? ' disabled' : ''}>Kaydet</button></div></form>`;
  }

  api('/api/planning/maintenance/shift-roster')
    .then((r) => { roster = r; draw(); })
    .catch((err) => { roster = { gunduz: [], gece: [] }; error = err.message; draw(); });

  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) m.close(); });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const lines = (v) => v.split('\n').map((s) => s.trim()).filter(Boolean);
    busy = true; error = null; draw();
    try {
      roster = await put('/api/planning/maintenance/shift-roster', { gunduz: lines(f.elements.gunduz.value), gece: lines(f.elements.gece.value) });
      m.close();
    } catch (err) {
      busy = false; error = err.message; draw();
    }
  });
}

/* ============================================================================================== tik at / rutin-arizi */

/** @param {object} asset @param {object} item @param {() => void} onDone */
function openTickDialog(asset, item, onDone) {
  const m = openModal({ title: 'Tik at' });
  let busy = false;
  let error = null;
  function draw() {
    m.body.innerHTML =
      `<p class="pl-wohead"><b>${escapeHtml(assetLabel(asset))}</b> · ${escapeHtml(item.description)} <span class="hint">· ${escapeHtml(periodText(item))}</span></p>` +
      '<form autocomplete="off"><div class="fld-grid">' +
      `<label class="fld"><span>Tarih</span><input name="doneOn" type="date" value="${isoDate(Date.now())}" required${busy ? ' disabled' : ''}></label>` +
      (item.requiresNote !== 'hayir' ? `<label class="fld"><span>Firma</span><input name="company" maxlength="120" autocomplete="off"${busy ? ' disabled' : ''}></label>` : '') +
      '</div>' +
      (item.requiresNote !== 'hayir' ? `<label class="fld"><span>Not</span><textarea name="description" rows="2" maxlength="500"${busy ? ' disabled' : ''}></textarea></label>` : '') +
      (item.requiresNote === 'degisimde' ? `<label class="pl-steps-opt"><input type="checkbox" name="changed"${busy ? ' disabled' : ''}> Değişim/müdahale yapıldı (Rutin Bakım Kaydı'na da düşer)</label>` : '') +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      `<button type="submit" class="icon-btn btn-primary"${busy ? ' disabled' : ''}>Tik at</button></div></form>`;
  }
  draw();
  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) m.close(); });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    busy = true; error = null; draw();
    try {
      await post(`/api/planning/maintenance/assets/${asset.id}/logs`, {
        itemId: item.id, doneOn: f.elements.doneOn.value,
        company: f.elements.company?.value, description: f.elements.description?.value, changed: f.elements.changed?.checked,
      });
      onDone(); m.close();
    } catch (e) { error = e.message; busy = false; draw(); }
  });
}

/** @param {object} asset @param {'rutin'|'arizi'} kind @param {() => void} onDone */
function openFreeLogDialog(asset, kind, onDone) {
  const m = openModal({ title: kind === 'rutin' ? 'Rutin bakım kaydı' : 'Arızi bakım kaydı' });
  let error = null;
  function draw() {
    m.body.innerHTML =
      `<p class="pl-wohead"><b>${escapeHtml(assetLabel(asset))}</b></p>` +
      '<form autocomplete="off"><div class="fld-grid">' +
      `<label class="fld"><span>Tarih</span><input name="doneOn" type="date" value="${isoDate(Date.now())}" required></label>` +
      '<label class="fld"><span>Firma</span><input name="company" maxlength="120" autocomplete="off"></label></div>' +
      '<label class="fld"><span>Yapılan işlem</span><textarea name="description" rows="3" maxlength="500"></textarea></label>' +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      '<button type="submit" class="icon-btn btn-primary">Kaydet</button></div></form>';
  }
  draw();
  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) m.close(); });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    error = null;
    try {
      await post(`/api/planning/maintenance/assets/${asset.id}/logs`, { kind, doneOn: f.elements.doneOn.value, company: f.elements.company.value, description: f.elements.description.value });
      onDone(); m.close();
    } catch (e) { error = e.message; draw(); }
  });
}

const MIN_GRID_YEAR = 2000;

/** Bir kutunun ipucu metni (hafta: tarih aralığı, ay: ay adı), sunucudaki hesapla AYNI basit (takvim haftası
 * DEĞİL, 1 Ocak'tan başlayan 7 günlük dilimler) — bkz. `backend/planning/maintenance.js` `yearGrid`. */
function gridBoxTitle(unit, i, year) {
  if (unit === 'ay') return `${MONTH_NAMES[i]} ${year}`;
  const fmt = (d) => d.toLocaleDateString('tr-TR', { day: '2-digit', month: 'short' });
  const start = new Date(year, 0, 1 + i * 7);
  const end = new Date(year, 0, 7 + i * 7);
  return `Hafta ${i + 1} · ${fmt(start)} – ${fmt(end)} ${year}`;
}

/** Bir yıl için hafta/ay kutularını 26'lık (hafta) ya da 12'lik (ay) tek satırlık tablo satırlarına böler —
 * kağıt EYS.FR.016'daki "1-26 / 27-52" iki satırlı düzenin BİREBİR aynısı. */
function gridRows(unit, boxes) {
  return unit === 'hafta' ? [boxes.slice(0, 26), boxes.slice(26, 52)] : [boxes];
}

/**
 * "Geçmiş" penceresinin yerine (2026-12-03, kullanıcı isteği — "paketlemedeki gibi görsel bir form istiyorum,
 * aynı zamanda yazdırılabilir de olmalı"): EYS.FR.016 "Bakım Kayıt Formu"nun kağıttaki düzenini birebir izleyen,
 * BASILABİLİR bir form — `planning-packing-form.js`'teki "Formu yazdır…" ile AYNI desen (`.pl-form-dlg`,
 * `printModal`, `.pl-form-actions` yazdırmada gizlenir). Kalemin periyoduna göre 52 haftalık ya da 12 aylık
 * numaralı kutu, seçili yılda en az bir "kontrol" tiki varsa SİYAH DOLU (renk değil — B/W yazıcıda da ayırt
 * edilsin); sunucu yalnız boolean dizi döner (`backend/planning/maintenance.js` `yearGrid`). ◀ ▶ ile yıl
 * değiştirilebilir (yazdırmada gizlenir, `.pl-form-actions`); altta o yılın kayıtlı tikleri (tarih/saat/kim/
 * firma/not/değişim) basılı tabloda.
 * @param {object} asset @param {object} item @param {object} type
 */
async function openHistoryDialog(asset, item, type) {
  const m = openModal({ title: `Yazdır · ${item.description}`, wide: true });
  m.dlg.classList.add('pl-form-dlg');
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  const gridUnit = (item.periodUnit === 'ay' || item.periodUnit === 'yil') ? 'ay' : 'hafta';
  const st = { year: new Date().getFullYear(), grid: null, gridErr: null, logs: null, logsErr: null };

  function gridTableHtml() {
    if (st.gridErr) return `<p class="notice notice-sim">${escapeHtml(st.gridErr)}</p>`;
    if (st.grid == null) return '<p class="hint">Yükleniyor…</p>';
    return `<table class="pl-mnt-grid">${gridRows(gridUnit, st.grid.boxes).map((row, ri) =>
      `<tr>${row.map((on, i) => {
        const n = ri * 26 + i + 1;
        return `<td class="${on ? 'is-on' : ''}" title="${escapeHtml(gridBoxTitle(gridUnit, n - 1, st.year))}">${n}</td>`;
      }).join('')}</tr>`).join('')}</table>`;
  }

  function logsTableHtml() {
    if (st.logsErr) return `<p class="notice notice-sim">${escapeHtml(st.logsErr)}</p>`;
    if (st.logs == null) return '<p class="hint">Yükleniyor…</p>';
    if (st.logs.length === 0) return '<p class="hint">Bu yıl hiç tik yok.</p>';
    // Saat, `doneOn`dan DEGIL `createdAt`'ten gelir: `doneOn` yalniz TARIH tutar (kagit formla ayni, usta bir
    // gecmis tarihi secebilir); `createdAt` kaydin GERCEKTEN ne zaman olustugudur (otomatik tikte rastgele secilen saat).
    return '<table class="pl-mnt-log"><thead><tr><th>Tarih</th><th>Saat</th><th>Kim</th><th>Firma</th><th>Not</th><th>Değişim</th></tr></thead><tbody>' +
      st.logs.map((l) => `<tr><td>${dateText(l.doneOn)}</td><td>${timeText(l.createdAt)}</td><td>${cellText(l.person)}</td><td>${cellText(l.company)}</td><td>${cellText(l.description)}</td><td>${l.changed ? '✓' : ''}</td></tr>`).join('') +
      '</tbody></table>';
  }

  function draw() {
    m.body.innerHTML =
      '<div class="dt-actions pl-form-actions"><button type="button" class="icon-btn btn-primary" data-act="print">Yazdır</button></div>' +
      '<p class="hint pl-form-actions">A4 dikey. Yıl, kutuların ve kayıt tablosunun hangi yıla ait olduğunu belirler.</p>' +
      '<div class="pl-mnt">' +
      '<div class="pl-mnt-head"><div class="pl-mnt-title">BAKIM KAYIT FORMU</div>' +
      `<div class="pl-mnt-no"><span class="pl-f-label">${FORM_NO}</span> · ${escapeHtml(new Date().toLocaleDateString('tr-TR'))}</div></div>` +
      '<div class="pl-mnt-meta">' +
      `<div><span class="pl-f-label">Makine adı</span> <b>${escapeHtml(type.name)}</b></div>` +
      `<div><span class="pl-f-label">Makina no</span> <b>${cellText(asset.assetNo)}</b></div>` +
      `<div><span class="pl-f-label">Sicil kart no</span> <b>${cellText(asset.sicilNo)}</b></div>` +
      '</div>' +
      `<p class="pl-mnt-item"><span class="pl-f-label">Bakım</span> <b>${escapeHtml(item.description)}</b> <span class="hint">· ${escapeHtml(periodText(item))}</span></p>` +
      `<div class="pl-mnt-sub"><span>${gridUnit === 'hafta' ? 'Haftalık Bakım Takip Çizelgesi' : 'Aylık Bakım Takip Çizelgesi'}</span>` +
      '<span class="pl-form-actions">' +
      `<button type="button" class="icon-btn icon-btn-sm" data-act="year-prev"${st.year <= MIN_GRID_YEAR ? ' disabled' : ''} aria-label="Önceki yıl">◀</button>` +
      ` <span class="pl-mnt-year">${st.year}</span> ` +
      `<button type="button" class="icon-btn icon-btn-sm" data-act="year-next"${st.year >= new Date().getFullYear() ? ' disabled' : ''} aria-label="Sonraki yıl">▶</button>` +
      '</span></div>' +
      gridTableHtml() +
      '<div class="pl-mnt-sub">Kayıtlar</div>' +
      logsTableHtml() +
      `<p class="pl-mnt-foot">${FORM_NO} · Sistemden basıldı ${escapeHtml(new Date().toLocaleString('tr-TR', { hour12: false }))}</p>` +
      '</div>';
  }

  async function load() {
    st.grid = null; st.gridErr = null; st.logs = null; st.logsErr = null;
    draw();
    const yearStart = `${st.year}-01-01`;
    const yearEnd = `${st.year}-12-31`;
    await Promise.all([
      api(`/api/planning/maintenance/assets/${asset.id}/items/${item.id}/grid?${new URLSearchParams({ year: st.year })}`)
        .then((r) => { st.grid = r; }).catch((e) => { st.gridErr = e.message; }),
      api(`/api/planning/maintenance/assets/${asset.id}/logs?${new URLSearchParams({ itemId: item.id, kind: 'kontrol', from: yearStart, to: yearEnd, limit: 1000 })}`)
        .then((r) => { st.logs = r.items; }).catch((e) => { st.logsErr = e.message; }),
    ]);
    draw();
  }

  m.body.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-act="print"]')) { printModal(); return; }
    if (ev.target.closest('[data-act="year-prev"]:not([disabled])')) { st.year -= 1; load(); return; }
    if (ev.target.closest('[data-act="year-next"]:not([disabled])')) { st.year += 1; load(); }
  });
  await load();
}

/* ============================================================================================== tip / plan (yalniz yonetici) */

/** @param {() => void} onDone */
function openTypeCreateDialog(onDone) {
  const m = openModal({ title: 'Yeni makine tipi' });
  let error = null;
  function draw() {
    m.body.innerHTML =
      '<form autocomplete="off"><div class="fld-grid">' +
      '<label class="fld"><span>Tip adı *</span><input name="name" maxlength="80" required autocomplete="off"></label>' +
      '<label class="fld"><span>Not</span><input name="note" maxlength="500" autocomplete="off"></label></div>' +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      '<button type="submit" class="icon-btn btn-primary">Ekle</button></div></form>';
  }
  draw();
  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) m.close(); });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    error = null;
    try {
      await post('/api/planning/maintenance/types', { name: f.elements.name.value, note: f.elements.note.value });
      onDone(); m.close();
    } catch (e) { error = e.message; draw(); }
  });
}

function itemEditForm(it) {
  const id = it ? it.id : 'new';
  const anchors = new Set(it?.anchorMonths ?? []);
  return `<form data-item="${id}" autocomplete="off"><div class="fld-grid">` +
    `<label class="fld"><span>Açıklama *</span><input name="description" maxlength="300" required value="${escapeHtml(it?.description ?? '')}"></label>` +
    `<label class="fld"><span>Sorumlu</span><input name="responsible" maxlength="80" value="${escapeHtml(it?.responsible ?? '')}" placeholder="CNC Operatörü"></label>` +
    `<label class="fld"><span>Birim</span><select name="periodUnit">${Object.entries(UNIT_LABEL).map(([v, l]) => `<option value="${v}"${(it?.periodUnit ?? 'gun') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` +
    `<label class="fld"><span>Kaç birimde bir</span><input name="periodEvery" inputmode="numeric" value="${it?.periodEvery ?? 1}"></label>` +
    `<label class="fld"><span>Birim içinde kaç kez</span><input name="timesPerPeriod" inputmode="numeric" value="${it?.timesPerPeriod ?? 1}"></label>` +
    `<label class="fld"><span>Kayıt</span><select name="requiresNote">${Object.entries(REQUIRES_LABEL).map(([v, l]) => `<option value="${v}"${(it?.requiresNote ?? 'hayir') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` +
    `<label class="fld"><span>Zamanlama notu</span><input name="timingNote" maxlength="200" value="${escapeHtml(it?.timingNote ?? '')}" placeholder="Her vardiya başlarken"></label>` +
    `<label class="fld"><span>Durum</span><select name="active"><option value="aktif"${(it?.active ?? 'aktif') === 'aktif' ? ' selected' : ''}>Aktif</option><option value="pasif"${it?.active === 'pasif' ? ' selected' : ''}>Pasif</option></select></label>` +
    '</div><p class="hint">Takvime sabit aylar (yalnız ay/yıl birimi; boş bırakılırsa periyot her zaman son yapılandan sonra sayılır):</p>' +
    `<div class="mnt-months">${MONTH_NAMES.map((name, i) => `<label><input type="checkbox" name="month${i + 1}"${anchors.has(i + 1) ? ' checked' : ''}> ${name}</label>`).join('')}</div>` +
    '<div class="dt-actions">' + (it ? `<button type="button" class="icon-btn" data-act="delete-item" data-item="${it.id}">Sil</button>` : '') +
    `<button type="submit" class="icon-btn btn-primary">${it ? 'Kaydet' : 'Kalemi ekle'}</button></div></form>`;
}

/** @param {object} type @param {() => void} onDone */
function openTypePlanDialog(type, onDone) {
  const m = openModal({ title: `"${type.name}" bakım planı`, wide: true });
  let items = [...type.items].sort((a, b) => a.sortOrder - b.sortOrder);
  let adding = false;
  let error = null;

  function draw() {
    m.body.innerHTML =
      '<p class="hint">Periyotları burada yönetici ayarlar; usta ekranda yalnızca tik atar.</p>' +
      items.map((it) => `<details class="grp"><summary><b>${escapeHtml(it.description)}</b> <span class="hint">· ${escapeHtml(periodText(it))}</span>${it.active === 'pasif' ? ` ${chip('none', '–', 'pasif')}` : ''}</summary><div class="grp-body">${itemEditForm(it)}</div></details>`).join('') +
      (adding ? `<details class="grp" open><summary><b>Yeni kalem</b></summary><div class="grp-body">${itemEditForm(null)}</div></details>` :
        '<div class="dt-actions"><button type="button" class="icon-btn" data-act="add-item">+ Bakım kalemi ekle</button></div>') +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button></div>';
  }
  draw();
  m.body.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-act="close"]')) { m.close(); return; }
    if (ev.target.closest('[data-act="add-item"]')) { adding = true; draw(); return; }
    const delBtn = ev.target.closest('[data-act="delete-item"]');
    if (delBtn) {
      const id = Number(delBtn.dataset.item);
      const it = items.find((x) => x.id === id);
      if (!it || !window.confirm(`"${it.description}" silinsin mi?`)) return;
      del(`/api/planning/maintenance/items/${id}`).then(() => { items = items.filter((x) => x.id !== id); onDone(); draw(); }).catch((e) => { error = e.message; draw(); });
    }
  });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const id = f.dataset.item;
    error = null;
    const anchorMonths = Array.from({ length: 12 }, (_, i) => i + 1).filter((n) => f.elements[`month${n}`].checked);
    const body = {
      description: f.elements.description.value, responsible: f.elements.responsible.value,
      periodUnit: f.elements.periodUnit.value, periodEvery: f.elements.periodEvery.value,
      timesPerPeriod: f.elements.timesPerPeriod.value, requiresNote: f.elements.requiresNote.value,
      timingNote: f.elements.timingNote.value, active: f.elements.active.value,
      anchorMonths: anchorMonths.length ? anchorMonths : null,
    };
    try {
      if (id === 'new') { const created = await post(`/api/planning/maintenance/types/${type.id}/items`, body); items.push(created); adding = false; }
      else { const updated = await put(`/api/planning/maintenance/items/${id}`, body); items = items.map((x) => (x.id === updated.id ? updated : x)); }
      onDone(); draw();
    } catch (e) { error = e.message; draw(); }
  });
}

/* ============================================================================================== makine (asset) */

/** @param {object|null} asset @param {object[]} types @param {() => void} onDone */
function openAssetDialog(asset, types, onDone, { defaultTypeId = null } = {}) {
  const editable = isAdminRole();
  const m = openModal({ title: asset ? 'Makine' : 'Yeni makine', wide: true });
  let a = asset;
  let error = null;
  const v = (k) => (a ? a[k] : null);
  function draw() {
    m.body.innerHTML =
      (a ? `<p class="pl-wohead"><b>${escapeHtml(assetLabel(a))}</b></p>` : '') +
      '<form autocomplete="off"><div class="fld-grid">' +
      `<label class="fld"><span>Makine tipi *</span><select name="typeId" required${editable ? '' : ' disabled'}>` +
      types.map((t) => `<option value="${t.id}"${(v('typeId') ?? defaultTypeId) === t.id ? ' selected' : ''}>${escapeHtml(t.name)}</option>`).join('') + '</select></label>' +
      `<label class="fld"><span>Sicil no</span><input name="sicilNo" maxlength="40" value="${escapeHtml(v('sicilNo') ?? '')}" autocomplete="off"${editable ? '' : ' readonly'}></label>` +
      `<label class="fld"><span>Makine numarası</span><input name="assetNo" maxlength="40" value="${escapeHtml(v('assetNo') ?? '')}" autocomplete="off"${editable ? '' : ' readonly'}></label>` +
      `<label class="fld"><span>Marka</span><input name="brand" maxlength="80" value="${escapeHtml(v('brand') ?? '')}" autocomplete="off"${editable ? '' : ' readonly'}></label>` +
      `<label class="fld"><span>Model</span><input name="model" maxlength="80" value="${escapeHtml(v('model') ?? '')}" autocomplete="off"${editable ? '' : ' readonly'}></label>` +
      `<label class="fld"><span>Motor gücü (KW)</span><input name="motorPowerKw" inputmode="decimal" value="${v('motorPowerKw') ?? ''}" autocomplete="off"${editable ? '' : ' readonly'}></label>` +
      `<label class="fld"><span>Satınalma tarihi/notu</span><input name="purchaseNote" maxlength="80" value="${escapeHtml(v('purchaseNote') ?? '')}" autocomplete="off"${editable ? '' : ' readonly'}></label>` +
      `<label class="fld"><span>CNC makine kimliği</span><input name="cncMachineId" maxlength="20" value="${escapeHtml(v('cncMachineId') ?? '')}" placeholder="CNC-05 (isteğe bağlı)" autocomplete="off"${editable ? '' : ' readonly'}></label>` +
      `<label class="fld"><span>Durum</span><select name="active"${editable ? '' : ' disabled'}><option value="aktif"${v('active') !== 'pasif' ? ' selected' : ''}>Aktif</option><option value="pasif"${v('active') === 'pasif' ? ' selected' : ''}>Pasif</option></select></label>` +
      '</div>' +
      `<label class="fld"><span>Not</span><textarea name="note" rows="2" maxlength="1000"${editable ? '' : ' readonly'}>${escapeHtml(v('note') ?? '')}</textarea></label>` +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions">' +
      (editable && a ? '<button type="button" class="icon-btn" data-act="delete">Sil…</button>' : '') +
      '<button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      (editable ? `<button type="submit" class="icon-btn btn-primary">${a ? 'Kaydet' : 'Makineyi ekle'}</button>` : '') +
      '</div></form>';
  }
  draw();
  m.body.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-act="close"]')) { m.close(); return; }
    if (ev.target.closest('[data-act="delete"]')) {
      if (!window.confirm(`"${assetLabel(a)}" silinsin mi?`)) return;
      del(`/api/planning/maintenance/assets/${a.id}`).then(() => { onDone(); m.close(); }).catch((e) => { error = e.message; draw(); });
    }
  });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    error = null;
    try {
      const body = {
        typeId: Number(f.elements.typeId.value), sicilNo: f.elements.sicilNo.value, assetNo: f.elements.assetNo.value,
        brand: f.elements.brand.value, model: f.elements.model.value, motorPowerKw: f.elements.motorPowerKw.value,
        purchaseNote: f.elements.purchaseNote.value, cncMachineId: f.elements.cncMachineId.value,
        active: f.elements.active.value, note: f.elements.note.value,
      };
      a = a ? await put(`/api/planning/maintenance/assets/${a.id}`, body) : await post('/api/planning/maintenance/assets', body);
      onDone(); draw();
    } catch (e) { error = e.message; draw(); }
  });
}

/* ============================================================================================== Excel'den ilk sefer icin iceri aktarma */

/** Setup kurulumunda İLK SEFER için: gerçek Bakım Sicil Kartları Excel'ini yükler. Yalnız yönetici (uç de kayıtsız → admin). */
function openImportDialog(onDone) {
  const m = openModal({ title: 'Excel\'den içeri aktar (Bakım Sicil Kartları)' });
  let busy = false;
  let error = null;
  let result = null;
  function draw() {
    m.body.innerHTML =
      '<p class="hint">Bakım Sicil Kartları Excel\'ini seçin (her sayfa bir makine). Bu, kurulumdan sonra İLK SEFER için mevcut hâli aktarır; ' +
      'sicil no zaten kayıtlıysa o sayfa atlanır — iki kez yüklemek güvenlidir.</p>' +
      `<input type="file" accept=".xlsx" data-role="file"${busy ? ' disabled' : ''}>` +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      (result ? `<p class="notice">${fmtNum(result.addedAssets)} makine, ${fmtNum(result.addedTypes)} yeni tip eklendi, ${fmtNum(result.skipped)} sayfa atlandı (${fmtNum(result.totalSheets)} sayfa okundu).` +
        (result.warnings.length ? `<br>${result.warnings.map((w) => escapeHtml(w)).join('<br>')}</p>` : '</p>') : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button></div>';
  }
  draw();
  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) { m.close(); if (result) onDone(); } });
  m.body.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    busy = true; error = null; result = null; draw();
    try {
      result = await api('/api/planning/maintenance/import', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer() });
    } catch (e) { error = e.message; } finally { busy = false; draw(); }
  });
}
