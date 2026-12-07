/**
 * GKK kalite kontrol ONAYI (EYS.FR.006 "Giriş Kalite Kontrol Raporu") için SAF yardımcılar (testli).
 *
 * Akış: bir hammadde partisi gelir, tedarikçinin (imzasız) analiz raporu PDF olarak yüklenir (bkz. `addGkkFile`);
 * kalite ekibi EYS.FR.006 formunu (bu dosya + `quality.js`'teki `saveGkkApproval`) doldurarak ölçümleri ve
 * sonucu kaydeder. 5 sabit kriter satırı HER kayıtta aynıdır (gerçek formların hepsinde: Dış ölçü, İç çap,
 * Et kalınlık farkı, Görsel-yüzey, Sertifika kontrolü) — satır ADI/TÜRÜ istemciden gelmez, burada sabittir
 * (measure.js'in ürüne göre DEĞİŞEN ölçü planından farklı: bu tablo her kayıtta aynı).
 *
 * Tolerans tablosu EYS.TL.001 "Giriş Kalite Kontrol Talimatı"ndan (kullanıcının verdiği referans PDF):
 * şekil (yuvarlak/altıköşe/sekizköşe) × çubuk/boru × ölçü aralığı (>6≤30 / >30≤120 mm) → dış ölçü toleransı
 * (+ boru ise iç çap toleransı, her iki aralıkta da sabit ±0,3). Talimatın kendi notu: "tedarikçiye yukarıda
 * yazılanlar haricinde özel tolerans bildirilmiş ise kalite kontrol belirtilen bu toleranslara göre uygular" —
 * bu yüzden hesaplanan değerler yalnız ÖNERİdir, form alanları HER ZAMAN elle değiştirilebilir (gerçek
 * örneklerde de görüldü: sekizköşe boru >30 için tablo "+0 -0,3" derken bir tedarikçi raporunda "±0,5"
 * kullanılmıştı — tedarikçiye özel tolerans).
 */
import { parseMaterial } from './gkk.js';
import { evaluate, parseValue } from './measure.js';
import { foldTr } from './normalize.js';

export const BORU_CUBUK = Object.freeze(['cubuk', 'boru']);
export const PARTI_SONUC = Object.freeze(['kabul', 'ret', 'sartli_kabul']);
/** Hangi parti sonuçları GKK listesinde "onaylı" sayılır (kullanıcı kararı: kabul VEYA şartlı kabul). */
export const APPROVED_RESULTS = Object.freeze(['kabul', 'sartli_kabul']);
export const isApproved = (partiSonucu) => APPROVED_RESULTS.includes(partiSonucu);

export const CRITERIA_COUNT = 5;
const BASE_NAMES = Object.freeze({
  2: 'İç Çap',
  3: 'Et Kalınlık Farkı (Boru İçin)',
  4: 'Görsel-Yüzey (Vuruk, Çizik, Ezıklik vb)',
  5: 'Sertifika Kontrolü',
});
/** 1 ve 2: nominal+tolerans ile OTOMATİK karşılaştırılır (ölçü); 3-5: kalite kişisinin kendi kararı (nitel, OK/RET). */
const KIND_OF = Object.freeze({ 1: 'olcu', 2: 'olcu', 3: 'nitel', 4: 'nitel', 5: 'nitel' });
export const criteriaKind = (no) => KIND_OF[no] ?? 'nitel';
/** Satır 1'in adı HER ŞEKİLDE "Dış Çap Ölçüsü" (2026-12-04, kullanıcı isteği: önceki şekle göre değişen ad — yuvarlakta
 * "Dış Çap", altıköşe/sekizköşede "Dış AA Ölçüsü" — kafa karıştırıyordu; artık tek, sabit etiket). */
export const outerLabel = () => 'Dış Çap Ölçüsü';
/** @param {1|2|3|4|5} no @param {'YUV'|'AA'|'SK'|null} shape (artık yalnız geriye dönük uyumluluk için kabul edilir, kullanılmaz) */
export const criteriaName = (no, shape) => (no === 1 ? outerLabel() : (BASE_NAMES[no] ?? `Kriter ${no}`));

