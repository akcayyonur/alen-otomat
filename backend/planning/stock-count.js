/**
 * HAMMADDE SAYIMI — fiziksel stok sayımını (Excel) taslak olarak içeri alır, "göster-onayla"
 * (`incoming-orders.js` ile AYNI ilke: hiçbir satır kendiliğinden Mikro'ya yazılmaz), onaylanan satırın
 * FARKINI Mikro'ya stok virman fişiyle yazar (`mikroStock.previewVirman`/`send`, hammaddenin kendi KANITLI
 * yazma yolu — bkz. mikro-stock.js dosya başı) VE başarılı gönderimden hemen sonra yerel `material_stock`'u
 * (Depo stoğu sekmesinin baz aldığı tablo) SAYILAN değere günceller. Kullanıcı isteği (2026-11-30, fabrika
 * PC'sinden): "bugün sayım yapacaklar, bir Excel dosyası olacak, bunu bu ekrana aktarsak, onaylasak (aynı
 * sipariş kısmındaki gibi), sonra Mikro'ya yazsak; bu sayfadan o hammaddeden ne kadar var görebilecekler,
 * Mikro'da anlık tutulursa."
 *
 * `material_stock` (Kaynak klasöründen gelen periyodik Mikro Excel GÖRÜNTÜSÜ — `importers.js#importMaterialStock`)
 * burada KARŞILAŞTIRMA TABANI olarak kullanılır: "bilinen" (known) kg. Fark = sayılan − bilinen; `diffKg>0`
 * ise GİREN, `<0` ise ÇIKAN virman. **Bilinen taban GÜNCEL OLMAYABİLİR** (yalnız en son "Kaynak dosyadan
 * yenile" anındaki görüntü) — her satırda `knownAt` her zaman gösterilir, göndermeden önce admin tazeliğini
 * kontrol etmeli (gerekirse önce Kaynak dosyasını yenileyip sayımı yeniden yüklemeli).
 *
 * Eşleme ÖNCE tam Mikro stok kodu (sayım listesinin kendisi Mikro'nun stok kodunu taşıdığı varsayılır), yoksa
 * `materialKey` (Türkçe/büyük-küçük harf duyarsız) ile; birden fazla FARKLI stok koduna düşerse (ör. iki ayrı
 * Mikro kartı aynı anahtara katlanıyor) 'belirsiz' sayılır — ASLA rastgele biri seçilmez (CLAUDE.md "asla
 * belirsizken tahmin etme" ilkesi). Eşleşmeyen/belirsiz satır elle bir Mikro stok koduna bağlanarak onaylanabilir
 * (`updateLine`/`approveLine`'ın `stockCode` parametresi — `material_stock`'ta KAYITLI olmalı, orada yoksa önce
 * "Kaynak dosyadan yenile" gerekir: tamamen YENİ, hiç görülmemiş bir hammadde için bilinen taban yoktur).
 *
 * Depo SEÇİLİR, VARSAYILMAZ: fiziksel sayımın HANGİ depoda yapıldığını yalnız admin bilir (`material_stock`'un
 * hangi depoyu/depoları yansıttığı da kesin değildir — Mikro'nun "Fiili Stok" sorgusu toplam mı, tek depo mu,
 * burada TAHMİN EDİLMEDİ); batch oluşturulurken depo zorunlu seçilir (`mikroStock.listDepots()`, hammaddenin
 * kendi "Depolar arası sevkiyat (Mikro)" dialoğuyla AYNI canlı liste).
 *
 * GERÇEK MİKRO'YA KARŞI HENÜZ DENENMEDİ (yalnız kod + testler) — ilk gerçek deneme yönetici ile birlikte
 * yapılmalı (bu projedeki HER gerçek Mikro yazma özelliğiyle aynı temkinli yaklaşım); altta yatan
 * `previewVirman`/`send` mekanizması hammaddede zaten KANITLI (bkz. CLAUDE.md "SARFİYAT (VİRMAN) TARAFI DA
 * GERÇEK YAZMAYLA DOĞRULANDI").
 */
