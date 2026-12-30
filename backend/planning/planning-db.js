/**
 * Planlama veritabani - AYRI dosya (data/planlama.db). Telemetri (telemetry.db) ve program kutuphanesinden (library.db) bilerek ayri:
 * uretim plani, urun kartlari ve siparis satirlari budanmaz, ayri yedeklenir. `node:sqlite`, bagimlilik yok.
 *
 *   products          urun karti (stok kodu = Mikro stok kodu / "ALEN KOD"). Anahtar: katlanmis kod (Nİ002.001 = NI002.001)
 *   product_programs  program adi -> urun eslemesi (tornadaki program adi, buyuk/kucuk ve Turkce harf duyarsiz)
 *   order_lines       siparis satirlari (kaynak: CSV simdilik, ileride Mikro); tekrar iceri alinabilir (line_key)
 *   import_batches    her iceri alma: kim, ne zaman, kac satir, uyarilar
 *
 * Birimler: agirliklar KG (parca basina), uzunluk MM, sure SN. Excel'deki "BRUT GR/NET GR" kolonlari aslinda KG'dir.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { foldTr, resolveCustomerCode } from './normalize.js';
import { activeIntervals, machineStints } from './progress.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS products (
  code_key      TEXT PRIMARY KEY,
  stock_code    TEXT NOT NULL,
  name          TEXT,
  customer_code TEXT,
  material      TEXT,
  alt_material  TEXT,
  length_mm     REAL,
  net_kg        REAL,
  gross_kg      REAL,
  planned_sec   REAL,
  note          TEXT,
  box_qty       INTEGER,
  has_extra_process TEXT NOT NULL DEFAULT 'hayir',
  measure_plan  TEXT,
  measure_plan_at INTEGER,
  source        TEXT    NOT NULL,
  edited        INTEGER NOT NULL DEFAULT 0,
  search_key    TEXT    NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_products_customer_code ON products (customer_code);

CREATE TABLE IF NOT EXISTS product_programs (
  program_key  TEXT PRIMARY KEY,
  program_name TEXT NOT NULL,
  code_key     TEXT NOT NULL REFERENCES products(code_key),
  source       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  created_by   TEXT
);
CREATE INDEX IF NOT EXISTS idx_product_programs_code ON product_programs (code_key);

CREATE TABLE IF NOT EXISTS import_batches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT    NOT NULL,
  filename    TEXT,
  at          INTEGER NOT NULL,
  imported_by TEXT,
  total_rows  INTEGER,
  added       INTEGER,
  updated     INTEGER,
  unchanged   INTEGER,
  skipped     INTEGER,
  warnings    TEXT
);

CREATE TABLE IF NOT EXISTS order_lines (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  line_key       TEXT    NOT NULL UNIQUE,
  source         TEXT    NOT NULL,
  doc_no         TEXT    NOT NULL DEFAULT '',
  doc_key        TEXT    NOT NULL DEFAULT '',
  customer       TEXT    NOT NULL DEFAULT '',
  customer_key   TEXT    NOT NULL DEFAULT '',
  cust_order_no  TEXT    NOT NULL DEFAULT '',
  cust_order_key TEXT    NOT NULL DEFAULT '',
  code_key       TEXT    NOT NULL DEFAULT '',
  stock_code     TEXT    NOT NULL DEFAULT '',
  item_name      TEXT,
  item_key       TEXT    NOT NULL DEFAULT '',
  order_date     INTEGER,
  qty            REAL,
  shipped        REAL,
  remaining      REAL,
  due_date       INTEGER,
  material       TEXT,
  last_batch     INTEGER NOT NULL,
  stale          INTEGER NOT NULL DEFAULT 0,
  -- Mikro'nun KENDI satir kimlikleri (yalniz MikroAPI kaynagindan gelir, Excel/CSV kaynaginda hep NULL):
  -- revizyon GUNCELLEMESI icin (yeni evrak ACMADAN, var olan satiri hedeflemek) gerekli. Bkz. mikro-order.js.
  evrak_seri     TEXT,
  evrak_sira     INTEGER,
  satir_no       INTEGER,
  mikro_guid     TEXT
);
CREATE INDEX IF NOT EXISTS idx_lines_cust_order ON order_lines (cust_order_key);
CREATE INDEX IF NOT EXISTS idx_lines_doc ON order_lines (doc_key);
CREATE INDEX IF NOT EXISTS idx_lines_code ON order_lines (code_key);

-- Is emirleri. Urun degerleri (hammadde, gramaj, sure ...) is emri acildigi andaki KOPYADIR: urun karti sonradan degisse eski is emri degismez.
CREATE TABLE IF NOT EXISTS work_orders (
  no              TEXT    PRIMARY KEY,
  year            INTEGER NOT NULL,
  seq             INTEGER NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'planlandi',
  machine_id      TEXT    NOT NULL,
  code_key        TEXT    NOT NULL,
  stock_code      TEXT    NOT NULL,
  line_id         INTEGER,
  doc_no          TEXT    NOT NULL DEFAULT '',
  cust_order_no   TEXT    NOT NULL DEFAULT '',
  customer        TEXT    NOT NULL DEFAULT '',
  target_qty      INTEGER NOT NULL,
  due_date        INTEGER,
  sample_qty      INTEGER,
  product_name    TEXT,
  customer_code   TEXT,
  material        TEXT,
  alt_material    TEXT,
  length_mm       REAL,
  net_kg          REAL,
  gross_kg        REAL,
  planned_sec     REAL,
  used_material   TEXT,
  material_gk_no  TEXT,
  gkk_report_no   TEXT,
  first_approval_no TEXT,
  measured_net_kg REAL,
  note            TEXT,
  search_key      TEXT    NOT NULL DEFAULT '',
  cancelled_at    INTEGER,
  cancel_reason   TEXT,
  started_at      INTEGER,
  started_by      TEXT,
  started_person  TEXT,
  start_total     INTEGER,
  finished_at     INTEGER,
  finished_by     TEXT,
  finished_person TEXT,
  finish_total    INTEGER,
  result_json     TEXT,
  fis_at          INTEGER,
  fis_by          TEXT,
  fis_doc_no      TEXT,
  fis_kg          REAL,
  fis_note        TEXT,
  fis_excluded_at INTEGER,
  fis_excluded_by TEXT,
  created_at      INTEGER NOT NULL,
  created_by      TEXT,
  updated_at      INTEGER NOT NULL,
  updated_by      TEXT,
  UNIQUE (year, seq)
);
CREATE INDEX IF NOT EXISTS idx_wo_machine ON work_orders (machine_id, status);
CREATE INDEX IF NOT EXISTS idx_wo_line ON work_orders (line_id);
CREATE INDEX IF NOT EXISTS idx_wo_code ON work_orders (code_key);

CREATE TABLE IF NOT EXISTS work_order_events (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_no  TEXT    NOT NULL,
  at     INTEGER NOT NULL,
  by     TEXT,
  kind   TEXT    NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_wo_events_no ON work_order_events (wo_no);

-- Durus nedeni kodlari (config/downtime-codes.json'dan esitlenir; kodlar silinmez, kaldirilanlar pasif olur: eski kayitlar bagli kalir)
CREATE TABLE IF NOT EXISTS downtime_codes (
  code     TEXT    PRIMARY KEY,
  name     TEXT    NOT NULL,
  grp      TEXT    NOT NULL,
  kind     TEXT    NOT NULL,
  frequent INTEGER NOT NULL DEFAULT 0,
  sort     INTEGER NOT NULL,
  active   INTEGER NOT NULL DEFAULT 1
);

-- Durus nedenleri: olculmus bir durusun ALT ARALIGINA baglanir (sure telemetriden, neden insandan). Silme yumusaktir (denetim izi).
CREATE TABLE IF NOT EXISTS downtime_reasons (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  machine_id TEXT    NOT NULL,
  from_ts    INTEGER NOT NULL,
  to_ts      INTEGER NOT NULL,
  code       TEXT    NOT NULL,
  note       TEXT,
  wo_no      TEXT,
  person     TEXT,
  entered_by TEXT,
  entered_at INTEGER NOT NULL,
  deleted_at INTEGER,
  deleted_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_downtime_reasons_machine ON downtime_reasons (machine_id, from_ts);

-- Kasalar (Urun Tanitim Karti, K asamasi): makineden cikan urun kasaya dolar, her kasaya sistemin bastigi bir kart konur. Dolarken adet BILINMEZ:
-- kasa acilirken / kapanirken tezgahin parca sayaci kaydedilir (sayilan adet = telemetri tahmini), kesin adet paketlemede girilir (packed_qty).
-- wash_* / dry_* / anneal_*: kartta isaretlenen islemler (karti basarken usta tikler): yikamaya gidecek / yikandi, kurutmaya gidecek / kurutuldu, tavlamaya gidecek / tavlandi (0/1).
-- reject: kartta "URUN RET" tiki (0/1). Ret edilen kasa PAKETLEMEYE GITMEZ (tekrar isleme ya da hurdaya ayrilir): durumu 'ret', paketleme listesine dusmez.
-- issue_reason / rework_qty / scrap_qty: kartta PROBLEM OLUNCA yazilan 3 istege bagli alan (2026-11-24, kullanici istegi);
-- cogu zaman sorun kart basildiktan SONRA fark edilir (vardiya degisince), bu yuzden ayrica guncellenebilir.
CREATE TABLE IF NOT EXISTS crates (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  seq           INTEGER NOT NULL UNIQUE,
  wo_no         TEXT    NOT NULL,
  machine_id    TEXT    NOT NULL,
  opened_at     INTEGER NOT NULL,
  opened_by     TEXT,
  opened_person TEXT,
  start_total   INTEGER,
  closed_at     INTEGER,
  closed_by     TEXT,
  closed_person TEXT,
  end_total     INTEGER,
  counted_qty   INTEGER,
  approx_qty    INTEGER,
  packed_qty    INTEGER,
  packed_at     INTEGER,
  packed_by     TEXT,
  packed_person TEXT,
  note          TEXT,
  voided_at     INTEGER,
  voided_by     TEXT,
  void_reason   TEXT,
  wash_to       INTEGER NOT NULL DEFAULT 0,
  wash_done     INTEGER NOT NULL DEFAULT 0,
  dry_to        INTEGER NOT NULL DEFAULT 0,
  dry_done      INTEGER NOT NULL DEFAULT 0,
  anneal_to     INTEGER NOT NULL DEFAULT 0,
  anneal_done   INTEGER NOT NULL DEFAULT 0,
  reject        INTEGER NOT NULL DEFAULT 0,
  issue_reason  TEXT,
  rework_qty    INTEGER,
  scrap_qty     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_crates_wo ON crates (wo_no);

-- Olcu kontrolu (EYS.FR.005): is emrinde saatlik olcumler. Sutun = 30 dk'ya yuvarlanmis zaman (slot); kind 'olcu' (row_no 1..10: deger) ya da
-- 'gorsel' / 'gecer' / 'gecmez' (row_no 0: ok 1/0). Ayni (is emri, slot, kind, satir) yeniden kaydedilirse GUNCELLENIR. Urun tanitim karti kendi
-- zaman araligindaki olcumleri gosterir (measured_at = girisin gercek zamani).
CREATE TABLE IF NOT EXISTS measurements (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_no          TEXT    NOT NULL,
  slot           INTEGER NOT NULL,
  kind           TEXT    NOT NULL,
  row_no         INTEGER NOT NULL DEFAULT 0,
  value          REAL,
  ok             INTEGER,
  measured_at    INTEGER NOT NULL,
  entered_by     TEXT,
  entered_person TEXT,
  UNIQUE (wo_no, slot, kind, row_no)
);
CREATE INDEX IF NOT EXISTS idx_measurements_wo ON measurements (wo_no, slot);

-- Is emri numarasi tabani: Excel'de en son verilen sira (iceri alinan is emirleri listesinden ya da elle). Yil basina.
CREATE TABLE IF NOT EXISTS seq_floor (
  year  INTEGER PRIMARY KEY,
  floor INTEGER NOT NULL
);

-- Ayarlar (anahtar/deger) ve bir kerelik gecis bayraklari.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Kaynak klasorundeki dosyalarin SON iceri alinan hali (degisiklik tespiti: boyut + zaman, sonra icerik ozeti). Anahtar: dosyanin tam yolu.
CREATE TABLE IF NOT EXISTS source_files (
  path        TEXT PRIMARY KEY,
  size        INTEGER NOT NULL,
  mtime_ms    INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  summary     TEXT
);

-- Depo hammadde stogu (F asamasi): PER DEPO (Mikro'nun kendisi depo bazinda tutuyor, bkz. CLAUDE.md "Hammadde depo
-- stogu - canli MikroAPI okuma" 2026-11-30 - fn_Stok_Depo_Dagilim ile dogrulandi). Iki kaynak PARALEL besler, her
-- biri yalniz KENDI KAPSADIGI depo_no'lar icin TAM DEGISTIRME yapar (bkz. replaceMaterialStock): Kaynak klasoru
-- (Excel "Fiili_Stok"/"Gecici_Stok") depo 1/2'yi, MikroAPI'nin canli sorgusu o anki HAREKETI OLAN depolari kapsar -
-- biri digerinin GORMEDIGI bir depoyu SILMEZ.
CREATE TABLE IF NOT EXISTS material_stock (
  stock_code   TEXT NOT NULL,
  depot_no     INTEGER NOT NULL,
  material_key TEXT NOT NULL,
  name         TEXT,
  on_hand_kg   REAL,
  imported_at  INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (stock_code, depot_no)
);
CREATE INDEX IF NOT EXISTS idx_material_stock_key ON material_stock (material_key);

-- Hammadde ayirma/rezervasyon (F asamasi): is emri uretime baslayinca hedef x brut kadar "ayrilir" (Mikro bunu henuz gormez);
-- is emri bitince GERCEK tuketime (mumkunse paketleme, yoksa teorik sayac) gecer; iptalde serbest kalir. 1 is emri = 1 satir.
CREATE TABLE IF NOT EXISTS material_reservations (
  wo_no           TEXT PRIMARY KEY REFERENCES work_orders(no),
  material_key    TEXT NOT NULL,
  material        TEXT,
  reserved_kg     REAL NOT NULL,
  status          TEXT NOT NULL DEFAULT 'ayrildi',
  consumed_kg     REAL,
  consumed_qty    REAL,
  consumed_source TEXT,
  reserved_at     INTEGER NOT NULL,
  reserved_by     TEXT,
  resolved_at     INTEGER,
  resolved_by     TEXT
);
CREATE INDEX IF NOT EXISTS idx_material_reservations_key ON material_reservations (material_key, status);
`;

/** LIKE ozel karakterlerini kacirir (kullanici metni desen olmasin). */
import { CRATE_STEP_COLUMNS } from './card-steps.js';

