# Tablet uygulaması (Android) — plan (2026-12-24)

**Durum (2026-12-24):** aşama 1-2'nin kodu ve aşama 3'ün iki maddesi (PDF penceresi, baskı genişliği) yazıldı (`android/`); derleme, 11 Java testi ve `npm test` yeşil. **Tablette ya da emülatörde hiçbir şey denenmedi.** Sürüm imza anahtarı, yazı tipleri ve installer yok. İş bölümü: `docs/tablet-android-gorevler.md`.

## Kararlar (2026-12-24)
- Telefonlardan Wi-Fi yazıcıya baskı üretimde zaten kullanılıyor, sorun yok. Yazıcı ve ağ tarafı hazır kabul edilir.
- Kutu (sevkiyat/koli) etiketleri **bilgisayardan** basılmaya devam edecek. Tablete Word uygulaması gerekmez.
- Tabletler şimdilik **serbest**; kilit (kiosk) modu ileride.

## İstek (kullanıcı)
- 3 adet Oukitel RT7 tablet: tezgah başında ve paketlemede kullanılacak.
- Ana ekranda simge; basınca uygulama gibi açılsın, web sitesi gibi görünmesin (adres çubuğu, sekme yok).
- Bugün web'de ne varsa tablette de çalışsın. Yazıcı Wi-Fi'da, tabletle aynı ağda.
- Site yeniden yazılmayacak.

## Öneri: kendi küçük uygulamamız (WebView)
Uygulama tek pencereden oluşur ve içinde bizim siteyi tam ekran açar. Site aynı kalır: siteye eklenen her yenilik, uygulama güncellenmeden tablette de görünür.

Sorunuzun cevabı: **ekranların ve işlemlerin hepsi gelir, ama yazdırma, PDF gösterme ve dosya indirme/yükleme kendiliğinden gelmez.** Bunları tarayıcı yapıyordu; uygulamaya ayrıca eklenmeleri gerekir. Asıl iş budur.

| Seçenek | Sonuç |
|---|---|
| Chrome "Ana ekrana ekle" | Site HTTP olduğu için adres çubuksuz kurulum beklenmez: Chrome'un kurulum koşulu HTTPS [1]. Büyük olasılıkla yalnız kısayol olur. |
| Chrome'un uygulama paketi (TWA) | HTTPS ve alan adı doğrulaması ister. Fabrika içi adres (`192.168.1.50`) için uygun değil. |
| Hazır kiosk tarayıcı | Kod yazmadan hızlı denenir; ama simge/ad bizim olmaz, yazdırma ve PDF davranışı başkasının elinde, lisans gerekebilir. **Yedek yol.** |
| **Kendi WebView uygulamamız** | Simge, ad, yazdırma, PDF ve hata ekranı bizim kontrolümüzde. Site değişmez. **Önerilen.** |

## Bilinenler ve varsayımlar

**Kodda / bilgisayarda kontrol edildi**
- Kart, etiket, föy ve listeler tek bir ortak fonksiyondan basılıyor (`planning-common.js` → `printModal()` → `window.print()`). Yazdırmayı bir yerden yakalamak hepsini kapsar.
- İş emri formu farklı: sunucunun ürettiği PDF, sayfaya gömülü gösteriliyor ve oradan basılıyor (`planning-wo-form.js`). `printModal()`'dan geçmez.
- Kâğıt boyutları CSS'te üç ayrı adla tanımlı: `kart` = A5 dikey, `paket` ve `olcu` = A4 yatay; kalan her şey A4 dikey.
- Oturum çerezi yönetici olmayanlarda 30 gün kullanılmazsa, en geç 90 günde biter; yöneticide süre daha kısa (12 saat / 7 gün).
- Canlı veri bağlantısı koparsa site kendisi yeniden bağlanıyor.
- Site yazı tiplerini Google'dan yüklüyor. İnternet kesik, yerel ağ açıkken ilk açılış gecikebilir.
- Bu bilgisayarda yalnız Java 8 çalıştırıcısı (JRE) var, derleyici yok. Android SDK klasörü duruyor ama **içi fiilen boş** (derleme aracı ve platform yok).

