/**
 * Planlama > Üretim > Takım-uç-pens eşleme: şirket hafızası. Liste (müşteri klasörleri → program) → program sayfası:
 * kanal başına her T kodu için takım, uç, not; program düzeyinde pens; program metni; değişiklik geçmişi.
 * Programlar kütüphaneden, takım/uç/pens "Takım ve Pens Takip" listesinden. Sunucu: backend/planning/tool-setup.js.
 */
import { escapeHtml } from './format.js';
import { api, post } from './lib-common.js';
import {
  put, del, cellText, chip, dateTimeText, debounce, canWrite, groupByCustomer, openItemPicker, rememberedPerson, rememberPerson,
} from './planning-common.js';
import { showSetupCard } from './planning-setup-card.js';

const BASE = '/api/planning/tool-setups';
/** Liste durumu ekran degisince de korunsun (programa girip donunce ayni yerde kalsin). */
const openGroups = new Set();
let query = '';

/** @param {HTMLElement} host */
export async function renderToolSetup(host) {
  const editable = canWrite('takimesleme');
  const st = { programs: [], groups: [], detail: null, variant: null, showSecondSlot: false, error: null };
  host.onclick = null;
  host.onchange = null;
  host.oninput = null;

  /* ------------------------------------------------------------------------------ liste */

  function drawList() {
    st.detail = null;
    host.innerHTML =
      `<div class="pl-bar"><input type="search" class="pl-search" data-role="q" placeholder="Program, ürün kodu ya da ürün adı ara…" aria-label="Program ara" value="${escapeHtml(query)}"></div>` +
      '<p class="hint" data-role="count"></p><div data-role="list"></div>';
    drawGroups();
  }

  function drawGroups() {
    const list = host.querySelector('[data-role="list"]');
    if (!list) return; // gecikmeli arama, program sayfasi acildiktan sonra gelebilir
    const q = query.toLocaleLowerCase('tr-TR');
    const shown = q ? st.programs.filter((p) => `${p.program} ${p.stockCode ?? ''} ${p.productName ?? ''}`.toLocaleLowerCase('tr-TR').includes(q)) : st.programs;
    const done = shown.filter((p) => p.tools > 0 || p.pens > 0).length;
    host.querySelector('[data-role="count"]').textContent = st.programs.length === 0
      ? 'Program kütüphanesi boş. Önce tezgahlardaki programları kütüphaneye alın (tezgah sayfası → Programlar → "Tüm programları kütüphaneye al…").'
      : `${shown.length} program, ${done} tanesinde eşleme var.`;
    const groups = groupByCustomer(shown, st.groups, (p) => p.stockCode);
    list.innerHTML = groups.map((g) => {
      const mapped = g.list.filter((p) => p.tools > 0 || p.pens > 0).length;
      return `<details class="grp" data-group="${g.key}"${q || openGroups.has(g.key) ? ' open' : ''}>` +
        `<summary><b>${escapeHtml(g.label)}</b><span class="hint-meta">${g.list.length} program · ${mapped} eşlendi</span></summary>` +
        '<div class="grp-body"><table class="tbl tbl-pl"><thead><tr><th>Ürün kodu</th><th>Program</th><th>Ürün adı</th><th>Kütüphane</th><th>Eşleme</th></tr></thead><tbody>' +
        g.list.map((p) =>
          `<tr class="pl-row" data-program="${escapeHtml(p.program)}" tabindex="0"><td class="mono">${cellText(p.stockCode)}</td><td class="mono">${escapeHtml(p.program)}</td>` +
          `<td>${cellText(p.productName)}</td><td>${escapeHtml(p.libraries.join(', '))}</td>` +
          `<td>${p.tools > 0 || p.pens > 0 ? chip('ok', '✓', [p.tools ? `${p.tools} yuva` : null, p.pens ? `${p.pens} pens` : null].filter(Boolean).join(' · ')) : cellText(null)}</td></tr>`).join('') +
        '</tbody></table></div></details>';
    }).join('');
  }

  async function loadList() {
    host.innerHTML = '<p class="empty">Yükleniyor…</p>';
    try {
      const r = await api(BASE);
      st.programs = r.programs;
      st.groups = r.customerGroups;
      drawList();
    } catch (err) {
      host.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)} <button type="button" class="icon-btn icon-btn-sm" data-act="retry">Yeniden dene</button></p>`;
    }
  }

  /* ------------------------------------------------------------------------------ program sayfasi */

  const current = () => st.detail.variants.find((v) => v.key === st.variant) ?? st.detail.variants[0];
  const personValue = () => host.querySelector('[data-role="person"]')?.value.trim() ?? rememberedPerson();

  /** Takim/uc hucresi: secili deger + kaldir, ya da "Seç…". */
  function partCell(kind, tool, channel) {
    const part = tool.setup?.[kind] ?? null;
    const attrs = `data-kind="${kind}" data-channel="${escapeHtml(channel)}" data-code="${tool.code}"`;
    const label = part ? `<span class="ts-part">${escapeHtml(part.label)}${part.missing ? ` ${chip('warn', '▲', 'listeden silinmiş')}` : ''}</span>` : '';
    if (!editable) return label || cellText(null);
    const needsHolder = kind === 'insert' && !tool.setup?.holder;
    return `<div class="ts-pick">${label}<button type="button" class="icon-btn icon-btn-sm" data-act="pick" ${attrs}${needsHolder ? ' disabled title="Önce takımı seçin"' : ''}>${part ? 'Değiştir' : 'Seç…'}</button>` +
      (part ? `<button type="button" class="chip-x" data-act="clear" ${attrs} aria-label="Kaldır" title="Kaldır">×</button>` : '') + '</div>';
  }

  /** Ayrılan kopyanın başka varyanttan devraldığı satır: kontrol uyarısı ve "Doğru". */
  function inheritedMark(t, channel) {
    const from = t.setup?.inheritedFrom;
    if (!from) return '';
    return `<div class="ts-pick">${chip('warn', '▲', `“${from}” eşlemesinden alındı, kontrol edin`)}` +
      (editable ? `<button type="button" class="icon-btn icon-btn-sm" data-act="confirm" data-channel="${escapeHtml(channel)}" data-code="${t.code}">Doğru</button>` : '') + '</div>';
  }

  function toolsHtml(v) {
    if (v.channels.length === 0) return '<p class="empty">Bu programda T kodu yok.</p>';
    return v.channels.map((c) =>
      (v.channels.length > 1 || c.channel ? `<h4 class="sub">${c.channel ? `$${escapeHtml(c.channel)} kanalı` : 'Kanal belirtilmemiş'}</h4>` : '') +
      '<div class="table-wrap ts-wrap"><table class="tbl tbl-pl ts-tools"><thead><tr><th>T</th><th>Satır · programdaki yorum</th><th>Takım</th><th>Uç</th><th>Not</th></tr></thead><tbody>' +
      c.tools.map((t) =>
        `<tr><td class="ts-code">${t.code}</td>` +
        `<td><span class="hint-meta">${t.lines.join(', ')}</span>${t.comments.length ? `<div>${t.comments.map((x) => escapeHtml(x)).join('<br>')}</div>` : ''}${inheritedMark(t, c.channel)}</td>` +
        `<td>${partCell('holder', t, c.channel)}</td><td>${partCell('insert', t, c.channel)}</td>` +
        `<td>${editable
          ? `<input class="ts-note" data-role="note" data-channel="${escapeHtml(c.channel)}" data-code="${t.code}" maxlength="300" value="${escapeHtml(t.setup?.note ?? '')}" placeholder="ör. 15 mm açıkta bağla" aria-label="${t.code} notu">`
          : cellText(t.setup?.note)}</td></tr>`).join('') +
      '</tbody></table></div>').join('') +
      (v.orphans.length
        ? '<h4 class="sub">Programdan kaldırılmış yuvaların eski eşlemeleri</h4><ul class="pl-list">' + v.orphans.map((o) =>
          `<li><b class="mono">${o.channel ? `$${escapeHtml(o.channel)} ` : ''}${escapeHtml(o.code)}</b>: ${escapeHtml([o.setup.holder?.label, o.setup.insert?.label, o.setup.note].filter(Boolean).join(' · '))}</li>`).join('') + '</ul>'
        : '');
  }

  function pensHtml() {
    const d = st.detail;
    const two = d.twoPens || st.showSecondSlot;
    const slot = (s) =>
      `<div class="ts-slot"><span class="ts-slot-l">${two ? `${s.slot}. yuva` : 'Pens'}</span>` +
      (s.items.length
        ? s.items.map((it) => `<span class="chip chip-info">${escapeHtml(it.label)}${it.missing ? ' (listeden silinmiş)' : ''}` +
          (editable ? ` <button type="button" class="chip-x" data-act="pens-remove" data-slot="${s.slot}" data-item="${it.id}" aria-label="Kaldır">×</button>` : '') + '</span>').join('')
        : cellText(null)) +
      (editable ? `<button type="button" class="icon-btn icon-btn-sm" data-act="pens-add" data-slot="${s.slot}">Pens ekle…</button>` : '') + '</div>';
    return '<div class="dr-box"><h4 class="sub">Pens</h4>' +
      `<p class="hint">Birden çok alternatif eklenebilir; biri takılır.${two ? ' Kayar otomatta iki yuva aynı anda kullanılır.' : ''}</p>` +
      d.pens.slice(0, two ? 2 : 1).map(slot).join('') +
      (!two && editable ? '<button type="button" class="icon-btn icon-btn-sm" data-act="second-slot">İkinci pens yuvası ekle</button>' : '') + '</div>';
  }

  function historyHtml() {
    const h = st.detail.history;
    return `<details class="grp" data-role="history" data-section="history"><summary>Değişiklik geçmişi<span class="hint-meta">${h.length}</span></summary><div class="grp-body">` +
      (h.length === 0 ? '<p class="empty">Henüz değişiklik yok.</p>'
        : '<table class="tbl"><thead><tr><th>Ne zaman</th><th>Kim</th><th>Nerede</th><th>Eski</th><th>Yeni</th></tr></thead><tbody>' +
          h.map((x) => `<tr><td>${dateTimeText(x.at)}</td><td>${cellText([x.person, x.by].filter(Boolean).join(' · ') || null)}</td><td class="mono">${escapeHtml(x.what)}</td><td>${cellText(x.before)}</td><td>${cellText(x.after)}</td></tr>`).join('') +
          '</tbody></table>') +
      '</div></details>';
  }

  function textHtml(v) {
    const lines = new Set(v.channels.flatMap((c) => c.tools.flatMap((t) => t.lines)));
    return '<details class="grp" data-section="text"><summary>Program metni<span class="hint-meta">T satırları vurgulu</span></summary><div class="grp-body"><pre class="ts-text">' +
      v.text.replace(/(\r\n?|\n)$/, '').split(/\r\n?|\n/).map((l, i) => `<span class="ts-line${lines.has(i + 1) ? ' is-t' : ''}"><span class="ts-no">${i + 1}</span>${escapeHtml(l)}</span>`).join('') +
      '</pre></div></details>';
  }

  const errorHtml = () => (st.error ? `<p class="notice notice-sim" data-role="error">${escapeHtml(st.error)}</p>` : '');

  function drawDetail() {
    const d = st.detail;
    const v = current();
    st.variant = v.key;
    const open = new Set([...host.querySelectorAll('details[data-section][open]')].map((x) => x.dataset.section));
    const person = personValue();
    const others = d.variants.filter((x) => x.key !== v.key);
    host.innerHTML =
      '<div class="pl-bar"><button type="button" class="icon-btn" data-act="back">← Programlar</button>' +
      `<b class="mono">${escapeHtml(d.program)}</b>${d.stockCode ? `<span class="mono">${escapeHtml(d.stockCode)}</span>` : ''}<span>${escapeHtml(d.productName ?? '')}</span>` +
      (editable ? `<label class="fld-inline">Adınız <input data-role="person" maxlength="60" autocomplete="off" value="${escapeHtml(person)}" placeholder="isteğe bağlı"></label>` : '') +
      '<button type="button" class="icon-btn" data-act="card">Ayar kartı…</button></div>' +
      errorHtml() +
      pensHtml() +
      (d.variants.length > 1
        ? '<p class="hint">Bu programın kopyaları tezgahlarda farklı T kodları kullanıyor; her grubun eşlemesi ayrı tutulur.</p>' +
          `<div class="pl-bar"><div class="seg">${d.variants.map((x) => `<button type="button" data-act="variant" data-key="${escapeHtml(x.key)}" class="${x.key === v.key ? 'is-on' : ''}">${escapeHtml(x.label)}</button>`).join('')}</div>` +
          (editable ? others.map((x) => `<button type="button" class="icon-btn icon-btn-sm" data-act="copy" data-from="${escapeHtml(x.key)}">“${escapeHtml(x.label)}” eşlemesini buraya kopyala</button>`).join('') : '') + '</div>'
        : `<p class="hint">Kütüphane: ${escapeHtml(v.label)}</p>`) +
      toolsHtml(v) + textHtml(v) + historyHtml();
    for (const x of host.querySelectorAll('details[data-section]')) x.open = open.has(x.dataset.section);
  }

  async function openProgram(name) {
    host.innerHTML = '<p class="empty">Yükleniyor…</p>';
    try {
      st.detail = await api(`${BASE}/program?${new URLSearchParams({ name })}`);
      st.variant = null;
      st.showSecondSlot = false;
      st.error = null;
      host.innerHTML = '';
      drawDetail();
      window.scrollTo(0, 0);
    } catch (err) {
      host.innerHTML = `<p class="notice notice-sim">Alınamadı: ${escapeHtml(err.message)} <button type="button" class="icon-btn icon-btn-sm" data-act="back">Geri</button></p>`;
    }
  }

  /** Yazma istegi; basarida sayfa guncel veriyle yeniden cizilir (`redraw: false` -> yalniz gecmis: not yazarken odak kaybolmasin). */
  async function save(request, { redraw = true } = {}) {
    rememberPerson(personValue());
    try {
      const r = await request();
      st.detail = r.detail ?? r;
      st.error = r.detail && r.skipped > 0 ? `${r.copied} eşleme kopyalandı; ${r.skipped} yuva zaten dolu olduğu için değiştirilmedi.` : null;
      if (redraw) drawDetail();
      else {
        showError();
        const old = host.querySelector('[data-role="history"]');
        const wasOpen = old.open;
        old.outerHTML = historyHtml();
        host.querySelector('[data-role="history"]').open = wasOpen;
      }
    } catch (err) {
      st.error = err.message;
      if (redraw) drawDetail();
      else showError(); // not kaydi basarisiz: sayfa yeniden cizilmez, yazilan not kaybolmaz
    }
  }

  /** Sayfayi yeniden cizmeden hata satirini gunceller. */
  function showError() {
    host.querySelector('[data-role="error"]')?.remove();
    host.querySelector('.pl-bar')?.insertAdjacentHTML('afterend', errorHtml());
  }

  const saveTool = (channel, code, patch, opts) => {
    const body = { name: st.detail.program, variant: st.variant, channel, code, person: personValue(), ...patch };
    return save(() => put(`${BASE}/program/tool`, body), opts);
  };

  const holderOf = (channel, code) => current().channels.find((c) => c.channel === channel)?.tools.find((t) => t.code === code)?.setup?.holder?.id ?? null;

  function pick(kind, channel, code) {
    const holderId = kind === 'insert' ? holderOf(channel, code) : null;
    openItemPicker({
      title: `${code} için ${kind === 'holder' ? 'takım' : 'uç'} seç`,
      hint: kind === 'insert' ? 'Seçili takıma bağlı uçlar en üstte. Seçtiğiniz çift hatırlanır.' : '',
      search: (q) => api(`${BASE}/items?${new URLSearchParams({ kind, q, ...(holderId ? { holderId } : {}) })}`),
      onPick: (it) => saveTool(channel, code, { [kind === 'holder' ? 'holderId' : 'insertId']: it.id }),
    });
  }

  /* ------------------------------------------------------------------------------ olaylar */

  const search = debounce((value) => { query = value.trim(); drawGroups(); }, 200);
  host.oninput = (ev) => { if (ev.target.dataset?.role === 'q') search(ev.target.value); };
  host.onchange = (ev) => {
    const el = ev.target;
    if (el.dataset?.role === 'note') {
      saveTool(el.dataset.channel, el.dataset.code, { note: el.value }, { redraw: false }).then(() => {
        // Sayfa yeniden cizilmez; devralinan satirin "kontrol edin" isareti yine de kalkmali.
        const tool = current().channels.find((c) => c.channel === el.dataset.channel)?.tools.find((t) => t.code === el.dataset.code);
        if (!tool?.setup?.inheritedFrom) el.closest('tr')?.querySelector('[data-act="confirm"]')?.closest('.ts-pick').remove();
      });
    } else if (el.dataset?.role === 'person') rememberPerson(el.value);
  };
  host.onclick = (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b) {
      const row = ev.target.closest('.pl-row');
      if (row) openProgram(row.dataset.program);
      return;
    }
    const act = b.dataset.act;
    if (act === 'retry' || act === 'back') loadList();
    else if (act === 'variant') { st.variant = b.dataset.key; st.error = null; drawDetail(); }
    else if (act === 'second-slot') { st.showSecondSlot = true; drawDetail(); }
    else if (act === 'card') showSetupCard({ ...st.detail, preferred: st.variant });
    else if (act === 'pick') pick(b.dataset.kind, b.dataset.channel, b.dataset.code);
    else if (act === 'confirm') saveTool(b.dataset.channel, b.dataset.code, { confirm: true });
    else if (act === 'clear') saveTool(b.dataset.channel, b.dataset.code, { [b.dataset.kind === 'holder' ? 'holderId' : 'insertId']: null });
    else if (act === 'copy') save(() => post(`${BASE}/program/copy`, { name: st.detail.program, from: b.dataset.from, to: st.variant, person: personValue() }));
    else if (act === 'pens-add') {
      const slot = Number(b.dataset.slot);
      openItemPicker({
        title: 'Pens seç',
        search: (q) => api(`${BASE}/items?${new URLSearchParams({ kind: 'pens', q })}`),
        onPick: (it) => save(() => post(`${BASE}/program/pens`, { name: st.detail.program, slot, itemId: it.id, person: personValue() })),
      });
    } else if (act === 'pens-remove') {
      const params = new URLSearchParams({ name: st.detail.program, slot: b.dataset.slot, itemId: b.dataset.item, person: personValue() });
      save(() => del(`${BASE}/program/pens?${params}`));
    }
  };
  host.onkeydown = (ev) => {
    const row = ev.key === 'Enter' && ev.target.closest?.('.pl-row');
    if (row) openProgram(row.dataset.program);
  };
  host.addEventListener('toggle', (ev) => {
    const key = ev.target.dataset?.group;
    if (!key || query) return;
    if (ev.target.open) openGroups.add(key); else openGroups.delete(key);
  }, true);

  await loadList();
}