/** EYS.TL.001 çizelgesi: dış ölçü sapması [alt, üst] (nominale göre işaretli). Yuvarlak simetrik (±), altıköşe/sekizköşe tek yönlü (+0/−x). */
const OUTER_TABLE = Object.freeze({
  YUV: { kucuk: [-0.2, 0.2], buyuk: [-0.3, 0.3] },
  AA: { kucuk: [-0.2, 0], buyuk: [-0.3, 0] },
  SK: { kucuk: [-0.2, 0], buyuk: [-0.3, 0] },
});
/** İç çap toleransı (yalnız boru): her iki ölçü aralığında da sabit ±0,3. */
const INNER_TOL = Object.freeze([-0.3, 0.3]);

/** Ölçü (mm) EYS.TL.001'deki hangi aralıkta: '>6≤30' → 'kucuk', '>30≤120' → 'buyuk', aralık dışı/tanımsız → null. */
export function sizeBracket(mm) {
  if (!Number.isFinite(mm)) return null;
  if (mm > 6 && mm <= 30) return 'kucuk';
  if (mm > 30 && mm <= 120) return 'buyuk';
  return null;
}

/**
 * EYS.TL.001'den ÖNERİLEN tolerans (yalnız öneri; form alanı her zaman elle değiştirilebilir).
 * @param {'YUV'|'AA'|'SK'} shape @param {number} outerMm dış ölçü (nominal) @param {'cubuk'|'boru'} boruCubuk
 * @returns {{outer: {lower:number,upper:number}|null, inner: {lower:number,upper:number}|null}}
 */
export function suggestTolerance(shape, outerMm, boruCubuk) {
  const bracket = sizeBracket(outerMm);
  const table = bracket ? OUTER_TABLE[shape] : null;
  const outer = table ? { lower: table[bracket][0], upper: table[bracket][1] } : null;
  const inner = boruCubuk === 'boru' ? { lower: INNER_TOL[0], upper: INNER_TOL[1] } : null;
  return { outer, inner };
}

/**
 * Bir GKK kaydının hammadde cinsinden (ör. "AA24 X 13 - PB3") 5 sabit kriter satırının ÖNERİLEN istenen değer/tolerans
 * alanlarını kurar: yalnız 1 (dış ölçü) ve 2 (iç çap, yalnız boru seçiliyse) doldurulur; 3-5 nitel olduğu için hep boş.
 * @param {string} materialText @param {'cubuk'|'boru'} boruCubuk
 * @param {{outer:{lower:number,upper:number}|null, inner:{lower:number,upper:number}|null}|null} [learned] Klasörden
 *   ÖĞRENİLMİŞ gerçek tolerans (2026-12-04, `gkk_learned_tolerance`; bkz. `gkk-folder.js`) — verilirse EYS.TL.001
 *   tablosundan hesaplanan değerin YERİNE geçer (tedarikçiye özel toleransın gerçekte kullanılmış hâli, talimatın
 *   kendi "tedarikçiye özel bildirilmişse onu uygula" notuyla aynı ilke). Yalnız TOLERANS'ı (alt/üst) değiştirir;
 *   İSTENEN DEĞER (nominal, ölçünün kendisi) her zaman hammadde metninden gelir — o belirsiz değil, öğrenmeye gerek yok.
 * @returns {{no:number, nominal:number|null, toleransAlt:number|null, toleransUst:number|null}[]}
 */
export function suggestCriteria(materialText, boruCubuk, learned = null) {
  const parsed = parseMaterial(materialText);
  const shape = parsed?.shape ?? null;
  const outerMm = parsed?.dims?.[0] ?? null;
  const innerMm = parsed?.dims?.[1] ?? null;
  const tableTol = shape && outerMm != null ? suggestTolerance(shape, outerMm, boruCubuk) : { outer: null, inner: null };
  const hasLearned = (t) => t != null && (t.lower != null || t.upper != null);
  const outerTol = hasLearned(learned?.outer) ? learned.outer : tableTol.outer;
  const innerTol = boruCubuk === 'boru' ? (hasLearned(learned?.inner) ? learned.inner : tableTol.inner) : null;
  return [1, 2, 3, 4, 5].map((no) => {
    if (no === 1) return { no, nominal: outerMm, toleransAlt: outerTol?.lower ?? null, toleransUst: outerTol?.upper ?? null };
    if (no === 2) return { no, nominal: boruCubuk === 'boru' ? innerMm : null, toleransAlt: innerTol?.lower ?? null, toleransUst: innerTol?.upper ?? null };
    return { no, nominal: null, toleransAlt: null, toleransUst: null };
  });
}

