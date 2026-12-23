/**
 * Ayarlar ekrani - tezgah tanimlari ve surucu secimi.
 *
 * Urun tek bir markaya bagli degil: her tezgah bir SURUCUYE baglanir ve surucu
 * o markanin protokolunu konusan Edge Agent'i temsil eder. Ajani yazilmamis bir
 * surucu listede gorunur ama SECILEMEZ - musteriye tutulamayacak soz verilmesin.
 */
import { escapeHtml, num } from './format.js';
import { authDisabled, isAdmin } from './auth-view.js';
import { renderUsers } from './users-view.js';
import { renderRoles } from './roles-view.js';

const STATUS_META = {
  supported: { label: 'Destekleniyor', cls: 'ok', icon: '✓' },
  experimental: { label: 'Deneysel', cls: 'warn', icon: '~' },
  planned: { label: 'Henüz yok', cls: 'none', icon: '—' },
};

/** Duzenleme sirasindaki taslak - kaydedilene kadar sunucuya gitmez. */
let draft = null;
let config = null;
let dirty = false;
let message = null;
/**
 * Bakim > "Otomatik tik" anahtari (2026-11-24, kullanici istegi): bu ekrana TASINDI - Planlama'nin Bakim
 * sekmesinin ayri bir "Ayarlar"i yok, yonetici ayarlarinin tek yeri burasi (bkz. CLAUDE.md §6 "Bakim: otomatik
 * tik"). Backend ucu ayni (`/api/planning/maintenance/auto-tick`), yalniz kontrol Telemetri Ayarlar'da.
 * null = henuz yuklenmedi/basarisiz oldu (bir sonraki renderConfig'de tekrar denenir); yukleme basarisizligi
 * `config` gibi KALICI olarak ONBELLEKLENMEZ.
 */
let autoTick = null;

export function resetConfigView() {
  draft = null;
  config = null;
  dirty = false;
  message = null;
  autoTick = null;
}

