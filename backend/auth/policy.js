/**
 * Hangi uc kime acik? SAF islev (HTTP'siz), test edilir. Kural: VARSAYILAN REDDET.
 *
 *   public   giris gerektirmez (statik dosyalar, oturum/giris uclari, saglik)
 *   local    yalniz sunucu bilgisayarindan (ajan -> ingest, ajanin tezgah listesi)
 *   viewer   giris yapmis herhangi biri: yalniz izleme (telemetri + VIEWER_READ'teki okumalar) - admin-disi
 *            rol sistemi ONCESINDEN kalan, HERKESE acik (giris yapmis olmak yeterli) salt-okunur bir taban.
 *   {screen, level}  bir EKRANA (shared/screens.js) bagli rota: kullanicinin o ekranda 'read' ya da 'write'
 *            yetkisi olmali (grants); 'write' route'u hic kayitli olmayan ekran (isemirleri, olcuraporlari)
 *            YAPISAL OLARAK asla yazilabilir olamaz.
 *   admin    yalniz yonetici (is_admin=1)
 *
 * Listede acikca yazmayan her /api yolu admin'dir: yarin eklenen bir uc, siz haberdar olmadan baska role
 * acilmaz.
 */

/** GET /api/machines/<id> ve yalniz bu alt yollar izleme verisidir. Programlar/klasorler DEGIL. */
const VIEWER_MACHINE = /^\/api\/machines\/[^/]+(?:\/(?:history|spans|summary|downtimes|export\.csv))?$/;

/**
 * Giris yapmis HERKESE (yetkisiz/rolsuz dahil) acik salt-okunur telemetri izleme uclari. Bir rolun/admin'in
 * ekran yetkisine BAGLI DEGILDIR - ayrica "telemetri" ekran yetkisi (SCREENS[].app==='telemetri') arayuzde
 * Telemetri uygulamasinin GORUNUP GORUNMEDIGINI belirler (apps.js), sunucu tarafinda bu temel okumalari
 * kapatmaz (eski "viewer" rolunun davranisiyla birebir ayni, geriye donuk uyumluluk).
 */
const VIEWER_READ = Object.freeze([
  [['GET'], /^\/api\/(stream|machines)$/],
  [['GET'], /^\/api\/production(?:\/export\.csv|\/runs(?:\.csv)?)?$/],
  [['GET'], /^\/api\/planning\/summary$/],
]);

/**
 * Ekrana bagli uclar: her satir [methods[], regex, screenId, level]. `level:'write'` olan bir rotanin ekrani
 * shared/screens.js'te writable:false ise bu BIR HATADIR (validateScreenRoutes testle sinanir) - ama isemirleri
 * ve olcuraporlari icin hic yazma rotasi asagida KAYITLI DEGIL, yani bu hata siniifi zaten olusmaz.
 *
 * `screenId` TEK bir ekran id'si YA DA birden fazla ekranın PAYLAŞTIĞI bir kaynak için bir DİZİ olabilir
 * (ör. `product-files/:id`: ürün kartı, teknik resim takip VE paketleme ekranlarının hepsi aynı dosyayı
 * açabilir) — bu durumda `createGate` (http.js) HERHANGİ BİRİNDE yeterli yetki varsa izin verir (OR semantiği).
 * Tek bir ekrana sabitlemek (2026-11-30'da "Operatör" rolüyle — yalnız `teknikresim` yazabilir, `paketleme`
 * KAPALI — fark edilen gerçek bir hata) o ekranın dışındaki her meşru tüketiciyi 403'e düşürür.
 */