**Tablet (üretici sayfası [2])**
- 10,1 inç, 1920×1200, Android 13, Wi-Fi 2,4 + 5 GHz, IP68/IP69K, yaklaşık 1,2 kg.
- Doğrulanamadı: ekran ölçeği (sitenin tableti kaç piksel genişlikte göreceği), WebView sürümü, Google Play'in açık olup olmadığı. Tablette bakılacak.

**Varsayım, denenmeden güvenilmez**
- Telefonda çalışan baskının tabletten ve uygulamanın içinden de aynı çalıştığı.
- A5 kartın tabletten doğru boyutta ve tek sayfa çıkacağı.
- Fabrika Wi-Fi'ının tabletin konacağı her noktada çektiği.

## Uygulamada özel olarak ele alınacaklar

| Konu | Uygulamadaki çözüm |
|---|---|
| `window.print()` (WebView'de çalışmaz [3]) | Uygulama bu çağrıyı yakalar, Android'in yazdırma penceresini açar. |
| Gömülü PDF (WebView göstermez) | PDF, uygulamanın kendi tam ekran görüntüleyicisinde açılır: sayfa kaydırma, yakınlaştırma, **Yazdır**, **Kapat**. Android'in hazır PDF bileşeni kullanılır, ek kütüphane yok. |
| Yeni sekmede açılan bağlantılar | PDF ise görüntüleyici, değilse indirme. Sekme açılmaz. |
| Dosya indirme (CSV, ZIP, Word etiketi) | Oturumla birlikte indirilir, "İndirilenler"e kaydedilir, "Aç" sorulur. |
| Dosya yükleme (PDF, Excel) | Android dosya seçici açılır, çoklu seçim desteklenir. |
| Onay / uyarı / **metin sorma** pencereleri | Türkçe, uygulama görünümünde pencere. Kart iptali, paketleme satırı iptali ve ikinci geçiş notu metin sorma penceresi kullanıyor; atlanırsa bu işlemler sessizce çalışmaz. |
| Sürükle-bırak | Tablette yok; hepsinin yanında dosya seçme düğmesi var. |
| Geri tuşu | Önce PDF'i, sonra açık pencereyi kapatır, sonra önceki ekrana döner. Uygulamadan yanlışlıkla çıkmaz. |

### Hangi ekranda ne var

| Ekran | Yazdırma | PDF / indirme | Yükleme |
|---|---|---|---|
| **Tezgah başı** | Ürün tanıtım kartı (A5), ilk onay etiketi (A5), ölçü föyü/raporu (A4 yatay), ayar kartı (A4), iş emri formu + teknik resim (PDF) | İş emri PDF'i | – |
| **Paketleme** | Paketleme formu (A4 yatay), kart (A5), ölçü föyü (A4 yatay) | Kutu etiketi (**Word** ya da PDF), aralık CSV'si | Excel aktarımı yalnız yönetici |
| İş emirleri (operatör yalnız okur) | İş emri formu (PDF) | İş emri PDF'i | Teknik resim, eski iş emri: yalnız yönetici |
| İlk onay, GKK, numune, hurda, ölçü raporları | Liste ve formlar | GKK ve numune PDF'leri | GKK / numune PDF'i: yazma yetkisi olan |
| Bakım, satın alma fişi, ölçüm cihazları, takım listesi | Form ve listeler | Cihaz sertifikası PDF'i | Sertifika: yazma yetkisi olan; Excel: yalnız yönetici |
| Teknik resim takip, fiyat çalışması | – | Teknik resim PDF'i | Teknik resim: yazma yetkisi olan; fiyat PDF'i: yalnız yönetici |
| Telemetri ve raporlar | – | CSV'ler | – |
| Program kütüphanesi, ayarlar, kullanıcılar | – | ZIP, program dosyası | Program dosyası; **yalnız yönetici** |

Öncelik ilk iki satırdadır. Yönetici işleri tablette de açılır ama kabul ölçütü değildir.

**Kutu etiketleri:** çoğu eski `.doc` dosyası ve usta Word'de adet ile tarihi değiştirip basıyor. Karar: bilgisayardan devam. Tablette kabul ölçütü değildir.

## Yazdırma — en büyük risk
Telefondaki tarayıcıdan baskı çalışıyor; risk yalnız uygulamanın içinden basmakta. Android belgesi, yatay sayfa gibi CSS baskı ayarlarının WebView'de **desteklenmediğini** söylüyor [3]. Bizim A5 ve A4 yatay ayarlarımız tam da bunlar.

- **Kâğıt boyutunu uygulama verir.** Basılacak formun türüne bakıp Android'e A5 dikey, A4 yatay ya da A4 dikey olarak bildirir; yalnız CSS'e güvenilmez. Yazıcıda A5 kâğıt ve tepsi seçimi de doğru olmalı.
- **"Yazdırma bitti" haberi doğru anda verilir.** Site bu haberle baskı görünümünü kapatıyor; paketleme formu, bakım formu ve ölçü föyünün baskı genişliği buna bağlı. Kullanıcı yazdırma ekranında kâğıdı değiştirince sayfa yeniden hazırlandığından, haber ancak pencere tamamen kapanınca gitmeli.
- **Açık pencerenin (dialog) basılması denenmeli.** iPhone'da bu konuda sorun yaşanmıştı. Android WebView Chrome ile aynı motoru kullanıyor, sorun beklenmiyor ama kanıtlanmadı.
- **İş emri PDF'i** olduğu gibi yazdırma sistemine verilir; form ve resimler tek işte çıkar. Türkçe harfler ve büyük çizimler kontrol edilir. Çift taraflı baskı yazıcıya bağlıdır.
- **Sessiz baskı yok:** Android her baskıda kendi önizleme ekranını gösterir. Usta yazıcıyı ilk seferde seçer, sonra "Yazdır"a basar.

**Yedekler (sırayla):** (1) A5 kart ve etiket düzgün çıkmazsa bunlar da iş emri formu gibi sunucuda PDF üretilir. (2) Yazıcı Android'den baskı kabul etmezse üreticinin yazdırma uygulaması denenir. (3) O da olmazsa baskıyı fabrika bilgisayarı yapar; bu ayrı ve daha büyük bir iştir.

## Uygulamanın diğer davranışları
- **İlk açılış:** sunucu adresi sorulur, `http://192.168.1.50:3000` hazır gelir. "Bağlantıyı dene" `/api/health` cevabına bakar. Adres sonradan gizli bir ayar ekranından değişir (köşeye uzun basma + PIN).
- **Sunucuya ulaşılamıyor ekranı:** beyaz tarayıcı hatası yerine Türkçe açıklama, "Tekrar dene" ve kendiliğinden yeniden deneme. Bu ekran yalnız sayfa hiç açılamadığında çıkar; kısa kopmalarda açık form silinmez.
- **Çevrimdışı kayıt yok.** Bağlantı yokken girilen bilgi tablette bekletilmez; işlem hata verir ve tekrarlanır.
- **Oturum:** çerez kalıcıdır, tablet yeniden başlasa da giriş korunur; en geç 90 günde bir yeniden giriş gerekir. Tablette yönetici hesabı kullanılmaz. Ortak hesapta işlemi kimin yaptığı bugünkü gibi "yapan kişi" alanından anlaşılır.
- **Ekran:** uygulama öndeyken kapanmaz. Yatay ve dikey çalışır, dönünce form silinmez.
- **Saat:** otomatik saat ve İstanbul saat dilimi açık olmalı; bazı tarih alanları tabletin saatini kullanıyor.
- **Ağ:** tabletler yalnız modem ağına (192.168.1.x) bağlanır, torna ağına (192.168.88.x) bağlanmaz.

### Güvenlik
- Yalnız ayarlanan sunucu adresi açılır; başka siteye geçiş engellenir.
- Sitenin uygulamaya verebildiği komutlar iki taneyle sınırlıdır: "yazdır" ve "bizim sunucudaki şu PDF'i aç". Dosya okuma, ayar değiştirme gibi bir komut konmaz.
- **HTTP'nin sınırı:** ağdaki kötü niyetli biri sayfayı değiştirebilir ya da şifreyi görebilir. Bu bugün web'de de böyle; uygulama çözmez. Bu yüzden komutlar dar tutulur ve tablet hesabına yalnız gereken ekranlar verilir.
- Açılan PDF'ler geçici durur, kapatınca silinir.

### Kilit (kiosk) modu — ileride
- **Karar: şimdilik yok, tabletler serbest.** Sonradan tam kilit istenirse tableti sıfırlayıp yeniden kurmak gerekebilir; tablette başka veri olmayacağı için küçük bir iştir.
- Hafif: Android'in "ekran sabitleme" özelliği. Kullanıcı isterse çıkabilir.
- Tam: uygulama cihazın yöneticisi yapılır. Bu, USB ile bir kez ve genelde hesap eklenmemiş (sıfırlanmış) tablette yapılır. Yazdırma ekranı ve dosya seçicinin kilit altında çalıştığı ayrıca denenmelidir.

## Ne nerede değişir

**Uygulamada (her güncelleme 3 tablete yeniden kurulur):** yukarıdaki tabloların tamamı, adres ayarı, hata ekranı, kilit. Uygulama, sitede hiçbir değişiklik olmadan da çalışacak şekilde yazılır.

**Sitede (fabrikaya ancak yeni installer ile ulaşır), küçük düzeltmeler:**
1. İş emri formu ve fiyat çalışması pencereleri uygulamada boş PDF çerçevesi yerine doğrudan görüntüleyiciyi açsın.
2. Baskı genişliği "yazdırma bitti" haberine bağlı olmasın (yalnız CSS).
3. Yazı tipleri Google yerine kendi sunucumuzdan gelsin.
4. Tablet denemesinde çıkan küçük düğme ve taşma düzeltmeleri.

Bunların hiçbiri bilgisayardaki kullanımı değiştirmez.

## Ekrana ve dokunmaya uyum
- Android ekranı tipik ölçekte kullanıyorsa site yatayda yaklaşık 1280, dikeyde 800 piksel görür (varsayım, ölçülecek). Site 900 pikselin altında menüyü üste alıyor; bu yüzden **yatay kullanım önerilir**.
- Tezgah başı düğmeleri dokunmaya uygun (en az 44 piksel). Paketleme ve listelerdeki küçük düğmeler (`icon-btn-sm`) eldivenle zor olabilir.
- Fareyle üzerine gelince çıkan açıklamalar dokunmatikte görünmez (ör. kapalı düğmenin nedeni, not sütunundaki ✓). Tezgah başı ve paketlemede önemli olanlar ekranda yazıyla gösterilecek.
- Klavye açılınca giriş alanı ve "Kaydet" düğmesi görünür kalmalı; ölçü girişi ve paketleme formunda denenecek.

## Derleme, imza, kurulum, güncelleme
- **Kurulması gerekenler (onayınızla):** JDK 17 ya da SDK araçlarının o günkü sürümünün istediği daha yenisi; Android komut satırı araçları; bunlarla bir platform paketi, build-tools ve platform-tools (USB kurulumu için `adb`). Android Studio gerekmez. Tablet elde değilken deneme için emülatör isteğe bağlıdır ve büyük bir indirmedir.
- **Yapı:** depoda yeni `android/` klasörü, Java, ek kütüphane yok. Projedeki `build.bat` geleneğine uygun küçük bir derleme betiği.
- **İmza anahtarı:** depo herkese açık olduğu için anahtar ve şifresi **depo dışında** durur, ayrıca biri çevrimdışı iki yerde yedeklenir. Anahtar kaybolursa güncelleme kurulamaz; uygulama silinip yeniden kurulur ve ayarlar gider. `.gitignore` bugün `.apk` ve anahtar dosyalarını kapsamıyor; ilk adımda eklenecek.
- **Kurulum:** tablet USB ile bu bilgisayara bağlanır, `adb` ile kurulur. APK dosyasını tablette açmak da mümkündür.
- **Güncelleme:** aynı yolla üstüne kurulur; adres ve oturum korunur. Ayar ekranında sürüm yazar. Tek sayfalık kayıt tutulur: tablet, yeri, sürümü, hesabı.
- **Google kuralı:** Google, mağaza dışı uygulamalarda geliştirici doğrulamasını 2027'de dünya geneline yaymayı planlıyor [5]. Kimlik istemeyen, sınırlı sayıda cihazlık bir kayıt ve kayıtsız uygulama için ek adımlı kurulum yolu var; 3 tablet için engel beklenmiyor. Kurulum günü yeniden bakılmalı.


## Aşamalar (en riskli önce)

**0. Tablette kısa kontrol (kod yazmadan)**
Yazıcı ve Wi-Fi telefonlarla zaten doğrulandı. Tablette yalnız ekran ölçüsüne, WebView sürümüne ve Google Play'in açık olup olmadığına bakılır; aşama 1 ile birlikte de yapılabilir.

**1. Araçlar ve deneme uygulaması**
Yalnız siteyi açan, yazdırmayı ve PDF'i yapan küçük sürüm.
- *Bilgisayarda:* derleme; emülatör kurulursa "PDF olarak kaydet" ile sayfa boyutu ve sayfa sayısı.
- *Tablet + yazıcıda:* A5 kart tek sayfa ve tam boyutta; A4 yatay form kesilmeden; iş emri + resimler tek işte; Türkçe harfler doğru; yazdırma ekranında kâğıt değiştirilince düzen bozulmuyor; baskı iptal edilince ekran normale dönüyor.
- *Olmazsa:* kart ve etiket için sunucuda PDF yoluna geçilir.

**2. Uygulamanın tamamı**
İlk kurulum, bağlantı ekranı, pencereler, indirme/yükleme, geri tuşu, ekranı açık tutma, site kısıtı.
- *Tamam sayılır:* operatör ve paketleme hesaplarıyla yukarıdaki tablonun ilk iki satırı eksiksiz çalışır.
- *Ayrıca denenir:* sunucu kapalıyken açma, Wi-Fi'yı form doluyken kesip açma, tableti yeniden başlatma, ekranı döndürme, oturumun bitmesi, başka siteye gitme denemesi.

**3. Site düzeltmeleri**
Yukarıdaki dört madde; mevcut testler ve bilgisayarda eski davranış kontrolü. Sonra, onayınızla yeni installer.

**4. Tek tabletle saha denemesi, sonra üçü**
Önce bir tezgah başı, sonra paketleme. Gerçek vardiyada iş emri başlat/bitir, duruş nedeni, ölçü girişi, kart basma, paketleme satırı ve form baskısı yapılır.
- *Tamam sayılır:* usta tam bir vardiya boyunca bilgisayara dönmek zorunda kalmaz. Ardından diğer iki tablet kurulur.

**5. İleride:** kilit modu; uygulamanın yeni sürümü sunucudan kendisinin haber vermesi.

## Cevap bekleyen sorular
Bunlar başlamaya engel değil; öneriyle ilerlenir.
1. **3 tablet nereye konacak ve hangi hesapla girecek?** Öneri: tezgah başı ve paketleme için ayrı birer hesap, yalnız gereken ekranlarla.
2. **Ana ekrandaki ad ve simge ne olsun?** Öneri: mevcut Alen simgesi ve "Alen Otomat" adı.

## Kaynaklar
1. Chrome kurulum koşulları: https://web.dev/articles/install-criteria
2. Oukitel RT7 teknik özellikler: https://oukitel.com/pages/oukitel-rt7-specs
3. Android, WebView'den yazdırma ve sınırları: https://developer.android.com/training/printing/html-docs
4. Android geliştirici doğrulaması: https://developer.android.com/developer-verification/guides