/**
 * Serbest metin tolerans ifadesini ([alt, üst] işaretli sapma) çözer. Gerçek EYS.FR.006 dosyalarında görülen
 * biçimler: simetrik "±0,2"; tek yönlü/ayrı işaretli "+0  -0,3" (boşluklu ya da bitişik, sıra önemsiz);
 * boş/"--" → ikisi de null (tolerans girilmemiş demektir, 0 VARSAYILMAZ). Tanınmayan bir biçim de aynı şekilde
 * null/null döner (asla yanlış bir sayı TAHMİN edilmez).
 * @param {string} raw @returns {{lower:number|null, upper:number|null}}
 */
export function parseToleransText(raw) {
  const t = String(raw ?? '').trim();
  if (t === '' || /^-+$/.test(t)) return { lower: null, upper: null };
  const sym = /^±\s*(\d+(?:[.,]\d+)?)$/.exec(t);
  if (sym) {
    const v = Number(sym[1].replace(',', '.'));
    return Number.isFinite(v) ? { lower: -v, upper: v } : { lower: null, upper: null };
  }
  let lower = null;
  let upper = null;
  for (const [, sign, numStr] of t.matchAll(/([+-])\s*(\d+(?:[.,]\d+)?)/g)) {
    const v = Number(numStr.replace(',', '.'));
    if (!Number.isFinite(v)) continue;
    if (sign === '-') lower = -v;
    else upper = v;
  }
  return { lower, upper };
}

/**
 * Bir EYS.FR.006 Excel sayfasının (readXlsx'in ham grid'i: `string[][]`) KONTROL KRİTERLERİ tablosundan, 1. (dış
 * ölçü) ve 2. (iç çap) satırlarda GERÇEKTE KULLANILMIŞ istenen değer + toleransı çıkarır — "material" (hammadde
 * cinsi) BİLEREK buradan okunmaz: dosya zaten `gkk-folder.js`'in PDF eşlemesiyle AYNI yoldan (dosya adındaki GK
 * rapor numarası → `gkk_reports` kaydı) bulunur, kaydın kendi `material` alanı kullanılır — sayfadaki hammadde
 * cinsi hücresinin konumunu ayrıca tahmin etmeye gerek kalmaz.
 * Gerçek örnek dosyalarda (2026-11-17'de empirik olarak doğrulanmış) sabit yerleşim: "KONTROL KRİTERLERİ" metnini
 * taşıyan satır ÇAPA'dır; NO=1 satırı çapa+2, NO=2 satırı çapa+3. Sütunlar: 0=NO, 1=kriter adı, 3=istenen değer,
 * 4=istenen tolerans (serbest metin), 5=en düşük, 6=en yüksek, 7=cihaz, 8=sonuç, 9=açıklama.
 * @param {string[][]} rows @returns {{outer:{nominal:number|null,lower:number|null,upper:number|null}|null,
 *   inner:(same)|null}|null} tablo (çapa satırı) bulunamazsa null
 */
export function parseGkkReportSheet(rows) {
  if (!Array.isArray(rows)) return null;
  const anchor = rows.findIndex((r) => Array.isArray(r) && r.some((c) => foldTr(c).replace(/\s+/g, '') === 'KONTROLKRITERLERI'));
  if (anchor < 0) return null;
  const read = (rowIdx) => {
    const r = rows[rowIdx];
    if (!Array.isArray(r)) return null;
    const nominalRaw = parseValue(r[3]);
    const nominal = Number.isFinite(nominalRaw) ? nominalRaw : null;
    const tol = parseToleransText(r[4]);
    if (nominal == null && tol.lower == null && tol.upper == null) return null;
    return { nominal, lower: tol.lower, upper: tol.upper };
  };
  return { outer: read(anchor + 2), inner: read(anchor + 3) };
}

/**
 * EN DÜŞÜK/EN YÜKSEK ikisi de nominal±tolerans aralığında mı: 'ok' | 'dusuk' | 'yuksek' | null (nominal/tolerans
 * yok ya da hiç değer girilmemiş). `measure.js`'teki AYNI `evaluate()` (tek değer) iki kez çağrılır.
 */
export function evaluateFound(nominal, toleransAlt, toleransUst, bulunanMin, bulunanMax) {
  if (nominal == null) return null;
  const row = { nominal, lower: toleransAlt, upper: toleransUst };
  const results = [bulunanMin, bulunanMax].map((v) => evaluate(row, v)).filter((r) => r !== null);
  if (results.length === 0) return null;
  if (results.includes('dusuk')) return 'dusuk';
  if (results.includes('yuksek')) return 'yuksek';
  return 'ok';
}

