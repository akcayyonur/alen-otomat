/**
 * Planlama > Ürünler > Teknik resim takip (EYS.LS.007 "Seri Üretim Teknik Resim Takip Listesi"):
 * sistemdeki HER ürünün teknik resminin durumu (var/yok, kaç no'lu revizyon, ne zaman). Satıra basınca
 * (resim VARSA) PDF açılır; "Düzenle" ile Excel'in kimlik+revizyon alanları elle düzeltilir. "Düzenle"
 * penceresinden PDF de ELLE yüklenebilir (2026-11-25, kullanıcı isteği): klasörden eşlemeyle AYNI uç/yan
 * etkiyi taşır (`POST /api/planning/products/:kod/drawings`, `planning.js#addProductDrawing`) — yüklenen
 * dosya ürün kartına bağlanır, rev no takip edilir, bitmemiş/resimsiz iş emirlerine de bağlanır.
 *
 * Ürün adı/stok kodu/müşteri kodu `products`tan gelir (burada tekrar edilmez); rev no normalde SİSTEM
 * tarafından otomatik artırılır (bir ürüne yeni/değişen teknik resim eklendiğinde, bkz. `doc-folder.js`);
 * burada elle de düzeltilebilir (yanlış geldiyse). "Durumu" serbest metindir, bir listeye kısıtlanmaz.
 *
 * Müşteriye göre GRUPLU liste (2026-12-07, kullanıcı isteği: "program kütüphanesindeki gibi önce şirket
 * isimleri çıksın, tıklayınca o şirketin ürünleri görünsün"): program kütüphanesinin (`library-view.js`)
 * klasöre-göre-gruplama deseninin BİREBİR aynısı (`<details class="grp">`/`.grp-body`, `openGroups` Seti ile
 * açık/kapalı durumun liste yenilense de hatırlanması, arama sırasında TÜM gruplar zorla açık).
 *
 * **Grup anahtarı (2026-12-07'de netleşti): Excel'in "Müşteri" METNİ DEĞİL, ürünün Alen kodunun SONUNDAKİ 3
 * HANESİ** — Numune Takip'in (EYS.FR.012) yeni ürün kodu üretme akışıyla PAYLAŞILAN AYNI 19 sabit grup
 * (`backend/planning/sample-customer-groups.js`, `GET /api/planning/samples/customer-groups` ile çekilir;
 * ikinci bir liste İCAT EDİLMEDİ). İlk tasarım (Excel'in serbest "musteri" metnine göre grupla) denendi, gerçek
 * veriyle sınandı: Türkçe "İ"/düz "I" yazım farkı yüzünden "WORIMEX"/"WORİMEX" İKİ ayrı grup çıkıyordu, ve
 * kesin 19 gruptan hangisine ait olduğu Excel'in metninden asla kesin çıkarılamıyordu (ör. Excel'de "AYVAZ N"
 * yazan 3 satır var ama Excel'de bu ayrımı tutmayan "AYVAZ" diye 154 satır daha var — hangisi "Ayvaz" (002),
 * hangisi "Ayvaz N" (008) belirsiz). Kullanıcı kesin grubu (kodun son 3 hanesi) tercih etti.
 * **Kod önekine göre grupladığımda bile GERÇEK bir tutarsızlık bulundu** (`.002` = Ayvaz grubundaki ürünlerin
 * BEŞİ Excel'de "AYVAZ N"/"BERG METAL"/"KONVEYÖR" diye işaretli) — bu BİLİNÇLİ OLARAK gizlenmedi: her satırda
 * Excel'in kendi yazdığı müşteri metni **"Müşteri (Excel)"** sütununda AYRICA gösterilir, böylece grup
 * başlığı ile satırın Excel kaydı çakışırsa fark görünür kalır (admin "Düzenle"den düzeltebilir).
 * Kodun biçime uymadığı (`.NNN` sonu yok) ya da bilinen 19 gruptan birine düşmeyen ürünler **"Eşleşmeyen /
 * diğer"** grubunda, listenin EN SONUNDA; diğer gruplar kanonik kod numarasına göre (001→019) sıralı —
 * Excel'in alfabetik müşteri adı sıralamasından FARKLI, çünkü artık kesin, numaralı bir liste var.
 * Serbest arama kutusu aynen kaldı (ürünün kendi alanlarını arar, grup adını değil — grup artık aramayla değil
 * tıklayarak bulunur). Tüm ürünler TEK seferde çekilir (sayfalama yok, kütüphane ekranıyla aynı yaklaşım) —
 * sunucu ucu `limit`i en çok 2000 kabul ediyor, bugünkü ürün sayısının (~500) çok üstünde.
 */
