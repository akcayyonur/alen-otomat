/**
 * Planlama > Ölçüm cihazları takip (EYS.LS.006 "Ölçüm Cihazları Takip Listesi"): mastar/kumpas/mihengir/görüş
 * sistemi vb. ölçüm ekipmanının envanteri + kalibrasyon zamanlaması. `products`/ölçü planıyla HİÇ BAĞLANMAZ
 * (Numune Takip ile aynı ilke) — kategori serbest metin, "yeniler de satın alınıyor" (kullanıcı), kısıtlanmaz.
 *
 * Satır rengi (yeşil/sarı/kırmızı), gerçek EYS.LS.006 Excel'indeki koşullu biçimlendirmeyle BİREBİR: `calibration`
 * alanı sunucuda hesaplanır (bkz. `backend/planning/measuring-devices.js` `calibrationStatus`), burada yalnız
 * gösterilir. Renk tek başına değil, her zaman ikon+etiket çipiyle birlikte (CLAUDE.md §7).
 *
 * **"Kalibrasyona gönderildi" (sarı, 2026-12-03):** `calibration === 'gonderildi'` tarih hesabından BAĞIMSIZ,
 * düzenleme ekranından elle açılan dördüncü bir durum — cihaz fiilen kalibrasyona gidip elde yokken yanlış bir
 * "kalibrasyonlu"/"zamanı gelmiş" izlenimi vermesin diye.
 *
 * **Filtre ve "benzer cihaz / yedek" (2026-12-03):** arama kutusunun yanındaki "Filtre" düğmesi Durum, Cihaz
 * tanımı, Bölüm, Kalibrasyon'u TEK pencerede toplar (Cihaz tanımı/Bölüm, var olan DISTINCT değerlerden seçilir —
 * `/api/planning/devices/names`/`departments`). Düzenleme penceresindeki "Benzer cihazlar (olası yedek)" bölümü
 * aynı kategori+tanım+marka+ölçüm aralığı+çözünürlük+mastar özelliğini paylaşan başka cihazları listeler —
 * kalibrasyona giden bir cihazın yerine bakılacak bir yedeği olup olmadığını görmek için.
 *
 * **Liste sütunlarına "Mastar özelliği" ve "Ölçüm aralığı" eklendi (2026-12-09, kullanıcı isteği):** mastarda
 * halka mı tampon mu, ölçüm aralığında konik mi geçer/geçmez mi — ikisi de önceden yalnız düzenleme penceresinde
 * görünüyordu, artık listede ve basılan listede de sütun. **Aynı oturumda "Bölüm" filtresindeki yinelenen kayıt
 * (yazım farkı: boşluk/tire/büyük-küçük harf) düzeltildi** — bkz. `backend/planning/measuring-devices.js`
 * `deptKey`/`departments`.
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import {
  put, del, cellText, fmtNum, dateText, debounce, openModal, chip, canWrite, isAdminRole, openListPrint, truncCell, isoDate, sizeText,
} from './planning-common.js';

const CAL_CHIP = Object.freeze({
  yesil: chip('ok', '✓', 'kalibrasyonlu'),
  sari: chip('warn', '◔', 'vaktine 1 ay var'),
  kirmizi: chip('bad', '✕', 'zamanı gelmiş'),
  bilinmiyor: chip('none', '–', 'tarih yok'),
  pasif: chip('none', '–', 'pasif'),
  gonderildi: chip('warn', '↻', 'kalibrasyona gönderildi'),
});
const CAL_LABEL = Object.freeze({
  yesil: 'Kalibrasyonlu', sari: 'Vaktine 1 ay var', kirmizi: 'Zamanı gelmiş', bilinmiyor: 'Tarih yok',
  pasif: 'Pasif', gonderildi: 'Kalibrasyona gönderildi',
});
const rowClass = (cal) => (cal === 'yesil' ? ' pl-done' : (cal === 'sari' || cal === 'gonderildi') ? ' pl-waiting' : cal === 'kirmizi' ? ' pl-rejected' : cal === 'pasif' ? ' pl-cancelled' : '');
const USABLE_LABEL = Object.freeze({ kullanilabilir: 'Kullanılabilir', kullanilamaz: 'Kullanılamaz' });
const CATEGORY_OPTIONS = ['Mastar', 'Kumpas', 'Mihengir', 'Kameralı Görüntüleme', 'Mikrometre', 'Terazi'];

/** "yyyy-aa-gg" -> aynı ay/gün, bir yıl sonrası (kullanıcı isteği: kalibrasyon tarihi girilince gelecek kalibrasyon tarihi otomatik 1 yıl ileri atar). */
const plusOneYear = (isoDateStr) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDateStr ?? '');
  return m ? `${String(Number(m[1]) + 1).padStart(4, '0')}-${m[2]}-${m[3]}` : '';
};

