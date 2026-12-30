/**
 * Planlama > Banka fişleri: Akbank ekstresinden hazırlanan muhasebe fişleri, Mikro'da kesilmiş olanlarla
 * karşılaştırma, onay ve onaylı fişlerin Mikro'ya gönderilmesi (yalnız yönetici).
 * Sunucu: backend/planning/bank-slips.js.
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import { put, del, chip, cellText, DASH, debounce, openModal, canWrite, isAdminRole, dateTimeText } from './planning-common.js';

const BASE = '/api/planning/bank';
/** Mikro okuması (kartlar + hareketler) varsayılan bekleme süresini aşabilir. */
const SLOW_MS = 90_000;
/** Sunucu yazma isteğini 125 sn bekler; öncesinde ve sonrasında Mikro da okunur. */
const SEND_MS = 200_000;
/** Bu nedenler yalnız o fişe özeldir: sıradaki fişler gönderilmeye devam eder. */
const SKIPPABLE = ['already-in-mikro', 'not-approved', 'slip-not-ready'];

const money = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lira = (kurus) => money.format(kurus / 100);
const day = (key) => (key ? key.split('-').reverse().join('.') : '');

const SOURCE_TEXT = Object.freeze({ kural: 'kural', hafiza: 'hatırlandı', ad: 'addan bulundu', mikro: 'Mikro\'daki fişten', elle: 'elle' });

const isUnresolved = (s) => s.sendState === 'gonderiliyor' || s.sendState === 'belirsiz';
const isSent = (s) => s.sendState === 'gonderildi';

const FILTERS = Object.freeze([
  { key: 'tumu', label: 'Tümü', test: () => true },
  { key: 'hesap', label: 'Hesap seçilecek', test: (s) => !s.skipped && !s.accountCode },
  { key: 'yok', label: 'Mikro\'da yok', test: (s) => !s.skipped && s.mikroState === 'yok' },
  { key: 'farkli', label: 'Hesap farklı', test: (s) => !s.skipped && s.mikroState === 'farkli' },
  { key: 'onayli', label: 'Onaylanan', test: (s) => s.approved && !isSent(s) },
  { key: 'gonderilen', label: 'Gönderilen', test: isSent },
  { key: 'atlanan', label: 'Atlananlar', test: (s) => s.skipped },
]);

const docNo = (d) => (d.seri ? `${d.seri}-${d.sira}` : String(d.sira));
const meta = (text) => `<br><span class="hint-meta">${escapeHtml(text)}</span>`;
const feeTexts = (s) => [s.fee ? `komisyon ${lira(s.fee)}` : null, s.tax ? `BSMV ${lira(s.tax)}` : null].filter(Boolean);

function mikroState(s) {
  const d = s.mikroDoc;
  if (s.mikroState === 'kesilmis' && d) return `${chip('ok', '✓', 'kesilmiş')}${meta(`evrak ${docNo(d)}`)}`;
  if (s.mikroState === 'farkli' && d) {
    return `${chip('bad', '≠', 'hesap farklı')}${meta(`Mikro: ${[d.account, d.accountName].filter(Boolean).join(' ')} · evrak ${docNo(d)}`)}`;
  }
  if (s.mikroState === 'yok') return chip('warn', '○', 'Mikro\'da yok');
  return chip('none', '?', 'bakılmadı');
}

function mikroCell(s) {
  const error = s.sendError ? meta(s.sendError) : '';
  if (s.sendState === 'belirsiz') return `${chip('warn', '?', 'sonuç belirsiz')}${error}`;
  if (s.sendState === 'gonderiliyor') return chip('info', '…', 'gönderiliyor');
  if (isSent(s)) {
    const doc = s.sentDoc ? meta(`evrak ${docNo(s.sentDoc)}`) : '';
    if (s.mikroState === 'yok') return `${chip('bad', '▲', 'Mikro\'dan silinmiş')}${doc}`;
    return `${chip('ok', '✓', 'gönderildi')}${doc}${error}` + (s.mikroState === 'farkli' ? `<br>${mikroState(s)}` : '');
  }
  const approved = s.approved ? `<br>${chip('ok', '✓', 'onaylandı')}` : '';
  if (s.sendState === 'hata') return `${chip('bad', '✕', 'gönderilemedi')}${error}<br>${mikroState(s)}${approved}`;
  return mikroState(s) + approved;
}

