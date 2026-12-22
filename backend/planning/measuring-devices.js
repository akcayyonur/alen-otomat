/**
 * ÖLÇÜM CİHAZLARI TAKİP (EYS.LS.006 "Ölçüm Cihazları Takip Listesi"): kalite biriminin ve üretimin kullandığı
 * mastar/kumpas/mihengir/görüş sistemi vb. ÖLÇÜM EKİPMANININ envanteri ve kalibrasyon zamanlaması.
 *
 * Tezgah başındaki "Ölçü kontrolü"nün (`measure.js` `DEVICES`: Kumpas/Mastar/Kameralı Görüntüleme/Mihengir — hangi
 * cihazla ölçüldüğü, ölçü PLANINDA bir alan) ile KARIŞTIRILMASIN: o, bir ürün karakteristiğinin ölçüldüğü cihaz
 * TÜRÜNÜ seçen dar bir alan; bu modül ise fiziksel cihazların KENDİ ENVANTER KAYDI (Takip No, seri no, kalibrasyon
 * tarihi...) — BİLİNÇLİ OLARAK birbirine bağlanmadı (Numune Takip/Fiyat çalışması'nın `products`'a bağlanmaması
 * ile aynı ilke): kategori burada SERBEST METİN (kullanıcı "yeniler de satın alınıyor" dedi — yeni cihaz türleri
 * sisteme KISITLANMADAN eklenebilmeli).
 *
 * **Kalibrasyon durumu (yeşil/sarı/kırmızı) gerçek EYS.LS.006 Excel'indeki KOŞULLU BİÇİMLENDİRME kurallarıyla
 * BİREBİR aynı** (salt okuma ile çözülüp doğrulandı, 2026-11-05): "Gelecek Kalib.Tarihi" sütunundaki üç kural —
 *   yeşil:  N >= bugünden 2 ay sonraki ayın 1'i   (güvenli)
 *   sarı:   bugünden 1 ay sonraki ayın 1'i <= N < 2 ay sonraki ayın 1'i   (kalibrasyon vaktine 1 ay var)
 *   kırmızı: N < bugünden 1 ay sonraki ayın 1'i   (kalibrasyon zamanı gelmiş/geçmiş)
 * Tarih hiç girilmemişse (boş) ayrı bir "bilinmiyor" durumu — Excel'de boş hücre hiç renklenmiyordu, biz bunu
 * sessizce atlamak yerine ayrı bir ikon+etiketle gösteriyoruz (CLAUDE.md §7: renk tek başına anlam taşımaz).
 * Kayıt "pasif" (kullanım dışı/hurdaya ayrılmış) ise kalibrasyon alarmı BASTIRILIR (emekliye ayrılmış bir cihazın
 * süresi geçmiş gibi görünmesin).
 *
 * **"Kalibrasyona gönderildi" (2026-12-03, kullanıcı isteği):** tarih hesabından BAĞIMSIZ, ELLE işaretlenen
 * dördüncü bir durum (sarı — `pasif` gibi tarih bazlı duruma BAKMADAN önceliklidir, yalnız `pasif`'in altında):
 * cihaz fiilen kalibrasyona gönderilip elde yokken, "zamanı gelmiş/geçmiş" ya da "kalibrasyonlu" gibi yanlış bir
 * izlenim vermesin diye. `sent_for_calibration` ('evet'/'hayir') düzenleme ekranından elle açılır/kapatılır;
 * sistem kendiliğinden temizlemez (kalibrasyon tarihi girilince bile) — usta cihaz geri gelince kapatır.
 *
 * **Filtre ve "benzer cihaz / yedek" (2026-12-03, kullanıcı isteği):** `names()`/`departments()` filtre
 * açılır kutuları için var olan DISTINCT değerleri verir (ör. "cihaz tanımı" filtresi "DİJİTAL KUMPAS" mı
 * "GÖRÜNTÜLEME MAKİNASI" mı diye sorar); `list()` bunlara göre de süzer. `similarDevices()` aynı
 * kategori+cihaz tanımı+marka+ölçüm aralığı+çözünürlük+mastar özelliğini paylaşan BAŞKA cihazları bulur —
 * kalibrasyona giden bir cihazın (takip no/seri no/bölüm farklı olsa bile) bir YEDEĞİ olup olmadığını görmek için.
 *
 * **"Bölüm" filtresinde yazım farkından (boşluk/tire/büyük-küçük harf) kaynaklanan yinelenen kayıt — bulunup
 * DÜZELTİLDİ (2026-12-09, kullanıcı gerçek ekranda bulup bildirdi):** Excel'den aktarılan/elle girilen aynı bölüm
 * farklı yazımlarla duruyordu — "KALİTE ODASI - ÜRETİM" / "KALİTE ODASI- ÜRETİM" (boşluk farkı), "ÜRETİM - CNC
 * Operatörü" / "ÜRETİM -CNC OPERATÖRÜ" (boşluk + büyük/küçük harf farkı) gibi — ve "Filtre" penceresindeki Bölüm
 * açılır kutusunda AYNI bölüm birden fazla satır olarak görünüyordu. `deptKey()` (foldTr + tüm boşluk/tire atılır)
 * bunları TEK anahtara indirger: `departments()` bu anahtara göre gruplar ve her grubun EN SIK görülen yazımını
 * gösterir (orijinal metin hiçbir yerde DEĞİŞTİRİLMEZ, yalnız karşılaştırma için); `list()`'in Bölüm süzgeci de
 * artık SQL tam eşleşme değil, aynı anahtara düşen HER satırı eşleştirir — kullanıcı hangi yazımı seçerse seçsin
 * o bölümün TÜM satırları gelir.
 */
