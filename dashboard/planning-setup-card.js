/**
 * AYAR KARTI: bir programın takım-uç-pens eşlemesi, ekranda ve A4 dikey baskıda. Tezgah başı "Ayar bilgisi"
 * (`openShopSetup`, dar uç: tezgahbasi yetkisi) ve eşleme ekranı (`showSetupCard`) aynı kartı kullanır.
 * Yalnız okur. Eşlenmemiş yuvalar boş basılır (usta elle yazabilsin).
 */
import { escapeHtml } from './format.js';
import { api } from './lib-common.js';
import { openModal, printModal } from './planning-common.js';

const e = (v) => (v == null ? '' : escapeHtml(String(v)));

function cardHtml(d, v, machineId) {
  const two = d.twoPens;
  const pens = d.pens.slice(0, two ? 2 : 1)
    .map((s) => `${two ? `<b>${s.slot}. yuva:</b> ` : ''}${s.items.map((i) => escapeHtml(i.label)).join(' <i>ya da</i> ')}`)
    .join('<br>');
  const tables = v.channels.map((c) =>
    '<table class="pl-lf-t sc-t"><colgroup><col style="width:11%"><col style="width:16%"><col style="width:26%"><col style="width:26%"><col style="width:21%"></colgroup><thead>' +
    (v.channels.length > 1 || c.channel ? `<tr><th colspan="5">${c.channel ? `$${e(c.channel)} kanalı` : 'Kanal belirtilmemiş'}</th></tr>` : '') +
    '<tr><th>T</th><th>Programda</th><th>Takım</th><th>Uç</th><th>Not</th></tr></thead><tbody>' +
    c.tools.map((t) =>
      `<tr><td class="sc-code">${e(t.code)}</td><td>${t.comments.map((x) => escapeHtml(x)).join('<br>')}</td>` +
      `<td>${e(t.setup?.holder?.label)}</td><td>${e(t.setup?.insert?.label)}</td><td>${e(t.setup?.note)}` +
      `${t.setup?.inheritedFrom ? `<div><i>▲ “${e(t.setup.inheritedFrom)}” eşlemesinden alındı, kontrol edin</i></div>` : ''}</td></tr>`).join('') +
    '</tbody></table>').join('');
  return '<div class="pl-form pl-lf">' +
    '<div class="pl-f-head"><div class="pl-f-title pl-lf-title">AYAR KARTI</div>' +
    `<div class="pl-f-no">${machineId ? `<b>${e(machineId)}</b> · ` : ''}${escapeHtml(new Date().toLocaleDateString('tr-TR'))}</div></div>` +
    '<table class="pl-lf-t"><tbody>' +
    `<tr><th>Program</th><td><b>${e(d.program)}</b></td><th>Ürün</th><td>${[d.stockCode, d.productName].filter(Boolean).map((x) => escapeHtml(x)).join(' · ')}</td></tr>` +
    `<tr><th>Pens</th><td colspan="3">${pens}</td></tr></tbody></table>` +
    (tables || '<p>Bu programda T kodu yok.</p>') +
    `<p class="pl-f-foot">Sistemden basıldı · ${escapeHtml(new Date().toLocaleString('tr-TR', { hour12: false }))}</p></div>`;
}

/** Açık pencereye kartı çizer; farklı T kodlu kopyalar varsa sekmeyle seçilir. */
function renderCard(m, d, machineId) {
  let key = d.preferred ?? d.variants[0].key;
  const draw = () => {
    const v = d.variants.find((x) => x.key === key) ?? d.variants[0];
    const many = d.variants.length > 1;
    m.body.innerHTML =
      '<div class="dt-actions pl-form-actions">' +
      (many ? `<div class="seg">${d.variants.map((x) => `<button type="button" data-variant="${e(x.key)}" class="${x.key === v.key ? 'is-on' : ''}">${e(x.label)}</button>`).join('')}</div>` : '') +
      '<button type="button" class="icon-btn btn-primary" data-act="print">Yazdır</button></div>' +
      (many && machineId && d.machineCopy === false ? `<p class="hint pl-form-actions">Bu program ${e(machineId)} kütüphanesinde yok; başka kopyanın eşlemesi gösteriliyor, sekmeden seçin.</p>` : '') +
      `<div class="sc-scroll">${cardHtml(d, v, machineId)}</div>`;
  };
  m.dlg.classList.add('pl-form-dlg');
  m.body.onclick = (ev) => {
    const tab = ev.target.closest('[data-variant]');
    if (tab) { key = tab.dataset.variant; draw(); }
    else if (ev.target.closest('[data-act="print"]')) printModal();
  };
  draw();
}

/** Elde olan program verisiyle kartı açar (eşleme ekranı; `detail.preferred` = gösterilecek varyant). */
export function showSetupCard(detail) {
  renderCard(openModal({ title: `Ayar kartı · ${detail.program}`, wide: true }), detail, null);
}

/** Tezgah başından: çalışan programın (`program`) ya da iş emri ürününün (`stockCode`) ayar bilgisi. */
export async function openShopSetup({ machineId, program = '', stockCode = '' }) {
  const m = openModal({ title: `Ayar bilgisi · ${machineId}`, wide: true });
  async function load(params) {
    m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
    try {
      const d = await api(`/api/planning/shop/setup?${new URLSearchParams({ machine: machineId, ...params })}`);
      if (!d.choices) { renderCard(m, d, machineId); return; }
      if (d.choices.length === 0) {
        m.body.innerHTML = `<p class="empty">${escapeHtml(d.stockCode)} için program kütüphanesinde program yok.</p>`;
        return;
      }
      m.body.innerHTML = '<p class="hint">Bu ürünün birden çok programı var; tezgaha takılanı seçin.</p><div class="pick-list">' +
        d.choices.map((c) => `<button type="button" class="pick-row" data-program="${escapeHtml(c.program)}"><span class="pick-label mono">${escapeHtml(c.program)}</span>` +
          `<span class="pick-cat">${escapeHtml(c.libraries.join(', '))}</span><span>${c.tools + c.pens > 0 ? `${c.tools} yuva · ${c.pens} pens` : 'eşleme yok'}</span></button>`).join('') + '</div>';
      m.body.onclick = (ev) => {
        const row = ev.target.closest('[data-program]');
        if (row) load({ program: row.dataset.program });
      };
    } catch (err) {
      m.body.innerHTML = `<p class="notice notice-sim">${escapeHtml(err.message)}</p>`;
    }
  }
  await load(program ? { program } : { stockCode });
}
