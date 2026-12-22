/**
 * Kalite kayıtları ve çizimler için tablolar (planlama veritabanında, `PlanningDb` ile AYNI dosya):
 *   gkk_reports      GKK (giriş kalite kontrol) rapor numarası takip formu (EYS.FR.011): hammadde cinsi → rapor no, üretici rapor tarihi, açıklama
 *   gkk_files        GKK kalite raporu PDF'leri (klasörden, GK RAPOR NUMARASINA göre; aynı rapor numarasını paylaşan kayıtlar aynı dosyaları görür)
 *   gkk_learned_tolerance  hammadde cinsine göre, klasördeki EYS.FR.006 Excel dosyalarından ÖĞRENİLMİŞ tolerans (tek seferlik tarama; tahmine göre önceliklidir)
 *   gkk_approvals    GKK kalite kontrol ONAYI (EYS.FR.006, dijital): bir GKK kaydına en çok bir onay (upsert); tolerans hesabı gkk-tolerance.js'te
 *   first_approvals  İlk baskı onay / numune takip listesi (EYS.FR.013): ilk onay kodu → ürün, GK kodu, iş emri, tarih, operatör, CNC
 *   counters         numara tabanları (rapor numarası dizileri; Excel'de zaten verilmiş numaralardan devam edilsin)
 *   drawing_files    yüklenen teknik resim PDF'leri (içerik adresli: aynı dosya bir kez saklanır)
 *   wo_drawings      iş emrine bağlı çizimler (sıralı)
 */
import { createHash } from 'node:crypto';
import { foldTr } from './normalize.js';
import { compactKey, findGkNoIn } from './gkk.js';
import { PlanningError } from './errors.js';
import { inspectPdf, PdfError } from '../pdf-merge.js';

/**
 * `drawing_files` (içerik adresli PDF blobu) HANGİ tablolar tarafından kullanılıyor — yeni bir tüketici eklenince
 * TEK buraya eklenir. Önceden her tüketici (quality-db.js, sample-tracking.js, price-studies.js) bu sayımı KENDİ
 * SQL'inde AYRI AYRI tutuyordu ve yeni bir tüketici eklenince (`sample_drawings` 2026-11-13, `gkk_files`
 * 2026-11-17) iki kopya GÜNCELLENMEYİ UNUTTU — bir kayıtla AYNI PDF'i paylaşan başka bir kaydın blobu
 * yanlışlıkla silinebiliyordu (kod incelemesinde bulunup düzeltildi). `measuring-devices.js`'in `device_files`'ı
 * (2026-11-25) eklenirken bu hata sınıfı KÖKTEN kapatıldı: tek liste, tek sayma fonksiyonu.
 */
export const DRAWING_FILE_CONSUMER_TABLES = Object.freeze([
  'wo_drawings', 'product_files', 'price_studies', 'sample_drawings', 'gkk_files', 'device_files',
]);

/** `sha`'yı kullanan hiçbir tüketici kalmadıysa blobu siler. @param {import('node:sqlite').DatabaseSync} db */
export function dropDrawingFileIfUnused(db, sha) {
  const sql = `SELECT ${DRAWING_FILE_CONSUMER_TABLES.map((t) => `(SELECT COUNT(*) FROM ${t} WHERE sha = ?)`).join(' + ')} AS n`;
  const used = Number(db.prepare(sql).get(...DRAWING_FILE_CONSUMER_TABLES.map(() => sha)).n);
  if (used === 0) db.prepare('DELETE FROM drawing_files WHERE sha = ?').run(sha);
}

/**
 * PDF ekleme/listeleme/silme/okuma — bir kayda (iş emri, numune, ölçüm cihazı…) PDF iliştiren HER modül
 * (`measuring-devices.js#addFile/listFiles/deleteFile/fileData`, `sample-tracking.js#addDrawing/listDrawings/
 * deleteDrawing/drawingData`) bu akışı BİREBİR AYNI şekilde, ayrı kopyalar hâlinde uyguluyordu (2026-11-26, kod
 * incelemesinde bulundu — dosyaların kendi yorumlarında "BİREBİR AYNI desen" diye zaten işaretliydi). Burada tek
 * yerde, `linkTable`/`idCol` ile parametrelenmiş hâlde: boyut/sayı/PDF geçerliliği/tekrar kontrolü, sha-adresli
 * blob ekleme (`drawing_files`, içerik adresli — aynı dosya tek kez saklanır), dosya adı temizleme, sıra
 * numarası. Hata metinleri (kaç tane/"bulunamadı" ne diye adlandırılır) çağırana özeldir, parametre olarak
 * verilir — davranış tek bir harfi bile değişmeden korunur.
 */
export function listLinkedFiles(db, linkTable, idCol, entityId) {
  return db.prepare(
    `SELECT d.id, d.name, d.sha, d.sort, d.added_at, d.added_by, f.size, f.pages
       FROM ${linkTable} d JOIN drawing_files f ON f.sha = d.sha WHERE d.${idCol} = ? ORDER BY d.sort, d.id`,
  ).all(Number(entityId));
}

/**
 * @param {{maxBytes: number, maxCount: number, tooManyMessage: string, defaultName: string}} limits
 * @returns {object[]} `listLinkedFiles`'ın güncel hâli (sha dahil — çağıran `sha`'yı dışarıya sızdırmadan önce kendisi süzer).
 */