/* ============================================================================================== liste */

/** @param {HTMLElement} host */
export async function renderDevices(host) {
  const canEdit = canWrite('olcucihazlari');
  const st = { q: '', active: 'aktif', calibration: '', category: '', name: '', department: '', items: [], total: 0, seq: 0 };
  host.innerHTML =
    '<div class="pl-bar"><input type="search" class="pl-search" data-role="q" placeholder="Takip no, cihaz tanımı, seri no ara…" aria-label="Ölçüm cihazı ara">' +
    '<button type="button" class="icon-btn" data-act="filter" data-role="filter-btn">Filtre</button>' +
    '<button type="button" class="icon-btn" data-act="print">Listeyi yazdır</button>' +
    (isAdminRole() ? '<button type="button" class="icon-btn" data-act="import-devices">Excel\'den içeri aktar…</button>' : '') +
    (canEdit ? '<button type="button" class="icon-btn btn-primary" data-act="new">Yeni ölçüm cihazı ekle</button>' : '') + '</div>' +
    '<p class="hint" data-role="count"></p>' +
    '<div class="table-wrap table-wrap-tall" data-role="list"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);
  const hasFilter = () => st.active !== 'aktif' || st.calibration !== '' || st.category !== '' || st.name !== '' || st.department !== '';

  function updateFilterButton() {
    const n = [st.active !== 'aktif', st.calibration !== '', st.category !== '', st.name !== '', st.department !== ''].filter(Boolean).length;
    $('filter-btn').textContent = n > 0 ? `Filtre (${n})` : 'Filtre';
  }

  function draw() {
    $('count').textContent = st.total === 0
      ? (st.q || hasFilter() ? 'Eşleşen ölçüm cihazı yok.' : `Henüz ölçüm cihazı yok.${canEdit ? ' "Yeni ölçüm cihazı ekle" ile başlayın.' : ''}`)
      : `${fmtNum(st.total)} ölçüm cihazı`;
    $('list').innerHTML = st.items.length === 0 ? '' :
      '<table class="tbl tbl-pl"><thead><tr><th>Kategori</th><th>Takip no</th><th>Cihaz tanımı</th><th>Seri no</th><th>Mastar özelliği</th><th>Ölçüm aralığı</th><th>Bölüm</th><th>Kalibrasyon</th><th>Gelecek tarih</th><th>Cihaz durumu</th>' +
      '<th class="ctr">Not</th><th class="ctr">Hata</th><th>Dosya</th></tr></thead><tbody>' +
      st.items.map((d) =>
        `<tr class="pl-row${rowClass(d.calibration)}" data-id="${d.id}" tabindex="0"><td>${cellText(d.category)}</td><td class="mono">${cellText(d.trackingNo)}</td>` +
        `<td class="trunc"${truncCell(d.name)}>${cellText(d.name)}</td><td class="mono">${cellText(d.serialNo)}</td>` +
        `<td>${cellText(d.gaugeType)}</td><td>${cellText(d.measureRange)}</td>` +
        `<td class="trunc-wide"${truncCell(d.department)}>${cellText(d.department)}</td>` +
        `<td>${CAL_CHIP[d.calibration] ?? d.calibration}</td><td>${dateText(d.nextCalibrationOn)}</td>` +
        `<td>${d.usable === 'kullanilamaz' ? chip('bad', '✕', 'kullanılamaz') : cellText(USABLE_LABEL[d.usable])}</td>` +
        `<td class="ctr"${d.note ? ` title="${escapeHtml(d.note)}"` : ''}>${d.note ? '✓' : '<span class="is-null">—</span>'}</td>` +
        `<td class="ctr"${d.issueNote ? ` title="${escapeHtml(d.issueNote)}"` : ''}>${d.issueNote ? '✓' : '<span class="is-null">—</span>'}</td>` +
        `<td>${d.fileCount > 0 ? chip('ok', '📄', `${fmtNum(d.fileCount)} dosya`) : chip('none', '–', 'yok')}</td></tr>`).join('') +
      '</tbody></table>';
  }

  async function load() {
    const seq = ++st.seq;
    $('count').innerHTML = 'Yükleniyor…';
    try {
      const r = await api(`/api/planning/devices?${new URLSearchParams({
        q: st.q, active: st.active, calibration: st.calibration, category: st.category, name: st.name, department: st.department, limit: 1000,
      })}`);
      if (seq !== st.seq) return;
      st.total = r.total; st.items = r.items;
      draw();
    } catch (err) {
      if (seq !== st.seq) return;
      $('count').innerHTML = `Ölçüm cihazları alınamadı: ${escapeHtml(err.message)} <button type="button" class="icon-btn icon-btn-sm" data-act="retry">Yeniden dene</button>`;
    }
  }

  const search = debounce((value) => { st.q = value.trim(); load(); }, 250);
  host.oninput = (ev) => { if (ev.target.dataset?.role === 'q') search(ev.target.value); };
  host.onclick = (ev) => {
    if (ev.target.closest('[data-act="retry"]')) { load(); return; }
    if (ev.target.closest('[data-act="new"]')) { openDeviceDialog(null, load); return; }
    if (ev.target.closest('[data-act="import-devices"]')) { openImportDialog(load); return; }
    if (ev.target.closest('[data-act="filter"]')) {
      openFilterDialog(st, () => { updateFilterButton(); load(); });
      return;
    }
    if (ev.target.closest('[data-act="print"]')) {
      openListPrint({
        title: 'Ölçüm Cihazları Takip Listesi', formNo: 'EYS.LS.006',
        heads: ['Kategori', 'Takip no', 'Cihaz tanımı', 'Seri no', 'Mastar özelliği', 'Ölçüm aralığı', 'Bölüm', 'Kalibrasyon', 'Gelecek tarih', 'Cihaz durumu'],
        rows: st.items.map((d) => [d.category, d.trackingNo, d.name, d.serialNo, d.gaugeType, d.measureRange, d.department,
          CAL_LABEL[d.calibration] ?? d.calibration, dateText(d.nextCalibrationOn).replace(/<[^>]+>/g, ''), USABLE_LABEL[d.usable] ?? d.usable]),
      });
      return;
    }
    const row = ev.target.closest('.pl-row');
    if (row) openDeviceDialog(Number(row.dataset.id), load);
  };
  updateFilterButton();
  await load();
}

