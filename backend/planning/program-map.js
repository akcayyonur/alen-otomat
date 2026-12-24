/**
 * Tornadaki program adi -> urun (stok kodu) eslemesi icin ONERI kurallari.
 *
 * Gercek verilerde gorulen iki adlandirma:
 *   1. Stok koduna gore:      SR001-013  ->  SR001.013   (tire yerine nokta; Turkce harf farki: NI002-001 = Nİ002.001)
 *   2. Musteri urun koduna gore: 140100187 (programin adi musterinin urun kodu)
 *   3. Urun adi bu kodla basliyorsa ("600000000001 TEST NİPEL ...", musteri kodu karta girilmemisse): ONERI, daha zayif kanit.
 * Bunlarin disinda kalan adlar (ör. ortak alt programlar) otomatik eslenmez; elle secilir.
 * Oneri HICBIR ZAMAN kendiliginden uygulanmaz: kullanici onaylar.
 *
 * **"(2)" gibi VARYANT sonekleri de koda gore eslenir (2026-11-24, kullanici isteği):** CLAUDE.md'de "aynı ürün
 * farklı takımla/aralarına bekleme konularak iki ayrı programla (SR001.001 ve SR001.001 (2)) üretiliyor" diye
 * belgelenmiş GERÇEK bir örüntü — önceden `CODE_LIKE` TAM eşleşme istediği için " (2)" soneki olan ad hiç
 * öneri tetiklemiyordu, elle seçmek gerekiyordu. Artık sonda isteğe bağlı " (N)" (bosluklu/bosluksuz, 1+ rakam)
 * kabul edilir ve AYNI ürüne (varyantın kendisi degil, taban kodun kartina) öneri verir — "muhtemelen aynı ürün"
 * varsayımı kullanıcının kendi onayladığı gerçek fabrika pratiğiyle tutarlı.
 */
import { foldTr } from './normalize.js';

const CODE_LIKE = /^([A-Z]{2})(\d{3})[-_. ](\d{3})(?:\s*\(\d+\))?$/;

/** Esleme anahtari: buyuk/kucuk harf ve Turkce harf duyarsiz (tornanin dosya sistemi de buyuk/kucuk duyarsiz). */
export const programKey = (name) => foldTr(name);

/** Ad stok koduna benziyorsa kodu verir ("SR004-016" → "SR004.016"; Türkçe harf katlanmış), değilse null. */
export function stockCodeFromProgramName(name) {
  const m = CODE_LIKE.exec(foldTr(name));
  return m ? `${m[1]}${m[2]}.${m[3]}` : null;
}

/**
 * @param {string} programName
 * @param {{productByCodeKey: (key: string) => (object|null), productsByCustomerCode: (code: string) => object[],
 *          productsByNamePrefix?: (prefix: string) => object[]}} lookup
 * @returns {{kind: 'kod'|'musteri-kodu'|'ad'|null, candidates: object[]}}
 */
export function suggestProducts(programName, lookup) {
  const code = stockCodeFromProgramName(programName);
  if (code) {
    const p = lookup.productByCodeKey(code);
    if (p) return { kind: 'kod', candidates: [p] };
  }
  const name = String(programName ?? '').trim();
  const byCustomer = lookup.productsByCustomerCode(name);
  if (byCustomer.length > 0) return { kind: 'musteri-kodu', candidates: byCustomer };
  // Musteri kodu karta girilmemis urunler icin: urun adi bu kodla basliyor (yalniz rakam iceren, en az 5 karakterli adlar).
  if (name.length >= 5 && /\d/.test(name) && lookup.productsByNamePrefix) {
    const byName = lookup.productsByNamePrefix(name);
    if (byName.length > 0) return { kind: 'ad', candidates: byName };
  }
  return { kind: null, candidates: [] };
}