import { escapeHtml } from './format.js';
import { api } from './lib-common.js';
import {
  put, cellText, fmtNum, dateText, debounce, openModal, chip, canWrite, isAdminRole, isoDate, truncCell, sizeText,
  groupByCustomer,
} from './planning-common.js';

const LIMIT = 2000;

/** @param {HTMLElement} host */
export function renderDrawingTracking(host) {
  const canEdit = canWrite('teknikresim');
  const st = { q: '', items: [], total: 0, seq: 0, openGroups: new Set(), groupsInit: false, groups: [] };
  host.innerHTML =
    '<div class="pl-bar"><input type="search" class="pl-search" data-role="q" placeholder="Stok kodu, ürün adı ya da müşteri kodu ara…" aria-label="Ürün ara">' +
    (isAdminRole() ? '<button type="button" class="icon-btn" data-act="import-drawing-tracking">Excel\'den içeri aktar…</button>' : '') + '</div>' +
    '<p class="hint" data-role="count"></p>' +
    '<div data-role="list"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);

  const tableOf = (list) =>
    '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Alen kodu</th><th>Müşteri kodu</th><th>Müşteri (Excel)</th><th>Ürün adı</th>' +
    '<th>Resim durumu</th><th class="num">Rev no</th><th>Son değişiklik</th><th>Durumu</th><th></th></tr></thead><tbody>' +
    list.map((p) =>
      `<tr class="pl-row" data-code="${escapeHtml(p.stockCode)}" tabindex="0">` +
      `<td class="mono"><b>${escapeHtml(p.stockCode)}</b></td><td class="mono">${cellText(p.customerCode)}</td>` +
      `<td>${cellText(p.musteri)}</td>` +
      `<td class="trunc"${truncCell(p.name)}>${cellText(p.name)}</td>` +
      `<td>${p.drawingCount > 0 ? chip('ok', '✓', `${fmtNum(p.drawingCount)} dosya`) : chip('none', '–', 'resim yok')}</td>` +
      `<td class="num">${fmtNum(p.revNo)}</td><td>${dateText(p.revTarihi ?? p.yayinTarihi)}</td><td>${cellText(p.durumu)}</td>` +
      `<td>${canEdit ? `<button type="button" class="icon-btn icon-btn-sm" data-act="edit" data-code="${escapeHtml(p.stockCode)}">Düzenle</button>` : ''}</td></tr>`).join('') +
    '</tbody></table></div>';

  /** Program kütüphanesindeki `renderGroups` ile AYNI mantık (açık/kapalı hatırlama, arama sırasında zorla açık);
   * gruplama/sıralamanın kendisi (kanonik kod numarasına göre, 001→019, "Eşleşmeyen / diğer" en sonda)
   * `groupByCustomer`'da (`planning-common.js`, Ürün kartları ekranıyla PAYLAŞILIR). */
  function groupsHtml() {
    const entries = groupByCustomer(st.items, st.groups);
    if (!st.groupsInit) {
      st.groupsInit = true;
      if (entries.length <= 3) for (const e of entries) st.openGroups.add(e.key);
    }
    const searching = st.q.trim() !== '';
    const forceOpen = searching || entries.length === 1;
    return entries.map(({ key, label, list }) => {
      const withDrawing = list.filter((p) => p.drawingCount > 0).length;
      const open = forceOpen || st.openGroups.has(key);
      return `<details class="grp" data-customer="${escapeHtml(key)}"${open ? ' open' : ''}>` +
        `<summary><b>${escapeHtml(label)}</b> · ${fmtNum(list.length)} ürün · ${fmtNum(withDrawing)}/${fmtNum(list.length)} resim var</summary>` +
        `<div class="grp-body">${tableOf(list)}</div></details>`;
    }).join('');
  }

  function draw() {
    $('count').textContent = st.total === 0
      ? (st.q ? 'Eşleşen ürün yok.' : 'Henüz ürün kartı yok.')
      : `${fmtNum(st.total)} ürün${st.items.length < st.total ? ` (ilk ${fmtNum(st.items.length)} gösteriliyor)` : ''}`;
    $('list').innerHTML = st.items.length === 0 ? '' : groupsHtml();
  }

  async function loadGroups() {
    try { st.groups = await api('/api/planning/samples/customer-groups'); } catch { st.groups = []; }
  }

  async function load() {
    const seq = ++st.seq;
    try {
      const r = await api(`/api/planning/drawing-tracking?${new URLSearchParams({ q: st.q, limit: LIMIT, offset: 0 })}`);
      if (seq !== st.seq) return;
      st.total = r.total;
      st.items = r.items;
      draw();
    } catch (err) {
      if (seq === st.seq) $('count').textContent = `Ürünler alınamadı: ${err.message}`;
    }
  }

  /** Satıra/koda basınca: tek resim varsa direkt açar, birden çoksa küçük bir seçim listesi gösterir. */
  async function openDrawing(stockCode) {
    let files;
    try { ({ items: files } = await api(`/api/planning/drawing-tracking/${encodeURIComponent(stockCode)}/files`)); } catch (err) { window.alert(`Dosyalar alınamadı: ${err.message}`); return; }
    if (files.length === 0) { window.alert('Bu ürüne bağlı teknik resim yok.'); return; }
    if (files.length === 1) { window.open(`/api/planning/product-files/${files[0].id}`, '_blank', 'noopener'); return; }
    const m = openModal({ title: `${stockCode} · teknik resimler` });
    m.body.innerHTML = `<ul class="pl-list">${files.map((f) => `<li><a href="/api/planning/product-files/${f.id}" target="_blank" rel="noopener">${escapeHtml(f.name)}</a></li>`).join('')}</ul>`;
  }

  const search = debounce((value) => { st.q = value.trim(); load(); }, 250);
  host.oninput = (ev) => { if (ev.target.dataset?.role === 'q') search(ev.target.value); };
  host.onclick = (ev) => {
    if (ev.target.closest('[data-act="import-drawing-tracking"]')) { openImportDialog(() => load()); return; }
    const editBtn = ev.target.closest('[data-act="edit"]');
    if (editBtn) { openTrackingDialog(st.items.find((x) => x.stockCode === editBtn.dataset.code), () => load()); return; }
    const row = ev.target.closest('.pl-row');
    if (row) openDrawing(row.dataset.code);
  };
  host.onkeydown = (ev) => {
    if (ev.key !== 'Enter') return;
    const row = ev.target.closest?.('.pl-row');
    if (row) openDrawing(row.dataset.code);
  };
  // Grup açık/kapalı durumu hatırlanır (liste yenilense de kapanmaz); arama sırasında açılanlar kalıcı sayılmaz
  // (kütüphane ekranındaki `toggle` dinleyicisiyle AYNI desen).
  host.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (!d.matches?.('details.grp') || st.q.trim() !== '') return;
    if (d.open) st.openGroups.add(d.dataset.customer); else st.openGroups.delete(d.dataset.customer);
  }, true);
  loadGroups().then(load);
}

