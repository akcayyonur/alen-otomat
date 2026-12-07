/**
 * İKİNCİ GEÇİŞ (tak-çıkar, "ters taraf") — bitmiş bir iş emrinde, aynı tezgahta aynı parçaların usta tarafından
 * çevrilip İKİNCİ KEZ işlenmesini (diğer tarafının CNC'de işlenmesini) izler (2026-11-24, kullanıcı isteği).
 *
 * **Bu, Ürün Tanıtım Kartı'ndaki "Ek işlem var mı?" (yıkama/kurutma/tavlama) ile KARIŞTIRILMASIN** — o, CNC
 * DIŞI bir post-process; bu ise AYNI tezgahta, AYNI iş emri için İKİNCİ bir CNC geçişi. Bilinçli olarak farklı
 * isim kullanılır ("ikinci geçiş", "ek işlem" değil).
 *
 * Gerçek senaryo (kullanıcının kendi tarifi): 5000 adetlik bir iş emrinde tezgah bir tarafı işleyip 5000'e
 * ulaşınca usta iş emrini NORMAL ŞEKİLDE bitiriyor (bu, dondurulmuş `result.produced` = 5000'dir ve DEĞİŞMEZ).
 * Sonradan (bazen hemen, bazen biraz sonra — İŞ EMRİ AÇILIRKEN BİLİNMEYEN bir karar) usta AYNI parçaları tak-çıkar
 * yapıp AYNI tezgahta diğer tarafı işliyor. Bu ikinci geçiş kontrolcünün HAM parça sayacını BİR KEZ DAHA 5000
 * artırır — ama bu, YENİ üretilen parça DEĞİL, var olan parçaların ikinci yüzü. Bu modül bu ikinci geçişi AYRI
 * bir pencerede sayar (`productionEvents`, iş emrinin kendi PartTracker mantığıyla AYNI "şüpheli sıçrama
 * sayılmaz" kuralı) ve **iş emrinin dondurulmuş `result.produced`'ına ASLA dokunmaz** — hammadde sarfiyatı,
 * verimlilik, bitmiş ürün depo akışı gibi HİÇBİR hesap bundan etkilenmez (zaten tamamen ayrı bir sayma
 * penceresi, [startedAt, finishedAt] iş emri aralığının DIŞINDA). Bu kayıt yalnız izlenebilirlik/doğrulama
 * amaçlıdır: ikinci geçişten GERÇEKTEN kaç parçanın geçtiğini gösterir, orijinal adetle (yaklaşık) eşleşmesi
 * beklenir ama tutmazsa yalnız UYARILIR, hiçbir şey engellenmez/değiştirilmez.
 *
 * Kart/kasa akışına (Ürün Tanıtım Kartı) HİÇ dokunulmaz — kullanıcı onayladı: kart birinci geçiş bitince de
 * basılabiliyor, ikinci geçişin açık/kapalı olması bunu etkilemez.
 *
 * **Tezgah çakışması:** ikinci geçiş AÇIKKEN o tezgahta yeni bir iş emri BAŞLATILAMAZ (ikisi de aynı ham
 * telemetri sayacını okur, karışır) — `planning.js#startWorkOrder` bu modülün `openOnMachine()`'ını da kontrol
 * eder. Tersine, bir tezgahta ÜRETİMDE başka bir iş emri varken o tezgah için ikinci geçiş BAŞLATILAMAZ (aynı
 * gerekçe, `start()` içinde kontrol edilir).
 */
import { PlanningError } from './errors.js';
import { text } from './fields.js';

