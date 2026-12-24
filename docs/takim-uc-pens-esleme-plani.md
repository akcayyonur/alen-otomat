# Takım-uç-pens eşleme — plan (2026-12-23)

**Durum (2026-12-24):** dört aşama da kodlandı ve tarayıcıda örnek programlarla denendi. Gerçek yazıcıdan baskı ve fabrikada kullanım denenmedi.

## İstek (kullanıcı)
Planlama > Üretim altında yeni ekran. Amaç şirket hafızası: ayar yaparken "bu programda nereye ne takılacak" görülsün,
usta giderse baştan öğrenilmesin.
- Ürün kartlarındaki gibi şirket klasörleri → o şirketin programları → programa tıklayınca `T` içeren satırlara takım/uç eşlemesi.
- Takım/uç, "Takım ve Pens Takip" listesinden yazıp seçilir (hammadde seçimi gibi). Her `T` için bir not (ör. "takımı 15 mm açıkta bağla").
- Pens program düzeyinde: birden çok alternatif pens olabilir, biri takılır. CNC-09 (kayar otomat) aynı anda 2 pens kullanır.

## Veriden görülenler (masaüstündeki `alen\CNC1…CNC8` klasörleri, salt okuma)
- 4.160 program dosyası, 1.320 benzersiz ad (çoğu kopya); 4.094'ü iki kanallı (`$1`, `$2`).
- `T` yazımı 1, 2 ve 4 haneli (`T4`, `T43`, `T3636`, `T0136`). Program başına ortalama 6 farklı T (en çok 17).
- Aynı adlı 734 program birden çok tezgahta; 439'unda T kümesi farklı. Örnek `SR001-002`: CNC1'de `T34`, CNC3 ve CNC4'te aynı yerde `T32`.
- Birçok T satırında zaten `//` yorumu var (ör. `//BOY ALMA`).
- Takım listesi (dev veritabanı): 404 kayıt, 88 kategori. **Uç ile takım arasında şu an bağlantı yok** (düz liste).

## Kararlar (kullanıcı cevapları, 2026-12-23)
1. Programlar sistemdeki **program kütüphanesinden**; kopya çok olduğu için ürün kartlarındaki **program eşlemesi** de kullanılır.
2. Kopyaların tezgah farkı aşağıdaki "varyant" yaklaşımıyla ele alınır (kullanıcı onayladı).
3. `T43`/`T4`, `T3636` gibi kodların fiziksel olarak aynı yuva olup olmadığı önemli değil: her T kodu olduğu gibi gösterilir, usta anlar.
4. `$1`/`$2` için aynı: kanal altında yazıldığı gibi gösterilir.
5. **Uç takıma bağlıdır** (bir takımın farklı uçları olur). Listede olmayan önce "Takım ve Pens Takip"e eklenir; bu ekrandan yeni kayıt açılmaz.
6. ARIX'te tek pens yuvası (alternatifli), CNC-09'da iki yuva.
7. CNC-09 programları: kablo çekilince FANUC'tan (FOCAS) program çekme denenecek; olmazsa programlar elle eklenecek.
8. Diğer ekranlardaki gibi rol sistemi (Görebilir/Yazabilir) + ilk onaydaki gibi isim yazma.

## Tasarım
- Liste: 19 müşteri grubu (ürün kodunun son 3 hanesi; `.016` = Qmet), arama, ürün başına programlar. Program → ürün bağlantısı program eşlemesinden,
  yoksa adından (`SR004-016` → `SR004.016`).
- **Varyant:** aynı adlı kopyalardan T listesi aynı olanlar tek eşleme paylaşır; farklı olanlar ayrı sekme olur (ör. "CNC1" / "CNC3, CNC4").
  Usta tezgah seçmek zorunda kalmaz; bir varyanttan diğerine "eşlemeyi kopyala" düğmesi.
  Ortak eşlemeden ayrılan kopya (programı düzenlenip T listesi değişen) eskisinin eşlemelerini kendiliğinden alır;
  satırlar "… eşlemesinden alındı, kontrol edin" diye işaretlidir (ekran ve ayar kartı), "Doğru" ya da değiştirme işareti kaldırır.
  Sınır: eşleme girildikten SONRA kütüphaneye eklenip hiç ortak kaydedilmemiş kopya boş başlar.
- Program sayfası: `$1`/`$2` altında her T kodu bir kez: kullanıldığı satırlar, programdaki yorum, **Takım**, **Uç** (isteğe bağlı), **Not**.
  Program metni T satırları vurgulu.
- Eşleme anahtarı (program, varyant, kanal, T kodu) — satır numarası değil; program düzenlenince bozulmaz.
- Uç seçimi: seçilen takımın uçları önce gelir.
- Pens: program başına yuva(lar) ve her yuvada alternatifler; CNC-09'da iki yuva.
- Değişiklik geçmişi (kim, ne zaman, eski → yeni).
- Sonra: Tezgah başından "Ayar bilgisi" ve yazdırılabilir ayar kartı.
- Aşamalar: (1) liste + T eşleme + not, (2) pens, (3) kopyalama + geçmiş, (4) tezgah başı ve yazdırma.

## Ön koşul
- Fabrika PC'sinde tornaların programları kütüphaneye alınmış olmalı ("Tüm programları kütüphaneye al…", tezgah başına).

## Takım–uç bağlantısı (kullanıcı onayladı, 2026-12-23)
- Usta bir takımla uç seçtiğinde bu çift hatırlanır; sonraki seçimde o takımın uçları başta gösterilir.
- "Takım ve Pens Takip"te uç eklerken/düzenlerken hangi takıma ait olduğu seçilebilir.
- Mevcut 164 uç önceden elle bağlanmaz; bağlantılar kullanımla dolar.

## Açık soru
- Yok. Kodlanabilir.