import { PlanningError } from './errors.js';
import { headerKey, cleanCode } from './normalize.js';
import { materialKey } from './material.js';
import { XlsxError, readXlsx } from './xlsx-read.js';

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

export const LINE_STATUS = Object.freeze(['bekliyor', 'onaylandi', 'reddedildi']);

/** Sayım dosyasındaki "(1M)"/"(2M)" gibi bir depolama-birimi notunu (kod sonunda, parantez içinde sayı+M) atar;
 * yoksa aynı metni değişmeden döner. Yalnız `#resolve`'daki fallback denemesinde kullanılır, bkz. orada. */
const STORAGE_UNIT_SUFFIX = /\s*\(\s*\d+\s*M\s*\)\s*$/i;
const stripStorageUnitSuffix = (code) => code.replace(STORAGE_UNIT_SUFFIX, '').trim();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS stock_count_batches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  filename    TEXT,
  depot_no    INTEGER NOT NULL,
  depot_name  TEXT,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  created_by  TEXT
);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id              INTEGER NOT NULL REFERENCES stock_count_batches(id),
  row_no                INTEGER NOT NULL,
  raw_code              TEXT,
  raw_name              TEXT,
  raw_qty               TEXT,
  counted_kg            REAL,
  matched_stock_code    TEXT,
  matched_material_key  TEXT,
  matched_name          TEXT,
  match_status          TEXT    NOT NULL,
  candidate_count       INTEGER NOT NULL DEFAULT 0,
  known_kg              REAL,
  known_at              INTEGER,
  diff_kg               REAL,
  status                TEXT    NOT NULL DEFAULT 'bekliyor',
  decided_at            INTEGER,
  decided_by            TEXT,
  sent_status           TEXT    NOT NULL DEFAULT 'gonderilmedi',
  sent_at               INTEGER,
  sent_by               TEXT,
  sent_evrak_seri       TEXT,
  sent_evrak_sira       TEXT,
  sent_error            TEXT
);
CREATE INDEX IF NOT EXISTS idx_stock_count_lines_batch ON stock_count_lines (batch_id, row_no);
`;

/**
 * Aday başlık anahtarları, öncelik sırasıyla denenir. **Gerçek dosyada (kullanıcının "Stok Listesi" sayfası,
 * 2026-11-30) GÖRÜLEN başlıklar: `Stok Kodu` / `ADET` / `HESABI` / `BİRİM FİYAT` / `TOPLAM TUTAR`** — ad sütunu
 * yok (`STOKADI` vb. hiçbiri bu dosyada geçmiyor, `nameCol` -1 kalır, sorun değil: eşleşen ad `material_stock`'tan
 * gelir). **`ADET` KASITLI OLARAK bu listede YOK** (2026-12-01 düzeltmesi, aşağıya bakın): çubuk/parça SAYISIdır,
 * asla kg değildir. `HESABI` (gerçek dosyada doğrulanan hesaplanmış toplam ağırlık) kg sütunudur. Diğer adaylar
 * henüz görülmemiş olası varyasyonlar için yedek olarak kalır.
 */
const CODE_KEYS = ['STOKKODU', 'STOKKOD', 'HAMMADDEKODU', 'HAMMADDEKOD', 'MALZEMEKODU', 'KOD'];
// DUZELTME (2026-12-01, gercek dosyada bulunan bir hata - kullanici "sayilan kg yerinde adet/cubuk sayisi
// yaziyor" diye bildirdi): bu sirketin gercek "Stok Listesi" raporunda (Stok Kodu/ADET/HESABI/BIRIM FIYAT/
// TOPLAM TUTAR) `ADET` CUBUK/PARCA SAYISIDIR, kg DEGIL - `HESABI` (hesaplanan toplam agirlik) gercek kg sutunu.
// Gercek dosyada dogrulandi: HM602.AA36.00xYU20.00 icin ADET=42 (cubuk), HESABI=889,14 (kg); HM617.YU36.00XYU18.00
// TAVLI icin ADET=63, HESABI=1.404,9 kg - onceki oturumda "sayilan 63" diye okunan deger aslinda CUBUK SAYISIYDI,
// gercek kg 1.404,9'muş (22 kat fark). `ADET` bu yuzden LISTEDEN CIKARILDI (hicbir zaman kg anlamina gelmez,
// bir dahaki gercek dosyada da yanlis okunmasin diye) - "HESABI" eklendi.
const QTY_KEYS = ['SAYILANMIKTARKG', 'SAYILANMIKTAR', 'SAYILANKG', 'SAYIMMIKTARI', 'SAYILAN', 'SAYIM', 'MIKTARKG', 'HESABI', 'FIILIMIKTAR', 'FIILISTOK', 'MIKTAR', 'STOK'];
const NAME_KEYS = ['STOKADI', 'HAMMADDEADI', 'MALZEMEADI', 'ISIM', 'ACIKLAMA', 'TANIM'];
/** Gerçek dosyanın sonundaki özet satırı ("Toplam", kod sütununda) — veri satırı DEĞİL, içeri alınmaz. */
const TOTAL_ROW_KEY = 'TOPLAM';

function firstMatch(keys, candidates) {
  for (const c of candidates) { const i = keys.indexOf(c); if (i >= 0) return i; }
  return -1;
}

/**
 * Sayım Excel'inin başlık satırını bulur: hammadde kodu + sayılan miktar sütunları zorunlu (ad sütunu isteğe
 * bağlı, yalnız görüntü için). `findHeaderByKeys`'ten (normalize.js) FARKLI: o TÜM anahtarların AYNI satırda
 * TAM olarak bulunmasını ister, burada her alan kendi aday listesinden BİRİNİ bulması yeterli (gerçek sütun
 * adları henüz bilinmediği için daha esnek).
 */
export function findStockCountHeader(rows, { maxRows = 12 } = {}) {
  for (let r = 0; r < Math.min(rows.length, maxRows); r += 1) {
    const keys = (rows[r] ?? []).map(headerKey);
    const codeCol = firstMatch(keys, CODE_KEYS);
    const qtyCol = firstMatch(keys, QTY_KEYS);
    if (codeCol >= 0 && qtyCol >= 0 && codeCol !== qtyCol) return { headerRow: r, codeCol, qtyCol, nameCol: firstMatch(keys, NAME_KEYS) };
  }
  return null;
}

/**
 * `readXlsx`'ten gelen GERÇEK bir sayısal hücre NOKTA-ONDALIK METİN olarak gelir ("." ASLA binlik ayracı
 * değildir) — `packing-specs.js`'teki "KOLİ AĞIRLIĞI" hatasıyla (bkz. CLAUDE.md) AYNI kök neden burada da
 * tekrarlanmasın diye yalnız "," → "." çevrilir, "." HİÇ dokunulmaz. 0 KABUL EDİLİR (stoğu tükenmiş bir
 * hammadde gerçek, anlamlı bir sayım sonucudur — `fields.js#xlsxDecimal`'den farklı olarak burada yeniden
 * yazılmasının nedeni budur).
 */
