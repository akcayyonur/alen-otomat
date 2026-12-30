/**
 * Planlama HTTP uclari: /api/planning/*  (YALNIZ yonetici: izin tablosunda listede olmayan her /api yolu admin'dir).
 *
 *   GET  /api/planning/summary                          sayilar + son iceri almalar
 *   GET  /api/planning/products?q=&limit=&offset=       urun karti listesi / arama
 *   POST /api/planning/products                         yeni urun karti (JSON)
 *   GET  /api/planning/products/:kod                    urun + bagli programlar
 *   PUT  /api/planning/products/:kod                    urun karti duzenleme (JSON; duzenlenen kart iceri almada ezilmez)
 *   POST /api/planning/products/:kod/drawings?name=     Teknik Resim Takip ekranindan ELLE teknik resim (PDF) yukle (govde = ham PDF; klasorden eslemeyle AYNI yan etkiler: rev no + bitmemis is emirlerine baglanma)
 *   GET  /api/planning/packing/sheet?day=&shift=       PAKETLEME FORMU (EYS.FR.007) vardiya sayfasi (GUN GUN);  PUT .../packing/sheet/air {day, shift, airBar}  hava basinci
 *   GET  /api/planning/packing/range[.csv]?from=&to=   "ARALIK" gorunumu (2026-12-17): secili tarih araligindaki TUM satirlar + gun x vardiya toplamlari + genel
 *        toplam (vars. #dayRange ile AYNI - bu ayin basindan bugune, en cok 400 gun); CSV &view=satirlar|gun-gun (vars. satirlar)
 *   POST /api/planning/packing/rows {stockCode, operator, woNo?, boxes, boxQty, halfQty?, visualCheck?, scrapQty?, note?}  satir ekle (standart koli ici adet ogrenilir);
 *        PUT|DELETE .../packing/rows/:id  duzelt / iptal (?reason=);  GET .../packing/suggest?stockCode=  koli ici adet onerisi, is emirleri, etiket dosyalari;
 *        GET .../packing/product-search?q=&limit=  urun secmek icin DAR arama (programs/product-search'un kopyasi degil: ekranin KENDI yetkisinden gecer)  (operator + yonetici)
 *        GET .../packing/cards?woNo=  secilen is emrindeki urun tanitim kartlari (crates'in KENDI yetkisine bagimli degil, IZLENEBILIRLIK: satiri karta/tezgaha baglamak icin)
 *   GET  /api/planning/packing/specs?q=&limit=&offset=   PAKETLEME LISTESI (EYS.LS.005): koli boyutu/kasa ozelligi/kat sayisi/koli ici adet/etiket/agirlik
 *   PUT  /api/planning/packing/specs/:kod                 duzenle (yalniz gonderilen alanlar);  POST .../packing/specs/import  Excel'den ilk aktarim (govde = ham .xlsx, yalniz yonetici)
 *   GET  /api/planning/(drawing|sticker)-folder         TEKNIK RESIM / ETIKET klasoru durumu;  PUT .../dir {dir}  klasoru ayarla;  POST .../match {update?}  dosyalari urun koduna gore urun kartlarina esle (yonetici)
 *   GET  /api/planning/product-files/:id                urun kartindaki dosyayi indir/ac (urunler/teknikresim/paketleme ekranlarindan HERHANGI BIRINDE okuma yetkisi yeterli, bkz. policy.js);  DELETE ... kaldir (yonetici)
 *   POST /api/planning/import?filename=&keepOld=1       Excel'den CSV ya da .xlsx (govde = ham dosya; tur icerikten anlasilir, .xlsx'te tum sayfalar taranir)
 *   GET  /api/planning/sources                          KAYNAK KLASORU durumu: klasor, dosyalar ve her birinin son iceri almaya gore durumu (yeni/degisti/ayni)
 *   PUT  /api/planning/sources/dir {dir}                kaynak klasorunu ayarla (bos = varsayilan);  POST .../sources/refresh {force?}  klasoru oku, degisenleri uygula (yalniz yonetici)
 *   GET  /api/planning/mikro                            MikroAPI durumu (yapilandirildi mi, son senkron); POST .../mikro/test baglanti denemesi; POST .../mikro/refresh {} canli SQL ile senkronize et (yalniz yonetici)
 *   POST /api/planning/work-orders/import-legacy        Eski Excel is emri sisteminden BIR KEZLIK gecis (govde = ham .xlsx): renk -> durum (yesil=bitti/kirmizi=iptal/diger=planlandi), idempotent (yalniz yonetici)
 *   GET  /api/planning/orders?q=&open=1&limit=          siparisler (musteri siparis no + evrak no ile gruplu)
 *   GET  /api/planning/orders/lines?customerKey=&custOrderKey=&docKey=   bir siparisin satirlari
 *   GET  /api/planning/work-orders?q=&status=&machine=  is emirleri (status: aktif | planlandi | uretimde | uretimde-bitti | bitti | iptal | tumu)
 *   POST /api/planning/work-orders                      yeni is emri (JSON: lineId ya da stockCode, targetQty, machineId, dueDate, sampleQty ...)
 *   GET  /api/planning/work-orders/next                 siradaki is emri numarasi;  PUT .../sequence {last}: numara tabanini ayarla
 *   GET/PUT /api/planning/work-orders/:no               is emri (olaylar, siparis satiri, gerceklesen uretim) / guncelle;  POST .../:no/cancel {reason}
 *   POST .../:no/start {machineId?, startAt?, person?, fields?}   uretime baslat;  POST .../:no/finish {endAt?, person?}  bitir (sonuc dondurulur)
 *        GET .../work-orders?samples=0 numune is emirlerini listeye almaz
 *   GET  /api/planning/shop/samples?machine=&q=          "Numune formu baslat" listesi: karari bekleyen, tezgahta isi surmeyen numuneler
 *   POST /api/planning/shop/samples/:id/start {machineId, targetQty, person?, startAt?}   numune isaretli is emri acip uretime baslatir
 *        (Mikro'da hammadde rezerve etmez); yanit work-orders/:no/start ile ayni (warnings dahil)
 *   POST .../:no/reopen                                 yanlislikla bitirileni uretime geri al (elle bitirilmisse PLANLANDI'ya doner)
 *   POST .../:no/reassign-machine {machineId} (yalniz yonetici)  yanlis tezgaha baglanmis (UretIMDE) is emrini DOGRU tezgaha tasir (eski tezgahtaki sayim kaybolur, uyari doner)
 *   POST .../:no/finish-manual {qty, finishedAt?, note?} hic baslatilmamis eski is emrini GERIYE DONUK, ELLE bitirir (adet telemetriden SAYILMAZ, sonucta source:'elle')
 *   POST .../:no/correct-qty {qty, note?} (yalniz yonetici)  BITMIS is emrinde adedi DOGRUDAN duzeltir, "geri al + yeniden bitir" GEREKMEZ
 *                                          GECICI: bitmis urun depo akisi (asagida) acilinca kaldirilmali/kisitlanmali, bkz. planning.js correctFinishedQty
 *   POST .../:no/second-pass {note?}                     Ikinci gecis (tak-cikar) BASLAT - yalniz BITMIS is emrinde (second-pass.js); result.produced'a DOKUNMAZ
 *   GET  /api/planning/second-pass/:id                   ikinci gecis kaydi (canli sayimla);  POST .../:id/finish {note?} tamamla;  POST .../:id/cancel {reason}
 *   GET  /api/planning/price-studies?q=&status=          FIYAT CALISMASI listesi (urun karti acilmadan onceki on calisma; `products` ile baglanmaz; q baslik/dosya adi/hammadde/not arar)
 *   POST /api/planning/price-studies?title=&name=       yeni calisma: govde = ham PDF (yalniz yonetici)
 *   GET  /api/planning/price-studies/:id                 ayrinti;  GET .../drawing.pdf  teknik resim;  DELETE .../:id  (yalniz yonetici)
 *   PUT  /api/planning/price-studies/:id/fill {material, plannedSec, note?}   usta hammadde+sure doldurur ('fiyat' ekranina yazabilen rol)
 *   GET  /api/planning/samples?q=&status=                NUMUNE TAKIP listesi (EYS.FR.012; `products` ile baglanmaz, musteri/alen urun kodu serbest metin)
 *   POST /api/planning/samples                            yeni numune formu ac (yalniz musteri zorunlu; customerGroupCode+codePrefix birlikte verilirse YENI urun kodu uretir, bkz. asagi)
 *   GET/PUT /api/planning/samples/:id                      ayrinti / duzenle (uretim+gonderim alanlari + machineId zamanla doldurulur);  DELETE .../:id  (yalniz yonetici)
 *   POST .../samples/:id/decide {status:'onaylandi'|'reddedildi', decidedOn?, note?}   musteriden gelen karar (e-posta ile gelir, elle girilir)
 *   POST .../samples/:id/reopen                            yanlis isaretlenen karari geri al ('bekliyor'a doner)
 *   PUT  /api/planning/samples/sequence {last}              numara tabani (kagittaki SERI NO ile cakismasin; yalniz yonetici)
 *   GET  /api/planning/samples/stats?from=&to=             ret analizi: karar tarihine gore onay/ret dagilimi + ret orani, ayni aralikta talep edilen/bekleyen sayisi (vars. aralik bu ayin basindan bugune)
 *   GET  /api/planning/samples/customer-groups             YENI URUN KODU icin sabit musteri grubu listesi (19 grup, kodun sonundaki 3 hane)
 *   GET  /api/planning/samples/next-stock-code?group=&prefix=   siradaki kod ONIZLEMESI (rezerve ETMEZ; prefix: SR|Nİ)
 *   POST .../samples/:id/retry-mikro-product                 Mikro'da YENI stok karti olusturmayi elle yeniden dener (yalniz auto-generated numunede; GERCEK MIKRO'YA KARSI HENUZ DENENMEDI)
 *   POST .../samples/:id/retry-mikro-weight                  Mikro'daki stok kartinin agirligini elle yeniden dener (ayni kisit; GERCEK MIKRO'YA KARSI HENUZ DENENMEDI)
 *   GET  /api/planning/samples/materials?q=&limit=           hammadde ara (Mikro'dan canli, HM%; hammadde ekranindaki ucla AYNI mikroStock.searchMaterials, numune-ozel dar uc)
 *   GET/POST /api/planning/samples/:id/drawings              numuneye yuklenen teknik resimler (PDF) listesi / yukle (govde = ham PDF, ?name=)
 *   GET/DELETE .../samples/:id/drawings/:did                 tek PDF'i goruntule/indir / kaldir
 *   GET  /api/planning/supply-requests?q=&status=         SIPARIS FISI listesi (atolye malzeme/takim talebi; `products` ile baglanmaz; status: bekliyor|verildi|geldi)
 *   POST /api/planning/supply-requests {requestedBy, requestedOn?, note?, lines:[{qty, item, brand?}]}   yeni fis (en az bir kalem zorunlu)
 *   GET/PUT /api/planning/supply-requests/:id              ayrinti / duzenle (lines gonderilirse TUM kalemler degisir);  DELETE .../:id  (yalniz yonetici)
 *   POST .../supply-requests/:id/order                     "sipariş verildi" (bekliyor -> verildi);  POST .../receive  "teslim alindi" (verildi -> geldi);  POST .../back  bir adim geri al
 *   GET  /api/planning/quarantine?q=&status=             HURDA GIRISI listesi (karantina giris-cikis, EYS.FR.043; `products` ile baglanmaz)
 *   POST /api/planning/quarantine                         yeni giris-cikis kaydi ac (urun tanimi, uygunsuzluk tanimi, giris tarihi/personeli)
 *   GET/PUT /api/planning/quarantine/:id                   ayrinti (tashih gecmisi + toplamlar) / duzenle;  DELETE .../:id  (yalniz yonetici)
 *   POST .../quarantine/:id/exit {exitReason, exitedOn?, exitedBy}   cikis yap (yalniz acik kayitta)
 *   POST .../quarantine/:id/reopen                         yanlislikla yapilan cikisi geri al ('acik'a doner)
 *   POST .../quarantine/:id/corrections {doneOn?, operator, description, qty, okQty?, scrapQty?, manHours?, note?}  TASHIH ekle (EYS.FR.049; yalniz acik kayitta)
 *   DELETE /api/planning/quarantine/corrections/:id         yanlis tashih satirini sil (yalniz yonetici)
 *   GET  /api/planning/quarantine/hurda-deposu?from=&to=    KARANTINA DEPOSU (Mikro dep_no=5): "Hurda deposu" sekmesi, Karantina->Hurda(3) basarili transferleri
 *   POST .../quarantine/:id/depot/retry-giris                basarisiz Karantina GIRIS'ini elle yeniden dener (normalde batchQty guncellenince kendiliginden tetiklenir)
 *   POST .../quarantine/:id/depot/retry-hurda                basarisiz Karantina->Hurda gonderimini elle yeniden dener (hurda hic otomatik ertelenmez, tek kurtarma yolu budur)
 *   GET  /api/planning/devices?q=&active=&usable=&calibration=&category=&name=&department=   OLCUM CIHAZLARI TAKIP listesi (EYS.LS.006); kalibrasyon artik 'gonderildi' de kapsar (elle isaretlenen "kalibrasyona gonderildi" durumu)
 *   POST /api/planning/devices                            yeni olcum cihazi ekle (yalniz kategori+tanim zorunlu)
 *   POST /api/planning/devices/import                      Setup kurulumunda ILK SEFER icin EYS.LS.006 Excel'ini iceri aktar (govde = ham .xlsx)
 *   GET  /api/planning/devices/categories                  filtre acilir kutusu: var olan kategorilerin (Mastar/Kumpas/...) DISTINCT listesi
 *   GET  /api/planning/devices/names                       filtre acilir kutusu: var olan cihaz tanimlarinin (ad) DISTINCT listesi
 *   GET  /api/planning/devices/departments                 filtre acilir kutusu: var olan bolumlerin DISTINCT listesi
 *   GET/PUT /api/planning/devices/:id                      ayrinti (kalibrasyon durumu hesaplanir) / duzenle;  DELETE .../:id  (yalniz yonetici)
 *   GET  /api/planning/devices/:id/similar                  "bu cihazin yedegi var mi": ayni kategori+tanim+marka+olcum araligi+cozunurluk+mastar ozelligini paylasan BASKA cihazlar
 *   GET/POST /api/planning/devices/:id/files?name=         cihaza baglanan PDF'ler (kalibrasyon sertifikasi vb.): liste / yukle (govde = ham PDF);  DELETE .../files/:fileId  kaldir
 *   GET  /api/planning/device-files/:fileId                 yuklenen dosyayi indir/ac
 *   GET  /api/planning/maintenance?q=                      BAKIM (EYS.FR.016 + Bakim Sicil Kartlari): tip->makine->kalem agaci, durum (tamam/yaklasiyor/gecikti) hesaplanir
 *   POST /api/planning/maintenance/import                  Setup kurulumunda ILK SEFER icin Bakim Sicil Kartlari Excel'ini iceri aktar (govde = ham .xlsx, yalniz yonetici)
 *   POST /api/planning/maintenance/types                   yeni makine tipi (yalniz yonetici)
 *   PUT/DELETE /api/planning/maintenance/types/:id          tip duzenle / sil (makinesi varsa silinemez; yalniz yonetici)
 *   POST /api/planning/maintenance/types/:id/items          bu tipin bakim kalemi ekle (periyot alanlari dahil; yalniz yonetici)
 *   PUT/DELETE /api/planning/maintenance/items/:id          kalem duzenle (PERIYODU buradan degisir, ustaya hic gorunmez) / sil (gecmisi varsa silinemez; yalniz yonetici)
 *   POST /api/planning/maintenance/assets                   yeni makine ekle (yalniz yonetici)
 *   PUT/DELETE /api/planning/maintenance/assets/:id          makine duzenle / sil (gecmisi varsa silinemez; yalniz yonetici)
 *   GET  /api/planning/maintenance/assets/:id/logs?itemId=&kind=&from=&to=&limit=   bir makinenin tik/rutin/arizi gecmisi (from/to isteğe bağlı YIL araligi, EYS.FR.016 basilabilir form için)
 *   POST /api/planning/maintenance/assets/:id/logs          tik at (`itemId` ile) ya da serbest rutin/arizi kayit ekle (`itemId` yok)
 *   GET  /api/planning/maintenance/assets/:id/items/:itemId/grid?year=   EYS.FR.016 haftalik/aylik tik kutulari: secili yilin her hafta/ayinda en az bir tik var mi (boolean dizi)
 *   DELETE /api/planning/maintenance/logs/:id                yanlis girilen tik/kayit sil (yalniz yonetici)
 *   GET/PUT /api/planning/maintenance/auto-tick {enabled}     otomatik tik anahtari (usta tiklemiyor, sistem periyodu gelince rastgele saatte kendisi tikler; yalniz yonetici)
 *   GET/PUT /api/planning/maintenance/shift-roster {gunduz:[], gece:[]}   vardiya kadrosu: "kontrol" tikinde Kim alanini oturum hesabi yerine o anki vardiyanin isim(ler)i doldurur (yalniz yonetici)
 *   GET  /api/planning/tool-setups[/items|/program]      TAKIM-UC-PENS ESLEME (tool-setup.js): programlar + musteri gruplari; secim aramasi (?kind=holder|insert|pens&q=&holderId=);
 *        program sayfasi (?name=). PUT .../program/tool {name, variant, channel, code, holderId?, insertId?, note?, person?};
 *        POST .../program/copy {name, from, to};  POST|DELETE .../program/pens {name, slot, itemId}
 *   POST /api/planning/tool-items/:id/holders {holderId};  DELETE .../holders/:holderId   ucu takima bagla / baglantiyi kaldir
 *   GET  /api/planning/tool-items?q=&limit=&offset=      TAKIM VE PENS TAKIP (EYS.LS.026 + Takim Uclari/Tutuculari): liste/arama
 *   POST /api/planning/tool-items                        yeni kayit (yalniz kategori+tanim zorunlu)
 *   GET  /api/planning/tool-items/categories             kayitli kategoriler (DISTINCT, alfabetik)
 *   POST /api/planning/tool-items/import                 Excel'den iceri aktar (govde = ham .xlsx; her sayfa sirayla denenir)
 *   GET/PUT /api/planning/tool-items/:id                 ayrinti / duzenle;  DELETE .../:id  (yalniz yonetici)
 *   GET  /api/planning/drawing-tracking?q=&customer=&limit=&offset=   TEKNIK RESIM TAKIP (EYS.LS.007): sistemdeki her urunun resim durumu/rev no/tarihleri; `customer` TAM eslesme (musteriye gore filtre)
 *   GET  /api/planning/drawing-tracking/customers        EYS.LS.007 kayitlarindaki DISTINCT musteri adlari (filtre acilir kutusu icin)
 *   PUT  /api/planning/drawing-tracking/:kod                izleme alanlarini duzenle (yalniz gonderilen alanlar degisir)
 *   GET  /api/planning/drawing-tracking/:kod/files           bu urunun CIZIM dosyalari (DAR uc, 'urunler' okuma GEREKMEZ; satira basinca PDF acma + "Duzenle" dosya listesi/yukleme bunu kullanir); {items, previous}: previous = arsivlenen bir onceki revizyon (en cok 1)
 *   POST /api/planning/drawing-tracking/import              gercek EYS.LS.007 Excel'ini ilk aktar (govde = ham .xlsx, yalniz yonetici)
 *   GET  /api/planning/bank/statements[/:id]             BANKA FISLERI (bank-slips.js): yuklenen ekstreler / fisleri. Mikro'ya YALNIZ .../slips/:id/send yazar.
 *   POST /api/planning/bank/statements?filename=         ekstre yukle (govde = ham .xlsx);  DELETE .../:id  yuklemeyi sil;  POST .../:id/check  Mikro ile karsilastir
 *   PUT  /api/planning/bank/slips/:id {accountCode?, kind?, date?, amount?, fee?, tax?, skipped?, note?};  GET /api/planning/bank/accounts?q=   hesap arama
 *   GET  /api/planning/bank/slips/:id/draft              fisin Mikro'ya yazilacak olan hali; yalniz gosterim, hicbir sey gonderilmez
 *   POST /api/planning/bank/slips/:id/approve|unapprove  onay;  POST .../statements/:id/approve-all  hepsini onayla
 *   POST /api/planning/bank/slips/:id/send               ONAYLI tek fisi Mikro'ya yaz (yalniz yonetici)
 *   GET  /api/planning/downtime-codes                   durus nedeni kodlari (D1-D46, Z1-Z4) ve gruplari
 *   GET  /api/planning/shop/overview                    fabrika PC'si ana ekrani: tezgah basina durum, uretimdeki is emri, bekleyenler, nedeni sorulmamis duruslar
 *   GET  /api/planning/shop/stops?machine=&hours=       bir tezgahin OLCULMUS duruslari ve baglanmis nedenleri
 *   GET  /api/planning/shop/setup?machine=&program=|stockCode=   AYAR BILGISI (takim-uc-pens eslemesi, yalniz okur); birden cok program uyarsa {choices}
 *   POST /api/planning/shop/downtime-reasons            duruse neden bagla (JSON: machineId, from, to, code, note?, person?);  DELETE .../:id kaldir
 *   GET  /api/planning/crates?woNo=&machine=&state=&q=   kasalar (Urun Tanitim Karti): state = aktif | acik | kapali (paketleme bekleyen; ret HARIC) | paketlendi | ret (kartta ret tikli, paketlemeye gitmez) | iptal | tumu;
 *                                                        q verilirse kart no ile arar (DURUM yok sayilir - ret/iptal dahil bulunur)
 *   GET  /api/planning/crates/:id                       kasa + kart bilgileri;  POST .../:id/close {person?}  kapat;  .../:id/pack {qty, person?}  paketleme adedi;  .../:id/void {reason}  iptal
 *   POST /api/planning/work-orders/:no/fields {fields: {usedMaterial?, gkkReportNo?, firstApprovalNo?, measuredNetKg?, measuredCycleSec?, note?}} tezgah basindan duzenleme (operator + yonetici)
 *   GET  /api/planning/work-orders/:no/measurements  olcu kontrolu (plan + sutunlar);  PUT .../:no/measure-plan {rows: [{label, nominal?, lower?, upper?}]};  POST .../:no/measurements {slot?, values, checks, person?}  (operator + yonetici)
 *   GET  /api/planning/crates/:id/sheet             urun tanitim kartinin olcu kontrol foyu (kartin zaman araligindaki olcumler)
 *   POST /api/planning/work-orders/:no/cards {person?, gkkReportNo?, steps?, reject?} URUN TANITIM KARTI BAS (steps: yikama/kurutma/tavlama kutulari; reject: URUN RET tiki, ret kasa paketlemeye gitmez) (tek adim: kasa doldu; kart numarasini sistem verir, kasa kaydi kapali olusur);
 *   POST /api/planning/work-orders/:no/crates {person?} uretimdeki is emrinde yeni kasa ac (eski iki adimli akis; kart numarasini sistem verir);  PUT /api/planning/crates/sequence {last}: kart sirasi tabani (yonetici)
 *   GET  /api/planning/material/need                    hammadde IHTIYACI (acik is emirlerinin TAMAMI; eldeki = Merkez + Rezerv; is emri ve hammadde bazinda eksik/fazla; yalniz hesap);  .../need/:no  tek is emrinin satiri ve grubu
 *   GET  /api/planning/material/stock                   DEPO STOGU (Mikro goruntusu): hammadde bazinda Merkez (stockKg) ve Rezerv (rezervKg) kg
 *   GET  /api/planning/material/consumption?from=&to=&fis=&hidden=1   gerceklesen SARFIYAT (biten is emirleri; fis: bekleyen | girildi | tumu; hidden=1: yalniz GIZLENMIS satirlar);  .../consumption.csv?...&view=is-emri|hammadde
 *   POST /api/planning/material/fis {orders[], docNo?, kg?, note?, sendVirman?}   sarfiyat fisini GIRILDI isaretle - varsayilan (sendVirman!==false) her is emri icin ONCE gercek Mikro virman fisi (Merkez'den CIKAN) GONDERIR, SONRA isaretler (2026-12-21); biri basarisiz olursa isaretlenmez, digerleri etkilenmez (yanit {marked,kg,failed[]}); sendVirman:false -> eski SALT YEREL davranis ("Virman fisi kes (Mikro)…" ile ELLE, farkli hammadde/kg ile zaten gonderilmis is emirleri icin);  POST .../fis/undo {orders[]}  geri al
 *   POST /api/planning/material/consumption/hide {orders[]}   is emrini bu rapordan GIZLE (yalniz fisi bekleyen; kayit SILINMEZ);  POST .../unhide {orders[]}  geri getir
 *   GET  /api/planning/material/catch-up?cutoffMs=        bir fiziksel SAYIM ANINDAN SONRA gercek tuketim (2026-12-14): biten is emirlerinin DONDURULMUS toplami DEGIL, HAM uretim olaylarindan [max(cutoffMs, baslangic), bitis] penceresindeki GERCEK adet -> sayimdan ONCE baslayip SONRA biten is emrinin sayim ONCESI kismi IKINCI KEZ dusulmez; her hammadde grubu sentKg/remainingKg/stockKg/shortKg tasir (2026-12-15: sentKg=su ana kadar GERCEKTEN gonderilmis kg, remainingKg=kg-sentKg, shortKg artik remainingKg ile Merkez bakiyesi kiyaslanarak, hic senkron yoksa null)
 *   POST /api/planning/material/catch-up/virman-send {cutoffMs, material, kg, note?}   catch-up panelindeki bir hammaddenin KALAN kg'ini Merkez'den CIKAN virman fisiyle gonderir VE (basarili/basarisiz) KAYDEDER (material-catchup.js) - bir sonraki materialCatchUp() cagrisi bu kg'i remainingKg'den DUSER, AYNI hammadde yanlislikla IKINCI KEZ gonderilmez
 *   POST /api/planning/material/catch-up/merge-cutoff {fromCutoffMs, toCutoffMs}   iki FARKLI "sayim ani"nda (ör. kullanici "Sayim ani" sifirlanip farkli saat yazdigi icin) ayri ayri birikmis gonderim gecmisini TEK cutoff altinda birlestirir - SAF SQL re-key, Mikro'ya HICBIR ISTEK GITMEZ (yalniz admin, 2026-12-15)
 *   GET  /api/planning/material/catch-up/reconcile?cutoffMs=        Mikro'da GERCEKTEN gonderilmis ama bu cutoff'un defterine hic yazilmamis virman kayitlarini kg'a gore esler (cutoff farki VE hammadde degisikligi ikisi icin de) - adaylari (candidates/ambiguousSends/ambiguousRows) doner, HICBIR SEY YAZMAZ
 *   POST /api/planning/material/catch-up/reconcile {cutoffMs, matches:[...]}   yukaridaki adaylardan ADMIN'in onayladiklarini deftere yazar - Mikro'ya HICBIR YENI istek gitmez (gonderim zaten gercekten olmus), idempotent (ayni evrak ikinci kez eklenmez)
 *   GET  /api/planning/material/mikro/depots             Mikro'daki GERCEK depo listesi (canli okuma, salt SELECT)
 *   GET  /api/planning/material/mikro/materials?q=       hammadde (HM%) arama (canli okuma, salt SELECT)
 *   POST /api/planning/material/mikro/transfer-preview|transfer-send {fromDepotNo, toDepotNo, stockCode, kg, note?, belgeNo?}   DEPOLAR ARASI SEVKIYAT fisi: onizle (govde kurulur, GONDERILMEZ) / gonder (yalniz MIKRO_WRITE_ENABLED=1 ise; yoksa 409 mikro-write-disabled). belgeNo -> Mikro'nun sth_belge_no'su ("Belge No" ekrani), is emri numarasini tasimak icin kullanilir
 *   POST /api/planning/material/mikro/virman-preview|virman-send {depotNo, stockCode, kg, note?, belgeNo?}   SARFIYAT (stok virman) fisi: ayni kurallar
 *   GET  /api/planning/material/quarantine?status=    HAMMADDE KARANTINASI (yanlis teslimat): kayitlar (Merkez->Karantina sevkiyati + "Iade"de sarf ile dusme)
 *   POST /api/planning/material/quarantine {stockCode, stockName?, kg, note?}   "Karantinaya aktar": kaydi olusturur VE Merkez(1)->Karantina(5) sevk fisini hemen dener (MIKRO_WRITE_ENABLED kurali ayni)
 *   POST /api/planning/material/quarantine/:id/retry-transfer   basarisiz sevkiyati elle yeniden dener
 *   POST /api/planning/material/quarantine/:id/return   "Iade": Karantina depodaki TAM miktari sarf (virman, CIKAN) fisiyle duser
 *   DELETE /api/planning/material/quarantine/:id   yanlislikla acilmis kaydi sil (Karantina'da GERCEKTEN duran bir kayit silinemez, once Iade edilmeli)
 *   GET  /api/planning/material/stock-count          HAMMADDE SAYIMI: tasilaklarin listesi (dosya, depo, bekliyor/onaylandi/reddedildi sayilari)
 *   POST /api/planning/material/stock-count?depotNo=&depotName=&filename=&note=   fiziksel sayim Excel'ini TASLAK satirlara cevirir (govde = ham .xlsx; Mikro'ya hicbir sey yazilmaz)
 *   GET  /api/planning/material/stock-count/:id      bir sayimin tum satirlari (esleme, bilinen/sayilan kg, fark, durum, gonderim durumu)
 *   DELETE /api/planning/material/stock-count/:id    yanlis/eski bir sayim dosyasini TAMAMEN siler (Mikro'ya GONDERILMIS bir satiri varsa silinemez)
 *   PUT  /api/planning/material/stock-count/lines/:id {countedKg?, stockCode?}   bekleyen satiri duzelt (stockCode: elle hammadde esle)
 *   POST /api/planning/material/stock-count/lines/:id/approve {stockCode?}   onayla (stockCode verilirse once esler)
 *   POST /api/planning/material/stock-count/lines/:id/reject    reddet
 *   POST /api/planning/material/stock-count/:id/approve-matched   tam eslesen TUM bekleyen satirlari toplu onayla
 *   GET  /api/planning/material/stock-count/lines/:id/preview   onayli satirin Mikro'ya gonderilecek govdesini GONDERMEDEN gosterir
 *   POST /api/planning/material/stock-count/lines/:id/send   onayli satirin FARKINI Mikro'ya stok virman fisiyle yazar (MIKRO_WRITE_ENABLED kurali ayni); basarili olunca material_stock HEMEN guncellenir
 *   POST /api/planning/material/stock-count/:id/send-all   onayli+farki olan+henuz gonderilmemis TUM satirlari sirayla gonderir (bir satirin basarisizligi digerlerini durdurmaz)
 *   GET  /api/planning/work-orders/:no/depot-status      BITMIS URUN DEPO AKISI durumu (uretilen/Gecici'ye aktarilan, paketlenen/Merkez'e sevk edilen, Gecici'de kalan fark; yalniz yonetici)
 *   POST /api/planning/work-orders/:no/depot/finish-transfer    is emri BITINCE: uretilen adedin gonderilmemis kismi Merkez->Gecici (ayni MIKRO_WRITE_ENABLED kurali)
 *   POST /api/planning/work-orders/:no/depot/packing-transfer   PAKETLENINCE: paketlenen adedin gonderilmemis kismi (delta) Gecici->Merkez
 *   POST /api/planning/work-orders/:no/depot/clear-remaining     ELLE (geri alinamaz): uretim-paketleme farkini Gecici depodan CIKAN virmanla temizler; yalniz bitti durumunda
 *   GET  /api/planning/efficiency?from=&to=&machine=&stockCode=    verimlilik raporu (is emri x vardiya; yalniz yonetici); stockCode verilirse
 *        totals/matrix/days/machines/segments/atRisk O URUNE filtrelenir (urun bazli ekran), `products` HER ZAMAN tum urunler (secici icin).
 *        .../efficiency.csv?...&view=gunluk|matris|urun|tezgah (stockCode burada da gecerli)
 *   GET  /api/planning/downtime-report?from=&to=&machine=    durus raporu (neden kodu dakikalari, nedeni belirsiz);  .../downtime-report.csv?...&view=durus|durus-kod-gun
 *   GET  /api/planning/cycle-compare?from=&to=&machine=&stockCodes=   cevrim karsilastirma (planlanan <-> olculen cevrim, yalniz yonetici):
 *        stockCodes bos ise `products` TUM urunler (urun bazli gorunum + gun-bazli secim icin arama kaynagi), `days` bos; stockCodes verilirse (virgulle)
 *        `products`/`days` o urunlere filtrelenir (gun-bazli gorunum). .../cycle-compare.csv?...&view=urun|gun
 *   GET  /api/planning/scrap-report?from=&to=&machine=&minProduced=&stockCodes=   hurda analizi "Analiz" sekmesi (uretim/karantina + paketleme hurdasi birlesik, URUN
 *        bazinda toplanir, yalniz BITMIS is emirleri; yalniz yonetici): `products` TOPLAM uretilen adedi `minProduced`'i (vars. 2000) asan urunler;
 *        stockCodes verilirse (virgulle) o urunlerin TEK TEK is emirleri `orders`'ta da doner (drill-down). .../scrap-report.csv?...&view=urun|is-emri
 *   GET  /api/planning/scrap-quantities?from=&to=   hurda analizi "Miktarlar" sekmesi (2026-12-16/17, yalniz yonetici): urun basina Paketleme/Uretim/Musteri
 *        AYRI sutunlarda (Hurda Girisi'nin "uygunsuzluk tespit yeri" alanina gore); TARIH ARALIGINA gore suzulur (vars. bu ayin basindan bugune, en cok 400
 *        gun, #dayRange ile AYNI); is emri baglantisi/tezgah/esik filtresi hala YOK. .../scrap-quantities.csv?...
 *   GET  /api/planning/programs                         tornalarda gorulen programlar + esleme durumu (operator + yonetici; esleme yazma uclari da)
 *   GET  /api/planning/programs/product-search?q=&limit=  eslemede urun secmek icin DAR arama {total, items: [{stockCode, name, customerCode}]} (operator + yonetici; urun karti degil)
 *   PUT  /api/planning/programs/map                     {program, stockCode}: programi urune bagla
 *   DELETE /api/planning/programs/map?program=          eslemeyi kaldir
 *   POST /api/planning/programs/confirm-exact           tek adayli onerilerin hepsini onayla; govde {kind?} 'musteri-kodu' verilirse musteri koduyla tek adayli onerileri onaylar (vars. 'kod' = stok koduyla birebir)
 *   GET  /api/planning/gkk?q=&erpMaterial=&stockCode=   GKK rapor numaralari (EYS.FR.011; okuma: giris yapmis herkes); erpMaterial = is emrinin hammadde kodu -> eslesenler `matches`'te
 *   POST /api/planning/gkk, PUT|DELETE .../gkk/:id   (2026-12-03'ten beri 'gkk' ekranina YAZABILEN her rol, yalniz admin degil);  PUT .../gkk/sequence {last}   (yonetici)
 *   GET  /api/planning/gkk/:id/files                     bu kaydin rapor numarasina bagli kalite raporu PDF'leri (satirin ustune basinca acilir; okuma: giris yapmis herkes)
 *   POST /api/planning/gkk/:id/files?name=               elle PDF yukle (govde = ham PDF; guncel dosya listesini doner; GKK "Duzenle" penceresinden; 'gkk' yazabilen her rol)
 *   GET  /api/planning/gkk/:id/approval                  kalite kontrol onayi (EYS.FR.006, dijital; yoksa approval:null; okuma: giris yapmis herkes)
 *   GET  /api/planning/gkk/:id/approval/suggest?boruCubuk=  EYS.TL.001'den onerilen kriter satirlari (yalniz oneri; okuma: giris yapmis herkes)
 *   PUT  /api/planning/gkk/:id/approval                  onay formunu kaydet ("Onayla"/"Onayi duzenle" ayni uc; 'gkk' yazabilen her rol)
 *   GET  /api/planning/gkk-folder                        GKK KALITE RAPORU klasoru durumu;  PUT .../dir {dir}  klasoru ayarla;  POST .../match {}  dosyalari HAMMADDE CINSINE gore GKK kayitlarina esle (tek seferlik; yonetici)
 *   GET  /api/planning/gkk-files/:id                     kalite raporu PDF'ini indir/ac (okuma: giris yapmis herkes);  DELETE ... kaldir (yonetici)
 *   GET  /api/planning/first-approvals?q=&year=         ilk onay raporlari / numune takip listesi (EYS.FR.013; okuma: herkes)
 *   POST /api/planning/first-approvals {woNo, person?, again?}   usta tezgah basinda numara alir ya da elle kayit girer; PUT .../:id duzeltir ("ilkonay" yazabilen rol); DELETE .../:id, PUT .../sequence (yonetici)
 *   GET  /api/planning/work-orders/:no/drawings.pdf     is emrinin teknik resimleri TEK PDF'te birlesik (okuma: herkes)
 *   GET  /api/planning/work-orders/:no/print.pdf        is emri FORMU (on sayfa) + teknik resimler (arka sayfalar) TEK PDF'te: ekranda gosterilen ve yazdirilan dosya (okuma: herkes)
 *   POST /api/planning/work-orders/:no/drawings?name=   govde = ham PDF (yonetici);  DELETE .../drawings/:id
 *   GET  /api/planning/measure-reports?q=               olcu raporlari listesi;  GET .../work-orders/:no/measure-report  is emrinin tum olcumleri
 *   PUT  /api/planning/products/:kod/measure-plan {rows}   urun kartinin kalici olcu plani (yonetici)
 *   POST /api/planning/schedule/suggest                 CIZELGELEME ONERISI (OR-Tools CP-SAT; yalniz yonetici): bekleyen is emirlerini tezgahlara onerir, ASLA yazmaz
 *   POST /api/planning/schedule/apply {assignments: [{no, machineId}]}   onaylanan atamalari isler (mevcut updateWorkOrder yolu; baslamis is emri sessizce atlanir)
 *   GET  /api/planning/incoming-orders[/:id]            mail'den siparis TASLAKLARI (PDF/e-posta tablosu); Mikro'ya YAZMAZ, bkz. incoming-orders.js
 *   GET  /api/planning/incoming-orders/product-search?q=&limit=     urun secmek icin DAR arama (programs/product-search'un kopyasi degil: ekranin KENDI yetkisinden gecer)
 *   POST /api/planning/incoming-orders/pdf?kind=&filename=          govde = ham PDF (yeni|revizyon)
 *   POST /api/planning/incoming-orders/email-table?kind=&filename=  govde = ham HTML (e-posta govdesindeki tablo)
 *   PUT  /api/planning/incoming-orders/lines/:id {qty?,deliveryDate?,custOrderNo?,price?,stockCode?}   bekleyen satiri duzeltir (onaydan once her sey duzelenebilir)
 *   POST /api/planning/incoming-orders/lines/:id/approve {stockCode?}   POST .../reject   bekleyen bir satiri karara baglar
 *   POST /api/planning/incoming-orders/:id/approve-matched         tam eslesen TUM bekleyen satirlari tek seferde onaylar (belirsiz/eslesmeyen atlanir)
 *   DELETE /api/planning/incoming-orders/:id                       taslagi siler; gonderilmis siparis Mikro'da duruyorsa silinemez (409)
 *   GET  /api/planning/incoming-orders/mikro/customers?q=&limit=    musteri ara (CARI_HESAPLAR, yalniz admin)
 *   GET  /api/planning/incoming-orders/lines/:id/mikro-customer     urunun siparis gecmisinden musteriyi coz (yalniz admin)
 *   POST /api/planning/incoming-orders/lines/:id/mikro-preview|mikro-send {customerCode?, unitPriceValue?, note?}
 *   GET  /api/planning/incoming-orders/:id/mikro-customer           TASLAGIN TUMU icin: ilk onayli satirin urununden musteriyi coz (yalniz admin)
 *   POST /api/planning/incoming-orders/:id/mikro-preview|mikro-send {customerCode?, note?}   onayli TUM satirlari TEK evrakta (coklu kalem) onizler/gonderir
 *     onaylanmis satiri gercek Mikro siparisine cevirir (SiparisKaydetV2; ARASTIRILDI, GERCEK DENENMEDI, yalniz admin,
 *     mikro-send MIKRO_WRITE_ENABLED=1 olmadan 409 verir; basariyla gonderilen satir(lar) mikroSentAt ile isaretlenir,
 *     ayni satir/taslak IKINCI KEZ gonderilmeye calisilirsa 409 already-sent)
 */