/* ============================================================================================== duzenle */

/** Teknik resim takip alanlarını düzenleme penceresi (EYS.LS.007); satır listede zaten yüklü, yeniden sorgulanmaz. @param {object} p @param {() => void} [onDone] */
function openTrackingDialog(p, onDone = () => {}) {
  const m = openModal({ title: `Teknik resim takip · ${p.stockCode}` });
  let error = null;
  // Bu satir (p) dosya LISTESI tasimaz, yalniz sayi (drawingCount); dosyalar ayri sorguyla (satira basinca
  // PDF acan openDrawing ile AYNI uc) gelir. null = henuz yuklenmedi.
  let files = null;
  let previous = []; // bir onceki revizyon (klasorden guncellenirken SILINMEYIP arsivlenen, en cok 1 kayit, 2026-12-09)
  let filesErr = null;

  /** "Teknik resim takip klasöründe görünen görseller" için ELLE yükleme (2026-11-25, kullanıcı isteği):
   * oraya yüklenen dosya ürün kartına da bağlanır (klasörden eşlemeyle AYNI uç/yan etki, bkz. planning.js#addProductDrawing).
   * "Önceki revizyon" bölümü (2026-12-09, kullanıcı isteği): klasörden güncellenince SİLİNMEYEN, 1 nesil geriye
   * giden arşiv — normalde görünmez, yalnız varsa (`previous.length>0`) ayrı bir bölüm olarak çıkar. */
  function drawingsHtml() {
    if (files == null) return '<section class="dr-box" data-role="drawings"><h4 class="sub">Teknik resimler (PDF)</h4><p class="hint">Dosyalar yükleniyor…</p></section>';
    return (
      '<section class="dr-box" data-role="drawings"><h4 class="sub">Teknik resimler (PDF)</h4>' +
      (files.length === 0
        ? '<p class="hint">Henüz PDF yok.</p>'
        : `<ol class="dr-list">${files.map((f) =>
          `<li><span class="dr-name">${escapeHtml(f.name)}</span> <small class="hint">${f.pages} sayfa · ${escapeHtml(sizeText(f.size))}${f.source === 'klasor' ? ' · klasörden' : ' · elle yüklendi'}</small> ` +
          `<a href="/api/planning/product-files/${f.id}" target="_blank" rel="noopener">Aç</a></li>`).join('')}</ol>`) +
      (files.length >= 8
        ? '<p class="hint">Bu üründe en çok 8 teknik resim olabilir.</p>'
        : '<label class="dr-up"><span class="icon-btn">PDF yükle…</span><input type="file" accept="application/pdf,.pdf" multiple data-role="dr-file" aria-label="Teknik resim PDF dosyaları"></label>') +
      (filesErr ? `<p class="notice notice-sim">${escapeHtml(filesErr)}</p>` : '') +
      '<p class="notice notice-sim" data-role="dr-err" hidden></p>' +
      (previous.length > 0
        ? '<h4 class="sub">Önceki revizyon</h4><p class="hint">Klasörden yeni bir resim gelince eskisi silinmez, burada kalır.</p>' +
          `<ol class="dr-list">${previous.map((f) =>
            `<li><span class="dr-name">${escapeHtml(f.name)}</span> <small class="hint">${f.pages} sayfa · ${escapeHtml(sizeText(f.size))} · ${dateText(f.archivedAt)} tarihinde arşivlendi</small> ` +
            `<a href="/api/planning/product-files/${f.id}" target="_blank" rel="noopener">Aç</a></li>`).join('')}</ol>`
        : '') +
      '</section>'
    );
  }

  function refreshDrawings() {
    const sec = m.body.querySelector('[data-role="drawings"]');
    if (sec) sec.outerHTML = drawingsHtml();
  }

  async function loadFiles() {
    try {
      ({ items: files, previous } = await api(`/api/planning/drawing-tracking/${encodeURIComponent(p.stockCode)}/files`));
    } catch (e) {
      filesErr = e.message;
    }
    refreshDrawings();
  }

  /** Yukleme basarili olursa sayfa+rev no (addProductDrawing yan etkisiyle) degismis olabilir: satiri tazele. */
  async function afterUpload() {
    try { p = await put(`/api/planning/drawing-tracking/${encodeURIComponent(p.stockCode)}`, {}); } catch { /* satir tazelenemedi, dosyalar yine de yuklendi */ }
    draw();
    await loadFiles();
    onDone();
  }

  /** `wireDrawings` (planning-drawings.js, iş emri teknik resimleri) ile AYNI desen: sırayla yükle, hata çıkınca dur. */
  async function uploadDrawings(selected) {
    const box = m.body.querySelector('[data-role="drawings"]');
    const err = (msg) => { const e = box?.querySelector('[data-role="dr-err"]'); if (e) { e.textContent = msg ?? ''; e.hidden = !msg; } };
    err(null);
    box?.querySelector('.dr-up')?.classList.add('is-busy');
    let any = false;
    for (const f of selected) {
      if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { err(`${f.name}: PDF değil.`); break; }
      try {
        await api(`/api/planning/products/${encodeURIComponent(p.stockCode)}/drawings?${new URLSearchParams({ name: f.name })}`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: f });
        any = true;
      } catch (e) {
        err(`${f.name}: ${e.message}`);
        break;
      }
    }
    if (any) await afterUpload();
  }

  function draw() {
    m.body.innerHTML =
      `<p class="pl-wohead"><b>${escapeHtml(p.stockCode)}</b> · ${escapeHtml(p.name ?? '')}${p.drawingCount > 0 ? ` · ${chip('ok', '✓', `${p.drawingCount} dosya`)}` : ''}</p>` +
      '<form autocomplete="off"><div class="fld-grid">' +
      `<label class="fld"><span>Müşteri</span><input name="musteri" value="${escapeHtml(p.musteri ?? '')}" maxlength="120" autocomplete="off"></label>` +
      `<label class="fld"><span>Resim no</span><input name="resimNo" value="${escapeHtml(p.resimNo ?? '')}" maxlength="60" autocomplete="off"></label>` +
      `<label class="fld"><span>Kayıt tarihi</span><input name="kayitTarihi" type="date" value="${isoDate(p.kayitTarihi)}"></label>` +
      `<label class="fld"><span>Rev no</span><input name="revNo" value="${p.revNo ?? 0}" inputmode="numeric"></label>` +
      `<label class="fld"><span>Yayın tarihi</span><input name="yayinTarihi" type="date" value="${isoDate(p.yayinTarihi)}"></label>` +
      `<label class="fld"><span>Rev. tarihi</span><input name="revTarihi" type="date" value="${isoDate(p.revTarihi)}"></label>` +
      `<label class="fld"><span>Tutulduğu ortam</span><input name="tutuldugu" value="${escapeHtml(p.tutuldugu ?? '')}" maxlength="40" placeholder="BİLGİSAYAR" autocomplete="off"></label>` +
      `<label class="fld"><span>Durumu</span><input name="durumu" value="${escapeHtml(p.durumu ?? '')}" maxlength="60" autocomplete="off"></label>` +
      '</div>' +
      '<p class="hint">Rev no normalde sistem tarafından otomatik artırılır (yeni ya da değişen teknik resim eklendiğinde); burada yalnız yanlış geldiyse düzeltin.</p>' +
      `<label class="fld"><span>Revizyon nedeni</span><textarea name="revizyonNedeni" rows="2" maxlength="300">${escapeHtml(p.revizyonNedeni ?? '')}</textarea></label>` +
      drawingsHtml() +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button>' +
      '<button type="submit" class="icon-btn btn-primary">Kaydet</button></div></form>';
  }
  draw();
  loadFiles();

  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) m.close(); });
  m.body.addEventListener('change', (ev) => {
    if (!ev.target.closest('[data-role="dr-file"]')) return;
    const selected = [...ev.target.files];
    ev.target.value = '';
    uploadDrawings(selected);
  });
  m.body.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = f.querySelector('[type="submit"]');
    btn.disabled = true;
    error = null;
    try {
      p = await put(`/api/planning/drawing-tracking/${encodeURIComponent(p.stockCode)}`, {
        musteri: f.elements.musteri.value, resimNo: f.elements.resimNo.value, kayitTarihi: f.elements.kayitTarihi.value || null,
        revNo: f.elements.revNo.value, yayinTarihi: f.elements.yayinTarihi.value || null, revTarihi: f.elements.revTarihi.value || null,
        tutuldugu: f.elements.tutuldugu.value, durumu: f.elements.durumu.value, revizyonNedeni: f.elements.revizyonNedeni.value,
      });
      m.close();
      onDone();
    } catch (e) {
      error = e.message;
      btn.disabled = false;
      draw();
    }
  });
}