export function addLinkedFile(db, linkTable, idCol, entityId, { name, data }, { by = null, now = Date.now() } = {}, limits) {
  if (!Buffer.isBuffer(data) || data.length === 0) throw new PlanningError('Dosya boş.');
  if (data.length > limits.maxBytes) throw new PlanningError(`PDF çok büyük (en fazla ${Math.round(limits.maxBytes / 1048576)} MB).`, 413);
  const have = listLinkedFiles(db, linkTable, idCol, entityId);
  if (have.length >= limits.maxCount) throw new PlanningError(limits.tooManyMessage, 409, 'too-many');
  let info;
  try { info = inspectPdf(data); } catch (err) {
    if (err instanceof PdfError) throw new PlanningError(`PDF kabul edilmedi: ${err.message}`, 422, 'bad-pdf');
    throw err;
  }
  const sha = createHash('sha256').update(data).digest('hex');
  if (have.some((f) => f.sha === sha)) throw new PlanningError('Bu PDF zaten ekli.', 409, 'duplicate');
  db.prepare('INSERT OR IGNORE INTO drawing_files (sha, size, pages, data, created_at) VALUES (?,?,?,?,?)').run(sha, data.length, info.pages, data, now);
  const clean = (String(name ?? '').split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120) || limits.defaultName;
  const sort = Number(db.prepare(`SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM ${linkTable} WHERE ${idCol} = ?`).get(Number(entityId)).s);
  db.prepare(`INSERT INTO ${linkTable} (${idCol}, name, sha, sort, added_at, added_by) VALUES (?,?,?,?,?,?)`).run(Number(entityId), clean, sha, sort, now, by);
  return listLinkedFiles(db, linkTable, idCol, entityId);
}

/** @param {string} notFoundMessage "Dosya bulunamadı."/"Çizim bulunamadı." gibi, çağırana özel. */
export function deleteLinkedFile(db, linkTable, idCol, entityId, linkId, notFoundMessage) {
  const row = db.prepare(`SELECT * FROM ${linkTable} WHERE id = ? AND ${idCol} = ?`).get(Number(linkId), Number(entityId));
  if (!row) throw new PlanningError(notFoundMessage, 404);
  db.prepare(`DELETE FROM ${linkTable} WHERE id = ?`).run(row.id);
  dropDrawingFileIfUnused(db, row.sha);
  return listLinkedFiles(db, linkTable, idCol, entityId);
}

/** @param {string} notFoundMessage */
export function linkedFileData(db, linkTable, linkId, notFoundMessage) {
  const r = db.prepare(`SELECT name, sha FROM ${linkTable} WHERE id = ?`).get(Number(linkId));
  if (!r) throw new PlanningError(notFoundMessage, 404);
  const blob = db.prepare('SELECT data FROM drawing_files WHERE sha = ?').get(r.sha);
  return { name: r.name, data: Buffer.from(blob.data) };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS gkk_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_no     TEXT    NOT NULL,
  report_key    TEXT    NOT NULL,
  year          INTEGER NOT NULL,
  seq           INTEGER NOT NULL,
  material      TEXT    NOT NULL,
  material_key  TEXT    NOT NULL,
  producer_date INTEGER,
  note          TEXT,
  sort_no       INTEGER,
  search_key    TEXT    NOT NULL,
  compact_key   TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT,
  UNIQUE (report_key, material_key)
);
CREATE INDEX IF NOT EXISTS idx_gkk_year_seq ON gkk_reports (year, seq);

-- GKK KALITE RAPORU PDF'leri (hammaddenin ureticisinden gelen sertifika): GK RAPOR NUMARASINA gore baglanir
-- (report_key = gkk_reports.report_key ile AYNI foldTr+compactKey), hammadde CINSINE DEGIL (2026-11-19 duzeltmesi:
-- oncesinde hammadde cinsine baglaniyordu, ama GERCEK dosyalarda ayni hammaddenin FARKLI teslimatlari/rapor
-- numaralari FARKLI sertifika PDF'leri tasiyor — dosya adi da zaten hammadde yerine GK numarasiyla eslenir,
-- bkz. gkk.js findGkNoIn). Ayni rapor NUMARASINI paylasan (birden cok hammaddeye yazilmis) kayitlar AYNI
-- dosyalari gorur. Icerik drawing_files'ta (icerik adresli, ayni dosya bir kez saklanir). Bkz. gkk-folder.js.
CREATE TABLE IF NOT EXISTS gkk_files (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  report_key TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  sha        TEXT    NOT NULL,
  sort       INTEGER NOT NULL,
  source     TEXT    NOT NULL,
  rel_path   TEXT,
  stamped    INTEGER NOT NULL DEFAULT 0,
  added_at   INTEGER NOT NULL,
  added_by   TEXT
);
CREATE INDEX IF NOT EXISTS idx_gkk_files_report ON gkk_files (report_key, sort);

-- Hammadde cinsine (compactKey) gore OGRENILMIS tolerans (2026-12-04, kullanici istegi): EYS.FR.006 Excel
-- dosyalarinin klasorden TEK SEFERLIK taranmasiyla ("Klasorden kalite raporu esle...") doldurulur; gkk-tolerance.js
-- suggestCriteria'da EYS.TL.001 tablosundan ONCE denenir (daha ozgul: gercekte kullanilmis tolerans). Yeniden
-- tarama GUVENLI (upsert — her calistirmada guncellenir, Mikro siparis senkronu gibi "idempotent her zaman tazele").
CREATE TABLE IF NOT EXISTS gkk_learned_tolerance (
  material_key TEXT    PRIMARY KEY,
  material     TEXT    NOT NULL,
  outer_nominal REAL,
  outer_alt     REAL,
  outer_ust     REAL,
  inner_nominal REAL,
  inner_alt     REAL,
  inner_ust     REAL,
  source_file  TEXT,
  updated_at   INTEGER NOT NULL
);