import { PlanningError } from './planning.js';
import { MAX_DRAWING_BYTES } from './quality.js';

/** Excel, kullanilan alani bicimlendirilmis sayfalari yuz binlerce bos satirla disa aktarabilir: genis sinir. */
const MAX_CSV_BYTES = 64 * 1024 * 1024;
const MAX_JSON_BYTES = 100_000;

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

/**
 * CSV'yi UTF-16LE + BOM olarak gonderir (2026-12-11, kullanici bulgusu — gercek bir ekran goruntusuyle: "Cevrim
 * karsilastirma"/"Hurda analizi" CSV'leri Excel'de dogrudan cift tiklanip acilinca Turkce karakterler bozuk
 * cikiyordu, ör. "Ürün" -> "ÃœrÃ¼n"). KANITLANDI: uretilen dosyanin baytlari zaten dogru UTF-8 BOM (`EF BB BF`)
 * tasiyordu (xxd ile dogrulandi) — sorun bizim ürettigimiz bayt dizisinde DEGIL, Excel'in bu dosyayi CIFT
 * TIKLAYIP acarken UTF-8 BOM'u guvenilir sekilde tanimamasinda (bircok Excel kurulumunda bilinen bir davranis).
 * UTF-16LE + BOM (`FF FE`), Excel'in CSV icin COK DAHA ESKI ve GUVENILIR olarak tanidigi bir isaret — JS string'i
 * zaten ic olarak UTF-16 oldugu icin `Buffer.from(text, 'utf16le')` metni hic yeniden yorumlamadan doğrudan
 * baytlara ceviriyor (bilgi kaybi yok). `csvDocument()` (`backend/csv.js`, projedeki TUM CSV'lerin ortak kaynagi)
 * HIC DEGISTIRILMEDI — yalniz bu iki ucun HTTP gonderimi degisti (kullanicinin bildirdigi kapsam bu ikisiydi;
 * diger CSV'ler ayni sorunu tasiyor olabilir ama onlar ayrica istenmedikce dokunulmadi).
 */
