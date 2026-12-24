# Tablet uygulaması — görev listeleri (2026-12-24)

Plan: `docs/tablet-android-uygulamasi-plani.md` (önce onu okuyun). İskelet `android/` altında, derleniyor ve imzalı APK veriyor.

## Herkes için kurallar

- **Yalnız kendi dosyalarınızı** yazın/değiştirin (aşağıdaki sahiplik). Başkasının dosyasında sorun görürseniz düzeltmeyin, raporda yazın.
- **Dondurulmuş (kimse değiştirmez):** `android/AndroidManifest.xml`, `build.ps1`, `test.ps1`, `res/values/strings.xml`, `ServerUrls.java`, `AppConfig.java`, `SessionHttp.java`, `.gitignore`. Değişmesi gerekiyorsa raporda isteyin.
- Java, ek kütüphane yok (AndroidX de yok), Android Studio/Gradle yok. `minSdk 29`, hedef 35, tablet Android 13. `javac -source 8`.
- Yorumlar ve kullanıcıya görünen metinler Türkçe (UTF-8), tanımlayıcılar İngilizce.
- Saf mantığı `android.*` import etmeyen sınıflara ayırın, `android/test/com/alenotomat/tablet/XxxTest.java` (düz `main`) ile sınayın.
- **Derleme özel kopyada yapılır** (başkasının yarım dosyası sizi bozmasın): `<scratchpad>\skeleton` klasörünü `<scratchpad>\<ajan>\src-copy` içine kopyalayın, yalnız kendi dosyalarınızı üstüne kopyalayın, sonra
  `android\build.ps1 -SourceDir <kopya> -OutDir <scratchpad>\<ajan>\out` ve `android\test.ps1` (aynı parametreler).
- Commit, push, installer, indirme/kurulum (emülatör dahil), alt ajan açmak YOK. Gerçek sunucuya (192.168.1.50), Mikro'ya, tornalara dokunulmaz. Başlattığınız süreçleri kapatın; başkasınınkine dokunmayın.
- Tablet ve emülatör yok: çalışma anı davranışını denemiş gibi yazmayın; "derlendi / testli / denenmedi" ayrımını raporda açıkça belirtin.

## Ortak sözleşme

- `PrintFeature(activity, web, config)`: `install()`, `onPageStarted(url)`, `onPageFinished(url)`.
- `FileFeature(activity, web, config)`: `install()`, `onShowFileChooser(callback, params)`, `onActivityResult(req, res, data)`, `onCreateWindow(view, resultMsg)`.
- `PdfViewerActivity.intentFor(context, mutlakUrl, baslik)`.
- JavaScript köprüsü `window.AlenApp` (PrintFeature kurar): `openPdf(url, title)` (url göreli olabilir; yalnız ayarlı sunucu) ve yazdırma için gereken `print(...)`. Başka komut konmaz.
- Sunucudan dosya çekmek için yalnız `SessionHttp.open(config, url)` (çerez ekler, yönlendirme izlemez).
- `MainActivity` içindeki `printFeature` / `fileFeature` çağrıları korunur.

## Görev 1 — Uygulama kabuğu (ajan: kabuk)

Sahip olduğu dosyalar: `MainActivity.java`, `SetupActivity.java`, yeni `Shell*.java` / `Setup*.java` sınıfları ve testleri, `res/values/strings_shell.xml`.

- [ ] İlk açılışta kurulum ekranı: adres (varsayılan hazır), "Bağlantıyı dene" (`/api/health` → `ok`), kaydet; ayar ekranına sonradan köşeye uzun basma + PIN (PIN ilk kurulumda belirlenir, koda yazılmaz); sürüm görünür.
- [ ] "Sunucuya ulaşılamıyor" ekranı (yalnız ana sayfa hiç açılamazsa; "Tekrar dene" + kendiliğinden yeniden deneme; açık formu olan sayfayı silmez).
- [ ] Gezinme yalnız ayarlı sunucu (`ServerUrls.sameOrigin`); alert / confirm / **prompt** Türkçe, uygulama görünümünde.
- [ ] Geri tuşu: önce sayfadaki açık `dialog`, sonra önceki ekran, yanlışlıkla çıkmaz. Ekran açık kalır, tam ekran, dönünce form silinmez, klavye alanı kapatmaz.

## Görev 2 — Yazdırma ve PDF (ajan: yazdirma)

Sahip olduğu dosyalar: `PrintFeature.java`, `PdfViewerActivity.java`, yeni `Print*.java` / `Pdf*.java` / `Paper*.java` sınıfları ve testleri, `res/values/strings_print.xml`. `dashboard/` yalnız OKUNUR.

- [ ] `window.print()` yakalanır → Android `PrintManager` (WebView baskı bağdaştırıcısı). Site değişmeden çalışmalı.
- [ ] Kâğıt boyutunu uygulama verir: ürün kartı/etiket = A5 dikey, paketleme formu/ölçü föyü = A4 yatay, diğerleri A4 dikey (`styles.css`'teki `page: kart|paket|olcu`; bakım formu dahil hepsini kontrol edin).
- [ ] Site `afterprint` haberini yazdırma penceresi **gerçekten kapanınca** alır (kâğıt değişiminde erken değil).
- [ ] PDF görüntüleyici: `SessionHttp` ile indirir, `PdfRenderer`, kaydırma, yakınlaştırma, **Yazdır**, **Kapat**; bellek taşmaz; geçici dosya kapanınca silinir; hata Türkçe.
- [ ] PDF yazdırma (özel `PrintDocumentAdapter`, dosyayı olduğu gibi verir). `AlenApp.openPdf` köprüsü, yalnız ayarlı sunucudaki sayfa ve adres için.

## Görev 3 — Dosya işleri ve site düzeltmeleri (ajan: dosya)

Sahip olduğu dosyalar: `FileFeature.java`, yeni `File*.java` / `Download*.java` sınıfları ve testleri, `res/values/strings_files.xml`, `dashboard/planning-wo-form.js`, `dashboard/planning-price.js`, `dashboard/styles.css`.

- [ ] İndirme (CSV, ZIP, Word etiketi, program dosyası): oturumla, "İndirilenler"e (MediaStore), Türkçe dosya adı (`filename*` dahil), "Aç" sorulur. PDF ise görüntüleyici açılır.
- [ ] Yeni sekme bağlantıları (`target=_blank`, `window.open`): PDF → görüntüleyici, diğer → indirme, dış adres → engel. Sekme açılmaz. Sitede `blob:` / `createObjectURL` indirmesi varsa ele alın.
- [ ] Dosya yükleme: Android seçici, çoklu seçim, iptal edilince sonraki seçim yine çalışır.
- [ ] Site: `window.AlenApp` varsa iş emri formu ve fiyat çalışması penceresi boş PDF çerçevesi yerine `openPdf` kullanır. Tarayıcıda davranış AYNEN kalır.
- [ ] Site: baskı genişliği `afterprint`'e bağlı olmasın (yalnız CSS; `.pl-pk`, `.pl-mnt`, `.pl-ms`). Masaüstü ekran/baskı görünümü değişmemeli. `npm test` yeşil kalmalı.

## Bu turda yapılmayanlar

Tablette deneme, sürüm imza anahtarı (parolayı kullanıcı belirler), yazı tiplerini sunucudan verme (dosya indirme onayı gerekir), kilit modu, installer, commit.
