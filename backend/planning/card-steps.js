/**
 * Ürün tanıtım kartındaki İŞLEM İŞARETLERİ: YIKAMA, KURUTMA, TAVLAMA. Her işlem için iki kutu vardır: "gidecek" (kasa o işleme gidecek)
 * ve "yapıldı" (işlem zaten yapıldı). Kartı basarken usta tikler; işaretler kasa kaydıyla saklanır ve kartta basılır.
 *
 * Tek tanım: dashboard/planning-card.js aynı listeyi kullanır (`card-steps.test.js` ikisinin eşitliğini sınar).
 */
import { PlanningError } from './errors.js';
import { text, number } from './fields.js';

export const CARD_STEPS = Object.freeze([
  Object.freeze({ key: 'wash', label: 'YIKAMA', to: 'Yıkamaya gidecek', done: 'Yıkandı' }),
  Object.freeze({ key: 'dry', label: 'KURUTMA', to: 'Kurutmaya gidecek', done: 'Kurutuldu' }),
  Object.freeze({ key: 'anneal', label: 'TAVLAMA', to: 'Tavlamaya gidecek', done: 'Tavlandı' }),
]);

/** API/ekran anahtarı (`washTo`, `washDone` ...). */
export const STEP_KEYS = Object.freeze(CARD_STEPS.flatMap((s) => [`${s.key}To`, `${s.key}Done`]));

/** Veritabanı sütunu (`wash_to`, `wash_done` ...). */
export const CRATE_STEP_COLUMNS = Object.freeze(CARD_STEPS.flatMap((s) => [`${s.key}_to`, `${s.key}_done`]));

const columnOf = (apiKey) => apiKey.replace(/To$/, '_to').replace(/Done$/, '_done');

/**
 * İstekteki `steps` nesnesini doğrular. Yoksa `undefined` (işaretlere dokunulmaz); verilen anahtarlar boolean olmalı, bilinmeyen anahtar reddedilir.
 * Verilmeyen anahtarlar işaretsiz (false) sayılır.
 * @returns {Record<string, boolean>|undefined}
 */
export function parseSteps(input) {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input)) throw new PlanningError('İşlem işaretleri (steps) bir nesne olmalı.', 400);
  const out = Object.fromEntries(STEP_KEYS.map((k) => [k, false]));
  for (const [k, v] of Object.entries(input)) {
    if (!STEP_KEYS.includes(k)) throw new PlanningError(`Bilinmeyen işlem işareti: ${String(k).slice(0, 30)}.`, 400);
    if (typeof v !== 'boolean') throw new PlanningError(`İşlem işareti "${k}" doğru/yanlış (true/false) olmalı.`, 400);
    out[k] = v;
  }
  return out;
}

/**
 * Kartın "ÜRÜN RET" kutusu: yoksa false; verilmişse boolean olmalı (aksi 400). Ret edilen kasa PAKETLEMEYE GİTMEZ (tekrar işleme ya da hurdaya ayrılır).
 * @returns {boolean}
 */
export function parseReject(input) {
  if (input === undefined || input === null) return false;
  if (typeof input !== 'boolean') throw new PlanningError('Ürün ret işareti (reject) doğru/yanlış (true/false) olmalı.', 400);
  return input;
}

/**
 * Kartı basarken "Ek işlem var mı?" seçimi (2026-12-03, kullanıcı isteği — verimlilik hesabında kullanılır):
 * yoksa false; verilmişse boolean olmalı (aksi 400). Kartta BİR KEZ "Var" işaretlenen ürün, `products.has_extra_process`'e
 * KALICI olarak yazılır (`Planning#issueCard`); "Hayır" bu kaydı SİLMEZ (yalnız pozitif sinyal yazılır).
 * @returns {boolean}
 */
export function parseHasExtraProcess(input) {
  if (input === undefined || input === null) return false;
  if (typeof input !== 'boolean') throw new PlanningError('"Ek işlem var mı" işareti (hasExtraProcess) doğru/yanlış (true/false) olmalı.', 400);
  return input;
}

/** `{washTo: true, ...}` -> `{wash_to: 1, ...}` (sütun adlarıyla). */
export const stepsToColumns = (steps) => Object.fromEntries(STEP_KEYS.map((k) => [columnOf(k), steps[k] ? 1 : 0]));

/** İşaretli kutuların okunur metni: "Yıkamaya gidecek · Kurutuldu" (hiçbiri işaretli değilse boş). */
export function stepsText(steps) {
  if (!steps) return '';
  return CARD_STEPS.flatMap((s) => [steps[`${s.key}To`] ? s.to : null, steps[`${s.key}Done`] ? s.done : null]).filter(Boolean).join(' · ');
}

/**
 * Kartta PROBLEM OLUNCA yazılacak 3 isteğe bağlı alan (2026-11-24, kullanıcı isteği — kullanıcının kendi örneği:
 * "Geçer mastardan geçmeyenler var, sıkı geçenler var", "Solihan vardiyayı aldıktan sonra fark etti (252 adet)"):
 * hata sebebi (serbest metin), yeniden işlem adedi, hurda adedi. Kart basılırken BOŞ geçilebilir — sorun çoğu zaman
 * DAHA SONRA, vardiya değişince fark ediliyor; bu yüzden `Planning.reportCrateIssue` ile kart basıldıktan SONRA da
 * ayrıca kaydedilebilir/düzeltilebilir. Hepsi `null` dönebilir (bilinmiyor/sorun yok).
 * @returns {{issueReason: string|null, reworkQty: number|null, scrapQty: number|null}}
 */
export function parseIssueFields(input = {}) {
  return {
    issueReason: text(input.issueReason, 'Hata sebebi', 300),
    reworkQty: number(input.reworkQty, 'Yeniden işlem adedi', { max: 1_000_000, integer: true, allowZero: true }),
    scrapQty: number(input.scrapQty, 'Hurda adedi', { max: 1_000_000, integer: true, allowZero: true }),
  };
}

/** `{issueReason, reworkQty, scrapQty}` -> veritabanı sütunları. */
export const issueFieldsToColumns = (f) => ({ issue_reason: f.issueReason, rework_qty: f.reworkQty, scrap_qty: f.scrapQty });

/** Okunur metin: "Hata: sıkı geçiyor · Yeniden işlem 5 · Hurda 2" (hiçbiri dolu değilse boş). */
export function issueFieldsText(f) {
  if (!f) return '';
  return [f.issueReason ? `Hata: ${f.issueReason}` : null, f.reworkQty != null ? `Yeniden işlem ${f.reworkQty}` : null, f.scrapQty != null ? `Hurda ${f.scrapQty}` : null]
    .filter(Boolean).join(' · ');
}