export function countedKgFromXlsx(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(String(raw).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 100_000) return null;
  return round(n, 3);
}

const batchOut = (b, counts = {}) => ({
  id: Number(b.id), filename: b.filename, depotNo: Number(b.depot_no), depotName: b.depot_name, note: b.note,
  createdAt: Number(b.created_at), createdBy: b.created_by,
  counts: { bekliyor: counts.bekliyor ?? 0, onaylandi: counts.onaylandi ?? 0, reddedildi: counts.reddedildi ?? 0 },
});

const lineOut = (r) => ({
  id: Number(r.id), rowNo: r.row_no, rawCode: r.raw_code, rawName: r.raw_name, rawQty: r.raw_qty,
  countedKg: r.counted_kg, matchedStockCode: r.matched_stock_code, matchedMaterialKey: r.matched_material_key,
  matchedName: r.matched_name, matchStatus: r.match_status, candidateCount: r.candidate_count,
  knownKg: r.known_kg, knownAt: r.known_at == null ? null : Number(r.known_at), diffKg: r.diff_kg,
  status: r.status, decidedAt: r.decided_at == null ? null : Number(r.decided_at), decidedBy: r.decided_by,
  sent: {
    status: r.sent_status, at: r.sent_at == null ? null : Number(r.sent_at), by: r.sent_by,
    evrakSeri: r.sent_evrak_seri, evrakSira: r.sent_evrak_sira, error: r.sent_error,
  },
});