-- GKK KALITE KONTROL ONAYI (EYS.FR.006, dijital): bir GKK kaydina (gkk_id) EN COK BIR onay kaydi (upsert; "Onayla"/
-- "Onayi duzenle" AYNI forma doner). criteria_json: 5 sabit kriter satirinin girilen alanlari (ad/tur SAKLANMAZ,
-- gkk-tolerance.js'teki criteriaName/criteriaKind ile okurken TAZE hesaplanir). parti_sonucu kabul/ret/sartli_kabul;
-- "onayli" (GKK listesinde) kabul VEYA sartli_kabul demektir (gkk-tolerance.js isApproved).
CREATE TABLE IF NOT EXISTS gkk_approvals (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  gkk_id                INTEGER NOT NULL UNIQUE,
  tedarikci_adi         TEXT,
  urun_kodu             TEXT,
  gelen_malz_takip_no   TEXT,
  malzeme_miktari       TEXT,
  istenen_malzeme_cinsi TEXT,
  gelen_malzeme_cinsi   TEXT,
  boru_cubuk            TEXT    NOT NULL,
  criteria_json         TEXT    NOT NULL,
  ornek_miktari         INTEGER,
  hatali_urun_miktari   INTEGER,
  parti_sonucu          TEXT    NOT NULL,
  aciklama              TEXT,
  kontrol_eden          TEXT,
  onaylayan             TEXT,
  created_at            INTEGER NOT NULL,
  created_by            TEXT,
  updated_at            INTEGER NOT NULL,
  updated_by            TEXT
);

CREATE TABLE IF NOT EXISTS first_approvals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code        TEXT    NOT NULL UNIQUE,
  year        INTEGER NOT NULL,
  seq         INTEGER NOT NULL,
  stock_code  TEXT,
  gk_code     TEXT,
  wo_no       TEXT,
  approved_on INTEGER,
  operator    TEXT,
  machine_id  TEXT,
  note        TEXT,
  search_key  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  created_by  TEXT,
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT,
  UNIQUE (year, seq)
);
CREATE INDEX IF NOT EXISTS idx_fa_wo ON first_approvals (wo_no);

CREATE TABLE IF NOT EXISTS counters (
  name  TEXT    NOT NULL,
  year  INTEGER NOT NULL,
  floor INTEGER NOT NULL,
  PRIMARY KEY (name, year)
);