export const SCREEN_ROUTES = Object.freeze([
  // tezgah basi (fabrika PC'si): is emri baslat/bitir/duraklat/devam ettir, olcu kontrolu, is emri alani duzenleme, kasa/kart
  // NOT: reassign-machine (Tezgahi duzelt) burada DEGIL - finish-manual gibi kayitsiz birakilip admin'e duser (bkz. asagidaki "is emirleri" grubu).
  [['POST'], /^\/api\/planning\/work-orders\/\d{10}\/(?:start|finish|pause|resume|second-pass)$/, 'tezgahbasi', 'write'],
  [['GET'], /^\/api\/planning\/second-pass\/\d{1,12}$/, 'tezgahbasi', 'read'],
  [['POST'], /^\/api\/planning\/second-pass\/\d{1,12}\/(?:finish|cancel)$/, 'tezgahbasi', 'write'],
  [['POST'], /^\/api\/planning\/work-orders\/\d{10}\/fields$/, 'tezgahbasi', 'write'],
  [['PUT'], /^\/api\/planning\/work-orders\/\d{10}\/measure-plan$/, 'tezgahbasi', 'write'],
  [['POST'], /^\/api\/planning\/work-orders\/\d{10}\/measurements$/, 'tezgahbasi', 'write'],
  [['POST'], /^\/api\/planning\/work-orders\/\d{10}\/crates$/, 'tezgahbasi', 'write'],
  [['POST'], /^\/api\/planning\/work-orders\/\d{10}\/cards$/, 'tezgahbasi', 'write'],
  [['POST'], /^\/api\/planning\/shop\/downtime-reasons$/, 'tezgahbasi', 'write'],
  [['DELETE'], /^\/api\/planning\/shop\/downtime-reasons\/\d{1,12}$/, 'tezgahbasi', 'write'],
  [['GET'], /^\/api\/planning\/downtime-codes$/, 'tezgahbasi', 'read'],
  [['GET'], /^\/api\/planning\/shop\/(?:overview|stops|setup)$/, 'tezgahbasi', 'read'],
  // numune formundan uretim: tezgah basinin kendi yetkisi (numune ekrani yetkisi gerekmez)
  [['GET'], /^\/api\/planning\/shop\/samples$/, 'tezgahbasi', 'read'],
  [['POST'], /^\/api\/planning\/shop\/samples\/\d{1,12}\/start$/, 'tezgahbasi', 'write'],
  [['GET'], /^\/api\/planning\/crates(?:\/\d{1,12})?$/, 'tezgahbasi', 'read'],
  [['POST'], /^\/api\/planning\/crates\/\d{1,12}\/(?:close|void|issue)$/, 'tezgahbasi', 'write'],
  [['GET'], /^\/api\/planning\/crates\/\d{1,12}\/sheet$/, 'tezgahbasi', 'read'],
  [['GET'], /^\/api\/planning\/work-orders\/\d{10}\/measurements$/, 'tezgahbasi', 'read'],

  // paketleme formu (EYS.FR.007)
  [['GET'], /^\/api\/planning\/packing\/(?:sheet|suggest|product-search|cards)$/, 'paketleme', 'read'],
  // "Aralik" gorunumu (gun gun + interval, 2026-12-17): secili tarih araligindaki tum satirlar + gun x vardiya toplamlari
  [['GET'], /^\/api\/planning\/packing\/range(?:\.csv)?$/, 'paketleme', 'read'],
  [['PUT'], /^\/api\/planning\/packing\/sheet\/air$/, 'paketleme', 'write'],
  [['POST'], /^\/api\/planning\/packing\/rows$/, 'paketleme', 'write'],
  [['PUT'], /^\/api\/planning\/packing\/rows\/\d{1,12}$/, 'paketleme', 'write'],
  [['DELETE'], /^\/api\/planning\/packing\/rows\/\d{1,12}$/, 'paketleme', 'write'],
  // paketleme listesi (EYS.LS.005): "Liste" gorunumu, ayri bir ekran id'si degil - ayni paketleme yetkisini paylasir; Excel iceri aktarma kayitsiz -> admin
  [['GET'], /^\/api\/planning\/packing\/specs$/, 'paketleme', 'read'],
  [['PUT'], /^\/api\/planning\/packing\/specs\/[^/]+$/, 'paketleme', 'write'],
  [['POST'], /^\/api\/planning\/crates\/\d{1,12}\/pack$/, 'paketleme', 'write'],
  // urun kartindaki dosyayi indir/ac (doc-folder.js product_files): UC AYRI tuketici ekrani paylasir - ürün
  // kartinin kendi "Dosyalar" bolumu ('urunler'), Teknik Resim Takip'in satira basinca actigi PDF ('teknikresim')
  // ve Paketleme formunun etiket gosterimi ('paketleme'); herhangi birinde okuma yetkisi yeterli (bkz. yukaridaki not).
  [['GET'], /^\/api\/planning\/product-files\/\d{1,12}$/, ['urunler', 'teknikresim', 'paketleme'], 'read'],

  // is emirleri: HER ZAMAN salt okunur (hic 'write' rotasi yok - yapisal istisna)
  [['GET'], /^\/api\/planning\/work-orders$/, 'isemirleri', 'read'],
  [['GET'], /^\/api\/planning\/work-orders\/\d{10}$/, 'isemirleri', 'read'],
  [['GET'], /^\/api\/planning\/work-orders\/\d{10}\/(?:drawings\.pdf|print\.pdf)$/, 'isemirleri', 'read'],

  // SIPARIS FISI (atolye malzeme/takim talebi): olusturma/duzenleme/durum degisimi role'e; silme kayitsiz -> admin
  [['GET'], /^\/api\/planning\/supply-requests$/, 'siparisfisi', 'read'],
  [['POST'], /^\/api\/planning\/supply-requests$/, 'siparisfisi', 'write'],
  [['GET'], /^\/api\/planning\/supply-requests\/\d{1,12}$/, 'siparisfisi', 'read'],
  [['PUT'], /^\/api\/planning\/supply-requests\/\d{1,12}$/, 'siparisfisi', 'write'],
  [['POST'], /^\/api\/planning\/supply-requests\/\d{1,12}\/(?:order|receive|back)$/, 'siparisfisi', 'write'],

  // GKK rapor numaralari (EYS.FR.011): okuma herkese (asagida), usta yeni numara ALABILIR, DUZELT/SIL de (2026-12-03,
  // kullanici istegi: "kalite" rolune gkk yazabilir verilince duzenle/sil de gorunmeli) artik 'gkk' yazabilen HER role
  // acik, yalniz admin degil. Numara tabani (sequence) BILEREK admin'de kaldi (kayitsiz -> admin, idari islem).
  [['GET'], /^\/api\/planning\/gkk$/, 'gkk', 'read'],
  [['POST'], /^\/api\/planning\/gkk$/, 'gkk', 'write'],
  [['PUT'], /^\/api\/planning\/gkk\/\d{1,12}$/, 'gkk', 'write'],
  [['DELETE'], /^\/api\/planning\/gkk\/\d{1,12}$/, 'gkk', 'write'],
  // kalite raporu PDF'leri (rapor numarasina gore, klasorden YA DA elle "Duzenle" penceresinden): okuma herkese;
  // ekleme (POST, klasorden eslemek gibi) 'gkk' yazabilen her role acik (2026-12-03); klasor ayari/esleme de ayni
  // role acik (2026-11-25 kullanici istegi) - digerlerinde ("silme/Excel iceri aktarma kayitsiz -> admin", bkz.
  // doc-folder.js) bilerek izlenen desenin istisnasi. Dosyayi KALDIRMA (DELETE) da ayni role acildi (2026-12-09,
  // kullanici istegi: "gkk rapor no ekraninda yazabilir yetkisi olanda kaldir tusu da gorunsun" - eskiden
  // kayitsiz -> admin'di, DUZELT/SIL kaydindaki ayni 2026-12-03 kararinin dogal uzantisi).
  [['GET'], /^\/api\/planning\/gkk\/\d{1,12}\/files$/, 'gkk', 'read'],
  [['POST'], /^\/api\/planning\/gkk\/\d{1,12}\/files$/, 'gkk', 'write'],
  [['GET'], /^\/api\/planning\/gkk-files\/\d{1,12}$/, 'gkk', 'read'],
  [['DELETE'], /^\/api\/planning\/gkk-files\/\d{1,12}$/, 'gkk', 'write'],
  // kalite kontrol onayi (EYS.FR.006, dijital): okuma herkese, kaydetme GKK'yi duzenleyebilen AYNI role acik
  [['GET'], /^\/api\/planning\/gkk\/\d{1,12}\/approval$/, 'gkk', 'read'],
  [['GET'], /^\/api\/planning\/gkk\/\d{1,12}\/approval\/suggest$/, 'gkk', 'read'],
  [['PUT'], /^\/api\/planning\/gkk\/\d{1,12}\/approval$/, 'gkk', 'write'],
  [['GET'], /^\/api\/planning\/gkk-folder$/, 'gkk', 'write'],
  [['PUT'], /^\/api\/planning\/gkk-folder\/dir$/, 'gkk', 'write'],
  [['POST'], /^\/api\/planning\/gkk-folder\/match$/, 'gkk', 'write'],
  // "Kaynak dosyadan yenile" / "Excel ice al" GKK sekmesinden de (kalite rolu icin, 2026-11-25): bu uclar
  // PAYLASILAN (urun kartlari/siparisler/ilk onay/is emirleri/program eslemeyi de etkileyebilir) - admin
  // disinda SADECE 'gkk' yazma yetkisi olanlar kullanabilir (dashboard/planning-view.js `gkkYazar`, yalniz
  // GKK sekmesindeyken dugmeleri gosterir); admin'in ayni tek tiklamasi da zaten birden fazla alani birden
  // guncelliyor, bu yuzden risk kabul edildi.
  [['GET'], /^\/api\/planning\/sources$/, 'gkk', 'write'],
  [['PUT'], /^\/api\/planning\/sources\/dir$/, 'gkk', 'write'],
  [['POST'], /^\/api\/planning\/sources\/refresh$/, 'gkk', 'write'],
  [['POST'], /^\/api\/planning\/import$/, 'gkk', 'write'],

  // ilk onay raporu (EYS.FR.013): okuma herkese; yazabilen rol numara alir, elle kayit girer ve duzeltir (sil/taban yonetici)
  [['GET'], /^\/api\/planning\/first-approvals$/, 'ilkonay', 'read'],
  [['POST'], /^\/api\/planning\/first-approvals$/, 'ilkonay', 'write'],
  [['PUT'], /^\/api\/planning\/first-approvals\/\d+$/, 'ilkonay', 'write'],

  // numune takip (EYS.FR.012): olusturma/duzenleme/karar herkese (usta doldurur, ofis karari isaretler); sira tabani/silme kayitsiz -> admin
  // yeni urun kodu olusturma (2026-11-13): grup listesi + onizleme okuma; Mikro yeniden deneme uclari create/update ile AYNI yazma yetkisi
  [['GET'], /^\/api\/planning\/samples$/, 'numune', 'read'],
  [['GET'], /^\/api\/planning\/samples\/stats$/, 'numune', 'read'],
  [['GET'], /^\/api\/planning\/samples\/customer-groups$/, 'numune', 'read'],
  [['GET'], /^\/api\/planning\/samples\/next-stock-code$/, 'numune', 'read'],
  [['POST'], /^\/api\/planning\/samples$/, 'numune', 'write'],
  [['GET'], /^\/api\/planning\/samples\/\d{1,12}$/, 'numune', 'read'],
  [['PUT'], /^\/api\/planning\/samples\/\d{1,12}$/, 'numune', 'write'],
  [['POST'], /^\/api\/planning\/samples\/\d{1,12}\/(?:decide|reopen|retry-mikro-product|retry-mikro-weight)$/, 'numune', 'write'],
  [['GET'], /^\/api\/planning\/samples\/materials$/, 'numune', 'read'],
  [['GET'], /^\/api\/planning\/samples\/\d{1,12}\/drawings$/, 'numune', 'read'],
  [['POST'], /^\/api\/planning\/samples\/\d{1,12}\/drawings$/, 'numune', 'write'],
  [['GET'], /^\/api\/planning\/samples\/\d{1,12}\/drawings\/\d{1,12}$/, 'numune', 'read'],
  [['DELETE'], /^\/api\/planning\/samples\/\d{1,12}\/drawings\/\d{1,12}$/, 'numune', 'write'],

  // hurda girisi (karantina giris-cikis EYS.FR.043 + tashih EYS.FR.049): uretimde fark edilen hurda/uygunsuz parca; silme kayitsiz -> admin
  [['GET'], /^\/api\/planning\/quarantine$/, 'hurda', 'read'],
  [['POST'], /^\/api\/planning\/quarantine$/, 'hurda', 'write'],
  [['GET'], /^\/api\/planning\/quarantine\/\d{1,12}$/, 'hurda', 'read'],
  [['PUT'], /^\/api\/planning\/quarantine\/\d{1,12}$/, 'hurda', 'write'],
  [['POST'], /^\/api\/planning\/quarantine\/\d{1,12}\/(?:exit|reopen|corrections)$/, 'hurda', 'write'],
  // karantina deposu (Mikro dep_no=5): "Hurda deposu" sekmesi + basarisiz GIRIS'i elle yeniden deneme
  [['GET'], /^\/api\/planning\/quarantine\/hurda-deposu$/, 'hurda', 'read'],
  [['POST'], /^\/api\/planning\/quarantine\/\d{1,12}\/depot\/retry-giris$/, 'hurda', 'write'],
  [['POST'], /^\/api\/planning\/quarantine\/\d{1,12}\/depot\/retry-hurda$/, 'hurda', 'write'],

  // olcum cihazlari takip (EYS.LS.006): okuma/ekleme/duzenleme role'e; silme ve Excel'den toplu iceri aktarma kayitsiz -> admin
  [['GET'], /^\/api\/planning\/devices$/, 'olcucihazlari', 'read'],
  [['POST'], /^\/api\/planning\/devices$/, 'olcucihazlari', 'write'],
  // filtre acilir kutulari (cihaz tanimi/bolum) ve "yedegi var mi" (2026-12-03): okuma, liste ile ayni yetki.
  [['GET'], /^\/api\/planning\/devices\/names$/, 'olcucihazlari', 'read'],
  [['GET'], /^\/api\/planning\/devices\/departments$/, 'olcucihazlari', 'read'],
  [['GET'], /^\/api\/planning\/devices\/\d{1,12}\/similar$/, 'olcucihazlari', 'read'],
  [['GET'], /^\/api\/planning\/devices\/\d{1,12}$/, 'olcucihazlari', 'read'],
  [['PUT'], /^\/api\/planning\/devices\/\d{1,12}$/, 'olcucihazlari', 'write'],
  // cihaza baglanan PDF (kalibrasyon sertifikasi vb., 2026-11-25): numune takibin addDrawing/deleteDrawing'iyle
  // AYNI desen - ekle/kaldir da (admin'e kilitlenmeden) 'olcucihazlari' yazma yetkisiyle.
  [['GET'], /^\/api\/planning\/devices\/\d{1,12}\/files$/, 'olcucihazlari', 'read'],
  [['POST'], /^\/api\/planning\/devices\/\d{1,12}\/files$/, 'olcucihazlari', 'write'],
  [['GET'], /^\/api\/planning\/device-files\/\d{1,12}$/, 'olcucihazlari', 'read'],
  [['DELETE'], /^\/api\/planning\/devices\/\d{1,12}\/files\/\d{1,12}$/, 'olcucihazlari', 'write'],

  // takim-uc-pens esleme: okuma ve esleme yazma role'e (yeni takim/pens kaydi buradan acilmaz).
  [['GET'], /^\/api\/planning\/tool-setups$/, 'takimesleme', 'read'],
  [['GET'], /^\/api\/planning\/tool-setups\/items$/, 'takimesleme', 'read'],
  [['GET'], /^\/api\/planning\/tool-setups\/program$/, 'takimesleme', 'read'],
  [['PUT'], /^\/api\/planning\/tool-setups\/program\/tool$/, 'takimesleme', 'write'],
  [['POST'], /^\/api\/planning\/tool-setups\/program\/copy$/, 'takimesleme', 'write'],
  [['POST', 'DELETE'], /^\/api\/planning\/tool-setups\/program\/pens$/, 'takimesleme', 'write'],

  // banka fisleri (ekstre -> muhasebe fisi). 'write' = bu uygulamadaki kayitlar ve onay; Mikro'ya gonderme
  // (.../slips/:id/send) kayitsiz -> yalniz admin.
  [['GET'], /^\/api\/planning\/bank\/statements$/, 'bankafisleri', 'read'],
  [['POST'], /^\/api\/planning\/bank\/statements$/, 'bankafisleri', 'write'],
  [['GET'], /^\/api\/planning\/bank\/statements\/\d{1,12}$/, 'bankafisleri', 'read'],
  [['DELETE'], /^\/api\/planning\/bank\/statements\/\d{1,12}$/, 'bankafisleri', 'write'],
  [['POST'], /^\/api\/planning\/bank\/statements\/\d{1,12}\/check$/, 'bankafisleri', 'write'],
  [['PUT'], /^\/api\/planning\/bank\/slips\/\d{1,12}$/, 'bankafisleri', 'write'],
  [['POST'], /^\/api\/planning\/bank\/slips\/\d{1,12}\/(approve|unapprove)$/, 'bankafisleri', 'write'],
  [['POST'], /^\/api\/planning\/bank\/statements\/\d{1,12}\/approve-all$/, 'bankafisleri', 'write'],
  [['GET'], /^\/api\/planning\/bank\/accounts$/, 'bankafisleri', 'read'],
  [['GET'], /^\/api\/planning\/bank\/slips\/\d{1,12}\/draft$/, 'bankafisleri', 'read'],

  // uc-takim baglantisi "Takim ve Pens Takip" penceresinden de yonetilir
  [['POST'], /^\/api\/planning\/tool-items\/\d{1,12}\/holders$/, 'takimtakip', 'write'],
  [['DELETE'], /^\/api\/planning\/tool-items\/\d{1,12}\/holders\/\d{1,12}$/, 'takimtakip', 'write'],

  // takim ve pens takip (EYS.LS.026 + Takim Uclari/Tutuculari): okuma/ekleme/duzenleme role'e; silme ve Excel iceri aktarma kayitsiz -> admin
  [['GET'], /^\/api\/planning\/tool-items$/, 'takimtakip', 'read'],
  [['POST'], /^\/api\/planning\/tool-items$/, 'takimtakip', 'write'],
  [['GET'], /^\/api\/planning\/tool-items\/categories$/, 'takimtakip', 'read'],
  [['GET'], /^\/api\/planning\/tool-items\/\d{1,12}$/, 'takimtakip', 'read'],
  [['PUT'], /^\/api\/planning\/tool-items\/\d{1,12}$/, 'takimtakip', 'write'],

  // bakim (EYS.FR.016 + Bakim Sicil Kartlari): genel gorunum (tip->makine->kalem) herkese, tik/rutin-arizi log role'e
  // yazilir; tip/kalem/makine CRUD, log silme ve Excel iceri aktarma kayitsiz -> admin (periyodu SADECE admin ayarlar).
  [['GET'], /^\/api\/planning\/maintenance$/, 'bakim', 'read'],
  [['GET'], /^\/api\/planning\/maintenance\/assets\/\d{1,12}\/logs$/, 'bakim', 'read'],
  [['POST'], /^\/api\/planning\/maintenance\/assets\/\d{1,12}\/logs$/, 'bakim', 'write'],
  // EYS.FR.016 haftalik/aylik tik kutulari ("Gecmis" penceresindeki izgara, 2026-12-03): liste ile ayni okuma yetkisi.
  [['GET'], /^\/api\/planning\/maintenance\/assets\/\d{1,12}\/items\/\d{1,12}\/grid$/, 'bakim', 'read'],

  // olcu raporlari: HER ZAMAN salt okunur (girisler tezgah basindan / `tezgahbasi` ekranindan yapilir)
  [['GET'], /^\/api\/planning\/measure-reports$/, 'olcuraporlari', 'read'],
  [['GET'], /^\/api\/planning\/work-orders\/\d{10}\/measure-report$/, 'olcuraporlari', 'read'],

  // program eslemesi: hangi torna programi hangi urunu uretiyor (ustalar bilir); urun karti DEGIL, dar arama
  [['GET'], /^\/api\/planning\/programs$/, 'programlar', 'read'],
  [['GET'], /^\/api\/planning\/programs\/product-search$/, 'programlar', 'read'],
  [['PUT'], /^\/api\/planning\/programs\/map$/, 'programlar', 'write'],
  [['DELETE'], /^\/api\/planning\/programs\/map$/, 'programlar', 'write'],
  [['POST'], /^\/api\/planning\/programs\/confirm-exact$/, 'programlar', 'write'],

  // urun kartlari / siparisler / hammadde / verimlilik / cizelgeleme: admin-disi roller icin okuma/yazma secilebilir ekranlar
  [['GET'], /^\/api\/planning\/products$/, 'urunler', 'read'],
  [['POST'], /^\/api\/planning\/products$/, 'urunler', 'write'],
  [['GET'], /^\/api\/planning\/products\/[^/]+$/, 'urunler', 'read'],
  [['PUT'], /^\/api\/planning\/products\/[^/]+$/, 'urunler', 'write'],
  [['PUT'], /^\/api\/planning\/products\/[^/]+\/measure-plan$/, 'urunler', 'write'],

  // teknik resim takip (EYS.LS.007): her urunun resim durumu/rev no; Excel'den ilk aktarim kayitsiz -> admin
  [['GET'], /^\/api\/planning\/drawing-tracking$/, 'teknikresim', 'read'],
  [['GET'], /^\/api\/planning\/drawing-tracking\/customers$/, 'teknikresim', 'read'],
  [['PUT'], /^\/api\/planning\/drawing-tracking\/[^/]+$/, 'teknikresim', 'write'],
  // dar uc: bir urunun CIZIM dosyalari (satira basinca PDF acma + "Duzenle" dosya listesi) - 'urunler' okuma GEREKMEZ.
  [['GET'], /^\/api\/planning\/drawing-tracking\/[^/]+\/files$/, 'teknikresim', 'read'],
  // "Duzenle" penceresinden ELLE teknik resim (PDF) yukleme (2026-11-25, kullanici istegi): klasorden
  // eslemeyle AYNI yan etkiler (rev no + is emirlerine baglanma), bkz. Planning#addProductDrawing.
  [['POST'], /^\/api\/planning\/products\/[^/]+\/drawings$/, 'teknikresim', 'write'],

  [['GET'], /^\/api\/planning\/orders$/, 'siparisler', 'read'],
  [['GET'], /^\/api\/planning\/orders\/lines$/, 'siparisler', 'read'],

  // mail'den siparis girisi (PDF/e-posta tablosu -> taslak, goster-onayla; Mikro'ya YAZMAZ)
  [['GET'], /^\/api\/planning\/incoming-orders$/, 'yenisiparis', 'read'],
  [['GET'], /^\/api\/planning\/incoming-orders\/product-search$/, 'yenisiparis', 'read'],
  [['GET'], /^\/api\/planning\/incoming-orders\/\d{1,12}$/, 'yenisiparis', 'read'],
  [['POST'], /^\/api\/planning\/incoming-orders\/(?:pdf|email-table)$/, 'yenisiparis', 'write'],
  [['PUT'], /^\/api\/planning\/incoming-orders\/lines\/\d{1,12}$/, 'yenisiparis', 'write'],
  [['POST'], /^\/api\/planning\/incoming-orders\/lines\/\d{1,12}\/(?:approve|reject)$/, 'yenisiparis', 'write'],
  [['POST'], /^\/api\/planning\/incoming-orders\/\d{1,12}\/approve-matched$/, 'yenisiparis', 'write'],
  [['DELETE'], /^\/api\/planning\/incoming-orders\/\d{1,12}$/, 'yenisiparis', 'write'], // gonderilmis taslak sunucuda reddedilir

  [['GET'], /^\/api\/planning\/material(?:\/.*)?$/, 'hammadde', 'read'],
  [['POST'], /^\/api\/planning\/material\/mikro\/(?:transfer|virman)-preview$/, 'hammadde', 'read'],
  [['POST'], /^\/api\/planning\/material\/fis(?:\/undo)?$/, 'hammadde', 'write'],
  // sarfiyat/fis ekranindan gizle/geri getir (is emri KAYDI SILINMEZ, yalniz bu rapordan cikar): fis yazma yetkisiyle AYNI
  [['POST'], /^\/api\/planning\/material\/consumption\/(?:hide|unhide)$/, 'hammadde', 'write'],
  [['POST'], /^\/api\/planning\/material\/mikro\/(?:transfer|virman)-send$/, 'hammadde', 'write'],
  // "Sayim sonrasi yakalama" panelinin kendi (takip edilen) virman gonderimi: ayri uc, GENEL virman-send'den FARKLI
  [['POST'], /^\/api\/planning\/material\/catch-up\/virman-send$/, 'hammadde', 'write'],
  [['POST'], /^\/api\/planning\/material\/catch-up\/merge-cutoff$/, 'hammadde', 'write'],
  [['POST'], /^\/api\/planning\/material\/catch-up\/reconcile$/, 'hammadde', 'write'],
  // hammadde karantinasi (yanlis teslimat): olustur/yeniden dene/iade yazma; silme kayitsiz -> admin (diger karantina/takip ozellikleriyle AYNI "idari islemler admin'e" deseni)
  [['POST'], /^\/api\/planning\/material\/quarantine$/, 'hammadde', 'write'],
  [['POST'], /^\/api\/planning\/material\/quarantine\/\d{1,12}\/(?:retry-transfer|return)$/, 'hammadde', 'write'],
  // hammadde sayimi (fiziksel sayim -> taslak -> onay -> Mikro stok virman fisi): yukleme/duzenle/onay/red/gonderme yazma; okuma (liste/ayrinti/onizleme) yukaridaki genel GET kuralindan geliyor
  [['POST'], /^\/api\/planning\/material\/stock-count$/, 'hammadde', 'write'],
  [['PUT'], /^\/api\/planning\/material\/stock-count\/lines\/\d{1,12}$/, 'hammadde', 'write'],
  [['POST'], /^\/api\/planning\/material\/stock-count\/\d{1,12}\/(?:approve-matched|send-all)$/, 'hammadde', 'write'],
  [['POST'], /^\/api\/planning\/material\/stock-count\/lines\/\d{1,12}\/(?:approve|reject|send)$/, 'hammadde', 'write'],
  [['DELETE'], /^\/api\/planning\/material\/stock-count\/\d{1,12}$/, 'hammadde', 'write'],
  [['GET'], /^\/api\/planning\/efficiency(?:\.csv)?$/, 'verimlilik', 'read'],
  [['GET'], /^\/api\/planning\/downtime-report(?:\.csv)?$/, 'verimlilik', 'read'],
  // cevrim karsilastirma (planlanan <-> olculen cevrim, 2026-12-11): yeni, ayri rapor ekrani - yalniz okuma (verimlilik ile AYNI desen)
  [['GET'], /^\/api\/planning\/cycle-compare(?:\.csv)?$/, 'cevrimkarsilastirma', 'read'],
  // hurda analizi (uretim/karantina + paketleme hurdasi birlesik, 2026-12-09): yeni, ayri rapor ekrani - yalniz okuma
  [['GET'], /^\/api\/planning\/scrap-report(?:\.csv)?$/, 'hurdaanalizi', 'read'],
  // hurda analizi "Miktarlar" sekmesi (2026-12-16): AYNI ekran, ikinci bir gorunum - ayni yetki
  [['GET'], /^\/api\/planning\/scrap-quantities(?:\.csv)?$/, 'hurdaanalizi', 'read'],
  [['POST'], /^\/api\/planning\/schedule\/apply$/, 'cizelgeleme', 'write'],

  // fiyat calismasi: urun karti acilmadan onceki on calisma - olusturma/silme (teknik resim yukleme) HER ZAMAN admin (kayitsiz birakilir)
  [['GET'], /^\/api\/planning\/price-studies$/, 'fiyat', 'read'],
  [['GET'], /^\/api\/planning\/price-studies\/\d{1,12}(?:\/drawing\.pdf)?$/, 'fiyat', 'read'],
  [['PUT'], /^\/api\/planning\/price-studies\/\d{1,12}\/fill$/, 'fiyat', 'write'],
]);