function sendCsvUtf16(res, filename, text) {
  res.writeHead(200, { 'content-type': 'text/csv; charset=utf-16le', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' });
  res.end(Buffer.from(text, 'utf16le'));
}

function readBuffer(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', (c) => {
      if (rejected) return; // kalan govde bosa akitilir: istemci yaniti okuyabilsin
      size += c.length;
      if (size > max) {
        rejected = true;
        chunks.length = 0;
        reject(new PlanningError(`İstek gövdesi çok büyük (en fazla ${Math.round(max / 1048576)} MB).`, 413));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!rejected) resolve(Buffer.concat(chunks)); });
    req.on('error', (err) => { if (!rejected) reject(err); });
  });
}

async function readJson(req) {
  const buf = await readBuffer(req, MAX_JSON_BYTES);
  if (buf.length === 0) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('nesne bekleniyordu');
    return v;
  } catch (err) {
    throw new PlanningError(`Gövde JSON olarak okunamadı: ${err.message}`);
  }
}

/**
 * Operator (fabrika PC'sinin ortak hesabi) is emrini baslatirken yalniz bu alanlari doldurabilir; hedef adet, agirlik, hammadde kodu gibi
 * planlama alanlarini degistiremez (yonetici ister). Sunucu zorlar; arayuz zaten yalniz bunlari gonderir.
 */
const OPERATOR_START_FIELDS = new Set(['usedMaterial', 'gkkReportNo', 'firstApprovalNo', 'measuredNetKg', 'measuredCycleSec', 'note']);

/** Islemi yapan kisi: giris yapmis kullanici (sunucu belirler); giris kapaliysa (demo/test) null. */
const who = (req) => (req.user && !req.user.authDisabled ? req.user.username : null);

