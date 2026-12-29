# Hammadde: Mikro rezervasyonu kalkıyor, ihtiyaç programda görünüyor (2026-12-29)

## İstek

İş emri açılınca hammadde Mikro'da Merkez'den Rezerv'e taşınıyordu; bu kaldırılıyor. Yerine ihtiyaç yalnız programda görünür:

> Merkez'de 1000 kg var. 1. iş emri 700 kg, 2. iş emri 500 kg istiyor. Toplam ihtiyaç 1200 kg, **200 kg eksik**.

Bu hem hammadde bazında hem iş emri bazında görülebilmeli; fazla da görünmeli.

## Neden kaldırılıyor

Rezervasyon hammaddeyi Merkez'den Rezerv'e taşıyor, sarfiyat fişi ise yine Merkez'den kesiliyor. Aynı hammadde Merkez'den iki kez düşüyor,
Rezerv'e giden hiç kullanılmadan orada birikiyor.

## Kurallar

1. **Mikro'ya yazma yok.** İş emri açma ve iptal hiçbir depo hareketi üretmez. Bu ekranlar yalnız hesap yapar.
2. **Eldeki stok = Merkez (1) + Rezerv (4).** Rezerv'e daha önce taşınan hammadde fiziksel olarak duruyor. Toplam, Rezerv boşaltılmadan önce
   de sonra da aynı çıkar. İkisi ekranda ayrı ayrı da görünür (Rezerv yalnız 0'dan farklıysa).
3. **Açık iş emirleri:** `planlandi`, `uretimde`, `duraklatildi` (duraklatılan bugün hesapta yok, eklenecek). Numune iş emirleri girmez.
4. **İhtiyaç = iş emrinin TAMAMI** (`max(hedef, üretilen) × brüt`), kalan adet değil. Mikro stoğu iş emri bitip sarfiyat fişi kesilince düşüyor;
   yalnız kalan sayılırsa üretimde kullanılmış ama Mikro'dan düşmemiş kısım "stokta var" sanılır.
5. **İş emrine dağıtım sırası:** önce başlamış olanlar (`uretimde`, `duraklatildi`), sonra `planlandi`; her grupta iş emri numarası küçük olan önce.
   Stok bu sırayla dağıtılır, yetmediği yerde eksik yazılır.
6. **Bilinmeyen `null`dur, 0 değil.** Brüt ağırlık yoksa ihtiyaç `null`; stokta kodu yoksa stok/fark/eksik `null`.
7. Hammadde = `usedMaterial`, yoksa `material` (`consumptionOf`); eşleme `materialKey`.

## Sözleşme

### `Planning.materialNeed({ now })` → `GET /api/planning/material/need`

```
rows[]: { no, status, machineId, stockCode, productName, targetQty, produced, remaining, dueDate, altMaterial, material,
          qty, kg, bars, scrapKg,                       // kural 4'e göre iş emrinin tamamı
          availableKg,                                  // hammaddenin toplam eldeki stoğu
          availableBeforeKg,                            // önceki iş emirleri payını aldıktan sonra bu iş emrine kalan (>= 0)
          shortKg,                                      // bu iş emrinde eksik kalan
          coverage }                                    // 'yeterli' | 'kismen' | 'yok' | 'bilinmiyor'
byMaterial[]: { ...groupByMaterial alanları (material, key, orders, qty, kg, bars, scrapKg, unknownKg),
          stockKg, rezervKg, availableKg,               // Merkez, Rezerv, toplam
          balanceKg,                                    // availableKg - kg  (+ fazla, - eksik)
          shortKg }                                     // max(0, -balanceKg)
totals: { orders, kg, bars, noWeight, noMaterial, short, shortKg, shortOrders, noStock }
```

- `freeKg` alanı `materialNeed` çıktısından kalkar.
- `byMaterial` sırası: eksiği olanlar önce (eksik azalan), sonra ihtiyaç azalan.
- `rows` sırası: `byMaterial` sırasıyla hammadde hammadde, her birinin içinde kural 5'in sırası (1000 → 700 → 300 kaldı → 500 → 200 eksik zinciri
  alt alta okunabilsin).
- `short`: eksiği olan hammadde sayısı; `shortKg`: toplam eksik; `shortOrders`: eksiği olan iş emri sayısı.
- Dağıtım saf bir fonksiyondur: `allocateNeed(rows, availableByKey)` (`backend/planning/material.js`).

### `Planning.materialNeedOf(no, { now })` → `GET /api/planning/material/need/:no`

`{ no, row, group }`: yukarıdaki listelerden bu iş emrinin satırı ve hammaddesinin grubu. Açık değilse ya da numuneyse ikisi de `null`. Olmayan iş emri 404.

### `Planning.materialStock()`

Satırlara `rezervKg` eklenir (kayıt yoksa `null`). `stockKg`/`freeKg` **Merkez olarak kalır** (Sayım sonrası yakalama bunlara dayanıyor).
Yalnız Rezerv'de kaydı olan hammadde de listelenir (`stockKg: null`). `totals.rezervKg` eklenir.

## İş bölümü

Aynı çalışma klasöründe paralel çalışılır; herkes yalnız kendi dosyasına/bölümüne dokunur.

| Ajan | İş | Dosyalar |
|---|---|---|
| 1 — Kaldırma | `material-depot.js` modülü ve testi silinir; `createWorkOrder`, `cancelWorkOrder`, `getWorkOrder` ve kurucudaki kancalar, `retry` ucu ve onu taklit eden test satırları kalkar | `material-depot.js`, `material-depot.test.js`, `planning.js` (yalnız bu kancalar), `routes.js` (yalnız `material-depot/retry`), `product-depot.test.js`, `quarantine-depot.test.js`, `sample-guards.test.js`, yeni regresyon testi |
| 2 — Hesap | `allocateNeed`, `materialNeed`, `materialNeedOf`, `materialStock`, yeni uç, testler | `material.js`, `planning.js` (yalnız bu üç metot), `routes.js` (yalnız `material/need`), `product-depot.js` (yalnız `REZERV_DEPO_NO` sabiti), `material.test.js`, `sample-work-order.test.js`, `backend/auth/policy.test.js` |
| 3 — Ekran | İhtiyaç sekmesi, Depo stoğu'nda Rezerv sütunu, iş emri ayrıntısında "Hammadde durumu" paneli; eski rezervasyon paneli kalkar | `dashboard/planning-material.js`, `dashboard/planning-workorders.js` |

`material_depot_transfers` tablosu ve eski `hammadde-rezerve-*` iş emri olayları (ve Türkçe etiketleri) **silinmez**: geçmiş kaydıdır.
`material-reservations.js` (yerel defter, Mikro'ya yazmaz) bu işin dışındadır.

## Denetim (ana oturum)

Her ajanın farkı satır satır okunur; tam test takımı; izole veritabanıyla tarayıcıda 1000/700/500 örneği; iş emri açma ve iptalde Mikro'ya
sıfır istek gittiği. Ardından `CLAUDE.md`.

## Koddan ayrı, sonra yapılacak

Rezerv'de birikmiş hammaddenin Merkez'e geri alınması gerçek bir Mikro yazmasıdır: ayrıca onay ister ve **yeni sürüm fabrikaya kurulduktan sonra**
yapılmalıdır (kurulu sürüm yeni iş emirlerinde Rezerv'e taşımaya devam eder).
