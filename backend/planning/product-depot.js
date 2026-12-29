/**
 * Bitmiş ürün depo akışı (kullanıcının 2026-11-03 isteğinin ikinci parçası; birinci parça program kütüphanesi
 * bölünmesiydi, ayrı commit). Amaç: CNC Telemetri'den yakalanan üretim/paketleme verisiyle Mikro'da fişler:
 *
 *   İş emri BİTİNCE   -> Geçici (2) İÇİNDE GİRİŞ (virman)   ÜRETİLEN adet kadar (üretim doğrudan Geçici'de "doğar")
 *   PAKETLENİNCE      -> Geçici (2) -> Merkez (1) TRANSFER  PAKETLENEN adet kadar (artık sevke hazır, merkez depoya döner)
 *   KALAN FARK (elle) -> Geçici (2) ÇIKAN (virman)          üretilenin asla paketlenmeyecek kısmı (sayım/hurda; bkz. aşağıda)
 *
 * **DÜZELTME (2026-11-04, gerçek Mikro'ya karşı İLK deneme, SR040.013, yönetici onayıyla):** ilk tasarım "bitiş"
 * adımını da Merkez(1)->Geçici(2) TRANSFER olarak kurmuştu — Mikro bunu GERÇEK ve ANLAMLI bir hatayla reddetti:
 * `"Stok eksiye düşeceğinden, işlem kabul edilmedi."` Sebep: Merkez depoda transfer edilecek SR040.013 stoku hiç
 * YOK — üretim Merkez'e hiç girmiyor ki. Salt okuma ile SR040.013'ün GERÇEK geçmiş hareketleri incelenince
 * (`STOK_HAREKETLERI`, üç ayrı tarihte AYNI üçlü desen) ofisin bunu hep şöyle yaptığı görüldü: (1) **"ÜRT" evrak,
 * Geçici(2) İÇİNDE GİRİŞ virmanı** (`evraktip=6/tip=0 Giriş/cins=3, çıkış=giriş=2`) — üretim doğrudan Geçici'de
 * GİRİŞ olarak kaydediliyor; (2) **"alen"/"ALEN" evrak, Geçici(2)->Merkez(1) TRANSFER** (`evraktip=2/tip=2/cins=6`)
 * — AYNEN `sendPackingTransfer`'ın zaten yaptığı; (3) **"ANI" evrak, Merkez içinde ÇIKIŞ** (irsaliye, müşteriye
 * sevk) — bizim kapsamımızın dışında. Kullanıcı bunu doğruladı ("zaten merkeziden geçiciye transfer olarak değil
 * direkt geçici depo içinde üretelim demiştim"): `sendFinishTransfer` artık `previewProductTransfer` DEĞİL,
 * `previewProductVirman({depotNo: GECICI_DEPO_NO, direction: 'giren'})` kullanıyor (aşağıya bakın). `fromDepot`/
 * `toDepot` kayıtları da bu yüzden `GECICI_DEPO_NO`/`GECICI_DEPO_NO` (virman: çıkış=giriş=aynı depo; `temizle`
 * kindiyle AYNI desen). `MERKEZ_DEPO_NO` artık yalnız `sendPackingTransfer`'ın hedefi.
 *
 * KALAN FARK (kullanıcı isteği, 2026-11-04): üretim sayacı (ham, numune/ayar/hurda dahil) ile paketleme formunun
 * (görsel kontrolden geçmiş, güvenilir) verdiği adet arasında her zaman bir fark olabilir (ör. 50.000 üretildi,
 * 49.800 paketlendi). Bu fark Geçici depoya İş emri bitince GİRİŞ yapılmış ama HİÇ Merkez'e dönmeyecektir — kalıcı
 * olarak orada "hayalet stok" gibi birikmemesi için ayrı, ELLE onaylanan bir adımla (`clearRemaining`) Geçici
 * depodan ÇIKAN stok virman fişiyle (aynı `previewProductVirman`, yön `cikan`) düşülür. BİLEREK OTOMATİK DEĞİL
 * (hammaddenin G aşamasındaki "sistem fazlalığı gösterir, otomatik bir şey yapmaz" kararıyla aynı ilke): paketleme
 * bir iş emri `bitti` olduktan GÜNLER sonra bile eklenebiliyor (kasa/paketleme formu iş emri durumuna bağlı
 * değil), bu yüzden "kalan fark" kalıcı/kesin değildir — yalnız admin, paketlemenin GERÇEKTEN bittiğinden emin
 * olunca temizler. Temizlendikten SONRA o iş emrine yeni paketleme satırı eklenirse Geçici depo bakiyesi yanlış
 * olur: sistem bunu ENGELLEMEZ, işletme disiplini gerektirir.
 *
 * BİLEREK MANUEL VE PARÇALI (hammaddenin "Mikro sarfiyat fişi" ekranındaki `markFis`/`clearFis` deseniyle aynı
 * felsefe): iş emri bitirmek ve kasa paketlemek ASLA Mikro'ya bağımlı değildir — Mikro ulaşılamaz/yazma kapalıysa
 * bile iş emri biter, kasa paketlenir; depo transferi AYRI, yeniden denenebilir bir adımdır. Paketleme adedi
 * ZAMANLA ARTABİLİR (paketleme formu bir vardiya boyunca doldurulur) ve DÜZELTİLEBİLİR: bu yüzden "paketlenen
 * toplam - şimdiye kadar gönderilen toplam" farkı (DELTA) gönderilir, tek seferlik sabit bir adet değil — aynı
 * iş emrine birden çok küçük sevk fişi (gün gün paketlendikçe) yazılabilir, hiçbiri ikinci kez gönderilmez.
 *
 * Kaynak miktarlar: üretilen adet = `work_orders.result_json.produced` (telemetriden dondurulmuş SONUÇ, bkz.
 * planning.js `finishWorkOrder`); paketlenen adet = `packing.forWorkOrder(woNo).pieces` (EYS.FR.007 paketleme
 * formu toplamı) — planning.js'in kendi "gerçek tüketim" hesabının (satır ~792) ZATEN kullandığı AYNI kaynak,
 * burada ikinci bir "gerçek paketlenen" tanımı İCAT EDİLMEDİ.
 *
 * DÜZELTMEDEN SONRA gerçek Mikro'ya karşı YENİDEN denendi ve BAŞARILI (2026-11-04, aynı test iş emri, SR040.013,
 * 2026001199): GİRİŞ (10 adet), TRANSFER (8 adet paketlenip Merkez'e), ÇIKAN (kalan 2 adet temizlendi) üçü de
 * UI'dan uçtan uca doğrulandı. Önceki turlardaki kural geçerli: `MIKRO_WRITE_ENABLED=1` olmadan hiçbir ağ isteği
 * YAPILMAZ.
 *
 * PAKETLEME → MERKEZ SEVKİ OTOMATİK (2026-11-04, kullanıcı kararı): `planning.js` `addPackingRow`/`updatePackingRow`
 * paketleme satırı eklenince/düzenlenince `sendPackingTransfer`i arka planda (await edilmeden) KENDİLİĞİNDEN
 * dener — artık "Merkeze sevk et…" ELLE tıklanmak ZORUNDA değil (düğme hâlâ var, yalnız başarısız/kapalıyken
 * elle yeniden deneme için). "Geçici depoya aktar…" (bitiş) ve "Farkı temizle…" (kalan fark) BİLEREK otomatik
 * YAPILMADI — ikisi de admin'in bir şeyi (üretimin/paketlemenin GERÇEKTEN bittiğini) kesinleştirdiği anlardır.
 *
 * TÜM AKIŞ İÇİN AYRI AÇMA/KAPAMA KAPISI (`PRODUCT_DEPOT_ENABLED`, 2026-11-04, kullanıcı kararı — v1.0.2
 * kurulumunda KAPALI): fabrika PC'si henüz aşağıya (üretim sahasına) inmedi, yani paketleme orada kullanılmıyor.
 * `MIKRO_WRITE_ENABLED=1` açıkken bu akış da açık kalırsa, iş emirleri bitirildikçe Geçici depoda paketlenmeyi
 * hiç bekleyen bir "hayalet stok" yığını birikir (paketleme sahada yapılmadığı için Merkez'e hiç dönmez).
 * `MIKRO_WRITE_ENABLED`'dan AYRI, DAHA DAR bir kapı: hammaddenin kendi Mikro akışını (transfer/virman, "Hammadde"
 * ekranı) ETKİLEMEZ, yalnız BU modülün fonksiyonlarını (`sendFinishTransfer`/`sendPackingTransfer`/
 * `clearRemaining`/`sendDailyTransfer`, dolayısıyla otomatik paketleme senkronu VE günlük sweep'i de) kapatır.
 * Panel (ekran) GİZLENMEZ — yalnız butonlar devre dışı, nedeni görünür (kullanıcı kararı: "kapalı ekran olmasın").
 * Fabrika PC'si kurulup paketleme sahada başlayınca `installer/build-installer.ps1 -ProductDepotEnabled` ile bir
 * sonraki pakette açılacak.
 *
 * GÜNLÜK OTOMATİK SWEEP (`sendDailyTransfer`/`sweepDailyTransfers`, 2026-12-15, kullanıcı isteği): haftalarca süren
 * büyük (ör. 150.000 adetlik) iş emirlerinde yukarıdaki "bitiş" adımı ÇOK GEÇ gelirdi — iş emrinin TAMAMI bitene
 * kadar üretilen hiçbir şey Geçici'ye aktarılmıyordu. Kullanıcının isteği: "Üretim raporu"ndaki gibi, bir tezgahın
 * o gün ürettiği HER ürün için (iş emri bitmemiş olsa bile) üretim günü (07:00 sınırı, `shared/shifts.js`) kapanınca
 * o güne kadarki artışı doğrudan Geçici'ye GİRİŞ virmanıyla göndermek.
 *
 * `#girisSentTotal` (bkz. aşağıda), `bitis` ve YENİ `gunluk` ('kind') kayıtlarının toplamını sayar — `sendFinishTransfer`
 * iş emri GERÇEKTEN bitince bu TOPLAMI düşer, yani günlük gönderilenleri İKİNCİ KEZ göndermez; kalan (genelde ~0,
 * yalnız son, henüz kapanmamış günün artışı) tek bir "bitis" kaydıyla tamamlanır. `sendDailyTransfer` kendi içinde
 * "bu iş emri için bugün zaten denendi mi" denetimini yapar (en son başarılı giriş kaydının üretim günüyle
 * bugünküyü karşılaştırır — ayrı bir "son taranan gün" tablosu GEREKMEZ, ledger'ın kendi zaman damgaları yeterli);
 * bu yüzden çağıran (`server.js`'teki periyodik iş) sık çağırsa bile zararsızdır, gün başına en fazla bir gönderim olur.
 * Üretimdeyken karantinaya (Hurda Girişi) düşen kısım burada da `pendingQuarantine` ile dışarıda bırakılır — AYNI
 * "iki kez sayılmasın" kuralı `sendFinishTransfer`'la paylaşılır.
 *
 * NUMUNE İŞ EMRİ (`isSampleOrder`): bu modülün HİÇBİR yolu Mikro'ya yazmaz. Günlük sweep sessizce atlar, elle
 * çağrılan gönderimler 409 `sample-order` verir (hiçbir kayıt açılmadan); `#send` ayrıca son kapı olarak denetler.
 *
 * PAKETLEME ↔ GÜNLÜK SWEEP ETKİLEŞİMİ (2026-12-15, kullanıcının "paketleme de buna bağlı mı" sorusuyla netleşti):
 * `sendPackingTransfer` (yukarıda) STATÜDEN BAĞIMSIZ her zaman çalışır, bu yüzden günlük sweep'in getirdiği ek
 * esneklikten (iş emri bitmeden de Geçici'de stok birikmesi) OTOMATİK yararlanır — AYRI bir kod gerekmedi, ikisi
 * de AYNI gerçek Geçici depoyu paylaşıyor. Tek gerçek nüans: bir iş emrinin İLK üretim gününde (henüz hiç sweep/
 * bitiş geçmediyse) paketleme girilirse Geçici'de henüz hiç/yeterli stok olmayabilir — `sendPackingTransfer`
 * artık bunu KENDİSİ `statusFor().temizle.remaining` ile sınırlıyor (doğrudan `sendPackingTransfer`'ın kendi
 * doc-yorumuna bakın), bu yüzden Mikro'ya gereksiz, önceden bilinen bir başarısız TRANSFER denemesi gitmiyor.
 *
 * SWEEP BAŞLANGIÇ CUTOFF'U — İLK AÇILIŞTA BACKFILL YOK, SONRAKİ KESİNTİLERDE YİNE CATCH-UP VAR (2026-12-21,
 * kullanıcı isteği): `PRODUCT_DEPOT_ENABLED` AÇILDIĞI anda, o güne kadar aylarca/haftalarca süren üretimde olan
 * iş emirlerinin TÜM geçmiş üretimini bir anda Geçici'ye GİRİŞ virmanı olarak göndermek istenmiyor ("binlerce
 * ürün girmesin"). Ama gerçek bir kesinti (ör. backend birkaç gün kapalı kalırsa) sonrasında normal catch-up
 * YİNE çalışmalı. Çözüm: `settings` tablosunda TEK SEFERLİK, kalıcı bir **cutoff** (`#sweepCutoffMs`,
 * `'productDepot.sweepCutoffMs'`) — `sweepDailyTransfers` İLK ÇALIŞTIĞI anda (yalnız `enabled()` true iken) bu
 * değeri o anki `now`'a sabitler ve bir daha hiç değiştirmez; her sonraki çağrı aynı değeri okur. `sendDailyTransfer`
 * üretim penceresinin başlangıcını artık her zaman `w.startedAt` DEĞİL, `Math.max(w.startedAt, cutoffMs)` alır.
 * Bunun İKİ doğal sonucu var, EKSTRA özel durum kodu YAZILMADAN: (1) cutoff tam o anki `now`'a eşit olduğu için
 * İLK çağrıda `productionDate(now) === productionDate(cutoffMs)` olur ve mevcut "bugün zaten gönderildi" kontrolü
 * kendiliğinden `null` döner — backfill hiç denenmez; (2) cutoff'tan SONRA geçen gerçek bir kesinti (gün atlasa
 * bile) üretim penceresi hâlâ `cutoffMs`'ten (aşağıdaki `dayBoundaryMs(now)`'a kadar) hesaplandığı için normal
 * şekilde yakalanır. Bir iş emri cutoff'tan SONRA açılırsa (`w.startedAt > cutoffMs`) cutoff'un hiç etkisi olmaz,
 * pencere yine kendi başlangıcından sayılır. `sendDailyTransfer`'a doğrudan (sweep dışında) `cutoffMs` VERİLMEZSE
 * `w.startedAt` kullanılır.
 *
 * BİTEN İŞ EMİRLERİ (2026-12-28, fabrikada bulundu: 39 iş emrinde adet Geçici'ye hiç girmemişti): sweep yalnız süren
 * iş emirlerine bakıyordu; gün içinde bitenin son üretimi ve Mikro kapalıyken gönderilemeyenler sahipsiz kalıyordu.
 * Artık sweep, bu özellik ilk çalıştıktan SONRA biten iş emirlerinin kalanını da gönderir (`#finishedToSend`).
 * `sendFinishTransfer` (düğme) de cutoff'a UYAR: takipten önce açılmış iş emrinde eski üretim Mikro'ya uygulama
 * dışında girildiği için düğme onu ikinci kez gönderiyordu (bkz. `#finishedTarget`).
 *
 * ÜST SINIR DA `now` DEĞİL, GÜNÜN 07:00 SINIRIDIR — HER ZAMAN TAM 24 SAATLİK KAPANMIŞ GÜN (2026-12-21, kullanıcı
 * isteği): *"üretim her saatte bir yazıyor ya öyle olmasın her gün sabah 07:00'da yazsın, eğer o saatte sistem
 * çökükse 15 dakikada bir tekrar denesin, ama mesela 1 saat sistem çökmüştü de 08:00'de yazdıysa o aradaki 1
 * saatlik üretimi eklemesin, hep 24 saatlik ürün yazılmasını istiyoruz."* İki parça: (1) `server.js`'teki periyodik
 * `setInterval` saatlik yerine **15 dakikada bir** çalışır (07:00'a daha yakın yakalar, başarısız bir denemeyi hızlı
 * tekrar dener — `sendDailyTransfer`'ın kendi "bugün zaten gönderildi mi" kontrolü zaten sık çağrılmayı zararsız
 * kılıyordu, yalnız aralık kısaltıldı); (2) `producedQtyBetween`'in ÜST SINIRI artık `now` değil, `dayBoundaryMs(now)`
 * — `now`'IN İÇİNDE bulunduğu üretim gününün BAŞLANGIÇ anı (bkz. aşağıdaki `dayBoundaryMs`). Sweep GEÇ çalışsa bile
 * (07:00'de çökmüş, 08:00'de tekrar kalkmış) bu HER ZAMAN "bugünün 07:00'i"ni döner — 07:00-08:00 arası (henüz AÇIK,
 * kapanmamış bugünün) üretim bu sweep'e HİÇ DAHİL EDİLMEZ; o kısım YARININ 07:00'i kapanınca kendiliğinden gelir.
 * Yani her başarılı gönderim HER ZAMAN tam, bütün (kısmi değil) kapanmış gün(ler) taşır — sweep ne kadar GEÇ
 * çalışırsa çalışsın, bir sonraki açık/kapanmamış günün verisi asla karışmaz.
 */
