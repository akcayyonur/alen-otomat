/**
 * Hammadde rezervasyonu — iş emri Mikro'ya otomatik yazar (2026-12-14, kullanıcı isteği: "iş emri açılınca, kullanılan
 * hammadde kadar miktarı direkt rezerv hammaddeye göndersin, yönetici elle transfer yapmasın").
 *
 * Akış: İş emri AÇILINCA (`createWorkOrder`, 'planlandı' durumuna geçer geçmez) hedef adet × brüt gramaj kadar
 * hammadde Merkez (1)'den REZERV HAMMADDE (4)'e GERÇEK bir Mikro "Depolar Arası Sevk Fişi" (`mikroStock.previewTransfer`)
 * ile taşınır. REZERV HAMMADDE 2026-10-29'da G aşaması testi için kullanıcı tarafından Mikro'dan açılmıştı (bkz.
 * CLAUDE.md "G aşaması — GERÇEK ilk yazma denemesi"); bu modül o depoyu artık asıl amacına (ihtiyaç görünürlüğü)
 * kavuşturuyor — yönetici REZERV deposuna doğrudan Mikro'nun kendi ekranından bakınca, planlanmış tüm iş emirlerinin
 * toplam hammadde ihtiyacını GERÇEK bir depo bakiyesi olarak görebilir.
 *
 * STOK YETERSİZSE: aynı gün kullanıcıyla netleşen soru — Mikro depolar arası transfer fişini TAMAMEN REDDEDER
 * ("Stok eksiye düşeceğinden, işlem kabul edilmedi." — bkz. product-depot.js'teki 2026-11-04 kanıtı, AYNI mekanizma).
 * Negatif stok OLUŞTURMAZ, rezervde "sihirle yaratmaz" — temiz bir red, hiçbir şey yazılmaz. Bu yüzden BİLEREK
 * ENGELLEMEYEN (fire-and-forget) tasarım: iş emri HER ZAMAN açılır, Mikro transferi arka planda denenir; başarısız
 * olursa kayıt "başarısız" olarak kalır, iş emri ayrıntısında görünür ve yönetici Merkez'e hammadde girdikten sonra
 * elle "Yeniden dene"yebilir. `product-depot.js`/`quarantine-depot.js`/`material-quarantine.js`'teki AYNI "dene ve
 * logla" deseni.
 *
 * İŞ EMRİ İPTAL EDİLİRSE: hiç üretime başlamadan ('planlandı'dan 'iptal'e) iptal edilirse, başarıyla gönderilmiş
 * kg varsa REZERV (4)'ten Merkez (1)'e TERS transferle GERİ ALINIR — yoksa canlanmayacak bir iş emrinin hammaddesi
 * REZERV'de sonsuza dek kilitli kalır, "ihtiyaç" yanlış büyür. ÜRETİMDEYKEN iptal edilirse (bir miktar üretim
 * GERÇEKLEŞMİŞ olabilir) GERİ ALINMAZ: kısmi tüketim belirsizdir, elle (Hammadde ekranının "Sarfiyat (virman) fişi
 * kes" aracıyla) düzeltilir — iş emri ayrıntısı bu durumda da (hâlâ REZERV'de duran) net kg'ı göstermeye devam eder.
 *
 * `material-reservations.js` (F aşaması)'NDEN AYRI VE BAĞIMSIZ bir mekanizma: F aşaması TAMAMEN YEREL bir
 * bookkeeping'tir (hiç Mikro'ya yazmaz), iş emri ÜRETİME BAŞLAYINCA tetiklenir, Kaynak klasöründen gelen Mikro
 * Excel anlık görüntüsüyle karşılaştırarak "serbest stok" hesaplar. Bu modül ise GERÇEK bir Mikro yazmasıdır, iş
 * emri AÇILINCA tetiklenir. İkisi birbirinin yerine geçmez, ikisi de aynı iş emrinin hammadde alanlarını (farklı
 * anlarda, farklı amaçlarla) okur.
 *
 * BİLİNEN SINIR: hedef adet ya da hammadde kodu sonradan (hâlâ 'planlandı' iken) DÜŞÜRÜLÜRSE kalan fazlalık
 * otomatik geri alınmaz (yalnız ARTARSA "Yeniden dene" ile tamamlanabilir) — admin elle Hammadde ekranından düzeltir.
 *
 * NUMUNE İŞ EMRİ (`isSampleOrder`): Mikro'ya ASLA yazılmaz — açılışta ayırma ve iptalde geri alma hiçbir şey
 * yapmaz, elle "Yeniden dene" 409 `sample-order` verir.
 *
 * GERÇEK Mikro'ya karşı HENÜZ DENENMEDİ (yalnız sentetik istemciyle test edildi) — ilk gerçek deneme yönetici ile
 * birlikte, `MIKRO_WRITE_ENABLED` kapalı kaldığı sürece risksiz.
 */