const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const productOut = (r) => (r == null ? null : {
  codeKey: r.code_key,
  stockCode: r.stock_code,
  name: r.name,
  customerCode: r.customer_code,
  material: r.material,
  altMaterial: r.alt_material,
  lengthMm: r.length_mm,
  netKg: r.net_kg,
  grossKg: r.gross_kg,
  plannedSec: r.planned_sec,
  note: r.note,
  boxQty: r.box_qty == null ? null : Number(r.box_qty),
  hasExtraProcess: r.has_extra_process === 'evet',
  measurePlan: r.measure_plan ? JSON.parse(r.measure_plan) : [],
  measurePlanAt: r.measure_plan_at == null ? null : Number(r.measure_plan_at),
  source: r.source,
  edited: r.edited === 1,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  updatedBy: r.updated_by,
  ...(r.program_count !== undefined ? { programCount: Number(r.program_count) } : {}),
});

export class PlanningDb {
  /** @param {string} file ':memory:' testler icin */
  constructor(file) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec(SCHEMA);
    this.#migrate();
  }

  /** Eski veritabanlari (C asamasindan once olusanlar): is emri yasam dongusu sutunlari eklenir. */
  #migrate() {
    const have = new Set(this.db.prepare('PRAGMA table_info(work_orders)').all().map((c) => c.name));
    const add = [
      ['started_at', 'INTEGER'], ['started_by', 'TEXT'], ['started_person', 'TEXT'], ['start_total', 'INTEGER'],
      ['finished_at', 'INTEGER'], ['finished_by', 'TEXT'], ['finished_person', 'TEXT'], ['finish_total', 'INTEGER'], ['result_json', 'TEXT'],
      // D asamasi: Mikro sarfiyat fisi takibi (elle girildi isareti)
      ['fis_at', 'INTEGER'], ['fis_by', 'TEXT'], ['fis_doc_no', 'TEXT'], ['fis_kg', 'REAL'], ['fis_note', 'TEXT'],
      // Sarfiyat/fis ekranindan "gizle" (2026-11-30, kullanici istegi): is emri SISTEMDE KALIR, yalniz bu raporda
      // ve "Fisi bekleyenlerin hepsini sec" toplu isleminde gorunmez - yalniz fisi "bekliyor" olanlar gizlenebilir.
      ['fis_excluded_at', 'INTEGER'], ['fis_excluded_by', 'TEXT'],
      // olcu kontrolu: is emrinin olcu plani (JSON: [{label, nominal, lower, upper}])
      ['measure_plan', 'TEXT'], ['measure_plan_at', 'INTEGER'],
      // duraklat/devam ettir (2026-12-07): duraklama araliklari (JSON: [{from, to, by, reason, resumedBy}], son
      // girdinin to:null olmasi su an duraklatilmis demek) - tezgah/baslangic DEGISMEZ, yalniz bu aralik urun
      // sayimindan (excludePauses) ve verimlilik hesabindan (orderSegments) cikarilir.
      ['pauses_json', 'TEXT'],
      // ilk onay numarasi alinirken, olculen net gramaj (measured_net_kg) ile AYNI gerekce ve desen: ilk parcanin
      // GERCEK (olculen) uretim suresi (sn) - "ÜRETİM SÜRESİ (sn) (ÜRETİM)" is emri formunda eskiden hep bos
      // kalan (el ile yazilan) alandi, 2026-12-11'de kullanici istegiyle sisteme tasindi.
      ['measured_cycle_sec', 'REAL'],
      // numune is emri (2026-12-24): dolu ise bu is emri bir numune formundan baslatildi (sample_requests.id/code).
      // Numune is emri Mikro'ya hammadde/urun yazmaz, verimlilik/hurda raporuna ve cizelgeleme kuyruguna girmez.
      ['sample_id', 'INTEGER'], ['sample_code', 'TEXT'],
    ];
    for (const [name, type] of add) if (!have.has(name)) this.db.exec(`ALTER TABLE work_orders ADD COLUMN ${name} ${type}`);

    // urun karti: kalici olcu plani (her urunun olculeri farklidir; 3 olcu ya da 5 olcu olabilir)
    const haveP = new Set(this.db.prepare('PRAGMA table_info(products)').all().map((c) => c.name));
    for (const [name, type] of [['measure_plan', 'TEXT'], ['measure_plan_at', 'INTEGER'], ['box_qty', 'INTEGER']]) if (!haveP.has(name)) this.db.exec(`ALTER TABLE products ADD COLUMN ${name} ${type}`);
    // ek islem (yikama/kurutma/tavlama gibi tezgah disi bir sonraki adimi) isaretli urun: verimlilik hesabinda
    // "planlanan sure/2" duzeltmesi icin (2026-12-03, kullanici istegi) - eski veritabanlarinda bos = 'hayir'.
    if (!haveP.has('has_extra_process')) this.db.exec("ALTER TABLE products ADD COLUMN has_extra_process TEXT NOT NULL DEFAULT 'hayir'");

    this.#backfillCustomerCodes();

    // kasa/kart: yikama, kurutma, tavlama isaretleri (eski veritabanlari bos = hicbiri isaretli degil)
    const haveC = new Set(this.db.prepare('PRAGMA table_info(crates)').all().map((c) => c.name));
    for (const name of [...CRATE_STEP_COLUMNS, 'reject']) if (!haveC.has(name)) this.db.exec(`ALTER TABLE crates ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
    // kasa/kart: problem oldugunda yazilan hata sebebi / yeniden islem / hurda adedi (eski veritabanlari bos = sorun yok)
    if (!haveC.has('issue_reason')) this.db.exec('ALTER TABLE crates ADD COLUMN issue_reason TEXT');
    if (!haveC.has('rework_qty')) this.db.exec('ALTER TABLE crates ADD COLUMN rework_qty INTEGER');
    if (!haveC.has('scrap_qty')) this.db.exec('ALTER TABLE crates ADD COLUMN scrap_qty INTEGER');

    // siparis satiri: Mikro'nun kendi satir kimlikleri (revizyon guncellemesi icin, bkz. order_lines yorumu)
    const haveOl = new Set(this.db.prepare('PRAGMA table_info(order_lines)').all().map((c) => c.name));
    for (const [name, type] of [['evrak_seri', 'TEXT'], ['evrak_sira', 'INTEGER'], ['satir_no', 'INTEGER'], ['mikro_guid', 'TEXT']]) {
      if (!haveOl.has(name)) this.db.exec(`ALTER TABLE order_lines ADD COLUMN ${name} ${type}`);
    }

    this.#migrateMaterialStockDepot();
  }

  /**
   * Eski `material_stock` semasi (stock_code TEK BASINA PK, tek satir: on_hand_kg="Fiili Stok" + pending_kg="Gecici
   * Stok") artik PER DEPO (stock_code, depot_no PK) - bkz. yukaridaki tablo yorumu. SQLite PK degistiremez, bu
   * yuzden `library-db.js#migrateLibraryColumn`'daki ayni desenle (yeni tablo -> kopyala -> sil -> yeniden adlandir)
   * yeniden kurulur: her eski satir depo 1'e (eski on_hand_kg) ve - DOLUYSA - depo 2'ye (eski pending_kg, "Gecici
   * Stok" zaten o depoya ozeldi) BOLUNUR; net_kg/tare_kg (hicbir yerde kullanilmiyordu) atilir.
   */
  #migrateMaterialStockDepot() {
    const cols = this.db.prepare("PRAGMA table_info(material_stock)").all().map((c) => c.name);
    if (cols.length === 0 || cols.includes('depot_no')) return; // tablo yok (SCHEMA zaten dogru kurar) ya da zaten yeni sema
    const old = this.db.prepare('SELECT * FROM material_stock').all();
    this.db.exec('BEGIN');
    try {
      this.db.exec(`CREATE TABLE material_stock_new (
        stock_code TEXT NOT NULL, depot_no INTEGER NOT NULL, material_key TEXT NOT NULL, name TEXT,
        on_hand_kg REAL, imported_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (stock_code, depot_no))`);
      const ins = this.db.prepare('INSERT INTO material_stock_new (stock_code, depot_no, material_key, name, on_hand_kg, imported_at, updated_at) VALUES (?,?,?,?,?,?,?)');
      for (const r of old) {
        ins.run(r.stock_code, 1, r.material_key, r.name, r.on_hand_kg, r.imported_at, r.updated_at);
        if (r.pending_kg != null) ins.run(r.stock_code, 2, r.material_key, r.name, r.pending_kg, r.imported_at, r.updated_at);
      }
      this.db.exec('DROP TABLE material_stock');
      this.db.exec('ALTER TABLE material_stock_new RENAME TO material_stock');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_material_stock_key ON material_stock (material_key)');
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * BIR KERELIK (ayar bayragi): musteri urun kodu = ilk sozcuk. Iki parcali kodlar ("140100188 1234-567") ilk sozcuge indirilir, bos kodlar urun adinin
   * basindaki koddan doldurulur ("140100188 DAİKİN ..."). Elle duzenlenmis kartlara DOKUNULMAZ. Is emirlerinin kopya degerleri de ayni kurala gore duzeltilir
   * (is emri formunda MUSTERI URUN KODU bos geliyordu).
   */
  #backfillCustomerCodes() {
    const flag = 'gecis.musteri-urun-kodu-v1';
    if (this.getSetting(flag) !== null) return;
    this.db.exec('BEGIN');
    try {
      for (const r of this.db.prepare('SELECT code_key, stock_code, name, customer_code FROM products WHERE edited = 0').all()) {
        const next = resolveCustomerCode(r.customer_code, r.name);
        if ((next ?? null) === (r.customer_code ?? null)) continue;
        const searchKey = foldTr(`${r.stock_code} ${r.name ?? ''} ${next ?? ''}`);
        this.db.prepare('UPDATE products SET customer_code = ?, search_key = ? WHERE code_key = ?').run(next, searchKey, r.code_key);
      }
      for (const r of this.db.prepare('SELECT no, product_name, customer_code FROM work_orders').all()) {
        const next = resolveCustomerCode(r.customer_code, r.product_name);
        if ((next ?? null) !== (r.customer_code ?? null)) this.db.prepare('UPDATE work_orders SET customer_code = ? WHERE no = ?').run(next, r.no);
      }
      this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(flag, String(Date.now()));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /* ------------------------------------------------------------- ayarlar */

  /** @returns {string|null} */
  getSetting(key) {
    return this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  }

  setSetting(key, value) {
    if (value === null || value === undefined) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  }

  /* ------------------------------------------------------ kaynak dosyalari */

  getSourceFile(path) {
    const r = this.db.prepare('SELECT * FROM source_files WHERE path = ?').get(path);
    return r ? { path: r.path, size: Number(r.size), mtimeMs: Number(r.mtime_ms), sha256: r.sha256, importedAt: Number(r.imported_at), summary: r.summary ? JSON.parse(r.summary) : null } : null;
  }

  saveSourceFile(path, { size, mtimeMs, sha256, importedAt, summary = null }) {
    this.db.prepare(
      `INSERT INTO source_files (path, size, mtime_ms, sha256, imported_at, summary) VALUES (?,?,?,?,?,?)
       ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, sha256 = excluded.sha256, imported_at = excluded.imported_at, summary = excluded.summary`,
    ).run(path, size, mtimeMs, sha256, importedAt, summary === null ? null : JSON.stringify(summary));
  }

  /** Standart koli ici adedi YOKSA yazar (paketleme ilk koliyi yapinca ogrenir); kart "elle duzenlendi" sayilmaz. @returns {boolean} yazildi mi */
  setBoxQtyIfEmpty(codeKey, qty, now = Date.now()) {
    return Number(this.db.prepare('UPDATE products SET box_qty = ?, updated_at = ? WHERE code_key = ? AND box_qty IS NULL').run(qty, now, codeKey).changes) > 0;
  }

  /** Urun tanitim karti "Ek islem var mi?" ile EVET isaretlenince KALICI yazilir (box_qty ogrenmesiyle AYNI desen:
   * `edited`/`search_key`'e DOKUNMAZ, ustanin bir kartta "Var" demesi urun kartini "elle duzenlendi" saymaz).
   * Yalniz POZITIF sinyal yazar - sonradan "Hayir" basarsa bu kayit SILINMEZ. @returns {boolean} yazildi mi (zaten 'evet' idiyse false) */
  markExtraProcess(codeKey, now = Date.now()) {
    return Number(this.db.prepare("UPDATE products SET has_extra_process = 'evet', updated_at = ? WHERE code_key = ? AND has_extra_process != 'evet'").run(now, codeKey).changes) > 0;
  }

  /** Ek islem isaretli urunlerin STOK KODLARI (verimlilik duzeltmesi icin, `efficiency.js#applyExtraProcessCorrection`). */
  listExtraProcessStockCodes() {
    return this.db.prepare("SELECT stock_code FROM products WHERE has_extra_process = 'evet'").all().map((r) => r.stock_code);
  }

  /** Urun kartinin olcu plani (JSON metni) ve zamani; yeni is emrine kopyalanir (is emrinin plani daha yeniyse o). */
  setProductMeasurePlan(codeKey, planJson, now = Date.now()) {
    this.db.prepare('UPDATE products SET measure_plan = ?, measure_plan_at = ? WHERE code_key = ?').run(planJson, now, codeKey);
  }

  /**
   * Olcu kontrolu olan is emirleri (en son olcum ustte): olcum girilmis sutun sayisi ve son olcum zamani.
   * @returns {{total: number, items: {no: string, columns: number, lastAt: number}[]}}
   */
  measureReportRows({ q = '', limit = 50, offset = 0 } = {}) {
    const key = foldTr(q);
    const where = key === '' ? '' : "WHERE w.search_key LIKE ? ESCAPE '\\'";
    const args = key === '' ? [] : [`%${likeEscape(key)}%`];
    const from = `FROM (SELECT wo_no, COUNT(DISTINCT slot) AS cols, MAX(measured_at) AS last_at FROM measurements GROUP BY wo_no) m JOIN work_orders w ON w.no = m.wo_no ${where}`;
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args).n);
    const items = this.db.prepare(`SELECT w.no, m.cols, m.last_at ${from} ORDER BY m.last_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset)
      .map((r) => ({ no: r.no, columns: Number(r.cols), lastAt: Number(r.last_at) }));
    return { total, items };
  }

  /* ------------------------------------------------------------ olcu kontrolu */

  /**
   * Ayni urunun EN SON DUZENLENEN olcu plani (JSON metni + duzenlenme zamani): yeni is emrine kopyalanir, plan bir kez tanimlanir.
   * Kopya kaynagin zamanini tasir (kopyalamak planin "son duzenlenme" sirasini degistirmez).
   */
  latestMeasurePlan(codeKey) {
    const r = this.db.prepare(
      `SELECT measure_plan, measure_plan_at FROM work_orders WHERE code_key = ? AND measure_plan IS NOT NULL AND measure_plan <> '[]' AND measure_plan <> ''
        ORDER BY measure_plan_at DESC, created_at DESC, no DESC LIMIT 1`,
    ).get(codeKey);
    return r ? { plan: r.measure_plan, at: r.measure_plan_at == null ? 0 : Number(r.measure_plan_at) } : null;
  }

  upsertMeasurement({ woNo, slot, kind, rowNo = 0, value = null, ok = null, measuredAt, by = null, person = null }) {
    this.db.prepare(
      `INSERT INTO measurements (wo_no, slot, kind, row_no, value, ok, measured_at, entered_by, entered_person) VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT (wo_no, slot, kind, row_no) DO UPDATE SET value = excluded.value, ok = excluded.ok, measured_at = excluded.measured_at,
         entered_by = excluded.entered_by, entered_person = excluded.entered_person`,
    ).run(woNo, slot, kind, rowNo, value, ok, measuredAt, by, person);
  }

  deleteMeasurement(woNo, slot, kind, rowNo = 0) {
    this.db.prepare('DELETE FROM measurements WHERE wo_no = ? AND slot = ? AND kind = ? AND row_no = ?').run(woNo, slot, kind, rowNo);
  }

  /** Bir is emrinin tum olcum kayitlari (slot, sonra kind/satir sirasiyla). */
  measurementsOfWo(woNo) {
    return this.db.prepare('SELECT * FROM measurements WHERE wo_no = ? ORDER BY slot, kind, row_no').all(woNo).map((r) => ({
      slot: Number(r.slot), kind: r.kind, rowNo: Number(r.row_no), value: r.value == null ? null : Number(r.value), ok: r.ok == null ? null : r.ok === 1,
      measuredAt: Number(r.measured_at), by: r.entered_by, person: r.entered_person,
    }));
  }

  /** Plan satir sayisi azaltilirken: bu satirdan sonrasinda olcum kaydi var mi? */
  maxMeasuredRow(woNo) {
    return Number(this.db.prepare("SELECT COALESCE(MAX(row_no), 0) AS m FROM measurements WHERE wo_no = ? AND kind = 'olcu'").get(woNo).m);
  }

  lastMeasurementAt(woNo) {
    const r = this.db.prepare('SELECT MAX(measured_at) AS t FROM measurements WHERE wo_no = ?').get(woNo);
    return r?.t == null ? null : Number(r.t);
  }

  /** Tek islemde calistirir; hata olursa geri alinir. */
  tx(fn) {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /* ------------------------------------------------------------- urunler */

  getProduct(codeKey) {
    return productOut(this.db.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM product_programs x WHERE x.code_key = p.code_key) AS program_count
         FROM products p WHERE p.code_key = ?`,
    ).get(codeKey));
  }

  /** Musteri urun kodundan (birden cok urun olabilir). */
  productsByCustomerCode(customerCode) {
    if (!customerCode) return [];
    return this.db.prepare('SELECT * FROM products WHERE customer_code = ? ORDER BY stock_code').all(customerCode).map(productOut);
  }

  /**
   * Adi verilen kodla BASLAYAN urunler ("600000000001 TEST NİPEL ..."): musteri kodu bos kalmis urunler icin program onerisi.
   * Ad ilk sozcugu musteri koduyla her zaman ayni degil (gercek veride ~%65), bu yuzden yalniz ONERI olarak kullanilir.
   */
  productsByNamePrefix(prefix) {
    const p = String(prefix ?? '').trim();
    if (p === '') return [];
    return this.db.prepare("SELECT * FROM products WHERE name LIKE ? ESCAPE '\\' ORDER BY stock_code").all(`${likeEscape(p)} %`).map(productOut);
  }

  listProducts({ q = '', limit = 100, offset = 0 } = {}) {
    const key = foldTr(q);
    const where = key === '' ? '' : "WHERE p.search_key LIKE ? ESCAPE '\\'";
    const args = key === '' ? [] : [`%${likeEscape(key)}%`];
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM products p ${where}`).get(...args).n);
    const items = this.db.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM product_programs x WHERE x.code_key = p.code_key) AS program_count
         FROM products p ${where} ORDER BY p.stock_code COLLATE NOCASE LIMIT ? OFFSET ?`,
    ).all(...args, limit, offset).map(productOut);
    return { total, items };
  }

  /**
   * Urun ekler ya da gunceller (tum alanlar verilen `fields`'tan; verilmeyen alan DOKUNULMAZ).
   * @param {string} codeKey
   * @param {{stockCode?: string, name?: string|null, customerCode?: string|null, material?: string|null, altMaterial?: string|null,
   *          lengthMm?: number|null, netKg?: number|null, grossKg?: number|null, plannedSec?: number|null, note?: string|null, boxQty?: number|null}} fields
   * @param {{source: string, by?: string|null, edited?: boolean, now?: number}} meta
   */
  saveProduct(codeKey, fields, { source, by = null, edited, now = Date.now() }) {
    const cur = this.db.prepare('SELECT * FROM products WHERE code_key = ?').get(codeKey);
    const pick = (field, column) => (field in fields ? fields[field] : cur?.[column] ?? null);
    const next = {
      stock_code: fields.stockCode ?? cur?.stock_code ?? codeKey,
      name: pick('name', 'name'),
      customer_code: pick('customerCode', 'customer_code'),
      material: pick('material', 'material'),
      alt_material: pick('altMaterial', 'alt_material'),
      length_mm: pick('lengthMm', 'length_mm'),
      net_kg: pick('netKg', 'net_kg'),
      gross_kg: pick('grossKg', 'gross_kg'),
      planned_sec: pick('plannedSec', 'planned_sec'),
      note: pick('note', 'note'),
      box_qty: pick('boxQty', 'box_qty'),
      has_extra_process: 'hasExtraProcess' in fields ? (fields.hasExtraProcess ? 'evet' : 'hayir') : (cur?.has_extra_process ?? 'hayir'),
    };
    const searchKey = foldTr(`${next.stock_code} ${next.name ?? ''} ${next.customer_code ?? ''}`);
    const isEdited = edited ?? cur?.edited === 1;
    if (cur) {
      this.db.prepare(
        `UPDATE products SET stock_code=?, name=?, customer_code=?, material=?, alt_material=?, length_mm=?, net_kg=?, gross_kg=?,
                planned_sec=?, note=?, box_qty=?, has_extra_process=?, source=?, edited=?, search_key=?, updated_at=?, updated_by=? WHERE code_key=?`,
      ).run(next.stock_code, next.name, next.customer_code, next.material, next.alt_material, next.length_mm, next.net_kg, next.gross_kg,
        next.planned_sec, next.note, next.box_qty, next.has_extra_process, source, isEdited ? 1 : 0, searchKey, now, by, codeKey);
    } else {
      this.db.prepare(
        `INSERT INTO products (code_key, stock_code, name, customer_code, material, alt_material, length_mm, net_kg, gross_kg,
                planned_sec, note, box_qty, has_extra_process, source, edited, search_key, created_at, updated_at, updated_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(codeKey, next.stock_code, next.name, next.customer_code, next.material, next.alt_material, next.length_mm, next.net_kg,
        next.gross_kg, next.planned_sec, next.note, next.box_qty, next.has_extra_process, source, isEdited ? 1 : 0, searchKey, now, now, by);
    }
    return this.getProduct(codeKey);
  }

  /* ------------------------------------------------------ program eslemesi */

  getProgramMap() {
    const rows = this.db.prepare(
      `SELECT m.program_key, m.program_name, m.code_key, m.source, m.created_at, m.created_by, p.stock_code, p.name
         FROM product_programs m JOIN products p ON p.code_key = m.code_key`,
    ).all();
    return new Map(rows.map((r) => [r.program_key, {
      programKey: r.program_key, programName: r.program_name, codeKey: r.code_key, stockCode: r.stock_code,
      productName: r.name, source: r.source, createdAt: Number(r.created_at), createdBy: r.created_by,
    }]));
  }

  setProgramMap(programKey, programName, codeKey, { source, by = null, now = Date.now() }) {
    this.db.prepare(
      `INSERT INTO product_programs (program_key, program_name, code_key, source, created_at, created_by) VALUES (?,?,?,?,?,?)
       ON CONFLICT(program_key) DO UPDATE SET program_name=excluded.program_name, code_key=excluded.code_key,
         source=excluded.source, created_at=excluded.created_at, created_by=excluded.created_by`,
    ).run(programKey, programName, codeKey, source, now, by);
  }

  deleteProgramMap(programKey) {
    return Number(this.db.prepare('DELETE FROM product_programs WHERE program_key = ?').run(programKey).changes) > 0;
  }

  programsOfProduct(codeKey) {
    return this.db.prepare('SELECT program_name AS name, source FROM product_programs WHERE code_key = ? ORDER BY program_name')
      .all(codeKey).map((r) => ({ name: r.name, source: r.source }));
  }

  /* ------------------------------------------------------- durus nedenleri */

  /** @param {{code: string, name: string, group: string, kind: string, frequent?: boolean}[]} list listedeki sira = gosterim sirasi */
  syncDowntimeCodes(list) {
    this.tx(() => {
      this.db.prepare('UPDATE downtime_codes SET active = 0').run();
      const up = this.db.prepare(
        `INSERT INTO downtime_codes (code, name, grp, kind, frequent, sort, active) VALUES (?,?,?,?,?,?,1)
         ON CONFLICT(code) DO UPDATE SET name=excluded.name, grp=excluded.grp, kind=excluded.kind, frequent=excluded.frequent, sort=excluded.sort, active=1`,
      );
      list.forEach((c, i) => up.run(c.code, c.name, c.group, c.kind, c.frequent ? 1 : 0, i));
    });
  }

  listDowntimeCodes({ activeOnly = true } = {}) {
    return this.db.prepare(`SELECT * FROM downtime_codes ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY sort`).all()
      .map((r) => ({ code: r.code, name: r.name, group: r.grp, kind: r.kind, frequent: r.frequent === 1, active: r.active === 1 }));
  }

  insertDowntimeReason({ machineId, from, to, code, note = null, woNo = null, person = null, by = null, now }) {
    return Number(this.db.prepare(
      'INSERT INTO downtime_reasons (machine_id, from_ts, to_ts, code, note, wo_no, person, entered_by, entered_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(machineId, from, to, code, note, woNo, person, by, now).lastInsertRowid);
  }

  #reasonOut(r) {
    if (r == null) return null;
    return {
      id: Number(r.id), machineId: r.machine_id, from: Number(r.from_ts), to: Number(r.to_ts), code: r.code, name: r.name ?? null, note: r.note,
      woNo: r.wo_no, person: r.person, enteredBy: r.entered_by, enteredAt: Number(r.entered_at),
      deletedAt: r.deleted_at == null ? null : Number(r.deleted_at), deletedBy: r.deleted_by,
    };
  }

  getDowntimeReason(id) {
    return this.#reasonOut(this.db.prepare(
      'SELECT r.*, c.name FROM downtime_reasons r LEFT JOIN downtime_codes c ON c.code = r.code WHERE r.id = ?',
    ).get(id));
  }

  /** [fromMs, toMs] ile kesisen, silinmemis nedenler (zaman sirali). */
  downtimeReasonsFor(machineId, fromMs, toMs) {
    return this.db.prepare(
      `SELECT r.*, c.name FROM downtime_reasons r LEFT JOIN downtime_codes c ON c.code = r.code
        WHERE r.machine_id = ? AND r.deleted_at IS NULL AND r.to_ts > ? AND r.from_ts < ? ORDER BY r.from_ts`,
    ).all(machineId, fromMs, toMs).map((r) => this.#reasonOut(r));
  }

  deleteDowntimeReason(id, { by = null, now }) {
    return Number(this.db.prepare('UPDATE downtime_reasons SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL').run(now, by, id).changes) > 0;
  }

  /* ------------------------------------------------------------- kasalar (K) */

  /** Kart numarasi sirasi: en buyuk verilen sira ile (varsa) elle verilen taban (seq_floor, yil=0) arasindan sonrakisi. */
  nextCrateSeq() {
    const floor = Number(this.db.prepare('SELECT floor FROM seq_floor WHERE year = 0').get()?.floor ?? 0);
    const max = Number(this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM crates').get().m);
    return { floor, max, next: Math.max(floor, max) + 1 };
  }

  insertCrate({ seq, woNo, machineId, openedAt, openedBy = null, openedPerson = null, startTotal = null, note = null }) {
    return Number(this.db.prepare(
      'INSERT INTO crates (seq, wo_no, machine_id, opened_at, opened_by, opened_person, start_total, note) VALUES (?,?,?,?,?,?,?,?)',
    ).run(seq, woNo, machineId, openedAt, openedBy, openedPerson, startTotal, note).lastInsertRowid);
  }

  #crateOut(r) {
    if (r == null) return null;
    const n = (v) => (v == null ? null : Number(v));
    const state = r.voided_at != null ? 'iptal' : r.closed_at == null ? 'acik' : r.reject ? 'ret' : r.packed_qty == null ? 'kapali' : 'paketlendi';
    return {
      id: Number(r.id), seq: Number(r.seq), cardNo: `K${String(r.seq).padStart(6, '0')}`, state, woNo: r.wo_no, machineId: r.machine_id,
      openedAt: Number(r.opened_at), openedBy: r.opened_by, openedPerson: r.opened_person, startTotal: n(r.start_total),
      closedAt: n(r.closed_at), closedBy: r.closed_by, closedPerson: r.closed_person, endTotal: n(r.end_total), countedQty: n(r.counted_qty), approxQty: n(r.approx_qty),
      packedQty: n(r.packed_qty), packedAt: n(r.packed_at), packedBy: r.packed_by, packedPerson: r.packed_person, note: r.note,
      voidedAt: n(r.voided_at), voidedBy: r.voided_by, voidReason: r.void_reason,
      reject: !!r.reject,
      issueReason: r.issue_reason ?? null, reworkQty: n(r.rework_qty), scrapQty: n(r.scrap_qty),
      steps: { washTo: !!r.wash_to, washDone: !!r.wash_done, dryTo: !!r.dry_to, dryDone: !!r.dry_done, annealTo: !!r.anneal_to, annealDone: !!r.anneal_done },
      // kartta gorunen is emri bilgileri (is emrinin kopya degerleri)
      stockCode: r.stock_code ?? null, productName: r.product_name ?? null, customerCode: resolveCustomerCode(r.customer_code, r.product_name), gkkReportNo: r.gkk_report_no ?? null,
      firstApprovalNo: r.first_approval_no ?? null,
      targetQty: r.target_qty == null ? null : Number(r.target_qty),
    };
  }

  #crateSelect = `SELECT c.*, w.stock_code, w.product_name, w.customer_code, w.gkk_report_no, w.first_approval_no, w.target_qty
                    FROM crates c LEFT JOIN work_orders w ON w.no = c.wo_no`;

  getCrate(id) {
    return this.#crateOut(this.db.prepare(`${this.#crateSelect} WHERE c.id = ?`).get(id));
  }

  /** Is emrinin ACIK (kapanmamis, iptal edilmemis) kasasi. */
  openCrateOfWo(woNo) {
    return this.#crateOut(this.db.prepare(`${this.#crateSelect} WHERE c.wo_no = ? AND c.closed_at IS NULL AND c.voided_at IS NULL`).get(woNo));
  }

  /** Iptal edilmemis kasalar (kart numarasi sirasiyla). */
  cratesOfWo(woNo) {
    return this.db.prepare(`${this.#crateSelect} WHERE c.wo_no = ? AND c.voided_at IS NULL ORDER BY c.seq`).all(woNo).map((r) => this.#crateOut(r));
  }

  /**
   * Bu urunun (codeKey) GECMISTEKI iptal edilmemis kartlarindan HERHANGI biri yikama/kurutma/tavlama'ya "gidecek"
   * isaretlenmis mi (2026-11-06, kullanici isteği: "SR001.001 yikaniyorsa hep yikaniyor, o kutu hep tikli gelsin").
   * Kart basma penceresinde ONERI olarak kullanilir (kullanici kapatabilir) - gecmis veri yoksa hepsi false doner.
   */
  cardStepDefaultsFor(codeKey) {
    const r = this.db.prepare(
      `SELECT MAX(c.wash_to) AS washTo, MAX(c.dry_to) AS dryTo, MAX(c.anneal_to) AS annealTo
       FROM crates c JOIN work_orders w ON c.wo_no = w.no
       WHERE w.code_key = ? AND c.voided_at IS NULL`,
    ).get(codeKey);
    return { washTo: !!r?.washTo, dryTo: !!r?.dryTo, annealTo: !!r?.annealTo };
  }

  /**
   * @param {{q?: string, woNo?: string, machineId?: string, state?: string, limit?: number, offset?: number}} [f]
   *   state: 'acik' | 'kapali' (kapanmis, paketleme bekleyen; RET olanlar HARIC) | 'paketlendi' | 'ret' (kartta ret tikli, paketlemeye gitmez) | 'iptal' | 'aktif' (iptal haric, varsayilan) | 'tumu'
   *   q: kart no ile ara (ör. "K000012", "000012", "12" - rakam dışındaki her şey yok sayılır). Verilirse DURUM
   *   SÜZGECİ YOK SAYILIR (kart hangi durumda olursa olsun - ret/iptal dahil - bulunur): operatör elindeki
   *   fiziksel karttaki numarayla, o an hangi süzgeçte olduğuna bakmadan arayabilsin diye (2026-12-07, kullanıcı
   *   bulgusu: ÜRÜN RET tikli basılan bir kart "Paketleme bekleyenler" varsayılan listesinde görünmediği için
   *   usta "kart kayboldu" sanıyordu - kart aslında "Ret edilenler"de duruyordu).
   */
  listCrates({ q = '', woNo = '', machineId = '', state = 'aktif', limit = 100, offset = 0 } = {}) {
    const conds = [];
    const args = [];
    const digits = String(q ?? '').replace(/\D/g, '');
    const seqSearch = digits !== '' ? Number(digits) : null;
    if (woNo !== '') { conds.push('c.wo_no = ?'); args.push(woNo); }
    if (machineId !== '') { conds.push('c.machine_id = ?'); args.push(machineId); }
    if (seqSearch != null) { conds.push('c.seq = ?'); args.push(seqSearch); }
    else if (state === 'acik') conds.push('c.closed_at IS NULL AND c.voided_at IS NULL');
    else if (state === 'kapali') conds.push('c.closed_at IS NOT NULL AND c.packed_qty IS NULL AND c.voided_at IS NULL AND c.reject = 0');
    else if (state === 'ret') conds.push('c.reject = 1 AND c.voided_at IS NULL');
    else if (state === 'paketlendi') conds.push('c.packed_qty IS NOT NULL AND c.voided_at IS NULL');
    else if (state === 'iptal') conds.push('c.voided_at IS NOT NULL');
    else if (state === 'aktif') conds.push('c.voided_at IS NULL');
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM crates c ${where}`).get(...args).n);
    const items = this.db.prepare(`${this.#crateSelect} ${where} ORDER BY c.seq DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map((r) => this.#crateOut(r));
    return { total, items };
  }

  updateCrate(id, cols) {
    const names = Object.keys(cols);
    if (names.length > 0) this.db.prepare(`UPDATE crates SET ${names.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...names.map((c) => cols[c]), id);
  }

  /* ----------------------------------------------------------- siparisler */

  beginBatch(kind, { filename = null, by = null, now = Date.now() } = {}) {
    return Number(this.db.prepare('INSERT INTO import_batches (kind, filename, at, imported_by) VALUES (?,?,?,?)')
      .run(kind, filename, now, by).lastInsertRowid);
  }

  finishBatch(id, { totalRows, added, updated, unchanged, skipped, warnings }) {
    this.db.prepare(
      'UPDATE import_batches SET total_rows=?, added=?, updated=?, unchanged=?, skipped=?, warnings=? WHERE id=?',
    ).run(totalRows, added, updated, unchanged, skipped, JSON.stringify(warnings ?? []), id);
  }

  lastBatches(limit = 5) {
    return this.db.prepare('SELECT * FROM import_batches ORDER BY id DESC LIMIT ?').all(limit).map((r) => ({
      id: Number(r.id), kind: r.kind, filename: r.filename, at: Number(r.at), by: r.imported_by,
      totalRows: r.total_rows, added: r.added, updated: r.updated, unchanged: r.unchanged, skipped: r.skipped,
      warnings: r.warnings ? JSON.parse(r.warnings) : [],
    }));
  }

  /**
   * Siparis satirini ekler / gunceller (line_key ile). @returns {'added'|'updated'|'unchanged'}
   */
  upsertLine(line, batchId) {
    const cur = this.db.prepare('SELECT * FROM order_lines WHERE line_key = ?').get(line.lineKey);
    const vals = [
      line.source, line.docNo, line.docKey, line.customer, line.customerKey, line.custOrderNo, line.custOrderKey,
      line.codeKey, line.stockCode, line.itemName, line.itemKey ?? '', line.orderDate, line.qty, line.shipped, line.remaining, line.dueDate, line.material,
      line.evrakSeri ?? null, line.evrakSira ?? null, line.satirNo ?? null, line.mikroGuid ?? null,
    ];
    if (!cur) {
      this.db.prepare(
        `INSERT INTO order_lines (source, doc_no, doc_key, customer, customer_key, cust_order_no, cust_order_key, code_key, stock_code,
                item_name, item_key, order_date, qty, shipped, remaining, due_date, material, evrak_seri, evrak_sira, satir_no, mikro_guid,
                line_key, last_batch, stale)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      ).run(...vals, line.lineKey, batchId);
      return 'added';
    }
    const same = cur.item_name === line.itemName && cur.qty === line.qty && cur.shipped === line.shipped && cur.remaining === line.remaining
      && cur.due_date === line.dueDate && cur.material === line.material && cur.customer === line.customer
      && cur.cust_order_no === line.custOrderNo && cur.stale === 0;
    this.db.prepare(
      `UPDATE order_lines SET source=?, doc_no=?, doc_key=?, customer=?, customer_key=?, cust_order_no=?, cust_order_key=?, code_key=?,
              stock_code=?, item_name=?, item_key=?, order_date=?, qty=?, shipped=?, remaining=?, due_date=?, material=?,
              evrak_seri=?, evrak_sira=?, satir_no=?, mikro_guid=?, last_batch=?, stale=0
        WHERE line_key=?`,
    ).run(...vals, batchId, line.lineKey);
    return same ? 'unchanged' : 'updated';
  }

  /** Son iceri almada gorunmeyen satirlari "eski" isaretler (silinmez: ileride is emirleri bunlara baglanacak). */
  markStale(source, batchId) {
    return Number(this.db.prepare('UPDATE order_lines SET stale = 1 WHERE source = ? AND last_batch < ? AND stale = 0').run(source, batchId).changes);
  }

  /**
   * Siparisleri (musteri siparis no + evrak no + musteri) gruplar. `q`: musteri siparis no, evrak no, musteri, urun kodu/adi icinde arar.
   */
  searchOrders({ q = '', openOnly = false, limit = 100 } = {}) {
    const key = foldTr(q);
    const loose = key.replace(/\s+/g, '');
    const conds = ['stale = 0'];
    const args = [];
    if (key !== '') {
      conds.push("(cust_order_key LIKE ? ESCAPE '\\' OR doc_key LIKE ? ESCAPE '\\' OR customer_key LIKE ? ESCAPE '\\' OR code_key LIKE ? ESCAPE '\\' OR item_key LIKE ? ESCAPE '\\')");
      const like = `%${likeEscape(loose)}%`;
      args.push(like, like, `%${likeEscape(key)}%`, like, `%${likeEscape(key)}%`);
    }
    const having = openOnly ? 'HAVING open_qty > 0' : '';
    // Tam eslesen (musteri siparis no ya da evrak no aynen) once: "SPR-4" araninca SPR-40, SPR-41 ... araya karismasin.
    const exact = key === '' ? '' : '(cust_order_key = ? OR doc_key = ?) DESC, ';
    const exactArgs = key === '' ? [] : [loose, loose];
    const rows = this.db.prepare(
      `SELECT MAX(customer) AS customer, MAX(cust_order_no) AS cust_order_no, MAX(doc_no) AS doc_no,
              customer_key, cust_order_key, doc_key,
              MIN(order_date) AS order_date, COUNT(*) AS line_count, SUM(COALESCE(qty,0)) AS qty,
              SUM(CASE WHEN remaining > 0 THEN remaining ELSE 0 END) AS open_qty
         FROM order_lines
        WHERE ${conds.join(' AND ')}
        GROUP BY customer_key, cust_order_key, doc_key ${having}
        ORDER BY ${exact}MAX(order_date) DESC, doc_key DESC LIMIT ?`,
    ).all(...args, ...exactArgs, limit);
    return rows.map((r) => ({
      customer: r.customer, custOrderNo: r.cust_order_no, docNo: r.doc_no,
      customerKey: r.customer_key, custOrderKey: r.cust_order_key, docKey: r.doc_key,
      orderDate: r.order_date == null ? null : Number(r.order_date), lineCount: Number(r.line_count),
      qty: Number(r.qty), openQty: Number(r.open_qty),
    }));
  }

  /**
   * Bir siparisin (grup anahtariyla) satirlari. `planned`: bu satira baglanmis (iptal edilmemis) is emirlerinin hedef adetleri toplami;
   * `unplanned`: kalan - planned (0'in altina inmez) = henuz is emrine baglanmamis adet.
   */
  orderLines({ customerKey, custOrderKey, docKey }) {
    return this.db.prepare(
      `SELECT l.*,
              (SELECT COALESCE(SUM(w.target_qty), 0) FROM work_orders w WHERE w.line_id = l.id AND w.status <> 'iptal') AS planned,
              EXISTS (SELECT 1 FROM products p WHERE p.code_key = l.code_key) AS has_product
         FROM order_lines l WHERE l.stale = 0 AND l.customer_key = ? AND l.cust_order_key = ? AND l.doc_key = ? ORDER BY l.id`,
    ).all(customerKey, custOrderKey, docKey).map((r) => this.#lineOut(r));
  }

  #lineOut(r) {
    const planned = Number(r.planned ?? 0);
    return {
      id: Number(r.id), docNo: r.doc_no, customer: r.customer, custOrderNo: r.cust_order_no, stockCode: r.stock_code, codeKey: r.code_key,
      itemName: r.item_name, orderDate: r.order_date == null ? null : Number(r.order_date), qty: r.qty, shipped: r.shipped,
      remaining: r.remaining, dueDate: r.due_date == null ? null : Number(r.due_date), material: r.material,
      hasProduct: Number(r.has_product) === 1, planned, unplanned: Math.max(0, (r.remaining ?? 0) - planned), stale: r.stale === 1,
    };
  }

  /** Tek siparis satiri (id ile); gizlenmis (eski) satir da doner, `stale` ile. */
  getLine(id) {
    const r = this.db.prepare(
      `SELECT l.*,
              (SELECT COALESCE(SUM(w.target_qty), 0) FROM work_orders w WHERE w.line_id = l.id AND w.status <> 'iptal') AS planned,
              EXISTS (SELECT 1 FROM products p WHERE p.code_key = l.code_key) AS has_product
         FROM order_lines l WHERE l.id = ?`,
    ).get(id);
    return r ? this.#lineOut(r) : null;
  }

  /* ------------------------------------------------------------ is emirleri */

  /** Numara tabanini yukseltir (asla dusurmez): Excel'deki en son is emri sirasi. */
  raiseSeqFloor(year, seq) {
    this.db.prepare(
      'INSERT INTO seq_floor (year, floor) VALUES (?, ?) ON CONFLICT(year) DO UPDATE SET floor = MAX(floor, excluded.floor)',
    ).run(year, seq);
  }

  /** @returns {{floor: number, max: number, next: number}} floor: Excel'den gelen taban, max: bu uygulamada verilen en buyuk sira */
  seqInfo(year) {
    const floor = Number(this.db.prepare('SELECT floor FROM seq_floor WHERE year = ?').get(year)?.floor ?? 0);
    // numune is emirleri ayri aralikta (900001...) numaralanir: gercek is emri sirasini ilerletmez
    const max = Number(this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM work_orders WHERE year = ? AND sample_id IS NULL').get(year).m);
    return { floor, max, next: Math.max(floor, max) + 1 };
  }

  /** Numune is emrinin siradaki sirasi (yil icinde 900001'den baslar). */
  nextSampleSeq(year) {
    const max = Number(this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM work_orders WHERE year = ? AND sample_id IS NOT NULL').get(year).m);
    return Math.max(900_000, max) + 1;
  }

  insertWorkOrder(w) {
    this.db.prepare(
      `INSERT INTO work_orders (no, year, seq, status, machine_id, code_key, stock_code, line_id, doc_no, cust_order_no, customer, target_qty, due_date,
              sample_qty, product_name, customer_code, material, alt_material, length_mm, net_kg, gross_kg, planned_sec, used_material, material_gk_no,
              gkk_report_no, first_approval_no, measured_net_kg, measured_cycle_sec, note, search_key, created_at, created_by, updated_at, updated_by,
              sample_id, sample_code)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(w.no, w.year, w.seq, w.status ?? 'planlandi', w.machineId ?? '', w.codeKey, w.stockCode, w.lineId ?? null, w.docNo ?? '', w.custOrderNo ?? '',
      w.customer ?? '', w.targetQty, w.dueDate ?? null, w.sampleQty ?? null, w.productName ?? null, w.customerCode ?? null, w.material ?? null,
      w.altMaterial ?? null, w.lengthMm ?? null, w.netKg ?? null, w.grossKg ?? null, w.plannedSec ?? null, w.usedMaterial ?? null, w.materialGkNo ?? null,
      w.gkkReportNo ?? null, w.firstApprovalNo ?? null, w.measuredNetKg ?? null, w.measuredCycleSec ?? null, w.note ?? null,
      foldTr(`${w.no} ${w.stockCode} ${w.productName ?? ''} ${w.custOrderNo ?? ''} ${w.docNo ?? ''} ${w.customer ?? ''} ${w.sampleCode ?? ''}`),
      w.now, w.by ?? null, w.now, w.by ?? null, w.sampleId ?? null, w.sampleCode ?? null);
  }

  #woOut(r) {
    if (r == null) return null;
    const n = (v) => (v == null ? null : Number(v));
    return {
      no: r.no, year: Number(r.year), seq: Number(r.seq), status: r.status, machineId: r.machine_id === '' ? null : r.machine_id, codeKey: r.code_key, stockCode: r.stock_code,
      lineId: n(r.line_id), docNo: r.doc_no, custOrderNo: r.cust_order_no, customer: r.customer, targetQty: Number(r.target_qty), dueDate: n(r.due_date),
      sampleQty: n(r.sample_qty), productName: r.product_name, customerCode: resolveCustomerCode(r.customer_code, r.product_name), material: r.material, altMaterial: r.alt_material,
      lengthMm: r.length_mm, netKg: r.net_kg, grossKg: r.gross_kg, plannedSec: r.planned_sec, usedMaterial: r.used_material,
      measurePlan: r.measure_plan ? JSON.parse(r.measure_plan) : [],
      gkkReportNo: r.gkk_report_no, firstApprovalNo: r.first_approval_no, measuredNetKg: r.measured_net_kg, measuredCycleSec: r.measured_cycle_sec,
      note: r.note, cancelledAt: n(r.cancelled_at), cancelReason: r.cancel_reason,
      startedAt: n(r.started_at), startedBy: r.started_by, startedPerson: r.started_person, startTotal: n(r.start_total),
      finishedAt: n(r.finished_at), finishedBy: r.finished_by, finishedPerson: r.finished_person, finishTotal: n(r.finish_total),
      result: r.result_json ? JSON.parse(r.result_json) : null,
      pauses: r.pauses_json ? JSON.parse(r.pauses_json) : [],
      fisAt: n(r.fis_at), fisBy: r.fis_by, fisDocNo: r.fis_doc_no, fisKg: r.fis_kg, fisNote: r.fis_note,
      fisExcludedAt: n(r.fis_excluded_at), fisExcludedBy: r.fis_excluded_by,
      createdAt: Number(r.created_at), createdBy: r.created_by, updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
      sampleId: n(r.sample_id), sampleCode: r.sample_code ?? null,
    };
  }

  getWorkOrder(no) {
    return this.#woOut(this.db.prepare('SELECT * FROM work_orders WHERE no = ?').get(no));
  }

  /**
   * @param {{q?: string, status?: string, machineId?: string, limit?: number, offset?: number}} [f]
   *   status: 'aktif' (planlandi + uretimde + duraklatildi) | 'uretimde-bitti' (karantina baglamak icin - henuz
   *   tashih/sevk edilmemis is emirleri, bkz. planning-hurda.js is emri secici) | 'uretimde' | 'duraklatildi' |
   *   'bitti' | 'planlandi' | 'iptal' | 'tumu'. Uretimde olanlar listede en uste gelir.
   *   samples: '0' numune is emirlerini disarida birakir (verilmezse hepsi gelir).
   */
  listWorkOrders({ q = '', status = 'aktif', machineId = '', limit = 100, offset = 0, samples = null } = {}) {
    const conds = [];
    const args = [];
    if (samples === '0') conds.push('sample_id IS NULL');
    if (status === 'aktif') conds.push("status IN ('planlandi', 'uretimde', 'duraklatildi')");
    else if (status === 'uretimde-bitti') conds.push("status IN ('uretimde', 'bitti')");
    else if (['planlandi', 'uretimde', 'duraklatildi', 'bitti', 'iptal'].includes(status)) conds.push(`status = '${status}'`);
    if (machineId !== '') { conds.push('machine_id = ?'); args.push(machineId); }
    const key = foldTr(q);
    if (key !== '') {
      conds.push("search_key LIKE ? ESCAPE '\\'");
      args.push(`%${likeEscape(key)}%`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM work_orders ${where}`).get(...args).n);
    const items = this.db.prepare(`SELECT * FROM work_orders ${where} ORDER BY CASE status WHEN 'uretimde' THEN 0 ELSE 1 END, year DESC, seq DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map((r) => this.#woOut(r));
    return { total, items };
  }

  /** Bir numune formundan baslatilmis is emirleri, en yeni once. */
  sampleWorkOrders(sampleId) {
    return this.db.prepare('SELECT * FROM work_orders WHERE sample_id = ? ORDER BY year DESC, seq DESC')
      .all(Number(sampleId)).map((r) => this.#woOut(r));
  }

  /**
   * Gunluk bitmis urun depo akisi icin (product-depot.js `sweepDailyTransfers`): uretimde + duraklatilmis TUM
   * is emirleri, sayfalanmadan (`listWorkOrders()`'in varsayilan limiti, 100, bu periyodik is icin uygun degil -
   * taranmayan bir is emri gunluk gonderimi hic yapamaz).
   */
  listActiveWorkOrders() {
    return this.db.prepare("SELECT * FROM work_orders WHERE status IN ('uretimde', 'duraklatildi') ORDER BY no")
      .all().map((r) => this.#woOut(r));
  }

  /** Verilen alanlari gunceller (yalniz bilinen sutunlar). @param {Record<string, unknown>} cols snake_case sutun -> deger */
  updateWorkOrder(no, colsIn, { by = null, now = Date.now() } = {}) {
    const cols = 'machine_id' in colsIn && colsIn.machine_id == null ? { ...colsIn, machine_id: '' } : colsIn; // tezgah atamasi kaldirilirsa ''
    const names = Object.keys(cols);
    if (names.length > 0) {
      this.db.prepare(`UPDATE work_orders SET ${names.map((c) => `${c} = ?`).join(', ')}, updated_at = ?, updated_by = ? WHERE no = ?`)
        .run(...names.map((c) => cols[c]), now, by, no);
    }
  }

  /** [fromMs, toMs] ile pencereleri KESISEN baslamis is emirleri (uretimde, duraklatilmis, biten, uretimdeyken iptal edilen); verimlilik raporu icin. */
  listOrdersOverlapping(fromMs, toMs, machineId = '') {
    return this.db.prepare(
      `SELECT * FROM work_orders WHERE started_at IS NOT NULL AND started_at < ? AND COALESCE(finished_at, 9223372036854775807) > ?
         AND status IN ('uretimde', 'duraklatildi', 'bitti', 'iptal')
         ${machineId ? `AND (machine_id = ? OR pauses_json LIKE '%"movedFrom"%')` : ''} ORDER BY started_at, no`,
    ).all(...(machineId ? [toMs, fromMs, machineId] : [toMs, fromMs])).map((r) => this.#woOut(r))
      .filter((w) => !machineId || machineStints(w).some((s) => s.machineId === machineId));
  }

  /** [fromMs, toMs] ile kesisen, silinmemis durus nedenleri (tum tezgahlar ya da biri). */
  downtimeReasonsBetween(fromMs, toMs, machineId = '') {
    return this.db.prepare(
      `SELECT r.*, c.name FROM downtime_reasons r LEFT JOIN downtime_codes c ON c.code = r.code
        WHERE r.deleted_at IS NULL AND r.to_ts > ? AND r.from_ts < ? ${machineId ? 'AND r.machine_id = ?' : ''} ORDER BY r.machine_id, r.from_ts`,
    ).all(...(machineId ? [fromMs, toMs, machineId] : [fromMs, toMs])).map((r) => this.#reasonOut(r));
  }

  /** [fromMs, toMs) araliginda BITEN is emirleri (bitis zamanina gore). */
  listFinishedBetween(fromMs, toMs) {
    return this.db.prepare("SELECT * FROM work_orders WHERE status = 'bitti' AND finished_at >= ? AND finished_at < ? ORDER BY finished_at, no")
      .all(fromMs, toMs).map((r) => this.#woOut(r));
  }

  /**
   * Bir tezgahta baslatilmis (uretimde) ya da bitmis is emirlerinin zaman pencereleri: cakisma denetimi icin.
   * @returns {{no: string, status: string, startedAt: number, finishedAt: number|null}[]}
   */
  machineWindows(machineId, excludeNo = '') {
    // Calisma araligi basina bir pencere (ara verme ve tezgah tasima dusulmus). status: yalniz hala acik aralik 'uretimde'.
    return this.db.prepare(
      `SELECT * FROM work_orders
        WHERE (machine_id = ? OR pauses_json LIKE '%"movedFrom"%') AND status IN ('uretimde', 'duraklatildi', 'bitti')
          AND started_at IS NOT NULL AND no <> ?`,
    ).all(machineId, excludeNo).map((r) => this.#woOut(r))
      .flatMap((w) => activeIntervals(w).filter((i) => i.machineId === machineId)
        .map((i) => ({ no: w.no, status: i.to == null && w.status === 'uretimde' ? 'uretimde' : 'bitti', startedAt: i.from, finishedAt: i.to })))
      // acik pencere once: cagiranlar "tezgah mesgul" hatasini cakisma hatasindan once verir
      .sort((a, b) => Number(b.status === 'uretimde') - Number(a.status === 'uretimde') || a.startedAt - b.startedAt);
  }

  addWorkOrderEvent(no, kind, detail, { by = null, now = Date.now() } = {}) {
    this.db.prepare('INSERT INTO work_order_events (wo_no, at, by, kind, detail) VALUES (?,?,?,?,?)').run(no, now, by, kind, detail ?? null);
  }

  workOrderEvents(no) {
    return this.db.prepare('SELECT at, by, kind, detail FROM work_order_events WHERE wo_no = ? ORDER BY id').all(no)
      .map((r) => ({ at: Number(r.at), by: r.by, kind: r.kind, detail: r.detail }));
  }

  /* ---------------------------------------------------- hammadde rezervasyonu (F) */

  #reservationOut(r) {
    if (r == null) return null;
    return {
      woNo: r.wo_no, materialKey: r.material_key, material: r.material, reservedKg: r.reserved_kg, status: r.status,
      consumedKg: r.consumed_kg, consumedQty: r.consumed_qty, consumedSource: r.consumed_source,
      reservedAt: Number(r.reserved_at), reservedBy: r.reserved_by,
      resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at), resolvedBy: r.resolved_by,
    };
  }

  getReservation(woNo) {
    return this.#reservationOut(this.db.prepare('SELECT * FROM material_reservations WHERE wo_no = ?').get(woNo));
  }

  /** Rezervasyon acar (ayni is emri icin ikinci kez cagrilirsa no-op). @returns {boolean} eklendi mi */
  createReservation(woNo, { materialKey, material, reservedKg }, { by = null, now = Date.now() } = {}) {
    const r = this.db.prepare(
      `INSERT INTO material_reservations (wo_no, material_key, material, reserved_kg, status, reserved_at, reserved_by)
       VALUES (?, ?, ?, ?, 'ayrildi', ?, ?) ON CONFLICT(wo_no) DO NOTHING`,
    ).run(woNo, materialKey, material, reservedKg, now, by);
    return r.changes > 0;
  }

  /** 'ayrildi' -> 'tuketildi': gercek tuketim belirlendi (is emri bitti). */
  resolveReservation(woNo, { consumedKg, consumedQty, consumedSource }, { by = null, now = Date.now() } = {}) {
    this.db.prepare(
      `UPDATE material_reservations SET status = 'tuketildi', consumed_kg = ?, consumed_qty = ?, consumed_source = ?, resolved_at = ?, resolved_by = ?
         WHERE wo_no = ? AND status = 'ayrildi'`,
    ).run(consumedKg, consumedQty, consumedSource, now, by, woNo);
  }

  /** 'ayrildi' -> 'serbest-birakildi': uretimdeyken iptal, hic tuketilmedi. */
  releaseReservation(woNo, { by = null, now = Date.now() } = {}) {
    this.db.prepare(
      "UPDATE material_reservations SET status = 'serbest-birakildi', resolved_at = ?, resolved_by = ? WHERE wo_no = ? AND status = 'ayrildi'",
    ).run(now, by, woNo);
  }

  /** 'tuketildi' -> 'ayrildi': bitmis is emri uretime geri alindi. reserved_kg DEGISMEZ, tuketim bilgisi temizlenir. */
  reopenReservation(woNo) {
    this.db.prepare(
      "UPDATE material_reservations SET status = 'ayrildi', consumed_kg = NULL, consumed_qty = NULL, consumed_source = NULL, resolved_at = NULL, resolved_by = NULL WHERE wo_no = ? AND status = 'tuketildi'",
    ).run(woNo);
  }

  /** Hammadde bazinda ayrilan + Mikro'ya HENUZ girilmemis tuketilen kg (serbest stok hesabi icin). */
  reservationTotalsByMaterial() {
    return this.db.prepare(
      `SELECT r.material_key AS material_key,
              COALESCE(SUM(CASE WHEN r.status = 'ayrildi' THEN r.reserved_kg ELSE 0 END), 0) AS reserved_kg,
              COALESCE(SUM(CASE WHEN r.status = 'tuketildi' AND w.fis_at IS NULL THEN r.consumed_kg ELSE 0 END), 0) AS unentered_kg
         FROM material_reservations r JOIN work_orders w ON w.no = r.wo_no
        WHERE r.status IN ('ayrildi', 'tuketildi')
        GROUP BY r.material_key`,
    ).all().map((r) => ({ materialKey: r.material_key, reservedKg: Number(r.reserved_kg), unenteredKg: Number(r.unentered_kg) }));
  }

  /* --------------------------------------------------------------- depo stogu (F) */

  /**
   * Bir kaynagin (Excel "Kaynak klasoru" ya da MikroAPI'nin canli sorgusu) o calismada verdigi depo stogunu
   * KENDI KAPSADIGI `depotNos` icinde TAM DEGISTIRIR (o depolar icin dosyada/sorguda olmayan (stok, depo) satiri
   * SILINIR) - digerine HIC DOKUNMAZ, iki kaynak bu yuzden guvenle PARALEL kalabilir (biri 1/2'yi, digeri 1-5'i
   * kapsayabilir; biri digerinin gormedigi bir depoyu SILMEZ, bkz. CLAUDE.md).
   * @param {{stockCode: string, depotNo: number, materialKey: string, name?: string|null, onHandKg?: number|null}[]} rows
   * @param {{depotNos: number[], now?: number}} opts `depotNos` BU CALISMANIN yetkili oldugu depo numaralari (bos ise hicbir sey silinmez/yazilmaz).
   */
  replaceMaterialStock(rows, { depotNos = [], now = Date.now() } = {}) {
    const eq = (a, b) => (a ?? null) === (b ?? null);
    const scope = new Set(depotNos);
    return this.tx(() => {
      const have = new Map(
        this.db.prepare('SELECT * FROM material_stock').all()
          .filter((r) => scope.has(r.depot_no))
          .map((r) => [`${r.stock_code}\u0000${r.depot_no}`, r]),
      );
      let added = 0;
      let updated = 0;
      let unchanged = 0;
      const seen = new Set();
      for (const row of rows) {
        if (!scope.has(row.depotNo)) continue; // depotNos disindaki bir satir gelirse (cagiran hatasi) sessizce atla, kapsam disina yazma
        const key = `${row.stockCode}\u0000${row.depotNo}`;
        seen.add(key);
        const cur = have.get(key);
        if (!cur) {
          this.db.prepare(
            'INSERT INTO material_stock (stock_code, depot_no, material_key, name, on_hand_kg, imported_at, updated_at) VALUES (?,?,?,?,?,?,?)',
          ).run(row.stockCode, row.depotNo, row.materialKey, row.name ?? null, row.onHandKg ?? null, now, now);
          added += 1;
        } else if (eq(cur.material_key, row.materialKey) && eq(cur.name, row.name) && eq(cur.on_hand_kg, row.onHandKg)) {
          unchanged += 1;
        } else {
          this.db.prepare(
            'UPDATE material_stock SET material_key=?, name=?, on_hand_kg=?, updated_at=? WHERE stock_code=? AND depot_no=?',
          ).run(row.materialKey, row.name ?? null, row.onHandKg ?? null, now, row.stockCode, row.depotNo);
          updated += 1;
        }
      }
      let removed = 0;
      for (const [key, r] of have) {
        if (!seen.has(key)) { this.db.prepare('DELETE FROM material_stock WHERE stock_code = ? AND depot_no = ?').run(r.stock_code, r.depot_no); removed += 1; }
      }
      return { added, updated, unchanged, removed };
    });
  }

  /**
   * İş emri formundaki hammadde/alternatif hammadde alanlarının "yazınca seç" listesi (2026-12-23): depo stoğunda
   * görülen hammadde kodları + ürün kartlarında kullanılmış hammadde/alternatif hammadde değerleri, tekilleştirilmiş
   * ve alfabetik. Yalnız ÖNERİDİR — alan yine serbest yazılabilir (kart değeri/yeni bir kod listede olmayabilir).
   * @returns {string[]}
   */
  materialOptions() {
    const rows = this.db.prepare(
      `SELECT stock_code AS v FROM material_stock
       UNION SELECT material FROM products WHERE material IS NOT NULL
       UNION SELECT alt_material FROM products WHERE alt_material IS NOT NULL`,
    ).all();
    const seen = new Map();
    for (const r of rows) {
      const v = String(r.v ?? '').trim();
      if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'tr', { sensitivity: 'base' }));
  }

  /** @param {{depotNo?: number|null}} [opts] verilirse yalnız o deponun satırları. */
  listMaterialStock({ depotNo = null } = {}) {
    const sql = `SELECT * FROM material_stock${depotNo == null ? '' : ' WHERE depot_no = ?'} ORDER BY stock_code COLLATE NOCASE, depot_no`;
    const rows = depotNo == null ? this.db.prepare(sql).all() : this.db.prepare(sql).all(depotNo);
    return rows.map((r) => ({
      stockCode: r.stock_code, depotNo: r.depot_no, materialKey: r.material_key, name: r.name, onHandKg: r.on_hand_kg,
      importedAt: Number(r.imported_at), updatedAt: Number(r.updated_at),
    }));
  }

  /** Tam Mikro stok kodu + depo (PK). Hammadde sayımı (`stock-count.js`) eşlemesi için: sayım HANGİ depoda yapıldıysa o depoyla karşılaştırılır. */
  getMaterialStockByCode(stockCode, depotNo) {
    const r = this.db.prepare('SELECT * FROM material_stock WHERE stock_code = ? AND depot_no = ?').get(stockCode, depotNo);
    return r == null ? null : {
      stockCode: r.stock_code, depotNo: r.depot_no, materialKey: r.material_key, name: r.name, onHandKg: r.on_hand_kg,
      importedAt: Number(r.imported_at), updatedAt: Number(r.updated_at),
    };
  }

  /** Aynı `materialKey` + depoya sahip TÜM satırlar (birden fazlaysa eşleşme 'belirsiz' sayılır, çağıran karar verir). */
  listMaterialStockByKey(materialKey, depotNo) {
    return this.db.prepare('SELECT * FROM material_stock WHERE material_key = ? AND depot_no = ? ORDER BY stock_code COLLATE NOCASE').all(materialKey, depotNo).map((r) => ({
      stockCode: r.stock_code, depotNo: r.depot_no, materialKey: r.material_key, name: r.name, onHandKg: r.on_hand_kg,
      importedAt: Number(r.imported_at), updatedAt: Number(r.updated_at),
    }));
  }

  /**
   * Hammadde sayımı (`stock-count.js`) Mikro'ya BAŞARIYLA gönderdikten SONRA tek bir (stok kodu, depo) satırının
   * bilinen miktarını DOĞRUDAN günceller (bir sonraki Kaynak/Mikro yenilemesini beklemeden). `replaceMaterialStock`'un
   * TAM DEĞİŞTİRME davranışından BİLEREK FARKLI: yalnız bu TEK satırı ekler/günceller, diğerlerine DOKUNMAZ.
   */
  setMaterialStockOnHand(stockCode, depotNo, { materialKey, name } = {}, onHandKg, { now = Date.now() } = {}) {
    const cur = this.db.prepare('SELECT stock_code FROM material_stock WHERE stock_code = ? AND depot_no = ?').get(stockCode, depotNo);
    if (!cur) {
      this.db.prepare(
        'INSERT INTO material_stock (stock_code, depot_no, material_key, name, on_hand_kg, imported_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      ).run(stockCode, depotNo, materialKey ?? stockCode, name ?? null, onHandKg, now, now);
    } else {
      this.db.prepare('UPDATE material_stock SET on_hand_kg=?, updated_at=? WHERE stock_code=? AND depot_no=?').run(onHandKg, now, stockCode, depotNo);
    }
  }

  stats() {
    const n = (sql) => Number(this.db.prepare(sql).get().n);
    return {
      products: n('SELECT COUNT(*) AS n FROM products'),
      mappedPrograms: n('SELECT COUNT(*) AS n FROM product_programs'),
      orderLines: n('SELECT COUNT(*) AS n FROM order_lines WHERE stale = 0'),
      openOrderLines: n('SELECT COUNT(*) AS n FROM order_lines WHERE stale = 0 AND remaining > 0'),
      orders: n('SELECT COUNT(*) AS n FROM (SELECT 1 FROM order_lines WHERE stale = 0 GROUP BY customer_key, cust_order_key, doc_key)'),
      workOrders: Object.fromEntries(['planlandi', 'uretimde', 'bitti', 'iptal'].map((st) => [st, n(`SELECT COUNT(*) AS n FROM work_orders WHERE status = '${st}'`)])),
    };
  }

  close() {
    this.db.close();
  }
}