import { PlanningError } from './errors.js';
import { productionDate, shiftWindow, SHIFTS } from '../../shared/shifts.js';

/** DEPOLAR (gerçek, SqlVeriOkuV2 ile salt okuma doğrulandı, CLAUDE.md "G aşaması"): 1=MERKEZ DEPO, 2=GEÇİCİ DEPO. */
export const MERKEZ_DEPO_NO = 1;
export const REZERV_DEPO_NO = 4; // REZERV HAMMADDE: eskiden taşınan hammadde fiziksel olarak orada durur, eldeki stoğa sayılır
export const GECICI_DEPO_NO = 2;

/** `settings` tablosundaki anahtar: günlük sweep'in bir kerelik, kalıcı başlangıç cutoff'u (bkz. dosya başı "SWEEP
 * BAŞLANGIÇ CUTOFF'U"). Dışa aktarılır, yalnız testler doğrudan `planning.db.setSetting`/`getSetting` ile okur/seeder. */
export const SWEEP_CUTOFF_KEY = 'productDepot.sweepCutoffMs';
/** Sweep'in BİTEN iş emirlerini de göndermeye başladığı an: bundan önce bitenler kendiliğinden gönderilmez (elle). */
export const FINISHED_SWEEP_KEY = 'productDepot.finishedSweepMs';
const FINISHED_LOOKBACK_MS = 30 * 86_400_000;

