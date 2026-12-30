/**
 * Planlama > Banka fişleri: Akbank ekstresinden hazırlanan muhasebe fişleri ve Mikro'da kesilmiş olanlarla
 * karşılaştırma. Bu ekran Mikro'ya hiçbir şey YAZMAZ. Sunucu: backend/planning/bank-slips.js.
 */
import { escapeHtml } from './format.js';
import { api } from './lib-common.js';
import { put, del, chip, cellText, DASH, debounce, openModal, canWrite, dateTimeText } from './planning-common.js';

const BASE = '/api/planning/bank';
/** Mikro okuması (kartlar + hareketler) varsayılan bekleme süresini aşabilir. */
const SLOW_MS = 90_000;

const money = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lira = (kurus) => money.format(kurus / 100);
const day = (key) => (key ? key.split('-').reverse().join('.') : '');

const SOURCE_TEXT = Object.freeze({ kural: 'kural', hafiza: 'hatırlandı', ad: 'addan bulundu', mikro: 'Mikro\'daki fişten', elle: 'elle' });

const FILTERS = Object.freeze([
  { key: 'tumu', label: 'Tümü', test: () => true },
  { key: 'hesap', label: 'Hesap seçilecek', test: (s) => !s.skipped && !s.accountCode },
  { key: 'yok', label: 'Mikro\'da yok', test: (s) => !s.skipped && s.mikroState === 'yok' },
  { key: 'farkli', label: 'Hesap farklı', test: (s) => !s.skipped && s.mikroState === 'farkli' },
  { key: 'atlanan', label: 'Atlananlar', test: (s) => s.skipped },
]);

const docNo = (d) => (d.seri ? `${d.seri}-${d.sira}` : String(d.sira));

function mikroCell(s) {
  const d = s.mikroDoc;
  if (s.mikroState === 'kesilmis' && d) return `${chip('ok', '✓', 'kesilmiş')}<br><span class="hint-meta">evrak ${escapeHtml(docNo(d))}</span>`;
  if (s.mikroState === 'farkli' && d) {
    return `${chip('bad', '≠', 'hesap farklı')}<br><span class="hint-meta">Mikro: ${escapeHtml([d.account, d.accountName].filter(Boolean).join(' '))} · evrak ${escapeHtml(docNo(d))}</span>`;
  }
  if (s.mikroState === 'yok') return chip('warn', '○', 'Mikro\'da yok');
  return chip('none', '?', 'bakılmadı');
}

