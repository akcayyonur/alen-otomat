/**
 * "Sayım sonrası yakalama" panelinin (Planning#materialCatchUp, planning.js) GÖNDERİM TAKİBİ (kullanıcı isteği,
 * 2026-12-15): panel kendisi SAF bir hesaptır ("Mikro'ya hiçbir şey yazmaz", bkz. materialCatchUp'ın doc-yorumu) —
 * ama "Virman fişi kes (Mikro)…" düğmesi her tıklandığında GERÇEKTEN Mikro'ya yazıyordu ve bu gönderim HİÇBİR YERE
 * kaydedilmiyordu. Kullanıcı somut bir senaryoyla sordu: *"75 hammaddeden 20'sini gönderdim, kalan 10'u sonra
 * göndereceğim — sistem hangi 20'yi gönderdiğimi hatırlayacak mı yoksa hepsi tekrar mı çıkacak?"* Cevap o ana
 * kadar HAYIR'dı: ekran her "Hesapla"da aynı GROSS kg'ı gösteriyordu, gönderilen bir hammaddeyi yanlışlıkla
 * ikinci kez göndermek Mikro'da sarfiyatı İKİ KEZ kaydederdi (gerçek, hatalı bir muhasebe kaydı).
 *
 * Çözüm: `product-depot.js`/`quarantine-depot.js`'in AYNI ledger deseni — her GERÇEK Mikro deneme (başarılı/
 * başarısız) kalıcı bir satır olarak kaydedilir, `materialCatchUp()` bu toplamı GROSS kg'dan DÜŞEREK
 * `remainingKg`'ı hesaplar. "Virman fişi kes…" düğmesi artık `remainingKg > 0` iken görünür ve `remainingKg`'ı
 * önceden doldurur; tamamı gönderilince düğme kaybolup "✓ gönderildi" rozeti çıkar.
 *
 * **Kayıt (cutoffMs, materialKey) İKİLİSİNE göredir, materialKey TEK BAŞINA DEĞİL:** "sayım anı" değişince (yeni
 * bir fiziksel sayım, farklı bir cutoff) önceki round'un gönderim geçmişi YENİ hesaba KARIŞMAZ — her cutoff kendi
 * gönderim defterini tutar, bu bilinçli bir tasarım kararı (aksi halde ESKİ bir round'da gönderilmiş kg, YENİ bir
 * sayımın farklı bir üretim penceresi için hesapladığı "kg"dan yanlışlıkla düşülürdü).
 *
 * `previewVirman`/`send` (mikro-stock.js) AYNEN kullanılır — yeni bir Mikro yazma mekanizması İCAT EDİLMEDİ, yalnız
 * YÖN her zaman 'cikan' (sarfiyat) ve DEPO her zaman `MERKEZ_DEPO_NO` (panel zaten yalnız Merkez'i karşılaştırıyor,
 * admin'in başka bir depo seçmesine gerek/izin YOK — bilinçli, genel "Depolar arası sevkiyat/Sarfiyat fişi kes"
 * düğmeleri (serbest depo/yön seçimi) HÂLÂ AYRI ve DEĞİŞMEDİ, bu yalnız catch-up panelinin kendi düğmesi).
 */