/** Urun kartindaki dosya: PDF tarayicida acilir, Word dosyasi indirilir (Turkce dosya adi icin filename*). */
function sendProductFile(res, f) {
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(f.name)?.[1]?.toLowerCase();
  const type = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword' }[ext] ?? 'application/octet-stream';
  const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.writeHead(200, {
    'content-type': type, 'content-length': f.data.length, 'cache-control': 'no-store',
    'content-disposition': `${ext === 'pdf' ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    ...(ext === 'pdf' ? { 'x-frame-options': 'SAMEORIGIN' } : {}),
  });
  res.end(f.data);
}

function sendError(res, err) {
  const status = err.status ?? 500;
  if (status >= 500) console.error('[planlama]', err);
  sendJson(res, status, { error: err.message, ...(typeof err.code === 'string' ? { code: err.code } : {}) });
}

const intParam = (url, name, fallback, { min = 0, max = 1000 } = {}) => {
  const n = Number(url.searchParams.get(name));
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/**
 * Bir uc, kurulumda KAPATILABILEN bir bolume mi ait? (shared/features.js; bolum anahtari = sekme anahtari)
 *   hammadde   /material/*  (ihtiyac, sarfiyat, Mikro fisi)
 *   paketleme  POST /crates/:id/pack  (kesin paketleme adedi girisi). Kart basma, yeniden yazdirma, olcu foyu, ret, kasa LISTESI acik kalir.
 */
function sectionOf(method, path) {
  if (/^\/api\/planning\/material(?:\/|$)/.test(path)) return 'hammadde';
  if (method === 'POST' && /^\/api\/planning\/crates\/\d{1,12}\/pack$/.test(path)) return 'paketleme';
  if (/^\/api\/planning\/packing(?:\/|$)/.test(path)) return 'paketleme'; // paketleme formu (EYS.FR.007)
  return null;
}

/**
 * @param {{planning: import('./planning.js').Planning, closedSections?: string[]}} deps closedSections: bu kurulumda kapali bolumler (config/features.json)
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, url: URL) => Promise<boolean>}
 */
export function createPlanningRoutes({ planning, closedSections = [] }) {
  const closed = new Set(closedSections);
  // Taslagin Mikro carisi: elle secilmisse o, yoksa belge/gecmisten (mikro-order.js resolveOrderCustomer).
  const orderCustomer = async (batch, stockCodes) => (batch.customerCode
    ? { customer: { customerCode: batch.customerCode, name: batch.customerName }, codes: [batch.customerCode] }
    : planning.mikroOrders.resolveOrderCustomer({ guess: batch.customerGuess, source: batch.source, stockCodes }));
  return async function handle(req, res, url) {
    const path = url.pathname;
    if (!path.startsWith('/api/planning')) return false;
    const method = req.method;
    let m;

    // Kapali bolum: kimlik/rol fark etmez (yonetici dahil) reddedilir; arayuz zaten gostermez, bu eski sekme / elle istek icindir.
    const section = closed.size > 0 ? sectionOf(method, path) : null;
    if (section && closed.has(section)) {
      return sendJson(res, 403, { error: 'Bu bölüm bu kurulumda kapalı.', code: 'section-closed', section }), true;
    }

    try {
      if (method === 'GET' && path === '/api/planning/summary') return sendJson(res, 200, planning.summary()), true;

      /* ---- urunler ---- */
      if (path === '/api/planning/products') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.listProducts({
            q: url.searchParams.get('q') ?? '', limit: intParam(url, 'limit', 100, { min: 1, max: 2000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.createProduct(await readJson(req), { by: who(req) })), true;
      }
      if ((m = /^\/api\/planning\/products\/([^/]+)$/.exec(path))) {
        const code = decodeURIComponent(m[1]);
        if (method === 'GET') return sendJson(res, 200, planning.getProduct(code)), true;
        if (method === 'PUT') return sendJson(res, 200, planning.updateProduct(code, await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/products\/([^/]+)\/drawings$/.exec(path))) {
        const data = await readBuffer(req, MAX_DRAWING_BYTES + 4096);
        return sendJson(res, 201, planning.addProductDrawing(decodeURIComponent(m[1]), { name: url.searchParams.get('name'), data }, { by: who(req) })), true;
      }

      /* ---- iceri alma ---- */
      if (method === 'POST' && path === '/api/planning/import') {
        const body = await readBuffer(req, MAX_CSV_BYTES);
        const result = planning.importFile(body, {
          filename: (url.searchParams.get('filename') ?? '').slice(0, 200) || null,
          by: who(req),
          keepOld: url.searchParams.get('keepOld') === '1',
        });
        return sendJson(res, 200, result), true;
      }
      // Eski Excel is emri sisteminden BIR KEZLIK gecis (renk -> durum; wo-import.js): gercek is emri kayitlari olusturur.
      if (method === 'POST' && path === '/api/planning/work-orders/import-legacy') {
        const body = await readBuffer(req, MAX_CSV_BYTES);
        return sendJson(res, 200, planning.importLegacyWorkOrders(body, { by: who(req) })), true;
      }

      /* ---- kaynak klasoru: Mikro / GKK Excel dosyalarini sabit klasorden oku (yalniz yonetici) ---- */
      if (method === 'GET' && path === '/api/planning/sources') return sendJson(res, 200, planning.sources.status()), true;
      if (method === 'PUT' && path === '/api/planning/sources/dir') {
        planning.sources.setDir((await readJson(req)).dir);
        return sendJson(res, 200, planning.sources.status()), true;
      }
      if (method === 'POST' && path === '/api/planning/sources/refresh') {
        const body = await readJson(req);
        return sendJson(res, 200, planning.sources.refresh({ by: who(req), force: body.force === true })), true;
      }

      /* ---- MikroAPI: canli SQL okuma, Kaynak klasorune PARALEL (yalniz yonetici) ---- */
      if (method === 'GET' && path === '/api/planning/mikro') return sendJson(res, 200, planning.mikro.status()), true;
      if (method === 'POST' && path === '/api/planning/mikro/test') return sendJson(res, 200, await planning.mikro.test()), true;
      if (method === 'POST' && path === '/api/planning/mikro/refresh') {
        return sendJson(res, 200, await planning.mikro.refresh({ by: who(req) })), true;
      }

      /* ---- paketleme formu (EYS.FR.007): operator + yonetici ---- */
      if (method === 'GET' && path === '/api/planning/packing/sheet') {
        return sendJson(res, 200, planning.packing.sheet({ day: url.searchParams.get('day') || undefined, shift: url.searchParams.get('shift') || undefined })), true;
      }
      // "Aralik" gorunumu (gun gun + interval, 2026-12-17): "Paketleme formu"nun TEK gun+vardiya sayfasinin
      // YANINDA, secili tarih araligindaki TUM satirlar + gun x vardiya toplamlari + genel toplam.
      if (method === 'GET' && /^\/api\/planning\/packing\/range(?:\.csv)?$/.exec(path)) {
        const q = { from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined };
        if (path.endsWith('.csv')) {
          const view = url.searchParams.get('view') ?? '';
          const { filename, text } = planning.packingRangeCsv(q, view === 'gun-gun' ? 'gun-gun' : 'satirlar');
          sendCsvUtf16(res, filename, text);
          return true;
        }
        return sendJson(res, 200, planning.packingRangeReport(q)), true;
      }
      if (method === 'PUT' && path === '/api/planning/packing/sheet/air') return sendJson(res, 200, planning.packing.setAirBar(await readJson(req), { by: who(req) })), true;
      if (method === 'GET' && path === '/api/planning/packing/suggest') return sendJson(res, 200, planning.packing.suggest(url.searchParams.get('stockCode') ?? '')), true;
      if (method === 'GET' && path === '/api/planning/packing/product-search') {
        // DAR urun aramasi, `programs/product-search`'un kopyasi degil: `paketleme` yalniz-paketleme rolu
        // `programlar` ekranina erisemeyebilir (2026-11-26, fabrika PC'sinde bulundu: "paketleme" rolu urun
        // arama kutusunda hic sonuc goremiyordu, cunku o uc `programlar`/read istiyordu) - bu ekranin KENDI
        // yetkisinden gecer (`incoming-orders/product-search` ile AYNI desen).
        const r = planning.listProducts({ q: url.searchParams.get('q') ?? '', limit: intParam(url, 'limit', 30, { min: 1, max: 50 }), offset: 0 });
        return sendJson(res, 200, { total: r.total, items: r.items.map((x) => ({ stockCode: x.stockCode, name: x.name, customerCode: x.customerCode })) }), true;
      }
      if (method === 'GET' && path === '/api/planning/packing/cards') {
        return sendJson(res, 200, { items: planning.packing.cardsForOrder(url.searchParams.get('woNo') ?? '') }), true;
      }
      if (method === 'POST' && path === '/api/planning/packing/rows') return sendJson(res, 201, planning.addPackingRow(await readJson(req), { by: who(req) })), true;
      if ((m = /^\/api\/planning\/packing\/rows\/(\d{1,12})$/.exec(path))) {
        if (method === 'PUT') return sendJson(res, 200, planning.updatePackingRow(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.packing.voidRow(Number(m[1]), { reason: url.searchParams.get('reason') ?? '' }, { by: who(req) })), true;
      }

      /* ---- paketleme listesi (EYS.LS.005): koli boyutu/kasa ozelligi/kat sayisi/koli ici adet/etiket/agirlik ---- */
      if (method === 'GET' && path === '/api/planning/packing/specs') {
        return sendJson(res, 200, planning.packingSpecs.list({
          q: url.searchParams.get('q') ?? '', limit: intParam(url, 'limit', 200, { min: 1, max: 2000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
        })), true;
      }
      if (method === 'POST' && path === '/api/planning/packing/specs/import') {
        const body = await readBuffer(req, MAX_CSV_BYTES);
        return sendJson(res, 200, planning.packingSpecs.importXlsx(body, { by: who(req) })), true;
      }
      if (method === 'PUT' && (m = /^\/api\/planning\/packing\/specs\/([^/]+)$/.exec(path))) {
        return sendJson(res, 200, planning.packingSpecs.update(decodeURIComponent(m[1]), await readJson(req), { by: who(req) })), true;
      }

      /* ---- teknik resim ve etiket klasorleri: dosyalari urun koduna gore urun kartlarina esle (yonetici) ---- */
      if ((m = /^\/api\/planning\/(drawing|sticker)-folder(?:\/(dir|match))?$/.exec(path))) {
        const folder = m[1] === 'drawing' ? planning.drawingFolder : planning.stickerFolder;
        if (!m[2] && method === 'GET') return sendJson(res, 200, folder.status()), true;
        if (m[2] === 'dir' && method === 'PUT') { folder.setDir((await readJson(req)).dir); return sendJson(res, 200, folder.status()), true; }
        if (m[2] === 'match' && method === 'POST') return sendJson(res, 200, folder.match({ by: who(req), update: (await readJson(req)).update === true })), true;
      }
      if ((m = /^\/api\/planning\/product-files\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendProductFile(res, planning.quality.productFileData(Number(m[1]))), true;
        if (method === 'DELETE') { planning.quality.removeProductFile(Number(m[1])); return sendJson(res, 200, { ok: true }), true; }
      }

      /* ---- fiyat calismasi: urun karti acilmadan onceki teknik resim + hammadde/sure on calismasi ---- */
      if (method === 'GET' && path === '/api/planning/price-studies') {
        return sendJson(res, 200, planning.priceStudies.list({
          q: url.searchParams.get('q') ?? '', status: url.searchParams.get('status') ?? '',
          limit: intParam(url, 'limit', 200, { min: 1, max: 1000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
        })), true;
      }
      if (method === 'POST' && path === '/api/planning/price-studies') {
        const data = await readBuffer(req, MAX_DRAWING_BYTES + 4096);
        return sendJson(res, 201, planning.priceStudies.create({ title: url.searchParams.get('title'), name: url.searchParams.get('name'), data }, { by: who(req) })), true;
      }
      if ((m = /^\/api\/planning\/price-studies\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.priceStudies.get(Number(m[1]))), true;
        if (method === 'DELETE') { planning.priceStudies.delete(Number(m[1])); return sendJson(res, 200, { ok: true }), true; }
      }
      if (method === 'GET' && (m = /^\/api\/planning\/price-studies\/(\d{1,12})\/drawing\.pdf$/.exec(path))) {
        return sendProductFile(res, planning.priceStudies.drawingData(Number(m[1]))), true;
      }
      if (method === 'PUT' && (m = /^\/api\/planning\/price-studies\/(\d{1,12})\/fill$/.exec(path))) {
        return sendJson(res, 200, planning.priceStudies.fill(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }

      /* ---- numune takip (EYS.FR.012): urun karti olmayabilir, `products` ile baglanmaz ---- */
      if (path === '/api/planning/samples') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.samples.list({
            q: url.searchParams.get('q') ?? '', status: url.searchParams.get('status') ?? '',
            limit: intParam(url, 'limit', 200, { min: 1, max: 1000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.samples.create(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'PUT' && path === '/api/planning/samples/sequence') return sendJson(res, 200, planning.samples.setSequence((await readJson(req)).last)), true;
      if (method === 'GET' && path === '/api/planning/samples/stats') {
        return sendJson(res, 200, planning.samples.rejectionStats({ from: url.searchParams.get('from') ?? '', to: url.searchParams.get('to') ?? '' })), true;
      }
      if (method === 'GET' && path === '/api/planning/samples/customer-groups') return sendJson(res, 200, planning.samples.customerGroups()), true;
      if (method === 'GET' && path === '/api/planning/samples/next-stock-code') {
        return sendJson(res, 200, planning.samples.nextStockCode({ customerGroupCode: url.searchParams.get('group') ?? '', codePrefix: url.searchParams.get('prefix') ?? '' })), true;
      }
      if ((m = /^\/api\/planning\/samples\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.samples.get(Number(m[1]))), true;
        if (method === 'PUT') return sendJson(res, 200, planning.samples.update(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.samples.delete(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/samples\/(\d{1,12})\/decide$/.exec(path))) {
        return sendJson(res, 200, planning.samples.decide(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/samples\/(\d{1,12})\/reopen$/.exec(path))) {
        return sendJson(res, 200, planning.samples.reopen(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/samples\/(\d{1,12})\/retry-mikro-product$/.exec(path))) {
        return sendJson(res, 200, await planning.samples.retryMikroProduct(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/samples\/(\d{1,12})\/retry-mikro-weight$/.exec(path))) {
        return sendJson(res, 200, await planning.samples.retryMikroWeight(Number(m[1]))), true;
      }
      if (method === 'GET' && path === '/api/planning/samples/materials') {
        return sendJson(res, 200, { items: await planning.mikroStock.searchMaterials(url.searchParams.get('q') ?? '', intParam(url, 'limit', 30, { min: 1, max: 50 })) }), true;
      }
      if ((m = /^\/api\/planning\/samples\/(\d{1,12})\/drawings$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, { drawings: planning.samples.listDrawings(Number(m[1])) }), true;
        if (method === 'POST') {
          const data = await readBuffer(req, MAX_DRAWING_BYTES + 4096);
          return sendJson(res, 201, { drawings: planning.samples.addDrawing(Number(m[1]), { name: url.searchParams.get('name'), data }, { by: who(req) }) }), true;
        }
      }
      if (method === 'GET' && (m = /^\/api\/planning\/samples\/(\d{1,12})\/drawings\/(\d{1,12})$/.exec(path))) {
        return sendProductFile(res, planning.samples.drawingData(Number(m[2]))), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/samples\/(\d{1,12})\/drawings\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, { drawings: planning.samples.deleteDrawing(Number(m[1]), Number(m[2])) }), true;
      }

      /* ---- satin alma fisi (atolye malzeme/takim talebi; ekran id'si hala 'siparisfisi') ---- */
      if (path === '/api/planning/supply-requests') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.supplyRequests.list({
            q: url.searchParams.get('q') ?? '', status: url.searchParams.get('status') ?? '',
            limit: intParam(url, 'limit', 200, { min: 1, max: 1000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.supplyRequests.create(await readJson(req), { by: who(req) })), true;
      }
      if ((m = /^\/api\/planning\/supply-requests\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.supplyRequests.get(Number(m[1]))), true;
        if (method === 'PUT') return sendJson(res, 200, planning.supplyRequests.update(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.supplyRequests.delete(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/supply-requests\/(\d{1,12})\/order$/.exec(path))) {
        return sendJson(res, 200, planning.supplyRequests.order(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/supply-requests\/(\d{1,12})\/receive$/.exec(path))) {
        return sendJson(res, 200, planning.supplyRequests.receive(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/supply-requests\/(\d{1,12})\/back$/.exec(path))) {
        return sendJson(res, 200, planning.supplyRequests.back(Number(m[1]), { by: who(req) })), true;
      }

      /* ---- hurda girisi (karantina giris-cikis EYS.FR.043 + tashih EYS.FR.049) ---- */
      if (path === '/api/planning/quarantine') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.quarantine.list({
            q: url.searchParams.get('q') ?? '', status: url.searchParams.get('status') ?? '',
            limit: intParam(url, 'limit', 200, { min: 1, max: 1000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.quarantine.create(await readJson(req), { by: who(req) })), true;
      }
      // Karantina deposu (Mikro, dep_no=5): "Hurda deposu" sekmesi - /corrections ya da /(\d+) ile CAKISMAZ ("hurda-deposu" rakam degil).
      if (method === 'GET' && path === '/api/planning/quarantine/hurda-deposu') {
        return sendJson(res, 200, { items: planning.quarantineDepot.listHurda({
          from: url.searchParams.get('from') ?? '', to: url.searchParams.get('to') ?? '', limit: intParam(url, 'limit', 300, { min: 1, max: 1000 }),
        }) }), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/quarantine\/corrections\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.quarantine.deleteCorrection(Number(m[1]))), true;
      }
      if ((m = /^\/api\/planning\/quarantine\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.quarantine.get(Number(m[1]))), true;
        if (method === 'PUT') return sendJson(res, 200, planning.quarantine.update(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.quarantine.delete(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/quarantine\/(\d{1,12})\/exit$/.exec(path))) {
        return sendJson(res, 200, planning.quarantine.exit(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/quarantine\/(\d{1,12})\/reopen$/.exec(path))) {
        return sendJson(res, 200, planning.quarantine.reopen(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/quarantine\/(\d{1,12})\/corrections$/.exec(path))) {
        return sendJson(res, 200, planning.quarantine.addCorrection(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }
      // Basarisiz GIRIS'i elle yeniden dene (fire-and-forget'in tek kurtarma yolu - normalde batchQty guncellenince kendiliginden tetiklenir).
      if (method === 'POST' && (m = /^\/api\/planning\/quarantine\/(\d{1,12})\/depot\/retry-giris$/.exec(path))) {
        await planning.quarantineDepot.sendGiris(Number(m[1]), { by: who(req) });
        return sendJson(res, 200, planning.quarantine.get(Number(m[1]))), true;
      }
      // Basarisiz HURDA gonderimini elle yeniden dene (giris/OK'un aksine hurda hic otomatik ertelenip toplanmaz).
      if (method === 'POST' && (m = /^\/api\/planning\/quarantine\/(\d{1,12})\/depot\/retry-hurda$/.exec(path))) {
        await planning.quarantineDepot.retryHurda(Number(m[1]), { by: who(req) });
        return sendJson(res, 200, planning.quarantine.get(Number(m[1]))), true;
      }

      /* ---- olcum cihazlari takip (EYS.LS.006) ---- */
      if (path === '/api/planning/devices') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.measuringDevices.list({
            q: url.searchParams.get('q') ?? '', active: url.searchParams.get('active') ?? '',
            usable: url.searchParams.get('usable') ?? '', calibration: url.searchParams.get('calibration') ?? '',
            category: url.searchParams.get('category') ?? '',
            name: url.searchParams.get('name') ?? '', department: url.searchParams.get('department') ?? '',
            limit: intParam(url, 'limit', 500, { min: 1, max: 2000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.measuringDevices.create(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && path === '/api/planning/devices/import') {
        const body = await readBuffer(req, MAX_CSV_BYTES);
        return sendJson(res, 200, planning.measuringDevices.importXlsx(body, { by: who(req) })), true;
      }
      if (method === 'GET' && path === '/api/planning/devices/categories') {
        return sendJson(res, 200, { items: planning.measuringDevices.categories() }), true;
      }
      if (method === 'GET' && path === '/api/planning/devices/names') {
        return sendJson(res, 200, { items: planning.measuringDevices.names() }), true;
      }
      if (method === 'GET' && path === '/api/planning/devices/departments') {
        return sendJson(res, 200, { items: planning.measuringDevices.departments() }), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/devices\/(\d{1,12})\/similar$/.exec(path))) {
        return sendJson(res, 200, { items: planning.measuringDevices.similarDevices(Number(m[1])) }), true;
      }
      if ((m = /^\/api\/planning\/devices\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.measuringDevices.get(Number(m[1]))), true;
        if (method === 'PUT') return sendJson(res, 200, planning.measuringDevices.update(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.measuringDevices.delete(Number(m[1]))), true;
      }
      if ((m = /^\/api\/planning\/devices\/(\d{1,12})\/files$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, { items: planning.measuringDevices.listFiles(Number(m[1])) }), true;
        if (method === 'POST') {
          const data = await readBuffer(req, MAX_DRAWING_BYTES + 4096);
          return sendJson(res, 201, { items: planning.measuringDevices.addFile(Number(m[1]), { name: url.searchParams.get('name'), data }, { by: who(req) }) }), true;
        }
      }
      if (method === 'GET' && (m = /^\/api\/planning\/device-files\/(\d{1,12})$/.exec(path))) {
        return sendProductFile(res, planning.measuringDevices.fileData(Number(m[1]))), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/devices\/(\d{1,12})\/files\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, { items: planning.measuringDevices.deleteFile(Number(m[1]), Number(m[2])) }), true;
      }

      /* ---- bakim (EYS.FR.016 + Bakim Sicil Kartlari) ---- */
      if (method === 'GET' && path === '/api/planning/maintenance') {
        return sendJson(res, 200, planning.maintenance.overview({ q: url.searchParams.get('q') ?? '' })), true;
      }
      if (method === 'POST' && path === '/api/planning/maintenance/import') {
        const body = await readBuffer(req, MAX_CSV_BYTES);
        return sendJson(res, 200, planning.maintenance.importXlsx(body, { by: who(req) })), true;
      }
      if (path === '/api/planning/maintenance/types') {
        if (method === 'POST') return sendJson(res, 201, planning.maintenance.createType(await readJson(req), { by: who(req) })), true;
      }
      if ((m = /^\/api\/planning\/maintenance\/types\/(\d{1,12})$/.exec(path))) {
        if (method === 'PUT') return sendJson(res, 200, planning.maintenance.updateType(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.maintenance.deleteType(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/maintenance\/types\/(\d{1,12})\/items$/.exec(path))) {
        return sendJson(res, 201, planning.maintenance.createItem(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }
      if ((m = /^\/api\/planning\/maintenance\/items\/(\d{1,12})$/.exec(path))) {
        if (method === 'PUT') return sendJson(res, 200, planning.maintenance.updateItem(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.maintenance.deleteItem(Number(m[1]))), true;
      }
      if (method === 'POST' && path === '/api/planning/maintenance/assets') {
        return sendJson(res, 201, planning.maintenance.createAsset(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/maintenance\/assets\/(\d{1,12})\/logs$/.exec(path))) {
        return sendJson(res, 200, {
          items: planning.maintenance.listLogs(Number(m[1]), {
            itemId: url.searchParams.get('itemId') ?? '', kind: url.searchParams.get('kind') ?? '',
            from: url.searchParams.get('from') ?? '', to: url.searchParams.get('to') ?? '',
            limit: intParam(url, 'limit', 50, { min: 1, max: 1000 }),
          }),
        }), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/maintenance\/assets\/(\d{1,12})\/logs$/.exec(path))) {
        return sendJson(res, 201, planning.maintenance.addLog(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/maintenance\/assets\/(\d{1,12})\/items\/(\d{1,12})\/grid$/.exec(path))) {
        return sendJson(res, 200, planning.maintenance.yearGrid(Number(m[1]), Number(m[2]), intParam(url, 'year', new Date().getFullYear(), { min: 2000, max: 2100 }))), true;
      }
      if ((m = /^\/api\/planning\/maintenance\/assets\/(\d{1,12})$/.exec(path))) {
        if (method === 'PUT') return sendJson(res, 200, planning.maintenance.updateAsset(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.maintenance.deleteAsset(Number(m[1]))), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/maintenance\/logs\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.maintenance.deleteLog(Number(m[1]))), true;
      }
      // otomatik tik anahtari: usta elle tiklemiyor, sistem periyodu gelince rastgele saatte kendisi tikler
      // (kullanici bulgusu, 2026-11-19) - kayitsiz birakildi, yalniz yonetici.
      if (method === 'GET' && path === '/api/planning/maintenance/auto-tick') {
        return sendJson(res, 200, { enabled: planning.maintenance.autoTickEnabled() }), true;
      }
      if (method === 'PUT' && path === '/api/planning/maintenance/auto-tick') {
        const body = await readJson(req);
        return sendJson(res, 200, planning.maintenance.setAutoTickEnabled(Boolean(body.enabled))), true;
      }
      // vardiya kadrosu: "kontrol" tikinin Kim alanini doldurur (2026-12-11, kullanici istegi) - kayitsiz
      // birakildi, yalniz yonetici.
      if (method === 'GET' && path === '/api/planning/maintenance/shift-roster') {
        return sendJson(res, 200, planning.maintenance.shiftRoster()), true;
      }
      if (method === 'PUT' && path === '/api/planning/maintenance/shift-roster') {
        const body = await readJson(req);
        return sendJson(res, 200, planning.maintenance.setShiftRoster(body, { by: who(req) })), true;
      }

      /* ---- takim-uc-pens esleme (program yuvalari; program adi sorgu/govdede: bosluk ve parantez icerebilir) ---- */
      if (method === 'GET' && path === '/api/planning/tool-setups') return sendJson(res, 200, planning.toolSetups.list()), true;
      if (method === 'GET' && path === '/api/planning/tool-setups/items') {
        const holderId = intParam(url, 'holderId', 0, { max: 1_000_000_000 });
        return sendJson(res, 200, planning.toolSetups.items({ kind: url.searchParams.get('kind') ?? '', q: url.searchParams.get('q') ?? '', holderId: holderId || null })), true;
      }
      if (method === 'GET' && path === '/api/planning/tool-setups/program') return sendJson(res, 200, planning.toolSetups.get(url.searchParams.get('name') ?? '')), true;
      if (method === 'PUT' && path === '/api/planning/tool-setups/program/tool') {
        const body = await readJson(req);
        return sendJson(res, 200, planning.toolSetups.saveTool(body.name, body, { by: who(req) })), true;
      }
      if (method === 'POST' && path === '/api/planning/tool-setups/program/copy') {
        const body = await readJson(req);
        return sendJson(res, 200, planning.toolSetups.copy(body.name, body, { by: who(req) })), true;
      }
      if (path === '/api/planning/tool-setups/program/pens') {
        if (method === 'POST') {
          const body = await readJson(req);
          return sendJson(res, 200, planning.toolSetups.addPens(body.name, body, { by: who(req) })), true;
        }
        if (method === 'DELETE') {
          const q = Object.fromEntries(url.searchParams);
          return sendJson(res, 200, planning.toolSetups.removePens(q.name, q, { by: who(req) })), true;
        }
      }

      /* ---- takim ve pens takip (EYS.LS.026 + Takim Uclari/Tutuculari) ---- */
      if ((m = /^\/api\/planning\/tool-items\/(\d{1,12})\/holders(?:\/(\d{1,12}))?$/.exec(path))) {
        if (method === 'POST' && !m[2]) return sendJson(res, 200, planning.toolInventory.addHolder(Number(m[1]), Number((await readJson(req)).holderId), { by: who(req) })), true;
        if (method === 'DELETE' && m[2]) return sendJson(res, 200, planning.toolInventory.removeHolder(Number(m[1]), Number(m[2]))), true;
      }
      if (method === 'GET' && path === '/api/planning/tool-items/categories') return sendJson(res, 200, { items: planning.toolInventory.categories() }), true;
      if (path === '/api/planning/tool-items') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.toolInventory.list({
            q: url.searchParams.get('q') ?? '', limit: intParam(url, 'limit', 500, { min: 1, max: 2000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.toolInventory.create(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && path === '/api/planning/tool-items/import') {
        const body = await readBuffer(req, MAX_CSV_BYTES);
        return sendJson(res, 200, planning.toolInventory.importXlsx(body, { by: who(req) })), true;
      }
      if ((m = /^\/api\/planning\/tool-items\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.toolInventory.get(Number(m[1]))), true;
        if (method === 'PUT') return sendJson(res, 200, planning.toolInventory.update(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.toolInventory.delete(Number(m[1]))), true;
      }

      /* ---- banka fisleri (Mikro'ya yalniz .../slips/:id/send yazar) ---- */
      if (method === 'POST' && (m = /^\/api\/planning\/bank\/slips\/(\d{1,12})\/(approve|unapprove|send)$/.exec(path))) {
        const id = Number(m[1]);
        if (m[2] === 'approve') return sendJson(res, 200, await planning.bankSlips.approve(id, { by: who(req) })), true;
        if (m[2] === 'unapprove') return sendJson(res, 200, planning.bankSlips.unapprove(id)), true;
        return sendJson(res, 200, await planning.bankSlips.send(id, { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/bank\/statements\/(\d{1,12})\/approve-all$/.exec(path))) {
        return sendJson(res, 200, await planning.bankSlips.approveAll(Number(m[1]), { by: who(req) })), true;
      }
      if (path === '/api/planning/bank/statements') {
        if (method === 'GET') return sendJson(res, 200, planning.bankSlips.list()), true;
        if (method === 'POST') {
          const body = await readBuffer(req, MAX_CSV_BYTES);
          return sendJson(res, 201, await planning.bankSlips.importStatement(body, { filename: url.searchParams.get('filename')?.slice(0, 200) || null, by: who(req) })), true;
        }
      }
      if ((m = /^\/api\/planning\/bank\/statements\/(\d{1,12})(\/check)?$/.exec(path))) {
        const id = Number(m[1]);
        if (method === 'POST' && m[2]) return sendJson(res, 200, await planning.bankSlips.check(id)), true;
        if (method === 'GET' && !m[2]) return sendJson(res, 200, planning.bankSlips.get(id)), true;
        if (method === 'DELETE' && !m[2]) return sendJson(res, 200, planning.bankSlips.remove(id)), true;
      }
      if (method === 'PUT' && (m = /^\/api\/planning\/bank\/slips\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, await planning.bankSlips.updateSlip(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/bank\/slips\/(\d{1,12})\/draft$/.exec(path))) return sendJson(res, 200, await planning.bankSlips.draft(Number(m[1]))), true;
      if (method === 'GET' && path === '/api/planning/bank/accounts') return sendJson(res, 200, await planning.bankSlips.accounts(url.searchParams.get('q') ?? '')), true;

      /* ---- teknik resim takip (EYS.LS.007) ---- */
      if (method === 'GET' && path === '/api/planning/drawing-tracking/customers') return sendJson(res, 200, { items: planning.drawingTracking.customers() }), true;
      if (method === 'GET' && path === '/api/planning/drawing-tracking') {
        return sendJson(res, 200, planning.drawingTracking.list({
          q: url.searchParams.get('q') ?? '', customer: url.searchParams.get('customer') ?? '',
          limit: intParam(url, 'limit', 200, { min: 1, max: 2000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
        })), true;
      }
      if (method === 'POST' && path === '/api/planning/drawing-tracking/import') {
        const body = await readBuffer(req, MAX_CSV_BYTES);
        return sendJson(res, 200, planning.drawingTracking.importXlsx(body, { by: who(req) })), true;
      }
      if (method === 'PUT' && (m = /^\/api\/planning\/drawing-tracking\/([^/]+)$/.exec(path))) {
        return sendJson(res, 200, planning.drawingTracking.update(decodeURIComponent(m[1]), await readJson(req), { by: who(req) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/drawing-tracking\/([^/]+)\/files$/.exec(path))) {
        return sendJson(res, 200, planning.productDrawingFiles(decodeURIComponent(m[1]))), true;
      }

      /* ---- siparisler ---- */
      if (method === 'GET' && path === '/api/planning/orders') {
        return sendJson(res, 200, {
          orders: planning.searchOrders({
            q: url.searchParams.get('q') ?? '', openOnly: url.searchParams.get('open') === '1', limit: intParam(url, 'limit', 100, { min: 1, max: 500 }),
          }),
        }), true;
      }
      if (method === 'GET' && path === '/api/planning/orders/lines') {
        const p = url.searchParams;
        if (!p.has('customerKey') || !p.has('custOrderKey') || !p.has('docKey')) throw new PlanningError('customerKey, custOrderKey ve docKey gerekli.');
        return sendJson(res, 200, {
          lines: planning.orderLines({ customerKey: p.get('customerKey'), custOrderKey: p.get('custOrderKey'), docKey: p.get('docKey') }),
        }), true;
      }

      /* ---- mail'den siparis girisi (PDF/e-posta tablosu -> taslak; Mikro'ya YAZMAZ, bkz. incoming-orders.js) ---- */
      if (method === 'GET' && path === '/api/planning/incoming-orders') {
        return sendJson(res, 200, { batches: planning.incomingOrders.listBatches({ limit: intParam(url, 'limit', 50, { min: 1, max: 200 }) }) }), true;
      }
      if (method === 'GET' && path === '/api/planning/incoming-orders/product-search') {
        const r = planning.listProducts({ q: url.searchParams.get('q') ?? '', limit: intParam(url, 'limit', 30, { min: 1, max: 50 }), offset: 0 });
        return sendJson(res, 200, { total: r.total, items: r.items.map((x) => ({ stockCode: x.stockCode, name: x.name, customerCode: x.customerCode })) }), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/incoming-orders\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.incomingOrders.getBatch(Number(m[1]))), true;
      }
      if (method === 'POST' && path === '/api/planning/incoming-orders/pdf') {
        const data = await readBuffer(req, MAX_DRAWING_BYTES + 4096);
        const kind = url.searchParams.get('kind') === 'revizyon' ? 'revizyon' : 'yeni';
        return sendJson(res, 201, planning.incomingOrders.importPdf(data, { filename: url.searchParams.get('filename'), kind, by: who(req) })), true;
      }
      if (method === 'POST' && path === '/api/planning/incoming-orders/email-table') {
        const data = await readBuffer(req, MAX_CSV_BYTES);
        const kind = url.searchParams.get('kind') === 'revizyon' ? 'revizyon' : 'yeni';
        return sendJson(res, 201, planning.incomingOrders.importEmailTable(data.toString('utf8'), { filename: url.searchParams.get('filename'), kind, by: who(req) })), true;
      }
      if (method === 'PUT' && (m = /^\/api\/planning\/incoming-orders\/lines\/(\d{1,12})$/.exec(path))) {
        const b = await readJson(req);
        return sendJson(res, 200, planning.incomingOrders.updateLine(Number(m[1]), { ...b, by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/incoming-orders\/lines\/(\d{1,12})\/approve$/.exec(path))) {
        const b = await readJson(req);
        return sendJson(res, 200, planning.incomingOrders.approveLine(Number(m[1]), { stockCode: b.stockCode ?? null, by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/incoming-orders\/lines\/(\d{1,12})\/reject$/.exec(path))) {
        return sendJson(res, 200, planning.incomingOrders.rejectLine(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/incoming-orders\/(\d{1,12})\/approve-matched$/.exec(path))) {
        return sendJson(res, 200, planning.incomingOrders.approveAllMatched(Number(m[1]), { by: who(req) })), true;
      }

      /* ---- onaylanmis taslak -> gercek Mikro siparisi (SiparisKaydetV2) - ARASTIRILDI (2026-11-18), GERCEK
         Mikro'ya karsi HENUZ DENENMEDI; mikroOrders.send() MIKRO_WRITE_ENABLED=1 olmadan hep 409 verir. Bu
         yollar KAYITSIZ birakildi (material/mikro/transfer-* ile AYNI karar): yalniz admin. ---- */
      if (method === 'GET' && path === '/api/planning/incoming-orders/mikro/customers') {
        return sendJson(res, 200, { items: await planning.mikroOrders.searchCustomers(url.searchParams.get('q') ?? '', intParam(url, 'limit', 20, { min: 1, max: 50 })) }), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/incoming-orders\/lines\/(\d{1,12})\/mikro-customer$/.exec(path))) {
        const line = planning.incomingOrders.getLine(Number(m[1]));
        if (!line.matchedStockCode) throw new PlanningError('Önce bu satırı bir ürüne eşleyin.', 400, 'no-product');
        const batch = planning.incomingOrders.getBatch(line.batchId);
        return sendJson(res, 200, { customer: (await orderCustomer(batch, [line.matchedStockCode])).customer }), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/incoming-orders\/lines\/(\d{1,12})\/mikro-(preview|send)$/.exec(path))) {
        const line = planning.incomingOrders.getLine(Number(m[1]));
        if (line.status !== 'onaylandi') throw new PlanningError('Bu satır önce onaylanmalı.', 409, 'not-approved');
        if (!line.matchedStockCode) throw new PlanningError('Önce bu satırı bir ürüne eşleyin.', 400, 'no-product');
        // Ayni satiri IKINCI KEZ gondermek Mikro'da yinelenen bir evrak/satir yaratabilir (kullanici istegi:
        // "mikroya gönderildiyse o buton tekrar basılamaz olsun") - onizleme zararsiz (yazmaz), yalniz GONDERME engellenir.
        if (m[2] === 'send' && line.mikroSentAt) throw new PlanningError('Bu satır zaten Mikro\'ya gönderildi.', 409, 'already-sent');
        const b = await readJson(req);
        const batch = planning.incomingOrders.getBatch(line.batchId);
        const customerCode = b.customerCode || (await orderCustomer(batch, [line.matchedStockCode])).customer?.customerCode;
        if (!customerCode) throw new PlanningError('Müşteri kodu bulunamadı: elle seçin.', 400, 'no-customer');
        // b.unitPriceValue gonderilmediyse (undefined - key hic yok) PDF'ten cikarilan/elle duzeltilmis
        // line.price'a dusulur; UNDEFINED kontrolu SART (bos string gonderip "fiyati sil" diyen bir istek
        // null gonderir, bu YOK SAYILMAMALI).
        const unitPriceValue = b.unitPriceValue !== undefined ? b.unitPriceValue : line.price;
        // REVIZYON ve var olan Mikro satiri bulunduysa (bkz. incoming-orders.js #findExistingLine): YENI evrak
        // ACMAK yerine O satiri GUNCELLE (2026-11-24, kullanici istegi: "var olan siparişte gidip değişiklik
        // yapmasını istiyoruz") - previewUpdateOrderLine henuz GERCEK Mikro'ya karsi DENENMEDI, bkz. mikro-order.js.
        const preview = line.isRevision && line.existingEvrakSeri
          ? planning.mikroOrders.previewUpdateOrderLine({
            evrakSeri: line.existingEvrakSeri, evrakSira: line.existingEvrakSira, stockCode: line.matchedStockCode,
            customerCode, qty: line.qty, dueDateMs: line.deliveryDate, unitPriceValue, note: b.note,
          })
          : await (async () => {
            // odemePlanNo musteri kartindan (sip_opno ile BIREBIR ayni, bkz. mikro-order.js), docSeri/docSira
            // ofisin kendi "Yeni" ile yaptigi sira+1 hesabi - ikisi de GONDERMEDEN HEMEN ONCE taze okunur.
            const currency = await planning.mikroOrders.orderCurrency({ customerCode, docCurrency: batch.currency, chosen: b.currency || null });
            const [odemePlanNo, doc] = await Promise.all([planning.mikroOrders.odemePlanOf(customerCode), planning.mikroOrders.nextOrderDocNo()]);
            return planning.mikroOrders.previewCreateOrder({
              customerCode, custOrderNo: line.custOrderNo,
              items: [{ stockCode: line.matchedStockCode, qty: line.qty, dueDateMs: line.deliveryDate, unitPriceValue }],
              note: b.note, odemePlanNo, docSeri: doc.seri, docSira: doc.sira, ...currency,
            });
          })();
        if (m[2] === 'preview') return sendJson(res, 200, preview), true;
        const result = await planning.mikroOrders.send(preview);
        planning.incomingOrders.markLinesSent([line.id]);
        return sendJson(res, 200, { preview, result }), true;
      }

      /* ---- taslagin TUM onayli satirlari -> TEK Mikro siparisi, coklu kalem (2026-11-19, kullanici istegi:
         "bunların hepsi tek sipariş içinde... tek bir siparişte mikroya yaz"). Yukaridaki satir-bazli yol HALA
         DURUYOR (tek kalemlik eski siparisler icin); bu, previewCreateOrder'in zaten destekledigi coklu-kalem
         kapasitesini (bkz. mikro-order.js dosya basi, gercek HAVANA/SAS0003812 testi) BATCH duzeyinde acar. ---- */
      if (method === 'GET' && (m = /^\/api\/planning\/incoming-orders\/(\d{1,12})\/mikro-customer$/.exec(path))) {
        const { batch, lines } = planning.incomingOrders.approvedLinesForOrder(Number(m[1]));
        return sendJson(res, 200, { customer: (await orderCustomer(batch, lines.map((l) => l.matchedStockCode))).customer }), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/incoming-orders\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, await planning.incomingOrders.deleteBatch(Number(m[1]))), true;
      }
      if (method === 'PUT' && (m = /^\/api\/planning\/incoming-orders\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.incomingOrders.setBatchCustomer(Number(m[1]), await readJson(req))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/incoming-orders\/(\d{1,12})\/mikro-(preview|send)$/.exec(path))) {
        const { batch, lines } = planning.incomingOrders.approvedLinesForOrder(Number(m[1]));
        // Bu yol HER ZAMAN TEK, YENI bir evrak acar (coklu kalem, bkz. asagi) - bu, VAR OLAN bir siparisi
        // GUNCELLEMEK isteyen revizyon satirlari icin YANLIS (her biri FARKLI bir mevcut evraka ait olabilir;
        // "hepsini tek yeni siparişte birleştir" revizyon icin anlamsiz ve var olan evraki YOK SAYAR). Boyle bir
        // satir varsa reddedilir - revizyon satirlari TEK TEK (yukaridaki satir-bazli yoldan) gonderilmeli.
        const revize = lines.find((l) => l.isRevision && l.existingEvrakSeri);
        if (revize) {
          throw new PlanningError(
            `Satır ${revize.id} var olan SPR-${revize.existingEvrakSira} siparişini güncelleyecek bir revizyon: toplu/tek-evrak gönderime dahil edilemez, bu satırı tek başına (kendi "Mikro'ya gönder" düğmesiyle) gönderin.`,
            409, 'revision-in-batch',
          );
        }
        // Gonderilmis satirlar `lines` icinde YOK (approvedLinesForOrder): ayni satir ikinci kez gidemez.
        const b = await readJson(req);
        let customerCode = b.customerCode;
        if (!customerCode) {
          // elle verilmediyse HER satirin kendi urununden coz; hepsi AYNI musteriye cikmali (tek evrak, tek
          // musteri) - farkli musteriler cikarsa (ayni PDF'te iki farkli musteri olmasi beklenmez ama tespit
          // edilmeli) sessizce birini secmek yerine ACIKCA reddedilir, kullanici elle secer.
          const { codes } = await orderCustomer(batch, lines.map((l) => l.matchedStockCode));
          if (codes.length === 0) throw new PlanningError('Müşteri kodu bulunamadı: elle seçin.', 400, 'no-customer');
          if (codes.length > 1) throw new PlanningError(`Satırlar farklı müşterilere ait görünüyor (${codes.join(', ')}): elle seçin.`, 409, 'multiple-customers');
          [customerCode] = codes;
        }
        const currency = await planning.mikroOrders.orderCurrency({ customerCode, docCurrency: batch.currency, chosen: b.currency || null });
        const [odemePlanNo, doc] = await Promise.all([planning.mikroOrders.odemePlanOf(customerCode), planning.mikroOrders.nextOrderDocNo()]);
        const custOrderNo = lines.find((l) => l.custOrderNo)?.custOrderNo ?? null;
        const preview = planning.mikroOrders.previewCreateOrder({
          customerCode, custOrderNo,
          items: lines.map((l) => ({ stockCode: l.matchedStockCode, qty: l.qty, dueDateMs: l.deliveryDate, unitPriceValue: l.price })),
          note: b.note, odemePlanNo, docSeri: doc.seri, docSira: doc.sira, ...currency,
        });
        if (m[2] === 'preview') return sendJson(res, 200, preview), true;
        const batchResult = await planning.mikroOrders.send(preview);
        planning.incomingOrders.markLinesSent(lines.map((l) => l.id));
        return sendJson(res, 200, { preview, result: batchResult }), true;
      }

      /* ---- is emirleri ---- */
      if (path === '/api/planning/work-orders') {
        if (method === 'GET') {
          const status = url.searchParams.get('status') ?? 'aktif';
          return sendJson(res, 200, planning.listWorkOrders({
            q: url.searchParams.get('q') ?? '', status: ['aktif', 'planlandi', 'uretimde', 'duraklatildi', 'uretimde-bitti', 'bitti', 'iptal', 'tumu'].includes(status) ? status : 'aktif',
            machineId: url.searchParams.get('machine') ?? '', limit: intParam(url, 'limit', 100, { min: 1, max: 500 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
            samples: url.searchParams.get('samples'),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.createWorkOrder(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'GET' && path === '/api/planning/work-orders/next') return sendJson(res, 200, planning.nextWorkOrderNo()), true;
      // İş emri formunun hammadde/alternatif hammadde "yazınca seç" listesi (yalnız öneri; alan serbest yazılabilir). Kayıtsız -> admin.
      if (method === 'GET' && path === '/api/planning/work-orders/material-options') return sendJson(res, 200, { items: planning.db.materialOptions() }), true;
      if (method === 'PUT' && path === '/api/planning/work-orders/sequence') {
        return sendJson(res, 200, planning.setWorkOrderSequence((await readJson(req)).last)), true;
      }
      if ((m = /^\/api\/planning\/work-orders\/(\d{10})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.getWorkOrder(m[1])), true;
        if (method === 'PUT') return sendJson(res, 200, planning.updateWorkOrder(m[1], await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/(start|finish|reopen|pause|resume)$/.exec(path))) {
        const by = who(req);
        if (m[2] === 'reopen') return sendJson(res, 200, planning.reopenWorkOrder(m[1], { by })), true;
        const body = await readJson(req);
        if (m[2] === 'start' && !req.user?.isAdmin) {
          const bad = Object.keys(body.fields ?? {}).filter((k) => !OPERATOR_START_FIELDS.has(k));
          if (bad.length > 0) throw new PlanningError(`Bu alanları yalnız yönetici değiştirebilir: ${bad.join(', ')}.`, 403);
        }
        if (m[2] === 'finish' && body.qty !== undefined && body.qty !== null && body.qty !== '' && !req.user?.isAdmin) {
          throw new PlanningError('Adedi elle girmek yönetici işidir.', 403);
        }
        // Duraklat / devam ettir (ara verme): tezgah serbest kalir, duraklama araligi urun sayimindan/verimlilikten cikarilir.
        if (m[2] === 'pause') return sendJson(res, 200, planning.pauseWorkOrder(m[1], body, { by })), true;
        if (m[2] === 'resume') return sendJson(res, 200, planning.resumeWorkOrder(m[1], body, { by })), true;
        return sendJson(res, 200, m[2] === 'start' ? planning.startWorkOrder(m[1], body, { by }) : planning.finishWorkOrder(m[1], body, { by })), true;
      }
      // Yanlis tezgaha baglanmis (uretimdeki) is emrini dogru tezgaha tasir; planlandiyken tezgah normal duzenlemeden degisir.
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/reassign-machine$/.exec(path))) {
        return sendJson(res, 200, planning.reassignMachine(m[1], await readJson(req), { by: who(req) })), true;
      }
      // Hic baslatilmamis eski is emrini geriye donuk, ELLE bitirir (adet telemetriden sayilmaz).
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/finish-manual$/.exec(path))) {
        return sendJson(res, 200, planning.finishWorkOrderManually(m[1], await readJson(req), { by: who(req) })), true;
      }
      // GECICI (bkz. planning.js correctFinishedQty): BITMIS is emrinde adedi dogrudan duzeltir, "geri al + yeniden bitir" gerekmez.
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/correct-qty$/.exec(path))) {
        return sendJson(res, 200, planning.correctFinishedQty(m[1], await readJson(req), { by: who(req) })), true;
      }
      // Ikinci gecis (tak-cikar, second-pass.js): bitmis bir is emrinde ayni tezgahta ayni parcalarin ikinci kez
      // islenmesini izler; result.produced'a DOKUNMAZ.
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/second-pass$/.exec(path))) {
        return sendJson(res, 201, planning.secondPass.start(m[1], await readJson(req), { by: who(req) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/second-pass\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.secondPass.get(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/second-pass\/(\d{1,12})\/(finish|cancel)$/.exec(path))) {
        const by = who(req);
        const body = await readJson(req);
        const result = m[2] === 'finish' ? planning.secondPass.finish(Number(m[1]), body, { by }) : planning.secondPass.cancel(Number(m[1]), body, { by });
        return sendJson(res, 200, result), true;
      }
      /* ---- bitmis urun depo akisi (Merkez<->Gecici, Mikro yazma MIKRO_WRITE_ENABLED=1 olmadan KAPALI; yalniz yonetici) ---- */
      if (method === 'GET' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/depot-status$/.exec(path))) {
        return sendJson(res, 200, planning.productDepot.statusFor(m[1])), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/depot\/(finish-transfer|packing-transfer|clear-remaining)$/.exec(path))) {
        const by = who(req);
        const result = m[2] === 'finish-transfer' ? await planning.productDepot.sendFinishTransfer(m[1], { by })
          : m[2] === 'packing-transfer' ? await planning.productDepot.sendPackingTransfer(m[1], { by })
          : await planning.productDepot.clearRemaining(m[1], { by });
        return sendJson(res, 200, result), true;
      }
      /* ---- olcu kontrolu (EYS.FR.005): operator + yonetici ---- */
      if (method === 'GET' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/measurements$/.exec(path))) return sendJson(res, 200, planning.getMeasurements(m[1])), true;
      if (method === 'PUT' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/measure-plan$/.exec(path))) {
        const body = await readJson(req);
        if (body.saveToProduct === true && !req.user?.isAdmin) throw new PlanningError('Ürün kartına yazmak yönetici işidir.', 403);
        return sendJson(res, 200, planning.setMeasurePlan(m[1], body.rows, { by: who(req), saveToProduct: body.saveToProduct === true })), true;
      }
      /* ---- olcu raporlari (kalite kontrol ve paketlemeye giden raporlar): okuma herkese ---- */
      if (method === 'GET' && path === '/api/planning/measure-reports') {
        return sendJson(res, 200, planning.measureReports({ q: url.searchParams.get('q') ?? '', limit: intParam(url, 'limit', 50, { min: 1, max: 200 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/measure-report$/.exec(path))) return sendJson(res, 200, planning.measureReport(m[1])), true;
      if (method === 'PUT' && (m = /^\/api\/planning\/products\/([^/]+)\/measure-plan$/.exec(path))) {
        return sendJson(res, 200, planning.setProductMeasurePlan(decodeURIComponent(m[1]), (await readJson(req)).rows)), true;
      }

      /* ---- teknik resimler (PDF): okuma herkese, yukleme/silme yonetici ---- */
      if (method === 'GET' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/drawings\.pdf$/.exec(path))) {
        const merged = planning.quality.mergedDrawings(m[1]);
        if (!merged) throw new PlanningError('Bu iş emrinde teknik resim yok.', 404);
        // Dashboard bu PDF'i ayni sitedeki bir cerceve (iframe) icinde gosterir: yalniz bu uc icin SAMEORIGIN
        res.writeHead(200, {
          'content-type': 'application/pdf', 'content-length': merged.buffer.length, 'cache-control': 'no-store',
          'content-disposition': `inline; filename="cizimler-${m[1]}.pdf"`, 'x-frame-options': 'SAMEORIGIN',
        });
        res.end(merged.buffer);
        return true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/print\.pdf$/.exec(path))) {
        const buffer = planning.workOrderPrintPdf(m[1]);
        res.writeHead(200, {
          'content-type': 'application/pdf', 'content-length': buffer.length, 'cache-control': 'no-store',
          'content-disposition': `inline; filename="is-emri-${m[1]}.pdf"`, 'x-frame-options': 'SAMEORIGIN',
        });
        res.end(buffer);
        return true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/drawings$/.exec(path))) {
        const data = await readBuffer(req, MAX_DRAWING_BYTES + 4096);
        return sendJson(res, 201, { drawings: planning.quality.addDrawing(m[1], { name: url.searchParams.get('name'), data }, { by: who(req) }) }), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/drawings\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, { drawings: planning.quality.deleteDrawing(m[1], Number(m[2]), { by: who(req) }) }), true;
      }

      /* ---- GKK rapor numaralari (EYS.FR.011) ---- */
      if (path === '/api/planning/gkk') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.quality.listGkk({
            q: url.searchParams.get('q') ?? '', erpMaterial: url.searchParams.get('erpMaterial') ?? '', stockCode: url.searchParams.get('stockCode') ?? '',
            limit: intParam(url, 'limit', 300, { min: 1, max: 1000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.quality.createGkk(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'PUT' && path === '/api/planning/gkk/sequence') return sendJson(res, 200, planning.quality.setGkkSequence((await readJson(req)).last)), true;
      if ((m = /^\/api\/planning\/gkk\/(\d{1,12})$/.exec(path))) {
        if (method === 'PUT') return sendJson(res, 200, planning.quality.updateGkk(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.quality.deleteGkk(Number(m[1]))), true;
      }
      if ((m = /^\/api\/planning\/gkk\/(\d{1,12})\/files$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.quality.filesOfGkk(Number(m[1]))), true;
        if (method === 'POST') {
          const data = await readBuffer(req, MAX_DRAWING_BYTES + 4096);
          return sendJson(res, 201, planning.quality.addGkkFileToRecord(Number(m[1]), { name: url.searchParams.get('name'), data }, { by: who(req) })), true;
        }
      }

      /* ---- GKK kalite kontrol onayi (EYS.FR.006, dijital): tolerans tablosuyla doldurulup onaylanan form ---- */
      if (method === 'GET' && (m = /^\/api\/planning\/gkk\/(\d{1,12})\/approval\/suggest$/.exec(path))) {
        return sendJson(res, 200, planning.quality.suggestGkkApproval(Number(m[1]), url.searchParams.get('boruCubuk') ?? 'cubuk')), true;
      }
      if ((m = /^\/api\/planning\/gkk\/(\d{1,12})\/approval$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.quality.getGkkApproval(Number(m[1]))), true;
        if (method === 'PUT') return sendJson(res, 200, planning.quality.saveGkkApproval(Number(m[1]), await readJson(req), { by: who(req) })), true;
      }

      /* ---- GKK kalite raporu klasoru: dosyalari hammadde cinsine gore GKK kayitlarina esle (tek seferlik; yonetici) ---- */
      if ((m = /^\/api\/planning\/gkk-folder(?:\/(dir|match))?$/.exec(path))) {
        if (!m[1] && method === 'GET') return sendJson(res, 200, planning.gkkFolder.status()), true;
        if (m[1] === 'dir' && method === 'PUT') { planning.gkkFolder.setDir((await readJson(req)).dir); return sendJson(res, 200, planning.gkkFolder.status()), true; }
        if (m[1] === 'match' && method === 'POST') return sendJson(res, 200, planning.gkkFolder.match({ by: who(req) })), true;
      }
      if ((m = /^\/api\/planning\/gkk-files\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendProductFile(res, planning.quality.gkkFileData(Number(m[1]))), true;
        if (method === 'DELETE') { planning.quality.removeGkkFile(Number(m[1])); return sendJson(res, 200, { ok: true }), true; }
      }

      /* ---- ilk onay raporu / numune takip listesi (EYS.FR.013) ---- */
      if (path === '/api/planning/first-approvals') {
        if (method === 'GET') {
          return sendJson(res, 200, planning.quality.listApprovals({
            q: url.searchParams.get('q') ?? '', year: intParam(url, 'year', 0, { max: 2200 }),
            limit: intParam(url, 'limit', 200, { min: 1, max: 1000 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
          })), true;
        }
        if (method === 'POST') return sendJson(res, 201, planning.quality.createApproval(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'PUT' && path === '/api/planning/first-approvals/sequence') return sendJson(res, 200, planning.quality.setApprovalSequence((await readJson(req)).last)), true;
      if ((m = /^\/api\/planning\/first-approvals\/(\d{1,12})$/.exec(path))) {
        if (method === 'PUT') return sendJson(res, 200, planning.quality.updateApproval(Number(m[1]), await readJson(req), { by: who(req) })), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.quality.deleteApproval(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/measurements$/.exec(path))) {
        return sendJson(res, 200, planning.saveMeasurements(m[1], await readJson(req), { by: who(req) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/crates\/(\d{1,12})\/sheet$/.exec(path))) return sendJson(res, 200, planning.measureSheet(Number(m[1]))), true;

      // Tezgah basindan is emri alani duzenleme (operator + yonetici): yalniz ilk onay rapor no, olculen net gramaj, GKK rapor no, kullanilan hammadde, aciklama
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/fields$/.exec(path))) {
        const body = await readJson(req);
        return sendJson(res, 200, planning.updateWorkOrderFields(m[1], body.fields ?? {}, { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/cancel$/.exec(path))) {
        return sendJson(res, 200, planning.cancelWorkOrder(m[1], { reason: (await readJson(req)).reason, by: who(req) })), true;
      }

      /* ---- fabrika PC'si: duruslar ve ana ekran (operator + yonetici) ---- */
      if (method === 'GET' && path === '/api/planning/downtime-codes') return sendJson(res, 200, planning.downtimeCodes()), true;
      if (method === 'GET' && path === '/api/planning/shop/overview') return sendJson(res, 200, planning.shopOverview()), true;
      // tezgah basi "Ayar bilgisi": takim-uc-pens eslemesi, tezgah basinin KENDI yetkisiyle (takimesleme gerekmez).
      if (method === 'GET' && path === '/api/planning/shop/setup') {
        const q = Object.fromEntries(url.searchParams);
        return sendJson(res, 200, planning.toolSetups.forMachine({ machineId: q.machine, program: q.program, stockCode: q.stockCode })), true;
      }
      // numune formundan uretim: tezgah basinin KENDI yetkisiyle (numune ekrani gerekmez).
      if (method === 'GET' && path === '/api/planning/shop/samples') {
        const q = Object.fromEntries(url.searchParams);
        return sendJson(res, 200, planning.shopSamples({ machine: q.machine, q: q.q })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/shop\/samples\/(\d{1,12})\/start$/.exec(path))) {
        const body = await readJson(req);
        return sendJson(res, 200, planning.startSampleWorkOrder(Number(m[1]), body, { by: who(req) })), true;
      }
      if (method === 'GET' && path === '/api/planning/shop/stops') {
        const machine = url.searchParams.get('machine') ?? '';
        return sendJson(res, 200, { machineId: machine, minStopMinutes: planning.downtimeCodes().minStopMinutes, stops: planning.machineStops(machine, { hours: intParam(url, 'hours', 24, { min: 1, max: 192 }) }) }), true;
      }
      if (method === 'POST' && path === '/api/planning/shop/downtime-reasons') {
        return sendJson(res, 201, planning.addDowntimeReason(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/shop\/downtime-reasons\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.removeDowntimeReason(Number(m[1]), { by: who(req) })), true;
      }

      /* ---- kasalar (Urun Tanitim Karti): operator + yonetici ---- */
      if (method === 'GET' && path === '/api/planning/crates') {
        const st = url.searchParams.get('state') ?? 'aktif';
        return sendJson(res, 200, planning.listCrates({
          q: url.searchParams.get('q') ?? '', woNo: url.searchParams.get('woNo') ?? '', machineId: url.searchParams.get('machine') ?? '',
          state: ['aktif', 'acik', 'kapali', 'paketlendi', 'ret', 'iptal', 'tumu'].includes(st) ? st : 'aktif',
          limit: intParam(url, 'limit', 100, { min: 1, max: 500 }), offset: intParam(url, 'offset', 0, { max: 1_000_000 }),
        })), true;
      }
      if (method === 'PUT' && path === '/api/planning/crates/sequence') return sendJson(res, 200, planning.setCrateSequence((await readJson(req)).last)), true;
      if (method === 'GET' && (m = /^\/api\/planning\/crates\/(\d{1,12})$/.exec(path))) return sendJson(res, 200, planning.getCrate(Number(m[1]))), true;
      if (method === 'POST' && (m = /^\/api\/planning\/crates\/(\d{1,12})\/(close|pack|void|issue)$/.exec(path))) {
        const body = await readJson(req);
        const by = who(req);
        const id = Number(m[1]);
        const action = m[2] === 'close' ? planning.closeCrate(id, body, { by })
          : m[2] === 'pack' ? planning.packCrate(id, body, { by })
          : m[2] === 'void' ? planning.voidCrate(id, body, { by })
          : planning.reportCrateIssue(id, body, { by });
        return sendJson(res, 200, action), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/cards$/.exec(path))) {
        return sendJson(res, 201, planning.issueCard(m[1], await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/work-orders\/(\d{10})\/crates$/.exec(path))) {
        return sendJson(res, 201, planning.openCrate(m[1], await readJson(req), { by: who(req) })), true;
      }

      /* ---- verimlilik ve durus raporlari (yalniz yonetici) ---- */
      if (method === 'GET' && /^\/api\/planning\/(?:efficiency|downtime-report)(?:\.csv)?$/.exec(path)) {
        const q = {
          from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined, machine: url.searchParams.get('machine') || '',
          stockCode: url.searchParams.get('stockCode') || '', // yalniz /efficiency kullanir (urun bazli ekran, 2026-11-24); downtimeReport yok sayar
        };
        const isDowntime = path.includes('downtime-report');
        if (path.endsWith('.csv')) {
          const view = url.searchParams.get('view') ?? '';
          const allowed = isDowntime ? ['durus', 'durus-kod-gun'] : ['gunluk', 'matris', 'urun', 'tezgah'];
          const { filename, text } = planning.efficiencyCsv(q, allowed.includes(view) ? view : allowed[0]);
          res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' });
          res.end(text);
          return true;
        }
        return sendJson(res, 200, isDowntime ? planning.downtimeReport(q) : planning.efficiencyReport(q)), true;
      }

      /* ---- cevrim karsilastirma: planlanan <-> olculen cevrim, urun/urun-gun bazli (yalniz yonetici) ---- */
      if (method === 'GET' && /^\/api\/planning\/cycle-compare(?:\.csv)?$/.exec(path)) {
        const q = {
          from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined, machine: url.searchParams.get('machine') || '',
          stockCodes: (url.searchParams.get('stockCodes') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        };
        if (path.endsWith('.csv')) {
          const view = url.searchParams.get('view') ?? '';
          const { filename, text } = planning.cycleCompareCsv(q, view === 'gun' ? 'gun' : 'urun');
          sendCsvUtf16(res, filename, text);
          return true;
        }
        return sendJson(res, 200, planning.cycleCompareReport(q)), true;
      }

      /* ---- hurda analizi: uretim (karantina) + paketleme hurdasi birlesik, urun bazli (yalniz yonetici) ---- */
      if (method === 'GET' && /^\/api\/planning\/scrap-report(?:\.csv)?$/.exec(path)) {
        const mp = url.searchParams.get('minProduced');
        const q = {
          from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined, machine: url.searchParams.get('machine') || '',
          minProduced: mp != null && mp !== '' ? mp : undefined,
          stockCodes: (url.searchParams.get('stockCodes') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        };
        if (path.endsWith('.csv')) {
          const view = url.searchParams.get('view') ?? '';
          const { filename, text } = planning.scrapCsv(q, view === 'is-emri' ? 'is-emri' : 'urun');
          sendCsvUtf16(res, filename, text);
          return true;
        }
        return sendJson(res, 200, planning.scrapReport(q)), true;
      }

      /* ---- hurda analizi "Miktarlar" sekmesi: Paketleme/Uretim/Musteri AYRI sutunlarda, tarih araligiyla (yalniz yonetici) ---- */
      if (method === 'GET' && /^\/api\/planning\/scrap-quantities(?:\.csv)?$/.exec(path)) {
        const q = { from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined };
        if (path.endsWith('.csv')) {
          const { filename, text } = planning.scrapQuantitiesCsv(q);
          sendCsvUtf16(res, filename, text);
          return true;
        }
        return sendJson(res, 200, planning.scrapQuantitiesReport(q)), true;
      }

      /* ---- hammadde ve sarfiyat (yalniz yonetici) ---- */
      if (method === 'GET' && path === '/api/planning/material/need') return sendJson(res, 200, planning.materialNeed()), true;
      if (method === 'GET' && (m = /^\/api\/planning\/material\/need\/(\d{10})$/.exec(path))) return sendJson(res, 200, planning.materialNeedOf(m[1])), true;
      if (method === 'GET' && path === '/api/planning/material/stock') return sendJson(res, 200, planning.materialStock()), true;
      if (method === 'GET' && (path === '/api/planning/material/consumption' || path === '/api/planning/material/consumption.csv')) {
        const fis = url.searchParams.get('fis') ?? 'tumu';
        const q = {
          from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined,
          fis: ['bekleyen', 'girildi', 'tumu'].includes(fis) ? fis : 'tumu', hidden: url.searchParams.get('hidden') === '1',
        };
        if (path.endsWith('.csv')) {
          const view = url.searchParams.get('view') === 'hammadde' ? 'hammadde' : 'is-emri';
          const { filename, text } = planning.materialCsv(q, view);
          res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' });
          res.end(text);
          return true;
        }
        return sendJson(res, 200, planning.materialConsumption(q)), true;
      }
      if (method === 'POST' && path === '/api/planning/material/fis') return sendJson(res, 200, await planning.markFis(await readJson(req), { by: who(req) })), true;
      if (method === 'POST' && path === '/api/planning/material/fis/undo') return sendJson(res, 200, planning.clearFis(await readJson(req), { by: who(req) })), true;
      if (method === 'POST' && path === '/api/planning/material/consumption/hide') return sendJson(res, 200, planning.hideConsumption(await readJson(req), { by: who(req) })), true;
      if (method === 'POST' && path === '/api/planning/material/consumption/unhide') return sendJson(res, 200, planning.unhideConsumption(await readJson(req), { by: who(req) })), true;
      if (method === 'GET' && path === '/api/planning/material/catch-up') {
        const cutoffMs = Number(url.searchParams.get('cutoffMs'));
        return sendJson(res, 200, planning.materialCatchUp({ cutoffMs })), true;
      }
      if (method === 'POST' && path === '/api/planning/material/catch-up/virman-send') {
        return sendJson(res, 200, await planning.materialCatchupSends.sendVirman(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && path === '/api/planning/material/catch-up/merge-cutoff') {
        const { fromCutoffMs, toCutoffMs } = await readJson(req);
        return sendJson(res, 200, planning.materialCatchupSends.mergeCutoff(fromCutoffMs, toCutoffMs)), true;
      }
      if (method === 'GET' && path === '/api/planning/material/catch-up/reconcile') {
        const cutoffMs = Number(url.searchParams.get('cutoffMs'));
        return sendJson(res, 200, await planning.materialCatchupSends.findUnmatchedSends(cutoffMs)), true;
      }
      if (method === 'POST' && path === '/api/planning/material/catch-up/reconcile') {
        return sendJson(res, 200, planning.materialCatchupSends.applyReconciliation(await readJson(req), { by: who(req) })), true;
      }

      /* ---- depolar arasi sevkiyat / sarfiyat (virman) fisi: Mikro yazma, MIKRO_WRITE_ENABLED=1 olmadan KAPALI (yalniz yonetici) ---- */
      if (method === 'GET' && path === '/api/planning/material/mikro/depots') return sendJson(res, 200, { items: await planning.mikroStock.listDepots() }), true;
      if (method === 'GET' && path === '/api/planning/material/mikro/materials') {
        return sendJson(res, 200, { items: await planning.mikroStock.searchMaterials(url.searchParams.get('q') ?? '', intParam(url, 'limit', 30, { min: 1, max: 50 })) }), true;
      }
      if (method === 'POST' && (path === '/api/planning/material/mikro/transfer-preview' || path === '/api/planning/material/mikro/transfer-send')) {
        const preview = planning.mikroStock.previewTransfer(await readJson(req));
        if (path.endsWith('preview')) return sendJson(res, 200, preview), true;
        return sendJson(res, 200, { preview, result: await planning.mikroStock.send(preview) }), true;
      }
      if (method === 'POST' && (path === '/api/planning/material/mikro/virman-preview' || path === '/api/planning/material/mikro/virman-send')) {
        const preview = planning.mikroStock.previewVirman(await readJson(req));
        if (path.endsWith('preview')) return sendJson(res, 200, preview), true;
        return sendJson(res, 200, { preview, result: await planning.mikroStock.send(preview) }), true;
      }

      /* ---- hammadde karantinasi: tedarikci yanlis hammadde gonderince Merkez->Karantina, "Iade"de sarf ile dusme ---- */
      if (path === '/api/planning/material/quarantine') {
        if (method === 'GET') return sendJson(res, 200, { items: planning.materialQuarantine.list({ status: url.searchParams.get('status') ?? '' }) }), true;
        if (method === 'POST') return sendJson(res, 201, await planning.materialQuarantine.transferIn(await readJson(req), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/material\/quarantine\/(\d{1,12})\/retry-transfer$/.exec(path))) {
        return sendJson(res, 200, await planning.materialQuarantine.retryTransfer(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/material\/quarantine\/(\d{1,12})\/return$/.exec(path))) {
        return sendJson(res, 200, await planning.materialQuarantine.returnToSupplier(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'DELETE' && (m = /^\/api\/planning\/material\/quarantine\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.materialQuarantine.delete(Number(m[1]))), true;
      }

      /* ---- hammadde sayimi: fiziksel sayim Excel'i -> taslak -> onay -> Mikro stok virman fisi ---- */
      if (path === '/api/planning/material/stock-count') {
        if (method === 'GET') return sendJson(res, 200, { batches: planning.stockCount.listBatches() }), true;
        if (method === 'POST') {
          const data = await readBuffer(req, MAX_CSV_BYTES);
          return sendJson(res, 201, planning.stockCount.importXlsx(data, {
            filename: url.searchParams.get('filename'), depotNo: Number(url.searchParams.get('depotNo')),
            depotName: url.searchParams.get('depotName'), note: url.searchParams.get('note'), by: who(req),
          })), true;
        }
      }
      if ((m = /^\/api\/planning\/material\/stock-count\/(\d{1,12})$/.exec(path))) {
        if (method === 'GET') return sendJson(res, 200, planning.stockCount.getBatch(Number(m[1]))), true;
        if (method === 'DELETE') return sendJson(res, 200, planning.stockCount.deleteBatch(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/material\/stock-count\/(\d{1,12})\/approve-matched$/.exec(path))) {
        return sendJson(res, 200, planning.stockCount.approveMatched(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/material\/stock-count\/(\d{1,12})\/send-all$/.exec(path))) {
        return sendJson(res, 200, await planning.stockCount.sendAll(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'PUT' && (m = /^\/api\/planning\/material\/stock-count\/lines\/(\d{1,12})$/.exec(path))) {
        return sendJson(res, 200, planning.stockCount.updateLine(Number(m[1]), await readJson(req))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/material\/stock-count\/lines\/(\d{1,12})\/approve$/.exec(path))) {
        return sendJson(res, 200, planning.stockCount.approveLine(Number(m[1]), { ...(await readJson(req)), by: who(req) })), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/material\/stock-count\/lines\/(\d{1,12})\/reject$/.exec(path))) {
        return sendJson(res, 200, planning.stockCount.rejectLine(Number(m[1]), { by: who(req) })), true;
      }
      if (method === 'GET' && (m = /^\/api\/planning\/material\/stock-count\/lines\/(\d{1,12})\/preview$/.exec(path))) {
        return sendJson(res, 200, planning.stockCount.previewLine(Number(m[1]))), true;
      }
      if (method === 'POST' && (m = /^\/api\/planning\/material\/stock-count\/lines\/(\d{1,12})\/send$/.exec(path))) {
        return sendJson(res, 200, await planning.stockCount.sendLine(Number(m[1]), { by: who(req) })), true;
      }

      /* ---- program eslemesi ---- */
      if (method === 'GET' && path === '/api/planning/programs') return sendJson(res, 200, planning.listPrograms()), true;
      if (method === 'GET' && path === '/api/planning/programs/product-search') {
        const r = planning.listProducts({ q: url.searchParams.get('q') ?? '', limit: intParam(url, 'limit', 30, { min: 1, max: 50 }), offset: 0 });
        return sendJson(res, 200, { total: r.total, items: r.items.map((x) => ({ stockCode: x.stockCode, name: x.name, customerCode: x.customerCode })) }), true;
      }
      if (method === 'PUT' && path === '/api/planning/programs/map') {
        const b = await readJson(req);
        return sendJson(res, 200, planning.mapProgram(b.program, b.stockCode, { by: who(req) })), true;
      }
      if (method === 'DELETE' && path === '/api/planning/programs/map') {
        planning.unmapProgram(url.searchParams.get('program') ?? '');
        return sendJson(res, 200, { ok: true }), true;
      }
      if (method === 'POST' && path === '/api/planning/programs/confirm-exact') {
        const b = await readJson(req);
        return sendJson(res, 200, { confirmed: planning.confirmExactSuggestions({ by: who(req), kind: b.kind }) }), true;
      }

      /* ---- cizelgeleme / optimizasyon (OR-Tools CP-SAT; yalniz yonetici): oneri ASLA otomatik uygulanmaz ---- */
      if (method === 'POST' && path === '/api/planning/schedule/suggest') return sendJson(res, 200, await planning.schedule.suggest()), true;
      if (method === 'POST' && path === '/api/planning/schedule/apply') {
        const body = await readJson(req);
        return sendJson(res, 200, planning.schedule.apply(body.assignments, { by: who(req) })), true;
      }

      return sendJson(res, 404, { error: 'bulunamadı' }), true;
    } catch (err) {
      // PlanningError / ImportError kendi durum kodunu tasir; digerleri 500.
      return sendError(res, err), true;
    }
  };
}