/** @param {HTMLElement} host */
export async function renderBankSlips(host) {
  const editable = canWrite('bankafisleri');
  const st = { seq: 0, openId: null, data: null, filter: 'tumu', message: null };
  host.innerHTML =
    '<p class="notice">Bu ekran Mikro\'ya hiçbir şey yazmaz; ekstreden fişleri hazırlar ve kesilmiş olanlarla karşılaştırır.</p>' +
    '<div data-role="body"></div>';
  const body = host.querySelector('[data-role="body"]');

  const messageHtml = () => (st.message ? `<p class="notice notice-sim" role="status">${escapeHtml(st.message)}</p>` : '');
  const failed = (err) => { body.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)}</p><button type="button" class="icon-btn" data-act="bank-back">Listeye dön</button>`; };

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
      (s.accountSource ? `<br><span class="hint-meta">${escapeHtml(SOURCE_TEXT[s.accountSource] ?? s.accountSource)}</span>` : '');
  }

  function row(s) {
    const fees = [s.fee ? `komisyon ${lira(s.fee)}` : null, s.tax ? `BSMV ${lira(s.tax)}` : null].filter(Boolean);
    return `<tr${s.skipped ? ' class="pl-cancelled"' : ''}><td>${day(s.date)}</td>` +
      `<td class="trunc-wide" title="${escapeHtml(s.description)}">${escapeHtml(s.description)}</td>` +
      `<td>${escapeHtml(s.kindLabel)}${s.skipped ? `<br>${chip('none', '⊘', 'atlandı')}` : ''}</td><td>${accountCell(s)}</td>` +
      `<td class="num">${lira(s.amount)}</td><td class="num">${fees.length ? fees.join('<br>') : DASH}</td><td>${mikroCell(s)}</td>` +
      `<td><button type="button" class="icon-btn icon-btn-sm" data-act="bank-draft" data-slip="${s.id}">Fişi göster…</button>` +
      (editable
        ? ` <button type="button" class="icon-btn icon-btn-sm" data-act="bank-account" data-slip="${s.id}">${s.accountCode ? 'Değiştir…' : 'Hesap seç…'}</button> ` +
          `<button type="button" class="icon-btn icon-btn-sm" data-act="bank-skip" data-slip="${s.id}">${s.skipped ? 'Geri al' : 'Atla'}</button>`
        : '') + '</td></tr>';
  }

  function draw() {
    const { statement: h, slips } = st.data;
    const s = h.summary;
    const shown = slips.filter(FILTERS.find((f) => f.key === st.filter).test);
    const tried = s.guessRight + s.guessWrong + s.guessEmpty;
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
      (shown.length === 0
        ? '<p class="empty">Bu süzgeçte fiş yok.</p>'
        : '<div class="table-wrap"><table class="tbl tbl-pl"><thead><tr><th>Tarih</th><th>Bankadaki açıklama</th><th>Fiş türü</th><th>Hesap</th><th class="num">Tutar (TL)</th>' +
          `<th class="num">Komisyon + BSMV</th><th>Mikro</th><th></th></tr></thead><tbody>` + shown.map(row).join('') + '</tbody></table></div>');
  }

  async function change(slipId, input) {
    const r = await put(`${BASE}/slips/${slipId}`, input);
    st.message = r.alsoFilled > 0 ? `Aynı addaki ${r.alsoFilled} fişe de aynı hesap yazıldı.` : null;
    await showStatement(st.openId, { keepScroll: true });
  }

  /* -------------------------------------------------------------- pencereler */

  function openAccountDialog(slip) {
    const m = openModal({ title: 'Hesap seç' });
    const option = (a) => `<li><button type="button" class="icon-btn icon-btn-sm" data-code="${escapeHtml(a.code)}">Seç</button> <span class="mono">${escapeHtml(a.code)}</span> ${escapeHtml(a.name)}</li>`;
    const used = slip.mikroDoc?.account;
    const fromMikro = used && used !== slip.accountCode
      ? `<h4 class="sub">Mikro'daki fişte kullanılan</h4><ul class="dr-list">${option({ code: used, name: slip.mikroDoc.accountName ?? '' })}</ul>`
      : '';
    m.body.innerHTML =
      `<p class="pl-wohead"><b>${day(slip.date)}</b> · ${lira(slip.amount)} TL</p><p class="hint">${escapeHtml(slip.description)}</p>` +
      '<label class="fld"><span>Fiş türü</span><select data-role="kind">' +
      st.data.kinds.map((k) => `<option value="${k.id}"${k.id === slip.kind ? ' selected' : ''}>${escapeHtml(k.label)}</option>`).join('') + '</select></label>' +
      fromMikro +
      (slip.candidates.length ? `<h4 class="sub">Ada uyan hesaplar</h4><ul class="dr-list">${slip.candidates.map(option).join('')}</ul>` : '') +
      '<label class="fld"><span>Hesap ara (kod ya da ad)</span><input type="search" data-role="q" autocomplete="off"></label>' +
      '<div data-role="found"></div><p class="notice notice-sim" data-role="error" hidden></p>' +
      '<div class="dt-actions">' +
      (slip.accountCode ? '<button type="button" class="icon-btn" data-act="clear">Hesabı boşalt</button>' : '') +
      '<button type="button" class="icon-btn" data-act="kind-only">Yalnız türü kaydet</button></div>';
    const el = (role) => m.body.querySelector(`[data-role="${role}"]`);
    const showError = (text) => { el('error').textContent = text; el('error').hidden = false; };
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
    const save = async (input) => {
      const kind = el('kind').value;
      try {
        await change(slip.id, { ...input, ...(kind === slip.kind ? {} : { kind }) });
        m.close();
      } catch (err) { showError(err.message); }
    };
    const later = debounce(search, 300);
    m.body.addEventListener('input', (ev) => { if (ev.target.dataset.role === 'q') later(ev.target.value.trim()); });
    m.body.addEventListener('click', (ev) => {
      const pick = ev.target.closest('[data-code]');
      if (pick) save({ accountCode: pick.dataset.code });
      else if (ev.target.closest('[data-act="clear"]')) save({ accountCode: null });
      else if (ev.target.closest('[data-act="kind-only"]')) save({});
    });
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

  host.onclick = async (ev) => {
    const at = (sel) => ev.target.closest(sel);
    if (at('[data-act="bank-upload"]')) { openUploadDialog(); return; }
    if (at('[data-act="bank-back"]')) { st.message = null; showList(); return; }
    const filter = at('[data-filter]');
    if (filter) { st.filter = filter.dataset.filter; draw(); return; }
    const slipButton = at('[data-slip]');
    if (slipButton) {
      const slip = st.data.slips.find((s) => s.id === Number(slipButton.dataset.slip));
      if (slipButton.dataset.act === 'bank-draft') openDraftDialog(slip);
      else if (slipButton.dataset.act === 'bank-account') openAccountDialog(slip);
      else change(slip.id, { skipped: !slip.skipped }).catch((err) => { st.message = err.message; draw(); });
      return;
    }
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
