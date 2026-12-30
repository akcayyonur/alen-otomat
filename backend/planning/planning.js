/**
 * Planlama modulu (iki urunden ikincisi): urun kartlari, siparisler, program <-> urun eslemesi. Is emri, hammadde ve verimlilik
 * sonraki asamalarda bu temel uzerine kurulur (bkz. PLANLAMA-TASARIM.md).
 *
 * Telemetri kodunu IMPORT ETMEZ: tornalarda gorulen program adlari disaridan verilen `listSeenPrograms()` ile gelir
 * (program kutuphanesiyle ayni ayrim). Tum uclar yalniz yonetici icindir (izin tablosunda varsayilan reddet).
 */
import { PlanningDb } from './planning-db.js';
import { PlanningError } from './errors.js';
import { Quality } from './quality.js';
import { buildWorkOrderFormPdf } from './wo-form-pdf.js';
import { parseSteps, parseReject, stepsToColumns, stepsText, parseIssueFields, issueFieldsToColumns, issueFieldsText, parseHasExtraProcess } from './card-steps.js';
import { mergePdfs, PdfError } from '../pdf-merge.js';
import { importFile, importParsed, detectFormat } from './importers.js';
import { isZip, readXlsx } from './xlsx-read.js';
import { importHistoricalWorkOrders } from './wo-import.js';
import { Sources } from './sources.js';
import { Mikro } from './mikro.js';
import { MikroClient } from './mikro-client.js';
import { MikroStock } from './mikro-stock.js';
import { MikroOrders } from './mikro-order.js';
import { ProductDepot, MERKEZ_DEPO_NO, REZERV_DEPO_NO } from './product-depot.js';
import { DocFolder } from './doc-folder.js';
import { GkkFolder } from './gkk-folder.js';
import { Packing } from './packing.js';
import { PackingSpecs } from './packing-specs.js';
import { Schedule } from './schedule.js';
import { PriceStudies } from './price-studies.js';
import { SampleTracking } from './sample-tracking.js';
import { Quarantine } from './quarantine.js';
import { SupplyRequests } from './supply-requests.js';
import { QuarantineDepot } from './quarantine-depot.js';
import { MaterialQuarantine } from './material-quarantine.js';
import { MaterialCatchupSends } from './material-catchup.js';
import { StockCount } from './stock-count.js';
import { MeasuringDevices } from './measuring-devices.js';
import { ToolInventory } from './tool-inventory.js';
import { ToolSetups } from './tool-setup.js';
import { BankSlips } from './bank-slips.js';
import { DrawingTracking } from './drawing-tracking.js';
import { Maintenance } from './maintenance.js';
import { SecondPass } from './second-pass.js';
import { IncomingOrders } from './incoming-orders.js';
import { foldTr, cleanCode, parseDate } from './normalize.js';
import { programKey, suggestProducts } from './program-map.js';
import { rawMaterial, plannedHours, machineNumber } from './calc.js';
import { activeFrom, computeProgress, excludePauses, machineStints } from './progress.js';
import { groupScrapByProduct, groupScrapQuantities } from './scrap.js';
import { buildStops, attachReasons, DEFAULT_MIN_STOP_MS } from './downtime.js';
import { shiftOf, dateKey, parseDateKey, addDays, daysBetween } from '../../shared/shifts.js';
import { allocateNeed, consumptionOf, groupByMaterial, materialKey, realConsumptionOf } from './material.js';
import { reservedKgOf } from './material-reservations.js';
import { csvDocument } from '../csv.js';
import { orderSegments, summarize, matrixRows, productRows, productDayRows, dayRows, splitByShift, applyExtraProcessCorrection } from './efficiency.js';
import { slotOf, slotPosition, parseValue, normalizePlan, evaluate, limits, CHECK_KINDS, CHECK_LABEL, SLOT_MIN } from './measure.js';
import { text, number } from './fields.js';

export { PlanningError };

const fmtTime = (ms) => new Date(ms).toLocaleString('tr-TR', { hour12: false });
const STOCK_CODE = /^[^\s/\\;,]{1,40}$/;

/** API alanlari -> dogrulanmis urun alanlari. Verilmeyen alan sonuca girmez (guncellemede dokunulmaz). */
function productFields(input) {
  const out = {};
  const has = (k) => Object.hasOwn(input, k);
  if (has('name')) out.name = text(input.name, 'Ürün adı', 200);
  // 60: quarantine.js/sample-tracking.js'teki AYNI alanla (Müşteri ürün kodu) BİREBİR eşit (2026-12-09'da bulunup
  // düzeltildi) — önceden burada 40'tı, numune formu ise 60'a kadar kabul ediyordu; bir numuneden otomatik ürün
  // kartı açılırken (createProduct) numunenin kendi alanı 40'ı aşarsa bu daha SIKI sınır tüm numune kaydını
  // (henüz hiçbir şey kaydedilmeden) reddediyordu — kullanıcı gerçek bir denemede bu hatayı aldı.
  if (has('customerCode')) out.customerCode = input.customerCode == null ? null : text(cleanCode(input.customerCode), 'Müşteri ürün kodu', 60);
  if (has('material')) out.material = text(input.material, 'Hammadde', 80);
  if (has('altMaterial')) out.altMaterial = text(input.altMaterial, 'Alternatif hammadde', 80);
  if (has('note')) out.note = text(input.note, 'Not', 500);
  if (has('lengthMm')) out.lengthMm = number(input.lengthMm, 'Tam boy (mm)', { max: 10000 });
  if (has('netKg')) out.netKg = number(input.netKg, 'Net ağırlık (kg)', { max: 100 });
  if (has('grossKg')) out.grossKg = number(input.grossKg, 'Brüt ağırlık (kg)', { max: 100 });
  if (has('plannedSec')) out.plannedSec = number(input.plannedSec, 'Planlanan süre (sn)', { max: 36000 });
  if (has('boxQty')) {
    const q = number(input.boxQty, 'Koli içi adet', { max: 1_000_000 });
    if (q !== null && !Number.isInteger(q)) throw new PlanningError('Koli içi adet tam sayı olmalı.');
    out.boxQty = q;
  }
  if (has('hasExtraProcess')) {
    if (typeof input.hasExtraProcess !== 'boolean') throw new PlanningError('"Ek işlem var mı" doğru/yanlış (true/false) olmalı.');
    out.hasExtraProcess = input.hasExtraProcess;
  }
  return out;
}

/** Tezgah basindan (operator) duzenlenebilen is emri alanlari. */
export const OPERATOR_EDIT_FIELDS = new Set(['usedMaterial', 'gkkReportNo', 'firstApprovalNo', 'measuredNetKg', 'measuredCycleSec', 'note']);

export class Planning {
  /**
   * @param {{dbFile?: string, listSeenPrograms?: () => {program: string, parts: number, machines: string[], lastTs: number|null}[],
   *          listMachines?: () => {id: string, name?: string}[],
   *          productionEvents?: (machineId: string, fromMs: number, toMs: number) => {ts: number, program: string|null, qty: number, cycleSec: number|null, gapMs: number, suspect: boolean}[],
   *          liveMachine?: (machineId: string) => {connected: boolean, state: string|null, program: string|null, partTotal: number|null}|null}} [opts]
   *   listMachines: is emrine atanabilecek tezgahlar (envanter). productionEvents / liveMachine: telemetri (gerceklesen adet, canli durum);
   *   Telemetri kodu import edilmez, server.js bu islevleri baglar.
   *   spans: tezgahin durum araliklari (olculmus duruslar icin); downtimeConfig: {groups, codes} (config/downtime-codes.json);
   *   downtimeMinMs: bundan kisa duruslar sorulmaz.
   */
  constructor({
    dbFile = 'data/planlama.db', listSeenPrograms = () => [], listMachines = () => [], productionEvents = () => [], liveMachine = () => null,
    spans = () => [], downtimeConfig = { groups: [], codes: [] }, downtimeMinMs = DEFAULT_MIN_STOP_MS, sourcesDir = null, programRuns = () => [],
    drawingsDir = null, stickersDir = null, gkkFilesDir = null, mikroClient = null, listLibraryPrograms = () => [],
    libraryIndex = () => [], libraryCopies = () => [],
  } = {}) {
    this.db = new PlanningDb(dbFile);
    /** GKK rapor numaralari, ilk onay raporlari ve teknik resimler (ayni veritabani dosyasi). */
    this.quality = new Quality({ planning: this, db: this.db.db });
    /** Fiyat çalışması: ürün kartı açılmadan önceki teknik resim + hammadde/süre ön çalışması (price-studies.js). `products` ile BAĞLANMAZ. */
    this.priceStudies = new PriceStudies({ planning: this });
    this.samples = new SampleTracking({ planning: this });
    /** Hurda girişi: üretimde fark edilen hurda/uygunsuz parçanın karantina giriş-çıkış süreci (EYS.FR.043 + tashih EYS.FR.049). `products` ile BAĞLANMAZ. */
    this.quarantine = new Quarantine({ planning: this });
    /** Satın alma fişi (atölye malzeme/takım talebi, supply-requests.js; ekran id'si hâlâ `siparisfisi`): kalemler (adet/malın cinsi/marka) + durum (bekliyor/verildi/geldi). `products` ile BAĞLANMAZ. */
    this.supplyRequests = new SupplyRequests({ planning: this });
    /** Ölçüm cihazları takip (EYS.LS.006): mastar/kumpas/mihengir vb. envanteri + kalibrasyon zamanlaması. `products`/ölçü planıyla BAĞLANMAZ. */
    this.measuringDevices = new MeasuringDevices({ planning: this });
    /** Takım ve Pens Takip (EYS.LS.026 + Takım Uçları/Tutucuları): kesici takım/pens/uç/tutucu envanteri. `products` ile BAĞLANMAZ. */
    this.toolInventory = new ToolInventory({ planning: this });
    /** Bakım (EYS.FR.016 + Bakım Sicil Kartları, maintenance.js): makine tipi -> bakım kalemi (periyot ADMIN tarafından ayarlanır) -> makine (asset) başına tik/log geçmişi. `products` ile BAĞLANMAZ. */
    this.maintenance = new Maintenance({ planning: this });
    /** İkinci geçiş (tak-çıkar, second-pass.js): bitmiş bir iş emrinde aynı tezgahta aynı parçaların ikinci kez
     * (diğer tarafının) işlenmesini izler. `result.produced`'a HİÇ dokunmaz, tamamen bilgi/izlenebilirlik amaçlı. */
    this.secondPass = new SecondPass({ planning: this });
    /** Mail'den sipariş girişi (incoming-orders.js): PDF/e-posta tablosu -> taslak sipariş satırı, musteri koduyla eslenir,
     * revizyon var olan `order_lines` ile karsilastirilir. Mikro'ya YAZMA (`mikroOrders`) ARASTIRILDI ama HENUZ
     * GERCEK DENENMEDI (bkz. CLAUDE.md "mikro-order.js"). */
    this.incomingOrders = new IncomingOrders({ planning: this });
    /** Kaynak klasoru: Mikro / GKK Excel dosyalarini sabit bir klasorden okuyup "Yenile" ile uygular (sources.js). `sourcesDir`: varsayilan klasor. */
    this.sources = new Sources({ planning: this, defaultDir: sourcesDir });
    /** MikroAPI (canli SQL okuma): Kaynak klasorune PARALEL, Excel'in yerine degil (bkz. CLAUDE.md "MikroAPI"). `mikroClient` verilmezse yapilandirilmamis sayilir. */
    this.mikro = new Mikro({ planning: this, client: mikroClient ?? new MikroClient({}) });
    /** Depolar arası sevkiyat / sarfiyat (virman) fişi (mikro-stock.js): yazma `MIKRO_WRITE_ENABLED=1` olmadan KAPALI, bkz. CLAUDE.md "G aşaması". */
    this.mikroStock = new MikroStock({ client: this.mikro.client });
    /** Banka fişleri (bank-slips.js): Akbank ekstresinden fiş hazırlığı; yalnız onaylanan fiş Mikro'ya yazılır (bank-send.js, `MIKRO_WRITE_ENABLED=1`). */
    this.bankSlips = new BankSlips({ planning: this });
    /** Mail'den gelen taslak siparişi gerçek bir Mikro siparişine (SiparisKaydetV2) çevirme (mikro-order.js) — ARAŞTIRILDI,
     * GERÇEK Mikro'ya karşı HENÜZ DENENMEDİ; AYNI `MIKRO_WRITE_ENABLED` kapısı. */
    this.mikroOrders = new MikroOrders({ client: this.mikro.client });
    /** Hammadde karantinası (material-quarantine.js): tedarikçi yanlış hammadde gönderince Merkez->Karantina sevkiyatı + "İade"de sarf (virman) ile düşme. Hammadde ekranının kendi Mikro kapısıyla (MIKRO_WRITE_ENABLED) AYNI, PRODUCT_DEPOT_ENABLED'dan BAĞIMSIZ. */
    this.materialQuarantine = new MaterialQuarantine({ planning: this });
    /** Hammadde sayımı (stock-count.js): fiziksel sayım Excel'i -> taslak -> onay -> Mikro stok virman fişi;
     * başarılı gönderimden sonra `material_stock`'u (Depo stoğu sekmesi) hemen günceller. Hammaddenin kendi
     * Mikro kapısıyla (MIKRO_WRITE_ENABLED) AYNI. */
    this.stockCount = new StockCount({ planning: this });
    /** "Sayım sonrası yakalama" panelinin (materialCatchUp, aşağıda) GÖNDERİM TAKİBİ (material-catchup.js): hangi
     * hammadde için ne kadar virman fişi GERÇEKTEN gönderildi, (cutoffMs, materialKey) başına; materialCatchUp()
     * bunu GROSS kg'dan düşer. Hammaddenin kendi Mikro kapısıyla (MIKRO_WRITE_ENABLED) AYNI. */
    this.materialCatchupSends = new MaterialCatchupSends({ planning: this });
    /** Teknik resim (PDF) ve etiket (Word) klasorleri: dosyalar urun koduna gore urun kartlarina eslenir (doc-folder.js). Iki AYRI klasor. */
    this.drawingFolder = new DocFolder({ planning: this, kind: 'cizim', defaultDir: drawingsDir });
    this.stickerFolder = new DocFolder({ planning: this, kind: 'etiket', defaultDir: stickersDir });
    /** GKK kalite raporu klasoru: hammaddenin uretici sertifikasi PDF'leri dosya adindan cikan HAMMADDE CINSINE gore GKK kayitlarina baglanir (gkk-folder.js). Tek seferlik. */
    this.gkkFolder = new GkkFolder({ planning: this, defaultDir: gkkFilesDir });
    /** Teknik resim TAKIBI (EYS.LS.007): her urunun resminin ne zaman kayda girdigi / revize oldugu (drawing-tracking.js); `drawingFolder`'in match()'i bunu cagirir. */
    this.drawingTracking = new DrawingTracking({ planning: this });
    /** Paketleme formu (EYS.FR.007): urun kodu uzerinden satirlar, koli ici adet ogrenme/oneri (packing.js). */
    this.packing = new Packing({ planning: this });
    /** Paketleme listesi (EYS.LS.005): koli boyutu/kasa ozelligi/kat sayisi/koli ici adet/etiket/agirlik referans kaydi (packing-specs.js); packing.js'in suggest()/addRow()'u bunu kullanir. */
    this.packingSpecs = new PackingSpecs({ planning: this });
    /** Bitmiş ürün depo akışı (product-depot.js): iş emri bitince Merkez->Geçici, paketlenince Geçici->Merkez; `mikroStock`'u kullanır. */
    this.productDepot = new ProductDepot({ planning: this });
    /** Karantina deposu (quarantine-depot.js): hurda girişi bir iş emrine bağlıysa Karantina<->Geçici/Hurda Mikro hareketleri. `productDepot`'un KARDEŞİ, aynı kapı (PRODUCT_DEPOT_ENABLED). */
    this.quarantineDepot = new QuarantineDepot({ planning: this });
    /** Cizelgeleme / optimizasyon (OR-Tools CP-SAT, ayri Python sureci): bekleyen is emirlerini tezgahlara ONERIR (schedule.js). ASLA otomatik uygulamaz. */
    this.schedule = new Schedule({ planning: this });
    this.listSeenPrograms = listSeenPrograms;
    /** Program kütüphanesindeki (backend/programs/) program adları: tornada hiç çalışmamış olsa da eşleme listesinde görünsün diye (kullanıcı isteği). Kütüphane kodu import edilmez, server.js bağlar. */
    this.listLibraryPrograms = listLibraryPrograms;
    /** Takım-uç-pens eşleme (tool-setup.js): kütüphanedeki kopyalar (kütüphane, müşteri, ad) ve içerikleri; server.js bağlar. */
    this.libraryIndex = libraryIndex;
    this.libraryCopies = libraryCopies;
    /** Takım-uç-pens eşleme: programın T yuvalarına takım/uç, programa pens (tool-setup.js). */
    this.toolSetups = new ToolSetups({ planning: this });
    this.listMachines = listMachines;
    this.productionEvents = productionEvents;
    this.liveMachine = liveMachine;
    this.spans = spans;
    /** (machineId, fromMs, toMs, now) => [{program, startedAt, endedAt, qty, approxQty}]: telemetrinin program araliklari (Tezgah basi "calisan program"). */
    this.programRuns = programRuns;
    this.downtimeGroups = downtimeConfig.groups ?? [];
    this.downtimeMinMs = downtimeMinMs;
    if ((downtimeConfig.codes ?? []).length > 0) this.db.syncDowntimeCodes(downtimeConfig.codes);
  }

  /* -------------------------------------------------------------- paketleme + Mikro deposu (otomatik senkron) */

  /**
   * `packing.addRow`'u sarar: satır bir iş emrine bağlıysa, paketlenen DELTA'yı Geçici->Merkez transferiyle
   * OTOMATİK Mikro'ya göndermeyi DENER (kullanıcı kararı, 2026-11-04 — önceden "Merkeze sevk et…" ELLE
   * tıklanıyordu). Satır eklemeyi ASLA beklemez/engellemez: Mikro isteği arka planda (await edilmeden) atılır,
   * hatası (kapalı/ulaşılamadı/vs) yalnız `product_depot_transfers` geçmişine yazılır (bkz. product-depot.js
   * `#send`) — kullanıcı "Bitmiş ürün depo akışı" panelinden görür, "Merkeze sevk et…" düğmesi hâlâ orada
   * ve elle yeniden deneme için çalışır durumda kalır (bu otomasyon onu DEĞİŞTİRMEZ, yalnız önceden tetikler).
   * "Geçici'de kalan fark"ı temizlemek (`clearRemaining`) BİLEREK buraya BAĞLANMADI: paketleme o iş emri için
   * GÜNLER sonra bile devam edebilir, otomatik temizlemek henüz paketlenmemiş gerçek stoğu "hurda" sanıp
   * silebilir — kullanıcı kararı: bu adım ELLE kalsın (paketlemenin GERÇEKTEN bittiğinden yalnız admin emin olabilir).
   */
  addPackingRow(input, opts) {
    const row = this.packing.addRow(input, opts);
    this.#syncPackingDepot(row.woNo, opts);
    return row;
  }

  /** `packing.updateRow`'u aynı otomatik Mikro senkronuyla sarar (bkz. `addPackingRow`) — adet artışı/azalışı da DELTA'ya yansır. */
  updatePackingRow(id, input, opts) {
    const row = this.packing.updateRow(id, input, opts);
    this.#syncPackingDepot(row.woNo, opts);
    return row;
  }