/**
 * NUMUNE İŞ EMRİ mi (`work_orders.sample_id` dolu)? Atölyede normal iş emri gibi yürür ama Mikro'ya ASLA hiçbir şey
 * yazmaz (bitmiş ürün, karantina ve hammadde depoları bu tek tanımı kullanır).
 */
export const isSampleOrder = (w) => w?.sampleId != null;

export const SAMPLE_ORDER_MESSAGE = 'Numune iş emri Mikro\'ya yazılmaz: depo hareketi gönderilemez.';

/**
 * Verilen anın İÇİNDE bulunduğu üretim gününün BAŞLANGIÇ anı (07:00 sınırı) — `sendDailyTransfer`'ın üst sınırı
 * olarak kullanılır (2026-12-21, kullanıcı isteği: "hep 24 saatlik ürün yazılmasını istiyoruz"). Sweep GEÇ
 * çalışsa bile (sistem saat 07:00'de çökmüş, 08:00'de tekrar ayağa kalkmış) bu, HER ZAMAN "bugünün 07:00'i"ni
 * döner — 07:00-08:00 arası (henüz AÇIK, kapanmamış günün) üretimi SAYILMAZ; o kısım ertesi günün sweep'inde
 * (yarının 07:00'i kapanınca) kendiliğinden gelir. `productionDate`'in GÜNDÜZ vardiyası (`SHIFTS[0]`, 07-19) her
 * zaman üretim gününü BAŞLATAN vardiya olduğu için (`shared/shifts.js` dosya başı yorumu), onun `fromMs`'i aranan
 * sınırın ta kendisi — gece vardiyasındaki bir an için de AYNI günün 07:00'ine düşer (`productionDate` zaten
 * vardiyanın BAŞLADIĞI günü döner).
 */