/* ============================================================================================== filtre */

/**
 * Durum + Kategori + Cihaz tanımı + Bölüm + Kalibrasyon — tek pencerede 5 alan (kullanıcı isteği, 2026-12-03;
 * Kategori 2026-12-09'da eklendi). Kategori/Cihaz tanımı/Bölüm açılır kutuları var olan DISTINCT değerlerden
 * gelir (serbest metin değil, seçilir).
 * @param {{active: string, calibration: string, category: string, name: string, department: string}} st @param {() => void} onApply
 */
function openFilterDialog(st, onApply) {
  const m = openModal({ title: 'Ölçüm cihazı filtrele' });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  Promise.all([
    api('/api/planning/devices/categories').catch(() => ({ items: [] })),
    api('/api/planning/devices/names').catch(() => ({ items: [] })),
    api('/api/planning/devices/departments').catch(() => ({ items: [] })),
  ]).then(([{ items: categories }, { items: names }, { items: departments }]) => {
    const opts = (list, cur) => '<option value="">Tümü</option>' +
      list.map((v) => `<option value="${escapeHtml(v)}"${v === cur ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('');
    const calOpts = Object.entries(CAL_LABEL).filter(([k]) => k !== 'pasif')
      .map(([k, lbl]) => `<option value="${k}"${st.calibration === k ? ' selected' : ''}>${escapeHtml(lbl)}</option>`).join('');
    m.body.innerHTML =
      '<form autocomplete="off"><div class="fld-grid">' +
      `<label class="fld"><span>Durum</span><select name="active">` +
      `<option value="aktif"${st.active === 'aktif' ? ' selected' : ''}>Aktif</option>` +
      `<option value="pasif"${st.active === 'pasif' ? ' selected' : ''}>Pasif</option>` +
      `<option value=""${st.active === '' ? ' selected' : ''}>Tümü</option></select></label>` +
      `<label class="fld"><span>Kategori</span><select name="category">${opts(categories, st.category)}</select></label>` +
      `<label class="fld"><span>Cihaz tanımı</span><select name="name">${opts(names, st.name)}</select></label>` +
      `<label class="fld"><span>Bölüm</span><select name="department">${opts(departments, st.department)}</select></label>` +
      `<label class="fld"><span>Kalibrasyon</span><select name="calibration"><option value=""${st.calibration === '' ? ' selected' : ''}>Tümü</option>${calOpts}</select></label>` +
      '</div><div class="dt-actions"><button type="button" class="icon-btn" data-act="clear">Temizle</button>' +
      '<button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      '<button type="submit" class="icon-btn btn-primary">Uygula</button></div></form>';
  });
  m.body.addEventListener('click', (ev) => {
    if (!ev.target.closest('[data-act="clear"]')) return;
    st.active = 'aktif'; st.calibration = ''; st.category = ''; st.name = ''; st.department = '';
    m.close();
    onApply();
  });
  m.body.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    st.active = f.elements.active.value;
    st.calibration = f.elements.calibration.value;
    st.category = f.elements.category.value;
    st.name = f.elements.name.value;
    st.department = f.elements.department.value;
    m.close();
    onApply();
  });
}

/* ============================================================================================== form / duzenle */

/**
 * Ölçüm cihazı detay/düzenle penceresi: yeni (id=null) ya da var olan kayıt. Salt okuma rolü (yalnız 'read') görür, değiştiremez.
 * @param {number|null} id @param {() => void} [onDone]
 */
export async function openDeviceDialog(id, onDone = () => {}) {
  const editable = canWrite('olcucihazlari');
  const m = openModal({ title: id ? 'Ölçüm cihazı' : 'Yeni ölçüm cihazı', wide: true });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let d = null;
  if (id) {
    try { d = await api(`/api/planning/devices/${id}`); } catch (err) { m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`; return; }
  }
  let error = null;

  // Kalibrasyon sertifikasi PDF'leri (2026-11-25, kullanici istegi): yalniz VAR OLAN cihazda (yeni cihazda henuz
  // id yok); "Düzenle" ile ayni desen numune takip / teknik resim takip'teki dosya ekleme ile (addDrawing/
  // uploadDrawings), AYRICA bu kutunun uzerine surukle-birak da calisir.
  let files = d ? null : [];
  let filesErr = null;

  function filesHtml() {
    if (!d) return '';
    if (files == null) return '<section class="dr-box" data-role="files-box"><h4 class="sub">Kalibrasyon sertifikası / dosyalar (PDF)</h4><p class="hint">Dosyalar yükleniyor…</p></section>';
    return (
      '<section class="dr-box" data-role="files-box"><h4 class="sub">Kalibrasyon sertifikası / dosyalar (PDF)</h4>' +
      (files.length === 0
        ? '<p class="hint">Henüz PDF yok.</p>'
        : `<ol class="dr-list">${files.map((f) =>
          `<li><span class="dr-name">${escapeHtml(f.name)}</span> <small class="hint">${f.pages} sayfa · ${escapeHtml(sizeText(f.size))}</small> ` +
          `<a href="/api/planning/device-files/${f.id}" target="_blank" rel="noopener">Aç</a>` +
          (editable ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="file-del" data-id="${f.id}" aria-label="${escapeHtml(f.name)} dosyasını kaldır">Kaldır</button>` : '') +
          '</li>').join('')}</ol>`) +
      (editable
        ? (files.length >= 8
          ? '<p class="hint">En çok 8 PDF eklenebilir.</p>'
          : '<label class="dr-up"><span class="icon-btn">PDF yükle…</span><input type="file" accept="application/pdf,.pdf" multiple data-role="file-input" aria-label="Kalibrasyon sertifikası PDF dosyaları"></label>' +
            '<p class="hint">Dosyaları buraya sürükleyip bırakabilirsiniz.</p>')
        : '') +
      (filesErr ? `<p class="notice notice-sim">${escapeHtml(filesErr)}</p>` : '') +
      '<p class="notice notice-sim" data-role="file-err" hidden></p></section>'
    );
  }

  function refreshFiles() {
    const sec = m.body.querySelector('[data-role="files-box"]');
    if (sec) sec.outerHTML = filesHtml();
  }

  async function loadFiles() {
    if (!d) return;
    try { ({ items: files } = await api(`/api/planning/devices/${d.id}/files`)); } catch (e) { filesErr = e.message; }
    refreshFiles();
  }

  // "Bu cihazın yedeği var mı?" (2026-12-03, kullanıcı isteği): aynı kategori+tanım+marka+ölçüm aralığı+
  // çözünürlük+mastar özelliğini paylaşan başka cihazlar (takip no/seri no/bölüm farklı olsa bile) — kalibrasyona
  // giden bir cihazın yerine bakılacak bir yedeğinin olup olmadığını görmek için. Yalnız VAR OLAN cihazda, salt okunur.
  let similar = d ? null : [];
  let similarErr = null;

  function similarHtml() {
    if (!d) return '';
    if (similar == null) return '<section class="dr-box" data-role="similar-box"><h4 class="sub">Benzer cihazlar (olası yedek)</h4><p class="hint">Yükleniyor…</p></section>';
    return (
      '<section class="dr-box" data-role="similar-box"><h4 class="sub">Benzer cihazlar (olası yedek)</h4>' +
      (similarErr
        ? `<p class="notice notice-sim">${escapeHtml(similarErr)}</p>`
        : similar.length === 0
          ? '<p class="hint">Aynı kategori/tanım/marka/ölçümde başka cihaz yok.</p>'
          : `<ol class="dr-list">${similar.map((s) =>
            `<li><span class="dr-name">${cellText(s.trackingNo)}</span> <small class="hint">${cellText(s.department)}</small> ${CAL_CHIP[s.calibration] ?? ''}</li>`).join('')}</ol>`) +
      '</section>'
    );
  }

  function refreshSimilar() {
    const sec = m.body.querySelector('[data-role="similar-box"]');
    if (sec) sec.outerHTML = similarHtml();
  }

  async function loadSimilar() {
    if (!d) return;
    try { ({ items: similar } = await api(`/api/planning/devices/${d.id}/similar`)); } catch (e) { similarErr = e.message; }
    refreshSimilar();
  }

  /** `planning-drawing-tracking.js`/numune takip ile AYNI desen: sırayla yükle, hata çıkınca dur. */
  async function uploadFiles(selected) {
    if (!d || selected.length === 0) return;
    const box = m.body.querySelector('[data-role="files-box"]');
    const err = (msg) => { const e = box?.querySelector('[data-role="file-err"]'); if (e) { e.textContent = msg ?? ''; e.hidden = !msg; } };
    err(null);
    box?.querySelector('.dr-up')?.classList.add('is-busy');
    for (const f of selected) {
      if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { err(`${f.name}: PDF değil.`); break; }
      try {
        ({ items: files } = await api(`/api/planning/devices/${d.id}/files?${new URLSearchParams({ name: f.name })}`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: f }));
        refreshFiles();
        onDone(); // disardaki liste "Dosya" rozetini tazelesin
      } catch (e) {
        err(`${f.name}: ${e.message}`);
        break;
      }
    }
  }

  const v = (key) => (d ? d[key] : null);
  const txt = (key, label, max, extra = '') => `<label class="fld"><span>${escapeHtml(label)}</span><input name="${key}" value="${escapeHtml(v(key) ?? '')}" maxlength="${max}" autocomplete="off"${editable ? '' : ' readonly'}${extra}></label>`;
  const num = (key, label) => `<label class="fld"><span>${escapeHtml(label)}</span><input name="${key}" inputmode="decimal" value="${escapeHtml(v(key) == null ? '' : String(v(key)).replace('.', ','))}" autocomplete="off"${editable ? '' : ' readonly'}></label>`;
  const dt = (key, label) => `<label class="fld"><span>${escapeHtml(label)}</span><input name="${key}" type="date" value="${isoDate(v(key))}"${editable ? '' : ' disabled'}></label>`;
  const sel = (key, label, options) => `<label class="fld"><span>${escapeHtml(label)}</span><select name="${key}"${editable ? '' : ' disabled'}>` +
    options.map(([val, text2]) => `<option value="${val}"${v(key) === val ? ' selected' : ''}>${escapeHtml(text2)}</option>`).join('') + '</select></label>';

  function draw() {
    m.body.innerHTML =
      (d ? `<p class="pl-wohead"><b>${escapeHtml(d.category)}</b> · ${escapeHtml(d.name)} · ${CAL_CHIP[d.calibration] ?? ''}</p>` : '') +
      '<form autocomplete="off"><h4 class="sub">Cihaz bilgileri</h4><div class="fld-grid">' +
      `<label class="fld"><span>Cihaz kategorisi *</span><input name="category" value="${escapeHtml(v('category') ?? '')}" maxlength="80" autocomplete="off" list="dev-cat-list" required${editable ? '' : ' readonly'}></label>` +
      txt('trackingNo', 'Takip no', 60) + txt('name', 'Cihaz tanımı *', 200, ' required') + txt('serialNo', 'Seri no', 80) +
      txt('modelBrand', 'Model-marka', 80) + txt('measureRange', 'Ölçüm aralığı', 80) + num('resolutionMm', 'Çözünürlük (mm)') +
      txt('gaugeType', 'Mastar özelliği', 40, ' placeholder="HALKA / TAMPON"') + txt('interimCheck', 'Ara kontrol', 40) +
      txt('deviationNote', 'Sapma durumu', 300) +
      '</div><h4 class="sub">Kalibrasyon</h4><div class="fld-grid">' +
      sel('usable', 'Cihaz durumu', [['kullanilabilir', 'Kullanılabilir'], ['kullanilamaz', 'Kullanılamaz']]) +
      sel('active', 'Kayıt durumu', [['aktif', 'Aktif'], ['pasif', 'Pasif (kullanım dışı)']]) +
      sel('sentForCalibration', 'Kalibrasyona gönderildi mi?', [['hayir', 'Hayır'], ['evet', 'Evet']]) +
      dt('lastCalibratedOn', 'Kalibrasyon tarihi') + txt('calibrationCompany', 'Kalibrasyon firması', 120) +
      dt('nextCalibrationOn', 'Gelecek kalibrasyon tarihi') +
      '</div><h4 class="sub">Zimmet / konum</h4><div class="fld-grid">' +
      txt('department', 'Bölüm-alt bölüm', 120) + txt('heldBy', 'Teslim alan', 120) + dt('deliveredOn', 'Teslim tarihi') +
      '</div>' +
      `<label class="fld"><span>Hata bilgisi</span><textarea name="issueNote" rows="2" maxlength="500"${editable ? '' : ' readonly'}>${escapeHtml(v('issueNote') ?? '')}</textarea></label>` +
      `<label class="fld"><span>Not</span><textarea name="note" rows="2" maxlength="500"${editable ? '' : ' readonly'}>${escapeHtml(v('note') ?? '')}</textarea></label>` +
      filesHtml() + similarHtml() +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions">' +
      (isAdminRole() && d ? '<button type="button" class="icon-btn" data-act="delete">Sil…</button>' : '') +
      '<button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      (editable ? `<button type="submit" class="icon-btn btn-primary" data-act="save">${d ? 'Kaydet' : 'Cihazı ekle'}</button>` : '') +
      '</div></form>' +
      '<datalist id="dev-cat-list">' + CATEGORY_OPTIONS.map((c) => `<option value="${escapeHtml(c)}">`).join('') + '</datalist>';
  }
  draw();
  loadFiles();
  loadSimilar();

  m.body.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-act="close"]')) { m.close(); return; }
    if (ev.target.closest('[data-act="delete"]')) {
      if (!window.confirm(`"${d.name}" silinsin mi? Bu geri alınamaz.`)) return;
      del(`/api/planning/devices/${d.id}`).then(() => { onDone(); m.close(); }).catch((e) => { error = e.message; draw(); });
      return;
    }
    const delBtn = ev.target.closest('[data-act="file-del"]');
    if (delBtn) {
      const f = (files ?? []).find((x) => x.id === Number(delBtn.dataset.id));
      if (!window.confirm(`${f?.name ?? 'Bu dosya'} kaldırılsın mı?`)) return;
      api(`/api/planning/devices/${d.id}/files/${delBtn.dataset.id}`, { method: 'DELETE' })
        .then((r) => { files = r.items; refreshFiles(); onDone(); })
        .catch((e) => { const errEl = m.body.querySelector('[data-role="file-err"]'); if (errEl) { errEl.textContent = e.message; errEl.hidden = false; } });
    }
  });
  m.body.addEventListener('change', (ev) => {
    if (ev.target.closest('[data-role="file-input"]')) {
      const selected = [...ev.target.files];
      ev.target.value = '';
      uploadFiles(selected);
    } else if (editable && ev.target.name === 'lastCalibratedOn' && ev.target.value) {
      // kalibrasyon tarihi girilince gelecek kalibrasyon tarihi otomatik 1 yıl ileri atar (kullanıcı isteği);
      // alan yine de normal, elle değiştirilebilir bir input olarak kalır.
      const next = m.body.querySelector('[name="nextCalibrationOn"]');
      if (next) next.value = plusOneYear(ev.target.value);
    }
  });
  // Surukle-birak (2026-11-25, kullanici istegi): pencerenin herhangi bir yerine birakilan PDF'ler yuklenir
  // (yalniz dosya yukleme bolumu goruntuleniyorsa, yani kayit zaten olusturulduysa ve duzenlenebiliyorsa).
  let dragDepth = 0;
  m.dlg.addEventListener('dragover', (ev) => { if ([...ev.dataTransfer.items].some((i) => i.kind === 'file')) ev.preventDefault(); });
  m.dlg.addEventListener('dragenter', (ev) => {
    if (!editable || !d || ![...ev.dataTransfer.items].some((i) => i.kind === 'file')) return;
    ev.preventDefault();
    dragDepth += 1;
    m.body.querySelector('[data-role="files-box"]')?.classList.add('pl-drop-over');
  });
  m.dlg.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) m.body.querySelector('[data-role="files-box"]')?.classList.remove('pl-drop-over');
  });
  m.dlg.addEventListener('drop', (ev) => {
    ev.preventDefault();
    dragDepth = 0;
    m.body.querySelector('[data-role="files-box"]')?.classList.remove('pl-drop-over');
    if (!editable || !d) return;
    const dropped = [...ev.dataTransfer.files].filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (dropped.length === 0) { window.alert('Yalnız PDF dosyaları kabul edilir.'); return; }
    uploadFiles(dropped);
  });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = f.querySelector('[type="submit"]');
    btn.disabled = true;
    error = null;
    try {
      const body = {
        category: f.elements.category.value, trackingNo: f.elements.trackingNo.value, name: f.elements.name.value,
        serialNo: f.elements.serialNo.value, modelBrand: f.elements.modelBrand.value, measureRange: f.elements.measureRange.value,
        resolutionMm: f.elements.resolutionMm.value, gaugeType: f.elements.gaugeType.value, interimCheck: f.elements.interimCheck.value,
        deviationNote: f.elements.deviationNote.value, usable: f.elements.usable.value, active: f.elements.active.value,
        sentForCalibration: f.elements.sentForCalibration.value,
        lastCalibratedOn: f.elements.lastCalibratedOn.value || null, calibrationCompany: f.elements.calibrationCompany.value,
        nextCalibrationOn: f.elements.nextCalibrationOn.value || null, department: f.elements.department.value,
        heldBy: f.elements.heldBy.value, deliveredOn: f.elements.deliveredOn.value || null,
        issueNote: f.elements.issueNote.value, note: f.elements.note.value,
      };
      const wasNew = !d;
      d = d ? await put(`/api/planning/devices/${d.id}`, body) : await post('/api/planning/devices', body);
      onDone(); // ilk olusturmadan sonra da diyalog acik kalir: d artik dolu, draw() "duzenle" goruntusune gecer
      draw();
      // ilk olusturmadan hemen sonra dosyalar/benzer cihazlar HENUZ bu yeni id icin cekilmemisti (d nullken
      // erken donuyorlardi) - simdi d dolu, gercekten getir (ozellikle "benzer cihazlar" yeni kayitta da dolu
      // cikabilir, bos varsayilmamali).
      if (wasNew) { loadFiles(); loadSimilar(); }
    } catch (e) {
      error = e.message;
      btn.disabled = false;
      draw();
    }
  });
}

/* ============================================================================================== Excel'den ilk sefer icin iceri aktarma */

/** Setup kurulumunda İLK SEFER için: gerçek EYS.LS.006 Excel'ini yükler. Yalnız yönetici (uç de kayıtsız → admin). */
function openImportDialog(onDone) {
  const m = openModal({ title: 'Excel\'den içeri aktar (EYS.LS.006)' });
  let busy = false;
  let error = null;
  let result = null;
  function draw() {
    m.body.innerHTML =
      '<p class="hint">Ölçüm Cihazları Takip Listesi Excel\'ini (EYS.LS.006) seçin. Bu, kurulumdan sonra İLK SEFER için var olan cihazların mevcut hâlini aktarır; ' +
      'Takip No ile zaten kayıtlı bir cihaz varsa o satır atlanır — iki kez yüklemek güvenlidir.</p>' +
      `<input type="file" accept=".xlsx" data-role="file"${busy ? ' disabled' : ''}>` +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      (result ? `<p class="notice">${fmtNum(result.added)} cihaz eklendi, ${fmtNum(result.skipped)} satır atlandı (${fmtNum(result.total)} satır okundu).` +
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
      result = await api('/api/planning/devices/import', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer() });
    } catch (e) {
      error = e.message;
    } finally {
      busy = false;
      draw();
    }
  });
}