export async function renderConfig(host, onSaved) {
  if (config === null) {
    host.innerHTML = '<p class="empty">Ayarlar yükleniyor…</p>';
    try {
      config = await fetch('/api/config').then((r) => r.json());
      draft = config.machines.map((m) => ({ ...m }));
    } catch (err) {
      host.innerHTML = `<p class="notice">Ayarlar alınamadı: ${escapeHtml(err.message)}</p>`;
      return;
    }
  }
  // Bakim'daki "Otomatik tik" ayari burada: Planlama uygulamasinin kendi Ayarlar'i yok, tek yonetici ayarlari
  // sayfasi bu (bkz. yukaridaki autoTick yorumu). Basarisizlik KALICI onbelleklenmez - bir sonraki cagrida tekrar denenir.
  if (autoTick === null && isAdmin()) {
    try { autoTick = (await fetch('/api/planning/maintenance/auto-tick').then((r) => r.json())).enabled; } catch { /* tekrar denenir */ }
  }

  const selectable = config.drivers.filter((d) => d.selectable);
  const defaultDriver = config.defaults.driverId ?? selectable[0]?.id ?? '';

  host.innerHTML =
    '<header class="dt-head">' +
    '<div><span class="eyebrow">Yapılandırma</span>' +
    '<h2>Tezgahlar ve sürücüler</h2>' +
    '<p class="dt-sub">Her tezgah bir sürücüye bağlanır. Sürücü, o panelin protokolünü ' +
    'konuşan Edge Agent\'ı belirler.</p></div>' +
    '</header>' +

    (config.readOnly
      ? '<p class="notice">Yapılandırma yazımı kapalı (<code>CONFIG_READONLY=1</code>). ' +
        'Değişiklikler kaydedilemez.</p>'
      : authDisabled()
        ? '<p class="notice notice-sim"><b>Giriş sistemi kapalı</b> (<code>AUTH_DISABLED=1</code>, yalnızca geliştirme/demo): ' +
          'ağdaki herkes tezgah tanımlarını değiştirebilir.</p>'
        : '<p class="notice">Bu ekranı yalnızca <b>yönetici</b> hesabı görür.</p>') +

    (message
      ? `<p class="notice ${message.ok ? '' : 'notice-sim'}">${escapeHtml(message.text)}</p>`
      : '') +

    '<section class="dt-block">' +
    '<div class="dt-block-head"><h3>Sürücüler</h3>' +
    `<span class="hint" style="margin:0">${num(selectable.length)} / ${num(config.drivers.length)} seçilebilir</span>` +
    '</div>' +
    '<div class="drv-grid">' + config.drivers.map(driverCard).join('') + '</div>' +
    '</section>' +

    '<section class="dt-block">' +
    '<div class="dt-block-head"><h3>Tezgahlar</h3>' +
    '<div class="dt-actions">' +
    '<button type="button" class="icon-btn" data-act="add">+ Tezgah ekle</button>' +
    `<button type="button" class="icon-btn" data-act="save"${config.readOnly || !dirty ? ' disabled' : ''}>` +
    `${dirty ? 'Kaydet *' : 'Kaydet'}</button>` +
    '</div></div>' +
    '<div class="table-wrap">' + machineTable(draft, config.drivers, defaultDriver) + '</div>' +
    '<p class="hint">Sürücüsü boş bırakılan tezgah <code>defaults.driverId</code> ' +
    `(<b>${escapeHtml(defaultDriver)}</b>) kullanır. IP\'ler kablo çekimi sırasında doldurulacak.</p>` +
    '</section>' +

    // Bakim > "Otomatik tik": Planlama'nin Bakim sekmesinin kendi Ayarlar'i yok, bu yuzden yonetici anahtari
    // burada (2026-11-24, kullanici istegi). Ayarlanamadiysa (`autoTick === null`) kutu devre disi gosterilir.
    (isAdmin()
      ? '<section class="dt-block"><div class="dt-block-head"><h3>Bakım</h3></div>' +
        `<p class="hint"><label class="chk"><input type="checkbox" data-role="auto-tick"${autoTick ? ' checked' : ''}${autoTick === null ? ' disabled' : ''}> ` +
        'Otomatik tik (periyodu gelince sistem her makine için rastgele bir saatte kendisi tik atar)</label></p></section>'
      : '') +

    // Roller ve hesaplar. Giris sistemi kapaliysa (gelistirme) hesap yonetimi anlamsiz.
    (authDisabled() ? '' : '<section class="dt-block" data-role="roles"></section><section class="dt-block" data-role="users"></section>');

  wire(host, onSaved);
  if (!authDisabled()) {
    // Rol olusturulunca/silinince Kullanicilar bolumundeki "Yeni hesap" rol secimi de tazelensin.
    renderRoles(host.querySelector('[data-role="roles"]'), () => renderUsers(host.querySelector('[data-role="users"]')));
    renderUsers(host.querySelector('[data-role="users"]'));
  }
}

function driverCard(d) {
  const meta = STATUS_META[d.status] ?? STATUS_META.planned;
  return (
    `<article class="drv drv-${meta.cls}">` +
    '<header>' +
    `<h4>${escapeHtml(d.label)}</h4>` +
    `<span class="drv-badge drv-badge-${meta.cls}">${meta.icon} ${escapeHtml(meta.label)}</span>` +
    '</header>' +
    `<p class="drv-vendor">${escapeHtml(d.vendor)}</p>` +
    '<dl class="drv-meta">' +
    `<div><dt>Protokol</dt><dd>${escapeHtml(d.protocol)}</dd></div>` +
    (d.ports?.length
      ? `<div><dt>Portlar</dt><dd class="mono">${d.ports.map((p) => escapeHtml(p)).join(', ')}</dd></div>`
      : d.defaultPort
        ? `<div><dt>Port</dt><dd class="mono">${escapeHtml(d.defaultPort)}</dd></div>`
        : '') +
    (d.reads?.length
      ? `<div><dt>Okunan alan</dt><dd>${num(d.reads.length)}</dd></div>`
      : '') +
    (d.models?.length
      ? `<div><dt>Modeller</dt><dd>${d.models.map((m) => escapeHtml(m.label)).join(', ')}</dd></div>`
      : '') +
    (d.verifiedOn
      ? `<div><dt>Doğrulandı</dt><dd>${escapeHtml(d.verifiedOn)}</dd></div>`
      : '') +
    '</dl>' +
    // Neye karsi dogrulandigi onemli: simulator ile gercek tezgah ayni sey degil.
    (d.verifiedAgainst
      ? `<p class="drv-note"><b>Neye karşı:</b> ${escapeHtml(d.verifiedAgainst)}</p>`
      : '') +
    (d.verifiedOn_detay
      ? `<details><summary>Doğrulama ayrıntısı</summary><p>${escapeHtml(d.verifiedOn_detay)}</p></details>`
      : '') +
    // Model başına durum: aynı sürücü iki kontrolcü ailesini konuşur ama biri gerçek tezgahta,
    // diğeri yalnız simülatörde doğrulanmış olabilir - bu fark gizlenmemeli.
    (d.models?.length
      ? '<details><summary>Model durumu</summary><ul>' +
        d.models.map((m) => {
          const mm = STATUS_META[m.status] ?? STATUS_META.planned;
          return `<li><b>${escapeHtml(m.label)}</b> — ${escapeHtml(mm.label)}` +
            (m.verifiedAgainst ? `. ${escapeHtml(m.verifiedAgainst)}` : '') + '</li>';
        }).join('') + '</ul></details>'
      : '') +
    (d.requires?.length
      ? '<details><summary>Gereksinimler</summary><ul>' +
        d.requires.map((r) => `<li>${escapeHtml(r)}</li>`).join('') + '</ul></details>'
      : '') +
    (d.notes ? `<p class="drv-note">${escapeHtml(d.notes)}</p>` : '') +
    '</article>'
  );
}