function dayBoundaryMs(ms) {
  return shiftWindow(productionDate(ms), SHIFTS[0]).fromMs;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS product_depot_transfers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  wo_no      TEXT    NOT NULL,
  kind       TEXT    NOT NULL,   -- 'bitis' (is emri bitince Gecici icinde GIRIS virmani) | 'gunluk' (henuz BITMEMIS is emrinde GUNLUK sweep, AYNI yonde GIRIS virmani) | 'paketleme' (Gecici->Merkez transfer) | 'temizle' (Gecici'de kalan fark, virman CIKAN)
  stock_code TEXT    NOT NULL,
  qty        INTEGER NOT NULL,
  from_depot INTEGER NOT NULL,
  to_depot   INTEGER NOT NULL,
  status     TEXT    NOT NULL,   -- 'basarili' | 'basarisiz'
  evrak_seri TEXT,
  evrak_sira TEXT,
  error      TEXT,
  at         INTEGER NOT NULL,
  by_user    TEXT
);
CREATE INDEX IF NOT EXISTS idx_depot_transfers_wo ON product_depot_transfers (wo_no, kind);
`;

const rowOut = (r) => ({
  id: Number(r.id), kind: r.kind, stockCode: r.stock_code, qty: Number(r.qty), fromDepot: Number(r.from_depot), toDepot: Number(r.to_depot),
  status: r.status, evrakSeri: r.evrak_seri, evrakSira: r.evrak_sira, error: r.error, at: Number(r.at), by: r.by_user,
});

export class ProductDepot {
  /** İş emri başına eşzamanlı gönderimi engeller (`sources.js`/`mikro.js`/`doc-folder.js`'teki `this.busy` deseniyle aynı, yalnız global değil İŞ EMRİ başına):
   * `addPackingRow`/`updatePackingRow` arka planda (await edilmeden) `sendPackingTransfer` tetikliyor; aynı iş emri için üst üste gelen iki çağrı
   * (hızlı art arda satır ekleme, iki sekme, ya da elle "Merkeze sevk et…" ile aynı anda çakışan otomatik senkron) `await mikroStock.send(...)`
   * noktasına kadar SENKRON aynı (eski) `#sentTotal`'i okur ve AYNI delta'yı iki kez Mikro'ya gönderebilirdi. Reddedilen çağrı veri KAYBETMEZ:
   * delta hâlâ oradadır, bir sonraki çağrı (elle yeniden deneme ya da bir sonraki otomatik senkron) alır — `#send`'in zaten var olan
   * "başarısız deneme geçmişe yazılır, bir sonraki çağrı farkı toplar" ilkesiyle aynı. */
  #busy = new Set();

  /** @param {{planning: import('./planning.js').Planning, enabled?: () => boolean}} deps `enabled`: MIKRO_WRITE_ENABLED'dan AYRI, bu modüle özel kapı (bkz. dosya başı). */
  constructor({
    planning,
    enabled = () => process.env.PRODUCT_DEPOT_ENABLED === '1',
    packingTransferEnabled = () => process.env.PRODUCT_DEPOT_PACKING_TRANSFER_ENABLED === '1',
  }) {
    this.planning = planning;
    this.enabled = enabled;
    /** Paketleme sevki (Geçici->Merkez) için AYRI, VARSAYILAN KAPALI kapı (2026-12-23, kullanıcı kararı: "paketleme sevki
     * off olsun, ürünler Geçici depoda kalsın"). `enabled` (PRODUCT_DEPOT_ENABLED) bitiş/günlük sweep (Geçici'ye GİRİŞ)
     * akışını açıp kapatır; bu kapı yalnız `sendPackingTransfer`i (paketleme satırı eklenince OTOMATİK tetiklenen sevk +
     * "Merkeze sevk et…" düğmesi) ve onunla anlamlı olan `clearRemaining`'i kapatır — sweep etkilenmez. */
    this.packingTransferEnabled = packingTransferEnabled;
    this.db = planning.db.db;
    this.db.exec(SCHEMA);
  }

  #history(woNo, kind) {
    return this.db.prepare('SELECT * FROM product_depot_transfers WHERE wo_no = ? AND kind = ? ORDER BY id').all(woNo, kind).map(rowOut);
  }

  #sentTotal(woNo, kind) {
    return this.#history(woNo, kind).filter((r) => r.status === 'basarili').reduce((s, r) => s + r.qty, 0);
  }

  /** Geçici'ye GİRİŞ olarak gönderilmiş TOPLAM ('bitis' + 'gunluk' BİRLİKTE) - `sendFinishTransfer`'ın çifte
   * saymaması, `clearRemaining`'in doğru "kalan fark"ı bulması için bu İKİSİ her zaman BİRLİKTE sayılır. */
  #girisSentTotal(woNo) {
    return this.#sentTotal(woNo, 'bitis') + this.#sentTotal(woNo, 'gunluk');
  }

  /** 'bitis' + 'gunluk' birleşik geçmişi, eklenme sırasına (id) göre. */
  #girisHistory(woNo) {
    return [...this.#history(woNo, 'bitis'), ...this.#history(woNo, 'gunluk')].sort((a, b) => a.id - b.id);
  }

  /** Bu iş emri için en son BAŞARILI giriş gönderiminin anı (hiç yoksa null) - `sendDailyTransfer`'ın "bugün zaten
   * denendi mi" denetimi için (ayrı bir "son taranan gün" tablosu yerine ledger'ın kendi zaman damgası kullanılır). */
  #lastGirisSentAt(woNo) {
    const ats = this.#girisHistory(woNo).filter((r) => r.status === 'basarili').map((r) => r.at);
    return ats.length ? Math.max(...ats) : null;
  }

  /** Günlük sweep'in bir kerelik, kalıcı başlangıç cutoff'u (bkz. dosya başı "SWEEP BAŞLANGIÇ CUTOFF'U"). İlk
   * çağrıda `now`'a sabitlenip `settings`'e yazılır, bir daha hiç değişmez - yalnız `sweepDailyTransfers` çağırır. */
  #sweepCutoffMs(now) {
    const existing = this.planning.db.getSetting(SWEEP_CUTOFF_KEY);
    if (existing != null) return Number(existing);
    this.planning.db.setSetting(SWEEP_CUTOFF_KEY, String(now));
    return now;
  }

  /** İş emri bittiyse dondurulmuş sonuç; üretimde/duraklatılmışsa ŞU ANA KADAR sayılan (canlı) adet - iş emri
   * bitmeden de Geçici depo panelinin/günlük sweep'in doğru "üretilen" rakamı görebilmesi için. */
  #liveProduced(w, now) {
    if (w.status === 'bitti') return w.result?.produced ?? 0;
    if (w.startedAt != null && (w.status === 'uretimde' || w.status === 'duraklatildi')) {
      return this.planning.producedQtyBetween(w, w.startedAt, now);
    }
    return 0;
  }

  /**
   * Biten iş emrinden Geçici'ye TOPLAMDA ne kadar girmiş olmalı. Takip (cutoff) başlamadan ÖNCE açılmış iş
   * emrinde eski üretim Mikro'ya uygulama DIŞINDA girildi: onu tekrar göndermemek için yalnız cutoff sonrası
   * sayılır. Elle bitirilen iş emrinde admin'in yazdığı adet geçerlidir.
   */
  #finishedTarget(w) {
    const produced = w.result?.produced ?? 0;
    const cutoff = this.planning.db.getSetting(SWEEP_CUTOFF_KEY);
    if (cutoff == null || w.startedAt == null || w.startedAt >= Number(cutoff) || w.result?.source === 'elle') return produced;
    if (w.finishedAt <= Number(cutoff)) return 0;
    return Math.min(produced, this.planning.producedQtyBetween(w, Number(cutoff), w.finishedAt));
  }

  #insert({ woNo, kind, stockCode, qty, fromDepot, toDepot, status, evrakSeri = null, evrakSira = null, error = null, by, now }) {
    this.db.prepare(
      `INSERT INTO product_depot_transfers (wo_no, kind, stock_code, qty, from_depot, to_depot, status, evrak_seri, evrak_sira, error, at, by_user)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(woNo, kind, stockCode, qty, fromDepot, toDepot, status, evrakSeri, evrakSira, error, now, by ?? null);
  }

  /**
   * HAM iş emri (planning.js `getWorkOrder()`'ın TAMAMI değil — bu sınıf O FONKSİYONUN İÇİNDEN de çağrılır
   * (sonucu `depot` alanı olarak eklenir), bu yüzden `this.planning.getWorkOrder()` çağırmak SONSUZ DÖNGÜ
   * olurdu; yalnız `status`/`result`/`stockCode` ve paketleme toplamı gerekiyor, ikisi de dogrudan erisilebilir.
   */
  #load(woNo) {
    const w = this.planning.db.getWorkOrder(String(woNo));
    if (!w) throw new PlanningError(`İş emri bulunamadı: ${woNo}`, 404);
    return { w, packedTotal: this.planning.packing.forWorkOrder(w.no).pieces };
  }

  /**
   * İş emri için depo akışı durumu: ne kadarı Geçici'ye aktarılmaya, ne kadarı Merkez'e sevk edilmeye, ne kadarı
   * (kalan fark) temizlenmeye hazır. `produced` iş emri bitmeden de (üretimde/duraklatılmışken) CANLI hesaplanır
   * (bkz. `#liveProduced`) - günlük sweep'in gönderdiği miktar da bu panelde görünsün diye.
   */
  statusFor(woNo, { now = Date.now() } = {}) {
    const { w, packedTotal } = this.#load(woNo);
    const sample = isSampleOrder(w);
    const produced = this.#liveProduced(w, now);
    const girisSent = this.#girisSentTotal(w.no);
    const paketlemeSent = this.#sentTotal(w.no, 'paketleme');
    const temizleSent = this.#sentTotal(w.no, 'temizle');
    // Numune is emrinde Mikro'ya gonderilecek/temizlenecek HICBIR SEY yoktur: bekleyen miktarlar hep 0.
    const remaining = sample ? 0 : Math.max(0, girisSent - paketlemeSent - temizleSent);
    // Karantinada (tashih sonucu belirlenmemis) bekleyen kisim: "Gecici depoya aktar"ilabilir toplamdan ayri
    // raporlanir (bkz. quarantine-depot.js); iki kez sayilmaz, pending hesabindan dusulur.
    const pendingQuarantine = this.planning.quarantineDepot.pendingQtyForWorkOrder(w.no);
    const target = !sample && w.status === 'bitti' ? this.#finishedTarget(w) : null;
    return {
      stockCode: w.stockCode,
      sample,
      configured: this.planning.mikroStock.configured(),
      writeEnabled: this.planning.mikroStock.writeEnabled(),
      // MIKRO_WRITE_ENABLED'dan AYRI kapı: bu modüle özel, "fabrika PC'si/paketleme sahada kuruluncaya kadar kapalı" (bkz. dosya başı).
      flowEnabled: this.enabled(),
      // Paketleme sevki (Geçici->Merkez) için ayrı, varsayılan KAPALI kapı (bkz. constructor).
      packingTransferEnabled: this.packingTransferEnabled(),
      // history: 'bitis' + 'gunluk' BIRLESIK (ikisi de Gecici'ye GIRIS; usta/admin icin tek bir "aktarim" akisidir).
      // before: takip başlamadan önce üretilmiş, gönderime girmeyen kısım (yalnız biten iş emrinde).
      bitis: {
        history: this.#girisHistory(w.no), produced, sent: girisSent, pendingQuarantine,
        pending: target == null ? 0 : Math.max(0, target - pendingQuarantine - girisSent),
        before: target == null ? 0 : Math.max(0, produced - target),
      },
      paketleme: { history: this.#history(w.no, 'paketleme'), packedTotal, sent: paketlemeSent, pending: sample ? 0 : Math.max(0, packedTotal - paketlemeSent) },
      // "remaining": Gecici'de bu is emrinden kalan, hic Merkez'e donmemis adet (= paketlenmeyecek fark); yalniz is emri
      // bittiyse ve hala temizlenmemis bir sey varsa elle temizlenebilir (bkz. clearRemaining, dosya basindaki not).
      temizle: { history: this.#history(w.no, 'temizle'), sent: temizleSent, remaining, canClear: w.status === 'bitti' && remaining > 0 },
    };
  }

  /**
   * İş emri bitince: ÜRETİLEN adedin henüz gönderilmemiş kısmı Geçici depo İÇİNDE GİRİŞ virmanıyla "doğar"
   * (Merkez'den TRANSFER DEĞİL — dosya başındaki 2026-11-04 düzeltme notuna bakın: Merkez'de transfer edilecek
   * stok hiç yok, ofis üretimi hep doğrudan Geçici'ye GİRİŞ virmanıyla kaydediyor).
   */
  async sendFinishTransfer(woNo, { by = null, now = Date.now() } = {}) {
    const { w } = this.#load(woNo);
    this.#requireNotSample(w);
    if (w.status !== 'bitti') throw new PlanningError('Yalnız biten iş emri için Geçici depoya aktarılabilir.', 409, 'bad-status');
    const produced = w.result?.produced ?? 0;
    // Karantinada (henuz tashih sonucu belirlenmemis) bekleyen kisim Gecici'ye "dogmaz" - ayri bir TRANSFER'le
    // (Karantina->Gecici, bkz. quarantine-depot.js) kendi yolundan gelir; burada iki kez sayilmasin diye dusulur.
    const pendingQuarantine = this.planning.quarantineDepot.pendingQtyForWorkOrder(w.no);
    // Gunluk sweep bu is emri BITMEDEN zaten bir kismini (ya da tamamini) gondermis olabilir (bkz. sendDailyTransfer) -
    // #girisSentTotal IKISINI BIRLIKTE sayar, bu yuzden burada kalan (genelde ~0) gonderilir, cifte sayim olmaz.
    const target = this.#finishedTarget(w);
    const qty = target - pendingQuarantine - this.#girisSentTotal(w.no);
    if (qty <= 0) {
      throw new PlanningError(
        produced === 0 ? 'Hiç parça üretilmedi: aktarılacak adet yok.'
          : pendingQuarantine > 0 && target - this.#girisSentTotal(w.no) === pendingQuarantine ? `Kalan ${pendingQuarantine} adet hâlâ karantinada (tashih sonucu belirlenmedi): aktarılacak başka adet yok.`
          : 'Bu iş emrinin üretimi zaten Geçici depoya aktarıldı.',
        409, 'nothing-to-send',
      );
    }
    return this.#send({
      woNo: w.no, kind: 'bitis', stockCode: w.stockCode, qty, fromDepot: GECICI_DEPO_NO, toDepot: GECICI_DEPO_NO,
      preview: this.planning.mikroStock.previewProductVirman({ depotNo: GECICI_DEPO_NO, stockCode: w.stockCode, qty, direction: 'giren', note: `İş emri ${w.no} bitti (${produced} adet üretildi)` }),
      eventType: 'gecici-depoya-aktarildi', by, now,
    });
  }

  /**
   * GÜNLÜK OTOMATİK SWEEP (kullanıcı isteği, 2026-12-15): üretimde ya da duraklatılmış bir iş emrinin, iş emri
   * BİTMEDEN, o güne kadar ürettiği (henüz hiçbir yere gönderilmemiş) adedi Geçici depoya GİRİŞ virmanıyla gönderir.
   * Haftalarca süren büyük iş emirlerinde üretimin tamamı bitene kadar beklemeye gerek kalmaz. `sendFinishTransfer`
   * ile AYNI ledger'ı (`#girisSentTotal`) paylaşır - yalnız ayrı bir `kind` ('gunluk') ile kaydedilir, böylece iş
   * emri GERÇEKTEN bitince `sendFinishTransfer` yalnızca kalan (genelde ~0) farkı gönderir, çifte sayım olmaz.
   *
   * "Bugün zaten denendi mi" denetimi KENDİ İÇİNDE yapılır (en son başarılı giriş gönderiminin üretim günüyle
   * şimdikini karşılaştırır - ayrı bir "son taranan gün" tablosu GEREKMEZ): bu yüzden çağıran (`sweepDailyTransfers`,
   * `server.js`'teki periyodik iş) sık çağırsa bile zararsızdır, HER ÜRETİM GÜNÜ için en fazla bir gönderim olur.
   * Gönderilecek yeni bir şey yoksa (gün değişmediyse, ya da yeni üretim yoksa) sessizce `null` döner - HATA
   * FIRLATMAZ (yalnız `#send`'in çağırdığı Mikro isteği gerçekten denendiğinde hata fırlatılır/ledger'a yazılır),
   * çünkü bu her aktif iş emri için periyodik olarak, "göndermeye değer bir şey var mı" diye SIK sorulur.
   *
   * `cutoffMs` verilirse (yalnız `sweepDailyTransfers` verir) üretim penceresinin başlangıcı `w.startedAt` DEĞİL,
   * `Math.max(w.startedAt, cutoffMs)` olur - bkz. dosya başı "SWEEP BAŞLANGIÇ CUTOFF'U". Verilmezse (doğrudan
   * çağrılırsa, ör. testler) eski davranış değişmez.
   *
   * **ÜST SINIR `now` DEĞİL, GÜNÜN 07:00 SINIRIDIR** (`dayBoundaryMs`, 2026-12-21, kullanıcı isteği: "hep 24
   * saatlik ürün yazılmasını istiyoruz") — sweep GEÇ çalışsa bile (sistem 07:00'de çökmüş, 08:00'de tekrar
   * kalkmış) o aradaki 1 saatlik (henüz AÇIK, kapanmamış günün) üretim SAYILMAZ, yalnız TAM KAPANMIŞ günler
   * gönderilir; kalan kısım ertesi günün sweep'inde kendiliğinden gelir.
   */
  async sendDailyTransfer(woNo, { by = 'otomatik', now = Date.now(), cutoffMs = null } = {}) {
    const { w } = this.#load(woNo);
    if (isSampleOrder(w)) return null;
    if (!['uretimde', 'duraklatildi'].includes(w.status) || w.startedAt == null) return null;
    const fromMs = cutoffMs != null ? Math.max(w.startedAt, cutoffMs) : w.startedAt;
    const lastSentAt = this.#lastGirisSentAt(w.no);
    if (productionDate(now) === productionDate(lastSentAt ?? fromMs)) return null; // bu uretim gunu zaten gonderildi (ya da henuz kapanmadi)
    const producedSoFar = this.planning.producedQtyBetween(w, fromMs, dayBoundaryMs(now));
    const pendingQuarantine = this.planning.quarantineDepot.pendingQtyForWorkOrder(w.no);
    const qty = producedSoFar - pendingQuarantine - this.#girisSentTotal(w.no);
    if (qty <= 0) return null;
    return this.#send({
      woNo: w.no, kind: 'gunluk', stockCode: w.stockCode, qty, fromDepot: GECICI_DEPO_NO, toDepot: GECICI_DEPO_NO,
      preview: this.planning.mikroStock.previewProductVirman({ depotNo: GECICI_DEPO_NO, stockCode: w.stockCode, qty, direction: 'giren', note: `İş emri ${w.no} günlük üretim (iş emri henüz bitmedi, ${qty} adet)` }),
      eventType: 'gecici-depoya-aktarildi', eventNote: 'günlük, iş emri henüz bitmedi', by, now,
    });
  }

  /**
   * `server.js`'teki periyodik `setInterval` tarafından çağrılır (bkz. CLAUDE.md §6 "Günlük bitmiş ürün sweep'i").
   * Üretimde/duraklatılmış TÜM iş emirlerini dener; biri başarısız olursa (Mikro red, ağ hatası, kapalı kapı)
   * diğerlerini ETKİLEMEZ - `sendDailyTransfer` hatayı zaten kendi ledger'ına yazıp fırlatır, burada yalnız
   * yutulur (geçmişe zaten yazıldı, "Geçici depoya aktar…" ile elle de yeniden denenebilir - aynı `#girisSentTotal`
   * delta'sını okur).
   *
   * Cutoff'u (bkz. dosya başı "SWEEP BAŞLANGIÇ CUTOFF'U") burada, TEK SEFER hesaplar (`#sweepCutoffMs`) ve her
   * `sendDailyTransfer` çağrısına aynı değeri geçer - ilk çalıştığında backfill yapmaz, sonraki gerçek kesintilerde
   * (cutoff'tan sonraki üretim) normal catch-up çalışmaya devam eder.
   */
  async sweepDailyTransfers({ by = 'otomatik', now = Date.now() } = {}) {
    if (!this.enabled()) return { attempted: 0 };
    const cutoffMs = this.#sweepCutoffMs(now);
    const list = this.planning.db.listActiveWorkOrders().filter((w) => !isSampleOrder(w));
    await Promise.allSettled(list.map((w) => this.sendDailyTransfer(w.no, { by, now, cutoffMs }).catch(() => {})));
    const finished = this.#finishedToSend(now);
    // Sirayla: bir onceki turda Mikro'ya ulasilamadiysa birikenler burada gider; gonderilecek yoksa istek atilmaz.
    for (const w of finished) await this.sendFinishTransfer(w.no, { by, now }).catch(() => {});
    return { attempted: list.length + finished.length };
  }

  /**
   * Biten iş emirleri: gün içinde bitenin son üretimi ve Mikro kapalıyken gönderilemeyenler kendiliğinden gitsin.
   * Yalnız bu özellik ilk çalıştıktan SONRA bitenler (eski birikim admin'in elinde) ve elle bitirilmeyenler.
   */
  #finishedToSend(now) {
    let since = this.planning.db.getSetting(FINISHED_SWEEP_KEY);
    if (since == null) { since = now; this.planning.db.setSetting(FINISHED_SWEEP_KEY, String(now)); }
    const from = Math.max(Number(since), now - FINISHED_LOOKBACK_MS);
    return this.planning.db.listFinishedBetween(from, now + 1).filter((w) => !isSampleOrder(w) && w.result?.source !== 'elle');
  }

  /**
   * Paketlenince: Geçici -> Merkez, paketleme formunda toplanan (henüz gönderilmemiş) DELTA adet.
   *
   * **Geçici'de GERÇEKTEN bulunanla SINIRLANIR** (2026-12-15, kullanıcının "paketleme günlük sweep'e bağlı mı"
   * sorusuyla bulundu): `addPackingRow`/`updatePackingRow` bunu STATÜDEN BAĞIMSIZ her zaman otomatik tetikler
   * (bkz. `planning.js` `#syncPackingDepot`) — iş emri daha `bitti` olmadan da, henüz günlük sweep (`sendDailyTransfer`)
   * o GÜNÜN üretimini Geçici'ye taşımadan da paketleme girilebilir (sweep yalnız bir ÖNCEKİ üretim günü KAPANINCA
   * gönderir, bkz. dosya başı "GÜNLÜK OTOMATİK SWEEP" — bir iş emrinin İLK üretim gününde henüz hiç gönderim
   * olmaz). Eskiden `qty` yalnız paketleme formunun toplamına göre (`packedTotal - paketlemeSent`) hesaplanıyordu;
   * bu, Geçici'ye henüz GİRİŞ yapılmamış bir TUTARI Merkez'e TRANSFER etmeye çalışıp Mikro'nun negatif stok
   * korumasına (TRANSFER için GERÇEKTEN güvenli reddedilir, bkz. §3/§6) takılıyordu — veri bozulmuyordu ama
   * gereksiz, önceden bilinebilir bir başarısız Mikro çağrısı + ledger kaydı oluyordu. Artık `qty`,
   * `statusFor().temizle.remaining` (= Geçici'de bu iş emrinden GERÇEKTEN kalan, `girisSent - paketlemeSent -
   * temizleSent`) ile SINIRLANIR: sweep/bitiş henüz yetişmediyse kısmen (ya da hiç) gönderilir, geri kalan
   * (`packedTotal - paketlemeSent` hâlâ > 0 kaldığı için) bir SONRAKİ çağrıda (yeni paketleme satırı, ya da
   * sweep/bitiş Geçici'yi topladıktan sonra elle "Merkeze sevk et…") KENDİLİĞİNDEN tamamlanır — ayrı bir
   * "bekleyen kısmi delta" takibi GEREKMEZ, `#sentTotal('paketleme')` zaten yalnız GERÇEKTEN gönderileni sayar.
   */
  async sendPackingTransfer(woNo, { by = null, now = Date.now() } = {}) {
    const { w, packedTotal } = this.#load(woNo);
    this.#requireNotSample(w);
    this.#requirePackingTransfer();
    const naiveQty = packedTotal - this.#sentTotal(w.no, 'paketleme');
    if (naiveQty <= 0) {
      throw new PlanningError(packedTotal === 0 ? 'Henüz paketlenmiş adet yok.' : 'Son paketleme bu iş emri için zaten Merkez depoya sevk edildi.', 409, 'nothing-to-send');
    }
    // Akis KAPALIYKEN zaten #send() 'depot-flow-disabled' verecek - Gecici'nin gercek durumuna (statusFor, bir
    // DB sorgusu daha) burada BAKMAYA gerek yok, daha az anlamli bir hatayla onune gecmeyelim.
    const qty = this.enabled() ? Math.min(naiveQty, this.statusFor(woNo, { now }).temizle.remaining) : naiveQty;
    if (qty <= 0) {
      throw new PlanningError(
        'Paketlenen miktar henüz Geçici depoya aktarılmadı (günlük sweep ya da iş emri bitişi bekleniyor): şimdilik gönderilecek bir şey yok, Geçici\'ye girince otomatik ya da elle yeniden denenebilir.',
        409, 'awaiting-giris',
      );
    }
    return this.#send({
      woNo: w.no, kind: 'paketleme', stockCode: w.stockCode, qty, fromDepot: GECICI_DEPO_NO, toDepot: MERKEZ_DEPO_NO,
      preview: this.planning.mikroStock.previewProductTransfer({ fromDepotNo: GECICI_DEPO_NO, toDepotNo: MERKEZ_DEPO_NO, stockCode: w.stockCode, qty, note: `İş emri ${w.no} paketleme sevki (toplam ${packedTotal} adet paketlendi)` }),
      eventType: 'merkez-depoya-sevk-edildi', by, now,
    });
  }

  /**
   * ELLE: bu iş emrinin üretilip Geçici'ye aktarılmış ama hiç paketlenmeyecek (ve paketlenmeyen) kalan farkını
   * Geçici depodan ÇIKAN stok virman fişiyle düşer. Yalnız biten iş emrinde ve admin AÇIKÇA onayladığında — dosya
   * başındaki not: paketleme sonradan da eklenebildiği için bu GERİ ALINAMAZ adımı admin, paketlemenin GERÇEKTEN
   * bittiğinden emin olunca tetikler; sistem "paketleme kapandı" diye bir durum TUTMAZ, kendiliğinden ateşlenmez.
   */
  async clearRemaining(woNo, { by = null, now = Date.now() } = {}) {
    // "Paketlenmeyen fark" yalnız paketleme sevki açıkken anlamlıdır: kapalıyken paketlenen adetler de Geçici'de DURUR
    // ve "kalan" hepsini kapsar - temizlemek paketlenmiş ürünü de düşerdi.
    const { w } = this.#load(woNo);
    this.#requireNotSample(w);
    this.#requirePackingTransfer();
    if (w.status !== 'bitti') throw new PlanningError('Yalnız biten iş emrinde Geçici depoda kalan fark temizlenebilir.', 409, 'bad-status');
    // `statusFor`'un zaten hesapladigi (Math.max(0,...) ile guardli) ayni degeri yeniden kullan - burada ayrica,
    // guardsiz bir formulle tekrar hesaplanirsa iki kopya zamanla birbirinden sapabilir (2026-11-10, kod
    // incelemesinde bulundu: bu satir `Math.max` ICERMIYORDU, statusFor'un temizle.remaining'i ICERIYORDU).
    const { remaining } = this.statusFor(woNo, { now }).temizle;
    if (remaining <= 0) throw new PlanningError('Temizlenecek fark yok (paketlenen adet Geçici\'ye aktarılanı karşılıyor).', 409, 'nothing-to-clear');
    return this.#send({
      woNo: w.no, kind: 'temizle', stockCode: w.stockCode, qty: remaining, fromDepot: GECICI_DEPO_NO, toDepot: GECICI_DEPO_NO,
      preview: this.planning.mikroStock.previewProductVirman({ depotNo: GECICI_DEPO_NO, stockCode: w.stockCode, qty: remaining, direction: 'cikan', note: `İş emri ${w.no}: paketlenmeyen fark temizlendi (${remaining} adet)` }),
      eventType: 'gecici-depo-farki-temizlendi', by, now,
    });
  }

  #requireNotSample(w) {
    if (isSampleOrder(w)) throw new PlanningError(SAMPLE_ORDER_MESSAGE, 409, 'sample-order');
  }

  #requirePackingTransfer() {
    if (!this.packingTransferEnabled()) {
      throw new PlanningError(
        'Paketleme sevki (Geçici→Merkez) şu an kapalı: paketlenen ürünler Geçici depoda kalır. Açmak için sunucuyu PRODUCT_DEPOT_PACKING_TRANSFER_ENABLED=1 ile başlatın.',
        409, 'packing-transfer-disabled',
      );
    }
  }

  async #send({ woNo, kind, stockCode, qty, fromDepot, toDepot, preview, eventType, eventNote = null, by, now }) {
    this.#requireNotSample(this.planning.db.getWorkOrder(woNo)); // son kapi: yeni bir gonderim yolu eklense de numune gecemez
    if (!this.enabled()) {
      throw new PlanningError(
        'Bitmiş ürün depo akışı (Geçici↔Merkez) şu an kapalı: fabrika PC\'si/paketleme sahada kurulana kadar devre dışı bırakıldı.',
        409, 'depot-flow-disabled',
      );
    }
    if (!preview.writeEnabled) {
      throw new PlanningError(
        'Mikro yazma şu an kapalı (inceleme/onay aşaması ya da ağ dışı): yönetici ile birlikte doğrulanıp MIKRO_WRITE_ENABLED açılmadan hiçbir şey Mikro\'ya gönderilmez.',
        409, 'mikro-write-disabled',
      );
    }
    // Ayni is emri icin eszamanli gonderimi engelle (bkz. #busy alanindaki not): `qty` zaten SENKRON hesaplanmisti,
    // asagidaki await'ten once; iki esanli cagri ayni (eski) sentTotal'i gorup ayni delta'yi iki kez gonderebilirdi.
    if (this.#busy.has(woNo)) throw new PlanningError('Bu iş emri için Mikro gönderimi zaten sürüyor, bitmesini bekleyin.', 409, 'busy');
    this.#busy.add(woNo);
    try {
      const result = await this.planning.mikroStock.send(preview);
      const evrak = result?.Data?.list?.[0] ?? {};
      this.#insert({ woNo, kind, stockCode, qty, fromDepot, toDepot, status: 'basarili', evrakSeri: evrak.evrakno_seri ?? null, evrakSira: evrak.evrakno_sira ?? null, by, now });
      // evrakno_sira her zaman anlamlidir; evrakno_seri GIRIS'te BILEREK bos gelir (bkz. mikro-stock.js) - bu yuzden
      // seri'nin DOLU olmasina degil, sira'nin VAR olmasina gore gosterilir (eskiden `evrak.evrakno_seri ?` ile
      // GIRIS'in evrak numarasi geçmişten hiç görünmüyordu).
      const evrakRef = evrak.evrakno_sira != null && evrak.evrakno_sira !== ''
        ? ` · Mikro ${evrak.evrakno_seri ? `${evrak.evrakno_seri}-` : ''}${evrak.evrakno_sira}` : '';
      // `eventNote`: gunluk otomatik sweep'i bitis'ten ayirt etmek icin (kind zaten ledger'da var, ama is emri
      // GECMISINDEKI (admin'in gordugu) olay metni eskiden ikisinde de AYNIYDI - bkz. sendDailyTransfer).
      this.planning.db.addWorkOrderEvent(woNo, eventType, `${qty} adet${eventNote ? ` (${eventNote})` : ''}${evrakRef}`, { by, now });
      return this.statusFor(woNo, { now });
    } catch (err) {
      this.#insert({ woNo, kind, stockCode, qty, fromDepot, toDepot, status: 'basarisiz', error: err.message, by, now });
      throw err;
    } finally {
      this.#busy.delete(woNo);
    }
  }
}