import { PlanningError } from './errors.js';
import { findHeaderByKeys, foldTr } from './normalize.js';
import { text, number, day } from './fields.js';
import { XlsxError, readXlsx } from './xlsx-read.js';
import { MAX_DRAWINGS, MAX_DRAWING_BYTES } from './quality.js';
import { listLinkedFiles, addLinkedFile, deleteLinkedFile, linkedFileData } from './quality-db.js';

export const USABLE = Object.freeze(['kullanilabilir', 'kullanilamaz']);
export const ACTIVE = Object.freeze(['aktif', 'pasif']);
/** "Kalibrasyona gönderildi mi?" — elle işaretlenir, tarih hesabından bağımsızdır. */
export const CAL_SENT = Object.freeze(['evet', 'hayir']);
/** Liste/detaydaki hesaplanan alan (`calibration`): tabloda saklanmaz. */
export const CAL_STATUS = Object.freeze(['yesil', 'sari', 'kirmizi', 'bilinmiyor', 'pasif', 'gonderildi']);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS measuring_devices (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  category             TEXT    NOT NULL,
  tracking_no          TEXT,
  name                 TEXT    NOT NULL,
  gauge_type           TEXT,
  interim_check        TEXT,
  serial_no            TEXT,
  model_brand          TEXT,
  measure_range        TEXT,
  resolution_mm        REAL,
  deviation_note       TEXT,
  usable               TEXT    NOT NULL DEFAULT 'kullanilabilir',
  last_calibrated_on   INTEGER,
  calibration_company  TEXT,
  next_calibration_on  INTEGER,
  department           TEXT,
  held_by              TEXT,
  delivered_on         INTEGER,
  sent_for_calibration TEXT    NOT NULL DEFAULT 'hayir',
  active               TEXT    NOT NULL DEFAULT 'aktif',
  issue_note           TEXT,
  note                 TEXT,
  search_key           TEXT    NOT NULL,
  created_at           INTEGER NOT NULL,
  created_by           TEXT,
  updated_at           INTEGER NOT NULL,
  updated_by           TEXT
);
CREATE INDEX IF NOT EXISTS idx_devices_active ON measuring_devices (active, id DESC);
CREATE INDEX IF NOT EXISTS idx_devices_search ON measuring_devices (search_key);