const num = (v, label) => {
  const n = parseValue(v);
  if (Number.isNaN(n)) throw new RangeError(`${label} sayı olmalı.`);
  return n;
};

/**
 * Kriter tablosu girdisi doğrulaması: SABİT 5 satır (no 1..5, `CRITERIA_COUNT`). Satır etiketi/türü client'tan
 * GELMEZ (`criteriaName`/`criteriaKind` sunucu tarafından belirlenir) — yalnız ölçülen/girilen alanlar kabul edilir.
 * `measure.js`'teki `normalizePlan` ile AYNI hata biçimi (RangeError; çağıran PlanningError'a çevirir).
 * @param {object[]} rows
 * @returns {{no:number, nominal:number|null, toleransAlt:number|null, toleransUst:number|null, bulunanMin:number|null,
 *   bulunanMax:number|null, manuelSonuc:'ok'|'ret'|null, olcumCihazi:string|null, aciklama:string|null}[]}
 */
export function normalizeCriteria(rows) {
  if (!Array.isArray(rows) || rows.length !== CRITERIA_COUNT) throw new RangeError(`Kriter tablosu ${CRITERIA_COUNT} satır olmalı.`);
  return [1, 2, 3, 4, 5].map((no) => {
    const r = rows.find((x) => Number(x?.no) === no);
    if (!r) throw new RangeError(`${no}. satır eksik.`);
    const kind = criteriaKind(no);
    const nominal = num(r.nominal, `${no}. satır istenen değer`);
    const toleransAlt = num(r.toleransAlt, `${no}. satır alt tolerans`);
    const toleransUst = num(r.toleransUst, `${no}. satır üst tolerans`);
    if (toleransAlt != null && toleransUst != null && toleransAlt > toleransUst) throw new RangeError(`${no}. satır: alt tolerans üst toleranstan büyük olamaz.`);
    const bulunanMin = kind === 'olcu' ? num(r.bulunanMin, `${no}. satır bulunan en düşük`) : null;
    const bulunanMax = kind === 'olcu' ? num(r.bulunanMax, `${no}. satır bulunan en yüksek`) : null;
    if (bulunanMin != null && bulunanMax != null && bulunanMin > bulunanMax) throw new RangeError(`${no}. satır: bulunan en düşük en yüksekten büyük olamaz.`);
    const manuelRaw = String(r.manuelSonuc ?? '').trim();
    const manuelSonuc = kind === 'nitel' && (manuelRaw === 'ok' || manuelRaw === 'ret') ? manuelRaw : null;
    const olcumCihazi = String(r.olcumCihazi ?? '').trim().slice(0, 30) || null;
    const aciklama = String(r.aciklama ?? '').trim().slice(0, 160) || null;
    for (const [v, label] of [[nominal, 'istenen değer'], [toleransAlt, 'alt tolerans'], [toleransUst, 'üst tolerans'], [bulunanMin, 'bulunan en düşük'], [bulunanMax, 'bulunan en yüksek']]) {
      if (v !== null && Math.abs(v) > 100000) throw new RangeError(`${no}. satır: ${label} çok büyük.`);
    }
    return { no, nominal, toleransAlt, toleransUst, bulunanMin, bulunanMax, manuelSonuc, olcumCihazi, aciklama };
  });
}

/**
 * Saklanan kriter satırlarına GÖRÜNÜM alanlarını ekler (ad, tür, hesaplanan sonuç) — bunlar veritabanında SAKLANMAZ,
 * her okumada `shape`'e göre TAZE hesaplanır (GKK kartındaki "GKK rapor no" gibi donmuş bir anlık görüntü değil).
 * @param {object[]} rows `normalizeCriteria`'nın döndürdüğü biçimde @param {'YUV'|'AA'|'SK'|null} shape
 */
export function criteriaView(rows, shape) {
  return rows.map((r) => {
    const kind = criteriaKind(r.no);
    return {
      ...r, name: criteriaName(r.no, shape), kind,
      sonuc: kind === 'olcu' ? evaluateFound(r.nominal, r.toleransAlt, r.toleransUst, r.bulunanMin, r.bulunanMax) : r.manuelSonuc,
    };
  });
}