import { PlanningError } from './errors.js';
import { MERKEZ_DEPO_NO, SAMPLE_ORDER_MESSAGE, isSampleOrder } from './product-depot.js';

/** REZERV HAMMADDE (gerçek, SqlVeriOkuV2 ile salt okuma doğrulandı, CLAUDE.md "G aşaması"): dep_no=4. */
export const REZERV_DEPO_NO = 4;

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS material_depot_transfers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_no      TEXT    NOT NULL,
  kind       TEXT    NOT NULL,   -- 'ayir' (Merkez->Rezerv, is emri acilinca/yeniden denenince) | 'serbest-birak' (Rezerv->Merkez, is emri hic uretime baslamadan iptal edilince)
  stock_code TEXT    NOT NULL,
  kg         REAL    NOT NULL,
  from_depot INTEGER NOT NULL,
  to_depot   INTEGER NOT NULL,
  status     TEXT    NOT NULL,   -- 'basarili' | 'basarisiz'
  evrak_seri TEXT,
  evrak_sira TEXT,
  error      TEXT,
  at         INTEGER NOT NULL,
  by_user    TEXT
);
CREATE INDEX IF NOT EXISTS idx_material_depot_transfers_wo ON material_depot_transfers (wo_no);
`;

const rowOut = (r) => ({
  id: Number(r.id), kind: r.kind, stockCode: r.stock_code, kg: Number(r.kg), fromDepot: Number(r.from_depot), toDepot: Number(r.to_depot),
  status: r.status, evrakSeri: r.evrak_seri, evrakSira: r.evrak_sira, error: r.error, at: Number(r.at), by: r.by_user,
});

export class MaterialDepot {
  /** @param {{planning: import('./planning.js').Planning}} deps */
  constructor({ planning }) {
    this.planning = planning;
    this.db = planning.db.db;
    this.db.exec(SCHEMA);
  }

  #history(woNo) {
    return this.db.prepare('SELECT * FROM material_depot_transfers WHERE wo_no = ? ORDER BY id').all(woNo).map(rowOut);
  }

  #insert({ woNo, kind, stockCode, kg, fromDepot, toDepot, status, evrakSeri = null, evrakSira = null, error = null, by, now }) {
    this.db.prepare(
      `INSERT INTO material_depot_transfers (wo_no, kind, stock_code, kg, from_depot, to_depot, status, evrak_seri, evrak_sira, error, at, by_user)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(woNo, kind, stockCode, kg, fromDepot, toDepot, status, evrakSeri, evrakSira, error, now, by ?? null);
  }

  /** Bu iş emri için REZERV'de şu an net duran kg (başarılı 'ayir' - başarılı 'serbest-birak'). */
  #sentKg(woNo) {
    return round(this.#history(woNo)
      .filter((r) => r.status === 'basarili')
      .reduce((s, r) => s + (r.kind === 'ayir' ? r.kg : -r.kg), 0), 3);
  }

  /** İş emri ayrıntısı için: deneme geçmişi + şu an REZERV'de bu iş emri için duran net kg + son başarısız deneme. */
  statusFor(woNo) {
    const history = this.#history(woNo);
    return {
      sample: isSampleOrder(this.planning.db.getWorkOrder(String(woNo))),
      configured: this.planning.mikroStock.configured(),
      writeEnabled: this.planning.mikroStock.writeEnabled(),
      history,
      netKg: this.#sentKg(woNo),
      lastFailed: [...history].reverse().find((r) => r.status === 'basarisiz') ?? null,
    };
  }

  /**
   * İş emri AÇILINCA çağrılır (`planning.js` `createWorkOrder`, fire-and-forget — ASLA iş emri açılmasını
   * bekletmez/engellemez): hedef adet × brüt gramaj kadar Merkez'den Rezerv'e transfer dener. Hammadde kodu ya
   * da brüt ağırlık yoksa sessizce hiçbir şey yapmaz (bu durum zaten "Hammadde · sarfiyat" panelinde "hammadde
   * kodu yok"/"brüt ağırlık yok" olarak ayrıca görünür).
   * @param {{no: string, material?: string|null, usedMaterial?: string|null, grossKg?: number|null, targetQty: number}} w ham iş emri satırı
   */
  async reserveOnCreate(w, { by = null, now = Date.now() } = {}) {
    if (isSampleOrder(w)) return null;
    const material = w.usedMaterial ?? w.material;
    if (!material || w.grossKg == null || w.grossKg <= 0) return null;
    const kg = round(w.targetQty * w.grossKg, 3);
    if (!(kg > 0)) return null;
    return this.#send({
      woNo: w.no, kind: 'ayir', stockCode: material, kg, fromDepot: MERKEZ_DEPO_NO, toDepot: REZERV_DEPO_NO,
      preview: this.planning.mikroStock.previewTransfer({ fromDepotNo: MERKEZ_DEPO_NO, toDepotNo: REZERV_DEPO_NO, stockCode: material, kg, note: `İş emri ${w.no} açıldı (${w.targetQty} adet hedef)` }),
      eventType: 'hammadde-rezerve-ayrildi', by, now,
    });
  }

  /** Hiç denenmemiş ya da başarısız bir rezervasyonu elle yeniden dener (ör. Merkez'e hammadde girdikten sonra), ya da hedef adet sonradan artırıldıysa farkı tamamlar. */
  async retry(woNo, { by = null, now = Date.now() } = {}) {
    const w = this.planning.db.getWorkOrder(String(woNo));
    if (!w) throw new PlanningError(`İş emri bulunamadı: ${woNo}`, 404);
    if (isSampleOrder(w)) throw new PlanningError(SAMPLE_ORDER_MESSAGE, 409, 'sample-order');
    if (w.status !== 'planlandi' && w.status !== 'uretimde') throw new PlanningError('Bu iş emri için hammadde rezervasyonu artık geçerli değil.', 409, 'bad-status');
    const material = w.usedMaterial ?? w.material;
    if (!material || w.grossKg == null || w.grossKg <= 0) throw new PlanningError('Hammadde kodu ya da brüt ağırlık eksik: rezervasyon hesaplanamıyor.', 409, 'no-material');
    const target = round(w.targetQty * w.grossKg, 3);
    const kg = round(target - this.#sentKg(w.no), 3);
    if (kg <= 0) throw new PlanningError('Bu iş emrinin hammaddesi zaten Rezerv\'e ayrıldı.', 409, 'nothing-to-send');
    return this.#send({
      woNo: w.no, kind: 'ayir', stockCode: material, kg, fromDepot: MERKEZ_DEPO_NO, toDepot: REZERV_DEPO_NO,
      preview: this.planning.mikroStock.previewTransfer({ fromDepotNo: MERKEZ_DEPO_NO, toDepotNo: REZERV_DEPO_NO, stockCode: material, kg, note: `İş emri ${w.no}: hammadde rezervasyonu yeniden denendi` }),
      eventType: 'hammadde-rezerve-ayrildi', by, now,
    });
  }

  /**
   * İş emri 'planlandı' durumundayken (hiç üretime başlamadan) iptal edilirse çağrılır (`planning.js`
   * `cancelWorkOrder`, fire-and-forget): başarıyla gönderilmiş net kg varsa Rezerv'den Merkez'e TERS transferle
   * geri alınır. Hiç gönderilmemişse (netKg<=0) hiçbir şey yapmaz.
   */
  async releaseOnCancel(woNo, { by = null, now = Date.now() } = {}) {
    const w = this.planning.db.getWorkOrder(String(woNo));
    if (!w || isSampleOrder(w)) return null;
    const kg = this.#sentKg(woNo);
    if (!(kg > 0)) return null;
    const material = w.usedMaterial ?? w.material;
    if (!material) return null;
    return this.#send({
      woNo, kind: 'serbest-birak', stockCode: material, kg, fromDepot: REZERV_DEPO_NO, toDepot: MERKEZ_DEPO_NO,
      preview: this.planning.mikroStock.previewTransfer({ fromDepotNo: REZERV_DEPO_NO, toDepotNo: MERKEZ_DEPO_NO, stockCode: material, kg, note: `İş emri ${woNo} iptal edildi: rezervasyon geri alındı` }),
      eventType: 'hammadde-rezerve-serbest-birakildi', by, now,
    });
  }

  async #send({ woNo, kind, stockCode, kg, fromDepot, toDepot, preview, eventType, by, now }) {
    if (isSampleOrder(this.planning.db.getWorkOrder(woNo))) throw new PlanningError(SAMPLE_ORDER_MESSAGE, 409, 'sample-order'); // son kapi
    if (!preview.writeEnabled) {
      throw new PlanningError('Mikro yazma şu an kapalı (inceleme/onay aşaması ya da ağ dışı): yönetici ile birlikte doğrulanıp MIKRO_WRITE_ENABLED açılmadan hiçbir şey Mikro\'ya gönderilmez.', 409, 'mikro-write-disabled');
    }
    try {
      const result = await this.planning.mikroStock.send(preview);
      const evrak = result?.Data?.list?.[0] ?? {};
      this.#insert({ woNo, kind, stockCode, kg, fromDepot, toDepot, status: 'basarili', evrakSeri: evrak.evrakno_seri ?? null, evrakSira: evrak.evrakno_sira ?? null, by, now });
      const evrakRef = evrak.evrakno_sira != null && evrak.evrakno_sira !== '' ? ` · Mikro ${evrak.evrakno_seri ? `${evrak.evrakno_seri}-` : ''}${evrak.evrakno_sira}` : '';
      this.planning.db.addWorkOrderEvent(woNo, eventType, `${kg} kg · ${stockCode}${evrakRef}`, { by, now });
      return this.statusFor(woNo);
    } catch (err) {
      this.#insert({ woNo, kind, stockCode, kg, fromDepot, toDepot, status: 'basarisiz', error: err.message, by, now });
      throw err;
    }
  }
}
