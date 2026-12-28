/**
 * Planlama > İlk onay raporu: İlk Baskı Onay / Numune Takip Listesi (EYS.FR.013) — ilk onay raporunun KENDİSİ.
 *
 * İlk parça yapılıp ölçülünce usta tezgah başında bir iş emri için numara alır (İ26-1281); kayıt ürün kodu, GK kodu, iş emri no, tarih, operatör ve
 * CNC no'yu taşır ve iş emrinin "ilk onay rapor no" alanı kendiliğinden yazılır. Herkes okur; yazabilen rol numara alır, elle kayıt girer ve
 * düzeltir; silme ve numara tabanı yöneticiye özel. Listeyi kâğıt formun düzeninde yazdırabilirsiniz.
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import { put, del, cellText, fmtNum, dateText, debounce, openModal, isoDate, isAdminRole, canWrite, rememberedPerson, rememberPerson, openListPrint, printModal, woStatusChip, truncCell, parseInput, gramToKg } from './planning-common.js';
import { openFormDialog } from './auth-view.js';
import { openGkkPicker } from './planning-gkk.js';

const plainDate = (ms) => (ms ? new Date(ms).toLocaleDateString('tr-TR') : '');

/**
 * "İLK ONAY ETİKETİ" (2026-11-18, kullanıcı isteği): numara alınınca üretimden ayrılan 2 numune/ilk baskı
 * parçasına yapıştırılan A5 yapışkan etiket — EYS.FR.013'ün KENDİ verisidir (ayrı bir kayıt/kod İCAT EDİLMEDİ),
 * yalnız tek-kayıtlık görünümü farklı. Ürün Tanıtım Kartı'yla (`planning-card.js` `cardHtml`) AYNI A5 boyut ve
 * `.pl-card`/`.pl-c-table`/`page:kart` CSS'i yeniden kullanılır — ayrı bir stil İCAT EDİLMEDİ.
 * @param {{approvedOn?: number|null, code: string, stockCode?: string|null, customerCode?: string|null, woNo?: string|null, gkCode?: string|null, operator?: string|null, cncNo?: number|null}} a
 */
export function approvalLabelHtml(a) {
  const row = (label, value) => `<tr><th scope="row">${label}</th><td>${value == null || value === '' ? '&nbsp;' : escapeHtml(String(value))}</td></tr>`;
  return (
    '<div class="pl-card">' +
    '<div class="pl-c-head"><div class="pl-c-title">İLK ONAY ETİKETİ</div></div>' +
    '<table class="pl-c-table"><tbody>' +
    row('TARİH', plainDate(a.approvedOn)) +
    row('İLK BASKI / NUMUNE NO', a.code) +
    row('ALEN ÜRÜN KODU', a.stockCode) +
    row('MÜŞTERİ ÜRÜN KODU', a.customerCode) +
    row('İŞ EMRİ NO', a.woNo) +
    row('GKK RAPOR NO', a.gkCode) +
    row('OPERATÖR İSMİ', a.operator) +
    row('CNC NO', a.cncNo) +
    '</tbody></table>' +
    `<p class="pl-c-foot">EYS.FR.013 · Sistemden basıldı ${escapeHtml(new Date().toLocaleString('tr-TR', { hour12: false }))}</p>` +
    '</div>'
  );
}

/**
 * Kayıtlı bir ilk onay için etiketi (yeniden) yazdırır (2026-12-07, kullanıcı isteği): listedeki her satırdan,
 * numara alındığı andan sonra da — yazıcı/çıktı kaçırılmış ya da kart kaybolmuşsa — aynı etiket yeniden basılabilir.
 * @param {object} a listeden gelen ilk onay kaydı (customerCode/cncNo dahil, bkz. `#approvalView`)
 */
function openApprovalLabel(a) {
  const m = openModal({ title: `İlk onay etiketi · ${a.code}` });
  m.dlg.classList.add('pl-form-dlg'); // etiketi yazdirabilmek icin (styles.css body.pl-printing)
  m.body.innerHTML =
    '<div class="pl-form-actions"><div class="dt-actions">' +
    '<button type="button" class="icon-btn btn-primary" data-act="print">Yazdır</button>' +
    '<button type="button" class="icon-btn" data-act="close">Kapat</button>' +
    '</div></div>' + approvalLabelHtml(a);
  m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="print"]')) printModal(); });
}