export class StockCount {
  /** @param {{planning: import('./planning.js').Planning}} deps */
  constructor({ planning }) {
    this.planning = planning;
    this.db = planning.db.db; // ayni sqlite baglantisi
    this.db.exec(SCHEMA);
  }

  /** Tek bir (zaten temizlenmiş) kodu `material_stock`'ta TEK, GERÇEKTEN eşleşen satıra bağlamayı dener (tam kod, yoksa materialKey). */
  #matchCode(code, depotNo) {
    const exact = this.planning.db.getMaterialStockByCode(code, depotNo);
    if (exact) return { status: 'tam', match: exact, candidateCount: 1 };
    const mk = materialKey(code);
    const candidates = this.planning.db.listMaterialStockByKey(mk, depotNo);
    if (candidates.length === 1) return { status: 'tam', match: candidates[0], candidateCount: 1 };
    if (candidates.length > 1) return { status: 'belirsiz', match: null, candidateCount: candidates.length };
    return { status: 'yok', match: null, candidateCount: 0 };
  }

  /**
   * Bir ham kodu `material_stock`'ta eşleşen satıra bağlar — HER ZAMAN sayımın yapıldığı `depotNo` ile (Mikro depo
   * bazında tutuyor, bkz. CLAUDE.md "Hammadde depo stoğu - canlı MikroAPI okuma"): başka bir depodaki bilinen
   * miktar bu sayımla KARIŞTIRILMAZ. Önce TAM ham koda bakılır; bulunamazsa ve kodun sonunda sayımın kendi
   * "(1M)"/"(2M)" gibi bir DEPOLAMA BİRİMİ notu varsa (2026-12-01, kullanıcı bulgusu: uzun çubuk/bobin kesilip
   * 1 metrelik parçalara bölünüp depolanıyor ama Mikro'da AYNI stok kodu — kg hesabı da zaten bölünmemiş tam
   * miktar üzerinden yapılmış) bu not atılıp TEKRAR denenir. Mikro'da gerçekten "(1M)" ekli bir kod olsaydı (yok,
   * ama teorik olarak) ilk deneme zaten onu bulurdu — ikinci deneme yalnız BİRİNCİSİ "yok" dönerse çalışır.
   */
  #resolve(rawCode, depotNo) {
    const code = cleanCode(rawCode ?? '').trim();
    if (code === '') return { status: 'yok', match: null, candidateCount: 0 };
    const direct = this.#matchCode(code, depotNo);
    if (direct.status !== 'yok') return direct;
    const stripped = stripStorageUnitSuffix(code);
    if (stripped !== '' && stripped !== code) {
      const viaSuffix = this.#matchCode(stripped, depotNo);
      if (viaSuffix.status !== 'yok') return viaSuffix;
    }
    return { status: 'yok', match: null, candidateCount: 0 };
  }

  #insertBatch({ filename, depotNo, depotName, note, by, now }) {
    return Number(this.db.prepare(
      'INSERT INTO stock_count_batches (filename, depot_no, depot_name, note, created_at, created_by) VALUES (?,?,?,?,?,?)',
    ).run(filename ?? null, depotNo, depotName ?? null, note ?? null, now, by ?? null).lastInsertRowid);
  }

  #insertLine(batchId, rowNo, depotNo, { rawCode, rawName, rawQty }) {
    const countedKg = countedKgFromXlsx(rawQty);
    const r = this.#resolve(rawCode, depotNo);
    const knownKg = r.match?.onHandKg ?? null;
    const diffKg = countedKg != null && knownKg != null ? round(countedKg - knownKg, 3) : null;
    this.db.prepare(
      `INSERT INTO stock_count_lines (batch_id, row_no, raw_code, raw_name, raw_qty, counted_kg,
          matched_stock_code, matched_material_key, matched_name, match_status, candidate_count, known_kg, known_at, diff_kg)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      batchId, rowNo, rawCode || null, rawName || null, rawQty == null ? null : String(rawQty), countedKg,
      r.match?.stockCode ?? null, r.match ? materialKey(r.match.stockCode) : null, r.match?.name ?? rawName ?? null,
      r.status, r.candidateCount, knownKg, r.match?.updatedAt ?? null, diffKg,
    );
  }

  /**
   * Fiziksel sayım Excel'ini taslak satırlara çevirir. Mikro'ya HİÇBİR ŞEY YAZILMAZ (yalnız taslak).
   * @param {Buffer} buffer @param {{filename?, depotNo, depotName?, note?, by?, now?}} opts `depotNo` ZORUNLU
   *   (sayımın fiilen yapıldığı depo — `depotName` yalnız görüntü içindir, Mikro çağrısında kullanılmaz).
   */
  importXlsx(buffer, { filename = null, depotNo, depotName = null, note = null, by = null, now = Date.now() } = {}) {
    const dep = Number(depotNo);
    if (!Number.isInteger(dep) || dep <= 0) throw new PlanningError('Depo seçilmeli.', 400, 'bad-depot');
    let book;
    try { book = readXlsx(buffer); } catch (err) { throw err instanceof XlsxError ? new PlanningError(err.message) : err; }
    let sheet = null; let found = null;
    for (const s of book.sheets) { const f = findStockCountHeader(s.rows); if (f) { sheet = s; found = f; break; } }
    if (!found) {
      throw new PlanningError(
        'Bu dosyada hammadde kodu ve sayılan miktar (kg) sütunları bulunamadı (beklenen başlıklar: "Stok Kodu"/"Hammadde Kodu" ve "Sayılan Miktar"/"Miktar"/"Hesabı"; "ADET" kabul edilmez, o çubuk/parça sayısıdır, kg değil).',
      );
    }

    const batchId = this.#insertBatch({ filename, depotNo: dep, depotName, note, by, now });
    let rowNo = 0;
    for (let r = found.headerRow + 1; r < sheet.rows.length; r += 1) {
      const row = sheet.rows[r] ?? [];
      const rawCode = String(row[found.codeCol] ?? '').trim();
      const rawName = found.nameCol >= 0 ? String(row[found.nameCol] ?? '').trim() : '';
      const rawQty = row[found.qtyCol];
      const rawQtyEmpty = rawQty === undefined || rawQty === null || String(rawQty).trim() === '';
      if (!rawCode && rawQtyEmpty) continue; // tamamen bos satir
      if (headerKey(rawCode) === TOTAL_ROW_KEY) continue; // sayfanin sonundaki "Toplam" ozet satiri
      rowNo += 1;
      this.#insertLine(batchId, rowNo, dep, { rawCode, rawName, rawQty });
    }
    return this.getBatch(batchId);
  }

  listBatches({ limit = 50 } = {}) {
    const rows = this.db.prepare('SELECT * FROM stock_count_batches ORDER BY id DESC LIMIT ?').all(Math.min(Math.max(1, Number(limit) || 50), 200));
    return rows.map((b) => {
      const counts = this.db.prepare('SELECT status, COUNT(*) AS n FROM stock_count_lines WHERE batch_id = ? GROUP BY status').all(b.id);
      return batchOut(b, Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])));
    });
  }

  getBatch(id) {
    const b = this.db.prepare('SELECT * FROM stock_count_batches WHERE id = ?').get(Number(id));
    if (!b) throw new PlanningError('Sayım bulunamadı.', 404);
    const lines = this.db.prepare('SELECT * FROM stock_count_lines WHERE batch_id = ? ORDER BY row_no').all(b.id).map(lineOut);
    const counts = { bekliyor: 0, onaylandi: 0, reddedildi: 0 };
    for (const l of lines) counts[l.status] += 1;
    return { ...batchOut(b, counts), lines };
  }

  /**
   * Yanlış/eski bir sayım dosyasını (ör. HESABI/ADET sütun karışıklığıyla yüklenmiş, 2026-12-01 bulgusu) tamamen
   * siler — kullanıcı isteği: "eski sayımları silebilmek için bir şey koyalım". `material_quarantine.js#delete`
   * ile AYNI ilke: bu dosyadan Mikro'ya GERÇEKTEN gönderilmiş (`sent_status='gonderildi'`) bir satır varsa silinmez
   * (o satır, Mikro'daki o stok hareketinin tek takip yeridir) — önce onlar yeniden kontrol edilmeli. Hiç gönderim
   * yoksa (ki Sayım'ın kendisi tamamen taslak olduğu için normal durum budur) hem satırlar hem dosya kaydı silinir.
   */
  deleteBatch(id) {
    const b = this.db.prepare('SELECT id FROM stock_count_batches WHERE id = ?').get(Number(id));
    if (!b) throw new PlanningError('Sayım bulunamadı.', 404);
    const sent = Number(this.db.prepare("SELECT COUNT(*) AS n FROM stock_count_lines WHERE batch_id = ? AND sent_status = 'gonderildi'").get(b.id).n);
    if (sent > 0) throw new PlanningError(`Bu sayımda Mikro'ya GÖNDERİLMİŞ ${sent} satır var — silinemez (Mikro'daki o hareketlerin tek takip yeri burasıdır).`, 409, 'has-sent-lines');
    this.db.prepare('DELETE FROM stock_count_lines WHERE batch_id = ?').run(b.id);
    this.db.prepare('DELETE FROM stock_count_batches WHERE id = ?').run(b.id);
    return { ok: true };
  }

  #getLineRow(id) {
    const r = this.db.prepare('SELECT * FROM stock_count_lines WHERE id = ?').get(Number(id));
    if (!r) throw new PlanningError('Satır bulunamadı.', 404);
    return r;
  }

  /**
   * Bekleyen bir satırı düzeltir: sayılan kg ve/veya elle bir Mikro stok koduna bağlama (eşleşmemiş/belirsiz
   * satırlar için). `stockCode` verilirse `material_stock`'ta KAYITLI olmalı (yoksa bilinen taban da yok demektir
   * — önce "Kaynak dosyadan yenile" gerekir); boş string verilirse eşleme temizlenir.
   */
  updateLine(id, { countedKg, stockCode } = {}) {
    const r = this.#getLineRow(id);
    if (r.status !== 'bekliyor') throw new PlanningError('Karara bağlanmış bir satır düzenlenemez.', 409);
    let nextCountedKg = r.counted_kg;
    if (countedKg !== undefined) {
      if (countedKg === null || String(countedKg).trim() === '') nextCountedKg = null;
      else {
        const n = Number(String(countedKg).replace(',', '.'));
        if (!Number.isFinite(n) || n < 0 || n > 100_000) throw new PlanningError('Sayılan miktar 0 ile 100.000 kg arasında bir sayı olmalı.');
        nextCountedKg = round(n, 3);
      }
    }
    let matchedStockCode = r.matched_stock_code; let matchedMaterialKey = r.matched_material_key; let matchedName = r.matched_name;
    let matchStatus = r.match_status; let candidateCount = r.candidate_count; let knownKg = r.known_kg; let knownAt = r.known_at;
    if (stockCode !== undefined) {
      if (stockCode) {
        const batchDepotNo = this.db.prepare('SELECT depot_no FROM stock_count_batches WHERE id = ?').get(r.batch_id).depot_no;
        const s = this.planning.db.getMaterialStockByCode(cleanCode(stockCode).trim(), batchDepotNo);
        if (!s) throw new PlanningError(`Depo stoğunda bu kodla (bu sayımın deposunda) kayıt yok: ${stockCode} (önce "Mikro'dan yenile" ya da "Kaynak dosyadan yenile" ile tazeleyin).`, 404);
        matchedStockCode = s.stockCode; matchedMaterialKey = materialKey(s.stockCode); matchedName = s.name;
        matchStatus = 'tam'; candidateCount = 1; knownKg = s.onHandKg; knownAt = s.updatedAt;
      } else {
        matchedStockCode = null; matchedMaterialKey = null; matchedName = null; matchStatus = 'yok'; candidateCount = 0; knownKg = null; knownAt = null;
      }
    }
    const diffKg = nextCountedKg != null && knownKg != null ? round(nextCountedKg - knownKg, 3) : null;
    this.db.prepare(
      `UPDATE stock_count_lines SET counted_kg=?, matched_stock_code=?, matched_material_key=?, matched_name=?,
          match_status=?, candidate_count=?, known_kg=?, known_at=?, diff_kg=? WHERE id=?`,
    ).run(nextCountedKg, matchedStockCode, matchedMaterialKey, matchedName, matchStatus, candidateCount, knownKg, knownAt, diffKg, id);
    return lineOut(this.db.prepare('SELECT * FROM stock_count_lines WHERE id = ?').get(id));
  }

  /** Eşleşmeyen (`matchStatus !== 'tam'`) ya da belirsiz bir satır elle düzeltilip onaylanabilir (`incoming-orders.js#approveLine` ile AYNI ilke). */
  approveLine(id, { stockCode = null, by = null, now = Date.now() } = {}) {
    const r = this.#getLineRow(id);
    if (r.status !== 'bekliyor') throw new PlanningError('Bu satır zaten karara bağlanmış.', 409);
    let matchedStockCode = r.matched_stock_code;
    if (stockCode) matchedStockCode = this.updateLine(id, { stockCode }).matchedStockCode;
    if (!matchedStockCode) throw new PlanningError('Önce bir hammadde (Mikro stok kodu) eşleştirin.', 400, 'no-match');
    this.db.prepare("UPDATE stock_count_lines SET status='onaylandi', decided_at=?, decided_by=? WHERE id=?").run(now, by, id);
    return lineOut(this.db.prepare('SELECT * FROM stock_count_lines WHERE id = ?').get(id));
  }

  rejectLine(id, { by = null, now = Date.now() } = {}) {
    const r = this.#getLineRow(id);
    if (r.status !== 'bekliyor') throw new PlanningError('Bu satır zaten karara bağlanmış.', 409);
    this.db.prepare("UPDATE stock_count_lines SET status='reddedildi', decided_at=?, decided_by=? WHERE id=?").run(now, by, id);
    return lineOut(this.db.prepare('SELECT * FROM stock_count_lines WHERE id = ?').get(id));
  }

  /** Tam eşleşen (`match_status='tam'`) TÜM bekleyen satırları toplu onaylar (`incoming-orders.js`'in "stok koduyla birebir onayla"sıyla AYNI ilke). */
  approveMatched(batchId, { by = null, now = Date.now() } = {}) {
    const rows = this.db.prepare("SELECT id FROM stock_count_lines WHERE batch_id = ? AND status = 'bekliyor' AND match_status = 'tam'").all(Number(batchId));
    for (const r of rows) this.db.prepare("UPDATE stock_count_lines SET status='onaylandi', decided_at=?, decided_by=? WHERE id=?").run(now, by, r.id);
    return { approved: rows.length };
  }

  /** Onaylı bir satır için gönderilecek stok virman fişinin tam gövdesini kurar — GÖNDERMEZ. Satırın durumu/eşleşmesi/farkı geçersizse hata fırlatır. */
  #previewFor(r) {
    if (r.status !== 'onaylandi') throw new PlanningError('Yalnız onaylanmış bir satır için Mikro işlemi yapılabilir.', 409);
    if (!r.matched_stock_code) throw new PlanningError('Bu satır bir Mikro stok koduna eşli değil.', 400, 'no-match');
    if (r.diff_kg == null) {
      throw new PlanningError('Bilinen depo stoğu yok, fark hesaplanamıyor: önce "Mikro\'dan yenile" ya da "Kaynak dosyadan yenile" ile tazeleyin ya da bilinen stoğu elle girin.', 400, 'no-baseline');
    }
    if (r.diff_kg === 0) throw new PlanningError('Fark yok: gönderilecek bir şey bulunmuyor.', 400, 'no-diff');
    const batch = this.db.prepare('SELECT * FROM stock_count_batches WHERE id = ?').get(r.batch_id);
    const direction = r.diff_kg > 0 ? 'giren' : 'cikan';
    return this.planning.mikroStock.previewVirman({
      depotNo: batch.depot_no, direction, stockCode: r.matched_stock_code, kg: Math.abs(r.diff_kg),
      note: `Depo sayımı #${batch.id}/${r.row_no}${batch.note ? `: ${batch.note}` : ''}`,
    });
  }

  /** Gönderilecek gövdeyi GÖNDERMEDEN gösterir (ekranda "Önizle"). */
  previewLine(id) { return this.#previewFor(this.#getLineRow(id)); }

  /**
   * Onaylı bir satırın farkını Mikro'ya stok virman fişiyle yazar (`mikroStock.previewVirman`/`send`, hammaddenin
   * kendi kanıtlı yazma yolu). Başarıdan hemen sonra `material_stock`'u sayılan değere günceller (Depo stoğu
   * sekmesi bir sonraki Kaynak dosyası yenilemesini beklemeden GÜNCEL kg'ı gösterir).
   */
  async sendLine(id, { by = null, now = Date.now() } = {}) {
    const r = this.#getLineRow(id);
    if (r.sent_status === 'gonderildi') throw new PlanningError('Bu satır zaten Mikro\'ya gönderildi.', 409, 'already-sent');
    const preview = this.#previewFor(r);
    if (!preview.writeEnabled) {
      const msg = 'Mikro yazma şu an kapalı (yönetici ile birlikte doğrulanıp MIKRO_WRITE_ENABLED açılmadan hiçbir şey Mikro\'ya gönderilmez).';
      this.db.prepare('UPDATE stock_count_lines SET sent_status=?, sent_error=?, sent_at=?, sent_by=? WHERE id=?').run('basarisiz', msg, now, by, id);
      throw new PlanningError(msg, 409, 'mikro-write-disabled');
    }
    try {
      const result = await this.planning.mikroStock.send(preview);
      const evrak = result?.Data?.list?.[0] ?? {};
      this.db.prepare(
        'UPDATE stock_count_lines SET sent_status=?, sent_evrak_seri=?, sent_evrak_sira=?, sent_error=NULL, sent_at=?, sent_by=? WHERE id=?',
      ).run('gonderildi', evrak.evrakno_seri ?? null, evrak.evrakno_sira ?? null, now, by, id);
      const batchDepotNo = this.db.prepare('SELECT depot_no FROM stock_count_batches WHERE id = ?').get(r.batch_id).depot_no;
      this.planning.db.setMaterialStockOnHand(r.matched_stock_code, batchDepotNo, { materialKey: r.matched_material_key, name: r.matched_name }, r.counted_kg, { now });
    } catch (err) {
      this.db.prepare('UPDATE stock_count_lines SET sent_status=?, sent_error=?, sent_at=?, sent_by=? WHERE id=?').run('basarisiz', err.message, now, by, id);
      throw err;
    }
    return lineOut(this.db.prepare('SELECT * FROM stock_count_lines WHERE id = ?').get(id));
  }

  /**
   * Onaylı, farkı olan ve henüz gönderilmemiş TÜM satırları SIRAYLA gönderir (her biri AYRI bir Mikro çağrısı —
   * farklı stok kodu/yön/kg taşıdığı için siparişteki "tek evrakta çok kalem" gibi BİRLEŞTİRİLEMEZ, bkz.
   * mikro-order.js'in aksine mikro-stock.js tek satırlık). Bir satırın başarısız olması diğerlerini DURDURMAZ;
   * sonuç satır başına raporlanır.
   */
  async sendAll(batchId, { by = null, now = Date.now() } = {}) {
    const rows = this.db.prepare(
      "SELECT id FROM stock_count_lines WHERE batch_id = ? AND status = 'onaylandi' AND sent_status != 'gonderildi' AND diff_kg IS NOT NULL AND diff_kg != 0 ORDER BY row_no",
    ).all(Number(batchId));
    const results = [];
    for (const r of rows) {
      try { await this.sendLine(r.id, { by, now: Date.now() }); results.push({ id: r.id, ok: true }); }
      catch (err) { results.push({ id: r.id, ok: false, error: err.message }); }
    }
    return { sent: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, results };
  }
}