-- cihaza yuklenen PDF'ler (kalibrasyon sertifikasi vb.): sample_drawings (sample-tracking.js) ile BIREBIR AYNI
-- yapi. Icerik drawing_files'ta (quality.js'teki Quality, bu modulden ONCE kuruldugu icin planning.js constructor
-- sirasina gore zaten var; drawing_files burada YENIDEN DECLARE EDILMEZ).
CREATE TABLE IF NOT EXISTS device_files (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id  INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  sha        TEXT    NOT NULL,
  sort       INTEGER NOT NULL,
  added_at   INTEGER NOT NULL,
  added_by   TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_files_device ON device_files (device_id, sort);
`;

/**
 * Kalibrasyon durumu: EYS.LS.006'daki üç koşullu-biçimlendirme kuralıyla BİREBİR (ay sınırı bazlı, gün sayısı
 * DEĞİL — gerçek Excel'den okunan formüllerle doğrulandı). `active==='pasif'` çağıran tarafından ayrıca ele alınır.
 * @param {number|null} nextCalibrationOn @param {number} [now]
 */
/**
 * "Bölüm" gibi serbest metin alanlar Excel'den/elden farklı boşluk ya da tire yazımıyla ("A - B" / "A- B" / "A -B"),
 * hatta farklı büyük/küçük harfle gelebilir (gerçek veride görüldü, 2026-12-09, bkz. yukarıdaki dosya başlığı).
 * KARŞILAŞTIRMA anahtarı: `foldTr` (Türkçe harf + büyük/küçük harf duyarsız) + TÜM boşluk/tire atılır — yalnız
 * GRUPLAMA/EŞLEŞTİRME için kullanılır, GÖSTERİM için DEĞİL (orijinal yazım hiçbir yerde değiştirilmez).
 * @param {string|null|undefined} value
 */
export function deptKey(value) {
  return foldTr(value).replace(/[\s-]+/g, '');
}

export function calibrationStatus(nextCalibrationOn, now = Date.now()) {
  if (nextCalibrationOn == null) return 'bilinmiyor';
  const n = new Date(now);
  const nextMonthStart = new Date(n.getFullYear(), n.getMonth() + 1, 1).getTime();
  const monthAfterStart = new Date(n.getFullYear(), n.getMonth() + 2, 1).getTime();
  if (nextCalibrationOn < nextMonthStart) return 'kirmizi';
  if (nextCalibrationOn < monthAfterStart) return 'sari';
  return 'yesil';
}

const row = (r) => (r == null ? null : {
  id: Number(r.id), category: r.category, trackingNo: r.tracking_no, name: r.name, gaugeType: r.gauge_type,
  interimCheck: r.interim_check, serialNo: r.serial_no, modelBrand: r.model_brand, measureRange: r.measure_range,
  resolutionMm: r.resolution_mm == null ? null : Number(r.resolution_mm), deviationNote: r.deviation_note,
  usable: r.usable, lastCalibratedOn: r.last_calibrated_on == null ? null : Number(r.last_calibrated_on),
  calibrationCompany: r.calibration_company, nextCalibrationOn: r.next_calibration_on == null ? null : Number(r.next_calibration_on),
  department: r.department, heldBy: r.held_by, deliveredOn: r.delivered_on == null ? null : Number(r.delivered_on),
  sentForCalibration: r.sent_for_calibration ?? 'hayir',
  active: r.active, issueNote: r.issue_note, note: r.note,
  createdAt: Number(r.created_at), createdBy: r.created_by, updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
});

/** EYS.LS.006 sayfasında başlık satırını bulur (form başlığı + lejant başlığın ÜSTÜNDE, ilk ~12 satırda aranır). */
function findDeviceHeader(rows) {
  return findHeaderByKeys(rows, ['TAKIPNO', 'CIHAZTANIMI', 'GELECEKKALIBTARIHI']);
}

export class MeasuringDevices {
  /** @param {{planning: import('./planning.js').Planning}} deps */
  constructor({ planning }) {
    this.planning = planning;
    this.db = planning.db.db; // ayni sqlite baglantisi
    this.db.exec(SCHEMA);
    this.#migrate();
  }

  /** Eski veritabanları ("kalibrasyona gönderildi" eklenmeden önce olusanlar, 2026-12-03): yeni sütun boş ('hayir') eklenir. */
  #migrate() {
    const have = new Set(this.db.prepare('PRAGMA table_info(measuring_devices)').all().map((c) => c.name));
    if (!have.has('sent_for_calibration')) this.db.exec("ALTER TABLE measuring_devices ADD COLUMN sent_for_calibration TEXT NOT NULL DEFAULT 'hayir'");
  }

  #searchKey(f) {
    return foldTr([f.category, f.trackingNo, f.name, f.serialNo, f.modelBrand].filter(Boolean).join(' '));
  }

  #fields(input, { partial = false } = {}) {
    const out = {};
    const has = (k) => Object.hasOwn(input, k);
    if (!partial || has('category')) {
      const v = text(input.category, 'Cihaz kategorisi', 80);
      if (!v) throw new PlanningError('Cihaz kategorisi gerekli.');
      out.category = v;
    }
    if (!partial || has('name')) {
      const v = text(input.name, 'Cihaz tanımı', 200);
      if (!v) throw new PlanningError('Cihaz tanımı gerekli.');
      out.name = v;
    }
    if (has('trackingNo')) out.trackingNo = text(input.trackingNo, 'Takip no', 60);
    if (has('gaugeType')) out.gaugeType = text(input.gaugeType, 'Mastar özelliği', 40);
    if (has('interimCheck')) out.interimCheck = text(input.interimCheck, 'Ara kontrol', 40);
    if (has('serialNo')) out.serialNo = text(input.serialNo, 'Seri no', 80);
    if (has('modelBrand')) out.modelBrand = text(input.modelBrand, 'Model-marka', 80);
    if (has('measureRange')) out.measureRange = text(input.measureRange, 'Ölçüm aralığı', 80);
    if (has('resolutionMm')) out.resolutionMm = number(input.resolutionMm, 'Çözünürlük (mm)', { max: 1000 });
    if (has('deviationNote')) out.deviationNote = text(input.deviationNote, 'Sapma durumu', 300);
    if (has('usable')) {
      const v = String(input.usable ?? '').trim();
      if (v !== '' && !USABLE.includes(v)) throw new PlanningError('Cihaz durumu "kullanilabilir" ya da "kullanilamaz" olmalı.');
      out.usable = v || 'kullanilabilir';
    }
    if (has('lastCalibratedOn')) out.lastCalibratedOn = day(input.lastCalibratedOn, 'Kalibrasyon tarihi');
    if (has('calibrationCompany')) out.calibrationCompany = text(input.calibrationCompany, 'Kalibrasyon firması', 120);
    if (has('nextCalibrationOn')) out.nextCalibrationOn = day(input.nextCalibrationOn, 'Gelecek kalibrasyon tarihi');
    if (has('department')) out.department = text(input.department, 'Bölüm-alt bölüm', 120);
    if (has('heldBy')) out.heldBy = text(input.heldBy, 'Teslim alan', 120);
    if (has('deliveredOn')) out.deliveredOn = day(input.deliveredOn, 'Teslim tarihi');
    if (has('sentForCalibration')) {
      const v = String(input.sentForCalibration ?? '').trim();
      if (v !== '' && !CAL_SENT.includes(v)) throw new PlanningError('Kalibrasyona gönderildi mi "evet" ya da "hayır" olmalı.');
      out.sentForCalibration = v || 'hayir';
    }
    if (has('active')) {
      const v = String(input.active ?? '').trim();
      if (v !== '' && !ACTIVE.includes(v)) throw new PlanningError('Kayıt durumu "aktif" ya da "pasif" olmalı.');
      out.active = v || 'aktif';
    }
    if (has('issueNote')) out.issueNote = text(input.issueNote, 'Hata bilgisi', 500);
    if (has('note')) out.note = text(input.note, 'Not', 500);
    return out;
  }

  #withStatus(r, now) {
    if (!r) return r;
    const calibration = r.active === 'pasif' ? 'pasif'
      : r.sentForCalibration === 'evet' ? 'gonderildi'
      : calibrationStatus(r.nextCalibrationOn, now);
    return { ...r, calibration };
  }

  /** Aynı kategori+cihaz tanımı+marka+ölçüm aralığı+çözünürlük+mastar özelliğini paylaşan cihazlar için anahtar
   * (takip no/seri no/bölüm/tarihler bilerek dışarıda — "aynı cihazın yedeği" sorusu bunlardan bağımsızdır). */
  #specKey(f) {
    return foldTr([f.category, f.name, f.modelBrand ?? '', f.measureRange ?? '',
      f.resolutionMm == null ? '' : String(f.resolutionMm), f.gaugeType ?? ''].join('|'));
  }

  /** Cihaz id'sine göre kayıtlı PDF sayıları (satıra "N dosya" rozeti için). @param {number[]} ids @returns {Map<number, number>} */
  #fileCounts(ids) {
    const keys = [...new Set(ids)];
    const out = new Map(keys.map((k) => [k, 0]));
    if (keys.length === 0) return out;
    const rows = this.db.prepare(`SELECT device_id, COUNT(*) AS n FROM device_files WHERE device_id IN (${keys.map(() => '?').join(',')}) GROUP BY device_id`).all(...keys);
    for (const r of rows) out.set(Number(r.device_id), Number(r.n));
    return out;
  }

  /** @param {{q?: string, active?: string, usable?: string, calibration?: string, category?: string, name?: string, department?: string, limit?: number, offset?: number, now?: number}} [f] */
  list({ q = '', active = '', usable = '', calibration = '', category = '', name = '', department = '', limit = 200, offset = 0, now = Date.now() } = {}) {
    const conds = [];
    const args = [];
    if (q.trim() !== '') { conds.push("search_key LIKE ? ESCAPE '\\'"); args.push(`%${foldTr(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`); }
    if (ACTIVE.includes(active)) { conds.push('active = ?'); args.push(active); }
    if (USABLE.includes(usable)) { conds.push('usable = ?'); args.push(usable); }
    if (category.trim() !== '') { conds.push('category = ?'); args.push(category.trim()); }
    if (name.trim() !== '') { conds.push('name = ?'); args.push(name.trim()); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const all = this.db.prepare(`SELECT * FROM measuring_devices ${where} ORDER BY category, name`).all(...args).map(row).map((r) => this.#withStatus(r, now));
    let filtered = CAL_STATUS.includes(calibration) ? all.filter((r) => r.calibration === calibration) : all;
    if (department.trim() !== '') {
      // Yazimi farkli olsa bile (bosluk/tire/buyuk-kucuk harf) AYNI bolum sayilir (bkz. deptKey, 2026-12-09).
      const key = deptKey(department);
      filtered = filtered.filter((r) => deptKey(r.department) === key);
    }
    const page = filtered.slice(offset, offset + limit);
    const counts = this.#fileCounts(page.map((r) => r.id));
    return { total: filtered.length, items: page.map((r) => ({ ...r, fileCount: counts.get(r.id) })) };
  }

  /** Filtre açılır kutusu için: var olan kategorilerin DISTINCT listesi, alfabetik (Türkçe duyarsız). Kategori
   * (Mastar/Kumpas/Mihengir/Görüş Sistemi…) zorunlu (NOT NULL) alan olduğundan department'taki yazım-farkı
   * (boşluk/tire) sorunu burada görülmedi (2026-12-09'da gerçek veriyle doğrulandı) — basit DISTINCT yeterli. */
  categories() {
    return this.db.prepare("SELECT DISTINCT category FROM measuring_devices WHERE category IS NOT NULL AND category <> '' ORDER BY category COLLATE NOCASE")
      .all().map((r) => r.category);
  }

  /** Filtre açılır kutuları için: var olan cihaz tanımlarının (ad) DISTINCT listesi, alfabetik (Türkçe duyarsız). */
  names() {
    return this.db.prepare("SELECT DISTINCT name FROM measuring_devices WHERE name IS NOT NULL AND name <> '' ORDER BY name COLLATE NOCASE")
      .all().map((r) => r.name);
  }

  /**
   * Filtre açılır kutusu için: var olan bölümlerin TEK isimde birleşmiş listesi (2026-12-09, bkz. `deptKey`) —
   * yazımdaki boşluk/tire/büyük-küçük harf farkları AYNI gruba düşer, grubun EN SIK görülen yazımı gösterilir
   * (eşitlikte alfabetik önce gelen). Orijinal kayıtlardaki metin bu fonksiyondan ETKİLENMEZ, yalnız açılır
   * kutudaki görünüm tektir.
   */
  departments() {
    const raws = this.db.prepare("SELECT department FROM measuring_devices WHERE department IS NOT NULL AND department <> ''")
      .all().map((r) => r.department);
    const groups = new Map(); // deptKey -> Map<orijinal yazim, sayac>
    for (const raw of raws) {
      const key = deptKey(raw);
      if (key === '') continue;
      if (!groups.has(key)) groups.set(key, new Map());
      const counts = groups.get(key);
      counts.set(raw, (counts.get(raw) ?? 0) + 1);
    }
    const canonical = [...groups.values()].map((counts) => {
      let best = ''; let bestCount = 0;
      for (const [raw, count] of counts) {
        if (count > bestCount || (count === bestCount && raw.localeCompare(best, 'tr') < 0)) { best = raw; bestCount = count; }
      }
      return best;
    });
    return canonical.sort((a, b) => a.localeCompare(b, 'tr'));
  }

  get(id, { now = Date.now() } = {}) {
    const r = this.db.prepare('SELECT * FROM measuring_devices WHERE id = ?').get(Number(id));
    if (!r) throw new PlanningError('Ölçüm cihazı bulunamadı.', 404);
    return this.#withStatus(row(r), now);
  }

  /**
   * "Bu cihazın yedeği var mı?" (2026-12-03, kullanıcı isteği): kategori+cihaz tanımı+marka+ölçüm aralığı+
   * çözünürlük+mastar özelliğini PAYLAŞAN ama takip no/seri no/bölümü FARKLI başka cihazlar — gerçek örnekte
   * iki "DİJİTAL KUMPAS · MITUTOYO · 0-150 · 0,01" cihazı yalnız bu alanlarda farklıydı. Hesap istek anında
   * yapılır (ayrı bir sütun/sayaç tutulmaz); tablo küçük olduğu için (yüzlerce kayıt) sorun değil.
   * @param {number} id @returns {Array<object>} kendisi HARİÇ eşleşen cihazlar
   */
  similarDevices(id, { now = Date.now() } = {}) {
    const self = this.get(id, { now });
    const key = this.#specKey(self);
    return this.db.prepare('SELECT * FROM measuring_devices WHERE id != ?').all(Number(id))
      .map(row).map((r) => this.#withStatus(r, now))
      .filter((r) => this.#specKey(r) === key);
  }

  /** Yeni ölçüm cihazı ekle. Yalnız kategori ve cihaz tanımı zorunlu; kalan EYS.LS.006 alanları zamanla doldurulur. */
  create(input = {}, { by = null, now = Date.now() } = {}) {
    const f = this.#fields(input);
    const usable = f.usable ?? 'kullanilabilir';
    const active = f.active ?? 'aktif';
    const sentForCalibration = f.sentForCalibration ?? 'hayir';
    const id = Number(this.db.prepare(
      `INSERT INTO measuring_devices (category, tracking_no, name, gauge_type, interim_check, serial_no, model_brand, measure_range,
        resolution_mm, deviation_note, usable, last_calibrated_on, calibration_company, next_calibration_on, department, held_by,
        delivered_on, sent_for_calibration, active, issue_note, note, search_key, created_at, created_by, updated_at, updated_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      f.category, f.trackingNo ?? null, f.name, f.gaugeType ?? null, f.interimCheck ?? null, f.serialNo ?? null, f.modelBrand ?? null,
      f.measureRange ?? null, f.resolutionMm ?? null, f.deviationNote ?? null, usable, f.lastCalibratedOn ?? null,
      f.calibrationCompany ?? null, f.nextCalibrationOn ?? null, f.department ?? null, f.heldBy ?? null, f.deliveredOn ?? null,
      sentForCalibration, active, f.issueNote ?? null, f.note ?? null, this.#searchKey({ ...f, usable, active }), now, by, now, by,
    ).lastInsertRowid);
    return this.get(id, { now });
  }

  /** Alanları düzenler (yalnız gönderilen alanlar değişir; kayıt oluşturulduktan sonra kategori/tanım dahil her şey düzeltilebilir). */
  update(id, input = {}, { by = null, now = Date.now() } = {}) {
    const cur = this.get(id);
    const f = this.#fields(input, { partial: true });
    if (Object.keys(f).length === 0) return cur;
    const next = { ...cur, ...f };
    const cols = [];
    const args = [];
    const map = {
      category: 'category', trackingNo: 'tracking_no', name: 'name', gaugeType: 'gauge_type', interimCheck: 'interim_check',
      serialNo: 'serial_no', modelBrand: 'model_brand', measureRange: 'measure_range', resolutionMm: 'resolution_mm',
      deviationNote: 'deviation_note', usable: 'usable', lastCalibratedOn: 'last_calibrated_on', calibrationCompany: 'calibration_company',
      nextCalibrationOn: 'next_calibration_on', department: 'department', heldBy: 'held_by', deliveredOn: 'delivered_on',
      sentForCalibration: 'sent_for_calibration', active: 'active', issueNote: 'issue_note', note: 'note',
    };
    for (const [k, col] of Object.entries(map)) { if (Object.hasOwn(f, k)) { cols.push(`${col} = ?`); args.push(f[k] ?? null); } }
    cols.push('search_key = ?'); args.push(this.#searchKey(next));
    cols.push('updated_at = ?', 'updated_by = ?'); args.push(now, by);
    this.db.prepare(`UPDATE measuring_devices SET ${cols.join(', ')} WHERE id = ?`).run(...args, Number(id));
    return this.get(id);
  }

  /** Yanlış açılmış kaydı sil. Yalnız yönetici (kayıtsız uç → admin).
   * Not: bağlı `device_files` satırları/blobları BURADA temizlenmez — `sample-tracking.js#delete()`'teki
   * `sample_drawings` ile AYNI, bilinçli olarak kapsam dışı bırakılan (pre-existing) bir boşluk; kayıt
   * silinmeden önce "Sil…" diyaloğundan dosyaları tek tek kaldırmak kullanıcıya kalır. */
  delete(id) {
    this.get(id);
    this.db.prepare('DELETE FROM measuring_devices WHERE id = ?').run(Number(id));
    return { ok: true };
  }

  /* ================================================================== kalibrasyon sertifikası PDF'leri */

  /** Cihaza yüklenen PDF'ler (içerik olmadan). Paylaşılan desen: `quality-db.js#listLinkedFiles` (bkz. oradaki açıklama). */
  listFiles(id) {
    this.get(id); // 404 yoksa
    return listLinkedFiles(this.db, 'device_files', 'device_id', id).map(({ sha, ...f }) => f);
  }

  /**
   * Cihaza PDF ekler (kalibrasyon sertifikası vb.). Geçerli, şifresiz, sayfası olan PDF olmalı; aynı dosya
   * aynı cihaza ikinci kez eklenmez. `sample-tracking.js#addDrawing` ile PAYLAŞILAN desen (`quality-db.js#addLinkedFile`).
   * @param {number} id @param {{name?: string, data: Buffer}} file
   */
  addFile(id, { name, data }, opts = {}) {
    this.get(id);
    const rows = addLinkedFile(this.db, 'device_files', 'device_id', id, { name, data }, opts, {
      maxBytes: MAX_DRAWING_BYTES, maxCount: MAX_DRAWINGS,
      tooManyMessage: `Bir cihaza en çok ${MAX_DRAWINGS} PDF eklenebilir.`,
      defaultName: 'sertifika.pdf',
    });
    return rows.map(({ sha, ...f }) => f);
  }

  /** Dosyayı cihazdan kaldırır; başka hiçbir tüketici aynı içeriği kullanmıyorsa blob da silinir. */
  deleteFile(id, fileId) {
    const rows = deleteLinkedFile(this.db, 'device_files', 'device_id', id, fileId, 'Dosya bulunamadı.');
    return rows.map(({ sha, ...f }) => f);
  }

  /** PDF içeriği (görüntüleme/indirme için; sendProductFile ile aynı biçimde kullanılır). */
  fileData(fileId) {
    return linkedFileData(this.db, 'device_files', fileId, 'Dosya bulunamadı.');
  }

  /**
   * Setup.exe kurulumunda İLK SEFER için: gerçek EYS.LS.006 Excel'inin ("Ölçüm Cihazları Takip Liste") mevcut
   * hâlini içeri aktarır. Boş satırlar atlanır; Takip No (varsa) zaten kayıtlıysa o satır atlanır — tekrar
   * yüklemek kazara yinelenmiş cihaz yaratmaz (iki kez tıklamak güvenlidir, eski iş emri geçişindeki aynı ilke).
   * @returns {{total: number, added: number, skipped: number, warnings: string[]}}
   */
  importXlsx(buffer, { by = null, now = Date.now() } = {}) {
    let book;
    try { book = readXlsx(buffer); } catch (err) { throw err instanceof XlsxError ? new PlanningError(err.message) : err; }

    let found = null; let sheetRows = null; let rowNumbers = null;
    for (const sheet of book.sheets) {
      const f = findDeviceHeader(sheet.rows);
      if (f) { found = f; sheetRows = sheet.rows; rowNumbers = sheet.rowNumbers; break; }
    }
    if (!found) throw new PlanningError('Bu dosyada Ölçüm Cihazları Takip Listesi (EYS.LS.006) başlıkları bulunamadı.');
    const { index, headerRow } = found;
    const get = (r, key) => (index.has(key) ? String(r[index.get(key)] ?? '').trim() : '');

    const known = new Set(
      this.db.prepare("SELECT tracking_no FROM measuring_devices WHERE tracking_no IS NOT NULL AND tracking_no <> ''")
        .all().map((r) => foldTr(r.tracking_no)),
    );

    let total = 0;
    let added = 0;
    let skipped = 0;
    const warnings = [];
    const warn = (m) => { if (warnings.length < 25) warnings.push(m); else if (warnings.length === 25) warnings.push('… ve daha fazla uyarı var'); };

    for (let r = headerRow + 1; r < sheetRows.length; r += 1) {
      const rowVals = sheetRows[r];
      const category = get(rowVals, 'CIHAZKATEGORISI');
      const name = get(rowVals, 'CIHAZTANIMI');
      if (category === '' && name === '') continue; // bos satir (Excel'deki bos sablon satirlari)
      total += 1;
      const excelRow = rowNumbers[r];
      const trackingNo = get(rowVals, 'TAKIPNO');
      if (trackingNo !== '' && known.has(foldTr(trackingNo))) {
        skipped += 1;
        warn(`Satır ${excelRow}: Takip No "${trackingNo}" zaten kayıtlı, atlandı.`);
        continue;
      }
      if (category === '' || name === '') {
        skipped += 1;
        warn(`Satır ${excelRow}: kategori ya da cihaz tanımı eksik, atlandı.`);
        continue;
      }
      const usableRaw = foldTr(get(rowVals, 'CIHAZDURUMU'));
      const activeRaw = foldTr(get(rowVals, 'KALIBRASYONDURUMU'));
      const input = {
        category, name,
        trackingNo, gaugeType: get(rowVals, 'MASTAROZELLIGI'), interimCheck: get(rowVals, 'ARAKONTROL'),
        serialNo: get(rowVals, 'SERINO'), modelBrand: get(rowVals, 'MODELMARKA'), measureRange: get(rowVals, 'OLCUMARALIGIMM'),
        resolutionMm: get(rowVals, 'COZUNURLUKMM'), deviationNote: get(rowVals, 'SAPMADURUMU'),
        usable: usableRaw === 'KULLANILAMAZ' ? 'kullanilamaz' : 'kullanilabilir',
        lastCalibratedOn: get(rowVals, 'KALIBRASYONDURUMUTARIH'), calibrationCompany: get(rowVals, 'KALIBRASYONFIRMASI'),
        nextCalibrationOn: get(rowVals, 'GELECEKKALIBTARIHI'), department: get(rowVals, 'BOLUMALTBOLUM'),
        heldBy: get(rowVals, 'TESLIMALANADSOYADIMZA'), deliveredOn: get(rowVals, 'TESLIMTARIHI'),
        active: activeRaw === 'PASIF' ? 'pasif' : 'aktif',
        issueNote: get(rowVals, 'HATABILGISI'), note: get(rowVals, 'GUNCEL'),
      };
      try {
        this.create(input, { by, now });
      } catch (err) {
        skipped += 1;
        warn(`Satır ${excelRow}: ${err.message}`);
        continue;
      }
      if (trackingNo !== '') known.add(foldTr(trackingNo));
      added += 1;
    }
    return { total, added, skipped, warnings };
  }
}