  /** İş emrine bağlı değilse (`woNo` yok) hiçbir şey yapmaz. Hata yutulur: `sendPackingTransfer` zaten kendi başarısızlığını kaydeder. */
  #syncPackingDepot(woNo, { by } = {}) {
    if (!woNo) return;
    this.productDepot.sendPackingTransfer(woNo, { by }).catch(() => { /* gecmise zaten yazildi; "Merkeze sevk et..." ile elle yeniden denenebilir */ });
  }

  /**
   * PAKETLEME: "ARALIK" görünümü (2026-12-17, kullanıcı isteği: "paketleme de hem gün gün hem interval olarak
   * bakılabilsin") — "Paketleme formu"nun TEK gün+vardiya sayfası (`packing.sheet()`, gün gün) YANINDA, seçili
   * bir tarih aralığındaki TÜM satırları + gün×vardiya toplamlarını + genel toplamı döner (`#dayRange` ile AYNI
   * varsayılan/kısıt — bu ayın başından bugüne, en çok 400 gün — diğer tüm aralık raporlarıyla tutarlı).
   */
  packingRangeReport({ from, to, now = Date.now() } = {}) {
    const range = this.#dayRange(from, to, now);
    return { from: range.fromKey, to: range.toKey, ...this.packing.rangeReport({ fromKey: range.fromKey, toKey: range.toKey }) };
  }

  /** `view`: 'satirlar' (vars., tek tek satırlar — "Paketleme formu"ndaki sayfa tablosuyla AYNI alanlar) | 'gun-gun' (gün×vardiya toplamları). */
  packingRangeCsv(query = {}, view = 'satirlar') {
    const e = this.packingRangeReport(query);
    const range = `${e.from}_${e.to}`;
    if (view === 'gun-gun') {
      return {
        filename: `paketleme-gun-gun-${range}.csv`,
        text: csvDocument(
          ['Tarih', 'Vardiya', 'Satır sayısı', 'Koli', 'Adet', 'Hurda'],
          e.byDay.map((d) => [d.day, d.shiftLabel, d.rows, d.boxes, d.pieces, d.scrap]),
        ),
      };
    }
    return {
      filename: `paketleme-satirlar-${range}.csv`,
      text: csvDocument(
        ['Tarih', 'Vardiya', 'Operatör', 'Alen ürün kodu', 'Müşteri ürün kodu', 'Ürün tanımı', 'İş emri', 'Koli', 'Koli içi', 'Yarım koli', '%100 görsel', 'Hurda', 'Toplam adet', 'Not'],
        e.rows.map((r) => [r.day, r.shiftLabel, r.operator, r.stockCode, r.customerCode, r.productName, r.woNo,
          r.boxes, r.boxQty, r.halfQty, r.visualCheck ? 'evet' : 'hayır', r.scrapQty, r.total, r.note]),
      ),
    };
  }

  summary() {
    return {
      ...this.db.stats(),
      lastImports: this.db.lastBatches(5),
      seenPrograms: this.listPrograms().counts,
      machines: this.listMachines().map((m) => ({ id: m.id, name: m.name ?? m.id })),
      nextWorkOrder: this.nextWorkOrderNo(),
    };
  }

  /* -------------------------------------------------------------- iceri alma */

  /** Excel'den CSV ya da .xlsx (dosya turu içerikten anlaşılır; .xlsx'te tüm sayfalar taranır). */
  importFile(buffer, opts) {
    return importFile(this.db, buffer, { ...opts, quality: this.quality });
  }

  /** Eski ad (testler): `importFile` ile aynı. */
  importCsv(buffer, opts) {
    return this.importFile(buffer, opts);
  }

  /**
   * Eski (Excel) iş emri sisteminden BİR KEZLİK geçiş: dosyadaki iş emirleri listesi (PLANLANAN biçimi - ALEN KOD,
   * MAMÜL ADI … başlıkları) HEM ürün kartlarını günceller (importFile ile aynı yol) HEM her satır için gerçek bir
   * iş emri kaydı oluşturur (satır rengi -> durum: yeşil=bitti, kırmızı=iptal, diğer=planlandı; wo-import.js).
   * Yalnız .xlsx kabul edilir (renk bilgisi CSV'de yok). İdempotent: aynı iş emri no'su zaten varsa o satır atlanır.
   */
  importLegacyWorkOrders(buffer, { by = null, now = Date.now() } = {}) {
    if (!buffer || buffer.length === 0) throw new PlanningError('Dosya boş.');
    if (!isZip(buffer)) throw new PlanningError('Yalnız .xlsx dosyası kabul edilir (renk bilgisi eski CSV biçiminde yok).', 400, 'not-xlsx');
    let book;
    try { book = readXlsx(buffer); } catch (err) { throw new PlanningError(err.message); }
    const sheet = book.sheets.find((s) => s.rows.length > 0 && detectFormat(s.rows[0]) === 'isemri');
    if (!sheet) throw new PlanningError('Çalışma kitabında iş emirleri listesi (ALEN KOD, MAMÜL ADI … başlıklı sayfa) bulunamadı.', 400, 'unrecognized');
    const headers = sheet.rows[0];
    const dataRows = sheet.rows.slice(1);
    const dataFills = sheet.rowFills.slice(1);

    const products = importParsed(this.db, { headers, rows: dataRows }, 'isemri', { filename: `${sheet.name} (eski iş emirleri)`, by, now, keepOld: true }, { encoding: 'xlsx', delimiter: null });
    const workOrders = importHistoricalWorkOrders(this.db, { headers, rows: dataRows, rowFills: dataFills }, { by, now });
    return { sheet: sheet.name, products, workOrders };
  }

  /* ----------------------------------------------------------------- urunler */

  listProducts(query) {
    const r = this.db.listProducts(query);
    const counts = this.quality.db.productFileCounts(r.items.map((p) => p.codeKey));
    return { ...r, items: r.items.map((p) => ({ ...p, drawingCount: counts.get(p.codeKey).cizim, stickerCount: counts.get(p.codeKey).etiket })) };
  }

  getProduct(stockCode) {
    const p = this.db.getProduct(foldTr(stockCode));
    if (!p) throw new PlanningError(`Ürün bulunamadı: ${stockCode}`, 404);
    return { ...p, programs: this.db.programsOfProduct(p.codeKey), files: this.quality.listProductFiles(p.codeKey) };
  }

  /**
   * Teknik Resim Takip ekranından (DAR, yalnız 'teknikresim' yetkisiyle — `getProduct()`'ın aksine 'urunler'
   * okuma GEREKMEZ): bir ürünün CIZIM dosyaları. Satıra basınca PDF açma ve "Düzenle" penceresindeki dosya
   * listesi/yükleme bunu kullanır (2026-11-25, kullanıcı isteği). `previous`: klasörden güncellenirken
   * silinmeyip arşivlenen bir önceki revizyon (en çok 1 kayıt; 2026-12-09, kullanıcı isteği).
   */
  productDrawingFiles(stockCode) {
    const key = foldTr(stockCode);
    if (!this.db.getProduct(key)) throw new PlanningError(`Ürün bulunamadı: ${stockCode}`, 404);
    return {
      items: this.quality.listProductFiles(key).filter((f) => f.kind === 'cizim'),
      previous: this.quality.listArchivedProductFiles(key, 'cizim'),
    };
  }

  createProduct(input, { by = null } = {}) {
    const stockCode = String(input?.stockCode ?? '').trim();
    if (!STOCK_CODE.test(stockCode)) throw new PlanningError('Stok kodu 1–40 karakter olmalı; boşluk, virgül, noktalı virgül ve eğik çizgi içeremez.');
    const key = foldTr(stockCode);
    if (this.db.getProduct(key)) throw new PlanningError(`Bu stok kodu zaten var: ${stockCode}`, 409, 'exists');
    const fields = productFields(input);
    this.#checkWeights(fields);
    return this.db.saveProduct(key, { stockCode, ...fields }, { source: 'elle', by, edited: true });
  }

  updateProduct(stockCode, input, { by = null } = {}) {
    const key = foldTr(stockCode);
    const cur = this.db.getProduct(key);
    if (!cur) throw new PlanningError(`Ürün bulunamadı: ${stockCode}`, 404);
    const fields = productFields(input);
    this.#checkWeights({ netKg: 'netKg' in fields ? fields.netKg : cur.netKg, grossKg: 'grossKg' in fields ? fields.grossKg : cur.grossKg });
    // Elle duzenleme: iceri alma bu kartin dolu alanlarini bir daha ezmez.
    return this.db.saveProduct(key, fields, { source: cur.source, by, edited: true });
  }

  /**
   * Teknik resim takip (EYS.LS.007) ekranindaki "Duzenle" penceresinden ELLE bir PDF yukler (klasorden
   * esleme/doc-folder.js'in disinda, tek urun icin). `doc-folder.js#match()`'in 'cizim' icin yaptigi ayni UC
   * YAN ETKIYI tasir: rev no takibi (`drawingTracking.recordDrawingChange`) ve bitmemis/resimsiz is
   * emirlerine otomatik baglanma (`quality.applyProductDrawingsToOpenOrders`) — "mantik olarak oraya
   * yukleyince urun kartina da eslesin" (2026-11-25, kullanici istegi).
   * @param {string} stockCode @param {{name: string, data: Buffer}} file
   */
  addProductDrawing(stockCode, { name, data }, { by = null, now = Date.now() } = {}) {
    const key = foldTr(stockCode);
    if (!this.db.getProduct(key)) throw new PlanningError(`Ürün bulunamadı: ${stockCode}`, 404);
    const had = this.quality.db.hasAnyDrawing(key);
    const added = this.quality.addProductFile(key, 'cizim', { name, data, source: 'elle' }, { by, now });
    this.drawingTracking.recordDrawingChange(key, { isRevision: had, now });
    this.quality.applyProductDrawingsToOpenOrders(key, { by, now });
    return added;
  }

  #checkWeights({ netKg, grossKg }) {
    if (netKg != null && grossKg != null && netKg > grossKg) {
      throw new PlanningError('Net ağırlık brüt ağırlıktan büyük olamaz (dara = brüt − net).');
    }
  }

  /* --------------------------------------------------------------- siparisler */

  searchOrders(query) {
    return this.db.searchOrders(query);
  }

  orderLines(keys) {
    return this.db.orderLines(keys);
  }

  /* ---------------------------------------------------------- program eslemesi */

  #lookup() {
    return {
      productByCodeKey: (k) => this.db.getProduct(k),
      productsByCustomerCode: (c) => this.db.productsByCustomerCode(c),
      productsByNamePrefix: (p) => this.db.productsByNamePrefix(p),
    };
  }

  /**
   * Tornalarda parca uretmis programlar + program kutuphanesindeki (hic calismamis olsa da) programlar + esleme durumu.
   * Durum: 'esli' (urune bagli), 'oneri' (kural bir urun/urunler buldu, onay bekliyor), 'yok' (oneri yok, elle secilmeli).
   * Kutuphane programlari (kullanici isteği, 2026-10-29): toplu gonderilen 500 program gibi, tornada hic calismadan da
   * burada gorunup eslenebilsin diye - "beklemeden eşleme" (parts:0, machines:[] ile; `seen:false`).
   */
  listPrograms() {
    // Ayni program farkli yazimlarla (buyuk/kucuk) gelmis olabilir: katlanmis anahtarla birlestirilir.
    const merged = new Map();
    for (const s of this.listSeenPrograms()) {
      const key = programKey(s.program);
      const cur = merged.get(key);
      if (!cur) merged.set(key, { program: s.program, parts: s.parts ?? 0, machines: new Set(s.machines ?? []), lastTs: s.lastTs ?? null, seen: true });
      else {
        cur.parts += s.parts ?? 0;
        for (const m of s.machines ?? []) cur.machines.add(m);
        cur.lastTs = Math.max(cur.lastTs ?? 0, s.lastTs ?? 0) || null;
      }
    }
    for (const name of this.listLibraryPrograms()) {
      const key = programKey(name);
      if (!merged.has(key)) merged.set(key, { program: name, parts: 0, machines: new Set(), lastTs: null, seen: false });
    }
    const map = this.db.getProgramMap();
    for (const [key, m] of map) {
      if (!merged.has(key)) merged.set(key, { program: m.programName, parts: 0, machines: new Set(), lastTs: null, seen: false });
    }

    const lookup = this.#lookup();
    const rows = [...merged.entries()].map(([key, p]) => {
      const mapped = map.get(key);
      const base = { programKey: key, program: p.program, parts: p.parts, machines: [...p.machines].sort(), lastTs: p.lastTs, seen: p.seen };
      if (mapped) {
        return { ...base, status: 'esli', mapped: { stockCode: mapped.stockCode, productName: mapped.productName, source: mapped.source }, suggestions: [] };
      }
      const sug = suggestProducts(p.program, lookup);
      const candidates = sug.candidates.slice(0, 8).map((c) => ({ stockCode: c.stockCode, name: c.name }));
      return { ...base, status: sug.kind ? 'oneri' : 'yok', mapped: null, suggestionKind: sug.kind, suggestions: candidates };
    });
    const order = { oneri: 0, yok: 1, esli: 2 };
    rows.sort((a, b) => order[a.status] - order[b.status] || b.parts - a.parts || a.program.localeCompare(b.program, 'tr'));
    const counts = { total: rows.length, mapped: 0, suggested: 0, unmatched: 0 };
    for (const r of rows) counts[r.status === 'esli' ? 'mapped' : r.status === 'oneri' ? 'suggested' : 'unmatched'] += 1;
    return { programs: rows, counts };
  }

  /** Programi urune baglar. Onerilen urunlerden biriyse kaynak 'oneri-onay', degilse 'elle'. */
  mapProgram(programName, stockCode, { by = null } = {}) {
    const name = String(programName ?? '').trim();
    if (name === '' || name.length > 80) throw new PlanningError('Program adı 1–80 karakter olmalı.');
    const product = this.db.getProduct(foldTr(stockCode));
    if (!product) throw new PlanningError(`Ürün bulunamadı: ${stockCode}`, 404);
    const sug = suggestProducts(name, this.#lookup());
    const source = sug.candidates.some((c) => c.codeKey === product.codeKey) ? 'oneri-onay' : 'elle';
    this.db.setProgramMap(programKey(name), name, product.codeKey, { source, by });
    return { program: name, stockCode: product.stockCode, source };
  }

  unmapProgram(programName) {
    if (!this.db.deleteProgramMap(programKey(programName))) throw new PlanningError('Bu program için eşleme yok.', 404);
  }

  /**
   * Belirsizlik olmayan (tek adayli) onerilerin hepsini onaylar. `kind`: 'kod' (stok koduyla birebir, varsayilan)
   * ya da 'musteri-kodu' (musteri urun koduyla birebir, tek adayli oldugunda ayni kesinlikte sayilir).
   */
  confirmExactSuggestions({ by = null, kind = 'kod' } = {}) {
    if (kind !== 'kod' && kind !== 'musteri-kodu') throw new PlanningError('Geçersiz öneri türü.', 400);
    let n = 0;
    for (const row of this.listPrograms().programs) {
      if (row.status === 'oneri' && row.suggestionKind === kind && row.suggestions.length === 1) {
        this.mapProgram(row.program, row.suggestions[0].stockCode, { by });
        n += 1;
      }
    }
    return n;
  }

  /* -------------------------------------------------------------- is emirleri */

  /** Siradaki is emri numarasi (yil + 6 haneli sira, ör. 2026001055). */
  nextWorkOrderNo(now = Date.now()) {
    const year = new Date(now).getFullYear();
    const info = this.db.seqInfo(year);
    return { no: `${year}${String(info.next).padStart(6, '0')}`, year, floor: info.floor, max: info.max };
  }

  /**
   * Numara tabanini ayarlar: Excel'de EN SON verilen is emri numarasi (ör. 2026001109): yeni numaralar ondan devam eder.
   * Kucultulemez; bu uygulamada bu yila zaten daha buyuk numara verildiyse reddedilir.
   */
  setWorkOrderSequence(last, { now = Date.now() } = {}) {
    const digits = String(last ?? '').trim();
    if (!/^\d{10}$/.test(digits)) throw new PlanningError('Numara 10 haneli olmalı: yıl + 6 haneli sıra (ör. 2026001109).');
    const year = Number(digits.slice(0, 4));
    const seq = Number(digits.slice(4));
    if (year < 2000 || year > 2100) throw new PlanningError('Yıl 2000–2100 arasında olmalı.');
    const info = this.db.seqInfo(year);
    if (seq < info.max) throw new PlanningError(`Bu yıl için ${year}${String(info.max).padStart(6, '0')} numarasına kadar zaten iş emri verilmiş.`, 409);
    this.db.raiseSeqFloor(year, seq);
    return this.nextWorkOrderNo(new Date(year, 5, 1).getTime());
  }

  #machine(value) {
    const id = String(value ?? '').trim();
    if (id === '') throw new PlanningError('Tezgah seçilmedi.');
    const known = this.listMachines().map((m) => m.id);
    if (known.length > 0 ? !known.includes(id) : !/^[A-Za-z0-9._-]{1,20}$/.test(id)) throw new PlanningError(`Bilinmeyen tezgah: ${id}`);
    return id;
  }

  /** Is emri alan dogrulamalari (olusturma ve guncelleme ortak). Yalniz verilen anahtarlar sonuca girer. */
  #woFields(input) {
    const out = {};
    const has = (k) => Object.hasOwn(input, k);
    const int = (v, label, min, max) => {
      const n = typeof v === 'number' ? v : Number(String(v).trim());
      if (!Number.isInteger(n) || n < min || n > max) throw new PlanningError(`${label} ${min} ile ${max} arasında bir tam sayı olmalı.`);
      return n;
    };
    if (has('targetQty')) out.targetQty = int(input.targetQty, 'Hedef adet', 1, 10_000_000);
    if (has('sampleQty')) out.sampleQty = input.sampleQty === null || input.sampleQty === '' ? null : int(input.sampleQty, 'Numune adedi', 1, 10_000_000);
    if (has('dueDate')) {
      const v = input.dueDate;
      if (v === null || v === '') out.dueDate = null;
      else {
        const ms = typeof v === 'number' ? v : parseDate(v);
        if (!Number.isFinite(ms)) throw new PlanningError('Termin tarihi gg.aa.yyyy ya da yyyy-aa-gg olmalı.');
        out.dueDate = ms;
      }
    }
    // Tezgah bos olabilir (tezgah baslatirken secilir); bos ya da null = atanmamis.
    if (has('machineId')) out.machineId = input.machineId === null || String(input.machineId ?? '').trim() === '' ? null : this.#machine(input.machineId);
    if (has('note')) out.note = text(input.note, 'Açıklama', 500);
    if (has('usedMaterial')) out.usedMaterial = text(input.usedMaterial, 'Kullanılan hammadde', 80);
    if (has('gkkReportNo')) out.gkkReportNo = text(input.gkkReportNo, 'GKK rapor no', 40);
    if (has('firstApprovalNo')) out.firstApprovalNo = text(input.firstApprovalNo, 'İlk onay rapor no', 40);
    if (has('measuredNetKg')) out.measuredNetKg = number(input.measuredNetKg, 'Ölçülen net ağırlık (kg)', { max: 100 });
    if (has('measuredCycleSec')) out.measuredCycleSec = number(input.measuredCycleSec, 'Ölçülen üretim süresi (sn)', { max: 36_000 });
    // Is emrinin KENDI kopya degerleri (urun kartindan alinir, burada is emrine ozel duzeltilebilir)
    Object.assign(out, productFields(Object.fromEntries(
      ['material', 'altMaterial', 'lengthMm', 'netKg', 'grossKg', 'plannedSec'].filter(has).map((k) => [k, input[k]]),
    )));
    return out;
  }

  /** Is emri + hesaplanan degerler (hammadde kg, cubuk sayisi, planlanan saat, tezgah numarasi). */
  #woView(w) {
    return {
      ...w,
      machineNumber: machineNumber(w.machineId),
      rawKg: rawMaterial({ qty: w.targetQty, grossKg: w.grossKg, lengthMm: w.lengthMm }).kg,
      bars: rawMaterial({ qty: w.targetQty, grossKg: w.grossKg, lengthMm: w.lengthMm }).bars,
      plannedHours: plannedHours(w.targetQty, w.plannedSec),
    };
  }

  /**
   * Yeni is emri. `lineId` (siparis satiri) ya da `stockCode` (siparissiz) verilir; urun karti ZORUNLU.
   * Urun degerleri is emrine KOPYALANIR (kart sonra degisse eski is emri degismez).
   */
  createWorkOrder(input, { by = null, now = Date.now() } = {}) {
    const f = this.#woFields(input);
    if (f.targetQty === undefined) throw new PlanningError('Hedef adet gerekli.');

    let line = null;
    let product;
    if (input.lineId !== undefined && input.lineId !== null && input.lineId !== '') {
      line = this.db.getLine(Number(input.lineId));
      if (!line) throw new PlanningError('Sipariş satırı bulunamadı.', 404);
      if (line.stale) throw new PlanningError('Bu sipariş satırı son içeri almada dosyada yok (eski). Güncel sipariş dosyasını yükleyin.', 409, 'stale-line');
      product = this.db.getProduct(line.codeKey);
      if (!product) throw new PlanningError(`${line.stockCode} için ürün kartı yok. Önce Ürünler sekmesinden kartı açın.`, 409, 'no-product');
    } else {
      const code = String(input.stockCode ?? '').trim();
      if (code === '') throw new PlanningError('Sipariş satırı ya da stok kodu gerekli.');
      product = this.db.getProduct(foldTr(code));
      if (!product) throw new PlanningError(`${code} için ürün kartı yok. Önce Ürünler sekmesinden kartı açın.`, 409, 'no-product');
    }

    const pick = (key) => (key in f ? f[key] : product[key]);
    const snap = {
      material: pick('material'), altMaterial: pick('altMaterial'), lengthMm: pick('lengthMm'),
      netKg: pick('netKg'), grossKg: pick('grossKg'), plannedSec: pick('plannedSec'),
    };
    this.#checkWeights(snap);
    if (f.sampleQty != null && f.sampleQty > f.targetQty) throw new PlanningError('Numune adedi hedef adetten büyük olamaz.');
    const dueDate = 'dueDate' in f ? f.dueDate : line?.dueDate ?? null;

    const warnings = [];
    if (line && f.targetQty > line.unplanned) {
      warnings.push(`Hedef adet (${f.targetQty}) bu satırın planlanmamış kalanından (${line.unplanned}) fazla.`);
    }

    const created = this.db.tx(() => {
      const year = new Date(now).getFullYear();
      const info = this.db.seqInfo(year);
      const no = `${year}${String(info.next).padStart(6, '0')}`;
      this.db.insertWorkOrder({
        no, year, seq: info.next, machineId: f.machineId ?? null, codeKey: product.codeKey, stockCode: product.stockCode,
        lineId: line?.id ?? null, docNo: line?.docNo ?? '', custOrderNo: line?.custOrderNo ?? '', customer: line?.customer ?? '',
        // Mamul adi: siparis satirindan aciliyorsa o SATIRIN (Mikro'dan taze gelen) adi tercih edilir - urun kartinin adi
        // bayatlamis olabilir (gercek ornek: kart "PIRINC SOMUN G1 SW37..." tutuyordu, siparis satiri "1050100107 1235-963
        // PIRINC SOMUN G1 SW37..." idi, musteri kodlari eksik basiliyordu). Siparissiz acilista kart adina dusulur.
        targetQty: f.targetQty, dueDate, sampleQty: f.sampleQty ?? null, productName: line?.itemName || product.name, customerCode: product.customerCode,
        ...snap, usedMaterial: f.usedMaterial ?? null, gkkReportNo: f.gkkReportNo ?? null,
        firstApprovalNo: f.firstApprovalNo ?? null, measuredNetKg: f.measuredNetKg ?? null, measuredCycleSec: f.measuredCycleSec ?? null, note: f.note ?? null, now, by,
      });
      this.#inheritProductData(no, product.codeKey, product, { by, now });
      this.db.addWorkOrderEvent(no, 'olusturuldu', `${product.stockCode} · ${f.targetQty} adet · ${f.machineId ?? 'tezgah atanmadı (başlatırken seçilir)'}`, { by, now });
      return no;
    });
    return { ...this.#woView(this.db.getWorkOrder(created)), warnings };
  }

  /**
   * Yeni is emrine urun verisi devri: olcu plani (urun kartindaki kalici plan ile ayni kodun en son duzenlenen is
   * emri plani arasindan DAHA YENI olan kopyalanir) ve teknik resimler (dosya kopyalanmaz, baglanir).
   * `product` null olabilir (urun karti olmayan numune).
   */
  #inheritProductData(no, codeKey, product, { by, now }) {
    const fromCard = product?.measurePlan?.length > 0 ? { plan: JSON.stringify(product.measurePlan), at: product.measurePlanAt ?? 0 } : null;
    const fromOrder = this.db.latestMeasurePlan(codeKey);
    const last = fromCard && (!fromOrder || fromCard.at >= fromOrder.at) ? fromCard : fromOrder;
    if (last) this.db.updateWorkOrder(no, { measure_plan: last.plan, measure_plan_at: last.at }, { by, now });
    this.quality.inheritDrawings(no, codeKey, { by, now });
  }

  /* --------------------------------------------------------- numune is emri */

  /** "Numune formu başlat…" listesi (bkz. SampleTracking.openForShop). */
  shopSamples(query = {}) {
    return this.samples.openForShop(query);
  }

  /**
   * Numune formunu tezgahta baslatir: numune isaretli GERCEK bir is emri acilir (ya da planlandida kalmis olani
   * yeniden kullanilir) ve normal baslatma kurallariyla uretime alinir. `createWorkOrder` BILEREK kullanilmaz:
   * o Mikro'da hammadde rezerve eder, numunede bu hic olmamali. Hepsi tek islemde: baslatilamazsa iz kalmaz.
   * @param {number} sampleId
   * @param {{machineId?: string, targetQty?: number, person?: string, startAt?: number|string}} [input]
   */
  startSampleWorkOrder(sampleId, input = {}, { by = null, now = Date.now() } = {}) {
    const sample = this.samples.get(sampleId);
    if (sample.status !== 'bekliyor') {
      throw new PlanningError(
        `${sample.code} numaralı numune formu ${sample.status === 'onaylandi' ? 'onaylanmış' : 'reddedilmiş'}: yalnız karar bekleyen numune başlatılabilir.`,
        409, 'bad-status',
      );
    }
    const orders = this.db.sampleWorkOrders(sample.id);
    const busy = orders.find((o) => o.status === 'uretimde' || o.status === 'duraklatildi');
    if (busy) {
      throw new PlanningError(
        `Bu numune ${busy.no} numaralı iş emrinde ${busy.status === 'uretimde' ? 'zaten üretimde' : 'duraklatılmış: "Devam ettir" ile sürdürün'}.`,
        409, 'sample-in-production',
      );
    }
    if (!input.machineId) throw new PlanningError('Tezgah seçilmedi: numuneyi başlatırken tezgahı seçin.', 400, 'no-machine');
    const machineId = this.#machine(input.machineId);
    const { targetQty } = this.#woFields({ targetQty: input.targetQty });
    const reuse = orders.find((o) => o.status === 'planlandi') ?? null;

    const { no, warnings } = this.db.tx(() => {
      const woNo = reuse ? reuse.no : this.#insertSampleWorkOrder(sample, { machineId, targetQty, by, now });
      if (reuse && reuse.targetQty !== targetQty) {
        this.db.updateWorkOrder(woNo, { target_qty: targetQty }, { by, now });
        this.db.addWorkOrderEvent(woNo, 'guncellendi', `hedef adet: ${reuse.targetQty} → ${targetQty}`, { by, now });
      }
      this.#attachSampleDrawings(woNo, sample.id, { by, now });
      const plan = this.#planStart(this.#get(woNo), { machineId, startAt: input.startAt, person: input.person }, now);
      this.#applyStart(plan, { by, now });
      this.samples.setMachine(sample.id, machineId, { by, now });
      return { no: woNo, warnings: plan.warnings };
    });
    return { ...this.getWorkOrder(no, { now }), warnings };
  }

  /** Numune is emri satiri (cagiran islem icindedir). Degerler once numune formundan, yoksa urun kartindan. @returns {string} is emri no */
  #insertSampleWorkOrder(sample, { machineId, targetQty, by, now }) {
    const stockCode = sample.stockCode || `NUMUNE-${sample.code}`;
    const codeKey = foldTr(stockCode);
    const product = this.db.getProduct(codeKey) ?? null;
    const netKg = sample.sampleNetG > 0 ? sample.sampleNetG / 1000 : product?.netKg ?? null;
    let grossKg = product?.grossKg ?? null;
    // urun kartinin brutu olculen numune netinden kucukse tutarsiz: baslatma reddedilmez, brut bos birakilir
    if (netKg != null && grossKg != null && netKg > grossKg + 1e-9) grossKg = null;

    const year = new Date(now).getFullYear();
    const seq = this.db.nextSampleSeq(year);
    const no = `${year}${String(seq).padStart(6, '0')}`;
    this.db.insertWorkOrder({
      no, year, seq, machineId, codeKey, stockCode, targetQty,
      productName: product?.name || `Numune · ${sample.customer}`, customer: sample.customer,
      customerCode: sample.customerCode || product?.customerCode || null,
      material: sample.material || product?.material || null, altMaterial: sample.altMaterial || product?.altMaterial || null,
      lengthMm: sample.lengthMm ?? product?.lengthMm ?? null, netKg, grossKg,
      plannedSec: sample.productionSec ?? product?.plannedSec ?? null, gkkReportNo: sample.gkkReportNo,
      note: `Numune formu ${sample.code} · ${sample.customer}`.slice(0, 500),
      sampleId: sample.id, sampleCode: sample.code, now, by,
    });
    this.#inheritProductData(no, codeKey, product, { by, now });
    this.db.addWorkOrderEvent(no, 'olusturuldu', `Numune formu ${sample.code} · ${stockCode} · ${targetQty} adet · ${machineId}`, { by, now });
    return no;
  }

  /** Numune formuna yuklenen teknik resimleri is emrine baglar (ayni icerik ikinci kez eklenmez). */
  #attachSampleDrawings(woNo, sampleId, { by, now }) {
    const have = new Set(this.quality.db.drawingsOfWo(woNo).map((d) => d.sha));
    for (const d of this.samples.drawingLinks(sampleId)) {
      if (have.has(d.sha)) continue;
      this.quality.db.linkDrawing(woNo, d, { by, now });
      have.add(d.sha);
    }
  }

  #get(no) {
    const w = this.db.getWorkOrder(String(no));
    if (!w) throw new PlanningError(`İş emri bulunamadı: ${no}`, 404);
    return w;
  }

  /** Zaman girdisi (ms ya da yerel 'yyyy-aa-ggTss:dd'); bos -> null. Gelecekte olamaz, en fazla maxAgeMs geriye alinabilir. */
  #instant(value, now, label, maxAgeMs = 72 * 3_600_000) {
    if (value === undefined || value === null || value === '') return null;
    const ms = typeof value === 'number' ? value : Date.parse(String(value));
    if (!Number.isFinite(ms)) throw new PlanningError(`${label} geçerli bir tarih-saat olmalı.`);
    if (ms > now + 60_000) throw new PlanningError(`${label} gelecekte olamaz.`);
    if (ms < now - maxAgeMs) throw new PlanningError(`${label} en fazla ${Math.round(maxAgeMs / 3_600_000)} saat geriye alınabilir.`);
    return ms;
  }

  /**
   * Gerceklesen uretim: uretimde -> canli; duraklatildi -> duraklama anina kadarki (duraklamalar haric) dondurulmus
   * gorunum (tezgah bu is emri icin calismiyor, canli/eta yok); bitti / uretimdeyken iptal -> kapanista DONDURULMUS
   * sonuc. Baslamamissa null.
   */
  #progressOf(w, now = Date.now()) {
    if (w.startedAt == null) return null;
    if (w.status === 'duraklatildi') {
      const r = this.#frozenResult(w, w.startedAt, now, now);
      return {
        ...r, uncarded: this.#uncardedQty(w, w.pauses.at(-1)?.from ?? now, now), open: false, frozen: false, paused: true, eta: null, overdue: false, live: null,
        remaining: Math.max(0, w.targetQty - r.produced), overBy: Math.max(0, r.produced - w.targetQty),
        pct: w.targetQty > 0 ? Math.round((r.produced / w.targetQty) * 1000) / 10 : null,
      };
    }
    if (w.status !== 'uretimde') {
      const r = w.result;
      if (!r) return null;
      return {
        ...r, open: false, frozen: true, eta: null, overdue: false, live: null,
        remaining: Math.max(0, w.targetQty - r.produced), overBy: Math.max(0, r.produced - w.targetQty),
        pct: w.targetQty > 0 ? Math.round((r.produced / w.targetQty) * 1000) / 10 : null,
      };
    }
    return { ...this.#compute(w, w.startedAt, now, true, now), frozen: false };
  }

  /**
   * Is emrine AIT uretim olaylari ([from,to]): adet sayan her yer buradan gecer. Duraklama araliklari cikarilir
   * (excludePauses); is emri tezgah degistirdiyse her tezgah yalniz kendi doneminde okunur (olaya machineId eklenir).
   */
  orderEvents(w, from, to, now = Date.now()) {
    const stints = machineStints(w);
    if (stints.length <= 1) return excludePauses(this.productionEvents(w.machineId, from, to), w.pauses, now);
    const events = stints.flatMap((s) => {
      const a = Math.max(from, s.from);
      const b = Math.min(to, s.to ?? to);
      return b < a ? [] : this.productionEvents(s.machineId, a, b).map((e) => ({ ...e, machineId: s.machineId }));
    });
    return excludePauses(events, w.pauses, now);
  }

  #compute(w, from, to, open, now) {
    const events = this.orderEvents(w, from, to, now);
    const result = computeProgress({
      wo: w, events, programMap: this.db.getProgramMap(),
      hasMapping: this.db.programsOfProduct(w.codeKey).length > 0, from, to, open, now, live: open ? this.liveMachine(w.machineId) : null,
    });
    const stints = machineStints(w);
    if (stints.length > 1) {
      result.byMachine = [...new Set(stints.map((s) => s.machineId))].map((machineId) => ({
        machineId, qty: events.filter((e) => !e.suspect && e.machineId === machineId).reduce((a, e) => a + e.qty, 0),
      }));
    }
    return result;
  }

  /** Son tezgah doneminde, son karttan sonra sayilip henuz karta baglanmamis adet (`to`ya kadar). */
  #uncardedQty(w, to, now) {
    const last = [...this.db.cratesOfWo(w.no)].reverse().find((c) => c.closedAt != null);
    const from = Math.max(last?.closedAt ?? w.startedAt, machineStints(w).at(-1).from);
    return to > from ? this.#countBetween(w, from, to, now).qty : 0;
  }

  /**
   * `product-depot.js`'in GUNLUK sweep'i (ve benzer ic kullanim) icin: bir is emrinin [from,to] penceresinde
   * SAYILAN (suspect/duraklama HARIC) uretilen adet - `#compute`'un ayni cekirdegi (orderEvents),
   * ama `getWorkOrder()`'i (ve onun tetikledigi digerlerini, `productDepot.statusFor()` dahil) COGIRMADAN,
   * SONSUZ DONGUYE girmeden kullanilabilir tek bir sayi doner (`computeProgress()`'in vardiya/cevrim/program
   * kirilimlarina gerek yok, yalniz toplam adet).
   */
  producedQtyBetween(w, from, to, now = Date.now()) {
    const events = this.orderEvents(w, from, to, now);
    return events.filter((e) => !e.suspect).reduce((a, e) => a + e.qty, 0);
  }

  /** Kapanista dondurulacak sonuc (canli alanlar ve tahmin disarida). */
  #frozenResult(w, from, to, now) {
    const { eta, overdue, live, remaining, pct, overBy, ...core } = this.#compute(w, from, to, false, now);
    return core;
  }

  /**
   * İş emri formu (ön sayfa) + varsa teknik resimler (arka sayfalar) TEK PDF'te: ekranda gösterilen ve tek yazdırma işinde basılan dosya.
   * @returns {Buffer}
   */
  workOrderPrintPdf(no, { now = Date.now() } = {}) {
    const w = this.getWorkOrder(no, { now });
    const form = buildWorkOrderFormPdf(w, { now });
    const merged = this.quality.mergedDrawings(w.no);
    if (!merged) return form;
    try { return mergePdfs([form, merged.buffer]); } catch (err) {
      if (err instanceof PdfError) throw new PlanningError(`Form ve çizimler birleştirilemedi: ${err.message}`, 422, 'merge-failed');
      throw err;
    }
  }

  /** @param {{now?: number}} [o] now: canli uretimin hesaplandigi an (testler sabitler) */
  getWorkOrder(no, { now = Date.now() } = {}) {
    const w = this.#get(no);
    const progress = this.#progressOf(w, now);
    const packing = this.packing.forWorkOrder(w.no);
    // biten + paketleme satiri olan is emrinde GERCEK tuketim gosterilir (F); diger her durumda teorik (sayac x brut).
    const c = w.status === 'bitti' && packing.rows > 0 ? realConsumptionOf(w, packing, progress ? progress.produced : null) : consumptionOf(w, progress ? progress.produced : null);
    return {
      ...this.#woView(w),
      progress,
      crates: this.#cratesSummary(w, progress, now),
      // hammadde sarfiyati (D/F): alan adi `material` is emrinin kendi hammadde metni oldugu icin `consumption`
      consumption: { ...c, fis: this.#fisOf(w) },
      // bitmis urun depo akisi (Merkez<->Gecici, Mikro): product-depot.js statusFor() getWorkOrder()'i TEKRAR CAGIRMAZ (sonsuz donguyu onlemek icin ham satirdan okur).
      // depot.bitis.pendingQuarantine zaten "karantinada bekleyen" sayisini tasir; burada yalniz quarantineDepot'a
      // OZEL olan "uretimdeyken OK cikip ertelenmis, Mikroya henuz gonderilmemis" miktar eklenir (ayni sebeple: sonsuz donguyu onlemek icin quarantineDepot de ham satirdan okur).
      depot: this.productDepot.statusFor(w.no, { now }),
      karantina: { pendingOk: this.quarantineDepot.pendingOkForWorkOrder(w.no) },
      // kart basma penceresindeki "ek islem" onerisi: bu urunun gecmis kartlarinda yikama/kurutma/tavlama'ya GIDECEK isaretlenmis mi (bkz. cardStepDefaultsFor).
      cardStepDefaults: this.db.cardStepDefaultsFor(w.codeKey),
      reservation: this.db.getReservation(w.no),
      events: this.db.workOrderEvents(w.no),
      line: w.lineId == null ? null : this.db.getLine(w.lineId),
      drawings: this.quality.listDrawings(w.no),
      approvals: this.quality.approvalsOfWo(w.no),
      gkkCheck: this.#gkkCheckOf(w),
      packing,
      // Ikinci gecis (tak-cikar, second-pass.js): yalniz BITMIS is emrinde anlamli, ama her zaman listelenir
      // (liste bossa [] doner) - gecmis kayitlar (iptal/tamamlanan) da gorulsun diye.
      secondPasses: this.secondPass.listForOrder(w.no, { now }),
    };
  }

  listWorkOrders(query, { now = Date.now() } = {}) {
    const r = this.db.listWorkOrders(query);
    return {
      total: r.total,
      items: r.items.map((w) => {
        const p = this.#progressOf(w, now);
        return { ...this.#woView(w), produced: p ? p.produced : null, pct: p ? p.pct : null };
      }),
    };
  }

  /** Alan degisikliklerini sutunlara ve okunur gecmis metnine cevirir (guncelleme ve baslatma ortak). */
  #diffFields(cur, f) {
    const COLS = {
      machineId: 'machine_id', targetQty: 'target_qty', dueDate: 'due_date', sampleQty: 'sample_qty', note: 'note', usedMaterial: 'used_material',
      gkkReportNo: 'gkk_report_no', firstApprovalNo: 'first_approval_no', measuredNetKg: 'measured_net_kg', measuredCycleSec: 'measured_cycle_sec',
      material: 'material', altMaterial: 'alt_material', lengthMm: 'length_mm', netKg: 'net_kg', grossKg: 'gross_kg', plannedSec: 'planned_sec',
    };
    // Gecmis kaydi okunur olsun: Turkce alan adi, agirliklar gram
    const LABEL = {
      machineId: 'tezgah', targetQty: 'hedef adet', dueDate: 'termin', sampleQty: 'numune adedi', note: 'açıklama', usedMaterial: 'kullanılan hammadde',
      gkkReportNo: 'GKK rapor no', firstApprovalNo: 'ilk onay rapor no', measuredNetKg: 'ölçülen net gramaj (g)', measuredCycleSec: 'ölçülen üretim süresi (sn)',
      material: 'hammadde', altMaterial: 'alternatif hammadde', lengthMm: 'tam boy (mm)', netKg: 'net ağırlık (g)', grossKg: 'brüt ağırlık (g)', plannedSec: 'planlanan çevrim (sn)',
    };
    const KG = new Set(['measuredNetKg', 'netKg', 'grossKg']);
    const show = (k, v) => {
      if (v === null || v === undefined || v === '') return '—';
      if (KG.has(k)) return String(Number((v * 1000).toFixed(4)));
      if (k === 'dueDate') return new Date(v).toLocaleDateString('tr-TR');
      return String(v);
    };
    const cols = {};
    const changed = [];
    for (const [k, v] of Object.entries(f)) {
      if ((cur[k] ?? null) === (v ?? null)) continue;
      cols[COLS[k]] = v;
      changed.push(`${LABEL[k] ?? k}: ${show(k, cur[k])} → ${show(k, v)}`);
    }
    return { cols, changed };
  }

  /** Is emrinin GKK numarasi listede duruyor mu, hammaddesinin guncel numarasi ne (bkz. quality.js#gkkCheck). */
  #gkkCheckOf(w) {
    return this.quality.gkkCheck({ reportNo: w.gkkReportNo, erpMaterial: w.usedMaterial ?? w.material, stockCode: w.stockCode });
  }

  /**
   * Acik is emrine YENI yazilan GKK numarasi listeden silinmis/eskiyse ve hammaddenin guncel numarasi varsa reddedilir (2026-12-29: ustalar
   * eski kagittaki numarayi elle yaziyordu). Listede hic karsiligi olmayan hammaddede uretimi durdurmamak icin serbesttir; biten is emrinin
   * gecmis kaydi da duzeltilebilir kalir.
   */
  #assertGkk(cur, next) {
    if (!next.gkkReportNo || next.gkkReportNo === cur.gkkReportNo || cur.status === 'bitti') return;
    const { known, current } = this.#gkkCheckOf(next);
    if (!known && current) {
      throw new PlanningError(`${next.gkkReportNo} GKK listesinde yok. Bu hammaddenin güncel numarası ${current}: onu yazın ya da "Listeden seç…" ile seçin.`, 409, 'gkk-unknown');
    }
  }

  /**
   * Operatorun (Tezgah basi) is emrinde DUZENLEYEBILDIGI alanlar: ilk parca yapildiktan sonra belli olan degerler (ilk onay rapor no, olculen net gramaj,
   * GKK rapor no) ile kullanilan hammadde ve aciklama. Planlama alanlari (hedef, hammadde kodu, agirlik, sure...) yoneticiye ozeldir.
   * Gecmise "guncellendi" olarak yazilir (kim, hangi alan, eski -> yeni).
   */
  updateWorkOrderFields(no, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status === 'iptal') throw new PlanningError('İptal edilmiş iş emri değiştirilemez.', 409, 'cancelled');
    const bad = Object.keys(input).filter((k) => !OPERATOR_EDIT_FIELDS.has(k));
    if (bad.length > 0) throw new PlanningError(`Bu alanlar buradan değiştirilemez: ${bad.join(', ')}.`, 403);
    return this.updateWorkOrder(no, input, { by, now });
  }

  /** Planlandi / uretimde / bitti durumundaki is emrini gunceller (iptal edilmis degistirilemez). Baslamis is emrinin tezgahi degismez. */
  updateWorkOrder(no, input, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status === 'iptal') throw new PlanningError('İptal edilmiş iş emri değiştirilemez.', 409, 'cancelled');
    const f = this.#woFields(input);
    if (f.machineId !== undefined && f.machineId !== cur.machineId && cur.status !== 'planlandi') {
      throw new PlanningError('Üretime başlamış iş emrinin tezgahı değiştirilemez (adet o tezgahın sayacından sayılıyor).', 409, 'machine-locked');
    }
    const next = { ...cur, ...f };
    this.#checkWeights({ netKg: next.netKg, grossKg: next.grossKg });
    if (next.sampleQty != null && next.sampleQty > next.targetQty) throw new PlanningError('Numune adedi hedef adetten büyük olamaz.');
    this.#assertGkk(cur, next);

    const { cols, changed } = this.#diffFields(cur, f);
    if (changed.length > 0) {
      this.db.tx(() => {
        this.db.updateWorkOrder(cur.no, cols, { by, now });
        this.db.addWorkOrderEvent(cur.no, 'guncellendi', changed.join('; ').slice(0, 500), { by, now });
      });
    }
    return this.getWorkOrder(cur.no, { now });
  }

  /**
   * Uretime baslat ("bu tezgahta baslatiyorum"). Tezgah verilmezse is emrindeki; ayni tezgahta baska uretimde is emri varsa 409;
   * baslangic zamani (varsayilan simdi, en fazla 72 saat geriye) baska bir is emrinin penceresiyle cakisamaz.
   * `fields`: ayni anda girilen is emri alanlari (gercek hammadde, GK no, ilk onay no ...; guncellemedeki kurallarla).
   * @param {{machineId?: string, startAt?: number|string, person?: string, fields?: object}} [input]
   */
  startWorkOrder(no, input = {}, { by = null, now = Date.now() } = {}) {
    const plan = this.#planStart(this.#get(no), input, now);
    this.db.tx(() => this.#applyStart(plan, { by, now }));
    return { ...this.getWorkOrder(plan.cur.no, { now }), warnings: plan.warnings };
  }

  /** Baslatmanin butun denetimleri (yazmaz). Numune baslatma da ayni kurallardan gecer. */
  #planStart(cur, input, now) {
    if (cur.status !== 'planlandi') {
      throw new PlanningError(cur.status === 'uretimde' ? 'Bu iş emri zaten üretimde.' : cur.status === 'bitti' ? 'Bu iş emri bitmiş.' : 'İptal edilmiş iş emri başlatılamaz.', 409, 'bad-status');
    }
    const f = this.#woFields(Object.fromEntries(Object.entries(input.fields ?? {}).filter(([k]) => k !== 'machineId')));
    const machineId = input.machineId ? this.#machine(input.machineId) : cur.machineId;
    if (!machineId) throw new PlanningError('Tezgah seçilmedi: üretime başlatırken tezgahı seçin.', 400, 'no-machine');
    const startAt = this.#instant(input.startAt, now, 'Başlangıç zamanı') ?? now;
    const person = text(input.person, 'Yapan kişi', 60);
    const next = { ...cur, ...f };
    this.#checkWeights({ netKg: next.netKg, grossKg: next.grossKg });
    if (next.sampleQty != null && next.sampleQty > next.targetQty) throw new PlanningError('Numune adedi hedef adetten büyük olamaz.');
    this.#assertGkk(cur, next);

    for (const o of this.db.machineWindows(machineId, cur.no)) {
      if (o.status === 'uretimde') throw new PlanningError(`${machineId} tezgahında ${o.no} numaralı iş emri üretimde. Önce onu bitirin.`, 409, 'machine-busy');
      if (o.finishedAt > startAt) {
        throw new PlanningError(`${machineId} tezgahında ${o.no} numaralı iş emri ${fmtTime(o.startedAt)} – ${fmtTime(o.finishedAt)} arasında çalışmış: başlangıç zamanı bitişinden sonra olmalı.`, 409, 'overlap');
      }
    }
    // Ikinci gecis (tak-cikar) acikken o tezgahta yeni bir is emri BASLATILAMAZ: ikisi de ayni ham telemetri
    // sayacini okur, karisir (bkz. second-pass.js).
    const openSecondPass = this.secondPass.openOnMachine(machineId);
    if (openSecondPass) {
      throw new PlanningError(`${machineId} tezgahında ${openSecondPass.woNo} numaralı iş emrinin ikinci geçişi açık: önce onu tamamlayın ya da iptal edin.`, 409, 'machine-busy');
    }

    const live = Math.abs(now - startAt) <= 120_000 ? this.liveMachine(machineId) : null;
    const startTotal = live?.connected && Number.isInteger(live.partTotal) ? live.partTotal : null;
    const { cols, changed } = this.#diffFields(cur, f);

    const warnings = [];
    const liveNow = this.liveMachine(machineId);
    const hasMapping = this.db.programsOfProduct(cur.codeKey).length > 0;
    if (liveNow == null) warnings.push(`${machineId} için telemetri verisi yok: adet sayılamaz.`);
    else if (!liveNow.connected) warnings.push(`${machineId} tezgahından şu an veri gelmiyor: sayım, veri gelince (kopukluktan sonra) tamamlanır.`);
    if (!hasMapping) warnings.push('Bu ürün için program eşlemesi yok: adet tezgah ve zamana göre sayılır, program doğrulanamaz.');
    else if (liveNow?.connected && liveNow.program) {
      const m = this.db.getProgramMap().get(programKey(liveNow.program));
      if (m && m.codeKey !== cur.codeKey) warnings.push(`Tezgahta şu an başka ürüne eşli program çalışıyor (${liveNow.program} → ${m.stockCode}).`);
    }
    return { cur, next, machineId, startAt, person, startTotal, cols, changed, warnings };
  }

  /** Planlanan baslatmayi yazar; cagiran bir islem (tx) icinde olmalidir. */
  #applyStart({ cur, next, machineId, startAt, person, startTotal, cols, changed, warnings }, { by, now }) {
    this.db.updateWorkOrder(cur.no, {
      ...cols, status: 'uretimde', machine_id: machineId, started_at: startAt, started_by: by, started_person: person, start_total: startTotal,
    }, { by, now });
    const parts = [machineId];
    if (cur.machineId && machineId !== cur.machineId) parts.push(`tezgah ${cur.machineId} → ${machineId}`);
    if (person) parts.push(person);
    if (startAt !== now) parts.push(`başlangıç ${fmtTime(startAt)}`);
    if (startTotal != null) parts.push(`sayaç ${startTotal}`);
    this.db.addWorkOrderEvent(cur.no, 'baslatildi', parts.join(' · '), { by, now });
    if (changed.length > 0) this.db.addWorkOrderEvent(cur.no, 'guncellendi', changed.join('; ').slice(0, 500), { by, now });

    // Hammadde rezervasyonu (F): uretime baslayinca hedef adet x brut gramaj kadar "ayrilir" (bir kez, dondurulur).
    if (cur.sampleId != null) return; // numune: hammadde ayrilmaz
    const matText = next.usedMaterial ?? next.material;
    if (next.grossKg != null && next.grossKg > 0 && matText) {
      const kg = reservedKgOf(next.targetQty, next.grossKg);
      if (this.db.createReservation(cur.no, { materialKey: materialKey(matText), material: matText, reservedKg: kg }, { by, now })) {
        this.db.addWorkOrderEvent(cur.no, 'hammadde-ayrildi', `${kg} kg · ${matText}`, { by, now });
      }
    } else {
      warnings.push(next.grossKg != null && next.grossKg > 0 ? 'Hammadde kodu yok: hammadde ayrılmadı.' : 'Brüt ağırlık bilinmiyor: hammadde ayrılmadı.');
    }
  }

  /**
   * Duraklat (ara verme, 2026-12-07 kullanici istegi: acil bir siparis gelince buyuk bir is emrini askiya alip
   * tezgahi ona ayirmak, sonra geri donmek). Yalniz UretIMDE'den: tezgah/baslangic DEGISMEZ (bu ozellikte farkli
   * tezgaha tasima YOK - o "Tezgahi duzelt"in isi), yalniz tezgah machineWindows'tan DUSER (status artik
   * 'uretimde'/'bitti' degil) ve baska bir is emrine ACILIR. Duraklama araligi `pauses`'a eklenir; bu araliktaki
   * olaylar (#compute -> excludePauses) HEM bu is emrinin sayimindan HEM verimlilik hesabindan cikarilir, yoksa
   * tezgahin o arada urettigi (acil isin) adedi/suresi bu is emrine de sayilir. Acik kasa varsa otomatik kapanir
   * (reassignMachine/finishWorkOrder'daki AYNI desen): tezgahin sayaci artik baska bir is emrine ait olacak.
   * @param {{note?: string}} [input]
   */
  pauseWorkOrder(no, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status !== 'uretimde') {
      throw new PlanningError(
        cur.status === 'duraklatildi' ? 'Bu iş emri zaten duraklatılmış.'
          : cur.status === 'planlandi' ? 'Bu iş emri henüz başlatılmadı.'
            : cur.status === 'bitti' ? 'Bu iş emri bitmiş.' : 'İptal edilmiş iş emri duraklatılamaz.',
        409, 'bad-status',
      );
    }
    const note = text(input.note, 'Not', 300);

    const warnings = [];
    this.db.tx(() => {
      const openCrate = this.db.openCrateOfWo(cur.no);
      if (openCrate) {
        this.#closeCrateRow(openCrate, { by, person: null, to: now, now, auto: true });
        warnings.push('Açık kasa, duraklatılırken tezgahın o anki sayacıyla otomatik kapatıldı; devam edince "Yeni kasa aç" ile sürdürün.');
      }
      const soFar = this.#frozenResult(cur, cur.startedAt, now, now);
      const pauses = [...cur.pauses, { from: now, to: null, by, reason: note }];
      this.db.updateWorkOrder(cur.no, { status: 'duraklatildi', pauses_json: JSON.stringify(pauses) }, { by, now });
      this.db.addWorkOrderEvent(cur.no, 'duraklatildi', `${soFar.produced} adet şu ana kadar${note ? ` · ${note}` : ''}`, { by, now });
    });
    return { ...this.getWorkOrder(cur.no, { now }), warnings };
  }

  /**
   * Devam ettir: duraklatilmis is emrini ayni ya da BASKA bir tezgahta yeniden uretime alir. Tezgah degisirse
   * kapanan duraklamaya movedFrom/movedTo yazilir: eski tezgahta sayilan adet korunur, sonrasi yeni tezgahtan
   * sayilir. `startWorkOrder`'daki tezgah-mesguliyet/ikinci-gecis kontrolu HEDEF tezgahta tekrar edilir.
   * @param {{machineId?: string, resumeAt?: number|string, person?: string}} [input]
   */
  resumeWorkOrder(no, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status !== 'duraklatildi') {
      throw new PlanningError(
        cur.status === 'uretimde' ? 'Bu iş emri zaten üretimde.'
          : cur.status === 'planlandi' ? 'Bu iş emri henüz başlatılmadı.'
            : cur.status === 'bitti' ? 'Bu iş emri bitmiş.' : 'İptal edilmiş iş emri devam ettirilemez.',
        409, 'bad-status',
      );
    }
    const last = cur.pauses.at(-1);
    if (!last || last.to != null) throw new PlanningError('Bu iş emrinde açık bir duraklama bulunamadı.', 409, 'no-pause');
    const resumeAt = this.#instant(input.resumeAt, now, 'Devam zamanı') ?? now;
    if (resumeAt <= last.from) throw new PlanningError('Devam zamanı, duraklatma anından sonra olmalı.');
    const person = text(input.person, 'Yapan kişi', 60);
    const machineId = input.machineId ? this.#machine(input.machineId) : cur.machineId;
    const moving = machineId !== cur.machineId;

    for (const o of this.db.machineWindows(machineId, cur.no)) {
      if (o.status === 'uretimde') throw new PlanningError(`${machineId} tezgahında ${o.no} numaralı iş emri üretimde. Önce onu bitirin.`, 409, 'machine-busy');
      if (o.finishedAt > resumeAt) {
        throw new PlanningError(`${machineId} tezgahında ${o.no} numaralı iş emri ${fmtTime(o.startedAt)} – ${fmtTime(o.finishedAt)} arasında çalışmış: devam zamanı bitişinden sonra olmalı.`, 409, 'overlap');
      }
    }
    const openSecondPass = this.secondPass.openOnMachine(machineId);
    if (openSecondPass) {
      throw new PlanningError(`${machineId} tezgahında ${openSecondPass.woNo} numaralı iş emrinin ikinci geçişi açık: önce onu tamamlayın ya da iptal edin.`, 409, 'machine-busy');
    }

    const warnings = [];
    const liveNow = this.liveMachine(machineId);
    if (liveNow == null) warnings.push(`${machineId} için telemetri verisi yok: adet sayılamaz.`);
    else if (!liveNow.connected) warnings.push(`${machineId} tezgahından şu an veri gelmiyor: sayım, veri gelince (kopukluktan sonra) tamamlanır.`);

    let oldQty = 0;
    let startTotal = null;
    if (moving) {
      const soFar = this.#frozenResult(cur, cur.startedAt, now, now);
      oldQty = soFar.byMachine?.find((x) => x.machineId === cur.machineId)?.qty ?? soFar.produced;
      const live = Math.abs(now - resumeAt) <= 120_000 ? liveNow : null;
      startTotal = live?.connected && Number.isInteger(live.partTotal) ? live.partTotal : null;
      if (liveNow?.connected && liveNow.program) {
        const m = this.db.getProgramMap().get(programKey(liveNow.program));
        if (m && m.codeKey !== cur.codeKey) warnings.push(`Tezgahta şu an başka ürüne eşli program çalışıyor (${liveNow.program} → ${m.stockCode}).`);
      }
      const uncarded = this.#uncardedQty(cur, last.from, now);
      if (uncarded > 0) warnings.push(`${cur.machineId}'de kartı basılmamış ${uncarded} adet var: o kasa için ürün tanıtım kartı artık bu tezgah numarasıyla basılamaz.`);
    }

    this.db.tx(() => {
      const move = moving ? { movedFrom: cur.machineId, movedTo: machineId } : {};
      const pauses = cur.pauses.slice(0, -1).concat([{ ...last, to: resumeAt, resumedBy: by, ...move }]);
      this.db.updateWorkOrder(cur.no, {
        status: 'uretimde', pauses_json: JSON.stringify(pauses), ...(moving ? { machine_id: machineId, start_total: startTotal } : {}),
      }, { by, now });
      if (moving && cur.sampleId != null) this.samples.setMachine(cur.sampleId, machineId, { by, now });
      const parts = [];
      if (moving) parts.push(`${cur.machineId} → ${machineId} (${cur.machineId}'deki ${oldQty} adet korundu)`);
      if (person) parts.push(person);
      if (resumeAt !== now) parts.push(`devam ${fmtTime(resumeAt)}`);
      this.db.addWorkOrderEvent(cur.no, 'devam-ettirildi', parts.length ? parts.join(' · ') : null, { by, now });
    });
    return { ...this.getWorkOrder(cur.no, { now }), warnings };
  }

  /**
   * Yanlislikla yanlis tezgaha baslatilmis/baglanmis is emrini DOGRU tezgaha tasir. Yalniz UretIMDE durumundaki
   * is emri icin: planlandi durumundaki is emrinde tezgah zaten normal duzenlemeden (updateWorkOrder) degisir.
   * Eski tezgahtaki sayim bu ana kadar olan adet BU IS EMRINE YAZILMAZ (yanlis tezgaha bagliyken sayilanlar
   * gecersiz); yeni tezgahta sayim SIMDIDEN yeniden baslar. Fiziken yanlis tezgahta uretim olmussa bu is emrine
   * yansimaz; uyari olarak bildirilir. @param {{machineId: string}} input
   */
  reassignMachine(no, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status !== 'uretimde') {
      throw new PlanningError(
        cur.status === 'planlandi' ? 'Bu iş emri henüz başlatılmadı: tezgahı "Düzenle" penceresinden değiştirin.'
          : cur.status === 'bitti' ? 'Bitmiş iş emrinde tezgah düzeltilemez: önce "Üretime geri al" kullanın.'
            : 'İptal edilmiş iş emride tezgah düzeltilemez.',
        409, 'bad-status',
      );
    }
    const machineId = this.#machine(input.machineId);
    if (machineId === cur.machineId) throw new PlanningError('Bu zaten iş emrinin tezgahı.', 400);
    for (const o of this.db.machineWindows(machineId, cur.no)) {
      if (o.status === 'uretimde') throw new PlanningError(`${machineId} tezgahında ${o.no} numaralı iş emri üretimde. Önce onu bitirin.`, 409, 'machine-busy');
      if (o.finishedAt > now) throw new PlanningError(`${machineId} tezgahında ${o.no} numaralı iş emri bu aralıkta çalışmış: tezgah düzeltilemez.`, 409, 'overlap');
    }

    // Is emri daha once tezgah degistirdiyse yalniz SON donem yanlistir: oncekiler korunur.
    const stints = machineStints(cur);
    const moved = stints.length > 1;
    const warnings = [];
    const lost = this.producedQtyBetween(cur, stints.at(-1).from, now, now);
    if (lost > 0) {
      warnings.push(`${cur.machineId} tezgahında bu iş emrine az önce ${lost} adet sayılmıştı; tezgah düzeltilince bu adet KAYBOLUR (yeni tezgahta sayım sıfırdan başlar).`);
    }
    const openCrate = this.db.openCrateOfWo(cur.no);
    if (openCrate) {
      this.#closeCrateRow(openCrate, { by, person: null, to: now, now, auto: true });
      warnings.push('Açık kasa, tezgah düzeltilirken eski tezgahın sayacıyla otomatik kapatıldı; yeni tezgahta "Yeni kasa aç" ile devam edin.');
    }

    const live = this.liveMachine(machineId);
    const startTotal = live?.connected && Number.isInteger(live.partTotal) ? live.partTotal : null;
    if (live == null) warnings.push(`${machineId} için telemetri verisi yok: adet sayılamaz.`);
    else if (!live.connected) warnings.push(`${machineId} tezgahından şu an veri gelmiyor: sayım, veri gelince tamamlanır.`);

    this.db.tx(() => {
      const cols = { machine_id: machineId, start_total: startTotal };
      if (!moved) cols.started_at = now;
      else {
        const idx = cur.pauses.findLastIndex((p) => p.movedTo);
        const { movedFrom, movedTo: _old, ...entry } = cur.pauses[idx];
        const fixed = { ...entry, to: now, ...(movedFrom === machineId ? {} : { movedFrom, movedTo: machineId }) };
        cols.pauses_json = JSON.stringify([...cur.pauses.slice(0, idx), fixed]);
      }
      this.db.updateWorkOrder(cur.no, cols, { by, now });
      this.db.addWorkOrderEvent(cur.no, 'tezgah-duzeltildi', `${cur.machineId} → ${machineId} (yanlış tezgaha bağlıydı; sayım ${machineId}'te şimdiden yeniden başladı)`, { by, now });
      if (cur.sampleId != null) this.samples.setMachine(cur.sampleId, machineId, { by, now });
    });
    return { ...this.getWorkOrder(cur.no, { now }), warnings };
  }

  /**
   * Hic baslatilmamis (ya da sistemden once tamamlanmis) eski bir is emrini GERIYE DONUK, ELLE bitirir: adet
   * elle girilir, telemetriden SAYILMAZ. Yalniz `planlandi` durumunda (zaten uretimdeyse normal "Bitir" kullanilir).
   * Sonuc `source:'elle'` ile isaretlenir (ekranda rozet; gercek telemetri sonucuyla karistirilmasin).
   * @param {{qty: number, finishedAt?: number|string, note?: string}} input
   */
  finishWorkOrderManually(no, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status !== 'planlandi') {
      throw new PlanningError(
        cur.status === 'uretimde' ? 'Bu iş emri üretimde: normal "Bitir" kullanın.'
          : cur.status === 'bitti' ? 'Bu iş emri zaten bitmiş.' : 'İptal edilmiş iş emri bitirilemez.',
        409, 'bad-status',
      );
    }
    const qty = Number(input.qty);
    if (!Number.isInteger(qty) || qty < 0 || qty > 10_000_000) throw new PlanningError('Adet 0 ile 10.000.000 arasında bir tam sayı olmalı.');
    const finishedAt = this.#instant(input.finishedAt, now, 'Bitiş tarihi', 20 * 365 * 86_400_000) ?? now;
    const note = text(input.note, 'Not', 500);
    // Dondurulmus sonuc: gercek telemetri YOK (elle), bu yuzden computeProgress() CAGRILMAZ - dogrudan kurulur
    // (wo-import.js'teki eski-sistem gecisiyle AYNI sekil: vardiya/program kirilimi bilinmiyor, bos).
    const result = {
      from: finishedAt, to: finishedAt, open: false, produced: qty, approxQty: 0, suspectEvents: 0, suspectQty: 0,
      firstTs: null, lastTs: null, shifts: [], cycle: { plannedSec: cur.plannedSec ?? null, measuredAvgSec: null, measuredN: 0, intervalSec: null },
      sample: null, programs: [], warnings: [], source: 'elle', note,
    };

    const warnings = [];
    if (qty === 0) warnings.push('0 adet girildi.');
    else if (qty < cur.targetQty) warnings.push(`Hedefin altında: ${qty} / ${cur.targetQty} adet.`);
    else if (qty > cur.targetQty) warnings.push(`Hedefin üzerinde: ${qty} / ${cur.targetQty} adet.`);

    this.db.tx(() => {
      this.db.updateWorkOrder(cur.no, {
        status: 'bitti', started_at: finishedAt, started_by: by, started_person: null, start_total: null,
        finished_at: finishedAt, finished_by: by, finished_person: null, finish_total: null, result_json: JSON.stringify(result),
      }, { by, now });
      const parts = [`${qty} adet · hedef ${cur.targetQty}`, 'elle girildi'];
      if (note) parts.push(note);
      this.db.addWorkOrderEvent(cur.no, 'elle-bitirildi', parts.join(' · '), { by, now });
      if (cur.sampleId != null) this.samples.recordProduction(cur.sampleId, { qty, producedOn: finishedAt }, { by, now });
    });
    // `finishWorkOrder` ile AYNI sebep (bkz. asagidaki yorum): bu yol da `bitti` durumuna geçiyor, bu yüzden
    // üretimdeyken ertelenmiş karantina OK'ü burada da toplanmalı (2026-11-10, kod incelemesinde bulundu:
    // eskiden yalnız normal `finishWorkOrder` bu çağrıyı yapıyordu, elle bitirme hiç yapmıyordu).
    this.quarantineDepot.flushPendingOk(cur.no, { by, now }).catch(() => {});
    return { ...this.getWorkOrder(cur.no, { now }), warnings };
  }

  /** Bitir: gerceklesen uretim [baslangic, bitis] araligindan hesaplanip DONDURULUR. @param {{endAt?: number|string, person?: string}} [input] */
  finishWorkOrder(no, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status !== 'uretimde') {
      throw new PlanningError(cur.status === 'planlandi' ? 'Bu iş emri henüz başlatılmadı.' : cur.status === 'bitti' ? 'Bu iş emri zaten bitmiş.' : 'İptal edilmiş iş emri bitirilemez.', 409, 'bad-status');
    }
    const endAt = this.#instant(input.endAt, now, 'Bitiş zamanı', 400 * 86_400_000) ?? now;
    if (endAt < cur.startedAt) throw new PlanningError(`Bitiş zamanı başlangıçtan (${fmtTime(cur.startedAt)}) önce olamaz.`);
    const stints = machineStints(cur);
    if (stints.length > 1 && endAt < stints.at(-1).from) {
      throw new PlanningError(`Bu iş emri ${fmtTime(stints.at(-1).from)} itibarıyla ${cur.machineId} tezgahında sürüyor: bitiş zamanı bundan önce olamaz.`);
    }
    const person = text(input.person, 'Yapan kişi', 60);
    const result = this.#frozenResult(cur, cur.startedAt, endAt, now);
    // Elle adet (istege bagli): telemetri adedi yerine girilen adet dondurulur; sayilan adet `telemetryProduced`ta korunur.
    let manualQty = null;
    if (input.qty !== undefined && input.qty !== null && input.qty !== '') {
      manualQty = Number(input.qty);
      if (!Number.isInteger(manualQty) || manualQty < 0 || manualQty > 10_000_000) throw new PlanningError('Adet 0 ile 10.000.000 arasında bir tam sayı olmalı.');
      result.telemetryProduced = result.produced;
      result.produced = manualQty;
      result.source = 'elle-adet';
    }
    const live = Math.abs(now - endAt) <= 120_000 ? this.liveMachine(cur.machineId) : null;
    const finishTotal = live?.connected && Number.isInteger(live.partTotal) ? live.partTotal : null;

    const warnings = [];
    if (result.produced === 0) warnings.push('Hiç parça sayılmadı: tezgah verisi ya da zaman aralığı kontrol edilmeli.');
    else if (result.produced < cur.targetQty) warnings.push(`Hedefin altında bitirildi: ${result.produced} / ${cur.targetQty} adet.`);
    else if (result.produced > cur.targetQty) warnings.push(`Hedefin üzerinde: ${result.produced} / ${cur.targetQty} adet (${result.produced - cur.targetQty} fazla).`);
    for (const w of result.warnings) if (w.level === 'warn') warnings.push(w.text);

    this.db.tx(() => {
      const openCrate = this.db.openCrateOfWo(cur.no);
      if (openCrate) this.#closeCrateRow(openCrate, { by, person: null, to: Math.max(endAt, openCrate.openedAt), now, auto: true });
      this.db.updateWorkOrder(cur.no, {
        status: 'bitti', finished_at: endAt, finished_by: by, finished_person: person, finish_total: finishTotal, result_json: JSON.stringify(result),
      }, { by, now });
      const parts = [`${result.produced} adet · hedef ${cur.targetQty}`];
      if (person) parts.push(person);
      if (endAt !== now) parts.push(`bitiş ${fmtTime(endAt)}`);
      if (finishTotal != null) parts.push(`sayaç ${finishTotal}`);
      if (manualQty !== null) parts.push(`adet elle girildi (tezgah ${result.telemetryProduced} saymıştı)`);
      this.db.addWorkOrderEvent(cur.no, 'bitirildi', parts.join(' · '), { by, now });
      if (cur.sampleId != null) {
        // hic parca sayilmadiysa (ve elle 0 girilmediyse) miktar bilinmiyor sayilir: numuneye 0 yazilmaz
        const qty = result.produced > 0 || manualQty !== null ? result.produced : null;
        this.samples.recordProduction(cur.sampleId, { qty, producedOn: endAt }, { by, now });
      }

      // Hammadde rezervasyonu (F): is emri bitince GERCEK tuketim belirlenir (paketlemeden varsa, yoksa teorik sayactan).
      if (this.db.getReservation(cur.no)?.status === 'ayrildi') {
        const packing = this.packing.forWorkOrder(cur.no);
        const real = realConsumptionOf(cur, packing, result.produced);
        this.db.resolveReservation(cur.no, { consumedKg: real.kg, consumedQty: real.qty, consumedSource: packing.rows > 0 ? 'paketleme' : 'teorik' }, { by, now });
        this.db.addWorkOrderEvent(cur.no, 'hammadde-tuketildi', `${real.kg ?? '—'} kg (${packing.rows > 0 ? 'paketleme' : 'teorik'})`, { by, now });
      }
    });
    // Karantina deposu: uretimdeyken OK cikip ertelenmis (Mikro'ya henuz gonderilmemis) kisim varsa, is emri
    // bitti diye simdi gonderilir (bkz. quarantine-depot.js). Fire-and-forget: Mikro kapali/ulasilamaz olsa
    // da finish BASARILI doner, hata gecmise zaten yazilir, bir sonraki tashih/senkron farki toplar.
    this.quarantineDepot.flushPendingOk(cur.no, { by, now }).catch(() => {});
    return { ...this.getWorkOrder(cur.no, { now }), warnings };
  }

  /**
   * GECICI OZELLIK (kullanici karari, 2026-11-18): BITMIS bir is emrinde dondurulmus adedi "Uretime geri al" +
   * yeniden bitirme dongusune girmeden DOGRUDAN duzeltir. Gerekce: ustalar sistemi yeni kullaniyor ve "Bitir"
   * ekraninda yanlis adet girebiliyor (oryantasyon surecinin dogal bir sonucu); bitmis urun depo akisi
   * (product-depot.js, Geciciye aktarim) HENUZ `PRODUCT_DEPOT_ENABLED` ile KAPALI oldugu icin bu duzeltme
   * simdilik Mikro'ya hic dokunmaz. **O akis acilinca bu yol KALDIRILMALI ya da kisitlanmali**: duzeltilen adet,
   * Geciciye ZATEN gonderilmis bir miktari geriye donuk degistiremez (sendFinishTransfer'in delta'si bunu kirmaz
   * -azalis "zaten aktarildi" der, negatif gondermez- ama Mikro'daki eski miktar kendiliginden duzelmez de).
   * @param {{qty: number, note?: string}} input
   */
  correctFinishedQty(no, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status !== 'bitti') throw new PlanningError('Yalnız bitmiş iş emrinde adet düzeltilebilir.', 409, 'bad-status');
    const qty = Number(input.qty);
    if (!Number.isInteger(qty) || qty < 0 || qty > 10_000_000) throw new PlanningError('Adet 0 ile 10.000.000 arasında bir tam sayı olmalı.');
    const note = text(input.note, 'Not', 500);
    const prev = cur.result ?? {};
    const prevQty = Number.isInteger(prev.produced) ? prev.produced : 0;
    if (qty === prevQty) throw new PlanningError('Adet zaten bu değerde.', 400);
    const result = prev.source === 'elle'
      ? { ...prev, produced: qty } // tamamen elle bitirilmisti (telemetriden hic sayilmadi): oyle kalir
      : { ...prev, produced: qty, telemetryProduced: prev.telemetryProduced ?? prevQty, source: 'elle-adet' };

    const warnings = [];
    if (qty < cur.targetQty) warnings.push(`Hedefin altında: ${qty} / ${cur.targetQty} adet.`);
    else if (qty > cur.targetQty) warnings.push(`Hedefin üzerinde: ${qty} / ${cur.targetQty} adet.`);
    const sentToDepot = this.productDepot.statusFor(cur.no).bitis.sent;
    if (sentToDepot > 0) warnings.push(`Bu iş emrinden Mikro'ya zaten ${sentToDepot} adet "Geçici depoya aktarıldı": bu düzeltme o gönderimi değiştirmez.`);

    this.db.tx(() => {
      this.db.updateWorkOrder(cur.no, { result_json: JSON.stringify(result) }, { by, now });
      const parts = [`${prevQty} → ${qty} adet`];
      if (note) parts.push(note);
      this.db.addWorkOrderEvent(cur.no, 'adet-duzeltildi', parts.join(' · '), { by, now });
      if (cur.sampleId != null) this.samples.correctProduced(cur.sampleId, prevQty, qty, { by, now });
    });
    return { ...this.getWorkOrder(cur.no, { now }), warnings };
  }

  /**
   * Yanlislikla bitirilen is emrini uretime geri alir (donmus sonuc silinir; aralik yeniden acik). Sonraki bir
   * is emriyle cakisiyorsa 409. ELLE bitirilmis (hic baslatilmamis) is emri PLANLANDI'ya doner, UretIMDE'ye
   * degil - baslangici sahteydi (bitis aniyla ayni), gercek bir uretim penceresi hic olmadi.
   */
  reopenWorkOrder(no, { by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status !== 'bitti') throw new PlanningError('Yalnız biten iş emri üretime geri alınabilir.', 409, 'bad-status');
    const manual = cur.result?.source === 'elle';
    if (!manual) {
      const other = cur.sampleId == null ? null
        : this.db.sampleWorkOrders(cur.sampleId).find((o) => o.no !== cur.no && (o.status === 'uretimde' || o.status === 'duraklatildi'));
      if (other) throw new PlanningError(`Bu numune ${other.no} numaralı iş emrinde açık: önce onu bitirin ya da iptal edin.`, 409, 'sample-in-production');
      // Kendi duraklamasinda ya da tasinmadan once yeni tezgahta calisan isler engel degil: son araligin basina bakilir.
      const since = activeFrom(cur);
      for (const o of this.db.machineWindows(cur.machineId, cur.no)) {
        if (o.status === 'uretimde') throw new PlanningError(`${cur.machineId} tezgahında ${o.no} numaralı iş emri üretimde: önce onu bitirin.`, 409, 'machine-busy');
        if (o.startedAt >= since) throw new PlanningError(`${cur.machineId} tezgahında bundan sonra ${o.no} numaralı iş emri çalışmış: geri alınamaz.`, 409, 'overlap');
      }
    }
    this.db.tx(() => {
      if (manual) {
        this.db.updateWorkOrder(cur.no, {
          status: 'planlandi', started_at: null, started_by: null, started_person: null, start_total: null,
          finished_at: null, finished_by: null, finished_person: null, finish_total: null, result_json: null,
        }, { by, now });
        this.db.addWorkOrderEvent(cur.no, 'yeniden-acildi', `elle bitirme (${fmtTime(cur.finishedAt)}) geri alındı; planlandı durumuna döndü`, { by, now });
      } else {
        this.db.updateWorkOrder(cur.no, { status: 'uretimde', finished_at: null, finished_by: null, finished_person: null, finish_total: null, result_json: null }, { by, now });
        this.db.addWorkOrderEvent(cur.no, 'yeniden-acildi', `bitiş (${fmtTime(cur.finishedAt)}) geri alındı`, { by, now });
      }

      // Hammadde rezervasyonu (F): tuketim geri alinir, yeniden "ayrildi" sayilir (reserved_kg degismez).
      if (this.db.getReservation(cur.no)?.status === 'tuketildi') {
        this.db.reopenReservation(cur.no);
        this.db.addWorkOrderEvent(cur.no, 'hammadde-tekrar-ayrildi', null, { by, now });
      }
    });
    return this.getWorkOrder(cur.no, { now });
  }

  /** İptal: planli, uretimdeki ya da duraklatilmis is emri (uretimde/duraklatildi ise o ana kadarki -duraklamalar haric- adet dondurulur). Biten iptal edilmez (once geri alinir). */
  cancelWorkOrder(no, { reason, by = null, now = Date.now() } = {}) {
    const cur = this.#get(no);
    if (cur.status === 'iptal') throw new PlanningError('İş emri zaten iptal edilmiş.', 409, 'cancelled');
    if (cur.status === 'bitti') throw new PlanningError('Biten iş emri iptal edilemez. Hatalıysa önce "Üretime geri al".', 409, 'finished');
    const why = text(reason, 'İptal nedeni', 200);
    if (why === null || why.length < 3) throw new PlanningError('İptal nedeni gerekli (en az 3 karakter).');
    this.db.tx(() => {
      const cols = { status: 'iptal', cancelled_at: now, cancel_reason: why };
      if (cur.status === 'uretimde' || cur.status === 'duraklatildi') {
        const openCrate = this.db.openCrateOfWo(cur.no);
        if (openCrate) this.#closeCrateRow(openCrate, { by, person: null, to: now, now, auto: true });
        cols.finished_at = now;
        cols.result_json = JSON.stringify(this.#frozenResult(cur, cur.startedAt, now, now));
        // Hammadde rezervasyonu (F): uretimdeyken iptal, hic tuketilmedi -> serbest kalir.
        if (this.db.getReservation(cur.no)?.status === 'ayrildi') {
          this.db.releaseReservation(cur.no, { by, now });
          this.db.addWorkOrderEvent(cur.no, 'hammadde-serbest-birakildi', null, { by, now });
        }
      }
      this.db.updateWorkOrder(cur.no, cols, { by, now });
      this.db.addWorkOrderEvent(cur.no, 'iptal', why, { by, now });
    });
    return this.getWorkOrder(cur.no, { now });
  }

  /* --------------------------------------------------------- hammadde (D) */

  /** Mikro sarfiyat fisi durumu: yalniz biten is emri icin anlamli (bekliyor | girildi). */
  #fisOf(w) {
    if (w.fisAt != null) return { status: 'girildi', at: w.fisAt, by: w.fisBy, docNo: w.fisDocNo, kg: w.fisKg, note: w.fisNote };
    return { status: w.status === 'bitti' ? 'bekliyor' : null };
  }

  /** 'yyyy-aa-gg' araligi (dahil) -> yerel gun sinirlari; varsayilan: bu ayin basindan bugune. */
  #dayRange(from, to, now) {
    const today = dateKey(new Date(now));
    const toKey = to ? String(to) : today;
    const fromKey = from ? String(from) : `${today.slice(0, 8)}01`;
    const p = parseDateKey(fromKey);
    const q = parseDateKey(toKey);
    if (!p || !q) throw new PlanningError('Tarih yyyy-aa-gg biçiminde olmalı.');
    if (fromKey > toKey) throw new PlanningError('Başlangıç tarihi bitişten sonra olamaz.');
    if (daysBetween(fromKey, toKey) > 400) throw new PlanningError('Aralık en fazla 400 gün olabilir.');
    const next = parseDateKey(addDays(toKey, 1));
    return { fromKey, toKey, fromMs: new Date(p.y, p.m - 1, p.d).getTime(), toMs: new Date(next.y, next.m - 1, next.d).getTime() };
  }

  /**
   * Sarfiyat satiri: is emri + hesaplanan hammadde. `real`: bitmis is emirleri icin GERCEK (paketlemeden, varsa) tuketime gecer;
   * canli/uretimdeki satirlar (`inProgress`) hep teorik (sayac) kalir.
   */
  #consumptionRow(w, produced, { real = false } = {}) {
    const packing = real ? this.packing.forWorkOrder(w.no) : null;
    const c = packing && packing.rows > 0 ? realConsumptionOf(w, packing, produced) : consumptionOf(w, produced);
    return {
      no: w.no, status: w.status, machineId: w.machineId, stockCode: w.stockCode, productName: w.productName, targetQty: w.targetQty,
      finishedAt: w.finishedAt, grossKg: w.grossKg, netKg: w.netKg, lengthMm: w.lengthMm,
      material: c.material, plannedMaterial: c.plannedMaterial, usedMaterial: c.usedMaterial, isAlt: c.isAlt, differs: c.differs,
      produced: c.qty, qty: c.qty, kg: c.kg, bars: c.bars, scrapKg: c.scrapKg, qtySource: c.qtySource ?? 'teorik', fis: this.#fisOf(w),
      excluded: w.fisExcludedAt != null,
    };
  }

  /**
   * Hammadde IHTIYACI (yalniz hesap, Mikro'ya yazmaz): acik is emirleri (uretimde, duraklatildi, planlandi; numune haric). Ihtiyac is emrinin
   * TAMAMIDIR (max(hedef, uretilen) x brut): Mikro stogu ancak sarfiyat fisi kesilince duser. Eldeki stok = Merkez + Rezerv; is emirlerine
   * `allocateNeed` sirasiyla dagitilir. Bilinmeyen (brut agirlik, stokta olmayan kod) null kalir.
   */
  materialNeed({ now = Date.now() } = {}) {
    // limit -1 = sinirsiz (SQLite): sinir yuzunden hicbir acik is emri hesaptan dusmesin
    const open = this.db.listWorkOrders({ status: 'aktif', samples: '0', limit: -1 }).items;
    const needs = open.map((w) => {
      const produced = w.status === 'planlandi' ? 0 : this.#progressOf(w, now)?.produced ?? 0;
      const c = consumptionOf(w, Math.max(w.targetQty, produced));
      return {
        no: w.no, status: w.status, machineId: w.machineId, stockCode: w.stockCode, productName: w.productName, targetQty: w.targetQty,
        produced, remaining: Math.max(0, w.targetQty - produced), dueDate: w.dueDate, altMaterial: w.altMaterial,
        material: c.material, qty: c.qty, kg: c.kg, bars: c.bars, scrapKg: c.scrapKg,
      };
    });
    const round3 = (x) => Math.round(x * 1000) / 1000;
    const stockByKey = new Map(this.materialStock({ now }).rows.map((r) => [r.materialKey, {
      stockKg: r.stockKg, rezervKg: r.rezervKg,
      availableKg: r.stockKg == null && r.rezervKg == null ? null : round3((r.stockKg ?? 0) + (r.rezervKg ?? 0)),
    }]));
    const allocated = allocateNeed(needs, new Map([...stockByKey].map(([key, s]) => [key, s.availableKg])));
    const byMaterial = groupByMaterial(needs)
      .map((g) => {
        const s = stockByKey.get(g.key) ?? { stockKg: null, rezervKg: null, availableKg: null };
        // gruptaki hicbir is emrinin agirligi bilinmiyorsa ihtiyac da fark da bilinmiyor (stok "fazla" gorunmesin)
        const balanceKg = s.availableKg == null || g.unknownKg === g.orders ? null : round3(s.availableKg - g.kg);
        return { ...g, ...s, balanceKg, shortKg: balanceKg == null ? null : Math.max(0, -balanceKg) };
      })
      .sort((a, b) => (b.shortKg ?? 0) - (a.shortKg ?? 0)); // esitlikte groupByMaterial sirasi (ihtiyac azalan) korunur
    const order = new Map(byMaterial.map((g, i) => [g.key, i]));
    const groupIndex = (r) => order.get(materialKey(r.material) || '—');
    const rows = allocated.sort((a, b) => groupIndex(a) - groupIndex(b)); // hammadde icinde dagitim sirasi korunur
    return {
      now, rows, byMaterial,
      totals: {
        orders: rows.length, kg: round3(rows.reduce((a, r) => a + (r.kg ?? 0), 0)),
        bars: Math.round(rows.reduce((a, r) => a + (r.bars ?? 0), 0) * 100) / 100, noWeight: rows.filter((r) => r.kg == null).length,
        noMaterial: rows.filter((r) => !r.material).length,
        short: byMaterial.filter((g) => g.shortKg > 0).length,
        shortKg: round3(byMaterial.reduce((a, g) => a + (g.shortKg ?? 0), 0)),
        shortOrders: rows.filter((r) => r.shortKg > 0).length,
        noStock: byMaterial.filter((g) => g.key !== '—' && g.availableKg == null).length, // hammaddesi yazili olmayanlar noMaterial'de sayilir
      },
    };
  }

  /** Bir is emrinin ihtiyac satiri ve hammaddesinin grubu; acik degilse ya da numuneyse ikisi de null. Olmayan is emri 404. */
  materialNeedOf(no, { now = Date.now() } = {}) {
    const w = this.#get(no);
    const need = this.materialNeed({ now });
    const row = need.rows.find((r) => r.no === w.no) ?? null;
    const group = row && need.byMaterial.find((g) => g.key === (materialKey(row.material) || '—'));
    return { no: w.no, row, group: group ?? null };
  }

  /**
   * GERCEKLESEN sarfiyat: bitis tarihi [from, to] (dahil) olan BITEN is emirleri; adet = dondurulmus gerceklesen (sayac) adet. `fis`: bekleyen | girildi | tumu.
   * `inProgress`: o an uretimdeki is emirlerinin simdiye kadarki sarfiyati (henuz fis kesilemez; bilgi).
   * `hidden` (2026-11-30, kullanici istegi): varsayilan `false` - "gizlenmis" (bkz. hideConsumption) is emirleri bu
   * listeden, toplamlardan ve "Fisi bekleyenlerin hepsini sec"ten TAMAMEN CIKARILIR (is emri KAYDI, kasalar/kartlar,
   * olcumler vb. sistemde aynen kalir - YALNIZ bu rapor/liste gormez). `hidden: true` verilirse TERSI: yalniz
   * gizlenmis satirlar donulur (`fis` yoksayilir - gizlenebilen satirlar zaten hep 'bekliyor'), "Gizlenenler"
   * inceleme/geri getirme ekranı icin. `totals.hidden` HER ZAMAN (hidden ne olursa olsun) o aralikta kac gizli
   * satir oldugunu verir - ekran kucuk bir "Gizlenenler (N)" baglantisi gosterebilsin diye.
   */
  materialConsumption({ from, to, fis = 'tumu', hidden = false, now = Date.now() } = {}) {
    const range = this.#dayRange(from, to, now);
    // Numune is emirleri sarfiyat/fis listesine GIRMEZ (kullanici karari, 2026-12-24).
    const all = this.db.listFinishedBetween(range.fromMs, range.toMs).filter((w) => w.sampleId == null)
      .map((w) => this.#consumptionRow(w, w.result?.produced ?? null, { real: true }));
    const hiddenCount = all.filter((r) => r.excluded).length;
    const visible = all.filter((r) => (hidden ? r.excluded : !r.excluded));
    const rows = hidden ? visible : visible.filter((r) => fis === 'tumu' || (fis === 'bekleyen' ? r.fis.status === 'bekliyor' : r.fis.status === 'girildi'));
    const grouped = groupByMaterial(rows.map((r) => ({ ...r, pendingKg: r.fis.status === 'bekliyor' ? r.kg ?? 0 : 0 })));
    const sum = (key, list = rows) => Math.round(list.reduce((a, r) => a + (r[key] ?? 0), 0) * 1000) / 1000;
    const pending = rows.filter((r) => r.fis.status === 'bekliyor');
    return {
      from: range.fromKey, to: range.toKey, fis, hidden,
      rows,
      byMaterial: grouped,
      totals: {
        orders: rows.length, qty: rows.reduce((a, r) => a + (r.produced ?? 0), 0), kg: sum('kg'), bars: Math.round(sum('bars') * 100) / 100, scrapKg: sum('scrapKg'),
        pendingOrders: pending.length, pendingKg: sum('kg', pending), noWeight: rows.filter((r) => r.kg == null).length,
        differs: rows.filter((r) => r.differs).length, hidden: hiddenCount,
      },
      inProgress: this.db.listWorkOrders({ status: 'uretimde', samples: '0', limit: 500 }).items.map((w) => this.#consumptionRow(w, this.#progressOf(w, now)?.produced ?? 0)),
    };
  }

  /**
   * Bir iş emrini Sarfiyat/fiş raporundan GİZLER — iş emri kaydı, kasa/kart, ölçüm vb. HİÇBİR ŞEY silinmez,
   * yalnız bu rapordan ve "Fişi bekleyenlerin hepsini seç"ten çıkar. Yalnız fişi HENÜZ GİRİLMEMİŞ ("bekliyor")
   * iş emirleri gizlenebilir (kullanıcı kararı, 2026-11-30: zaten fişi girilmiş bir kaydı gizlemenin anlamı yok).
   * @param {{orders: string[]}} input
   */
  hideConsumption(input = {}, { by = null, now = Date.now() } = {}) {
    const nos = [...new Set((Array.isArray(input.orders) ? input.orders : []).map((x) => String(x)))];
    if (nos.length === 0 || nos.length > 200) throw new PlanningError('1–200 iş emri seçilmeli.');
    this.db.tx(() => {
      for (const no of nos) {
        const w = this.#get(no);
        if (w.status !== 'bitti') throw new PlanningError(`${no} bitmemiş: sarfiyat listesinden yalnız biten iş emri gizlenebilir.`, 409, 'bad-status');
        if (w.fisAt != null) throw new PlanningError(`${no} için fiş zaten girilmiş: fişi girilmiş bir kayıt gizlenemez.`, 409, 'fis-exists');
        if (w.fisExcludedAt != null) continue; // zaten gizli, no-op
        this.db.updateWorkOrder(no, { fis_excluded_at: now, fis_excluded_by: by }, { by, now });
        this.db.addWorkOrderEvent(no, 'sarfiyat-listesinden-gizlendi', null, { by, now });
      }
    });
    return { hidden: nos.length };
  }

  /** Yanlışlıkla gizlenen bir iş emrini sarfiyat/fiş listesine geri getirir. @param {{orders: string[]}} input */
  unhideConsumption(input = {}, { by = null, now = Date.now() } = {}) {
    const nos = [...new Set((Array.isArray(input.orders) ? input.orders : []).map((x) => String(x)))];
    if (nos.length === 0 || nos.length > 200) throw new PlanningError('1–200 iş emri seçilmeli.');
    this.db.tx(() => {
      for (const no of nos) {
        const w = this.#get(no);
        if (w.fisExcludedAt == null) throw new PlanningError(`${no} gizli değil.`, 409, 'not-hidden');
        this.db.updateWorkOrder(no, { fis_excluded_at: null, fis_excluded_by: null }, { by, now });
        this.db.addWorkOrderEvent(no, 'sarfiyat-listesine-geri-eklendi', null, { by, now });
      }
    });
    return { unhidden: nos.length };
  }

  /** Sarfiyat dokumu (Excel CSV): is emri bazli ya da hammadde bazli (ay sonu fisini hazirlamak icin). */
  materialCsv(query = {}, view = 'is-emri') {
    const r = this.materialConsumption(query);
    const num = (v) => (v == null ? null : v);
    if (view === 'hammadde') {
      return {
        filename: `hammadde-sarfiyat-${r.from}_${r.to}.csv`,
        text: csvDocument(
          ['Hammadde', 'İş emri', 'Adet', 'Sarfiyat (kg)', 'Çubuk (BOY)', 'Beklenen talaş (kg)', 'Fişi bekleyen (kg)', 'Ağırlığı bilinmeyen iş emri'],
          r.byMaterial.map((g) => [g.material, g.orders, g.qty, g.kg, g.bars, g.scrapKg, g.pendingKg, g.unknownKg]),
        ),
      };
    }
    return {
      filename: `sarfiyat-is-emirleri-${r.from}_${r.to}.csv`,
      text: csvDocument(
        ['İş emri', 'Bitiş', 'Tezgah', 'Stok kodu', 'Ürün', 'Hammadde (kullanılan)', 'Planlanan hammadde', 'Adet', 'Brüt (g)', 'Sarfiyat (kg)', 'Çubuk (BOY)', 'Beklenen talaş (kg)', 'Fiş durumu', 'Mikro evrak no', 'Fiş kg'],
        r.rows.map((x) => [
          x.no, x.finishedAt ? new Date(x.finishedAt).toLocaleString('tr-TR', { hour12: false }) : null, x.machineId, x.stockCode, x.productName, x.material, x.plannedMaterial, num(x.produced),
          x.grossKg == null ? null : Math.round(x.grossKg * 1_000_000) / 1000, x.kg, x.bars, x.scrapKg, x.fis.status === 'girildi' ? 'girildi' : 'bekliyor', x.fis.docNo ?? null, x.fis.kg ?? null,
        ]),
      ),
    };
  }

  /**
   * **Sayım sonrası yakalama (2026-12-14, kullanıcı isteği):** bir fiziksel sayımın (ör. 1 Aralık) ANINDAN
   * (`cutoffMs`) SONRA GERÇEKTEN üretilen (dolayısıyla tüketilen) hammaddeyi hammadde bazında hesaplar.
   *
   * **`materialConsumption()`'dan FARKI budur:** o, bitiş tarihi aralığa giren iş emirlerinin TOPLAM (dondurulmuş)
   * adedini kullanır — ama bir iş emri sayımdan ÖNCE başlayıp SONRA bitmişse, TOPLAMI almak sayım ÖNCESİ kısmı
   * İKİNCİ KEZ düşürür (sayım zaten o kısmın tükendiğini yakalamıştı, Merkez'in sayılan değerine yansımıştı).
   * Kullanıcının kendi örneği: 500 kg'lık toplam sarfiyatı olan bir iş, 300 kg'ını sayımdan ÖNCE, 200 kg'ını
   * SONRA üretmiş olabilir — TOPLAMI (500) Merkez'den bir daha düşersek 300 kg'ı iki kez düşmüş oluruz.
   *
   * Çözüm: iş emrinin dondurulmuş TOPLAMI değil, HAM üretim olaylarından (`productionEvents`, sayaç bazlı,
   * zaman damgalı) yalnızca `[max(cutoffMs, iş emrinin başlangıcı), bitişi]` penceresindeki GERÇEK adet sayılır.
   * Sayımdan SONRA başlamış bir iş emrinde bu, TOPLAMIYLA birebir aynı çıkar (pencere zaten tam o iş emrinin
   * kendi süresi) — kullanıcının "sonra başlayanları direkt düşelim" dediği durum budur.
   *
   * Yalnız BİTMİŞ (status='bitti') VE bitişi `cutoffMs`'ten SONRA olan iş emirleri dahil edilir — tamamı
   * cutoffMs'ten önce bitmiş bir iş emri zaten bütünüyle sayımda yansımıştır, hiç dahil edilmez. Şüpheli sayaç
   * sıçramaları (`suspect`) burada da sayılmaz (projenin her yerinde geçerli kural).
   *
   * **Yetersiz stok uyarısı (2026-12-15, kullanıcı isteği):** her hammadde grubuna, `materialStock()`'un AYNI
   * Merkez(1) anlık görüntüsünden `stockKg` (en son bilinen Mikro bakiyesi) ve `shortKg` (KALAN — bkz. altta —
   * kg bu bakiyeyi aşıyorsa aradaki fark, aşmıyorsa `0`) eklenir — kullanıcının elle "bu materyal Mikro'da az mı"
   * diye tek tek karşılaştırmasına gerek kalmaz. `stockKg` bilinmiyorsa (`null`, hiç Mikro senkronu yapılmamış)
   * `shortKg` de `null` — asla 0 varsayılmaz. **DÜZELTME, KRİTİK (2026-12-15, kullanıcının kendi hafızasından
   * gelen bir itirazla bulundu, salt okuma ile KANITLANDI — bkz. CLAUDE.md "DÜZELTME, KRİTİK — VİRMAN fişi
   * TRANSFER fişi gibi davranmıyor"):** "virman reddedilir, zarar vermez" varsayımı YANLIŞ çıktı — Depolar Arası
   * Sevk Fişi (TRANSFER) negatif stoğu temiz reddeder ama Stok Virman Fişi (sarfiyat, bu ekranın kullandığı)
   * REDDETMEZ, sessizce negatif bakiye YAZAR. Bu yüzden "sırayla göndermenin güvenli olduğu" iddiası da geçersiz;
   * doğru tavsiye artık panelin kendi uyarı metninde (bkz. `dashboard/planning-material.js`).
   *
   * **Gönderim takibi (2026-12-15, kullanıcı isteği, `material-catchup.js`):** "75 hammaddeden 20'sini gönderdim,
   * kalan 10'u sonra göndereceğim — sistem hatırlayacak mı?" sorusuna YANIT: artık EVET. `materialCatchupSends`
   * (cutoffMs, materialKey) başına GERÇEKTEN gönderilmiş kg'ı tutar; `g.kg` (bu hesabın HAM/GROSS "ihtiyaç"ı,
   * telemetriden, DEĞİŞMEDİ) üzerinden `sentKg`/`remainingKg = max(0, kg - sentKg)` TÜRETİLİR. **`shortKg` artık
   * GROSS `kg` ile DEĞİL, `remainingKg` ile karşılaştırılır** (zaten gönderilmiş kısım için "eksik" uyarısı
   * anlamsız olurdu) — bu, eski (2026-12-15'in erken saatlerindeki) sürümden bilinçli bir davranış değişikliği.
   * @param {{cutoffMs: number, now?: number}} input `cutoffMs`: fiziksel sayımın yapıldığı an (epoch ms)
   */
  materialCatchUp({ cutoffMs, now = Date.now() } = {}) {
    const cutoff = Number(cutoffMs);
    if (!Number.isFinite(cutoff) || cutoff <= 0 || cutoff > now) throw new PlanningError('Geçerli, geçmişte bir kesim anı (cutoffMs) verilmeli.');
    const finished = this.db.listFinishedBetween(cutoff, now + 1).filter((w) => w.sampleId == null); // numune: fis/virman yok
    const rows = finished.map((w) => {
      const effectiveFrom = w.startedAt == null ? cutoff : Math.max(cutoff, w.startedAt);
      const events = this.orderEvents(w, effectiveFrom, w.finishedAt, now);
      const qty = events.filter((e) => !e.suspect).reduce((a, e) => a + e.qty, 0);
      const c = consumptionOf(w, qty);
      return {
        no: w.no, machineId: w.machineId, stockCode: w.stockCode, productName: w.productName,
        startedAt: w.startedAt, finishedAt: w.finishedAt, spansCutoff: w.startedAt != null && w.startedAt < cutoff,
        totalProduced: w.result?.produced ?? null, sinceCutoffQty: qty,
        material: c.material, kg: c.kg, bars: c.bars, fis: this.#fisOf(w),
      };
    });
    const stockByKey = new Map(this.materialStock({ now }).rows.map((r) => [r.materialKey, r.stockKg]));
    const byMaterial = groupByMaterial(rows.map((r) => ({ material: r.material, qty: r.sinceCutoffQty, kg: r.kg, bars: r.bars }))).map((g) => {
      const stockKg = stockByKey.get(g.key) ?? null;
      const sentKg = Math.round(this.materialCatchupSends.sentKgFor(cutoff, g.key) * 1000) / 1000;
      const sentMaterials = this.materialCatchupSends.sentMaterialsFor(cutoff, g.key);
      const remainingKg = Math.max(0, Math.round((g.kg - sentKg) * 1000) / 1000);
      const shortKg = stockKg == null ? null : Math.max(0, Math.round((remainingKg - stockKg) * 1000) / 1000);
      return { ...g, sentKg, sentMaterials, remainingKg, stockKg, shortKg };
    });
    return {
      cutoffMs: cutoff, now, rows, byMaterial,
      totals: {
        orders: rows.length, spanning: rows.filter((r) => r.spansCutoff).length,
        kg: Math.round(rows.reduce((a, r) => a + (r.kg ?? 0), 0) * 1000) / 1000,
        sentKg: Math.round(byMaterial.reduce((a, g) => a + g.sentKg, 0) * 1000) / 1000,
        remainingKg: Math.round(byMaterial.reduce((a, g) => a + g.remainingKg, 0) * 1000) / 1000,
        insufficient: byMaterial.filter((g) => g.shortKg > 0).length,
      },
    };
  }

  /**
   * Depo hammadde stogu (F): Kaynak klasorunden/MikroAPI'den gelen en son Mikro goruntusu, hammadde bazinda.
   * `stockKg`/`freeKg` **YALNIZ MERKEZ(1)** depodur (Sayim sonrasi yakalama buna dayanir); `rezervKg` REZERV HAMMADDE(4) ayrica verilir
   * (kayit yoksa null; ihtiyac hesabi ikisini toplar). Yalniz Rezerv'de kaydi olan hammadde de listelenir (`stockKg: null`).
   * GECICI/Hurda/Karantina DISARIDA (2026-12-01'e kadar MERKEZ+GECICI toplaniyordu; kullanici karariyla degisti — bkz. altta).
   *
   * **GECICI DEPO (2) HAMMADDE ICIN NEDEN DISARIDA (2026-12-01, kullanici karari + gercek Mikro'da bulunan
   * bir anomaliyle dogrulandi):** kullanicinin kendi sozu — "merkezde uretimde olmayan hammaddeler duracak,
   * rezerv kisminda uretime cekilenler duracak, gecici depo uretim ve paketleme akisinda kullaniliyor" — yani
   * GECICI DEPO (dep_no=2) hammadde (HM*) icin anlamli bir kavram DEGIL, yalniz BITMIS URUN (SR/Ni) akisinin
   * kendi deposu (bkz. product-depot.js). Gercek Mikro'da bulunan kanit: GECICI DEPO'da HM* kodlari icin
   * sana ait olmayan, "HM" evrak serili PERIYODIK (2024 sonundan beri aylik/ceyreklik) toplu bir sarfiyat
   * sureci var (muhtemelen baska, Mikro disi bir is akisi/kisi); bu surec NEREDEYSE HER ZAMAN depo 1'e
   * (MERKEZ) isliyor ama 4 kez (2025-07-26, 2025-10-14, 2026-01-20, 2026-09-30) depo secimi YANLISLIKLA
   * GECICI'ye (2) yapilmis — hic geri donusu olmayan CIKAN yonunde, 152 farkli hammadde kodunu etkileyerek
   * GECICI'yi derinden negatife (-14.980, -24.099 gibi) surukledi. Bu MERKEZ+GECICI toplamini anlamsizca
   * bozuyordu (ornegin sayim onayiyla MERKEZ'de tam dogru olan bir deger bile toplamda GECICI'nin eski
   * hatasi yuzunden koca bir negatif sayi olarak gorunuyordu). Duzeltme kok nedeni (GECICI'deki 4 yanlis
   * kayit) COZMEDI — yalniz hammadde ekraninin GECICI'yi hic SAYMAMASINI sagladi; o 4 kayit Mikro'nun
   * kendi defterinde kalmaya devam ediyor, GECICI DEPO'nun KENDI (bitmis urun) akislari (product-depot.js)
   * bundan ETKILENMEDI (onlar hep SR/Ni kodlarini kullanir, bu filtreye hic girmez).
   *
   * **"Ayrılan (üretimde)"/"Mikro'ya girilmemiş" ÇIKARIMI KALDIRILDI (2026-12-14, kullanıcı doğrulamasıyla):**
   * eskiden bu stoktan ayrıca `material-reservations.js`'in ("F aşaması") açık rezervasyon + "fiş Mikro'ya
   * GİRİLDİ işaretlenmemiş" tüketim toplamı da düşülüyordu — tasarım bunu, gerçek fiş girildiğinde bir sonraki
   * Mikro yenilemesinde kendiliğinden düşeceği varsayımına dayandırıyordu. Kullanıcı doğruladı: "Mikro fişi:
   * Girildi…" tuşu ÜRETİMDE HİÇ KULLANILMADI — yani her biten iş emrinin tükettiği hammadde SONSUZA DEK
   * "girilmemiş" sayılıp çıkarılmaya devam ediyordu, GERÇEK Mikro bakiyesi (ekip fişi doğrudan Mikro'ya
   * girdiği için) zaten düşmüş olsa bile — çift çıkarma. Gerçek Mikro'ya karşı (salt okuma) doğrulandı: Merkez
   * depoda şu an negatif bakiyeli TEK hammadde yok, ama bu ekran onlarca hammaddeyi onbinlerce kg eksi
   * gösteriyordu — fark tamamen bu çift çıkarmadan geliyordu. "Serbest" artık doğrudan Mikro'daki güncel
   * stoktur (rezervasyon defteri iş emri ayrıntısındaki bilgi amaçlı "Hammadde ayırma" rozetinde hâlâ duruyor,
   * yalnız bu toplamdan artık ÇIKARILMIYOR).
   */
  materialStock({ now = Date.now() } = {}) {
    const stock = this.db.listMaterialStock().filter((r) => r.depotNo === MERKEZ_DEPO_NO || r.depotNo === REZERV_DEPO_NO);
    const byKey = new Map();
    for (const r of stock) {
      const g = byKey.get(r.materialKey) ?? { materialKey: r.materialKey, name: r.name, stockCodes: [], stockKg: null, rezervKg: null };
      if (!g.stockCodes.includes(r.stockCode)) g.stockCodes.push(r.stockCode);
      const field = r.depotNo === MERKEZ_DEPO_NO ? 'stockKg' : 'rezervKg';
      if (r.onHandKg != null) g[field] = (g[field] ?? 0) + r.onHandKg;
      byKey.set(r.materialKey, g);
    }
    const round3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
    const rows = [...byKey.values()]
      .map((g) => {
        const stockKg = round3(g.stockKg);
        return { materialKey: g.materialKey, name: g.name, stockKg, rezervKg: round3(g.rezervKg), stockCodes: g.stockCodes, freeKg: stockKg };
      })
      // en cok stok ustte; Merkez'de kaydi olmayan (null) sonda
      .sort((a, b) => (b.freeKg ?? -Infinity) - (a.freeKg ?? -Infinity) || a.materialKey.localeCompare(b.materialKey, 'tr'));
    return {
      now, rows,
      totals: {
        materials: rows.length,
        freeKg: Math.round(rows.reduce((a, r) => a + (r.freeKg ?? 0), 0) * 1000) / 1000,
        rezervKg: Math.round(rows.reduce((a, r) => a + (r.rezervKg ?? 0), 0) * 1000) / 1000,
      },
    };
  }

  /**
   * Biten iş emirlerinin sarfiyat fişini Mikro'ya girildi işaretler. Çift fiş olmasın diye girilmiş iş emri
   * yeniden işaretlenmez. Fiş kg varsayılan = hesaplanan sarfiyat; yalnızca TEK iş emri için elle değiştirilebilir
   * (Mikro'ya yazılan fiilî kg).
   *
   * **ARTIK GERÇEK MİKRO YAZMASI DA YAPAR (2026-12-21, kullanıcı isteği: "mor tuşa basınca hem virman fişlerini
   * kessin hem de girildi diye işaretlesin"):** `input.sendVirman` (varsayılan `true`) açıkken, HER seçili iş emri
   * için önce Merkez depodan ÇIKAN bir sarfiyat virman fişi gönderilir (`mikroStock.previewVirman`, hammaddenin
   * kendi KANITLI Mikro yazma yoluyla — yeni bir mekanizma İCAT EDİLMEDİ), SONRA yerel kayıt "girildi" yapılır.
   * Bir iş emrinde virman BAŞARISIZ olursa (Mikro red, ağ hatası, `MIKRO_WRITE_ENABLED` kapalı) O iş emri GİRİLDİ
   * İŞARETLENMEZ (pending kalır, admin "Girildi…"yi tekrar deneyebilir) — diğerlerini ETKİLEMEZ
   * (`sweepDailyTransfers`'teki AYNI "dene ve logla", birbirinden bağımsız deneme deseni); dönüşte `failed[]`
   * bunları listeler. TÜMÜ başarısız olursa (ya da tek iş emri seçiliyse) İLK hatayı fırlatır (eski davranışla
   * tutarlı: UI'nin tekil hata gösterimi bozulmasın).
   *
   * **`input.sendVirman === false` verilirse ESKİ, SALT YEREL davranışa AYNEN döner** (tek transaction, hiçbir
   * Mikro çağrısı yok) — "Virman fişi kes (Mikro)…" düğmesiyle (farklı/elle bir hammadde ya da miktarla) ZATEN
   * manuel gönderilmiş bir iş emrini, İKİNCİ KEZ Mikro'ya göndermeden yalnız işaretlemek için. Bu düğme artık
   * TAM OLARAK bu istisna için var: hammadde ya da sarfiyat miktarı sistemin hesapladığından FARKLIYSA.
   * @param {{orders: string[], docNo?: string, kg?: number|string, note?: string, sendVirman?: boolean}} input
   * @returns {Promise<{marked: number, kg: number, failed?: {no: string, error: string}[]}>}
   */
  async markFis(input = {}, { by = null, now = Date.now() } = {}) {
    const nos = [...new Set((Array.isArray(input.orders) ? input.orders : []).map((x) => String(x)))];
    if (nos.length === 0 || nos.length > 200) throw new PlanningError('1–200 iş emri seçilmeli.');
    const docNo = text(input.docNo, 'Mikro evrak no', 40);
    const note = text(input.note, 'Not', 200);
    const sendVirman = input.sendVirman !== false;
    let override = null;
    if (input.kg !== undefined && input.kg !== null && input.kg !== '') {
      if (nos.length !== 1) throw new PlanningError('Fiş kg yalnız tek iş emri için elle girilebilir.');
      override = number(input.kg, 'Fiş kg', { max: 10_000_000 });
    }
    // ON GECIS: durum/cift-fis/agirlik dogrulamasi + hammadde/kg hesabi - SENKRON, Mikro'ya hic gidilmeden; biri
    // gecersizse TUMU reddedilir (eski davranisla ayni, "hepsi ya da hicbiri" bu asamada hala gecerli).
    const plan = [];
    for (const no of nos) {
      const w = this.#get(no);
      if (w.sampleId != null) throw new PlanningError(`${no} numune iş emri: numune için sarfiyat fişi kesilmez.`, 409, 'sample-order');
      if (w.status !== 'bitti') throw new PlanningError(`${no} bitmemiş: sarfiyat fişi yalnız biten iş emri için girilir.`, 409, 'bad-status');
      if (w.fisAt != null) throw new PlanningError(`${no} için fiş zaten girilmiş${w.fisDocNo ? ` (evrak ${w.fisDocNo})` : ''}: önce geri alın.`, 409, 'fis-exists');
      const packing = this.packing.forWorkOrder(w.no);
      const real = realConsumptionOf(w, packing, w.result?.produced ?? null);
      const kg = override ?? real.kg;
      if (kg == null) throw new PlanningError(`${no} için sarfiyat hesaplanamadı (brüt ağırlık ya da gerçekleşen adet yok): kg'ı elle girin.`, 409, 'no-weight');
      if (sendVirman && !real.material) {
        throw new PlanningError(
          `${no} için hammadde yazılı değil: Mikro'ya virman gönderilemez. Önce "Virman fişi kes (Mikro)…" ile elle gönderip, "Virman fişini de gönder" kutusunu kapatarak yalnız işaretleyin.`,
          409, 'no-material',
        );
      }
      plan.push({ no, material: real.material, kg });
    }

    if (!sendVirman) {
      // ESKI davranis, AYNEN korunur: salt yerel isaretleme, tek transaction, Mikro'ya hicbir cagri gitmez.
      let total = 0;
      this.db.tx(() => {
        for (const { no, kg } of plan) {
          this.db.updateWorkOrder(no, { fis_at: now, fis_by: by, fis_doc_no: docNo, fis_kg: kg, fis_note: note }, { by, now });
          this.db.addWorkOrderEvent(no, 'fis-girildi', `${kg} kg${docNo ? ` · evrak ${docNo}` : ''}${note ? ` · ${note}` : ''}`, { by, now });
          total += kg;
        }
      });
      return { marked: plan.length, kg: Math.round(total * 1000) / 1000 };
    }

    // YENI: her is emri icin AYRI virman (farkli hammadde/kg tasiyabilirler, bir TEK ortak virman'da birlestirilemez) -
    // biri BASARISIZ olursa digerlerini ETKILEMEZ, GIRILDI ISARETLENMEZ (pending kalir, "Girildi…" ile tekrar denenebilir).
    const marked = []; const failed = []; let firstErr = null; let total = 0;
    for (const { no, material, kg } of plan) {
      let evrakRef = docNo || null;
      try {
        // belgeNo: her iş emri KENDİ numarasıyla gönderilir (toplu akışta tek bir docNo kutusu YOKTU zaten; 2026-12-21,
        // kullanıcı isteği — Mikro'da bu sarfiyatın hangi iş emrinden geldiği "Belge No" alanından görülebilsin diye).
        const preview = this.mikroStock.previewVirman({ depotNo: MERKEZ_DEPO_NO, stockCode: material, kg, direction: 'cikan', note: note || `İş emri ${no} sarfiyat fişi`, belgeNo: no });
        const result = await this.mikroStock.send(preview);
        const evrak = result?.Data?.list?.[0] ?? {};
        if (!evrakRef && evrak.evrakno_sira != null && evrak.evrakno_sira !== '') evrakRef = `${evrak.evrakno_seri ? `${evrak.evrakno_seri}-` : ''}${evrak.evrakno_sira}`;
      } catch (err) {
        failed.push({ no, error: err.message });
        firstErr ??= err;
        continue;
      }
      this.db.updateWorkOrder(no, { fis_at: now, fis_by: by, fis_doc_no: evrakRef, fis_kg: kg, fis_note: note }, { by, now });
      this.db.addWorkOrderEvent(no, 'fis-girildi', `${kg} kg${evrakRef ? ` · evrak ${evrakRef}` : ''}${note ? ` · ${note}` : ''} · Mikro'ya virman gönderildi`, { by, now });
      total += kg;
      marked.push(no);
    }
    // Tek is emri (ya da COKLU'da HEPSI) basarisizsa ILK hatayi OLDUGU GIBI (code/status korunarak) firlat - sarmalanmis
    // yeni bir hata (ör. UI'nin `mikro-write-disabled`'a gore davranisini bozardi); kismi basarida (bazisi gitti)
    // HATA FIRLATILMAZ, `failed[]` ile raporlanir (admin kalanlari "Girildi…"yi tekrar deneyerek tamamlar).
    if (marked.length === 0 && failed.length > 0) throw firstErr;
    return { marked: marked.length, kg: Math.round(total * 1000) / 1000, failed };
  }

  /** Yanlislikla girildi isaretlenen fisi geri alir. @param {{orders: string[]}} input */
  clearFis(input = {}, { by = null, now = Date.now() } = {}) {
    const nos = [...new Set((Array.isArray(input.orders) ? input.orders : []).map((x) => String(x)))];
    if (nos.length === 0 || nos.length > 200) throw new PlanningError('1–200 iş emri seçilmeli.');
    this.db.tx(() => {
      for (const no of nos) {
        const w = this.#get(no);
        if (w.fisAt == null) throw new PlanningError(`${no} için fiş girilmemiş.`, 409, 'no-fis');
        this.db.updateWorkOrder(no, { fis_at: null, fis_by: null, fis_doc_no: null, fis_kg: null, fis_note: null }, { by, now });
        this.db.addWorkOrderEvent(no, 'fis-geri-alindi', `${w.fisKg} kg${w.fisDocNo ? ` · evrak ${w.fisDocNo}` : ''}`, { by, now });
      }
    });
    return { cleared: nos.length };
  }

  /* ------------------------------------------------------ verimlilik (E) */

  /**
   * Verimlilik raporu: iş emri penceresi x vardiya parcalari uzerinden (efficiency.js). Aralik varsayilan: bu ayin basindan bugune.
   * `stockCode` verilirse (2026-11-24, kullanici istegi: "verimlilik kisminda urun bazli bir ekran da olsun, baslangic
   * bitis tarihlerini secilecek, urun bazli olarak gosterecek"): `totals`/`matrix`/`days`/`machines`/`segments`/`atRisk`
   * YALNIZ o urune filtrelenir (Ozet/Matris/Gunluk ekranlariyla AYNI pencere/hesap, tek fark segmentlerin SUZULMESI -
   * yeni bir pure fonksiyon GEREKMEDI, `dayRows`/`matrixRows`/`summarize` zaten HERHANGI bir segment listesi uzerinde
   * calisir). `products` HER ZAMAN TUM urunler icin (filtrelenmemis) doner - "Urun" ekranindaki urun secici bu
   * listeden beslenir, boylece ayri bir "urun ara" ucu gerekmez.
   * @param {{from?: string, to?: string, machine?: string, stockCode?: string}} [q]
   */
  /**
   * [from,to] aralığındaki tüm iş emri × vardiya segmentlerini toplar (`efficiencyReport` VE `cycleCompareReport`
   * PAYLAŞIR — ikinci bir toplama döngüsü YAZILMADI). Ek işlemli ürünlerde "planlanan süre" düzeltmesi
   * (`applyExtraProcessCorrection`) burada, TEK yerde uygulanır; `allSegs` YERİNDE değişir.
   */
  #gatherSegments({ from, to, machine = '', now = Date.now() } = {}) {
    const range = this.#dayRange(from, to, now);
    const machineId = machine ? this.#machine(machine) : '';
    const rangeFrom = range.fromMs;
    const rangeTo = Math.min(range.toMs, now);
    const allSegs = [];
    if (rangeTo > rangeFrom) {
      for (const wo of this.db.listOrdersOverlapping(rangeFrom, rangeTo, machineId)) {
        if (wo.sampleId != null) continue; // numune is emri verimlilik / cevrim karsilastirmaya girmez
        // Tezgah degistirmis is emri: her donem kendi tezgahinin olay/durum/durus verisiyle ayri segmentlenir.
        machineStints(wo).forEach((stint, i) => {
          const id = stint.machineId;
          if (machineId && id !== machineId) return;
          const s = Math.max(stint.from, rangeFrom);
          const e = Math.min(stint.to ?? now, wo.finishedAt ?? now, rangeTo);
          if (e <= s) return;
          // excludePauses: bu araliktaki (duraklatilmisken tezgahin BASKA bir is emrine urettigi) olaylar bu is
          // emrinin segmentlerine SAYILMASIN; orderSegments'teki `pauses` da AYNI araliklari allottedSec'ten duser.
          allSegs.push(...orderSegments({
            wo: { ...wo, machineId: id }, from: s, to: e, events: excludePauses(this.productionEvents(id, s, e), wo.pauses, now), spans: this.spans(id, s, e),
            eventAfter: i === 0 && wo.startedAt >= rangeFrom ? wo.startedAt : -Infinity,
            reasons: this.db.downtimeReasonsFor(id, s, e), pauses: wo.pauses, now,
          }));
        });
      }
    }
    // ek islem isaretli urunlerde "planlanan sure" genelde TUM surec (tezgah + ek islem) icin girilir; verimlilik
    // bu yuzden absurd yuksek cikabilir - bu urunlerin TUM segmentlerinde planlanan/2 kullanilir (2026-12-03,
    // kullanici karari). allSegs YERINDE degisir, segs filtresi de bunu gorur (ayni obje referanslari).
    const extraProcessCorrected = applyExtraProcessCorrection(allSegs, new Set(this.db.listExtraProcessStockCodes()));
    return { allSegs, range, rangeFrom, rangeTo, machineId, extraProcessCorrected };
  }

  efficiencyReport({ from, to, machine = '', stockCode = '', now = Date.now() } = {}) {
    const { allSegs, range, rangeFrom, rangeTo, machineId, extraProcessCorrected } = this.#gatherSegments({ from, to, machine, now });
    const code = String(stockCode ?? '').trim();
    const segs = code ? allSegs.filter((x) => x.stockCode === code) : allSegs;
    const total = summarize(segs);
    const days = new Set(segs.filter((x) => x.qty > 0).map((x) => x.date)).size;
    const inv = this.listMachines().filter((m) => !machineId || m.id === machineId);
    const machines = inv.map((m) => ({ machineId: m.id, name: m.name ?? m.id, ...summarize(segs.filter((x) => x.machineId === m.id)) }));
    // "riskli" (henuz gecmedi, mevcut hizla +1 gun asilacak) VE "gecti" (termin tarihinin kendisi coktan gecmis,
    // eta hesaplanamasa bile) ikisi de listelenir; `overdue` hangisi oldugunu soyler (ekran farkli renk/ikonla cizer).
    const atRisk = this.db.listWorkOrders({ status: 'uretimde', limit: 500, samples: '0' }).items
      .filter((w) => !code || w.stockCode === code)
      .map((w) => ({ w, p: this.#progressOf(w, now) })).filter(({ p }) => p?.eta?.lateRisk || p?.overdue)
      .map(({ w, p }) => ({ no: w.no, machineId: w.machineId, stockCode: w.stockCode, productName: w.productName, dueDate: w.dueDate, etaMs: p.eta?.ms ?? null, remaining: p.remaining, overdue: p.overdue }));
    const warnings = [];
    if (total.noPlanned > 0) warnings.push(`${total.noPlanned} iş emri parçasında planlanan çevrim yok: verimliliğe katılmadı (ürün kartına planlanan süreyi girin).`);
    const lowCoverage = segs.filter((x) => x.allottedSec > 0 && x.observedSec / x.allottedSec < 0.8);
    if (lowCoverage.length > 0) warnings.push(`${lowCoverage.length} iş emri × vardiya parçasında tezgah verisi ayrılan sürenin %80'inden azını kapsıyor: kullanılabilirlik ve adet eksik olabilir.`);
    if (total.approxQty > 0) warnings.push(`${total.approxQty} adet veri kopukluğundan sonra sayıldı (adet gerçek, vardiyası yaklaşık).`);
    if (total.excludedSec > 0) warnings.push(`${Math.round(total.excludedSec / 60)} dk "Ürün değişikliği" (D1) nedeniyle verimlilik hesabından çıkarıldı.`);
    if (extraProcessCorrected.size > 0) {
      warnings.push(`${extraProcessCorrected.size} ek işlemli üründe verimlilik absürt yüksek çıktığı için planlanan süre/2 ile hesaplandı (ürün kartındaki "ek işlem" işareti).`);
    }
    const products = productRows(allSegs).map((p) => ({ ...p, extraProcessCorrected: extraProcessCorrected.has(p.stockCode) }));
    return {
      from: range.fromKey, to: range.toKey, machine: machineId || null, now,
      stockCode: code || null, productName: code ? (segs[0]?.productName ?? allSegs.find((x) => x.stockCode === code)?.productName ?? null) : null,
      totals: { ...total, days, avgDailyQty: days > 0 ? Math.round(total.qty / days) : null },
      segments: segs, matrix: matrixRows(segs, { rangeFrom, rangeTo }), days: dayRows(segs), machines, products, atRisk, warnings,
    };
  }

  /**
   * Çevrim karşılaştırma (Analiz, 2026-12-11, kullanıcı isteği): "gerçekleşen saniye" (tezgahın kendi çevrim
   * sayacından ÖLÇÜLEN, yalnız gerçek kesme/işleme süresi — duruş/ara dahil değil) ile Mikro'dan gelen
   * "planlanan saniye"yi (ürün kartı) ürün bazında ve ürün × gün bazında yan yana koyar. `efficiencyReport`
   * ile AYNI segment toplama mekanizmasını (`#gatherSegments`) kullanır — ikinci bir "gerçek adet/çevrim"
   * hesabı İCAT EDİLMEDİ, yalnız `productRows`/`productDayRows` (`efficiency.js`) çağrılır.
   * @param {{from?: string, to?: string, machine?: string, stockCodes?: string[], now?: number}} [q]
   *   stockCodes: ürün aratıp tek tek seçme ya da çoklu seçim — verilirse yalnız o ürünler; boşsa/verilmezse
   *   aralıktaki TÜM ürünler (gün bazlı görünüm bu durumda büyük çıkabilir, ekran önce ürün seçmeyi önerir).
   */
  cycleCompareReport({ from, to, machine = '', stockCodes = [], now = Date.now() } = {}) {
    const { allSegs, range } = this.#gatherSegments({ from, to, machine, now });
    const wanted = new Set((stockCodes ?? []).map((c) => String(c).trim()).filter(Boolean));
    const segs = wanted.size > 0 ? allSegs.filter((s) => wanted.has(s.stockCode)) : allSegs;
    // Gun bazli kirilim (productDayRows) yalnizca BELIRLI urun(ler) secilince hesaplanir (bos secimde ürün ×
    // gün kombinasyonu — yüzlerce ürün × onlarca gün — bosuna hesaplanmasin diye); "Ürün bazlı" görünüm her
    // zaman TUM urunleri dondurur (hem kendi tablosu hem gun-bazli secimin arama kaynagi icin).
    return { from: range.fromKey, to: range.toKey, stockCodes: [...wanted], products: productRows(segs), days: wanted.size > 0 ? productDayRows(segs) : [] };
  }

  cycleCompareCsv(query = {}, view = 'urun') {
    const e = this.cycleCompareReport(query);
    const range = `${e.from}_${e.to}`;
    const diff = (planned, measured) => (planned != null && measured != null ? Math.round((measured - planned) * 100) / 100 : null);
    const diffPct = (planned, measured) => (planned > 0 && measured != null ? Math.round(((measured - planned) / planned) * 1000) / 10 : null);
    if (view === 'gun') {
      return {
        filename: `cevrim-karsilastirma-gun-${range}.csv`,
        text: csvDocument(['Tarih', 'Stok kodu', 'Ürün', 'Adet', 'Planlanan çevrim (sn)', 'Ölçülen çevrim (sn)', 'Fark (sn)', 'Fark (%)'],
          e.days.map((x) => [x.date, x.stockCode, x.productName, x.qty, x.plannedSec, x.measuredCycleSec, diff(x.plannedSec, x.measuredCycleSec), diffPct(x.plannedSec, x.measuredCycleSec)])),
      };
    }
    return {
      filename: `cevrim-karsilastirma-urun-${range}.csv`,
      text: csvDocument(['Stok kodu', 'Ürün', 'Adet', 'Planlanan çevrim (sn)', 'Ölçülen çevrim (sn)', 'Fark (sn)', 'Fark (%)'],
        e.products.map((x) => [x.stockCode, x.productName, x.qty, x.plannedSec, x.measuredCycleSec, diff(x.plannedSec, x.measuredCycleSec), diffPct(x.plannedSec, x.measuredCycleSec)])),
    };
  }

  /** Bitmiş bir iş emrinin üretilen adedi + iki hurda kaynağı (paketleme + üretim/karantina). @see scrap.js */
  #scrapRowOf(w) {
    const produced = w.result?.produced ?? 0;
    const packingScrap = this.packing.forWorkOrder(w.no).scrap;
    const quarantineScrap = this.quarantine.scrapForWorkOrder(w.no);
    const totalScrap = packingScrap + quarantineScrap;
    return {
      no: w.no, codeKey: w.codeKey, stockCode: w.stockCode, productName: w.productName, machineId: w.machineId, finishedAt: w.finishedAt,
      produced, packingScrap, quarantineScrap, totalScrap, scrapRate: produced > 0 ? Math.round((totalScrap / produced) * 10000) / 100 : null,
    };
  }

  /**
   * HURDA ANALİZİ (Analiz, 2026-12-09, kullanıcı isteği): üretimde Hurda Girişi'ne (karantina, `quarantine.js`)
   * çekilen hurda ile paketlemede fark edilen hurda (`packing_rows.scrap_qty`) BİRLEŞTİRİLİR. Yalnız BİTMİŞ iş
   * emirleri (üretilen adet kesinleşmiş — kullanıcı kararı, üretimdeki canlı sayımla rapor değişmesin); ÜRÜN
   * BAZINDA TOPLANIR (`groupScrapByProduct`, bkz. `scrap.js` dosya başlığı — "3000 adet yapılmış, 300 hurda çıkmış"
   * bir iş emrine değil, bir ürünün seçili aralıktaki TÜM iş emirlerinin toplamınadır).
   * `minProduced` (varsayılan 2000, kullanıcının kendi örneği): yalnız TOPLAM üretilen adedi BUNU AŞAN ürünler
   * listelenir — eşik hurda adedine değil üretilen adede uygulanır. `stockCodes` verilirse (0 ya da daha fazla
   * ürün seçimi, Çevrim karşılaştırma'daki `stockCodes` ile AYNI desen) o ürünlerin TEK TEK iş emirleri `orders`'ta
   * da döner — "bu ürünün 300 hurdasının hangi iş emrinden geldiği" sorusuna drill-down için.
   * @param {{from?: string, to?: string, machine?: string, minProduced?: number|string, stockCodes?: string[], now?: number}} [q]
   */
  scrapReport({ from, to, machine = '', minProduced, stockCodes = [], now = Date.now() } = {}) {
    const threshold = minProduced == null || minProduced === '' ? 2000 : Number(minProduced);
    if (!Number.isFinite(threshold) || threshold < 0) throw new PlanningError('Üretilen adet eşiği 0 ya da daha büyük bir sayı olmalı.');
    const range = this.#dayRange(from, to, now);
    const machineId = machine ? this.#machine(machine) : '';
    // numune is emirleri hurda analizine girmez
    const all = this.db.listFinishedBetween(range.fromMs, range.toMs).filter((w) => w.sampleId == null && (!machineId || w.machineId === machineId));
    const rows = all.map((w) => this.#scrapRowOf(w));
    // wanted (secili urunler) once hesaplanir: CSV indirme "yalniz tikli urunler" isteyebilir (2026-12-11, kullanici
    // bulgusu: ekrandaki onay kutulari CSV'yi hic etkilemiyordu) - products de bu secime gore daralir. Ekrandaki
    // TAM listeyi gostermek icin cagiran (dashboard) stockCodes'u BOS birakir (qs(false)); CSV icin dolu gonderir.
    const wanted = new Set((stockCodes ?? []).map((c) => String(c).trim()).filter(Boolean));
    const products = groupScrapByProduct(rows).filter((g) => g.produced > threshold && (wanted.size === 0 || wanted.has(g.stockCode)));
    const orders = wanted.size > 0 ? rows.filter((r) => wanted.has(r.stockCode)).sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0)) : [];
    return { from: range.fromKey, to: range.toKey, machine: machineId || null, minProduced: threshold, stockCodes: [...wanted], products, orders };
  }

  scrapCsv(query = {}, view = 'urun') {
    const e = this.scrapReport(query);
    const range = `${e.from}_${e.to}`;
    if (view === 'is-emri') {
      return {
        filename: `hurda-analizi-is-emri-${range}.csv`,
        text: csvDocument(
          ['İş emri', 'Stok kodu', 'Ürün', 'Tezgah', 'Bitiş', 'Üretilen', 'Paketleme hurda', 'Üretim (karantina) hurda', 'Toplam hurda', 'Hurda oranı (%)'],
          e.orders.map((x) => [x.no, x.stockCode, x.productName, x.machineId, x.finishedAt ? new Date(x.finishedAt).toLocaleString('tr-TR', { hour12: false }) : null,
            x.produced, x.packingScrap, x.quarantineScrap, x.totalScrap, x.scrapRate]),
        ),
      };
    }
    return {
      filename: `hurda-analizi-urun-${range}.csv`,
      text: csvDocument(
        ['Stok kodu', 'Ürün', 'İş emri sayısı', 'Üretilen', 'Paketleme hurda', 'Üretim (karantina) hurda', 'Toplam hurda', 'Hurda oranı (%)'],
        e.products.map((x) => [x.stockCode, x.productName, x.orders, x.produced, x.packingScrap, x.quarantineScrap, x.totalScrap, x.scrapRate]),
      ),
    };
  }

  /**
   * HURDA ANALİZİ — "Miktarlar" görünümü (`scrapReport`/"Analiz"in YANINDA yeni bir sekme, bkz. `scrap.js` dosya
   * başı): ürün bazında Paketleme/Üretim/Müşteri kaynaklarını AYRI sütunlarda gösterir, iş emrine bağlılık
   * ARANMAZ (Hurda Girişi kayıtlarının çoğu hiç iş emrine bağlanmıyor). **TARİH ARALIĞI** ("Analiz"deki
   * `#dayRange` ile AYNI varsayılan/kısıt — vars. bu ayın başından bugüne, en çok 400 gün; 2026-12-17, kullanıcı
   * isteği: "all time veri üzerinden olmasın, 10-14 arası seçilince o tarihteki veriler gelsin") — paketleme
   * satırının KENDİ vardiya gününe (`packing_rows.day`), Hurda Girişi kaydının GİRİŞ tarihine
   * (`quarantine_entries.entered_on`) göre süzülür; tezgah/eşik filtresi yine YOK. "Analiz" (`scrapReport`)
   * DEĞİŞMEDİ, bu TAMAMEN AYRI bir hesap.
   */
  scrapQuantitiesReport({ from, to, now = Date.now() } = {}) {
    const range = this.#dayRange(from, to, now);
    const packingRows = this.packing.scrapByProduct({ fromKey: range.fromKey, toKey: range.toKey });
    const quarantineRows = this.quarantine.quantitiesByProduct({ fromMs: range.fromMs, toMs: range.toMs });
    return { from: range.fromKey, to: range.toKey, products: groupScrapQuantities({ packingRows, quarantineRows }) };
  }

  scrapQuantitiesCsv(query = {}) {
    const e = this.scrapQuantitiesReport(query);
    const range = `${e.from}_${e.to}`;
    return {
      filename: `hurda-analizi-miktarlar-${range}.csv`,
      text: csvDocument(
        ['Stok kodu', 'Ürün', 'Paketleme hurda', 'Üretim parti miktarı', 'Üretim hurda miktarı', 'Müşteri parti miktarı', 'Müşteri hurda miktarı', 'Toplam hurda'],
        e.products.map((x) => [x.stockCode, x.productName, x.paketlemeScrap, x.uretimBatchQty, x.uretimScrapQty, x.musteriBatchQty, x.musteriScrapQty, x.totalScrap]),
      ),
    };
  }

  /**
   * Durus raporu: nedenlerin dakikalari (tezgah x uretim gunu x kod) ve nedeni belirsiz kalan olculmus durus. Dakika telemetriden, neden insandan.
   * @param {{from?: string, to?: string, machine?: string}} [q]
   */
  downtimeReport({ from, to, machine = '', now = Date.now() } = {}) {
    const range = this.#dayRange(from, to, now);
    const machineId = machine ? this.#machine(machine) : '';
    const rangeFrom = range.fromMs;
    const rangeTo = Math.min(range.toMs, now);
    const codeInfo = new Map(this.db.listDowntimeCodes({ activeOnly: false }).map((c) => [c.code, c]));
    const rows = new Map();
    const unknown = new Map();
    const stats = new Map();
    const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms);
    const inv = this.listMachines().filter((m) => !machineId || m.id === machineId);
    for (const m of inv) {
      const st = { machineId: m.id, name: m.name ?? m.id, stopMs: 0, reasonMs: 0, unknownMs: 0 };
      stats.set(m.id, st);
      if (rangeTo <= rangeFrom) continue;
      const reasons = this.db.downtimeReasonsBetween(rangeFrom, rangeTo, m.id);
      for (const rs of reasons) {
        for (const part of splitByShift(Math.max(rs.from, rangeFrom), Math.min(rs.to, rangeTo))) {
          const ms = part.to - part.from;
          add(rows, `${part.date}|${m.id}|${rs.code}`, ms);
          st.reasonMs += ms;
        }
      }
      for (const stop of attachReasons(buildStops(this.spans(m.id, rangeFrom, rangeTo), { minMs: this.downtimeMinMs, now }), reasons)) {
        st.stopMs += stop.durationMs;
        for (const u of stop.uncovered) {
          for (const part of splitByShift(u.from, u.to)) {
            const ms = part.to - part.from;
            add(unknown, `${part.date}|${m.id}`, ms);
            st.unknownMs += ms;
          }
        }
      }
    }
    const min = (ms) => Math.round((ms / 60_000) * 10) / 10;
    const dataRows = [...rows.entries()].map(([k, ms]) => {
      const [date, mid, code] = k.split('|');
      const c = codeInfo.get(code);
      return { date, machineId: mid, code, name: c?.name ?? code, group: c?.group ?? null, kind: c?.kind ?? code[0], minutes: min(ms) };
    }).sort((a, b) => (a.date === b.date ? a.machineId.localeCompare(b.machineId) || a.code.localeCompare(b.code, 'tr', { numeric: true }) : a.date < b.date ? -1 : 1));
    const unknownRows = [...unknown.entries()].map(([k, ms]) => { const [date, mid] = k.split('|'); return { date, machineId: mid, minutes: min(ms) }; })
      .sort((a, b) => (a.date === b.date ? a.machineId.localeCompare(b.machineId) : a.date < b.date ? -1 : 1));
    const byCode = new Map();
    for (const x of dataRows) {
      const c = byCode.get(x.code) ?? { code: x.code, name: x.name, group: x.group, kind: x.kind, minutes: 0 };
      c.minutes = Math.round((c.minutes + x.minutes) * 10) / 10;
      byCode.set(x.code, c);
    }
    const totalReason = dataRows.reduce((a, x) => a + x.minutes, 0);
    const totalUnknown = unknownRows.reduce((a, x) => a + x.minutes, 0);
    return {
      from: range.fromKey, to: range.toKey, machine: machineId || null, minStopMinutes: Math.round(this.downtimeMinMs / 60_000),
      codes: [...byCode.values()].sort((a, b) => b.minutes - a.minutes),
      rows: dataRows, unknown: unknownRows,
      machines: [...stats.values()].map((s) => ({
        machineId: s.machineId, name: s.name, stopMin: min(s.stopMs), reasonMin: min(s.reasonMs), unknownMin: min(s.unknownMs),
        coverage: s.stopMs > 0 ? Math.round(Math.min(1, s.reasonMs / s.stopMs) * 1000) / 1000 : null,
      })),
      totals: {
        stopMin: Math.round((totalReason + totalUnknown) * 10) / 10, reasonMin: Math.round(totalReason * 10) / 10, unknownMin: Math.round(totalUnknown * 10) / 10,
        coverage: totalReason + totalUnknown > 0 ? Math.round((totalReason / (totalReason + totalUnknown)) * 1000) / 1000 : null,
      },
    };
  }

  /** Verimlilik / durus dokumu (Excel CSV). view: gunluk | matris | urun | tezgah | durus | durus-kod-gun */
  efficiencyCsv(query = {}, view = 'gunluk') {
    const pct = (v) => (v == null ? null : Math.round(v * 1000) / 10);
    const hours = (sec) => (sec == null ? null : Math.round((sec / 3600) * 100) / 100);
    if (view === 'durus' || view === 'durus-kod-gun') {
      const d = this.downtimeReport(query);
      const range = `${d.from}_${d.to}`;
      if (view === 'durus') {
        return {
          filename: `durus-${range}.csv`,
          text: csvDocument(['Tarih', 'Tezgah', 'Kod', 'Duruş nedeni', 'Grup', 'Tür', 'Dakika'], [
            ...d.rows.map((x) => [x.date, x.machineId, x.code, x.name, x.group, x.kind, x.minutes]),
            ...d.unknown.map((x) => [x.date, x.machineId, '—', 'Nedeni belirsiz (ölçülmüş duruş)', null, null, x.minutes]),
          ]),
        };
      }
      // kod x gun (Excel DURUS sayfasinin duzeni): satir = kod, sutun = gun; secili tezgah ya da tum tezgahlarin toplami
      const days = [...new Set([...d.rows.map((x) => x.date), ...d.unknown.map((x) => x.date)])].sort();
      const cell = new Map();
      for (const x of d.rows) cell.set(`${x.code}|${x.date}`, (cell.get(`${x.code}|${x.date}`) ?? 0) + x.minutes);
      for (const x of d.unknown) cell.set(`—|${x.date}`, (cell.get(`—|${x.date}`) ?? 0) + x.minutes);
      const codes = [...d.codes.map((c) => [c.code, c.name]), ['—', 'Nedeni belirsiz']];
      return {
        filename: `durus-kod-gun-${range}.csv`,
        text: csvDocument(['Kod', 'Duruş nedeni', ...days, 'Toplam'], codes.map(([code, name]) => {
          const vals = days.map((day) => (cell.has(`${code}|${day}`) ? Math.round(cell.get(`${code}|${day}`) * 10) / 10 : null));
          return [code, name, ...vals, Math.round(vals.reduce((a, v) => a + (v ?? 0), 0) * 10) / 10];
        })),
      };
    }
    const e = this.efficiencyReport(query);
    const range = `${e.from}_${e.to}`;
    if (view === 'matris') {
      return {
        filename: `verimlilik-matris-${range}.csv`,
        text: csvDocument(['Tarih', 'Vardiya', 'Tezgah', 'Ürünler', 'Ayrılan süre (sa)', 'Atanmamış süre (sa)', 'Adet', 'Verimlilik (%)', 'Kullanılabilirlik (%)', 'Performans (%)'],
          e.matrix.map((x) => [x.date, x.label, x.machineId, x.products.join(' + '), hours(x.allottedSec), hours(x.unassignedSec), x.qty, pct(x.efficiency), pct(x.availability), pct(x.performance)])),
      };
    }
    if (view === 'urun') {
      return {
        filename: `verimlilik-urun-${range}.csv`,
        text: csvDocument(['Stok kodu', 'Ürün', 'Ayrılan süre (sa)', 'Adet', 'Planlanan çevrim (sn)', 'Ölçülen çevrim (sn)', 'Gerçekleşen (ayrılan ÷ adet, sn)', 'Verimlilik (%)', 'Kullanılabilirlik (%)', 'Performans (%)', 'Öneri'],
          e.products.map((x) => [x.stockCode, x.productName, hours(x.allottedSec), x.qty, x.plannedSec, x.measuredCycleSec, x.realizedSec, pct(x.efficiency), pct(x.availability), pct(x.performance),
            x.suggestion ? `planlanan süre fazla temkinli olabilir: ölçülen çevrim ${x.suggestion.plannedSec} sn` : null])),
      };
    }
    if (view === 'tezgah') {
      return {
        filename: `verimlilik-tezgah-${range}.csv`,
        text: csvDocument(['Tezgah', 'Ayrılan süre (sa)', 'Adet', 'Verimlilik (%)', 'Kullanılabilirlik (%)', 'Performans (%)', 'Brüt (kg)', 'Net (kg)', 'Talaş (kg)'],
          e.machines.map((x) => [x.machineId, hours(x.allottedSec), x.qty, pct(x.efficiency), pct(x.availability), pct(x.performance), x.grossKg, x.netKg, x.scrapKg])),
      };
    }
    // gunluk: "Aylik Uretim Karti" gunluk satirlari (tezgah x vardiya x urun)
    return {
      filename: `uretim-karti-gunluk-${range}.csv`,
      text: csvDocument(['Tarih', 'Vardiya', 'Tezgah', 'İş emri', 'Stok kodu', 'Ürün', 'Ayrılan süre (sn)', 'Planlanan çevrim (sn)', 'Hedef adet', 'Adet', 'Verimlilik (%)', 'Kullanılabilirlik (%)', 'Performans (%)', 'Brüt birim (g)', 'Net birim (g)', 'Brüt toplam (kg)', 'Net toplam (kg)', 'Talaş (kg)'],
        e.segments.map((x) => {
          const sum = summarize([x]);
          return [x.date, x.label, x.machineId, x.woNo, x.stockCode, x.productName, x.allottedSec, x.plannedSec, x.plannedSec ? Math.round(x.allottedSec / x.plannedSec) : null, x.qty, pct(sum.efficiency), pct(sum.availability), pct(sum.performance),
            x.grossKg == null ? null : Math.round(x.grossKg * 1_000_000) / 1000, x.netKg == null ? null : Math.round(x.netKg * 1_000_000) / 1000, sum.grossKg, sum.netKg, sum.scrapKg];
        })),
    };
  }

  /* ------------------------------------------------------------- kasalar (K) */

  /** (from, to] araliginda is emrine sayilan adet (supheli sayac sicramalari haric) ve veri kopuklugundan sonra sayilan (zamani kesin olmayan) kismi. */
  #countBetween(w, from, to, now = Date.now()) {
    const evs = this.orderEvents(w, from + 1, to, now).filter((e) => !e.suspect);
    return { qty: evs.reduce((a, e) => a + e.qty, 0), approx: evs.reduce((a, e) => a + (e.gapMs > 0 ? e.qty : 0), 0) };
  }

  /** Kasa + hesaplananlar: acik kasanin adedi canli sayilir; sayac farki; paketlenen - sayilan fark. */
  #crateView(c, now) {
    const open = c.state === 'acik';
    const live = open ? this.#countBetween(this.db.getWorkOrder(c.woNo), c.openedAt, now, now) : null;
    const countedQty = open ? live.qty : c.countedQty;
    return {
      ...c,
      countedQty,
      shift: (({ date, label }) => ({ date, label }))(shiftOf(c.openedAt)), // kartta TARIH / VARDIYA (kasanin acildigi vardiya)
      approxQty: open ? live.approx : c.approxQty,
      counterDiff: c.startTotal != null && c.endTotal != null ? c.endTotal - c.startTotal : null,
      packDiff: c.packedQty != null && countedQty != null ? c.packedQty - countedQty : null,
    };
  }

  /** Is emrinin kasalari ve toplamlar; `unassigned`: telemetrinin saydigi ama hicbir kasaya atanmayan adet (kasa acik degilken uretilenler). */
  #cratesSummary(w, progress, now) {
    const items = this.db.cratesOfWo(w.no).map((c) => this.#crateView(c, now));
    const counted = items.reduce((a, c) => a + (c.countedQty ?? 0), 0);
    return {
      items,
      totals: {
        count: items.length,
        open: items.some((c) => c.state === 'acik'),
        unpacked: items.filter((c) => c.state === 'kapali').length,
        rejected: items.filter((c) => c.state === 'ret').length, // ret edilen kasalar paketlemeye gitmez
        rejectedCounted: items.filter((c) => c.state === 'ret').reduce((a, c) => a + (c.countedQty ?? 0), 0),
        counted,
        packed: items.reduce((a, c) => a + (c.packedQty ?? 0), 0),
        unassigned: progress ? progress.produced - counted : null,
      },
    };
  }

  /** Kasayi kapatir (islem icinde cagrilir): sayilan adet telemetriden, bitis sayaci canliysa tezgahtan. */
  #closeCrateRow(c, { by, person, to, now, auto = false, event = 'kasa-kapandi', extra = '' }) {
    const w = this.db.getWorkOrder(c.woNo);
    const { qty, approx } = this.#countBetween(w, c.openedAt, to, now);
    // duraklatilmis is emrinde sayac artik baska isin: kaydedilmez
    const live = w.status !== 'duraklatildi' && Math.abs(now - to) <= 120_000 ? this.liveMachine(c.machineId) : null;
    const endTotal = live?.connected && Number.isInteger(live.partTotal) ? live.partTotal : null;
    this.db.updateCrate(c.id, { closed_at: to, closed_by: by, closed_person: person, end_total: endTotal, counted_qty: qty, approx_qty: approx });
    const parts = [`${c.cardNo} · ~${qty} adet (sayaç)`];
    if (person) parts.push(person);
    if (extra) parts.push(extra);
    if (auto) parts.push('iş emri kapanırken otomatik kapatıldı');
    this.db.addWorkOrderEvent(c.woNo, event, parts.join(' · '), { by, now });
  }

  #crate(id) {
    const c = this.db.getCrate(Number(id));
    if (!c) throw new PlanningError('Kasa bulunamadı.', 404);
    return c;
  }

  /**
   * Yeni kasa ac ("kasaya doluyor"): yalniz URETIMDEKI is emrinde, ayni anda tek acik kasa. Kart numarasini sistem verir (K000001...),
   * tezgahin o anki omur boyu sayaci kaydedilir (canliysa).
   * @param {{person?: string, note?: string}} [input]
   */
  openCrate(woNo, input = {}, { by = null, now = Date.now() } = {}) {
    const w = this.#get(woNo);
    if (w.status !== 'uretimde') throw new PlanningError('Kasa yalnız üretimdeki iş emrinde açılır.', 409, 'bad-status');
    const open = this.db.openCrateOfWo(w.no);
    if (open) throw new PlanningError(`${open.cardNo} numaralı kasa zaten açık: önce onu kapatın.`, 409, 'crate-open');
    const person = text(input.person, 'Yapan kişi', 60);
    const note = text(input.note, 'Not', 200);
    const live = this.liveMachine(w.machineId);
    const startTotal = live?.connected && Number.isInteger(live.partTotal) ? live.partTotal : null;
    const id = this.db.tx(() => {
      const { next } = this.db.nextCrateSeq();
      const cid = this.db.insertCrate({ seq: next, woNo: w.no, machineId: w.machineId, openedAt: now, openedBy: by, openedPerson: person, startTotal, note });
      this.db.addWorkOrderEvent(w.no, 'kasa-acildi', `K${String(next).padStart(6, '0')}${person ? ` · ${person}` : ''}${startTotal != null ? ` · sayaç ${startTotal}` : ''}`, { by, now });
      return cid;
    });
    const warnings = [];
    if (startTotal == null) warnings.push(`${w.machineId} tezgahından şu an veri gelmiyor: başlangıç sayacı kaydedilemedi; kasanın adedi tahmin edilemeyebilir (kesin adet paketlemede girilir).`);
    return { ...this.#crateView(this.db.getCrate(id), now), warnings };
  }

  /**
   * ÜRÜN TANITIM KARTI BAS (tek adım): kasa doldu, usta o üretimin iş emrinden kartı basar, kartı kasaya atıp paketlemeye yollar.
   * Her basış bir KASA kaydıdır (kart numarasını sistem verir, K000001...): önceki kartın basıldığı andan (ilk kartta iş emrinin
   * başlangıcından) şimdiye kadar tezgahın saydığı adet (telemetri, TAHMİN) ve tezgah sayacı kaydedilir; kesin adet paketlemede girilir.
   * Üretimdeki ya da bitmiş iş emrinde basılır (kasa iş emri bitirildikten sonra da doldurulabilir). Eski akıştan kalma AÇIK kasa varsa
   * o kapatılır ve kart olur. Kartta GKK rapor no boşsa basarken yazılabilir (iş emrine işlenir, geçmişe yazılır).
   * @param {{person?: string, gkkReportNo?: string, steps?: {washTo?: boolean, washDone?: boolean, dryTo?: boolean, dryDone?: boolean, annealTo?: boolean, annealDone?: boolean},
   *          issueReason?: string, reworkQty?: number|string, scrapQty?: number|string, hasExtraProcess?: boolean}} [input]
   *   steps: kartta tiklenen işlemler (yıkamaya gidecek/yıkandı, kurutmaya gidecek/kurutuldu, tavlamaya gidecek/tavlandı); verilmezse hiçbiri işaretli değil
   *   reject: kartta "ÜRÜN RET" tiki: ret edilen kasa PAKETLEMEYE GİTMEZ (tekrar işleme ya da hurdaya ayrılır); verilmezse ret değil
   *   issueReason/reworkQty/scrapQty: problem BAŞTAN biliniyorsa kart basılırken de yazılabilir; çoğu zaman sorun
   *   SONRADAN fark edilir — o zaman `reportCrateIssue` ile ayrıca kaydedilir/düzeltilir (bkz. CLAUDE.md §6).
   *   hasExtraProcess: "Ek işlem var mı?" Var işaretlenince ürün kartına KALICI yazılır (`products.has_extra_process`);
   *   "Hayır"/verilmezse BU KAYDA dokunulmaz (yalnız pozitif sinyal yazılır). Verimlilik hesabı bunu kullanır
   *   (2026-12-03, kullanıcı kararı: ek işlemli üründe verimlilik absürt yüksekse planlanan süre/2 ile hesaplanır).
   */
  issueCard(woNo, input = {}, { by = null, now = Date.now() } = {}) {
    const w = this.#get(woNo);
    if (w.status !== 'uretimde' && w.status !== 'bitti' && w.status !== 'duraklatildi') {
      throw new PlanningError('Ürün tanıtım kartı yalnız üretimdeki, duraklatılmış ya da bitmiş iş emri için basılır.', 409, 'bad-status');
    }
    const person = text(input.person, 'Yapan kişi', 60);
    const gkk = input.gkkReportNo === undefined ? undefined : text(input.gkkReportNo, 'GKK rapor no', 40);
    if (gkk) this.#assertGkk(w, { ...w, gkkReportNo: gkk });
    const steps = parseSteps(input.steps) ?? parseSteps({}); // işaretler her kartta açıkça yazılır (verilmeyen = işaretsiz)
    const reject = parseReject(input.reject);
    const issue = parseIssueFields(input);
    const hasExtraProcess = parseHasExtraProcess(input.hasExtraProcess);
    const items = this.db.cratesOfWo(w.no); // iptal edilmiş değil, kart numarası sırasıyla
    const open = items.find((c) => c.state === 'acik') ?? null;
    const last = [...items].reverse().find((c) => c.closedAt != null) ?? null;
    const endsAt = w.status === 'bitti' ? (w.finishedAt ?? now) : w.status === 'duraklatildi' ? w.pauses.at(-1).from : now;
    const to = Math.max(endsAt, open?.openedAt ?? 0);
    // tezgah degistiyse yeni kart en erken son donemin basindan baslar (eski tezgahin kartsiz adedi karta girmez)
    const stints = machineStints(w);
    const stintStart = stints.length > 1 ? stints.at(-1).from : null;
    const openedAt = Math.min(Math.max(last?.closedAt ?? w.startedAt ?? to, stintStart ?? 0), to);
    const startTotal = !last || (stintStart != null && last.closedAt < stintStart) ? (w.startTotal ?? null) : last.endTotal;

    const id = this.db.tx(() => {
      let cid;
      if (open) cid = open.id;
      else {
        const { next } = this.db.nextCrateSeq();
        cid = this.db.insertCrate({ seq: next, woNo: w.no, machineId: w.machineId, openedAt, openedBy: by, openedPerson: person, startTotal, note: null });
      }
      if (gkk !== undefined && gkk !== null && gkk !== (w.gkkReportNo ?? null)) {
        const { cols, changed } = this.#diffFields(w, { gkkReportNo: gkk });
        if (changed.length > 0) {
          this.db.updateWorkOrder(w.no, cols, { by, now });
          this.db.addWorkOrderEvent(w.no, 'guncellendi', `${changed.join('; ')} (ürün tanıtım kartı basılırken)`.slice(0, 500), { by, now });
        }
      }
      this.db.updateCrate(cid, { ...stepsToColumns(steps), reject: reject ? 1 : 0, ...issueFieldsToColumns(issue) });
      this.#closeCrateRow(this.db.getCrate(cid), { by, person, to, now, event: 'kart-basildi', extra: [reject ? 'ÜRÜN RET (paketlemeye gitmez)' : '', stepsText(steps), issueFieldsText(issue)].filter(Boolean).join(' · ') });
      // "Ek işlem var mı?" Var işaretlenince ürün kartına KALICI yazılır (box_qty öğrenmesiyle AYNI desen, `edited`'e
      // dokunmaz) - verimlilik hesabı bunu kullanır (bkz. efficiency.js#applyExtraProcessCorrection, CLAUDE.md §6).
      if (hasExtraProcess) this.db.markExtraProcess(w.codeKey, now);
      return cid;
    });

    const v = this.#crateView(this.db.getCrate(id), now);
    const warnings = [];
    if (reject) warnings.push(`${v.cardNo} RET olarak basıldı: bu kasa paketlemeye gitmez (Paketleme listesine düşmez); tekrar işleme ya da hurdaya ayrılır.`);
    if (v.countedQty === 0) warnings.push('Önceki karttan bu yana tezgahta hiç parça sayılmadı: kart gereksiz basılmış olabilir (tezgah verisi geliyor mu, doğru iş emri mi?).');
    if (last && !open && to - last.closedAt < 120_000) warnings.push(`Az önce (${Math.max(1, Math.round((to - last.closedAt) / 1000))} sn önce) ${last.cardNo} basıldı: aynı kasa için ikinci kart basıyor olabilirsiniz. Yanlışsa kartı iptal edin.`);
    if (v.endTotal == null && w.status === 'uretimde') warnings.push(`${w.machineId} tezgahından şu an veri gelmiyor: sayaç kaydedilemedi; kasanın adedi tahmin edilemeyebilir (kesin adet paketlemede girilir).`);
    return { ...v, issuedAt: v.closedAt, warnings };
  }

  /** Kasayi kapat: sayilan adet (telemetri) ve bitis sayaci kaydedilir. Kesin adet paketlemede girilir. @param {{person?: string}} [input] */
  closeCrate(id, input = {}, { by = null, now = Date.now() } = {}) {
    const c = this.#crate(id);
    if (c.state === 'iptal') throw new PlanningError('İptal edilmiş kasa kapatılamaz.', 409, 'bad-status');
    if (c.state !== 'acik') throw new PlanningError(`${c.cardNo} numaralı kasa zaten kapalı.`, 409, 'bad-status');
    const person = text(input.person, 'Yapan kişi', 60);
    this.db.tx(() => this.#closeCrateRow(c, { by, person, to: now, now }));
    const v = this.#crateView(this.db.getCrate(c.id), now);
    const warnings = [];
    if (v.countedQty === 0) warnings.push('Bu kasa için hiç parça sayılmadı: tezgah verisi ya da kasa açma/kapama zamanı kontrol edilmeli.');
    return { ...v, warnings };
  }

  /**
   * Paketleme sayimi: paketlemede belli bir adetle paketlenen KESIN adet (kasa kapandiktan sonra). Duzeltme icin yeniden girilebilir.
   * @param {{qty: number|string, person?: string}} input
   */
  packCrate(id, input = {}, { by = null, now = Date.now() } = {}) {
    const c = this.#crate(id);
    if (c.state === 'iptal') throw new PlanningError('İptal edilmiş kasa paketlenemez.', 409, 'bad-status');
    if (c.state === 'acik') throw new PlanningError(`${c.cardNo} numaralı kasa hâlâ açık: önce kapatın.`, 409, 'crate-open');
    if (c.state === 'ret') throw new PlanningError(`${c.cardNo} numaralı kasa RET edilmiş: paketlemeye gitmez (tekrar işleme ya da hurdaya ayrılır).`, 409, 'rejected');
    const q = typeof input.qty === 'number' ? input.qty : Number(String(input.qty ?? '').trim().replace(/\./g, '').replace(',', '.'));
    if (!Number.isInteger(q) || q < 1 || q > 1_000_000) throw new PlanningError('Paketlenen adet 1 ile 1.000.000 arasında bir tam sayı olmalı.');
    const person = text(input.person, 'Yapan kişi', 60);
    this.db.tx(() => {
      this.db.updateCrate(c.id, { packed_qty: q, packed_at: now, packed_by: by, packed_person: person });
      const parts = [`${c.cardNo} · ${q} adet${c.packedQty != null ? ` (önceki ${c.packedQty})` : ''}`];
      if (person) parts.push(person);
      this.db.addWorkOrderEvent(c.woNo, 'kasa-paketlendi', parts.join(' · '), { by, now });
    });
    return this.#crateView(this.db.getCrate(c.id), now);
  }

  /** Yanlis acilan kasayi iptal et (paketlenmis kasa iptal edilemez). @param {{reason: string}} input */
  voidCrate(id, input = {}, { by = null, now = Date.now() } = {}) {
    const c = this.#crate(id);
    if (c.state === 'iptal') throw new PlanningError('Kasa zaten iptal edilmiş.', 409, 'bad-status');
    if (c.packedQty != null) throw new PlanningError('Paketlenmiş kasa iptal edilemez (paketleme adedi girilmiş).', 409, 'packed');
    const why = text(input.reason, 'İptal nedeni', 200);
    if (why === null || why.length < 3) throw new PlanningError('İptal nedeni gerekli (en az 3 karakter).');
    this.db.tx(() => {
      this.db.updateCrate(c.id, { voided_at: now, voided_by: by, void_reason: why });
      this.db.addWorkOrderEvent(c.woNo, 'kasa-iptal', `${c.cardNo} · ${why}`, { by, now });
    });
    return this.#crateView(this.db.getCrate(c.id), now);
  }

  /**
   * Kasada PROBLEM bildir/düzelt — kart basıldıktan SONRA da (çoğu zaman sorun vardiya değişince fark edilir;
   * kullanıcının kendi örneği: "Solihan vardiyayı aldıktan sonra fark etti", bkz. CLAUDE.md §6). Üç alan da
   * isteğe bağlı ve HER ZAMAN TAM gönderilir (kısmi değil — form zaten mevcut değerle dolu açılır): boş
   * bırakılan alan temizlenir. İptal edilmiş kasada çağrılmaz.
   * @param {{issueReason?: string, reworkQty?: number|string, scrapQty?: number|string}} [input]
   */
  reportCrateIssue(id, input = {}, { by = null, now = Date.now() } = {}) {
    const c = this.#crate(id);
    if (c.state === 'iptal') throw new PlanningError('İptal edilmiş kasada sorun kaydedilemez.', 409, 'bad-status');
    const issue = parseIssueFields(input);
    this.db.tx(() => {
      this.db.updateCrate(c.id, issueFieldsToColumns(issue));
      const t = issueFieldsText(issue);
      this.db.addWorkOrderEvent(c.woNo, 'kasa-sorun', `${c.cardNo} · ${t || 'sorun bilgisi temizlendi'}`, { by, now });
    });
    return this.#crateView(this.db.getCrate(c.id), now);
  }

  getCrate(id, { now = Date.now() } = {}) {
    return this.#crateView(this.#crate(id), now);
  }

  /** @param {{woNo?: string, machineId?: string, state?: string, limit?: number, offset?: number}} [query] */
  listCrates(query = {}, { now = Date.now() } = {}) {
    const r = this.db.listCrates(query);
    return { total: r.total, items: r.items.map((c) => this.#crateView(c, now)) };
  }

  /** Kart numarasi sirasinin tabani: kagit defterdeki son numara degil, sistemin kendi sirasi (K + 6 hane); yalniz yonetici. */
  setCrateSequence(last) {
    const n = Number(String(last ?? '').trim());
    if (!Number.isInteger(n) || n < 0 || n > 999_999) throw new PlanningError('Sıra 0 ile 999999 arasında bir tam sayı olmalı.');
    const info = this.db.nextCrateSeq();
    if (n < info.max) throw new PlanningError(`K${String(info.max).padStart(6, '0')} numarasına kadar zaten kart verilmiş.`, 409);
    this.db.raiseSeqFloor(0, n);
    const next = this.db.nextCrateSeq().next;
    return { next, nextCardNo: `K${String(next).padStart(6, '0')}` };
  }

  /* --------------------------------------------------- olcu kontrolu (EYS.FR.005) */

  /** Is emrinin olcu plani (satir tanimlari): ayni urunun plani yeni is emrine kopyalanir; burada duzenlenir. @param {{label: string, nominal?: any, lower?: any, upper?: any}[]} rows */
  setMeasurePlan(no, rows, { by = null, now = Date.now(), saveToProduct = false } = {}) {
    const w = this.#get(no);
    if (w.status === 'iptal') throw new PlanningError('İptal edilmiş iş emrinin ölçü planı değiştirilemez.', 409, 'cancelled');
    let plan;
    try { plan = normalizePlan(rows); } catch (err) { throw new PlanningError(err.message); }
    const used = this.db.maxMeasuredRow(w.no);
    if (plan.length < used) throw new PlanningError(`${used}. satırda ölçüm kaydı var: ölçü satırları silinemez (satırı yeniden adlandırabilirsiniz).`, 409, 'rows-in-use');
    this.db.tx(() => {
      this.db.updateWorkOrder(w.no, { measure_plan: JSON.stringify(plan), measure_plan_at: now }, { by, now });
      this.db.addWorkOrderEvent(w.no, 'olcu-plani', (plan.length === 0 ? 'ölçü planı boşaltıldı' : `${plan.length} ölçü: ${plan.map((r) => r.label).join(', ')}`).slice(0, 280) + (saveToProduct ? ' · ürün kartına da kaydedildi' : ''), { by, now });
      if (saveToProduct && this.db.getProduct(w.codeKey)) this.db.setProductMeasurePlan(w.codeKey, JSON.stringify(plan), now);
    });
    return this.getMeasurements(w.no, { now });
  }

  /** Urun kartinin KALICI olcu plani: her urunun olculeri (adi, nominal, sapmalar) ve sayisi farklidir; yeni is emirleri bunu kopyalar. */
  setProductMeasurePlan(stockCode, rows, { now = Date.now() } = {}) {
    const p = this.db.getProduct(foldTr(stockCode));
    if (!p) throw new PlanningError(`Ürün bulunamadı: ${stockCode}`, 404);
    let plan;
    try { plan = normalizePlan(rows); } catch (err) { throw new PlanningError(err.message); }
    this.db.setProductMeasurePlan(p.codeKey, JSON.stringify(plan), now);
    return this.getProduct(p.stockCode);
  }

  /** Slot (30 dk sutun) verisi: degerler (+ tolerans durumu), kontrol satirlari, kim/ne zaman. */
  #buildSlots(rows, plan) {
    const bySlot = new Map();
    for (const r of rows) {
      let s = bySlot.get(r.slot);
      if (!s) {
        s = { slot: r.slot, position: slotPosition(r.slot), measuredAt: r.measuredAt, by: r.by, person: r.person, values: {}, checks: { gorsel: null, gecer: null, gecmez: null }, outOfTol: [] };
        bySlot.set(r.slot, s);
      }
      if (r.measuredAt >= s.measuredAt) { s.measuredAt = r.measuredAt; s.by = r.by; s.person = r.person; }
      if (r.kind === 'olcu') {
        const status = evaluate(plan[r.rowNo - 1], r.value);
        s.values[r.rowNo] = { value: r.value, status };
        if (status === 'dusuk' || status === 'yuksek') s.outOfTol.push(r.rowNo);
      } else if (CHECK_KINDS.includes(r.kind)) s.checks[r.kind] = r.ok;
    }
    return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
  }

  /** Olcumun hangi kartin (kasanin) araligina dustugu: (acilis, kapanis]; acik ya da biten is emrinin son kartinda sonrasi da. null = henuz kart basilmamis. */
  #cardOfMeasurement(crates, w, ts) {
    for (let i = 0; i < crates.length; i += 1) {
      const c = crates[i];
      const isLast = i === crates.length - 1;
      const to = c.closedAt == null || (isLast && w.status === 'bitti') ? Infinity : c.closedAt;
      if (ts > c.openedAt && ts <= to) return c;
    }
    return null;
  }

  /** Is emrinin olcu kontrolu: plan (satir + tolerans sinirlari), tum slotlar (hangi karta ait oldugu ile) ve su anki sutun. */
  getMeasurements(no, { now = Date.now() } = {}) {
    const w = this.#get(no);
    const plan = w.measurePlan;
    const crates = this.db.cratesOfWo(w.no);
    const slots = this.#buildSlots(this.db.measurementsOfWo(w.no), plan).map((s) => {
      const c = this.#cardOfMeasurement(crates, w, s.measuredAt);
      return { ...s, card: c ? { id: c.id, cardNo: c.cardNo } : null };
    });
    return {
      woNo: w.no, status: w.status, stockCode: w.stockCode, productName: w.productName, machineId: w.machineId,
      plan: plan.map((r) => ({ ...r, ...limits(r) })), checks: CHECK_KINDS.map((k) => ({ kind: k, label: CHECK_LABEL[k] })),
      slots, currentSlot: slotOf(now), slotMinutes: SLOT_MIN, pending: slots.filter((s) => s.card === null).length,
    };
  }

  /**
   * Bir sutunun (varsayilan: su an) olcumlerini kaydeder (ayni sutun yeniden kaydedilirse guncellenir; bos birakilan deger silinir).
   * @param {{slot?: number|string, values?: Record<string, number|string|null>, checks?: {gorsel?: boolean|null, gecer?: boolean|null, gecmez?: boolean|null}, person?: string}} input
   */
  saveMeasurements(no, input = {}, { by = null, now = Date.now() } = {}) {
    const w = this.#get(no);
    if (w.status !== 'uretimde' && w.status !== 'bitti') throw new PlanningError('Ölçü kontrolü yalnız üretimdeki ya da bitmiş iş emrinde girilir.', 409, 'bad-status');
    const plan = w.measurePlan;
    if (plan.length === 0) throw new PlanningError('Önce ölçüleri tanımlayın (satır adı, nominal ve sapmalar).', 409, 'no-plan');
    const person = text(input.person, 'Yapan kişi', 60);
    const rawSlot = input.slot === undefined || input.slot === null || input.slot === '' ? now : Number(input.slot);
    if (!Number.isFinite(rawSlot)) throw new PlanningError('Ölçü zamanı geçersiz.');
    const slot = slotOf(rawSlot);
    if (slot > now + 20 * 60_000) throw new PlanningError('Ölçü zamanı gelecekte olamaz.');
    if (slot < now - 72 * 3_600_000) throw new PlanningError('Ölçü en fazla 72 saat geriye girilebilir.');

    const ops = [];
    for (const [key, raw] of Object.entries(input.values ?? {})) {
      const rowNo = Number(key);
      if (!Number.isInteger(rowNo) || rowNo < 1 || rowNo > plan.length) throw new PlanningError(`Ölçü satırı geçersiz: ${key} (1 ile ${plan.length} arası).`);
      const v = parseValue(raw);
      if (Number.isNaN(v)) throw new PlanningError(`${rowNo}. satır (${plan[rowNo - 1].label}): sayı olmalı (ör. 34,13).`);
      if (v !== null && Math.abs(v) > 1_000_000) throw new PlanningError(`${rowNo}. satır: değer çok büyük.`);
      ops.push(v === null ? { del: true, kind: 'olcu', rowNo } : { kind: 'olcu', rowNo, value: v });
    }
    for (const [kind, raw] of Object.entries(input.checks ?? {})) {
      if (!CHECK_KINDS.includes(kind)) throw new PlanningError(`Kontrol satırı geçersiz: ${kind}.`);
      if (raw === undefined) continue;
      if (raw !== null && typeof raw !== 'boolean') throw new PlanningError(`${CHECK_LABEL[kind]}: uygun / uygun değil / boş olmalı.`);
      ops.push(raw === null ? { del: true, kind, rowNo: 0 } : { kind, rowNo: 0, ok: raw ? 1 : 0 });
    }
    if (ops.length === 0) throw new PlanningError('Kaydedilecek ölçü ya da kontrol yok.');

    this.db.tx(() => {
      for (const o of ops) {
        if (o.del) this.db.deleteMeasurement(w.no, slot, o.kind, o.rowNo);
        else this.db.upsertMeasurement({ woNo: w.no, slot, kind: o.kind, rowNo: o.rowNo, value: o.value ?? null, ok: o.ok ?? null, measuredAt: now, by, person });
      }
      const nVal = ops.filter((o) => o.kind === 'olcu' && !o.del).length;
      const marks = ops.filter((o) => o.kind !== 'olcu' && !o.del).map((o) => `${CHECK_LABEL[o.kind].split(' ')[0].toLocaleLowerCase('tr-TR')} ${o.ok ? '✓' : '✕'}`);
      this.db.addWorkOrderEvent(w.no, 'olcu-kontrol', [slotPosition(slot).label, nVal ? `${nVal} ölçü` : null, ...marks, person].filter(Boolean).join(' · '), { by, now });
    });
    const view = this.getMeasurements(w.no, { now });
    const s = view.slots.find((x) => x.slot === slot) ?? null;
    const warnings = [];
    for (const rowNo of s?.outOfTol ?? []) {
      const r = plan[rowNo - 1];
      const st = s.values[rowNo];
      warnings.push(`${rowNo}. ölçü (${r.label}): ${String(st.value).replace('.', ',')} tolerans dışı (${st.status === 'dusuk' ? 'düşük' : 'yüksek'}). Makine durdurulur, bölüm sorumlusuna bilgi verilir.`);
    }
    for (const k of CHECK_KINDS) if (s?.checks[k] === false) warnings.push(`${CHECK_LABEL[k]}: uygun değil. Makine durdurulur, bölüm sorumlusuna bilgi verilir.`);
    return { ...view, saved: s, warnings };
  }

  /**
   * ÖLÇÜ RAPORLARI listesi (kalite kontrol ve paketlemeye giden raporlar): ölçüm girilmiş iş emirleri, en son ölçüm üstte. Her satırda sütun sayısı,
   * tolerans dışı sütun sayısı, karta bağlanmamış (kart bekleyen) sütun ve kartlar (kart başına sütun sayısı).
   */
  measureReports({ q = '', limit = 50, offset = 0 } = {}, { now = Date.now() } = {}) {
    const r = this.db.measureReportRows({ q, limit, offset });
    return {
      total: r.total,
      items: r.items.map((row) => {
        const w = this.#get(row.no);
        const m = this.getMeasurements(row.no, { now });
        return {
          no: w.no, status: w.status, stockCode: w.stockCode, productName: w.productName, machineId: w.machineId, machineNumber: machineNumber(w.machineId),
          planRows: w.measurePlan.length, columns: row.columns, lastAt: row.lastAt, pending: m.pending,
          flagged: m.slots.filter((s) => s.outOfTol.length > 0 || CHECK_KINDS.some((k) => s.checks[k] === false)).length,
          cards: this.db.cratesOfWo(w.no).map((c) => ({ id: c.id, cardNo: c.cardNo, state: c.state, columns: m.slots.filter((s) => s.card?.id === c.id).length })),
        };
      }),
    };
  }

  /** Bir iş emrinin TÜM ölçümleri tek raporda (kartlara bölünmeden); her sütun hangi karta düştüğünü taşır. */
  measureReport(no, { now = Date.now() } = {}) {
    const w = this.#get(no);
    const m = this.getMeasurements(w.no, { now });
    return {
      scope: 'is-emri', card: null,
      wo: { no: w.no, status: w.status, stockCode: w.stockCode, productName: w.productName, customerCode: w.customerCode, machineId: w.machineId, machineNumber: machineNumber(w.machineId), firstApprovalNo: w.firstApprovalNo, gkkReportNo: w.gkkReportNo },
      plan: m.plan, checks: m.checks, slots: m.slots, pending: m.pending,
      cards: this.db.cratesOfWo(w.no).map((c) => ({ id: c.id, cardNo: c.cardNo, state: c.state, columns: m.slots.filter((s) => s.card?.id === c.id).length })),
    };
  }

  /**
   * ÜRÜN TANITIM KARTININ ÖLÇÜ KONTROL FÖYÜ: kartın (kasanın) zaman aralığındaki ölçümler; kâğıt formun konumlarıyla (gündüz/gece blokları).
   * İş emri bitmişse son kartta bitişten sonra girilen ölçümler de görünür.
   */
  measureSheet(crateId, { now = Date.now() } = {}) {
    const c = this.#crate(crateId);
    const w = this.#get(c.woNo);
    const m = this.getMeasurements(w.no, { now });
    const slots = m.slots.filter((s) => s.card?.id === c.id);
    const view = this.#crateView(c, now);
    return {
      card: { id: c.id, cardNo: c.cardNo, state: view.state, openedAt: c.openedAt, closedAt: c.closedAt, issuedAt: c.closedAt ?? c.openedAt },
      wo: { no: w.no, stockCode: w.stockCode, productName: w.productName, customerCode: w.customerCode, machineId: w.machineId, machineNumber: machineNumber(w.machineId) },
      plan: m.plan, checks: m.checks, slots,
    };
  }

  /* ------------------------------------------------------------ duruslar (T) */

  /** Neden kodlari (aktif olanlar, gosterim sirasiyla) ve gruplar. */
  downtimeCodes() {
    return { groups: this.downtimeGroups, codes: this.db.listDowntimeCodes(), minStopMinutes: Math.round(this.downtimeMinMs / 60_000) };
  }

  /**
   * Bir tezgahin son `hours` saatteki OLCULMUS duruslari ve baglanmis nedenleri (en yeni uste). Durus = boşta/alarm/kapali araliklarin birlesimi,
   * esik suresinden uzun; veri yok (NO_DATA) durus degildir.
   */
  machineStops(machineId, { hours = 24, now = Date.now() } = {}) {
    const id = this.#machine(machineId);
    const h = Math.min(24 * 8, Math.max(1, Number(hours) || 24));
    const from = now - h * 3_600_000;
    const stops = buildStops(this.spans(id, from, now), { minMs: this.downtimeMinMs, now });
    return attachReasons(stops, this.db.downtimeReasonsFor(id, from, now)).reverse();
  }

  /**
   * Tezgahta SU AN calisan program: is emri BAGLANMASA da gorunur (deneme asamasinda ustalar sisteme dokunmaz, programi calistirir; is emri yukaridan baglanir).
   * Program adi canli telemetriden (ana program), "ne zamandir / kac parca" telemetrinin program araligindan; hangi urune ait oldugu eslemeden, yoksa kural onerisinden
   * (programin adi musteri urun kodu: 140100188). Is emri bagli degilse bu urune uyan BEKLEYEN is emirleri (bu tezgaha atanmis olanlar once) baglamak icin sunulur.
   * Is emri bagli ve program baska urune esliyse `mismatch` doner (capraz denetim).
   * @returns {{state: 'veri-yok'|'program-yok'|'calisiyor', name: string|null, ...}}
   */
  #programInfo(machineId, { active, planned, programMap, lookup, now }) {
    const live = this.liveMachine(machineId);
    if (!live?.connected) return { state: 'veri-yok', name: null };
    const name = String(live.mainProgram ?? live.program ?? '').trim();
    if (name === '') return { state: 'program-yok', name: null };
    const key = programKey(name);

    let run = null;
    try {
      const last = this.programRuns(machineId, now - 3 * 86_400_000, now, now).at(-1);
      if (last && last.endedAt == null && programKey(last.program) === key) run = { startedAt: last.startedAt, parts: last.qty, approx: last.approxQty > 0 };
    } catch { /* telemetri okunamadi: sure ve adet gosterilmez */ }

    const mapped = programMap.get(key);
    let product = null;
    let candidates = [];
    if (mapped) product = { stockCode: mapped.stockCode, name: mapped.productName, how: 'esleme', codeKey: mapped.codeKey };
    else {
      const sug = suggestProducts(name, lookup);
      candidates = sug.candidates;
      if (sug.kind && candidates.length === 1) product = { stockCode: candidates[0].stockCode, name: candidates[0].name, how: sug.kind, codeKey: candidates[0].codeKey };
    }
    const codeKeys = new Set(product ? [product.codeKey] : candidates.map((c) => c.codeKey));
    const rank = (x) => (x.machineId === machineId ? 0 : x.machineId == null ? 1 : 2);
    const waiting = active || codeKeys.size === 0 ? [] : planned.filter((x) => codeKeys.has(x.codeKey))
      .sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? Infinity) - (b.dueDate ?? Infinity) || a.no.localeCompare(b.no)).slice(0, 5)
      .map((x) => ({ no: x.no, stockCode: x.stockCode, productName: x.productName, targetQty: x.targetQty, machineId: x.machineId, dueDate: x.dueDate ?? null }));
    return {
      state: 'calisiyor', name, subProgram: live.program && live.program !== name ? live.program : null,
      startedAt: run?.startedAt ?? null, parts: run?.parts ?? null, approx: run?.approx ?? false,
      product: product ? { stockCode: product.stockCode, name: product.name, how: product.how } : null,
      ambiguous: !product && candidates.length > 1 ? candidates.slice(0, 5).map((c) => c.stockCode) : [],
      waiting,
      mismatch: active && product && product.codeKey !== active.codeKey ? { woStockCode: active.stockCode } : null,
    };
  }

  /**
   * Fabrika PC'si (operator) ana ekrani: tezgah basina canli durum, uretimdeki is emri ve ilerlemesi, sirada bekleyen (planlandi) is emirleri,
   * nedeni sorulmamis duruslar. Yalniz okur.
   */
  shopOverview({ now = Date.now() } = {}) {
    const running = this.db.listWorkOrders({ status: 'uretimde', limit: 500 }).items;
    const paused = this.db.listWorkOrders({ status: 'duraklatildi', limit: 500 }).items;
    // planlanmis numune is emirleri sirada/bekleyen listelerine girmez ("Numune formu baslat" ile acilir)
    const planned = this.db.listWorkOrders({ status: 'planlandi', limit: 500, samples: '0' }).items;
    // Son 24 saatte biten is emirleri: son kasa is emri bittikten SONRA da dolabilir, kart buradan basilir.
    const finishedRecent = this.db.listWorkOrders({ status: 'bitti', limit: 500 }).items.filter((x) => x.finishedAt != null && now - x.finishedAt < 24 * 3_600_000);
    const programMap = this.db.getProgramMap();
    const lookup = this.#lookup();
    return {
      now,
      minStopMinutes: Math.round(this.downtimeMinMs / 60_000),
      packing: { waiting: this.db.listCrates({ state: 'kapali', limit: 1 }).total }, // paketleme bekleyen (kapanmis, adedi girilmemis) kasa sayisi
      machines: this.listMachines().map((m) => {
        const w = running.find((x) => x.machineId === m.id) ?? null;
        const p = w ? this.#progressOf(w, now) : null;
        const stops = this.machineStops(m.id, { hours: 24, now });
        const open = stops.filter((st) => !st.answered);
        return {
          id: m.id, name: m.name ?? m.id,
          live: this.liveMachine(m.id) ? (({ connected, state, program }) => ({ connected, state, program }))(this.liveMachine(m.id)) : null,
          program: this.#programInfo(m.id, { active: w, planned, programMap, lookup, now }),
          active: w ? {
            no: w.no, sampleId: w.sampleId, sampleCode: w.sampleCode, customer: w.customer, stockCode: w.stockCode, productName: w.productName, targetQty: w.targetQty, startedAt: w.startedAt, produced: p?.produced ?? 0, pct: p?.pct ?? 0,
            remaining: p?.remaining ?? w.targetQty, eta: p?.eta ?? null, overdue: p?.overdue ?? false, sample: p?.sample ?? null, warnings: (p?.warnings ?? []).filter((x) => x.level === 'warn').length,
            crate: (() => {
              const c = this.db.openCrateOfWo(w.no);
              if (!c) return null;
              const v = this.#crateView(c, now);
              return { id: v.id, cardNo: v.cardNo, openedAt: v.openedAt, countedQty: v.countedQty };
            })(),
            crateCount: this.db.cratesOfWo(w.no).length,
            measure: { rows: w.measurePlan.length, last: this.db.lastMeasurementAt(w.no) },
            gkkReportNo: w.gkkReportNo, gkkCheck: this.#gkkCheckOf(w), firstApprovalNo: w.firstApprovalNo, material: w.usedMaterial ?? w.material,
            // basilan kartlar (tek adimli akis): sayi ve en son kart
            cards: (() => {
              const items = this.db.cratesOfWo(w.no).filter((c) => c.closedAt != null);
              const lastCard = items.at(-1) ?? null;
              return { count: items.length, last: lastCard ? { id: lastCard.id, cardNo: lastCard.cardNo, at: lastCard.closedAt } : null };
            })(),
          } : null,
          finished: (() => {
            const recent = finishedRecent.filter((x) => x.machineId === m.id).sort((a, b) => b.finishedAt - a.finishedAt)[0];
            // Ikinci gecis (tak-cikar) ACIKKEN tezgahi BLOKE eder (yeni is emri baslatilamaz, bkz. startWorkOrder) -
            // bu yuzden tetikleyen is emri 24 saatlik "yakin zamanda bitti" penceresinin DISINA dusmus olsa bile
            // kart bunu gostermeye devam etmeli, yoksa tezgah "bos" gorunur ama aslinda bloke kalir. Acik kayit
            // yoksa eski davranis (yalniz son 24 saat) degismez.
            const openSp = this.secondPass.openOnMachine(m.id);
            const f = recent ?? (openSp ? this.db.getWorkOrder(openSp.woNo) : null);
            if (!f) return null;
            const sp = openSp ?? this.secondPass.listForOrder(f.no, { now })[0] ?? null;
            return {
              no: f.no, sampleId: f.sampleId, sampleCode: f.sampleCode, customer: f.customer, stockCode: f.stockCode, productName: f.productName,
              finishedAt: f.finishedAt, secondPass: sp ? this.secondPass.get(sp.id, { now }) : null,
            };
          })(),
          planned: planned.filter((x) => x.machineId === m.id).slice(0, 8)
            .map((x) => ({ no: x.no, stockCode: x.stockCode, productName: x.productName, targetQty: x.targetQty, dueDate: x.dueDate })),
          // Duraklatilmis (ara verilmis) is emri: tezgah serbest (baska is emri baslatilabilir/listelenir) AMA bu
          // is emri "Devam ettir"i bekliyor - bu yuzden `active`'den BAGIMSIZ, ayrica gosterilir.
          paused: (() => {
            const w = paused.find((x) => x.machineId === m.id);
            if (!w) return null;
            const p = this.#progressOf(w, now);
            const last = w.pauses.at(-1);
            return {
              no: w.no, sampleId: w.sampleId, sampleCode: w.sampleCode, customer: w.customer, stockCode: w.stockCode, productName: w.productName,
              targetQty: w.targetQty, produced: p?.produced ?? 0, pct: p?.pct ?? 0, pausedAt: last?.from ?? null, pauseReason: last?.reason ?? null,
            };
          })(),
          stops: { pending: open.length, pendingMs: open.reduce((a, st) => a + st.uncoveredMs, 0), ongoing: stops.find((st) => st.ongoing)?.from ?? null },
        };
      }),
    };
  }

  /**
   * Olculmus bir durusun alt araligina neden baglar. Aralik bir durusun (>= esik) icinde olmali (sinirlarda 60 sn hosgoru; durusa kirpilir),
   * ayni tezgahta baska nedenle cakisamaz. Kayit, o anda acik is emrine (varsa) baglanir.
   * @param {{machineId: string, from: number|string, to: number|string, code: string, note?: string, person?: string}} input
   */
  addDowntimeReason(input, { by = null, now = Date.now() } = {}) {
    const machineId = this.#machine(input.machineId);
    const code = this.db.listDowntimeCodes().find((c) => c.code === String(input.code ?? '').trim());
    if (!code) throw new PlanningError('Bilinmeyen duruş nedeni kodu.');
    const ms = (v, label) => {
      const n = typeof v === 'number' ? v : Date.parse(String(v));
      if (!Number.isFinite(n)) throw new PlanningError(`${label} geçerli bir tarih-saat olmalı.`);
      return n;
    };
    let from = ms(input.from, 'Başlangıç');
    let to = ms(input.to, 'Bitiş');
    if (to > now + 60_000) throw new PlanningError('Bitiş gelecekte olamaz.');
    if (to <= from) throw new PlanningError('Bitiş, başlangıçtan sonra olmalı.');
    if (from < now - 7 * 86_400_000) throw new PlanningError('Duruş nedeni en fazla 7 gün geriye girilebilir.');
    const note = text(input.note, 'Not', 200);
    const person = text(input.person, 'Yapan kişi', 60);

    const stop = this.machineStops(machineId, { hours: 7 * 24 + 1, now }).find((st) => from >= st.from - 60_000 && to <= st.to + 60_000);
    if (!stop) throw new PlanningError(`Bu aralık ölçülmüş bir duruşun içinde değil (en az ${Math.round(this.downtimeMinMs / 60_000)} dakikalık boşta/alarm duruşu olmalı).`, 400, 'no-stop');
    from = Math.max(from, stop.from);
    to = Math.min(to, stop.to);
    if (to - from < 1000) throw new PlanningError('Aralık çok kısa.');
    const clash = stop.reasons.find((r) => r.to > from && r.from < to);
    if (clash) throw new PlanningError(`${clash.code} nedeniyle çakışıyor (${fmtTime(clash.from)} – ${fmtTime(clash.to)}). Önce onu kaldırın ya da aralığı daraltın.`, 409, 'overlap');

    const wo = this.db.machineWindows(machineId).find((o) => o.startedAt <= from && (o.finishedAt == null || o.finishedAt >= from));
    const id = this.db.insertDowntimeReason({ machineId, from, to, code: code.code, note, woNo: wo?.no ?? null, person, by, now });
    return this.db.getDowntimeReason(id);
  }

  /** Nedeni kaldirir (yumusak silme: kim/ne zaman kayitli kalir). */
  removeDowntimeReason(id, { by = null, now = Date.now() } = {}) {
    const r = this.db.getDowntimeReason(Number(id));
    if (!r || r.deletedAt != null) throw new PlanningError('Duruş nedeni bulunamadı.', 404);
    this.db.deleteDowntimeReason(r.id, { by, now });
    return { ok: true };
  }

  close() {
    this.db.close();
  }
}