/** @param {HTMLElement} host */
export function renderApprovals(host) {
  const admin = isAdminRole();
  const yazabilir = canWrite('ilkonay');
  const st = { q: '', year: '', items: [], total: 0, next: null, years: [], seq: 0 };
  host.innerHTML =
    '<div class="pl-bar"><input type="search" class="pl-search pl-search-big" data-role="q" placeholder="Kod, ürün kodu, GK kodu, iş emri no ya da operatör ara…" aria-label="İlk onay ara" autocomplete="off">' +
    '<label class="fld-inline">Yıl <select data-role="year"><option value="">Tümü</option></select></label>' +
    '<button type="button" class="icon-btn" data-act="print">Listeyi yazdır</button>' +
    (admin ? '<button type="button" class="icon-btn" data-act="seq">Numara tabanı…</button>' : '') +
    (yazabilir ? '<button type="button" class="icon-btn" data-act="manual">Elle kayıt…</button>' : '') +
    (yazabilir ? '<button type="button" class="icon-btn btn-primary" data-act="from-wo">İş emrinden numara al…</button>' : '') + '</div>' +
    '<p class="hint" data-role="count"></p>' +
    '<div class="table-wrap table-wrap-tall" data-role="list"></div>';
  const $ = (r) => host.querySelector(`[data-role="${r}"]`);

  function draw() {
    $('count').innerHTML = st.total === 0
      ? (st.q || st.year ? 'Eşleşen kayıt yok.' : `Henüz kayıt yok.${yazabilir ? ' İlk parça ölçülünce "İş emrinden numara al…" ile ilk numarayı alın.' : ''}`)
      : `${fmtNum(st.total)} kayıt · sıradaki kod <b class="mono">${escapeHtml(st.next?.code ?? '—')}</b>`;
    $('list').innerHTML = st.items.length === 0 ? '' :
      '<table class="tbl tbl-pl"><thead><tr><th>İlk baskı onay kodu</th><th>Ürün kodu</th><th>GK- kodu</th><th>İş emri no</th><th>Tarih</th><th>Operatör</th><th class="num">CNC no</th><th></th></tr></thead><tbody>' +
      st.items.map((a) =>
        `<tr><td class="mono pl-gk-no"><b>${escapeHtml(a.code)}</b></td><td class="mono"><b>${cellText(a.stockCode)}</b></td><td class="mono">${cellText(a.gkCode)}</td>` +
        `<td class="mono">${cellText(a.woNo)}</td><td>${dateText(a.approvedOn)}</td><td>${cellText(a.operator)}</td><td class="num">${a.cncNo ?? cellText(null)}</td>` +
        `<td class="nowrap"><button type="button" class="icon-btn icon-btn-sm" data-act="label" data-id="${a.id}">Etiketi yazdır</button>` +
        (yazabilir ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="edit" data-id="${a.id}">Düzenle</button>` : '') +
        (admin ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="delete" data-id="${a.id}">Sil</button>` : '') + '</td></tr>').join('') +
      '</tbody></table>';
    const ySel = $('year');
    ySel.innerHTML = '<option value="">Tümü</option>' + st.years.map((y) => `<option value="${y}"${String(y) === st.year ? ' selected' : ''}>${y}</option>`).join('');
  }

  async function load() {
    const seq = ++st.seq;
    try {
      const r = await api(`/api/planning/first-approvals?${new URLSearchParams({ q: st.q, limit: 1000, ...(st.year ? { year: st.year } : {}) })}`);
      if (seq !== st.seq) return;
      Object.assign(st, { items: r.items, total: r.total, next: r.next, years: r.years });
      draw();
    } catch (err) {
      if (seq === st.seq) $('count').textContent = `Alınamadı: ${err.message}`;
    }
  }

  const search = debounce((v) => { st.q = v.trim(); load(); }, 200);
  host.oninput = (ev) => { if (ev.target.dataset?.role === 'q') search(ev.target.value); };
  host.onchange = (ev) => { if (ev.target.dataset?.role === 'year') { st.year = ev.target.value; load(); } };
  host.onclick = async (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    const item = st.items.find((x) => x.id === Number(b.dataset.id));
    const act = b.dataset.act;
    if (act === 'from-wo') openApprovalFromWo(load);
    else if (act === 'manual') openApprovalForm(null, load);
    else if (act === 'label' && item) openApprovalLabel(item);
    else if (act === 'edit' && item) openApprovalForm(item, load);
    else if (act === 'delete' && item) {
      if (!window.confirm(`${item.code} kaydı silinsin mi?${item.woNo ? ` ${item.woNo} numaralı iş emrindeki ilk onay rapor no alanı da boşalır.` : ''} Bu işlem geri alınamaz.`)) return;
      try { await del(`/api/planning/first-approvals/${item.id}`); load(); } catch (e) { window.alert(e.message); }
    } else if (act === 'print') {
      openListPrint({
        title: 'İLK BASKI ONAY / NUMUNE TAKİP LİSTESİ', formNo: 'EYS.FR.013',
        heads: ['İLK BASKI ONAY KODU', 'ÜRÜN KODU', 'GK- KODU', 'İŞ EMRİ NO', 'TARİH', 'OPERATÖR', 'CNC NO'],
        rows: [...st.items].reverse().map((a) => [a.code, a.stockCode ?? '', a.gkCode ?? '', a.woNo ?? '', plainDate(a.approvedOn), a.operator ?? '', a.cncNo ?? '']),
        note: st.q || st.year ? `Süzgeç: ${[st.q && `"${st.q}"`, st.year].filter(Boolean).join(' · ')}` : '',
      });
    } else if (act === 'seq') {
      openFormDialog({
        title: 'İlk onay kodu tabanı',
        intro: 'Kâğıt listede verilmiş ama burada kaydı olmayan kodlar varsa, en son verilen kodu yazın: yeni kodlar ondan devam eder. Küçültülemez. (EYS.FR.013 CSV\'sini içeri almak bunu kendiliğinden ayarlar.)',
        fields: [{ name: 'last', label: 'En son verilen ilk onay kodu', hint: `ör. ${st.next ? st.next.code.replace(/\d+$/, String(Math.max(1, st.next.seq - 1)).padStart(3, '0')) : 'İ26-1280'}` }],
        submitLabel: 'Ayarla',
        onSubmit: async (v) => { await put('/api/planning/first-approvals/sequence', { last: v.last }); load(); },
      });
    }
  };
  load();
}