/* ============================================================================================== Excel'den ilk sefer icin iceri aktarma */

/** Gerçek EYS.LS.007 Excel'ini içeri aktarır. Yalnız yönetici (uç de kayıtsız → admin). */
function openImportDialog(onDone) {
  const m = openModal({ title: 'Excel\'den içeri aktar (EYS.LS.007)' });
  let busy = false;
  let error = null;
  let result = null;
  function draw() {
    m.body.innerHTML =
      '<p class="hint">Teknik Resim Takip Listesi Excel\'ini (EYS.LS.007) seçin. Alen Otomat ürün koduyla eşleşen satırlar işlenir; ' +
      'ürün kartı olmayan kodlar ve yinelenen kodlar (en yeni olan baz alınır) uyarı olarak listelenir.</p>' +
      `<input type="file" accept=".xlsx" data-role="file"${busy ? ' disabled' : ''}>` +
      (error ? `<p class="notice notice-sim">${escapeHtml(error)}</p>` : '') +
      (result ? `<p class="notice">${fmtNum(result.matched)} ürün güncellendi, ${fmtNum(result.duplicates)} yinelenen, ${fmtNum(result.noProduct)} ürün kartı yok ` +
        `(${fmtNum(result.total)} satır okundu).` + (result.warnings.length ? `<br>${result.warnings.map((w) => escapeHtml(w)).join('<br>')}</p>` : '</p>') : '') +
      '<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Kapat</button></div>';
  }
  draw();
  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="close"]')) { m.close(); if (result) onDone(); } });
  m.body.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    busy = true; error = null; result = null; draw();
    try {
      result = await api('/api/planning/drawing-tracking/import', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer() });
    } catch (e) {
      error = e.message;
    } finally {
      busy = false;
      draw();
    }
  });
}