/** @param {HTMLElement} host */
export async function renderBankSlips(host) {
  const editable = canWrite('bankafisleri');
  const admin = isAdminRole();
  // ticked: gönderilecek fişler. Yükleme açılınca boştur (yönetici bazılarını bilerek kaldırmış olabilir).
  const st = { seq: 0, openId: null, data: null, filter: 'tumu', message: null, ticked: new Set(), sending: false };
  host.innerHTML =
    '<p class="notice">Onaylayıp göndermediğiniz hiçbir fiş Mikro\'ya yazılmaz.</p>' +
    '<div data-role="body" class="pl-bank"></div>';
  const body = host.querySelector('[data-role="body"]');

  const messageHtml = () => (st.message ? `<p class="notice notice-sim" role="status">${escapeHtml(st.message)}</p>` : '');
  const failed = (err) => { body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p><button type="button" class="icon-btn" data-act="bank-back">Listeye dön</button>`; };
  const shownSlips = () => st.data.slips.filter(FILTERS.find((f) => f.key === st.filter).test);
  const tickedSlips = () => st.data.slips.filter((s) => s.sendable && st.ticked.has(s.id));

  /* -------------------------------------------------------------- yüklemeler */

  async function showList() {
    const seq = ++st.seq;
    st.openId = null;
    st.data = null;
    body.innerHTML = '<p class="empty">Yükleniyor…</p>';
    let items;
    try { items = (await api(`${BASE}/statements`)).items; } catch (err) { if (seq === st.seq) failed(err); return; }
    if (seq !== st.seq) return;
    body.innerHTML = messageHtml() +
      (editable ? '<div class="pl-bar"><button type="button" class="icon-btn btn-primary" data-act="bank-upload">Ekstre yükle…</button></div>' : '') +
      (items.length === 0
        ? '<p class="empty">Henüz ekstre yüklenmedi.</p>'
        : '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Dosya</th><th>Tarih aralığı</th><th class="num">Fiş</th><th class="num">Hesap seçilecek</th>' +
          '<th class="num">Mikro\'da var</th><th class="num">Farklı</th><th class="num">Yok</th><th>Yükleyen</th></tr></thead><tbody>' +
          items.map((s) => `<tr class="pl-row" data-statement="${s.id}" tabindex="0"><td>${cellText(s.filename)}</td><td>${day(s.fromDate)} – ${day(s.toDate)}</td>` +
            `<td class="num">${s.summary.total}</td><td class="num">${s.summary.needAccount}</td><td class="num">${s.summary.inMikro}</td>` +
            `<td class="num">${s.summary.different}</td><td class="num">${s.summary.notInMikro}</td>` +
            `<td>${cellText(s.createdBy)}<br><span class="hint-meta">${escapeHtml(dateTimeText(s.createdAt))}</span></td></tr>`).join('') +
          '</tbody></table></div>');
  }

  /* -------------------------------------------------------------- tek yükleme */

  async function showStatement(id, { keepScroll = false } = {}) {
    const seq = ++st.seq;
    const prevScroll = keepScroll ? body.querySelector('.table-wrap')?.scrollTop ?? 0 : 0;
    if (!keepScroll) body.innerHTML = '<p class="empty">Yükleniyor…</p>';
    if (st.openId !== id) st.ticked.clear();
    st.openId = id;
    try {
      const data = await api(`${BASE}/statements/${id}`);
      if (seq !== st.seq) return;
      st.data = data;
    } catch (err) { if (seq === st.seq) failed(err); return; }
    draw();
    const wrap = body.querySelector('.table-wrap');
    if (wrap && prevScroll > 0) wrap.scrollTop = prevScroll;
  }

  function accountCell(s) {
    if (!s.accountCode) return DASH;
    return `<span class="mono">${escapeHtml(s.accountCode)}</span> ${escapeHtml(s.accountName ?? '')}` +
      (s.accountSource ? meta(SOURCE_TEXT[s.accountSource] ?? s.accountSource) : '');
  }

  function approvalControl(s) {
    const button = (act, label, extra = '') => `<button type="button" class="icon-btn icon-btn-sm" data-act="${act}" data-slip="${s.id}"${extra}>${label}</button>`;
    if (s.approved && !isSent(s)) return button('bank-unapprove', 'Onayı geri al');
    if (s.skipped || s.mikroState === 'kesilmis' || s.mikroState === 'farkli') return '';
    if (s.kind === 'kart' || s.kind === 'nakit') return '<span class="hint-meta">elle kesilir</span>';
    return button('bank-approve', 'Onayla', s.problem ? ` disabled title="${escapeHtml(s.problem)}"` : '');
  }

  function row(s) {
    const fees = feeTexts(s);
    const locked = isUnresolved(s) || (isSent(s) && s.mikroState !== 'yok');
    return `<tr${s.skipped ? ' class="pl-cancelled"' : ''}>` +
      `<td class="ctr"><input type="checkbox" data-tick="${s.id}" aria-label="${escapeHtml(`${day(s.date)} ${lira(s.amount)} TL fişini gönderilecekler arasına al`)}"` +
      `${s.sendable && st.ticked.has(s.id) ? ' checked' : ''}${s.sendable ? '' : ' disabled'}></td>` +
      `<td>${day(s.date)}</td>` +
      `<td class="trunc-wide" title="${escapeHtml(s.description)}">${escapeHtml(s.description)}${s.note ? meta(s.note) : ''}</td>` +
      `<td>${escapeHtml(s.kindLabel)}${s.skipped ? `<br>${chip('none', '⊘', 'atlandı')}` : ''}</td><td>${accountCell(s)}</td>` +
      `<td class="num">${lira(s.amount)}</td><td class="num">${fees.length ? fees.join('<br>') : DASH}</td><td>${mikroCell(s)}</td>` +
      `<td><button type="button" class="icon-btn icon-btn-sm" data-act="bank-draft" data-slip="${s.id}">Fişi göster…</button>` +
      (editable && !locked
        ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="bank-edit" data-slip="${s.id}">${s.accountCode ? 'Düzenle…' : 'Hesap seç…'}</button> ` +
          `${approvalControl(s)} <button type="button" class="icon-btn icon-btn-sm" data-act="bank-skip" data-slip="${s.id}">${s.skipped ? 'Geri al' : 'Atla'}</button>`
        : '') + '</td></tr>';
  }

  /** Tik değişince tablo yeniden çizilmez: yalnız gönder düğmesi ve başlık kutusu güncellenir. */
  function paintTicks() {
    const count = tickedSlips().length;
    const send = body.querySelector('[data-act="bank-send"]');
    if (send) {
      send.textContent = `Tikli ${count} fişi Mikro'ya gönder…`;
      send.disabled = count === 0 || !st.data.writeEnabled || st.sending;
      send.title = !st.data.writeEnabled ? 'Mikro\'ya yazma bu kurulumda kapalı.' : (count === 0 ? 'Önce gönderilecek fişleri tikleyin.' : '');
    }
    const all = body.querySelector('[data-tick-all]');
    if (all) {
      const sendable = shownSlips().filter((s) => s.sendable);
      const on = sendable.filter((s) => st.ticked.has(s.id)).length;
      all.disabled = sendable.length === 0;
      all.checked = on > 0 && on === sendable.length;
      all.indeterminate = on > 0 && on < sendable.length;
    }
  }

  function draw() {
    const { statement: h, slips } = st.data;
    const s = h.summary;
    const shown = shownSlips();
    const tried = s.guessRight + s.guessWrong + s.guessEmpty;
    const sendable = new Set(slips.filter((x) => x.sendable).map((x) => x.id));
    for (const id of st.ticked) if (!sendable.has(id)) st.ticked.delete(id);
    const approvable = slips.some((x) => !x.skipped && x.mikroState === 'yok' && !x.approved && !isSent(x) && !isUnresolved(x));
    body.innerHTML =
      '<div class="pl-bar"><button type="button" class="icon-btn" data-act="bank-back">← Yüklemeler</button>' +
      (editable ? '<button type="button" class="icon-btn" data-act="bank-check">Mikro ile karşılaştır</button><button type="button" class="icon-btn" data-act="bank-remove">Sil…</button>' : '') +
      '</div>' + messageHtml() +
      `<p class="pl-wohead"><b>${escapeHtml(h.filename ?? 'Ekstre')}</b> · ${day(h.fromDate)} – ${day(h.toDate)} · ${h.lineCount} hareket</p>` +
      (h.gaps > 0 ? `<p class="notice notice-sim">▲ Bakiye ${h.gaps} yerde tutmuyor: ekstreden satır silinmiş ya da eksik olabilir.</p>` : '') +
      (h.warnings.length ? `<p class="notice notice-sim">▲ ${h.warnings.map(escapeHtml).join('<br>')}</p>` : '') +
      (tried > 0
        ? `<p class="hint">Mikro'da bulunan ${tried} fişte programın kendi seçtiği hesap ${s.guessRight} kez doğru, ${s.guessWrong} kez yanlış çıktı; ${s.guessEmpty} tanesinde hesabı boş bırakmıştı.</p>`
        : '') +
      '<div class="pl-bar"><div class="seg">' +
      FILTERS.map((f) => `<button type="button" data-filter="${f.key}" class="${f.key === st.filter ? 'is-on' : ''}" aria-pressed="${f.key === st.filter}">${escapeHtml(f.label)} (${slips.filter(f.test).length})</button>`).join('') +
      '</div></div>' +
      (editable || admin
        ? '<div class="pl-bar">' +
          (editable ? `<button type="button" class="icon-btn" data-act="bank-approve-all"${approvable ? '' : ' disabled'}>Hepsini onayla</button>` : '') +
          (admin ? '<button type="button" class="icon-btn btn-primary" data-act="bank-send"></button>' : '') +
          '</div>'
        : '') +
      (shown.length === 0
        ? '<p class="empty">Bu süzgeçte fiş yok.</p>'
        : '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th class="ctr"><input type="checkbox" data-tick-all aria-label="Listedeki gönderilebilir fişlerin hepsini tikle"></th>' +
          '<th>Tarih</th><th>Bankadaki açıklama</th><th>Fiş türü</th><th>Hesap</th><th class="num">Tutar (TL)</th>' +
          `<th class="num">Komisyon + BSMV</th><th>Mikro</th><th></th></tr></thead><tbody>` + shown.map(row).join('') + '</tbody></table></div>');
    paintTicks();
  }

  async function change(slipId, input) {
    const r = await put(`${BASE}/slips/${slipId}`, input);
    st.message = r.alsoFilled > 0 ? `Aynı addaki ${r.alsoFilled} fişe de aynı hesap yazıldı.` : null;
    // Tür, tarih ya da tutar değiştiyse Mikro'ya yeniden bakılır.
    if (r.slip.mikroState === 'bakilmadi') {
      try {
        const checked = await api(`${BASE}/statements/${st.openId}/check`, { method: 'POST', timeoutMs: SLOW_MS });
        if (checked.mikroError) st.message = checked.mikroError;
      } catch (err) { st.message = err.message; }
    }
    await showStatement(st.openId, { keepScroll: true });
  }

  async function setApproval(slip, approve) {
    try {
      await post(`${BASE}/slips/${slip.id}/${approve ? 'approve' : 'unapprove'}`, {}, { timeoutMs: SLOW_MS });
      if (approve) st.ticked.add(slip.id);
      st.message = null;
    } catch (err) { st.message = err.message; }
    await showStatement(st.openId, { keepScroll: true });
  }

  async function approveAll() {
    try {
      const r = await post(`${BASE}/statements/${st.openId}/approve-all`, {}, { timeoutMs: SEND_MS });
      const reasons = new Map();
      for (const f of r.failed) reasons.set(f.reason, (reasons.get(f.reason) ?? 0) + 1);
      st.message = `${r.approved} fiş onaylandı.` +
        (r.failed.length ? ` ${r.failed.length} fiş onaylanamadı: ${[...reasons].map(([reason, n]) => `${reason} (${n})`).join(' · ')}` : '');
    } catch (err) { st.message = err.message; }
    await showStatement(st.openId, { keepScroll: true });
    if (!st.data) return;
    for (const s of st.data.slips) if (s.sendable) st.ticked.add(s.id);
    for (const box of body.querySelectorAll('[data-tick]:not([disabled])')) box.checked = true;
    paintTicks();
  }

  /* -------------------------------------------------------------- pencereler */

  function openEditDialog(slip) {
    const m = openModal({ title: 'Fişi düzenle' });
    m.body.classList.add('pl-bank');
    const option = (a) => `<li><button type="button" class="icon-btn icon-btn-sm" data-code="${escapeHtml(a.code)}" data-name="${escapeHtml(a.name)}">Seç</button> <span class="mono">${escapeHtml(a.code)}</span> ${escapeHtml(a.name)}</li>`;
    const used = slip.mikroDoc?.account;
    const fromMikro = used && used !== slip.accountCode
      ? `<h4 class="sub">Mikro'daki fişte kullanılan</h4><ul class="dr-list">${option({ code: used, name: slip.mikroDoc.accountName ?? '' })}</ul>`
      : '';
    const bank = slip.bankValues;
    const inBank = (field, text) => (bank && bank[field] !== slip[field] ? `<span class="hint-meta">Bankada: ${escapeHtml(text(bank[field]))}</span>` : '');
    const absLira = (kurus) => lira(Math.abs(kurus));
    const moneyField = (role, label, field) =>
      `<label class="fld"><span>${label}</span><input type="text" inputmode="decimal" data-role="${role}" value="${absLira(slip[field])}" autocomplete="off">${inBank(field, absLira)}</label>`;
    m.body.innerHTML =
      `<p class="hint">${escapeHtml(slip.description)}</p><div class="fld-grid">` +
      '<label class="fld"><span>Fiş türü</span><select data-role="kind">' +
      st.data.kinds.map((k) => `<option value="${k.id}"${k.id === slip.kind ? ' selected' : ''}>${escapeHtml(k.label)}</option>`).join('') + '</select></label>' +
      `<label class="fld"><span>Tarih</span><input type="date" data-role="date" value="${escapeHtml(slip.date)}">${inBank('date', day)}</label>` +
      moneyField('amount', 'Tutar (TL)', 'amount') +
      `</div><div class="fld-grid" data-role="fees">${moneyField('fee', 'Komisyon (TL)', 'fee')}${moneyField('tax', 'BSMV (TL)', 'tax')}</div>` +
      `<label class="fld"><span>Not</span><input type="text" data-role="note" maxlength="300" value="${escapeHtml(slip.note ?? '')}" autocomplete="off"></label>` +
      '<p data-role="account"></p>' + fromMikro +
      (slip.candidates.length ? `<h4 class="sub">Ada uyan hesaplar</h4><ul class="dr-list">${slip.candidates.map(option).join('')}</ul>` : '') +
      '<label class="fld"><span>Hesap ara (kod ya da ad)</span><input type="search" data-role="q" autocomplete="off"></label>' +
      '<div data-role="found" class="pl-acc-found"></div><p class="notice notice-sim" data-role="error" hidden></p>' +
      '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="save">Kaydet</button>' +
      '<button type="button" class="icon-btn" data-act="clear">Hesabı boşalt</button></div>';
    const el = (role) => m.body.querySelector(`[data-role="${role}"]`);
    const showError = (text) => { el('error').textContent = text; el('error').hidden = false; };
    let account = { code: slip.accountCode, name: slip.accountName };
    const paintAccount = () => {
      el('account').innerHTML = 'Seçilen hesap: ' + (account.code ? `<b><span class="mono">${escapeHtml(account.code)}</span> ${escapeHtml(account.name ?? '')}</b>` : DASH);
    };
    // Kesintisi olan fişte tür değişse de alanlar görünür: yoksa kesinti sıfırlanamaz.
    const paintFees = () => { el('fees').hidden = el('kind').value !== 'giden' && !slip.fee && !slip.tax; };
    let seq = 0;
    async function search(q) {
      const mine = ++seq;
      try {
        const r = await api(`${BASE}/accounts?${new URLSearchParams({ q })}`, { timeoutMs: SLOW_MS });
        if (mine !== seq) return;
        el('found').innerHTML = (r.mikroError ? `<p class="notice notice-sim">${escapeHtml(r.mikroError)} Yalnız banka ve kasa hesapları listeleniyor.</p>` : '') +
          (r.items.length ? `<ul class="dr-list">${r.items.map(option).join('')}</ul>` : '<p class="empty">Eşleşen hesap yok.</p>');
      } catch (err) { if (mine === seq) showError(err.message); }
    }
    async function save(button) {
      const input = {};
      if (el('kind').value !== slip.kind) input.kind = el('kind').value;
      if (el('date').value !== slip.date) input.date = el('date').value;
      for (const field of ['amount', ...(el('fees').hidden ? [] : ['fee', 'tax'])]) {
        const text = el(field).value.trim();
        if (text !== absLira(slip[field])) input[field] = text || '0';
      }
      if (el('note').value.trim() !== (slip.note ?? '')) input.note = el('note').value.trim();
      if (account.code !== slip.accountCode) input.accountCode = account.code;
      if (Object.keys(input).length === 0) { m.close(); return; }
      button.disabled = true;
      try {
        await change(slip.id, input);
        m.close();
      } catch (err) { showError(err.message); button.disabled = false; }
    }
    const later = debounce(search, 300);
    m.body.addEventListener('input', (ev) => { if (ev.target.dataset.role === 'q') later(ev.target.value.trim()); });
    m.body.addEventListener('change', (ev) => { if (ev.target.dataset.role === 'kind') paintFees(); });
    m.body.addEventListener('click', (ev) => {
      const pick = ev.target.closest('[data-code]');
      if (pick) { account = { code: pick.dataset.code, name: pick.dataset.name }; paintAccount(); return; }
      if (ev.target.closest('[data-act="clear"]')) { account = { code: null, name: null }; paintAccount(); return; }
      const button = ev.target.closest('[data-act="save"]');
      if (button) save(button);
    });
    paintAccount();
    paintFees();
    search('');
  }

  /** Fişin Mikro'ya yazılacak olan hali: yalnız gösterim. */
  async function openDraftDialog(slip) {
    const m = openModal({ title: 'Fiş taslağı', wide: true });
    m.body.innerHTML = '<p class="empty">Hazırlanıyor…</p>';
    let d;
    try { d = await api(`${BASE}/slips/${slip.id}/draft`, { timeoutMs: SLOW_MS }); } catch (err) {
      m.body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p>`;
      return;
    }
    const seri = d.body?.evraklar[0].satirlar[0].cha_evrakno_seri;
    const side = (l, key) => (l.side === key ? lira(l.amount) : '');
    m.body.innerHTML =
      `<p class="pl-wohead"><b>${escapeHtml(d.screen ?? slip.kindLabel)}</b> · ${day(slip.date)}` +
      (d.body ? ` · ${seri ? `seri ${escapeHtml(seri)}` : 'serisiz'}, numarayı Mikro verir` : '') + '</p>' +
      `<p>${d.ready ? chip('ok', '✓', 'hazır') : chip('bad', '▲', 'kesilemez')}</p>` +
      (d.problems.length ? `<p class="notice notice-sim">${d.problems.map(escapeHtml).join('<br>')}</p>` : '') +
      (d.lines.length
        ? '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Hesap</th><th>Açıklama</th><th class="num">Borç</th><th class="num">Alacak</th></tr></thead><tbody>' +
          d.lines.map((l) => `<tr><td><span class="mono">${escapeHtml(l.accountCode)}</span> ${escapeHtml(l.accountName ?? '')}</td><td>${escapeHtml(l.text)}</td>` +
            `<td class="num">${side(l, 'borc')}</td><td class="num">${side(l, 'alacak')}</td></tr>`).join('') + '</tbody></table></div>'
        : '') +
      (d.body ? `<details><summary>Teknik ayrıntı</summary><p class="hint">${escapeHtml(d.endpoint)}</p><pre class="code-view">${escapeHtml(JSON.stringify(d.body, null, 2))}</pre></details>` : '') +
      '<p class="hint-meta">Yalnız gösterim: bu pencere Mikro\'ya hiçbir şey göndermez.</p>';
  }

  /** Tikli fişleri TEK TEK gönderir; sonucu belirsiz kalan ya da genel bir hata sırayı durdurur. */
  function openSendDialog() {
    const slips = tickedSlips();
    if (slips.length === 0) return;
    const statementId = st.openId;
    const m = openModal({ title: 'Mikro\'ya gönder', wide: true });
    m.body.classList.add('pl-bank');
    const total = slips.reduce((n, s) => n + Math.abs(s.amount), 0);
    m.body.innerHTML =
      '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Tarih</th><th>Hesap</th><th>Fiş türü</th><th class="num">Tutar (TL)</th><th class="num">Komisyon + BSMV</th><th>Durum</th></tr></thead><tbody>' +
      slips.map((s) => `<tr><td>${day(s.date)}</td><td>${accountCell(s)}</td><td>${escapeHtml(s.kindLabel)}</td><td class="num">${lira(s.amount)}</td>` +
        `<td class="num">${feeTexts(s).join('<br>') || DASH}</td><td data-result="${s.id}">${chip('none', '○', 'bekliyor')}</td></tr>`).join('') +
      `</tbody></table></div><p><b>${slips.length} fiş · ${lira(total)} TL</b> (komisyon hariç)</p>` +
      '<p class="notice notice-sim">▲ Bu fişler gerçek Mikro\'ya yazılacak; yanlış yazılan fiş yalnız Mikro\'dan elle silinir.</p>' +
      '<p role="status" data-role="summary"></p>' +
      '<div class="dt-actions"><button type="button" class="icon-btn btn-primary" data-act="go">Gönder</button>' +
      '<button type="button" class="icon-btn" data-act="close">Vazgeç</button>' +
      '<button type="button" class="icon-btn" data-act="stop" hidden>Durdur</button></div>';
    const button = (act) => m.body.querySelector(`[data-act="${act}"]`);
    const show = (id, html) => { m.body.querySelector(`[data-result="${id}"]`).innerHTML = html; };
    let stop = false;

    async function run() {
      st.sending = true;
      paintTicks();
      button('go').disabled = true;
      button('close').hidden = true;
      button('stop').hidden = false;
      let sent = 0;
      let failedCount = 0;
      let halted = null;
      for (const s of slips) {
        // Pencere kapatılırsa süren fişten sonra durulur.
        if (stop || !m.dlg.isConnected) break;
        show(s.id, chip('info', '…', 'gönderiliyor'));
        try {
          const r = await post(`${BASE}/slips/${s.id}/send`, {}, { timeoutMs: SEND_MS });
          if (r.state === 'gonderildi') {
            sent += 1;
            st.ticked.delete(s.id);
            show(s.id, chip('ok', '✓', 'gönderildi') + (r.slip.sentDoc ? meta(`evrak ${docNo(r.slip.sentDoc)}`) : '') + (r.error ? meta(r.error) : ''));
          } else if (r.state === 'belirsiz') {
            show(s.id, chip('warn', '?', 'sonuç belirsiz') + meta(r.error ?? ''));
            halted = 'Bir fişin sonucu belirsiz; kalanlar gönderilmedi.';
          } else {
            failedCount += 1;
            show(s.id, chip('bad', '✕', 'gönderilemedi') + meta(r.error ?? ''));
          }
        } catch (err) {
          failedCount += 1;
          show(s.id, chip('bad', '✕', 'gönderilemedi') + meta(err.message));
          if (!(err.status === 409 && SKIPPABLE.includes(err.code))) halted = `Gönderim durdu: ${err.message}`;
        }
        if (halted) break;
      }
      const summary = [`${sent} fiş gönderildi.`, failedCount ? `${failedCount} fiş gönderilemedi.` : null, halted, stop ? 'Durduruldu.' : null].filter(Boolean).join(' ');
      st.sending = false;
      if (m.dlg.isConnected) {
        m.body.querySelector('[data-role="summary"]').textContent = summary;
        button('go').hidden = true;
        button('stop').hidden = true;
        button('close').hidden = false;
        button('close').textContent = 'Tamam';
      }
      if (st.openId === statementId && body.isConnected) {
        st.message = summary;
        await showStatement(statementId, { keepScroll: true });
      }
    }

    m.body.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-act="go"]')) run();
      else if (ev.target.closest('[data-act="stop"]')) { stop = true; ev.target.closest('button').disabled = true; }
    });
  }

  function openUploadDialog() {
    const m = openModal({ title: 'Ekstre yükle' });
    m.body.innerHTML =
      '<p class="hint">Akbank internet şubesinden indirilen TL hesap ekstresi (.xlsx). Daha önce yüklenmiş hareketler yeniden eklenmez. Mikro\'ya hiçbir şey yazılmaz.</p>' +
      '<input type="file" accept=".xlsx" data-role="file"><p class="hint-meta" data-role="state"></p>';
    const state = m.body.querySelector('[data-role="state"]');
    m.body.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      ev.target.disabled = true;
      state.textContent = 'Yükleniyor ve Mikro ile karşılaştırılıyor…';
      try {
        const r = await api(`${BASE}/statements?${new URLSearchParams({ filename: file.name })}`, {
          method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer(), timeoutMs: SLOW_MS,
        });
        st.message = [`${r.added} fiş eklendi.`, r.already ? `${r.already} fiş daha önce yüklenmişti.` : null, r.mikroError].filter(Boolean).join(' ');
        st.filter = 'tumu';
        m.close();
        await showStatement(r.id);
      } catch (err) {
        state.textContent = err.message;
        ev.target.disabled = false;
        ev.target.value = '';
      }
    });
  }

  /* -------------------------------------------------------------- olaylar */

  host.onchange = (ev) => {
    const box = ev.target.closest('[data-tick]');
    if (box) {
      if (box.checked) st.ticked.add(Number(box.dataset.tick));
      else st.ticked.delete(Number(box.dataset.tick));
    } else if (ev.target.closest('[data-tick-all]')) {
      for (const s of shownSlips().filter((x) => x.sendable)) {
        if (ev.target.checked) st.ticked.add(s.id);
        else st.ticked.delete(s.id);
      }
      for (const b of body.querySelectorAll('[data-tick]:not([disabled])')) b.checked = ev.target.checked;
    } else return;
    paintTicks();
  };
  host.onclick = async (ev) => {
    const at = (sel) => ev.target.closest(sel);
    if (at('[data-act="bank-upload"]')) { openUploadDialog(); return; }
    if (at('[data-act="bank-back"]')) { st.message = null; showList(); return; }
    const filter = at('[data-filter]');
    if (filter) { st.filter = filter.dataset.filter; draw(); return; }
    const slipButton = at('[data-slip]');
    if (slipButton) {
      const slip = st.data.slips.find((s) => s.id === Number(slipButton.dataset.slip));
      const { act } = slipButton.dataset;
      if (act === 'bank-draft') openDraftDialog(slip);
      else if (act === 'bank-edit') openEditDialog(slip);
      else {
        slipButton.disabled = true;
        if (act === 'bank-approve' || act === 'bank-unapprove') await setApproval(slip, act === 'bank-approve');
        else change(slip.id, { skipped: !slip.skipped }).catch((err) => { st.message = err.message; draw(); });
      }
      return;
    }
    const approve = at('[data-act="bank-approve-all"]');
    if (approve) { approve.disabled = true; await approveAll(); return; }
    if (at('[data-act="bank-send"]')) { openSendDialog(); return; }
    const check = at('[data-act="bank-check"]');
    if (check) {
      check.disabled = true;
      try {
        const r = await api(`${BASE}/statements/${st.openId}/check`, { method: 'POST', timeoutMs: SLOW_MS });
        st.message = r.mikroError ?? 'Mikro ile karşılaştırıldı.';
      } catch (err) { st.message = err.message; }
      await showStatement(st.openId, { keepScroll: true });
      return;
    }
    if (at('[data-act="bank-remove"]')) {
      if (!window.confirm('Bu yükleme ve fişleri uygulamadan silinsin mi? Mikro\'ya dokunulmaz.')) return;
      try { await del(`${BASE}/statements/${st.openId}`); st.message = null; showList(); } catch (err) { st.message = err.message; draw(); }
      return;
    }
    const statement = at('[data-statement]');
    if (statement) { st.message = null; st.filter = 'tumu'; showStatement(Number(statement.dataset.statement)); }
  };
  host.onkeydown = (ev) => {
    const statement = ev.key === 'Enter' && ev.target.closest('[data-statement]');
    if (statement) statement.click();
  };
  await showList();
}
