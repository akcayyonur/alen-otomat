/**
 * HURDA ANALİZİ (Analiz, 2026-12-09, kullanıcı isteği): üretimde Hurda Girişi'ne (karantina) çekilen hurda ile
 * paketlemede fark edilen hurda (`packing_rows.scrap_qty`) BİRLEŞTİRİLİR — iki ayrı kayıt sistemi, tek rapor.
 *
 * Kullanıcı kararları (AskUserQuestion ile netleşti):
 *  - ÜRÜN BAZINDA TOPLANIR: aynı ürünün seçili tarih aralığındaki TÜM (bitmiş) iş emirleri birlikte değerlendirilir
 *    — "3000 adet yapılmış, 300 hurda çıkmış, hurda oranı %10" tek bir iş emrine değil, bir ürünün toplamınadır.
 *  - Yalnız BİTMİŞ iş emirleri (üretilen adet kesinleşmiş/dondurulmuş; üretimdeki canlı sayımla rapor değişmesin).
 *  - Eşik ("üretilen adet N'den fazlaysa") TOPLAM üretilen adede uygulanır, hurda adedine değil.
 *
 * Bu dosya saf (pure) gruplama fonksiyonunu taşır; gerçek veriyi toplayan `planning.js#scrapReport` (bitmiş iş
 * emirlerini okur, her biri için `packing.forWorkOrder()` + `quarantine.scrapForWorkOrder()` çağırır).
 *
 * **"Miktarlar" görünümü (Analiz'in YANINDA yeni bir sekme, 2026-12-16, kullanıcı isteği):** yukarıdaki "Analiz"
 * yalnız bitmiş iş emirlerinin (üretilen adede göre eşiklenmiş) TOPLAM hurda oranını gösterir; bu ikinci görünüm
 * KAYNAĞA göre ÜÇ ayrı başlık gösterir — Paketleme (paketleme formunun kendi hurda sütunu, tüm zamanlar) ile
 * Üretim ve Müşteri (Hurda Girişi/karantina kayıtlarının "uygunsuzluk tespit yeri" serbest metin alanına göre
 * ikiye ayrılmış parti miktarı + hurda miktarı çifti). İş emrine BAĞLI OLUP OLMADIĞINA BAKILMAZ (Hurda Girişi
 * kayıtlarının çoğu hiç iş emrine bağlanmıyor, bkz. kullanıcının paylaştığı ekran görüntüleri) ve TARİH/TEZGAH/
 * EŞİK FİLTRESİ YOK (tüm zamanların toplamı) — "Analiz"in aksine. "Analiz" DEĞİŞMEDİ, bu TAMAMEN AYRI bir hesap.
 */
import { foldTr } from './normalize.js';

const r2 = (x) => Math.round(x * 100) / 100;

/** "ÜRETİM" ailesine giren bilinen varyantlar (gerçek EYS.LS.018 verisinde görülen yazım hataları dahil, bkz.
 * `quarantine.js` dosya başı). "ÜRETİMDE" gibi küçük sonek varyantları da kapsanır. */
const DETECTED_URETIM = new Set(['URETIM', 'URETTIM', 'URTIM', 'URETIMDE']);
/** "MÜŞTERİ" ailesine giren bilinen varyantlar. */
const DETECTED_MUSTERI = new Set(['MUSTERI', 'MUSTERIDE']);

/**
 * Hurda Girişi kaydının "uygunsuzluk tespit yeri" (serbest metin) alanını Üretim/Müşteri'den birine eşler.
 * Tanınmayan/boş bir değer (ör. "PAKETLEME", ya da bilinen iki yazım hatası dışındaki bir kalıp) HİÇBİR gruba
 * girmez — sessizce tahmin edilmez (CLAUDE.md §7 "asla belirsizken tahmin etme").
 * @param {string|null|undefined} value
 * @returns {'uretim'|'musteri'|null}
 */
export function classifyDetectedAt(value) {
  const folded = foldTr(value).replace(/\s+/g, '');
  if (DETECTED_URETIM.has(folded)) return 'uretim';
  if (DETECTED_MUSTERI.has(folded)) return 'musteri';
  return null;
}

/** Hurda oranı yüzde: üretilen 0/bilinmiyorsa null (0 DEĞİL — CLAUDE.md §7). */
export function scrapRatePct(produced, totalScrap) {
  return produced > 0 ? r2((totalScrap / produced) * 100) : null;
}