export const STATUS = Object.freeze(['acik', 'tamamlandi', 'iptal']);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS second_passes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_no        TEXT    NOT NULL REFERENCES work_orders(no),
  machine_id   TEXT    NOT NULL,
  started_at   INTEGER NOT NULL,
  started_by   TEXT,
  note         TEXT,
  ended_at     INTEGER,
  ended_by     TEXT,
  counted_qty  INTEGER,
  suspect_qty  INTEGER,
  status       TEXT    NOT NULL DEFAULT 'acik',
  cancel_reason TEXT,
  created_at   INTEGER NOT NULL,
  created_by   TEXT
);
CREATE INDEX IF NOT EXISTS idx_second_pass_wo ON second_passes (wo_no, id DESC);
CREATE INDEX IF NOT EXISTS idx_second_pass_open ON second_passes (machine_id, status);
`;

const row = (r) => (r == null ? null : {
  id: Number(r.id), woNo: r.wo_no, machineId: r.machine_id, startedAt: Number(r.started_at), startedBy: r.started_by, note: r.note,
  endedAt: r.ended_at == null ? null : Number(r.ended_at), endedBy: r.ended_by,
  countedQty: r.counted_qty == null ? null : Number(r.counted_qty), suspectQty: r.suspect_qty == null ? null : Number(r.suspect_qty),
  status: r.status, cancelReason: r.cancel_reason, createdAt: Number(r.created_at), createdBy: r.created_by,
});

export class SecondPass {
  /** @param {{planning: import('./planning.js').Planning}} deps */
  constructor({ planning }) {
    this.planning = planning;
    this.db = planning.db.db; // ayni sqlite baglantisi
    this.db.exec(SCHEMA);
  }

  /** Bu tezgahta ŞU AN açık bir ikinci geçiş var mı (startWorkOrder'ın çakışma kontrolü için). */
  openOnMachine(machineId) {
    return row(this.db.prepare("SELECT * FROM second_passes WHERE machine_id = ? AND status = 'acik' LIMIT 1").get(machineId));
  }

  #open(id) {
    const r = row(this.db.prepare('SELECT * FROM second_passes WHERE id = ?').get(Number(id)));
    if (!r) throw new PlanningError('İkinci geçiş kaydı bulunamadı.', 404);
    return r;
  }

  /** Canlı sayım: açık kayıt için o tezgahta [started_at, now] aralığında sayılan (şüpheli hariç) adet. */
  #liveCount(r, now) {
    if (r.status !== 'acik') return { countedQty: r.countedQty, suspectQty: r.suspectQty };
    const events = this.planning.productionEvents(r.machineId, r.startedAt, now);
    const counted = events.filter((e) => !e.suspect);
    const suspect = events.filter((e) => e.suspect);
    return { countedQty: counted.reduce((a, e) => a + e.qty, 0), suspectQty: suspect.reduce((a, e) => a + e.qty, 0) };
  }

  /**
   * TAMAMLANMIŞ bir kayıt için, iş emrinin O ANKİ (dondurulmuş, ya da "Adedi düzelt" ile sonradan değiştirilmiş)
   * `result.produced`'ıyla karşılaştırma — HER okumada TAZE hesaplanır, saklanmaz: bir admin sonradan "Adedi
   * düzelt" yaparsa bu karşılaştırma da kendiliğinden güncel kalır. Yalnız 'acik' kayıtlarda henüz anlamlı
   * değildir (sayım daha bitmedi, "eşleşmiyor" demek erken) — orada hep `mismatch:false` döner.
   */
  #mismatchInfo(r, countedQty) {
    if (r.status !== 'tamamlandi' || countedQty == null) return { asilUretilen: null, mismatch: false };
    const w = this.planning.db.getWorkOrder(r.woNo);
    const asil = w?.result?.produced ?? null;
    if (asil == null || asil <= 0) return { asilUretilen: asil, mismatch: false };
    return { asilUretilen: asil, mismatch: Math.abs(countedQty - asil) / asil >= 0.02 };
  }

  #withLive(r, now) {
    const live = this.#liveCount(r, now);
    return { ...r, ...live, ...this.#mismatchInfo(r, live.countedQty) };
  }

  /** Bir iş emrinin tüm ikinci geçiş kayıtları (en yeni üstte), canlı sayım + eşleşme bilgisiyle. */
  listForOrder(woNo, { now = Date.now() } = {}) {
    return this.db.prepare('SELECT * FROM second_passes WHERE wo_no = ? ORDER BY id DESC').all(woNo)
      .map(row).map((r) => this.#withLive(r, now));
  }

  get(id, { now = Date.now() } = {}) {
    return this.#withLive(this.#open(id), now);
  }

  /**
   * İkinci geçişi başlatır — yalnız BİTMİŞ bir iş emrinde (henüz üretimdeyken açılmaz: o zaman iş emrinin kendi
   * sayımı zaten sürüyor, karışır). Aynı iş emirde zaten AÇIK bir kayıt varsa, ya da o tezgahta ŞU AN üretimde
   * başka bir iş emri varsa reddeder (409).
   */
  start(woNo, { note = null } = {}, { by = null, now = Date.now() } = {}) {
    const w = this.planning.db.getWorkOrder(woNo);
    if (!w) throw new PlanningError('İş emri bulunamadı.', 404);
    if (w.status !== 'bitti') throw new PlanningError('İkinci geçiş yalnız BİTMİŞ bir iş emrinde açılabilir.', 409, 'bad-status');
    if (this.db.prepare("SELECT 1 FROM second_passes WHERE wo_no = ? AND status = 'acik'").get(woNo)) {
      throw new PlanningError('Bu iş emrinde zaten açık bir ikinci geçiş var: önce onu tamamlayın ya da iptal edin.', 409, 'already-open');
    }
    const busy = this.planning.db.listWorkOrders({ status: 'uretimde', machineId: w.machineId, limit: 1 });
    if (busy.total > 0) {
      throw new PlanningError(`${w.machineId} tezgahında ${busy.items[0].no} numaralı iş emri üretimde: ikinci geçiş aynı tezgahın sayacını karıştırır, önce onu bitirin.`, 409, 'machine-busy');
    }
    const n = text(note, 'Not', 300);
    const r = this.db.prepare(
      'INSERT INTO second_passes (wo_no, machine_id, started_at, started_by, note, status, created_at, created_by) VALUES (?,?,?,?,?,\'acik\',?,?)',
    ).run(woNo, w.machineId, now, by, n, now, by);
    const id = Number(r.lastInsertRowid);
    this.planning.db.addWorkOrderEvent(woNo, 'ikinci-gecis-baslatildi', n ? `${w.machineId} · ${n}` : w.machineId, { by, now });
    return this.get(id, { now });
  }

  /**
   * Tamamlar — biten adet dondurulur (suspect hariç). Orijinal iş emrinin `result.produced`'ına DOKUNULMAZ;
   * yalnız bilgi amaçlı karşılaştırma için asıl üretilen adetle (varsa) UYARI verir, engellemez.
   */
  finish(id, { note = null } = {}, { by = null, now = Date.now() } = {}) {
    const r = this.#open(id);
    if (r.status !== 'acik') throw new PlanningError('Bu kayıt zaten sonuçlandırılmış.', 409, 'bad-status');
    const { countedQty, suspectQty } = this.#liveCount(r, now);
    this.db.prepare("UPDATE second_passes SET ended_at=?, ended_by=?, counted_qty=?, suspect_qty=?, status='tamamlandi' WHERE id=?")
      .run(now, by, countedQty, suspectQty, id);
    this.planning.db.addWorkOrderEvent(r.woNo, 'ikinci-gecis-tamamlandi', `${countedQty} adet${note ? ` · ${note}` : ''}`, { by, now });
    // "mismatch" kalici alanlardan (get()) TAZE hesaplanir, burada AYRICA saklanmaz - tek seferlik bir toast
    // icin kisa metin uyarilari da donuyoruz ama asil kalici gosterim panoda (bkz. #mismatchInfo).
    const out = this.get(id, { now });
    const warnings = [];
    if (out.mismatch) warnings.push(`İkinci geçişten sayılan (${countedQty} adet) asıl üretilen adetten (${out.asilUretilen}) farklı: bir kısmı tak-çıkar yapılmamış olabilir.`);
    if (suspectQty > 0) warnings.push(`${suspectQty} adet sayaç sıçraması sayılmadı.`);
    return { ...out, warnings };
  }

  /** Yanlışlıkla açılan bir kayıt — geri dönüşsüz, numara/kayıt yeniden kullanılmaz (basitçe 'iptal' işaretlenir). */
  cancel(id, { reason } = {}, { by = null, now = Date.now() } = {}) {
    const r = this.#open(id);
    if (r.status !== 'acik') throw new PlanningError('Bu kayıt zaten sonuçlandırılmış.', 409, 'bad-status');
    const why = text(reason, 'İptal nedeni', 300);
    if (!why) throw new PlanningError('İptal nedeni yazın.', 400);
    this.db.prepare("UPDATE second_passes SET status='iptal', ended_at=?, ended_by=?, cancel_reason=? WHERE id=?").run(now, by, why, id);
    this.planning.db.addWorkOrderEvent(r.woNo, 'ikinci-gecis-iptal', why, { by, now });
    return this.get(id, { now });
  }
}