import { PlanningError } from './errors.js';
import { materialKey } from './material.js';
import { MERKEZ_DEPO_NO } from './product-depot.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS material_catchup_sends (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  cutoff_ms    INTEGER NOT NULL,
  material_key TEXT    NOT NULL,
  material     TEXT    NOT NULL,
  kg           REAL    NOT NULL,
  status       TEXT    NOT NULL,   -- 'basarili' | 'basarisiz'
  evrak_seri   TEXT,
  evrak_sira   TEXT,
  error        TEXT,
  at           INTEGER NOT NULL,
  by_user      TEXT
);
CREATE INDEX IF NOT EXISTS idx_material_catchup_sends ON material_catchup_sends (cutoff_ms, material_key);
`;

/** `sent_material`: iş emrinin NOMİNAL hammaddesi yerine farklı/ikame bir kodla gönderildiyse (2026-12-15,
 * kullanıcının "hammadde değiştirip gönderdik ama sistemde görünmüyordu" bulgusu) GERÇEKTEN Mikro'ya giden kod
 * burada tutulur; `material`/`material_key` HER ZAMAN satırın (nominal) hammaddesi olarak kalır — böylece
 * `sentKgFor(cutoffMs, materialKey)` değişmeden doğru çalışmaya devam eder, yalnız görüntü için ek bilgi taşınır. */
const migrate = (db) => {
  const have = new Set(db.prepare('PRAGMA table_info(material_catchup_sends)').all().map((c) => c.name));
  if (!have.has('sent_material')) db.exec('ALTER TABLE material_catchup_sends ADD COLUMN sent_material TEXT');
};

const rowOut = (r) => ({
  id: Number(r.id), cutoffMs: Number(r.cutoff_ms), materialKey: r.material_key, material: r.material, kg: Number(r.kg),
  status: r.status, evrakSeri: r.evrak_seri, evrakSira: r.evrak_sira, sentMaterial: r.sent_material ?? null, error: r.error,
  at: Number(r.at), by: r.by_user,
});

export class MaterialCatchupSends {
  /** (cutoffMs, materialKey) başına eşzamanlı gönderimi engeller — `product-depot.js`'in `#busy` deseniyle AYNI
   * gerekçe: `kg` senkron hesaplanır, iki eşzamanlı tıklama aynı (eski) `sentKgFor`'u görüp aynı delta'yı iki kez
   * gönderebilirdi. */
  #busy = new Set();

  /** @param {{planning: import('./planning.js').Planning}} deps */
  constructor({ planning }) {
    this.planning = planning;
    this.db = planning.db.db;
    this.db.exec(SCHEMA);
    migrate(this.db);
  }

  #history(cutoffMs, key) {
    return this.db.prepare('SELECT * FROM material_catchup_sends WHERE cutoff_ms = ? AND material_key = ? ORDER BY id').all(cutoffMs, key).map(rowOut);
  }

  #insert({ cutoffMs, materialKey: key, material, sentMaterial = null, kg, status, evrakSeri = null, evrakSira = null, error = null, by, now }) {
    this.db.prepare(
      `INSERT INTO material_catchup_sends (cutoff_ms, material_key, material, sent_material, kg, status, evrak_seri, evrak_sira, error, at, by_user)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(cutoffMs, key, material, sentMaterial, kg, status, evrakSeri, evrakSira, error, now, by ?? null);
  }

  /** Bu (cutoffMs, materialKey) için şimdiye kadar BAŞARIYLA gönderilmiş toplam kg. `materialCatchUp()`'ın
   * `remainingKg = max(0, kg - sentKgFor(...))` hesabında kullanılır. */
  sentKgFor(cutoffMs, key) {
    return this.#history(cutoffMs, key).filter((r) => r.status === 'basarili').reduce((s, r) => s + r.kg, 0);
  }

  /** Bu (cutoffMs, materialKey) için BAŞARIYLA gönderilmiş ama nominal koddan FARKLI/ikame olan gerçek
   * stok kodlarının tekil listesi (`sent_material IS NOT NULL`). Ekranda "XYU19.00 → XYU18.00" göstermek için. */
  sentMaterialsFor(cutoffMs, key) {
    return [...new Set(this.#history(cutoffMs, key).filter((r) => r.status === 'basarili' && r.sentMaterial).map((r) => r.sentMaterial))];
  }

  statusFor(cutoffMs, key) {
    const history = this.#history(cutoffMs, key);
    return { history, sentKg: history.filter((r) => r.status === 'basarili').reduce((s, r) => s + r.kg, 0) };
  }

  /**
   * Sayfanın "Sayım anı" alanı ESKİDEN sayfa yenilemede sıfırlanıyordu (2026-12-15'te ayrıca düzeltildi,
   * `dashboard/planning-material.js` `CATCHUP_CUTOFF_KEY`) — o düzeltmeden ÖNCE kullanıcı AYNI fiziksel sayım
   * için farklı zamanlarda (ör. "01.12.2026 12:01" ve "01.12.2026 15:07") girip göndermiş olabilir; bu iki saat
   * bu tablonun gözünde TAMAMEN BAĞIMSIZ iki defterdir (bkz. dosya başı "`(cutoffMs, materialKey)` İKİLİSİNE
   * göredir" notu) — aynı hammadde HER İKİSİNDE de ayrı ayrı gönderilmiş olabilir, "Kalan (kg)" hiçbirinde doğru
   * toplamı göstermez. Bu fonksiyon SAF bir SQL re-key'dir (`UPDATE ... SET cutoff_ms`) — Mikro'ya HİÇBİR İSTEK
   * GİTMEZ, yalnız bizim kendi iç defterimizdeki eski satırlar `toCutoffMs`'e taşınır; `fromCutoffMs`'in gönderim
   * geçmişi ARTIK `toCutoffMs` altında görünür (toplanır, üzerine yazılmaz — aynı hammadde ikisinde de
   * gönderilmişse ikisinin TOPLAMI `toCutoffMs`'te görünür). Geri dönüşsüz DEĞİL (tekrar ters yönde çağrılabilir)
   * ama kayıtların `cutoff_ms`'i kalıcı değişir — bilinçli, admin'in açıkça onayladığı bir işlem.
   * @returns {{movedRows: number, materials: string[]}} taşınan satır sayısı ve etkilenen hammadde kodları (tekil)
   */
  mergeCutoff(fromCutoffMs, toCutoffMs) {
    const from = Number(fromCutoffMs);
    const to = Number(toCutoffMs);
    if (!Number.isFinite(from) || from <= 0) throw new PlanningError('Geçerli bir kaynak sayım anı (fromCutoffMs) gerekli.', 400);
    if (!Number.isFinite(to) || to <= 0) throw new PlanningError('Geçerli bir hedef sayım anı (toCutoffMs) gerekli.', 400);
    if (from === to) throw new PlanningError('Kaynak ve hedef sayım anı aynı olamaz.', 400);
    const rows = this.db.prepare('SELECT DISTINCT material FROM material_catchup_sends WHERE cutoff_ms = ?').all(from);
    const result = this.db.prepare('UPDATE material_catchup_sends SET cutoff_ms = ? WHERE cutoff_ms = ?').run(to, from);
    return { movedRows: result.changes, materials: rows.map((r) => r.material) };
  }

  /**
   * Catch-up panelindeki bir hammadde satırı için sarfiyat (virman, ÇIKAN) fişi gönderir ve DENEMEYİ (başarılı ya
   * da başarısız) kalıcı olarak kaydeder — `product-depot.js`'in `#send()`'iyle AYNI iskelet (guard'lar try/catch
   * DIŞINDA: kapalı-kapı reddi ledger'a hiç yazılmaz, yalnız GERÇEK bir Mikro denemesi yazılır).
   *
   * `actualMaterial` (isteğe bağlı, 2026-12-15): üretimde nominal hammadde yerine FARKLI/ikame bir kod
   * kullanıldıysa (iş emrine hiç yazılmamış bir alternatif hammadde), Mikro'ya GERÇEK kodu göndermek için kullanılır
   * — `material` (satırın nominal kodu, ledger'ın anahtarı) DEĞİŞMEZ, yalnız Mikro'ya `actualMaterial` gider ve
   * kayıtta `sentMaterial` olarak görünür ("XYU19.00 → XYU18.00" gibi). Boş/aynıysa davranış eskisi gibidir.
   * @param {{cutoffMs: number, material: string, kg: number, note?: string, actualMaterial?: string}} input
   */
  async sendVirman({ cutoffMs, material, kg, note, actualMaterial } = {}, { by = null, now = Date.now() } = {}) {
    const cutoff = Number(cutoffMs);
    if (!Number.isFinite(cutoff) || cutoff <= 0) throw new PlanningError('Geçerli bir sayım anı (cutoffMs) gerekli.', 400);
    const amount = Number(kg);
    if (!Number.isFinite(amount) || amount <= 0) throw new PlanningError('Kilo 0\'dan büyük bir sayı olmalı.', 400);
    const key = materialKey(material);
    if (!key) throw new PlanningError('Hammadde kodu gerekli.', 400);
    const sendCode = actualMaterial && String(actualMaterial).trim() ? String(actualMaterial).trim() : material;
    const sentMaterial = sendCode !== material ? sendCode : null;

    const preview = this.planning.mikroStock.previewVirman({ depotNo: MERKEZ_DEPO_NO, stockCode: sendCode, kg: amount, direction: 'cikan', note });
    if (!preview.writeEnabled) {
      throw new PlanningError(
        'Mikro yazma şu an kapalı (inceleme/onay aşaması ya da ağ dışı): yönetici ile birlikte doğrulanıp MIKRO_WRITE_ENABLED açılmadan hiçbir şey Mikro\'ya gönderilmez.',
        409, 'mikro-write-disabled',
      );
    }
    const busyKey = `${cutoff}|${key}`;
    if (this.#busy.has(busyKey)) throw new PlanningError('Bu hammadde için gönderim zaten sürüyor, bitmesini bekleyin.', 409, 'busy');
    this.#busy.add(busyKey);
    try {
      const result = await this.planning.mikroStock.send(preview);
      const evrak = result?.Data?.list?.[0] ?? {};
      this.#insert({ cutoffMs: cutoff, materialKey: key, material, sentMaterial, kg: amount, status: 'basarili', evrakSeri: evrak.evrakno_seri ?? null, evrakSira: evrak.evrakno_sira ?? null, by, now });
      return this.statusFor(cutoff, key);
    } catch (err) {
      this.#insert({ cutoffMs: cutoff, materialKey: key, material, sentMaterial, kg: amount, status: 'basarisiz', error: err.message, by, now });
      throw err;
    } finally {
      this.#busy.delete(busyKey);
    }
  }

  /**
   * Geçmişte GERÇEKTEN gönderilmiş ama bu (hedef) cutoff'un defterine hiç yazılmamış virman kayıtlarını bulur
   * (2026-12-15, kullanıcı bulgusu): iki ayrı sebepten olabilir — (a) aynı hammadde ama FARKLI bir "sayım anı"
   * altında gönderilmiş (eski `mergeCutoff` senaryosu), (b) nominal hammadde yerine İKAME bir kodla gönderilmiş
   * (yukarıdaki `actualMaterial` senaryosunun GEÇMİŞE dönük hâli — o alan eklenmeden ÖNCE elle değiştirilerek
   * gönderilmiş kayıtlar). İkisi de AYNI şekilde ele alınır: "bu HEDEF cutoff'ta henüz kayıtlı olmayan gerçek bir
   * Mikro gönderimi var mı, kalan kg'ı tutan bir satırla eşleşiyor mu?"
   *
   * **Eşleştirme yalnız kg'a göre** (kullanıcının kendi sözü: "kilolar belli hepsi birbirinden farklı") — kullanıcı
   * tarih aralığı istemedi ("2 gündür virman kesiyoruz... CNCT'den öncesinde bir şey yoktu zaten"), bu yüzden TÜM
   * CNCT (ÇIKAN) kayıtları taranır, tarih filtresi YOK. **Asla tahmin etmez:** bir gönderim birden fazla satırın
   * kalanına (ya da bir satırın kalanı birden fazla gönderime) eşit kg'da denk geliyorsa `candidates`'e KONMAZ,
   * ayrı `ambiguousSends`/`ambiguousRows` listelerinde bilgi olarak döner — yalnız TEK bir aday varsa önerilir.
   * @returns {Promise<{cutoffMs: number, candidates: object[], ambiguousSends: object[], ambiguousRows: object[]}>}
   */
  async findUnmatchedSends(cutoffMs, { now = Date.now() } = {}) {
    const cutoff = Number(cutoffMs);
    if (!Number.isFinite(cutoff) || cutoff <= 0) throw new PlanningError('Geçerli bir sayım anı (cutoffMs) gerekli.', 400);
    const client = this.planning.mikroStock.client;
    if (!client.configured()) throw new PlanningError('MikroAPI yapılandırılmadı (ortam değişkenleri eksik).', 409, 'mikro-not-configured');

    const mikroRows = await client.sqlQuery(
      `SELECT RTRIM(sth_stok_kod) AS stok_kod, sth_miktar, sth_evrakno_seri, sth_evrakno_sira, sth_create_date
       FROM STOK_HAREKETLERI WHERE sth_evrakno_seri = 'CNCT' AND sth_evraktip = 6 AND sth_tip = 1 AND sth_cikis_depo_no = ${MERKEZ_DEPO_NO} AND sth_iptal = 0 ORDER BY sth_create_date`,
    );
    const claimedAtTarget = new Set(
      this.db.prepare(
        `SELECT evrak_seri, evrak_sira FROM material_catchup_sends
         WHERE cutoff_ms = ? AND status = 'basarili' AND evrak_seri IS NOT NULL AND evrak_sira IS NOT NULL`,
      ).all(cutoff).map((r) => `${r.evrak_seri}|${r.evrak_sira}`),
    );
    const unclaimed = mikroRows
      .map((r) => ({
        material: String(r.stok_kod).trim(), kg: Number(r.sth_miktar),
        evrakSeri: String(r.sth_evrakno_seri), evrakSira: String(r.sth_evrakno_sira), at: String(r.sth_create_date),
      }))
      .filter((s) => !claimedAtTarget.has(`${s.evrakSeri}|${s.evrakSira}`));

    const report = this.planning.materialCatchUp({ cutoffMs: cutoff, now });
    const needRows = report.byMaterial.filter((g) => g.remainingKg > 0);

    const EPS = 0.01;
    const rowMatches = needRows
      .map((row) => ({ row, matches: unclaimed.filter((s) => Math.abs(s.kg - row.remainingKg) <= EPS) }))
      .filter((m) => m.matches.length > 0);
    const sendMatches = new Map(
      unclaimed.map((send) => [`${send.evrakSeri}|${send.evrakSira}`, {
        send, matches: needRows.filter((g) => Math.abs(g.remainingKg - send.kg) <= EPS),
      }]).filter(([, m]) => m.matches.length > 0),
    );

    const candidates = [];
    const ambiguousSends = [];
    const ambiguousRows = [];
    const seenAmbiguousSendKeys = new Set();
    for (const { row, matches } of rowMatches) {
      if (matches.length > 1) {
        ambiguousRows.push({ nominalMaterial: row.material, nominalKg: row.remainingKg, candidateSends: matches });
        continue;
      }
      const send = matches[0];
      const sendKey = `${send.evrakSeri}|${send.evrakSira}`;
      const reverse = sendMatches.get(sendKey);
      if (!reverse || reverse.matches.length > 1) {
        if (!seenAmbiguousSendKeys.has(sendKey)) {
          seenAmbiguousSendKeys.add(sendKey);
          ambiguousSends.push({ ...send, candidateMaterials: (reverse?.matches ?? [row]).map((g) => g.material) });
        }
        continue;
      }
      candidates.push({
        nominalMaterial: row.material, nominalKg: row.remainingKg,
        sentMaterial: send.material !== row.material ? send.material : null,
        kg: send.kg, evrakSeri: send.evrakSeri, evrakSira: send.evrakSira, at: send.at,
      });
    }
    return { cutoffMs: cutoff, candidates, ambiguousSends, ambiguousRows };
  }

  /**
   * `findUnmatchedSends`'in ADMİN'İN toplu onayladığı adaylarını deftere yazar — Mikro'ya HİÇBİR YENİ istek
   * GİTMEZ (gönderim zaten GERÇEKTEN olmuş), yalnız bizim ledger'ımıza "bu gerçek gönderim bu satırı karşıladı"
   * diye kalıcı bir satır eklenir. Aynı evrak (cutoff+evrakSeri+evrakSira) BU cutoff'ta zaten kayıtlıysa sessizce
   * ATLANIR (idempotent — iki kez "Onayla"ya basmak zarar vermez, aynı şey ikinci kez eklenmez).
   * @param {{cutoffMs: number, matches: Array<{nominalMaterial: string, kg: number, sentMaterial?: string|null, evrakSeri: string, evrakSira: string}>}} input
   */
  applyReconciliation({ cutoffMs, matches } = {}, { by = null, now = Date.now() } = {}) {
    const cutoff = Number(cutoffMs);
    if (!Number.isFinite(cutoff) || cutoff <= 0) throw new PlanningError('Geçerli bir sayım anı (cutoffMs) gerekli.', 400);
    if (!Array.isArray(matches) || matches.length === 0) throw new PlanningError('Onaylanacak eşleşme listesi (matches) gerekli.', 400);
    let applied = 0;
    let skipped = 0;
    for (const m of matches) {
      const key = materialKey(m.nominalMaterial);
      const kg = Number(m.kg);
      if (!key || !Number.isFinite(kg) || kg <= 0 || !m.evrakSeri || !m.evrakSira) throw new PlanningError('Her eşleşme nominalMaterial, kg, evrakSeri, evrakSira taşımalı.', 400);
      const already = this.db.prepare(
        `SELECT 1 FROM material_catchup_sends WHERE cutoff_ms = ? AND evrak_seri = ? AND evrak_sira = ? AND status = 'basarili'`,
      ).get(cutoff, String(m.evrakSeri), String(m.evrakSira));
      if (already) { skipped += 1; continue; }
      this.#insert({
        cutoffMs: cutoff, materialKey: key, material: m.nominalMaterial,
        sentMaterial: m.sentMaterial && m.sentMaterial !== m.nominalMaterial ? m.sentMaterial : null,
        kg, status: 'basarili', evrakSeri: String(m.evrakSeri), evrakSira: String(m.evrakSira), by, now,
      });
      applied += 1;
    }
    return { applied, skipped };
  }
}