/**
 * Bitmiş iş emri satırlarını (her biri `{codeKey, stockCode, productName, produced, packingScrap, quarantineScrap}`)
 * ÜRÜN (codeKey) bazında toplar. `totalScrap`/`scrapRate` buradan TÜRETİLİR (satırlarda zaten var olsa da burada
 * yeniden hesaplanır — tek kaynak). Eşik filtresi BURADA uygulanmaz (çağıran karar verir, saf fonksiyon kalsın).
 * @param {{codeKey: string, stockCode: string, productName: string, produced: number, packingScrap: number, quarantineScrap: number}[]} rows
 * @returns {{codeKey, stockCode, productName, orders: number, produced: number, packingScrap: number, quarantineScrap: number, totalScrap: number, scrapRate: number|null}[]}
 *   `scrapRate` büyükten küçüğe sıralı (bilinmeyen/0-üretim en sona).
 */
export function groupScrapByProduct(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = row.codeKey;
    const g = map.get(key) ?? {
      codeKey: key, stockCode: row.stockCode, productName: row.productName,
      orders: 0, produced: 0, packingScrap: 0, quarantineScrap: 0,
    };
    g.orders += 1;
    g.produced += row.produced ?? 0;
    g.packingScrap += row.packingScrap ?? 0;
    g.quarantineScrap += row.quarantineScrap ?? 0;
    map.set(key, g);
  }
  return [...map.values()]
    .map((g) => {
      const totalScrap = g.packingScrap + g.quarantineScrap;
      return { ...g, totalScrap, scrapRate: scrapRatePct(g.produced, totalScrap) };
    })
    .sort((a, b) => (b.scrapRate ?? -1) - (a.scrapRate ?? -1));
}

/**
 * "Miktarlar" görünümünün saf birleştiricisi: paketlemenin ürün-bazlı hurda toplamı (`packing.js#scrapByProduct`)
 * ile Hurda Girişi'nin Üretim/Müşteri'ye ayrılmış ürün-bazlı parti+hurda toplamı (`quarantine.js#quantitiesByProduct`)
 * TEK satırda birleştirilir. Üç kaynak da AYRI sütunlarda kalır, TOPLANMAZ — yalnız görüntü için `totalScrap`
 * (paketleme + üretim hurda + müşteri hurda) türetilir. Hiçbir sütunu dolu olmayan (tüm alanları 0) bir ürün
 * sessizce elenir (eşleşme anahtarının kendisi — folded stok kodu — gürültü üretmesin diye).
 * @param {{packingRows: {codeKey,stockCode,productName,scrapQty}[], quarantineRows: {codeKey,stockCode,productLabel,uretim:{batchQty,scrapQty},musteri:{batchQty,scrapQty}}[]}} input
 * @returns {{codeKey,stockCode,productName,paketlemeScrap,uretimBatchQty,uretimScrapQty,musteriBatchQty,musteriScrapQty,totalScrap}[]}
 *   `totalScrap`'e göre büyükten küçüğe sıralı.
 */
export function groupScrapQuantities({ packingRows, quarantineRows }) {
  const map = new Map();
  const ensure = (codeKey, stockCode, productName) => {
    let g = map.get(codeKey);
    if (!g) {
      g = { codeKey, stockCode: stockCode || null, productName: productName || null, paketlemeScrap: 0, uretimBatchQty: 0, uretimScrapQty: 0, musteriBatchQty: 0, musteriScrapQty: 0 };
      map.set(codeKey, g);
    }
    if (!g.stockCode && stockCode) g.stockCode = stockCode;
    if (!g.productName && productName) g.productName = productName;
    return g;
  };
  for (const r of packingRows) ensure(r.codeKey, r.stockCode, r.productName).paketlemeScrap += r.scrapQty ?? 0;
  for (const r of quarantineRows) {
    const g = ensure(r.codeKey, r.stockCode, r.productLabel);
    g.uretimBatchQty += r.uretim?.batchQty ?? 0;
    g.uretimScrapQty += r.uretim?.scrapQty ?? 0;
    g.musteriBatchQty += r.musteri?.batchQty ?? 0;
    g.musteriScrapQty += r.musteri?.scrapQty ?? 0;
  }
  return [...map.values()]
    .filter((g) => g.paketlemeScrap > 0 || g.uretimBatchQty > 0 || g.uretimScrapQty > 0 || g.musteriBatchQty > 0 || g.musteriScrapQty > 0)
    .map((g) => ({ ...g, totalScrap: g.paketlemeScrap + g.uretimScrapQty + g.musteriScrapQty }))
    .sort((a, b) => b.totalScrap - a.totalScrap);
}