/**
 * @param {string} method
 * @param {string} pathname
 * @returns {'public'|'local'|'viewer'|'admin'|{screen: string|string[], level: 'read'|'write'}}
 */
export function classify(method, pathname) {
  const m = String(method).toUpperCase();
  const p = String(pathname);
  // /api disindaki yollar: statik dosyalar ya da 404 (gizli bir sey sunmaz).
  if (!p.toLowerCase().startsWith('/api')) return 'public';

  if (m === 'GET' && p === '/api/session') return 'public';
  if (m === 'POST' && (p === '/api/auth/login' || p === '/api/auth/setup')) return 'public';
  if (m === 'GET' && p === '/api/health') return 'public'; // ayrinti yalniz admin'e (http katmani)

  if ((m === 'POST' && p === '/api/ingest') || (m === 'GET' && p === '/api/agent/machines')) return 'local';

  if (m === 'POST' && (p === '/api/auth/logout' || p === '/api/auth/password')) return 'viewer';
  if (m === 'POST' && p === '/api/planning/schedule/suggest') return { screen: 'cizelgeleme', level: 'read' };
  if (VIEWER_READ.some(([methods, re]) => methods.includes(m) && re.test(p)) || (m === 'GET' && VIEWER_MACHINE.test(p))) return 'viewer';

  const hit = SCREEN_ROUTES.find(([methods, re]) => methods.includes(m) && re.test(p));
  if (hit) return { screen: hit[2], level: hit[3] };

  return 'admin';
}

/** Viewer'a gonderilmeyecek alanlar (tezgahin ag ayrintilari). */
const HIDDEN_FOR_VIEWER = ['ip', 'ftpPort', 'port'];

/** Tezgah nesnesinin admin-disi kullanicilar icin kopyasi: IP/port gibi ic ag bilgileri cikarilir. */
export function redactMachine(machine) {
  if (!machine || typeof machine !== 'object') return machine;
  const copy = { ...machine };
  for (const key of HIDDEN_FOR_VIEWER) delete copy[key];
  return copy;
}

/** /api/machines ve SSE kareleri: tum tezgahlar. */
export function redactSnapshot(snapshot) {
  return { ...snapshot, machines: snapshot.machines.map(redactMachine) };
}

/** /api/machines/:id ayrintisi. */
export function redactDetail(detail) {
  return detail?.machine ? { ...detail, machine: redactMachine(detail.machine) } : detail;
}
