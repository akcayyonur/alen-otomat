/**
 * İŞ EMRİ FORMU penceresi: bugünkü kâğıt formun (Excel "İŞ EMRİ" sayfası) düzeni + varsa teknik resimler, TEK PDF'te.
 *
 * Form PDF olarak sunucuda üretilir (backend/planning/wo-form-pdf.js: sistemde bilinenler dolu, el ile yazılanlar boş) ve iş emrinin teknik resim
 * PDF'leriyle birleştirilir (ön sayfa = form, arka sayfalar = çizimler). Ekranda gösterilen de basılan da bu dosyadır; tarayıcı sayfaya gömülü PDF'i
 * `window.print()` ile basmadığı için yazdırma da PDF görüntüleyicisinden yapılır ve form ile resimler TEK işte çıkar (çift taraflı baskı uygun).
 *
 * Satıra tıklayınca açılan görünüm budur (listede "Düzenle" ayrı); Tezgah başından da herkes açabilir (izleyici ve operatör yalnız görür).
 *
 * Tablet uygulaması (`window.AlenApp`): WebView sayfaya gömülü PDF'i gösteremez, çerçeve yerine PDF uygulamanın görüntüleyicisinde açılır.
 */
import { escapeHtml } from './format.js';
import { api } from './lib-common.js';
import { openModal } from './planning-common.js';
import { printUrl } from './planning-drawings.js';

/**
 * @param {string} no is emri numarasi
 * @param {{onEdit?: () => void}} [opts] onEdit verilirse (yonetici) pencerede "Düzenle…" dugmesi cikar
 */
export async function openWorkOrderForm(no, { onEdit = null } = {}) {
  const m = openModal({ title: `İş emri formu · ${no}`, wide: true });
  // pl-form-dlg-pdf: yalnız bu pencerede gövde overflow:hidden kalır, çünkü PDF iframe'in (.pl-f-pdf) KENDİ iç
  // kaydırması var (styles.css'teki açıklamaya bkz.) - diğer pl-form-dlg pencereleri normal kaydırır.
  m.dlg.classList.add('pl-form-dlg');
  m.body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  let w;
  try {
    w = await api(`/api/planning/work-orders/${encodeURIComponent(no)}`);
  } catch (err) {
    m.body.innerHTML = `<p class="notice notice-sim">Form alınamadı: ${escapeHtml(err.message)}</p>`;
    return;
  }
  const url = printUrl(no);
  const drawings = w.drawings ?? [];
  const pages = drawings.reduce((s, d) => s + d.pages, 0);
  const inApp = typeof window.AlenApp?.openPdf === 'function';
  if (!inApp) m.dlg.classList.add('pl-form-dlg-pdf');
  m.body.innerHTML =
    '<div class="dt-actions pl-form-actions">' +
    (onEdit ? '<button type="button" class="icon-btn" data-act="edit">Düzenle…</button>' : '') +
    (inApp
      ? '<button type="button" class="icon-btn btn-primary" data-act="open-pdf">PDF\'i aç / yazdır</button></div>'
      : `<a class="icon-btn" href="${url}" target="_blank" rel="noopener">Yeni sekmede aç</a>` +
        '<button type="button" class="icon-btn btn-primary" data-act="print">Yazdır</button></div>') +
    '<p class="hint pl-form-actions">' +
    (drawings.length
      ? `İş emri formu + ${drawings.length} teknik resim PDF'i (${pages} sayfa) tek dosyada: <b>Yazdır</b> hepsini birlikte basar (form ön, resimler arka sayfalar).`
      : 'İş emri formu. Bu iş emrinde teknik resim yok; yönetici iş emrini düzenlerken PDF yükleyebilir.') +
    '</p>' +
    // toolbar/navpanes GIZLENMEZ (2026-10-30, tablet hatasi duzeltmesi): daha once toolbar=0&navpanes=0
    // veriliyordu. Chrome bunu yok sayiyordu (zararsizdi) ama tablette kullanilan goruntuleyici (Fully
    // Kiosk gibi WebView tabanli tarayicilar PDF.js kullanabilir) bunu UYGULUYOR ve sayfa gezinme/kaydirma
    // denetimlerini (sonraki sayfa oku, sayfa numarasi) de birlikte gizliyordu; kullanici dokunmatikte
    // ikinci sayfaya (teknik resimlere) hic gecemiyordu. Goruntuleyicinin kendi denetimleri HER ZAMAN
    // gorunur kalsin diye bu parametreler kaldirildi.
    (inApp ? '' : `<iframe class="pl-f-pdf" title="İş emri formu ve teknik resimler (PDF)" src="${url}#view=FitH"></iframe>`);
  const frame = m.body.querySelector('iframe');
  const openInApp = () => window.AlenApp.openPdf(url, `İş emri formu · ${no}`);
  m.body.querySelector('[data-act="open-pdf"]')?.addEventListener('click', openInApp);
  m.body.querySelector('[data-act="print"]')?.addEventListener('click', () => {
    // PDF görüntüleyicisinin kendi yazdırma penceresi: form + resimler tek iş. Tarayıcı izin vermezse PDF yeni sekmede açılır (oradan yazdırılır).
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch {
      window.open(url, '_blank', 'noopener');
    }
  });
  m.body.querySelector('[data-act="edit"]')?.addEventListener('click', () => { m.close(); onEdit(); });
  // Uygulamada form doğrudan görüntüleyicide açılır; pencere bu arada kapatıldıysa açılmaz.
  if (inApp && m.dlg.isConnected) openInApp();
}
