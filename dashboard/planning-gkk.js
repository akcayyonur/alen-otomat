/**
 * Planlama > GKK rapor no: Giriş Kalite Kontrol rapor numarası takip formu (EYS.FR.011).
 *
 * Ustalar iş emrine yazılacak GK numarasını buradan bulur: hammadde cinsi ("AA24 X 13 - PB3") → rapor no (GK26.395) + üretici rapor tarihi.
 * İş emrinin ERP hammadde kodu ("HM614.AA24.00XYU13.00") kayıttaki cinsle otomatik eşleştirilir (openGkkPicker): ustaya önce uyanlar sunulur,
 * "aynı ölçü ama işlem farklı" (ısıl işlemli, HB ...) ayrıca işaretlenir.
 * Herkes (izleyici dahil) okur; ekleme/düzenleme/silme "gkk" ekranına YAZABİLEN her role açık (2026-12-03'ten
 * beri — önceden düzenle/sil yalnız yöneticiydi; numara tabanı hâlâ yönetici). Yeni numarayı sistem verir
 * (GK + yıl + sıra).
 *
 * Kalite raporu PDF'i (2026-11-17, kullanıcı isteği; 2026-11-19'da hammadde cinsi yerine RAPOR NUMARASINA
 * bağlanacak şekilde düzeltildi): satırın üstüne basınca üretici kalite raporu PDF'i açılır (varsa).
 * "Klasörden kalite raporu eşle…" (bu ekrana yazabilen herkese — 2026-11-25'ten beri "kalite" rolü de dahil;
 * tek seferlik, planning-gkk-folder.js) dosyaları, adlarından çıkan GK RAPOR NUMARASINA göre eşler — aynı
 * rapor numarasını paylaşan kayıtlar aynı dosyayı görür; aynı hammaddenin farklı rapor numaraları (ayrı
 * teslimat) ayrı dosya sayılır. "Düzenle" penceresinden ELLE de PDF yüklenebilir (2026-12-03, kullanıcı isteği;
 * numune takip / ölçüm cihazları takip ile AYNI desen, sürükle-bırak dahil); dosya kaldırma hâlâ yönetici.
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import { put, del, cellText, fmtNum, dateText, debounce, openModal, isoDate, isAdminRole, canWrite, chip, openListPrint, truncCell, sizeText, printModal } from './planning-common.js';
import { openFormDialog } from './auth-view.js';
import { openGkkFolderDialog } from './planning-gkk-folder.js';

const plainDate = (ms) => (ms ? new Date(ms).toLocaleDateString('tr-TR') : '');
const MATCH = Object.freeze({
  tam: ['ok', '✓', 'tam eşleşme'],
  islemli: ['info', '▲', 'aynı ölçü, işlem farklı'],
  urun: ['info', '◆', 'dövme ürün'],
});
const matchChip = (kind) => (MATCH[kind] ? chip(...MATCH[kind]) : '');

/** Rapor no'ları ("GK26.473" gibi) sayısal olarak karşılaştırır (yıl, sonra sıra); biçime uymayan değerler
 * metin olarak karşılaştırılır — eski/elle girilmiş, kalıba uymayan bir kayıt sıralamayı BOZMASIN diye. */
function compareReportNo(a, b) {
  const pa = /^GK(\d+)\.(\d+)$/i.exec(String(a ?? '').trim());
  const pb = /^GK(\d+)\.(\d+)$/i.exec(String(b ?? '').trim());
  if (pa && pb) return Number(pa[1]) - Number(pb[1]) || Number(pa[2]) - Number(pb[2]);
  return String(a ?? '').localeCompare(String(b ?? ''), 'tr');
}

/* ============================================================== Kalite kontrol onayi (EYS.FR.006, dijital) */

const PARTI_LABEL = Object.freeze({ kabul: 'Kabul', ret: 'Ret', sartli_kabul: 'Şartlı Kabul' });
const PARTI_CHIP = Object.freeze({ kabul: ['ok', '✓', 'Kabul'], ret: ['bad', '✕', 'Ret'], sartli_kabul: ['warn', '◔', 'Şartlı Kabul'] });
const approvalChip = (a) => (a ? chip(...(PARTI_CHIP[a.partiSonucu] ?? ['none', '?', a.partiSonucu])) : chip('none', '◔', 'onay bekliyor'));

/** "34,13"/"34.13"/-0,2 → sayı (işaretli); boş → null; geçersiz → NaN (measure.js'teki ayrıştırmayla AYNI desen). */
const parseVal = (raw) => {
  const t = String(raw ?? '').trim().replace(/\s+/g, '');
  if (t === '') return null;
  if (!/^[+-]?(\d+([.,]\d*)?|[.,]\d+)$/.test(t)) return NaN;
  return Number(t.replace(',', '.'));
};
const fmtv = (v) => (v === null || v === undefined || Number.isNaN(v) ? '' : String(v).replace('.', ','));
/** İstemci tarafı tolerans değerlendirmesi (sunucudaki evaluateFound ile AYNI kural; yalnız yazarken anlık işaret için). */
function judge(nominal, lower, upper, v) {
  if (nominal == null || v === null || v === undefined || Number.isNaN(v)) return null;
  const eps = 1e-9;
  if (lower != null && v < nominal + lower - eps) return 'dusuk';
  if (upper != null && v > nominal + upper + eps) return 'yuksek';
  return lower == null && upper == null ? null : 'ok';
}
/** Bir kriter satırının SONUCU: 'olcu' ise otomatik (bulunan en düşük/en yüksek toleransta mı), 'nitel' ise kalite kişisinin kendi seçimi. */
function rowResult(c) {
  if (c.kind !== 'olcu') return c.manuelSonuc ?? null;
  const results = [c.bulunanMin, c.bulunanMax].map((v) => judge(c.nominal, c.toleransAlt, c.toleransUst, v)).filter((r) => r != null);
  if (results.length === 0) return null;
  if (results.includes('dusuk')) return 'dusuk';
  if (results.includes('yuksek')) return 'yuksek';
  return 'ok';
}
const sonucChip = (s) => (s === 'ok' ? chip('ok', '✓', 'OK')
  : s === 'dusuk' ? chip('bad', '▼', 'tolerans dışı (düşük)')
    : s === 'yuksek' ? chip('bad', '▲', 'tolerans dışı (yüksek)')
      : s === 'ret' ? chip('bad', '✕', 'RET')
        : chip('none', '—', 'girilmedi'));