function machineTable(machines, drivers, defaultDriver) {
  return (
    '<table class="tbl tbl-edit"><thead><tr>' +
    '<th>Kimlik</th><th>Ad</th><th>Sürücü</th><th>Model</th><th>IP</th><th>Port</th>' +
    '<th>Kimlik bilgisi</th><th></th>' +
    '</tr></thead><tbody>' +
    machines.map((m, i) => {
      const resolved = m.driverId ?? defaultDriver;
      return '<tr>' +
        `<td><input data-row="${i}" data-key="id" value="${escapeHtml(m.id ?? '')}" size="9" class="mono"></td>` +
        `<td><input data-row="${i}" data-key="name" value="${escapeHtml(m.name ?? '')}"></td>` +
        `<td><select data-row="${i}" data-key="driverId">` +
        `<option value=""${m.driverId ? '' : ' selected'}>(varsayılan)</option>` +
        drivers.map((d) =>
          `<option value="${escapeHtml(d.id)}"${d.id === m.driverId ? ' selected' : ''}` +
          `${d.selectable ? '' : ' disabled'}>` +
          `${escapeHtml(d.label)}${d.selectable ? '' : ' — ajanı yok'}</option>`).join('') +
        '</select>' +
        (m.driverId ? '' : `<span class="inherit">${escapeHtml(resolved)}</span>`) +
        '</td>' +
        `<td>${modelCell(m, drivers.find((d) => d.id === (m.driverId || defaultDriver)), i)}</td>` +
        `<td><input data-row="${i}" data-key="ip" value="${escapeHtml(m.ip ?? '')}" placeholder="192.168.1.101" size="13" class="mono"></td>` +
        `<td><input data-row="${i}" data-key="port" value="${escapeHtml(m.port ?? '')}" placeholder="${escapeHtml(drivers.find((d) => d.id === (m.driverId || defaultDriver))?.defaultPort ?? 5566)}" size="6" class="mono"></td>` +
        '<td><label class="chk">' +
        `<input type="checkbox" data-row="${i}" data-key="identified"${m.identified ? ' checked' : ''}>` +
        ' toplandı</label></td>' +
        `<td><button type="button" class="icon-btn" data-act="del" data-row="${i}" ` +
        `aria-label="${escapeHtml(m.id ?? '')} tezgahını kaldır">Kaldır</button></td>` +
        '</tr>';
    }).join('') +
    '</tbody></table>'
  );
}

/**
 * Kontrolcü modeli seçimi (ör. SYNTEC 11TB / 22TB). Yalnızca modeli olan sürücüde görünür.
 * Her model kendi Syntec paketiyle (ayrı ajan süreciyle) okunur: yanlış seçilen modelde ajan
 * o tezgahı hiç okuyamaz, bu yüzden boş bırakmak "sürücünün varsayılan modeli" demektir.
 */