CREATE TABLE IF NOT EXISTS drawing_files (
  sha        TEXT    PRIMARY KEY,
  size       INTEGER NOT NULL,
  pages      INTEGER NOT NULL,
  data       BLOB    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wo_drawings (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_no    TEXT    NOT NULL,
  name     TEXT    NOT NULL,
  sha      TEXT    NOT NULL,
  sort     INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  added_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_wo_drawings_wo ON wo_drawings (wo_no, sort);

-- URUN seviyesinde dosyalar (urun karti): teknik resim PDF'leri ('cizim') ve kutu etiketi Word dosyalari ('etiket'). Icerik drawing_files'ta
-- (icerik adresli, ayni dosya bir kez saklanir; PDF olmayanlarda pages = 0). Yeni is emri urunun resimlerini bunlardan devralir.
-- archived_at DOLUYSA bu dosya "onceki surum"dur (klasorden guncellenirken SILINMEZ, arsivlenir, bkz. doc-folder.js#match);
-- NULL ise aktif/guncel dosyadir. Her urun+tur icin en cok 1 nesil arsiv tutulur (yeni arsivlemeden once eskisi SILINIR).
CREATE TABLE IF NOT EXISTS product_files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code_key    TEXT    NOT NULL,
  kind        TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  sha         TEXT    NOT NULL,
  sort        INTEGER NOT NULL,
  source      TEXT    NOT NULL,
  rel_path    TEXT,
  added_at    INTEGER NOT NULL,
  added_by    TEXT,
  archived_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_product_files_code ON product_files (code_key, kind, sort);
`;

const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const n = (v) => (v == null ? null : Number(v));

const gkkOut = (r) => (r == null ? null : {
  id: Number(r.id), reportNo: r.report_no, year: Number(r.year), seq: Number(r.seq), material: r.material, producerDate: n(r.producer_date),
  note: r.note, sortNo: n(r.sort_no), createdAt: Number(r.created_at), createdBy: r.created_by, updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
});

const approvalOut = (r) => (r == null ? null : {
  id: Number(r.id), code: r.code, year: Number(r.year), seq: Number(r.seq), stockCode: r.stock_code, gkCode: r.gk_code, woNo: r.wo_no,
  approvedOn: n(r.approved_on), operator: r.operator, machineId: r.machine_id, note: r.note,
  createdAt: Number(r.created_at), createdBy: r.created_by, updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
});

export class QualityDb {
  /** @param {import('node:sqlite').DatabaseSync} db PlanningDb'nin açık bağlantısı */
  constructor(db) {
    this.db = db;
    this.#migrateGkkFiles();
    this.db.exec(SCHEMA);
    this.#migrateGkkFilesStamped();
    this.#migrateProductFilesArchived();
  }

  /**
   * TEK SEFERLIK: eski (2026-12-09'dan once kurulmus) 'product_files' tablosuna 'archived_at' sutununu ekler
   * (bir onceki teknik resim/etiket revizyonunu SILMEDEN saklamak icin, bkz. doc-folder.js#match). AYNI
   * `#migrateGkkFilesStamped` deseni: tablo zaten dogru bicimde, yalniz yeni sutun eksik olabilir.
   */
  #migrateProductFilesArchived() {
    const cols = this.db.prepare('PRAGMA table_info(product_files)').all().map((c) => c.name);
    if (!cols.includes('archived_at')) this.db.exec('ALTER TABLE product_files ADD COLUMN archived_at INTEGER');
  }

  /**
   * TEK SEFERLIK: eski (2026-12-04'ten once kurulmus) 'gkk_files' tablosuna 'stamped' sutununu ekler (PDF onayda
   * damgalandi mi — bkz. quality.js#stampGkkFiles). `#migrateGkkFiles`'in eski 'material_key' gocunden FARKLI:
   * o goc TEK bir eski DB bicimini (report_key sutunu YOK) hedefliyordu ve tabloyu bastan kuruyordu; burada tablo
   * ZATEN dogru (report_key'li) bicimde ama yeni sutun eksik olabilir — `ALTER TABLE ADD COLUMN` yeterli, tabloyu
   * yeniden kurmaya gerek yok.
   */
  #migrateGkkFilesStamped() {
    const cols = this.db.prepare('PRAGMA table_info(gkk_files)').all().map((c) => c.name);
    if (!cols.includes('stamped')) this.db.exec('ALTER TABLE gkk_files ADD COLUMN stamped INTEGER NOT NULL DEFAULT 0');
  }

  /**
   * TEK SEFERLIK: eski 'gkk_files.material_key' sutunu 'report_key'e tasinir (2026-11-19 duzeltmesi — hammadde
   * CINSI yerine GK RAPOR NUMARASI ile eslenir). Var olan satirlarin `rel_path`'inden (varsa) rapor numarasi
   * cikarilmaya calisilir; bulunamazsa (eski klasor adlandirmasi rapor no tasimiyorsa) eski hammadde anahtari
   * report_key olarak KORUNUR (veri kaybolmaz; bir sonraki "Eslemeden durum"da artik hicbir GKK kaydina
   * oturmayan bu satirlar admin'in "Dosyayi kaldir"iyla elle temizlenebilir).
   */
  #migrateGkkFiles() {
    const exists = this.db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'gkk_files'").get();
    if (!exists) return;
    const cols = this.db.prepare('PRAGMA table_info(gkk_files)').all().map((c) => c.name);
    if (cols.includes('report_key')) return;
    const rows = this.db.prepare('SELECT * FROM gkk_files').all();
    this.db.exec('DROP TABLE gkk_files');
    this.db.exec(`CREATE TABLE gkk_files (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      report_key TEXT    NOT NULL,
      name       TEXT    NOT NULL,
      sha        TEXT    NOT NULL,
      sort       INTEGER NOT NULL,
      source     TEXT    NOT NULL,
      rel_path   TEXT,
      added_at   INTEGER NOT NULL,
      added_by   TEXT
    )`);
    this.db.exec('CREATE INDEX idx_gkk_files_report ON gkk_files (report_key, sort)');
    const insert = this.db.prepare('INSERT INTO gkk_files (id, report_key, name, sha, sort, source, rel_path, added_at, added_by) VALUES (?,?,?,?,?,?,?,?,?)');
    for (const r of rows) {
      const found = r.rel_path ? findGkNoIn(r.rel_path) : null;
      const reportKey = found ? compactKey(found.no) : r.material_key;
      insert.run(r.id, reportKey, r.name, r.sha, r.sort, r.source, r.rel_path, r.added_at, r.added_by);
    }
  }

  /* ---------------------------------------------------------------- numara tabanları */

  floor(name, year) {
    return Number(this.db.prepare('SELECT floor FROM counters WHERE name = ? AND year = ?').get(name, year)?.floor ?? 0);
  }

  raiseFloor(name, year, value) {
    this.db.prepare('INSERT INTO counters (name, year, floor) VALUES (?,?,?) ON CONFLICT(name, year) DO UPDATE SET floor = MAX(floor, excluded.floor)').run(name, year, value);
  }

  /* --------------------------------------------------------------------------- GKK */

  gkkMaxSeq(year) {
    return Number(this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM gkk_reports WHERE year = ?').get(year).m);
  }

  gkkGet(id) {
    return gkkOut(this.db.prepare('SELECT * FROM gkk_reports WHERE id = ?').get(id));
  }

  gkkFind(reportKey, materialKey) {
    return gkkOut(this.db.prepare('SELECT * FROM gkk_reports WHERE report_key = ? AND material_key = ?').get(reportKey, materialKey));
  }

  /** @returns {number} yeni kaydın id'si */
  gkkInsert(g, { by = null, now = Date.now() } = {}) {
    return Number(this.db.prepare(
      `INSERT INTO gkk_reports (report_no, report_key, year, seq, material, material_key, producer_date, note, sort_no, search_key, compact_key,
              created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(g.reportNo, compactKey(g.reportNo), g.year, g.seq, g.material, compactKey(g.material), g.producerDate ?? null, g.note ?? null, g.sortNo ?? null,
      foldTr(`${g.material} ${g.reportNo} ${g.note ?? ''}`), compactKey(`${g.material}${g.reportNo}${g.note ?? ''}`), now, by, now, by).lastInsertRowid);
  }

  gkkUpdate(id, g, { by = null, now = Date.now() } = {}) {
    this.db.prepare(
      `UPDATE gkk_reports SET report_no=?, report_key=?, year=?, seq=?, material=?, material_key=?, producer_date=?, note=?, sort_no=?, search_key=?, compact_key=?,
              updated_at=?, updated_by=? WHERE id=?`,
    ).run(g.reportNo, compactKey(g.reportNo), g.year, g.seq, g.material, compactKey(g.material), g.producerDate ?? null, g.note ?? null, g.sortNo ?? null,
      foldTr(`${g.material} ${g.reportNo} ${g.note ?? ''}`), compactKey(`${g.material}${g.reportNo}${g.note ?? ''}`), now, by, id);
  }

  gkkDelete(id) {
    this.db.prepare('DELETE FROM gkk_reports WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM gkk_approvals WHERE gkk_id = ?').run(id); // bagli kalite kontrol onayi da (varsa) silinir, sahipsiz kalmasin
  }

  /** Kayıtların tamamı (iş emri eşleştirmesi bellekte yapılır; kayıt sayısı yüzler düzeyinde). */
  gkkAll() {
    return this.db.prepare('SELECT * FROM gkk_reports').all().map(gkkOut);
  }

  gkkSearch(q) {
    const key = foldTr(q);
    if (key === '') return this.gkkAll();
    const compact = compactKey(q);
    return this.db.prepare("SELECT * FROM gkk_reports WHERE search_key LIKE ? ESCAPE '\\' OR (? <> '' AND compact_key LIKE ? ESCAPE '\\')")
      .all(`%${likeEscape(key)}%`, compact, `%${likeEscape(compact)}%`).map(gkkOut);
  }

  gkkCount() {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM gkk_reports').get().n);
  }

  /** GK rapor numarasina (report_key) gore kayitli dosya sayilari. @param {string[]} reportKeys @returns {Map<string, number>} */
  gkkFileCounts(reportKeys) {
    const keys = [...new Set(reportKeys)];
    const out = new Map(keys.map((k) => [k, 0]));
    if (keys.length === 0) return out;
    const rows = this.db.prepare(`SELECT report_key, COUNT(*) AS n FROM gkk_files WHERE report_key IN (${keys.map(() => '?').join(',')}) GROUP BY report_key`).all(...keys);
    for (const r of rows) out.set(r.report_key, Number(r.n));
    return out;
  }

  /* --------------------------------------------------- GKK kalite kontrol onayi (EYS.FR.006, dijital) */

  gkkApprovalGet(gkkId) {
    const r = this.db.prepare('SELECT * FROM gkk_approvals WHERE gkk_id = ?').get(Number(gkkId));
    if (!r) return null;
    return {
      id: Number(r.id), gkkId: Number(r.gkk_id), tedarikciAdi: r.tedarikci_adi, urunKodu: r.urun_kodu,
      gelenMalzTakipNo: r.gelen_malz_takip_no, malzemeMiktari: r.malzeme_miktari, istenenMalzemeCinsi: r.istenen_malzeme_cinsi,
      gelenMalzemeCinsi: r.gelen_malzeme_cinsi, boruCubuk: r.boru_cubuk, criteria: JSON.parse(r.criteria_json),
      ornekMiktari: n(r.ornek_miktari), hataliUrunMiktari: n(r.hatali_urun_miktari), partiSonucu: r.parti_sonucu, aciklama: r.aciklama,
      kontrolEden: r.kontrol_eden, onaylayan: r.onaylayan, createdAt: Number(r.created_at), createdBy: r.created_by,
      updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
    };
  }

  /** @returns {object} guncel onay (upsert sonrasi `gkkApprovalGet` ile ayni bicim) */
  gkkApprovalUpsert(gkkId, a, { by = null, now = Date.now() } = {}) {
    this.db.prepare(
      `INSERT INTO gkk_approvals (gkk_id, tedarikci_adi, urun_kodu, gelen_malz_takip_no, malzeme_miktari, istenen_malzeme_cinsi,
         gelen_malzeme_cinsi, boru_cubuk, criteria_json, ornek_miktari, hatali_urun_miktari, parti_sonucu, aciklama, kontrol_eden, onaylayan,
         created_at, created_by, updated_at, updated_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(gkk_id) DO UPDATE SET
         tedarikci_adi=excluded.tedarikci_adi, urun_kodu=excluded.urun_kodu, gelen_malz_takip_no=excluded.gelen_malz_takip_no,
         malzeme_miktari=excluded.malzeme_miktari, istenen_malzeme_cinsi=excluded.istenen_malzeme_cinsi, gelen_malzeme_cinsi=excluded.gelen_malzeme_cinsi,
         boru_cubuk=excluded.boru_cubuk, criteria_json=excluded.criteria_json, ornek_miktari=excluded.ornek_miktari, hatali_urun_miktari=excluded.hatali_urun_miktari,
         parti_sonucu=excluded.parti_sonucu, aciklama=excluded.aciklama, kontrol_eden=excluded.kontrol_eden, onaylayan=excluded.onaylayan,
         updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
    ).run(Number(gkkId), a.tedarikciAdi, a.urunKodu, a.gelenMalzTakipNo, a.malzemeMiktari, a.istenenMalzemeCinsi, a.gelenMalzemeCinsi,
      a.boruCubuk, JSON.stringify(a.criteria), a.ornekMiktari, a.hataliUrunMiktari, a.partiSonucu, a.aciklama, a.kontrolEden, a.onaylayan, now, by, now, by);
    return this.gkkApprovalGet(gkkId);
  }

  /** Liste icin toplu durum: gkk_id -> {partiSonucu, onaylayan}. @param {number[]} gkkIds */
  gkkApprovalStatusFor(gkkIds) {
    const ids = [...new Set(gkkIds)];
    const out = new Map();
    if (ids.length === 0) return out;
    const rows = this.db.prepare(`SELECT gkk_id, parti_sonucu, onaylayan FROM gkk_approvals WHERE gkk_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    for (const r of rows) out.set(Number(r.gkk_id), { partiSonucu: r.parti_sonucu, onaylayan: r.onaylayan });
    return out;
  }

  /* --------------------------------------------------------- GKK kalite raporu dosyalari (rapor numarasina gore) */

  gkkFiles(reportKey) {
    return this.db.prepare(
      `SELECT g.id, g.name, g.sha, g.sort, g.source, g.rel_path, g.added_at, g.added_by, f.size, f.pages
         FROM gkk_files g JOIN drawing_files f ON f.sha = g.sha WHERE g.report_key = ? ORDER BY g.sort, g.id`,
    ).all(reportKey).map((r) => ({
      id: Number(r.id), name: r.name, sha: r.sha, sort: Number(r.sort), source: r.source, relPath: r.rel_path,
      size: Number(r.size), pages: Number(r.pages), addedAt: Number(r.added_at), addedBy: r.added_by,
    }));
  }

  gkkFileGet(id) {
    const r = this.db.prepare('SELECT g.*, f.data FROM gkk_files g JOIN drawing_files f ON f.sha = g.sha WHERE g.id = ?').get(id);
    return r ? { id: Number(r.id), reportKey: r.report_key, name: r.name, sha: r.sha, data: Buffer.from(r.data) } : null;
  }

  /** @returns {number} yeni dosya kaydinin id'si */
  addGkkFile(reportKey, { name, sha, size, pages, data, source, relPath = null }, { by = null, now = Date.now() } = {}) {
    this.db.prepare('INSERT OR IGNORE INTO drawing_files (sha, size, pages, data, created_at) VALUES (?,?,?,?,?)').run(sha, size, pages, data, now);
    const sort = Number(this.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM gkk_files WHERE report_key = ?').get(reportKey).s);
    return Number(this.db.prepare('INSERT INTO gkk_files (report_key, name, sha, sort, source, rel_path, added_at, added_by) VALUES (?,?,?,?,?,?,?,?)')
      .run(reportKey, name, sha, sort, source, relPath, now, by).lastInsertRowid);
  }

  deleteGkkFile(id) {
    const r = this.db.prepare('SELECT sha FROM gkk_files WHERE id = ?').get(id);
    if (!r) return false;
    this.db.prepare('DELETE FROM gkk_files WHERE id = ?').run(id);
    this.#dropFileIfUnused(r.sha);
    return true;
  }

  /** Bu rapor numarasina bagli, henuz DAMGALANMAMIS (stamped=0) dosyalar. @returns {{id:number, sha:string}[]} */
  gkkFilesUnstamped(reportKey) {
    return this.db.prepare('SELECT id, sha FROM gkk_files WHERE report_key = ? AND stamped = 0').all(reportKey)
      .map((r) => ({ id: Number(r.id), sha: r.sha }));
  }

  /**
   * Bir GKK dosyasinin icerigini (damgalanmis PDF baytiyla) DEGISTIRIR: yeni blob eklenir, satir yeni sha'ya
   * cevrilir ve stamped=1 isaretlenir, eski blob (baska bir tuketici kullanmiyorsa) silinir. `addGkkFile`'dan
   * FARKLI: yeni bir dosya SATIRI acmaz, var olani YERINDE guncelleyip ESKI stampa karsilik gelen blobu temizler.
   */
  gkkFileReplaceContent(id, { sha, size, pages, data }, now = Date.now()) {
    const old = this.db.prepare('SELECT sha FROM gkk_files WHERE id = ?').get(id);
    if (!old) return;
    this.db.prepare('INSERT OR IGNORE INTO drawing_files (sha, size, pages, data, created_at) VALUES (?,?,?,?,?)').run(sha, size, pages, data, now);
    this.db.prepare('UPDATE gkk_files SET sha = ?, stamped = 1 WHERE id = ?').run(sha, id);
    if (old.sha !== sha) this.#dropFileIfUnused(old.sha);
  }

  /* ----------------------------------------------- GKK ogrenilmis tolerans (hammadde cinsine gore, klasorden) */

  /** @returns {object|null} `{material, outer:{nominal,lower,upper}|null, inner:{nominal,lower,upper}|null, sourceFile, updatedAt}` */
  gkkLearnedToleranceGet(materialKey) {
    const r = this.db.prepare('SELECT * FROM gkk_learned_tolerance WHERE material_key = ?').get(materialKey);
    if (!r) return null;
    const pair = (nominal, alt, ust) => (nominal == null && alt == null && ust == null ? null : { nominal: n(nominal), lower: n(alt), upper: n(ust) });
    return {
      material: r.material, outer: pair(r.outer_nominal, r.outer_alt, r.outer_ust), inner: pair(r.inner_nominal, r.inner_alt, r.inner_ust),
      sourceFile: r.source_file, updatedAt: Number(r.updated_at),
    };
  }

  /** @param {{material:string, outer:{nominal,lower,upper}|null, inner:{nominal,lower,upper}|null, sourceFile:string|null}} t */
  gkkLearnedToleranceUpsert(materialKey, t, now = Date.now()) {
    this.db.prepare(
      `INSERT INTO gkk_learned_tolerance (material_key, material, outer_nominal, outer_alt, outer_ust, inner_nominal, inner_alt, inner_ust, source_file, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(material_key) DO UPDATE SET
         material=excluded.material, outer_nominal=excluded.outer_nominal, outer_alt=excluded.outer_alt, outer_ust=excluded.outer_ust,
         inner_nominal=excluded.inner_nominal, inner_alt=excluded.inner_alt, inner_ust=excluded.inner_ust,
         source_file=excluded.source_file, updated_at=excluded.updated_at`,
    ).run(materialKey, t.material, t.outer?.nominal ?? null, t.outer?.lower ?? null, t.outer?.upper ?? null,
      t.inner?.nominal ?? null, t.inner?.lower ?? null, t.inner?.upper ?? null, t.sourceFile ?? null, now);
  }

  /* ------------------------------------------------------------------ ilk onay (FR.013) */

  approvalMaxSeq(year) {
    return Number(this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM first_approvals WHERE year = ?').get(year).m);
  }

  approvalGet(id) {
    return approvalOut(this.db.prepare('SELECT * FROM first_approvals WHERE id = ?').get(id));
  }

  approvalByCode(code) {
    return approvalOut(this.db.prepare('SELECT * FROM first_approvals WHERE code = ?').get(code));
  }

  approvalsOfWo(woNo) {
    return this.db.prepare('SELECT * FROM first_approvals WHERE wo_no = ? ORDER BY year, seq').all(woNo).map(approvalOut);
  }

  approvalInsert(a, { by = null, now = Date.now() } = {}) {
    return Number(this.db.prepare(
      `INSERT INTO first_approvals (code, year, seq, stock_code, gk_code, wo_no, approved_on, operator, machine_id, note, search_key,
              created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(a.code, a.year, a.seq, a.stockCode ?? null, a.gkCode ?? null, a.woNo ?? null, a.approvedOn ?? null, a.operator ?? null, a.machineId ?? null, a.note ?? null,
      foldTr(`${a.code} ${a.stockCode ?? ''} ${a.gkCode ?? ''} ${a.woNo ?? ''} ${a.operator ?? ''} ${a.machineId ?? ''}`), now, by, now, by).lastInsertRowid);
  }

  approvalUpdate(id, a, { by = null, now = Date.now() } = {}) {
    this.db.prepare(
      `UPDATE first_approvals SET stock_code=?, gk_code=?, wo_no=?, approved_on=?, operator=?, machine_id=?, note=?, search_key=?, updated_at=?, updated_by=? WHERE id=?`,
    ).run(a.stockCode ?? null, a.gkCode ?? null, a.woNo ?? null, a.approvedOn ?? null, a.operator ?? null, a.machineId ?? null, a.note ?? null,
      foldTr(`${a.code} ${a.stockCode ?? ''} ${a.gkCode ?? ''} ${a.woNo ?? ''} ${a.operator ?? ''} ${a.machineId ?? ''}`), now, by, id);
  }

  approvalDelete(id) {
    this.db.prepare('DELETE FROM first_approvals WHERE id = ?').run(id);
  }

  approvalList({ q = '', year = null, limit = 100, offset = 0 } = {}) {
    const conds = [];
    const args = [];
    const key = foldTr(q);
    if (key !== '') { conds.push("search_key LIKE ? ESCAPE '\\'"); args.push(`%${likeEscape(key)}%`); }
    if (year) { conds.push('year = ?'); args.push(year); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM first_approvals ${where}`).get(...args).n);
    const items = this.db.prepare(`SELECT * FROM first_approvals ${where} ORDER BY year DESC, seq DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map(approvalOut);
    return { total, items };
  }

  approvalYears() {
    return this.db.prepare('SELECT DISTINCT year FROM first_approvals ORDER BY year DESC').all().map((r) => Number(r.year));
  }

  /* ------------------------------------------------------------------------ çizimler */

  drawingsOfWo(woNo) {
    return this.db.prepare(
      `SELECT d.id, d.name, d.sha, d.sort, d.added_at, d.added_by, f.size, f.pages
         FROM wo_drawings d JOIN drawing_files f ON f.sha = d.sha WHERE d.wo_no = ? ORDER BY d.sort, d.id`,
    ).all(woNo).map((r) => ({ id: Number(r.id), name: r.name, sha: r.sha, sort: Number(r.sort), size: Number(r.size), pages: Number(r.pages), addedAt: Number(r.added_at), addedBy: r.added_by }));
  }

  /** Dosya içerikleri (sıralı) — birleştirme için. @returns {Buffer[]} */
  drawingBuffersOfWo(woNo) {
    return this.db.prepare(
      `SELECT f.data FROM wo_drawings d JOIN drawing_files f ON f.sha = d.sha WHERE d.wo_no = ? ORDER BY d.sort, d.id`,
    ).all(woNo).map((r) => Buffer.from(r.data));
  }

  /** @returns {number} yeni çizim kaydının id'si */
  addDrawing(woNo, { name, sha, size, pages, data }, { by = null, now = Date.now() } = {}) {
    this.db.prepare('INSERT OR IGNORE INTO drawing_files (sha, size, pages, data, created_at) VALUES (?,?,?,?,?)').run(sha, size, pages, data, now);
    const sort = Number(this.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM wo_drawings WHERE wo_no = ?').get(woNo).s);
    return Number(this.db.prepare('INSERT INTO wo_drawings (wo_no, name, sha, sort, added_at, added_by) VALUES (?,?,?,?,?,?)').run(woNo, name, sha, sort, now, by).lastInsertRowid);
  }

  drawingGet(id) {
    const r = this.db.prepare('SELECT * FROM wo_drawings WHERE id = ?').get(id);
    return r ? { id: Number(r.id), woNo: r.wo_no, name: r.name, sha: r.sha } : null;
  }

  deleteDrawing(id) {
    const d = this.drawingGet(id);
    if (!d) return false;
    this.db.prepare('DELETE FROM wo_drawings WHERE id = ?').run(id);
    this.#dropFileIfUnused(d.sha); // başka hiçbir iş emri / ürün kullanmıyorsa dosya içeriği de silinir
    return true;
  }

  /** Paylaşılan sayma/silme (`dropDrawingFileIfUnused`, bu dosyanın başında) — tek kaynak, bkz. oradaki yorum. */
  #dropFileIfUnused(sha) {
    dropDrawingFileIfUnused(this.db, sha);
  }

  /* ---------------------------------------------------------- urun dosyalari (cizim / etiket) */

  /** Yalnız AKTİF (arşivlenmemiş) dosyalar. @param {string} codeKey @param {'cizim'|'etiket'|null} [kind] */
  productFiles(codeKey, kind = null) {
    return this.db.prepare(
      `SELECT p.id, p.kind, p.name, p.sha, p.sort, p.source, p.rel_path, p.added_at, p.added_by, f.size, f.pages
         FROM product_files p JOIN drawing_files f ON f.sha = p.sha WHERE p.code_key = ? AND p.archived_at IS NULL ${kind ? 'AND p.kind = ?' : ''} ORDER BY p.kind, p.sort, p.id`,
    ).all(...(kind ? [codeKey, kind] : [codeKey])).map((r) => ({
      id: Number(r.id), kind: r.kind, name: r.name, sha: r.sha, sort: Number(r.sort), source: r.source, relPath: r.rel_path, size: Number(r.size), pages: Number(r.pages),
      addedAt: Number(r.added_at), addedBy: r.added_by,
    }));
  }

  /** Yalnız ARŞİVLENMİŞ (bir önceki revizyon) dosyalar, en yeni arşivlenen önce. @param {string} codeKey @param {'cizim'|'etiket'|null} [kind] */
  archivedProductFiles(codeKey, kind = null) {
    return this.db.prepare(
      `SELECT p.id, p.kind, p.name, p.sha, p.sort, p.source, p.rel_path, p.added_at, p.added_by, p.archived_at, f.size, f.pages
         FROM product_files p JOIN drawing_files f ON f.sha = p.sha WHERE p.code_key = ? AND p.archived_at IS NOT NULL ${kind ? 'AND p.kind = ?' : ''} ORDER BY p.archived_at DESC, p.id DESC`,
    ).all(...(kind ? [codeKey, kind] : [codeKey])).map((r) => ({
      id: Number(r.id), kind: r.kind, name: r.name, sha: r.sha, sort: Number(r.sort), source: r.source, relPath: r.rel_path, size: Number(r.size), pages: Number(r.pages),
      addedAt: Number(r.added_at), addedBy: r.added_by, archivedAt: Number(r.archived_at),
    }));
  }

  /** Dosyayı SİLMEZ, "önceki revizyon" olarak işaretler. @returns {boolean} bulundu mu */
  archiveProductFile(id, now = Date.now()) {
    return this.db.prepare('UPDATE product_files SET archived_at = ? WHERE id = ? AND archived_at IS NULL').run(now, id).changes > 0;
  }

  productFileGet(id) {
    const r = this.db.prepare('SELECT p.*, f.data FROM product_files p JOIN drawing_files f ON f.sha = p.sha WHERE p.id = ?').get(id);
    return r ? { id: Number(r.id), codeKey: r.code_key, kind: r.kind, name: r.name, sha: r.sha, data: Buffer.from(r.data) } : null;
  }

  addProductFile(codeKey, kind, { name, sha, size, pages, data, source, relPath = null }, { by = null, now = Date.now() } = {}) {
    this.db.prepare('INSERT OR IGNORE INTO drawing_files (sha, size, pages, data, created_at) VALUES (?,?,?,?,?)').run(sha, size, pages, data, now);
    const sort = Number(this.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM product_files WHERE code_key = ? AND kind = ?').get(codeKey, kind).s);
    return Number(this.db.prepare('INSERT INTO product_files (code_key, kind, name, sha, sort, source, rel_path, added_at, added_by) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(codeKey, kind, name, sha, sort, source, relPath, now, by).lastInsertRowid);
  }

  deleteProductFile(id) {
    const r = this.db.prepare('SELECT sha FROM product_files WHERE id = ?').get(id);
    if (!r) return false;
    this.db.prepare('DELETE FROM product_files WHERE id = ?').run(id);
    this.#dropFileIfUnused(r.sha);
    return true;
  }

  /** Urun kartlari icin dosya sayilari (yalniz AKTIF/arsivlenmemis dosyalar sayilir). @param {string[]} codeKeys @returns {Map<string, {cizim: number, etiket: number}>} */
  productFileCounts(codeKeys) {
    const out = new Map(codeKeys.map((k) => [k, { cizim: 0, etiket: 0 }]));
    if (codeKeys.length === 0) return out;
    const rows = this.db.prepare(`SELECT code_key, kind, COUNT(*) AS n FROM product_files WHERE code_key IN (${codeKeys.map(() => '?').join(',')}) AND archived_at IS NULL GROUP BY code_key, kind`).all(...codeKeys);
    for (const r of rows) out.get(r.code_key)[r.kind] = Number(r.n);
    return out;
  }

  /** Urunun teknik resmi var mi: urun seviyesinde (yalniz AKTIF) ya da herhangi bir is emrine yuklenmis (elle yuklenen eski resimler de sayilir). */
  hasAnyDrawing(codeKey) {
    return this.db.prepare(
      `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM product_files WHERE code_key = ? AND kind = 'cizim' AND archived_at IS NULL)
          OR EXISTS (SELECT 1 FROM wo_drawings d JOIN work_orders w ON w.no = d.wo_no WHERE w.code_key = ?)`,
    ).get(codeKey, codeKey) !== undefined;
  }

  /** Urunun resimsiz, henuz bitmemis (planlandi / uretimde) is emirleri. */
  openOrdersWithoutDrawings(codeKey) {
    return this.db.prepare(
      `SELECT no FROM work_orders WHERE code_key = ? AND status IN ('planlandi','uretimde') AND NOT EXISTS (SELECT 1 FROM wo_drawings d WHERE d.wo_no = work_orders.no) ORDER BY no`,
    ).all(codeKey).map((r) => r.no);
  }

  /** En son çizimi olan, aynı ürünün başka iş emri: yeni iş emrine çizimler bağlanır (dosya kopyalanmaz). @returns {{name: string, sha: string}[]} */
  drawingsOfLatestOrderOf(codeKey, excludeNo) {
    const r = this.db.prepare(
      `SELECT w.no FROM work_orders w WHERE w.code_key = ? AND w.no <> ? AND EXISTS (SELECT 1 FROM wo_drawings d WHERE d.wo_no = w.no)
        ORDER BY w.created_at DESC, w.no DESC LIMIT 1`,
    ).get(codeKey, excludeNo);
    if (!r) return [];
    return this.db.prepare('SELECT name, sha FROM wo_drawings WHERE wo_no = ? ORDER BY sort, id').all(r.no).map((x) => ({ name: x.name, sha: x.sha }));
  }

  linkDrawing(woNo, { name, sha }, { by = null, now = Date.now() } = {}) {
    const sort = Number(this.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM wo_drawings WHERE wo_no = ?').get(woNo).s);
    this.db.prepare('INSERT INTO wo_drawings (wo_no, name, sha, sort, added_at, added_by) VALUES (?,?,?,?,?,?)').run(woNo, name, sha, sort, now, by);
  }
}