/** @param {HTMLElement} host */
export function renderGkk(host) {
  const admin = isAdminRole();
  const yazabilir = canWrite('gkk');
  // `sortDir`: null = sunucu sırası (en yeni önce); 'asc'/'desc' = "RAPOR NO" başlığına basılınca (2026-12-11,
  // kullanıcı isteği: "rapor no var ya burada ona tıklayınca küçükten büyüğe - büyükten küçüğe sıralasın").
  const st = { q: '', items: [], total: 0, count: 0, next: null, seq: 0, sortDir: null };
  host.innerHTML =
    '<div class="pl-bar"><input type="search" class="pl-search pl-search-big" data-role="q" placeholder="Hammadde cinsi (ör. AA24 X 13) ya da rapor no ara…" aria-label="GKK kaydı ara" autocomplete="off">' +
    '<button type="button" class="icon-btn" data-act="print">Listeyi yazdır</button>' +
    (yazabilir ? '<button type="button" class="icon-btn" data-act="folder">Klasörden kalite raporu eşle…</button>' : '') +
    (admin ? '<button type="button" class="icon-btn" data-act="seq">Numara tabanı…</button>' : '') +
    (yazabilir ? '<button type="button" class="icon-btn btn-primary" data-act="new">Yeni GK numarası…</button>' : '') + '</div>' +
    '<p class="hint" data-role="count"></p>' +
    '<p class="hint">Kalite raporu eklenmiş bir satıra basınca PDF açılır.</p>' +
    '<div class="table-wrap table-wrap-tall" data-role="list"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);

  function draw() {
    const nasil = [admin && 'sağ üstteki "Excel içeri al…" ile EYS.FR.011 formunu yükleyebilir', yazabilir && '"Yeni GK numarası…" ile ekleyebilirsiniz'].filter(Boolean);
    $('count').innerHTML = st.total === 0
      ? (st.q ? 'Eşleşen kayıt yok.' : `Henüz kayıt yok.${nasil.length ? ` ${nasil.join(' ya da ')}.` : ''}`)
      : `${fmtNum(st.total)}${st.total !== st.count ? ` / ${fmtNum(st.count)}` : ''} kayıt · sıradaki numara <b class="mono">${escapeHtml(st.next?.no ?? '—')}</b>`;
    const sortArrow = st.sortDir === 'asc' ? ' ▲' : st.sortDir === 'desc' ? ' ▼' : '';
    const items = st.sortDir
      ? [...st.items].sort((a, b) => (st.sortDir === 'asc' ? 1 : -1) * compareReportNo(a.reportNo, b.reportNo))
      : st.items;
    $('list').innerHTML = st.items.length === 0 ? '' :
      '<table class="tbl tbl-pl"><thead><tr><th class="num">Sıra</th><th>Hammadde cinsi</th>' +
      `<th class="pl-sortable" data-act="sort-reportno" role="button" tabindex="0" aria-label="Rapor no'ya göre sırala">Rapor no${sortArrow}</th>` +
      '<th>Üretici rapor tarihi</th><th>Açıklama</th><th>Kalite raporu</th><th>Kalite kontrol onayı</th>' + (yazabilir ? '<th></th>' : '') + '</tr></thead><tbody>' +
      items.map((g, i) =>
        `<tr class="pl-row" data-id="${g.id}" tabindex="0"><td class="num">${fmtNum(i + 1)}</td><td class="trunc" title="${escapeHtml(g.material)}"><b>${escapeHtml(g.material)}</b></td><td class="mono pl-gk-no"><b>${escapeHtml(g.reportNo)}</b></td>` +
        `<td>${dateText(g.producerDate)}</td><td class="trunc"${truncCell(g.note)}>${cellText(g.note)}</td>` +
        `<td>${g.fileCount > 0 ? chip('ok', '📄', `${fmtNum(g.fileCount)} dosya`) : chip('none', '–', 'yok')}</td>` +
        `<td>${approvalChip(g.approval)}${g.approval?.onaylayan ? `<br><small class="hint">${escapeHtml(g.approval.onaylayan)}</small>` : ''}</td>` +
        (yazabilir ? `<td class="nowrap"><button type="button" class="icon-btn icon-btn-sm" data-act="edit" data-id="${g.id}">Düzenle</button> <button type="button" class="icon-btn icon-btn-sm" data-act="delete" data-id="${g.id}">Sil</button> <button type="button" class="icon-btn icon-btn-sm" data-act="approve" data-id="${g.id}">${g.approval ? 'Onayı düzenle…' : 'Raporu onayla…'}</button></td>` : '') + '</tr>').join('') +
      '</tbody></table>';
  }

  /** Satırın üstüne basınca: bu rapor numarasının kalite raporu PDF'i varsa açılır (tek dosya ve onay bilgisi yoksa direkt, aksi halde seçim/liste penceresi). */
  async function openGkkReport(item) {
    if (!item || !item.fileCount) { window.alert('Bu rapor numarasına henüz kalite raporu PDF\'i eklenmedi.'); return; }
    let files;
    try { files = await api(`/api/planning/gkk/${item.id}/files`); } catch (err) { window.alert(`Alınamadı: ${err.message}`); return; }
    if (files.length === 0) { window.alert('Bu rapora bağlı kalite raporu yok.'); return; }
    if (files.length === 1 && !item.approval) { window.open(`/api/planning/gkk-files/${files[0].id}`, '_blank', 'noopener'); return; }
    const m = openModal({ title: `${item.reportNo} · kalite raporları` });
    const ap = item.approval;
    m.body.innerHTML =
      (ap ? `<p class="notice${ap.approved ? '' : ' notice-sim'}">${ap.approved ? '✓' : '◔'} ${ap.onaylayan ? `${escapeHtml(ap.onaylayan)} tarafından ${escapeHtml((PARTI_LABEL[ap.partiSonucu] ?? '').toLowerCase())} olarak onaylandı.` : 'Kalite kontrol onayı henüz tamamlanmadı.'}</p>` : '') +
      `<ul class="pl-list">${files.map((f) => `<li><a href="/api/planning/gkk-files/${f.id}" target="_blank" rel="noopener">${escapeHtml(f.name)}</a></li>`).join('')}</ul>`;
  }

  async function load() {
    const seq = ++st.seq;
    try {
      const r = await api(`/api/planning/gkk?${new URLSearchParams({ q: st.q, limit: 1000 })}`);
      if (seq !== st.seq) return;
      Object.assign(st, { items: r.items, total: r.total, count: r.count, next: r.next });
      draw();
    } catch (err) {
      if (seq === st.seq) $('count').textContent = `Alınamadı: ${err.message}`;
    }
  }

  const search = debounce((v) => { st.q = v.trim(); load(); }, 200);
  host.oninput = (ev) => { if (ev.target.dataset?.role === 'q') search(ev.target.value); };
  host.onclick = async (ev) => {
    const b = ev.target.closest('[data-act]');
    if (b) {
      if (b.dataset.act === 'sort-reportno') { st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc'; draw(); return; }
      const item = st.items.find((x) => x.id === Number(b.dataset.id));
      if (b.dataset.act === 'new') openGkkForm(null, st.next, load);
      else if (b.dataset.act === 'edit' && item) openGkkForm(item, st.next, load);
      else if (b.dataset.act === 'delete' && item) {
        if (!window.confirm(`${item.reportNo} · ${item.material} kaydı silinsin mi? Bu işlem geri alınamaz.`)) return;
        try { await del(`/api/planning/gkk/${item.id}`); load(); } catch (e) { window.alert(e.message); }
      } else if (b.dataset.act === 'print') {
        openListPrint({
          title: 'GİRİŞ KALİTE KONTROL RAPOR NUMARASI TAKİP FORMU', formNo: 'EYS.FR.011',
          heads: ['SIRA', 'ÜRÜN', 'RAPOR NO', 'ÜRETİCİ RAPOR TARİHİ', 'AÇIKLAMA'],
          rows: st.items.map((g, i) => [i + 1, g.material, g.reportNo, plainDate(g.producerDate), g.note ?? '']),
          note: st.q ? `Süzgeç: "${st.q}"` : '',
        });
      } else if (b.dataset.act === 'seq') {
        openFormDialog({
          title: 'GK numara tabanı',
          intro: 'Kâğıtta verilmiş ama bu listede kaydı olmayan numaralar varsa, en son verilen numarayı yazın: yeni numaralar ondan devam eder. Küçültülemez.',
          fields: [{ name: 'last', label: 'En son verilen GK numarası', hint: `ör. ${st.next?.no ?? 'GK26.396'}` }],
          submitLabel: 'Ayarla',
          onSubmit: async (v) => { await put('/api/planning/gkk/sequence', { last: v.last }); load(); },
        });
      } else if (b.dataset.act === 'folder') {
        openGkkFolderDialog({ onDone: load });
      } else if (b.dataset.act === 'approve' && item) {
        openGkkApprovalDialog(item, load);
      }
      return;
    }
    const row = ev.target.closest('.pl-row');
    if (row) openGkkReport(st.items.find((x) => x.id === Number(row.dataset.id)));
  };
  host.onkeydown = (ev) => {
    if (ev.key !== 'Enter') return;
    const th = ev.target.closest?.('[data-act="sort-reportno"]');
    if (th) { st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc'; draw(); return; }
    const row = ev.target.closest?.('.pl-row');
    if (row) openGkkReport(st.items.find((x) => x.id === Number(row.dataset.id)));
  };
  load();
}

/** Ekle / düzenle (GKK ekranına yazabilen her role açık). */
function openGkkForm(item, next, onSaved) {
  const yazabilir = canWrite('gkk');
  const m = openModal({ title: item ? `GKK kaydı · ${item.reportNo}` : 'Yeni GK numarası' });

  // Kalite raporu PDF'i (2026-12-03; 2026-12-04'te YENİ kayda da genişletildi, kullanıcı isteği: "ekle'ye basmadan
  // önce direkt çıksın" — önceki "önce kaydet, sonra 'Düzenle'den yükle" iki adımı yetersiz bulundu). VAR OLAN
  // kayıtta dosyalar hâlâ hemen (seçilince) sunucuya yüklenir (`files`, `uploadFiles`). YENİ kayıtta (henüz id
  // yok) seçilen dosyalar yalnız YEREL olarak STAGE edilir (`staged`, henüz sunucuya gitmez); "Ekle"ye basılınca
  // kayıt oluşturulur ve hemen ardından staged dosyalar AYNI pencerede, `uploadFiles` ile (artık `item` dolu
  // olduğu için) otomatik yüklenir — kullanıcı tek pencerede, tek "Ekle" tıklamasıyla hem kaydı hem PDF'i oluşturur.
  let files = item ? null : [];
  let staged = [];
  let filesErr = null;

  function filesHtml() {
    if (!item) {
      return (
        '<section class="dr-box" data-role="files-box"><h4 class="sub">Kalite raporu (PDF)</h4>' +
        (staged.length === 0
          ? '<p class="hint">Henüz PDF seçilmedi.</p>'
          : `<ol class="dr-list">${staged.map((f, i) =>
            `<li><span class="dr-name">${escapeHtml(f.name)}</span> <small class="hint">${escapeHtml(sizeText(f.size))}</small> ` +
            `<button type="button" class="icon-btn icon-btn-sm" data-act="staged-del" data-i="${i}" aria-label="${escapeHtml(f.name)} dosyasını listeden çıkar">Çıkar</button></li>`).join('')}</ol>`) +
        (yazabilir
          ? (staged.length >= 8
            ? '<p class="hint">En çok 8 PDF eklenebilir.</p>'
            : '<label class="dr-up"><span class="icon-btn">PDF seç…</span><input type="file" accept="application/pdf,.pdf" multiple data-role="file-input" aria-label="Kalite raporu PDF dosyaları"></label>' +
              '<p class="hint">Dosyaları buraya sürükleyip bırakabilirsiniz. Kayıt oluşturulunca otomatik yüklenir.</p>')
          : '') +
        (filesErr ? `<p class="notice notice-sim">${escapeHtml(filesErr)}</p>` : '') +
        '<p class="notice notice-sim" data-role="file-err" hidden></p></section>'
      );
    }
    if (files == null) return '<section class="dr-box" data-role="files-box"><h4 class="sub">Kalite raporu (PDF)</h4><p class="hint">Dosyalar yükleniyor…</p></section>';
    return (
      '<section class="dr-box" data-role="files-box"><h4 class="sub">Kalite raporu (PDF)</h4>' +
      (files.length === 0
        ? '<p class="hint">Henüz PDF yok.</p>'
        : `<ol class="dr-list">${files.map((f) =>
          `<li><span class="dr-name">${escapeHtml(f.name)}</span> <small class="hint">${f.pages} sayfa · ${escapeHtml(sizeText(f.size))}</small> ` +
          `<a href="/api/planning/gkk-files/${f.id}" target="_blank" rel="noopener">Aç</a>` +
          (yazabilir ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="file-del" data-id="${f.id}" aria-label="${escapeHtml(f.name)} dosyasını kaldır">Kaldır</button>` : '') +
          '</li>').join('')}</ol>`) +
      (yazabilir
        ? (files.length >= 8
          ? '<p class="hint">En çok 8 PDF eklenebilir.</p>'
          : '<label class="dr-up"><span class="icon-btn">PDF yükle…</span><input type="file" accept="application/pdf,.pdf" multiple data-role="file-input" aria-label="Kalite raporu PDF dosyaları"></label>' +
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
    if (!item) return;
    try { files = await api(`/api/planning/gkk/${item.id}/files`); } catch (e) { filesErr = e.message; }
    refreshFiles();
  }

  /** numune takip / ölçüm cihazları takip ile AYNI desen: sırayla yükle, hata çıkınca dur. */
  async function uploadFiles(selected) {
    if (!item || selected.length === 0) return;
    const box = m.body.querySelector('[data-role="files-box"]');
    const err = (msg) => { const e = box?.querySelector('[data-role="file-err"]'); if (e) { e.textContent = msg ?? ''; e.hidden = !msg; } };
    err(null);
    box?.querySelector('.dr-up')?.classList.add('is-busy');
    for (const f of selected) {
      if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { err(`${f.name}: PDF değil.`); break; }
      try {
        files = await api(`/api/planning/gkk/${item.id}/files?${new URLSearchParams({ name: f.name })}`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: f });
        refreshFiles();
        onSaved(); // dışarıdaki liste "Kalite raporu" rozetini tazelesin (ölçüm cihazları takip ile AYNI desen)
      } catch (e) {
        err(`${f.name}: ${e.message}`);
        break;
      }
    }
  }

  /** YENİ kayıtta (henüz id yok): dosyayı sunucuya göndermeden yalnız yerel listeye ekler. */
  function stageFiles(selected) {
    const box = m.body.querySelector('[data-role="files-box"]');
    const err = (msg) => { const e = box?.querySelector('[data-role="file-err"]'); if (e) { e.textContent = msg ?? ''; e.hidden = !msg; } };
    err(null);
    for (const f of selected) {
      if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { err(`${f.name}: PDF değil.`); continue; }
      if (staged.length >= 8) { err('En çok 8 PDF eklenebilir.'); break; }
      staged.push(f);
    }
    refreshFiles();
  }

  m.body.innerHTML =
    '<form autocomplete="off"><div class="fld-grid">' +
    `<label class="fld pl-wide"><span>Hammadde cinsi *</span><input name="material" maxlength="80" required value="${escapeHtml(item?.material ?? '')}" placeholder="ör. AA24 X 13 - PB3"></label>` +
    `<label class="fld"><span>Rapor no</span><input name="reportNo" maxlength="12" value="${escapeHtml(item?.reportNo ?? '')}" placeholder="${escapeHtml(item ? '' : `boş bırakın: ${next?.no ?? ''}`)}"></label>` +
    `<label class="fld"><span>Üretici rapor tarihi</span><input name="producerDate" type="date" value="${escapeHtml(isoDate(item?.producerDate))}"></label>` +
    `<label class="fld pl-wide"><span>Açıklama</span><input name="note" maxlength="200" value="${escapeHtml(item?.note ?? '')}" placeholder="ör. ısıl işlemli, sertlik 110, dövme ürün"></label></div>` +
    '<p class="hint">Hammadde cinsi şu biçimde yazılırsa iş emrinin hammaddesiyle otomatik eşleşir: <b>YUV18 - PB3</b>, <b>AA24 X 13 - PB2</b>, <b>8 KÖŞE 52 X 27 - 602N</b> (şekil + ölçü [X iç ölçü] − alaşım; sonrasına işlem notu eklenebilir).</p>' +
    filesHtml() +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    `<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">${item ? 'Kaydet' : 'Ekle'}</button></div></form>`;
  const form = m.body.querySelector('form');
  form.elements.material.focus();
  loadFiles();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    const e = form.elements;
    const body = { material: e.material.value, reportNo: e.reportNo.value, producerDate: e.producerDate.value || null, note: e.note.value };
    try {
      if (item) {
        await put(`/api/planning/gkk/${item.id}`, body);
        m.close();
        onSaved();
      } else {
        const created = await post('/api/planning/gkk', body);
        if (staged.length === 0) { m.close(); onSaved(); return; }
        // kayıt oluştu; seçilmiş (staged) PDF'ler şimdi AYNI pencerede yüklenir (VAR OLAN kayıt akışıyla, uploadFiles) —
        // kullanıcı ikinci bir pencere açmaz. `item` artık dolu: bir sonraki "Kaydet" (ör. yükleme hatasından sonra
        // tekrar basılırsa) yanlışlıkla İKİNCİ bir kayıt YARATMAZ, bu kaydı günceller.
        item = created;
        files = [];
        m.dlg.querySelector('h3').textContent = `GKK kaydı · ${item.reportNo}`;
        btn.textContent = 'Kaydet';
        refreshFiles();
        onSaved();
        await uploadFiles(staged);
        staged = [];
        const errEl = m.body.querySelector('[data-role="file-err"]');
        if (!errEl || errEl.hidden) { m.close(); return; } // hepsi yüklendi: bitti
        // bir dosya yüklenemedi: kayıt zaten oluştu, pencere açık kalır, hata görünür, kullanıcı "PDF yükle…" ile yeniden dener
        btn.disabled = false;
      }
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
  m.body.addEventListener('click', (ev) => {
    const delBtn = ev.target.closest('[data-act="file-del"]');
    if (delBtn) {
      const f = (files ?? []).find((x) => x.id === Number(delBtn.dataset.id));
      if (!window.confirm(`${f?.name ?? 'Bu dosya'} kaldırılsın mı?`)) return;
      api(`/api/planning/gkk-files/${delBtn.dataset.id}`, { method: 'DELETE' })
        .then(() => { loadFiles(); onSaved(); })
        .catch((e) => { const errEl = m.body.querySelector('[data-role="file-err"]'); if (errEl) { errEl.textContent = e.message; errEl.hidden = false; } });
      return;
    }
    const stagedDel = ev.target.closest('[data-act="staged-del"]');
    if (stagedDel) { staged.splice(Number(stagedDel.dataset.i), 1); refreshFiles(); }
  });
  m.body.addEventListener('change', (ev) => {
    if (!ev.target.closest('[data-role="file-input"]')) return;
    const selected = [...ev.target.files];
    ev.target.value = '';
    if (item) uploadFiles(selected); else stageFiles(selected);
  });
  // Sürükle-bırak (ölçüm cihazları takip ile AYNI desen): pencerenin herhangi bir yerine bırakılan PDF'ler yüklenir
  // (VAR OLAN kayıtta hemen, YENİ kayıtta yalnız stage edilir — "Ekle"ye basılınca otomatik yüklenir).
  let dragDepth = 0;
  m.dlg.addEventListener('dragover', (ev) => { if ([...ev.dataTransfer.items].some((i) => i.kind === 'file')) ev.preventDefault(); });
  m.dlg.addEventListener('dragenter', (ev) => {
    if (!yazabilir || ![...ev.dataTransfer.items].some((i) => i.kind === 'file')) return;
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
    if (!yazabilir) return;
    const dropped = [...ev.dataTransfer.files].filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (dropped.length === 0) { window.alert('Yalnız PDF dosyaları kabul edilir.'); return; }
    if (item) uploadFiles(dropped); else stageFiles(dropped);
  });
}

/* ============================================================== Kalite kontrol onayı — form (EYS.FR.006) */

/** Basılabilir forma dönüştürülen kayıt: {gkk, approval} (approval her zaman DOLU — print yalnız kaydedilmiş bir onay için açılır). */
function approvalFormHtml(gkk, a) {
  const row = (label, value) => `<tr><th scope="row">${escapeHtml(label)}</th><td>${value === '' || value == null ? '&nbsp;' : escapeHtml(String(value))}</td></tr>`;
  const critRows = a.criteria.map((c) => {
    const deger = c.kind === 'olcu' ? (fmtv(c.nominal) || '—') : (c.no === 3 ? 'MAX 0,2' : '—');
    const tol = c.kind === 'olcu'
      ? [c.toleransAlt != null ? `alt ${fmtv(c.toleransAlt)}` : '', c.toleransUst != null ? `üst ${fmtv(c.toleransUst)}` : ''].filter(Boolean).join(' / ') || '—'
      : '--';
    const sonuc = c.sonuc;
    const sonucText = sonuc === 'ok' ? 'OK' : sonuc === 'ret' ? 'RET' : sonuc === 'dusuk' ? '▼ RET' : sonuc === 'yuksek' ? '▲ RET' : '';
    return `<tr><td class="num">${c.no}</td><td>${escapeHtml(c.name)}</td><td>${escapeHtml(deger)}</td><td>${escapeHtml(tol)}</td>` +
      `<td>${c.kind === 'olcu' ? escapeHtml(fmtv(c.bulunanMin)) : ''}</td><td>${c.kind === 'olcu' ? escapeHtml(fmtv(c.bulunanMax)) : ''}</td>` +
      `<td>${escapeHtml(c.olcumCihazi ?? '')}</td><td>${escapeHtml(sonucText)}</td><td>${escapeHtml(c.aciklama ?? '')}</td></tr>`;
  }).join('');
  return (
    '<div class="pl-form">' +
    `<div class="pl-f-head"><div class="pl-f-title">GİRİŞ KALİTE KONTROL RAPORU</div><div class="pl-f-no"><span class="pl-f-label">RAPOR NO</span> ${escapeHtml(gkk.reportNo)}<br>` +
    `<span class="pl-f-label">RAPOR TARİHİ</span> ${escapeHtml(new Date(a.updatedAt).toLocaleDateString('tr-TR'))}</div></div>` +
    '<table class="pl-nf-t"><tbody>' +
    row('TEDARİKÇİ ADI', a.tedarikciAdi) + row('ÜRÜN KODU', a.urunKodu) +
    row('ÜRETİCİ RAPOR TARİHİ', gkk.producerDate ? new Date(gkk.producerDate).toLocaleDateString('tr-TR') : null) +
    row('ÜRÜN ADI', gkk.material) + row('GELEN MALZ. TAKİP NO', a.gelenMalzTakipNo) +
    row('İSTENEN MALZEME CİNSİ', a.istenenMalzemeCinsi) + row('GELEN MALZEME CİNSİ', a.gelenMalzemeCinsi) + row('MALZEME MİKTARI', a.malzemeMiktari) +
    row('ÇUBUK / BORU', a.boruCubuk === 'boru' ? 'Boru' : 'Çubuk') +
    '</tbody></table>' +
    '<table class="pl-lf-t"><thead><tr><th>No</th><th>Kontrol kriterleri</th><th>İstenen değer</th><th>İstenen tolerans</th><th>Bulunan en düşük</th><th>Bulunan en yüksek</th><th>Ölçüm cihazı</th><th>Sonuç</th><th>Açıklama</th></tr></thead>' +
    `<tbody>${critRows}</tbody></table>` +
    '<table class="pl-nf-t"><tbody>' +
    row('ÖRNEK MİKTARI', a.ornekMiktari) + row('HATALI ÜRÜN MİKTARI', a.hataliUrunMiktari) + row('PARTİ KONTROL SONUCU', PARTI_LABEL[a.partiSonucu] ?? a.partiSonucu) +
    row('AÇIKLAMA', a.aciklama) + row('KONTROL EDEN', a.kontrolEden) + row('ONAY', a.onaylayan) +
    '</tbody></table>' +
    `<p class="pl-f-foot">EYS.FR.006 · YAYIN TAR:18.09.2024 · Sistemden basıldı ${escapeHtml(new Date().toLocaleString('tr-TR', { hour12: false }))}</p>` +
    '</div>'
  );
}

/** Kayıtlı onayı görüntüle ve yazdır (A4 dikey). @param {object} gkk @param {object} approval */
function openApprovalPrint(gkk, approval) {
  const m = openModal({ title: `Kalite kontrol raporu · ${gkk.reportNo}`, wide: true });
  m.dlg.classList.add('pl-form-dlg');
  m.body.innerHTML = '<div class="dt-actions pl-form-actions"><button type="button" class="icon-btn btn-primary" data-act="print">Yazdır</button></div>' + approvalFormHtml(gkk, approval);
  m.body.querySelector('[data-act="print"]').addEventListener('click', printModal);
}

/**
 * Kalite kontrol onayı formu (EYS.FR.006, dijital): "Raporu onayla…" / "Onayı düzenle…". İstenen değer/tolerans
 * EYS.TL.001'den önerilir (çubuk/boru seçimi değişince yeniden önerilir); bulunan ölçümler girilince SONUÇ (1-2.
 * satır) otomatik hesaplanır, 3-5. satırlar kalite kişisinin kendi OK/RET kararıdır.
 * @param {object} item GKK satırı (listeden) @param {() => void} onSaved
 */
async function openGkkApprovalDialog(item, onSaved) {
  const yazabilir = canWrite('gkk');
  const m = openModal({ title: `Kalite kontrol onayı · ${item.reportNo}`, wide: true });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let gkk;
  let approval;
  try {
    const r = await api(`/api/planning/gkk/${item.id}/approval`);
    gkk = r.gkk; approval = r.approval;
  } catch (err) { m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`; return; }

  async function suggest(boruCubuk) {
    try { return await api(`/api/planning/gkk/${item.id}/approval/suggest?${new URLSearchParams({ boruCubuk })}`); }
    catch { return { shape: null, criteria: [] }; }
  }

  let st;
  if (approval) {
    st = {
      boruCubuk: approval.boruCubuk, criteria: approval.criteria.map((c) => ({ ...c })), learnedFrom: null,
      header: {
        tedarikciAdi: approval.tedarikciAdi ?? '', urunKodu: approval.urunKodu ?? '',
        gelenMalzTakipNo: approval.gelenMalzTakipNo ?? '', malzemeMiktari: approval.malzemeMiktari ?? '',
        istenenMalzemeCinsi: approval.istenenMalzemeCinsi ?? '', gelenMalzemeCinsi: approval.gelenMalzemeCinsi ?? '',
      },
      ornekMiktari: approval.ornekMiktari ?? '', hataliUrunMiktari: approval.hataliUrunMiktari ?? '',
      partiSonucu: approval.partiSonucu, aciklama: approval.aciklama ?? '', kontrolEden: approval.kontrolEden ?? '', onaylayan: approval.onaylayan ?? '',
    };
  } else {
    const s = await suggest('cubuk');
    st = {
      boruCubuk: 'cubuk', criteria: s.criteria.map((c) => ({ ...c, bulunanMin: null, bulunanMax: null, manuelSonuc: null, olcumCihazi: null, aciklama: null })), learnedFrom: s.learnedFrom ?? null,
      header: { tedarikciAdi: '', urunKodu: '', gelenMalzTakipNo: '', malzemeMiktari: '', istenenMalzemeCinsi: '', gelenMalzemeCinsi: '' },
      ornekMiktari: 5, hataliUrunMiktari: 0, partiSonucu: '', aciklama: '', kontrolEden: '', onaylayan: '',
    };
  }
  let err = null;
  let busy = false;

  /** Formdaki yazılmış değerleri `st`'ye geri okur (bir düğmeye basınca ekranı yeniden çizmeden önce, odak/girdi kaybolmasın). */
  function read() {
    const f = m.body.querySelector('form');
    if (!f) return;
    for (const k of Object.keys(st.header)) st.header[k] = f.elements[k]?.value ?? st.header[k];
    st.ornekMiktari = f.elements.ornekMiktari.value;
    st.hataliUrunMiktari = f.elements.hataliUrunMiktari.value;
    st.aciklama = f.elements.aciklama.value;
    st.kontrolEden = f.elements.kontrolEden.value;
    st.onaylayan = f.elements.onaylayan.value;
    st.criteria.forEach((c, i) => {
      if (c.kind === 'olcu') {
        c.nominal = parseVal(f.elements[`nominal${i}`].value);
        c.toleransAlt = parseVal(f.elements[`alt${i}`].value);
        c.toleransUst = parseVal(f.elements[`ust${i}`].value);
        c.bulunanMin = parseVal(f.elements[`min${i}`].value);
        c.bulunanMax = parseVal(f.elements[`max${i}`].value);
      }
      c.olcumCihazi = f.elements[`cihaz${i}`].value;
      c.aciklama = f.elements[`not${i}`].value;
    });
  }

  const isApprovedResult = (s) => s === 'kabul' || s === 'sartli_kabul';

  function rowHtml(c, i) {
    const body = c.kind === 'olcu'
      ? `<td><input name="nominal${i}" class="ms-in" inputmode="decimal" value="${escapeHtml(fmtv(c.nominal))}" aria-label="${escapeHtml(c.name)} istenen değer"></td>` +
        `<td><div class="gk-tol"><input name="alt${i}" class="ms-in" inputmode="decimal" placeholder="alt" value="${escapeHtml(fmtv(c.toleransAlt))}" aria-label="${escapeHtml(c.name)} alt tolerans">` +
        `<input name="ust${i}" class="ms-in" inputmode="decimal" placeholder="üst" value="${escapeHtml(fmtv(c.toleransUst))}" aria-label="${escapeHtml(c.name)} üst tolerans"></div></td>` +
        `<td><input name="min${i}" class="ms-in" inputmode="decimal" placeholder="en düşük" value="${escapeHtml(fmtv(c.bulunanMin))}" aria-label="${escapeHtml(c.name)} bulunan en düşük"></td>` +
        `<td><input name="max${i}" class="ms-in" inputmode="decimal" placeholder="en yüksek" value="${escapeHtml(fmtv(c.bulunanMax))}" aria-label="${escapeHtml(c.name)} bulunan en yüksek"></td>`
      : `<td colspan="2" class="hint">${c.no === 3 ? 'Max 0,2 mm (boru için)' : '—'}</td>` +
        `<td colspan="2"><div class="seg" role="group" aria-label="${escapeHtml(c.name)} sonucu">` +
        `<button type="button" data-nitel="${i}" data-v="ok"${c.manuelSonuc === 'ok' ? ' class="is-on"' : ''}>✓ OK</button>` +
        `<button type="button" data-nitel="${i}" data-v="ret"${c.manuelSonuc === 'ret' ? ' class="is-on"' : ''}>✕ RET</button></div></td>`;
    return `<tr data-row="${i}"><td class="num"><b>${c.no}</b></td><td><b>${escapeHtml(c.name)}</b></td>${body}` +
      `<td><input name="cihaz${i}" class="ms-in-w" maxlength="30" value="${escapeHtml(c.olcumCihazi ?? '')}" placeholder="ör. Kumpas" aria-label="${escapeHtml(c.name)} ölçüm cihazı"></td>` +
      `<td data-st="${i}">${sonucChip(rowResult(c))}</td>` +
      `<td><input name="not${i}" class="ms-in-w" maxlength="120" value="${escapeHtml(c.aciklama ?? '')}" aria-label="${escapeHtml(c.name)} açıklama"></td></tr>`;
  }

  function draw() {
    m.body.innerHTML =
      `<p class="pl-wohead"><b>${escapeHtml(gkk.material)}</b> · rapor no <span class="mono">${escapeHtml(gkk.reportNo)}</span>` +
      `${approval ? ` · <small class="hint">son güncelleme ${escapeHtml(new Date(approval.updatedAt).toLocaleString('tr-TR', { hour12: false }))}</small>` : ''}</p>` +
      '<form autocomplete="off">' +
      '<div class="fld-grid">' +
      `<label class="fld"><span>Tedarikçi adı</span><input name="tedarikciAdi" maxlength="80" value="${escapeHtml(st.header.tedarikciAdi)}"></label>` +
      `<label class="fld"><span>Ürün kodu</span><input name="urunKodu" maxlength="40" value="${escapeHtml(st.header.urunKodu)}"></label>` +
      `<label class="fld"><span>Gelen malz. takip no</span><input name="gelenMalzTakipNo" maxlength="40" value="${escapeHtml(st.header.gelenMalzTakipNo)}"></label>` +
      `<label class="fld"><span>Malzeme miktarı</span><input name="malzemeMiktari" maxlength="40" value="${escapeHtml(st.header.malzemeMiktari)}" placeholder="ör. 500 kg"></label>` +
      `<label class="fld"><span>İstenen malzeme cinsi</span><input name="istenenMalzemeCinsi" maxlength="60" value="${escapeHtml(st.header.istenenMalzemeCinsi)}" placeholder="ör. CW614N (PB3)"></label>` +
      `<label class="fld"><span>Gelen malzeme cinsi</span><input name="gelenMalzemeCinsi" maxlength="60" value="${escapeHtml(st.header.gelenMalzemeCinsi)}"></label>` +
      '</div>' +
      '<label class="fld"><span>Çubuk / Boru</span>' +
      `<div class="seg" role="group" aria-label="Çubuk ya da boru"><button type="button" data-bc="cubuk"${st.boruCubuk === 'cubuk' ? ' class="is-on"' : ''}>Çubuk</button>` +
      `<button type="button" data-bc="boru"${st.boruCubuk === 'boru' ? ' class="is-on"' : ''}>Boru</button></div></label>` +
      (st.learnedFrom
        ? `<p class="hint">İstenen değer/tolerans <b>${escapeHtml(st.learnedFrom)}</b> dosyasında daha önce gerçekte kullanılmış toleranstan önerildi; dilerseniz elle değiştirin.</p>`
        : '<p class="hint">İstenen değer/tolerans EYS.TL.001 talimatına göre önerilir; tedarikçiye özel bir tolerans bildirilmişse elle değiştirin.</p>') +
      '<div class="table-wrap"><table class="tbl tbl-pl gk-crit"><thead><tr><th class="num">No</th><th>Kontrol kriteri</th><th>İstenen değer</th><th>İstenen tolerans (alt/üst)</th>' +
      '<th>Bulunan en düşük</th><th>Bulunan en yüksek</th><th>Ölçüm cihazı</th><th>Sonuç</th><th>Açıklama</th></tr></thead>' +
      `<tbody>${st.criteria.map(rowHtml).join('')}</tbody></table></div>` +
      '<div class="fld-grid">' +
      `<label class="fld"><span>Örnek miktarı</span><input name="ornekMiktari" inputmode="numeric" value="${escapeHtml(String(st.ornekMiktari ?? ''))}"></label>` +
      `<label class="fld"><span>Hatalı ürün miktarı</span><input name="hataliUrunMiktari" inputmode="numeric" value="${escapeHtml(String(st.hataliUrunMiktari ?? ''))}"></label>` +
      '</div>' +
      '<label class="fld"><span>Parti kontrol sonucu *</span><div class="seg" role="group" aria-label="Parti kontrol sonucu">' +
      Object.entries(PARTI_LABEL).map(([k, l]) => `<button type="button" data-parti="${k}"${st.partiSonucu === k ? ' class="is-on"' : ''}>${escapeHtml(l)}</button>`).join('') + '</div></label>' +
      `<label class="fld pl-wide"><span>Açıklama</span><input name="aciklama" maxlength="300" value="${escapeHtml(st.aciklama)}"></label>` +
      '<div class="fld-grid">' +
      `<label class="fld"><span>Kontrol eden</span><input name="kontrolEden" maxlength="60" value="${escapeHtml(st.kontrolEden)}"></label>` +
      `<label class="fld"><span>Onay (onaylayan) ${isApprovedResult(st.partiSonucu) ? '*' : ''}</span><input name="onaylayan" maxlength="60" value="${escapeHtml(st.onaylayan)}"></label>` +
      '</div>' +
      (err ? `<p class="notice notice-sim">${escapeHtml(err)}</p>` : '') +
      '<div class="dt-actions">' +
      (approval ? '<button type="button" class="icon-btn" data-act="print">Formu görüntüle/yazdır</button>' : '') +
      '<button type="button" class="icon-btn" data-act="close">Vazgeç</button>' +
      (yazabilir ? `<button type="submit" class="icon-btn btn-primary"${busy ? ' disabled' : ''}>${busy ? 'Kaydediliyor…' : (approval ? 'Kaydet' : 'Onayla')}</button>` : '') +
      '</div></form>';
    if (!yazabilir) for (const el of m.body.querySelectorAll('input,textarea,[data-bc],[data-nitel],[data-parti]')) el.disabled = true;
  }

  m.body.addEventListener('input', (ev) => {
    if (!ev.target.matches('.ms-in')) return;
    const tr = ev.target.closest('tr[data-row]');
    if (!tr) return;
    const i = Number(tr.dataset.row);
    const c = st.criteria[i];
    if (c.kind !== 'olcu') return;
    const f = m.body.querySelector('form');
    c.nominal = parseVal(f.elements[`nominal${i}`].value);
    c.toleransAlt = parseVal(f.elements[`alt${i}`].value);
    c.toleransUst = parseVal(f.elements[`ust${i}`].value);
    c.bulunanMin = parseVal(f.elements[`min${i}`].value);
    c.bulunanMax = parseVal(f.elements[`max${i}`].value);
    tr.querySelector(`[data-st="${i}"]`).innerHTML = sonucChip(rowResult(c));
  });
  m.body.addEventListener('click', (ev) => {
    const bc = ev.target.closest('[data-bc]');
    if (bc) {
      read();
      suggest(bc.dataset.bc).then((s) => {
        st.boruCubuk = bc.dataset.bc;
        st.learnedFrom = s.learnedFrom ?? null;
        // yalnız 1 ve 2. satırın nominal/tolerans alanları güncellenir; bulunan/cihaz/açıklama korunur
        st.criteria = st.criteria.map((c) => {
          const sugg = s.criteria.find((x) => x.no === c.no);
          return c.no <= 2 && sugg ? { ...c, nominal: sugg.nominal, toleransAlt: sugg.toleransAlt, toleransUst: sugg.toleransUst } : c;
        });
        draw();
      });
      return;
    }
    const nitel = ev.target.closest('[data-nitel]');
    if (nitel) {
      read();
      const i = Number(nitel.dataset.nitel);
      st.criteria[i].manuelSonuc = st.criteria[i].manuelSonuc === nitel.dataset.v ? null : nitel.dataset.v;
      draw();
      return;
    }
    const parti = ev.target.closest('[data-parti]');
    if (parti) { read(); st.partiSonucu = parti.dataset.parti; draw(); return; }
    if (ev.target.closest('[data-act="close"]')) { m.close(); return; }
    if (ev.target.closest('[data-act="print"]') && approval) { openApprovalPrint(gkk, approval); }
  });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    read();
    err = null; busy = true; draw();
    const body = {
      ...st.header, boruCubuk: st.boruCubuk,
      criteria: st.criteria.map((c) => ({
        no: c.no, nominal: c.nominal, toleransAlt: c.toleransAlt, toleransUst: c.toleransUst, bulunanMin: c.bulunanMin,
        bulunanMax: c.bulunanMax, manuelSonuc: c.manuelSonuc, olcumCihazi: c.olcumCihazi, aciklama: c.aciklama,
      })),
      ornekMiktari: st.ornekMiktari, hataliUrunMiktari: st.hataliUrunMiktari, partiSonucu: st.partiSonucu,
      aciklama: st.aciklama, kontrolEden: st.kontrolEden, onaylayan: st.onaylayan,
    };
    try {
      await put(`/api/planning/gkk/${item.id}/approval`, body);
      busy = false;
      m.close();
      onSaved();
    } catch (e2) { err = e2.message; busy = false; draw(); }
  });
  draw();
}

/**
 * Bir iş emrine yazılacak GK numarasını listeden seçtirir. `erpMaterial` (iş emrinin hammadde kodu) ve `stockCode` ile eşleşenler önce gelir;
 * altta tüm kayıtlarda arama vardır.
 * @param {{erpMaterial?: string, stockCode?: string, current?: string, onPick: (reportNo: string) => void}} o
 */
export async function openGkkPicker({ erpMaterial = '', stockCode = '', current = '', onPick }) {
  const m = openModal({ title: 'GKK rapor numarası seç', wide: true });
  m.body.innerHTML =
    (erpMaterial ? `<p class="notice">Bu iş emrinin hammaddesi: <b class="mono">${escapeHtml(erpMaterial)}</b>${stockCode ? ` · ürün <span class="mono">${escapeHtml(stockCode)}</span>` : ''}${current ? ` · şu an yazılı: <b class="mono">${escapeHtml(current)}</b>` : ''}</p>` : '') +
    '<div data-role="matches"></div>' +
    '<h4 class="sub">Tüm kayıtlarda ara</h4>' +
    '<input type="search" class="pl-search pl-search-big" data-role="q" placeholder="Hammadde cinsi ya da rapor no…" aria-label="GKK kaydı ara" autocomplete="off">' +
    '<div class="table-wrap pl-pick" data-role="list"></div>';
  const $ = (r) => m.body.querySelector(`[data-role="${r}"]`);
  let seq = 0;

  const rowHtml = (g) =>
    `<tr><td><b>${escapeHtml(g.material)}</b>${g.match ? ` ${matchChip(g.match)}` : ''}${g.note ? `<br><small class="hint">${escapeHtml(g.note)}</small>` : ''}</td>` +
    `<td class="mono pl-gk-no"><b>${escapeHtml(g.reportNo)}</b></td><td>${dateText(g.producerDate)}</td>` +
    `<td><button type="button" class="icon-btn shop-btn btn-primary" data-pick="${escapeHtml(g.reportNo)}">Seç</button></td></tr>`;
  const table = (items) => `<table class="tbl tbl-pl"><thead><tr><th>Hammadde cinsi</th><th>Rapor no</th><th>Üretici rapor tarihi</th><th></th></tr></thead><tbody>${items.map(rowHtml).join('')}</tbody></table>`;

  async function load() {
    const my = ++seq;
    const q = $('q').value.trim();
    try {
      const r = await api(`/api/planning/gkk?${new URLSearchParams({ q, erpMaterial, stockCode, limit: 40 })}`);
      if (my !== seq) return;
      $('matches').innerHTML = erpMaterial || stockCode
        ? (r.matches.length > 0
          ? `<h4 class="sub">Bu hammaddeye uyan kayıtlar</h4><div class="table-wrap">${table(r.matches)}</div>` +
            (r.matches.some((x) => x.match === 'islemli') ? '<p class="hint">▲ işaretliler aynı ölçü ve alaşımdır ama ek işlem notu farklıdır (ısıl işlem, HB ...): iş emrindeki malzemeyle aynı olup olmadığını kontrol edin.</p>' : '')
          : '<p class="notice notice-sim">Bu hammaddeye otomatik eşleşen kayıt bulunamadı. Aşağıdan arayın; yoksa kalite bölümüne sorun.</p>')
        : '';
      $('list').innerHTML = r.items.length === 0 ? '<p class="empty">Eşleşen kayıt yok.</p>' : table(r.items) + (r.total > r.items.length ? `<p class="hint">${fmtNum(r.total)} kayıttan ilk ${fmtNum(r.items.length)} gösteriliyor; aramayı daraltın.</p>` : '');
    } catch (err) {
      if (my === seq) $('list').innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
    }
  }
  const search = debounce(load, 200);
  m.body.addEventListener('input', (ev) => { if (ev.target.dataset?.role === 'q') search(); });
  m.body.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-pick]');
    if (!b) return;
    m.close();
    onPick(b.dataset.pick);
  });
  $('q').focus();
  load();
}