function modelCell(m, driver, i) {
  const models = driver?.models ?? [];
  if (models.length === 0) return '<span class="inherit">—</span>';
  const def = models.find((x) => x.id === driver.defaultModel) ?? models[0];
  const chosen = models.find((x) => x.id === m.controllerModel) ?? null;
  const shown = chosen ?? def;
  return (
    `<select data-row="${i}" data-key="controllerModel" aria-label="${escapeHtml(m.id ?? '')} kontrolcü modeli">` +
    `<option value=""${chosen ? '' : ' selected'}>(varsayılan: ${escapeHtml(def.label)})</option>` +
    models.map((x) =>
      `<option value="${escapeHtml(x.id)}"${chosen?.id === x.id ? ' selected' : ''}>` +
      `${escapeHtml(x.label)}${x.status === 'experimental' ? ' — deneysel' : ''}</option>`).join('') +
    '</select>' +
    (shown.status === 'experimental'
      ? '<span class="inherit" title="Gerçek bir tezgahta henüz doğrulanmadı">deneysel</span>'
      : '')
  );
}

/**
 * Dinleyiciler kaba BIR KEZ baglanir. renderConfig her cagrildiginda innerHTML
 * degisiyor; dinleyici her seferinde eklenirse birikir ve tek tiklama birden
 * cok kez islenir.
 */
function wire(host, onSaved) {
  if (host.dataset.wired === '1') return;
  host.dataset.wired = '1';

  host.addEventListener('input', (ev) => {
    const t = ev.target;
    const row = t.dataset?.row;
    if (row === undefined) return;
    const i = Number(row);
    const key = t.dataset.key;
    draft[i][key] = t.type === 'checkbox' ? t.checked : t.value;
    if (!dirty) {
      dirty = true;
      const save = host.querySelector('[data-act="save"]');
      if (save) { save.disabled = config.readOnly; save.textContent = 'Kaydet *'; }
    }
    // Model seçenekleri sürücüye bağlı: sürücü değişince eski model geçersiz kalır, listeyi yenile.
    if (key === 'driverId') {
      draft[i].controllerModel = '';
      renderConfig(host, onSaved);
    }
  });

  host.addEventListener('change', async (ev) => {
    if (ev.target.dataset?.role !== 'auto-tick') return;
    const box = ev.target;
    const next = box.checked;
    box.disabled = true;
    try {
      const res = await fetch('/api/planning/maintenance/auto-tick', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: next }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Hata (HTTP ${res.status})`);
      autoTick = next;
    } catch (e) { box.checked = !next; window.alert(`Kaydedilemedi: ${e.message}`); }
    box.disabled = false;
  });

  host.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;

    if (act === 'add') {
      const n = draft.length + 1;
      draft.push({ id: `CNC-${String(n).padStart(2, '0')}`, name: `Tezgah ${n}`, ip: null, identified: false });
      dirty = true;
      message = null;
      renderConfig(host, onSaved);
      return;
    }

    if (act === 'del') {
      const i = Number(btn.dataset.row);
      const m = draft[i];
      if (!confirm(`"${m.name || m.id}" tezgahı yapılandırmadan kaldırılsın mı?\n\n` +
        'Kayıtlı geçmişi silinmez; listede "kaldırıldı" olarak görünmeye devam eder.')) return;
      draft.splice(i, 1);
      dirty = true;
      message = null;
      renderConfig(host, onSaved);
      return;
    }

    if (act === 'save') {
      btn.disabled = true;
      btn.textContent = 'Kaydediliyor…';
      try {
        const res = await fetch('/api/config/machines', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ machines: draft }),
        });
        const body = await res.json();
        if (!res.ok) {
          message = {
            ok: false,
            text: (body.errors ?? [body.error ?? 'bilinmeyen hata']).join(' · '),
          };
        } else {
          message = { ok: true, text: `${body.saved} tezgah kaydedildi.` };
          dirty = false;
          config = null; // sunucudan tazesini al
        }
      } catch (err) {
        message = { ok: false, text: `Kaydedilemedi: ${err.message}` };
      }
      await renderConfig(host, onSaved);
      if (message?.ok) onSaved?.();
    }
  });
}