/* ============================================================ iş emrinden numara al */

/**
 * Bir iş emri için ilk onay numarası alır (usta tezgah başında; yönetici de). Daha önce numara verilmişse uyarır ve onay ister.
 * @param {string} woNo @param {(a: object) => void} [onDone]
 */
export async function createFirstApproval(woNo, onDone = () => {}) {
  const m = openModal({ title: `İlk onay numarası al · ${woNo}` });
  m.dlg.classList.add('pl-form-dlg'); // basari ekranindaki etiketi yazdirabilmek icin (styles.css body.pl-printing)
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let w;
  try { w = await api(`/api/planning/work-orders/${encodeURIComponent(woNo)}`); } catch (err) { m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`; return; }
  if (w.status === 'iptal') { m.body.innerHTML = '<p class="notice notice-sim">İptal edilmiş iş emri için ilk onay alınamaz.</p>'; return; }
  const have = w.approvals ?? [];
  // Gerçek örnekte (2026-12-09, kullanıcı fabrika PC'sinden ekran görüntüsüyle bildirdi) ölçülen net gramaj hiç
  // girilmeden ilk onay numarası alınmış: ölçüm atlandığı için kart yanlış/eksik bilgiyle basılmış olabiliyordu.
  // Bu alan boşsa numara verilmeden ÖNCE buradan istenir (aynı tek adımda hem kaydedilir hem numara alınır) —
  // "İş emrini düzenle" penceresindeki aynı alanla (measuredNetKg) AYNI uca (fields) yazar, ikinci bir kayıt yolu
  // İCAT EDİLMEDİ. Zaten doluysa (ya da "yine de yeni numara al" ile tekrar alınıyorsa, çünkü değer kalıcıdır)
  // bu alan hiç gösterilmez — davranış önceki gibi kalır. Ölçülen üretim süresi (2026-12-11, kullanıcı isteği:
  // "net gramaj yazmak zorunlu ya üretim süresi yazmak da zorunlu olsun") AYNI gerekçe/desenle eklendi.
  const needsWeight = w.measuredNetKg == null;
  const needsCycle = w.measuredCycleSec == null;
  m.body.innerHTML =
    `<p class="pl-wohead"><b class="mono">${escapeHtml(w.no)}</b> · ${escapeHtml(w.stockCode)} ${escapeHtml(w.productName ?? '')} · ${escapeHtml(w.machineId ?? 'tezgah atanmadı')}</p>` +
    '<div class="pl-snap">' +
    `<span>Ürün kodu <b class="mono">${escapeHtml(w.stockCode)}</b></span><span>GK kodu <b class="mono">${cellText(w.gkkReportNo)}</b></span><span>CNC no <b>${w.machineNumber ?? '—'}</b></span></div>` +
    (w.gkkReportNo ? '' : '<p class="hint">Bu iş emrinde GKK rapor no yok: numara yine alınır, GK kodu boş kalır (sonra yönetici düzeltebilir).</p>') +
    (have.length ? `<p class="notice notice-sim"><b>Bu iş emri için zaten ilk onay numarası verilmiş:</b> ${have.map((a) => `<span class="mono">${escapeHtml(a.code)}</span>`).join(', ')}. Yeni bir numara yalnız ilk ürün yeniden onaylanıyorsa alınır (ör. takım/ayar değişimi).</p>` : '') +
    (needsWeight ? '<p class="notice notice-sim"><b>Ölçülen net gramaj girilmemiş:</b> ilk onay numarası alınmadan önce ilk parçanın ölçülen net gramajı buraya girilmeli.</p>' : '') +
    (needsCycle ? '<p class="notice notice-sim"><b>Ölçülen üretim süresi girilmemiş:</b> ilk onay numarası alınmadan önce ilk parçanın ölçülen üretim süresi (sn) buraya girilmeli.</p>' : '') +
    '<form autocomplete="off">' +
    (needsWeight ? `<label class="fld"><span>Ölçülen net gramaj (gram) *</span><input name="measuredNetG" inputmode="decimal" autocomplete="off" required></label>` : '') +
    (needsCycle ? `<label class="fld"><span>Ölçülen üretim süresi (sn) *</span><input name="measuredCycle" inputmode="decimal" autocomplete="off" required></label>` : '') +
    '<label class="fld"><span>Operatör (isteğe bağlı)</span><input name="person" maxlength="60" autocomplete="off"></label>' +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    `<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">${(needsWeight || needsCycle) ? 'Kaydet ve ' : ''}${have.length ? 'yine de yeni numara al' : 'numarayı al'}</button></div></form>`;
  const form = m.body.querySelector('form');
  form.elements.person.value = rememberedPerson();
  (needsWeight ? form.elements.measuredNetG : needsCycle ? form.elements.measuredCycle : form.elements.person).focus();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    if (needsWeight) {
      const g = parseInput(form.elements.measuredNetG.value);
      if (typeof g !== 'number' || g <= 0) {
        err.textContent = 'Ölçülen net gramaj gerekli (0\'dan büyük bir sayı).';
        err.hidden = false;
        btn.disabled = false;
        form.elements.measuredNetG.focus();
        return;
      }
    }
    if (needsCycle) {
      const s = parseInput(form.elements.measuredCycle.value);
      if (typeof s !== 'number' || s <= 0) {
        err.textContent = 'Ölçülen üretim süresi gerekli (0\'dan büyük bir sayı).';
        err.hidden = false;
        btn.disabled = false;
        form.elements.measuredCycle.focus();
        return;
      }
    }
    rememberPerson(form.elements.person.value);
    try {
      let savedKg = w.measuredNetKg;
      let savedCycle = w.measuredCycleSec;
      const fields = {};
      if (needsWeight) { savedKg = gramToKg(parseInput(form.elements.measuredNetG.value)); fields.measuredNetKg = savedKg; }
      if (needsCycle) { savedCycle = parseInput(form.elements.measuredCycle.value); fields.measuredCycleSec = savedCycle; }
      if (Object.keys(fields).length > 0) await post(`/api/planning/work-orders/${encodeURIComponent(woNo)}/fields`, { fields });
      const a = await post('/api/planning/first-approvals', { woNo, person: form.elements.person.value, ...(have.length ? { again: true } : {}) });
      // caniri formlarda (planning-production.js/planning-workorders.js) ayrica "Olculen net gramaj"/"Olculen
      // uretim suresi" alanlari da var: oradaki eski/bos deger bu kaydetmeden SONRA tekrar gonderilip yeni kaydi
      // EZMESIN diye, guncel degerleri cagiran yere burada tasiyoruz (ikinci bir API cagrisi/yeniden-cekme GEREKMEDI).
      a.measuredNetKg = savedKg;
      a.measuredCycleSec = savedCycle;
      m.body.innerHTML =
        '<div class="pl-form-actions">' +
        `<div class="notice"><b>İlk onay numarası alındı:</b> <span class="mono">${escapeHtml(a.code)}</span></div>` +
        '<p class="hint">İş emrinin "ilk onay rapor no" alanına yazıldı. Üretimden ayrılan 2 numune/ilk baskı parçasına bu etiketi yapıştırın.</p>' +
        '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="print">Yeniden yazdır</button><button type="button" class="icon-btn" data-act="close">Kapat</button></div>' +
        '</div>' +
        approvalLabelHtml(a);
      m.body.addEventListener('click', (ev) => { if (ev.target.closest('[data-act="print"]')) printModal(); });
      onDone(a);
      // DOGRUDAN cagrilir, setTimeout ile DEGIL (2026-11-25). iPhone/Safari'de hala sorunlu olabilir - bkz.
      // planning-common.js printModal()'daki ve CLAUDE.md "Mobilde otomatik yazdirma" bolumundeki not: bir
      // onceki duzeltme denemesi (dialog'u non-modal'a indirme) GERI ALINDI, baska bir bozukluk cikardi.
      printModal();
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/** Aktif iş emirleri arasından seç, numarayı al. */
function openApprovalFromWo(onDone) {
  const m = openModal({ title: 'İlk onay numarası: iş emri seç', wide: true });
  m.body.innerHTML =
    '<p class="hint">İlk ürün üretilip ölçüldükten sonra, o ürünün iş emrini seçin. Üretimdeki iş emirleri üstte.</p>' +
    '<input type="search" class="pl-search pl-search-big" data-role="q" placeholder="İş emri no, ürün ya da tezgah…" aria-label="İş emri ara" autocomplete="off">' +
    '<div class="table-wrap pl-pick" data-role="list"></div>';
  const list = m.body.querySelector('[data-role="list"]');
  let seq = 0;
  async function load() {
    const my = ++seq;
    const q = m.body.querySelector('[data-role="q"]').value.trim();
    try {
      const r = await api(`/api/planning/work-orders?${new URLSearchParams({ status: 'aktif', q, limit: 60 })}`);
      if (my !== seq) return;
      list.innerHTML = r.items.length === 0 ? '<p class="empty">Aktif iş emri yok.</p>' :
        '<table class="tbl tbl-pl"><thead><tr><th>İş emri</th><th>Ürün</th><th>Tezgah</th><th>Durum</th><th></th></tr></thead><tbody>' +
        r.items.map((w) => `<tr class="pl-row" data-no="${escapeHtml(w.no)}" tabindex="0"><td class="mono"><b>${escapeHtml(w.no)}</b></td><td class="prod-cell"><span class="mono">${escapeHtml(w.stockCode)}</span> <span class="prod-name"${truncCell(w.productName)}>${cellText(w.productName)}</span></td>` +
          `<td class="mono">${cellText(w.machineId)}</td><td>${woStatusChip(w.status)}</td><td>${w.firstApprovalNo ? `<span class="hint">${escapeHtml(w.firstApprovalNo)}</span>` : ''}</td></tr>`).join('') + '</tbody></table>';
    } catch (err) {
      if (my === seq) list.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
    }
  }
  const search = debounce(load, 200);
  m.body.addEventListener('input', (ev) => { if (ev.target.dataset?.role === 'q') search(); });
  const pick = (ev) => {
    const row = ev.target.closest('.pl-row');
    if (!row) return;
    m.close();
    createFirstApproval(row.dataset.no, onDone);
  };
  list.addEventListener('click', pick);
  list.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') pick(ev); });
  m.body.querySelector('[data-role="q"]').focus();
  load();
}

/* ======================================================================= elle kayıt / düzenleme */

async function openApprovalForm(item, onSaved) {
  const m = openModal({ title: item ? `İlk onay kaydı · ${item.code}` : 'Elle ilk onay kaydı', wide: true });
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let machines = [];
  try { machines = (await api('/api/planning/summary')).machines; } catch { /* tezgah listesi olmadan da çalışır */ }
  const f = (name, label, value, extra = '') => `<label class="fld"><span>${escapeHtml(label)}</span><input name="${name}" autocomplete="off" value="${escapeHtml(value ?? '')}"${extra}></label>`;
  m.body.innerHTML =
    '<form autocomplete="off"><div class="fld-grid">' +
    f('stockCode', 'Ürün kodu *', item?.stockCode, ' maxlength="40" required') +
    `<label class="fld"><span>GK- kodu</span><span class="fld-row"><input name="gkCode" maxlength="40" autocomplete="off" value="${escapeHtml(item?.gkCode ?? '')}"><button type="button" class="icon-btn icon-btn-sm" data-act="pick-gk">Listeden seç…</button></span></label>` +
    f('woNo', 'İş emri no', item?.woNo, ' maxlength="10" inputmode="numeric"') +
    `<label class="fld"><span>Tarih</span><input name="approvedOn" type="date" value="${escapeHtml(isoDate(item?.approvedOn ?? Date.now()))}"></label>` +
    f('operator', 'Operatör', item?.operator, ' maxlength="60"') +
    `<label class="fld"><span>CNC no (tezgah)</span><select name="machineId"><option value="">—</option>${machines.map((x) => `<option value="${escapeHtml(x.id)}"${x.id === item?.machineId ? ' selected' : ''}>${escapeHtml(x.id)}</option>`).join('')}</select></label>` +
    `<label class="fld pl-wide"><span>Not</span><input name="note" maxlength="200" value="${escapeHtml(item?.note ?? '')}"></label></div>` +
    (item ? '' : '<p class="hint">Kodu sistem verir (sıradaki kod). Usta tezgah başında iş emrinden numara alıyorsa bu formu kullanmayın.</p>') +
    '<p class="notice notice-sim" data-role="err" hidden></p>' +
    `<div class="dt-actions"><button type="button" class="icon-btn" data-act="close">Vazgeç</button><button type="submit" class="icon-btn btn-primary">${item ? 'Kaydet' : 'Kodu ver ve kaydet'}</button></div></form>`;
  const form = m.body.querySelector('form');
  m.body.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-act="pick-gk"]')) openGkkPicker({ stockCode: form.elements.stockCode.value, current: form.elements.gkCode.value, onPick: (no) => { form.elements.gkCode.value = no; } });
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = m.body.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    btn.disabled = true;
    const e = form.elements;
    const body = { stockCode: e.stockCode.value, gkCode: e.gkCode.value, woNo: e.woNo.value, approvedOn: e.approvedOn.value || null, operator: e.operator.value, machineId: e.machineId.value, note: e.note.value };
    try {
      if (item) await put(`/api/planning/first-approvals/${item.id}`, body);
      else await post('/api/planning/first-approvals', { ...body, person: body.operator });
      m.close();
      onSaved();
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}
