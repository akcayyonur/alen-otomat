# CNC Telemetri Platformu — proje kılavuzu

Fabrikadaki CNC tezgahlardan canlı üretim verisi okuyup gerçek zamanlı bir
dashboard'da gösteren uygulama. Gereksinim belgesi: `cnc-telemetri-gereksinim.html`
(CNC-TLM-001). Bu dosya, projeye sıfırdan giren bir oturumun ihtiyacı olan her
şeyi içerir.

---

## 1. Fabrikanın durumu

- **7 adet CNC torna**, hepsi aynı: ARIX T-42CL gövde, **SYNTEC 11B** kontrolcü,
  yazılım **10.116.54S**, Windows CE / AM335x ARM.
- **IP planı (2026-10-07, `config/machines.json`):** CNC-01..08 = 192.168.88.**91 · 92 · 93 · 94 · 98 · 96 · 99 · 97**.
  Şu an yalnız **.98 = CNC-05** ve **.99 = CNC-07** tornalarda verildi, diğerleri atanacak. Bu belgenin eski bölümlerinde
  .98 tornası "CNC-08" (ve .99 "1. torna") diye geçer: IP'ler doğru, numaralandırma o gün öyle anılmıştı; gerçek tezgahtan
  alınan kayıtlar (`gercek.db`, kütüphane taramaları, aktarım kayıtları) eski adıyla (CNC-08) duruyor. CNC seri
  numaraları IP'ye bağlı kanıtla taşındı: M4L0007 (.98 → CNC-05), M9L4379 (.99 → CNC-07).
- **Sonradan öğrenildi (2026-10-07): 8 tezgahın biri farklı kontrolcü ailesi, SYNTEC 22TB** (model 22B, yazılım
  10.118.88T). Ayarlar ekranında her tezgaha model (11TB / 22TB) seçilir. Bkz. §3 "22TB ailesi".
- **2026-12-21: 9. tezgah fabrikaya FİİLEN GELDİ — NIDEC TAKISAWA ST-366** (kayar otomat/Swiss-type, **FANUC
  Oi-TF Plus** kontrolcü), artık **CNC-09**. §3'teki "ST-366 gelmeden ÖNCE" araştırması (resmi FOCAS2 SDK/lisans
  YOK, hiç gerçek donanımda çalıştırılmadı) hâlâ aynen geçerli — makinenin gelmesi telemetriyi otomatik AÇMADI.
  `config/machines.json`'a CNC-09 eklendi (`driverId:"focas"`, durum hâlâ `"planned"`; `ip:null`, Ethernet
  bağlanıp panelden okunana kadar). Filo artık **9 tezgahlı ve ilk kez heterojen** (8 Syntec + 1 FANUC): bu,
  envanteri (`loadInventory()`) dinamik okuyan HER ekranda (Telemetri filo, Planlama'nın "Tezgah" seçicileri,
  Tezgah başı, GKK/numune/ölçü formlarındaki CNC no) hiçbir ekran kodu değiştirilmeden kendiliğinden yansıdı —
  tek gerçek risk Ayarlar ekranının kayıt (`PUT /api/config/machines`) yoluydu, bkz. §6 "CNC-09 envantere
  eklendi". Çizelgeleme (OR-Tools) önerisine **bilinçli olarak dahil edilmedi** (`schedulable:false`, kullanıcı
  kararı — tezgah-ürün uygunluk denetimi henüz yok, hiç üretim geçmişi olmayan CNC-09 yanlışlıkla "boş/müsait"
  sanılabilirdi). Program Kütüphanesi CNC-09'u zaten (kod değişmeden) "program aktarımı kullanılamıyor" diyerek
  dışarıda bırakıyor (`driverFtpOptions`'ın `focas` sürücüsünde `fileTransfer` tanımsız olduğu için).
- Tezgahlar ofisten uzakta. **Sık sık makine başına gidilemiyor** — bu kısıt
  mimariyi belirledi (aşağıda "makineye gitmeden doğrulama").
- Kablolama kararı: her panelden ofise Ethernet çekilecek, ofiste switch'te
  birleşecek, tek PC'ye bağlanacak. (WiFi köprü seçeneği değerlendirildi ve
  elendi: 2.4 GHz'de VFD gürültüsü, kopma = veri boşluğu.)

---

## 2. Mimari — en önemli kısım

```
[ Tezgah ]
   │  Syntec RemoteAPI / Dipole, TCP 5566·5568·5570·5572
   │  ← Syntec DLL'leri YALNIZCA burada
   ▼
[ Edge Agent ]  tools/syntec-agent/  (C#, .NET 4.0, x86, Windows)
   │
   │  HTTP POST, düz JSON  →  /api/ingest
   ▼
[ Backend ]  backend/  (Node, sıfır bağımlılık)  →  SQLite
   │
   │  SSE  →  /api/stream
   ▼
[ Dashboard ]  dashboard/  (vanilla JS, build yok)
```

**Sınır kuralı:** DLL'ler ve marka bilgisi ajanda kalır. Backend hangi marka
panel olduğunu bilmez; yalnızca `shared/schema.js`'teki normalize sözleşmeyi
görür. Yarın bir Fanuc tezgah gelirse FOCAS ajanı yazılır, backend'de tek satır
değişmez. Bu, gereksinim belgesi Bölüm 02/05'in gereği.

**Sürücü kaydı:** `config/drivers.json` hangi protokollerin desteklendiğini
`supported` / `experimental` / `planned` olarak tutar. Ayarlar ekranı `planned`
olanı **seçtirmez** — ajanı yazılmamış bir protokol için müşteriye söz verilmez.

**Kontrolcü modeli (11TB / 22TB):** aynı sürücü (`syntec-remoteapi`) iki Syntec ailesinin RemoteAPI'sini konuşur;
fark Syntec'in istemci paketidir (§3 "22TB ailesi"). `config/drivers.json` sürücüye `models` ekler
(`clientDll`, `agentDir`, `status`, `fileTransfer.sendEnabled`); envanterde tezgah başına isteğe bağlı
`controllerModel` ("11TB" / "22TB"; boş = sürücünün `defaultModel`'i, yani 11TB). Model seçilince
`controller` / `controllerPanel` / `softwareVersion` kimlik alanları modelden gelir (tezgahın kendi değeri ezer).
Her model için **ayrı ajan süreci** çalışır ve yalnız kendi modelindeki tezgahları okur.

**Program kütüphanesi ve tezgaha aktarım (yazma yolu):** telemetri yolundan (ajan →
ingest → dashboard, tek yönlü, salt okunur) **tamamen ayrı** bir yol: `backend/programs/`,
`/api/library/*`, `/api/transfers/*`, `/api/machines/:id/programs*`, ayrı veritabanı
(`data/library.db`). Telemetri kodu bu modülü import etmez. Taşıma **FTP**'dir
(Syntec SDK'nın dosya yolu klasöre yazamıyor, bkz. §3); backend tezgahın Windows CE FTP
sunucusuna doğrudan bağlanır, Syntec DLL'i gerekmez. Gereksinim belgesindeki "salt okunur
sınır" bu özellik için **bilinçli olarak** gevşetildi (fabrika sahibi kararı, 2026-10-07).
Ayrıntı ve güvenlik kuralları: §6 "Program kütüphanesi ve aktarım".

---

## 3. Doğrulanmış olanlar (ve olmayanlar)

### ✅ Gerçek tezgahta doğrulandı — 2026-09-18, 192.168.88.99

`ornek-veri/syntec-192.168.88.99-20260918-163538.csv` — tezgah **keserken**
alınmış 104 örnek, 2 dakika. Bu dosya projenin referans gerçeğidir.

| Alan | Gözlenen |
|---|---|
| `Status` | **`START`** (104/104, çalışırken) → `RUNNING` eşlemesi **doğrulandı** |
| `Mode` | `AUTO` |
| `Alarm` / `EMG` | `****` (olay yokken); olay varsa `ALARM` / `EMG` |
| `MainProg` / `CurProg` | `140100187` — `O1234.NC` değil, düz numara |
| `ActSpindle` | 600–2000 rpm, **çevrim içinde değişiyor** |
| `ActFeed` | 0–18057 mm/dk (kesme düşük, G00 çok yüksek) |
| `Parca` | 1298 → 1303 (2 dakikada 5 parça, ~24 sn/parça) |
| `ToplamParca` | 11400 → 11405 (ömür boyu sayaç) |
| `GerekenParca` | **hep 0** — hedef tanımlı değil, `null` olarak gönderilir |
| `CycleTime` | 15→26→0 döngüsü — **o anki çevrimde geçen süre**, biten çevrimin süresi DEĞİL |
| `PowerOnTime`/`AccumCutTime`/`WorkTime` | saniyede 1 artıyor |

### ✅ PC Simulator'da doğrulandı
Tezgah boştayken `Status` = `READY` → `IDLE` eşlemesi.

### ❌ Desteklenmiyor
`READ_nc_current_block` → dönüş kodu **-18 (Not supported)**. İşlenen NC satırı
okunamıyor; `block` alanı her zaman `null`. Sürücü kaydında "okunuyor" diye
sayılmaz.

### ⚠️ Henüz bilinmiyor
- Gerçek tezgahta **boşta/alarm** durumunda ne döndüğü (yakalama hep RUNNING'di).
- `OFF` durumunun nasıl görüneceği (muhtemelen bağlantı kopar → `NO_DATA`).

### 🔑 Syntec API sunucusunun oturum kuralları (simülatörde ÖLÇÜLDÜ, 2026-10-06)

- **Bir sunucu AYNI ANDA EN FAZLA 4 OTURUM taşır.** Her oturum 5566/5568/5570/5572'ye
  **birer TCP bağlantısı** açar (= 4 bağlantı; portlar bu yüzden 4). 4 oturum açıkken 5.
  oturum (ister aynı süreçten ister başka süreçten) **bağlanamaz**. Torna başına 1 ajan
  oturumu yeterli → 7 tornayı tek süreçte yönetmek sorun değil (her torna ayrı sunucu).
- Süreç ani öldürülünce (TCP kapanınca) sunucu oturumu serbest bırakır (8 süreç denendi).
  **Kablo oturum açıkken çekilirse FIN gitmez** → torna oturumu "açık" sanıyor olabilir
  (`TimeOut=0`); yuvalar dolarsa yeni oturumlar hizmet almaz. **Oturum açıkken kablo çekme.**
- `SyntecRemoteCNC` **IDisposable**: oturum yalnızca `Close()`/`Dispose()` ile kapanır.
  Eski `YenidenBaglan` var olmayan `DisConnect` arıyordu → **eski oturum hiç kapanmıyor,
  her yeniden bağlanmada bir yuva sızıyordu** (4'te sunucu kapanır). Düzeltildi:
  `SyntecReader.Kapat()` + `Agent.KapatArkaPlanda` (zaman aşımlı), yeniden bağlanma
  geri çekilmeli (10→20→40→60 sn), kapanışta `KapatHepsi`.
- `Close()` bazen **takılıyor** (bir süreçte global kilit tutar, sonraki nesneler de bekler)
  ve süreç **çıkışta kilitleniyor** (probe sağlıklı tornada bile 5 dk "çalışıyor" kaldı,
  Ctrl+C ölmedi) → ajan/probe işini bitirince `TerminateProcess` ile çıkar (`SertCikis`).
- Takılan okumadan sonra yeni oturum açmak yuva yer: `MaksTakili = 3` (4 değil).
- **Aynı torna için aynı anda en çok 2 istemci: telemetri ajanı + (varsa) aktarım servisi.** Her süreç
  kendi oturumunu (4 TCP) açar. Ajan + probe/test aracı gibi başka istemcileri aynı anda açma: yuva yer.
  Aktarım servisi oturumu yalnızca iş sırasında açar, zaman aşımlı kapatır ve sert çıkar.

### 📁 NC program aktarımı (SDK) — PC Simulator'da ÖLÇÜLDÜ, 2026-10-07

Henüz gerçek tornada denenmedi. Ortam: PC Simulator'ı **kısa yoldan** çalıştır (`C:\Users\akcay\simtest`);
`OCAPIServer`/`CncMon32` uzun yolda (scratchpad) `MSVCR80.dll` içinde `0xC000000D` ile çöker.

- `READ_nc_mem_list(out string[][])`: yalnız **kök** dizin. Satır = `[ad, boyut, zaman, FILE|DIRECTORY]`.
  Klasörler satır olarak görünür ama **içi listelenemez**. `READ_nc_freespace(out long)` bayt cinsinden.
- `UPLOAD_nc_mem(yerelYol)` = **PC→tezgah**. Dosya her zaman `NcFiles` **köküne**, yerel dosya adıyla düşer;
  **klasör korunmaz** (yerel `ZZMUSTERI\ZZT002` → kökte `ZZT002`). **Aynı ad varsa SESSİZCE EZER**
  (rc=0, hata=0). Klasör yolu verilirse yerel kütüphane **çöker**, tezgahta değişiklik olmaz.
  Tamamlanma: `isFileUploadDone`, `FileUploadErrorCode`, ilerleme (`Current/Total`).
- `DOWNLOAD_nc_mem(ad, yerelKlasör\)` = **tezgah→PC**. Hedef **klasör olmalı ve `\` ile bitmeli**; dosya
  yolu verilirse süreç **çöker** (MSVCR80 `0xC000000D`). Alt klasördeki dosya okunamıyor: `ZZMUSTERI\ZZT009`
  çöker, `\ZZMUSTERI\ZZT009` / `/…` / `NcFiles\…` hata `-16` (olmayan dosyayla aynı).
- **Gidiş-dönüş bayt bayt eşit** (122 bayt, aynı SHA-256; CRLF, satır sonu boşlukları ve sondaki boş
  satırlar korunuyor).
- `DEL_nc_mem(ad)`: kök dosyayı siler; **olmayan dosyada da `rc=0`** (varlık dönüş kodundan anlaşılmaz).
- Ad kuralları: `ZZ-T-003` (harf+tire), yalnız rakam, boşluklu, 41 karakter kabul edildi (simülatör NTFS;
  Windows CE daha kısıtlı olabilir, gerçek tornada denenmeli).
- **Herkese açık API (`SyntecRemoteCNC`) tek başına yetmez** (klasör yok, kök dizin). **AMA** aynı DLL'in
  içinde, klasörleri destekleyen **gizli** işlevler var; `SyntecRemoteCNC` onları gizli `m_RemoteObj`
  (`Syntec.Remote.SyntecRemoteObj`, `internal`) alanında tutuyor ve `Syntec.OpenCNC.OcApiTCP` içindeki
  tutamaçlı `MultiTCP…` işlevleri aynı oturumun `m_TCPClientLink` tutamacıyla çağrılabiliyor
  (yansıma, ek oturum açmaz). Simülatörde **uçtan uca çalıştı** (hepsi 2026-10-07):
  - `RemoteObj.GetCncDirFilesInfo(dir, out string[][])`: **klasör içini listeler** (`""`=kök,
    `"MUSTERI_A"`=müşteri klasörü; olmayan klasörde `-1` → klasör varlığı da buradan anlaşılır).
    `NcGetDirs("NcFiles")` kök yolunu verir (simülatörde `…\Bin\..\NcFiles`).
  - **Yazma = köke yükle → doğrula → klasöre taşı:** `UPLOAD_nc_mem` (kök) → `DOWNLOAD_nc_mem` (kökten
    geri oku, SHA-256 kıyas) → `OcApiTCP.MultiTCPFileMove(link, kaynak, hedef, ref int ok, ref ErrorCode)`
    (`NcDir\ad` → `NcDir\MUSTERI\ad`). Taşıma **hedefte aynı ad varsa REDDEDER** (`IsSuccess=0`, ezmez).
    Taşıma aynı zamanda yeniden adlandırır: önce **benzersiz geçici adla** yükleyip doğrulayıp
    sonra nihai ada taşımak, kökte ad çakışmasını ve "yarım dosya nihai adla görünür" sorununu çözer.
  - **Klasörden okuma = tezgahta köke geçici kopya → indir → geçici kopyayı sil:** `MultiTCPFileCopy`,
    `DOWNLOAD_nc_mem`, `MultiTCPFileDelete`. (`DownloadNCFile("KLASOR\ad", …)` doğrudan **çöker**.)
  - `MultiTCPFileNew(yol)` boş **dosya** yaratır, klasör YARATMAZ → **yeni müşteri klasörü SDK ile
    açılamaz** (panelden ya da FTP ile açılmalı). `FileUpload`'a klasörlü hedef verilirse `-16`.
  - Tutamaçsız `OcApiTCP.TCPFileExists/TCPDirExists/TCPFileMove` oturuma bağlı değil, hep `False`.
  - Mekanizma (IL'den): `UploadNCFile` yalnızca `Path.GetFileName(kaynak)` kullanır (klasör bu yüzden
    düşer), dosyayı sunucunun `…\ServerTmp\Tmp\NcFiles\` dizinine yollar, sonra `MultiTCPInstall(link,
    TModifyMethods)` sunucuya "bayrağa göre kur" der. **`TModifyMethods` bayrakları: `NCFILE=32` ama
    `SOFTWARE`, `PLC`, `PARAMETER`, `SYSDATA`, `MACRO`, `REGISTRY`… da var: yalnızca `NCFILE`; ASLA
    başkası.** `UploadNCFile`/`DelCncFile` kendi içinde `Status=="START"` + `CurProg` koruması taşır,
    `MultiTCPFileMove/Copy/Delete` taşımaz: çalışan/seçili programa dokunmama kuralı bize ait.
  - **Hepsi yansımayla gizli üyelere dayanır** (DLL sürümü 10.116.56.17'ye bağlı; DLL'leri biz
    paketlediğimiz için sabit). **Gerçek torna 8'de (192.168.88.98, 10.116.54S) salt okunur
    `GetCncDirFilesInfo` ÇALIŞTI** (2026-10-07, 6 sn, takılma yok, işlem sonunda açık bağlantı 0):
    `NcGetDirs("NcFiles")` = `\DiskA\OpenCNC\NcFiles`; kökte 10 müşteri klasörü + 7 dosya
    (`MDIBlock` sistem/MDI tamponu, kökte `O9001` 244 bayt ortak alt program, 5 müşterisiz program).
    Müşteri adları ve klasör başına sayılar **bu belgeye yazılmadı (depo herkese açık)**.
    Program adı kalıpları: `SR001-018`, `NI002-001`, `O0179`, `140100187`, `MUSTERI-001` (en çok ~2,3 KB).
    **`rc=-1` ÇÖZÜLDÜ (klasörler boş DEĞİL):** `-1` dönen 5 klasörün 4'ü 44-98 dosya, biri >100 dosya
    içeriyor; küçük klasörler (1-9 dosya) sorunsuz listelendi. Sebep sınıflandırması:
    - **Bozuk zaman damgası:** bu klasörlerdeki dosyaların `ftLastWriteTime` değeri çoğunlukla
      geçersiz/anlamsız (yıl 3125…9279; bir klasörde 44/44, bir başkasında 87/88 geçersiz). Gizli sarmalayıcı
      `SyntecRemoteObj.GetCncDirFilesInfo` `DateTime.FromFileTimeUtc`'de patlayıp **`-1`** döndürüyor.
      Çözüm: sarmalayıcıyı atla, **`CKrnlAPI.MultiTCPNcGetDirFilesInfo(link, nLength, yol)`**'u doğrudan
      çağır (`yol = NcGetDirs("NcFiles") + "\" + klasör`) ve `TMyFileInfo` alanlarını (`cFileName`,
      `nFileSizeLow/High`, `dwFileAttributes` 0x10=klasör, `FileDescription`) kendin çöz. **Gerçek
      tornada dosya zamanına GÜVENME**, yalnız ad/boyut/içerik SHA'sı.
    - `nLength` bir **üst sınırdır** (kesilir, hata vermez): 5 istenince 5 kayıt döner. Wrapper 800 verir.
    - **Yanıt boyutu sınırı (~64 KB, ≈100-120 kayıt):** en büyük klasörde `nLength=100` geldi, `200` **`null`**
      döndü ve ardından oturumdaki sonraki çağrılar da anında `null` (oturum bozuluyor → kapatıp yeniden
      aç). İsim-yalnız `MultiTCPNcGetDirFiles` çıktıyı **1024 karakterde keser**. Dizin yoluna joker
      (`KLASOR\1*`) **işe yaramıyor**. Yani **~100'den büyük klasör API ile tam listelenemiyor**; büyük
      klasörler için FTP `NLST/LIST` (kök=`NcFiles`) gerekecek (henüz torna 8'de denenmedi).
    **İlk gerçek yazma denemesi (torna 8, ÜRETİM SIRASINDA, kullanıcı izniyle, 2026-10-07, 2 deneme):
    BAŞARISIZ, tornada değişiklik YOK.** Tüm ön kontroller geçti (durum `START`/`AUTO`, alarm yok, boş
    yer 3,7 MB, hedef klasör var, ad çakışması yok). `UPLOAD_nc_mem` `rc=0` döndü ama aktarım hiç
    başlamadı (`isFileUploadDone=False`, ilerleme `0/0`); kütüphane ilk 4 bağlantıdan sonra
    **5572'ye (FileTransfer) ~1-2 sn'de bir yeni TCP bağlantısı açıp bırakıyor** (45 sn'de ~35 kez):
    torna bağlantıyı kabul ediyor ama aktarım başlamıyor. Kalıntı yok (salt okunur kök listesiyle
    doğrulandı). Sebep bilinmiyor: (1) sunucu üretim sırasında (`START`) dosya aktarımını reddediyor
    olabilir, (2) tornada hazırlık dizini `\DiskC\ServerTmp\Tmp\NcFiles` olmayabilir, (3) başka.
    **Boştayken (`READY/STOP`) henüz denenmedi**, bu iki ihtimali ayırır. `UploadNCFile`'ın kendi
    koruması yalnızca "START iken ÇALIŞAN programın adıyla yükleme"yi reddeder (`return 17`), başka
    adla yüklemeyi engellemez (IL'den). Gerçek tornada `DEL_nc_mem` **olmayan dosyada zaman aşımına
    uğrar** (simülatörde `rc=0` idi): silmeden önce listeyle varlığı doğrula. Taşıma/kopyalama
    gerçek tornada henüz denenmedi (yükleme geçmediği için). Araç: `TornaYaz.cs` (`kontrol` /
    `gonder` / `gonder-calisirken`; ön kontroller + geçici ad + SHA + taşıma + son yerinde doğrulama).
    **FTP (torna 8, 2026-10-07, YALNIZ OKUMA ile yoklandı, yazma denenmedi):** port 21 açık, anonim giriş
    (`331`/`230`), sunucu `Windows_CE version 7.0`, kök = `NcFiles` (`CWD AA` çalışır). `HELP` komutları:
    `USER PASS QUIT PORT PASV TYPE RETR STOR RNFR RNTO DELE CWD XCWD LIST NLST SYST HELP NOOP MKD XMKD
    RMD XRMD PWD XPWD CDUP XCUP MODE STRU` (SIZE/MDTM/FEAT/APPE/REST YOK). `LIST` biçimi DOS tipi
    (`MM-DD-YY HH:MM <DIR>|boyut ad`). **FTP, API'nin başaramadığını yapıyor:** 207 dosyalı klasör
    tam listelendi (API ~100'de takılıyordu), dosya tarihleri GEÇERLİ (API'de bozuktu), boş klasör
    `LIST` ile 0 satır, `MKD` ile yeni müşteri klasörü açılabilir, `STOR` + `RNFR/RNTO` ile geçici
    adla yükleyip nihai ada çevirmek mümkün. SMB (445/139) torna 8'de KAPALI.
    **FTP YAZMA UÇTAN UCA ÇALIŞTI (torna 8, ÜRETİM SIRASINDA, 2026-10-07, ilk denemede):** anonim
    kullanıcı yazabiliyor. `curl.exe -T kaynak ftp://IP/KLASOR/ZZUPxxxxxx` (`TYPE I` + `STOR`, `226`)
    → `LIST` (boyut doğru) → `RETR` ile geri oku, SHA-256 ESIT → `-Q "+RNFR ZZUPxxxxxx" -Q "+RNTO NIHAIAD"`
    (`350`/`250`; `+` öneki komutu `CWD`'den SONRA gönderir) → `LIST` (nihai ad var, geçici yok) → `RETR`
    ile son yerinde SHA-256 ESIT. 1555 bayt, ~birkaç sn, API yuvası kullanmadı, tornada kalıntı yok.
    **Bu yüzden aktarım yolu FTP; SDK yalnız durum okuma için.** Denenmedi: `RNTO`'nun hedefte aynı ad
    varken ezip ezmediği (öncesinde `LIST` ile çakışma denetimi ŞART, ezme varsayılması yasak), `MKD`/`RMD`,
    `DELE`. SDK'yı atladığı için kontrolcü korumaları (çalışan programı koruma) yoktur: durum, seçili
    program ve ad çakışması denetimi bizde. Yükleme `TYPE I` (ikili) ile yapılmalı. FTP, API oturum
    yuvası (4 sınırı) tüketmez. Klasöre düşen program AKTİF olmaz; operatör panelden seçer.
  - Yerel kütüphane yanlış argümanda **try/catch'in yakalayamadığı şekilde süreci düşürür**
    (`MSVCR80 0xC000000D`): aktarım ayrı süreçte çalışmalı, yalnızca burada doğrulanan çağrı biçimleri
    kullanılmalı. Aktarım kodunda `WRITE_nc_main`, `RemoteProgExecute`, `UPLOAD_software/plc_file/
    param_file`, `WRITE_macro_*`, `FileUpload` (gizli) ve `MultiTCPInstall` ASLA geçmemeli.

### 🆕 22TB ailesi (SYNTEC 22B, yazılım 10.118.88) — PC Simulator (2026-10-07) + GERÇEK tornada okuma (2026-10-08)

**GERÇEK 22TB tornası (CNC-08, 192.168.88.97), 2026-10-08, ~4 dk, ajan `--model 22TB`, tek istemci, YALNIZ OKUMA:**
- **Kimlik:** `SeriesNo M1R11926`, `MainBoardPlatformName i.MX6-H` (11TB'de `AM335x-H`: farklı donanım), `CncType 22B`,
  `NcSurum 10.118.88.20`, `CncOption 5 32 45 52 54`, 4 eksen (azami 6), `Seri Lathe`. İlk oturumda tam geldi (restart gerekmedi).
- **Portlar:** 21 (FTP), 5566, 5568, 5570, 5572 açık. **Bir oturum 5 TCP açıyor** (5566, 5568, **5570 ×2**, 5572); 11TB'de 4.
  Sunucunun oturum sınırı (11TB'de 4 oturum) 22B'de ÖLÇÜLMEDİ: torna başına tek ajan istemcisi kuralı aynen geçerli.
- **Okuma:** 193 okuma = 193 gönderim, 0 düşen, takılma yok. Ham `Status=START` → RUNNING (11TB ile aynı sözlük,
  `/api/health` `statusMapping: RUNNING<-START`), `Mode=AUTO`, `Alarm/EMG=****`. Program adı 12 haneli (`6014…`),
  mil 0…2000 arasında değişiyor (işlem arasında 0), ilerleme değişiyor, `partTarget` null, parça sayacı 212 → 213
  (çevrim süresi 75 → 4'e sıfırlandı, ~80 sn/parça), güç/kesme süreleri artıyor.
- **FTP:** 11TB ile AYNI diyalog (anonim `331`/`230`, `EPSV`, `125`/`226`); kök 9 girdi (3 klasör), kendi istemcimizle `LIST` 73 ms,
  ürünün "Tezgahtaki programları tara"sı 1,1 sn, 38 girdi, uyarı yok. **Yazma (STOR/RNFR/RNTO) denenmedi.**
- **Hâlâ bilinmeyenler:** uzun süreli kararlılık (yalnız ~4 dk), boşta/alarm ham değerleri, FTP'de yazma ve aynı ada `RNTO`
  davranışı. Bu yüzden 22TB'de gönderme KAPALI kalır (aşağıda); durum `experimental`.

*(Aşağıdaki simülatör bulguları geçerlidir.)*

### 22TB ailesi — PC Simulator ayrıntıları, 2026-10-07

8 tezgahın biri farklı bir kontrolcü ailesi: panelde **SYNTEC 22TB** (System Data ekranı: kontrolcü modeli
**22B**, yazılım **10.118.88T**). Syntec paketi `22BLathe_W32_10.118.88Z` (11TB'ninki: `11BLathe_W32_10.116.56Q`).
Ayarlar ekranında her tezgaha **model** (11TB / 22TB) seçilir; sürücü aynı (`syntec-remoteapi`).

**Paket farkları (ikilide ve yansımayla ölçüldü, kod çalıştırmadan):**
- 22B paketinde **`Syntec.RemoteCNC.Win32.dll` YOK.** Aynı `Syntec.Remote.SyntecRemoteCNC` sınıfı
  **`Syntec.OpenCNC.dll`'in içine taşınmış** (sürüm 10.118.88.26). 11B paketinde de bir `Syntec.OpenCNC.dll` var
  ama bu sınıfı İÇERMEZ: DLL'in varlığı değil, içindeki sınıf ayırt eder.
- `READ_status/spindle/part_count/time/alm_current/nc_current_block/information`, `isConnected`, `Close`, `Dispose`,
  kurucu(`string`) ve `SeriesNo/MainBoardPlatformName/CncOption` imzaları **birebir aynı** → ajanın okuma
  kodu (`SyntecReader`) değişmedi; yalnız yüklenen DLL'in adı değişir (`--model` / klasörden).
- 22B yerel DLL'leri (OCApi/OCUser) yalnız sistem DLL'lerine bağlı: **Visual C++ 2005 gerekmiyor** (11B'de gerekiyordu).
- İki paketin yerel DLL'leri **aynı adı taşır** → aynı süreçte yüklenemez → **model başına ayrı ajan süreci**,
  kendi paketinin klasöründen (`agent\` = 11TB, `agent22\` = 22TB); ajan `--model` ile yalnız kendi modelindeki
  tezgahları backend'den alır (`/api/agent/machines?driver=&model=`).

**22B PC Simulator'da (`C:\Users\akcay\simtest22`, kısa yol; `cnc.bat` ile CncMon32, sonra Bin'den `OCAPIServer.exe`
elle):** kimlik `CncType 22B`, NC sürüm `10.118.88.26`, `Seri Lathe`, 4 eksen (X,Y,Z,C), azami 6; 5 okuma
fonksiyonu çalıştı, `READ_nc_current_block` **-18** (11B ile aynı); ham değerler `Status=READY`, `Mode=AUTO`,
`Alarm/EMG=****` (11B sözlüğüyle aynı). Ajan (`--model 22TB`) + gerçek backend + dashboard uçtan uca: 38 okuma = 38
gönderim, 0 düşen, çıkış kodu 0, kapanışta açık bağlantı 0, dashboard'da `SYNTEC 22B · 10.118.88T`, durum IDLE.

(Gerçek tornada okuma + FTP okuma sonradan doğrulandı, yukarıya bakın.) **22TB'de program GÖNDERME 2026-10-30'da AÇILDI**
(`config/drivers.json` → `models[22TB].fileTransfer.sendEnabled = true`, kullanıcı kararı — **FTP'de yazma gerçek 22TB'de
hâlâ hiç denenmedi**; kullanıcı kendi yeni/izole bir test klasöründe, mevcut müşteri klasörlerine dokunmadan, kontrollü
ilk denemeyi kendisi yapacak). **Silme (`deleteEnabled`) ayrıca ve hâlâ kapalı.** Bu, 22TB kapısından geçen HER yazma
yolunu açar — tek program gönderme, yeni klasör açma (`MKD`) VE **toplu gönderme** (ezerek yazan, bkz. aşağıdaki "Toplu
gönderme"); hiçbiri 22TB'de daha önce denenmedi. İlk gerçek sonuç bu bölüme ve §10'a işlenmeli; sorun çıkarsa
`config/drivers.json`'da `sendEnabled` yeniden `false` yapılabilir. Tarama (salt okunur) ve okuma zaten açıktı.

### ✅ İkinci gerçek tezgahta doğrulandı — 2026-10-06, 192.168.88.98

Aynı PC, kablo, DLL'ler ve probe ile **60 sn'de 52 örnek, hiç takılma**: ort. 1,16 sn
aralık, `Status=START`/`Mode=AUTO`→`RUNNING`, 2000 rpm, parça 1402→1405 (toplam 18042→
18045), `CycleTime` 21→26→1. Yani kod/DLL/PC/kablo/ağ sağlam; aşağıdaki sorun **yalnızca
ilk tornaya (M9L4379, .99) özgü**.

### ✅ Ajan + backend + dashboard uçtan uca — 2026-10-06, 192.168.88.98 (CNC-08, seri M4L0007)

Fabrika numarası **8** (envanterde `CNC-08`). Paketlenmiş ajan 0.1.5 (`--host 192.168.88.98
--machine-id CNC-08`, 4 dk): kimlik alanları tam (11B, NcSurum 10.116.54.19, 6 eksen),
tornaya **tam 4 TCP (1 oturum)**, ~1,2 sn/okuma, 198 okuma = 198 gönderim, 0 düşen,
`--duration` sonunda çıkış kodu 0 ve bağlantılar düzgün kapandı. Dashboard: `RUNNING`,
mil/ilerleme/parça/süre alanları doğru, `START`→`RUNNING` eşlemesi `/api/health`'te.
Ajan durunca zaman şeridi `NO_DATA` (OFF değil) oldu. Backend 40 sn kapatılıp açılınca
ajan çökmedi, tamponladı ve tamponu geri yükledi.

**Bilinen eksik:** backend olay zamanını mesajın `ts`'inden değil geliş anından alır
(`store.js ingest`); tampon geri yüklense bile o aralık zaman şeridinde `NO_DATA` kalır
ve kapsama düşer (örnekler kayıtlı ama durum aralığı geç kalır).

### ⚠️ ÇÖZÜLMEMİŞ — ilk tornada (M9L4379, 192.168.88.99) oturum takılıyor (2026-10-06)

Aynı tornada (192.168.88.99, 10.116.54S) **18 Eylül'de 104 örnek alınmıştı; 6 Ekim'de
hem probe hem ajan 3–6 çağrıdan sonra takılıyor**:
- Bağlantı kuruluyor (`isConnected` true), ama kontrolcü çekirdeğinden gelen kimlik
  alanları **boş** (`CncType`, `NcSurum`, `EksenSayisi`; bazen `SeriesNo` da). İlk
  çağrılar yarım/varsayılan değer dönüyor, sonra bir çağrı **sonsuza dek bekliyor**
  (hangi fonksiyon olduğu fark etmiyor; fonksiyonlar tek tek ayrı oturumda 60–200 ms).
- **Elenenler (kanıtlı):** kod (18 Eylül'de çalışan probe aynı sonucu veriyor), PC
  (iki ayrı PC'de aynı), **simülatör** (aynı probe PC Simulator'a karşı 40 sn / 39 örnek
  sorunsuz, kimlik tam), Visual C++ (yüklü), ağ (ping, 1472 B DF, tam dubleks, 4 port
  açık), **güvenlik duvarı (tamamen kapalıyken de takıldı)**, eski oturumlar (torna
  yeniden başlatıldı), `SYSTEM` hesabı (yönetici kullanıcıyla da takıldı). Ajanın
  dinleme soketi yok → "geri kanal 5568/5570" teorisi zayıf.
- **Ek bulgu:** torna **üretim yaparken** (parça sayacı artıyor: 808 → 863) API
  `Status=NOTREADY`, `Mode=NULL` döndürüyor, ActSpindle/ActFeed 0, kimlik boş; sayaçlar
  (parça, güç süresi) gerçek. Yani sunucu çekirdekle **yarım eşleşmiş**. Ayrıca probe
  `Ctrl+C` ile ölmüyor (native iş parçacıkları ağ beklemesinde kilitli): `Stop-Process -Force`.
  **Not:** `SyntecReader.DurumEsle` `Contains("READY")` ile baktığı için `NOTREADY`
  `IDLE`'a sessizce eşleniyordu; düzeltildi (`NOT…` ile başlayan değer tanımsız sayılır:
  `BilinmeyenDurum`'a yazılır, loga ve `controller.rawStatus`'a düşer, durum yine IDLE).
  0.1.6 paketinde (paketlenen ajanda eşleme doğrudan denendi).
- **Elenen hipotezler (ek):** "sunucu açılışta başlıyor" (18 Eylül'de de `Start server
  while boot` açıktı), "torna boşta" (üretim yapıyor: HMI `Auto`+`Busy`, iki kanalda da
  program çalışıyor), "torna hazır değil", **"HMI ayar sayfasındayken API veri vermiyor"**
  (ana ekrana (F1 Coord.) geçince de aynı: örnek yok, `SeriesNo` bile boş).
- **Gidiş kötüleşiyor** (denemeler arttıkça): 6 → 2 → 1 → 0 örnek, sonra kimlik
  aşamasında takılma, sonra `SeriesNo` boş. Torna yeniden başlatıldıktan sonraki İLK oturum
  da 1 örnekle takıldı, yani yalnızca "bizim oturumlarımız sunucuyu bozuyor" değil. Her
  başarısız deneme tornayı daha fazla yoruyor olabilir: gereksiz yere tekrarlama.
- **Torna ekranındaki `Dipole Log` boş (beyaz)** — oradan kanıt alınamıyor. Tornanın
  FTP'si (21, anonim) açık AMA kökü yalnızca `DiskA\OpenCNC\NcFiles` (NC program
  klasörleri); `DiskC`/`DiskA` geçişi reddediliyor → sunucu günlüğü FTP'den okunamaz.
- **Kablo elendi:** 3000 ardışık 1400 B ping 2999 cevap, ort. 0,58 ms, kart hata sayaçları 0.
- **Sıradaki:** tornanın günlüklerini FTP'den okumak; ARIX/Syntec'e rapor (simülatör
  tamam, torna 10.116.54S bağlanıyor ama yarım veri + takılma).
- Teşhis araçları: `syntec-probe` (kontrol), ajanın `--log`'u. Ajan artık takılan çağrıyı
  zaman aşımıyla yakalar ve `Status` boşsa sahte IDLE yaymaz (0.1.5'ten beri paketli).

**Kural:** Tanınmayan ham değer **sessizce eşlenmez**. `SyntecReader.DurumEsle`
onu `BilinmeyenDurum`'a yazar, ajan loga basar, ham değer her mesajda
`controller.rawStatus` olarak taşınır ve dashboard'da "Kontrolcüden gelen ham
değerler" bölümünde görünür. Böylece eşleme **makineye gitmeden** doğrulanır.

### 🆕 FANUC/FOCAS ailesi — NIDEC TAKISAWA ST-366 gelmeden ÖNCE masa başı araştırma (2026-12-11, henüz GERÇEK donanım/DLL yok)

> **GÜNCELLEME (2026-12-21): makine FİİLEN GELDİ, artık CNC-09 (bkz. §1 ve §6 "CNC-09 envantere eklendi").**
> Aşağıdaki araştırmanın (SDK/lisans durumu YOK, `FocasReader.cs`/`tools/focas-probe` DERLENDİ ama gerçek
> donanımda hiç çalıştırılmadı, ladder99'un resmi olmayan DLL'leri installer'a ASLA girmeyecek) **TEK SATIRI
> GEÇERSİZ OLMADI** — makinenin fiziksel varlığı SDK'yı/lisansı hazır etmedi. Sıradaki somut adım hâlâ aynı:
> Ethernet bağlanıp gerçek bir IP alınınca `tools/focas-probe/focas-probe.exe --host <ip> --seconds 60` ile
> ilk, dikkatli bağlantı/kimlik testi (§3'ün sonundaki "Sıradaki adım" notuna bakın). Bu oturumda yapılan,
> yalnızca makineyi **envantere** (dinamik olarak, hiçbir ekran koduna dokunmadan) eklemekti — telemetri/ajan
> tarafı HİÇBİR ŞEKİLDE değişmedi.

Fabrikaya **yeni bir tezgah** geliyor: **NIDEC TAKISAWA ST-366** (Swiss-type/kayar otomat torna, çift mil —
ana mil + alt mil, 220mm/çevrim, 6000 rpm; satıcının "Technology Agreement" teknik dokümanından —
`NIDEC TAKISAWA ST-366 CNC Swiss lathe FANUC specification-eng_v1.pdf`, kullanıcının Downloads'unda).
**Kontrolcü: FANUC Oi-TF Plus** — ilk kez **Syntec DIŞINDA** bir marka. Mimari bunu baştan öngörmüştü
(§2 "Yarın bir Fanuc tezgah gelirse FOCAS ajanı yazılır, backend'de tek satır değişmez") ve
`config/drivers.json`'da zaten bir **`focas`** kaydı var (`status: "planned"`, `defaultPort: 8193`,
`controllers: ["0i","30i","31i","32i"]`) — bu araştırma o yer tutucuyu dolduruyor. **Tezgah henüz sahada
değil; aşağıdakilerin HİÇBİRİ gerçek donanımda denenmedi, hepsi web araştırması + resmi olmayan ikincil
kaynaklardan** (Syntec'in ilk araştırma evresiyle AYNI temkinli ilke: "✅ doğrulandı" yalnız gerçek tezgahta
ölçülünce yazılır).

**✅ (web araştırmasıyla) makul güvenle bilinen:**
- **Protokol: FANUC FOCAS2, Ethernet üzerinden, varsayılan TCP port 8193** (çoğu kaynak bunu doğruluyor;
  bir kaynak 5001-65535 aralığının da yapılandırılabilir olduğunu söylüyor — kontrolcünün kendi Ethernet
  parametrelerinden ayarlanıyor, Syntec'in sabit 4 portuyla (5566/5568/5570/5572) birebir aynı KAVRAM, farklı
  sayı).
- **Gereken native DLL'ler: `FWLIB32.DLL`** (CNC/PMC veri penceresi kütüphanesi — asıl okuma fonksiyonları
  burada) **+ `FWLIBE1.DLL`** (TCP/IP iletişim katmanı). Bu, Syntec'teki **birebir aynı mimari desen**:
  yönetilen bir sarmalayıcı, çalışma anında yanındaki native DLL'leri yüklüyor — ajanımızın MEVCUT "DLL'leri
  kendi klasöründen yükle" yaklaşımı (bkz. §4) muhtemelen DEĞİŞİKLİK GEREKTİRMEDEN FOCAS'a da uyarlanabilir.
  64-bit sürümleri de var (`FWLIB64.DLL`/`FWLIBE64.DLL`) ama projedeki ajan **x86** (/platform:x86) olduğu için
  32-bit sürüm hedeflenmeli — Syntec'teki AYNI `BadImageFormatException` tuzağı burada da geçerli olabilir.
- **Açık kaynak, GERÇEKTEN ÇALIŞAN bir referans bulundu:** [ladder99/fanuc-driver](https://github.com/Ladder99/fanuc-driver)
  (Apache-2.0, C#/.NET, "Configurable Fanuc Focas data collector"). **`overview.md`'de doğrudan "Fanuc 0i-TF
  production output" örneği var** — yani bu TAM kontrolcü ailesi (0i-TF, bizim makinemizle AYNI) bu açık kaynak
  projede zaten fiilen çalıştırılmış/görüntülenmiş. Veri kategorileri: `MachineInfo`, `Alarms`, `Messages`,
  `StateData` (durum/alarm), `ToolData`, `ProductionData` (üretim sayacı — **"bir alt küme NC modelde desteklenir"
  diye işaretli**, Syntec'teki `READ_nc_current_block` → `-18` ile AYNI risk sınıfı), `GCodeData` (`block_counter`
  "tüm NC modellerde desteklenmiyor" diye işaretli), `AxisData`, `SpindleData`, `Macro` (özel makro değişkeni
  okuma — FANUC'un kendi "PARÇA SAYACI 1/2" makro değişkenleri `#3901`/`#3902`, parametre 6700-6711 ile
  etkinleştirilen Macro B seçeneğine bağlı — muhtemelen gerçek parça sayısı buradan okunacak, `ProductionData`
  DEĞİL), `Pmc`. Örnek yapılandırmada `ip`/`port: 8193`/`sweep_ms: 1000` var — Syntec'teki polling aralığımızla
  (1000 ms) AYNI mertebe. **DÜZELTME (2026-12-11, kullanıcı buldu, ben ilk turda YANLIŞ klasöre bakmıştım):**
  DLL'ler `dependencies/` klasöründe DEĞİL ama depo köküne yakın **`fanuc/`** klasöründe GERÇEKTEN duruyor —
  `Fwlib32.dll` (634 KB, gerçek bir derlenmiş Windows DLL'i büyüklüğünde, sahte/stub değil), `Fwlib64.dll`,
  `fwlibe1.dll`/`fwlibe64.dll` (TCP/IP katmanı), ve model başına onlarca ek DLL (`fwlib0iD.dll`, `fwlib30i.dll`…)
  + Linux `.so` sürümleri, hepsi aynı klasörde. **`fwlib.cs`** (550 KB, 11.421 satır) de orada — başlığında
  **"Copyright (C) 2002-2011 by FANUC CORPORATION"** yazıyor, yani bu FANUC'un KENDİ resmi C# API sarmalayıcı
  kodu. **Ama bu, lisans durumunu DEĞİŞTİRMİYOR, tam tersine netleştiriyor:** deponun kendi `license.md`'si
  (Apache-2.0) yalnızca projenin KENDİ kodunu kapsıyor; FANUC'un telif hakkı bulunan bu DLL'leri/kodu üçüncü bir
  tarafın (bu açık kaynak proje) FANUC'un izniyle mi yoksa izinsiz mi dağıttığı HİÇBİR YERDE açıkça belirtilmiyor
  — tam da internet forumlarındaki "ücretsiz bulduk ama lisansı belirsiz" uyarısının somut örneği. **Teknik
  olarak DLL'lere buradan erişilebiliyor**, ama bu resmi/kurumsal bir dağıtım kanalı DEĞİL.
- **Genel web kaynaklarından (FANUC resmi sayfası + bayi/entegratör dokümanları, tek tek doğrulanmamış):**
  `cnc_rdspeed` (besleme + mil hızı, `dataType -1` ikisini birden verir), `cnc_rdprgnum` (seçili program O
  numarası), `cnc_statinfo`/`cnc_statinfo2` (otomatik mod, çalışma durumu, alarm, acil stop — ikinci sürüm daha
  kapsamlı), `cnc_rdseqnum` (çalışan satırın sıra numarası), `cnc_exeprgname` (çalışan programın tam yolu).

**❌/⚠️ henüz ÇÖZÜLMEMİŞ, makine gelmeden önce üzerinde durulması gereken riskler:**
- **Lisanslama — EN KRİTİK açık soru, ve Syntec'teki gibi "DLL'yi bul/kopyala" YOLU YOK (2026-12-11, araştırmayla
  netleşti).** Syntec'te DLL'ler makinenin kendi yazılım paketiyle birlikte geldi ("paketlediğimiz için sabit" —
  §4) çünkü **Syntec'in kontrolcüsü PC tabanlı** (torna, Windows CE/PC donanımını içeride çalıştırıyor, RemoteAPI
  DLL'leri o PC'nin kendi yazılım paketinin İÇİNDE duruyordu — bize yalnızca o paketi bulup kopyalamak kaldı).
  **FANUC Oi-TF Plus MİMARİ OLARAK FARKLI: kendi kapalı donanımında çalışan, ayrı bir CNC ünitesi** — makinenin
  üzerinde "bulunacak" bir PC yazılım paketi YOK. FOCAS2 (`FWLIB32.DLL`+`FWLIBE1.DLL`), kontrolcüye Ethernet
  üzerinden bağlanacak **harici bir PC'nin** kullandığı, FANUC'un AYRICA sattığı bir SDK — doğası gereği makinenin
  kendisinde bulunmuyor. **[ladder99/fanuc-driver](https://github.com/Ladder99/fanuc-driver) deposunun `fanuc/`
  klasöründe DLL'ler GERÇEKTEN var** (yukarıdaki düzeltmeye bakın: `Fwlib32.dll` 634 KB, `fwlibe1.dll`, FANUC'un
  kendi telif başlıklı `fwlib.cs`'si) — yani **teknik olarak erişilebilir**, ama bu FANUC'un resmi dağıtım kanalı
  değil, üçüncü bir açık kaynak projenin FANUC'un izniyle mi izinsiz mi barındırdığı belirsiz bir kopyası.
  İnternet forumlarında da "ücretsiz bulduk" diyenler var, aynı belirsizlikle. **Resmi satış kanalı FANUC'un
  kendisi ya da bir bayi** (FANUC America sayfası "bize ulaşın" diyor, bir forum gönderisinde ürün kodu
  `A02B-0207-K737` geçiyor) — **bu projenin "depoya koyma, izinsiz kaynaktan alma" kuralı (Syntec DLL'leriyle
  aynı) burada DAHA DA SIKI uygulanmalı**: üretim kurulumuna (gerçek fabrika PC'sine) bu kaynaktan alınan bir
  DLL ASLA konmaz. Geliştirme/deneme aşamasında (makine henüz gelmeden kod/mantık üzerinde çalışmak için) bu
  kaynağı kullanıp kullanmama kararı kullanıcıya/şirkete ait — bilgiyi önden, net bir şekilde vermek bize düşer.
  **En umut verici/pratik ilk adres FANUC'un kendisi değil, TAKISAWA (makine üreticisi/satıcısı) olabilir:**
  makine tezgahı üreticileri (OEM'ler) genelde kendi müşterilerine entegrasyon için FOCAS2/PCDK dağıtma hakkına
  sahip oluyor — teknik anlaşma belgesinde "CNC system operation/programming manual (Digital version)" zaten
  teslimat kapsamında, FOCAS SDK'sının da aynı kanaldan, ayrı bir kalem olarak istenip istenemeyeceği
  SORULMALI (FANUC Türkiye bayisiyle doğrudan görüşmek ikinci bir yol).
- **Ethernet donanımı:** Oi-TF Plus'ın **gömülü Ethernet portu** (CD38A konektörü, ek kart gerekmez) mi yoksa
  **isteğe bağlı "Fast Ethernet Board"** (CD38R) mi kullandığı TEK bir kaynaktan doğrulanamadı (genel 0i-F Plus
  ailesi dokümanları ikisini de farklı bağlamlarda gösteriyor). Makine siparişi/opsiyon listesi netleşince ya da
  FANUC bayisine sorulunca kesinleşmeli — Syntec'teki "Start server while boot" AÇIK olmalı kuralının benzeri bir
  kontrolcü-tarafı ayar/parametre burada da muhtemelen var (henüz hangi parametre olduğu bilinmiyor).
  **Teknik anlaşma belgesinde (Downloads'taki PDF) Ethernet/FOCAS/haberleşme seçeneği HİÇ GEÇMİYOR** — bu,
  siparişe açıkça EKLENMESİ gereken bir kalem olabilir, satıcıyla netleştirilmeli.
  Oi-TF Plus'ta donanım değil, Ethernet üzerinden konfigüre edilmesi gereken yalnızca FANUC tarafı bir bootstrap seçeneği olabilir — bu da doğrulanmadı.
- **Parça sayacı güvenilirliği bilinmiyor** (yukarıdaki `ProductionData`/"alt küme NC model" notu) — gerçek
  tezgahta hem `ProductionData` fonksiyonu hem makro değişkeni (`#3901`/`#3902`) yolu denenip hangisinin
  (varsa) çalıştığı görülmeli; Syntec'teki `GerekenParca`/`ToplamParca` ayrımıyla AYNI dikkat gerekir.
  Program adı/satır takibi de benzer şekilde (`cnc_rdseqnum`/`cnc_exeprgname` var ama Syntec'teki
  `READ_nc_current_block` -18 gibi bir "desteklenmiyor" sürprizi burada da çıkabilir — ayrıca test edilmeli).
- **Eşzamanlı oturum sınırı bilinmiyor.** Syntec'in "sunucu başına en fazla 4 oturum" kısıtı bu projenin en çok
  zaman kaybettiren bulgularından biriydi (§3 "Syntec API sunucusunun oturum kuralları"); FOCAS için aynı türde
  bir sınır olup olmadığı hiçbir kaynakta doğrulanmadı — gerçek tezgahla ilk denemelerde TEMKİNLİ davranılmalı
  (tek ajan + tek probe aracı aynı anda açık tutulmamalı, Syntec'teki kuralın aynısı önleyici olarak uygulanmalı).
- **FTP/dosya aktarımı FOCAS'ta YOK** — FANUC'un kendi program aktarım yolu farklıdır (DNC/`cnc_upload`/
  `cnc_download` tarzı fonksiyonlar, FOCAS2 kütüphanesinin kendi içinde; Syntec'teki ayrı FTP sunucusu kavramı
  burada uygulanmaz) — bu proje için şimdilik GEREKMİYOR (§2'deki "program kütüphanesi" FTP'si yalnız Syntec
  tezgahları hedefliyor; FOCAS tezgahında program aktarımı kapsam dışı, yalnız telemetri okuma hedefleniyor).

**Mimari sonuç (değişiklik gerektirmiyor, yalnız doğruluyor):** Backend/dashboard **hiçbir şey bilmeyecek** —
yeni bir "focas-agent" (muhtemelen `tools/syntec-agent` ile AYNI iskelet: C#, .NET 4.0, x86, kendi klasöründen
native DLL yükler, `shared/schema.js`'teki normalize sözleşmeyi (status/spindle/feed/program/partCount/...)
üretip `/api/ingest`'e POST eder) `config/drivers.json`'daki `focas` kaydını `"experimental"`a çevirir, backend'de
TEK SATIR değişmez. `ornek-veri/`, `tools/syntec-probe` desenleri (önce tek seferlik bir "focas-probe" ile
bağlantı/alanları doğrula, SONRA tam ajanı yaz) burada da izlenmeli.

### 🚨 KULLANICI KARARI (2026-12-11): geliştirme için ladder99'un DLL'leri kullanılacak, installer'a ASLA girmeyecek

Kullanıcı kararı: makine gelmeden kodun/mantığın üzerinde çalışmak için [ladder99/fanuc-driver](https://github.com/Ladder99/fanuc-driver)'ın
`fanuc/` klasöründeki DLL'ler (yukarıdaki "resmi olmayan kaynak" uyarısına rağmen) **geliştirme/deneme amaçlı**
kullanılacak. **Ama bu DLL'ler `installer/build-installer.ps1`'in ürettiği Setup.exe'ye KESİNLİKLE GİRMEYECEK** —
gerçek makine gelip gerçek donanımda test edilene VE resmi bir SDK kopyası (TAKISAWA/FANUC bayisi) temin edilene
kadar. **Her yeni oturum bunu bilmeli:** `tools/focas-agent/` (henüz oluşturulmadı) altına konacak DLL'ler zaten
`.gitignore`'daki genel `*.dll` kuralıyla depoya girmiyor (Syntec'le aynı), ama bu YETMEZ — `build-installer.ps1`
hiçbir zaman `-SyntecBin`/`-SyntecBin22` gibi bir `-FocasBin` parametresiyle bu klasörü otomatik keşfedip
pakete KATMAMALI, bir focas-agent yazılınca bile (DLL'ler resmi kaynaktan gelene kadar). Setup.exe'ye FOCAS
desteği eklemek, bu projenin "önce resmi kanaldan DLL temin et" adımı tamamlanmadan **bilinçli olarak ERTELENİR.**

**Sıradaki somut adımlar (makine gelmeden önce yapılabilir):**
1. FANUC'un Türkiye bayisi ya da TAKISAWA'nın satış/teknik temsilcisiyle **FOCAS2 SDK'sını (FWLIB32.DLL +
   FWLIBE1.DLL) nasıl/nereden temin edeceğimizi ve maliyetini** netleştir — üretim kurulumu için gereken
   RESMİ kopya bu (geliştirme ladder99'un DLL'leriyle sürdürülüyor, ama üretime bu ASLA girmeyecek).
2. Aynı görüşmede **Ethernet seçeneğinin (gömülü mü, ek kart mı) ve kontrolcü tarafı etkinleştirme adımının**
   (Syntec'teki "Start server while boot" benzeri) ne olduğunu sor; makine siparişine/kurulumuna eklenmesi
   gereken bir kalem varsa şimdiden ekletilsin.
3. **Geliştirme için `fanuc/` klasöründen üç dosya indirildi (2026-12-11, YAPILDI):**
   `Fwlib32.dll`, `fwlibe1.dll`, `fwlib.cs` — yalnız bunlar; `Fwlib64.dll`/model-özel DLL'ler (`fwlib0iD.dll`,
   `fwlib30i.dll`…)/Linux `.so` dosyaları/deponun kendi `Program.cs`/`FanucMachine.cs`/`collectors`/`handlers`/
   `strategies` mimarisi GEREKMİYOR (ajan **x86**/.NET 4.0 hedefliyor — Syntec'teki AYNI tek-platform kararı;
   kendi okuma mantığımızı `SyntecReader.cs` deseniyle YAZACAĞIZ, ladder99'un kendi driver mimarisini KOPYALAMIYORUZ,
   yalnız FANUC'un native DLL'i + düşük seviye P/Invoke tanımlarını — `fwlib.cs` — alıyoruz). Üçü de MZ/gerçek boyutlu
   dosyalar olarak (sahte/HTML hata sayfası değil) doğrulanıp **`tools/focas-agent/vendor/`**'a kondu; bu klasör
   `.gitignore`'a özel olarak eklendi (`*.dll` zaten DLL'leri kapsıyor, ama `fwlib.cs` bir metin dosyası olduğu
   için klasörün TAMAMI ayrıca kapatıldı — FANUC'un telif hakkı olan kaynağı git geçmişine hiç girmeyecek).
4. DLL'ler elimize geçince: `tools/focas-probe` (syntec-probe'un eşdeğeri) ile önce yalnız bağlantı + kimlik +
   birkaç okuma alanını (spindle, program no, durum) doğrula; parça sayacı ve oturum sınırını BU AŞAMADA,
   dikkatli/tek bağlantıyla test et.

### `fwlib.cs` incelendi (2026-12-11) — gerçek FOCAS fonksiyon imzaları DOĞRULANDI (hâlâ gerçek donanımda değil)

Üç dosya indirildikten sonra `fwlib.cs`'teki **801 `[DllImport]`** tanımının tamamı tarandı. Aşağıdakiler artık
"web araştırmasından tahmin" değil, **FANUC'un kendi C# sarmalayıcı kaynağından okunarak doğrulandı** (yine de
gerçek donanıma hiç bağlanılmadı — imzaların VAR OLDUĞU kesin, davranışları/dönüş değerleri DEĞİL):

- **Bağlantı** (Syntec'in `Connect()`/`Close()`'una karşılık): `cnc_allclibhndl3(object ip, ushort port, int timeout,
  out ushort handle)` — Ethernet üzerinden bağlan; `cnc_freelibhndl(handle)` — kapat. Beklenen DLL adı kod içinde
  sabit **`FWLIB32.dll`** (x86 derleme; `WIN64` tanımlıysa `FWLIB64.dll`) — bizim `Fwlib32.dll` dosyamızla Windows'ta
  büyük/küçük harf önemsiz eşleşir.
- **Kimlik** (Syntec'in `SeriesNo`/`NcSurum`/`EksenSayisi`'ne karşılık): `cnc_sysinfo(handle, out ODBSYS)` →
  `max_axis`, `cnc_type`, `mt_type` (muhtemelen M=freze/T=torna), `series`, `version`, `axes`.
- **Durum** (Syntec'in `Status`/`Mode`'una karşılık): `cnc_statinfo(handle, out ODBST)` → `run` (çalışma durumu),
  `aut` (mod), `motion`, `mstb`, `emergency`, `alarm`, `edit`, `tmmode`. **Bu alanların sayısal kodları (ör. `run`'da
  STOP/HOLD/STRT) `fwlib.cs`'te YAZILI DEĞİL** — FOCAS'ın genel dokümantasyonundan bilinen bir sözleşme, bu dosyadan
  doğrulanmadı; Syntec'teki `DurumEsle`/"Kontrolcüden gelen ham değerler" ilkesiyle AYNI şekilde gerçek tezgahta
  ham değer yakalanıp eşlenmeli.
- **Hız** (Syntec'in `ActSpindle`/`ActFeed`'ine karşılık): `cnc_rdspeed(handle, -1, out ODBSPEED)` → `.actf`
  (ilerleme), `.acts` (mil devri), her biri `SPEEDELM{data, dec, unit, disp, name, suff}`.
- **Program/satır** (Syntec'in `MainProg`/`CurProg`'una karşılık): `cnc_rdprgnum(handle, out ODBPRO)` → `.data`
  (çalışan program no), `.mdata` (ana program no); `cnc_exeprgname(handle, out ODBEXEPRG)` → `.name` (36 karakter),
  `.o_num`; `cnc_rdseqnum(handle, out ODBSEQ)` → `.data` (çalışan satır/sıra no — Syntec'te `-18` ile desteklenmeyen
  `READ_nc_current_block`'un FOCAS karşılığı, burada **gerçekten bir fonksiyon olarak var**; destekleniyor mu
  gerçek tornada denenmeli).
- **Parça sayacı — DEDİKE bir fonksiyon YOK, iki aday yol var:** 801 fonksiyonun hepsi tarandı; `cnc_rdcount`/
  `cnc_wrcountr`/`cnc_clrcntinfo` adları "sayaç" gibi duruyor ama yorumları **takım ömrü sayacı** (tool life
  counter) olduğunu açıkça söylüyor — üretim/parça sayacıyla ilgisi yok. Yani Syntec'in `READ_part_count`'u gibi
  doğrudan bir "parça sayısı" fonksiyonu FOCAS2'de yok; iki gerçek aday (ikisi de var olan, çağrılabilir
  fonksiyonlar, hangisinin gerçek tezgahta dolu geleceği bilinmiyor):
  1. **`cnc_rdmacro(handle, datanoFirst, datanoLast, out ODBM)`** → `ODBM.mcr_val` (ham tam sayı) + `ODBM.dec_val`
     (ondalık basamak) — makro değişkeni (`#3901`/`#3902`) buradan okunur; makine parametresi 6700-6711'de
     "Macro B" seçeneği açık mı bilinmiyor.
  2. **`pmc_rdpmcrng`** — sayaç PLC (PMC) tarafında bir rölede tutuluyorsa buradan okunur (PMC veri penceresi
     fonksiyonları, `pmc_rdpmcrng`/`pmc_rdkpm`/`pmc_rdcntldata` gibi onlarca `pmc_*` fonksiyonu da dosyada var).
- **Hata kodları:** `Focas.focas_ret` enum'u (`EW_OK`, `EW_PROTOCOL=-17`…) — Syntec'in sayısal hata kodlarına
  (ör. `-18` "Not supported") karşılık gelen kendi sözleşmesi.

**Sonuç:** masa başı araştırmanın güven seviyesi "web'de böyle deniyor"dan "FANUC'un kendi kaynak kodunda bu
imza gerçekten var"a yükseldi — ama hâlâ **hiçbiri gerçek donanımda denenmedi**; davranış/dönüş değeri/parça
sayacının hangi yoldan geleceği gerçek makine gelmeden kesinleşmeyecek.

### `FocasReader.cs` iskeleti yazıldı ve DERLENDİ (2026-12-11) — hâlâ gerçek donanımda ÇALIŞTIRILMADI

`tools/focas-agent/FocasReader.cs` — `SyntecReader.cs` ile AYNI ilke (durum/alan eşlemesi yalnızca burada,
probe ve ajan ikisi de bu dosyayı derler). Mimari olarak Syntec'ten **FARKLI**: Syntec'in istemcisi çalışma
anında `Assembly.LoadFrom` ile yüklenip **yansımayla** çağrılıyordu (11TB/22TB iki ayrı paket arasında seçim
gerektiği için); FOCAS'ta böyle bir seçim yok — `vendor/fwlib.cs`'teki FANUC'un resmi C# sarmalayıcısı
(`l99.driver.fanuc.Focas` sınıfı, `NativeFocas` takma adıyla) **derleme anında** projeye dahil edilip
**doğrudan/tipli** çağrılıyor, yansımaya gerek yok.

- **Kapsar:** `Baglan`/`Kapat`/`BaglantiVar` (`cnc_allclibhndl3`/`cnc_freelibhndl`), `Kimlik` (`cnc_sysinfo`),
  `Oku` (`cnc_statinfo`, `cnc_rdspeed`, `cnc_rdprgnum`, `cnc_exeprgname`, `cnc_rdseqnum`, + makro değişkeni
  `#3901`/`#3902` denemesi), `Cagir` (SyntecReader'ın yansıma tabanlı `Cagir`'ının tipli/`Func<short>` karşılığı),
  `DurumEsle`, `TelemetriJson` (`shared/schema.js` sözleşmesiyle aynı alan adları, `source:"focas"`).
- **Bilerek `null` bırakılan alanlar** (gerçek tezgahta doğrulanmadan uydurulmadı, CLAUDE.md §7 "okunamayan alan
  null" kuralı): `spindleOverridePct`/`feedOverridePct` (FOCAS'ta ayrı bir override-yüzdesi fonksiyonu bu
  taramada bulunamadı), `cycleTimeSec`/`cuttingTimeSec`/`powerOnTimeSec`/`workTimeSec` (`cnc_rdtimer` var ama
  hangi `kind` parametresinin hangi süreyi verdiği dosyadan anlaşılmıyor), `mode`/`block`.
- **`DurumEsle`de kullanılan `run`/`emergency`/`alarm` sayısal eşik değerleri FOCAS'ın GENEL dokümantasyonundan
  bilinen bir varsayım** (`run`: 0=\*\*\*\* 1=STOP 2=HOLD 3=STRT 4=MSTR) — `fwlib.cs`'te bu kodların anlamı
  YAZILI DEĞİL, bu projede hiç test edilmedi; Syntec'teki "tanınmayan ham değer sessizce eşlenmez" ilkesiyle aynı,
  bilinmeyen `run` kodu `BilinmeyenDurum`'a yazılır.
- **`tools/focas-agent/build.bat`** (Syntec'in `build.bat`'ıyla aynı desen, `/platform:x86`, `csc.exe v4.0.30319`):
  `vendor\fwlib.cs` yoksa açık hata verir (Syntec DLL'lerinin depoda olmamasıyla AYNI "bu BEKLENEN davranış"
  kuralı). **Bu makinede gerçekten çalıştırıldı ve `FocasReader.cs` + `vendor\fwlib.cs` İLK denemede derlendi**
  (`/target:library`, henüz bir `Main`/ajan programı yok — `focas-agent-dev.dll` yalnız derleme doğrulaması,
  çalıştırılacak bir ajan değil); `vendor/fwlib.cs`'in kendi iki zararsız uyarısı (`CS1692`, üçüncü taraf kodunda)
  dışında hata yok.
- **HİÇBİRİ gerçek donanımda ÇALIŞTIRILMADI** (makine henüz sahada değil) — yalnız DERLENDİĞİ doğrulandı.

### `tools/focas-agent/Agent.cs` yazıldı — ASIL sürekli çalışan ajan artık VAR (2026-12-21, kullanıcı: "önce ajanı yaz, hazır olsun")

Bugüne kadar `tools/focas-agent/`de yalnızca **okuma kütüphanesi** (`FocasReader.cs`, yukarıdaki madde) ve
**tek seferlik teşhis aracı** (`tools/focas-probe`) vardı — `build.bat`'ın kendi yorumu bile "henüz Program.cs/
Main yok" diyordu. CNC-09 fiilen fabrikaya geldikten sonra (bkz. §1, §6 "CNC-09 envantere eklendi") kullanıcı,
Ethernet/IP işi hallolmadan ÖNCE asıl sürekli-çalışan ajanın hazır olmasını istedi (`tools/syntec-probe`/
`tools/focas-probe`'un önceden, gerçek donanım beklenmeden yazılmasıyla AYNI, bu projenin kendi yerleşik deseni).

- **`tools/focas-agent/Agent.cs`** — `tools/syntec-agent/Agent.cs`'in BÜYÜK ÖLÇÜDE AYNI iskeleti (tezgah başına
  iş parçacığı, tampon+yeniden deneme, backend'e POST, `--log` dosya döndürme, Ctrl+C'de düzgün kapanma,
  `TerminateProcess` ile sert çıkış), **FOCAS'a özgü bilinçli sadeleştirmelerle**:
  - **Model/DLL seçimi YOK** — Syntec'in 11TB/22TB ayrımının FOCAS karşılığı yok; `Fwlib32.dll`/`fwlibe1.dll`
    **derleme anında statik bağlanıyor** (FocasReader.cs zaten böyle), `--model`/`--dll`/`NativeKontrol`'un hiçbiri
    gerekmiyor — ajan yalnızca bu iki DLL'in **kendi klasöründe** olmasını istiyor (`build.bat`'ın kopyalama
    adımı bunu sağlıyor).
  - **`Bekci.cs` (gözetmen) HENÜZ YOK, bilinçli olarak eklenmedi** — Syntec'te bu, GERÇEK sahada yaşanan olaylardan
    (4'ten fazla oturum, "hepsi birden takıldı" vb.) SONRA eklenmişti; FOCAS'ta tek makine var ve hiç saha
    deneyimi yok — erken bir gözetmen henüz var olmayan bir sorunu çözmeye çalışırdı. Gerekirse AYNI `Bekci.cs`
    deseni buraya taşınacak.
  - **Hem `Baglan()` hem `Oku()` bir zaman-aşımı sarmalayıcısından (`ZamanAsimliCagir`, yeni bir genel yardımcı)
    geçiyor** — Syntec'in agent'ı yalnızca `Oku()`'yu böyle korurdu (`Baglan`'da Syntec'in kendi bağlantı
    zaman aşımı yoktu); FOCAS'ta `cnc_allclibhndl3`'ün kendi `timeoutSaniye` parametresinin GERÇEKTEN saygı
    görüp görmediği bilinmediği için **ikisi de** aynı "native çağrı sonsuza dek takılabilir" korumasını aldı.
  - `MaksTakili` (3) sabiti duruyor ama Syntec'teki "sunucu başına en fazla 4 oturum" gerekçesinden DEĞİL — FOCAS'ın
    eşzamanlı oturum sınırı hâlâ bilinmiyor (§3), bu yalnızca terk edilen iş parçacıklarının sınırsız birikmesini
    önleyen genel bir temkin.
  - Tezgah listesi aynı 3 öncelik sırasını izliyor: `--host`/`--machine-id`/`--port` (ilk saha denemesi için) →
    `--machines <dosya>` → **varsayılan: backend'den `GET /api/agent/machines?driver=focas`** (model parametresi
    HİÇ gönderilmiyor — `agentMachines()`'da `model:null` zaten "süzülmez" demek, FOCAS'ın model kavramı yok).
- **`build.bat` güncellendi:** artık `/target:library` değil **`/target:exe`**, `Agent.cs + FocasReader.cs +
  vendor\fwlib.cs`'i derleyip **gerçek `focas-agent.exe`** üretiyor; `syntec-agent`/`focas-probe`'un `build.bat
  <klasör>` deseniyle AYNI şekilde, verilirse hedef klasöre exe + iki vendor DLL'ini birlikte kopyalıyor. Eski
  `focas-agent-dev.dll` (yalnız derleme doğrulaması için vardı) artık GEREKSİZ, silindi.
- **Bu makinede GERÇEKTEN derlendi ve ÇALIŞTIRILDI** (yalnız yerel ağda, GERÇEK FANUC donanımına HİÇ dokunmadan):
  `.\build.bat` ilk denemede sorunsuz derledi (yalnız `vendor/fwlib.cs`'in bilinen iki zararsız `CS1692` uyarısı).
  İki ayrı smoke test yapıldı: (1) DLL'ler exe'yle AYNI klasörde DEĞİLKEN (`tools/focas-agent/` kökünden
  çalıştırılınca) `Baglan()`'ın try/catch'i DLL yükleme hatasını doğru yakalayıp anlaşılır bir mesaja çevirdiğini
  gösterdi ("DLL 'FWLIB32.dll' yüklenemedi... bu klasörde mi?"); (2) `build.bat <klasör>`'ün kopyaladığı, DLL'lerin
  gerçekten yanında olduğu temiz bir klasörden, ulaşılamayan bir adrese (`127.0.0.254:8193`, zararsız bir loopback
  adresi — gerçek bir makineye HİÇ gidilmedi) `--duration 10 --connect-timeout 3` ile çalıştırılınca **GERÇEK FANUC
  DLL'si GERÇEKTEN çağrıldı** ve anlamlı bir FOCAS hata kodu döndü: `cnc_allclibhndl3 başarısız: rc=-16 (EW_SOCKET)`
  — yani P/Invoke bağlaması, hata-kodu-adı eşlemesi (`HataAdi`) ve zaman-aşımı sarmalayıcısı gerçekten işliyor; ajan
  geri çekilmeli olarak yeniden denedi, `--duration` dolunca TEMİZ şekilde kapandı (çıkış kodu 0, asılı kalan bir
  iş parçacığı/süreç yok). **Bu, `FocasReader.cs`'in İLK KEZ gerçekten ÇAĞRILDIĞI** an — önceki tur yalnızca
  "derleniyor" diyordu, şimdi "gerçek native çağrı yapıp doğru hata kodunu okuyor" da doğrulandı.
- **HÂLÂ DENENMEDİ (bilerek, bu oturumun kapsamında değildi):** GERÇEK NIDEC TAKISAWA ST-366'ya karşı HİÇBİR ŞEY
  denenmedi (makinenin hâlâ IP'si yok, `config/machines.json`'da `ip:null`); `Kimlik()`/`Oku()`/`DurumEsle()`'nin
  gerçek kontrolcü karşısında ne döneceği (bütün bu alan eşlemeleri hâlâ FocasReader.cs'teki "resmi olmayan
  tahminler"); backend'in gerçekten tanımlı bir IP'li CNC-09'u `GET /api/agent/machines?driver=focas`'tan verip
  vermediği (mantığen doğru olmalı — `agentMachines()` zaten test edildi — ama bu agent'tan uçtan uca denenmedi);
  uzun süreli kararlılık; `Bekci.cs` gerekip gerekmeyeceği. **Sıradaki adım DEĞİŞMEDİ:** önce `tools/focas-probe`
  (daha basit, salt okuma) gerçek makinede denenmeli, SONRA bu ajan.

### CNC-09 İLK GERÇEK FOCAS BAĞLANTISI ve ~12 dk canlı üretim kaydı (2026-12-22, kullanıcı: "makine çalıştı izlemeye başlayalım, notları alalım, kodda değişiklik gerekiyorsa yapalım")

**Bu bölüm yukarıdaki "henüz gerçek donanımda HİÇ çalıştırılmadı" notlarını (focas-probe / FocasReader / Agent) KISMEN geçersiz kılar:** `FocasReader.cs` + `tools/focas-probe` **ilk kez gerçek bir FANUC Oi-TF Plus'a (NIDEC TAKISAWA ST-366, CNC-09) karşı çalıştı.** Resmi SDK/lisans durumu DEĞİŞMEDİ (hâlâ ladder99'un resmi olmayan DLL'leri, yalnız geliştirme; Setup.exe'ye ASLA girmez). `focas-agent.exe` (sürekli ajan) gerçek makineye karşı HÂLÂ denenmedi.

- **Bağlantı topolojisi (öğrenilen, kafa karıştırıcı):** dev PC'nin Ethernet'i (192.168.88.100/24, Realtek GbE) **doğrudan CNC-09'a** takıldı, switch yok. İlk denemede kablo panelin arkasındaki bir **endüstriyel mini PC'nin LAN2** portuna takılmıştı (siyah fansız kutu: HDMI, VGA, 12V DC, 2 LAN — Takisawa'nın kendi HMI/PC'si olduğu düşünülüyor, görevi/üreticisi BİLİNMİYOR, ona hiç dokunulmadı): link "1 Gbps tam dubleks", 238 broadcast + 30 multicast paket geldi ama .95 ARP'e cevap vermedi — yani bu port CNC'ye bağlı DEĞİLDİ. Kullanıcı kabloyu panel arkasındaki doğru noktaya takınca: **ping 7–13 ms, TTL 255, MAC `00-E0-E4-…` (FANUC üretici öneki), TCP 8193 açık.** **AÇIK/ÇELİŞKİ:** doğru bağlantıda da Windows link hızını "1 Gbps" gösterdi; FANUC gömülü Ethernet'i 10/100'dür — kablonun gittiği noktanın tam olarak CNC'nin CD38A'sı mı yoksa panel içi bir switch mi olduğu kesinleşmedi (elektrikçi kabloyu switch'e çekerken netleşir; Takisawa elektrik şeması istenebilir).
- **Parametre:** 14880 ETH=0 (gömülü Ethernet kullanımda), DHC=0 (sabit IP) — bağlantıyı engelleyen ayar YOKTU; sorun yalnız yanlış porta takılmaktı. Parametre kılavuzunda (B-64700EN) ve iki "Turning Handbook" PDF'inde mini PC ile ilgili HİÇBİR bilgi yok (FANUC'un kendi donanımı değil).
- **Kimlik (cnc_sysinfo):** seri `D6G5`, sürüm `20.0`, `MtType=TT` (torna), azami eksen 32, eksen adı alanı `06` (ham, anlamı doğrulanmadı), `CncType=0`. Yalnız bağlantıda bir kez geldi (15 örnekte 1).
- **Kayıtlar (okuma-only, tek bağlantı, ~1,14 sn/okuma, düşme yok):** 14:37:31–14:42:12 (246 örnek; usta ayar/deneme yapıyor görünüyor: sık mod/çalışma değişimi) ve 14:42:24–14:49:14 (360 örnek; seri üretim). Ham dosyalar scratchpad'de (git'e girmez).

**Gözlenen ham değerler (hepsi bu iki kayıttan):**

| Alan | Gözlenen | Anlam / not |
|---|---|---|
| `Run` | 0, 1, 2, 3 | 0=reset, 1=STOP, 2=HOLD, 3=START (çevrim). **4 (MSTR) hiç görülmedi.** Seri üretimde `Run=3` iken mil>0 oranı %91 (306/335) |
| `Aut` | 0, 1, 3 | 0=MDI, **1=MEM (üretimdeki mod)**, 3=EDIT. 4/5/9/10 görülmedi |
| `Emergency` | 0, **2** | **2 = ReSET: operatör reset'e her bastığında ~1 sn'lik darbe, ACİL STOP DEĞİL.** 1 (gerçek acil stop) hiç görülmedi |
| `Alarm` | 0, **1** | 14:38:50–14:38:56 arası 6 sn `1` (ALM); 2..8 (pil/fan/…/PMC) görülmedi |
| `Motion` / `Mstb` | 0,1,2 / 0,1 | Hareket/dwell ve M-S-T-B strobe darbeleri; kullanılmıyor |
| `ActSpindle` / `ActFeed` | 0–2002 / 0–27074 | Birimleri (rpm, mm/dk) doğrulanmadı; 27074 hızlı konumlama (G00) gibi |
| `ExecProgName` | **`SR010-011`**, `O9004`, `O9016`, `O9020`, `O0` | Ana program ADLA tutuluyor (Alen koduna `SR010-011`→`SR010.011`, mevcut program eşleme kuralıyla örtüşüyor). Çevrim sırasında çalışan program kısa süre O9004 (çoğu)/O9016/O9020 alt-makro programlarına, programsızken/MDI'da `O0`'a dönüyor |
| `CurProgNo` / `ExecProgONum` | 0 ya da 9004/9016/9020 | Adlı programda hep 0 |
| `MainProgNo` | **hep 0** | Adlı programlarda `cnc_rdprgnum` bilgi vermiyor |
| `SeqNo` | 0, 5, 10, 14, 15, 110, 1220 | Çalışan (alt) programın blok no'su; kullanılmıyor |
| **`Macro3901`** | **763 → 773** | **PARÇA SAYACI: her çevrimde +1, ~45 sn aralıkla** (14:43:02 → 14:49:12 arası 56, 45, 44, 46, 45, 44, 46, 44 sn). Bu, "makro değişkeni parça sayacı mı" belirsizliğini ÇOK büyük ölçüde çözdü; **panelle karşılaştırma kullanıcıya bırakıldı (henüz teyit edilmedi)** |
| `Macro3902` | hep 0 | Muhtemelen hedef adet (Syntec `GerekenParca=0` gibi); doğrulanmadı |
| `cnc_rdtimer` | **4 tipi de ÇALIŞTI** | inventcom.net "0i'de kullanılamaz" demişti — **yanlış çıktı.** Örnek değerler: PowerOn 177.840 sn (dakika katı), Operating 42.966,032 sn, Cutting 22.608,208 sn, Cycle 404,24 sn (makine DURUYORKEN de sabit 404,24 kaldı: "son/biriken çevrim" mi "anlık çevrim" mi belirsiz; üretim sırasında gözlenmeli) |

**Kodda yapılan değişiklikler (bu bulgulara göre):**
1. **`FocasReader.cs` `DurumEsle`:** eskiden `emergency != 0 || alarm != 0` → ALARM idi; gerçek tezgahta `Emergency=2` (ReSET) her reset'te YANLIŞ ALARM üretirdi. Artık yalnız `emergency==1`, `alarm==1` veya `alarm==8` (PMC alarmı) ALARM; `alarm 2..7` (pil/fan/PS/FSSB/yalıtım/enkoder) UYARI sayılıp ALARM'a düşürülmüyor (kalıcı olabilir → tezgah sonsuza dek alarmda görünürdü). RUNNING/IDLE eşlemesi (`run 3|4` / `0|1|2`) DEĞİŞMEDİ, gözlemle tutarlı.
2. **`FocasReader.cs` `TelemetriJson`:** `mainProgram` artık `MainProgNo` 0/boş ise `null` gönderiyor. Eskiden `"0"` yollanıyordu ve backend `programOf` (`msg.mainProgram ?? msg.program`) `"0"`'ı program sanıp gerçek adı (`SR010-011`, `ExecProgName`) HİÇ görmeyecekti. `mode` alanı artık `Aut`'tan dolduruluyor (`ModEsle`: 0 MDI, 1 AUTO, 3 EDIT, 4 HANDLE, 5 JOG, 9 HOME, 10 REMOTE; tanımsız → null, uydurulmaz).
3. **`backend/production.js` `programOf`:** `O9xxx` ve `O0`/boş O-numarası artık okunamayan program sayılıyor (`SUBPROGRAM_PATTERN = /^O(?:0*|9\d{3})$/i`): ne parçaya ne "Program geçişleri"ne ayrı satır açar, ana programın devamı olur. FANUC'ta O9000–O9999 özel alt/makro programlar için ayrılmıştır; Syntec'in `O9001`'i de artık bu kuralın içinde (`UNREADABLE_PROGRAMS` yalnız `MDIBLOCK` içerir). Normal O-numaralı ana programlar (`O1234`) etkilenmez. Testi: `backend/production.test.js` yeni test (gerçek kayıttaki O9004/O9016/O9020/O0 dizisi). `production.test.js`+`program-runs.test.js` 48/48 yeşil.
4. **`tools/focas-probe/Program.cs`:** JSONL ve CSV kaydına `PowerOnSec/OperatingSec/CuttingSec/CycleSec` eklendi (eskiden "çalıştı" deniyor ama değerler kayıtta yoktu). `focas-probe.exe` ve `focas-agent.exe` gerçekten derlendi (yalnız vendor/fwlib.cs'in bilinen iki CS1692 uyarısı).

**Hâlâ DENENMEDİ / açık:** `focas-agent.exe` gerçek makineye karşı; `Run=4`, `Emergency=1`, `Alarm 2..8` kodları; `Macro3901`'in panel sayacıyla ve operatörün sayaç sıfırlamasıyla (PartTracker yalnız `partCount` ile, `partTotal=null`) davranışı; `Macro3902`'nin anlamı; `cnc_rdtimer` tip 3'ün semantiği ve `cycleTimeSec` alanına gerçekten uyup uymadığı (PartTracker çevrim süresi için kontrolcü sayacının tepe değerini bekliyor); `spindleOverridePct/feedOverridePct` hâlâ null; ürüne eklenme: CNC-09 `config/machines.json`'da hâlâ `ip:null` (dev PC'ye doğrudan bağlı, fabrika switch'ine henüz kablo çekilmedi) — elektrikçi kabloyu çekince IP girilip Setup.exe ile kurulacak; **Setup.exe'ye FOCAS DLL'leri hâlâ girmeyecek** (resmi SDK yok; bu yüzden CNC-09'un ürüne "canlı" bağlanması için önce bu karar yeniden ele alınmalı).

#### CNC-09: `focas-agent.exe` gerçek makinede ÇALIŞTI — iş parçacığı hatası bulunup düzeltildi + çevrim sayacı bulgusu (2026-12-22, aynı gün, sonraki turlar)

**Yukarıdaki bölümdeki "focas-agent.exe HÂLÂ denenmedi" ve "`Macro3901` panelle teyit edilmedi" notları GEÇERSİZ:** kullanıcı panelde sayacın **773** olduğunu teyit etti (probe de aynı anda `Macro3901=773` okuyordu) → **`Macro3901` = gerçek PARÇA SAYACI** (doğrulandı). Ajan (`focas-agent.exe`) hem dev PC'de gerçek CNC-09'a karşı hem de uçtan uca (ajan → yerel backend → dashboard) çalıştırıldı.

- **GERÇEK HATA (ilk ajan denemesi): "bağlandı / yanıt yok, yeniden bağlanılacak" döngüsü, hiç veri akmadı, CNC'ye saniyede bir bağlanıp kopuyordu.** Aynı makinede tek thread'li `focas-probe` sorunsuz okuyordu. Kök neden: **FOCAS bağlantı tanıtıcısı (`cnc_allclibhndl3` handle'ı) onu açan thread'e bağlı**; ajan `Baglan()`, `Oku()` ve `Kapat()` çağrılarını `ZamanAsimliCagir` ile HER SEFERİNDE yeni bir thread'de çalıştırıyordu (Syntec ajanından kopyalanan desen; Syntec'te sorun yok, FOCAS'ta var). Düzeltme (`tools/focas-agent/Agent.cs`): yeni **`FocasIsci`** sınıfı — her tezgah için kalıcı TEK bir FOCAS iş parçacığı (kuyruklu); o tezgahın bağlan/kimlik/oku/kapat çağrılarının HEPSİ bu thread'de çalışır. Zaman aşımı korunur (`Calistir(ms, …)` sürede bitmezse false; takılan işçi terk edilip yeni oturum + yeni işçiyle yeniden bağlanılır; `KapatIsciyle` işçiyi durdurur). `ZamanAsimliCagir` kaldırıldı. **Ders:** FOCAS'ta ajan/okuyucu kodu her zaman tek bir sabit thread'den çağrılmalı (FANUC dokümantasyonundaki "handle thread-specific" uyarısıyla tutarlı).
- **`cnc_rdtimer` tip 3 (çevrim) PARÇA BAŞINA süre DEĞİL:** çalışırken sürekli artıyor (795→809 sn), parça sayacı 790→791 olurken **sıfırlanmıyor**, makine boşa düşünce son değerde (809,568) donuyor; yani "programın başlatılmasından beri çalışma süresi". Kayar otomatta tek program başlatması birçok parça üretiyor. `PartTracker` bunu "çevrim sayacının parça artmadan önceki tepe değeri" sanıp üretim kaydına parça başına dakikalar yazardı → **`FocasReader.TelemetriJson` artık `cycleTimeSec`'i null gönderiyor** (`CycleSec` ham değeri probe kaydında durur). Sonuç: dashboard'da "Bu çevrimde" boş, üretim olaylarında `cycle_sec` NULL (projenin "tahmin yazılmaz" kuralı). **(2026-12-23'te ÇÖZÜLDÜ, bkz. "CNC-09 bekçiyle saha denemesi")** Eski açık iş: FOCAS tezgahları için parça başına süreyi başka yoldan (ör. art arda iki parça artışı arası, yalnız RUNNING iken) hesaplayıp hesaplamamak — karar bekliyor. `cuttingTimeSec/powerOnTimeSec/workTimeSec` (tip 2/0/1) birikimli sayaçlar olarak mantıklı görünüyor ve dashboard'da gösteriliyor (kesme 6,4 sa, çalışma 12,2 sa, güç açık 50 sa); `Süreler` kutusunun gerçek anlamı (kesme/çalışma tanımı) Syntec'tekiyle birebir aynı olduğu DOĞRULANMADI.
- **Uçtan uca doğrulama (izole backend `cnc09-izleme`, `.claude/launch.json`, scratchpad'de ayrı veritabanları, `AUTH_DISABLED=1`):** ajan listeyi `GET /api/agent/machines?driver=focas` ile backend'den çekti (CNC-09 `config/machines.json`'da artık `ip: 192.168.88.95`, `port: 8193`; Syntec listesine karışmıyor), kimlik okundu, telemetri aktı. Dashboard: CNC-09 "▶ Çalışıyor", program `SR010-011`, mod `AUTO` (yeni `ModEsle`), parça sayacı 789→791 canlı arttı, boşa düşünce IDLE; ham değerler (`rawRun=3`, `rawAut=1`) tezgah sayfasında görünüyor; program kütüphanesi CNC-09 için doğru şekilde "aktarım kullanılamıyor" diyor; "Program geçişleri"nde `SR010-011` tek satır (alt programlar `O9004` vb. satır açmadı → `programOf` düzeltmesi çalışıyor). Ayarlar kaydı (`PUT /api/config/machines`) CNC-09'un özel alanlarını koruyor (önceki düzeltme).
- **DLL kararı (kullanıcı, 2026-12-22):** makineyi aldığı yer (Takisawa tarafı) "internetteki açık kaynak projeleri kullanabilirsiniz" dedi — **sözlü, yazılı DEĞİL; FANUC'un kendisinden değil makine satıcısından.** Kullanıcı bunu "şu anki okuma şeklimiz legit" diye değerlendirdi. Bu, §3'teki "Setup.exe'ye ASLA girmez" kuralının YENİDEN GÖRÜŞÜLMESİ için zemin; **kural henüz değiştirilmedi** ve `build-installer.ps1` FOCAS ajanını/DLL'lerini HÂLÂ paketlemiyor — kullanıcı açıkça "evet, installer'a ekle" diyene kadar öyle kalır (yazılı onay alınması önerildi).
- **Altyapı notu:** dev PC'nin Ethernet'i CNC-09'a doğrudan bağlıydı (fabrika switch'ine kablo henüz çekilmedi); ajan bu PC'de scratchpad klasöründen (`focas-agent.exe` + `Fwlib32.dll` + `fwlibe1.dll`) `--duration` ile çalıştırıldı. Elektrikçi kabloyu switch'e çekince CNC-09'un IP'si fabrika PC'sinin Ayarlar ekranından girilecek (kurulu PC'de `machines.json` güncellemede ezilmez) ve FOCAS ajanının Setup.exe/görev kaydı (`kurulum.ps1`) henüz YAZILMADI.

- **FOCAS BEKÇİSİ EKLENDİ (2026-12-22, kullanıcı sorusu: "diğer 8 CNC'deki muhafız bunu da koruyor mu?"):** **HAYIR, korumuyordu.** Syntec `Bekci.cs` yalnız `syntec-agent.exe`'ye gömülü (`--supervise`): liste URL'si `driver=syntec-remoteapi&model=…`, model çıkarımı için `SyntecReader`; `kurulum.ps1` yalnız iki Syntec ajan görevini (`CNC Telemetri - Edge Agent`, `… (22TB)`) kaydediyor; `focas-agent` ise hiç bekçisiz ve görevsizdi (Agent.cs'in başındaki "Bekci HENÜZ YOK" notu bunu zaten söylüyordu). Ajan gerçek CNC-09'da çalışınca o notun öngördüğü sıra geldi: **`tools/focas-agent/Bekci.cs`** = Syntec bekçisinin uyarlanmış kopyası. Farklar: liste `driver=focas` (model yok), çocuk sürece `--port` da geçirilir (port envanterden), liste eşitleme IP VEYA port değişince yeniden başlatır, `using Syntec.Telemetri` ve model/DLL satırları kaldırıldı; geri kalan mantık (torna başına AYRI süreç; çıkış → 5 sn sonra yeniden başlat, `--stale-sec` 240 hiç çıktı yok = DONMUŞ, `--idle-sec` 300 `okunan=` artmıyor = İLERLEME YOK + iş parçacığı dökümü, ilerlemesiz yeniden başlatmalarda bekleme 300→1800 sn; ortak `--log` + `<log>.bekci.log`; 5 dk'lık `isciler:` özeti; job nesnesi: bekçi ölürse çocuk da ölür) birebir aynı. `Agent.Main` `--supervise` görürse `Bekci.Calistir`'a devreder; `build.bat` `Bekci.cs`'i de derler.
  **Gerçekten denendi (dev PC, backend `cnc09-izleme`, kablo çıkarılmış = CNC-09 ulaşılamaz):** (1) bekçi çocuğu `--host 192.168.88.95 --machine-id CNC-09 --port 8193` ile açtı; (2) CNC'ye ulaşılamayınca 30 sn sonra `ILERLEME YOK` tespit edip iş parçacığı dökümüyle YALNIZ o süreci sonlandırıp yeniden başlattı ("ajanın son bildirdiği durum: KOPUK … rc=-16 EW_SOCKET" ipucuyla); (3) çocuk dışarıdan öldürülünce `ISCI CIKTI … 5 sn sonra yeniden başlatılacak` → yeni pid; (4) bekçi öldürülünce çocuk kalmadı (job nesnesi). **DENENMEDİ:** `NtSuspendProcess` ile gerçek DONMA yolu (Syntec'in `bekci-isci-test.ps1`'i sahte DLL'e bağlı, FOCAS karşılığı yazılmadı); gerçek CNC-09 okurken bekçi altında uzun süreli çalışma; **elektrik kesintisi senaryosu uçtan uca** (PC açılışı → backend → bekçi → CNC'nin geç açılması): bekçi backend listesini ve tornanın gelmesini bekleyecek şekilde yazıldı (CNC açılana kadar çocuk bağlanamaz, geri çekilmeli yeniden dener) ama gerçekten denenmedi. **(Bu satırdaki "HÂLÂ YOK: Görev Zamanlayıcı kaydı ve installer paketlemesi" notu AYNI GÜN, kullanıcı "evet installer'a ekle, görev kaydıyla birlikte" deyince KAPATILDI — bkz. aşağıdaki "FOCAS ajanı installer'a ve görev kaydına eklendi".)**
- **FOCAS ajanı installer'a ve görev kaydına EKLENDİ (2026-12-22, kullanıcı kararı: "evet installer'a ekle, görev kaydıyla birlikte"; Setup.exe HENÜZ DERLENMEDİ — yalnız betikler güncellendi):**
  - **`installer/build-installer.ps1`:** `tools\focas-agent\vendor\` içinde `fwlib.cs` + `Fwlib32.dll` + `fwlibe1.dll` varsa FOCAS ajanı **OTOMATİK** paketlenir (`agent-focas\`: `focas-agent.exe` x86 + iki DLL + `FOCAS-NOTICE.txt`); yoksa ya da yeni **`-FocasHaric`** bayrağı verilirse sessizce atlanır (11TB/22TB kurulumu etkilenmez). Duman testi: paketlenmiş `focas-agent.exe` kapalı yerel porta bağlanmaya çalışıp günlükte `cnc_allclibhndl3 basarisiz: rc=…` yazmalı (= Fwlib32.dll GERÇEKTEN yüklendi ve native çağrı yapıldı; DLL eksik/bozuksa "cagrilamadi"/BadImageFormat → derleme durur) ve `--supervise` kipi backend yokken açılıp BEKLEMELİ. `installer/cnc-telemetri.iss` `agent-focas\*` kaynağını (varsa) alır; **`installer/launcher/Baslatici.cs`** masaüstü uygulaması FOCAS görevini de (kuruluysa) başlatır (derlendi, çalıştırılmadı).
  - **`kurulum/kurulum.ps1`:** yeni görev **`CNC Telemetri - Edge Agent (FOCAS)`** (`agent-focas\focas-agent.exe --supervise --log logs\ajan-focas.log`, SYSTEM, açılışta, **30 sn gecikme**, 1 dk'da bir yeniden dene ×99, süresiz); `-Durdur`/`-Kaldir`/başlatma listelerine eklendi. **Güvenlik duvarında GELEN kural gerekmez** (FOCAS'ta kontrolcüye BİZ bağlanırız, Syntec'in aksine kontrolcü geri bağlanmaz). Syntec paketinden bağımsız: yalnız FANUC tezgahlı bir kurulumda da çalışır. `.ps1` söz dizimi ayrıştırıcıyla doğrulandı; **yükseltilmiş (UAC) gerçek bir kurulumda DENENMEDİ** (kurulum.ps1 gerçek Windows görev kaydı bu makinede çalıştırılmadı).
  - **DLL bağımlılıkları (PE içindeki ad taraması):** `Fwlib32.dll` yalnız `kernel32/user32/version`, `fwlibe1.dll` yalnız `kernel32/user32/advapi32/wsock32/winmm/rpcrt4/shell32` — **Visual C++ çalışma zamanı GEREKMİYOR**; temiz PC'de ek kurulum beklenmez (gerçek temiz bir PC'de denenmedi).
  - **Lisans durumu DEĞİŞMEDİ:** DLL'ler hâlâ resmi olmayan kaynaktan (ladder99/fanuc-driver), `FOCAS-NOTICE.txt` bunu ve makine satıcısının sözlü iznini belirtir; resmi FANUC SDK lisansı YOK; paket dışarı dağıtılmaz. **Yazılı izin alınması önerilmişti — alınıp alınmadığı bilinmiyor.**
  - **Sonraki Setup.exe derlemesinde (kullanıcı "installer üret" diyince) FOCAS otomatik girer**; bu satırdan sonra `docs/kurulum-surum-gecmisi.md`'ye maddesi yazılmalı ve fabrika PC'sinde `config/machines.json`'daki CNC-09'a IP (192.168.88.95, port 8193) Ayarlar ekranından girilmeli (güncelleme `machines.json`'ı ezmez).

### CNC-09 bekçiyle saha denemesi (2026-12-23, dev PC, doğrudan kablo, izole veritabanı)

- **Ajan önce, kablo sonra:** bekçi CNC ulaşılamazken başlatıldı (`rc=-16 EW_SOCKET`), kablo takılınca yeniden başlatmadan bağlandı. Tezgah gerçekten kapatılıp açılmadı.
- **Kablo ~90 sn çekildi:** kopukluk birkaç saniyede fark edildi, takılınca aynı süreç kendiliğinden bağlandı (bekçi yeniden başlatması 0). Aradaki parçalar sayaçtan sayıldı ("yaklaşık" işaretli).
- **20 dk kesintisiz okuma:** 1025 okuma (~1,2 sn/okuma), düşen yok, yeniden bağlanma ve yeniden başlatma yok. Sayaç 2470→2501, sistemin saydığı 31 adet; program `SR010-011` tek satır (alt programlar satır açmadı).
- **Not:** izole veritabanında önceki günün son sayacı (791) durduğu için aradaki 1679 parça bağlantı gününe "yaklaşık" yazıldı (tasarım gereği). Bu kadar parçanın gerçekten yapıldığı ve FANUC sayacının (`#3901`) sıfırlanma alışkanlığı DOĞRULANMADI.
- **Parça başına süre artık DOLUYOR (aynı gün, kullanıcı isteği):** `FocasReader.cs` `CevrimSayaci`, parça sayacı (`#3901`) artışları arasında tezgahın
  ÇALIŞTIĞI süreyi sayar ve `cycleTimeSec` olarak gönderir (anlamı Syntec'in CycleTime'ı ile aynı; artış mesajı çevrimin tamamını taşır). Başlangıcı bilinmeyen
  çevrimde (ilk parça, 10 sn üstü kopukluk, sayaç sıçraması/sıfırlanması) null. Backend değişmedi. Gerçek CNC-09'da 44,8 · 44,8 · 46 sn çıktı ve ekranda göründü.
  Kullanıcı açıklaması: kayar otomatta parçanın bir tarafı ~28 sn, diğer tarafı ~17 sn işlenir (toplam ~45 sn). Testler: `tools/focas-agent/test/cevrim-test.ps1`,
  `backend/production.test.js`. Fabrika PC'sine ancak yeni bir installer ile ulaşır.
- **DENENMEDİ:** tezgahın gerçekten kapatılıp açılması, saatler süren çalışma, fabrika PC'sinde yükseltilmiş görev kaydı.
- **FANUC DLL izni (2026-12-23, kullanıcı beyanı):** İstanbul Makina ile görüşüldü, FANUC'tan izin alındı. Bu belgede daha yukarıdaki "izin
  sözlü / Setup.exe'ye ASLA girmez" notları tarihsel. DLL'ler yine depoya girmez.
- **CNC-09 kurulu PC'ye kurulumla gelir (2026-12-23, kullanıcı isteği):** güncelleme `machines.json`'ı ezmediği için paket listenin kopyasını
  `config/machines.paket.json` olarak da taşır; `kurulum.ps1` > `backend/envanter-ekle.js` CNC-09 listede yoksa BİR KEZ ekler (yedek alır, diğer tezgahlara
  dokunmaz, `data/envanter-eklemeleri.json` sayesinde silinirse geri gelmez). Sonradan eklenecek tezgah = `EKLENECEKLER` listesi. `focas` sürücüsü ve 22TB modeli (kullanıcı kararı: ikisi de gerçek tezgahta çalışıyor) artık
  `supported` (Ayarlar'da "Destekleniyor", seçilebilir). FOCAS'ta yalnız Oi-TF Plus denendi.

### `tools/focas-probe` iskeleti de yazıldı ve DERLENDİ (2026-12-11) — çalıştırmak "sonra" için kullanıcı kararıyla ERTELENDİ

`syntec-probe`'un eşdeğeri: kontrolcüye bağlanır, `FocasReader.Oku()`'yu periyodik çağırıp JSONL + Türkçe Excel
CSV'ye kaydeder, sonunda hangi fonksiyonun çalıştığının özetini basar. **syntec-probe'tan mimari olarak daha
sade:** `syntec-probe\Program.cs` kendi `Cagir`/`DurumEsle` kopyasını taşıyordu (Syntec istemcisi yansımayla
çağrıldığı için); `focas-probe\Program.cs` böyle bir kopyaya GEREK DUYMADAN `FocasReader` sınıfını **doğrudan**
kullanıyor — durum/alan eşlemesi tek yerde (`FocasReader.cs`), ajan ve probe arasında ayrışma riski yok.

- `tools/focas-probe/build.bat` **bu makinede çalıştırılıp `Program.cs` + `../focas-agent/FocasReader.cs` +
  `../focas-agent/vendor/fwlib.cs` İLK denemede derlendi** (`focas-probe.exe` üretildi; aynı iki zararsız
  `CS1692` uyarısı dışında hata yok).
- **Kullanıcı kararı: derlemenin ötesinde (localhost'a karşı bile) HENÜZ ÇALIŞTIRILMADI** — "iskeleti yaz,
  çalıştırmayı sonra deneriz" (2026-12-11). Yani bu araç şu an yalnız **derleniyor**, hiçbir komut satırı
  argümanıyla bir kez olsun çağrılmadı; `Baglan()`/`Oku()`'nun ÇALIŞMA ANI davranışı (gerçek makineye karşı da,
  localhost'a karşı başarısız bağlantı denemesi gibi zararsız bir smoke test anlamında da) tamamen doğrulanmamış.
- `tools/focas-probe/README.md` — kullanım, parametreler, FocasReader'ı neden doğrudan kullandığı, bağlantı
  kurulamazsa kontrol listesi; hepsi "henüz denenmedi" notuyla.
- Sıradaki adım: NIDEC TAKISAWA ST-366 sahaya gelip Ethernet bağlantısı kurulduğunda `focas-probe.exe --host
  <ip> --seconds 60` ile ilk, dikkatli ve tek seferlik test (önce bağlantı + kimlik, sonra tek tek alanlar).

### Syntec PC Simulator'ın FANUC karşılığı araştırıldı (2026-12-11) — VAR, ama Syntec'teki gibi ücretsiz/serbest değil

Kullanıcı sordu: Syntec'te gerçek tornaya gitmeden **PC Simulator**'a karşı test ettiğimiz gibi, FANUC için de
makine gelmeden denenebilecek bir emülatör var mı? Web araştırmasıyla **EVET, resmi olarak var** — ama Syntec'teki
"bul, kopyala, bedava çalıştır" deneyiminden belirgin şekilde farklı, ücretli/lisanslı bir ürün.

- **✅ FANUC'un kendi resmi FOCAS2 el kitabı ("Linux FOCAS2 OPERATOR'S MANUAL") bunu AÇIKÇA tarif ediyor:**
  FOCAS2 uygulaması **gerçek makine/CNC OLMADAN `NCGuide` (FANUC'un "CNC GUIDE" simülatör ürünü) üzerinde
  çalıştırılabilir**; el kitabının kendi sözü: NCGuide'da çalışan bir uygulama **gerçek tornaya hiç değişiklik
  gerektirmeden** taşınabilir. Yani Syntec PC Simulator'ın (OCAPIServer.exe/CncMon32) **doğrudan FANUC
  karşılığı bu** — mimari olarak aynı fikir, ayrı bir vendor ürünü.
- **Şartlar/kısıtlar (hepsi el kitabından, araştırmayla doğrulandı — gerçek NCGuide'a hiç bağlanılmadı):**
  - CNC GUIDE'da **"Extended driver and library function" seçeneği AÇIK olmalı** (ayrı bir lisans/opsiyon
    kalemi gibi görünüyor, fiyatı/adı başka hiçbir kaynakta geçmedi).
  - FOCAS2 kütüphanesinin NCGuide sürümü **"CNC Application Development Kit" (ADK)**'nin kendi `Fwlib`
    klasöründe geliyor — düz/temel CNC GUIDE kurulumunda muhtemelen YOK, ayrı bir "geliştirici" paketi.
  - **"CNC GUIDE Academic Package" (eğitim/ucuz sürüm) FOCAS2 uygulamalarını ÇALIŞTIRAMIYOR** — bir FANUC
    broşürü bunu açıkça yazıyor. Yani eğitim amaçlı ucuz lisans bu işe yaramaz, geliştirici/ADK'lı tam sürüm gerekir.
  - **NCGuide gerçek CNC ile BİREBİR aynı DEĞİL**: gerçek donanımda olup simülatörde olmayan bir opsiyon/fonksiyon
    çağrılırsa **`EW_NOOPT` (rc=6)** döner. El kitabının kendi tavsiyesi: önce NCGuide'da dene, **SONRA GENE
    gerçek CNC'de operasyon testi yap** — yani Syntec'teki "simülatörde çalıştı, torna 8'de tekrar doğrulandı"
    ikili doğrulama alışkanlığı burada da AYNEN geçerli olacak, simülatör tek başına yeterli sayılmayacak.
    **Parça sayacı gibi üretim-bağımlı alanların** (zaten FOCAS2'de ayrı bir fonksiyonu olmayan `cnc_rdmacro`
    tahmini, bkz. yukarıdaki bölüm) simülatörde ANLAMLI bir sayı vermesi de hiç beklenmemeli — NCGuide gerçek
    bir kesme işlemi yapmıyor, macro değişkeni/PMC sayaçı muhtemelen hiç artmaz.
  - **Fiyat/lisans "teklif üzerine"** — hiçbir kamuya açık kaynakta rakam yok; 1 yıl/3 yıl kullanım süreleri,
    tek kullanıcı/sınıf/site lisansı, PC'ye bağlı yerel anahtar ya da ağ anahtarı seçenekleri var (fanuc.co.jp
    Japonca sayfasından). **2020'de FANUC America'nın ABD'deki müşterilere verdiği ücretsiz deneme süresi
    dolmuş** (yalnız o yılki bir kampanyaydı, FOCAS2'den hiç bahsetmiyordu, CNC GUIDE'ın genel öğrenme/
    doğrulama tarafı içindi) — şu an geçerli bir ücretsiz deneme olup olmadığı bu araştırmayla DOĞRULANAMADI.
  - Bu ürünün bizim hedef kontrolcümüz **Oi-TF Plus (torna)**'yı gerçekten simüle edip etmediği de bu
    araştırmayla NETLEŞMEDİ (CNC GUIDE'ın ürün sayfaları model bazlı ayrım vermiyor, genel "FANUC CNC'leri
    simüle eder" diyor).
- **❌ Ücretsiz/açık kaynak bir alternatif ARANDI, bulunamadı.** `pyfocas`/`pyfanuc` (PyPI, diohpix'in FOCAS
  protokolünü tersine mühendislikle Unix socket üzerinden yeniden yazdığı küçük bir topluluk projesi) var ama:
  (a) bizim Windows'ta `Fwlib32.dll` üzerinden TCP:8193'e giden yolumuzla **İLGİSİZ** (Unix socket, farklı bir
  istemci yaklaşımı), (b) **resmi değil, doğrulanmamış, bakımı/kapsamı bilinmiyor** — Syntec DLL'lerinde bile
  "resmi olmayan kaynak" uyarısı yaptığımız temkin burada KAT KAT daha geçerli (bu kez protokolün kendisi
  tersine mühendislik ürünü, FANUC'un hiçbir garantisi yok). Kendi mock TCP sunucumuzu bu bilgiyle yazmak
  teknik olarak mümkün ama **gerçek davranışı yansıtmayan sahte bir "çalışıyor" sinyali** riski taşıyor — bu
  projenin tekrar tekrar öğrendiği derse (varsayımla ilerleme, gerçek donanımda yanlış çıkabilir) ters düşer.
- **İki GitHub deposu da kullanıcı tarafından önerilip incelendi (2026-12-11), ikisi de İŞE YARAMIYOR:**
  - `ismael-figueiredo/cnc-simulator` — ağ/protokol emülatörü DEĞİL, G-code çalıştırıp 3D gösteren bir
    görselleştirici (TypeScript/React/Electron/three.js, GPL-3.0, aktif bakımlı). FOCAS/Ethernet/port 8193 ile
    hiç ilgisi yok.
  - `gpachello/cnc-comm-emu` — kendini "FOCAS mock" diye tanıtıyor ve gerçekten port 8193'ü dinliyor, ama kod
    incelendiğinde (`focas_mock.c/.h`, `main.c`) hiçbir gerçek FANUC fonksiyon adı (`cnc_allclibhndl3`,
    `cnc_statinfo`...) ya da FANUC'un ikili (binary) çerçeveleme formatı yok — düz metin satır komutlarına
    ("GET PART" → "PART=100") cevap veren basit bir C prototipi (MIT, 12 commit, 0 yıldız, "Initial version").
    **Bizim `FocasReader.cs`'imiz bağlantıyı doğrudan `Fwlib32.dll`'e bırakıyor** — DLL kendi içinde FANUC'un
    özel ikili protokolünü konuşuyor, biz ham soket açıp kendi metnimizi yazmıyoruz; bu yüzden bu mock'a
    bağlansak bile DLL beklediği ikili el sıkışmayı alamayıp muhtemelen hata verir. Kullanılamaz.
- **Kullanıcının kendi indirdiği resmi FANUC belgesi okundu (2026-12-11): "FANUC CNC GUIDE Academic Package
  (SW license)", FANUC Europe Corporation, güncelleme 5 Haziran 2024.** Bu, önceki web aramasındaki "Academic
  Package FOCAS2 çalıştıramıyor" bulgusunu DOLAYLI doğruluyor (belge FOCAS/ADK'dan hiç bahsetmiyor — Academic
  Package kendini "ideal eğitim aracı", "light version" (hafifletilmiş sürüm) diye tanımlıyor, yalnız CNC
  operasyonunu ÖĞRENMEK için; sanal makinede (VM) hiç çalışmıyor). **Yeni ve değerli bulgu: belgede "CNC GUIDE 2"
  (Digital Twin destekli, en yeni ürün hattı) için standart bir SKU olarak `A08B-9010-J834#ZZ99 Trial license`
  listeleniyor, "MyFANUC'tan indir" notuyla** — yani bu, 2020'deki geçici/süreli ABD kampanyasından FARKLI,
  CNC GUIDE 2'nin kendi kalıcı ürün kataloğunda duran bir deneme lisansı SKU'su gibi görünüyor. **Doğrulanmadı:**
  bu deneme lisansının FOCAS2/ADK desteğini içerip içermediği (belge bunu söylemiyor), MyFANUC portalına kimin
  erişebildiği (muhtemelen kayıtlı bir FANUC müşteri/bayi hesabı gerekiyor, tamamen herkese açık bir indirme
  olmayabilir). **FANUC bayisiyle görüşmede sorulacak sorulara eklendi:** "CNC GUIDE 2 Trial license (MyFANUC,
  A08B-9010-J834#ZZ99) FOCAS2/ADK'yı kapsıyor mu, MyFANUC hesabı nasıl açılır."
- **Sonuç / karar bekliyor:** NCGuide/ADK, Syntec PC Simulator'ın dediği işi GERÇEKTEN yapan, FANUC'un kendi
  resmi aracı — ama bedava değil ve "Extended driver and library function" + ADK gerektiriyor; fiyatı/erişimi
  yalnız FANUC bayisi/distribütöründen öğrenilebilir (CNC GUIDE 2'nin olası ücretsiz deneme lisansı bile MyFANUC
  hesabı gerektiriyor gibi görünüyor). **Bu konu, zaten planlanan "FANUC Türkiye bayisi/TAKISAWA temsilcisiyle
  FOCAS2 SDK'sını nasıl temin edeceğiz" görüşmesine EK sorular olarak eklenebilir** (aynı görüşmede sorulursa ek
  maliyet/randevu gerekmez) — kullanıcı onayı bekleniyor, henüz kimseyle iletişime geçilmedi ve hiçbir ücretli
  ürün satın alınmadı/indirilmedi.

### `inventcom.net` incelendi (2026-12-11) — simülatör DEĞİL, ama `ODBST`/`cnc_rdtimer` için değerli bir dokümantasyon kaynağı; `FocasReader.cs`/`focas-probe` buna göre GÜNCELLENDİ ve YENİDEN DERLENDİ

Kullanıcının bulduğu `inventcom.net/fanuc-focas-library/...` (Inventcom GmbH, Münih — CNCnetPDM ürününün sahibi,
**FANUC'un kendisi DEĞİL, resmi olmayan üçüncü taraf**) incelendi. Simülatör/test aracı SUNMUYOR (kendi ticari
ürünleri — Universal Fanuc Driver, MTConnect Adapter — de test için GERÇEK, ulaşılabilir bir FANUC kontrolcüsü
istiyor; "ücretsiz lisans" dedikleri yalnız kendi ürünlerinin kısıtlı/deneme modu, FOCAS simülatörü değil). Ama
**fonksiyon düzeyinde FANUC kılavuzlarına dayandığı anlaşılan, ayrıntılı bir referans**:

- **`ODBST` (cnc_statinfo) alan kodları, Seri 16/18/21/16i/18i/21i/0i/30i/31i/32i ailesi için (bizim 0i-TF Plus'ın
  ailesi) — struct alan sırası (`hdck, tmmode, aut, run, motion, mstb, emergency, alarm, edit`) bizim
  `fwlib.cs`'teki `ODBST` yerleşimimizle BİREBİR ÖRTÜŞÜYOR** (doğru aile/dal seçildiğine dair güven verici bir
  çapraz kontrol):
  - `run`: 0=reset(`****`) · 1=STOP · 2=HOLD · 3=STaRT · 4=MSTR (geri çekme/yeniden konumlama, JOG/MDI sırasında)
  - `aut`: 0=MDI · 1=MEMory · 3=EDIT · 4=HaNDle · 5=JOG · 6=Teach in JOG · 7=Teach in HaNDle · 8=INC·feed ·
    9=REFerence · 10=ReMoTe
  - `emergency`: 0=yok · 1=EMergency · 2=ReSET · 3=WAIT (yalnız FS35i)
  - `alarm`: 0=yok/diğer · 1=ALarM · 2=pil zayıf · 3=fan · 4=PS uyarısı · 5=FSSB uyarısı · 6=yalıtım uyarısı ·
    7=enkoder uyarısı · 8=PMC alarmı
  - `FocasReader.DurumEsle`'deki eski eşik (`run==3||4→RUNNING`, `run==0,1,2→IDLE`, `emergency!=0||alarm!=0→ALARM`)
    bu tabloyla TUTARLI çıktı — değiştirilmedi, yalnız yorum satırları "FOCAS'ın genel dokümantasyonundan bilinen
    varsayım" yerine bu somut kaynağa işaret edecek şekilde güncellendi. **Hâlâ gerçek donanımda DOĞRULANMADI.**
- **`cnc_rdtimer`'ın `type` parametresi** (fwlib.cs'te parametre adı `a`, inventcom "type" diyor): 0=Power on
  time · 1=Operating time · 2=Cutting time · 3=Cycle time · 4=Free purpose; dönüş `IODBTIME{int minute; int msec;}`.
  **ÖNEMLİ KISIT:** sitenin "Available CNC" tablosu bu fonksiyonu **0i/16/18/21/30i ailesinde "X" (kullanılamaz)**,
  yalnız **15i'de "O" (kullanılabilir)** işaretliyor — yani 0i-TF Plus'ta muhtemelen hep başarısız (`EW_FUNC` gibi
  bir rc) dönecek. Yine de `Oku()`'ya zararsızca eklendi (4 ayrı deneme: power-on/operating/cutting/cycle,
  `SureSaniye()` ile `minute*60+msec/1000` toplam saniyeye çevriliyor); başarısız olursa alan hiç doldurulmadığı
  için `TelemetriJson`'daki karşılık gelen alan (`powerOnTimeSec`/`workTimeSec`/`cuttingTimeSec`/`cycleTimeSec`,
  eskiden sabit `null` yazılıyordu) yine `null` kalır — "okunamayan alan null, asla 0" kuralı korunuyor, yalnız
  artık gerçekten DENENİYOR (eskiden hiç çağrılmıyordu).
- **Parça sayacı — DAHA FAZLA NETLİK YOK, yalnız çapraz doğrulama:** sayfa `#3901`/`#3902`'den ya da parça
  sayacından hiç bahsetmiyor (bizim tahminimiz hâlâ doğrulanmamış bir varsayım); `cnc_rdcount` burada da "takım
  ömrü sayacı" (tool life counter) olarak geçiyor — fwlib.cs'ten çıkardığımız sonuçla TUTARLI. Yeni görülen
  `cnc_rdblkcount` ("block counter") parçayla ilgisiz, kullanılmadı. `pmc_rdpmcrng` genel bir PMC okuma fonksiyonu
  olarak doğrulandı ama parça sayacının PMC'de HANGİ adreste olduğunu söylemiyor — bu, TAKISAWA'nın kendi ladder
  programına özel bir bilgi, yalnızca TAKISAWA/FANUC'tan (ya da gerçek tezgahta ladder ekranından) öğrenilebilir.
  **Bayi görüşmesi soru listesine eklendi:** "üretim/parça sayacı PMC'de hangi adreste (D/C/R) tutuluyor, yoksa
  Macro B (#3901/#3902) parametresi mi açık?"
- **İki GitHub deposu ayrıca kullanıcı tarafından önerilip incelendi** (bkz. yukarıdaki madde) — ikisi de
  FOCAS'ın gerçek ikili protokolünü konuşmadığı için kullanılamaz bulundu; bu site onların yerini TUTMUYOR
  (dokümantasyon, test aracı değil).
- **Telif hakkı notu (bilgi amaçlı, kod/metin kopyalanmadı):** sayfanın kendisi "The copyright of FOCAS1/2 is
  owned by FANUC Limited" diyor — yukarıdaki sayısal kod tabloları yalnızca FAKT olarak (sayı→anlam eşlemesi)
  özetlendi, sayfanın metni/örnek kodu buraya ya da projeye kopyalanmadı.
- **Kod değişikliği YAPILDI ve DERLENDİ** (`tools/focas-agent/FocasReader.cs`, `tools/focas-probe/Program.cs`):
  `cnc_rdtimer` 4 denemesi + `SureSaniye()` yardımcı fonksiyonu eklendi, `DurumEsle`/dosya başı yorumları bu
  kaynağa göre güncellendi, `focas-probe`'un `Ozet()` özeti yeni 4 fonksiyonu da listeye aldı (hepsi başarısız
  olursa "bu BEKLENEN olabilir" notuyla). **İki `build.bat` da yeniden çalıştırılıp ilk denemede sorunsuz
  derlendi** (yalnız `vendor/fwlib.cs`'in iki zararsız üçüncü-taraf `CS1692` uyarısı). **Hiçbiri hâlâ gerçek
  donanımda (hatta localhost'a karşı bile) çalıştırılmadı** — yalnızca derleme doğrulandı, kullanıcı kararıyla
  ("çalıştırmayı sonra deneriz") aynen korundu.

---

## 4. DLL'ler — ajan nereden çalışır

**Dosya seçip taşıma. Ajanı Syntec'in `Bin` klasörünün İÇİNE koy ve oradan
çalıştır.** Gerçek tezgahtan alınan yakalama (`ornek-veri/`) tam olarak böyle
yapıldı; kanıtlanmış yol budur.

```
...\11BLathe_W32_10.116.56Q\DiskC\OpenCNC\Bin\
    syntec-agent.exe        ← build.bat buraya kopyalar
    machines.txt            ← tezgah listesi
    Syntec.RemoteCNC.Win32.dll
    OCApi.dll  OCUser.dll  MMICommon32.dll  ...   ← paketle birlikte gelir
```

```bat
cd tools\syntec-agent
build.bat "C:\...\11BLathe_W32_10.116.56Q\DiskC\OpenCNC\Bin"
```

**22TB ailesi (ikinci paket):** `22BLathe_W32_10.118.88Z\DiskC\OpenCNC\Bin` — yönetilen istemci `Syntec.OpenCNC.dll`
içinde (ayrı `Syntec.RemoteCNC.Win32.dll` yok). Ajan aynı exe'dir; o paketin `Bin` klasöründen çalıştırılır:
`syntec-agent.exe --model 22TB`. **İki paketi aynı klasörde ya da aynı süreçte birleştirme** (yerel DLL'ler aynı adı
taşır). `--model` verilmezse model klasördeki pakete bakılarak seçilir.

> **Neden dosya listesi vermiyoruz:** `Syntec.RemoteCNC.Win32.dll` yönetilen bir
> sarmalayıcı; arkasında bir dizi **native** DLL'i çalışma anında yüklüyor
> (`OCApi.dll`, `OCUser.dll`, `MMICommon32.dll` ve başkaları). Bunlar yansımayla
> değil, işletim sistemi yükleyicisiyle çözülüyor ve eksik olan ancak o yolu
> çağıran bir fonksiyonda patlıyor — yani elle seçilen liste ilk denemede çalışıp
> saatler sonra bozulabilir. Syntec'in manual'indeki beş dosyalık liste
> (`Syntec.OpenCNC.dll`, `Syntec.RemoteCNC.dll`, `Syntec.RemoteObj.dll`,
> `OCAPI.dll`, `OCUSER.dll`) bu pakete **uymuyor**: ad ve büyük/küçük harfler
> farklı, `Syntec.RemoteObj.dll` pakette hiç yok. Klasörü bölme.

### Tuzaklar — hepsi sahada yaşandı

1. **`/platform:x86` zorunlu.** Syntec DLL'leri native 32-bit. 64-bit derlenirse
   çalışma anında `BadImageFormatException` gelir. `build.bat` bunu ayarlı
   getiriyor.
2. **İndirilen dosyalar Windows tarafından bloke gelir** (`0x80131515`).
   Paketin tamamında bir kez:
   `Get-ChildItem "C:\...\11BLathe_W32_10.116.56Q" -Recurse | Unblock-File`
3. **PC güvenlik duvarında TCP 5568 ve 5570 GELEN bağlantıya açık olmalı.**
   Manual §2.2: kontrolcü PC'ye **geri bağlantı açıyor**, akış çift yönlü.
   Bu açılmazsa bağlantı hiç kurulmaz.
4. **PC'de birden fazla ağ kartı varsa**, tezgaha bakan kartın önceliği
   yükseltilmeli (§2.2), yoksa bağlantı kurulamaz.
5. **PowerShell'de `.\` gerekir:** `.\syntec-agent.exe` (çıplak isim çalışmaz).
6. **Hedef PC'de Visual C++ 2005 SP1 (x86) çalışma zamanı kurulu olmalı.**
   `OCApi.dll`, `OCUser.dll`, `OCKrnl.dll` (manifest: `Microsoft.VC80.CRT/MFC`
   8.0.50727.762) buna bağlı. Yoksa DLL yüklenmez (**`0x800736B1`**, "yan yana
   yapılandırma doğru olmadığından başlatılamadı"), Syntec kütüphanesi **hata
   fırlatmaz**, yalnızca `isConnected()` false döner → ajan sebepsiz `KOPUK` der.
   Kablo/IP/port doğru olduğu hâlde veri gelmiyorsa ilk bakılacak yerlerden biri.
   (Geliştirme PC'sinde başka bir yazılım kurduğu için gözden kaçmıştı; fabrika
   PC'sinde yaşandı, 2026-10-06.) Ajan artık `SyntecReader.NativeKontrol` ile bunu
   önceden denetleyip nedenini loga yazar; **Setup eksikse kendisi kurar**
   (`installer/prereq/`). Elle: Microsoft İndirme Merkezi id 26347, `vcredist_x86.exe`.

## 5. Kontrolcü tarafı — her tezgahta bir kez

Bunlar **tek ziyarette** yapılmalı, çünkü IP değişikliği reboot gerektiriyor.

1. **Statik IP ver** (ofis ağının subneti).
2. **`Start server while boot` → AÇIK.** Varsayılan `Close` geliyor ve o haldeyken
   OCAPIServer hiç çalışmıyor — projenin en uzun tıkanıklığı buydu, lisans ya da
   opsiyon sorunu değildi. Ayarı açmadan reboot edilirse sunucu kapalı gelir.
3. **Reboot.** Syntec 11B ağ ayarını **yalnızca açılışta** uyguluyor; kaydetmek
   yetmiyor.
4. Açılışta Kernel Server ekranında sunucunun çalıştığını **doğrula**.
5. Ofisten port taraması: 5566/5568/5570/5572 açık mı.

> Lisans ya da opsiyon kodu **gerekmiyor**. Bu teyit edildi.

---

## 6. Çalıştırma

```bash
npm run dev     # backend + simülatör birlikte
npm start       # yalnız backend  → http://localhost:3000
npm run sim     # yalnız simülatör
npm run demo    # backend + data/gercek.db'deki GERÇEK kaydı canlı gibi oynatır (demo için)
npm run demo:programlar  # program kütüphanesi demosu: sahte tornalar (FTP :2121/:2122), gerçek tornaya dokunmaz
npm test        # backend testleri (node:test, bağımlılık yok)
```

Gerçek tezgahla:

```bat
REM Windows'ta, DLL klasöründen
syntec-agent.exe --ingest http://OFIS-PC:3000/api/ingest --interval 1000
REM 22TB ailesi: kendi paketinin Bin klasöründen, ayrı süreç
syntec-agent.exe --model 22TB --ingest http://OFIS-PC:3000/api/ingest
```

**Ajan tezgah listesini backend'den alır** (`GET /api/agent/machines`) ve
dakikada bir tazeler. Tek gerçek kaynak ayarlar ekranının yazdığı
`config/machines.json`; ajan kendi kopyasını tutmaz. Tezgah eklendiğinde ya da
IP değiştiğinde ajan kendiliğinden yakalar, yeniden başlatma gerekmez.
**Backend hazır değilse ajan çıkmaz, bekler** (hazır olana ya da liste dolana kadar 5
sn'de bir, sonra dakikada bir dener): açılışta ikisi aynı anda kalkar ve çıkan bir
ajanı kimse yeniden başlatmaz. Görev ayrıca 30 sn gecikmeyle tetiklenir.

**Demo (`npm run demo`):** `simulator/replay.js` gerçek tezgahtan yakalanıp `gercek.db`'de
duran örnekleri her saniye son değeri tutarak backend'e yollar (kayıt bitince başa döner,
birikimli sayaçlar geriye gitmesin diye kaydırılır). Backend **ayrı** `data/demo.db`'ye
yazar ve her başlatmada sıfırlar; böylece oynatılan veri gerçek kaydı kirletmez. Ekranda
"oynatma" olduğunu gösteren bir işaret YOK — sunumda söylenmeli.

Geçersiz kılmak gerekirse:
- tek tezgah: `--host 192.168.1.101 --machine-id CNC-01`
- yerel dosya: ajanın yanında `machines.txt` (`CNC-01=192.168.1.101`)

### İzleme PC'sine kurulum

`kurulum/` klasörü tek seferlik kurulum yapar: ön koşulları denetler, ajanı
Syntec `Bin` klasörüne x86 derler, güvenlik duvarını açar, backend ve ajanı
açılışta başlayacak şekilde kaydeder.

```powershell
# YONETICI PowerShell
cd kurulum
.\kurulum.ps1 -SyntecBin "C:\...\DiskC\OpenCNC\Bin"
```

Ayrıntı ve sorun giderme: `kurulum/KURULUM.md`.
**Not:** betik gerçek bir yönetici oturumunda henüz çalıştırılmadı (söz dizimi ve
yönetici-denetimi/`-Durdur` yolları denendi).

#### Setup.exe — ileri-ileri kurulum (`installer/`)

Tek dosyalık sihirbaz kurulum: proje kodu + **gömülü Node** + **Syntec DLL'leri** +
x86 ajan. Hedef PC'ye ayrıca bir şey kurmak gerekmez. Üretmek:

```powershell
cd installer
.\build-installer.ps1 -SyntecBin   "C:\...\11BLathe_W32_10.116.56Q\DiskC\OpenCNC\Bin" `
                      -SyntecBin22 "C:\...\22BLathe_W32_10.118.88Z\DiskC\OpenCNC\Bin"
# → installer\output\CNC-Telemetri-Kurulum-<sürüm>.exe   (-SyntecBin22 yoksa 22TB desteği paketlenmez)
```

İki kontrolcü ailesi = iki ajan: kurulumda `agent\` (11TB) ve `agent22\` (22TB) klasörleri, iki görev
(`CNC Telemetri - Edge Agent` ve `CNC Telemetri - Edge Agent (22TB)`; ikisi de `--model` ile başlar, günlükler
`ajan.log` / `ajan22.log`). 22TB tezgah tanımlı değilse 22TB ajanı boş listeyle bekler, kaynak tüketimi ihmal edilebilir.

Paket ayrıca `runtime\python\` altına **gömülü Python + OR-Tools** içerir (Çizelgeleme önerisi için;
ilk derlemede internet gerekir, sonraki derlemeler `installer\prereq\python-embed\` önbelleğini kullanır).
Ayrıntı: §6 "Çizelgeleme / optimizasyon".

- Setup.exe dosyaları `C:\CNC-Telemetri` altına koyar ve **`kurulum.ps1`'i
  çağırır**; görev/güvenlik duvarı mantığı tek yerde (yineleme yok). `kurulum.ps1`,
  proje kökünde `runtime\node.exe` ve `agent\syntec-agent.exe` varsa bunları
  kullanır (derleme/Node kurulumu gerekmez), yoksa eski davranışa düşer.
- **Syntec DLL'leri depoya girmez.** `installer/payload/`, `installer/output/`,
  `*.exe`, `*.dll` `.gitignore`'da; DLL'ler her derlemede `-SyntecBin`'den alınır.
  Paket yalnızca kendi izleme PC'lerine dağıtılır (DLL'ler Syntec'in).
- `build-installer.ps1` Setup.exe üretmeden önce **duman testi** yapar: paketlenmiş
  `node.exe` ile backend açılıyor mu, ajan Syntec DLL'lerini kendi klasöründen
  yükleyebiliyor mu. Tutmazsa paket üretilmez.
- **Masaüstü uygulaması** (`installer/launcher/Baslatici.cs` → `CNC Telemetri.exe`):
  açınca backend + ajan ayakta mı bakar, değilse Görev Zamanlayıcı görevlerini
  başlatır (gerektiğinde UAC ile; görevler SYSTEM'de), hazır olunca dashboard'u
  açar. İkisi de çalışıyorsa pencere/UAC olmadan doğrudan dashboard. Simgesi
  `make-icon.ps1` ile çizilir. Bayraklar: `--sessiz`, `--denetle`, `--port N`.
- **Defender uyarısı (2026-10-06):** kurulu PC'de `Trojan:Win32/Dexphot.CB`
  ("Ciddi, Etkin") çıktı; işaretlenen öğe dosya değil, görevin komut satırıydı:
  `cmd.exe /c "ajan --ingest http://127.0.0.1:3000/api/ingest >> ajan.log 2>&1"`.
  Dexphot gerçek bir kötü amaçlı yazılım ailesi ve zamanlanmış görev + meşru Windows
  süreçleriyle kalıcılık kuruyor; Defender davranışa dayalı tespit yapıyor. Hangi
  özelliğin tetiklediği **kesin bilinmiyor** (yanlış pozitif olduğu kanıtlanmadı).
  Şekli ortadan kaldırmak için (0.1.3): görevler artık `cmd /c … >> log` olmadan
  **programı doğrudan** çalıştırır (`--log` bayrağı: ajan ve backend günlüğü kendisi
  yazar, 5/10 MB'ta döner), komut satırında URL yok, exe'lerde yayıncı/sürüm bilgisi
  var. **Hâlâ imzasız** — asıl çözüm gerçek bir kod imzalama sertifikası (ücretli).
  0.1.3 de işaretlenirse sıradaki adım: görevleri Windows Hizmeti'ne taşımak.
- Güncellemede `config/machines.json` **ezilmez** (ayarlar ekranının yazdığı liste),
  `data/` ve `logs/` kaldırmada silinmez.
- **`config/` dosyalarının hepsi kurulur (2026-10-15 düzeltmesi):** `cnc-telemetri.iss` önceden yalnız `drivers.json` ve `machines.json`'ı tek tek listeliyordu; **`downtime-codes.json` listede yoktu**,
  yani Setup ile kurulan/güncellenen PC'de sunucu açılışta duruş kodlarını okuyamayıp BAŞLAMAZDI (0.11.0'dan beri gizli hata; duman testi pakete bakıp kuruluma bakmadığı için yakalamıyordu). Artık `config/*` jokeriyle (`Excludes: machines.json`) alınır;
  `machines.json` kendi satırında (`onlyifdoesntexist`) kalır. Inno Setup'la sahte paketle derlenerek doğrulandı (jokerin `machines.json`'ı dışarıda bıraktığı ve `downtime-codes.json`/`features.json`'ı aldığı).
- **Kurulumda kapalı Planlama bölümleri (0.18.0, 2026-10-15; varsayılan 2026-11-02'de değişti):** bir bölüm kuruluma hiç girmeden kapatılabilir. `build-installer.ps1 -KapaliBolumler` (**varsayılan artık `@()` = hepsi açık** — kullanıcının tekrar tekrar belirttiği karar: yönetici için Planlama'da kapalı bölüm OLMAMALI; `'hammadde'`/`'paketleme'` yalnız kullanıcı açıkça isterse verilir)
  paketin `config/features.json` dosyasını yazar (depodaki dosya her şeyi AÇIK bırakır: geliştirme/demo etkilenmez). Duman testi paketlenmiş sunucuda tek kullanımlık yönetici hesabıyla (geçici veritabanı, rastgele şifre) oturumun bölüm listesini ve kapalı uçların 403 verdiğini denetler.
  Sonradan kapatmak = yeni kurulum paketi (`-KapaliBolumler 'hammadde'`); kurulu PC'de `C:/CNC-Telemetri/config/features.json` düzenlenip sunucu yeniden başlatılarak da olur ama arayüzde düğme YOK (bilinçli). Ayrıntı: aşağıda "Kurulumda kapalı bölümler".
- **Denenmedi:** Setup.exe'nin yükseltilmiş (UAC) kurulumu — görevler, güvenlik
  duvarı, açılışta başlatma. Ajan SYSTEM hesabıyla gerçek tezgahta çalıştırılmadı.
  Masaüstü uygulamasının pencere ve UAC yolları da elle denenmedi (mantığı gerçek
  süreçlerle `--sessiz` kodlarıyla ve derleme duman testinde sınandı).
  Ayrıntı: `installer/README.md`.

**Tezgah başı "Başka iş emri başlat…" penceresi düzeltildi (2026-10-29, kullanıcı isteği, gerçek fabrika PC ekran görüntüsünden bulundu):** `dashboard/planning-shop.js` `openPicker` — üç sorun: (1) arama kutusu devasa yükseklikte görünüyordu çünkü `<input class="pl-search">` `.modal-body`'nin (dikey flex) DOĞRUDAN çocuğuydu ve `.pl-search`'ün `flex:1 1 280px` kuralı dikey eksende büyüyordu (her yerde `.pl-search` bir `.pl-bar` — yatay flex — içinde kullanılıyor, burada unutulmuştu); `.pl-bar` ile sarmalandı. (2) ürün kodu (SR0xx.xxx) kesik görünüyordu (ürün adıyla aynı, kırpılan hücredeydi); kendi sütununa alındı, artık tam görünüyor. (3) **müşteri kodu sütunu eklendi** (`w.customerCode`). Pencere `wide: true` oldu (5 sütuna yer açmak için). Tarayıcıda gerçek veriyle doğrulandı.

#### Ajan bekçisi (`--supervise`, ajan 0.4.2, 2026-10-14)

**Olay (fabrika PC'si, 2026-10-14 04:21:38):** 11TB ajanı (7 torna) SESSİZCE durdu: ajan günlüğüne o andan sonra tek satır yazılmadı (22TB ajanı ve backend aynı PC'de sabaha kadar yazdı), Görev Zamanlayıcı
yeniden başlatmadı; kullanıcı gelip elle başlatana dek ~7 saat 1–7 numaralı tornalardan veri gelmedi (yalnız CNC-08). Günlükten görünenler: ajan 04:19'da başlamış ve 2 dk sorunsuz okumuş; 04:21'de PC genelinde kısa bir duraklama olmuş
(22TB ajanında backend 70 sn yanıt vermedi, CNC-08 okumaları yavaşladı); 7 tornanın okuması aynı anda 15 sn aşımına uğradı, ajan yedi eski oturumu kapatmaya çalıştı ("eski oturum 3 sn içinde kapanmadı" ×7) ve günlük orada BİTTİ.
Aynı "hepsi birden takıldı" duraklaması daha önce 4 kez olmuş ve ajan kendiliğinden toparlanmıştı (9 Ekim 16:49, 23:54; 14 Ekim 03:45); bu sefer toparlanamadı. Günlükteki öteki susmalar PC'nin kapanıp açılmasıdır (iki ajan aynı saniyede susar).
**Mekanizma KANITLANMADI:** süreç çökmüş mü, dışarıdan öldürülmüş mü (Defender dahil), donmuş mu, günlük yazımı mı tıkanmış, günlükten ayırt edilemiyor (kullanıcı süreci incelemeden kapattı). Windows olay günlüğü (Application/System/Defender, 04:19–04:40) istendi.
Not: Görev Zamanlayıcı'nın "hata olursa yeniden başlat" ayarı yalnız süreç HATA KODUYLA çıkarsa işler; donmuş (çalışıyor görünen) süreç için hiçbir şey yapmaz.

**Çözüm: bekçi.** `syntec-agent.exe --supervise --log <dosya> [--model ...]` (`Bekci.cs`): bu süreç ajan DEĞİL, ajanın bekçisi; asıl ajanı AYNI exe'yi `--supervise` OLMADAN alt süreç olarak başlatır ve izler.
- Alt süreç çıkarsa (çökme, `SertCikis`, dışarıdan öldürülme; çıkış kodu fark etmez, kod bekçi günlüğüne yazılır) 5 sn sonra yeniden başlatır (hızlı tekrarlarsa 10/20/40/60 sn; en az 60 sn çalışmışsa sayaç sıfırlanır).
- Alt süreç DONARSA yeniden başlatır: kalp atışı = ajanın günlük dosyasının son yazım zamanı (ajan her dakika özet satırı yazar); `--stale-sec` (varsayılan 240 sn) değişmezse süreç donmuş sayılır. Öldürmeden önce **iş parçacığı dökümü** bekçi günlüğüne yazılır
  (iş parçacığı durumları/bekleme nedenleri, 2 sn arayla CPU farkı: kilitlenme mi, döngü mü): bir sonraki olayda nedeni gösteren tek ipucu bu.
- **Sistem duraklaması izleyicisi (0.4.1):** bekçinin ayrı bir iş parçacığı her saniye uyanır; iki uyanış arası 8 sn'yi aşarsa `ajan.bekci.log`'a "SISTEM DURAKLAMASI: bekçi N sn çalışamadı ... işlemci %X meşguldu; N MB boş bellek" yazar.
  Neden: fabrikada **neredeyse her gün ~2 dk veri yok** olayları var ve günlükte ortak nedene işaret ediyor (aşağıdaki "2 dakikalık kesintiler"); bu satır duraklamanın PC çapında olup olmadığını (bekçi de çalışamadıysa evet) ve işlemcinin mi yoksa disk/ağın mı beklediğini (işlemci ~%100 / ~%0) söyler. PC uykuya geçse de görünür.
- **Günlük satırları tarih-saatli (0.4.2):** `--log` ile yazılan HER satırın başına `yyyy-AA-gg SS:dd:ss` eklenir (ajan ve bekçi günlüğü). Eskiden olay satırları ("okuma takıldı", "bağlandı") zamansızdı ve kesintiler yalnız dakikalık özet satırlarından tahmin edilebiliyordu.
- Bekçi Syntec DLL'lerine dokunmaz (kendisi donabilecek bir şey yüklemez). Alt süreç bir job nesnesine (`KILL_ON_JOB_CLOSE`) bağlanır: bekçi öldürülürse (görev durdurulunca) alt süreç de ölür, torna oturumları TCP kapanınca serbest kalır.
- Bekçinin kendi kaydı ajanın günlüğünden AYRI: `<log>.bekci.log` (`ajan.bekci.log`, `ajan22.log` → `ajan22.bekci.log`). `kurulum.ps1` iki görevi de `--supervise` ile kaydeder (yeni kurulumlarda otomatik).
- **Mevcut kurulumu elle geçirme (Setup derlemeden):** yeni `syntec-agent.exe`'yi iki ajan klasörüne (`agent\`, `agent22\`) kopyala (çalışırken kopyalanamaz: önce iki ajan görevini durdur) ve her görevin argümanının başına `--supervise` ekle
  (`Set-ScheduledTask`; komutlar sohbette verildi). Ajanın kendisi ve backend değişmedi: ajan `--supervise`siz eskisi gibi çalışır.
- **Test:** `tools/syntec-agent/test/bekci-test.ps1` (sahte Syntec DLL'iyle; 17 kontrol: günlük satırlarında tarih-saat, alt süreç olarak başlatma, öldürülünce yeniden başlama, DONDURULUNCA (NtSuspendProcess) öldürüp yeniden başlama + dökümün yazılması, bekçinin kendisi durunca "SISTEM DURAKLAMASI" satırı, bekçi ölünce alt sürecin ölmesi, kod 0 çıkışında yeniden başlama). ~3 dk. Gerçek tornada/fabrika PC'sinde denenmedi.
- **2 dakikalık kesintiler (günlük analizi, 2026-10-09..14, ~4,8 gün):** kesinti kümeleri ~günde 1–2, her biri ~2 dk. Ajan tamponu sebep DEĞİL: `bekleyen` en çok 10 (kapasite 20.000), hiç `DUSEN` (taşan mesaj) yok. Üç küme **iki ajanı ve backend'i aynı dakikada** vurdu
  (9 Ekim 16:49 ve 23:54 — 23:54'te 8 tornanın hepsi aynı anda "yanıt yok" —, 14 Ekim 04:21); backend'in kendisi de (`localhost`) yanıt vermedi (14 Ekim 04:21, 03:45, 00:38). Bu, tek tek tornaların ya da ajanın değil **PC/ağ çapında ~1–2 dk duraklamanın** işareti. Bazıları tek tornaya özel
  (CNC-08: 13:22 ve 13:32'de 2'şer dk; CNC-04 11:01). Ek bulgular (aynı gün): (a) iki günlükte ~12.000 özet aralığının hepsi 60–61 sn: **saat sıçraması yok** (saat senkronu sebep değil); (b) 9 Ekim 23:54'te iki ajanın ana döngüsü tam zamanında çalıştı yani **PC donmamış**, 8 torna aynı anda yanıtsız kaldı → torna ağı (anahtar/kablo/torna tarafı) şüphesi;
  16:49 ve 04:21'de ise `localhost` backend de ≥10 sn yanıt vermedi (22TB ajanının ana döngüsü 70 ve 103 sn'ye uzadı: liste isteği zaman aşımına uğradı); (c) fabrika PC'sinin System olay günlüğü (hata/uyarı, 6 gün) temiz: disk, NTFS, ağ kartı, Kernel-Power hatası YOK; yalnız
  DistributedCOM 10016 (24), BitLocker 24641 (13), TPM-WMI 1800/1801 (gürültü), **Time-Service 134/36, DNS-Client 1014/1023/1012, NetBT 4300** (DNS çözümleme ve saat senkronu zaman aşımları: ağ katmanında ara sıra tıkanma). Bilgi düzeyindeki ağ kartı bağlantı kopma/uyku olayları bu sorguda yoktu
  (yalnız Level 1–3 sorgulandı); `Microsoft-Windows-NetworkProfile/Operational` 10000/10001 ve NIC 27/32 ile zaman damgalı karşılaştırma bekleniyor. Backend'de "başladıktan 3 dk sonra" tetiklenen bir iş yok (temizlik yalnız açılışta). Nedeni henüz kesin değil.
  **Ağ/olay günlüğü karşılaştırması (aynı gün, `NetworkProfile` 10000/10001 + `Kernel-Boot`):** 9 Ekim 23:55:05 Windows "ağ bağlantısı koptu", 23:55:08–11 yeniden bağlandı (~6 sn) = 23:54 kümesiyle birebir örtüşüyor (8 torna aynı anda yanıtsız): bu küme PC'nin ağ kesintisi. 9 Ekim 16:49, 14 Ekim 03:45 ve 04:21 ile CNC-08'in 13:22/13:32 kesintileriyle örtüşen ağ olayı YOK.
  PC 14 Ekim 04:16:06, 04:17:29 ve 04:17:59'da üç kez açılmış (son açılıştan 3,5 dk sonra 04:21 donması); 10 Ekim 00:16, 01:16, 01:18 (×2) ve 13 Ekim 09:11 de açılış. Not: ajan olay satırlarında zaman damgası olmadığı için olayların günleri backend günlüğünden çıkarıldı.
- **Bekçinin ÇÖZMEDİKLERİ:** (1) kök neden hâlâ bilinmiyor (yukarıdaki olay günlüğü + bir sonraki olaydaki iş parçacığı dökümü gerekir); (2) ajanın `PARK EDİLDİ` durumu (bir tezgahın okuması art arda 3 kez takılınca o tezgah için çağrı açılmaz, "ajan görevini yeniden başlatın") bekçi tarafından yakalanmaz,
  çünkü ajan sağlıklı görünür ve özet yazmaya devam eder; (3) yeniden başlatma, ajanın bellekteki tamponunu (en çok 20.000 mesaj) siler. Donma sırasında geçen süre durum şeridinde `NO_DATA` kalır, parça sayaçlarındaki artış ajan dönünce sayılır ("vardiyası yaklaşık" işareti).

#### Torna başına süreç (ajan 0.5.0, 2026-10-15) — bekçinin ikinci olayı

**Olay (fabrika PC'si, 2026-10-14 akşamı; elektrik kesintisi sonrası):** PC 15:57'de açıldı, tornalar tek tek bağlandı (16:10'da CNC-04, sonra 03/06/07). **16:50'de 11TB ajanının dört tornası (03, 04, 06, 07) AYNI SANİYEDE takıldı**; o sırada 01 ve 02 yeni bağlanıp kimlik okumuştu.
Sonrasında **17,5 saat tek okuma olmadı** (`okunan=2059` sabit; yalnız CNC-08 = 22TB ajanı veri verdi, 55.530 okuma, 0 düşen). Ajanın **ana döngüsü yaşıyordu** (her dakika özet satırı yazıyordu), bu yüzden bekçinin "günlük dosyası değişmedi" kalp atışı hiç tetiklenmedi (bekçi günlüğünde yalnız iki başlangıç var). Günlükte:
takılan dört torna için `[1/3]` satırı bir kez çıktı, sonra HİÇ ek satır yok ("PARK EDİLDİ" bile yok), özet satırı "KOPUK (okuma 15 sn'dir yanıt vermiyor)" demeye devam etti; 01 ve 02 için `baglandi` + kimlik satırları var ama sonrasında hiçbir okuma/uyarı yok; CNC-05 (.98) bu çalışmada hiç bağlanmadı.
**Kesin mekanizma KANITLANMADI** (aday: takılan native çağrı sürecin başka çağrılarını da bekletiyor; kurtarma yolunda `Baglan`/`new Thread` zaman aşımsız, yani toparlanma sürecin kendi içinde güvenilmez; torna tarafı bilinmiyor). Aynı "hepsi birden takıldı" örüntüsü 9 Ekim 23:54, 14 Ekim 04:21'de de vardı.
**Tasarım ilkesi: tek güvenilir toparlanma sürecin ölmesidir** (TCP kapanınca tornadaki oturumlar da serbest kalır) ve bir tornanın takılması diğerlerini etkilememeli.

**Çözüm (varsayılan kip): bekçi HER TORNA İÇİN AYRI ajan süreci açar** (`syntec-agent.exe --supervise --log <dosya> [--model ...]`; görev argümanları DEĞİŞMEDİ, kurulum/Görev Zamanlayıcı aynı). `Bekci.cs` `IsciKipi`:
- Tezgah listesini backend'den alır (`/api/agent/machines`; model `--model`, yoksa klasördeki Syntec paketinden: ajanla aynı kural) ve `--list-sec` (60) sn'de bir eşitler: yeni tornaya süreç açar (1,5 sn arayla), listeden çıkanın sürecini kapatır, **IP değişirse** yeniden başlatır; backend yokken çalışan süreçlere dokunmaz.
  Her süreç `ajan --host <ip> --machine-id <id>` ile açılır (tek tornalı eski kip); çıktısı (stdout/stderr) bekçiye borulanır ve **ortak ajan günlüğüne (`--log`) tek dosyada, her satır tarih-saatli ve `[CNC-xx]` etiketli** yazılır (eskisi gibi tek dosya gönderilir). Bekçi kaydı ayrı: `<log>.bekci.log`.
- **Üç yeniden başlatma nedeni (yalnız o süreç):** (1) süreç çıktı (5→10→20→40→60 sn geri çekilme); (2) **DONMUŞ**: `--stale-sec` (240) sn hiç çıktı yok; (3) **İLERLEME YOK**: `--idle-sec` (300) sn ajan özet satırındaki `okunan=` sayacı artmadı (süreç yaşıyor, günlük yazıyor ama tornadan okuyamıyor: 14 Ekim olayı). Öldürmeden önce **iş parçacığı dökümü** ve ajanın son bildirdiği KOPUK nedeni bekçi günlüğüne yazılır.
  İlerlemesiz yeniden başlatmalar üst üste olursa eşik büyür (300→600→1200→1800 sn tavan; ilerleme görülünce sıfırlanır): kapalı/ulaşılamayan torna (ör. CNC-05) bosuna zorlanmaz.
- **5 dakikada bir tek satır** `isciler: CNC-01 okuyor (okunan N, yeniden baslatma M) | CNC-02 OKUMA YOK 7 dk ...` (`ajan.bekci.log`): uzaktan teşhis için hangi tornanın ne zamandır okumadığı tek bakışta görünür.
- Bekçi öldürülürse (görev durdurulunca) tüm torna süreçleri job nesnesiyle ölür. Eski kip: `--tek-surec` ya da `--host/--machines`/`machines.txt` varsa (tüm tornalar tek ajan sürecinde, eski bekçi kuralları).
- **Test (buradan, SAHTE DLL ile; gerçek torna/fabrika PC'sine bağlanılamaz):** `tools/syntec-agent/test/bekci-isci-test.ps1` (24 kontrol: torna başına süreç, `MOCK_HANG_HOST` ile tamamen cevap vermeyen tornada İLERLEME YOK ve YALNIZ o sürecin yeniden başlaması / sağlam tornanın pid'sinin değişmemesi, liste ekleme/çıkarma/IP değişimi, dışarıdan öldürülen sürecin yeniden başlaması, bekçi ölünce hepsinin ölmesi, `--model` olmadan model çıkarımı) ~3 dk; eski kip testi `bekci-test.ps1` (`--tek-surec`, 17 kontrol) aynen geçiyor.
  `--summary-sec` (ajan özet aralığı, varsayılan 60) yalnız testlerde kısaltılır.
  **Devreye alındı (2026-10-15, fabrika PC'si, iki ajan klasörüne elle kopyalanan exe): 8 tornanın HEPSİNDEN veri akıyor; eski ajanda "bağlanmıyor" görünen CNC-05 (.98) taze süreçte sorunsuz bağlandı** (yani sorun tornada/ağda değil, kilitlenmiş eski ajan sürecindeydi). **Henüz görülmeyen:** gerçek bir takılmada bekçinin davranışı ve elektrik kesintisi sonrası tornaların tek tek açılırken davranışı (asıl sınav).
  Zaman çizelgesi ipucu (14 Ekim günlüğü): CNC-04 16:10'dan beri tek başına sorunsuz okundu; 03/06/07 16:49'da, 01/02 16:50'de bağlandı ve **dört torna ~30 sn sonra aynı saniyede takıldı** (yeni oturumlar çalışan oturumların bulunduğu süreçte açılırken kilitlenme: torna başına süreç bunu ortadan kaldırmak için).
- **Devreye alma (fabrika PC'si, yönetici PowerShell; dosya bu PC'den taşınır, `*.exe` depoya girmez):** iki ajan görevini durdur (`Stop-ScheduledTask`), yeni `syntec-agent.exe`'yi `C:\CNC-Telemetri\agent\` ve `agent22\` klasörlerine kopyala, görevleri başlat; `ajan.bekci.log`'da `kip: TORNA BASINA SUREC` ve 5 dk sonra `isciler:` satırı görünmeli; Görev Yöneticisi'nde 11TB için bekçi + torna başına süreç, 22TB için bekçi + 1 süreç.
- **Hâlâ bilinmeyen:** 16:50 olayının kök nedeni (bu sürüm toparlar ve bir sonraki olayda `ILERLEME YOK` satırının dökümü + "ajanın son bildirdiği durum" ipucu bırakır; aynı anda birden çok torna `OKUMA YOK` oluyorsa ortak neden (ağ/PC) güçlenir, yalnız biri oluyorsa o tornadır); CNC-05 (.98) neden bağlanmıyor (torna kapalı mı, IP doğru mu).

### Derleme (Windows)
```bat
cd tools\syntec-agent
build.bat                          REM syntec-agent.exe üretir
build.bat "C:\cnc-ajan"            REM üretir ve kopyalar
```

### Saha teşhis aracı
`tools/syntec-probe` — tek seferlik yakalama (60 sn oku, JSONL + Excel CSV yaz,
hangi fonksiyonun çalıştığını raporla). Bağlantı sorununu teşhis etmek için.
Ajanla **aynı** `SyntecReader.cs`'i derler, böylece durum eşlemesi ikisinde
ayrışamaz.

### Program kütüphanesi ve aktarım (`backend/programs/`)

**Ne yapar:** programcının hazırladığı NC dosyası arayüze sürüklenip bırakılır, kütüphanede
(müşteri klasörü + ad kimliğiyle, sürümlü, SHA-256'lı) saklanır; tezgahın müşteri klasörüne
gönderilir; hangi program hangi tezgahta ve hangi sürümde görünür (matris ve tezgah detayı).
**İçerik yorumlanmaz**, dosya aynen taşınır. Gönderilen program tezgahta **aktif olmaz**
(panelden seçilmesi gerekir).

**Kütüphane bölünmesi: Ortak + makine başına (2026-11-03, kullanıcı isteği):** şimdiye kadar tek bir **ortak** kütüphane vardı; artık her tezgahın
**kendi kütüphanesi** de olabiliyor (ör. `CNC-03` kütüphanesi), **ortak**la yan yana. Gerekçe: bir tornadaki tüm programlar toplu çekilip o tornaya
özel saklanabilsin, ortak havuzu kirletmeden. **Varsayılan davranış DEĞİŞMEDİ** — her yeni parametre (`library`) `'ortak'`a düşer, yani eskiden
hiç `library` bilmeyen her çağıran (eski istemci, eski test) tıpkı önceden olduğu gibi tek ortak kütüphaneyle çalışır.
- **Kimlik:** bir programın kimliği artık `(kütüphane, müşteri klasörü, ad)` üçlüsü (`library-db.js`, `programs`/`program_backups` tablolarına
  `library TEXT NOT NULL DEFAULT 'ortak'` eklendi). Aynı (müşteri, ad) **farklı kütüphanelerde bağımsız** var olabilir — `CNC-03`te `SR001.013`ün
  bir sürümü, `ortak`ta aynı adın bambaşka bir sürümü olabilir, birbirine dokunmaz. `library` değeri `'ortak'` ya da **tam olarak bir tezgah
  kimliği** (`routes.js` `validLibrary`: başka bir şey 400 — yazım hatası sessizce "görünmeyen" bir kütüphane açmasın).
- **Ekran (üstten geçiş, her tezgah için):** Program kütüphanesi ekranının (`#/programlar`) başlığında bir **kütüphane seçici** (`<select>`:
  Ortak + envanterdeki her tezgah). Değiştirince liste/arama/seçim sıfırlanır ve o kütüphaneye geçilir (`dashboard/library-view.js`
  `renderLibrarySelect`/`wireLibrary`). **Tezgah detayındaki "Programlar" paneli de kendi, bağımsız seçiciye sahip** (varsayılan o tezgahın
  KENDİ kütüphanesi): tarama, içeri alma, gönderme, toplu alım/gönderim, silme — hepsi o panelde seçili kütüphaneye göre çalışır.
- **Toplu alım, kullanıcının asıl isteği — "soracak ortak kütüphaneye mi yoksa bu tezgahın kütüphanesine mi":** "Tüm programları kütüphaneye al…"
  penceresi artık ilk adımda **radyo seçimiyle sorar** (`dashboard/bulk-import-view.js`): **"CNC-0X kütüphanesi (bu tezgaha özel)"** (varsayılan)
  ya da **"Ortak kütüphane"**. Plan bu seçime göre o kütüphaneye yazılır; aynı pencere hem yeni/aynı/çakışma sınıflandırmasını hem de hedef
  kütüphaneyi önceden gösterir.
- **Toplu gönderme** (`bulk-push-view.js`): kütüphaneden tornaya yazdığı için hangi kütüphaneden gönderdiğini (varsayılan: o tezgahın kendi
  kütüphanesi) salt-okunur bir bilgi satırıyla gösterir — gönderme kaynağı kafa karışıklığı olmasın.
- **Editör, gönderme penceresi, tornadan silme, adını değiştirme** (`editor-view.js`, `library-view.js`'teki `openSendDialog`, `delete-view.js`)
  hepsi `library` parametresini taşır; gönderme penceresi hedef kütüphaneyi bir ipucu satırıyla gösterir.
- **Program eşleme (Planlama) TÜM kütüphaneleri görür** (`server.js` `listLibraryPrograms`: `library.db.listPrograms({library: null})` —
  `library: null` tüm kütüphaneler demek, yalnız bu genel-amaçlı yerde kullanılır; ekranlar her zaman belirli bir kütüphane ister): bir program
  hangi kütüphanede olursa olsun eşlenebilir, çünkü eşleme ada göre çalışır, kütüphaneye göre değil.
- **Göç (var olan `data/library.db` için TEK SEFERLİK):** eski şemalı bir `programs`/`program_backups` tablosu görülürse `#migrateLibraryColumn`
  tabloyu `auth-db.js`'teki `users_new` deseniyle yeniden kurar (yeni `library_new` tablo → eski kayıtları `library='ortak'` ile kopyala → eskiyi
  sil → yeniden adlandır), ID'ler ve FK'ler korunur. **Göç sırasında bulunup düzeltilen iki gerçek hata** (sentetik eski-şema testiyle yakalandı,
  canlıda ilk açılışta patlardı): (1) `program_backups`a `library` sütununu referans eden bir `CREATE INDEX IF NOT EXISTS` şema metninde göçten
  ÖNCE duruyordu — eski tabloda sütun henüz yokken index kurulumu "no such column" ile patlıyordu (`CREATE TABLE IF NOT EXISTS` sessizce atlar
  ama `CREATE INDEX` atlamaz); çözüm: index'i göçten SONRA, constructor'da ayrıca kur. (2) `programs` tablosunu `DROP` ederken `program_versions`
  tablosunun FK'si (`program_id REFERENCES programs(id)`) reddediyordu; çözüm: göç `PRAGMA foreign_keys = OFF/ON` ile sarmalandı (aynı desen
  `auth-db.js`'de zaten vardı).
- **Testler:** `backend/programs/library-split.test.js` (8: kütüphaneler arası bağımsızlık, `findProgram`/`saveText`/`renameProgram` sınırlaması,
  `library:null` davranışı, `compareMachine`/`matrix` kapsamı, HTTP `?library=` doğrulaması, sentetik eski-şema göç testi) + var olan 5 test
  dosyasındaki (`bulk-import`, `delete`, `library-rename`, `library-rename-machine`, `push`) ~20 çağrı noktası yeni imzaya (`findProgram(library,
  customer, name)`, `listBackups(library, customer, name)`) uyduruldu. `npm test` 595/595 yeşil.
- **Tarayıcıda gerçek yerel `data/library.db`'ye karşı denendi:** kütüphane seçici her iki yerde de doğru veriyi getiriyor (ör. `CNC-03`
  kütüphanesinde oluşturulan bir program `Ortak`a geçince görünmüyor — kütüphaneler arası yalıtım doğrulandı), toplu alım penceresindeki radyo
  sorusu doğru şekilde çıkıyor. Test için oluşturulan geçici program (`TEST-SPLIT-01`) temizlendi.
- **Henüz yapılmayan (kullanıcı "önce kütüphane bölünmesiyle başlayalım" dedi, bilerek kapsam dışı bırakıldı):** bitmiş ürün depo akışı (iş emri
  bitince Geçici depoya Mikro fişiyle aktarım, paketlemeden Merkez'e sevk) — henüz tasarlanmadı/yazılmadı. (Kütüphaneyi flash/USB'ye aktarma ZIP
  indirmesi aşağıdaki "Kütüphaneyi ZIP olarak dışa aktarma" bölümünde AYNI oturumda tamamlandı.)

**Kütüphaneyi ZIP olarak dışa aktarma — flash/USB'ye kopyalamak için (2026-11-03, kullanıcı isteği):** "CNC-01'e girip toplu çektiğimiz programları
doğrudan bir flasha aktarabilir miyiz" sorusuna cevap: Program kütüphanesi ekranının başlığında ve her tezgahın kendi "Programlar" panelinde
**"ZIP olarak indir"** bağlantısı — seçili kütüphanedeki (ortak ya da o tezgahın kendisi) **her programın en son sürümünü**, müşteri klasör
yapısını koruyarak (kök programlar ZIP'in kökünde, `MUSTERI_A/SR001.013` gibi klasörlü programlar kendi klasöründe) **tek bir `.zip` dosyasına**
paketler; kullanıcı bu dosyayı normal bir indirme gibi alır ve istediği bir flash/USB belleğe elle kopyalar (tarayıcıdan doğrudan bir USB
sürücüsüne yazma mümkün değil — bu zaten plan aşamasında "ZIP indirme yeterli" diye netleşmişti).
- **Sıfır dış bağımlılık korundu:** `backend/programs/zip-writer.js` — `node:zlib`'in yerleşik `deflateRawSync`/`crc32`'si dışında hiçbir şeye
  ihtiyaç duymayan, bağımsız bir ZIP32 yazıcı (yalnız yazma; `backend/pdf-merge.js`'in PDF için yaptığı elle-ikili-format yaklaşımıyla aynı
  desen). Metin gibi sıkışan içerik `deflate` ile yazılır; zaten küçük/sıkışmayan içerik (deflate çıktısı büyürse) **store** (sıkıştırmasız)
  yazılır — tek dosyalık programlar için fazladan şişme olmasın. **Windows'un kendi `Expand-Archive`'ı ile elle çapraz doğrulandı** (bu modülün
  kendi test okuyucusuna değil, bağımsız bir araca karşı): kök ve klasörlü dosyalar, store VE deflate girdileri doğru ad/klasör/içerikle açıldı.
- **Uç:** `GET /api/library/export.zip?library=` (`library` vars. `ortak`, geçersizse 400) → `application/zip`, `Content-Disposition: attachment;
  filename="<kütüphane>-kutuphane.zip"`. `library.js` `exportZip(library)`, veri `library-db.js` `exportEntries(library)` (tek SQL sorgusu: her
  programın en son sürümü + içeriği, `listPrograms` + program başına `getVersion` döngüsü yerine). Boş kütüphane geçerli (0 girdili) bir ZIP
  döner — hata değil.
- **Testler:** `backend/programs/zip-writer.test.js` (5: boş liste, kök+klasörlü yol, store/deflate seçimi, çok dosyalı sıralı okuma — kendi
  test-amaçlı ZIP okuyucusuyla) + `backend/programs/export-zip.test.js` (4: en son sürümün paketlenmesi, kütüphaneler arası sızıntı olmaması, boş
  kütüphane, HTTP uç + yanlış `library` 400). `npm test` 604/604 yeşil.
- **Tarayıcıda gerçek sunucuya (dev, gerçek `data/library.db`) karşı denendi:** her iki düğme de (ana ekran "ortak", tezgah paneli kendi
  kütüphanesi) doğru `?library=` ile doğru `Content-Type`/`Content-Disposition` döndürüyor; konsolda hata yok. Gerçek veri yazılmadan (yalnız
  okuma) test edildi, veritabanına dokunulmadı.

**Program editörü (2026-10-08):** yeni NC programı doğrudan üründe yazılır ("Yeni program yaz…") ya da var olan programın bir
sürümü düzenlenir ("Düzenle…"); kaydedince kütüphanede **yeni sürüm** olur (eski sürümler aynen kalır), "Kaydet ve tezgaha gönder…"
gönderme penceresini o programla açar (orada ayrı onay var). Genel amaçlı kod editörü DEĞİL: satır numarası, imleç konumu,
**kaydetmeden önce değişiklik farkı (diff)**; bul-değiştir yok. **Söz dizimi denetimi/simülasyon yok** (içerik yorumlanmaz ilkesi).
Satır sonu (CRLF/LF) ve kodlama (UTF-8/Latin-1, BOM korunur) sunucuda uygulanır (`library.js` `decodeText`/`encodeText`/`saveText`);
dokunulmayan dosya bayt bayt aynı çıkar (`preview().roundTrip`, karışık satır sonu bildirilir). Aynı (müşteri, ad) ile "yeni program"
409; editör açılırken başka sürüm oluştuysa 409 `newer-version` (arayüz "yine de kaydet" sunar).

**Kütüphanede program adını değiştirme (2026-10-26):** program ayrıntısında "Adını değiştir…" (`library-rename-view.js`); **kütüphane
kaydının** adı değişir, aynı müşteri klasöründe (klasör taşıma yok), sürümler/içerik/gönderme geçmişi dokunulmaz. Aynı (büyük/küçük harf
duyarsız) ada 409; `program_backups` (toplu gönderimde ezilen tornadaki yedekler) aynı adla izlenebilsin diye yeni adla birlikte taşınır, ama
`transfers` (gönderme geçmişi, donmuş kayıt) ve `machine_programs` (son taramadaki envanter, fiziksel gerçek) BİLEREK değişmez. Denetim kaydı
`library_log`'a `program-yeniden-adlandirma` olarak yazılır (eski/yeni ad). Uç: `POST /api/library/programs/:id/rename` (`{name}`, 200/400/404/409).
Testi `backend/programs/library-rename.test.js` (9).

**Tornadaki dosyanın adı da değiştirilir (2026-10-30, kullanıcı isteği):** "yalnız kütüphanede değişiyor, tezgahta da değişsin" — rename
penceresi artık bu programın **kopyası olan tezgahları** (matristen, `status` "tezgahta-yok"/"taranmadı" dışındaki her durum: güncel/eski/farklı/
belirsiz) gösterir ve kaydedince o tezgahlardaki dosyayı da **FTP RNFR/RNTO** ile yeniden adlandırır (**içerik hiç dokunulmaz**, yalnız ad; yeniden
yükleme/doğrulama gerekmez — toplu göndermenin aksine). Kopyası olan tezgah yoksa davranış eskisi gibi kalır (yalnız kütüphane, onay istenmez).
- **Ayrı bir gerçek tezgah YAZMASI olduğu için ayrıca onay ister:** 1 tezgah → tezgah kimliği, >1 tezgah → tezgah **SAYISI** (kütüphaneden toplu
  silmedeki "yanlış seçimi önler" deseniyle aynı); 0 tezgah → hiç FTP'ye gidilmez. Bu onay, kütüphane adının zaten değişmiş olmasını ENGELLEMEZ:
  tezgah adımı reddedilir/başarısız olursa kütüphane adı yine de değişmiş kalır (geri alınmaz), sonuç ayrıca bildirilir — rename'in zaten var olan
  "tezgahtaki dosya eski adla kalabilir" toleransının doğal uzantısı.
- **Her tezgah BAĞIMSIZ değerlendirilir** (`MachineFiles.renameAcrossMachines` → tezgah başına `#doRenameOnMachine`, sıralı): model kapısı kapalıysa,
  tezgah başka bir işlemle meşgulse, **canlı veri yoksa** (ajan bağlı değil: hangi programın çalıştığı bilinmiyor, riske atılmaz — gönderme'deki
  `unknown-state` onayının aksine burada ek onay İSTENMEZ, o tezgah için sessizce **atlanır**), çalışan/seçili programsa, ya da **hedefte zaten o
  adda dosya varsa** (ÜZERİNE YAZILMAZ) o tezgah için atlanır/reddedilir; diğerlerini etkilemez. Tezgahta dosya artık yoksa (`bulunamadı`) envanterdeki
  artık kayıt da kaldırılır. Her deneme (reddedilenler dahil) `transfers` tablosuna **`kind='yeniden-adlandirma'`** ile yazılır (adımlar: `on-kontrol`,
  `yeniden-adlandir`, `dogrula`); başarılı olursa `machine_programs` (envanter) satırı da yeni adla güncellenir (`LibraryDb.renameInventoryEntry`).
- Uç: `POST /api/library/programs/:id/rename-on-machines` (`{customer, oldName, newName, machineIds, confirm}` → `{machines, results[]}`; `machineIds`
  **dashboard'un ekranda gösterdiği** liste — sunucu kendi envanterinden yeniden hesaplamaz, onay metni ekranla birebir tutarlı kalsın diye).
- Testi `backend/programs/library-rename-machine.test.js` (11: tek/çoklu tezgah onayı, çalışan program korunur, hedef ad çakışması, dosya yok,
  canlı veri yok, model kapısı, `TRANSFER_DISABLED`, HTTP). **`npm run demo:programlar`'daki İKİ sahte tornaya (CNC-07, CNC-08) karşı tarayıcıda
  uçtan uca denendi**: 2 tezgahlı bir programda onay "2" istendi, ikisi de bağımsız `RNFR`/`RNTO` ile değişti, gönderme geçmişinde "↻ yeniden
  adlandırma" satırı olarak ✓ Başarılı görünüdü; 0 tezgahlı bir programda (kök, hiç taranmamış) onay hiç istenmedi, yalnız kütüphane ucu gitti.
  **Yan bulgu (bu testte bulunup düzeltildi):** "Kütüphaneden silinenler" ekranı `library_log`'daki HER satırı (silme VE 2026-10-26'dan beri
  yeniden adlandırma da buraya yazıyordu) "− silindi" diye gösteriyordu — rename kaydı yanlışlıkla silinmiş gibi görünüyordu. Ekran "Kütüphane
  kayıt defteri" oldu, satır kendi `action`'ına göre çizilir (`library-view.js` `renderLibLog`).
- **GERÇEK TORNADA DENENMEDİ** (yalnız sahte FTP + demo). `RNFR`/`RNTO`'nun gerçek tornadaki davranışı §3'teki "doğrulanmayanlar" listesinde zaten
  var (toplu gönderme de aynı birincil ilkele dayanıyor); bu özellik ekstra olarak gerçek tornada hiç yük (büyük klasör, çok sayıda eşzamanlı
  tezgah) altında denenmedi.

**Tezgahta yeni müşteri klasörü (2026-10-08):** gönderme klasör AÇMAZ; klasör ayrı, onaylı bir işlemle açılır
(`MachineFiles.createFolder`, FTP `MKD`; tek tezgah, tezgah kimliğini yazarak onay, denetim kaydı `kind='klasor'`). Ad: yalnız
ASCII `[A-Za-z0-9_.-]` ≤40 (Türkçe karakter yok: CE kod sayfası doğrulanmadı). Var olan klasör/dosya adıyla açılmaz; açılan klasör
LIST + CWD ile doğrulanır. **Klasör silme (RMD) üründe YOKTUR.** Gönderme ile aynı kapılar: `TRANSFER_DISABLED`, model kapısı (22TB).
**Yalnız sahte FTP sunucusunda denendi (MKD yanıtı 257 varsayımı); gerçek tornada henüz denenmedi.**

**Toplu içeri alma (2026-10-12):** tezgah panelinde "Tüm programları kütüphaneye al…" bir tornadaki TÜM programları tek akışla alır;
tornaya **yalnız okuma** yapılır (TRANSFER_DISABLED ve 22TB kapısı engellemez). İki aşama (`backend/programs/bulk-import.js`,
`MachineFiles.startImportPlan/getImportPlan/importPlanDiff/applyImport`): (1) **Plan** arka planda çalışır (ilerleme gösterilir, tezgah kilitli,
dosyalar sıralı ve `pauseMs` aralıklı okunur): her dosya indirilir ve kütüphaneye göre sınıflanır — **yeni** (kütüphanede yok), **ayni** (içerik bir
sürümle aynı), **çakışma** (aynı ad, hiçbir sürümle tutmayan içerik; yalnız CRLF/LF farkıysa `eolOnlyVersion` işaretlenir; tarih ipucu
`modifiedHint`), **alınamayan** (ad kuralına uymayan, >1 MB, boş, ikili, `ZZUP/ZZRB` artığı). İndirilen içerik bellekte 30 dk tutulur (en fazla 100 MB,
15 dk). Plan sonunda tezgah envanteri de tazelenir. (2) **Uygula**: yeniler alınır (klasör bazında çıkarılabilir); **çakışmalar OTOMATİK alınmaz** —
her biri için fark gösterilir ve "yeni sürüm olarak al" / "atla" seçilir (toplu düğmeler: hepsini al / hepsini atla / yalnız satır sonu farklıları al).
İçerik plandan gelir (kullanıcının farkını gördüğü baytlar AYNEN), uygulama tornaya bağlanmaz, aynı plan tekrar uygulanırsa yeni sürüm açılmaz.
Alınan sürümlerin `source=tezgah-tarama`, `created_by` = kullanıcı, `note` = "<tezgah> toplu alım".

**Tornadan program silme (2026-10-12, FTP `DELE`):** tezgah panelinde dosya satırında "Sil…". **Geri dönüşsüz**, bu yüzden: (a) **silme kapısı** — yazma kapısından
(`sendPolicy`) geçer VE modelin `fileTransfer.deleteEnabled` değeri true olmalı. **11TB için 2026-10-13'te fabrika sahibi kararıyla AÇILDI** (`config/drivers.json`);
**22TB'de yazma 2026-10-30'da açılmasına RAĞMEN silme AYRICA ve hâlâ kapalı** (`deleteEnabled:false`, bilinçli — geri dönüşsüz, önce yazma kendi başına doğrulanmalı). **`DELE` gerçek tornada hâlâ denenmedi**: ilk silme kendi gönderdiğimiz bir `ZZTEST…` dosyasıyla olmalı.
**Acil kapatma: sunucuyu `DELETE_DISABLED=1` ile başlat** (yapılandırma açık olsa da silme kapanır; `DELETE_ENABLED=1` (eski doğrulama bayrağı, artık gerekmez) acil anahtardan zayıftır;
`scripts/demo-programlar.js` sahte tornalar için verir); (b) onay metni = **program adı** (birebir);
(c) ön kontrol (tornaya yalnız okuma): çalışan/seçili program silinmez, sistem dosyası (`MDIBlock`) ve klasör silinmez, kök dizin dosyası `root-target` onayı ister,
canlı veri yoksa `unknown-state`, **kütüphanede aynı içerikli (SHA) kopya yoksa `no-backup` onayı** (kopya varsa sorusuz: silinen dosya oradan yeniden gönderilebilir);
(d) `DELE`'den hemen önce dosyanın hâlâ aynı boyutta olduğu yeniden doğrulanır (operatör panelden değiştirmiş olabilir), sonra listeden kalktığı doğrulanır;
(e) her deneme (reddedilenler dahil) `transfers` tablosuna `kind='silme'` ile, silinen içeriğin SHA-256'sıyla yazılır; (f) yalnız tek dosya, **klasör silinmez**.
Uçlar: `POST /api/machines/:id/programs/delete-precheck` · `/delete`.

**Kütüphane listesi klasörlere göre gruplu (2026-10-13):** "Programlar ve tezgahlardaki durumu" artık düz tablo değil, **klasör (müşteri) başına açılır grup**: programlar çekildikleri/yüklendikleri
klasörün altında görünür; **kök (ortak alan) yalnızca tezgahın kök dizinindeki programlardır ve listenin EN SONUNDA** ayrı grupta durur. İçeri alma (tek ve toplu) zaten klasörü korur (`customer` = tezgahtaki klasör;
`backend/programs/machine-files.js` `importFromMachine`/`applyImport`); gerçek tornadaki "kök" dosyalar (`O9001` gibi) kökte kalır. 3 klasörden azsa gruplar açık gelir; açık/kapalı durum liste yenilense de hatırlanır; arama eşleşen grupları açar.
**Kütüphaneden silme (2026-10-13, geri dönüşsüz):** program (tüm sürümleriyle) kütüphaneden silinir; satırın başındaki kutuyla tek ya da çoklu seçilir ("Bu klasörün tümünü seç", "Seçilenleri kütüphaneden sil…"), program ayrıntısında "Kütüphaneden sil…".
Onay: **tek programda program adı, birden çok programda program sayısı** yazılır (sunucu da denetler; yanlışsa hiçbir şey silinmez); tek seferde en çok 500; hepsi ya da hiçbiri (tek işlem). Pencere programın hangi tezgahlarda
kopyası olduğunu gösterir ve uyarır: **tezgahlardaki dosyalara dokunulmaz ama kütüphane yedeği gidince tornadan silerken "kütüphanede kopyası var" güvencesi kalmaz**. Her silme `library_log` tablosuna yazılır
(kim, ne zaman, kaç sürüm, sürümlerin SHA-256'sı; ekranda "Kütüphaneden silinenler"). Silinen ad yeniden eklenebilir (yeni program, v1). Uçlar: `POST /api/library/programs/delete` (`ids`, `confirm`, `by`) · `GET /api/library/log`.
**Tezgahta program arama (2026-10-13):** tezgah detayındaki "Programlar" panelinde arama kutusu: program kodunu (ya da `KLASÖR\ad`) yazınca eşleşen klasörler açılır, eşleşen kısım vurgulanır, "kütüphanede var, bu tezgahta yok" listesi de aranır;
yazarken yalnız klasör listesi yenilenir (odak kaybolmaz). Kök grup burada da en sonda.

**Toplu gönderme — kütüphaneden tornaya, YEDEKLEYEREK ezer (2026-10-16, kullanıcı kararı; gerçek tornada henüz DENENMEDİ):** Amaç: tüm tornalarda aynı programlar, aynı içerik. İş akışı: bir tornadaki tüm programlar kütüphaneye alınır (toplu alım) →
ustalar editörde 500 programı tek tek düzenler (ör. yorum satırı ekler; her kayıt yeni sürüm) → tezgah panelindeki **"Toplu gönder…"** ile kütüphanenin SON sürümleri o tornaya yazılır → aynısı sıradaki tornalara (her torna ayrı plan ve ayrı onay). Tornada olup kütüphanede olmayan
programlara DOKUNULMAZ: usta onları sonra "Tüm programları kütüphaneye al…" ile çekip düzenler ve her yere gönderir; böylece kütüphane tüm tornaların birleşimi olur. Kapsam kararları: **8 tornanın hepsi** (22TB kapısı aşağıda), bir tornada eksik programlar da EKLENİR, **kök dizin (ortak alt programlar, ör. O9001) toplu gönderime GİRMEZ**
(tek tek gönderilir), **müşteri klasörü tornada yoksa program atlanır, klasör AÇILMAZ** (her klasör her tornada var), çalışan/seçili program atlanıp raporlanır (sonra yeni planla tamamlanır), üretim sırasında yapılabilir (aralıklı yazılır).
- **Plan** (`MachineFiles.startPushPlan`, arka plan, tornaya YALNIZ OKUMA, model kapısı kapalı olsa da çıkar): her kütüphane programı için `yeni` / `ezilecek` (tornadaki hâl kütüphanedeki bir sürümle aynıysa `eski`: ayrıca yedek gerekmez; hiçbirle tutmuyorsa `farkli`: `needsBackup`) / `ayni` / `atlanan` (klasör yok, çalışıyor, aynı adlı klasör);
  tornada olup kütüphanede olmayanlar `tornadaOzel` (yalnız listelenir). Boyutu bir sürümle tutmayan dosya indirilmeden "farklı" sayılır, tutanlar SHA için indirilir. Canlı veri yoksa `unknownState`: uygulama `unknown-state` onayı ister.
- **Uygulama** (`startPushApply`, arka plan; ilerleme, **durdurulabilir** (`push-stop`: o anki program biter), pencere kapansa da sürer; **onay metni = tornanın kimliği**, plan ikinci kez uygulanamaz, kaldığı yerden devam = yeni plan çıkarmak: aynı olanlar atlanır). Program başına sıra (`#pushOne`):
  1) çalışan/seçili program mı, kütüphanede plandan sonra yeni sürüm oluştu mu (oluştuysa ATLANIR: onaylanan sürüm gider); 2) geçici adla (`ZZUP`) yükle, boyut + geri okunan SHA-256 doğrula (bozuk iletim tornadaki dosyaya hiç dokunmaz); 3) varsa **eski dosyayı yan ada al** (`ZZRB`, RNFR/RNTO: hedef bos, ezme semantiğine GÜVENİLMEZ);
  4) yan adlı dosyayı OKU ve kütüphaneye yedekle (`program_backups`; kütüphanedeki bir sürümle aynıysa ayrıca yedek yok) — yedek yazılamazsa eski hâl geri konur ve yazılmaz; 5) geçici dosyayı nihai ada çevir, geri oku, doğrula; 6) yan adlı dosyayı sil (`DELE`; silinemezse KALIR ve raporlanır, yazma başarılı sayılır).
  **Her hatada geri alma** (yeni FTP oturumuyla): geçici dosya silinir, yan adlı eski hâl asıl adına konur, doğrulanamayan yeni dosya silinir; geri alma da başarısız olursa durum `dogrulanamadi` ve hata metni eski hâlin tornadaki yan adını yazar (veri kaybı yok). Silme yalnız kendi ürettiğimiz `ZZUP`/`ZZRB` adları ve kendi yeni dosyamız içindir (testle zorlanır).
  Operatör dosyayı plandan sonra değiştirdiyse yedeklenen PLAN ANINDAKİ değil O ANKİ hâldir (yan ada alıp sonra okumak yarışı kapatır). Bağlantı kopması 3 yeniden bağlanmaya kadar denenir, sonra kalanlar `hata` olur; tornadaki dosyalar eski hâlinde kalır.
- **Yedekler** (`program_backups`, `library.db`): sürüm DEĞİL (sürüm numaralarını ve "güncel sürüm" mantığını bozmaz; aynı (klasör, ad, SHA) bir kez saklanır). Program sayfasında "Tornalardan alınan yedekler": indir ve **"Yeni sürüm olarak al"** (`POST /api/library/backups/:id/restore`; kaynak `yedek`).
- **Denetim:** her program için `transfers` tablosunda `kind='toplu'` kaydı (kim, ne zaman, SHA, adımlar `yedek`/`yedek-temizle`/`geri-al`...); atlananlar `reddedildi` olarak yazılır, "zaten aynı" olanlar yazılmaz (gürültü).
- **Kapılar:** `TRANSFER_DISABLED`, model kapısı (`sendPolicy`; plan her modelde çıkar, yalnız uygulama kapanır), onay metni, yalnız yönetici (`policy.js` varsayılan reddet; testli). **22TB'de 2026-10-30'dan beri AÇIK** (kullanıcı kararı, bkz. §3 "22B PC Simulator"): aşağıdaki test betiği henüz 22TB tornada çalıştırılıp doğrulanmadı, toplu gönderme o modelde hiç denenmedi — ilk denemede küçük ve geri alınabilir başla (tek müşteri klasörü).
- **Uçlar:** `POST /api/machines/:id/programs/push-plan {folders?}` (202 `planId`) · `GET .../push-plan/:planId` (plan + `apply` ilerleme/sonuç) · `POST .../push-apply {planId, confirm, acks?, skipKeys?}` (202) · `POST .../push-stop {planId}` · `GET /api/library/programs/:id` artık `backups` döner · `GET /api/library/backups/:id[?download=1]` · `POST /api/library/backups/:id/restore`.
- **Dosyalar:** `backend/programs/machine-files.js` (plan/uygulama/geri alma), `library-db.js` (`program_backups`), `library.js` (`restoreBackup`, `ROLLBACK_PREFIX`), `bulk-import.js` (plan deposu: uygulaması süren plan atılmaz, `publicPushPlan`), `routes.js`, `dashboard/bulk-push-view.js` (plan → inceleme/onay → ilerleme → sonuç), `dashboard/library-view.js`.
  **Testi:** `backend/programs/push.test.js` (18: sınıflandırma, yedekleyerek ezme, kapılar, bozuk iletim, RNTO/DELE hataları, geri alma ve geri almanın da başarısız olması, yarış (operatör düzeltmesi, çalışan program, yeni sürüm), bağlantı kopması, durdurma, yedek geri alma, HTTP); kritik davranışlar kasıtlı bozularak testlerin yakaladığı doğrulandı (mutasyon). Sahte FTP: `failRntoWhen`, `failDeleWhen`.
  **GERÇEK TORNADA DENENMEDİ:** yalnız sahte FTP + demo (`npm run demo:programlar`, CNC-07/CNC-08 sahte). Ürünün dayandığı ve gerçek tornada ölçülmemiş işlemler: yan ada alma sonrası okuma, `DELE` (hiç denenmedi), 22TB'ye yazma. **`tools/torna-test/ezme-testi.ps1`** (fabrika PC'sinde: `.\ezme-testi.ps1 -TornaIp <ip> -Klasor <var olan klasör>`) tornada yalnız `ZZTEST…` adlı kendi dosyalarını oluşturup
  sıra ile dener (STOR/RETR, RNTO hedef boşken, RNTO hedef doluyken (bilgi), ürünün tam sırası, DELE) ve temizler; sahte tornada dört senaryoyla doğrulandı. **Önce 11TB'de bir tornada, sonra 22TB'de çalıştırılmalı.** Yan ada alma/silme çalışmazsa toplu gönderme o tornada kullanılmamalı.
  **Bilinmeyen / risk:** kontrolcünün belleğine yüklenmiş bir programın dosyasını diskte değiştirmek kontrolcüyü etkiler mi (şimdilik yazılan program aktif olmaz, operatör panelden yeniden seçer); 500 programın tornaya yazılma süresi (tahmin 15–60 dk, ölçülmedi).

**Ekranlar:** sol menü "Program kütüphanesi" (`#/programlar`, `#/programlar/<id>`): yükleme,
program × tezgah matrisi (✓ güncel, ▼ eski, ≠ farklı, ? doğrulanmadı, — yok, · taranmadı),
sürümler/önizleme/indirme, gönderme geçmişi. Tezgah detayında "Programlar" paneli: tara,
klasörlere göre liste, "Kütüphaneye al", "Program gönder…". Gönderme penceresi:
program/sürüm/hedef klasör → **ön kontrol** → (uyarılar için onay) → **tezgah kimliğini yazarak
onay** → sonuç ve adım adım kayıt. Kütüphane ekranında "Yeni program yaz…", program ayrıntısında "Düzenle…" (editör);
gönderme penceresinde ve tezgah panelinde "Yeni klasör…" (hedef klasör tezgahta yoksa).

**Dosyalar:** `ftp-client.js` (`node:net`, sıfır bağımlılık; yalnızca gereken FTP komutları, `MKD` var, klasör silme
`RMD` bilerek YOK; komut enjeksiyonu/yol gezinmesi reddedilir) · `list-parse.js` (DOS ve UNIX LIST) ·
`library-db.js` (SQLite; `transfers.kind`) · `library.js` (doğrulama, karşılaştırma, matris, editör metin çevirisi) ·
`machine-files.js` (**tüm güvenlik denetimi burada**: tarama, içeri alma, ön kontrol, gönderme, klasör açma)
· `routes.js` (HTTP) · `test/mock-ftp.js` (Windows CE FTP'yi taklit eden **sahte sunucu**;
gerçek torna 8'in 2026-10-07 protokol diyaloğundan) · `test/harness.js`.

**Gönderme kuralları (kodda zorlanır, testleri `transfer.test.js`):**
1. Dosya **gönderilir, asla çalıştırılmaz/seçilmez**.
2. Hedefte aynı ad varsa **ÜZERİNE YAZILMAZ** (büyük/küçük harf duyarsız: CE öyle). Üzerine yazma
   modu **yok** (`overwriteEnabled: false`); gerçek tornada `RNTO`/`DELE` ezme semantiği ölçülmeden
   açılmamalı. **TEK İSTİSNA: "Toplu gönder"** (aşağıda): kullanıcının planda onayladığı dosyaların üzerine, tornadaki eski hâl ÖNCE kütüphaneye
   yedeklenerek ve **ezme semantiğine dayanmadan** (eski dosya yan ada alınır) yazılır.
3. Tezgahta **çalışan/seçili programın adıyla** gönderilmez. Canlı veri yoksa (ajan kapalı)
   çalışan program bilinmez → kullanıcı açıkça onaylamadan gönderilmez (`unknown-state`).
   Kök dizine (müşterisiz, ortak alan) gönderme de ayrıca onay ister (`root-target`).
4. Önce **geçici adla** (`ZZUP` + 6 rakam) yüklenir → boyut ve **geri okunup SHA-256** doğrulanır →
   `RNFR/RNTO` ile nihai ada çevrilir → yine doğrulanır. Yarım dosya nihai adla görünmez.
5. Doğrulama tutmazsa kendi oluşturduğumuz dosya silinir; **başkasının dosyasına dokunulmaz**
   (`DELE` yalnızca `ZZUP…` geçici adı ve SHA'sı tutmayan kendi nihai dosyamız için; testle denetlenir. **İstisna: kullanıcının
   açıkça başlattığı "Tornadan program silme"**, yukarıdaki kapılarla; silme akışı `transfer.test.js`'in bu kuralından ayrı `delete.test.js`'te sınanır.)
6. **Onay metni = tezgah kimliği** (`CNC-08`); sunucu da denetler. Genel "onaylıyorum" kabul edilmez.
7. Her gönderme (reddedilenler dahil) `transfers` tablosuna yazılır: kim (`by` + istemci IP), ne zaman,
   hangi program/sürüm/tezgah/klasör, SHA, adımlar, sonuç.
8. Bir tezgaha aynı anda **tek işlem** (tarama/gönderme/içeri alma); ikincisi `409`.
9. **Gönderme klasör açmaz**: hedef klasör tezgahta yoksa ön kontrol engeller. Yeni müşteri klasörü yalnızca `createFolder` ile
   (ayrı, tezgah kimliğiyle onaylı işlem, bkz. yukarıdaki "Tezgahta yeni müşteri klasörü"); klasör SİLME yoktur.
10. Kütüphaneye ad: `[A-Za-z0-9_.() -]{1,40}` (**boşluk ve parantez 2026-11-11'de eklendi** — gerçek tornalarda
    aynı ürünün farklı takımla/bekleme süresiyle yapılan varyantı "SR001.001 (2)" gibi, Windows'un "aynı adlı
    dosya var" ekiyle adlandırılıyor; bilinçli olarak tam bir blacklist'e geçilmedi, yalnız gerçekte görülen bu
    iki karakter eklendi — Türkçe harfler gibi FTP'de hiç denenmemiş karakterler sessizce açılmadı), `ZZUP`/`ZZRB`
    ile başlamaz; dosya ≤ 1 MB, metin (NUL yok). `backend/programs/ftp-client.js` komut satırını düz template
    string ile kurduğu için (RETR/STOR/RNFR/RNTO) boşluktan sonraki her şey FTP'de zaten yol argümanı (RFC 959,
    kaçış/tırnaklama gerekmez); satır sonu karakterleri whitelist'te olmadığı için komut enjeksiyonu hâlâ imkansız.
11. **Kontrolcü modeline göre kapı:** sürücü kaydında modelin `fileTransfer.sendEnabled` değeri açıkça `false` ise
    (şu an **22TB**: gerçek tezgahta hiç denenmedi) ön kontrol "engel" verir, `send` 422 ile reddeder ve **FTP'ye hiç
    bağlanılmaz**; tarama/içeri alma (salt okunur) çalışır. Gerçek tezgahta doğrulanınca `true` yapılır
    (`sendPolicy()` in `machine-files.js`; testi `backend/models.test.js`). Aynı kapı **klasör açmayı** da kapatır (tornaya yazma).

**Ayarlar / ortam değişkenleri:** `DELETE_DISABLED=1` tornadan silmeyi (FTP `DELE`) her durumda kapatan acil anahtar · `PLANNING_DB_FILE` (varsayılan `data/planlama.db`; planlama: ürün kartları, siparişler, eşlemeler; **ayrıca yedeklenmeli**) · `AUTH_DB_FILE` (varsayılan `data/auth.db`, **ayrıca yedeklenmeli**) · `AUTH_DISABLED=1` (aşağıda) · `TRANSFER_DISABLED=1` gönderme tamamen kapanır (kütüphane,
tarama, ön kontrol çalışır) · `LIBRARY_DB_FILE` (varsayılan `data/library.db`; telemetri DB'sinden
**ayrı**, budanmaz, **ayrıca yedeklenmeli**) · `MACHINES_FILE` (envanter dosyasını değiştirir:
demo/test) · tezgah başına isteğe bağlı `ftpPort` (envanter) · sürücü kaydında `fileTransfer`
(`config/drivers.json`: protokol, port, kullanıcı, kök).

### Üretim adedi ve vardiya raporu (0.7.0, 2026-10-12)

Tezgahın parça sayacından **kaç adet, hangi programdan, hangi vardiyada, kaç saniyede** üretildiği sayılır ve gösterilir. Telemetri yolunun parçasıdır
(salt okunur; ajan/protokol değişmedi, backend mevcut `partCount/partTotal/cycleTimeSec/program` alanlarını kullanır).
- **Üretim olayı** (`backend/production.js` `PartTracker`, tablo `production` in `telemetry.db`): her mesajda sayaç izlenir, **sayaç arttığında bir satır**
  (zaman, program, adet, durum, çevrim süresi). Örnekler 7 günde silinir, bu satırlar **400 gün** saklanır; raporlar buradan gelir. Gerçek kayıtla doğrulandı:
  26 olay / 30 adet = tezgah sayacı farkı (18104 → 18134).
  - Adet = `partTotal` farkı (o kıpırdamadıysa `partCount`). **Fabrikada operatör vardiya başında "Parça"yı 0'a çeker** (ÖMÜR BOYU sayaç `ToplamParça` akmaya devam eder, 2026-10-12 kullanıcı teyidi): sıfırlamanın kendisi üretim sayılmaz ve ToplamParça farkı sıfırlamayla aynı saniyede biten parçayı ve veri kopukluğunda yapılanları da sayar (kayıp yok; simülasyonla sınandı). Ömür boyu sayaç okunamıyorsa/durmuşsa sayaç geri gidince görülen yeni değer "sıfırlamadan beri yapılan parça" sayılır (makul sınırı aşarsa `suspect`); taban her durumda yenilenir.
  - **Program** = ana program (`mainProgram`, yoksa `program`); alt program geçici geçişi parçayı bölmez. Aynı mesajda program değiştiyse parça ESKİ programındır.
  - **Çevrim süresi** (`cycle_sec`) = kontrolcünün çevrim sayacının parça artmadan önceki **tepe değeri** (gerçek tezgahta 22–27 sn, temiz). İki parça arası fark KULLANILMAZ:
    duruşları (157 sn, 43 sn…) içerir ve şişer. Pencere eksik olabilirse (sunucu çevrimin ortasında başladı, veri kopukluğu, program değişti) ya da adet 1'den büyükse
    **`NULL`** (tahmin yazılmaz); ortalama yalnız süresi bilinen olaylardan hesaplanır, hiç yoksa ekranda süre görünmez.
  - **Makul olmayan sıçrama** (geçen sürede üretilemeyecek fark: sayaç elle ayarlanmış) `suspect` işaretlenir ve **toplamlara katılmaz**; raporda "N sayaç sıçraması sayılmadı" diye ayrıca yazılır.
  - **Veri kopukluğundan / sunucu kapalıyken** artan adet gerçektir (tezgah sayacı arttı) ve sayılır, ama **zamanı kesin değildir** (`gap_ms` > 0): raporda `*` ile "vardiyası yaklaşık" notu.
    Yeniden başlamada taban, tezgahın son kayıtlı örneğidir (`lastCounters`).
  - **Geriye doldurma:** ilk açılışta (`meta` bayrağı, bir kez) mevcut 7 günlük örneklerden olaylar çıkarılır; böylece güncellemeden hemen sonra "bu vardiya" boş görünmez
    (bu olayların çevrim süresi yoktur: örnekler seyreltilmiş, uydurulmaz).
- **Vardiyalar** (`shared/shifts.js`, yerel saat): **Gündüz 07–19, Gece 19–07**. **Üretim günü = vardiyanın başladığı gün** (13 Ekim 03:00 = 12 Ekim gecesi). Vardiya değişirse yalnız `SHIFTS` listesi değişir.
- **Tezgah detayında "Üretim · vardiya adetleri" paneli** (`dashboard/production-view.js`): seçili üretim günü/aralığı için program başına Gündüz / Gece / Toplam, **adedin yanında parça süresi**
  ("120 adet · 24 sn"); **tarih seçimi (2026-10-13):** takvim (başlangıç/bitiş kutuları: tek gün ya da aralık, en çok 93 gün), hazır seçimler (Bugün / Dün / Son 7 gün / Son 30 gün), ◀ ▶ ile **aynı uzunlukta** önceki/sonraki aralık
  (sunucu `prevRange`/`nextRange` verir; sonraki bugünün üretim gününü aşmaz); aralıkta **"Gün gün"** tablosu; şu an süren vardiya işaretli; viewer de görür. Tarih kutuları bir kez kurulur, yalnız gövde yenilenir (seçim yaparken bozulmaz).
- **Program geçişleri (2026-10-13): "hangi programa hangi saatte geçildi, hangisi ne zaman bitti"** (`backend/program-runs.js`, tablo `program_runs` in `telemetry.db`, 400 gün): panelde ve "Üretim raporu"nda ("Program geçişleri" görünümü) satır = bir program çalışma aralığı:
  başladı, bitti (ya da "devam ediyor"), süre, **o aralıkta üretilen adet**, vardiya (başlangıç → bitiş vardiyası), ◂ ▸ = aralık seçilen tarihlerin dışına taşıyor (adet yalnız seçilen aralıktan sayılır). CSV: `/api/production/runs.csv`.
  Kurallar: program = ana program (`programOf`, adetle aynı kaynak); **okunamayan program (null) değişiklik sayılmaz**; program değişince eski aralık yenisinin başladığı anda biter; **10 dk'dan uzun sessizlikte** (tezgah kapandı / ajan durdu) aralık son görüldüğü anda biter ve
  veri gelince (aynı program bile olsa) yeni aralık açılır; sunucu yeniden başlarsa önceki aralık tezgahın son kayıtlı örneğinde kapanır ama **aynı program 10 dk içinde dönerse aynı aralık sürer**; ilk açılışta mevcut 7 günlük örneklerden geriye doldurulur.
  Zaman = mesajın kendi zamanı (gelecekte olamaz, geri gidemez). Adet = o aralıktaki `production` olayları (program eşleşir; sınır parçası eski programındır; şüpheli sıçramalar sayılmaz). Doğrulama: `backend/program-runs.test.js` 11 test + tarayıcıda sentetik geçmişle.
  **Ortak alt program O9001 gizlenir (2026-10-26, kullanıcı isteği):** kökteki `O9001` (§3, "çubuk alma" rutini) her parçada kısaca devreye girer; kontrolcü bu sırada `MainProg`'u da `O9001` (bazen boş) gösterdiği için eskiden her çevrimde **ayrı, gürültü dolu bir satır** açılıyordu. `programOf` (`backend/production.js`) artık O9001'i (büyük/küçük harf duyarsız) **okunamayan** sayar: ne "Program geçişleri"nde ayrı satır açar ne de parça atfını böler (ana programın devamı sayılır) — mevcut "ortak alt program parçayı bölmez" kuralının doğal uzantısı. Yan etki: program değişimiyle aynı mesajda sıfırlanan çevrim-süresi penceresi artık O9001 blip'inde bozulmuyor, `cycleSec` daha az `null` çıkar. Testi `backend/production.test.js` + `backend/program-runs.test.js` (uçtan uca, gerçek `TelemetryStore.ingest` ile).
  **MDIBlock de aynı şekilde gizlenir (2026-11-09, kullanıcı isteği):** tezgah MDI kipine girince `Status`/`MainProg` kökteki sistem/MDI tamponunu (§3, torna 8'de kökte görülen 7 dosyadan biri) gösterebilir — gerçek bir parça programı değil. `programOf`'taki tek `COMMON_SUBPROGRAM` sabiti `UNREADABLE_PROGRAMS` kümesine (`O9001`, `MDIBLOCK`) genişletildi; davranış O9001 ile BİREBİR aynı (ayrı satır açmaz, parça atfını bölmez, büyük/küçük harf duyarsız). Testi aynı iki dosyaya eklendi.
- **"Üretim raporu" ekranı** (`#/uretim`, sol menü; viewer de görür): hazır aralıklar (bugün/dün/7/30 gün) ve tarih seçimi (en çok 93 gün), tezgah süzgeci,
  üç görünüm — **Makine bazlı** (tezgah → program), **Ürün (program) bazlı** (hangi tezgahlarda kaç adet), **Günlük**. Toplamlar sunucuda bir kez hesaplanır
  (`backend/production-report.js`), ekran ve CSV aynı sayıları kullanır. "Ürün" şimdilik = program adı; program adı ↔ müşteri ürün kodu eşlemesi (Mikro/iş emri) ayrı iştir.
- **CSV:** tezgah detayında **"CSV indir" artık ÖZET**: saniyelik satırlar yok; yalnız her üretilen parça (zaman, program, adet, sayaçlar, çevrim_sn) ve durum / program / alarm
  değişimleri (`compactMachineCsv`). Eski her-örnek dökümü **"Ham CSV"** (`export.csv?format=ham`). Üretim raporu CSV'leri: `view=makine|urun|gunluk` (günlük = tarih × vardiya × tezgah × program, Excel özet tablosu için).

### Planlama modülü (A: ürünler, siparişler, program eşleme — 0.8.0; B: iş emri — 0.9.0; C: üretim yaşam döngüsü — 0.10.0; T: fabrika PC'si operatör ekranı — 0.11.0; K: ürün tanıtım kartı ve kasa — 0.12.0; D: hammadde ve sarfiyat — 0.13.0; E: verimlilik ve duruş raporları — 0.14.0; GKK, ilk onay, teknik resim PDF'leri, ürüne göre ölçü ve izleyici erişimi — 0.17.0)

İkinci ürün (Mikro / iş emri / hammadde / verimlilik) için temel. **Tasarım ve aşamalar: `PLANLAMA-TASARIM.md`** (A–G ve T/K; A, B, C, T, D, E ve K'nın ilk kısmı — ürün tanıtım kartı/kasa — yapıldı). Telemetriden **ayrı modül**
(`backend/planning/`, ayrı veritabanı `data/planlama.db`, **ayrıca yedeklenmeli**; `PLANNING_DB_FILE`). Telemetri kodunu import etmez: tornalarda görülen program adları
`TelemetryDb.productionPrograms()` ile dışarıdan verilir. Uçlar `/api/planning/*` **çoğu yalnız admin** (izin tablosunda varsayılan reddet; okuma uçlarından bir kısmı 0.17.0'dan beri izleyiciye (viewer) de açık, bkz. aşağıdaki 0.17.0 bölümü). **Ayrı uygulama (0.9.1, 2026-10-12 kullanıcı kararı):** girişten sonra **uygulama seçim ekranı** (`#/uygulamalar`, `dashboard/apps.js`) çıkar: **CNC Telemetri** ya da **Planlama**. Telemetri'nin menüsünde Planlama yoktur; Planlama'nın kendi yan menüsü (`renderPlanningNav`: İş emirleri · Ürün kartları · Siparişler · Program eşleme), kendi üst çubuk yazısı vardır, tezgah listesi, canlı bağlantı göstergesi ve alt bilgi (mesaj sayısı) görünmez. Üst çubuktaki "Uygulamalar" düğmesi seçime döner. Adres boşsa admin seçim ekranını görür; **tek uygulamalı kullanıcı (operatör: yalnız Planlama) seçim ekranını hiç görmez**, doğrudan girer; izleyici (viewer) 0.17.0'dan beri iki uygulamayı da görür (Planlama'da yalnız okuma). Hangi rolün hangi uygulamayı göreceği `apps.js` `APPS[].roles` içinde yalnız kolaylıktır; yetkiyi sunucu verir (`policy.js`). Testi `backend/apps.test.js`. **Gerçek kurulumda ve gerçek viewer oturumuyla tarayıcıda denenmedi** (mantık birim testli, admin akışı demo'da denendi).
- **Ürün kartı** (`products`): anahtar katlanmış stok kodu (`Nİ002.001` = `NI002.001`); ad, müşteri ürün kodu, hammadde, alternatif hammadde, **tam boy (mm)**, net/brüt ağırlık, planlanan çevrim sn, not.
  **Birimler:** ağırlık **kg** (Excel'deki "BRÜT GR/NET GR" kolonları aslında kg: 0,0179 = 17,9 g; ekranda gram), uzunluk mm, süre sn. Net > brüt reddedilir (dara = brüt − net = talaş; Mikro stok kartıyla doğrulandı).
  Elle düzenlenen kart (`edited`) CSV içeri almada **ezilmez**, yalnız boş alanları dolar.
- **Excel'den CSV içeri alma** (`importers.js`, `csv-read.js`; bağımlılık yok): "CSV UTF-8" ya da eski Windows-1254, `;`/`,`/sekme, Türkçe ondalık virgül ve `gg.aa.yyyy`; **boş satırlar atlanır**
  (Excel biçimli boş alanı yüz binlerce satır olarak dışa aktarabilir; sınır 64 MB). Dosya türü **başlıklardan** tanınır: *iş emirleri listesi* (PLANLANAN: ALEN KOD, MAMÜL ADI …) → ürün kartları
  (her ürün için **en son iş emri**); *sipariş dosyası* (_SIPARIS: Mamul_Kodu, Evrak_No, Must_Sip_No …) → sipariş satırları + ürün kartında eksik alanlar (tam boy gelir, diğerleri yalnız boşsa).
  Tekrar yükleme güvenli (idempotent, `line_key`). **Bozuk veri sessizce yutulmaz** (uyarı): bilimsel gösterimli müşteri kodu (12 haneli kodlar Excel'de `6,01E+11` olup değer kaybeder), geçersiz ürün kodu, boş süre.
  "Tam döküm" kutusu işaretliyse dosyada olmayan eski sipariş satırları gizlenir (varsayılan KAPALI; tam dosyayı yeniden yüklemek geri getirir).
- **Doğrudan `.xlsx` içeri alma (2026-10-15):** "Excel içeri al…" artık Excel çalışma kitabını olduğu gibi alır (`backend/planning/xlsx-read.js`, bağımlılıksız: ZIP + XML; `importers.js` `importXlsx`/`importFile`). Dosya türü **içerikten** anlaşılır (ZIP imzası; uzantıya/Content-Type'a bakılmaz),
  **tüm sayfalar** taranır: tanınan sayfalar (iş emirleri, sipariş, GKK, ilk onay) ayrı toplu içeri alma kaydı olarak alınır (`dosya.xlsx › SAYFA`), tanınmayanlar (kâğıt form şablonu `İŞ EMRİ`, `_SEVKIYAT`) sebebiyle birlikte "atlanan sayfalar" olarak listelenir; hiçbir sayfa tanınmazsa 400.
  Yanıt `{format:'xlsx', sheets:[{sheet, ...sayfa sonucu}], skippedSheets, warnings}`. Neden CSV'ye üstün: değerler tam hassasiyetle gelir (12 haneli müşteri kodu sayı hücresinden `601000000123`, `6,01E+11` sorunu yok), tarih hücreleri stilinden tanınıp `gg.aa.yyyy` olur,
  boş biçimli satırlar (PLANLANAN sayfasının 1.043.348. satırında unutulmuş `.` vardı) sorun değil, çok sayfa tek yüklemede. **Uyarılardaki "Satır N" Excel'deki gerçek satır numarasıdır** (`normalize.js` `sheetRow`; CSV'de boş satırlar atıldığı için dizi sırası). Aynı kitapta ikinci siparis sayfası birincinin satırlarını gizlemez.
  Okunamayanlar açık iletiyle reddedilir: eski `.xls` ve şifreli dosya (OLE2), bozuk/kesik ZIP (CRC denetlenir), şifreli ZIP girdisi. Formül hücrelerinde Excel'in kaydettiği SON hesaplanmış değer okunur. Kullanıcının gerçek dosyalarıyla denendi (iş emirleri çalışma kitabı, sipariş/sevkiyat çalışma kitabı,
  EYS.FR.011, EYS.FR.013; geçici bellek veritabanına): CSV ile aynı sayılar (281 ürün kartı, 2.550 sipariş satırı, 165 GKK kaydı) ve doğru sayfa seçimi. Testi `backend/planning/xlsx.test.js` (9, sentetik kitaplar). **Excel'in kendi CSV çıktısıyla ve alt PC'de denenmedi** (CSV yolu da aynen duruyor).
- **Tezgah başında çalışan program, iş emri bağlı olmasa da (0.19.0, 2026-10-15, kullanıcı isteği):** deneme aşamasında ustalar sisteme dokunmaz, programı çalıştırır; **iş emri ofisten (yukarıdan) bağlanır**. Her Tezgah başı kartı canlı programı gösterir:
  ad (ana program; alt program farklıysa ayrıca), **ne zamandır ve kaç parça** (telemetrinin açık program aralığından: `programRuns` enjeksiyonu = `store.db.programRuns`; aralık yoksa/başka programınsa süre ve adet BOŞ, uydurulmaz), **hangi ürün** (program eşlemesi kesin;
  yoksa kural önerisi: stok kodu / müşteri ürün kodu (programın adı müşteri ürün kodudur) / ad; birden çok aday → "belirsiz") ve veri gelmiyorsa/program okunamıyorsa bunu söyler. **İş emri bağlı DEĞİLSE** kart "İş emri bağlı değil, program çalışıyor" der ve programa uyan **bekleyen iş emirlerini**
  önerir (bu tezgaha atanmış olanlar önce); **"İş emrini bağla"** Üretime başlat penceresini açar ve başlangıcı **programın başladığı ana** doldurur (sayım o andan itibaren, en fazla 72 saat geriye; sunucu sınırı; değiştirilebilir). İş emri bağlıyken program başka ürüne eşliyse "program başka ürüne ait" uyarısı (çapraz denetim).
  Yetki: bağla düğmesi başlat ile aynı (operatör + yönetici; izleyici yalnız görür). Kodu: `planning.js` `#programInfo` (`shopOverview().machines[].program`), `dashboard/planning-shop.js` `programBlock`/`waitingBlock`, `planning-production.js` `openStartDialog({startAt, startNote})`. Testi `backend/planning/shop-program.test.js` (7). Demoda
  gerçek kayıt oynatmasıyla denendi (program bloğu, öneri, bağlama, kartın aktif iş emrine dönmesi). **Gerçek tezgahta ve fabrika PC'sinde denenmedi.**
- **Kaynak klasörü ve "Kaynak dosyadan yenile" (0.19.0, 2026-10-15, kullanıcı isteği):** Mikro sipariş girilince Excel dosyasını kendisi güncelliyor; her seferinde dosya yüklemek yerine dosya **sabit bir klasöre** konur ve düğme klasörü okur
  (`backend/planning/sources.js`, `dashboard/planning-sources.js`). Düğmeler Ürün kartları / Siparişler / GKK rapor no / İlk onay (ve İş emirleri, Program eşleme) başlığında, yalnız yönetici: **"Kaynak dosyadan yenile"** (dosya değiştiyse etiket "(N değişiklik)" olur, durum satırı dakikada bir tazelenir),
  **"Kaynak klasörü…"** (yol ayarı + dosya durumu) ve eskisi gibi "Excel içeri al…".
  - **Klasör:** yönetici ayarlar (`settings` tablosu `sources.dir`, mutlak yol, var olan dizin; ayarlı klasör ASLA oluşturulmaz); ayar yoksa varsayılan **`data/kaynak`** (`SOURCES_DIR` ortam değişkeni değiştirir; yoksa ilk bakışta oluşturulur). Kurulu PC'de `C:/CNC-Telemetri/data/kaynak`.
    Yalnız `.xlsx`/`.csv`, alt klasör yok, `~$` kilit dosyaları ve `.` ile başlayanlar atlanır. **Sunucu SYSTEM hesabıyla çalışır: ağ paylaşımı (`\\sunucu\paylaşım`) ona kapalı olabilir; Mikro dosyasını YEREL klasöre yazdırın/kopyalayın** (arayüzde de uyarılır).
  - **Değişiklik tespiti:** her dosya için son içeri alınan boyut + değiştirilme zamanı + SHA-256 saklanır (`source_files`). Aynıysa dokunulmaz; zaman değişmiş ama içerik özeti aynıysa (dosya yeniden kaydedilmiş) işlenmez; farklıysa `importFile` ile işlenir (eskiden yeniye: aynı türde en yeni dosya kazanır).
    Okunamayan/yarım yazılmış dosya `okunamadı` olur ve KAYDEDİLMEZ (bir sonraki yenilemede yeniden denenir); hiçbir biçime uymayan dosya/sayfa bir kez `atlandı` der ve değişmedikçe yeniden denenmez. Sonuç: dosya başına durum + toplamlar + **ne değişti listeleri**
    (yeni/güncellenen sipariş satırları, yeni/güncellenen ürün kartları ve alanları, yeni GKK/ilk onay kayıtları; her liste en çok 40). Aynı anda tek yenileme (`409 busy`).
  - **Siparişler:** Mikro dosyasından KALKAN satır uygulamada KALIR (gizlenmez; "tam döküm" yüklemesi elle yapılır). **Ürün kartı alanları, MIKRO HER ZAMAN ANA VERİ KAYNAĞI (2026-11-09, kullanıcı kararı — bkz. aşağıdaki "DEĞİŞTİ" notu):**
    `importSiparis`: boş alan dolar; dolu alan **Mikro'nunkinden farklıysa** (dosyadaki güncel değer, karttaki güncel değerden farklı) ve kart elle düzenlenmemişse **HER senkronda** uygulanır — ayrıca "Mikro değişti mi" diye sorulmaz, yalnız "kart şu an Mikro ile aynı mı" sorulur. **Elle düzenlenmiş kartta** Mikro farkı uygulanmaz ama sonuçta "korunan" olarak listelenir. Tam boy de aynı kurala tabi (özel durumu kalmadı, bkz. aşağı).
    **DEĞİŞTİ (2026-11-09, kullanıcı kararı, gerçek veride bulundu — Nİ178.002):** eskiden "Mikro'nun **SON gönderdiği** değer" bir **anlık görüntüde** (`src_snapshot` sütunu) saklanıp yalnız O değerden FARKLI yeni bir Mikro değeri geldiğinde uygulanıyordu (planlanan çevrim gibi elle ayarlanmış değerlerin Mikro devreye girince toplu değişmemesi için, bilinçli bir korumaydı) — ama bu anlık görüntü fark uygulanmasa bile HER senkronda Mikro'nun o anki değerine sessizce yazılıyordu, bu yüzden kart **gerçekten** yanlış bir değerle (ör. brüt/net ters girilmiş, Nİ178.002'de olduğu gibi) sonsuza dek kilitli kalabiliyordu — "Mikro'dan yenile" hiçbir zaman düzeltemiyordu, çünkü "Mikro değişti mi" sorusu (kart değil, anlık görüntüyle kıyaslayarak) hep "hayır" çıkıyordu. Gerçek Mikro'ya karşı salt okuma ile doğrulandı (`STOKLAR`: brüt 0,5011/net 0,165 — doğru; kartta net 0,5011/brüt 0,165 — ters).
    Kullanıcının netleşen kararı: *"Mikro'dan yenile yapınca kartları komple tarasın, bir farklılık varsa değiştirsin, eski hâllerini korumasın; Mikro'yu her zaman ana veri kaynağı gibi düşünelim."* Yani **anlık görüntü mekanizması TAMAMEN KALDIRILDI** (`getSnapshot`/`setSnapshot`, `src_snapshot` sütunu artık yok/kullanılmıyor — `planning-db.js`); "ilk Mikro senkronunda toplu değişmesin" koruması da kaldırıldı, bilerek (pratikte yanlış/kilitli kartlar daha büyük risk sayıldı). Yeni kural **TEK satır:** kart ≠ Mikro + elle düzenlenmemiş → uygula. Bu, Nİ178.002 gibi önceden kilitlenmiş kartları da **GERİYE DÖNÜK, elle müdahale gerekmeden** bir dahaki "Mikro'dan yenile"de kendiliğinden düzeltir (snapshot'a değil, doğrudan Mikro'nun güncel değerine bakıldığı için). **Elle düzenlenmiş (`edited=true`) kartlarda değişiklik yok:** hâlâ korunur ve "korunan" olarak bildirilir.
    Kod: `importers.js` `importSiparis` (artık `mikroChanged`/`snap` yok, doğrudan `cur[f]` vs `v` kıyası), `planning-db.js` (`getSnapshot`/`setSnapshot` ve `src_snapshot` migration'ı silindi). Testi: `mikro.test.js` (2 test), `customer-code.test.js`, `planning.test.js`, `work-orders.test.js`, `xlsx.test.js` (eski "kart korunur" varsayımına dayanan testler yeni davranışa güncellendi — `xlsx.test.js`'teki çok-sayfalı yeniden yükleme testinde artık iki kaynağın (eski "iş emri CSV" ile Mikro/_SIPARIS) çeliştiği durumda **sırada en son işlenen — Mikro — kazanıyor**, bu da ayrıca doğrulandı). `npm test` 688/688 yeşil. Tarayıcıda gerçek sunucuya karşı henüz denenmedi (yalnız testlerle).
  - **GKK / ilk onay:** klasördeki form dosyaları `importFile` ile birleştirilir (var olan kayıt güncellenir, uygulamada açılan ve dosyada olmayan kayıt silinmez).
  - **Uçlar (yalnız yönetici):** `GET /api/planning/sources` (durum) · `PUT /sources/dir {dir}` · `POST /sources/refresh {force?}`. Testi `backend/planning/sources.test.js` (6), `customer-code.test.js` (7). Gerçek dosyalarla (geçici veritabanı) denendi: 3 dosya 0,8 sn'de işlendi, ikinci yenileme değişmeyen dosyaları atladı; demoda sentetik Mikro dosyasıyla yeni/değişen satır ve kart bulundu.
    **Denenmedi:** fabrika PC'sinde gerçek Mikro dosyasının yazıldığı klasörle; Mikro'nun dosyayı yazarken (yarım) okunması gerçek zamanlı; elle düzenlenmiş kart sayısı çok olduğunda "korunan" listesinin kullanılabilirliği.
- **MikroAPI — canlı okuma entegrasyonu, Excel'e PARALEL (2026-10-28, kullanıcı isteği; DEVAM EDİYOR, commit'siz):** yukarıdaki "Kaynak klasörü" Excel dosyasının YERİNE değil, YANINA: Mikro'nun kendi PC'sinde çalışan **MikroAPI** servisine
  (`http://<mikro-pc-ip>:8094/Api/apiMethods/<Endpoint>`, Mikro'nun kendi ürünü, tezgahlarla ilgisi yok) doğrudan SQL okuyarak sipariş + ürün kartı verisini otomatik senkronize etmek. İki kaynak paralel kalacak, hangisine güvenileceğine kullanıcı sonra karar verecek.
  **Kapsam dışı (kullanıcı kararı):** hammadde sarfiyat fişi YAZMA (`DahiliStokHareketKaydetV2` → `STOK_HAREKETLERI`) bu turda denenmeyecek, yönetici ile birlikte ayrı oturumda yapılacak — üretim verisine yazan bir çağrıyı riske atmamak için.
  - **Gerçek bağlantı bilgileri (bu oturumda doğrulandı, GİT'E ASLA GİRMEZ):** Mikro PC'si `192.168.1.112` (hostname `DESKTOP-QMSTE4D`), servis `0.0.0.0:8094`'te dinliyor (işlem adı "MikroAPI"). Başka bir PC'den (bu projenin geliştirildiği makine, `192.168.1.109`) çapraz-makine erişim de doğrulandı — Mikro PC'sinde 8094 için güvenlik duvarı kuralı EKSİKTİ (8083/8086/8087/8093/8096/8097 vardı, 8094 yoktu), kullanıcı `New-NetFirewallRule` ile kendisi ekledi (bu, benim yapabileceğim bir işlem değil — başka makine + güvenlik ayarı).
  - **Kimlik doğrulama:** her çağrıda gövde `{Mikro: {ApiKey, CalismaYili, FirmaKodu, KullaniciKodu, Sifre}, ...}`. **`Sifre` GÜNLÜK DÖNER:** `MD5("yyyy-AA-gg " + ham şifre)`, her çağrıda O ANKİ yerel tarihle yeniden hesaplanır (dünün hash'i işe yaramaz). **Hata HTTP 200 İÇİNDE de gelebilir:** `{"result":[{"StatusCode":...,"IsError":true,"ErrorMessage":"..."}]}` — hem HTTP durumunu hem gövde-içi `IsError`'ı kontrol etmek ŞART (API key boşken/yanlışken gerçek PC'de görüldü: "MikroAPI lisansınız yok!").
  - **`SqlVeriOkuV2`** tek okuma mekanizması (`{Mikro:{...}, SQLSorgu: "<SELECT ...>"}` → `result[0].Data[0].SQLResult1` = satır nesneleri dizisi). Mikro'nun API dokümantasyonunda Sipariş/Ürün Reçete kategorileri için ayrı liste ucu YOK, yalnız Kaydet/Sil/Düzelt (yazma) uçları var — okuma için serbest SQL zorunlu.
  - **Tablo keşfi (gerçek Mikro PC'sinde SELECT'lerle doğrulandı):** `SIPARISLER` (sipariş satırları, `sip_*` önek), `CARI_HESAPLAR` (müşteri, `cari_kod`/`cari_unvan1`), `STOKLAR` (temel stok kartı, `sto_*`; `sto_birim1_agirlik`/`sto_birim1_dara` bitmiş üründe dolu). **`URUNLER` ve `URUN_RECETELERI` (Mikro'nun "Ürün Reçete" modülü) TAMAMEN BOŞ** (WHERE'siz sorguda bile 0 satır) — Alen bu modülü hiç kullanmıyor; ürün kartı (hammadde/ağırlık/süre) verisi oradan GELMEZ.
    **Kullanıcı düzeltmesi, kritik:** ilk bakışta "ürün kartı Mikro'da yok" sonucuna vardım, kullanıcı **"ürün kartları verisi var mikroda ama başka tabloda olabilir ama kesinlikle var"** dedi — doğru çıktı. Gerçek kaynak: **`STOKLAR_USER`** (Mikro'nun kullanıcı-tanımlı özel alan tablosu, `Record_uid = STOKLAR.sto_Guid` ile bağlanır), içinde `URETIM_SURESI_SN`, `HAMMADDE`, `TAM_BOY`, `MAKINA`, `ALISIM` sütunları var — ofisin **kendisinin hâlihazırda kullandığı** "_SIPARIS" Excel raporunun SQL'i bunu zaten `SIPARISLER`+`STOKLAR`+`STOKLAR_USER` join'iyle okuyor (kullanıcı bu gerçek sorguyu paylaştı, tahmin değil).
  - **Mimari karar (önemli, bir sorguyu basitleştirdi):** ofisin kendi sorgusu `HM`/`BR`/`NT`/`SN`/`TAM BOY` sütunlarını AYNI `SIPARISLER` SELECT'inde veriyor — bunlar `backend/planning/importers.js`'in `importSiparis()` fonksiyonunun **zaten** ürün kartı "ipucu" olarak okuduğu birebir aynı başlıklar (`cell(idx,row,'HM'|'BR'|'NT'|'SN'|'TAMBOY')`, `importers.js:205,223-225`). Yani **ayrı bir "ürün kartı" sorgusu/senkronu GEREKMİYOR**: tek `SIPARISLER` sorgusu hem sipariş satırlarını hem ürün kartı ipuçlarını (boş alan dolar, dolu alan elle düzenlenmemiş karttaysa yalnız Mikro'da değiştiyse güncellenir kuralı aynen geçerli) tek seferde verir — Excel akışının zaten yaptığı gibi.
  - **Kullanılan Mikro SQL yardımcı fonksiyonları (ofisin sorgusunda, artık bizim sorgumuzda da):** `dbo.fn_CarininIsminiBul(0, sip_musteri_kod)` (müşteri adı), `dbo.fn_StokIsmi(sip_stok_kod)` (ürün adı), `dbo.fn_EvrNoForm(sip_evrakno_seri, sip_evrakno_sira)` (biçimli evrak no, "SPR-731" gibi). `WHERE sip_tip = 0` ("Talep" tipi siparişler) — benim ilk tahminim (`sip_iptal=0 AND sip_kapat_fl=0`) YANLIŞTI, ofis sorgusu kapanmış/iptal siparişi SQL seviyesinde eleMEZ.
  - **Dosyalar:** `backend/planning/mikro-client.js` (YENİ, tamam — saf HTTP istemci: `sifreHash`, `call(endpoint,body)` HTTP+gövde-içi hata birleşik, `sqlQuery(sql)`; Node'un yerleşik `fetch`'i, bağımlılık yok). `backend/planning/mikro.js` (YENİ, **SQL sorgusu ofis sorgusuna göre GÜNCELLENMEKTE** — `sources.js` ile aynı iskelet: `status()`/`refresh()`, `emptyTotals/emptyChanges/accumulate` `sources.js`'ten paylaşılıyor, kopyalanmadı). `backend/planning/importers.js#importParsed` export edildi (CSV/XLSX'ten geçmeden `{headers,rows}` ile doğrudan çağrılabilsin diye; davranış değişmedi).
  - **Ortam değişkenleri (plan, henüz `server.js`'e eklenmedi):** `MIKRO_API_HOST`, `MIKRO_API_PORT` (vars. 8094), `MIKRO_FIRMA_KODU`, `MIKRO_KULLANICI_KODU`, `MIKRO_SIFRE` (ham şifre), `MIKRO_API_KEY`, `MIKRO_CALISMA_YILI` — hiçbiri git'e veya koda varsayılan değerle GİRMEZ, yalnız `process.env.X` (`SOURCES_DIR` deseniyle aynı).
  - **YAPILDI (2026-10-28):** `mikro.js`'teki sorgu ofis sorgusuna göre son hâline getirildi; `planning.js`'e `this.mikro` bağlandı; `routes.js`'e `GET /api/planning/mikro` · `POST /mikro/refresh` · `POST /mikro/test` (yalnız yönetici); `dashboard/planning-mikro.js` (`planning-sources.js` deseni) + "MikroAPI…" düğmesi; `server.js`'e env değişkenleri; `mikro-client.test.js` (12) + `mikro.test.js` (8) — `npm test` 516/516 yeşil. Commit edilmedi.
  - **BR/NT sütun eşlemesi GERÇEK VERİYLE DOĞRULANDI (2026-10-28, SR040.013):** `sto_birim1_agirlik=0,0124` (12,4 g) · `sto_birim1_dara=0,0262` → `agirlik+dara=38,6 g`; kullanıcının verdiği gerçek değerler **net 12,40 g, brüt 39 g, üretim süresi 27 sn** (okunan `URETIM_SURESI_SN=27` tam eşleşti) ile örtüşüyor. **Yani BR (brüt) = `sto_birim1_agirlik + sto_birim1_dara`, NT (net) = `sto_birim1_agirlik`** — `mikro.js`'teki SQL bu yönde (bkz. yukarıdaki sorgu). Test aracı: `.claude/mikro.env` (GİT'E GİRMEZ, `.claude/` tamamen `.gitignore`'da) + `.claude/launch.json` → `backend-mikro-gercek` (gerçek kimlik bilgileri kullanıcıdan alındı, bir sonraki oturumda yeniden SORULMAYACAK — zaten kaydedildi).
  - **Tam akış gerçek sunucuya karşı UÇTAN UCA doğrulandı (2026-10-28):** `planning.mikro.refresh()` gerçek Mikro PC'sine karşı çalıştırıldı — **2.668 sipariş satırı + 511 ürün kartı, 1,3-1,6 sn, 0 uyarı.** Yolda GERÇEK bir kod hatası bulundu ve düzeltildi: SQL'de tarih sütununu `Sip_Tarihi` yerine yanlışlıkla `Siparis_Tarihi` diye takma adlandırmıştım — `headerKey()` `_` karakterini de sildiği için bu farklı bir anahtara katlanıyor (`SIPARISTARIHI` ≠ `SIPTARIHI`), `importSiparis()` tarihi hiç bulamıyor, **2.668 satırın TAMAMI tarihsiz** kalıyordu (sessiz hata, yalnız tek bir toplu uyarı mesajıyla görünüyordu: "N satırda sipariş tarihi okunamadı"). Düzeltme: `AS Sip_Tarihi` (`mikro.js`). Testteki aynı hata da (`mikro.test.js`'in `satir()` fixture'ı) düzeltildi ve artık `orderDate`'i doğrudan doğrulayan bir satır var — bu sınıf hata bir daha sessizce geçmeyecek.
    Dashboard'da da gerçek admin oturumuyla denendi: Siparişler/Ürün kartları ekranlarında "Mikro'dan yenile" tıklanınca gerçek 928 sipariş/511 ürün kartı (bazıları birden çok satır) geldi, ikinci tıklamada "değişiklik çıkmadı" dedi (idempotent).
    **Sonuç: bu makinedeki `data/planlama.db` artık BOŞ DEĞİL — gerçek Alen Otomat sipariş/müşteri verisi içeriyor** (test için silinip yeniden oluşturuldu, kullanıcı onayıyla); aynı gün ayrıca **1194 gerçek iş emri** de eklendi (aşağıdaki "Eski iş emri geçişi" bölümüne bakın). Bundan sonraki oturumlar bunu bilmeli: artık "boş dev veritabanı" varsayımı YANLIŞ.
  - **"Mikro'dan yenile" siparişi OLMAYAN gerçek SR/Nİ kodlarını hiç getirmiyordu — ikinci, siparişten BAĞIMSIZ bir stok senkronu eklendi (2026-11-16, gerçek veride bulunan bir güvenlik açığından sonra):** yukarıdaki `SIPARIS_SQL` yalnız `SIPARISLER`'de satırı OLAN ürünleri getiriyordu; kullanıcı Klinger (.019) grubunda Mikro'da GERÇEKTEN var olan `SR004.019`/`SR005.019`'un ("DN40 ÇİFT TARAFLI NİPEL", "DN40 8 KÖŞE SOMUN") "Mikro'dan yenile"den defalarca sonra bile hiç gelmediğini fark etti. Salt okuma ile doğrulandı: bu ikisinin `SIPARISLER`'de hiç satırı yok (muhtemelen numune/stok kartı açılışı, hiç sipariş almamış) — "Mikro'dan yenile" kaç kere basılırsa basılsın bunları **asla** getiremezdi, bu bir hata değil tasarımın bilinen sınırıydı.
    **Bunun GÖRÜNÜM eksikliğinden daha ciddi bir yan etkisi vardı:** Numune Takip'in "yeni ürün kodu oluştur" akışı (`sample-tracking.js` `nextStockCode()`) yalnız yerel `products` tablosuna bakıyor; o tablo bu iki kodu hiç bilmediği için **sıradaki kodu YANLIŞ hesaplayıp Mikro'da ZATEN VAR olan `SR004.019`'u "sıradaki boş kod" diye önerebiliyordu** — gerçek bir numune açılıp bu kod Mikro'ya `StokKaydetV2` ile gönderilseydi, var olan gerçek bir ürünün kartı bozulabilirdi.
    **Çözüm: `mikro.js`'e ikinci, bağımsız bir sorgu (`STOK_SQL`) eklendi** — `SIPARISLER`'e hiç bakmadan, doğrudan `STOKLAR` (+ `STOKLAR_USER` join, aynı `HAMMADDE`/`URETIM_SURESI_SN`/`TAM_BOY` alanları) üzerinden, Alen'in kendi ürün kodu biçimine uyan (`sto_kod LIKE '__[0-9][0-9][0-9].[0-9][0-9][0-9]'` — SQL Server karakter sınıfıyla, `importers.js`'teki `PRODUCT_CODE` regex'iyle AYNI biçim: 2 harf + 3 rakam + nokta + 3 rakam) **HER** iptal/gizli olmayan stok kodunu okur ve `importIsEmri`'nin ('isemri' biçimi, iş emirleri listesi Excel'inin kullandığı AYNI "boş alan dolar, dolu alan Mikro'dan farklıysa elle düzenlenmemişse güncellenir" kuralı) ürün kartlarına işler — `SIPARIS_SQL`'den TAMAMEN BAĞIMSIZ, ikisi de her "Mikro'dan yenile"de çalışır, biri diğerini atlamaz/ezmez (aynı stok kodu ikisinden de gelirse ikinci geçiş yalnız "değişmedi" der, `importIsEmri`/`importSiparis`'in kendi idempotentliği sayesinde). `importIsEmri`'ye (daha önce yalnız 'siparis' biçiminin okuduğu) isteğe bağlı bir `TAM BOY` sütunu da eklendi (gerçek "PLANLANAN" Excel sayfasında bu sütun yok, yalnız bu yeni Mikro-stok akışı için).
    **Bilinçli sınır:** siparişi hiç olmayan bir kod için müşteri bilgisi (hangi müşteri grubuna ait olduğu) bilinemez — `STOKLAR`'ın kendisinde müşteri tutulmuyor, yalnız `SIPARISLER`'de var; `MÜŞTERİ KODU` sütunu boş gelir, `importIsEmri`'nin var olan `customerCodeFromName` düşümüyle (ürün adından türetme) doldurulmaya çalışılır, siparişi gelince `importSiparis` zaten düzeltecektir.
    **Gerçek Mikro'ya karşı salt okuma ile doğrulandı:** yeni `STOK_SQL` Klinger (.019) grubunda 5 satır (SR001-005.019) döndü, **SR004/SR005.019 dahil**, tam hammadde/ağırlık/süre/tam boy değerleriyle. Testler: `mikro.test.js`'e 2 yeni test (siparişi hiç olmayan kodun işlenmesi — gerçek SR004/SR005.019 bulgusu; aynı ürün hem siparişten hem stok senkronundan gelirse çakışmaması) + mevcut testlerin mock'u iki ayrı sorguyu ayırt edecek şekilde güncellendi (`kur(rows, stokRows)`), `npm test` 766/766 yeşil. **Tarayıcıda gerçek "Mikro'dan yenile" tıklamasıyla henüz denenmedi** (yalnız doğrudan SQL ile ve birim testleriyle doğrulandı) — bir sonraki "Mikro'dan yenile"de SR004/SR005.019'un gerçekten göründüğü dashboard'dan teyit edilmeli.
  - **Arayüz (2026-10-28, kullanıcı isteği): "Mikro'dan yenile" artık Siparişler ve Ürün kartları sekmelerinde BİRİNCİL düğme** (`dashboard/planning-view.js`, mor/dolu buton), **"Kaynak dosyadan yenile" (Excel) ikincil** düğme olarak yanında durur — Excel akışı KALDIRILMADI, yalnız öncelik değişti (bu iki sekmede Mikro'nun SIPARISLER sorgusu zaten ikisini de verdiği için). GKK/ilk onay/iş emirleri/program eşleme sekmelerinde değişiklik yok (Mikro oraya veri vermiyor, Excel hâlâ birincil). Ayrı "MikroAPI…" bağlantı-testi penceresi (`openMikroDialog`) KALDIRILDI — gereksizdi, "Mikro'dan yenile" kendi hata mesajını zaten gösteriyor.
  - **Installer, Mikro ortam değişkenlerini HİÇ BİLMİYOR (2026-10-28'de fabrika PC'sinde bulundu):** `kurulum/kurulum.ps1` backend görevini (`CNC Telemetri - Backend`) `node.exe backend\server.js --log ...` ile kaydediyor, **`--env-file` yok** — `MIKRO_*` değişkenleri yalnız geliştirme makinesindeki `.claude/mikro.env`'de duruyordu (gerçek kuruluma hiç dahil edilmedi). İlk gerçek kurulumda "MikroAPI yapılandırılmadı" hatasıyla fark edildi. **Elle düzeltme (uygulandı, 2026-10-28, fabrika PC'si):** `C:\CNC-Telemetri\data\mikro.env` oluşturuldu (6 değişken), `Set-ScheduledTask` ile backend görevinin argümanının başına `--env-file "C:\CNC-Telemetri\data\mikro.env"` eklendi, görev yeniden başlatıldı. `data\` klasörü güncellemede silinmediği için bu dosya bir dahaki Setup.exe kurulumunda da kalıcı.
    **Kullanıcı kararı: bir sonraki installer sürümünde bu GÖMÜLÜ olacak** (kurulum sırasında elle `Set-ScheduledTask` düzeltmesi gerekmeyecek) — bkz. §10 "Sıradaki işler".
  - **MikroAPI kimlik bilgileri ve yazma artık installer'a gömülüyor (2026-10-29, YAPILDI; v1.0.0 ile ilk kez paketlendi):**
    - **`kurulum/kurulum.ps1` düzeltildi (yapısal, HER kurulumda geçerli):** backend görevi artık HER ZAMAN `--env-file "<ProjeKok>\data\mikro.env"` ile kaydediliyor (eskiden hiç verilmiyordu). `data\mikro.env` yoksa (ilk kurulum, gömülü kaynak da yoksa) **boş** oluşturulur (Node `--env-file` olmayan dosyada hata verir, boşsa sorun değil — MikroAPI "yapılandırılmadı" sayılır, sunucu yine açılır); zaten varsa (güncelleme ya da daha önce elle dolduruldu) **dokunulmaz** (mevcut yapılandırma korunur).
    - **`installer/build-installer.ps1`'e yeni parametreler:** `-MikroEnvFile <.env yolu>` (verilmezse depo kökündeki `.claude/mikro.env` otomatik aranır — Syntec'in Downloads'ta otomatik aranmasıyla AYNI desen) ve `-MikroWriteEnabled` (anahtar; verilirse gömülen dosyaya `MIKRO_WRITE_ENABLED=1` satırı eklenir). Bulunan dosya `installer\payload\kurulum\mikro.env.govde` olarak pakete yazılır (BOM'suz UTF-8 — `Set-Content -Encoding utf8`'in BOM eklediği ve Node `--env-file`'ı bozduğu 2026-10-28'de fabrika PC'sinde yaşanmıştı, aynı hataya düşülmedi); `kurulum.ps1` bunu İLK kurulumda `data\mikro.env`'e kopyalar. **Gerçek kimlik bilgileri yalnız derleme çıktısına (Setup.exe) girer, depoya ASLA girmez** (Syntec DLL'leriyle aynı kural — "depoya koyma, herkese açık paylaşma").
    - **Installer sürüm geçmişi (v1.0.0'dan güncele kadar, 2026-10-29'dan beri) artık ayrı dosyada: [docs/kurulum-surum-gecmisi.md](docs/kurulum-surum-gecmisi.md)** (2026-12-14'te buraya taşındı, CLAUDE.md'nin boyutunu küçültmek için — hiçbir bilgi silinmedi; her yeni derlemede o dosyaya bir madde eklenir). Güncel durumun özeti:
      - **En son derlenen: v1.0.56** (2026-12-30: Banka fişleri onaylanıp Mikro'ya gönderilir; fabrikaya henüz kurulmadı). **Ondan önce: v1.0.55** (2026-12-30: duraklatılan iş emri başka tezgahta devam eder, Banka fişleri ekranı, depo stoğu çoktan aza; fabrikaya henüz kurulmadı). **Ondan önce: v1.0.54** (2026-12-29: GKK güncel numara önerisi/listede olmayan numara engeli + boşalan depo yenileme düzeltmesi; fabrikaya henüz kurulmadı). **Fabrika PC'sinde kurulu olan: v1.0.53** (2026-12-29: hammadde rezervasyonu kalktı, ihtiyaç programda). **Ondan önce: v1.0.52** (2026-12-28: Geçici depo süpürmesi biten iş emirlerinin kalanını da gönderir; 2026-12-29'da çalıştığı doğrulandı: biten bir iş emrinin kalanı Mikro'ya kendiliğinden girdi). **Ondan önce: v1.0.51** (kısmi gönderimden sonra kalanlar tek siparişte, Mikro'dan silinen siparişin taslağı silinebilir). **Ondan önce: v1.0.50** (2026-12-28; Ayvaz N + dövizli sipariş, taslak silme). **Ondan önce: v1.0.49** (2026-12-28: ilk onayda elle kayıt/düzeltme yazabilen role açıldı). **Ondan önce: v1.0.48** (2026-12-25: takım-uç-pens eşleme, Tezgah başından numune formu, hata düzeltmeleri). **Ondan önce: v1.0.47** (2026-12-23: CNC-09 kurulumla gelir, FANUC ve 22TB "Destekleniyor", CNC-09 çevrim süresi; bkz. `docs/kurulum-surum-gecmisi.md`). **Ondan önce: v1.0.46** (2026-12-23: paketleme sevki varsayılan KAPALI, iş emri hammadde listesi, FOCAS ajanı pakete ilk kez girdi; fabrika PC'sine henüz kurulmadı; bkz. `docs/kurulum-surum-gecmisi.md`). Önceki: v1.0.44 (2026-12-21, AYNI gün, fabrika PC'sine kurulan v1.0.43'ten HEMEN SONRA — kullanıcı "installer üret" dedi; `docs/kurulum-surum-gecmisi.md`'de tam değişiklik listesi — v1.0.34/35/36/38/39'un tam içeriği bu oturumda tek tek bilinmiyor, yalnız v1.0.35'in gerçekten fabrikaya kurulup kullanıldığı biliniyor; v1.0.40 "Hurda analizi" ekranına "Miktarlar" sekmesi ekledi, v1.0.41 o sekmenin başlık hizasını ve Hammadde ekranındaki hammadde kodu kırpmasını düzeltti, v1.0.42 Paketleme formu'na "Gün gün"/"Aralık" sekme geçişini ekledi, v1.0.43 "Mikro'ya girildi işaretle"nin artık gerçek virman fişi de gönderdiğini ve günlük sweep'in gün sınırını/15 dakikalık kontrolünü ekledi, v1.0.44 Mikro'nun "Belge No" alanına (`sth_belge_no`) iş emri numarasının otomatik yazılmasını VE "Sarfiyat ve fiş"teki "Fiş" filtresinin "Durum"a yeniden adlandırılmasını ekledi — bkz. §6 "İkinci sekme — 'Miktarlar'", "Paketleme formu (EYS.FR.007) ekranına 'Aralık' (interval) görünümü eklendi", "'Mikro'ya girildi işaretle' artık GERÇEK bir Mikro virman fişi de gönderir", "SWEEP BAŞLANGIÇ CUTOFF'U", "ÜST SINIR DA `now` DEĞİL, GÜNÜN 07:00 SINIRIDIR", "Mikro'nun 'Belge No' alanına (`sth_belge_no`) iş emri numarası otomatik yazılır" ve "Hammadde ekranının 'Sarfiyat ve fiş' filtresi 'Fiş'ten 'Durum'a yeniden adlandırıldı"). **Fabrika PC'sinde (192.168.1.50) kurulu olan: v1.0.43** (2026-12-21, kullanıcı kurdu — v1.0.36'dan v1.0.43'e kadarki TÜM birikmiş özellikler artık sahada; bundan önce orada v1.0.35 çalışıyordu, bkz. §6 "Yetersiz Merkez stoğu uyarısı eklendi"). **v1.0.44 fabrika PC'sine HENÜZ kurulmadı.** Kuruluş sonrası fabrika PC'sinde gerçek kullanımla ayrıca doğrulanması gereken (yalnız bu makinede test edilmiş) özellikler için ilgili §6 alt başlıklarındaki "DENENMEDİ" notlarına bakın.
      - **Standart derleme bayrakları** (v1.0.46'dan beri güncel): `build-installer.ps1 -KapaliBolumler @() -MikroWriteEnabled -ProductDepotEnabled` (tüm Planlama bölümleri açık, Mikro yazma gömülü ve AÇIK, Geçici depoya giriş + günlük sweep AÇIK; paketleme sevki `PRODUCT_DEPOT_PACKING_TRANSFER_ENABLED` hâlâ varsayılan KAPALI; `tools/focas-agent/vendor/` mevcut olduğu için FOCAS ajanı `agent-focas\` otomatik paketlenir, `-FocasHaric` verilmedikçe).
      - Paket artık **Python/OR-Tools** (çizelgeleme) + **Tesseract OCR** (`tur+eng+osd`, sipariş PDF okuma) da gömülü (v1.0.9'dan beri).
      - **MikroAPI yazmanın gerçek Mikro'ya karşı doğrulanmış kapsamı (hâlâ geçerli):** transfer (1 kg) ve virman ÇIKAN yönü (1 kg), ikisi de `sth_tutar=0` ile. **Hâlâ hiç denenmemiş:** virman GİREN yönü, `sth_tutar`'ın gerçek maliyet muhasebesine etkisi, büyük miktarlar, farklı hammaddelerin tamamı.
      - Her sürümün tam değişiklik listesi, SHA256'sı, boyutu ve o an fabrikaya kurulu olup olmadığı için archive dosyasına bakın.
  - **"TALAŞ" seri no'lu satırlar sipariş sayılmaz (2026-10-28, kullanıcı isteği):** `SIPARISLER` tablosunda `sip_tip = 0` filtresi müşteri siparişleriyle AYNI yerde **hurda pirinç talaşı satışı belgelerini de** döndürüyor (seri `TALAŞ`/`TALAŞ1`, stok kodu `PR-001` "PİRİNÇ TALAŞI"; gerçek Mikro'da 232 kayıt, 2026-10-28'de bulundu). `mikro.js`'teki `SIPARIS_SQL`'e `AND s.sip_evrakno_seri NOT LIKE 'TALA%'` eklendi; bu seri SİPARİŞ EKRANINDA hiç görünmez. **Mikro'da başka "gerçek sipariş olmayan" seri olup olmadığı bilinmiyor** (yalnız TALAŞ bulundu/doğrulandı) — yeni bir seri fark edilirse aynı WHERE'e eklenir.
  - **İş emirleri listesinde durum = satır rengi (2026-10-28, kullanıcı isteği):** `dashboard/planning-workorders.js` satır sınıfı artık dört durumu da ayırt eder (`pl-waiting`=sarı/planlandı, `pl-running`=mavi/üretimde (zaten vardı), `pl-done`=yeşil/bitti, `pl-cancelled`=soluk-üstüçizili/iptal (zaten vardı); CSS `styles.css`). **Renk TEK BAŞINA değil**, durum hücresindeki ikon+etiketi (`woStatusChip`) pekiştirir (CLAUDE.md §7 kuralı korundu); `WO_STATUS.planlandi` çipi de `none`'dan `warn` (sarı) yapıldı. Gerçek tarayıcıda (geçici DOM enjeksiyonuyla, veri yazmadan) dört rengi de görsel doğrulandı.
  - **İş emri numarası tabanını ayarlama artık İş emirleri listesinde her zaman görünür (2026-10-28, kullanıcı isteği):** önceden yalnız "Yeni iş emri" penceresinde, taban HİÇ bilinmiyorsa çıkan bir uyarıydı (`sequenceNotice`); artık liste ekranının altında **her zaman** (yalnız yönetici) küçük bir kutu var — "Sıradaki iş emri numarası: X" + giriş kutusu + "Bu numaradan devam ettir" (`dashboard/planning-workorders.js` `drawSeq`, uç aynı: `PUT /api/planning/work-orders/sequence`). Şirkette hâlâ kullanılan eski numaralandırmayı BİR KEZ buraya girip devretmek için — "Yeni iş emri" içindeki eski uyarı da kaldırılmadı, ikisi aynı uca gider. **Numara yalnız yükseltilebilir** (sunucu zaten böyle doğruluyordu, değişmedi).
- **Eski (Excel) iş emri sisteminden BİR KEZLİK geçiş — satır rengi → durum (2026-10-28, kullanıcı isteği):** şirketin hâlihazırda kullandığı iş emirleri listesi Excel'i (PLANLANAN biçimi, aynı başlıklar — "ALEN KOD, MAMÜL ADI …") şimdiye kadar yalnız **ürün kartlarını** güncelliyordu (`importIsEmri`, stok kodu başına EN SON satır); satır başına gerçek bir **iş emri kaydı** hiç oluşturulmuyordu. `backend/planning/wo-import.js` (`importHistoricalWorkOrders`) bunu ekliyor: dosyadaki HER satır gerçek bir `work_orders` kaydı olur, **durumu satırın Excel'deki rengi belirler** (kullanıcı kararı): **yeşil (`92D050`) → bitti**, **kırmızı (`FF0000`) → iptal**, **başka her şey (sarı/renksiz) → planlandı**. "Bitti" satırlarda **ADET hem hedef hem SONUÇ sayılır** (eski sistemde gerçek üretilen adet forma elle yazılıyordu, bu dosyada ayrı bir "gerçekleşen" sütunu yok; kullanıcı onayı — sistem geçişinden sonra hedef/gerçekleşen yine makineden akacak). Tezgah **atanmaz** (MAKİNA NO sütunu "CNC"/"BCNC" gibi genel kategori, belirli bir tezgah değil; 0.16.0'daki "tezgahsız iş emri" desteği kullanılıyor). **İdempotent:** aynı ÜRETİM EMRİ NO (tam 10 haneli) zaten varsa satır atlanır — iki kez çalıştırmak güvenli.
  - **Renk okumak için `xlsx-read.js` genişletildi:** önceden yalnız hücre DEĞERİ ve tarih biçimini okuyordu; artık `styles.xml`'deki `<fills>`/`cellXfs` de ayrıştırılıyor ve her satırın **A sütunu** dolgu rengi (`"RRGGBB"`) `rowFills` olarak dönüyor (yalnız düz RGB dolgu; tema renkleri desteklenmiyor, `null` döner — tahmin edilmez). Gerçek dosyada (`2026 ÜRETİM EMİRLERİ.xlsx`, kullanıcının Downloads klasöründen) doğrulandı: 1216 gerçek satır (Excel'in gösterdiği 1.043.730 satır hayalet — 1.043.730. satırda unutulmuş bir "." kullanım alanını şişirmiş, zararsız, zaten atlanıyor), **1074 yeşil, 116 sarı, 4 kırmızı, 22 renksiz** (hepsi en yeni kayıtlar, henüz renklendirilmemiş → kullanıcı kararıyla sarı sayılıyor).
  - **Planning.importLegacyWorkOrders(buffer, {by, now})** (`planning.js`): tek giriş noktası — önce **mevcut, test edilmiş** `importParsed(db, parsed, 'isemri', ...)` ile ürün kartlarını günceller (değişiklik yok), sonra `importHistoricalWorkOrders` ile iş emri kayıtlarını oluşturur. Yalnız `.xlsx` kabul eder (renk bilgisi CSV'de yok). Uç: `POST /api/planning/work-orders/import-legacy` (ham `.xlsx` gövdesi, yalnız yönetici). Dashboard: İş emirleri listesinin altında **"Eski iş emirlerini içeri aktar (bir kerelik)…"** düğmesi (`dashboard/planning-workorders.js` `openLegacyImportDialog`; "Kaynak dosyadan yenile"nin yanındaki mevcut `openImportDialog` deseniyle aynı yükleme mekaniği).
  - **GERÇEK dosyayla uçtan uca denendi (2026-10-28, bu makinenin `data/planlama.db`'si):** 1193 iş emri oluşturuldu (**1070 bitti · 119 planlandı · 4 iptal**), ürün kartları 3 yeni + 294 güncellendi, ~25 satır geçersiz ürün kodu yüzünden atlandı (ör. "1,5 9", "0", uzak "." satırı — kaynak dosyadaki ÖNCEDEN VAR OLAN veri sorunları, içeri alma hatası değil). Sıra tabanı (`seq_floor`) otomatik **1198**'e yükseldi (dosyadaki en büyük numara), yani sıradaki YENİ iş emri `2026001199`'dan başlıyor. **Tek çakışma:** "2026000001" numarası kullanıcının kendi test iş emriyle (siteyi denerken oluşturdu) ÖNCEDEN alınmıştı, bu yüzden Excel'deki gerçek "2026000001" satırı atlandı (idempotent koruma beklendiği gibi çalıştı) — **kullanıcı kararı: önemli değil, gerçek kurulum fabrika PC'sinde BOŞ bir veritabanına yapılacağı için bu çakışma orada olmayacak.**
  - **Testler:** `backend/planning/wo-import.test.js` (7, sentetik `{headers,rows,rowFills}` ile çekirdek kurallar: renk→durum, idempotentlik, seq_floor, tezgahsız) · `backend/planning/legacy-import.test.js` (4, GERÇEK `.xlsx` tamponuyla uçtan uca — `test/xlsx-fixture.js`'e dolgu/renk desteği eklendi, stil 5=yeşil/6=kırmızı, var olan testler etkilenmedi). `npm test` 527/527 yeşil.
  - **Tarayıcıdan dosya yükleyerek DENENMEDİ** (bu oturumun tarayıcı aracında native dosya seçici sürülemedi — yalnız HTTP uca ham bayt göndererek test edildi, ki bu tarayıcının kendi gönderdiğiyle birebir aynı istek). **Fabrika PC'sinde gerçek kullanıcı tıklamasıyla henüz denenmedi.**
  - **Sınırlar:** yalnız bu dosyanın "PLANLANAN" biçimini tanır (farklı bir Excel düzeni için `detectFormat`'ın tanıdığı başlıklar gerekir); kaynak dosyadaki hatalı/eksik satırlar (geçersiz ürün kodu, geçersiz iş emri no) sessizce atlanır ve uyarıda listelenir, düzeltilmez; kırmızı dışındaki "iptal" anlamına gelebilecek başka bir renk şeması varsa (bu dosyada yoktu) tanınmaz.
- **Müşteri ürün kodu = ilk sözcük (0.19.0):** kod, değerin boşluğa kadar olan ilk sözcüğüdür; tire/nokta/alt çizgi kodun parçasıdır (`normalize.js` `firstToken`, `customerCodeFromName`, `resolveCustomerCode`). **İş emri formunda MÜŞTERİ ÜRÜN KODU boş geliyordu** (kartta kod yoktu); Mikro ürün adları `140100188 DAİKİN ... SOMUN 5/8"` diye başlar.
  Kural: PLANLANAN'ın "MÜŞTERİ KODU" sütunu doluysa ilk sözcüğü (96 üründe `140100188 1234-567` gibi iki parçalıydı); boş/bozuksa **ürün adının ilk sözcüğü, ancak kod sayılırsa**: en az 5 rakam, yalnız harf/rakam/`-`/`.`/`_` (ölçü ve diş yazımları `1/2"`, `G1/2"`, `M10`, `99,9/99` kod DEĞİLDİR).
  Gerçek Mikro listesinde 500 üründen 459'unda kod çıkıyor (kalan 41'in adı bir sözcükle ya da ölçüyle başlıyor). Bir kerelik geçiş (ayar bayrağı `gecis.musteri-urun-kodu-v1`): düzenlenmemiş kartlarda iki parçalı kodlar ilk sözcüğe iner, boş kodlar adın başından dolar; **iş emirlerinin kopya değerleri de** düzeltilir; elle düzenlenmiş karta dokunulmaz.
  İş emri/kasa/kart çıktısı kodu `resolveCustomerCode` ile verir (kartta yoksa adın başından). Elle açılan karta kod kendiliğinden yazılmaz.
- **Paketleme formu (EYS.FR.007) ve koli içi adet öğrenme (0.19.0, 2026-10-15, kullanıcı isteği):** Paketleme sekmesi artık iki görünümdür: **"Paketleme formu"** (varsayılan) ve eski **"Kasalar (kart no ile)"** (kesin adet girişi, değişmedi). Form, kâğıt PAKETLEME FORMU'nun dijital karşılığıdır
  (`backend/planning/packing.js`, `dashboard/planning-packing-form.js`): **her şey Alen Otomat ürün koduyla** yürür; vardiya sayfası = tarih + vardiya (Gündüz/Gece, `shared/shifts.js`) + hava basıncı (bar, 0–20); satır = operatör ismi, ürün, iş emri (isteğe bağlı), koli sayısı, koli içi adet,
  yarım koli adedi, %100 görsel kontrol, hurda adedi, not. **Toplam = koli × koli içi adet + yarım koli** (hurda ayrı gösterilir, toplamdan düşülmez). Ürün kartı yoksa satır eklenmez (`no-product`); iş emri başka ürüne aitse 409 (`wo-mismatch`). Hava basıncı sayfa başına bir kez girilir.
  - **Koli içi adet öğrenme:** bir ürünün koli içi adedi genelde sabittir (bazen kutuya 10–15 fazla sıkıştırılır, fazlası yarım koli olur). Ürünün **ilk** paketleme satırı kaydedilince adet ürün kartına **standart koli içi adet** (`products.box_qty`) olarak yazılır (`setBoxQtyIfEmpty`; yalnız boşsa; kart "elle düzenlendi" SAYILMAZ), sonraki seçimde **öneri** gelir ve alana otomatik dolar.
    Satırdaki adet serbestçe değiştirilir, standart DEĞİŞMEZ (ürün kartından elle düzeltilir: "Koli içi" sütunu); son paketlemelerde sık görülen değerler ("500 × 3", "510 × 1") ayrıca tıklanabilir öneridir. Önerinin yanında ürüne ait iş emirleri (tek üretimdeki iş emri otomatik seçilir) ve ürünün **kutu etiketi dosyaları** (indirme bağlantısı; her dosyanın yanında geldiği müşteri klasörü: aynı ürünün farklı müşteri klasörlerinde aynı adlı iki etiketi olabilir) görünür.
  - **Satır silinmez:** düzenlenir (`PUT /packing/rows/:id`) ya da **iptal edilir** (neden, kim, ne zaman kayıtlı; sayfa ve toplamda görünmez, tabloda kalır). İş emri ayrıntısı ve kasa paneli o iş emrine bağlı satırların toplamını gösterir (`getWorkOrder().packing`: koli, adet, satır, hurda).
  - **Yazdırma:** "Formu yazdır…" kâğıt formun düzeninde A4 yatay (`@page paket`, 14 satıra tamamlanan boş satırlar elle doldurulur; altta EYS.FR.007 yayın tarihi, toplam).
  - **Yetki:** sayfa/öneri/satır ekle-düzenle-iptal/hava basıncı `paketleme` ekranına yazabilen her rol (esnek rol sistemi, bkz. §6 "Esnek rol sistemi"); izleyici/erişimi olmayan rol göremez. **Bölüm kapısı:** `/api/planning/packing/*` `paketleme` bölümüne bağlıdır (`config/features.json`; kapalı kurulumda 403 `section-closed`).
  - **GERÇEK HATA bulunup düzeltildi — ürün arama kutusu, `paketleme` DIŞINDA başka bir ekranın yetkisine BAĞIMLIYDI
    (2026-11-26, fabrika PC'sinde — 192.168.1.50 — admin dışında yalnız "Paketleme" ekranına yetkili özel bir rolle
    bulundu):** form eskiden Program eşleme ekranının `GET /api/planning/programs/product-search`'ünü yeniden
    kullanıyordu — bu uç `programlar` ekranının `read` yetkisini istiyor. Admin her ekrana eriştiği için sorun
    görünmüyordu; ama yalnız `paketleme` yetkisi verilmiş bir role (esnek rol sistemi, admin'in Ayarlar > Roller'den
    kurduğu bir rol) `programlar` erişimi YOKSA, arama isteği sessizce 403 alıyor ve ürün arama kutusunun açılır
    listesi hiçbir zaman dolmuyordu (hata görünmüyordu — `searchProducts`'ın `catch` bloğu kutuyu yalnız gizliyor).
    **Düzeltme:** Paketleme formuna kendi, dar arama ucu verildi — `GET /api/planning/packing/product-search`
    (`incoming-orders/product-search`/`samples/materials` ile AYNI "ekranın kendi yetkisinden geçsin, başka bir
    ekrana bağımlı olmasın" deseni); `policy.js`'te `paketleme`/`read` altına eklendi, `planning-packing-form.js`
    artık BUNU çağırıyor. Testi `packing.test.js` (dar aramanın gerçek ürün döndürdüğünü + kapalı bölümde de
    aynı 403'ü aldığını doğrular) + `policy.test.js`. `npm test` 943/943 yeşil (yeni `test()` bloğu değil, var olan
    testlere eklenen assertion'lar).
  - **Uçlar:** `GET /api/planning/packing/sheet?day=&shift=` · `PUT /packing/sheet/air {day,shift,airBar}` · `GET /packing/suggest?stockCode=` · `GET /packing/product-search?q=&limit=` (dar ürün arama, `programs/product-search`'ün kopyası değil) · `POST /packing/rows` (yanıt `learned`, `standardBoxQty`) · `PUT|DELETE /packing/rows/:id` (`DELETE ?reason=`). Tablolar `packing_sheets`, `packing_rows` (`planlama.db`, eski veritabanları açılışta genişler). Testi `packing.test.js`.
  - **DENENMEDİ:** bu düzeltmenin fabrika PC'sinde (192.168.1.50) gerçek "paketleme" rolüyle yeniden denenmesi
    (yalnız sentetik testle doğrulandı; bir sonraki installer kurulduktan sonra orada tekrar denenmeli).
  - **Aynı ürün + iş emri için ikinci kez satır açmak yerine var olan satırı DÜZENLEME moduna otomatik geçer
    (2026-11-26, kullanıcı isteği — fabrikadaki ustalar: "5 adet paketlendi sonra 2 tane daha yapıldı, baştan
    ürün/iş emri seçip Satırı ekle yapmak yerine direkt önceki satırı düzenleme şeklinde olsun"):** ürün arama
    kutusundan bir ürün seçilince (`pick()`), bugünkü vardiya sayfasında AYNI ürün + (varsa) AYNI iş emri için
    zaten bir satır varsa, form otomatik olarak o satırın değerleriyle dolup "Satırı güncelle" moduna geçer — var
    olan "Düzenle" düğmesiyle AYNI mekanizma (`enterEditRow`, tablo satırındaki "Düzenle" de artık BUNU çağırıyor,
    kod tekrarı kaldırıldı). İş emri eşleşmesi BELİRSİZSE (aynı üründen birden çok iş emirli satır varsa ve tek bir
    "üretimde" iş emri de yoksa) güvenli tarafta kalınır: normal yeni-satır akışına düşülür, YANLIŞ satır
    ezilmez. **Koli içi adedin standarttan farklı olduğu durumlar (kutuya 10-15 fazla sıkıştırma, ya da koli
    israf etmemek için kalan az miktarı tek koliye sıkıştırma) zaten var olan "Koli içi adet" (serbestçe
    değiştirilebilir) ve "Yarım koli adedi" alanlarıyla çözülüyordu** — kullanıcı kendi testiyle doğruladı (3×400+50
    yarım koli = 1.250 adet); bu konuda kod değişikliği gerekmedi. Saf dashboard JS (`dashboard/planning-packing-form.js`),
    backend değişmedi, `npm test` 944/944 (etkilenmedi). **Tarayıcıda gerçek sunucuya karşı uçtan uca doğrulandı:**
    bir ürüne 1×5=5 adetlik satır eklendi → aynı ürün tekrar seçilince form otomatik "Satırı güncelle" moduna
    geçip 1/5 değerleriyle doldu (iş emri de aynı şekilde önceden seçili geldi) → koli içi adet 7'ye değiştirilip
    kaydedilince **hâlâ TEK satır** (ikinci bir satır açılmadı), toplam 7 adede güncellendi. Test satırı API ile
    temizlendi.
- **Satır, ürün tanıtım kartına (kasaya) bağlanabilir — İZLENEBİLİRLİK (2026-11-27, kullanıcı isteği):** "kasalara ürün tanıtım kartı atılıyor, o kasadakiler
  paketleniyor; paketlemede sıkıntı çıkarsa hangi tezgahtan/CNC'den geldiğini bulmak için" — iş emri seçilince o iş emrindeki (iptal hariç) ürün tanıtım
  kartları (K000...) listelenir, satır bir ya da birden fazla karta bağlanır (isteğe bağlı). Kart → tezgah (`crates.machine_id`) zaten var: ayrıca bir şey
  tutulmaz, satırdan karta, karttan tezgaha zincirle gidilir.
  - **Backend:** `packing_rows` tablosuna `crate_ids` (JSON dizi, eski veritabanları açılışta `ALTER TABLE` ile genişler). `#fields` doğrular: kart seçilmişse
    önce iş emri seçilmiş OLMALI (`woNo === null` ise 400), seçilen her kart o iş emrine ait olmalı (`cratesOfWo(woNo)`'ya karşı, değilse 409 `crate-mismatch`).
    `#decorate` satıra (varsa) bağlı kartların kart no + tezgahını ekler (`crateCards`); `sheet()`/`addRow()`/`updateRow()` hepsi bunu döner.
  - **DAR, ekrana özel uç** (`GET /api/planning/packing/cards?woNo=`, `programs/product-search`/`incoming-orders/product-search` ile AYNI ilke): var olan
    `GET /api/planning/crates?woNo=` KULLANILMADI — o uç `tezgahbasi` yetkisi istiyor, yalnız `paketleme` yetkisi olan bir rol (2026-11-26'da fabrika
    PC'sinde bulunan AYNI hata sınıfı: "paketleme" rolünün ürün arama kutusu `programlar` yetkisine bağımlıydı) bu uca erişemeyebilirdi. Yeni uç `paketleme`
    ekranının kendi yetkisinden geçer (`policy.js`).
  - **Ekran** (`dashboard/planning-packing-form.js`): iş emri `<select>`'i değişince kartlar çekilir ve "Bu adedin geldiği ürün tanıtım kartı/kartları
    (izlenebilirlik, isteğe bağlı)" başlığıyla onay kutusu listesi (kart no · tezgah · durum) gösterilir; "Düzenle" moduna girince var olan seçim geri
    gelir. Satır listesine **"Kart no (izlenebilirlik)"** sütunu eklendi (üzerine gelince tezgah adı `title`'da). Kâğıt forma (EYS.FR.007, "Formu yazdır…")
    BİLEREK eklenmedi — bu yalnız dijital bir izlenebilirlik alanı, resmi formun düzenini değiştirmiyor.
  - **Testleri:** `backend/planning/packing.test.js` (iş emri seçilmeden kart seçilememesi, başka iş emrinin kartının reddi, olmayan kart id'si, tek/çoklu
    kart ekleme + tekrarların silinmesi, düzeltmede kart listesinin güncellenmesi/boşaltılması, `cardsForOrder` dar ucu, HTTP uçtan uca + yetki sınıflandırması
    + kapalı `paketleme` bölümünde 403). `npm test` 945/945 yeşil. **Tarayıcıda gerçek sunucuya (izole, AUTH_DISABLED) karşı uçtan uca doğrulandı:** iş emri
    seçilince iki kart (K000001, K000002) listelendi, biri seçilip satır eklendi → listede "K000001" (hover: CNC-01) göründü → "Düzenle" ile seçim doğru geri
    geldi → ikinci kart da eklenip güncellenince satır "K000001, K000002" gösterdi, API'den de iki kartın da bağlı olduğu doğrulandı.
  - **DENENMEDİ:** fabrika PC'sinde gerçek kullanım; bir kartın birden fazla paketleme satırına bölünerek bağlanması (sistem engellemiyor, kullanıcı kararına
    bırakıldı — bilerek exclusivity zorlanmadı).
- **Satır listesine "Not" sütunu — var olan alan ekranda hiç görünmüyordu (2026-11-30, kullanıcı fabrika PC'sinde (192.168.1.50) gerçek bir satırda not
  yazdığını ama listede göremediğini fark etti — ekran görüntüsünde 129 hurdalı bir satırın nedeni not alanına yazılmış):** `note` (0.19.0'dan beri satır
  ekleme/düzenleme formunda VAR, backend'e kaydediliyor, `rowOut()`'ta zaten dönüyordu) satır tablosunda HİÇ gösterilmiyordu — yalnız giriş formunda
  yazılabiliyor, kaydedildikten sonra görmenin tek yolu veritabanına bakmaktı. **Fiyat çalışması**'nın "Not" sütunuyla (2026-11-19) BİREBİR AYNI desen
  eklendi (`dashboard/planning-packing-form.js` `drawSheet`): "Toplam adet" ile işlem (Düzenle/İptal) sütunu arasına `<th class="ctr">Not</th>`, satırda
  doluysa ortalanmış **✓** (hücrenin `title`'ında tam metin, üzerine gelince görülür), boşsa soluk **—**; `tfoot`'a karşılık gelen boş bir `<th>` eklendi
  (sütun sayısı kayması olmasın diye). **Kağıt forma (`openPrint`, "Formu yazdır…") BİLEREK eklenmedi** — Ölçüm Cihazları Takip'teki "Not"/"Hata" sütunlarıyla
  AYNI ilke (kağıt EYS.FR.007'de de böyle bir sütun yok, kullanıcı yalnız ekranı sordu). Backend hiç değişmedi (`note` zaten dönüyordu), `npm test` 964/964
  (sayı değişmedi). **İzole bir scratch sunucuda (geçici `PLANNING_DB_FILE`, gerçek dev veritabanına HİÇ DOKUNULMADI) tarayıcıda uçtan uca doğrulandı:** iki
  sentetik ürüne (TESTNOT.001/002) birer satır eklendi, biri "129 hurda neden: kalıp sorunu, test notu" notuyla — liste satırında ✓ ve diğerinde — doğru
  göründü, DOM'dan `title` özniteliğinin tam not metnini taşıdığı (`129 hurda neden: kalıp sorunu, test notu`) doğrulandı. Scratch sunucu/veritabanı
  oturum sonunda tamamen silindi.
- **Teknik resim klasörü ve Etiket klasörü — iki AYRI klasör, ürün koduna göre eşleme (0.19.0, 2026-10-15, kullanıcı isteği):** teknik resim PDF'leri ve kutu etiketi dosyaları (Word) fabrikada bilgisayarda dosya adında Alen Otomat ürün koduyla durur; iş emri açarken tek tek PDF yüklemek yerine dosyalar klasöre konur,
  Ürün kartları başlığındaki **"Teknik resimleri eşle…"** ve **"Etiketleri eşle…"** düğmeleri (yalnız yönetici) klasörü tarar ve dosyaları ürün kartlarına bağlar (`backend/planning/doc-folder.js` `DocFolder`; her tür için ayrı örnek: `planning.drawingFolder`, `planning.stickerFolder`; `dashboard/planning-docs.js`).
  - **İki klasör:** teknik resim (`.pdf`; ayar `docs.cizim.dir`, varsayılan `data/teknik-resim`, `DRAWINGS_DIR`) ve etiket (`.docx`/`.doc`/`.pdf`; `docs.etiket.dir`, varsayılan `data/etiket`, `STICKERS_DIR`). Klasör yolu düğmenin penceresinden ayarlanır (mutlak yol, var olan dizin; ayarlı klasör ASLA oluşturulmaz). Kurulu PC'de `C:/CNC-Telemetri/data/teknik-resim` ve `.../etiket`.
    **Sunucu SYSTEM hesabıyla çalışır: ağ paylaşımı ona kapalı olabilir, YEREL klasör kullanın** (pencerede de uyarılır). Alt klasörler taranır (en çok 4 derinlik, 20.000 girdi); `~$` kilit dosyaları ve `.` ile başlayanlar atlanır.
  - **Kod bulma (ilk bulan kazanır):** (1) dosya adında ya da klasör yolunda **Alen ürün kodu** (`SR002.013 DAIKIN.pdf`, `SR002-013.pdf`, `SR 002 013.docx`, klasör adı `SR002.013`; ayırıcı nokta/tire/alt çizgi/boşluk ya da hiç olmayabilir); (2) **dosya adındaki müşteri ürün kodu**: adın tamamı ve her sözcüğü kartlardaki müşteri koduyla
    karşılaştırılır (`headerKey`: büyük/küçük harf, nokta/tire/boşluk fark etmez; en az 5 karakter ve bir rakam; `601037100010 N.doc` → `N` kod sayılmaz, `Nİ049.002 - 601.SMN.613.001.pdf` Alen koduyla eşlenir). **Aynı müşteri kodu birden çok kartta varsa BAĞLANMAZ** (sebep "müşteri kodu birden çok ürün kartında (…)" ile listelenir);
    (3) yalnız etiket klasöründe, adda kod yoksa **Word dosyasının İÇİNDEKİ yazı** (`.docx` metni, kod birden çok parçaya bölünmüş olsa da; `.doc`'ta ham bayt taraması: 8 bit + UTF-16, iki hizalama): önce Alen kodu, sonra karttaki bir müşteri kodu. Sonuç penceresi hangi yoldan eşlendiğini yazar ("müşteri koduyla", "dosyanın içindeki koddan").
    Bir dosyada birden çok Alen kodu varsa hepsine bağlanır. Ürün kartı olmayan kod "eşleşmedi" listelenir (karta bağlanmaz, kart açılmaz): ürünler önce Mikro dosyasıyla (Kaynak dosyadan yenile) gelmeli, **sonra** eşleme yapılmalı.
  - **Varsayılan: yalnız resmi/etiketi OLMAYAN ürünler eşlenir**; olan ürüne dokunulmaz (elle yüklenmiş eski resimler ve iş emri resimleri de "var" sayılır). "Yeni sürümleri de güncelle": klasörden eşlenmiş dosya değiştiyse (içerik SHA'sı) yenisiyle değiştirilir, elle eklenenlere dokunulmaz. Ürün başına en çok 8 dosya; resim ≤ 20 MB (`inspectPdf` ile doğrulanır, şifreli/bozuk reddedilir), etiket ≤ 10 MB.
    Sonuç penceresi: bağlananlar, eşleşmeyen dosyalar (ürün kodu bulunamadı / ürün kartı yok), kabul edilmeyenler ve **hâlâ resmi/etiketi olmayan ürünler** (liste en çok 60).
  - **İş emri teknik resmi devralır:** yeni iş emri açılınca ürünün klasörden/elle bağlı teknik resimleri kendiliğinden iş emrine bağlanır (önce ürün resimleri, yoksa aynı ürünün son iş emri resimleri); klasörden yeni bağlanan resimler ürünün **bitmemiş ve resimsiz** iş emirlerine de bağlanır. İş emri PDF'i (form + resimler) eskisi gibi.
  - **Etiket:** ürün kartında ve **paketleme ekranında ürün seçilince** etiket dosyası görünür (Word dosyası indirilir; PDF tarayıcıda açılır). Etiket tasarımı ürün bazındadır ve ürün kodu dosyadadır; **sistem etiketi kendisi basmaz** (Word dosyasını açıp bastırmak ustaya kalır).
  - **Saklama:** `product_files` tablosu (tür `cizim`/`etiket`, kaynak `klasor`/`elle`, göreli yol) + içerik adresli `drawing_files` (aynı dosya tek kez). Ürün kartı penceresinde "Dosyalar" bölümü (bağlantılar, yönetici "Kaldır"), ürün listesinde Resim/Etiket sütunları. Uçlar: `GET|PUT /api/planning/drawing-folder[/dir]` · `POST /drawing-folder/match {update?}` ·
    aynıları `sticker-folder` · `GET /api/planning/product-files/:id` (operatör + yönetici; PDF satır içi, Word indirme) · `DELETE /product-files/:id` (yönetici). Testi `doc-folder.test.js` (13). Demoda sentetik dosyalarla tarayıcıda uçtan uca denendi (eşleme, Word içi kod, paketleme formu, öneri, düzenle/iptal, yazdırma, iş emrine devralma, operatör/izleyici sınırları).
  - **Gerçek etiket klasörüyle denendi (2026-10-15, fabrika sahibinin etiket şablonları klasörü, demo veritabanında 502 gerçek ürün kartıyla):** 379 dosya (378 eski `.doc`, 1 `.docx`; 17 müşteri klasörü + kökte genel şablonlar), 1,2 sn'de taranıp **339 ürün kartına 377 etiket dosyası** bağlandı (302 üründe 1, 36'sında 2, 1'inde 3 dosya; ikinci çalıştırma
    yeni bir şey eklemez); **15 dosya eşleşmedi**: 5 genel şablon (Alen etiket şablonu, logo/mastar, hammadde, ilk onay), 1 kartı olmayan Alen kodu, 2 kartı olmayan müşteri kodu, 7 ürün adıyla adlandırılmış ve içinde karta uyan kod olmayan dosya (elle bağlanır). Dosya içinden eşlenen 109 dosyanın hepsinde karttaki kod gerçekten geçiyor (bağımsız denetim).
    **Etiket dosyalarının yapısı (karar için):** her `.doc` bir müşteri-ürün etiketidir, sayfada aynı etiket 6 kez tekrarlanır; etikette müşteri sipariş/kalem no, **müşteri ürün kodu**, ürün adı, ölçü ve elle yazılan iki alan vardır: **`QTY : 156` (koli içi adet) ve `PACKING DATE : 26.01.2026` (paketleme tarihi)**; müşteriye göre biçim/dil/logo değişir (başka şablonda `KOLİ İÇİ ADET`, `PAKETLEME TARİHİ`).
    Usta Word'de bu iki alanı değiştirip basar (yarım koli olursa adet farklıdır; nadiren adetler boş basılır). Sistem şimdilik **yalnız doğru dosyayı bulur ve indirtir**; adet/tarihi doldurmaz (.doc ikili biçimi, uzunluğu değişen metni güvenle yazmaya elvermiyor). Gerçek teknik resimlerden yalnız 1 PDF vardı (`Nİ049.002 - …pdf`, Alen koduyla bağlandı).
  - **DENENMEDİ:** fabrikanın gerçek teknik resim klasörüyle (tek örnek PDF dışında); fabrika PC'sinde etiket klasörüyle; kâğıt formla yan yana A4 yatay baskı; paketleme formunun ustalarla gerçek vardiyada kullanımı; koli içi adedin ürün kartında gerçekten sabit kalıp kalmadığı.
- **Siparişler:** müşteri sipariş no + evrak no + müşteri ile gruplu arama (tam eşleşme önde). **Müşteri sipariş no benzersiz değil** (birden çok evrağa/müşteriye yayılır, "NUMUNE" gibi tekrar eden değerler): tek sonuç varsayılmaz.
  Bir siparişte çoğunlukla birden çok ürün satırı; aynı evrakta aynı ürün birden çok satır olabilir.
- **Program ↔ ürün eşlemesi:** tornalarda parça üretmiş programlar listelenir; **öneri** kuralları: stok koduyla birebir (`SR001-013` → `SR001.013`, `NI002-001` → `Nİ002.001`), müşteri koduyla, ürün adı bu kodla başlıyorsa
  (ad ilk sözcüğü müşteri koduyla yalnız ~%65 örtüştüğü için en zayıf kanıt). **Öneri kendiliğinden uygulanmaz**; "birebir stok koduyla tutanları toplu onayla" yalnız tek ve kesin olanları onaylar.
  **Müşteri koduyla tek adaylı önerilerin de toplu onayı (2026-11-17, kullanıcı isteği):** stok koduyla birebir tutanların yanına **ikinci bir "toplu onayla" düğmesi** eklendi — "Müşteri koduyla tutan N öneriyi onayla". `confirmExactSuggestions({by, kind})` artık `kind` parametresi alıyor (`'kod'` varsayılan = eski davranış DEĞİŞMEDİ, `'musteri-kodu'` verilince müşteri koduyla eşleşen ama **tek adaylı** (`suggestions.length===1`) öneriler aynı şekilde toplu onaylanır — birden çok aday varsa (aynı müşteri kodu birden çok ürün kartında) o satır bu toplu onaydan geçmez, elle seçilir). Uç aynı (`POST /api/planning/programs/confirm-exact`), gövdeye isteğe bağlı `{kind}` eklendi; geçersiz `kind` 400. Testi `planning.test.js` (yeni test + HTTP assertion). **Tarayıcıda gerçek dev sunucusuna (gerçek 520 ürün kartı, 19 müşteri-koduyla tek adaylı öneri) karşı denendi:** düğme tıklanınca 19 program TEK TIKLA eşlendi (eşli: 0→19, öneri: 19→0), düğme kayboldu; bu gerçek eşlemeler kalıcı olarak dev veritabanında kaldı (doğru/kalıcı eşlemeler, geri alınmadı).
  **Birden çok program AYNI ürüne eşlenebilir (2026-11-11, kullanıcı sorusu üzerine doğrulandı):** `product_programs`
  tablosunda `program_key` PRIMARY KEY, `code_key`'in ise hiçbir benzersizlik kısıtı YOK — gerçek senaryo: aynı
  ürün farklı takımla/aralarına bekleme konularak iki ayrı programla ("SR001.001" ve "SR001.001 (2)") üretiliyor;
  ikisi de AYRI AYRI (Program eşleme ekranından, elle "ürün seç") aynı stok koduna eşlenir — kod değişikliği
  GEREKMEDİ, zaten destekleniyordu. Tek incelik: `program-map.js`'teki `CODE_LIKE` regex'i TAM eşleşme istiyor
  (`^XX###[-_. ]###$`), yani " (2)" soneki olan bir ad otomatik "kod" önerisini tetiklemez (ad çok farklıysa "ad"
  önerisi de gelmeyebilir) — bu durumda kullanıcı ürünü ELLE seçer, otomasyon eksikliği bir hata değil.
- **Doğrulama (A):** 25 test (`backend/planning/planning.test.js`, hepsi sentetik veri), yetki testleri (viewer 403, anonim 401), ayrıca gerçek dosyalar geçici veritabanına alınıp tarayıcıda denendi
  (281 ürün kartı, 2.550 sipariş satırı; bir ürün kartının net/brüt değerleri Mikro stok kartındaki net + dara ile birebir tuttu). **Gerçek kurulumda (alt PC) ve Excel'in kendi CSV çıktısıyla henüz denenmedi.**

**B aşaması — iş emri (0.9.0):** Excel'deki "PLANLANAN" sayfasının yerine; sipariş → satır → ürün akışıyla uygulamada açılır. Yalnız admin. Sekme: Planlama › **İş emirleri** (varsayılan sekme).
- **Akış:** "Yeni iş emri" → *Siparişten* (müşteri sipariş no / evrak no / müşteri / ürün ara → sipariş → satır; satırda sipariş, kalan, **iş emrinde**, **planlanmamış** adet; ürün kartı olmayan satır seçilemez)
  ya da *Siparişsiz* (stok/numune; ürün ara). Sonra **hedef adet** (varsayılan = satırın planlanmamış adedi; tamamı zaten planlıysa boş), termin (satırın termini), **tezgah** (envanterden: CNC-01…08 = kâğıttaki tezgah no 1–8,
  eski CNC/BCNC ayrımının yerine), numune adedi (isteğe bağlı), açıklama. Ürün kartının hammadde/ağırlık/boy/süre değerleri iş emrine **KOPYALANIR** (kart sonradan değişse iş emri değişmez; iş emri
  ekranında o iş emrine özel düzeltilebilir). Siparişler sekmesinde de satır başına "İş emri aç".
- **Hesaplar** (`backend/planning/calc.js` = tek doğru; ekrandaki canlı önizleme `dashboard/planning-common.js`'teki aynı formüller, **`calc-sync.test.js` ikisinin eşitliğini sınar**): hammadde kg = adet × brüt;
  planlanan süre saat = adet × planlanan sn / 3600; **çubuk (BOY) = adet × (tam boy + 2 mm) / 2900** (kullanıcı onayladı; 3 m çubuk, faydalı 2900 mm). Bilinmeyen girdi → `null` (0 değil).
- **Numara:** yıl + 6 hane (`2026001110`). Taban: Excel'den içeri alınan iş emri numaralarının en büyüğü (`seq_floor`) ya da elle girilen "en son verilen no" (`PUT /api/planning/work-orders/sequence`);
  taban hiç bilinmiyorsa iş emri penceresi uyarır ve ayarlatır (Excel ile numara çakışmasın). Yıl değişince sıra 1'den başlar.
- **Uyarılar** (engellemez): hedef adet satırın planlanmamış kalanından fazla; ürün kartında eksik değer (hammadde/brüt/boy/süre) → ilgili hesap boş kalır.
- **Yaşam döngüsü:** `planlandi` → `iptal` (neden en az 3 karakter, geri alınamaz; iptal edilen salt okunur). Düzenleme yalnız planlı iş emrinde; her değişiklik **geçmişe** Türkçe etiket ve gram ile yazılır
  (`work_order_events`: oluşturuldu / güncellendi / iptal edildi, kim, ne zaman). Sonraki aşamalar durumları genişletir (üretimde, bitti: C).
- **Yazdırılabilir form** (`planning-wo-form.js`; **0.17.0'dan beri sunucuda PDF olarak üretilir ve teknik resimlerle birleştirilir, bkz. 0.17.0**; aşağıdaki açıklama düzen içindir): bugünkü kâğıt İŞ EMRİ formunun düzeni (A4 dikey); sistemde bilinenler dolu, el ile yazılanlar (üretim gramajı, gerçek süre, yetkili, alttaki
  TARİH/VARDİYA/ADET tablosu) boş. Yazdır = tarayıcı yazdır penceresi (`body.pl-printing` + `@media print`).
- **Uçlar:** `GET/POST /api/planning/work-orders` (`?q=&status=aktif|iptal|tumu&machine=&limit=&offset=`), `GET /work-orders/next`, `PUT /work-orders/sequence`, `GET/PUT /work-orders/:no`, `POST /work-orders/:no/cancel`.
- **Doğrulama (B):** 11 backend testi (`work-orders.test.js`: numara/taban/yıl, kopya, uyarılar, düzenleme, iptal, HTTP) + `calc-sync.test.js`; tarayıcıda gerçek dosyalarla (geçici demo veritabanı) sipariş → satır → iş emri → form, siparişsiz,
  düzenleme, iptal sonrası salt okunur denendi. **Gerçek kurulumda ve gerçek kâğıt formla yan yana karşılaştırma yapılmadı; yazıcıdan gerçek baskı denenmedi** (yalnız ekran).

**İki saha bulgusu düzeltildi (2026-11-03, kullanıcıya iletilen geri bildirim):**
- **Mamul adı bazı ürünlerde eksik basılıyordu:** `createWorkOrder` ([planning.js:420](backend/planning/planning.js:420)) sipariş satırından açılsa bile HER ZAMAN ürün kartının (`product.name`) adını kopyalıyordu; kart adı Mikro'dan taze gelen sipariş satırı adından (`line.itemName`) **bayat/eksik** olabiliyor
  (gerçek örnek, SR055.011: kart `"PİRİNÇ SOMUN G1 SW37 16,5 CW617N 601275"`, aynı anki sipariş satırı `"1050100107 1235-963 PİRİNÇ SOMUN G1 SW37 16,5 CW617N 601275"` — baştaki iki kod kartta hiç yok). Kart adının neden güncellenmediği (Mikro senkron kuralı: "dolu alan yalnız değiştiyse güncellenir") ayrıca araştırılmadı — düzeltme
  yalnız iş emrinin KENDİ kopyasını, varsa daha taze olan satır adıyla kurar (`productName: line?.itemName || product.name`); ürün kartına dokunmaz, siparişsiz açılışta davranış aynı kalır. Testi `work-orders.test.js` ("MAMUL ADI o satırın taze adı").
- **Sipariş içinden ikinci iş emri açmak siparişi yeniden aratıyordu:** "Yeni iş emri" penceresinde (hem İş emirleri sekmesindeki düğme hem Siparişler sekmesindeki "İş emri aç" kısayolu AYNI `openNewWorkOrder`'ı kullanıyor) bir siparişin satırları açılıp bir satırdan forma girilince, "Geri" ve oluşturduktan sonraki "Kapat" her
  zaman boş arama ekranına (`drawPick()`) dönüyordu — aynı siparişten ikinci bir ürün için yeniden arayıp bulmak gerekiyordu. Düzeltme: seçili sipariş (`st.order`) artık state'te kalıcı; `drawPick()` döndüğünde `st.order` doluysa o siparişin satırlarını (TAZE, yeniden sorgulayarak) otomatik yeniden gösterir — ekstra bir
  "bu siparişten bir tane daha" düğmesi YOK, kullanıcının istediği gibi "Geri"/"Kapat" zaten oraya dönüyor. Siparişler sekmesinin tek-satır kısayolunda (`line` doğrudan verilmiş, `st.order` hiç dolmamış) "Kapat" eskisi gibi modalı kapatır — o akışta arka plan zaten kendi görünümünü (`onDone` ile) tazeliyordu, değişmedi.
  Tarayıcıda gerçek `data/planlama.db`'ye (SPR-731, Berg Metal, 4 satır) karşı denendi: satır seçip "Geri"ye basınca aynı 4 satır (güncel sayaçlarla) hiç yeniden aranmadan geri geliyor. Gerçek bir iş emri oluşturulmadı (üretim verisine dokunulmadı); `done-back` dalı yalnız kod okumayla doğrulandı, aynı `drawPick()`
  mekanizmasını paylaşıyor.

**C aşaması — üretim yaşam döngüsü ve telemetri bağlantısı (0.10.0):**
- **Durumlar:** `planlandı → üretimde → bitti` (+ `iptal`). **Başlat/bitir bir insan eylemidir** (fabrikadaki PC'de ortak hesapla; şimdilik yönetici ekranında), **adet telemetriden gelir:** iş emrinin penceresi
  [başlangıç, bitiş] ve tezgahı için `production` olayları sayılır (şüpheli sayaç sıçramaları sayılmaz; veri kopukluğundan sonra sayılanlar "yaklaşık" işaretlenir). **Program ↔ ürün eşlemesi adedi belirlemez**, yalnız çapraz denetimdir
  (başka ürüne eşli program çalışıyor / eşlenmemiş program / eşleme yok uyarıları).
- **Başlat:** tezgah (varsayılan iş emrindeki; operatör "bu tezgahta başlatıyorum" diye değiştirebilir), başlangıç zamanı (boş = şimdi; en fazla 72 saat geriye alınabilir, adet başlangıçtan itibaren sayılır), yapan kişi
  (isteğe bağlı serbest metin: ortak hesap kullanıldığı için), elle doldurulan alanlar (gerçek hammadde, GKK no, ilk onay no: hepsi isteğe bağlı). **Bir tezgahta aynı anda tek `üretimde` iş emri**; başlangıç, aynı tezgahta önce biten iş emrinin
  bitişinden önce olamaz (409 `machine-busy` / `overlap`). Şimdi başlatılırsa tezgahın o anki ömür boyu sayacı kaydedilir (geriye alınmış başlangıçta bilinmez, `null`). Baslamış iş emrinin tezgahı değiştirilemez.
- **Canlı ilerleme** (`progress.js`, saf hesap; 10 sn'de bir tazelenir): üretilen / kalan / yüzde, **vardiya kırılımı** (Gündüz/Gece), **üç süre ayrı gösterilir** (planlanan çevrim · ölçülen çevrim = kontrolcü çevrim sayacı tepe değeri · parçalar arası süre;
  fark gizlenmez), program tablosu, **tahmini bitiş** (mevcut hızla; vardiya ve duruşları hesaba katmaz) ve **termin riski** rozeti, tezgahın şu anki durumu/programı.
- **Bitir:** sonuç **dondurulur** (`work_orders.result_json`): sonradan telemetri verisi gelse ya da silinse değişmez; hedefin altı/üstü ve "hiç parça sayılmadı" uyarılır. Yanlışlıkla bitirilen **"Üretime geri al"**
  (donmuş sonuç silinir; sonrasında aynı tezgahta başka iş emri çalışmışsa reddedilir). **İptal:** üretimdeki iş emrinde o ana kadarki adet dondurulur; biten iş emri iptal edilmez (önce geri alınır).
- **Numune:** iş emrinde numune adedi girildiyse ilk N adedin ölçülen ortalama çevrimi gösterilir; N tamamlanınca ve planlanandan ≥ %2 farklıysa **"Ürün kartına yaz"** önerisi (onaylı düğme; kendiliğinden yazılmaz).
- **Form:** kâğıt iş emri formunun alt TARİH/VARDİYA/ADET tablosu, üretime başlamış iş emrinde vardiya adetleriyle dolar (sütun sütun; kalanı elle yazılır).
- **Telemetri bağlantısı enjeksiyonla** (planlama telemetriyi import etmez): `server.js` `productionEvents` (= `store.db.productionEvents`) ve `liveMachine` (= `store.liveInfo`, ömür boyu/vardiya parça sayacı `partTotal/partCount` eklendi) verir.
  Eski `planlama.db` dosyaları açılışta yeni sütunlarla genişler (`#migrate`).
- **Uçlar:** `POST /api/planning/work-orders/:no/start` (`machineId?, startAt?, person?, fields?`) · `/finish` (`endAt?, person?`) · `/reopen` · `/pause` (`note?`) · `/resume` (`resumeAt?, person?`, bkz. "Duraklat / devam ettir" altta);
  liste `?status=aktif|planlandi|uretimde|duraklatildi|bitti|iptal|tumu` (üretimdekiler en üstte; `aktif` = planlandı + üretimde + duraklatıldı). Dosyalar: `backend/planning/progress.js`, `planning.js`, `dashboard/planning-production.js`, `planning-workorders.js`.
- **Doğrulama (C):** `lifecycle.test.js` 12 test (sentetik olaylarla saf hesap, vardiya sınırı 19:00, durum geçişleri, çakışma, dondurma, geri alma, eski veritabanı geçişi, HTTP); demo'da (gerçek kayıt oynatması, CNC-08)
  başlat → canlı adet → bitir → form denendi. **Gerçek tezgahta, gerçek vardiya geçişinde ve fabrika PC'sinde denenmedi.**
- **Sınırlar:** kasa kartı (K) ve sarfiyat (D) sonraki aşamalar; tahmini bitiş vardiya/duruşları hesaba katmaz.

**Duraklat / devam ettir (ara verme, 2026-12-07, kullanıcı isteği):** büyük (ör. 30.000 adetlik) bir iş emri üretimdeyken
acil, küçük bir sipariş gelebiliyor — usta büyük iş emrini **duraklatıp** tezgahı acil işe ayırmak, acil iş bitince
büyük iş emrini **AYNI tezgahta** devam ettirmek istiyor (kullanıcının kendi senaryosu). Yeni durum `duraklatildi`
(`planlandi → uretimde → duraklatildi ⇄ uretimde → bitti` + `iptal`).
- **Başka tezgahta devam (2026-12-30, kullanıcı isteği):** devam ettirirken tezgah seçilir; eski tezgahın adedi korunur, ikisi toplanır.
  Duraklama kaydına `movedFrom`/`movedTo` yazılır, `machine_id` yeni tezgah olur, `started_at` değişmez (yeni sütun yok). **Adet sayan
  her yer `Planning#orderEvents` üzerinden okur** (`productionEvents(w.machineId…)` doğrudan KULLANILMAZ); dönemler `progress.js#machineStints` /
  `activeIntervals`. `result.byMachine` tezgah paylarını verir. "Tezgahı düzelt" taşınmış işte yalnız son dönemi siler. Duraklatılmış işte
  kart basılabilir (eski tezgahtaki kasa için; taşımadan sonra basılamaz). Hurda raporunun tezgah süzgeci işi son tezgahta gösterir.
  360 rastgele senaryoda (1.454 taşıma) adet, vardiya ve verimlilik birebir tuttu; fabrikada denenmedi.
- **Aynı tezgahta devam: tezgah SABİT kalır, sayım olay-bazlı FİLTRELENİR** — `work_orders.started_at`/`machine_id` duraklatma/devam ettirmede hiç değişmez; tek
  yeni kolon `pauses_json` (duraklama aralıkları, `[{from, to, by, reason, resumedBy}]`; son girdinin `to:null`
  olması o an duraklatılmış demek). `backend/planning/progress.js#excludePauses(events, pauses, now)` (saf, export
  edilir) duraklama aralığına denk gelen üretim olaylarını eler VE elenen aralığın hemen sonrasındaki ilk olayın
  `gapMs`'ini duraklama süresiyle büyütür (yoksa "ölçülen çevrim"/"parçalar arası süre" hesabı duraklamayı bir
  üretim boşluğuymuş gibi yutup çevrim süresini saçma şişirir). `planning.js#compute` (hem canlı ilerleme hem
  `finishWorkOrder`'ın dondurduğu nihai sonuç hem `cancelWorkOrder`'ın dondurması TEK bu fonksiyonu çağırıyor) BU
  TEK noktadan `excludePauses` uygulanır — ayrı bir "segment listesi birleştirme" mantığı YAZILMADI.
  `machineWindows` (tezgah-meşguliyet kontrolü) **hiç değişmedi**: `duraklatildi` zaten `status IN ('uretimde',
  'bitti')` listesinde olmadığı için tezgah kendiliğinden serbest kalıp başka bir iş emrine açılıyor.
- **Verimlilik (`efficiency.js#orderSegments`) de ÇİFT SAYMAMA için düzeltildi:** `efficiencyReport`'un
  `events: this.productionEvents(...)` çağrısı da `excludePauses`'tan geçiyor (yoksa acil işin ürettiği adet,
  duraklatılan iş emrinin segmentine de sayılırdı) ve `orderSegments`'e yeni, isteğe bağlı `pauses` parametresi
  eklendi — D1 ("Ürün değişikliği") duruş kodu dışlamasıyla AYNI `allottedSec` düşme mekanizmasını paylaşıyor,
  çakışsalar bile (yeni `mergeRanges` yardımcısıyla) İKİ KEZ düşülmüyor. `listOrdersOverlapping`'in durum listesine
  `duraklatildi` eklendi (yoksa duraklatılmış bir iş emri raporun kapsadığı aralıkta olsa da listeden kaybolurdu).
- **`pauseWorkOrder`/`resumeWorkOrder`** (`planning.js`, `startWorkOrder`/`finishWorkOrder`'ın yanında): duraklatma
  yalnız `uretimde`'den — açık kasa varsa `#closeCrateRow` ile otomatik kapanır (reassignMachine/finishWorkOrder'daki
  AYNI desen, tezgahın sayacı artık başka bir iş emrine ait olacağı için). Devam ettirme yalnız `duraklatildi`'den,
  **AYNI tezgahta** — `startWorkOrder`'daki tezgah-meşguliyet/ikinci-geçiş kontrol döngüsünü TEKRAR EDER (kod
  tabanının kendi geleneği: `reassignMachine`/`reopenWorkOrder` da bu döngüyü paylaşılan bir yardımcıya çıkarmadan
  kendi içinde tekrarlıyor). `cancelWorkOrder` artık `duraklatildi` durumundan da iptali kabul eder (o ana kadarki,
  duraklama hariç, adet dondurulur — `uretimde`'den iptalle AYNI davranış).
- **Arayüz:** `WO_STATUS` haritasına `duraklatildi: ['warn','⏸','duraklatıldı']` (tek yerde, `woStatusChip`'in 4
  kullanım yerini de kapsar). Tezgah başı kartında üretimdeki iş emrin yanına **"Duraklat…"**; makine serbestken
  (başka iş emir bekliyor/başlatılabiliyor OLSA DA) duraklatılmış bir iş emri varsa AYRI, bağımsız bir blok
  ("⏸ duraklatıldı · N/hedef adet · not" + **"Devam ettir…"**) — ikisi birlikte gösterilir, birbirini dışlamaz.
  İş emirleri listesinde/detayında da aynı iki düğme (`openPauseDialog`/`openResumeDialog`, `planning-production.js`
  — `openStartDialog`/`openFinishDialog`'un yanına, aynı üslup). `backend/planning/planning.js#shopOverview`'a
  `machines[].paused` alanı eklendi (`active`'den BAĞIMSIZ: tezgah "active:null" olsa da duraklamış iş emri
  gösterilir). Yetki: `POST .../pause|resume` `start`/`finish` ile AYNI `tezgahbasi`/`write` seviyesinde — kullanıcı
  "operatör de ara verebilmeli" dedi.
- **Doğrulama:** `backend/planning/progress.js`/`efficiency.js`/`lifecycle.test.js`/`efficiency.test.js`/
  `policy.test.js`'e +7 test (saf `excludePauses`, `orderSegments`'in `pauses` parametresi + D1 ile çakışınca iki
  kez düşmemesi, duraklat/devam ettir durum geçişleri + tezgah-meşguliyet/çakışma reddi, duraklatınca açık kasanın
  otomatik kapanması, duraklatılmışken iptal, `shopOverview`'un `paused` alanı, **gerçek bir çift-WO senaryosunda
  verimlilik raporunda adedin/sürenin ÇİFT SAYILMADIĞI** uçtan uca entegrasyon testi, HTTP uçları). `npm test`
  1029/1029 yeşil. **Tarayıcıda, GERÇEK dev sunucusuna (bu makinenin gerçek `data/planlama.db`'si, canlı simülatör)
  karşı uçtan uca denendi:** CNC-02'de (boştaki gerçek tezgah) sentetik bir test iş emri (2026001203) açılıp
  başlatıldı, birkaç gerçek üretim olayı birikince "Duraklat…" (not: "acil siparis - tarayici testi") ile duraklatıldı
  — `shopOverview`'da o tezgah `active:null` + `paused:{...}` oldu, kart aynı anda "⏸ duraklatıldı" bloğunu VE
  normal "bekleyen iş emri"/"başka iş emri başlat" bloklarını birlikte gösterdi (tezgah gerçekten serbest kaldı).
  "Devam ettir…" ile aynı tezgahta devam ettirildi (`started_at` DEĞİŞMEDİ, duraklama aralığı kapandı), sonraki
  gerçek üretim olayları doğru sayıya eklendi ve `cycle.intervalSec`/`measuredAvgSec` makul kaldı (duraklama süresi
  çevrim hesabını şişirmedi — sınır olayın `gapMs` büyütmesi gerçek veride de doğru çalıştı). Test iş emri sonunda
  `cancelWorkOrder` ile temizlendi (iş emrinde silme ucu yok, iptal = temizlik).
- **DENENMEDİ:** gerçek fabrika PC'sinde/gerçek tezgahta (yalnız dev sunucusunun canlı simülatörüyle denendi); AYNI
  tezgahta birden çok kez duraklatıp devam ettirmek (tek döngü denendi); duraklatılmış bir iş emrin `startAt`'i 72
  saat sınırına yakın backdate edilerek devam ettirilmesi; "Ölçü kontrolü"/"Ürün tanıtım kartı" gibi diğer tezgah
  başı özelliklerinin duraklatılmış bir iş emrinde davranışı (kart basma zaten yalnız `uretimde`/`bitti` ile
  sınırlı olduğu için duraklatılmışken erişilemiyor — bilinçli, test edilmedi).

**T aşaması — fabrika bilgisayarında operatör ekranı ve duruş nedeni (0.11.0, 2026-10-12):** Kullanıcı kararları: tablet donanımı beklenmez (aşağıdaki PC yeterli), **ortak hesap**, **ret/hurda/fire tutulmaz**.
- **`operator` rolü** (ortak hesap, ör. "fabrika"): yalnız Planlama uygulamasının **"Tezgah başı"** bölümünü görür (Telemetri, Ürün/Sipariş/İş emirleri listesi yönetimi, Ayarlar, Program kütüphanesi YOK; seçim ekranı yok, girişte doğrudan Tezgah başı).
  Sunucuda yeni yetki sınıfı `operator` (`policy.js` `OPERATOR_PLANNING`, TEK yerde): `GET summary | downtime-codes | shop/overview | shop/stops | work-orders[/:no]`, `POST work-orders/:no/start|finish|pause|resume`, `POST|DELETE shop/downtime-reasons`;
  bunlar operator ve yöneticiye açık, **viewer'a kapalı**; geri kalan her planlama ucu (ürün, sipariş, içe aktarma, program eşleme, iş emri açma/düzenleme/iptal/geri alma) yöneticiye özel. Operatör ayrıca viewer gibi izleme verisini okuyabilir (IP/port görmez).
  **Başlatırken operatör yalnız şu alanları yazabilir:** gerçek hammadde, GKK no, ilk onay no, ölçülen net gramaj, not (`routes.js` `OPERATOR_START_FIELDS`; hedef adet/ağırlık/boy/hammadde kodu gibi planlama alanları 403). Oturum viewer gibi uzun (30 gün boşta / 90 gün mutlak): fabrika PC'si sürekli açık.
  `auth.db` `users` tablosunun CHECK kısıtı yeni rolü almadığı için **açılışta tablo yeniden kurulur** (`AuthDb.#migrate`; kullanıcılar ve oturumlar korunur, testli). Hesap: Ayarlar > Kullanıcılar (rol "Operatör") ya da `auth-cli.js ekle <ad> operator`.
- **Tezgah başı ekranı** (`dashboard/planning-shop.js`; yönetici de görür): tezgah başına kart — canlı durum, üretimdeki iş emri ve ilerleme çubuğu, tahmini bitiş/termin riski, **"İş emrini bitir"**; üretimde değilse tezgaha atanmış bekleyen iş emirleri için **"Başlat"**
  (başlat penceresi tezgahı kartınkine ayarlar) ve "Başka iş emri başlat…" (bekleyen tüm iş emirlerinde ara). Büyük dokunmatik düğmeler, 10 sn'de bir tazelenir. "Yapan kişi" serbest metindir (ortak hesap yüzünden kimlik doğrulama DEĞİL), tarayıcıda hatırlanır; kayıtta işlemi yapan hesap + bu metin ayrı tutulur.
- **Duruş nedeni:** süre **telemetriden** (`spans`), neden insandan. **Duruş** = art arda BOŞTA/ALARM/KAPALI aralıkların birleşimi; **VERİ YOK (NO_DATA) duruş değildir ve duruşu böler** ("veri gelmedi" ≠ "tezgah durdu"); eşik (`DEFAULT_MIN_STOP_MS` = 3 dk) altındakiler sorulmaz.
  Operatör kartta "N duruşun nedeni bekliyor" düğmesinden son 24 saatin duruşlarını görür, **dakika yazmaz**: iki adımda neden seçer (sık kullanılanlar + 7 grup; kod → süre/not/kişi → kaydet). Bir duruş **birden çok nedene bölünebilir** (alt aralıklar, çakışamaz: 409); neden duruşun
  sınırına ±60 sn hoşgörüyle kırpılır, ölçülmüş bir duruşun dışına neden bağlanamaz (`no-stop`); en fazla 7 gün geriye. Neden atanmamış kısım ≤ 60 sn kalınca duruş "cevaplandı" sayılır. Kayıt, o an açık iş emrine (varsa) bağlanır (`wo_no`; sonraki verimlilik raporu için). Silme yumuşaktır (kim/ne zaman kayıtlı).
- **Kod listesi:** `config/downtime-codes.json` (Excel DURUŞ sayfasından: **D1–D46, Z1–Z4**; D21/D22 Excel'de yok; kâğıt kart D21'den itibaren 2 kayık, sistem Excel listesini kullanır; **2026-12-11 güncellemesi:** kullanıcı isteğiyle **D47 — Pens bakım** (`group: 'ariza'`, `frequent: true`) eklendi, sık kullanılanlardan D12/D15/D46 çıkarılıp D9/D11/D47 eklendi), `shared/downtime-codes.js` doğrular (hatalı dosya sunucuyu başlatmaz); açılışta veritabanıyla eşitlenir
  (kod silinmez, kaldırılan kod pasifleşir). Ekranda gruplar: Değişim ve ayar · Bekleme ve yok · Kalite · Arıza ve bakım · Mola ve planlı · Devir düşüklüğü · Diğer.
- **Dosyalar:** `backend/planning/downtime.js` (saf: `buildStops`, `attachReasons`), `planning.js` (`machineStops`, `shopOverview`, `addDowntimeReason`, `removeDowntimeReason`), `routes.js`, `dashboard/planning-shop.js`; telemetri enjeksiyonu `server.js` `spans`.
  Tablolar `downtime_codes`, `downtime_reasons` (`planlama.db`). Rol bazlı sekmeler: `planning-view.js` `TABS[].roles`; yönlendirme/yetkisiz ekran koruması `app.js` `readRoute`.
- **Doğrulama (T):** `downtime.test.js` 7 test (durum birleşimi, NO_DATA bölmesi, eşik, bölünmüş nedenler, çakışma, kırpma, ana ekran, kod doğrulaması, HTTP + operatör alan sınırı), `auth` testleri (operatör sınıfı, `auth.db` geçişi, **gerçek sunucuda uçtan uca operatör/viewer/anonim matrisi**);
  tarayıcıda gerçek giriş (operatör hesabı) ile: giriş → doğrudan Tezgah başı, yetkisiz adreslerin yönlendirilmesi, başlat/bitir, sentetik telemetriyle duruş + neden. **Gerçek tezgahta, gerçek fabrika PC'sinde ve gerçek operatörle denenmedi.**
- **Sınırlar:** ölçülmemiş (telemetrinin görmediği) kayıp için elle dakika girişi yok (E aşamasında); duruş nedeni raporu/verimlilik (E) henüz yok; eşik (3 dk) Ayarlar'dan değiştirilemez; kod listesi yönetici ekranından düzenlenemez (dosyadan).

**K aşaması — ürün tanıtım kartı ve kasa (0.12.0, 2026-10-13):** Kullanıcı kararları: kartı **sistem basar** (kendi numarasıyla, düz kâğıda), kasa dolarken **adet bilinmez**, ret/hurda sistemde tutulmaz.
- **Akış:** operatör, Tezgah başı kartında üretimdeki iş emri için **"Yeni kasa aç"** der → sistem **`K000001`** gibi kart numarası verir, tezgahın o anki parça sayacını kaydeder ve kartı gösterir ("Yazdır"). Kasa dolunca **"Kasayı kapat"**
  (**sayılan adet** = açma–kapama aralığında o tezgahta telemetrinin saydığı adet = TAHMİN; bitiş sayacı); kapatınca "Kartı yazdır" / "Yeni kasa aç" kısayolu. Kasa paketlemeye gidince **Paketleme** bölümünde **kesin adet** girilir (düzeltilebilir; geçmişe önceki değerle yazılır).
- **Durumlar:** `açık → kapalı (paketleme bekliyor) → paketlendi`; `iptal` (nedenli; paketlenmiş kasa iptal edilemez; numara yeniden verilmez). Kasa yalnız **üretimdeki** iş emrinde açılır, iş emrinde aynı anda tek açık kasa. **İş emri bitince ya da iptal edilince açık kasa otomatik kapanır**
  (bitiş anına kadar sayılır). Sayılan adet (açma, kapama] aralığıdır: başlangıç dışlanır, bitiş dahil (ardışık kasalar aynı parçayı iki kez saymaz); şüpheli sayaç sıçramaları sayılmaz.
- **İş emri toplamları** (`crates.totals`): kasa sayısı, sayılan, paketlenen, paketleme bekleyen kasa, **kasaya atanmayan** adet (kasa açık değilken üretilen); `paketlenen − sayılan` farkı gizlenmez. İş emri ayrıntısında **"Kasalar"** paneli; Tezgah başı üstünde "paketleme bekleyen kasa: N".
- **Kart** (`dashboard/planning-card.js`): kâğıt kartın düzeni (EYS.FR.001, yayın 18.09.2024) — KART NO, TARİH/VARDİYA (kasanın açıldığı vardiya), MAKİNA NO (CNC-08 → 8), İŞ EMRİ NO, GKK RAPOR NO, ALEN/MÜŞTERİ ÜRÜN KODU, ÜRÜN TANIMI; süreç tablosunda CNC ÜRETİM satırında **SAYAÇ BŞL./BTŞ.** ve operatör,
  **MİKTAR boş**, PAKETLEME satırı paketlenen adet bilinince dolar (kart yeniden basılırsa); ret ve yeniden işlem blokları **boş** (el yazısı, sistem tutmaz). A5 dikey (`@page kart`), her temada beyaz zemin. Logo basılmaz.
  Numara `K` + 6 hane tek sıra (kâğıt defterin 6 haneli numaralarıyla karışmasın); `PUT /api/planning/crates/sequence` (yönetici) tabanı yükseltir.
- **Yetki:** kasa aç/kapat/paketleme adedi/iptal/okuma **operatör + yönetici** (`policy.js` `OPERATOR_PLANNING`'e eklendi; viewer'a kapalı); kart sırası tabanı yalnız yönetici. Operatör hesabı artık iki bölüm görür: **Tezgah başı** ve **Paketleme**.
- **Uçlar:** `GET /api/planning/crates?woNo=&machine=&state=aktif|acik|kapali|paketlendi|iptal|tumu` · `GET /crates/:id` · `POST /work-orders/:no/crates` (aç) · `POST /crates/:id/close|pack|void` · `PUT /crates/sequence`.
  Dosyalar: `planning-db.js` (`crates` tablosu), `planning.js` (`openCrate/closeCrate/packCrate/voidCrate/listCrates/setCrateSequence`), `routes.js`, `dashboard/planning-card.js` · `planning-packing.js` · `planning-shop.js`.
- **Doğrulama (K):** `crates.test.js` 8 test (sayaç/telemetri sayımı, sınır parçası, paketleme düzeltmesi, iptal, toplamlar, otomatik kapanma, numara sırası, HTTP) + `policy`/`e2e` (operatör kasa akışı, viewer 403, sıra tabanı yalnız yönetici);
  demo'da (gerçek kayıt oynatması, CNC-08): kasa aç → kart → kapat → yeni kasa → paketleme (+ düzeltme) → iş emri bitince otomatik kapanma. **Gerçek yazıcıda A5 baskı, kartın kâğıt kartla yan yana karşılaştırması ve gerçek kasalarla denenmedi.**
- **Sınırlar:** adet **kasa başına** girilir (paketleme birden çok kasayı birleştirebilir ya da bir kasa birden çok pakete bölünebilir: şimdilik izlenmez); sonraki istasyonlar (ek işlem, yıkama, yazı yazma, kurutma) kartta elle yazılır; kasa açma/kapama bir insan eylemi olduğu için sayılan adet yaklaşıktır.

**Tek adımlı kart akışı, iş emri alanları ve Ölçü Kontrolü (0.16.0, 2026-10-13, kullanıcı istekleri):**
- **Ürün tanıtım kartı artık TEK ADIM (yukarıdaki K aşamasının "Yeni kasa aç → kapat" akışının yerine geçer):** kasa dolunca usta o üretimin iş emrinden **"Ürün tanıtım kartı bas"** der (önizleme → "Kartı oluştur ve yazdır"), kartı kasaya atıp kasayı paketlemeye yollar.
  Her basış bir **kapalı kasa kaydı**dır (`planning.js` `issueCard`): önceki kartın basıldığı andan (ilk kartta iş emri başlangıcından) şimdiye tezgahın saydığı adet (tahmin) ve sayaç zinciri tutulur; kesin adet Paketleme'de girilir. Üretimdeki **ya da bitmiş** (son kasa bitişten sonra da dolabilir) iş emrinde basılır;
  eski akıştan kalma açık kasa varsa kapanıp kart olur. Uyarılar: hiç parça sayılmadı / az önce başka kart basıldı / tezgahtan veri yok. Kartta GKK rapor no boşsa basarken yazılabilir (iş emrine işlenir). Yanlış basılan kart iptal edilir (numara yeniden verilmez).
  **Kart tek tablo, 7 alan (6 + İLK ONAY NO, 2026-11-02) + 3 işlem satırı (0.17.1) + ÜRÜN RET tiki (0.17.3):** ALEN ÜRÜN KODU · MÜŞTERİ ÜRÜN KODU · TARİH · MAKİNA NO · İŞ EMRİ NO · GKK RAPOR NO · **İLK ONAY NO** · **YIKAMA / KURUTMA / TAVLAMA işaret kutuları** · **ÜRÜN RET kutusu** (+ küçük KART NO: paketleme kartı bununla bulur). Eski kâğıt kartın süreç tablosu (ek işlem, yazı yazma...) ve ret/yeniden işlem blokları kaldırıldı. A5 dikey. Tezgah başında kart bloğu: "N kart basıldı · son K0000XX", "Ürün tanıtım kartı bas", "Son kartı yeniden yazdır";
  iş emri bitince "Son biten iş emri" (24 saat) için de basılabilir. Uç: `POST /api/planning/work-orders/:no/cards {person?, gkkReportNo?}` (operatör + yönetici). Testi `cards.test.js`.
  **İLK ONAY NO (2026-11-02, kullanıcı isteği):** iş emrinin `firstApprovalNo` alanından **salt gösterim** olarak gelir (bu pencereden değişmez; "İlk onay numarası al" akışıyla yazılır). `planning-db.js` `#crateSelect` artık `w.first_approval_no`'yu da join eder, `#crateOut` `firstApprovalNo` döner — GKK rapor no ile aynı desen
  (kartın alanı, kasaya özel donmuş bir değer DEĞİL; iş emrinin O ANKİ değeri, kart yeniden basılsa/görüntülense bile günceli gösterir). Testi `cards.test.js`. Tarayıcıda gerçek sunucuya karşı uçtan uca denendi (önizlemede ve gerçek `POST .../cards` yanıtında görünüyor).

**"Ek işlem var mı?" zorunlu seçimi + ürün bazlı öğrenilen öneri (2026-11-06, kullanıcı isteği):** kart basma penceresine YIKAMA/KURUTMA/TAVLAMA kutularının ÜSTÜNE **"Ek işlem var mı?" (Var/Yok, zorunlu bir radyo çifti)** eklendi — **seçilmeden "Kartı oluştur ve yazdır" basılamaz** (buton devre dışı
kalır, `st.ekIslem === null` iken). "Yok" seçilince alttaki 6 kutu (3 işlem × gidecek/yapıldı) devre dışı kalır ve sıfırlanır; "Var" seçilince normal şekilde işaretlenebilir. ÜRÜN RET kutusu bu seçimden BAĞIMSIZ, her zaman açık (kalite kararı, ek işlem rotasıyla ilgisi yok).
- **Öğrenilen öneri — kullanıcının kendi gözlemi:** "SR001.001 ürününde yıkama yapılıyorsa hep yıkanıyor, o yüzden o kutu hep tikli gelsin, adam isterse kapatabilsin." Pencere açılınca bu ÜRÜNÜN (iş emrine değil, `work_orders.code_key`'e göre) **geçmişteki iptal edilmemiş kartlarından HERHANGİ biri**
  yıkama/kurutma/tavlama'ya "gidecek" işaretlenmiş mi diye bakılır (`planning-db.js` `cardStepDefaultsFor(codeKey)`: `SELECT MAX(wash_to), MAX(dry_to), MAX(anneal_to) FROM crates JOIN work_orders ... WHERE code_key = ? AND voided_at IS NULL`; `getWorkOrder()`'a `cardStepDefaults` alanı olarak eklendi,
  koli içi adet öğrenmesiyle — `packing.js` `setBoxQtyIfEmpty` — AYNI "bir kez görülürse öner" felsefesi). Geçmişte EVET görülmüşse pencere **"Ek işlem var mı?" otomatik "Var" ile ve o kutular TİKLİ açılır** (kullanıcı yine de kapatabilir — zorunlu seçim "boş kalamaz" demek, "değiştirilemez" demek değil);
  hiç geçmiş yoksa (ürünün ilk kartı) hepsi boş başlar, bilinçli bir seçim zorunlu kılınır. **"Yapıldı" (done) kutuları ÖNERİLMEZ** (yalnız "gidecek" — yeni basılan kartın bu işlemi henüz GEÇİRMEDİĞİ, yalnız geçirmesi GEREKTİĞİ bilgisi anlamlı; "yapıldı" geçmişten bugüne taşınacak bir bilgi değil).
- **Dosyalar:** `backend/planning/planning-db.js` (`cardStepDefaultsFor`), `planning.js` (`getWorkOrder()`'a ekleme), `dashboard/planning-card.js` (`openIssueCard`: `st.ekIslem`, `stepsBox()`'taki radyo çifti, `change` dinleyicisinde `ekIslem` özel dalı — tam yeniden çizim gerektirir, kutuların
  devre dışı durumu da değişir). Yeni CSS GEREKMEDİ (`.pl-steps-row`'un var olan 3 sütunlu grid'i bir etiket + iki seçenek şeklini zaten karşılıyor).
- **Doğrulama:** `backend/planning/cards.test.js`'e 2 test (ürünün ilk kartında öneri hepsi false; bir kartta `washTo` işaretlenince AYNI ürünün farklı bir iş emrinde öneri `washTo:true` gelir; **iptal edilen kart öneriye katılmaz**). `npm test` 659/659 yeşil. Tarayıcıda gerçek sunucuya karşı uçtan uca
  denendi: yeni bir ürünün ilk kartında "Ek işlem var mı?" boş + kutular pasif + "Kartı oluştur" devre dışı → "Var" seçilince kutular açıldı → "Yıkamaya gidecek" işaretlenip kart basıldı → AYNI ürün için AÇILAN İKİNCİ iş emrinde pencere "Var" + "Yıkamaya gidecek" ÖN TİKLİ ve buton zaten etkin geldi.
- **DENENMEDİ:** gerçek fabrika kullanımında birden çok ürünün gerçek yıkama/kurutma/tavlama geçmişiyle önerinin isabet oranı; "Yok" seçilip sonra "Var"a dönülünce önceki tikli kutuların (öneriden gelen) geri gelip gelmediği (şu anki davranış: "Yok" kutuları SIFIRLAR, "Var"a dönünce BOŞ başlar, öneri yeniden uygulanmaz — kasıtlı basit tutuldu, ayrıca sınanmadı).

**DÜZELTME: "Ek işlem var mı?" YIKAMA/KURUTMA/TAVLAMA kutularını artık KİLİTLEMİYOR (2026-11-18, kullanıcı isteği):**
yukarıdaki tasarım "Ek işlem var mı?" (Var/Yok) cevabına göre alttaki 6 kutuyu kilitleyip (Yok iken devre dışı +
sıfırlanmış) kullanıcıyı önce bu soruyu cevaplamaya zorluyordu. Kullanıcı bunun YANLIŞ bir varsayıma dayandığını
belirtti: **"o ek işlem denen yıkama vs değil miş, ek işlem yok seçilse bile yıkama vs seçebilmeli"** — yani "Ek
işlem" YIKAMA/KURUTMA/TAVLAMA ile aynı şey değil, ikisi bağımsız olmalı. `dashboard/planning-card.js`
`openIssueCard`: `stepsBox()`'taki `locked` değişkeni (checkbox'lara `disabled` ekleyen) kaldırıldı — 6 kutu artık
"Ek işlem var mı?" ne olursa olsun HER ZAMAN işaretlenebilir. `change` dinleyicisindeki "Yok seçilince kutuları
sıfırla" döngüsü de kaldırıldı — "Yok" seçiliyken işaretlenmiş bir kutu artık SİLİNMEZ. "Ek işlem var mı?" alanının
KENDİSİ (zorunlu Var/Yok seçimi, "Kartı oluştur" düğmesini seçilene kadar kilitleyen davranış) DEĞİŞMEDİ — yalnız
bu cevabın altındaki kutuları ETKİLEME DAVRANIŞI kaldırıldı. `ekIslem` zaten yalnız istemci tarafı bir UI
durumudur, sunucuya hiç gönderilmez (`POST .../cards` gövdesi yalnız `steps`/`reject`/`person`/`gkkReportNo`
taşır) — bu yüzden backend'de HİÇBİR değişiklik gerekmedi.
- **İzole bir test ortamında (gerçek sunucu süreci, geçici/boş `PLANNING_DB_FILE`, gerçek dev veritabanına HİÇ
  DOKUNULMADI) tarayıcıda uçtan uca denendi:** "Ek işlem var mı?" önce "Yok" seçildi (kutular hâlâ `disabled:false`
  doğrulandı), ardından "Yıkamaya gidecek" işaretlendi — "Yok" seçili KALDI, kutu işaretli kaldı, önizleme kartında
  YIKAMA satırı `is-on` sınıfıyla ✓ gösterdi; "Kartı oluştur ve yazdır" ile GERÇEK bir kart (K000001) basıldı ve
  API'den okunan kayıtta `steps.washTo:true` doğrulandı — "Ek işlem: Yok" iken bile yıkama kaydının gerçekten
  geçtiği teyit edildi. (Bu testte tarayıcı otomasyon aracı gerçek `window.print()` native yazdırma penceresinde
  takıldı — bilinen bir ortam sınırı, kod/akış hatası değil; kart zaten yazdırmadan ÖNCE sunucuya kaydedilmişti.)
  Test sunucusu/geçici veritabanı oturum sonunda tamamen silindi.
- **DENENMEDİ:** gerçek yazıcıdan A5 baskı; fabrika PC'sinde gerçek kullanım.

**Planlama yan menüsünde Tezgah başı ve Siparişler en üstte (2026-11-06, kullanıcı isteği):** `dashboard/planning-view.js` `NAV_LAYOUT`'ta `tezgahbasi` ve `siparisler` artık ayrı, tek başına girdiler olarak listenin EN BAŞINDA (`tezgahbasi` eskiden "Üretim" grubundaydı, `siparisler` eskiden "Ürünler" grubunun
ALTINDA tek başına bir girdiydi — konumu değişti, grup yapısı değişmedi). Diğer gruplar (Depo, Üretim, Kalite, Ürünler, Analiz) ve içerikleri AYNEN kaldı. Tarayıcıda doğrulandı.

**Numune kartı — aynı gün KALDIRILDI, yerine "Numune Takip" ekranı geldi (2026-11-02, kullanıcı kararı):** yukarıdaki satırda tarif edilen "ilk onay sonrası ayrı kart önizlemesi" fikri kullanıcının aynı oturumda verdiği ikinci bir talimatla terk edildi: onun yerine kendi listesi, durumu ve yazdırılabilir formu olan
kapsamlı bir **Numune Takip** ekranı istendi (bkz. §6 "Numune Takip (EYS.FR.012)"). `dashboard/planning-approvals.js`'teki `numuneCardHtml` fonksiyonu ve `createFirstApproval`'ın kart gösteren sürümü SİLİNDİ; "İlk onay numarası al" penceresi eskisi gibi yalnızca numarayı veren, "Tamam" ile kapanan basit bir
ekrana döndü. İlk onay akışı ile numune takibi artık tamamen ayrı iki ekrandır.
- **İş emri alan değişiklikleri:** (1) oluştururken **alternatif hammadde** girilebilir (ürün kartındakini ezer). (2) **Tezgah seçmeden iş emri oluşturulabilir**; başlatırken seçilir (`machine_id` sütunu NOT NULL olduğu için atanmamış = `''`, API'de `null`; başlatırken tezgah ZORUNLU: `400 no-machine`; tezgahsız bekleyen iş emri
  Tezgah başında hiçbir tezgahın sırasında görünmez, "Başka iş emri başlat…" ile seçilir). (3) **"Hammadde GK no" kaldırıldı** (GKK rapor no ile aynı şey; eski sütun veritabanında durur, kullanılmaz). (4) İş emri formunda **BRÜT GRAMAJ tek kutu** (maliyet ve üretim brüt gramajı aynı). (5) **İlk onay rapor no olmadan da başlatılabilir** (zaten isteğe bağlıydı; başlatma penceresi bunu yazar).
  (6) **Tezgah başında "İş emrini düzenle"**: ilk parça yapılıp ölçülünce **ilk onay rapor no, ölçülen net gramaj**, GKK rapor no, kullanılan hammadde ve açıklama operatörce girilir (`POST /api/planning/work-orders/:no/fields {fields}`; yalnız bu 5 alan, planlama alanları 403; geçmişe "güncellendi" yazılır; `OPERATOR_EDIT_FIELDS`). Testi `wo-fields.test.js`.
- **ÖLÇÜ KONTROLÜ (EYS.FR.005):** iş emrinde üretilen ürünlerin **saatlik ölçümleri**; ürün tanıtım kartına (kasaya) bağlı **föy** olarak basılır. Kâğıt formun düzeni: gündüz bloğu 07:30–19:00 + gece bloğu 19:30–07:00 (30 dk'lık 24+24 sütun), satırlar 1…10 (ölçülen özellik) ve
  Görsel Kontrol / Geçer Mastarlar / Geçmez Mastarlar. **Ölçü satırları** (ad, nominal, alt/üst sapma; ör. Ø34,2 −0,1/+0) iş emrinde bir kez tanımlanır ve **aynı ürünün sonraki iş emrine otomatik kopyalanır** (en son DÜZENLENEN plan; `measure_plan`, `measure_plan_at`). Tezgah başında "Ölçü kontrolü":
  sütun (varsayılan şimdi; 72 saate kadar geri) için değerleri yaz (34,13), üç kontrolü işaretle; **tolerans dışı** ▲/▼ ile işaretlenir ve uyarı çıkar ("makine durdurulur, bölüm sorumlusuna bilgi verilir": formun notu); aynı sütun yeniden kaydedilirse güncellenir, boş değer siler. **Kart bağlantısı:**
  ölçüm girişinin gerçek zamanı (`measured_at`) kartın aralığına (önceki kartın basıldığı an, bu kartın basıldığı an] düşerse o kartın föyündedir; kart basılmadan girilenler "kart bekliyor"dur; biten iş emrinin son kartı bitişten sonraki girişleri de alır. Föy: kartta/iş emrinde/Paketleme'de **"Ölçü föyü"**, A4 yatay baskı, ▲/▼ siyah-beyazda da okunur.
  Uçlar (operatör + yönetici): `GET /api/planning/work-orders/:no/measurements` · `PUT .../:no/measure-plan {rows}` · `POST .../:no/measurements {slot?, values, checks, person?}` · `GET /api/planning/crates/:id/sheet`. Dosyalar: `backend/planning/measure.js` (saf: sütun yuvarlama, formdaki konum, plan doğrulama, tolerans),
  `planning.js` (`setMeasurePlan/saveMeasurements/getMeasurements/measureSheet`), tablo `measurements` (`planlama.db`), `dashboard/planning-measure.js`. Testi `measure.test.js` 13 test. **Gerçek kâğıt formla yan yana karşılaştırılmadı; yazıcıdan A4 yatay baskı denenmedi.**
  Sınırlar: (0.17.0'da ürün kartında kalıcı ölçü planı eklendi, aşağıya bakın); kontrol sıklığı hatırlatması/uyarısı yok (yalnız "son ölçü" bilgisi); ölçüm silme ekranı yok (aynı sütunu boş değerle kaydederek silinir).

**Ölçüm cihazı (2026-11-02, kullanıcı isteği):** her ölçü satırı (karakteristik) artık isteğe bağlı bir **cihaz** taşır: Kumpas / Mastar / Kameralı Görüntüleme / Mihengir. "Ölçüleri tanımla/düzenle…" penceresinde satır başına seçim kutusu; ölçüm girişi tablosunda ve basılan föyde satır adının altında tolerans aralığının
yanında gösterilir (ör. "34,1 – 34,2 · Kumpas"). `backend/planning/measure.js` `DEVICES`/`DEVICE_LABEL`, `normalizePlan` satır başına `device` doğrular (listede değilse 400; boş = belirtilmemiş, `null`). `dashboard/planning-measure.js` aynı listeyi istemci tarafında tutar (ayrı dosya, elle eşitlenir — tek kaynak backend).
Tarayıcıda gerçek sunucuya karşı uçtan uca denendi (plan kaydı, giriş tablosunda "Kumpas"/"Mastar" etiketleri, API round-trip). Testi `measure.test.js`. **Gerçek kâğıt formla/yazıcıdan henüz denenmedi** (föydeki görünümü yalnız ekranda doğrulandı).

**D aşaması — hammadde ve sarfiyat (0.13.0, 2026-10-13):** Planlama › **Hammadde** (yalnız yönetici). Kullanıcı kararları: sarfiyat **kg** olarak (Mikro'ya kg yazılır), işlenen **tüm** parça (sayaç) × brüt gramaj; ret/hurda/fire izlenmez.
- **Hesap** (`backend/planning/material.js`, saf; testli): **kg = adet × brüt ağırlık** (adet = tezgahın işlediği TÜM parça: numune/ayar/bozuk dahil; iş emri bitince dondurulan sayaç adedi); **çubuk (BOY)** bilgi olarak `calc.js` formülüyle; **beklenen talaş = adet × (brüt − net)** (çıktıdır, sarfiyatı değiştirmez).
  Bilinmeyen girdi `null` (0 değil): brüt ağırlık yoksa kg `null`, toplama girmez ve ayrıca "ağırlıksız" diye sayılır; hiç üretilmediyse bilinen 0. **Sarfiyat TEORİKTİR** (sayaç hatalı parçayı ayıramaz; çubuk tartımı değil).
- **Hangi hammadde:** operatörün başlatırken yazdığı **gerçek hammadde** (`usedMaterial`), yoksa iş emrindeki planlı hammadde. Planlıdan farklıysa "planlıdan farklı" uyarısı, alternatif hammaddeyse "alternatif hammadde" bilgisi; kodlar büyük/küçük harf ve Türkçe harf duyarsız gruplanır.
- **İhtiyaç:** planlanan (hedef) + üretimdeki (**kalan** adet) iş emirleri, hammadde bazında kg ve çubuk (+ iş emri bazında liste; termin, alternatif hammadde). Depo bakiyesiyle karşılaştırma ve eksik uyarısı Mikro okuma (F) ile gelecek.
- **Sarfiyat ve fiş:** bitiş tarihi seçilen aralıkta (Bugün / Bu ay / Geçen ay / Son 30 gün / tarih seçimi; varsayılan bu ay) olan **biten** iş emirleri; hammadde bazında ve iş emri bazında kg, çubuk, talaş, fişi bekleyen kg; üretimdeki iş emirleri ayrı ("henüz fiş yok", bilgi).
  **Mikro sarfiyat fişi (API doğrulanana kadar ELLE):** sistem kesilecek fişi listeler, ofis Mikro'ya kendisi girer ve **"girildi" işaretler** (tek ya da toplu; evrak no, not; tek iş emrinde fişe yazılan fiili kg elle düzeltilebilir). Girilen iş emri **tekrar işaretlenemez** (çift fiş olmasın, 409) ama geri alınabilir (Mikro'daki fişi silmez, yalnız işareti kaldırır);
  brüt ağırlığı olmayan iş emrinde kg elle girilmeden fiş işaretlenmez. İşaretler iş emri geçmişine yazılır. **Excel CSV** (BOM, `sep=;`, ondalık virgül): iş emri bazlı ve hammadde bazlı (ay sonu fişi hazırlamak için).
- **İş emri ayrıntısında "Hammadde · sarfiyat" paneli** (`consumption` alanı; `material` alanı iş emrinin kendi hammadde metni olduğu için adı ayrı).
- **Uçlar (yalnız yönetici):** `GET /api/planning/material/need` · `GET /material/consumption?from=&to=&fis=bekleyen|girildi|tumu` · `GET /material/consumption.csv?...&view=is-emri|hammadde` · `POST /material/fis` (`orders[], docNo?, kg?, note?, sendVirman?`; 2026-12-21: varsayılan `sendVirman!==false` — Mikro'ya GERÇEKTEN virman gönderir, sonra işaretler; `false` eski salt-yerel davranış) · `POST /material/fis/undo`.
  Dosyalar: `material.js`, `planning.js` (`materialNeed/materialConsumption/materialCsv/markFis/clearFis`), `routes.js`, `dashboard/planning-material.js`. `planlama.db` `work_orders` tablosuna `fis_*` sütunları eklendi (eski veritabanları açılışta genişler).
- **Doğrulama (D):** `material.test.js` 7 test (hesap, gruplama, ihtiyaç, aralık/dondurulmuş adet, fiş kuralları, CSV, HTTP) + policy/e2e (operatör ve viewer 403); demo'da (gerçek kayıt oynatması) bitmiş iş emri → sarfiyat → fiş işareti → ihtiyaç görünümü denendi.
  **Gerçek Mikro fişiyle karşılaştırılmadı** (brüt gramaj/çubuk formülü ürün kartı verisine güvenir; ürün kartında ağırlık eksikse sarfiyat hesaplanamaz). Sonraki: Mikro'ya yazma doğrulanınca (G) aynı kayıt otomatik gönderilir.
- **Sınırlar:** fiş iş emri bazında (ay sonu birleşik fiş için toplu işaretleme var; ay sınırını aşan iş emri bölünmez); sarfiyat çubuk tartımıyla doğrulanmaz; "satılan talaş" karşılaştırması yok (beklenen talaş bilgidir).

**"Mikro'ya girildi işaretle" artık GERÇEK bir Mikro virman fişi de gönderir — "elle girildi" mi hâlâ kullanıcıyla
netleşti (2026-12-21, kullanıcı isteği):** yukarıdaki "API doğrulanana kadar ELLE" kısıtı artık GEÇERSİZ — hammaddenin
Mikro virman yazma yolu (`mikroStock.previewVirman`/`send`, Merkez depodan ÇIKAN sarfiyat) G aşamasında ve sonrasında
defalarca GERÇEK Mikro'ya karşı kanıtlandığı için (bkz. aşağıdaki "G aşaması" ve "Sarfiyat (virman) fişi kes" bölümleri),
kullanıcı mor "Seçilenleri Mikro'ya girildi işaretle" düğmesinin artık bu kanıtlı yolu KENDİSİ de kullanmasını istedi:
*"hem virman fişlerini kessin hem de girildi diye işaretlesin, o virman fişi kes (mikro) butonunun amacı hammadde
veya sarfiyat farklı ise kullanmak olsun."*
- **`markFis` artık ASYNC ve `input.sendVirman` (varsayılan `true`) alıyor** (`planning.js`): açıkken HER seçili iş
  emri için ÖNCE `realConsumptionOf(...).material`/`.kg` ile hesaplanan hammadde+kg'ı Merkez depodan ÇIKAN bir
  virman olarak Mikro'ya gönderir (`previewVirman({depotNo: MERKEZ_DEPO_NO, direction:'cikan'})`), SONRA başarırsa
  `fis_at` işaretler ve Mikro'nun döndürdüğü GERÇEK evrak no'yu (`evrakno_seri-evrakno_sira`) `fis_doc_no`'ya yazar
  (admin elle `docNo` yazarsa o önceliklidir). Bir iş emrinde virman BAŞARISIZ olursa (Mikro red, ağ hatası,
  `MIKRO_WRITE_ENABLED` kapalı) o iş emri GİRİLDİ İŞARETLENMEZ (pending kalır) — **diğerlerini ETKİLEMEZ**
  (`sweepDailyTransfers`'teki AYNI "dene ve logla", birbirinden bağımsız deneme deseni): TEK iş emri (ya da TOPLU'da
  HEPSİ) başarısızsa orijinal hata (code/status korunarak, ör. `mikro-write-disabled`) OLDUĞU GİBİ fırlatılır;
  KISMİ başarıda (bazısı gitti) hata FIRLATILMAZ, `{marked, kg, failed: [{no, error}]}` döner.
- **`input.sendVirman === false`** eski, SALT YEREL davranışa **AYNEN** döner (tek transaction, Mikro'ya hiçbir çağrı
  gitmez, dönüş şekli hâlâ yalnız `{marked, kg}` — `failed` alanı hiç yok): "Virman fişi kes (Mikro)…" düğmesiyle
  (hammadde ya da sarfiyat miktarı sistemin hesapladığından **farklıysa**) zaten ELLE, doğru değerle gönderilmiş bir
  iş emrini İKİNCİ KEZ Mikro'ya göndermeden yalnız işaretlemek için — bu düğme artık TAM OLARAK bu istisna için var.
- **Ekran** (`dashboard/planning-material.js` `openMarkDialog`, hem tek satır "Girildi…" hem toplu "Seçilenleri
  Mikro'ya girildi işaretle" AYNI fonksiyonu çağırıyor): yeni, varsayılan İŞARETLİ **"Virman fişini de gönder"**
  kutusu; kapatılınca gönder düğmesinin metni "Virman fişini gönder ve işaretle" → "Yalnız girildi işaretle
  (Mikro'ya gönderme)" olarak DEĞİŞİR (JS ile, sayfa yeniden çizilmeden). Kısmi toplu başarısızlıkta (`failed.length>0`)
  hata kutusu hangi iş emirlerinin neden başarısız olduğunu listeler, ALTTAKİ liste HEMEN tazelenir (başarılı
  olanlar görünür), form alanları kilitlenir ve "Kapat" düğmesine döner (AYNI `nos` ile ikinci kez göndermek
  başarılı olanlara `fis-exists` verirdi — admin kalanları listeden TEKRAR seçip yeniden dener). Hint metni ve
  tek-satır bilgi notu güncellendi ("Mikro'ya yazma doğrulanana kadar fiş elle girilir" → artık GERÇEKTEN gönderiliyor).
- **Testler:** `material.test.js`'e 7 yeni test (`markFis` artık `async` olduğu için TÜM eski çağrı noktaları
  `sendVirman:false` + `await`/`assert.rejects` ile güncellendi — eski davranış BİREBİR korunduğu doğrulandı; yeni
  testler: başarılı gönderim + gerçek evrak no'nun `fis_doc_no`'ya düşmesi, elle `docNo`'nun önceliği, virman
  BAŞARISIZ olunca pending kalması + orijinal hatanın (mesaj) korunması, `MIKRO_WRITE_ENABLED` kapalıyken orijinal
  `mikro-write-disabled` kodunun SARMALANMADAN fırlatılması, TOPLU gönderimde biri başarısız/biri başarılı olunca
  `failed[]` + hiç hata fırlatılmaması, hammadde yazılı değilse Mikro'ya HİÇ gidilmeden `no-material`, `sendVirman:
  false`'un Mikro'ya hiç gitmeden yalnız işaretlemesi — sahte Mikro istemcisi dosyanın KENDİ var olan `sahteMikro`/
  `sahteMikroSql` yardımcılarıyla, GERÇEK AĞ YOK). `npm test` **1124/1124 yeşil**. Tarayıcıda gerçek dev sunucusuna
  (AUTH_DISABLED, MikroAPI bu makinede yapılandırılmadığı için `sendVirman:true` güvenle `mikro-write-disabled`
  veriyordu, gerçek bir Mikro isteği hiç atılmadı) karşı uçtan uca doğrulandı: gerçek bir ürüne (Nİ001.001,
  HM617.YU18.00) karşı elle bitirilen bir test iş emri (2026001209) oluşturuldu; kutu işaretliyken gönderim doğru
  şekilde "Mikro yazma şu an kapalı…" hatasını gösterdi ve iş emri `bekliyor` kaldı; kutu kapatılınca buton metni
  anında değişti ve gönderim Mikro'ya HİÇ gitmeden yalnız yerel olarak işaretledi (`fis.status:'girildi'`,
  `docNo:null`). Test iş emri geri alındı (fiş geri al → üretime geri al → iptal) ve dev veritabanında iz
  bırakmadığı salt okuma ile doğrulandı.
- **DENENMEDİ:** gerçek, yapılandırılmış bir Mikro ortamında (`MIKRO_WRITE_ENABLED=1`) GERÇEK bir virman gönderiminin
  bu YENİ çağrı yerinden (markFis) denenmesi — altta yatan `previewVirman`/`send` mekanizması zaten G aşamasında
  defalarca gerçek Mikro'ya karşı kanıtlandı (bkz. aşağıda), bu yüzden ayrı bir "ilk deneme" riski taşımıyor, ama
  bu ÖZEL çağrı yeri (sarfiyat fişi, markFis üzerinden) henüz gerçek bir Mikro'ya hiç yazmadı; kısmi toplu
  başarısızlık ekranının (`failed[]` listesi + "Kapat"a dönen form) gerçek, çok satırlı bir seçimde tarayıcıdan
  tıklanarak denenmesi (yalnız backend testleriyle ve tek-satır UI akışıyla doğrulandı).

**Mikro'nun "Belge No" alanına (`sth_belge_no`) iş emri numarası otomatik yazılır — HER İKİ virman akışında (2026-12-21,
kullanıcı isteği):** kullanıcının kendi tarifi — "mikroda oraya biz sarfiyatı yaptığımız iş emrinin numarasını
yazabilir miyiz... toplu göndermede direkt gönderdiği için evrak no tek tek girilemiyordu, tek tek kesme kısmında da
iş emrini aklında tutup yazması gerekiyordu, direkt olarak o field doldurulsun" — amaç Mikro'dan bakılırken bir
sarfiyatın hangi iş emrinden geldiğinin görülebilmesi. **"Mikro evrak no" (`docNo`, `openMarkDialog`) ile
KARIŞTIRILMASIN:** o alan bizim KENDİ yerel `fis_doc_no` bookkeeping alanımız (boşsa Mikro'nun otomatik atadığı
evrak no'ya düşer), Mikro'nun kendi evrak seri/sırası (`sth_evrakno_seri`/`sth_evrakno_sira`) hâlâ Mikro tarafından
otomatik numaralanıyor — DEĞİŞTİRİLMEDİ.
- **Resmi alan bulundu (`apidocs.mikro.com.tr/tablo-alan-adlari/stok_hareketleri`, ham sayfa-veri JSON'u `curl` ile
  çekilip — WebFetch'in AI özetlemesi OLMADAN — doğrudan okunarak, G aşamasındaki "ham kaynakla çapraz doğrula"
  yöntemiyle AYNI): **`sth_belge_no`** (tip `dbo.belgeno_str`, açıklama "Hareket Belge No") — Mikro'nun kendi
  Depolar Arası Sevk Fişi / Stok Virman Fişi ekranındaki **"Belge No"** alanı, `sip_belgeno`'nun (`mikro-order.js`,
  müşteri PO numarasını taşıyan) STOK_HAREKETLERI karşılığı: Mikro'nun OTOMATİK numaraladığı evrak no'dan AYRI,
  serbest metin bir referans alanı — tam da bu iş için var olan, resmi bir alan.
- **`mikro-stock.js`:** `belgeNoOf(v)` (trim + 40 karakter sınırı, boşsa/yalnız boşluktan oluşuyorsa `null` →
  `baseSatir`'e `sth_belge_no` HİÇ EKLENMEZ) + `baseSatir`'e `belgeNo` parametresi; dört `previewX` fonksiyonunun
  (`previewTransfer`/`previewProductTransfer`/`previewVirman`/`previewProductVirman`) HEPSİNE `belgeNo?` eklendi —
  altitude-doğru tek bir ortak primitive'de (yalnız sarfiyat/virman akışları için değil, transfer için de; henüz
  hiçbir arayüz transfer tarafında kullanmıyor, ama mekanizma genel). `routes.js`'teki `/virman-preview|send` ve
  `/transfer-preview|send` uçları ZATEN gövdeyi olduğu gibi `previewX`'e geçiriyordu — route kodunda HİÇ değişiklik
  gerekmedi.
- **Akış 1 — toplu ("Seçilenleri Mikro'ya girildi işaretle…", `markFis`):** tek bir ortak `docNo` kutusuna N farklı
  iş emri numarası sığmayacağı için (kullanıcının kendi tespiti), `planning.js#markFis`'in per-order virman
  döngüsünde HER iş emri **kendi** `no`'suyla `belgeNo: no` gönderir — kullanıcı arayüzünde HİÇBİR yeni alan/
  seçim GEREKMEDİ, otomatik ve her zaman açık.
- **Akış 2 — tek/elle ("Virman fişi kes (Mikro)…", `openStockMoveDialog('virman', ...)`):** per-iş-emri satır
  butonu zaten `no`'yu (`tr[data-no]`'dan) biliyordu (not alanını `"İş emri ${no} sarfiyatı"` diye dolduruyordu) —
  AYNI `no` artık `initial.belgeNo`'ya da geçiyor. `fieldsHtml()`'e yeni, editlenebilir **"Mikro belge no"** alanı
  eklendi (yalnız `!isTransfer && !catchupMode` — "Sayım sonrası yakalama" panelinin AYRI, iş emrinden bağımsız
  gönderim ucu bu alanı hiç transmit ETMEDİĞİ için orada BİLEREK gösterilmiyor, kafa karıştıran yarı-bağlı bir
  alan olmasın diye); standalone üst "Sarfiyat (virman) fişi kes…" düğmesinde de görünür ama boş başlar (tek bir
  iş emri bağlamı yok, operatör isterse elle yazar).
- **Testler:** `mikro-stock.test.js`'e 2 yeni test (`belgeNo` verilince `sth_belge_no` doğru, verilmeyince/boşsa
  alan HİÇ EKLENMEZ, 40 karakter sınırı; `previewTransfer`'in de aynı mekanizmayı paylaştığı; HTTP testine route
  pass-through assertion'ı) + `material.test.js`'e 2 yeni test (`markFis`'in tek iş emirlik gönderiminde `sth_belge_no`
  = iş emri no; TOPLU gönderimde ORTAK bir `docNo` yazılsa bile Mikro'ya giden `sth_belge_no`'nun HER satırda KENDİ
  iş emri numarası olduğu). `npm test` **1132/1132 yeşil**.
- **Tarayıcıda gerçek dev sunucusuna (bu makinenin `data/planlama.db`'si) karşı uçtan uca doğrulandı:** gerçek bir
  ürüne (SR001.013) karşı elle bitirilen bir test iş emri (2026001211) açıldı → "Sarfiyat ve fiş" listesinde
  "Virman fişi kes (Mikro)…" tıklanınca (depo listesi bu makinede MikroAPI yapılandırılmadığı için yalnız bu TEK
  GET için geçici olarak JS'te taklit edildi, POST uçları GERÇEK/taklitsizdi) yeni "Mikro belge no" alanı
  **otomatik olarak "2026001211" ile dolu** geldi (Not alanındaki "İş emri 2026001211 sarfiyatı" ile birlikte);
  "Gönder" tıklanınca gerçek `/api/planning/material/mikro/virman-send` isteği gitti ve beklendiği gibi
  `409 mikro-write-disabled` ile durdu (gövdenin kendisi doğru kurulmuştu, yalnız bu dev ortamında gerçek yazma
  kapalı olduğu için reddedildi — regresyon değil). Test iş emri reopen+cancel ile temizlendi.
- **DENENMEDİ:** gerçek, yapılandırılmış bir Mikro ortamında GERÇEK bir yazmanın `sth_belge_no` alanını kabul edip
  ekranında gösterdiğinin doğrulanması (alan resmi olarak var ama bu projede İLK KEZ kullanılıyor — G aşamasındaki
  diğer alanlar gibi henüz "gerçek yazmayla doğrulandı" diyemeyiz).

**Hammadde ekranının "Sarfiyat ve fiş" filtresi "Fiş"ten "Durum"a yeniden adlandırıldı (2026-12-21, aynı gün,
kullanıcı isteği):** kullanıcı "İş emirleri" ekranındaki "Durum" seçiciyle (`Aktif (planlandı + üretimde +
duraklatıldı)` gibi) aynı adlandırmayı istedi — "çok fazla satır oluyor" dediği, zaten VAR OLAN ama ekranda
yeterince göze çarpmayan `Fiş: Tümü/Fişi bekleyenler/Girilenler` seçicisi kastediliyordu (backend/`qs()`/`st.fis`
mekanizması zaten tam olarak bunu — sunucu tarafında satırları filtrelemeyi — yapıyordu, HİÇBİR davranış
DEĞİŞMEDİ). Yalnız görünen metin değişti: `dashboard/planning-material.js` — etiket `"Fiş"` → `"Durum"`,
`value="girildi"` seçeneğinin metni `"Girilenler"` → `"Gönderilenler"` (kullanıcının kendi kelimesi, "✓ girildi"
rozetiyle de tutarlı); `value` dizgeleri (`tumu`/`bekleyen`/`girildi`) ve `data-role="fis"` DOKUNULMADI (backend
API sözleşmesi/testleri aynı kaldı). Tarayıcıda gerçek dev sunucusuna karşı doğrulandı: "Durum" etiketi + "Tümü/
Fişi bekleyenler/Gönderilenler" seçenekleri doğru göründü; "Gönderilenler" seçilince (tek mevcut iş emri
`bekliyor` durumda olduğu için) "İş emri bazında" tablosu doğru şekilde BOŞ kaldı ("Bu aralıkta biten iş emri
yok."), CSV bağlantıları `&fis=girildi` ile güncellendi — filtre gerçekten çalıştığı teyit edildi.

**G aşaması — hammadde depo akışı (Merkezi → Üretimde), SONRAKİ VERSİYON, 2026-10-28 kullanıcı tasarımı, HENÜZ UYGULANMADI:**
Yukarıdaki D aşaması sarfiyatı yalnız *hesaplıyor* ve Mikro'ya fişi **elle girildi** diye işaretletiyordu (gerçek Mikro yazması yok). Kullanıcı bunun yerine gerçek, otomatik bir depo akışı istiyor. Kullanıcının kendi tarif ettiği akış (birebir):

1. Mikro'da **yeni bir depo** açılacak: **"Üretimde"** (mevcut "Merkezi" deponun yanına; depoyu kim açacak/kodu ne olacak — aşağıdaki "Açık sorular"a bakın).
2. Bir iş emri **açılınca/planlanınca** (kullanıcı onayıyla seçilen tetikleme anı — aşağıya bakın), ürün kartına göre **öngörülen hammadde ihtiyacı** (zaten var olan `calc.js` `rawMaterial()` formülü: adet × brüt gramaj) **ön tahmin** olarak Mikro'da **"depolar arası transfer fişi"** ile Merkezi → Üretimde'ye taşınır (ör. 300 kg).
3. Üretim sırasında gerçek tüketim tahminden sapabilir (fazla/az üretim, hurda, hammadde bitene kadar devam vb.) — bu BİLİNÇLİ bir tahmin, kesin değil.
4. **İş emri bitince**: gerçek üretilen adede göre gerçek tüketim hesaplanır (D aşamasındaki `realConsumptionOf`/`material.js` zaten bunu yapıyor — tüm işlenen parça, numune/ayar/hurda dahil, sayaçtan). Gerçek tüketim ön tahminden **fazlaysa** (ör. 400 kg tuttu, 300 taşınmıştı), aradaki fark (100 kg) **ek bir transfer fişiyle** yine Merkezi'den Üretimde'ye taşınır. Gerçek tüketim ön tahminden **azsa** (ör. yalnız 250 kg kullanıldı, 50 kg fazla kaldı) — bkz. aşağıdaki karar.
5. Sonra, ayrı bir ekrandan (D aşamasındaki "Hammadde ve sarfiyat" ekranının **"Mikro sarfiyat fişi" bölümünün yerine geçecek** — artık elle "girildi" işaretlemek değil, **gerçek Mikro yazması**) Üretimde deposundaki hammaddeyi gerçekten düşen **sarfiyat fişi** kesilir (muhtemelen `DahiliStokHareketKaydetV2` → `STOK_HAREKETLERI`, henüz doğrulanmadı).

**Kullanıcıyla netleşen tasarım kararları (AskUserQuestion ile soruldu, 2026-10-28):**
- **Ön tahmin transferi NE ZAMAN tetiklenir: İş emri açılınca/planlanınca** (iş emri zaten hedef adet + hammaddeyi taşıyor, `rawMaterial()` zaten orada hesaplanıyor) — sipariş senkronize olur olmaz DEĞİL, iş emri üretime başlayınca da DEĞİL.
- **İş emri bitince ölçülen tüketim ön tahminden AZ çıkarsa:** sistem fazlalığı GÖSTERİR (ör. "50 kg fazla kaldı, geri taşınsın mı?"), **otomatik bir şey YAPMAZ** — kullanıcı onaylı bir düğmeyle karar verir (geri transfer mi, Üretimde'de mi kalsın).
- **Gerçek Mikro YAZMASI (transfer fişi + sarfiyat fişi) için önceki tur kuralı GEÇERLİ KALIYOR:** "sarfiyat yazmayı yönetici ile birlikte deneyeceğiz" kararı bu akış için de geçerli — tasarım/kod yazımı şimdi yapılabilir, **gerçek Mikro'ya ilk yazma denemesi yönetici ile birlikte** yapılacak (bkz. [[calisma-tarzi-tornaya-dokunma]] ile aynı temkinli yaklaşım, ama bu kez Mikro ERP için).

**Mikro arayüz pencereleri görüldü (2026-10-29, kullanıcı ekran görüntüsü gönderdi) — bunlar API uç adı/parametreleri DEĞİL, Mikro'nun masaüstü uygulamasındaki el ile giriş formları; alan yapısını netleştiriyor ama gerçek API çağrı şeklini vermiyor:**
- **"Depolar Arası Sevk Fişi" (pencere no 12500):** Evrak No, Tarih, Belge No, **Kaynak depo**, **Hedef depo** (üstte); tablo: Kodu, İsmi, Miktar, Br, Birim fiyat, Tutar, Açıklama; altta Toplam. Bu, "ön tahmin" ve "fark" transferleri için kullanılacak form — tek yönlü (kaynak → hedef), tek satırda bir stok kodu-miktar.
- **"Stok Virman Fişi" (pencere no 12810) = sarfiyat fişi:** Evrak No, Tarih, Belge No, **Depo** (TEK depo — transfer değil, o depo İÇİNDE giriş/çıkış); tablo: Stok kodu, İsmi, **Giren Çıkan** (yön sütunu), Miktar, Birim, Birim fiyat, Tutar; altta Giren tutar/Çıkan tutar/Fark. Üretimde deposundaki hammaddeyi gerçekten DÜŞEN fiş bu olmalı (satır "Çıkan" olarak girilir).
- **Hâlâ eksik (ekran görüntüsü bunu vermiyor, gerçek API uç adı/parametreleri için ayrıca gerekli):** bu iki pencerenin MikroAPI'deki karşılığı olan uç adı (muhtemelen `DahiliStokHareketKaydetV2` ya da farklı iki ayrı uç — "Depolar Arası Sevk Fişi" ile "Stok Virman Fişi" Mikro'da FARKLI evrak türleri/pencere numaraları (12500 vs 12810), muhtemelen FARKLI API uçları da var, TEK uç olduğu varsayılmamalı) ve JSON gövdesindeki alan adları (`Depo`/`KaynakDepo`/`HedefDepo`/`StokKodu`/`Miktar`/`GirenCikan` gibi alanların API'deki GERÇEK adları ekrandaki Türkçe etiketlerle birebir aynı olmayabilir). **Merkezi ve Üretimde depolarının kendi Mikro depo KODLARI** da hâlâ bilinmiyor (ekranda "Depo"/"Kaynak depo"/"Hedef depo" bir arama kutusu/kod alanı, gerçek değer görünmüyor).
- Gerçek yazma kodu bu bilgiler netleşmeden YAZILMAYACAK (önceki tur kararı geçerli — yönetici ile birlikte).

**API alan adları + gerçek örüntü DOĞRULANDI (2026-10-29, SALT OKUMA — hiçbir şey yazılmadı):** Kullanıcı ChatGPT'den bir araştırma özeti yapıştırdı (`DahiliStokHareketKaydetV2` hem virman hem transfer için kullanılıyor; `sth_tip`/`sth_cins` değer eşlemeleri iddia ediyordu) — bu özete körü körüne güvenmedim, önce Mikro'nun gerçek dokümantasyon sayfasını (`apidocs.mikro.com.tr`) kendim çektim, sonra `SqlVeriOkuV2` ile gerçek geçmiş kayıtları okudum.
- **Dokümantasyondan DOĞRULANAN gerçek istek gövdesi** (`POST /Api/apiMethods/DahiliStokHareketKaydetV2`): `{Mikro:{...,FirmaNo,SubeNo}, evraklar:[{evrak_aciklamalari:[{aciklama}], satirlar:[{sth_stok_kod, sth_miktar, sth_tutar, sth_cikis_depo_no, sth_giris_depo_no, sth_evraktip, sth_tip, sth_cins, sth_normal_iade, sth_evrakno_seri, sth_tarih, sth_cari_cinsi, sth_cari_kodu, sth_birim_pntr, sth_vergi_pntr, sth_vergisiz_fl, sth_isk_mas1, sth_isk_mas2, renk_beden:[...], user_tablo:[...]}]}]}`. **Tek satırda hem çıkış hem giriş depo no'su birlikte var** — "Depolar Arası Sevk Fişi" ekranındaki ayrı Kaynak/Hedef alanları API'de TEK satıra karşılık geliyor (iki ayrı satır değil). Dokümantasyon sayfası `sth_evraktip`/`sth_tip`/`sth_cins` değerlerinin ANLAMINI açıklamıyor — ChatGPT'nin iddia ettiği `cins=3→virman` örnek istekteki gerçek değerle (`cins="6"`) ZATEN çelişiyordu, bu yüzden değer eşlemelerine güvenilmedi.
- **Gerçek `DEPOLAR` tablosu (SELECT * FROM DEPOLAR, salt okuma):** yalnız 3 depo — **`dep_no=1` "MERKEZ DEPO"**, **`dep_no=2` "GEÇİCİ DEPO"**, **`dep_no=3` "HURDA DEPO"**. **"Üretimde" deposu Mikro'da HENÜZ YOK** (açık soru kesinleşti: yönetici Mikro ekranından yeni bir depo açmalı).
- **Gerçek `STOK_HAREKETLERI`'nden `sth_evraktip`/`sth_tip`/`sth_cins` dağılımı** (salt okuma, son günlerin gerçek kayıtları): en sık görülen iki kombinasyon — **`evraktip=2,tip=2,cins=6`** (5498 kayıt; örnek: evrak seri "ALEN", çıkış depo **2→** giriş depo **1**, yani FARKLI depolar arası) ve **`evraktip=6,tip=0,cins=3`** (5398 kayıt; örnek: evrak seri "ÜRT", çıkış=giriş depo **2**, AYNI depo). **Ayırt edici: çıkış/giriş depo numarasının aynı mı farklı mı olduğu** (üç alan BİRLİKTE anlam taşıyor, `cins` tek başına değil — ChatGPT'nin "cins=3 her zaman virman" iddiası eksikti, çünkü `cins=3` hem `evraktip=6,tip=0` hem `evraktip=6,tip=1` kombinasyonlarında görülüyor). **ÖNEMLİ: bu ALEN/ÜRT serili hareketler stok kodlarına göre (SR0xx.xxx, Nİ0xx.xxx) BİTMİŞ ÜRÜN hareketleri** (muhtemelen üretimden çıkan parçanın geçici depodan merkez depoya alınması) — **bizim planladığımız HAMMADDE Merkezi→Üretimde akışıyla AYNI SÜREÇ DEĞİL**, yalnız alan/kombinasyon mantığını gerçek veriyle doğrulamak için incelendi. Hammadde-özel bir evrak örüntüsü ayrıca aranmadı/bulunmadı.
- **Yöntem not (gelecekte tekrarlanabilir):** gerçek yazma denemeden önce `SqlVeriOkuV2` ile `STOK_HAREKETLERI`/`DEPOLAR` gibi tabloları salt okuma sorgulayıp ustaların Mikro arayüzünden GERÇEKTEN girdiği örnekleri incelemek, dokümantasyon + tahminden çok daha güvenilir — risk SIFIR (yalnız SELECT).
- **Hâlâ eksik (2026-10-29'da çözüldü, bkz. aşağıdaki "G aşaması uygulandı" bölümü):** hammadde Merkezi→Üretimde transferi ve nihai sarfiyat (stok virman) için kullanılacak TAM `sth_evraktip`/`sth_tip`/`sth_cins` üçlüsü — bu artık Mikro'nun RESMİ "Tablo Alan Yapıları" sayfasından (`apidocs.mikro.com.tr/tablo-alan-adlari/stok_hareketleri`) DOĞRULANDI, aşağıya bakın. `DepolarArasiSiparisKaydetV2` adlı AYRI bir uç da var (kullanıcının paylaştığı bir özette "depolar arası sipariş" için, transfer fişinden farklı bir süreç olduğu belirtiliyor) — bunun bizim akışla ilgisi olup olmadığı netleşmedi, kullanılmadı.

**`STOK_HAREKETLERI` alanlarının RESMİ anlamı — Mikro'nun kendi "Tablo Alan Yapıları" sayfasından DOĞRULANDI (2026-10-29, `apidocs.mikro.com.tr/tablo-alan-adlari/stok_hareketleri` — API örnekleri sayfasından (`/apis/stok/...`) FARKLI, ayrı bir referans bölümü; alan anlamlarını yalnız bu sayfa veriyor):**
- **`sth_tip`** (Hareket Tipi): `0=Giriş`, `1=Çıkış`, `2=Depo Transfer`.
- **`sth_cins`** (Hareket Cinsi): `3=Stok Virman`, `5=Sarf`, `6=Transfer`, `7=Üretim` (ayrıca Toptan/Perakende/Dış Ticaret/Fire/Fason/Değer Farkı/Sayım/Stok Açılış/İthalat-İhracat/Hal/Müstahsil/Kabzımal/Gider Pusulası gibi değerler de var; 14/15 kodları sayfada iki farklı anlamla ÇAKIŞIYOR, belgedeki bir tutarsızlık — bizim akışımızı etkilemiyor).
- **`sth_evraktip`** (Evrak Tipi, 0–18): **`2=Depo Transfer Fişi`**, **`6=Stok Virman Fişi`**, `7=Üretim Fişi` (diğerleri: 0 Depo Çıkış, 1 Çıkış İrsaliyesi, 3 Giriş Faturası, 4 Çıkış Faturası, 12 Depo Giriş, 13 Giriş İrsaliyesi…).
- **SONUÇ — iki kombinasyonumuz da teyitli:**
  - **Depolar arası sevkiyat (transfer):** `evraktip=2 (Depo Transfer Fişi) + tip=2 (Depo Transfer) + cins=6 (Transfer)` — üçü de RESMİ anlamıyla birebir "depo transferi" diyor; önceki gözlemsel tahminle (ürün hareketlerinden) AYNI çıktı, şimdi resmi olarak da doğrulandı.
  - **Sarfiyat (virman çıkışı):** `evraktip=6 (Stok Virman Fişi) + tip=1 (Çıkış) + cins=3 (Stok Virman)` — **önceki tahminimizde `tip=0` kullanmıştık, YANLIŞTI**: resmi listede `tip=0` Giriş, `tip=1` Çıkış. Gerçek veride (§"API alan adları" bölümü) gördüğümüz 570 hammadde "HM"/"HAMMADDE"/"ÜRT" satırının **hepsi `tip=1`** imiş — yani o satırlar sarfiyat/çıkış kaydıymış (önce "muhtemelen giriş/satın alma" diye yorumlanmıştı, YANLIŞ yorumdu; doğrusu: şirketin zaten kullandığı GERÇEK sarfiyat kaydı deseni buymuş). `sth_cins=5 "Sarf"` adı anlam olarak daha "doğru" görünse de şirketin gerçek verisinde HİÇ kullanılmamış (0 kayıt) ve hangi evrak tipiyle eşleştiği belgede yok — bu yüzden **kanıtlı olan `cins=3` (570 gerçek örnek + ekrana birebir uyan "Stok Virman Fişi" adı) tercih edildi**, `cins=5` denenmedi.
- **`mikro-stock.js` DÜZELTİLDİ (sarfiyat tip'i 0→1):** kod bu konuşmadan hemen sonra güncellenecek — bkz. aşağıdaki "G aşaması uygulandı" bölümünün "Bilinen hata, düzeltiliyor" notu.
- **Hâlâ eksik: `sth_tutar` (Hareket Tutarı, Float)** — resmi sayfa yalnız ad/tip veriyor, hesap mantığını (zorunlu mu, 0 kabul ediyor mu, maliyet yöntemine göre nasıl hesaplanıyor) açıklamıyor. Gerçek satırların HEPSİNDE büyük, sıfırdan farklı değerler var (ör. 2.378.600) — bu alanın maliyet muhasebesini etkilediğinden **TAHMİN EDİLMEYECEK**. Plan: yönetici Mikro arayüzünden KENDİSİ bir test virman/transfer fişi girsin (aynı test hammaddesiyle, 1 kg), biz salt okuma ile oluşan satırı okuyup gerçek `sth_tutar`/`sth_birimfiyat`/`sth_maliyet_*` değerlerini görürüz — tahmin yerine gerçek örnek.

**G aşaması — GERÇEK ilk yazma denemesi yapıldı (2026-10-29, yönetici onayıyla, 1 kg test, `HM617.AA30.00XYU18.00`):** Kod (`mikro-stock.js`, `routes.js`, `planning.js`) yazıldı ve ÖNİZLEME/okuma kısmı (`listDepots`, `searchMaterials`, `previewTransfer`, `previewVirman`) test edildi (9/9 test, ağsız). Gerçek yazma `MIKRO_WRITE_ENABLED` ortam değişkeniyle KAPALI (varsayılan); bu test tek seferlik bir betikle (`writeEnabled` enjekte edilerek, sunucunun gerçek anahtarına DOKUNULMADAN) yapıldı.
- **Depolar arası sevkiyat denemesi (MERKEZ DEPO=1 → REZERV HAMMADDE=4, 1 kg, `evraktip=2/tip=2/cins=6`): BAŞARISIZ** — Mikro `StatusCode:400, IsError:true` döndü, **`ErrorMessage` BOŞ** (hiçbir açıklama yok). Salt okuma ile doğrulandı: **hiçbir satır yazılmadı** (temiz red, yarım/hatalı kayıt kalmadı). Sebep muhtemelen eksik zorunlu alan (`sth_tutar` şüpheli, aşağıya bakın) — tip/cins kombinasyonu resmi dokümanla sonradan DOĞRULANDI, muhtemelen suçlu DEĞİL.
- **"REZERV HAMMADDE" deposu gerçek:** `dep_no=4`, `dep_adi="REZERV HAMMADDE"`, 2026-10-29 12:11:44'te açıldı (kullanıcı/yönetici Mikro ekranından elle açtı). Menü no'su (`dep_MenuNo="12810"`) "Stok Virman Fişi" ekranıyla eşleşiyor — bu depo Mikro'da virman ekranı üzerinden ilk kez kullanılmış/kaydedilmiş gibi görünüyor.
- **Mikro arayüz ekran görüntüleri doğrulandı (2026-10-29, kullanıcı ikinci kez gönderdi):** "Depolar Arası Sevk Fişi" (12500): Evrak No/Tarih/Belge No + Kaynak depo/Hedef depo + satır (Kodu/İsmi/Miktar/Br/Birim fiyat/Tutarı/Açıklama). "Stok Virman Fişi" (12810): Evrak No/Tarih/Belge No + TEK Depo + satır (Stok kodu/İsmi/**Giren Çıkan**/Miktar/Birim/Birim fiyat/Tutar) + alt toplam (Giren tutar/Çıkan tutar/Fark). Ekrandaki "Giren Çıkan" sütunu muhtemelen `sth_tip` alanına karşılık geliyor (0=Giren, 1=Çıkan) — tutarlı.
- **Sıradaki adım (DENENMEDİ, kullanıcıya soruldu):** yönetici Mikro arayüzünden KENDİSİ bir test fişi girsin (aynı hammadde, 1 kg) → biz salt okuma ile satırı okuyup gerçek `sth_tutar` davranışını öğreniriz → sonra API ile tekrar denenir. **Ağ trafiği yakalama (Fiddler vb.) ÖNERİLMEDİ**: Mikro'nun masaüstü uygulaması muhtemelen MikroAPI (HTTP, 8094) katmanını DEĞİL, veritabanına doğrudan bir istemci protokolünü kullanıyor — bu yüzden masaüstü trafiğini yakalamak API'nin beklediği JSON'u göstermeyebilir; salt-okuma SQL ile sonucu okumak daha güvenilir.
- **Kod düzeltmesi (YAPILDI):** `mikro-stock.js` `previewVirman`'da `sth_tip: 0` yazılmıştı, düzeltildi → **`sth_tip: 1`** (resmi listeye göre 0=Giriş, 1=Çıkış — sarfiyat=çıkış). `npm test` 537/537 yeşil.

**sth_tutar gerçek veriyle kontrol edildi (2026-10-29, salt okuma, 20 örnek):** `sth_tutar = sth_miktar × sth_birimfiyat` formülü **15/20 (%75)** satırda birebir tutuyor; 5/20 tutmuyor (döviz kuru alanları aynı — kur farkı değil, muhtemelen işlem sonrası ortalama maliyet güncellemesi `sth_birimfiyat`'ı değiştirmiş ama `sth_tutar` işlem anındaki değerde donmuş). **570 sarfiyat satırından 10 tanesi `sth_tutar=0, sth_birimfiyat=0`** ile kayıtlı — yani Mikro bu değeri KABUL EDİYOR (nadir ama gerçek emsal var).

**İkinci gerçek yazma turu — 5 DENEME, HEPSİ BAŞARISIZ (2026-10-29, yönetici onayıyla, hep 1 kg, `HM617.AA30.00XYU18.00`, hep aynı MERKEZ DEPO=1 → REZERV HAMMADDE=4 transferi):**
1. `tutar`/`birimfiyat` olmadan (ilk tur, yukarıda) → 400, boş hata.
2. `sth_tutar=0, sth_birimfiyat=0` eklendi → 400, boş hata (AYNI).
3. Evrak serisi `CNCT`'den gerçek/tanıdık bir seriye (`ALEN`) değiştirildi (seri kaydı eksik mi diye) → 400, boş hata (AYNI).
4. `sth_evrakno_sira=1`, `sth_birim_pntr='1'`, `sth_cari_cinsi='0'`, `sth_cari_kodu=''`, `sth_vergisiz_fl=false`, `sth_normal_iade='0'` eklendi → 400, boş hata (AYNI).
5. **GERÇEK KOD HATASI BULUNDU VE DÜZELTİLDİ:** `mikro-stock.js` `evrak_aciklamalari`'yı yanlış yere (her SATIRIN içine) koyuyormuş; doğrusu `evraklar[]` düzeyinde, `satirlar`'ın KARDEŞİ (dokümandaki örnek gövdeyle birebir: `evraklar:[{evrak_aciklamalari:[...], satirlar:[...]}]`). Düzeltilip tekrar denendi → **400, YİNE boş hata (AYNI)**.
- **Her denemede salt okuma ile doğrulandı: HİÇBİR satır yazılmadı** (CNCT/ALEN serili ya da bu hammaddeye ait bugünün tarihli hiçbir kayıt yok) — beşi de temiz red, veri kaybı/yarım kayıt riski YOK.
- **Örüntü: 5 farklı gövde denendi, HEPSİ aynı (`StatusCode:400, IsError:true, ErrorMessage:""`) hatayı verdi** — gövdedeki hiçbir alan değişikliği sonucu değiştirmedi. Bu, hatanın SATIR İÇERİĞİNDEN değil, daha temel bir şeyden kaynaklanabileceğine işaret ediyor: örn. bu MikroAPI kurulumunda/lisansında `DahiliStokHareketKaydetV2` (yazma) metodunun hiç ETKİN olmaması ihtimali (okuma uçları — `SqlVeriOkuV2` — zaten çalışıyor ve ayrı bir lisans/yetki sınıfında olabilir). Resmi API dokümantasyon sayfasında bu uç için lisans/modül şartı YAZMIYOR (kontrol edildi) ama bu, kurulumda etkin olduğu anlamına gelmez.
- **Sıradaki adım (DENENMEDİ, kullanıcıya önerildi):** daha fazla kör deneme yerine **Mikro desteğine/bayisine doğrudan sorulması** — dokümandaki örnek `curl` isteğini birebir vererek "bu şirketin API anahtarıyla neden `StatusCode:400, ErrorMessage:boş` dönüyor" diye sormak; bu, body alanlarıyla kör deneme yapmaktan çok daha hızlı gerçek cevap verir. Ayrıca mümkünse: MikroAPI panelinde/ayarlarında bu yazma ucunun (stok hareketi) AÇIK olup olmadığı yönetici tarafından kontrol edilebilir.
- **`MIKRO_WRITE_ENABLED` hâlâ KAPALI** (varsayılan, sunucu config'i hiç değişmedi) — tüm denemeler tek seferlik betiklerle, `writeEnabled` yalnız o betik için enjekte edilerek yapıldı.

**Yeni ipucu, GERÇEK YAZMA DENEMEDEN bulundu (2026-10-29, salt okuma + dokümantasyon):** Mikro'nun API dokümantasyon sitesi Stoplight tabanlı; her sayfanın `.md` uzantılı HAM sürümü var (ör. `.../post.md`) ve bu, arayüzün "Show 8 properties" diye KISALTTIĞI şemayı TAM açık veriyor. `DahiliStokHareketKaydetV2`'nin tam şemasını bu yoldan çektik: **`Mikro` kimlik bloğunda `FirmaNo` (integer) ve `SubeNo` (integer) diye iki alan daha varmış** — `mikro-client.js`'in `call()` fonksiyonu bunları HİÇ GÖNDERMİYORDU (yalnız `ApiKey/CalismaYili/FirmaKodu/KullaniciKodu/Sifre`). Bu önemli bir ipucu: eksik olması AUTH/ŞİRKET BAĞLAMI seviyesinde bir sorun olabileceğini açıklıyor — satır (`satirlar`) içindeki hiçbir alan değişikliğinin 5 denemede de sonucu değiştirmemesiyle TUTARLI (eğer Mikro hangi firma/şube olduğunu çözemiyorsa, satır içeriğine hiç bakmadan reddedebilir).
**Değerler TAHMİN DEĞİL:** daha önce okuduğumuz gerçek `STOK_HAREKETLERI` örnek satırında (`§"Hammadde HAREKETI DAGILIMI" örnek satırı`) `sth_firmano: 0, sth_subeno: 0` görülmüştü — yani bu şirketin kurulumu tek firma/tek şube, değer 0/0. **`mikro-client.js` düzeltildi:** constructor'a `firmaNo = 0, subeNo = 0` eklendi, `call()`'ın gönderdiği `Mikro` bloğuna `FirmaNo`/`SubeNo` eklendi (varsayılan 0, hem okuma hem yazma uçları için — okumalar zaten çalışıyordu, bu alanları eklemek onları bozmaz). Testi güncellendi + yeni test (`mikro-client.test.js`, 12 test). `npm test` 539/539 yeşil.

**Üçüncü yazma turu — 3 DENEME DAHA (toplam 8), SİSTEMATİK OLARAK DEĞİŞKENLER AYRIŞTIRILDI (2026-10-29, hep yönetici onayıyla, hep 1 kg):**
6. FirmaNo/SubeNo düzeltmesiyle, aynı hammadde (`HM617.AA30.00XYU18.00`), aynı depolar (1→4) → **400, boş hata (AYNI)**.
7. **FARKLI hammadde** (`HM614.AA25.00`, MERKEZ DEPO'da ~4.189 kg olduğu salt okuma ile önceden doğrulandı — "bu hammaddeden yeterli stok yok" ihtimali elendi), aynı hedef (REZERV HAMMADDE=4) → **400, boş hata (AYNI)**.
8. **Aynı hammadde (`HM614.AA25.00`) ama FARKLI, 2024'ten beri KURULU bir hedef depo** (GEÇİCİ DEPO=2, "REZERV HAMMADDE yeni depo, henüz hazır değil" ihtimalini elemek için) → **400, boş hata (AYNI)**.
- **Her denemede salt okuma ile doğrulandı: hiçbir satır yazılmadı.**
- **SONUÇ — artık sistematik olarak elendi:** satır içeriği (8 farklı gövde), hammadde/stok kodu (2 farklı, biri ~4.189 kg stoklu), depo (3 farklı, biri 2024'ten beri kurulu), kimlik bloğu alanları (FirmaNo/SubeNo eklendi). **8 yapısal olarak farklı istek, hepsi BİREBİR aynı `StatusCode:400, ErrorMessage:""` hatasını verdi.** Bu denli tutarlı, içerikten bağımsız bir red, iyi stoklu/kurulu bir hammadde-depo çiftinde gerçek bir iş kuralının her seferinde aynı şekilde tetiklenmesinden çok, **`DahiliStokHareketKaydetV2` yazma metodunun bu API anahtarı için hiç ETKİN olmamasına** işaret ediyor (okuma uçları `SqlVeriOkuV2` zaten çalışıyor ve muhtemelen ayrı bir izin sınıfında).
- **Karar (support'a yazılmadan önce): kök neden BULUNDU, GERÇEK YAZMA BAŞARILI (2026-10-29).** Support'a yazmadan önce "Mikro PC'sinde bir şey kontrol edebilir miyiz" diye düşünülürken, dokümantasyonu bir kez daha — ama bu sefer **WebFetch'in AI özetlemesi OLMADAN, `curl` ile HAM `.md` kaynağını doğrudan okuyarak** — kontrol ettik. WebFetch'in kendisi "sayfayı küçük bir modelle özetler" diyor; bu sefer o modeli aradan çıkardık.
  - **Ham kaynak** (`curl https://apidocs.mikro.com.tr/apis/stok/paths/~1api~1apimethods~1dahilistokhareketkaydetv2/post.md`) alan listesini `Mikro.evraklar.satirlar.sth_stok_kod` gibi NOKTALI YOL olarak veriyor — yani **`evraklar`, `Mikro` bloğunun İÇİNDE** olmalı. Önceki 8 denemenin HEPSİ `evraklar`'ı `Mikro`'nun DIŞINA (kardeşi olarak) koyuyordu — bu, WebFetch'in daha önceki (AI özetli) okumalarından kalma, hiç sorgulanmamış bir varsayımdı.
  - **Kontrol (gerçek Mikro'ya karşı, salt okuma eşdeğeri risk):** `SqlVeriOkuV2`'ye `SQLSorgu`'yu `Mikro` İÇİNE koyarak denendi → **`"SQLSorgu parametresi gönderilmelidir !"`** hatası — yani Mikro'nun İKİ UCU KENDİ İÇİNDE TUTARSIZ: `SqlVeriOkuV2` parametreyi DIŞARIDA, `DahiliStokHareketKaydetV2` İÇERİDE istiyor. Mevcut okuma kodu (`sqlQuery`) zaten doğru (dışarıda) gönderiyordu, dokunulmadı.
  - **GERÇEK YAZMA DENEMESİ (yönetici onayıyla, 1 kg, `HM614.AA25.00`, MERKEZ DEPO=1→GEÇİCİ DEPO=2, `evraklar` artık `Mikro` İÇİNDE): İLK denemede BAŞARILI.** `{"StatusCode":200,"IsError":false,"Data":{"list":[{"guid":"...","evrakno_seri":"CNCT","evrakno_sira":"1"}]}}`. Salt okuma ile doğrulandı: gerçek satır oluştu (`sth_tip=2, sth_cins=6, sth_evraktip=2, sth_cikis_depo_no=1, sth_giris_depo_no=2, sth_miktar=1, sth_tutar=0, sth_iptal=false`) — **bu GERÇEK bir muhasebe kaydı, geri alınmadı/ters kayıt yapılmadı** (kullanıcıya soruldu, karar bekleniyor).
  - **Kod düzeltildi:** `mikro-client.js` `call()`'a `nestInMikro` seçeneği eklendi (varsayılan `false` = eski/okuma davranışı DEĞİŞMEDİ; `true` = govde alanları `Mikro` bloğunun İÇİNE yazılır). `mikro-stock.js` `send()` artık `{ nestInMikro: true }` ile çağırıyor. Testler güncellendi + yeni testler (`mikro-client.test.js`, `mikro-stock.test.js`). `npm test` 540/540 yeşil.
  - **Hâlâ açık:** sarfiyat (virman, `evraktip=6/tip=1/cins=3`) tarafı aynı düzeltmeyle henüz GERÇEK yazmayla denenmedi (yalnız transfer denendi); `sth_tutar=0`'ın maliyet muhasebesine etkisi hâlâ netleşmedi (bu denemede de 0 gönderildi ve kabul edildi, ama "doğru" değer bu mu bilinmiyor); `MIKRO_WRITE_ENABLED` gerçek sunucuda hâlâ KAPALI (yalnız tek seferlik betikle denendi).
  - **Ders (yöntem):** WebFetch (ya da herhangi bir "sayfayı özetleyen" araç) yapısal/şema kesinliği gerektiren durumlarda YANILTICI olabilir — bir ara modelin JSON iç içeliğini doğru temsil edememe riski var. **Kritik bir yapısal iddia varsa `curl`/ham kaynakla çapraz doğrulamak** (mümkünse) çok daha güvenilir; bu oturumda tam da bu yöntem kök nedeni buldu.
  - **Gerçek 1 kg'lık test hareketi (evrak CNCT-1, MERKEZ DEPO→GEÇİCİ DEPO) kullanıcı/yönetici tarafından Mikro arayüzünden de doğrulandı ve GERİ ALINMADI** (kullanıcı kararı: kalsın, zararsız/sıfır maliyetli bir kayıt).
- **Virman fişinde yön (Giren/Çıkan) artık SEÇİLEBİLİR (2026-10-29, kullanıcı isteği):** önceden `previewVirman` hep `tip=1` (Çıkan) üretiyordu; artık `direction` parametresi (`'cikan'` varsayılan, `'giren'` de geçerli) alıyor — Mikro'nun "Stok Virman Fişi" ekranındaki satır başına "Giren Çıkan" seçimiyle eşleşiyor. `dashboard/planning-material.js`'teki virman penceresine "Yön" açılır kutusu eklendi (varsayılan "Çıkan (sarfiyat)", "Giren" de seçilebilir); tarayıcıda doğrulandı. Testler: `mikro-stock.test.js` +2 (`direction` davranışı). `npm test` 542/542 yeşil.

**SARFİYAT (VİRMAN) TARAFI DA GERÇEK YAZMAYLA DOĞRULANDI (2026-10-29, yönetici onayıyla, 1 kg, ÇIKAN yönü):** daha önceki CNCT-1 transfer denemesiyle GEÇİCİ DEPO'ya (2) aktarılan 1 kg `HM614.AA25.00` için, aynı depoda ÇIKAN yönünde bir virman fişi denendi (`direction:'cikan'`, `tutar:0`) — **İLK denemede BAŞARILI** (`StatusCode:200`, evrak `CNCT-1`, ayrı bir sayaçta — `sth_evrakno_sira` evrak TİPİNE göre bağımsız numaralanıyor, aynı seri altında bile). Salt okuma ile doğrulandı: `sth_tip=1, sth_cins=3, sth_evraktip=6, sth_cikis_depo_no=2, sth_giris_depo_no=2, sth_miktar=1, sth_tutar=0, sth_iptal=false`. **Sonuç: transfer + sarfiyat (virman çıkan) ikisi de GERÇEK Mikro'ya karşı uçtan uca çalışıyor** (`tutar=0` ikisinde de kabul edildi); GİREN yönü hâlâ hiç denenmedi. Bu iki deneme sayesinde GEÇİCİ DEPO'daki 1 kg'lık fazlalık da (transferin yan etkisi) virmanla tüketilip dengeye getirildi — ekstra bir "düzeltme" işlemi gerekmedi.

**Mimari not (önceden bilinen, hâlâ geçerli):** bu akışın okuma tarafı (ön tahmin hesabı) zaten var olan `calc.js`/`material.js` fonksiyonlarını kullanacak, yeni bir hesap YAZILMAYACAK; yalnız YAZMA (transfer fişi, sarfiyat fişi) ve bunların UI'ı (muhtemelen Tezgah başı veya İş emirleri ekranında "hammadde ayır/transfer" düğmeleri, iş emri geçmişine `hammadde-ayrildi`/`hammadde-tuketildi` gibi olay kayıtları — `EVENT_LABEL`'da zaten bu adlar YER TUTUCU olarak var, `dashboard/planning-workorders.js:34`) yeni. `MikroClient` (`backend/planning/mikro-client.js`) bu yazmalar için de aynen kullanılabilir (zaten genel amaçlı, sipariş okumaya özel değil).

### Hammadde ihtiyacı programda görünür; Mikro rezervasyonu KALDIRILDI — 2026-12-29, kullanıcı isteği

**İş emri açmak/iptal etmek hammadde için Mikro'ya hiçbir şey yazmaz.** Merkez → Rezerv taşıması kaldırıldı (`material-depot.js` silindi):
sarfiyat fişi yine Merkez'den kesildiği için aynı hammadde Merkez'den iki kez düşüyor, Rezerv'de 5.656 kg birikmişti (30 fiş). Plan ve kurallar:
`docs/hammadde-ihtiyac-plani.md`.
- **Hesap** (`material.js#allocateNeed`, `planning.js#materialNeed/materialNeedOf`): açık iş emirlerinin (planlandı, üretimde, duraklatıldı; numune hariç)
  TAMAMI × brüt, kalan adet değil (Mikro stoğu fiş kesilince düşer). Eldeki stok = Merkez + Rezerv. Stok önce başlamış olanlara, sonra küçük numaralı
  iş emrine dağıtılır. Hammadde bazında `balanceKg` (+ fazla, − eksik), iş emri bazında `shortKg`.
- **Ekran:** Hammadde › İhtiyaç (iki tablo, "Yalnız eksikler"), iş emri ayrıntısında "Hammadde durumu". Bitmiş ama sarfiyat fişi kesilmemiş işler hesapta yok.
- **Rezerv boşaltıldı (2026-12-29, 1.0.53 kurulduktan sonra, kullanıcı onayıyla):** taşıma fişleri ve 14 Aralık'ta Rezerv'den kesilen iki deneme fişi
  (CNCT-49/50) Mikro'dan silindi; Rezerv bütün hammaddelerde 0, hammadde Merkez'e döndü. Silinen kayıtlar `data/mikro-yedek/` (git dışı, bu PC).
- **Mikro'da fiş silme ÇALIŞIYOR:** `DahiliStokHareketGuidSilV2`, `evraklar:[{satirlar:[{sth_Guid}]}]`, `nestInMikro:true`. Satır tamamen silinir
  (`sth_iptal` hiç kullanılmıyor), depo bakiyesi kendiliğinden düzelir; ters fiş gerekmez. Üründe silme özelliği YOK (tek seferlik betikle yapıldı).
- `material_depot_transfers` tablosu ve eski `hammadde-rezerve-*` olayları geçmiş kaydı olarak durur.

### (TARİHSEL, 2026-12-29'da kaldırıldı) Hammadde rezervasyonu — Merkez → Rezerv Hammadde, otomatik — 2026-12-14

Yukarıdaki G aşaması planı ("iş emri açılınca/planlanınca ön tahmin hammaddesi Merkez'den otomatik transfer edilsin") 2026-10-28'de kararlaştırılmış ama hiç kodlanmamıştı. Kullanıcı bu oturumda yeniden gündeme getirdi: *"bir iş emri açılıyor ya kullanılan hammadde yazıyor ya direkt o kadar miktarı rezerv hammaddeye göndersin... normalde el ile stoklar arası transfer ile merkeziden geçiciye gönderiyorduk, onu elimine ediyoruz... yönetici rezerv depoya bakınca ne kadar hammadde ihtiyacı var görebilsin"* — ve kendisi sordu: Merkez'de stok yetersizse (ör. 0 kg varken 1000 kg isteniyor) rezervde "yaratabilir mi".

**Cevap, zaten kanıtlı bir bulguyla doğrulandı (yeniden test edilmedi, aynı mekanizma):** HAYIR. Mikro'nun depolar arası transfer fişi, kaynak depoda yeterli stok yoksa işlemi TAMAMEN REDDEDER — `"Stok eksiye düşeceğinden, işlem kabul edilmedi."` (bitmiş ürün akışında 2026-11-04'te gerçek Mikro'ya karşı kanıtlandı, bkz. yukarıdaki "Bitmiş ürün depo akışı" bölümünün "İlk tasarım YANLIŞTI" notu — AYNI evrak türü/mekanizma, `previewTransfer`). Negatif stok OLUŞTURMAZ, rezervde "sihirle yaratmaz": temiz bir red, hiçbir şey yazılmaz.

**Netleşen tasarım (AskUserQuestion ile, kullanıcı önerilen seçenekleri onayladı):**
- **Tetikleme anı: İş emri AÇILINCA** (`createWorkOrder`, 'planlandı' durumuna geçer geçmez — tezgaha atanmayı ya da üretime başlamayı BEKLEMEZ).
- **Hedef depo: REZERV HAMMADDE, dep_no=4** (2026-10-29'da G aşaması testi için kullanıcı tarafından Mikro'dan açılmıştı; bu özellik o depoyu artık asıl amacına — ihtiyaç görünürlüğü — kavuşturuyor).
- **Stok yetersizken davranış: BİLEREK ENGELLEMEYEN (fire-and-forget).** İş emri HER ZAMAN açılır; Mikro transferi arka planda denenir. Başarısız olursa kayıt "başarısız" kalır, iş emri ayrıntısında görünür, yönetici Merkez'e hammadde girince elle "Yeniden dene"yebilir. `product-depot.js`/`quarantine-depot.js`/`material-quarantine.js`'teki AYNI "dene ve logla" deseni — bu projede defalarca kanıtlanmış, tutarlı bir mimari karar.

**Yeni modül `backend/planning/material-depot.js` (`MaterialDepot`), kendi ledger tablosu `material_depot_transfers`** (product-depot.js'in `product_depot_transfers`'ıyla BİREBİR aynı iskelet: her deneme — başarılı/başarısız — ayrı satır, SİLİNMEZ/EZİLMEZ):
- **`reserveOnCreate(w)`:** hedef adet × brüt gramaj kadar kg hesaplar (`w.usedMaterial ?? w.material`, `w.grossKg` — ikisi de yoksa ya da brüt ağırlık ≤0 ise sessizce hiçbir şey yapmaz, kayıt da açmaz), `mikroStock.previewTransfer({fromDepotNo: MERKEZ_DEPO_NO, toDepotNo: REZERV_DEPO_NO, stockCode: material, kg})` kurar ve gönderir. `createWorkOrder`'dan **await edilmeden** (`.catch(() => {})`) çağrılır — iş emri açılmasını ASLA bekletmez/engellemez.
- **`retry(woNo)`:** hiç denenmemiş ya da başarısız bir rezervasyonu elle yeniden dener; hedef adet sonradan ARTIRILDIYSA (hâlâ 'planlandı'/'uretimde' iken) yalnız FARKI tamamlar (`target - #sentKg`, product-depot.js'in DELTA felsefesiyle AYNI). Zaten tam gönderilmişse 409 `nothing-to-send`.
- **`releaseOnCancel(woNo)`:** iş emri HİÇ ÜRETİME BAŞLAMADAN ('planlandı'dan 'iptal'e) iptal edilirse, başarıyla gönderilmiş net kg varsa Rezerv(4)'ten Merkez(1)'e TERS transferle GERİ ALINIR — yoksa canlanmayacak bir iş emrinin hammaddesi Rezerv'de sonsuza dek kilitli kalır, "ihtiyaç" yanlış büyür. `cancelWorkOrder`'dan (yalnız `wasPlanned` iken, fire-and-forget) çağrılır. **ÜRETİMDEYKEN iptal edilirse GERİ ALINMAZ** (bir miktar üretim GERÇEKLEŞMİŞ olabilir, kısmi tüketim belirsiz — elle, Hammadde ekranının "Sarfiyat (virman) fişi kes" aracıyla düzeltilir); iş emri ayrıntısı bu durumda da Rezerv'de duran net kg'ı göstermeye devam eder.
- **Gerçek `MikroStock` çağrısı DAHA ÖNCE KANITLI aynı mekanizmadır** (`previewTransfer`, `evraktip=2/tip=2/cins=6`, `nestInMikro:true`) — yeni bir Mikro yazma SINIFI İCAT EDİLMEDİ, yalnız YENİ bir tetikleyici (iş emri açılışı) eklendi.

**`material-reservations.js` (F aşaması)'NDEN AYRI VE BAĞIMSIZ bir mekanizma** (ikisi de aynı oturumda, ayrı amaçlarla var): F aşaması TAMAMEN YEREL bir bookkeeping'tir (hiç Mikro'ya yazmaz), iş emri ÜRETİME BAŞLAYINCA tetiklenir, Kaynak klasöründen gelen Mikro Excel anlık görüntüsüyle karşılaştırarak "serbest stok" hesaplar (`reservationTile`, Hammadde ekranındaki "Sarfiyat ve fiş" paneli). Bu modül ise GERÇEK bir Mikro yazmasıdır, iş emri AÇILINCA tetiklenir. İkisi birbirinin yerine geçmez, ikisi de aynı iş emrinin hammadde alanlarını (farklı anlarda, farklı amaçlarla) okur.

**Bilinen sınır:** hedef adet ya da hammadde kodu sonradan (hâlâ 'planlandı' iken) DÜŞÜRÜLÜRSE kalan fazlalık otomatik geri alınmaz (yalnız ARTARSA "Yeniden dene" ile tamamlanabilir) — admin elle Hammadde ekranından düzeltir.

**Ekran:** iş emri ayrıntısında yeni, ayrı bir **"Hammadde rezervasyonu (Mikro)"** paneli (`dashboard/planning-material.js` `materialDepotPanelHtml`, `materialPanelHtml`'DEN AYRI bir `<section>` — `materialPanelHtml` yalnız GERÇEKLEŞEN adet (progress) bilinince gösterilir, 'planlandı' durumunda — rezervasyonun TAM olduğu an — hep gizli kalırdı, bu yüzden targetQty bazlı bağımsız bir panel gerekti): ✓ "N kg ayrıldı" / ✕ "başarısız" + "Yeniden dene…" / "henüz gönderilmedi" + "Gönder…". İş emri geçmişine `hammadde-rezerve-ayrildi`/`hammadde-rezerve-serbest-birakildi` olayları yazılır (`EVENT_LABEL`, 2026-10-28'de bırakılan YER TUTUCU adların yerini aldı — `hammadde-ayrildi`/`hammadde-tuketildi`/`hammadde-serbest-birakildi`/`hammadde-tekrar-ayrildi` placeholder'ları F aşamasının KENDİ olaylarıyla zaten dolmuştu, bu yeni olaylar onlardan ayrı tutuldu).

**Uç:** `POST /api/planning/work-orders/:no/material-depot/retry` (kayıtsız → yalnız admin, `product-depot.js`'in `depot/*` uçlarıyla AYNI desen); durumun kendisi (`materialDepot`) `GET /api/planning/work-orders/:no` yanıtının İÇİNDE (ayrı bir GET ucu YOK, product-depot'un `depot-status`'undan farklı — kapsam daha dar olduğu için gerek görülmedi).

**GERÇEK bir regresyon bulunup düzeltildi (test sırasında):** `createWorkOrder`'a eklenen bu otomatik hook, `product-depot.test.js`/`quarantine-depot.test.js`'in PAYLAŞTIĞI sahte Mikro client'ın `calls` sayacını da (ilgisizce) artırıyordu — o iki dosyanın `kur()` harness'i `writeEnabled: true` varsayılan olduğu için gerçekten bir Mikro çağrısı daha yapıp "calls.length" varsayımlarını bozdu (20 test kırmızı çıktı). Düzeltme: o iki dosyanın `kur()`'una `p.materialDepot.reserveOnCreate = async () => null;` eklendi (bu özellikle ilgisiz oldukları için devre dışı bırakıldı) — kök neden kodda DEĞİL, üç ayrı modülün AYNI sahte client'ı paylaşmasıydı. `npm test` 1071/1071 yeşil (13 yeni test).

**Testler:** `backend/planning/material-depot.test.js` (13: açılınca otomatik + senkron dönme/beklememe, doğru gövde/kg hesabı + olay kaydı, hammadde/ağırlık eksikse hiç denenmemesi, yazma kapalıyken hiç denenmemesi + kayıt açılmaması, Mikro reddederse BAŞARISIZ kaydı + iş emrinin yine de açılmış olması, `retry` — başarıdan sonra kapanma, zaten gönderilmiş/olmayan/bitmiş-iptal iş emrinde hata —, `cancelWorkOrder` — planlandıyken geri alma + doğru gövde, hiç gönderilmemişse geri almaya çalışmama, üretimdeyken GERİ ALINMAMASI —, HTTP). **GERÇEK Mikro'ya karşı HENÜZ DENENMEDİ** (yalnız sentetik istemciyle; ilk gerçek deneme — diğer tüm Mikro yazma özellikleri gibi — yönetici ile birlikte yapılmalı, `MIKRO_WRITE_ENABLED` kapalı kaldığı sürece risksiz).

**DENENMEDİ:** gerçek Mikro'ya karşı ilk yazma denemesi (yukarıya bakın); tarayıcıda gerçek sunucuya karşı uçtan uca (yalnız kod okumayla ve testle doğrulandı — "Gönder"/"Yeniden dene" düğmelerinin gerçek tıklanışı, panelin gerçek bir iş emri oluşturulurken göründüğü); REZERV HAMMADDE'nin gerçek bakiyesinin, birden çok eşzamanlı iş emrinin toplam ihtiyacını GERÇEKTEN doğru yansıttığı (yalnız tek iş emri senaryolarıyla test edildi); hedef adet/hammadde kodu DÜŞÜRÜLÜNCE fazlalığın elle nasıl düzeltileceğine dair bir UI akışı (yalnız Hammadde ekranının genel "Depolar arası sevkiyat (Mikro)…" aracıyla elle yapılabilir, ayrı bir kısayol yok).

### Bitmiş ürün depo akışı (Merkez ↔ Geçici, Mikro) — 2026-11-03, kullanıcı isteği

Yukarıdaki G aşaması HAMMADDE'nin Merkez→Üretimde akışıydı; bu, kullanıcının AYNI isteğin BİRİNCİ parçası olarak tarif ettiği, ama "önce kütüphane bölünmesi, sonra ZIP" sırasına göre EN SONA bırakılan **BİTMİŞ ÜRÜNÜN** akışı: **iş emri bitince üretilen adet Merkez'den Geçici depoya, paketlenince (paketleme formu toplamı) Geçici'den Merkez depoya** — kullanıcının kendi tarifi: "o üründen o kadar adeti geçici depoya girilmesi... paketlenenlerin de geçici depodan sevk fişi ile merkezi depoya aktarılması".

**TAM AKIŞ GERÇEK MİKRO'YA KARŞI UÇTAN UCA DOĞRULANDI (2026-11-04, kullanıcı onayıyla, SR040.013, iş emri 2026001199, 10 adet):** önce (2026-11-03) kod yazılıp yalnız mock Mikro ile test edilmişti; bu oturumda kullanıcı fabrika/Mikro ağındaydı ve adım adım gerçek testi yaptık.

- **İlk tasarım YANLIŞTI ve düzeltildi:** "bitiş" adımı önce Merkez(1)→Geçici(2) **TRANSFER** olarak kurulmuştu (hammaddeyle "aynı evrak türü" varsayımıyla). Gerçek Mikro ilk denemede anlamlı bir hatayla reddetti: `"Stok eksiye düşeceğinden, işlem kabul edilmedi."` — Merkez'de transfer edilecek SR040.013 stoku hiç yok (üretim Merkez'e hiç girmiyor). Kullanıcı netleştirdi ve SR040.013'ün GERÇEK geçmiş hareketleri (salt okuma, `STOK_HAREKETLERI`) de aynı şeyi gösterdi: ofis üretimi hep **Geçici depo İÇİNDE GİRİŞ virmanı** (`evraktip=6/tip=0 Giriş/cins=3`, "ÜRT" serili) olarak kaydediyor, sonra paketlenen kısmı **Geçici→Merkez TRANSFER** (`evraktip=2/tip=2/cins=6`, "alen" serili) ile taşıyor — üçüncü adım (Merkez'de ÇIKIŞ irsaliyesi, "ANI" serili) müşteriye sevk, bizim kapsamımızın dışında. `sendFinishTransfer` artık `previewProductTransfer` DEĞİL, `previewProductVirman({direction:'giren'})` kullanıyor (Geçici içinde GİRİŞ; `fromDepot=toDepot=GECICI_DEPO_NO`).
- **GİREN yönü de İLK başta reddedildi** (3 gerçek deneme, hep aynı genel hata: `"Stok Hareketi Kaydedilemedi"`, hiçbiri hiçbir şey yazmadı — her denemeden sonra salt okuma ile doğrulandı). Kök neden: kullanıcı Mikro ekranından ELLE bir GİRİŞ virmanı yaptı (Stok Virman Fişi, Giren, SR040.013, Geçici depo, 1 adet), ben o satırı salt okuma ile okuyup kendi gövdemle karşılaştırdım — **GİRİŞ'te `sth_evrakno_seri` BOŞ olmak zorunda** ("CNCT" ÇIKAN/TRANSFER'de sorunsuz ama GİRİŞ'te hep reddediliyordu); ayrıca gerçek satırlarda hep bulunan `sth_miktar2`/`sth_birim_pntr` de eklendi. Düzeltilince İLK denemede kabul edildi (`backend/planning/mikro-stock.js` `baseSatir`/`previewVirman`/`previewProductVirman`; hem hammadde hem bitmiş ürün, hem GİRİŞ hem ÇIKAN yönü artık gerçek yazmayla doğrulandı). Testler: `mikro-stock.test.js` (evrak serisi GİREN'de boş/ÇIKAN'da "CNCT" kaldığını, `sth_miktar2`/`sth_birim_pntr`/`sth_tutar` alanlarını doğrular).
- **Gerçek sonuç (salt okuma ile teyitli, `STOK_HAREKETLERI`):**
  1. İş emri 2026001199 (SR040.013, hedef 10, elle bitirildi) → **"Geçici depoya aktar…"** → evrak sıra 237, GİRİŞ, 10 adet, Geçici(2) içinde — ✓ panelde "10 adet gönderildi".
  2. Paketleme formuna SR040.013, 1 koli × 8 adet, iş emrine bağlı satır eklendi → **"Merkeze sevk et…"** → evrak CNCT-2 (tip=2, TRANSFER), 8 adet, Geçici(2)→Merkez(1) — ✓ panelde "8 adet gönderildi", "Geçici'de kalan: 2 adet (paketlenmeyecek fark)".
  3. **"Farkı temizle…" de UI'dan denendi:** panelde "Geçici'de kalan: 2 adet" → onay kutusu ("2 adet... GERİ ALINAMAZ...") → "Evet, temizle" → evrak CNCT-3 (tip=1, ÇIKAN), 2 adet, Geçici(2) — panelde "− 2 adet temizlendi", düğme kayboldu; ikinci kez tıklanamadığı (`canClear` false olduğu için buton hiç yok) da doğrulandı. **Bu iş emri için (2026001199) Geçici'deki test-öncesi/sonrası NET fark SIFIR**: 10 üretildi, 8 paketlenip gitti, 2 kalan fark temizlendi — üçü de toplamda birbirini netliyor (ayrıca aşağıdaki "test kirliliği" notundaki 2 fazladan kayıt da ayrı bir ÇIKAN virmanla dengelenmişti).
- **Test kirliliği (bilerek bırakıldı, geri alınmadı):** tanı sürecinde Geçici'ye 2 fazladan GİRİŞ kaydı girdi — kullanıcının kendi elle testi (evrak 235, 1 adet) ve benim boş-seri denemem (evrak 236, 1 adet); bunlar 2 adetlik bir ÇIKAN virmanla (evrak CNCT-2, tip=1) dengelendi, Geçici'nin SR040.013 bakiyesi test öncesine göre net 10 fazla kaldı (iş emrinin kendi 10 adedi). Evrak kayıtları Mikro'nun ledger'ında KALICI duruyor (silme/iptal hiç denenmedi, yalnız dengeleme virmanıyla netleştirildi) — gerçek muhasebe etkisi yok (`sth_tutar=0`) ama kayıtlar orada.
- **BİLEREK MANUEL, PARÇALI VE DELTA'LI** (hammaddenin "Mikro sarfiyat fişi" ekranındaki `markFis`/`clearFis` deseniyle AYNI felsefe, otomatik-ateşleme YOK): iş emri bitirmek ve paketleme formuna satır eklemek **ASLA Mikro'ya bağımlı değildir** — Mikro ulaşılamaz/yazma kapalıyken de iş emri biter, paketleme satırı eklenir; depo transferi **AYRI, yeniden denenebilir bir adımdır**. Paketleme formu bir vardiya boyunca ZAMANLA DOLAR ve düzeltilebilir: bu yüzden her gönderim **DELTA** taşır (paketlenen TOPLAM − şimdiye kadar BAŞARIYLA gönderilen TOPLAM), sabit bir adet değil — aynı iş emrine gün gün birden çok küçük sevk fişi yazılabilir, hiçbiri ikinci kez gönderilmez (`product-depot.js` `#sentTotal`: yalnız `status='basarili'` satırlar toplanır).
- **Tablo** `product_depot_transfers` (`planlama.db`, kendi `CREATE TABLE IF NOT EXISTS`'i ile — diğer alt modüllerle (Packing/Quality/SampleTracking) aynı "hangi modül önce ilklenirse ilklensin" deseni): her DENEME (başarılı ve başarısız) ayrı satır, `kind` (`bitis`/`paketleme`/`temizle`), adet, kaynak/hedef depo (GİRİŞ ve ÇIKAN virmanlarında kaynak=hedef=Geçici), Mikro evrak seri/sıra ya da hata metni. **Başarısız deneme SİLİNMEZ/EZİLMEZ** — geçmişte durur, bir sonraki çağrı aradaki farkı otomatik yeniden dener (retry = aynı fonksiyonu tekrar çağırmak, özel bir "retry" ucu YOK; gerçek testte de böyle oldu: 3 başarısız "bitis" denemesi geçmişte durdu, 4.'sü başarıyla kapandı).
  **Kapı, hammaddeyle BİREBİR AYNI:** `MIKRO_WRITE_ENABLED=1` olmadan `product-depot.js` `#send` hiçbir ağ isteği YAPMAZ (409 `mikro-write-disabled`) VE hiçbir satır da KAYDETMEZ. **Gerçek kurulumda bu hâlâ varsayılan KAPALI** — bugünkü test, `.claude/launch.json`'a eklenen tek seferlik bir `--env-file` kombinasyonuyla (`.claude/mikro.env` + `MIKRO_WRITE_ENABLED=1` içeren ayrı bir scratch dosyası) yapıldı, gerçek kurulumun/Setup.exe'nin config'i hiç değişmedi.
- **`mikro-stock.js` genelleştirildi:** `baseSatir`'in `kg` alanı `miktar` oldu (hammaddede kg, bitmiş üründe adet — isim artık ikisini de doğru anlatıyor); yeni `previewProductTransfer`/`previewProductVirman({fromDepotNo/depotNo, toDepotNo, stockCode, qty, note, direction?})` (tam sayı adet doğrulayan `pieceCount`, hammaddenin `kgAmount`'ından ayrı). `MERKEZ_DEPO_NO=1`/`GECICI_DEPO_NO=2` sabitleri `product-depot.js`'te (gerçek `DEPOLAR` tablosundan — "Üretimde" değil, doğrudan bu iki mevcut depo kullanılıyor, yeni depo açmaya GEREK YOK).
- **Ekran: iş emri ayrıntısında "Bitmiş ürün depo akışı (Mikro)" paneli** (`dashboard/planning-depot.js` `depotPanelHtml`, Hammadde panelinin hemen altında): üç satır ("Geçici depoya aktarım" / "Merkez depoya sevk" / "Geçici'de kalan"), her biri gönderilen adet (✓ yeşil çip) + bekleyen/kalan adet (◔ sarı çip) + varsa buton. "Farkı temizle…" **GERİ ALINAMAZ** bir işlem olduğu için iki adımlı onay kutusu açar (uyarı metni + Vazgeç/"Evet, temizle"), yalnız iş emri `bitti` VE kalan fark > 0 iken görünür. Yazma kapalıyken (`MIKRO_WRITE_ENABLED` yok ya da `MikroClient.configured()` false) butonlar **devre dışı**, nedeni `title`'da — **iş emri bitirme/paketleme ekranları hiç etkilenmez**, yalnız bu panel. Son başarısız deneme varsa kırmızımsı bir uyarı satırı hata metnini gösterir (DİKKAT: bu satır en son BAŞARISIZ denemeyi gösterir, sonradan başarılı bir deneme olsa bile — küçük, bilinen bir UX kozmetik eksikliği, düzeltilmedi).
- **Uçlar (yalnız yönetici, kayıtsız → varsayılan admin kapısı):** `GET /api/planning/work-orders/:no/depot-status` · `POST .../depot/finish-transfer` · `POST .../depot/packing-transfer` · `POST .../depot/clear-remaining`. `Planning.getWorkOrder()` artık `depot` alanını da döner (`productDepot.statusFor`) — **DİKKAT:** `statusFor` bu yüzden `planning.getWorkOrder()`'ı TEKRAR ÇAĞIRAMAZ (sonsuz döngü olurdu); ham satırı `planning.db.getWorkOrder()` ile okur, paketleme toplamını `planning.packing.forWorkOrder()` ile ayrıca alır (`product-depot.js` `#load`, kodun içinde bu uyarı yorum olarak da var).
- **Testler:** `backend/planning/product-depot.test.js` (15: durum sorgusu, kapalıyken hiç kayıt/istek yok, başarılı gönderim + iş emri geçmişine olay yazımı, zaten gönderilmişi tekrar göndermeme, 0 üretilende "gönderilecek yok", **başarısız deneme kaydedilip yeniden denenince başarıyla kapanması**, paketlemede **delta** mantığı, **kalan farkın hesaplanması + ÇIKAN virmanla temizlenmesi + ikinci kez temizlenememesi**, HTTP uçtan uca) + `mikro-stock.test.js` (previewProductTransfer/previewProductVirman: alanlar, GİREN'de boş evrak serisi, GİREN/ÇIKAN doğrulaması). `npm test` 625/625 yeşil.
- **Hâlâ denenmedi:** (1) Negatif/eksi kalan fark, iptal edilmiş iş emri, telemetriden gerçek (elle değil) bitirilen bir iş emriyle tam akış (bugünkü test iş emri elle bitirildi, `finishWorkOrderManually`). (2) `sth_tutar=0`'ın gerçek maliyet muhasebesine etkisi hâlâ netleşmedi. (3) `MIKRO_WRITE_ENABLED` gerçek kurulumda/Setup.exe'de açma kararı — yönetici ile birlikte, önceki turlardaki aynı temkinli yaklaşım. Üç Mikro yazma adımı da (GİRİŞ/TRANSFER/ÇIKAN) UI'dan uçtan uca doğrulandı.

**Paketleme → Merkez sevki OTOMATİK oldu (2026-11-04, kullanıcı kararı):** önceden paketleme satırı eklense bile Merkez'e sevk için iş emrinin içine girip "Merkeze sevk et…" elle tıklamak gerekiyordu. Artık `planning.js` `addPackingRow`/`updatePackingRow` (routes.js bunlardan geçer, `packing.addRow`/`updateRow`'u ARTIK DOĞRUDAN çağırmaz), satır bir iş emrine bağlıysa `productDepot.sendPackingTransfer`'ı arka planda (await edilmeden, `.catch` ile yutularak) dener — satır eklemeyi ASLA bekletmez/engellemez, başarısızlık yalnız geçmişe yazılır ve "Merkeze sevk et…" düğmesiyle elle yeniden denenebilir (düğme kaldırılmadı). **"Geçici depoya aktar…" (bitiş) ve "Farkı temizle…" (kalan fark) BİLİNÇLİ OLARAK otomatikleşmedi** — kullanıcıya somut bir örnekle (100 adet üretilip yalnız 30'u ilk gün paketlenirse, "her paketlemeden sonra kalanı da otomatik sil" denseydi henüz paketlenmeyi bekleyen 70 adedin yanlışlıkla silineceği) gösterildi, kullanıcı "elle kalsın" dedi. Testler: `product-depot.test.js` (satırın senkron dönmesi/Mikro'yu beklememesi, DELTA'nın otomatik gitmesi, `woNo` yoksa hiç istek atılmaması, başarısızlığın satır eklemeyi bozmaması + geçmişe yazılıp elle yeniden denenebilmesi, `updatePackingRow`'da artış deltası).

**AYRI AÇMA/KAPAMA KAPISI: `PRODUCT_DEPOT_ENABLED` (2026-11-04, kullanıcı kararı, v1.0.2 kurulumunda KAPALI):** fabrika PC'si henüz üretim sahasına inmedi — paketleme orada kullanılmıyor. `MIKRO_WRITE_ENABLED=1` açıkken bu akış da açık kalsaydı, iş emirleri bitirildikçe Geçici depoda paketlenmeyi hiç bekleyen bir "hayalet stok" birikirdi (kimse sahada paketleme girmediği için hiçbiri Merkez'e dönmez). Bu yüzden `product-depot.js`'e `MIKRO_WRITE_ENABLED`'dan **AYRI, DAHA DAR** bir kapı eklendi:
- `ProductDepot` kurucusu artık `enabled` alır (varsayılan `() => process.env.PRODUCT_DEPOT_ENABLED === '1'`, varsayılan **KAPALI**); `#send` içinde `preview.writeEnabled` kontrolünden **ÖNCE** denetlenir (409 `depot-flow-disabled`). `statusFor()` artık `flowEnabled` de döner.
- **Yalnız bu modülün üç fonksiyonunu kapatır** (`sendFinishTransfer`/`sendPackingTransfer`/`clearRemaining`, dolayısıyla yukarıdaki otomatik paketleme senkronunu da) — **hammaddenin kendi Mikro akışını (Hammadde ekranı, `material.js`/`mikro-stock.js`'in `previewTransfer`/`previewVirman`'ı) ETKİLEMEZ**, o `MIKRO_WRITE_ENABLED` tek başına yeterli kalmaya devam eder.
- **Ekran/panel GİZLENMEZ** (kullanıcı kararı: "kapalı ekran olmasın") — `dashboard/planning-depot.js`'teki `blocked` metni artık önce `!d.flowEnabled`'a bakıyor ("Bitmiş ürün depo akışı şu an kapalı (fabrika PC'si/paketleme sahada kurulana kadar).", `!d.writeEnabled`'dan ÖNCE); panel başlığı, "N adet bekliyor" sayıları hep görünür kalır, yalnız düğmeler devre dışı + nedeni `title`'da.
- **Installer:** `installer/build-installer.ps1 -ProductDepotEnabled` (yeni switch, `-MikroWriteEnabled` ile AYNI desen) verilirse gömülü `mikro.env`'e `PRODUCT_DEPOT_ENABLED=1` eklenir; verilmezse (v1.0.2'de verilmedi) satır hiç yok → varsayılan kapalı. Fabrika PC'si kurulup paketleme sahada başladıktan SONRA bir sonraki pakette bu bayrakla açılacak.
- Testler: `product-depot.test.js` (gerçek varsayılanın — test override'ı OLMADAN — `PRODUCT_DEPOT_ENABLED=1` verilmedikçe kapalı olduğu; kapıyken üç fonksiyonun da 409 `depot-flow-disabled` verip Mikro'ya hiç gitmediği; SONRADAN kapatılırsa daha önce oluşmuş kalan farkın bile gönderilemediği; otomatik paketleme senkronunun da sessizce başarısız olup satırı bozmadığı ve hammaddenin kendi `writeEnabled`'ının bundan etkilenmediği). `npm test` 634/634 yeşil.
- **Tarayıcıda (sahte Mikro, `MIKRO_WRITE_ENABLED=1` ama `PRODUCT_DEPOT_ENABLED` verilmemiş) denendi:** panel aynen görünüyor ("Geçici depoya aktarım: 50.000 adet bekliyor" vb.), iki düğme de devre dışı + üstüne gelince "Bitmiş ürün depo akışı şu an kapalı…" yazıyor — "kapalı ekran" YOK, yalnız fonksiyon kapalı.

**GÜNLÜK OTOMATİK SWEEP — iş emri bitmeden, HER ÜRETİM GÜNÜ kapanınca Geçici'ye gönderim (2026-12-15, kullanıcı isteği):**
kullanıcının kendi tarifi: *"iş emri bitince geçici depoda ürün oluşturma akışı var ya, bazı iş emirleri haftalarca sürüyor (150.000 adetlik iş emri var mesela), bunu öyle yapabilir miyiz — Üretim raporu'ndaki gibi, CNC-8 o gün 2 farklı iş emri yapmış (5000 adet bir ürün, 3000 adet bir ürün), bunu gün sonu olunca direkt geçici depoda yaratsın, iş emirleri bitmemiş olsa bile."* Önce iki karar netleştirildi (`AskUserQuestion`, ikisinde de önerilen seçenek onaylandı): (1) **tam otomatik, sessiz** (admin'in hiçbir şeye basması gerekmez — hammadde rezervasyonu/paketleme→Merkez senkronuyla AYNI "dene ve logla" deseni); (2) **duraklatılmış (`duraklatildi`) iş emirleri de** günlük taramaya dahil (zaten gerçek üretim, Geçici'de beklemesi doğru).

- **Mekanizma, "Üretim raporu"nun KULLANDIĞI AYNI ham üretim olaylarıyla (`productionEvents`, makine+zaman penceresi) çözülür — YENİ bir veri kaynağı İCAT EDİLMEDİ.** Yeni, saf `Planning#producedQtyBetween(w, from, to, now)` (`planning.js`) — `#compute`'un ÇEKİRDEĞİ (`excludePauses(productionEvents(...), w.pauses, now)` + `!e.suspect` filtresi + toplam), ama `computeProgress()`'in vardiya/çevrim/program kırılımlarını HESAPLAMADAN yalnız TOPLAM ADEDİ döner (gereksiz iş yapılmaz) — ve **`getWorkOrder()`'ı ÇAĞIRMADAN** kullanılabilir (`product-depot.js`'in "sonsuz döngüye girme" ilkesiyle AYNI gerekçe: bu yeni fonksiyon `statusFor()`'un İÇİNDEN de çağrılıyor).
- **`ProductDepot#sendDailyTransfer(woNo, {by, now})`** (yeni): yalnız `uretimde`/`duraklatildi` durumunda çalışır (`bitti`/`planlandi`/`iptal` → sessizce `null`, hata FIRLATMAZ — bu her aktif iş emri için periyodik olarak "göndermeye değer bir şey var mı" diye SIK sorulur). "Bugün zaten denendi mi" denetimi **KENDİ İÇİNDE**: en son BAŞARILI giriş gönderiminin üretim günüyle (`shared/shifts.js` `productionDate`, 07:00 sınırı) şimdikini karşılaştırır — **ayrı bir "son taranan gün" tablosu İCAT EDİLMEDİ**, ledger'ın kendi zaman damgası yeterli. Aynı gün içinde tekrar çağrılırsa (ör. scheduler sık çalışsa, ya da sunucu yeniden başlasa) hiçbir şey göndermez; yalnız BAŞARISIZ bir denemeden sonra (henüz başarılı sayılmadığı için) AYNI gün içinde de yeniden denenebilir — resilience, retry'ı engellemez.
- **`sendFinishTransfer` ÇİFTE SAYMAZ:** yeni `#girisSentTotal(woNo)` = `#sentTotal(woNo,'bitis') + #sentTotal(woNo,'gunluk')` — iki ayrı `kind` ('bitis' = iş emri bitince, 'gunluk' = henüz bitmeden günlük sweep) AYNI "Geçici'ye GİRİŞ" kovasına BİRLİKTE sayılır. `sendFinishTransfer` artık yalnız `produced - pendingQuarantine - #girisSentTotal(w.no)` kadarını (genelde ~0, yalnız son/henüz-süpürülmemiş günün artışı) gönderir — günlük sweep'in zaten gönderdiği miktarı İKİNCİ KEZ göndermez. `statusFor()`'un `bitis.history`/`bitis.sent`/`temizle.remaining` hesapları da AYNI birleşik toplamı kullanır (`#girisHistory`, iki kind'i `id`'ye göre birleştirir) — kullanıcı/admin için ikisi TEK bir "aktarım" akışıdır, ayrı gösterilmez (yalnız ledger'daki `kind` alanı ayırt eder, denetim/hata ayıklama için).
- **`statusFor()` artık İŞ EMRİ BİTMEDEN DE canlı `produced` gösterir** (`#liveProduced`, yeni): `uretimde`/`duraklatildi` iken `producedQtyBetween(w, w.startedAt, now)`, `bitti` iken eskisi gibi dondurulmuş `result.produced`. `statusFor(woNo, {now})` artık `now` parametresi alıyor (eskiden hiç almıyordu — `getWorkOrder()`'daki çağrı noktası da `{now}` geçirecek şekilde güncellendi); `#send`'in sonundaki `return this.statusFor(woNo)` çağrısı da `{now}` geçirmeyince TEST belirleyiciliğini (ve gerçek kullanımda mikro bir "an" tutarsızlığını) bozuyordu — `{now}` eklenip düzeltildi (kod incelemesinde bulunup giderildi).
- **`listActiveWorkOrders()`** (`planning-db.js`, yeni): `uretimde`+`duraklatildi` TÜM iş emirleri, SAYFALANMADAN (`listWorkOrders()`'in varsayılan 100 limiti bu periyodik iş için yetersiz kalırdı — taranmayan bir iş emri hiç günlük gönderim yapamazdı).
- **`ProductDepot#sweepDailyTransfers({by, now})`** (yeni): `!this.enabled()` ise (PRODUCT_DEPOT_ENABLED kapalı, varsayılan) hiçbir iş emrini TARAMADAN `{attempted:0}` döner — "kapatınca GERÇEKTEN durmalı" ilkesi (maintenance auto-tick ile AYNI). Açıkken `listActiveWorkOrders()`'daki HER iş emri için `sendDailyTransfer`'ı `Promise.allSettled` ile dener; biri BAŞARISIZ olursa (Mikro red, ağ hatası) diğerlerini ETKİLEMEZ — hata zaten kendi ledger'ına yazılıp `.catch(() => {})` ile yutulur (materialDepot/quarantineDepot'un ZATEN kullandığı AYNI "dene ve logla" deseni).
- **Zamanlama** (`server.js`): açılışta BİR KEZ + **saatlik** `setInterval` (`60 * 60_000`). Hassas "tam 07:00'da çalış" zamanlaması İCAT EDİLMEDİ — `sendDailyTransfer`'ın KENDİ "bugün zaten gönderildi mi" kontrolü (üretim günü karşılaştırması) sayesinde ne sıklıkla çağrılırsa çağrılsın gün başına en fazla bir gönderim olur, bu yüzden saatlik kontrol "gün sonu" hissini bozmadan yeterli — DST/timezone kenar durumlarına girmeden sağlam. **DÜZELTİLDİ (2026-12-21, bkz. hemen aşağıdaki "SWEEP BAŞLANGIÇ CUTOFF'U" bölümü): ilk açılışta artık TÜM birikmiş geçmişi TEK seferde göndermiyor** — bu satırın eski hâli ("ilk deploy'da BİLİNÇLİ bir catch-up davranışı vardır, TÜM birikmiş adedi gönderir") YANLIŞ/GÜNCEL DEĞİL, kullanıcı açıkça "ilk açılışta binlerce ürün girmesin" dediği için değiştirildi; gerçek kesintilerde (sistem çökmesi gibi) catch-up hâlâ çalışıyor, yalnız "özelliği YENİ AÇMA" anı artık backfill tetiklemiyor.
- **Ekran:** "Geçici depoya aktar…" düğmesi (yalnız `bitti` durumunda görünür) **KALDIRILMADI, hâlâ MANUELDİR** — günlük süreç yalnız iş emri ÜRETİMDEYKEN çalışır, iş emri GERÇEKTEN bitince kalan (genelde küçük/sıfıra yakın) farkı tamamlamak hâlâ admin'in elindedir ("iş emri gerçekten bitti" kesinleştirmesi sessizce otomatikleşmedi — Farkı temizle…'yle AYNI felsefe). `dashboard/planning-depot.js`'in hint metni güncellendi ("iş emri bitince ya da her üretim günü kapanınca … otomatik oluşur").
- **Testler:** `product-depot.test.js`'e 11 yeni test (gün kapanmadan hiçbir şey göndermez; gün kapanınca GİRİŞ virmanı — evraktip=6/tip=0/cins=3, aynı sendFinishTransfer deseni; aynı gün ikinci kez çağrılırsa göndermez; ertesi gün yalnız YENİ delta — kümülatif toplam DEĞİL; duraklatılmışken de çalışır + açık duraklama süresindeki olaylar sayılmaz; planlandı/bitti/iptal'de hiçbir şey yapmaz; Mikro hatası sonrası AYNI gün içinde yeniden denenebilir; iş emri bitince günlük gönderilen DÜŞÜLÜR, çifte gönderim yok; `statusFor`'un canlı `produced`'ı; `sweepDailyTransfers`'ın kapı kapalıyken hiç taramaması + açıkken birden fazla iş emrini bağımsız denemesi). `npm test` **1083/1083 yeşil**.
- **DENENMEDİ:** gerçek Mikro'ya karşı GERÇEK yazma (bu özellik de — diğer her yeni Mikro yazma mekanizması gibi — `PRODUCT_DEPOT_ENABLED` kapalı kaldığı sürece risksiz; ilk gerçek deneme yönetici ile birlikte, küçük/geri alınabilir bir iş emriyle yapılmalı); tarayıcıda gerçek sunucuya karşı uçtan uca (yalnız backend testleriyle ve kod incelemesiyle doğrulandı — paneldeki "N adet gönderildi" rakamının günlük sweep ilerledikçe artışı görsel olarak izlenmedi); saatlik zamanlamanın gerçek fabrika PC'sinde, günler boyu, gerçek üretim verisiyle davranışı; `correctFinishedQty`'nin (GEÇİCİ özellik, §6 "İş emrinde bitmiş adedi düzeltme") bu yeni günlük-sweep'le etkileşimi (bir iş emrinin adedi düzeltildiğinde, günlük sweep'in ÖNCEDEN gönderdiği miktarla düzeltilmiş adet arasındaki fark Mikro'da kendiliğinden DÜZELMEZ — bu zaten `correctFinishedQty`'nin kendi doc-yorumunda "Mikro'daki eski miktar kendiliğinden düzelmez" diye belirtilmişti, günlük sweep bu riski BÜYÜTÜR çünkü artık düzeltmeden ÖNCE bile kısmen gönderilmiş olabilir — ayrıca ele alınmadı).

**SWEEP BAŞLANGIÇ CUTOFF'U — İLK AÇILIŞTA BACKFILL YOK, SONRAKİ KESİNTİLERDE YİNE CATCH-UP VAR (2026-12-21, kullanıcı
isteği):** kullanıcının kendi tarifi: *"catch up ilk açılışta yapmasın ama ilerde yapsın istiyorum... şimdi aşağıda
açınca gidip binlerce ürünü girmesin ama ilerde mesela sistem çökerse catchup lazım olur."* Yukarıdaki "ilk deploy'da
TÜM birikmiş adedi tek seferde gönderir" davranışı TAM OLARAK bunun tersiydi — `PRODUCT_DEPOT_ENABLED` AÇILDIĞI anda,
o güne kadar haftalarca üretimde olan iş emirlerinin TÜM geçmiş üretimini bir anda Geçici'ye göndermeye çalışırdı.

- **Çözüm: `settings` tablosunda TEK SEFERLİK, kalıcı bir cutoff** (`ProductDepot#sweepCutoffMs`, anahtar
  `'productDepot.sweepCutoffMs'`, `product-depot.js`) — `sweepDailyTransfers` İLK ÇALIŞTIĞI anda (yalnız `enabled()`
  true iken) bu değeri o anki `now`'a sabitler ve BİR DAHA HİÇ DEĞİŞTİRMEZ; her sonraki çağrı (saatlik) aynı
  değeri okur. `sendDailyTransfer` artık üretim penceresinin başlangıcını her zaman `w.startedAt` DEĞİL,
  `Math.max(w.startedAt, cutoffMs)` alır — `cutoffMs` yalnız `sweepDailyTransfers`'tan geçirilirse uygulanır
  (`sendDailyTransfer`'a DOĞRUDAN, sweep dışında çağrılırsa `cutoffMs` verilmez, eski davranış — `w.startedAt`'ten
  sayma — AYNEN çalışır, testler değişmedi).
- **Bunun İKİ doğal sonucu var, EKSTRA özel durum kodu YAZILMADAN:** (1) cutoff tam o anki `now`'a eşit olduğu için
  İLK çağrıda `productionDate(now) === productionDate(cutoffMs)` olur ve mevcut "bugün zaten gönderildi" kontrolü
  kendiliğinden `null` döner — backfill hiç denenmez, hiçbir Mikro isteği gitmez; (2) cutoff'tan SONRA geçen gerçek
  bir kesinti (sistem çökmesi, gün atlasa bile) üretim penceresi hâlâ `cutoffMs`'ten (aşağıdaki "ÜST SINIR DA..."
  bölümündeki gün sınırına kadar) hesaplandığı için normal şekilde yakalanır — kullanıcının istediği "ilerde
  çökerse catchup lazım olur" tam olarak bu. Bir iş emri cutoff'tan SONRA açılırsa (`w.startedAt > cutoffMs`)
  cutoff'un hiç etkisi olmaz, pencere yine kendi başlangıcından sayılır.
- **`sendFinishTransfer` (manuel "bitiş" düğmesi) BİLEREK bu cutoff'a tabi DEĞİL** — admin'in kendi bildiği/
  tetiklediği bir eylem; bir iş emri cutoff'u aşıp bitince, günlük sweep'in cutoff'tan ÖNCE göndermediği kısım da
  (`#girisSentTotal` ikisini — `bitis`+`gunluk` — birlikte saydığı için) otomatik olarak "bitiş" ile gider, veri
  kaybolmaz (yalnız o an tek bir "bitis" kaydıyla, eskisi gibi).
- **Testler:** `product-depot.test.js`'e 5 yeni test (cutoff hiç yoksa ilk çağrı o anki `now`'a sabitler ve hiçbir
  şey göndermez — eski/çok üretimli bir iş emri BİLE backfill edilmez; cutoff ayarlandıktan SONRAKİ gerçek üretim
  normal şekilde gönderilir, yalnız cutoff ÖNCESİ engellenir; cutoff'tan SONRA açılan bir iş emrinde cutoff'un hiç
  etkisi olmaması; cutoff bir kere sabitlenip ikinci çağrının onu DEĞİŞTİRMEMESİ; `sendDailyTransfer`'a `cutoffMs`
  verilmezse eski davranışın — `w.startedAt`'ten sayma — AYNEN çalışması) + var olan bir test (`sweepDailyTransfers:
  kapı AÇIKKEN...`) cutoff'u ÖNCEDEN seedleyecek şekilde düzeltildi (yoksa artık YANLIŞLIKLA cutoff davranışını test
  etmiş olurdu). `npm test` **1117/1117 yeşil**.
- **DENENMEDİ:** gerçek, uzun süreli bir `PRODUCT_DEPOT_ENABLED` kapalılığından sonra ilk açılışın fabrika PC'sinde
  gözlemlenmesi (yalnız backend testleriyle doğrulandı); gerçek bir kesinti sonrası (sistemin GERÇEKTEN birkaç gün
  kapalı kalması) catch-up'ın gerçek üretim verisiyle davranışı.

**ÜST SINIR DA `now` DEĞİL, GÜNÜN 07:00 SINIRIDIR — HER ZAMAN TAM 24 SAATLİK KAPANMIŞ GÜN (2026-12-21, kullanıcı
isteği, AYNI oturum):** kullanıcının kendi tarifi: *"ürün akışı şu anda her saatte bir yazıyor ya öyle olmasın her
gün sabah 07:00'da yazsın; eğer o saatte sistem çökük, yazamadıysa 15 dakikada bir tekrar denesin; ama mesela gitti
08:00'de yazdı, 1 saat sistem çökmüştü, o aradaki 1 saatlik üretilen ürünleri eklemesin — hep 24 saatlik ürün
yazılmasını istiyoruz."* Yukarıdaki cutoff düzeltmesiyle AYNI gün yapıldı, iki farklı sorunu çözüyor: cutoff "ilk
açılışta geçmişi backfill etme", bu ise "sweep gecikirse açık/kapanmamış günün bir kısmını erken sayma."

- **İki parça:**
  1. **`server.js`'teki periyodik `setInterval` saatlik yerine 15 DAKİKADA BİR çalışır** (`15 * 60_000`) — 07:00'a
     daha yakın yakalar ve sistem geç ayağa kalkarsa (ör. 07:00'de çökük, 07:20'de tekrar ayakta) daha hızlı
     dener. `sendDailyTransfer`'ın kendi "bugün zaten gönderildi mi" kontrolü zaten bu sık çağrıyı zararsız kılıyordu
     (gün başına en fazla bir BAŞARILI gönderim), yalnız aralık kısaltıldı — ekstra bir "retry" mekanizması
     İCAT EDİLMEDİ.
  2. **`sendDailyTransfer`'ın `producedQtyBetween` çağrısındaki ÜST SINIR artık `now` DEĞİL, yeni bir saf fonksiyon
     olan `dayBoundaryMs(now)`** (`product-depot.js`, modül düzeyinde, `shared/shifts.js`'in `productionDate`/
     `shiftWindow`/`SHIFTS`'ini kullanır — YENİ bir vardiya/tarih hesabı İCAT EDİLMEDİ): `now`'IN İÇİNDE bulunduğu
     üretim gününün BAŞLANGIÇ anını (bugünün 07:00'i) döner. Sweep GEÇ çalışsa bile (07:00'de çökmüş, 08:00'de
     tekrar kalkmış) bu HER ZAMAN "bugünün 07:00'i"ni verir — 07:00-08:00 arası (henüz AÇIK, kapanmamış bugünün)
     üretim bu sweep'e HİÇ DAHİL EDİLMEZ; o kısım ertesi günün sweep'inde (yarının 07:00'i kapanınca) kendiliğinden
     gelir, kaybolmaz.
- **`dayBoundaryMs` gece vardiyasındaki bir an için de doğru çalışır:** `productionDate` zaten vardiyanın BAŞLADIĞI
  günü döndüğü için (ör. gece 23:00 → o gecenin başladığı gün), gündüz vardiyasının (`SHIFTS[0]`, 07-19) `fromMs`'i
  her zaman AYNI günün 07:00'ine düşer — ayrı bir "hangi vardiyadayım" dallanması GEREKMEDİ.
- **Testler:** `product-depot.test.js`'e 2 yeni test (sweep saat 08:00'de — 07:00'de çökmüş varsayımıyla — çalışırsa
  bugünün 07:00-08:00 arasındaki üretimin DAHİL EDİLMEDİĞİ + ertesi gün o kısmın doğru şekilde (kümülatif değil,
  yalnız YENİ delta olarak) geldiği; sweep TAM 07:00'de gecikmesiz çalışırsa da aynı 24 saatlik kapanmış günü
  gönderdiği — üst sınır davranışı gecikmeden bağımsız). Mevcut testlerin HİÇBİRİ bu değişiklikle bozulmadı (hepsi
  önceki günün olaylarını saat 08:00'den ÖNCE seçtiği için tesadüfen bu yeni sınırın dışında kalıyordu). `npm test`
  **1126/1126 yeşil**.
- **DENENMEDİ:** gerçek fabrika PC'sinde, gerçek bir kesinti sırasında (sistem gerçekten 07:00'de çökmüş, bir süre
  sonra tekrar ayağa kalkmış) bu davranışın gözlenmesi; 15 dakikalık aralığın gerçek üretimde (ne kadar sıklıkla
  başarısız Mikro denemesi olduğu) pratik etkisi.

**GÜNLÜK SWEEP İLK GERÇEK GÖZLEM + PAKETLEME SEVKİ KAPATILDI (2026-12-23, kullanıcı isteği):**
- **Sweep gerçekten çalıştı (Mikro'dan salt okuma ile doğrulandı):** 23 Aralık 09:31:05'te Geçici depoya (2) 7 adet GİRİŞ virmanı
  (evrak 418–424: SR001.002 1.431, SR018.002 2.021, SR073.011 2.785, SR027.011 1.963, SR001.013 2.807, Nİ001.001 2.127, SR002.013
  2.331), her ürün için TEK satır (çifte yazma yok). **07:00'de DEĞİL 09:31'de** yazdı: sunucu büyük olasılıkla 07:00'de kapalıydı,
  açılınca 15 dk'lık turun ilk çalışmasında gönderdi (sebep fabrika PC'sinin açılış saatinden doğrulanmadı). 22 Aralık 13:42–13:57
  evrakları (365–417) sweep değil, o günkü elle düzeltmelerdir.
- **Paketleme sevki artık AYRI, VARSAYILAN KAPALI bir kapıyla durur:** `ProductDepot.packingTransferEnabled` (ortam değişkeni
  `PRODUCT_DEPOT_PACKING_TRANSFER_ENABLED=1` ile açılır; verilmezse KAPALI). Kapalıyken `sendPackingTransfer` (paketleme satırı
  eklenince OTOMATİK tetiklenen sevk + "Merkeze sevk et…") ve `clearRemaining` ("Farkı temizle…": kapalıyken paketlenen adetler de
  Geçici'de durduğu için "kalan" hepsini kapsar, temizlemek paketlenmiş ürünü de düşerdi) 409 `packing-transfer-disabled` verir,
  Mikro'ya ve ledger'a HİÇBİR şey yazılmaz. **Geçici'ye GİRİŞ (iş emri bitişi + günlük sweep) bundan ETKİLENMEZ** (`PRODUCT_DEPOT_ENABLED`
  kapısı aynen). Panel (`planning-depot.js`) sevk/temizle düğmelerini devre dışı bırakıp nedenini yazar. Testler:
  `product-depot.test.js` (+2: varsayılan kapalı; kapalıyken sevk+temizle reddi, bitiş etkilenmez). **DİKKAT:** bu değişiklik bir
  installer'a girip fabrika PC'sine kurulana kadar oradaki v1.0.44 paketleme satırı girildikçe sevki OTOMATİK göndermeye devam eder.
- **İş emri formunda hammadde alanları "yazınca seç":** "Alternatif hammadde" (yeni iş emri), "Hammadde", "Alternatif hammadde" ve
  "Kullanılan hammadde (gerçek)" (iş emri düzenleme) `<datalist>`'e bağlandı; öneriler `GET /api/planning/work-orders/material-options`
  (depo stoğu kodları + ürün kartı hammadde/alternatifleri, tekil, alfabetik; kayıtsız → admin). Yalnız ÖNERİ: alan serbest yazılabilir.
  Testler: `work-orders.test.js` (+1), `policy.test.js`. Tarayıcıda yerel izole sunucuda doğrulandı (alan listeye bağlı, öneriler geliyor).

**Biten iş emirleri de sweep'e girdi (2026-12-28, fabrikada bulundu):** sweep yalnız süren iş emirlerine bakıyordu; gün içinde bitenin
son üretimi ve Mikro kapalıyken (hafta sonu, sabahları) gönderilemeyenler sahipsiz kalıyordu (39 iş emrinde adet Geçici'ye hiç girmemişti;
paketlenip Merkez'e aktarılan bazı ürünlerde Geçici eksiye düşmüştü). Artık sweep, bu sürüm ilk çalıştıktan SONRA biten iş emirlerinin
kalanını da gönderir (`finishedSweepMs`; eski birikim kendiliğinden gitmez, düğmeyle gönderilir; elle bitirilenler hariç).
"Geçici depoya aktar…" düğmesi de artık cutoff'a uyar: takipten önce açılmış iş emrinde eski üretim uygulama dışında girildiği için düğme
onu ikinci kez gönderiyordu. Gönderim hatası hâlâ yalnız iş emri içinde görünür (uyarı yok).

**Paketleme, Geçici'nin GERÇEK bakiyesiyle sınırlandı (2026-12-15, kullanıcının "paketleme de buna bağlı mı" sorusuyla
bulundu):** `sendPackingTransfer` (iş emri durumundan BAĞIMSIZ, `addPackingRow`/`updatePackingRow`'dan her zaman
otomatik tetiklenir — bu zaten vardı, günlük sweep'ten ÖNCEYDİ) eskiden `qty`'yi yalnız paketleme formunun kendi
toplamına göre (`packedTotal - paketlemeSent`) hesaplıyordu — Geçici'de GERÇEKTEN o kadar stok OLUP OLMADIĞINA hiç
bakmadan. Bir iş emrinin İLK üretim gününde (henüz hiç `sendDailyTransfer`/`sendFinishTransfer` geçmediyse) paketleme
girilirse bu, Geçici'de henüz hiç olmayan bir miktarı Merkez'e TRANSFER etmeye çalışırdı — Mikro bunu GÜVENLE reddeder
(TRANSFER için negatif stok koruması kanıtlı, yukarıdaki virman'dan FARKLI) ama önceden bilinebilir, gereksiz bir
başarısız Mikro çağrısı + ledger kaydı oluyordu. **Düzeltme:** `qty` artık `Math.min(naiveQty, statusFor().temizle.remaining)`
— Geçici'de bu iş emrinden GERÇEKTEN kalan (`girisSent - paketlemeSent - temizleSent`) ile sınırlanır; akış kapısı
(`PRODUCT_DEPOT_ENABLED`) zaten KAPALIYKEN bu kontrol atlanır (gate'in kendi, daha anlamlı `depot-flow-disabled`
hatası önde kalsın diye). Yeterli stok yoksa yeni, anlaşılır bir hata: `409 awaiting-giris` ("Paketlenen miktar henüz
Geçici depoya aktarılmadı… şimdilik gönderilecek bir şey yok, Geçici'ye girince otomatik ya da elle yeniden
denenebilir.") — panelin var olan hata gösterimi (`lastError`) bunu otomatik yakalar, YENİ bir UI kodu GEREKMEDİ.
Kısmen gönderilen (ör. Geçici'de 500 var, paketleme formu 800 gösteriyor) durumda yalnız GERÇEKTEN olan (500)
gönderilir, kalan (300) bir SONRAKİ çağrıda (yeni paketleme satırı, ya da sweep/bitiş Geçici'yi topladıktan sonra)
KENDİLİĞİNDEN tamamlanır — ayrı bir "bekleyen kısmi delta" takibi gerekmedi, `#sentTotal('paketleme')` zaten yalnız
GERÇEKTEN gönderileni sayıyor. **Testler:** `product-depot.test.js`'teki var olan bir test (Geçici'ye hiç giriş
yapılmadan doğrudan paketleme testi) artık önce `sendFinishTransfer` çağırıyor (gerçek akışla tutarlı hâle getirildi)
+ 2 yeni test (ilk üretim gününde `awaiting-giris` + sweep sonrası kendiliğinden tamamlanma; kısmi stokta yalnız
mevcut kadarının gönderilmesi). `npm test` **1090/1090 yeşil**. **Tarayıcıda uçtan uca denenmedi** (yalnız backend
testleriyle doğrulandı; panelin hata mesajının gerçek görünümü kod okumasıyla — `lastError.error` zaten her türlü
hatayı gösteriyor — ama ekranda görsel olarak teyit edilmedi).

**E aşaması — verimlilik ve duruş raporları (0.14.0, 2026-10-13):** Planlama › **Verimlilik** (yalnız yönetici): bugünkü "Üretim Kartı Verileri" Excel'inin (verimlilik, duruş, aylık özet sayfaları) otomatik karşılığı.
- **Tanım (Excel'le aynı):** **verimlilik % = kazanılan süre ÷ ayrılan süre**; kazanılan = adet × planlanan çevrim (= gerçek adet ÷ (ayrılan süre ÷ planlanan sn)). **Ayrılan süre = iş emrinin penceresi ∩ vardiya** (Excel'de elle bölünen "ürün değişince 6 sa + 6 sa" otomatiktir;
  ayrı bir telemetri tablosu gerekmedi: başlat/bitir pencereleri). **Toplamlar süre ağırlıklıdır** (10 sa %96 + 2 sa %50 → %88,3). **Kullanılabilirlik (A)** = RUNNING süresi ÷ ölçülen süre (veri yok payda dışı); **Performans (P)** = planlanan ÷ ölçülen çevrim (kontrolcü çevrim sayacı); verimlilik ≈ A × P (yaklaşık, fark gizlenmez).
  Vardiyada iş emri atanmamış süre (vardiya − ayrılan) matriste ayrı verilir. **Kalite (fire) yok.**
- **Hesap** (`backend/planning/efficiency.js`, saf, testli): iş emri × vardiya parçaları (`orderSegments`), toplamlar (`summarize`), tezgah × gün × vardiya matrisi, ürün ve gün satırları. Adet olayları vardiya sınırında yarı açıktır [başlangıç, bitiş) (üretim raporuyla aynı),
  pencerenin bitişi dahil; iş emri başlangıcında aynı anda biten parça önceki işe aittir; şüpheli sayaç sıçramaları sayılmaz. Planlanan çevrimi olmayan iş emri verimliliğe katılmaz (uyarı + sayılır). Üretimdeki iş emri "şimdiye kadar", üretimdeyken iptal edilen iş emri iptale kadar dahil.
- **Görünümler:** **Özet** (KPI: verimlilik/A/P/adet/brüt-net/talaş; termin riski listesi; tezgah, ürün ve gün bazında) · **Matris** (tezgah × gün × vardiya; tek ton vurgu rengi, koyu = yüksek, **▼ %80 altı / ▲ %105 üstü** işaretli: renk tek başına anlam taşımaz; hücre üstünde adet ve süre) ·
  **Günlük kartlar** (tezgah × vardiya × ürün satırları: ayrılan süre, hedef, adet, verimlilik, A, P, brüt/net/talaş kg) · **Duruşlar** (neden kodu dakikaları, tezgah bazında ölçülen/nedeni girilen/belirsiz ve kapsama, kod × gün tablosu).
  **Excel CSV'leri** (BOM, `sep=;`, ondalık virgül; PivotTable için uzun biçim): `gunluk`, `matris`, `urun`, `tezgah`, `durus`, `durus-kod-gun` (Excel DURUŞ sayfasının kod × gün düzeni).
- **Öneri:** ürün bazında verimlilik %105'in üstündeyse (en az 1 sa ve 20 adet) "planlanan süre fazla temkinli olabilir": düğme ürün kartına ölçülen çevrimi yazar (onaylı; kendiliğinden değişmez, açık iş emirleri ve geçmiş raporlar etkilenmez).
- **Duruş raporu:** nedenler kod × tezgah × **üretim günü** (gece vardiyası başladığı güne yazılır; vardiya sınırında bölünür); ölçülmüş ama kodlanmamış duruş "nedeni belirsiz" (Tezgah başı › Duruşlar'dan girilir); kapsama = neden girilen ÷ ölçülen.
- **Uçlar (yalnız yönetici):** `GET /api/planning/efficiency[.csv]?from=&to=&machine=` · `GET /downtime-report[.csv]?from=&to=&machine=` (CSV'de `&view=`). Dosyalar: `efficiency.js`, `planning.js` (`efficiencyReport/downtimeReport/efficiencyCsv`), `routes.js`, `dashboard/planning-efficiency.js`. **Çevrim karşılaştırma** (Analiz, ayrı ekran, 2026-12-11): `GET /api/planning/cycle-compare[.csv]?from=&to=&machine=&stockCodes=` — AYNI segment toplama mekanizmasını (`Planning#gatherSegments`) paylaşır, bkz. §6 "Çevrim karşılaştırma — Analiz'e yeni ekran". **Hurda analizi** (Analiz, ayrı ekran, 2026-12-09): `GET /api/planning/scrap-report[.csv]?from=&to=&machine=&minProduced=&stockCodes=` — üretim (karantina) + paketleme hurdası birleşik, ürün bazında, bkz. §6 "Hurda analizi — Analiz'e yeni ekran".
- **Doğrulama (E):** `efficiency.test.js` 9 test (vardiya bölme, A/P/verimlilik, süre ağırlıklı toplam, atanmamış süre, ürün önerisi, tezgah × vardiya matrisi, süren/iptal iş emri, duruş dakikaları ve belirsiz, CSV, HTTP) + policy/e2e (operatör/viewer 403);
  tarayıcıda sentetik telemetri + gerçek kayıt oynatmasıyla (iş emri başlat/bitir, duruş nedeni) tüm görünümler denendi. **Gerçek bir ayın Excel sonuçlarıyla karşılaştırılmadı.**
- **Sınırlar:** planlı duruşlar (yemek, tatil) ayrılan süreden düşülmez; ayrılan süre iş emri penceresidir (operatör başlat/bitir'i geç basarsa süre sapar: başlangıç geriye alınabilir); haftalık/aylık ortalama sayfalarının biçimi Excel'le birebir değil (CSV uzun biçim); OEE'nin kalite ayağı yok.

**"Ürün değişikliği" (D1) duruşu verimlilik hesabından çıkarılır (2026-11-18, kullanıcı isteği):** *"duruş nedeni ürün değişkliği seçildiği zaman o duruş verimlilğe dahil edilmemeli"* — ürün değişimi sırasında geçen süre bir performans kaybı değil, planlı bir hazırlıktır.
- **Mekanizma** (`efficiency.js` `EFFICIENCY_EXCLUDED_CODES = new Set(['D1'])`, sabit liste — `production.js`'teki `UNREADABLE_PROGRAMS` ile AYNI "bilinen, az sayıda özel durum kodda sabit tutulur" deseni): `orderSegments` artık isteğe bağlı bir `reasons` parametresi alır (o tezgah/pencerenin duruş nedenleri, `downtimeReasonsFor` ile aynı biçim); D1 kodlu olanların her vardiya parçasıyla kesişen süresi **`allottedSec`'ten (verimliliğin zaman tabanı) düşülür** ve ayrıca segmentte `excludedSec` olarak taşınır (toplamlarda `summarize().excludedSec`).
  **`observedSec`/`runningSec` (Kullanılabilirlik/A) BİLİNÇLİ OLARAK ETKİLENMEZ** — kullanıcının isteği özellikle "verimlilik" içindi; A hâlâ "tezgah gerçekten ne kadar çalıştı" sorusunu cevaplar, D1 süresi orada hâlâ çalışmayan (gözlenen) süre olarak sayılır. `planning.js` `efficiencyReport`, her iş emri için `this.db.downtimeReasonsFor(wo.machineId, s, e)` ile o pencerenin TÜM nedenlerini çeker (filtreleme `efficiency.js`'in içinde, kodu tek yerde tutmak için); `total.excludedSec > 0` ise bir uyarı eklenir ("N dk \"Ürün değişikliği\" (D1) nedeniyle verimlilik hesabından çıkarıldı"), bu da dashboard'un zaten var olan genel uyarı listesinde (`dashboard/planning-efficiency.js` `warnings()`) **kendiliğinden görünür** — yeni bir arayüz elemanı eklenmedi.
  **Yan etki (bilinçli, dokunulmadı):** matristeki `unassignedSec` (vardiya süresi − ayrılan süre) D1 dışlandıkça büyür, çünkü "ayrılan süre" zaten tek kaynak; bu süre fiilen bir iş emrine atanmıştı, yalnız verimlilik hesabından çıkarıldı — kullanıcı yalnız verimliliği sordu, bu ikincil etki belgelenir, ayrıca düzeltilmedi.
- **Testi:** `efficiency.test.js`'e 2 yeni test (saf `orderSegments`: D1 allotted/excludedSec'i etkiler ama A'yı etkilemez, D4 gibi başka kod hiç etkilemez; `Planning.efficiencyReport` uçtan uca: gerçek `addDowntimeReason` + gerçek SQLite ile aynı sonuç + uyarı metni). `npm test` 836/836 yeşil. **Tarayıcıda gerçek bir duruşla henüz denenmedi** (yalnız backend testleriyle; dashboard tarafında yeni kod yazılmadığı için — uyarı zaten var olan genel liste render'ından geçiyor — ayrı bir tarayıcı doğrulamasına gerek görülmedi).

**"Ek işlem" (yıkama/kurutma/tavlama) işaretli üründe verimlilik absürt yüksekse planlanan süre/2 ile hesaplanır (2026-12-03, kullanıcı isteği):** kullanıcının kendi tarifi — bir ürün tanıtım kartı basılırken "Ek işlem var mı?" işaretlenen bir üründe, "planlanan süre" genelde **TÜM süreç** (tezgah + ek işlem) için girilir, ama tezgah yalnız **kendi payını** yapar (ek işlem tezgah dışında sürer, ölçülemez); bu yüzden normal hesapla verimlilik GERÇEK DIŞI yüksek çıkar (gerçek örnek, Nİ198.002: planlanan 150 sn girilmiş, tezgah ~65 sn'de üretiyor, verimlilik %231,5–243,1 çıkıyor). Kullanıcı önce 3 soruyla netleştirdi (`AskUserQuestion`), üçünde de önerilen seçeneği onayladı:
1. İşaret **ürün kartına kalıcı bir özellik** olarak yazılır (iş emrine/karta değil) — `box_qty` öğrenmesiyle AYNI "bir kez görülürse öğren" felsefesi.
2. Eşik **%150** (`ABSURD_EFFICIENCY`, `efficiency.js`).
3. Düzeltme her zaman **sabit /2** (`EXTRA_PROCESS_DIVISOR`), ürüne göre ayarlanabilir değil.
- **Kayıt:** `products.has_extra_process` (TEXT, `'evet'`/`'hayir'`, diğer boolean alanlarla AYNI desen; eski veritabanları açılışta `ALTER TABLE` ile genişler). `PlanningDb.markExtraProcess(codeKey, now)` — `setBoxQtyIfEmpty` ile AYNI "öğrenilen değer" deseni: `saveProduct`'ı BYPASS EDER (kartı `edited` işaretlemez, Mikro senkronuyla çakışmaz), **yalnız `'evet'` yazar** (`WHERE has_extra_process != 'evet'`) — "Hayır" ya da hiç gönderilmemesi ÖNCEDEN YAZILMIŞ işareti SİLMEZ (sticky-positive: bir ürün bir kez "ek işlemli" görüldüyse öyle kalır). `listExtraProcessStockCodes()` işaretli tüm stok kodlarını döner. **Admin ürün kartından elle de açıp kapatabilir** (`updateProduct({hasExtraProcess})` → normal `saveProduct` yolundan, `edited:true` ile) — bu, `markExtraProcess`'in "yalnız evet yazılır" sticky kuralından BİLİNÇLİ OLARAK FARKLI: elle düzenleme kapatmayı da destekler (ör. yanlışlıkla işaretlenmiş bir ürünü düzeltmek için).
- **Kart basma akışı** (`card-steps.js#parseHasExtraProcess` — diğer kart alanı doğrulayıcılarıyla AYNI desen, `undefined`/`null` → `false`, boolean olmayan → 400): `Planning#issueCard`'a `hasExtraProcess?: boolean` eklendi; `true` gönderilince kart basma işleminin AYNI transaction'ı içinde `this.db.markExtraProcess(w.codeKey, now)` çağrılır. `dashboard/planning-card.js`: "Ek işlem var mı?" (Var/Yok, zaten var olan zorunlu radyo — bkz. 2026-11-06/18 notları) **"Var" seçilince** `hasExtraProcess: true` POST gövdesine eklenir; "Yok" ya da seçilmemiş durumda **hiç gönderilmez** (var olan işareti yanlışlıkla silmesin diye — zaten `parseHasExtraProcess` "Yok" göndermiş olsa da `false` sticky kuralı bozmaz, ama ekran bilinçli olarak hiç göndermiyor).
- **Düzeltme mekanizması** (`efficiency.js#applyExtraProcessCorrection(segs, extraProcessStockCodes)`, saf fonksiyon): `Planning#efficiencyReport`'ta `orderSegments()`'in TÜM segmentleri (`allSegs`) oluşturulduktan HEMEN SONRA, `summarize`/`matrixRows`/`productRows`/`dayRows` çağrılmadan ÖNCE **tek bir yerde** çalışır — segmentleri **stok koduna göre gruplar**, her grup için NORMAL (düzeltilmemiş) `plannedSec` ile TOPLAM verimliliği hesaplar; yalnız (a) ürün `extraProcessStockCodes` kümesindeyse VE (b) o TOPLAM verimlilik %150'yi aşıyorsa, grubun TÜM segmentlerinde `plannedSec` YARIYA indirilir (`earnedSec = qty × yeni plannedSec` yeniden hesaplanır) — **segmentler YERİNDE (in-place) değiştirilir**, bu yüzden tek bir düzeltme noktası Özet/Matris/Günlük/Ürün bazlı/CSV'nin HEPSİNE aynı anda yansır (ayrı ayrı düzeltme kodu YAZILMADI). `plannedSec` hem `earnedSec`'i (Verimlilik) hem `summarize()`'daki `perfPlanned`'i (Performans/P) beslediği için **performans da aynı anda ve tutarlı şekilde düzelir** — iki ayrı düzeltme GEREKMEDİ. **Ek işlemli AMA normal hesapla zaten makul (%150 altı) çıkan bir ürüne DOKUNULMAZ** ("planlanan süre doğru girilmiş" sayılır); **planlanan süresi olmayan (`null`) segmentler** toplam hesaba hiç katılmaz ve asla değiştirilmez.
- **Görünürlük:** `efficiencyReport` dönüşünde her `products[]` satırına `extraProcessCorrected: boolean` eklendi; düzeltme gerçekten uygulanmışsa genel uyarı listesine ("1 ek işlemli üründe verimlilik absürt yüksek çıktığı için planlanan süre/2 ile hesaplandı...") bir satır eklenir. `dashboard/planning-efficiency.js`: "Ürün bazında" tablosunda (Özet görünümü) ve tekil "Ürün" görünümünde (ürün adının yanında) **"½" ikonlu bir chip** (`extraProcessChip()`, `chip('info', '½', ...)`) — sessizce "doğru" bir sayı göstermek yerine düzeltmenin yapıldığı açıkça belli olsun diye.
- **Ürün kartı ekranı:** `dashboard/planning-products.js`'e "Ek işlem var (yıkama/kurutma/tavlama gibi tezgah dışında süren bir sonraki adım)" checkbox'ı eklendi (hem yeni ürün hem düzenleme formunda), bir hint ile mekanizma açıklanıyor.
- **Testler:** `efficiency.test.js`'e 6 yeni saf-fonksiyon testi (eşik üstü düzelir/segment yerinde değişir, eşik altı — sınırda dahil — dokunulmaz, işaretli olmayan ürüne asla dokunulmaz, birden çok segment TOPLAM verimliliğe göre tek karar verir, planlanan süresi olmayan segment hesaba katılmaz, performans metriğinin de düzeldiği) + 1 uçtan uca entegrasyon testi (`issueCard({hasExtraProcess:true})` → `products.has_extra_process` kalıcı yazılır → sonraki `efficiencyReport` TÜM segmentleri düzeltir ve `extraProcessCorrected`/uyarı doğru çıkar → "Hayır" ya da hiç göndermemek önceki işareti SİLMEZ) · `card-steps.test.js`'e `parseHasExtraProcess` doğrulama testi · `planning.test.js`'teki ürün kartı testine `hasExtraProcess` oluşturma/güncelleme/elle aç-kapa assertion'ları eklendi. `npm test` 997/997 yeşil.
- **Tarayıcıda gerçek dev sunucusuna (AUTH_DISABLED) karşı UÇTAN UCA doğrulandı:** (1) Ürün kartları ekranında yeni ürün oluşturulup checkbox UI'dan işaretlenip kaydedildi, API'den `hasExtraProcess` doğru döndü (hem açma hem kapama); (2) GERÇEK bir iş emri (CNC-02, `plannedSec=3000`) simülatörle üretim yaparken Tezgah başı ekranından "Ürün tanıtım kartı bas" → "Ek işlem var mı? Var" → "Kartı oluştur ve yazdır" ile GERÇEKTEN basıldı, ürünün `hasExtraProcess`'i API'den `true` döndü (tam UI tıklama zincirinden); (3) Verimlilik ekranında bu ürünün hem "Ürün bazında" tablosunda hem tekil "Ürün" görünümünde **"½" chip'i** ve genel uyarı satırı gerçek veriyle doğru göründü (gerçek API: `plannedSec` 3000→1500, `extraProcessCorrected:true`).
- **DENENMEDİ:** gerçek fabrika kullanımında birden çok ürünün gerçek "ek işlem" geçmişiyle eşiğin (%150) isabet oranı; admin'in ürün kartından elle kapattığı bir işaretin, kart basarken "Var" seçilince TEKRAR "evet"e dönmesi (beklenen davranış — testle doğrulandı — ama fabrika PC'sinde gözlenmedi).

**Verimlilik ve Üretim raporunda ürün arama + "Tüm zamanlar" aralığı (2026-12-04, kullanıcı isteği):** iki ayrı küçük iyileştirme, iki ekranda da.
- **Ürün arama:** Verimlilik'in "Özet" görünümündeki "Ürün bazında" tablosu (gerçek dev veritabanında 845 satıra kadar çıkabiliyor) ve Üretim raporu'nun "Ürün (program) bazlı" tablosu (558 satır) artık bir arama kutusuyla SÜZÜLEBİLİYOR — veri ZATEN seçili tarih aralığı için tek seferde yüklendiğinden (sunucuya gitmeden) satırlar **istemci tarafında**, her tuşa basışta `hidden` özniteliğiyle gizlenir/gösterilir (yeniden çizim YOK, odak kaybolmaz). Yeni, iki app'in de paylaştığı küçük bir yardımcı: `dashboard/format.js#matchesSearch(text, query)` (Türkçe büyük/küçük harf duyarsız alt dize arama, `toLocaleLowerCase('tr-TR')`). Her satıra `data-fkey="<stok kodu> <ürün adı>"` (Verimlilik) ya da `data-fkey="<program adı>"` (Üretim raporu) yazılır; filtre kutusu yalnız birden fazla satır varsa gösterilir (tek satırlık tabloda arama anlamsız).
  - Verimlilik'in **"Ürün" sekmesindeki tek-ürün seçici** (tezgah/gün/matris derinlemesine incelemesi için) de aynı vesileyle düz bir `<select>`'ten (yüzlerce seçenekte kullanışsız) **arama kutusu + `<datalist>`**'e çevrildi (`productPicker()`): yazarken kod/ad eşleşenler native tarayıcı önerisiyle çıkar, seçilince `value` doğrudan stok kodu olur. `host.onchange`'de **henüz geçerli bir ürüne karşılık gelmeyen** (datalist'ten seçilmemiş, elle yazılmakta olan) metin `st.stockCode`'a YAZILMAZ/sunucuya GÖNDERİLMEZ — yalnız boş ya da bilinen bir stok koduyla eşleşen değer kabul edilir (yanlış kodla boş sorgu atılmasın).
- **"Tüm zamanlar":** 
  - **Verimlilik:** yeni bir yerel `EFF_PRESETS` dizisi (`RANGE_PRESETS`'e — Hammadde sarfiyatı ve Numune analiz ekranları da onu kullanıyor — EKLENMEDİ, yalnız bu ekrana özel) `planning.js#dayRange`'in zaten uyguladığı **400 günlük** sunucu sınırıyla AYNI aralığı seçer (399 gün geriye + bugün = 400 gün) — bu sınır zaten mevcuttu, yalnız bir "tam o kadar geriye git" düğmesi eksikti.
  - **Üretim raporu:** `backend/production-report.js`'teki `MAX_REPORT_DAYS` **93'ten 400'e yükseltildi** — `production` tablosundaki üretim olaylarının KENDİSİ zaten yalnız 400 gün saklanıyor (`backend/production.js`), yani "tüm zamanlar" artık sistemin TUTABİLDİĞİ tüm geçmişi kapsıyor, daha fazlası zaten hiç kayıtlı değil (93 günlük eski sınır yalnız sorgu sayısını kısan keyfi bir tedbirdi, teknik bir zorunluluk değildi). Sunucu tarafında yeni bir `presets.allTime` hesaplanır (`buildReport`, "istemci tarih hesabı yapmasın" ilkesiyle AYNI, diğer hazır aralıklar gibi) ve `dashboard/production-view.js`'in `PRESETS` dizisine `{key:'allTime', label:'Tüm zamanlar'}` eklendi.
  - **Testler:** `backend/production.test.js`'teki `MAX_REPORT_DAYS`'i aşan aralık testi artık gerçekten 400 günden uzun bir aralıkla (`2025-01-01`→`2026-12-31`) yapılıyor (eski `2026-01-01`→`2026-12-31`, 364 gün, yeni sınırda ARTIK hata vermiyordu — düzeltildi) + yeni bir assertion: `presets.allTime`'ın hesaplanan değeri `resolveRange`'den GERÇEKTEN geçiyor (sınırın tam üstünde değil). `npm test` 1022/1022 yeşil.
- **Tarayıcıda gerçek dev sunucusuna karşı UÇTAN UCA doğrulandı:** her iki ekranda "Tüm zamanlar" tıklanınca aralık `2025-10-31 → 2026-12-04` (400 gün) oldu, sunucu hata vermedi; Üretim raporu'nun "Ürün (program) bazlı" tablosunda 558 satırdan arama kutusuyla **1** satıra (`140100852`) indi; Verimlilik'in "Özet"inde 845 satırdan AYNI şekilde 1'e indi; Verimlilik'in "Ürün" sekmesindeki yeni arama kutusu+datalist ile gerçek bir stok kodu (`SR017.013`) seçilip deep-dive görünümü doğru yüklendi; geçerli olmayan bir metin yazılınca (`onchange` ile) `st.stockCode` DEĞİŞMEDİ, önceki geçerli seçim ekranda kaldı.
- **DENENMEDİ:** 400 günlük "tüm zamanlar" sorgusunun fabrika PC'sinde GERÇEK, çok yıllık bir veri setiyle ne kadar sürdüğü (yalnız bu makinenin dev veritabanıyla, ~1 saniyenin altında döndü); mobilde/dar ekranda `<datalist>` önerilerinin görünümü.

**Çizelgeleme / optimizasyon (OR-Tools CP-SAT) — MVP YAPILDI (2026-10-26, kullanıcı isteği):** bekleyen iş emirlerini hangi tezgaha, hangi sırayla vermenin **otomatik önerisini** çıkarır. Bu bir **operasyonel araştırma / kombinatoryal optimizasyon**
problemi (klasik paralel makine çizelgeleme), **yapay öğrenme modeli DEĞİL** — Google OR-Tools'un CP-SAT çözücüsü ile 8 tezgah ölçeğinde saniyeler içinde optimale yakın çözülür.
- **Veri:** süre için **önce gerçekte ÖLÇÜLEN çevrim süresi** (`efficiency.js` `productRows().measuredCycleSec`, son 90 gün — Verimlilik raporuyla AYNI hesap, yeni veri çıkarma kodu yok), yoksa ürün kartındaki **planlanan** (`plannedSec`); iş emirleri (`planlandi`: hedef adet, termin, hammadde; `uretimde`: mevcut tezgah meşguliyeti, zaten var olan `getWorkOrder().progress.eta` tahmininden — yeni hesap yazılmadı); tezgah listesi (`listMachines()`).
- **Hedef, öncelik sıralı (lexicographic), ağırlık uydurmaya gerek kalmasın diye:**
  1. **Önce termin gecikmesini (tardiness) en aza indir.**
  2. **Sonra**, o en-iyi gecikme değerini sabitleyip şunları **birlikte (eşit ağırlıkla toplanır)** en aza indir: toplam süre (makespan) · tezgahlar arası yük dengesizliği (yalnız YENİ atananların yükü; çalışan işin kalan süresi dengeye katılmaz) · bir tezgahın sırasında **hammadde/müşteri değişim SAYISI** × ceza.
  - **Bilinçli basitleştirme (aynen kaldı):** gerçek ürün-çifti bazlı ayar SÜRESİ verisi yok, model süre tahmin etmeye çalışmaz; yalnızca **değişim sayısını** azaltır, cezası sabit bir varsayım (20 dk, `schedule.changeoverPenaltySec` ayarıyla değiştirilebilir — `PlanningDb.getSetting/setSetting`, arayüzde düğme yok, elle). "Değişim ve ayar" duruş kodlarının gerçek ortalamasından **otomatik** hesaplanması sonraki iş.
  - **Değişim sayısı nasıl hesaplanıyor (Python tarafı):** tezgah başına bir **devre (circuit) kısıtı** — depo + iş düğümleri, "kendi kendine döngü" = o tezgaha atanmamış demek; seçilen "sonraki iş" yayı aynı zamanda `end[i] <= start[j]` zamanlamasını da zorlar, yani devrenin sırası GERÇEK başlangıç zamanlarıyla kenetlidir (keyfi bir sıralama seçemez). Kuyruk 60 iş emrini aşarsa bu terim atlanır (`changeoverSkipped`), yalnız makespan + yük dengesi kalır.
- **Kısıt:** **o an üretimde olan iş emirlerine dokunulmaz** — optimizasyon yalnız `planlandi` kuyruğu, mevcut tezgah meşguliyetinin etrafında çizelgeler.
- **Varsayım (doğrulanmadı):** 8 tezgah birbirinin yerine geçebilir kabul edilir (envanterde kapasite/uygunluk kısıtı yok).
- **Mimari:** backend'in "sıfır bağımlılık" kuralı Node için geçerli kalır; **`optimizer/schedule_solver.py`** (ayrı, küçük bir Python betiği; bağımlılığı yalnız `ortools`, `pip install ortools`) stdin'den JSON problem alır, stdout'a JSON sonuç yazar, başka dosya I/O'su yok. **`backend/planning/schedule.js`** (`Planning.schedule`, `Packing`/`Quality` gibi `{planning: this}` ile bağlanan bir alt modül) gerçek veriyi toplar (`buildProblem`), `node:child_process` ile Python'u çağırır (`solveSchedule`; npm paketi DEĞİL, proje zaten testlerde/`scripts/dev.js`'de aynı deseni kullanıyor), sonucu is emri bilgileriyle zenginleştirir (`suggest`) ve onaylanan atamaları **mevcut `updateWorkOrder` yoluyla** yazar (`apply` — yeni bir yazma yolu İCAT EDİLMEDİ; başlamış/iptal iş emri `updateWorkOrder`'ın kendi "tezgahı değişmez" kuralıyla SESSİZCE atlanır, tüm istek reddedilmez).
- **Sonuç ASLA otomatik uygulanmaz:** "Çizelgeleme" ekranı (Planlama, yalnız yönetici, `#/planlama/cizelgeleme`): "Öneri oluştur…" → tablo (tezgah × iş emri, tahmini başlangıç/bitiş, hangi işin tezgahı değişiyor) + özet metrikler → seçilen satırlar için "Uygula…" (tezgah kimliği yazmaya gerek yok, zaten listede görülüyor; onay penceresinde değişecek atamaların tam listesi).
- **Uçlar (yalnız yönetici):** `POST /api/planning/schedule/suggest` (gövde yok) · `POST /api/planning/schedule/apply {assignments: [{no, machineId}]}` → `{applied, skipped}`.
- **Doğrulama:** `backend/planning/schedule.test.js` 9 test (süre önceliği: ölçülen > planlanan > bilinmeyen-dışarıda+uyarı; meşgul tezgah hesabı; sahte çözücü ile `suggest`/`apply` zenginleştirme ve hata yolu; başlamış iş emrinin sessizce atlanması; HTTP) — **gerçek Python hiç çağrılmaz** (`run` enjekte edilir, `npm test` bağımlılıksız kalır). `optimizer/test_schedule_solver.py` (6 test, GERÇEK CP-SAT ile; `python -m unittest optimizer/test_schedule_solver.py`, elle çalıştırılır, ortools gerekir): boş kuyruk, tezgah yok, ufuk çok küçük → infeasible, **aynı malzeme aynı tezgahta gruplanıp değişim 0 çıkıyor mu**, meşgul tezgah erken başlatmıyor mu, sıkı terminli iş gecikme 0 tutuyor mu.
  **Bu makinede uçtan uca gerçek Python'la denendi** (`pip install ortools`; 22 iş × 8 tezgah sentetik problemde ~23 sn, tardiness 0, makul yük dengesi, 4 malzemede 1 değişim): tarayıcıda gerçek dev sunucusu + 6 gerçek `planlandi` iş emriyle (3 ürün, 2 hammadde, farklı terminler) "Öneri oluştur…" → tablo → "Hepsini seç" → "Uygula" → iş emirlerinin `machineId`'si gerçekten değişti (API ile doğrulandı), yeniden "Öneri oluştur"da aynı atamalar (artık "değişiyor" işaretsiz) geldi.
- **Setup.exe'ye gömülü Python + OR-Tools (2026-10-26, YAPILDI):** Node'un `runtime\node.exe`'si gibi, `runtime\python\` altına **taşınabilir (embeddable) Python + pip ile kurulan ortools** gömülür — fabrika PC'sinde Python kurulu olması GEREKMEZ. `backend/planning/schedule.js` `pythonBin()`: `SCHEDULE_PYTHON` ortam değişkeni (elle geçersiz kılma) → yoksa `runtime/python/python.exe` (gömülüyse) → yoksa PATH'teki `python`/`python3` (geliştirme).
  - **`installer/build-installer.ps1`:** `installer\prereq\python-embed\` önbelleğinde Python v3.10.11 (python.org embeddable zip) + `ortools==9.15.6755` (PyPI; sürüm sabit — bu sürümle uçtan uca denendi) yoksa kurar (ilk derlemede internet gerekir: zip + `get-pip.py` + `pip install`; ~85 MB indirme), varsa onbellekten alır. `._pth` dosyasında `import site` açılıp `Lib\site-packages` eklenir (embeddable dağıtım pip/site-packages'ı varsayılan KAPALI verir). Paket kodu (`optimizer/`, elle çalıştırılan `test_schedule_solver.py` hariç) ve gömülü Python, Node gibi `payload\`'a kopyalanır; `cnc-telemetri.iss`'e `optimizer\*` için `[Files]` satırı eklendi (`runtime\*` joker zaten `runtime\python\`'ı da kapsıyor).
  - **Duman testi genişletildi:** paketteki `runtime\python\python.exe` ile gerçekten `from ortools.sat.python import cp_model` çalışıyor mu denetlenir (yalnız "dosyalar kopyalandı" değil, **gerçekten çözüyor mu**).
  - **Bu makinede UÇTAN UCA gerçek derleme ile doğrulandı (2026-10-26):** `.\build-installer.ps1` ilk kez internetten Python+ortools+bağımlılıklarını (numpy, pandas, protobuf, absl-py…) indirip kurdu, paketledi, duman testi (yeni Python adımı dahil hepsi) geçti, **84,1 MB** `CNC-Telemetri-Kurulum-0.19.0.exe` üretildi (11TB + 22TB). Paketlenmiş `runtime\python\python.exe` ile gerçek bir çizelgeleme problemi stdin'den verilip doğru çözüldüğü ayrıca elle sınandı (öneri komut satırında da, Node üzerinden de değil, doğrudan paketteki yorumlayıcıyla).
  - **Lisans:** `runtime\python\PYTHON-NOTICE.txt` (PSF License) ve `runtime\node\NODE-NOTICE.txt` gibi OR-Tools için not (Apache License 2.0).
  - **DENENMEDİ:** kurulu PC'de Setup.exe'nin asıl kurulumu (yalnız bu makinede derleme + duman testi); yükseltmede eski `runtime\python\`'ın temiz silinip yenisiyle değişmesi (kurulum.ps1 şu an yalnız node/ajan süreçlerini durduruyor, Python sürekli çalışan bir süreç olmadığı için ayrıca durdurmaya gerek yok ama hiç denenmedi).
- **Diğer DENENMEDİ / sonraki iş:** gerçek fabrika verisiyle (yüzlerce iş emri, gerçek terminler) ölçek/süre; "Değişim ve ayar" ortalamasının duruş kodlarından otomatik hesaplanması; tezgah-ürün uygunluk kısıtı; Gantt benzeri (tezgah × zaman) görsel — şimdilik düz tablo.

**GKK rapor no, ilk onay raporu, teknik resim PDF'leri, ürüne göre değişen ölçü ve izleyici (viewer) erişimi (0.17.0, 2026-10-14, kullanıcı istekleri; kaynak formlar EYS.FR.011 ve EYS.FR.013):**
- **Planlama'da izleyici (viewer) rolü — YALNIZ OKUMA.** Giriş sonrası seçim ekranında Telemetri + Planlama görünür. Planlama sekmeleri rol tablosu `dashboard/planning-tabs.js` `TAB_ROLES` (menü ve açılış sekmesi yalnız kolaylık; yetkiyi sunucu verir, testi `backend/apps.test.js`):
  **yönetici** hepsi · **operatör** Tezgah başı, Paketleme, **İş emirleri (yalnız okur: liste + form)**, GKK rapor no, İlk onay raporu, Ölçü raporları, **Program eşleme (okur + eşler, 0.17.2)** · **izleyici** Tezgah başı, İş emirleri, GKK rapor no, İlk onay raporu, Ölçü raporları (hiçbir yazma düğmesi görmez: başlat/bitir/düzenle/numara al/ölçü girişi/kart bas yok;
  Tezgah başında "Ölçü raporu" ve "Son kartı göster" vardır, duruşlar salt okunurdur). Sunucuda `policy.js` `VIEWER_PLANNING` (yalnız `GET`, tek yerde, açık liste): `summary`, `downtime-codes`, `gkk`, `first-approvals`, `measure-reports`, `crates[/:id[/sheet]]`, `shop/overview|stops`,
  `work-orders` (liste, ayrıntı), `work-orders/:no/(measurements|measure-report|drawings.pdf|print.pdf)`. **Ürün kartı, sipariş, verimlilik, hammadde, içeri aktarma, program eşleme ve HER yazma yönetici/operatöre özel kalır** (demo'da izleyici oturumuyla 17 uç denendi: 5 okuma 200, geri kalanı 403).
  **Bilinen taviz:** iş emri ayrıntısı müşteri adını/sipariş özetini taşır; Tailscale ile giren dış izleyiciler de görür. Gizli olması gerekiyorsa viewer'a giden iş emri ayrıntısından müşteri alanları çıkarılmalı (yapılmadı).
- **GKK rapor numaraları (EYS.FR.011, sekme "GKK rapor no"):** ustalar iş emrine yazılacak numarayı bu listeden bulur. Kayıt = hammadde cinsi (kâğıttaki "ÜRÜN", ör. `AA24 X 13 - PB3`) + rapor no (`GK26.291`) + üretici rapor tarihi + açıklama (`backend/planning/gkk.js`, `quality-db.js`).
  **Aynı rapor no birden çok hammaddeye yazılabilir** (UNIQUE: rapor no + hammadde). Sıradaki numara `GK{yy}.{sıra 3 hane}`: yıldaki en büyük sıra ile numara tabanının büyüğü + 1 (`PUT /api/planning/gkk/sequence` tabanı yükseltir; küçültülemez). **Kâğıtta önceden basılmış BOŞ numaralar kayıt sayılmaz** (içeri alma "N önceden basılmış boş numara atlandı" der).
  **İş emri hammaddesi ↔ kayıt eşleme** (`gkk.js`; öneri, kendiliğinden yazmaz): Mikro hammadde kodundaki şekil/ölçü/alaşım kayıttakine çevrilir (`YU`→`YUV`, `AA`, `SK`→`8 KÖŞE`; alaşım `614`→`PB3`, `617`→`PB2`, `602`→`602N`, `603`→`CW603N`, `3604`→`C3604BD`);
  ek sözcük (`HB`, `ISIL İŞLEMLİ`) varsa **"aynı ölçü, işlem farklı" (▲)** uyarısıyla önerilir ("tam eşleşme" ✓ değil); dövme ürünler stok koduyla (`◆ dövme ürün`). "Listeden seç…" iş emrini düzenle, başlat ve Tezgah başı "İş emrini düzenle" pencerelerinde (`openGkkPicker`); altta tüm kayıtlarda arama.
  Yazma (yeni numara al/düzelt/sil) `gkk` ekranına yazabilen HER role açık (2026-12-03'ten beri — bkz. aşağıdaki "DÜZELTME"); numara tabanı/CSV içeri al hâlâ **yalnız yönetici**; okuma herkes. Uçlar: `GET/POST /api/planning/gkk` · `PUT /gkk/sequence` (yönetici) · `PUT|DELETE /gkk/:id` (`gkk` yazabilen her rol). Liste "Listeyi yazdır" ile A4 dikey kâğıt formun düzeninde basılır.
  **İş emrine güncel numara (2026-12-29, 1.0.54):** fabrikada iş emirlerinde eski/silinmiş numara kalıyordu (ör. `26-176`): başlatma penceresinde kutu boş geliyor, usta elle yazıyor, hiçbir yerde denetlenmiyordu.
  Artık (`quality.js` `gkkCheck`: "güncel" = hammaddeye uyan, `islemli` olmayan en yeni kayıt) başlatırken güncel numara kutuya gelir; **listede olmayan YENİ bir numara** bitmemiş iş emrine yazılamaz (`409 gkk-unknown`; `updateWorkOrder`, başlatma, kart basma).
  Değişmeyen numaraya, hammaddenin listede kaydı yoksa ve biten iş emrine dokunulmaz; üretimdeki iş emrinde listede olmayan numara Tezgah başı kartında kırmızı uyarı olur. **Sınır:** listede duran ama daha eski ya da başka hammaddeye ait numara elle yazılırsa kabul edilir.
  **Hammaddenin kalite raporu PDF'i, klasörden (2026-11-17, kullanıcı isteği):** "GKK kısmında satırın üstüne basınca hammaddenin kalite raporu olmalı, PDF dosyalarının ismine hangi hammadde olduğu yazıyor, oraya klasörden direkt çeken bir tuş koyalım, tek seferlik." GKK listesinde **satırın üstüne basınca** (fileCount > 0 ise) üretici kalite sertifikası PDF'i açılır (tek dosya direkt yeni sekmede, birden çoksa küçük bir seçim listesiyle — `drawing-tracking.js`'teki `openDrawing` deseniyle AYNI). `"Klasörden kalite raporu eşle…"` (yalnız yönetici, **tek seferlik**, `gkk-folder.js` + `dashboard/planning-gkk-folder.js`): klasördeki PDF'leri tarar ve dosyaları GKK kayıtlarına bağlar.
  - **DÜZELTME (2026-11-19, kullanıcı gerçek hammadde klasörüyle (251 dosya, "CNC-01…08" değil gerçek GKK rapor arşivi) denerken fark etti):** ilk tasarım dosyaları **hammadde CİNSİNE** (`material` metni) bağlıyordu — "aynı hammaddeyi paylaşan tüm GK numaraları aynı dosyayı görür" varsayımıyla. Kullanıcı gerçek klasörde bunun YANLIŞ olduğunu gösterdi: aynı hammadde klasöründe (ör. "AA11,11 - PB2") birbirinden FARKLI iki sertifika dosyası var (`AA11,11 - PB2 - GK25.141.pdf` ve `GK25.179 - AA11,11 - PB2.pdf`) — her teslimatın/rapor numarasının KENDİ sertifikası var, hammadde TÜRÜNÜN değil. Dosya adları da zaten bunu kanıtlıyor: hammadde cinsinin yanında her zaman o teslimatın GK rapor numarası da yazıyor. **Düzeltme: eşleme artık GK RAPOR NUMARASINA göre** (`findGkNoIn(text)`, `gkk.js` — serbest metinde "GKxx.xxx" kalıbını bulur, rakam dizisini YARIM yakalamaz: "GK25.100" içindeki "10"yu "GK25.10" diye okumaz). Aynı rapor numarasını PAYLAŞAN kayıtlar (bir rapor no birden çok hammaddeye yazılabilir) hâlâ AYNI dosyayı görür; aynı hammaddenin FARKLI rapor numaraları artık PAYLAŞMAZ.
  - **Dosya, kayıt id'sine DEĞİL, RAPOR NUMARASININ METNİNE bağlanır** (`gkk_files.report_key` — eski adı `material_key`idi, 2026-11-19'da değişti —, `compactKey` ile): `doc-folder.js`'teki ürün koduna bağlanan teknik resim/etiket deseniyle AYNI, yalnız anahtar hammadde metni yerine GK rapor numarası.
  - **Eski şemadan (`material_key`) geçiş, tek seferlik** (`quality-db.js#migrateGkkFiles`): tablo zaten varsa (eski kurulum) satırlar okunup tablo yeniden kurulur; her satırın `rel_path`'inden (varsa) `findGkNoIn` ile rapor numarası KURTARILIR; bulunamazsa (nadir — eski klasör adlandırması rapor no taşımıyorsa) eski hammadde anahtarı `report_key` olarak KORUNUR (veri kaybolmaz, admin "Dosyayı kaldır" ile elle temizleyebilir). Gerçek bu makinenin `data/planlama.db`'si (0 satırlı, eski şema) üzerinde ve sentetik (dolu) bir eski tabloyla elle doğrulandı.
  - **Tek seferlik, "update" YOK** (kullanıcının kendi sözü): yalnız hiç kalite raporu OLMAYAN rapor numaraları eşlenir; zaten raporu olana klasörden yeniden dokunulmaz. Elle (manuel) PDF yükleme ucu da YOK — yalnız klasörden, bilinçli olarak (literal istek).
  - **Scan/dosya-tarama mantığı `doc-folder.js`'ten çıkarılan ortak `scanFolder()` fonksiyonuyla PAYLAŞILIR** (ikinci bir dizin-tarayıcı YAZILMADI); eşleme mantığının kendisi (GK no çıkarımı, tam eşleşme — alt dize değil) AYRI ve daha basit (ürün kodu/müşteri kodu kavramı yok).
  - **OneDrive/bulut-senkronu klasörlerindeki geçici okuma hataları için de düzeltme (aynı gün, kullanıcının gerçek 251 dosyalık denemesinde HEPSİ "okunamadı: UNKNOWN" ile reddedilmesinden bulundu):** `doc-folder.js`'teki `readFileRetry`/`readErrorMessage` (OneDrive "Files On-Demand" placeholder dosyalarında sık görülen `UNKNOWN`/`EBUSY`/`EAGAIN`/`ETXTBSY` kodlarında kısa bekleyip birkaç kez yeniden dener; başka hata türlerinde ANINDA, bekletmeden fırlatır) hem `gkk-folder.js`'te hem `doc-folder.js`'in kendi üç okuma noktasında (teknik resim/etiket eşleme + revizyon + Word içeriği arama) kullanılır. Son çare hata mesajı artık "OneDrive/bulut senkronu dosyayı henüz indirmemiş olabilir — klasörü 'Her zaman bu cihazda tut' yapıp yeniden deneyin" ipucu taşır.
  - **Dosyalar:** `backend/planning/gkk-folder.js` (`GkkFolder`), `quality-db.js` (`gkk_files` tablosu, `report_key` ile — içerik `drawing_files`'ta, içerik-adresli; `#dropFileIfUnused` BEŞ tüketiciyi sayar; `#migrateGkkFiles` tek seferlik geçiş), `quality.js` (`MAX_GKK_FILES=8`, `listGkkFiles`/`addGkkFile`/`removeGkkFile`/`gkkFileData`/`filesOfGkk` artık `reportNo` alır; `listGkk()` her satıra `fileCount`'u KENDİ rapor numarasından ekler), `gkk.js` (`findGkNoIn`), `doc-folder.js` (`readFileRetry`/`readErrorMessage`), `routes.js`, `dashboard/planning-gkk-folder.js`, `dashboard/planning-gkk.js`.
  - **Uçlar:** `GET/PUT /api/planning/gkk-folder[/dir]` · `POST /gkk-folder/match` (klasör ayarı/eşleme, **yalnız yönetici**, kayıtsız → admin, `doc-folder.js`'teki `drawing-folder`/`sticker-folder`'la AYNI desen) · `GET /api/planning/gkk/:id/files` (bu kaydın rapor numarasına bağlı dosyalar) · `POST /api/planning/gkk/:id/files?name=` (manuel yükleme, "Düzenle" penceresinden, 2026-12-03) · `GET /api/planning/gkk-files/:id` (indir/aç) · `DELETE /api/planning/gkk-files/:id` (**`gkk` yazabilen her role**, 2026-12-09'dan beri; eskiden yönetici — bkz. §6 "Kaldır düğmesi de admin dışı rollere açıldı"). Dosya okuma (`gkk/:id/files`, `gkk-files/:id` GET) **`gkk` ekranının okuma yetkisiyle herkese açık** (GKK listesini kim görebiliyorsa raporu da görür); yükleme/kaldırma `gkk` yazabilen her role; `policy.js` `SCREEN_ROUTES`.
  - **Testler:** `backend/planning/gkk-folder.test.js` (6: klasör ayarı, GK no'suna göre eşleme + aynı rapor nosunu paylaşan farklı hammaddelerin aynı dosyayı görmesi, rapor numarası kayıtsız dosyanın eşleşmemesi, "GK25.10" ile "GK25.100"ün KARIŞMAMASI, bozuk PDF + 8 dosya sınırı, HTTP — rapor nosu paylaşımı dahil) + `gkk.test.js`'e `findGkNoIn` testi + `quality.test.js`'teki GKK dosya testi rapor-numarası semantiğine göre yeniden yazıldı (aynı rapor no paylaşımı, aynı hammaddenin farklı rapor nosu paylaşmaz) + `policy.test.js`. `npm test` 892/892 yeşil.
  - **Tarayıcıda gerçek dev sunucusuna (bu makinenin `data/planlama.db`'si) karşı uçtan uca denenen İLK sürüm** (hammadde cinsine bağlayan, artık YANLIŞ bulunan tasarım) **2026-11-17'de doğrulanmıştı; rapor-numarası düzeltmesi bu makinede henüz tarayıcıdan uçtan uca denenmedi** (yalnız backend testleriyle ve migration'ın gerçek/sentetik eski şema kopyalarıyla elle doğrulandı).
  - **DENENMEDİ:** gerçek fabrika hammadde sertifikası PDF'leriyle (kullanıcının kendi OneDrive klasörüyle — 251 dosyanın tamamı önceki oturumda "okunamadı: UNKNOWN" ile reddedilmişti, OneDrive'da "her zaman bu cihazda tut" yapılıp rapor-numarası eşlemesiyle yeniden denenmeli); dosya adı kalıbının gerçek sertifika dosyalarının TÜMÜNDE GK rapor numarası taşıdığı varsayımının (kullanıcının verdiği örnek 251 dosyanın tamamında doğrulandı) başka bir müşteri/hammadde grubunda da geçerli olup olmadığı.
  - **DÜZELTME (2026-11-25, kullanıcı isteği): "Kaynak dosyadan yenile" / "Excel içeri al…" / "Klasörden kalite
    raporu eşle…" artık yalnız yönetici DEĞİL, `gkk` ekranına YAZMA yetkisi olan HER rol için de çalışır** (ör.
    kullanıcının yeni açtığı bir "Kalite" rolü) — eskiden bu üç düğme sert `isAdminRole()` ile gizleniyordu,
    kullanıcı "bunlarla ilgilenen kişi admin olmak zorunda değil" dedi. `dashboard/planning-gkk.js`'teki
    "Klasörden kalite raporu eşle…" düğmesi `admin` yerine zaten var olan `yazabilir` (`canWrite('gkk')`)
    değişkenine bağlandı; `dashboard/planning-view.js`'deki PAYLAŞILAN üst çubuk (`renderPlanning`, GKK/ilk onay/
    ürün kartları/siparişler/iş emirleri/program eşleme sekmelerinin HEPSİNDE aynı "Kaynak dosyadan yenile"/
    "Excel içeri al…" düğmelerini gösterir) `gkkYazar = !admin && current.key === 'gkk' && canWrite('gkk')`
    eklendi — yalnız GKK sekmesi açıkken, admin olmayan ama `gkk` yazma yetkisi olan biri için de `showImport`
    true olur (diğer sekmelerde DEĞİŞMEDİ, hâlâ admin-only). **Bilinçli risk kabulü:** bu üç uç (`sources/refresh`,
    `import`, `gkk-folder/match`) PAYLAŞILAN — admin'in aynı tek tıklaması da zaten ürün kartları/siparişleri
    birlikte güncelliyor; `gkk` yazma yetkisi olan bir rolün bunları GKK sekmesinden tetiklemesi aynı riski taşır,
    bu kullanıcının açık isteğiyle kabul edildi (diğer ekranlardaki "Excel içeri aktarma/klasör eşleme HER ZAMAN
    admin" deseninin BİLİNÇLİ istisnası). Backend: `backend/auth/policy.js`'e `GET/PUT/POST /api/planning/sources*`,
    `POST /api/planning/import`, `GET/PUT/POST /api/planning/gkk-folder*` için `'gkk'`/`'write'` kaydı eklendi
    (önceden hiçbirine kayıtlı değildi, varsayılan reddetten admin'e düşüyordu). Testi: `policy.test.js`'teki iki
    ilgili test güncellendi (artık admin yerine `S(m, p, 'gkk', 'write')` bekliyor). `npm test` 936/936 yeşil.
    **Tarayıcıda gerçek, admin OLMAYAN bir "Kalite" rolüyle (yalnız `gkk`+`teknikresim` yazma) izole bir scratch
    sunucuda uçtan uca denendi:** üç düğme de görünüyor ve tıklanınca 403 yerine beklenen pencereleri açıyor
    ("Kaynak dosyadan yenile" boş klasör uyarısı, "Klasörden kalite raporu eşle…" penceresi + "Eşle" tıklaması
    200 döndü); "Numara tabanı…" (admin-only, DOKUNULMADI) bu rol için doğru şekilde GÖRÜNMÜYOR.
  - **GERÇEK HATA bulunup düzeltildi — "Düzenle"/"Sil" düğmeleri `gkk` yazma yetkisi verilen roller için hiç
    GÖRÜNMÜYORDU (2026-12-03, kullanıcı fabrika PC'sinde kendi açtığı bir "KALİTE" rolüyle — yalnız `gkk: yazabilir`
    — canlı bulup ekran görüntüsüyle bildirdi):** `dashboard/planning-gkk.js`'teki liste satırı Düzenle/Sil sütununu
    hâlâ sert `isAdminRole()` ile (`admin` değişkeni) gösteriyordu — 2026-11-25'teki düzeltme yalnız "Klasörden
    kalite raporu eşle…"/"Kaynak dosyadan yenile"/"Excel içeri al…" düğmelerini `yazabilir`e taşımıştı, bu ikisi
    unutulmuştu. **Backend tarafı da aynı şekilde eksikti:** `PUT`/`DELETE /api/planning/gkk/:id` `policy.js`'te
    hiç KAYITLI DEĞİLDİ, varsayılan reddetten admin'e düşüyordu — yani düğmeler görünse bile istek 403 alırdı.
    Düzeltme: `dashboard/planning-gkk.js`'teki sütun koşulu `admin → yazabilir` oldu; `policy.js`'e
    `[['PUT'],.../gkk/:id, 'gkk','write']` ve `[['DELETE'],.../gkk/:id, 'gkk','write']` eklendi (numara tabanı,
    `PUT /gkk/sequence`, BİLEREK admin'de bırakıldı — idari işlem, kullanıcı bunu değiştirmedi).
  - **Aynı oturumda, kullanıcı isteğiyle: "Düzenle" penceresinden de doğrudan PDF yükleme eklendi** ("birde kalite
    raporlarını bu düzenle ekranından da ekleme olsun pdf yükleme") — önceden kalite raporu PDF'i yalnız
    "Klasörden kalite raporu eşle…" (otomatik, dosya adından) ile bağlanabiliyordu, elle tek dosya yükleme ucu
    YOKTU. `quality.js`'e `addGkkFileToRecord(id, opts, meta)` eklendi (kaydın GÜNCEL rapor numarasını kendisi
    bulur, `addGkkFile`'ı çağırır, `filesOfGkk`/`samples.addDrawing`/`measuringDevices.addFile` ile AYNI "ekle,
    güncel listeyi döndür" deseniyle TÜM dosyaları döner); yeni uç `POST /api/planning/gkk/:id/files?name=`
    (gövde = ham PDF; `policy.js`'te `gkk`/`write`, `routes.js`). `dashboard/planning-gkk.js`'in `openGkkForm`'una
    numune takip / ölçüm cihazları takip ile AYNI desen (loadFiles/uploadFiles/refreshFiles + sürükle-bırak)
    eklendi: yalnız VAR OLAN kayıtta (yeni kayıtta henüz id yok) "Kalite raporu (PDF)" bölümü, "PDF yükle…" +
    pencerenin herhangi bir yerine sürükle-bırak. Dosyayı **kaldırma** (`DELETE /api/planning/gkk-files/:id`)
    BİLİNÇLİ OLARAK admin'de bırakıldı (kayıtsız → admin, geri dönüşsüz) — "Kaldır" düğmesi yalnız `isAdminRole()`
    iken gösterilir, `gkk` yazabilen diğer roller dosyayı görür/indirir ama kaldıramaz.
  - **Yan düzeltme (bu özelliği eklerken fark edildi):** yükleme/kaldırma işlemleri dışarıdaki liste satırının
    "Kalite raporu" rozetini (fileCount) canlı GÜNCELLEMİYORDU (yalnız kayıt formu kaydedilince `onSaved()`
    çağrılıyordu) — `uploadFiles`/dosya-kaldırma artık `onSaved()`'i de çağırıyor (ölçüm cihazları takip'teki
    `onDone()` deseniyle AYNI), modal açıkken bile arkadaki satır anında güncellenir.
  - **Testler:** `backend/planning/quality.test.js`'e `addGkkFileToRecord` birim testi (ikinci yükleme de aynı
    kayda eklenir, olmayan kayıt 404) + mevcut HTTP testindeki "manuel yükleme ucu YOK" varsayımı gerçek
    `POST .../gkk/:id/files` çağrısına güncellendi; `backend/auth/policy.test.js`'teki GKK testi ikiye bölündü
    (PUT/DELETE artık `gkk`/`write`; tekil `GET /gkk/:id` hâlâ hiç yok, kayıtsız → admin kaldı — dashboard zaten
    satırı yüklü listeden okuyor, ayrı bir GET-by-id ucu YAZILMADI). `npm test` 980/980 yeşil.
  - **Gerçek, auth-açık bir backend sürecinde (izole scratch veritabanı, admin OLMAYAN gerçek "KALİTE" rolü/
    "kalite1" hesabıyla, tarayıcıda) uçtan uca doğrulandı:** Düzenle/Sil satırda göründü; "Düzenle" açılınca
    "Kalite raporu (PDF)" bölümü + "PDF yükle…" çıktı (sürükle-bırak PDF'i gerçek `DataTransfer`/`File` ile
    simüle edilerek yüklendi — gerçek OS dosya seçici bu araçta sürülemez); gerçek `POST .../gkk/1/files` 201
    döndü, dosya listede göründü, **arkadaki satır modal açıkken "2 dosya"ya güncellendi** (yan düzeltme
    doğrulandı); `PUT`/`DELETE /api/planning/gkk/1` ikisi de 200 döndü (önceden 403 verirdi); `DELETE
    /api/planning/gkk-files/1` beklendiği gibi 403 kaldı (dosya kaldırma hâlâ admin-only, doğru).
  - **DENENMEDİ:** fabrika PC'sindeki gerçek "Kalite" rolüyle (kullanıcının kendi kurulu ortamı) yeniden deneme —
    bu düzeltme bir sonraki installer'a girip kurulana/sunucu yeniden başlatılana kadar oradaki kopya eski
    (hatalı) davranışı sürdürür; "PDF yükle…" ve "Kaldır" düğmelerinin gerçek tıklamayla (native dosya seçici,
    `window.confirm()`) uçtan uca akışı (yalnız API + DOM doğrulandı).
  - **"Kaldır" düğmesi de admin dışı rollere açıldı (2026-12-09, kullanıcı fabrika PC'sinde — yine "KALİTE" rolüyle
    — yeni bir PDF ekleyip eskisini kaldıramadığını bildirdi):** yukarıdaki "BİLİNÇLİ OLARAK admin'de bırakıldı"
    kararı kullanıcının açık isteğiyle TERS ÇEVRİLDİ — "gkk rapor no ekranında yazabilir yetkisi olanda kaldır
    tuşu da görünsün". `dashboard/planning-gkk.js`'teki dosya listesi satırının `admin ?` koşulu `yazabilir ?`
    oldu (bu vesileyle `openGkkForm`'daki artık kullanılmayan `const admin = isAdminRole();` da kaldırıldı —
    `isAdminRole` import'u `renderGkk`'daki "Numara tabanı…" düğmesi için hâlâ gerekli, dokunulmadı); `policy.js`'e
    `[['DELETE'], /gkk-files\/\d+/, 'gkk', 'write']` eklendi (`DELETE /gkk/:id` kaydı için 2026-12-03'te verilen
    AYNI kararın dosya kaldırma ucuna da uzantısı). `backend/auth/policy.test.js`'teki ilgili test güncellendi
    (artık admin yerine `gkk`/`write` bekliyor). `npm test` 1030/1030 yeşil.
  - **Gerçek, auth-açık bir backend sürecinde (izole scratch veritabanı, admin OLMAYAN gerçek "Kalite" rolü/
    "kalite1" hesabıyla, gerçek HTTP — tarayıcı yerine doğrudan istekle) uçtan uca doğrulandı:** `kalite1`
    (yalnız `gkk: yazabilir`) `DELETE /api/planning/gkk-files/:id`'i GERÇEKTEN 200 ile tamamladı, dosya listeden
    kalktı; **kontrol testi:** tamamen ilgisiz bir yetkiyle (`hammadde: yazabilir`) giren ikinci bir kullanıcı için
    AYNI istek hâlâ 403 verdi — düzeltme yalnız gerçek `gkk` yazma yetkilisine açıyor, herkese değil.
  - **DENENMEDİ:** fabrika PC'sindeki gerçek "Kalite" rolüyle yeniden deneme (bir sonraki installer'a kadar oradaki
    kopya eski davranışı sürdürür); "Kaldır" düğmesinin gerçek tıklamayla (`window.confirm()` dahil) uçtan uca akışı.
- **Liste "RAPOR NO" başlığına tıklayınca sıralanır (2026-12-11, kullanıcı ekran görüntüsüyle bildirdi):** `dashboard/planning-gkk.js`'teki `renderGkk` — "RAPOR NO" sütun başlığı tıklanabilir hâle getirildi (`[data-act="sort-reportno"]`, `.pl-sortable` CSS sınıfı — `styles.css`'e yeni, genel amaçlı `cursor:pointer` kuralı eklendi, başka hiçbir ekranda sıralanabilir başlık yoktu). Rapor numaraları ("GK26.473" gibi) `compareReportNo()` ile SAYISAL olarak (önce yıl, sonra sıra) karşılaştırılır — düz metin sıralaması format sabit kalsa doğru çıkardı ama elle girilmiş/kalıba uymayan bir kayıt (padding'siz vb.) sıralamayı bozmasın diye sayısal ayrıştırma yapılıp, kalıba uymayan değerler için yalnız metin karşılaştırmasına düşülür. Tıklama **asc → desc → asc** döngüsünde değişir (başlıkta ▲/▼ göstergesi); liste `limit=1000` ile zaten tamamen çekildiği için sıralama istemci tarafında, sunucuya gitmeden yapılır — backend/API değişmedi. "Listeyi yazdır" çıktısı BİLEREK etkilenmedi (hep sunucu sırasıyla basılır). Enter tuşuyla da (başlık `tabindex="0"`/`role="button"`) aynı sıralama tetiklenir.
  - **Tarayıcıda gerçek dev sunucusuna karşı uçtan uca doğrulandı:** 5 sentetik kayıt (`GK26.473`, `GK23.999`, `GK25.050`, `GK24.100`, `GK26.005`) gerçek bir `GK26.001` kaydının yanına eklenip başlığa iki kez tıklandı — ilk tıklamada artan sırada (`GK23.999 → … → GK26.473`) ve başlıkta "Rapor no ▲", ikinci tıklamada azalan sırada ve "Rapor no ▼" doğru çıktı; test kayıtları temizlendi.
  - **DENENMEDİ:** fabrika PC'sinde gerçek 170 kayıtlı listede.
- **GKK kalite kontrol ONAYI (EYS.FR.006 "Giriş Kalite Kontrol Raporu", dijital, 2026-12-04, kullanıcı isteği):**
  gelen hammaddenin tedarikçi raporu (yukarıdaki "kalite raporu PDF'i") imzasızdır; kalite ekibi ölçüp uygun
  bulursa kâğıdı imzalayıp taratıyordu — bu akış artık EYS.FR.006'nın kendisini dijital doldurarak yapılıyor.
  GKK listesine yeni bir **"Kalite kontrol onayı"** sütunu (durum çipi + onaylayan adı) ve her satırda
  **"Raporu onayla…"/"Onayı düzenle…"** düğmesi eklendi (`gkk` ekranına yazabilen her role açık, okuma herkese —
  GKK'nin kendi yetkisiyle BİREBİR aynı). Form `backend/planning/gkk-tolerance.js`'teki SAF yardımcılarla kurulur:
  - **EYS.TL.001 "Giriş Kalite Kontrol Talimatı"** (kullanıcının verdiği referans PDF) kodda sabit bir tablo:
    şekil (yuvarlak/altıköşe/sekizköşe) × çubuk/boru × ölçü aralığı (>6≤30 / >30≤120 mm) → dış ölçü toleransı
    (+ boru ise iç çap toleransı, her iki aralıkta da sabit ±0,3). 5 kriter satırı HER kayıtta SABİT (gerçek
    EYS.FR.006 örneklerinin hepsinde aynı): **Dış Çap/Dış AA Ölçüsü** (satır adı şekle göre değişir — yuvarlakta
    "Dış Çap", altıköşe/sekizköşede "Dış AA Ölçüsü", gerçek 3 örnek raporla doğrulandı) ve **İç Çap** nominal+
    tolerans ile OTOMATİK karşılaştırılır (`measure.js`'teki AYNI `evaluate()`, "Ölçü Kontrolü" ile BİREBİR aynı
    mekanik — kullanıcının açık isteği); **Et Kalınlık Farkı/Görsel-Yüzey/Sertifika Kontrolü** nitel (kalite
    kişisinin kendi OK/RET kararı — gerçek örnek raporların hepsinde bu üç satır da sayısal değil "OK" yazısıyla
    doldurulmuştu, dijital form bunu birebir izliyor).
  - **Hammadde cinsi metninden (`gkk.js#parseMaterial`, zaten var olan eşleme ayrıştırıcısı — yeni bir ayrıştırıcı
    YAZILMADI) şekil + ölçü otomatik çözülür, istenen değer/tolerans EYS.TL.001'den ÖNERİLİR** (kullanıcı kararı:
    "otomatik, EYS.TL.001 tablosundan"); **çubuk/boru İSE kullanıcının kendi seçimidir** (kullanıcı kararı: metinden
    tahmin edilmez, "SK46 X 27" gibi ikinci bir ölçü olsa bile — yanlış tahmin yanlış toleransa yol açardı), seçim
    değişince yalnız 1. ve 2. satırın nominal/tolerans alanları yeniden önerilir, bulunan/cihaz/açıklama KORUNUR.
    **Öneri her zaman ELLE DEĞİŞTİRİLEBİLİR** (talimatın kendi notu: "tedarikçiye özel tolerans bildirilmişse o
    tolerans uygulanır" — gerçek bir örnekte de görüldü: sekizköşe boru >30 için tablo "+0 -0,3" derken bir
    tedarikçi raporunda "±0,5" kullanılmıştı).
  - **Parti kontrol sonucu (Kabul/Ret/Şartlı Kabul) HER ZAMAN insan kararı**, satır sonuçlarından otomatik
    türetilmez (talimatın "tüm ölçümler ve görsel kontroller kalite kontrol yetkilisi tarafından yapılır" kuralı).
    GKK listesindeki "onaylı" durumu **Kabul VEYA Şartlı Kabul** demektir (kullanıcı kararı; `isApproved`); Kabul/
    Şartlı Kabul seçiliyken **onaylayan adı zorunludur** (`#approvalFields`, sunucu reddeder), Ret'te zorunlu değil.
  - **Bir GKK kaydının en çok bir onayı olur** (`gkk_approvals` tablosu, `gkk_id` UNIQUE, upsert — "Onayla" ve
    "Onayı düzenle" aynı forma/uca gider); GKK kaydı silinince bağlı onay da silinir (`gkkDelete` içinde).
  - **Basılabilir form** (kullanıcı kararı: "evet, basılabilir form da olsun"): EYS.FR.006'nın kâğıt düzeninde,
    projenin diğer formlarıyla (GKK/numune/hurda listesi, ölçü föyü) AYNI desen — HTML + `printModal()`, PDF
    üretilmiyor (yalnız iş emri formu, arka sayfalarla birleştirme gerektiği için PDF üretiyor; burada gerek yok).
    Kalite raporu PDF'i (tedarikçi sertifikası) zaten varsa VE onaylanmışsa, o dosyayı açan pencerede de
    **"<onaylayan> tarafından <kabul/ret/şartlı kabul> olarak onaylandı."** notu görünür (kullanıcının "o kalite
    raporu PDF'i vardı ya, orada da görünsün" isteği).
  - **Dosyalar:** `backend/planning/gkk-tolerance.js` (yeni, SAF: tablo, `suggestCriteria`, `evaluateFound`,
    `normalizeCriteria`, `criteriaView`, `isApproved`), `quality-db.js` (`gkk_approvals` tablosu + CRUD),
    `quality.js` (`suggestGkkApproval`/`getGkkApproval`/`saveGkkApproval`), `routes.js`, `dashboard/planning-gkk.js`
    (liste sütunu+düğme, `openGkkApprovalDialog`, basılabilir form). Yeni uçlar: `GET /api/planning/gkk/:id/approval`
    · `GET .../approval/suggest?boruCubuk=` · `PUT .../approval` (okuma herkese, kaydetme `gkk` yazabilen role).
  - **Testler:** `backend/planning/gkk-tolerance.test.js` (8, EYS.TL.001 tablosu + gerçek 3 örnek raporla kalibre
    edilmiş sayılar — YUV18-PB2 ±0,2, AA24-PB3 +0/-0,2, SK46x27-602N'nin İÇ ÇAP toleransı ±0,3 tablo ile TAM
    örtüşüyor) + `quality.test.js`'e 3 yeni test (öneri/kaydet/üzerine yaz/onaylayan zorunluluğu/tedarikçiye özel
    tolerans override'ı, HTTP uçtan uca) + `policy.test.js`. `npm test` 1008/1008 yeşil.
  - **Tarayıcıda gerçek sunucuya (izole, AUTH_DISABLED) karşı UÇTAN UCA doğrulandı:** gerçek YUV18-PB2 kaydında
    öneri (18, ±0,2) birebir gerçek rapordaki değerle çıktı; bulunan 17,88-17,90 girilince satır sonucu canlı
    "✓ OK" oldu; Kabul + onaylayan "Ceren Özyurt" ile kaydedilince liste "✓ Kabul / Ceren Özyurt" gösterdi; basılan
    form önizlemesi EYS.FR.006 düzeninde doğru çıktı; bir kalite raporu PDF'i yüklenip satıra basılınca "Ceren
    Özyurt tarafından kabul olarak onaylandı." notu PDF bağlantısının üstünde göründü; GERÇEK SK46x27-602N kaydında
    "Dış AA Ölçüsü" etiketi + öneri (46, +0/-0,3) doğru çıktı, "Boru" seçilince İç Çap otomatik 27 + ±0,3 oldu
    (dış ölçü dokunulmadan kaldı).
  - **DENENMEDİ:** gerçek yazıcıdan A4 baskı ve kâğıt EYS.FR.006 ile yan yana karşılaştırma; fabrika PC'sinde
    gerçek kullanım; dördüncü gerçek örnek dosyanın (`GK26.438 - AA36 X 18 - PB3.xlsx`, modern format) yalnızca
    YAPISI doğrulandı (aynı EYS.FR.006 düzeni) — kendisi sisteme hiç yüklenmedi.
- **GKK kalite kontrol onayı: dört küçük düzeltme/ekleme (2026-12-04, aynı gün, kullanıcı isteği):**
  1. **DÜZELTME — satır 1'in adı artık HER ŞEKİLDE "Dış Çap Ölçüsü"**, yukarıdaki "şekle göre değişir (yuvarlakta
     "Dış Çap", altıköşe/sekizköşede "Dış AA Ölçüsü")" davranışı kaldırıldı — kullanıcı bunun kafa karıştırdığını
     belirtti. `gkk-tolerance.js` `outerLabel()`/`criteriaName()` artık `shape` parametresini kullanmaz (geriye
     dönük uyumluluk için hâlâ kabul eder, yoksayar).
  2. **"İrsaliye no" alanı tamamen kaldırıldı** ("yazılmıyor, kalkacak") — `gkk_approvals` şemasından (yeni DB'de
     sütun hiç açılmaz; eski DB'lerde kullanılmayan ölü sütun kalır, zorla bir ALTER/migrasyon YAPILMADI — tablo
     yeni/düşük riskli), `#approvalFields`'tan, formdan ve basılan EYS.FR.006 görünümünden.
  3. **Klasörden ÖĞRENİLMİŞ tolerans** ("bu ölçü aralıkları... hammadde cinsi fieldına yazılan ile eşli... onları
     otomatik olarak aralıkları yazacak şekilde yapabilir miyiz... bir seferlik bir eşleme yapsak... düzenlenebilir
     olsunlar"): "Klasörden kalite raporu eşle…" (`gkk-folder.js`, PDF eşlemesinin AYNI buton/klasörü — yeni bir
     paralel ekran AÇILMADI) artık aynı klasördeki **.xlsx EYS.FR.006 dosyalarını da** tarar. Dosya eşlemesi
     PDF'lerle AYNI yöntemle (dosya adındaki GK rapor numarası → `gkk_reports` kaydı, `findGkNoIn`) — "material"
     (hammadde cinsi) sayfanın İÇİNDEN okunmaz, eşleşen kaydın KENDİ `material` alanından gelir (sayfa içindeki
     bir hücre konumu tahmin etmeye gerek kalmaz). `gkk-tolerance.js#parseGkkReportSheet(rows)`: gerçek 4 örnek
     dosyada (önceki oturumda) empirik olarak doğrulanmış sabit yerleşimi okur ("KONTROL KRİTERLERİ" metnini
     taşıyan satır ÇAPA, NO=1 çapa+2, NO=2 çapa+3; sütunlar 0=NO,1=kriter,3=istenen değer,4=istenen tolerans
     — `parseToleransText`: "±0,2" simetrik, "+0 -0,3" ayrı işaretli, boş/"--" → ikisi de null —,5=en düşük,
     6=en yüksek,7=cihaz,8=sonuç,9=açıklama). Yeni tablo **`gkk_learned_tolerance`** (`material_key` PRIMARY KEY,
     `quality-db.js`); `suggestCriteria(materialText, boruCubuk, learned)`'e üçüncü, isteğe bağlı parametre —
     öğrenilen tolerans (varsa) EYS.TL.001 tablosundan hesaplanana ÖNCELİKLİDİR, **yalnız tolerans (alt/üst)
     değişir, İSTENEN DEĞER (nominal) her zaman hammadde metninden gelir** (o belirsiz değil, öğrenmeye gerek yok).
     **PDF eşlemesinden FARKLI: tek seferlik DEĞİL, HER taramada tazelenir** (upsert) — Excel dosyası düzeltilip
     klasöre tekrar konursa bir dahaki taramada güncel değer öğrenilir. Eski **`.xls` (OLE2) dosyaları projenin
     bağımsız `.xlsx` okuyucusuyla (xlsx-read.js) HİÇ OKUNAMAZ** — tarama onları hiç açmaya çalışmaz, yalnız
     "eski biçim, atlandı" diye bilgi amaçlı sayar. `suggestGkkApproval` yanıtına `learnedFrom` (kaynak dosya adı,
     yoksa `null`) eklendi; `openGkkApprovalDialog` (dashboard) bunu bir ipucu satırıyla gösterir ("… dosyasında
     daha önce gerçekte kullanılmış toleranstan önerildi") — **öneri HER ZAMAN elle değiştirilebilir kalır**,
     kullanıcının "düzenlenebilir olsunlar" isteği bozulmadı.
  4. **PDF damgalama** ("bu rapor onaylanınca o yüklenen pdfnin üst kısmına kontrol edildi yazısını da gk
     numarasını yazabilir miyiz ilk sayfanın en üst kısmına... sol üstte olacak en üst"): `saveGkkApproval`
     kabul/şartlı kabul ile kaydedilince, o rapor numarasına bağlı **henüz damgalanmamış** kalite raporu PDF'lerinin
     **sayfa 1'ine** "Kontrol edildi" + GK numarasını SOL ÜST köşeye damgalar (`backend/pdf-merge.js#stampFirstPage`,
     yeni — `mergePdfs`'in SAYFA-KOPYALAMA desenini kullanır, orijinal içerik akışı HİÇ değiştirilmez/yeniden
     sıkıştırılmaz: damga yalnız `/Contents` dizisinin SONUNA eklenen YENİ bir akıştır). Standart Helvetica-Bold +
     WinAnsiEncoding (metin bilerek yalnız ASCII: "Kontrol edildi" + GK numarası, Türkçe'ye özgü harf yok;
     `wo-form-pdf.js`'teki Differences tablosu GEREKMEDİ) — yine de olası Türkçe karakter sessizce '?' olur,
     patlamaz. Sayfanın `/Resources/Font` alt sözlüğüne YENİ bir font girdisi (çakışmayan bir anahtarla, ör.
     `/GkkStamp`) eklenir; orijinal font/kaynaklar (varsa indirect/Ref olsalar bile) AYNEN korunur — bir yer
     tutucu (Symbol) tekniğiyle Writer'ın genel `copy()`/Ref-çevirme mekanizması bozulmadan kullanıldı (detaylı
     gerekçe kod yorumunda). **Bir kez damgalanır**: `gkk_files.stamped` bayrağı (yeni sütun, eski DB'ye
     `ALTER TABLE ADD COLUMN` ile eklenir) — tekrar "Onayı düzenle" ile kaydetmek dosyayı İKİNCİ KEZ damgalamaz
     (dosya bayt bayt AYNI kalır). Damgalama BAŞARISIZ olsa bile (bozuk/özel bir PDF) onay kaydı etkilenmez
     (try/catch; dosya bir sonraki onayda yeniden denenir). RET edilince damgalanmaz.
  - **Dosyalar:** `gkk-tolerance.js` (`parseToleransText`, `parseGkkReportSheet`, `suggestCriteria`'nın 3. parametresi),
    `quality-db.js` (`gkk_learned_tolerance` tablosu + CRUD, `gkk_files.stamped` + migrasyon, `gkkFilesUnstamped`/
    `gkkFileReplaceContent`, `irsaliye_no` kaldırıldı), `quality.js` (`suggestGkkApproval`→`learnedFrom`,
    `saveGkkApproval`→`#stampGkkFiles`, `#approvalFields`'tan `irsaliyeNo` kaldırıldı), `backend/pdf-merge.js`
    (`stampFirstPage`), `gkk-folder.js` (`.xlsx`/`.xls` de taranır, `#learnTolerances`, `#findReportFor` ortak
    yardımcıya çıkarıldı), `dashboard/planning-gkk.js` (İrsaliye no alanı kaldırıldı, "öğrenildi" ipucu),
    `dashboard/planning-gkk-folder.js` (tolerans öğrenme sonuçları gösterimi).
  - **Testler:** `gkk-tolerance.test.js`'e 5 yeni test (ad artık sabit, `parseToleransText` tüm biçimler,
    `parseGkkReportSheet` gerçek yerleşimle, `suggestCriteria`'nın öğrenilen tolerans önceliği + nominal'a
    dokunmaması) + `pdf-merge.test.js`'e 5 yeni test (`stampFirstPage`: orijinal içerik aynen kalır/diğer
    sayfalar etkilenmez, ortak nesneler korunur, sol üst konumlama, yeniden damgalamanın güvenli olması,
    Türkçe karakterin '?' olması + boş metnin reddi) + `quality.test.js`'e 2 yeni test (öğrenilen tolerans
    `learnedFrom` ile, kabul/ret'te damgalama + bir kez damgalama) + `gkk-folder.test.js`'e 4 yeni test
    (.xlsx öğrenme + aynı rapor nosunu paylaşan HER hammadde, .xls atlanır, her taramada tazelenme, eşleşmeyen/
    okunamayan .xlsx). `npm test` 1022/1022 yeşil.
  - **Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı UÇTAN UCA doğrulandı:** "Dış Çap Ölçüsü" etiketi ve
    İrsaliye no alanının yokluğu görsel olarak doğrulandı; gerçek bir `.xlsx` dosyası (±0,6 tolerans, tablo
    değeri ±0,2'den FARKLI) klasöre konup "Eşle" ile öğrenildi, onay ekranı GERÇEKTEN ±0,6 önerdi + "…dosyasında
    daha önce gerçekte kullanılmış toleranstan önerildi" ipucunu gösterdi; Kabul edilip kaydedilince GERÇEK
    (önceki oturumdan kalan) kalite raporu PDF'i damgalandı — indirilen dosyanın ham baytlarında "Kontrol edildi"
    ve "GK26.002" metinleri, `/Helvetica-Bold` fontu ve `Tm` konumunun (24, 807) MediaBox'ın (595×842) SOL ÜST
    köşesine karşılık geldiği doğrulandı; AYNI onayı tekrar (değişiklik yapmadan) kaydetmek dosyayı bayt bayt
    AYNI bıraktı (ikinci kez damgalanmadı). Test kaydı ve klasöre konan sentetik `.xlsx` dosyası temizlendi.
  - **DENENMEDİ:** gerçek yazıcıdan A4 baskıda damganın görünürlüğü/konumu (yalnız ham PDF baytlarıyla ve
    ekran/PDF görüntüleyicide doğrulanmadı — bu turda yalnız bayt-düzeyinde); gerçek, fabrikadaki EYS.FR.006
    .xlsx dosyalarının klasöre konup toplu öğrenilmesi (yalnız sentetik dosyayla denendi); `.xls` (eski biçim)
    gerçek bir dosyayla (yalnız rastgele baytlarla "atlandı" sayıldığı doğrulandı, gerçek eski bir Excel
    dosyasıyla değil).
- **İlk onay raporu (EYS.FR.013, sekme "İlk onay raporu"):** ilk parça üretilip ölçülünce numara alınır: `İ{yy}-{sıra, en az 3 hane}` (`İ26-1281`). Kayıt: kod, ürün kodu, GK kodu (iş emrindeki GKK rapor no), iş emri no, tarih, operatör, CNC no (`first-approval.js`).
  **Numara alma operatör + yönetici** (Tezgah başında "İlk onay numarası al", iş emrini düzenle penceresinde "Numara al…", sekmede "İş emrinden numara al…"): sunucu numarayı iş emrinin "ilk onay rapor no" alanına da yazar; o iş emri için daha önce numara verilmişse uyarır ve yalnız `again` ile yeni numara verir
  (ör. takım/ayar değişimi sonrası yeniden onay). **Elle kayıt ve düzeltme, "ilkonay" ekranına yazabilen her role açık** (2026-12-28, kullanıcı isteği); silme ve numara tabanı **yönetici**. Sıradaki numara = en büyük sıra ile taban; içeri alma tabanı `max(doluların en büyüğü, ilk boş basılı kod − 1)` yapar (kâğıtta önceden basılmış boş kodlar kayıt değildir).
  Uçlar: `GET/POST /api/planning/first-approvals` · `PUT /first-approvals/sequence` · `PUT|DELETE /first-approvals/:id`. Liste yazdırılabilir (A4 dikey).
- **Excel/CSV içeri alma:** iki kâğıt form da "CSV içeri al…" ile yüklenir; `importers.js` `detectForm` başlıklardan tanır (başlık satırı unvanın birkaç satır altında olabilir; normal başlık tanımadan ÖNCE çalışır). Biçimler `import_batches`'e `gkk` / `ilkonay` yazılır; sonuç penceresi sıradaki numarayı gösterir. Tekrar yükleme güvenli (aynı rapor no + hammadde güncellenir).
- **İş emri formu + teknik resimler TEK PDF'te (iş emri formunun arka sayfası):** yönetici "İş emrini düzenle" penceresinde PDF yükler (en çok 8 dosya × 20 MB; şifreli PDF reddedilir). **Satıra basınca (ya da "Formu aç") açılan pencere tek bir PDF gösterir: ön sayfa = iş emri formu, arka sayfalar = teknik resimler** (`planning-wo-form.js`, `<iframe>`; sunucu `application/pdf` + `X-Frame-Options: SAMEORIGIN`).
  **Form artık sunucuda PDF olarak üretilir** (`backend/planning/wo-form-pdf.js`: kâğıt formun düzeni, A4, bağımlılıksız; standart Helvetica, Ğ ğ Ş ş İ ı için kodlamaya Differences eklenir = iText "Cp1254" yöntemi; el ile yazılanlar boş, vardiya adetleri telemetriden dolar) ve `Planning.workOrderPrintPdf` resimlerle birleştirir.
  **Neden:** tarayıcı sayfaya gömülü PDF'i `window.print()` ile basmıyordu (eski HTML formda "Yazdır" yalnız ön sayfayı basıyordu, resimler ayrıydı); tek dosya olunca form + resimler **tek yazdırma işinde** çıkar (çift taraflı baskı uygun) ve görünen = basılan. **"Yazdır" düğmesi** PDF görüntüleyicisinin kendi yazdırmasını çağırır (`iframe.contentWindow.print()`; izin vermezse PDF yeni sekmede açılır), "Yeni sekmede aç" ve görüntüleyicinin kendi yazıcı simgesi de vardır.
  Birleştirme bağımlılıksız yazıldı (`backend/pdf-merge.js`: xref tablosu/akışı, nesne akışları, yüklem (predictor) sıkıştırması, bozuk dosyada yeniden kurma; **ekler sırayla art arda eklenir, tek sayfaya dizilmez**; `/Annots` (bağlantı/açıklama) atılır). Depolama içerik adresli (`drawing_files` SHA-256 BLOB, `wo_drawings` bağlantı; aynı dosya tek kez saklanır).
  **Aynı ürünün sonraki iş emri çizimleri otomatik devralır.** İş emri geçmişine "teknik resim eklendi/kaldırıldı" yazılır.
  Uçlar: `GET /api/planning/work-orders/:no/print.pdf` (**form + resimler**, izleyici/operatör dahil herkes) · `GET .../drawings.pdf` (yalnız resimler) · `POST /work-orders/:no/drawings?name=` (gövde = ham PDF, yönetici) · `DELETE /work-orders/:no/drawings/:id` (yönetici). Testleri `backend/pdf-merge.test.js` (13), `backend/planning/wo-form-pdf.test.js` (7).
  **Sol üstte Alen Otomat logosu (2026-10-29, kullanıcı isteği):** `backend/planning/assets/alen-logo.png` (düz RGB, 8 bit, interlacesiz PNG; kullanıcının verdiği görselden beyaz zemine düzleştirilip 700×271'e küçültülerek üretildi — üretim betiği depoya girmedi, yalnız çıktı PNG). `wo-form-pdf.js` bunu PNG'nin kendi IDAT baytlarını (zlib akışı) hiç açıp yeniden sıkıştırmadan Image XObject olarak gömer (PDF'in Predictor 15'i PNG satır-öngörücüsüyle birebir örtüştüğü için ek bir görüntü kütüphanesi gerekmedi, "sıfır bağımlılık" kuralı korundu). Logo "İŞ EMRİ" başlığının solunda (90 pt genişlik, orana göre yükseklik); dosya okunamazsa (ör. paket eksik kopyalarsa) sessizce logosuz eski düzene döner, form basımını bozmaz. `backend/pdf-merge.js` (form+resim birleştirme) Image XObject içeren PDF'i sorunsuz işliyor (testlerle doğrulandı). **Gerçek yazıcıdan baskıda logo netliği/konumu henüz denenmedi** (yalnız ekran/PDF görüntüleyicide, bkz. §10).
- **Ölçü satırları ürüne göre değişir ve kalıcıdır:** her ürünün ölçü SAYISI farklıdır (biri 3, biri 5; 0–10). Plan **ürün kartında kalıcı** durur (`products.measure_plan`, "Ürün kartları › Ölçü satırlarını tanımla / düzenle…", `PUT /api/planning/products/:kod/measure-plan`, yönetici);
  yeni iş emri **ürün planı ile aynı ürünün son iş emri planından hangisi daha yeni DÜZENLENDIYSE onu** kopyalar. İş emrinde "Ölçü satırlarını tanımla…" (yönetici/operatör) iş emrine kaydeder; yönetici "Ürün kartına da kaydet" ile kalıcı yapar (`PUT .../measure-plan {rows, saveToProduct}`, `saveToProduct` yalnız yönetici).
  **Ölçü föyü yalnız tanımlı satırları basar** (3 ölçü → 3 satır; hiç tanımlı değilse kâğıttaki gibi 10 boş satır).
- **Ölçü raporları (sekme "Ölçü raporları", herkes görür):** ölçümü olan iş emirleri (ölçü sayısı, sütun sayısı, tolerans dışı sütun, karta bağlanmamış "kart bekleyen" sütun), **"Tüm ölçümler"** iş emrinin tüm saatlik ölçümlerini tek raporda açar (A4 yatay, kalite kontrole ve paketlemeye giden rapor; üstte hangi kartta kaç sütun olduğu),
  her ürün tanıtım kartı kendi föyünü açar. Ölçümler `measurements` tablosunda kalıcıdır (iş emrine bağlı). Uçlar: `GET /api/planning/measure-reports?q=` · `GET /work-orders/:no/measure-report` · `GET /crates/:id/sheet`.
- **İş emirleri ekranı:** satıra basınca FORM açılır, "Form" düğmesinin yerine **"Düzenle"** vardır (form penceresinde de "Düzenle…" var); izleyicide ve operatörde yeni/başlat/bitir/düzenle yok (yalnız liste + form).
- **Tezgah başında "İş emri formu" düğmesi** (üretimdeki iş emri kartında, bekleyen iş emirlerinde "Form", son biten iş emrinde): herkes (izleyici, operatör, yönetici) formu + resimleri açar ve basar.
- **Dosyalar:** `backend/pdf-merge.js`, `backend/planning/wo-form-pdf.js` (iş emri formu PDF'i), `backend/planning/{errors,gkk,gkk-tolerance,first-approval,quality-db,quality}.js` (`Quality`: GKK + GKK kalite kontrol onayı (EYS.FR.006, dijital, tolerans hesabı `gkk-tolerance.js`'te) + ilk onay + resim; `Planning.quality`) ; `dashboard/planning-{gkk,approvals,drawings,reports,tabs}.js`; `planning-common.js` (rol yardımcıları `planningRole/isViewer/isAdminRole`, `printModal`, `openListPrint`). Yeni dashboard dosyaları `server.js` `STATIC_FILES`'ta.
  Veritabanı: `planlama.db` yeni tablolar `gkk_reports`, `first_approvals`, `counters`, `drawing_files`, `wo_drawings` ve `products.measure_plan(_at)` (eski veritabanları açılışta genişler). **Yedeklenmesi gerekenler artık bu tabloları da içerir (`planlama.db`).**
- **Doğrulama:** `npm test` 377 test (yeni: `gkk.test.js` 8, `quality.test.js` 11, `pdf-merge.test.js` 13, `wo-form-pdf.test.js` 7; `policy`/`e2e`/`apps` testleri izleyici ve operatör sınırlarıyla güncellendi). Girişli demo'da (yönetici/izleyici/operatör hesapları; kullanıcının iki Excel formu + sentetik resim PDF'leri) tarayıcıda denendi: form + arka sayfa birleşik PDF, GKK seçimi
  (`HM614.AA24.00XYU13.00` → `AA24 X 13 - PB3` tam eşleşme) ve kaydı, ilk onay numarası alma (operatör), ürün ve iş emri ölçü planı (3/4/5 ölçü), ölçü raporu (tolerans dışı işareti), liste yazdırma önizlemesi, izleyici/operatör düğme ve uç sınırları.
  **DENENMEDİ:** gerçek yazıcıdan baskı (A4 dikey GKK/ilk onay listesi ve **form + resimler tek iş**, A4 yatay ölçü raporu/föy); form PDF'inin düzeni elle çizilmiş bir PDF'tir (Chrome PDF görüntüleyicisinde açıldığı ve metin çıkarımı Türkçe karakterleri doğru verdiği sınandı, kâğıt formla yan yana karşılaştırılmadı); fabrikanın gerçek (CAD çıktısı) teknik resim PDF'leri (birleştirici sentetik ve yapı çeşitleriyle sınandı: şifreli/bozuk dosya reddi var); gerçek kurulumda ve gerçek izleyici/Tailscale oturumuyla; GKK eşleme kuralları yalnız verilen kayıt listesiyle (başka alaşım/şekil çıkarsa eşleşmez, elle aranır).
- **Sınırlar:** GKK kaydı ile fiili hammadde lotu otomatik eşlenmez (öneri; usta seçer); ilk onay numarası bir insan eylemidir (ölçüm sonucuna bağlı değil); resimler sıralı eklenir (sayfa düzeni/küçültme yok); kontrol sıklığı hatırlatması yok.

**Kartta yıkama / kurutma / tavlama işaretleri (0.17.1, 2026-10-14, kullanıcı isteği):** ürün tanıtım kartında üç işlem satırı vardır; her satırın iki kutusu: **YIKAMA** (☐ Yıkamaya gidecek · ☐ Yıkandı), **KURUTMA** (☐ Kurutmaya gidecek · ☐ Kurutuldu), **TAVLAMA** (☐ Tavlamaya gidecek · ☐ Tavlandı).
- **Kartı basarken usta tikler:** "Ürün tanıtım kartı bas" penceresinde ("Kartta işaretlenecek işlemler", büyük dokunmatik kutular) tikler, aşağıdaki kart önizlemesi anında güncellenir, "Kartı oluştur ve yazdır" ile kasa kaydına yazılır ve kartta basılır (işaretli kutuda ✓, boş kutu çerçeveli: siyah-beyaz baskıda da ayırt edilir).
  Kutular bağımsızdır (biri diğerini zorlamaz); aynı işlem için ikisi birden işaretliyse pencere yalnız uyarır ("doğru mu?"), engellemez. **Varsayılan her kartta işaretsiz** (önceki karttan devralınmaz: yanlış "yıkandı" basılmasın); işaret verilmezse hiçbiri işaretli değil.
- **Saklama:** `crates` tablosunda 6 sütun (`wash_to/wash_done/dry_to/dry_done/anneal_to/anneal_done`, 0/1; eski veritabanları açılışta genişler, eski kartlar işaretsiz). API: `POST /api/planning/work-orders/:no/cards {steps: {washTo, washDone, dryTo, dryDone, annealTo, annealDone}}` (boolean; bilinmeyen anahtar / boolean olmayan değer 400 ve kart numarası HARCANMAZ);
  yanıtta ve `GET /api/planning/crates[/:id]` çıktısında `steps`. İşaretler kartın yeniden basımında aynen çıkar; iş emri geçmişindeki "kart basıldı" kaydına da yazılır. **Kartı bastıktan sonra işaret değiştirilemez** (kâğıt basıldı): yanlışsa kart iptal edilip yenisi basılır.
- **Görünürlük:** iş emri ayrıntısındaki "Ürün tanıtım kartları" tablosunda ve Paketleme listesinde "İşlem" sütunu (ör. "Yıkamaya gidecek · Kurutuldu"): paketleme hangi kasanın nereye gideceğini görür.
- **Dosyalar:** `backend/planning/card-steps.js` (tanım, doğrulama, metin; **tek tanım**), `dashboard/planning-card.js` (aynı liste; `card-steps.test.js` eşitliği sınar), `planning-db.js` (sütunlar + geçiş), `planning.js` `issueCard`. Testi `backend/planning/card-steps.test.js` (7).
- **Sınırlar / DENENMEDİ:** gerçek yazıcıdan A5 baskı ve kutuların kâğıt kartla yan yana karşılaştırması yapılmadı (yalnız ekranda önizleme); "yapıldı" kutusu için kasa sonradan hangi aşamada olduğu izlenmez (işaret kart basılırkenki durumdur); işlem yerine gönderme/dönüş zamanı ya da firma bilgisi tutulmaz.

**Fabrika (operatör) hesabında Program eşleme (0.17.2, 2026-10-14, kullanıcı isteği):** operatör "Program eşleme" sekmesini görür ve **kullanır**: tornalarda parça üretmiş programları görür, önerileri onaylar, ürünü kendisi seçer, eşlemeyi kaldırır ve "stok koduyla birebir tutan önerileri onayla" der (ustalar hangi programın hangi ürünü ürettiğini bilir).
- **Sunucuda** (`policy.js` `OPERATOR_PLANNING`, tek yerde): `GET /api/planning/programs`, `PUT|DELETE /programs/map`, `POST /programs/confirm-exact` ve yeni **dar ürün araması** `GET /api/planning/programs/product-search?q=&limit=` (yanıt yalnız `{stockCode, name, customerCode}`: ürün kartı, ağırlık, hammadde YOK). Operatör **ürün kartı listesine (`GET /products`) ve siparişlere hâlâ erişemez**; izleyici (viewer) program eşlemeyi hiç görmez.
  Ürün seçme penceresi (`planning-programs.js`) yönetici için de bu dar aramayı kullanır. Eşleme adedi belirlemez (yalnız iş emri ve raporlarda doğru ürünü gösterir, program çapraz denetimi); yanlış eşleme "Kaldır" ile geri alınır.
- **Sınırlar:** operatör eşlemeyi kimin yaptığını ayırt ettirmez (ortak hesap; kayıtta hesap adı `fabrika` görünür); ürün kartı yoksa operatör kart açamaz, yöneticiye bildirir.
- **Program eşlemede artık program KÜTÜPHANESİ'ndeki programlar da görünür, tornada hiç çalışmasa da (2026-10-29, kullanıcı isteği):** önceden liste yalnız `listSeenPrograms()` (telemetride ÜRETİLMİŞ parçası olan programlar) + zaten eşlenmiş programlardan geliyordu — toplu gönderilen 500 program gibi, tezgaha YENİ gönderilmiş ama henüz panelden seçilip çalıştırılmamış bir program listede hiç görünmüyordu, eşleme üretimi BEKLEMEK zorundaydı. `Planning` artık `listLibraryPrograms` de alıyor (`server.js`: `() => library.db.listPrograms().map(p => p.name)` — program kütüphanesi, `backend/programs/`, hâlâ import EDİLMİYOR, yalnız isim listesi enjekte ediliyor, telemetri/planlama ayrımı bozulmadı). `planning.js` `listPrograms()`: önce `listSeenPrograms()` ile doldurulur (zengin veri: parça sayısı, tezgah, son görülme), sonra yalnız kütüphanede olup telemetride HİÇ görülmemiş adlar `parts:0, machines:[], seen:false` ile eklenir (aynı ad iki kaynaktan gelirse telemetri verisi KORUNUR, tekrar satır açılmaz — `programKey` ile katlanır). Testi `backend/planning/planning.test.js` (yeni test: aynı/farklı programın iki kaynaktan gelmesi, beklemeden eşleme). **Bu makinede `library.db` boş olduğu için gerçek kütüphane verisiyle görsel doğrulama yapılmadı** (yalnız ekranın hatasız yüklendiği ve mevcut 59 telemetri-kaynaklı programın etkilenmediği doğrulandı); gerçek toplu gönderim sonrası (kütüphanede çok sayıda program olduğunda) denenmeli.

**Kartta "ÜRÜN RET" tiki — ret edilen kasa paketlemeye gitmez (0.17.3, 2026-10-14, kullanıcı isteği):** kartta tek bir kutu: **ÜRÜN RET** ("Ürün ret edildi (paketlemeye gitmez)"). Ürün ret edildiyse kasa paketlemeye gitmez; duruma göre tekrar işleme ayrılır ya da hurdaya gider (bu karar ve takip sistemde YOK, kâğıtta/fabrikada).
  (Önce kartın altına el yazısı ret / yeniden işlem blokları eklenmişti; kullanıcı "yalnız ret tiki olsun" dedi, bloklar kaldırıldı.)
- **Kartı basarken usta tikler** ("Kartta işaretlenecekler" bölümünde yıkama/kurutma/tavlama kutularının altında); tiklenince pencere "bu kasa paketlemeye gitmeyecek" diye uyarır, kartta kutu ✓ olur ve satır belirginleşir (siyah-beyazda da okunur). Varsayılan ret DEĞİL.
- **Sistemde:** `crates.reject` (0/1; eski veritabanları açılışta genişler, eski kartlar ret değil). Kasa durumu **`ret`** olur (`açık → kapalı (paketleme bekliyor) → paketlendi`; `iptal`; yeni `ret`): ret kasa **Paketleme "bekleyenler" listesine düşmez**, tezgah başındaki "paketleme bekleyen kasa" sayısına girmez, `packCrate` 409 `rejected` ile reddeder,
  Paketleme ekranında ayrı **"Ret edilenler"** süzgeci ve "RET · paketlemeye gitmez" yazısı vardır; iş emri ayrıntısındaki kartlar tablosunda durum rozeti "ret: paketlemeye gitmez", özet satırında "N kasa RET" (`totals.rejected`, `rejectedCounted`). Yanlış tiklenen ret kart **iptal edilir** (paketlenmediği için) ve yenisi basılır.
  API: `POST /api/planning/work-orders/:no/cards {reject: true}` (boolean; başka tür 400 ve kart numarası harcanmaz); `GET /api/planning/crates?state=ret|kapali` (`kapali` artık ret olanları HARİÇ tutar). İş emri geçmişine "ÜRÜN RET (paketlemeye gitmez)" yazılır.
- **Dosyalar:** `backend/planning/card-steps.js` `parseReject`, `planning-db.js` (sütun, durum, süzgeç), `planning.js` (`issueCard`, `packCrate`, toplamlar), `dashboard/planning-card.js` (`rejectRow`, kutu, rozet), `planning-packing.js` (süzgeç). Testi `card-steps.test.js` (9).
- **Sınırlar / DENENMEDİ:** ret kararı kart BASILIRKEN verilir; kart basıldıktan sonra kasa ret çıkarsa (kalite kontrolde) bu işaretlenemez: kart iptal edilip yenisi basılır (ya da ileride "ret olarak işaretle" düğmesi eklenir; yapılmadı); ret kasanın tekrar işleme/hurda kararı, adam-saat, sağlam/hurda miktarı sistemde izlenmez (ret/hurda sistemde tutulmaz kararı); gerçek yazıcıdan A5 baskı denenmedi.

**Kasalar ekranında kart no ile arama — "RET'li kart kayboluyor" sanılan gerçek olay (2026-12-07, kullanıcı fabrika PC'sinden: "yazıcıdan ürün tanıtım kartı basarken 4-5 tane çıkarıyorlar, Paketlemede gözüküyor ama yok diyor"):**
kullanıcının ilk teşhisi ("mobilde Safari'nin kendi paylaş/yazdır akışı, çıktı sayısını bozuyor") YANLIŞTI: iki netleştirme sorusuyla (AskUserQuestion) doğrulandı — 4-5 çıktının HEPSİNDE **AYNI** kart numarası vardı (yani `issueCard()` yalnız BİR kayıt açmıştı, tekrar tekrar basılan/yeniden yazdırılan hep AYNI karttı — "Yeniden yazdır" düğmesi zaten yeni kayıt AÇMIYOR) ve asıl semptom **"Paketleme listesinde kart no bulunamıyor"** idi. Gerçek kök neden: kart **ÜRÜN RET tikli** basılmış (kazayla ya da bilerek) ve bu — yukarıdaki bölümde belgelenen, DOĞRU çalışan bir tasarım gereği — varsayılan "Paketleme bekleyenler" (`kapali`) görünümünde HİÇ görünmüyor, yalnız ayrı "Ret edilenler" sekmesinde duruyordu; usta bu sekmeyi bilmediği/aramadığı için kart "kayboldu" sanılıyordu.
- **Düzeltme: kart no ile arama, DURUM SÜZGECİNİ YOK SAYAR.** Kasalar ekranına yeni bir arama kutusu eklendi (`"Kart no ile ara (K000012 ya da 12 - her durumda bulur, ret/iptal dahil)…"`): rakam dışındaki her şeyi (harf, boşluk, `K` öneki) yok sayıp kalan rakamı `c.seq`'e TAM eşler ve bulunca **durum ne olursa olsun** (ret/iptal dahil) gösterir — operatör elindeki fiziksel karttaki numarayla, hangi sekmede olduğuna bakmadan arayabilir. Arama doluyken durum düğmeleri (Paketleme bekleyenler/Paketlenenler/Ret edilenler/Hepsi) devre dışı kalır (ikisi birbirini ezmesin); arama temizlenince normal filtreli görünüme döner. Rakamsız bir arama metni (ör. yanlışlıkla yazı girilmesi) hiçbir şeyi YANLIŞLIKLA filtrelemez, normal (durum bazlı) listeye düşer.
- **Dosyalar:** `backend/planning/planning-db.js` (`listCrates`: yeni `q` parametresi, doluysa `seqSearch` TAM eşleşmesi durum koşullarının YERİNE geçer), `backend/planning/routes.js` (`GET /api/planning/crates` ucuna `q` eklendi), `dashboard/planning-packing.js` (arama kutusu, debounce, durum düğmelerini devre dışı bırakma, "durumdan bağımsız arama" mesajı). `backend/planning/planning.js#listCrates` zaten tüm query nesnesini filtresiz `this.db.listCrates`'e geçirdiği için orada değişiklik GEREKMEDİ.
- **Testi:** `backend/planning/crates.test.js`'e yeni test (RET'li kartın `kapali` listesinde 0 sonuç verdiği ama `K000001`/`000001`/`1`/boşluklu varyasyonların hepsinin AYNI kartı — durumdan bağımsız — bulduğu, olmayan kart no'nun 0 sonuç verdiği, rakamsız metnin hiçbir şeyi filtrelemediği) + HTTP testine `q` parametresinin durum filtresini ezdiğini doğrulayan bir assertion. `npm test` 1030/1030 yeşil.
- **Tarayıcıda, GERÇEK sunucuya (bu makinenin dev veritabanı) karşı, bulgunun KENDİSİ yeniden üretilerek uçtan uca doğrulandı:** gerçek bir iş emri (2026001204, CNC-03) açılıp başlatıldı, `reject:true` ile bir kart basıldı (`K000012`) — tam kullanıcının anlattığı senaryo (kart gerçekten var, "Paketleme bekleyenler"de HİÇ görünmüyor: liste K000002…K000011'de duruyor, K000012 yok) — sonra arama kutusuna "K000012" yazılınca kart **durum süzgecinden bağımsız** bulundu ("1 kasa bulundu (durumdan bağımsız arama)", `RET · paketlemeye gitmez` rozetiyle, "İptal…" düğmesi erişilebilir). Test iş emri `cancelWorkOrder` ile temizlendi (iş emrinde silme ucu yok).
- **DENENMEDİ:** fabrika PC'sinde gerçek kullanım (ustanın elindeki fiziksel kartın numarasını bu kutuya yazıp bulması); mobil/Safari'nin print-paylaşım akışının KENDİSİ (bkz. §6 "Mobilde otomatik yazdırma") hâlâ ayrıca kusursuz değil — bu düzeltme yalnız "kart kayboldu" korkusunu giderir, çoklu fiziksel çıktı üretme alışkanlığının kök nedenini (ustaların kartı doğrudan uygulamadan değil Safari paylaş menüsünden basması) değiştirmez.

**Kurulumda kapalı bölümler — Paketleme ve Hammadde (0.18.0, 2026-10-15, kullanıcı kararı; VARSAYILAN 2026-11-02'de DEĞİŞTİ):** bu mekanizma bir bölümü kurulumda tamamen kapatabilir (hiç kimse, yönetici dahil, görmez) — ama
**kullanıcı bunu defalarca (2026-11-02'de bir kez daha) açıkça belirtti: Planlama'da yönetici için HİÇBİR bölüm kapalı kurulmamalı.** `installer/build-installer.ps1`'in `-KapaliBolumler` parametresi artık **varsayılan olarak `@()` (hepsi açık)** — eskiden varsayılan `paketleme, hammadde` idi, bu YANLIŞTI ve değiştirildi.
**Bir installer üretirken `-KapaliBolumler` parametresini ELLE `paketleme`/`hammadde` ile KAPATMA** — yalnız kullanıcı açıkça "şu bölümü kapat" derse (ayrı, bilinçli bir istisna olarak) kullanılır; "rafine edilmedi" gerekçesiyle kendiliğinden kapatma YAPMA.
- **Mekanizma:** `config/features.json` → `{"closedSections": [...]}` (`shared/features.js`: `paketleme`, `hammadde` kapatılabilir; bilinmeyen bölüm ya da yanlış yazılmış anahtar sunucuyu BAŞLATMAZ: sessizce açık kalan bir "kapalı" bölüm en kötü hata). Ortam değişkeni `FEATURES_FILE` dosyayı değiştirir (test/demo).
  Sunucu açılışta `[backend] KAPALI bölümler ...` yazar. Oturum (`GET /api/session`, yalnız giriş yapmışa) `closedSections` verir; arayüz menüyü, açılış sekmesini ve yetkisiz adres korumasını (`#/planlama/paketleme` → kendi açılış sekmesi) bundan kurar (`auth-view.js` `closedSections`, `planning-tabs.js` `tabsForRole(role, closed)`, `planning-common.js` `sectionClosed`).
- **Sunucu zorlar** (`planning/routes.js` `sectionOf`, kimlik/rol fark etmez, yönetici bile): `/api/planning/material/*` (ihtiyaç, sarfiyat, CSV, Mikro fişi + geri alma) ve `POST /api/planning/crates/:id/pack` (kesin paketleme adedi) → **403 `{code: 'section-closed', section}`**.
- **Paketleme kapalıyken ÇALIŞANLAR:** ürün tanıtım kartı basma, kartı yeniden yazdırma (Tezgah başı "Son kartı yeniden yazdır", iş emri ayrıntısında "Kart"), ölçü föyü, ÜRÜN RET, kasa listesi (`GET /crates`), iptal. Yalnız Paketleme sekmesi ve kesin adet girişi kapanır.
  Kimse kesin adet giremeyeceği için şu bilgiler gösterilmez: iş emri ayrıntısındaki kart tablosunda "Paketlenen" ve "Fark" sütunları, "N kasa paketleme bekliyor", durum rozeti "paketleme bekliyor" yerine "✓ kart basıldı"; Tezgah başı bilgi satırındaki "paketleme bekleyen kasa" sayacı. (Kartın gerçek hayattaki "kasayı paketlemeye gönderin" notu kalır: fiziksel iş akışı.)
- **Hammadde kapalıyken:** Hammadde sekmesi ve uçları kapanır; iş emri ayrıntısındaki **"Hammadde · sarfiyat" bilgi paneli KALIR** (hammadde, adet, sarfiyat kg, çubuk, beklenen talaş: kullanıcı "bilgi olarak iyi" dedi) ama **"Mikro sarfiyat fişi" kutusu gösterilmez** (fiş işaretlenemeyeceği için "bekliyor" hep orada kalırdı).
- **Dosyalar / testler:** `shared/features.js`, `config/features.json`, `backend/planning/routes.js`, `backend/auth/http.js` (`sessionExtra`), `backend/server.js`; `backend/features.test.js` (8 test: dosya doğrulama, sekmeler, uçlar, **gerçek sunucu sürecinde** oturum + 403 + kart/ret/föy akışının açık kalması, hatalı dosyada başlamama). Demo/tarayıcıda yönetici ve operatör hesabıyla denendi (menü, kapalı adreslerin yönlendirilmesi, kart tablosu).
- **Denenmedi:** Setup.exe ile gerçek kurulum (paket derlenmedi); gerçek fabrika PC'sinde. **Bir bölümü sonradan kapatmak** (varsayılan artık açık): yeni kurulum (`-KapaliBolumler 'hammadde'` gibi, yalnız kullanıcı açıkça isterse) ya da kurulu PC'de dosyayı elle düzenleyip sunucuyu yeniden başlatmak.

**Telemetri ekranlarından mil devri ve Ölçümler grafikleri kaldırıldı (0.19.0, 2026-10-15, kullanıcı isteği):** Tezgah detayında (1) **"Ölçümler" bölümü** (Mil devri / İlerleme / Parça sayacı grafikleri ve "Tablo" görünümü), (2) üstteki **"İş mili ve ilerleme" kartı** (mil devri, ilerleme, mil/ilerleme override) ve ana ekrandaki her tezgah kartındaki **"Mil devri"** satırı kalktı
(kart: İlerleme · Parça · Çalışma oranı). **"CSV indir" / "Ham CSV" düğmeleri "Durum şeridi" bölümünün başlığına, zaman aralığı düğmelerinin (30 dk … 7 gün) yanına taşındı** (indirilen dosya seçili aralığı kapsar; uçlar ve CSV içeriği DEĞİŞMEDİ: mil devri CSV'de durur). Kontrolcüden gelen değerler yine toplanır ve saklanır
(`samples`, ham CSV, "Kontrolcüden gelen ham değerler"); yalnız ekranda gösterilmez. Geçmiş isteği artık yalnız durum şeridi için `maxPoints=50` ile yapılır. Kodu `dashboard/app.js` (`detailShell`, `drawHistory`), `dashboard/format.js` (`FIELD_GROUPS`). `charts.js` `lineChart` kullanılmıyor (ileride grafik istenirse durur).

**Tablet dağıtımı — ev ekranı uygulaması (PWA) (2026-10-26, kullanıcı isteği):** ustalar tableti tarayıcıdan URL yazarak değil, **ev ekranındaki bir simgeden** açsın diye (`dashboard/manifest.json`): adres çubuğu olmadan tam ekran açılır (`display: standalone`). `dashboard/index.html`'e `<link rel="manifest">`, `theme-color` (`#6C53E8`), `apple-touch-icon` meta'ları eklendi. İkonlar (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, favicon) **Alen Otomat'ın kendi logosundaki "A" + altıgen somun işareti** (fabrika sahibinin verdiği görsel, Python/Pillow ile tek seferlik kırpma/yeniden boyutlandırma — üretim betiği depoya girmedi, yalnız çıktı PNG'ler); `backend/server.js` `STATIC_FILES`'a eklendi. `start_url: "/"`: rol bazlı yönlendirme zaten kendiliğinden doğru ekrana (operatör → Tezgah başı) düşürüyor, manifest'e ayrıca bir rota gömülmedi. **Servis çalışanı (service worker) BİLEREK yok**: bu canlı telemetri uygulaması, önbelleklenmiş/bayat veri göstermek burada "çevrimdışı çalışma"dan daha tehlikeli. Tabletler yalnız **istemci**: aynı yerel ağda `http://<ofis-pc-ip>:3000` açıp "Ana ekrana ekle" yeterli, ayrıca kurulum/ajan gerekmez. **Önerilen tarif:** ortak operatör hesabıyla bir kez giriş (oturum zaten 30 gün boşta/90 gün mutlak), üstüne ücretsiz bir kiosk tarayıcı (ör. Fully Kiosk Browser) ile tableti tek bu sayfaya kilitlemek. **Denenmedi:** gerçek bir tablette (büyük dokunmatik giriş kutuları PC tarayıcısında test edildi, tablette henüz değil).

### Kimlik doğrulama (0.5.0, 2026-10-12): admin ve viewer

Dashboard ve API giriş ister (`backend/auth/`, ayrı veritabanı `data/auth.db`, bağımlılık yok). Üç rol (üçüncüsü `operator`, 0.11.0: fabrika PC'sinin ortak hesabı, bkz. yukarıdaki "T aşaması"):
- **admin** — her şey (program kütüphanesi, editör, gönderme, klasör açma, Ayarlar, kullanıcılar).
- **viewer** — YALNIZ izleme: filo, tezgah detayı, raporlar/CSV. Program kütüphanesi, Ayarlar ve tezgah detayındaki
  "Programlar" paneli arayüzden gizlenir **ve sunucu bu uçları 403 ile reddeder**. Viewer'a giden veriden tezgah
  IP/port gibi iç ağ bilgisi çıkarılır (`redactMachine`). **Planlama'da (0.17.0) yalnız OKUR:** Tezgah başı, İş emirleri (form + teknik resimler), GKK rapor no, İlk onay raporu, Ölçü raporları.
- **operator** — YALNIZ Planlama > Tezgah başı, Paketleme, İş emirleri (yalnız okur), GKK rapor no (okur), İlk onay raporu (numara alır), Ölçü raporları (okur), Program eşleme (okur + eşler): iş emri başlat/bitir (sınırlı alanlarla), duruş nedeni, kasa aç/kapat ve paketleme adedi, ölçü girişi, ilk onay numarası; izleme verisini okur (IP/port görmez).
Uzaktan (şirket dışından, Tailscale ile) girenler de aynı rol modeliyle girer; ağ kaynağına göre ayrı kısıt YOK.

- **İzin tablosu tek yerde:** `backend/auth/policy.js` `classify()`; kural **varsayılan reddet** — listede olmayan her
  `/api` yolu admin'dir. viewer'a açık olanlar: `GET /api/stream`, `/api/machines`, `/api/machines/:id[/history|spans|summary|downtimes|export.csv]`, `GET /api/production[/export.csv]` ve `/api/production/runs[.csv]` (vardiya adetleri, program geçişleri),
  `GET` planlama okumaları için `VIEWER_PLANNING` (bkz. 0.17.0), `POST /api/auth/logout|password`. `public`: statik dosyalar, `/api/session`, `/api/auth/login|setup`, `/api/health` (anonim yalnız `{ok:true}`).
  `local` (yalnız sunucu bilgisayarı): `POST /api/ingest`, `GET /api/agent/machines` — **ajan ve backend aynı bilgisayarda olmalı**
  (çok bilgisayarlı ajan için ajan anahtarı henüz YOK). "Yerel" = bağlantı loopback'ten + `Host` localhost + vekil/tünel başlığı yok
  (`X-Forwarded-For`, `CF-Connecting-IP`…; cloudflared gibi yerel vekil dış isteği yerel gösterir).
- **İlk kurulum:** hesap yokken dashboard "yönetici hesabını oluştur" ekranı gösterir; `POST /api/auth/setup` yalnız
  `localhost` üzerinden (başka bilgisayardan 403). Sonra Ayarlar > Kullanıcılar'dan viewer hesapları açılır.
- **Oturum:** çerez `cnc_sid` (HttpOnly, SameSite=Strict, HTTPS arkasında Secure); veritabanında yalnız SHA-256 özeti.
  Boşta kalma: admin 12 saat, viewer 30 gün (mutlak sınır 7 / 90 gün). Şifre scrypt. Başarısız giriş: (adres, kullanıcı) başına
  15 dk'da 5, adres başına 20 deneme → 429 + `Retry-After`. Şifre değişince/hesap silinince o kullanıcının oturumları kapanır;
  açık SSE akışları da 30 sn'de bir denetlenip kesilir. Durum değiştiren isteklerde `Origin`/`Sec-Fetch-Site` denetimi (CSRF).
  Tüm yanıtlarda `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`.
- **Denetim:** işlemi yapan kişi (`transfers.requested_by`, sürüm `created_by`) artık oturumdaki kullanıcı adıdır, istemcinin
  yazdığı "adınız" alanına güvenilmez. Giriş/çıkış/hesap olayları `audit` tablosunda (Ayarlar > Kullanıcılar'da son 15).
- **Kurtarma:** `runtime\node.exe backend\auth-cli.js listele|sifre <kullanici>|ekle <kullanici> <admin|viewer|operator>|sil <kullanici>`
  (sunucu bilgisayarında; boru ile şifre okur, terminalde gizli sorar). Son yönetici silinemez.
- **`AUTH_DISABLED=1`** her şeyi açık bırakır (herkes admin). YALNIZ geliştirme/demo: `scripts/dev.js`, `demo.js`, `demo-programlar.js`
  bunu kendisi verir; gerçek kurulumda ASLA. Başlangıçta konsola uyarı yazar, arayüzde "giriş kapalı" işareti çıkar.
- **Bilinen sınırlar:** HTTP üzerinde (ofis ağında) şifre düz metin gider (Tailscale tüneli şifreli); HTTPS için `tailscale serve` ya da vekil
  gerekir. İki adımlı doğrulama (TOTP) yok. Rol değiştirme yok (sil + yeniden aç). `auth-cli`'nin terminal (TTY) kipi elle denenmedi,
  boru kipi testli.

### Esnek rol sistemi, Fiyat çalışması, iş emrini elle bitirme (2026-10-30)

> **Bu bölüm yukarıdaki sabit 3 rol anlatımının (admin/viewer/operator) YERİNE geçer.** Yukarısı tarihsel bağlamdır;
> çelişirse bu bölüm doğrudur.

- **Roller admin tanımlı.** Yalnız `admin` sabittir (`users.is_admin=1`, her şeye erişir). Diğer her hesap `role_id` ile `roles` tablosundaki
  (`auth.db`: `name`, `grants` JSON `{ekranId: 'read'|'write'}`) bir role bağlıdır. "admin" adı rol adı olarak YASAK.
  Eski `viewer`/`operator` hesapları açılışta **bir kez** `AuthDb.#migrate` ile "İzleyici"/"Operatör" adlı özel rollere taşınır (davranış birebir aynı; artık düzenlenebilir).
- **Ekran listesi tek kaynak:** `shared/screens.js` (`SCREENS`; istemcide `dashboard/screens.js` aynası). Her ekran Kapalı/Görebilir/Yazabilir.
  **`isemirleri` ve `olcuraporlari` `writable:false`:** admin dışında kimse için ASLA yazabilir olmaz — Ayarlar'da seçenek sunulmaz,
  `createRole/updateRole` `'write'`'ı reddeder ve `policy.js`'te bu ekranlar için hiç `write` route'u kayıtlı değildir (yapısal garanti).
- **Politika:** `backend/auth/policy.js` `SCREEN_ROUTES` (method + regex → `{screen, level}`); `classify()` `public|local|admin|{screen,level}` döner.
  Kayıtsız uç → `admin` (varsayılan reddet). `createGate` (`auth/http.js`): admin her şeyi açar; aksi halde `req.user.grants[screen]` yoksa 403 "Bu ekrana erişiminiz yok.",
  `write` isteyen uçta yalnız `read` varsa 403 "yalnız görüntüleme". Alan düzeyi kısıtlar (operatörün `start` alanları, `saveToProduct`) artık `!req.user.isAdmin` ile.
- **Uçlar:** `GET/POST /api/roles`, `PUT/DELETE /api/roles/:id` (yalnız admin; kullanımda olan rol silinemez). `POST/PUT /api/users` `role` alanı = rol ADI ya da `'admin'`.
  Oturum süresi artık yalnız `isAdmin`'e göre: admin 12 saat boşta, diğerleri 30 gün (90 gün mutlak).
- **Arayüz:** Ayarlar'da "Roller" (`dashboard/roles-view.js`) + "Kullanıcılar". Sekmeler/uygulamalar `appsFor(user)` / `tabsForUser(user)` ile `grants`'tan süzülür;
  ekran içi dallanma `canWrite(id)` / `canSee(id)` (`planning-common.js`). Rol değiştirme yine yok (sil + yeniden aç).
- **Fiyat çalışması** (`backend/planning/price-studies.js`, `dashboard/planning-price.js`, tablo `price_studies`): ürün kartı açılmadan ön çalışma.
  Admin PDF yükler (`POST /api/planning/price-studies`, `drawing_files` içeriğe-adresli deposunu yeniden kullanır), `fiyat` ekranına yazabilen rol
  (usta) hammadde + süre + not doldurur (`PUT .../:id/fill`, `bekliyor → dolduruldu`). **`products` tablosuyla HİÇ bağlantısı yok** (Mikro'da yönetici elle açar). Yükleme/silme yalnız admin.
- **İş emrini elle bitirme** (`Planning.finishWorkOrderManually`, `POST work-orders/:no/finish-manual`, yalnız admin): yalnız `planlandı` iş emri, adet elle girilir,
  `üretimde` atlanıp `bitti` olur; `started_at = finished_at` (sıfır süreli pencere), `result.source = 'elle'` (+`note`), olay `elle-bitirildi`. 72 saat sınırı YOK.
  Üretim panelinde "elle girildi" rozeti çıkar. **Verimlilik raporu etkilenmez:** `efficiencyReport` sıfır uzunluklu pencereyi (`e <= s`) atlar. "Üretime geri al" `planlandı`ya döner (testli).
- **Tezgahı düzelt** (`Planning.reassignMachine`, `POST work-orders/:no/reassign-machine`, yalnız admin): yanlış tezgahta başlatılmış (`üretimde`) iş emrini taşır;
  eski tezgahta sayılan adet KAYBOLUR (uyarı gösterilir), açık kasa otomatik kapanır, yeni tezgahta sayım şimdiden başlar. `planlandı` iken tezgah normal "Düzenle"den değişir.
- **Doğrulanmadı:** Fiyat çalışması doldurma formu tarayıcıda hiç denenmedi. Tablet PDF kaydırma düzeltmesi (`toolbar=0&navpanes=0` kaldırıldı, `.modal-body` taşması kapatıldı) fiziksel tablette denenmedi.
  **"İş emrini bitir…"/"Tezgahı düzelt…" ve aşağıdaki güvenlik düzeltmesi 2026-11-02'de izole bir test ortamında (gerçek sunucuya karşı) tarayıcıda uçtan uca denendi**, bkz. hemen altındaki madde.

**Güvenlik düzeltmesi — "Tezgahı düzelt" admin-only DEĞİLDİ (2026-11-02, kod incelemesinde bulundu ve düzeltildi):** yukarıdaki "yalnız admin" iddiası ilk sürümde YANLIŞTI: `backend/auth/policy.js`'teki `SCREEN_ROUTES`, `reassign-machine`'i `start`/`finish` ile aynı `tezgahbasi:'write'` grubuna koymuştu (kardeş özellik
`finishWorkOrderManually` doğru şekilde kayıtsız bırakılıp admin'e düşerken, bu uç için o adım unutulmuştu). Sonuç: göçle gelen "Operatör" rolü (ortak fabrika hesabı) ya da `tezgahbasi: yazabilir` verilen her özel rol, üretimdeki bir iş emrini doğrudan `POST .../reassign-machine` ile başka tezgaha taşıyabiliyordu — eski
tezgahta sayılan üretim sessizce sıfırlanıyor, açık kasa otomatik kapanıyor, yalnız bir uyarı metni dönüyordu (işlem engellenmiyordu). **Düzeltme:** `reassign-machine` `SCREEN_ROUTES`'tan çıkarıldı (artık `finish-manual` gibi kayıtsız → admin'e düşüyor); `dashboard/planning-shop.js`'teki "Tezgahı düzelt…" düğmesi de
`isAdminRole()` ile ek olarak gizlendi (savunma derinliği; sunucu zaten reddeder). **Gerçek sunucuya karşı tarayıcıda doğrulandı:** `tezgahbasi:yazabilir` olan bir rolle (İmalat) giriş yapılıp `POST .../reassign-machine` çağrıldığında `403 "Bu işlem için yönetici yetkisi gerekir."` döndüğü ve düğmenin arayüzden kaybolduğu
görüldü; admin girişinde her ikisi de çalışmaya devam ediyor. Testi `backend/auth/policy.test.js` (route artık `admin` sınıflanıyor).

**Aynı incelemede bulunan diğer düzeltmeler (2026-11-02, kod incelemesi → düzeltme):**
- **Rol adı Türkçe katlaması NBSP'yi atlıyordu** (`backend/auth/auth-db.js` `foldKey`): `backend/planning/normalize.js`'teki `foldTr`'nin kopyasıydı ama Excel/Word'den yapıştırılan görünmez genişletilmiş boşluğu (U+00A0) önce normal boşlukla değiştiren adımı atlıyordu — hex dump ile doğrulandı. Artık aynı adımı yapıyor;
  testi `backend/auth/auth.test.js` ("...NBSP...").
- **`MIGRATED_ROLE_GRANTS`** (göçten gelen İzleyici/Operatör rollerinin yetkileri) artık DONDURULMUŞ bir tarihsel kayıt olarak işaretlendi (yorum eklendi): bu değerler artık silinmiş olan eski `VIEWER_PLANNING`/`OPERATOR_PLANNING` dizilerinden o gün elle çıkarıldı, SCREEN_ROUTES ileride değişse de GÜNCELLENMEMELİ (göçün
  anlamı o günkü davranışı dondurmak, bugünküyle eşleşmek değil).
- **`VIEWER_READ`** (`/api/stream`, `/api/machines`, `/api/production*`, `/api/planning/summary`): giriş yapmış HERKESE açık, rolün `telemetri` ekran yetkisine BAKMAZ — bu BİLİNÇLİ (eski "viewer" davranışıyla geriye dönük uyumluluk, kod yorumunda zaten vardı) ama yeni esnek rol sisteminin "her ekran kendi kutusu, Kapalı
  gerçekten kapalı" modeliyle çelişiyor gibi görünebilir: bir role `telemetri` hiç verilmese de (Ayarlar'da "Kapalı") o hesap `/api/machines`'i doğrudan çağırarak tam filo verisini okuyabilir (yalnız arayüzdeki Telemetri uygulama kutusu gizlenir). **Davranış DEĞİŞTİRİLMEDİ** (göçle gelen Operatör rolünün belgelenmiş
  "izleme verisini okuyabilir" yeteneğini kırma riski vardı) — yalnız burada ve kodda netçe belgelendi. Daha sıkı bir davranış isteniyorsa (telemetri grant'ı şart koşmak) ayrıca istenmeli.
- **Göç sonrası dar alan kısıtlarındaki metin hâlâ "Operatör" diyordu** (`routes.js`, ör. "Operatör bu alanları değiştiremez...", "Operatör yalnız bir iş emrinden ilk onay numarası alabilir"): kontrol artık `!isAdmin` (göçten gelen Operatör'e özel değil, admin-dışı HER rolü bağlıyor) ama hata metni eski rol adını
  söylüyordu. Metinler role-nötr hale getirildi ("Bu alanları yalnız yönetici değiştirebilir...", "Yalnız yönetici elle kayıt girebilir...").
- **`text()`/`number()` doğrulayıcıları** `price-studies.js`/`quality.js`/`planning.js`'te birebir üç kopyaydı → `backend/planning/fields.js` (yeni dosya) tek kaynağa taşındı, üçü de oradan import ediyor.
- **`listUsers()`** (`backend/auth/auth.js`) ve `auth-cli.js listele` her kullanıcı için ayrı `getRole()` sorgusu yapıyordu (N+1) → tek seferde rol haritası kuruluyor.
- **`shared/screens.js`'teki `sanitizeGrants`** hiç çağrılmayan ölü kod olduğu doğrulanıp (repo genelinde sıfır çağıran) silindi.
- Hepsi `npm test` ile doğrulandı; dördü (reassign-machine admin kapısı, ölçüm cihazı, kart İLK ONAY NO, o günkü ilk sürüm "numune kartı") ayrıca izole bir test ortamında gerçek sunucuya karşı tarayıcıda uçtan uca denendi.

### Numune Takip (EYS.FR.012 "Numune Talep / Takip Formu") — 2026-11-02, kullanıcı isteği

Kâğıt formun (fotoğrafla verildi) dijital karşılığı: müşteriye numune üretilip gönderilmesi ve müşteriden e-posta ile gelen
onay/ret kararının takibi. İş emirleri ekranıyla aynı desen — liste + "Yeni … aç" + satırdan "Düzenle" — ama kendi, bağımsız
bir kayıttır: **`products` tablosuyla HİÇ bağlanmaz** (ürün kartı henüz hiç olmayabilir; Alen/müşteri ürün kodu serbest metin,
Fiyat çalışması'yla aynı ilke). Aynı gün daha önce eklenen "numune kartı" (ilk onay sonrası ayrı kart önizlemesi) bu ekranla
**değiştirildiği için KALDIRILDI** (bkz. yukarıdaki not).

- **Kâğıt formun hatası düzeltildi:** formda "KALİTE KONTROL RAPOR NO" yazan alan aslında **GKK rapor no**'dur (kullanıcı
  teyidi) — ekranda ve basılan formda "GKK rapor no" olarak gösterilir, GKK/ilk onay/ürün tanıtım kartı ekranlarındaki aynı
  `openGkkPicker`'dan "Listeden seç…" ile doldurulur.
- **Akış:** "Yeni numune formu aç" → NUMUNE TANIMLAMA (müşteri *zorunlu*, geri kalanı isteğe bağlı: müşteri numune/ürün kodu,
  Alen ürün kodu, numune miktarı, teslim tarihi) + NUMUNE ÜRETİM BİLGİLERİ (fiyat teklif/numune net ağırlığı, üretim süresi,
  hammadde, alternatif hammadde, kullanılan mastar/lar, üretim miktarı, ayrılan örnek miktarı, üretim tarihi, GKK rapor no,
  gönderilen miktar) → "Formu oluştur" ile kayıt açılır (kod verilir, pencere kapanmaz: artık "düzenle" görünümüne geçer) →
  "Formu görüntüle/yazdır" ile A4 dikey çıktı alınıp müşteriye gönderilir (fiziksel/e-posta) → müşteriden gelen karar
  **elle**, "Düzenle"den **✓ Onaylandı** / **✕ Onaylanmadı** ile işaretlenir (karar tarihi + onaylandıysa isteğe bağlı not,
  reddedildiyse **"Ret sebebi ve müşteri rapor no"** — kâğıt formun kendi SONUÇ bölümü alan adlarıyla birebir); yanlış
  işaretlenen karar **"Kararı geri al"** ile `bekliyor`'a döner. Satır rengi yeşil/kırmızı/sarı, **her zaman ikon+etiket
  çipiyle birlikte** (CLAUDE.md §7: renk tek başına anlam taşımaz): `chip('ok','✓','onaylandı')` / `chip('bad','✕',
  'onaylanmadı')` / `chip('warn','◔','karar bekliyor')`; yeni `.pl-rejected` satır sınıfı (kırmızı ton, `.chip-bad`/
  `.badge.st-alarm`'la aynı aile) — `.pl-waiting`/`.pl-done` zaten vardı, `.pl-cancelled` (iptal) bu amaçla kullanılmadı.
- **Kod:** kâğıt defterin kendi "SERİ NO"su gibi **6 haneli, yıl ÖNEKİ YOK, düz artan sıra** (`000001`…; ürün tanıtım
  kartının `K000001` deseniyle aynı mantık — GKK/ilk onay'ın yıl-içi sayaçlarından FARKLI). Kâğıt defterde hâlâ kullanılan
  bir sıra varsa ekranın altındaki kutudan (yalnız admin) bir kez taban girilir; taban yalnız yükseltilebilir.
- **Backend:** `backend/planning/sample-tracking.js` (`SampleTracking`, tablo `sample_requests` `planlama.db`'de; kendi
  `counters` satırını `name='numune', year=0` ile paylaşılan `counters` tablosunda tutar — tabloyu kendi `CREATE TABLE IF
  NOT EXISTS`'i ile kurar ki hangi modülden önce ilklenirse ilklensin bağımsız çalışsın). `planning.js`'te `this.samples =
  new SampleTracking({ planning: this })`. Doğrulayıcılar (`text`/`number`/`day`) ortak `fields.js`'ten — yeni kopya
  YAZILMADI. Kısmi güncelleme (`update`) iş emri "Düzenle"siyle aynı mantık: yalnız gönderilen alanlar değişir; `requestedOn`
  NOT NULL olduğu için boş gönderilirse dokunulmaz (temizlenmez). Onaylanmış/reddedilmiş bir kayıt da düzenlenebilir
  (müşteri bilgisi sonradan düzeltilebilsin diye) ve **silinebilir** (yalnız admin; bu geçmiş bir üretim kaydı değil, yanlış
  açılmış bir formdur — GKK/ilk onay kayıtlarıyla aynı "admin silebilir" ilkesi).
- **Ekran:** `dashboard/planning-numune.js` — `renderSamples` (arama/durum süzgeci, "Listeyi yazdır", sayaç tabanı kutusu),
  `openSampleDialog` (oluştur/düzenle/karar/geri al/sil, tek dosyada), `sampleFormHtml`/`openSampleForm` (A4 dikey, kâğıt
  formun bölümleriyle birebir: NUMUNE TANIMLAMA · NUMUNE ÜRETİM BİLGİLERİ · MÜŞTERİ GERİ BİLDİRİM · SONUÇ). Liste yazdırma
  `openListPrint`, tekil form yazdırma `printModal` (ikisi de `planning-common.js`'teki paylaşılan yardımcılar).
- **Ekran kaydı:** `shared/screens.js`/`dashboard/screens.js`'e `{ id: 'numune', label: 'Numune takip', app: 'planlama',
  writable: true }` (iki dosya birebir aynı kalmalı, `apps.test.js` denetler); `policy.js` `SCREEN_ROUTES`'a GET→read,
  POST/PUT/decide/reopen→write; sıra tabanı (PUT) ve DELETE **kayıtsız bırakıldı** → admin'e düşer (GKK/ilk onay'daki
  "okuma herkese, yazma role'e, idari işlemler admin'e" deseniyle aynı).
- **Uçlar:** `GET /api/planning/samples?q=&status=` · `POST /api/planning/samples` · `GET/PUT /api/planning/samples/:id` ·
  `DELETE /api/planning/samples/:id` (admin) · `POST .../samples/:id/decide {status, decidedOn?, note?}` ·
  `POST .../samples/:id/reopen` · `PUT /api/planning/samples/sequence {last}` (admin).
- **Rota düzeltmesi (aynı gün bulundu):** `dashboard/app.js`'teki hash-yönlendirme düzenli ifadesi (`pm`, `readRoute()`)
  yeni ekranlar eklenince TEK TEK güncellenmesi gereken ayrı bir liste — `numune` eklenmeyi UNUTULMUŞTU: `#/planlama/numune`
  sessizce (konsolda hata yok) Telemetri filo ekranına düşüyordu, çünkü regex eşleşmeyince kod en sondaki `else` dalına
  (`state.view = 'fleet'`) iniyordu. Backend tarafı (policy.js, screens.js, apps.test.js) zaten doğruydu; yalnız bu
  istemci-içi rota listesi atlanmıştı. Düzeltildi (`pm` regex'ine ve baştaki yorum satırına `numune` eklendi).
- **Doğrulama:** `backend/planning/sample-tracking.test.js` (9 test: oluşturma, kısmi güncelleme + NOT NULL tarih koruması,
  karar/geri al, liste arama-süzme-sıralama, sayaç tabanı, silme, uçtan uca HTTP). `npm test` 587/587 yeşil. Tarayıcıda
  gerçek sunucuya (AUTH_DISABLED) karşı uçtan uca denendi: kayıt oluşturma (tüm alanlar + GKK "Listeden seç…" — boş
  geliştirme veritabanında beklendiği gibi "Eşleşen kayıt yok" dedi), onaylama (yeşil satır + ✓ çip), reddetme (kırmızı
  satır + ✕ çip, "Ret sebebi ve müşteri rapor no" alanı), tekil form yazdırma önizlemesi (GKK RAPOR NO etiketi doğru, SONUÇ
  bölümü), liste yazdırma önizlemesi; konsolda hata yok.

**Analiz · ret oranı eklendi (2026-11-09, kullanıcı isteği):** "ay/3 ay/6 ay/yıllık ret oranı, hazır seçimler dışında takvimden
aralık da seçilsin" — listenin üstünde "Analiz" paneli: **Bu ay / Son 3 ay / Son 6 ay / Bu yıl** hazır seçimleri (kendi
`STATS_PRESETS`, `planning-common.js`'teki `RANGE_PRESETS` [bugün/ay/geçen ay/30 gün] ile AYNI amaç değil — farklı kümeleme,
bu yüzden kendi listesi) **+ takvimden serbest Başlangıç/Bitiş** (ikisi de `RANGE_PRESETS`'in kullandığı `dateKey`/tarih kutusu
deseniyle, `material.js`'teki "Tarih aralığı" bar'ıyla aynı iskelet).
- **Hesap, "karar tarihine göre" (bilinçli seçim):** ret oranı = reddedilen ÷ (onaylanan + reddedilen), **yalnız `decidedOn`
  bu aralıkta olan kayıtlardan** — "bekliyor" (henüz karar gelmemiş) bir kayıt pay/paydaya giremez, aralığa dahil edilirse oran
  yapay düşük çıkardı. Aynı aralıkta **"talep edilen"** (`requestedOn`) ayrı, bağlam amaçlı bir sayıdır (farklı tarih alanı —
  bu aralıkta talep edilip kararı henüz gelmemiş kayıtlar olabilir, bu yüzden decided ile requested birbirine KARIŞTIRILMAZ,
  arayüzde ayrı hint metniyle açıklanır) ve "hâlâ bekleyen" (talep edilenlerden `status='bekliyor'` olanlar) onun yanında.
  Hiç karar yoksa oran `null` döner (`0` DEĞİL — CLAUDE.md §7 "okunamayan alan null" kuralı).
- **Backend:** `sample-tracking.js`'e `#dayRange` (planning.js'teki ÖZEL/private `#dayRange`'in AYNI mantığı — `shared/shifts.js`
  `dateKey/parseDateKey/addDays/daysBetween`'den, 400 gün sınırı; Planning'in private metodu submodüllere açık olmadığı için
  kopyalanmadı, doğrudan paylaşılan düşük seviye tarih yardımcılarından kuruldu — her submodülün kendi kendine yeten olma
  ilkesiyle aynı) + `rejectionStats({from, to, now})` eklendi. Uç: `GET /api/planning/samples/stats?from=&to=` (vars. aralık bu
  ayın başından bugüne; `policy.js`'te `numune`/`read` — zaten listeyi görebilen herkes analizi de görür).
- **Dosyalar:** `backend/planning/sample-tracking.js`, `routes.js`, `backend/auth/policy.js`, `dashboard/planning-numune.js`
  (`STATS_PRESETS`, `pct()`, `drawStats`/`loadStats`, `renderSamples`'e eklenen state ve olay dinleyicileri — yeni ekran/uç
  İCAT EDİLMEDİ, var olan `numune` ekranının içine bir panel).
- **Doğrulama:** `sample-tracking.test.js`'e 2 test (karar tarihine göre dağılım + talep edilen/bekleyenin farklı tarih
  alanından sayılması, aralık dışı kararın sayılmaması; varsayılan aralık + hiç karar yokken `null` oranı + geçersiz/400 günden
  uzun aralığın reddi) + HTTP testine `/samples/stats` eklendi. `npm test` 685/685 yeşil. Tarayıcıda gerçek sunucuya
  (AUTH_DISABLED, gerçek 2 kayıtlı dev veritabanı) karşı uçtan uca denendi: "Bu ay" varsayılanında %50 ret oranı (2 karar · 1
  onay · 1 ret) + "talep edilen 2, 0 bekliyor" doğru göründü; "Son 6 ay" tıklanınca tarih kutuları `2026-06-01`/bugüne
  güncellendi (aynı veri, aynı sonuç); Başlangıç kutusuna elle `2026-01-01` yazılınca preset'ler pasifleşti ve
  `GET /api/planning/samples/stats?from=2026-01-01&to=...` isteği ağ sekmesinde doğrulandı.
- **DENENMEDİ:** gerçek yazıcıdan A4 baskı ve kâğıt EYS.FR.012 ile yan yana karşılaştırma; gerçek bir müşteri e-postasıyla
  üretimde kullanım (şimdilik yalnız sentetik veri); gerçek fabrika kullanımında aylar arası ret oranının tutarlılığı (yalnız
  2 kayıtlık dev verisiyle denendi, trend/mevsimsellik henüz görülmedi).

**Tezgaha bağlama + YENİ ürün kodu oluşturma + Mikro'ya yazma (2026-11-13, kullanıcı isteği):** üç ayrı istek aynı oturumda:
(1) "numune formları da makineye iş emri gibi bağlanabilmeli" — iş emrininkiyle AYNI `machineId` deseni (isteğe bağlı, serbestçe
değiştirilebilir, envanterdeki bilinen bir tezgaha ait olmalı; numunenin KENDİ bir başlat/bitir yaşam döngüsü YOK, yalnız
"hangi tezgahta üretildi/üretilecek" bilgisi). (2) Yeni numune formu açılırken **müşteri (sabit 19 grup, kodun EN SONUNDAKİ
3 hane) + kod öneki (SR/Nİ)** seçilirse Alen ürün kodu **otomatik üretilir**: o müşteri grubunun o önekteki EN BÜYÜK mevcut
ürün kartından bir sonraki kod (ör. SR015.011 varsa → SR016.011) — kullanıcının kendi tarifi: "bir önceki ürün kartı en son
yaratılan yani sr015.011 ... yeni numunenin kodu sr016.011 olacak". (3) Bu kod hem yerel bir ürün kartı AÇAR hem — arka
planda — Mikro'da da bir stok kartı oluşturmayı dener; numune net ağırlığı (ilk üretimde ölçülünce) girilince hem yerel
ürün kartına hem (yine arka planda) Mikro'daki o kartın ağırlığına yazılır.
- **Müşteri grubu listesi** (`backend/planning/sample-customer-groups.js`, 19 sabit grup — kullanıcı verdi: 001 Siamp …
  019 Klinger): `downtime-codes.json` ile AYNI ilke, kodda sabit, yönetici ekranından düzenlenemez (yeni grup elle eklenir).
  `GET /api/planning/samples/customer-groups` ile sunulur — `card-steps.js`'teki "dashboard'da ayrı kopya + eşitlik testi"
  deseni YERİNE (bu liste salt gösterim için, pure-JS mantık paylaşmıyor) `downtime-codes.js`'teki "backend'den API ile oku"
  deseni tercih edildi: dashboard hiçbir kopya TUTMAZ, tek kaynak backend.
- **Kod üretimi rezerve ETMEZ, önizlemedir** (iş emri numarasıyla/`nextSeq()` ile AYNI ilke): `SampleTracking.nextStockCode()`
  `products.code_key`'i `LIKE 'SR___.011'` deseniyle sorgular (foldTr ile büyük/küçük harf + Türkçe İ duyarsız), regex'le
  tam eşleşenleri alıp en büyük orta numarayı bulur — **ama SR VE Nİ'NİN İKİSİNE BİRDEN** (2026-11-16 düzeltmesi, aşağıdaki
  "SR/Nİ kod numaralandırması ORTAK" notuna bakın: bu ikisi aynı müşteri grubunda BAĞIMSIZ değil, TEK ortak bir sayaç).
  Gerçek ALLOCATION `create()` İÇİNDE, aynı senkron JS turunda yapılır (önizleme ile aralarında `await` yok) — iki kullanıcı
  aynı anda "oluştur"a basarsa ikinci istek `create()` anında TEKRAR hesaplar, çakışma olmaz (diğer tüm sayaçlarla — iş emri
  no, GKK no, kart no — aynı varsayım). **Elle yazılmış `stockCode` grup+önek birlikte verilince GÖZ ARDI EDİLİR** (sunucu
  kendi ürettiğini kullanır).
- **Ürün kartı SENKRON açılır, numune satırından ÖNCE** (`createProduct` başarısız olursa — örn. aşırı nadir bir çakışma —
  numune de hiç oluşmaz, yarım/sahipsiz kayıt kalmaz): `customerCode`/`material`/`altMaterial` numune formundan kopyalanır
  (`name` yok — numune formunda ürün adı alanı yok, kart adı boş açılır, sonra elle doldurulur). `createProduct` zaten HER
  ZAMAN `edited:true` işaretlediği için (`planning.js`), bu kart Mikro'nun `importSiparis` senkronunca sonradan ELE GEÇİRİLMEZ.
- **Mikro — YENİ bir yazma SINIFI (stok HAREKETİ değil, stok KARTININ KENDİSİ):** `mikro-stock.js`'e `previewCreateProduct`/
  `previewUpdateProductWeight` eklendi, ikisi de `StokKaydetV2` ucunu kullanır (Mikro'nun stok kategorisinde BUNDAN başka
  yazma ucu YOK — yalnız `StokListesiV2` okuma var, `apidocs.mikro.com.tr/apis/stok`'tan 2026-11-13'te doğrulandı; ham `.md`
  şeması `DahiliStokHareketKaydetV2` ile AYNI yapıda, `Mikro.stoklar[]`, yani `nestInMikro:true`). **BU İKİ UÇ, dosyadaki HER
  BAŞKA fonksiyonun aksine, GERÇEK MİKRO'YA KARŞI HENÜZ HİÇ DENENMEDİ** — yalnız resmi dokümantasyondan kuruldu:
  - `previewCreateProduct`: `sto_kod`/`sto_isim`/`sto_kisa_ismi`/`sto_birim1_ad` gönderir; vergi/cins gibi doğru değeri
    bilinmeyen alanlar GÖNDERİLMEZ (Mikro varsayılanı daha güvenli). Yeni, boş bir kod için çağrıldığından (hiçbir şeyin
    üzerine yazma riski yok) göreli olarak daha düşük riskli.
    **DÜZELTME (2026-12-09, kullanıcı gerçek bir numuneden açılan Mikro kaydında "ürün kodu eksik yazmış" diye buldu):**
    (1) `sto_kisa_ismi` eskiden `isim.slice(0, 20)` idi → gerçek müşteri ürün kodları ("2076628 PİRİNÇ 26,4X15,5X14,5
    CW510L", 36 karakter) hemen her zaman 20'den uzun, "2076628 PİRİNÇ 26,4X" gibi anlamsız bir yerde kesiliyordu; artık
    kısa isim **stok kodunun kendisi** (ör. `SR146.011`) — bilgi kaybeden kırpma yok. (2) `planning.js#productFields`
    "Müşteri ürün kodu" sınırı **40 → 60** (numune/karantina formlarının KENDİ alanıyla birebir aynı; eskiden numune 40-60
    arası kodu kabul edip bundan otomatik ürün kartı açılırken `createProduct` sıkı 40 sınırıyla TÜM kaydı reddediyordu),
    ürün kartı penceresindeki `maxlength` de 60. Testler: `planning.test.js` (60 kabul/61 red), `sample-tracking.test.js`
    (uzun kod `sto_isim`'de tam, `sto_kisa_ismi` = stok kodu). **Sınır:** `sto_isim` hâlâ 50 karakterde kırpılıyor
    (Mikro'nun kendi alan uzunluğu varsayımı) — 50'den uzun bir müşteri kodu Mikro'da eksik görünür (yerel kayıt tam
    kalır); bu sınırın gerçek Mikro şemasıyla doğrulanması gerekir. **Önceki kayıtlar düzelmez:** bu düzeltmeden ÖNCE
    Mikro'ya yazılmış stok kartlarının `sto_kisa_ismi`'si kırpık kalır (elle düzeltilir).
  - `previewUpdateProductWeight`: `sto_birim1_agirlik` (net kg) ekler — bu alan adı yalnız geçmiş `STOKLAR` OKUMALARINDAN
    biliniyor (BR/NT eşlemesi, §6 "G aşaması"), `StokKaydetV2`'nin RESMİ şema listesinde YOK: bir TAHMİN. **Daha önemlisi:**
    Mikro'nun bu alanı GÖNDERİLMEYEN alanları KORUYARAK mı (kısmi güncelleme) yoksa SIFIRLAYARAK mı (tam değiştirme)
    işlediği HİÇ BİLİNMİYOR — bu yüzden bu fonksiyon **yalnız sample-tracking.js'in KENDİ OLUŞTURDUĞU (`autoGenerated`)
    kodlar için** çağrılır, Mikro'da başka bir yolla (Mikro'nun kendi ekranı, Excel/Mikro senkronu) zaten var olan bir
    kartı güncellemeye KESİNLİKLE ÇALIŞILMAZ (tam değiştirme ihtimalinde o kartın adını/diğer alanlarını SESSİZCE
    SİLEBİLİRDİ). `sto_isim` yine de SAVUNMACI olarak her çağrıda yeniden gönderilir (en azından kendi oluşturduğumuz
    kartın adının kaybolmaması için).
  - **Fire-and-forget, `product-depot.js`'teki "dene ve logla" deseniyle AYNI:** `create()`/`update()` senkron döner,
    Mikro denemesi arka planda (`.catch(() => {})`), numune/ürün kartı kaydını ASLA engellemez/bozmaz. Durum
    `sample_requests`'e yeni sütunlarla yazılır (`mikro_product_sent/error`, `mikro_weight_sent_g/error` — tek deneme
    yeterli olduğu için `product_depot_transfers` gibi ayrı bir geçmiş tablosu YOK, yalnız SON durum). Elle yeniden
    deneme: `POST .../retry-mikro-product` · `POST .../retry-mikro-weight` (`numune`/write ile aynı yetki; yalnız
    `autoGenerated` numunede anlamlı, ağırlık için önce net ağırlık girilmeli olmalı — ikisi de 409 ile korunur).
  - `MIKRO_WRITE_ENABLED` gerçek kurulumda hâlâ varsayılan KAPALI (diğer her Mikro yazma türüyle aynı); bu iki uç ayrıca
    ayrı bir kapı GEREKTİRMEDİ, aynı anahtarı paylaşıyor.
- **Dosyalar:** `sample-customer-groups.js` (yeni), `sample-tracking.js` (`#migrate` ile eski veritabanlarına 8 yeni sütun:
  `machine_id`, `customer_group_code`, `code_prefix`, `auto_generated`, `mikro_product_sent/error`, `mikro_weight_sent_g/error`),
  `mikro-stock.js`, `routes.js`, `policy.js`, `dashboard/planning-numune.js` (yeni ürün kodu bloğu + Mikro paneli, "Tezgah"
  seçici), `dashboard/planning-common.js` (`machineOptions` buraya taşındı — `planning-workorders.js` da artık buradan
  alıyor, üçüncü bir kopya yazılmadı), `dashboard/planning-workorders.js` (kendi yerel kopyası kaldırıldı).
- **Doğrulama:** `sample-tracking.test.js`'e 10 test (grup listesi, `nextStockCode` önizlemesi — boş grup/var olan kodun
  üstü/onek bağımsızlığı/bilinmeyen grup-onek —, `create()` ile kod üretimi + elle yazılan kodun göz ardı edilmesi, Mikro
  ürün kartı denemesi başarılı/başarısız — sahte `MikroClient`, gerçek ağ yok —, net ağırlık senkronu — yerel kart HER ZAMAN,
  Mikro yalnız `autoGenerated` —, ürün kartı olmayan/limit dışı değerin numune kaydını bozmaması, `retryMikroProduct`/
  `retryMikroWeight` kısıtları, tezgah bağlama) + yeni bir HTTP testi (`customer-groups`, `next-stock-code`, retry uçları).
  `backend/auth/policy.test.js`'e 1 test (yeni uçların `numune` read/write sınıflaması). `npm test` 757/757 yeşil.
  **Tarayıcıda gerçek sunucuya (AUTH_DISABLED, gerçek dev `data/planlama.db`) karşı uçtan uca denendi:** "Yeni numune formu
  aç" → "011 — Konveyör" + "SR" seçilince müşteri alanı "Konveyör" ile doldu, Alen ürün kodu "SR132.011" ile kilitlendi ve
  salt-okunur oldu (gerçek veride zaten 131 SR…011 vardı); önek "Nİ"ye çevrilince ANINDA "Nİ001.011"e güncellendi — bu sırada
  daha önce yazılmış "Müşteri numune kodu" alanı SİLİNMEDİ (tam `draw()` değil, yalnız ipucu + Alen kodu alanı hedefli
  güncellendi — ilk tasarımda tam redraw vardı, bu test sırasında yazılan metnin silineceği fark edilip `refreshGenUI()`
  ile düzeltildi). Kaydedince gerçek ürün kartı açıldı, "Yeniden dene" gerçek 409/kapalı hatasını (`MIKRO_WRITE_ENABLED`
  bu dev sunucusunda kapalı) doğru gösterdi; "Numune net ağırlığı" 8,25 gr girilince ürün kartının `netKg`'si API'den
  `0.00825` olarak doğrulandı. Test kaydı (numune) `DELETE` ile temizlendi; oluşan test ürün kartının (`SR132.011`) silme
  ucu YOK (ürün kartları kalıcıdır, sistemde hiç silme ucu yok) — zararsız, boş bir kart olarak dev veritabanında kaldı.
- **GERÇEK MİKRO'YA KARŞI DENENDİ VE DOĞRULANDI (2026-11-16, yönetici ile birlikte, Klinger SR006.019 + Ayvaz Nİ199.002, ikisi de test sonrası yönetici tarafından Mikro'dan elle silindi — salt okuma ile temizlendiği doğrulandı):**
  - **Yeni stok kartı oluşturma — `StokKaydetV2` + `user_tablo` (dokümante edilmemiş ama gerçekten çalışıyor):** `StokKaydetV2`'nin resmi şemasında `user_tablo` YOK, ama `DahiliStokHareketKaydetV2`/`MuhasebeFisKaydetV2`'de resmi olarak var olan bu mekanizma `StokKaydetV2`'de de kabul ediliyor — `stoklar[0].user_tablo: [{MAKINA, HAMMADDE, ALISIM, TAM_BOY}]` gönderilince Mikro **STOKLAR_USER satırını kendisi açıp Record_uid'i yeni kartın Guid'ine otomatik bağlıyor** (biz Guid belirtmiyoruz). İki gerçek denemede de (SR ve Nİ önekiyle) `STOKLAR` + `STOKLAR_USER` birebir gönderdiğimiz değerlerle doğrulandı (salt okuma). `sto_cins: 4` (Mamül) de aynı çağrıda gönderiliyor (bkz. aşağıdaki not).
  - **ÖNEMLİ, `previewUpdateProductWeight()`'in TÜM TASARIMINI GEÇERSİZ KILAN bulgu — `StokKaydetV2` INSERT-ONLY:** var olan bir `sto_kod`'u ikinci kez `StokKaydetV2`'ye göndermek (ağırlık güncellemek için denendi) **HER ZAMAN** şu hatayla reddediliyor: `"Stok kodu: SR006.019, Gönderilen stok sistemde mevcuttur!"` — hiçbir şey yazılmıyor (salt okuma ile doğrulandı: ağırlık hâlâ 0). Yani önceki tasarımın dayandığı "kısmi mi tam değiştirme mi" sorusu hiç gündeme gelmiyormuş; `previewUpdateProductWeight()` (`mikro-stock.js`) bu haliyle **kesin olarak bozuk** — gerçek kullanımda her zaman bu hatayla başarısız olur.
  - **Var olan kartı güncelleme — DOĞRU yol `KayitKaydetV2` (genel, tablo-no'lu uç), `Tablo:[{No:'13', KayitTipi:'1'}]`:** STOKLAR'ın resmi Tablo No'su (13, `tablo-alan-adlari/stoklar.md`'den — TAHMİN değil) ile `Kayit:[{sto_kod:'SR006.019', sto_birim1_agirlik:0.0125}]` gönderilince **İLK denemede** `StatusCode:200` ile kabul edildi; salt okuma ile doğrulandı: `sto_birim1_agirlik` gerçekten 0,0125 oldu, `sto_isim`/`sto_cins` (bu çağrıda hiç gönderilmedi) **bozulmadı** (gerçek kısmi/merge güncelleme, tam değiştirme DEĞİL) ve **STOKLAR_USER'daki 4 alan (MAKINA/HAMMADDE/ALIŞIM/TAM_BOY) bu STOKLAR-only güncellemeden hiç etkilenmedi** (ayrı tablo). Bu, önceki "KayitKaydetV2 ile rastgele tablo no denemeyelim" kararını BOZMUYOR — buradaki tablo no (13) rastgele değil, resmi dokümandan kesin biliniyordu.
  - **Sonuç:** numune akışının Mikro'ya yazma mantığı artık NET: **yeni kart → `StokKaydetV2` + `user_tablo`**, **var olan kartı güncelle (ağırlık dahil) → `KayitKaydetV2` Tablo No 13, KayitTipi '1'**.
  - **`mikro-stock.js`'teki `previewCreateProduct`/`previewUpdateProductWeight` bu bulgulara göre DÜZELTİLDİ (aynı gün, kod değişikliği — gerçek Mikro'ya BİR DAHA yazılmadı, yalnız sahte istemciyle birim testiyle doğrulandı):**
    - `previewCreateProduct` artık isteğe bağlı `hammadde`/`tamBoy`/`makina`/`alisim` parametreleri alıyor, doluysa `user_tablo`'yu kuruyor (hiçbiri verilmezse `user_tablo` hiç gönderilmiyor). Çağıran (`sample-tracking.js` `#pushMikroProductCard`) artık numunenin kendi `material`/`lengthMm` alanlarını `hammadde`/`tamBoy` olarak geçiriyor — `makina`/`alisim` için gerçek bir numune alanı olmadığı için şimdilik hep boş kalıyor (Mikro'da elle doldurulur).
    - `previewUpdateProductWeight` artık `StokKaydetV2` DEĞİL `KayitKaydetV2` (Tablo No 13, KayitTipi '1') kullanıyor; `name`/`unit` parametreleri kalktı (kısmi güncelleme kanıtlandığı için `sto_isim`/`sto_cins`'i savunmacı olarak yeniden göndermeye gerek kalmadı). Çağıran (`#pushMikroWeight`) sadeleşti.
    - Testler: `sample-tracking.test.js`'e yeni test (`user_tablo` hammadde/tamBoy verilince kuruluyor, verilmezse hiç gönderilmiyor) + var olan ağırlık testi yeni `KayitKaydetV2`/`Kayit`/`Tablo` gövde şekline güncellendi. `npm test` 767/767 yeşil.
  - **MAKINA/ALIŞIM için henüz gerçek bir kaynak alan YOK** (testte `MAKINA:'CNC_1'`, `ALIŞIM:'ALAŞIM CW617N'` gibi değerler elle/mantıken verildi, numune formunda karşılığı yok) — fonksiyon kabul ediyor ama numune akışı şimdilik hiç göndermiyor.
  - **SR/Nİ kod numaralandırması ORTAK, BAĞIMSIZ DEĞİL — gerçek hata bulunup düzeltildi (aynı gün):** yukarıdaki Nİ199.002 denemesi sırasında yönetici gerçek Mikro verisine bakıp düzeltti: Ayvaz (.002) grubunda **SR201.002 varken Nİ yalnız Nİ198.002'ye kadar çıkmıştı** — ikisi bağımsız sayılsaydı bu fark (SR'nin daha sık seçilip önde gitmesi) oluşmazdı; **SR ve Nİ AYNI müşteri grubunda TEK, ORTAK bir sayaçla ilerliyor**. Önceki tasarım (ve bu dosyanın önceki bir sürümündeki "Farklı onek (Nİ) AYNI grupta BAĞIMSIZ sayılır" notu) **YANLIŞTI** — bu yüzden Nİ199.002 hatalı üretilip gerçek Mikro'ya yazılmıştı (sonradan silindi). **Düzeltildi** (`sample-tracking.js` `nextStockCode()`): artık seçilen önekten bağımsız olarak SR VE Nİ'nin İKİSİNE birden bakılıp en büyüğünden devam ediliyor. Testi güncellendi (`sample-tracking.test.js`, "SR ve Nİ ORTAK sayılır"), `npm test` 766/766 yeşil.
  - **Gerçek yazıcıdan baskıda yeni "TEZGAH" satırının görünümü, büyük müşteri grubu/önek kombinasyonunda (>999) kod taşması (teorik, şu an hiçbir grup/önekte 200'den fazla kod yok) hâlâ DENENMEDİ.**

**Numune formunda hammadde seçimi (elle yazılmaz) + teknik resim ekleme (2026-11-13, kullanıcı isteği, AYNI oturum):** "hammade seçimi olsun elle yazılmasın komple teknik resim de eklenebilsin" — yukarıdaki bölümün hemen ardından, aynı ekrana iki küçük ama ayrı ekleme.
- **Hammadde/Alternatif hammadde artık Mikro'dan CANLI arama ile seçilir, elle yazılamaz** (`dashboard/planning-numune.js` `matField`/`matFieldButtons`/`refreshMatField`/`openMaterialPicker`): alan salt-okunur bir giriş + "Seç…"/"Değiştir"/"Temizle" düğmeleri (`openGkkPicker` ile AYNI desen — arama kutusu, debounce, sonuç tablosu, satırda "Seç"). Değer `matState` adlı ayrı bir JS state'inde tutulur ve **yalnız o alanın girişi + düğmeleri hedefli güncellenir** (`refreshMatField`): `gen`-state'teki (müşteri grubu/önek) AYNI "tam `draw()` o ana kadar yazılan diğer alanları silerdi" gerekçesi burada da geçerli, bu yüzden `gen-group` değişince dokunulan hedefli-güncelleme deseni YENİDEN KULLANILDI.
  - **Dar, ekrana özel arama ucu** (`programs/product-search`'teki AYNI ilke — bkz. §6 "Fabrika (operatör) hesabında Program eşleme"): `hammadde` ekranının kendi `GET /api/planning/material/mikro/materials` ucunu YENİDEN KULLANMAK yerine, `numune`'ye özel **`GET /api/planning/samples/materials`** eklendi (`routes.js`, zaten var olan `planning.mikroStock.searchMaterials(q, limit)`'i çağırır) — `numune`-özel bir rolün (ör. yalnız `numune` yetkisi olan bir rol) `hammadde` ekranına erişimi olmayabileceği için, numune ekranının hammadde araması o ekranın KENDİ yetkisinden (`numune`/read) geçmeli, `hammadde` ekranının yetkisine bağımlı olmamalı.
- **Teknik resim (PDF) ekleme — `wo_drawings`/`drawing_files` (iş emri teknik resimleri, §6 "GKK, ilk onay, teknik resim PDF'leri…") ile AYNI içerik-adresli depo deseni, YENİ bir tablo:** `sample_drawings` (`sample_id, name, sha, sort, added_at, added_by`; `drawing_files`'ın KENDİSİ YENİDEN KURULMAZ — `Quality`, `Planning`'in constructor'ında `SampleTracking`'den ÖNCE kurulduğu için paylaşılan tablo zaten var, `price-studies.js`'in de aynı şekilde yaptığı gibi). En çok 8 PDF, her biri `MAX_DRAWING_BYTES` (20 MB); `inspectPdf`/`PdfError` ile geçersiz/şifreli PDF 422 `bad-pdf`; aynı SHA'lı dosya 409 `duplicate`.
  - **Bilinçli KOPYALAMA kararı:** var olan `dashboard/planning-drawings.js` (`drawingsEditorHtml`/`wireDrawings`, iş emri teknik resimleri) genelleştirilip numune için de kullanılabilirdi; zaten çalışan iş emri özelliğini bozma riskinin, küçük bir kod tekrarından daha ağır bastığına karar verildi — `planning-numune.js` içine yapısal olarak BENZER ama AYRI `drawingsHtml()`/`refreshDrawings()`/`uploadDrawings()` yazıldı (yükleme mantığı `wireDrawings`'in sırayla-yükle-hata-çıkınca-dur desenini BİREBİR izler).
  - **PDF birleştirme YOK** (iş emri formu + resimler tek PDF'te birleşiyordu, §6): numune kaydının yazdırılabilir formu (EYS.FR.012) zaten tek sayfalık bir kâğıt form taklidi; teknik resimler yalnız ayrı ayrı "Aç" bağlantısıyla (yeni sekmede) görüntülenir, forma gömülmez.
- **Gerçek, önceden var olan bir hata bulundu ve düzeltildi (bu özelliği eklerken fark edildi, kullanıcı bildirmedi):** `quality-db.js`'teki paylaşılan `#dropFileIfUnused(sha)` (bir PDF blob'unun silinmeden önce BAŞKA bir tüketicide kullanılıp kullanılmadığını sayan fonksiyon) yalnız `wo_drawings` + `product_files`'ı sayıyordu, **`price_studies`'i HİÇ SAYMIYORDU** — yani bir iş emri resmiyle AYNI PDF'i paylaşan bir fiyat çalışması, iş emri tarafındaki kopya silinince blob'u KAYBEDEBİLİRDİ (fiyat çalışmasının kaydı bozulurdu). `sample_drawings` eklenince bu sayım 4'e (hepsi) çıkarıldı; aynı düzeltme `price-studies.js`'in kendi `delete()`'indeki ayrı kopya sayım sorgusuna da uygulandı. Yeni bir testle (`'teknik resim: baska bir numune/is emri/urun/fiyat calismasiyla AYNI PDF paylasilirsa silinince blob KAYBOLMAZ...'`) doğrulandı.
- **Uçlar:** `GET /api/planning/samples/materials?q=&limit=` · `GET/POST /api/planning/samples/:id/drawings` (liste / yükle, gövde = ham PDF, `?name=`) · `GET /api/planning/samples/:id/drawings/:did` (indir/görüntüle, herkese: `numune`/read) · `DELETE /api/planning/samples/:id/drawings/:did` (`numune`/write). `policy.js` `SCREEN_ROUTES`'a 5 yeni satır.
- **Testler:** `sample-tracking.test.js`'e 5 yeni test (hammadde araması HTTP üzerinden Mikro canlı aramaya gidiyor mu, PDF ekle/listele/indir/kaldır + geçersiz/bozuk/tekrar/sınır senaryoları, en çok 8 PDF, çapraz tüketici sayımı — yukarıdaki hata, tam HTTP uçtan uca round-trip) + `policy.test.js`'e 1 test. `npm test` 763/763 yeşil (757'den, bu özellikle +6).
  **Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı uçtan uca denendi:** yeni numune formunda Hammadde alanı salt-okunur + "Seç…" ile açılıyor, arama kutusuna yazınca `openGkkPicker`'daki/Hammadde ekranındaki AYNI "MikroAPI yapılandırılmadı (ortam değişkenleri eksik)" hatası doğru göründü (bu dev sunucusunda Mikro yapılandırılmadığı için beklenen); formu kaydedip gerçek bir numune açıldıktan sonra "Teknik resimler (PDF)" bölümü belirdi, `curl` ile gerçek bir PDF yüklendi (`POST .../drawings`), sayfa yeniden yüklenince dashboard'da doğru ad/boyut/sayfa sayısıyla listelendi, "Aç" bağlantısının `href`'i doğruydu ve sunucu gerçekten `content-type: application/pdf` ile yanıtladı, `DELETE` ile kaldırma da doğrulandı. Test kaydı (numune + yüklenen PDF) temizlendi.
- **DENENMEDİ:** tarayıcının native dosya seçiciyle PDF yükleme (bu oturumda da, projedeki diğer Excel/PDF içeri alma özellikleriyle AYNI bilinen sınır, yalnız ham HTTP çağrısıyla test edildi) ve `window.confirm()` ile PDF kaldırma onayının uçtan uca tıklanması (kod incelemesiyle doğrulandı, bu oturumun tarayıcı aracında native onay penceresi sınanamadı — Hurda Girişi/Numune Takip'teki AYNI bilinen sınır); gerçek bir teknik resim PDF'i ile fabrika kullanımı.

**İki arayüz hatası, fabrika PC'sinin gerçek ekran görüntüsünden bulundu (2026-11-13, kullanıcı isteği):**
- **İş emirleri listesinde ürün kodu kesiliyordu:** `dashboard/planning-workorders.js`'teki ÜRÜN hücresi stok kodu + ürün adını TEK `<td class="trunc">` içine koyup TÜM hücreyi kırpıyordu (`.tbl td.trunc{max-width:1px;...}` hilesi dar sütunda stok kodunun kendisini bile "SR018..." diye kesiyordu — `planning-products.js`'teki doğru desende kod ve ad zaten AYRI hücrelerdeydi, burada tek sütuna sıkıştırılırken bu ayrım kaybolmuştu). Düzeltme: yeni `.prod-cell`/`.prod-name` CSS çifti (`styles.css`) — kod hücrenin DIŞINDA, her zaman tam görünür; yalnız ad `display:inline-block;max-width:200px` ile (gerekirse) kısalır, kod bu sınırdan ETKİLENMEZ. **Aynı anti-örüntü (kod+ad tek kırpılan hücrede) 5 başka dosyada 9 yerde daha bulundu ve AYNI düzeltmeyle giderildi** (kod taraması, kullanıcı yalnız iş emirleri sayfasını bildirdi ama sistemik bir kopyala-yapıştır hatasıydı): `planning-approvals.js` (ilk onay için aktif iş emri listesi), `planning-efficiency.js` (termin riski, ürün bazında, gün bazında tabloları — 3 yer), `planning-packing.js` (kasa listesi), `planning-material.js` (sarfiyat, üretimdeki iş emirleri, ihtiyaç — 3 yer), `planning-reports.js` (ölçü raporları listesi). Tarayıcıda gerçek dev verisiyle (119 iş emri) hem 1900 px hem 1200 px genişlikte doğrulandı: kod her zaman tam, yalnız uzun adlar kısalıyor.
- **Siparişler ekranında ürün adıyla arayınca, eşleşen siparişler listeleniyor ama siparişin İÇİNDEKİ hangi ürünün eşleştiği belli olmuyordu** (`backend`'in `searchOrders`'ı zaten `code_key`/`item_key` üzerinden ürün koduna/adına göre de eşleştiriyordu — §9 API tablosundaki "müşteri ya da ürün ara" — ama `dashboard/planning-orders.js`'teki `showLines()` siparişin TÜM satırlarını farksız gösteriyordu). Düzeltme: `library-view.js`'teki "eşleşen kısmı `<mark>` ile vurgula" deseni (`searchRe`/`hl`) buraya da taşındı (`hlCell`, `cellText`'in boş/null davranışını da korur) — ürün kodu/adı hücrelerinde arama terimiyle eşleşen kısım vurgulanır VE eşleşen satırın tamamı hafif bir vurgu (`tr.pl-hit`, `--accent-soft`) alır (uzun/çok satırlı siparişlerde tek başına `<mark>` sütun kırpılırsa gözden kaçabilir, satır vurgusu her zaman görünür). `mark` stili (`styles.css`) artık `.grp` ile sınırlı değil (program kütüphanesi arama vurgusuyla AYNI renk formülü, genelleştirildi — tek başka kullanıcı `library-view.js`'ydi, davranışı DEĞİŞMEDİ). Tarayıcıda gerçek dev verisiyle ("BAFFLE PLATE" araması → 10 sipariş, birinin 36 satırından yalnız 2'si hem `<mark>`'lı hem `pl-hit` satır vurgulu) doğrulandı.
- Her iki düzeltme de yalnız CSS/dashboard JS; backend/API değişmedi, `npm test` 763/763 yeşil kaldı (bu değişiklikler backend testlerine girmiyor, yalnız tarayıcıda doğrulandı).
- **DENENMEDİ:** gerçek fabrika PC'sinde, kullanıcının kendi ekran çözünürlüğü/yakınlaştırmasıyla doğrulama (yalnız bu oturumda 1200–1900 px arası simüle edildi); diğer ekranlarda (varsa) aynı kod+ad kırpma deseninin BAŞKA bir kopyası kalmış olabilir (taranan tüm `.trunc` + stockCode/mono-span kombinasyonları düzeltildi, ama yeni bir ekran eklenirken aynı hata tekrarlanabilir).

**Yazdırma önizlemesi pencereleri aşağı kaydırılamıyordu (2026-11-13, aynı gün, kullanıcı ekran görüntüsüyle bildirdi):** "Ürün tanıtım kartı" ve "başka bazı popup ekranları" — kart basmadan önceki önizleme, kartta çok satır (YIKAMA/KURUTMA/TAVLAMA/ÜRÜN RET) olunca pencere altta kesiliyor, fare tekerleğiyle de kaydırılamıyordu. Neden: `dialog.pl-form-dlg .modal-body{overflow:hidden;}` (`styles.css`) — bu kural **TÜM** yazdırma-önizlemeli pencerelere (`m.dlg.classList.add('pl-form-dlg')` çağıran her ekran: `planning-common.js`'teki paylaşılan `printModal`/`openListPrint`, `planning-numune.js`, `planning-hurda.js`, `planning-card.js` ×2, `planning-packing-form.js`, `planning-price.js`, `planning-measure.js` ×2, `planning-wo-form.js`) uygulanıyordu, ama yalnız **TEK BİR** tüketici (`planning-wo-form.js`'teki iş emri formu + PDF penceresi) buna gerçekten ihtiyaç duyuyordu — o pencerede `.pl-f-pdf` iframe'i `flex:1 1 auto;height:calc(100vh - 210px)` ile KENDİ iç kaydırmasını yapıyor, dış gövdenin `overflow:hidden` olması "kaydırma tek sahiplidir" tasarımının gereğiydi (bkz. `styles.css`'teki eski yorum). Diğer dokuz pencerede böyle bir iç-kaydırmalı eleman YOK; onlar yalnızca `.modal-body`'nin VARSAYILAN `overflow:auto`'suna güveniyordu ve bu kural onu her yerde sessizce eziyordu.
- **Düzeltme:** `dialog.pl-form-dlg .modal-body`'den `overflow:hidden` kaldırıldı (artık yalnız arka plan rengini verir, kaydırma varsayılana döner); yeni, DAHA ÖZGÜL bir sınıf **`pl-form-dlg-pdf`** eklendi ve `overflow:hidden` yalnız ona taşındı. `planning-wo-form.js` dialog'a `classList.add('pl-form-dlg', 'pl-form-dlg-pdf')` ile İKİ sınıfı birden ekliyor (yazdırma `@media print` kuralları hâlâ `pl-form-dlg`'e bakıyor, dokunulmadı); diğer dokuz pencere yalnız `pl-form-dlg` taşıdığı için artık normal kaydırıyor.
- **Tarayıcıda gerçek sunucuya karşı doğrulandı (1300×650, dar pencere, sorunu güvenilir biçimde tekrar üretmek için):** "Ürün tanıtım kartı" önizlemesi artık fare tekerleğiyle aşağı kaydırılıp kartın en altındaki ÜRÜN RET satırına kadar ulaşılabiliyor; "İş emri formu" (PDF) penceresi incelendi — `getComputedStyle` ile `.modal-body`'nin hâlâ `overflow:hidden` olduğu ve PDF iframe'inin kendi alanını doldurduğu doğrulandı (regresyon yok); "Numune Talep/Takip Formu Listesi" yazdırma önizlemesi (küçük, zaten sığan içerik) değişmeden çalışıyor. `npm test` 763/763 yeşil kaldı (CSS/JS-only, backend testlerine girmiyor).
- **DENENMEDİ:** diğer yedi `pl-form-dlg` penceresinin (hurda formu, paketleme formu, fiyat çalışması, ölçü föyü/planı, GKK/ilk onay liste yazdırma) her biri gerçek, UZUN içerikle (bu oturumda yalnız ürün tanıtım kartı ve numune listesi denendi) tek tek doğrulanmadı — aynı CSS kuralına bağlı oldukları için düzelmiş olmaları beklenir ama görsel olarak teyit edilmedi.

**Siparişler ekranında çok satırlı bir siparişte "İş emri aç" sonrası kaydırma en başa atıyordu (2026-12-11, kullanıcı ekran görüntüsüyle bulup bildirdi):** 39 satırlı bir siparişte aşağıdaki ürünlere tek tek iş emri açarken, her iş emri oluşturup yazdırdıktan sonra sipariş detayı en başa dönüyordu — kullanıcı her seferinde yeniden en aşağı kaydırmak zorunda kalıyordu.
- **Kök neden:** sipariş satırları `.table-wrap{max-height:460px;overflow:auto}` ile KENDİ iç kaydırmasını taşıyan bir kutuda duruyor (bkz. `styles.css:378`); `dashboard/planning-orders.js`'teki `showLines()` iş emri oluşturulduktan hemen sonra (`onDone` geri çağrısı, kullanıcı daha yazdırmadan ÖNCE) arka plandaki bu kutunun `innerHTML`'ini TAMAMEN yeniden yazıyordu — yeni DOM düğümünün `scrollTop`'u her zaman 0'dan başladığı için önceki kaydırma konumu kayboluyordu. Dosyanın kendi yorumu zaten bu bölgenin hassas olduğunu ("sayfanın yüksekliğini küçültüp scrollY'yi kenetliyor") belgeliyordu ama yalnız sayfa-seviyesi sıçramayı ele almış, kutunun KENDİ iç kaydırmasını hiç korumamıştı.
- **Düzeltme:** `showLines()` aynı siparişe "tazeleme" olarak dönerken (zaten var olan `refreshing` bayrağı), yeniden yazmadan ÖNCE eski `.table-wrap`'in `scrollTop`'unu okuyup, yeni tablo kurulduktan SONRA aynı konuma geri koyuyor (satır sırası/sayısı değişmediği için konum anlamlı kalıyor). **AYNI kök hatanın bir kopyası** `dashboard/planning-workorders.js`'teki "Yeni iş emri" penceresinin kendi sipariş-satırı listesinde de vardı (`drawPick()` → "Kapat" ile aynı siparişe dönüşte `showLines(o)` yeniden çağrılıyor) — aynı düzeltme oraya da uygulandı.
- **Tarayıcıda gerçek dev sunucusuna (bu makinenin `data/planlama.db`'si) karşı uçtan uca doğrulandı:** gerçek bir siparişte (BERG METAL, SPR-751, 30 satır) `.table-wrap` 602 px kaydırıldı → son satıra "İş emri aç" ile gerçek bir iş emri (2026001207) oluşturuldu → kaydırma konumu 622 px'te (satırın "İş emrinde" hücresi değiştiği için ~20 px'lik doğal yükseklik farkı dışında) KORUNDU, 0'a dönmedi → modal "Kapat" ile kapatıldıktan sonra da aynı konum kaldı. Test iş emri `cancel` ile iptal edildi (`reason: "scroll-pozisyonu testi - temizlik"`).
- Yalnız CSS/dashboard JS; backend/API değişmedi, bu değişiklikler backend testlerine girmiyor.
- **DENENMEDİ:** fabrika PC'sinde gerçek kullanım; "Yeni iş emri" penceresinin kendi listesindeki düzeltme yalnız kod incelemesiyle (aynı desen) doğrulandı, ayrıca tıklanarak denenmedi.

**"Yeni siparişler" ekranında üç düzeltme/ekleme (2026-12-11, aynı gün, kullanıcı isteği): "Onayla"da da aynı kaydırma hatası, "Tam eşleşen bekleyen N satırı onayla" toplu düğmesi, gönderilmiş satırda "Mikro'ya gönder" bir daha BASILAMAZ.**
- **Kaydırma hatası — AYNI kök neden, bu kez taslak satırlarının onay/red/düzenle akışında:** `dashboard/planning-incoming-orders.js`'teki `openBatchDialog`'un `draw()`'u, "Onayla"/"Reddet"/"Düzenle…"den sonra (`run()` → `draw()`) taslağın `.table-wrap`'ini TAMAMEN yeniden yazıyordu — yukarıdaki Siparişler ekranı hatasının BİREBİR kopyası. Düzeltme AYNI desen: her `draw()` çağrısında önce eski `.table-wrap`'in `scrollTop`'u alınır, tablo kurulduktan sonra aynı konuma geri konur.
- **"Tam eşleşen bekleyen N satırı onayla" toplu düğmesi (kullanıcı isteği: "39 satır varsa hepsini onayla butonu olsun"):** `backend/planning/incoming-orders.js#approveAllMatched(batchId, {by})` (yeni) — yalnız `matchStatus==='tam'` VE `status==='bekliyor'` satırları toplu onaylar; **belirsiz/eşleşmeyen satırlara BİLEREK DOKUNMAZ** (CLAUDE.md "asla belirsizken tahmin etme" ilkesi, elle ürün seçimi gerektirirler), zaten karara bağlanmış satırlar atlanır (idempotent). Yeni uç `POST /api/planning/incoming-orders/:id/approve-matched` (`policy.js`'te `yenisiparis`/`write`, `approve`/`reject` ile AYNI seviye). Ekranda yalnız tam-eşleşen bekleyen satır VARKEN görünen bir düğme.
- **Gönderilmiş satır ikinci kez gönderilemez (kullanıcı isteği: "mikroya gönderildiyse o buton tekrar basılamaz olsun, silik gözüksün"):** `incoming_lines` tablosuna yeni, nullable `mikro_sent_at` sütunu — tek satır (`lines/:id/mikro-send`) ya da toplu "tek siparişte gönder" (`:id/mikro-send`) **BAŞARIYLA** tamamlanınca `IncomingOrders#markLinesSent(ids)` ile işaretlenir (zaten işaretli bir satıra DOKUNMAZ, ilk gönderim anı korunur). **Sunucu tarafında da korunur:** `routes.js` hem tekil hem toplu `mikro-send` uçlarında, gönderilecek satır(lar) zaten `mikroSentAt` taşıyorsa 409 `already-sent` ile reddeder (yalnız `send`; `preview` her zaman zararsız, hep çalışmaya devam eder). Ekranda: işaretli bir satırda "Mikro'ya gönder…" düğmesi YERİNE silik (`chip('none', ...)`, `.chip-none{color:var(--ink-faint)}`) bir "✓ Mikro'ya gönderildi" cipi; toplu gönderme düğmesi, onaylı satırlardan BİRİ BİLE gönderilmişse `disabled` (soluk, `title`'da neden) olur — kalanları TEK TEK (satır bazlı yoldan) göndermeye yönlendirir, aynı evrakı tekrar açıp duplike yaratmaz.
- **Testler:** `backend/planning/incoming-orders.test.js`'e 2 yeni test (`approveAllMatched`'in belirsiz/eşleşmeyen/zaten-karara-bağlanmış satırlara dokunmaması + idempotentlik + olmayan taslakta 404, `markLinesSent`'in yalnız verilen id'leri işaretlemesi + zaten işaretliye dokunmaması + boş listede patlamaması) + `backend/planning/mikro-order.test.js`'e 2 yeni HTTP testi (GERÇEK yazma AÇIKKEN — testte `p.mikroOrders`'ı `writeEnabled:()=>true` ile değiştirerek, `process.env` global değiştirilmeden — tek satır VE toplu gönderimin `mikroSentAt`'i işaretlediği, ikinci gönderimin 409 `already-sent` verdiği, önizlemenin gönderildikten sonra da çalıştığı) + `backend/auth/policy.test.js`'e yeni uç satırı. `npm test` 1056/1056 yeşil.
- **Tarayıcıda gerçek dev sunucusuna (bu makinenin `data/planlama.db`'si) karşı uçtan uca doğrulandı:** gerçek 15 ürün kartından (müşteri koduyla) sentetik bir 16 satırlık e-posta taslağı oluşturuldu (14 tam eşleşen + 1 belirsiz + 1 eşleşmeyen) → kaydırma en alta götürülüp "Tam eşleşen bekleyen 14 satırı onayla" tıklandı → API'den doğrulandı: 14 satır `onaylandi`, belirsiz/eşleşmeyen `bekliyor` kaldı; kaydırma konumu 0'a DÖNMEDİ (oransal olarak korundu) → iki onaylı satır doğrudan veritabanına (aynı kod yoluyla, `markLinesSent` mantığıyla) `mikro_sent_at` işaretlenip sayfa yenilendi: o iki satırda silik "✓ Mikro'ya gönderildi" cipi, diğerlerinde hâlâ tıklanabilir "Mikro'ya gönder…" düğmesi, toplu düğme "✓ Onaylı 14 satır Mikro'ya gönderildi" metniyle `disabled`+opaklık 0.5 görüldü. Test taslağı (id 8) ve satırları temizlendi.
- **DENENMEDİ:** fabrika PC'sinde gerçek kullanım; gerçek bir Mikro gönderiminin (MIKRO_WRITE_ENABLED açık, gerçek Mikro bağlantısı) bu akıştan geçip `mikroSentAt`'i gerçekten işaretlediği — yalnız HTTP testleriyle (sahte client) ve DB'ye elle yazarak UI doğrulandı, gerçek bir `send()` çağrısı bu oturumda hiç yapılmadı (`MIKRO_WRITE_ENABLED` bu dev sunucusunda hep kapalı kaldı).

### Hurda Girişi (Karantina Alanı Giriş-Çıkış Formu EYS.FR.043 + Tashih Sonrası Tekrar Kontrol Formu EYS.FR.049) — 2026-11-04, kullanıcı isteği

Paketlemedeki hurdadan (`packing.js` `scrapQty`) **AYRI** bir süreç: ÜRETİM sırasında fark edilen hurda/uygunsuz parça
fiziksel karantina alanına çekilir. Kullanıcının kendi tarifi (iki fotoğraflanmış kâğıt formdan): "üretimde hurda
olduğunu fark ediyorlar, hurdalar karantinaya çekiliyor... giriş ve çıkış arasında bu hurdalar tashih ediliyor".

- **Akış:** "Yeni giriş kaydı aç" → ürün tanımı (stok kodu/tanımı, serbest metin), ürün tanıtım form numarası (isteğe
  bağlı, genelde Ürün Tanıtım Kartı K0000xx'e işaret eder ama kâğıt örneklerde başka biçimler de var → serbest metin,
  **ayrı bir FK/sayaç İCAT EDİLMEDİ**), uygunsuzluk tanımı, giriş tarihi (vars. bugün), giriş yapan personel → kayıt
  **"açık"** olarak listede durur (İş emirleri listesiyle aynı desen: liste + satıra bas = ayrıntı) → giriş ile çıkış
  arasında **sıfır ya da daha fazla TASHİH** (EYS.FR.049) denemesi kaydedilir: tarih, tashih yapan operatör, yapılan
  tashihin tanımı, tashih edilen adet, O.K. adedi, hurda adedi, sarf edilen adam×saat, açıklama ("Tashih ekle…" ile
  aynı pencerede açılan alt form; **ürün kodu tekrar sorulmaz**, zaten üst kaydınkinden gelir) → **"Çıkış yap…"** ile
  kayıt kapanır (çıkış nedeni, çıkış tarihi, çıkış yapan personel). Yanlışlıkla yapılan çıkış **"Girişi geri al"** ile
  geri alınabilir (çıkış alanları temizlenir); kapanmış bir kayda tashih eklenemez (önce geri alınmalı, 409).
- **`products` tablosuyla HİÇ BAĞLANMAZ** (Numune Takip / Fiyat çalışması ile aynı ilke): kâğıt formdaki örneklerde
  ürün tanımı çoğunlukla düz Mikro/müşteri stok kodu, her zaman Alen SR0xx.xxx biçiminde değil.
- **Görüntü kodu (`H000001`…) ayrı bir sayaç/taban ayarı İCAT EDİLMEDİ:** doğrudan DB id'sinden türetilir
  (`fmtCode(id) = 'H' + altı hane`); kâğıt formda zaten bir "sıra no" sütunu yok (fiziksel defterdeki satır sırası
  kendi numaralandırmasıdır), bu yüzden Numune/Kasa'daki gibi çakışmayı önleyen bir "taban gir" akışına gerek yok.
- **Silme yalnız admin** (kayıt ve tashih satırı ayrı ayrı); giriş/çıkış alanları her zaman düzenlenebilir
  (`update()`, durum BURADAN değişmez — yalnız `exit()`/`reopen()` durumu değiştirir).
- **Yazdırma:** liste (A4 dikey, `openListPrint`) ve tek kayıt (giriş-çıkış bilgileri + tashih tablosu tek sayfada,
  EYS.FR.043 ve EYS.FR.049 aynı fiziksel kaydı anlattığı için birleştirildi; `openQuarantineForm`, Numune Takip'in
  `openSampleForm`'uyla aynı desen).
- **Ekran yetkisi** (esnek rol sistemi, §6 "Esnek rol sistemi"): `shared/screens.js`/`dashboard/screens.js`'e
  `hurda` (`writable:true`, Tezgah başı/Paketleme'nin hemen ardında) eklendi; `backend/auth/policy.js`
  `SCREEN_ROUTES`'a okuma/yazma rotaları (silme kayıtsız → admin). Hangi rolün bu ekranı görüp/yazabileceğini
  **admin Ayarlar > Roller'den seçer** — Numune Takip'in aksine GÖÇLE gelen İzleyici/Operatör rollerine
  **otomatik eklenmedi** (`MIGRATED_ROLE_GRANTS` dondurulmuş bir tarihsel kayıt, bkz. §6 "Aynı incelemede bulunan
  diğer düzeltmeler"); mevcut kurulumlarda bu ekranı kimin göreceğine admin yeni bir rol açarak ya da var olan bir
  role `hurda` yetkisi vererek karar verir.
- **Dosyalar:** `backend/planning/quarantine.js` (`Quarantine` sınıfı, tablolar `quarantine_entries` +
  `quarantine_corrections`, `planlama.db`'de kendi `CREATE TABLE IF NOT EXISTS`'i ile — Numune/Fiyat çalışması
  deseniyle aynı, hangi modülden önce ilklenirse ilklensin bağımsız çalışır), `planning.js` (`this.quarantine`),
  `routes.js`, `dashboard/planning-hurda.js` (liste + detay/tashih/çıkış pencereleri), `dashboard/planning-view.js`
  (TABS girdisi).
- **Uçlar:** `GET/POST /api/planning/quarantine` (liste `?q=&status=` / yeni kayıt) · `GET/PUT /api/planning/quarantine/:id`
  (ayrıntı — tashih geçmişi + toplamlar dahil — / düzenle) · `DELETE .../quarantine/:id` (admin) ·
  `POST .../quarantine/:id/exit {exitReason, exitedOn?, exitedBy}` · `POST .../quarantine/:id/reopen` ·
  `POST .../quarantine/:id/corrections {doneOn?, operator, description, qty, okQty?, scrapQty?, manHours?, note?}` ·
  `DELETE /api/planning/quarantine/corrections/:id` (admin).
- **Doğrulama:** `backend/planning/quarantine.test.js` (9 test: oluşturma + zorunlu alanlar, kısmi güncelleme +
  NOT NULL tarih koruması, tashih ekleme + kapalı kayıtta engellenmesi + toplamlar, tashih silme, çıkış yapma +
  zaten kapalıyken engellenmesi, geri alma, liste arama/süzme/tashih sayısı, kayıt silme, uçtan uca HTTP).
  `npm test` 643/643 yeşil. Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı uçtan uca denendi: giriş kaydı oluşturma
  → dialog "düzenle" görünümüne otomatik geçti (Numune'nin "ilk oluşturmadan sonra da diyalog açık kalır" deseniyle
  aynı), tashih ekleme (liste "Tashih" sütunu güncellendi), çıkış yapma (durum çipi ✓'ye döndü), tek kayıt yazdırma
  önizlemesi (giriş + çıkış + tashih tablosu tek sayfada doğru göründü), "Girişi geri al" (durum ◔'ya döndü).
- **DENENMEDİ:** gerçek yazıcıdan A4 baskı ve kâğıt EYS.FR.043/EYS.FR.049 ile yan yana karşılaştırma; fabrika
  PC'sinde gerçek kullanım; tashih silme düğmesinin tarayıcının `window.confirm()` onayıyla uçtan uca akışı (kod
  incelemesiyle doğrulandı, native onay penceresi bu oturumun tarayıcı aracında sınanmadı).

**EYS.LS.018 "Hurda Ürün Takip Listesi" ile karşılaştırılıp alan genişletmesi yapıldı (2026-11-05/06, kullanıcı isteği:
"bizim sistem doğru olsun"):** kullanıcı kalite biriminin fiilen tuttuğu gerçek Excel listesini (`EYS.LS.018`, 209 gerçek
satır) referans olarak verdi. Bu, EYS.FR.043 formunun karşılığı değil — **aynı olayların farklı, daha geniş bir
özetidir**: TARİH, ALEN ÜRÜN KODU, MÜŞTERİ ÜRÜN KODU, MÜŞTERİ, UYGUNSUZLUK TANIMI, **UYGUNSUZLUK TESPİT YERİ**
(serbest metin — gerçek veride yazım hatalı varyantlar da var: `ÜRETTİM`, `ÜRTİM`, bu yüzden enum YAPILMADI), **YAPILACAK
İŞLEM**, **PARTİ MİKTARI**, **HURDA MİKTARI** (satır düzeyinde, çoğu satırda hiç tashih denemesi kaydı olmadan bile
dolu), **KALİTESİZLİK MALİYETİ (TL)**, AÇIKLAMA sütunları taşıyordu — bunlardan hiçbiri `quarantine_entries`'de yoktu.
**Kullanıcı bir Excel içeri aktarma istemedi**, yalnız doğrulama; bu yüzden ayrı bir importer YAZILMADI.
- **Mevcut giriş-çıkış+tashih akışını BOZMADAN**, 9 yeni isteğe bağlı alan eklendi: `customer`/`customerCode`/`stockCode`
  (ürünü üç ayrı eksende tanımlar, `productLabel`in yanında), `detectedAt`, `action`, `batchQty`, `scrapQty` (**entry
  düzeyinde** — `get()`'in tashihlerden topladığı `totals.scrapQty`'den AYRI bir sayı, karıştırılmasın: EYS.LS.018'de
  birçok satırda hiç tashih yokken bile bu alan dolu), `qualityCostTl`, `note`. Eski veritabanları için `ALTER TABLE ADD
  COLUMN` geçişi (`quarantine.js` `#migrate`, diğer alt modüllerle aynı desen).
- **Backend:** `backend/planning/quarantine.js` (`#entryFields`, `entryRow`, `#searchKey` — müşteri/kodlarla da aranabilir
  — `create`/`update`). Testi `backend/planning/quarantine.test.js` (+2: alan doğrulama/arama + eski veritabanı geçişi).
- **UI tamamlandı (2026-11-06):** backend'e eklenen bu alanlar ilk yazıldığında `dashboard/planning-hurda.js`'e hiç
  işlenmemişti — kayıt API'den oluşturulabiliyordu ama **uygulamanın kendi formundan asla girilemiyordu** (gerçek
  bir eksiklik, aynı oturumda fark edilip düzeltildi). Artık giriş/düzenleme penceresinde "Ürün ve miktar bilgileri
  (EYS.LS.018, hepsi isteğe bağlı)" bölümü (9 alan), liste tablosunda "Müşteri" sütunu, basılan formda (EYS.FR.043
  + EYS.FR.049 ile aynı sayfada) "Ürün ve miktar bilgileri" bölümü var. `npm test` 656/656 yeşil. Tarayıcıda gerçek
  sunucuya (AUTH_DISABLED) karşı uçtan uca denendi: tüm 9 alan dolu bir kayıt oluşturuldu, liste "Müşteri" sütununda
  doğru göründü, basılan form önizlemesinde ondalıklı değer (`12.500,5`) dahil tüm alanlar doğru çıktı; test kaydı silindi.
- **DENENMEDİ:** EYS.LS.018'deki gerçek veriyle (yalnız yapı/sütun adları doğrulandı, içeri aktarma yok) toplu
  karşılaştırma; gerçek yazıcıdan baskı.

**Karantina deposu — iş emri bağlantısı + Mikro (2026-11-09, kullanıcı isteği, "Mikro ana veri kaynağı" kararının AYNI oturumu):**
Mikro'da (kullanıcı tarafından) yeni bir depo açıldı: **KARANTİNA DEPO (dep_no=5)** — salt okuma ile doğrulandı,
HURDA DEPO (dep_no=3) zaten vardı (bkz. §6 "Bitmiş ürün depo akışı"). Hurda Girişi artık bunu kullanıyor:
- **Karantina kaydı bir iş emrine bağlanabilir** (`quarantine_entries.wo_no`, yeni sütun): giriş formunda **İş emri**
  alanı — `planning-shop.js`'in "Başka iş emri başlat…" seçicisiyle AYNI desen (arama + seç), yalnız `status=uretimde-bitti`
  (yeni filtre, `listWorkOrders`) ile süzülür. Seçilince boş olan `productLabel`/`stockCode`/`customerCode`/`customer`
  otomatik dolar (dolu alana dokunulmaz); iş emri geçmişine "karantinaya bağlandı" notu düşer.
  **DÜZELTME (2026-11-25, kullanıcı bulgusu: "iş emri seçince müşteri de gelsin"):** `customer` (Müşteri — iş
  emrinin GERÇEK müşteri ADI, `work_orders.customer`; `customerCode` müşteri ÜRÜN KODUDUR, ayrı alan) o güne kadar
  otomatik doldurma listesinde HİÇ YOKTU — `dashboard/planning-hurda.js`'teki iş emri seçici (`pick-wo` olayı) yalnız
  `productLabel`/`stockCode`/`customerCode` için `autoFill.x = picked.x` satırı yazıyordu, `customer` için YAZILMAMIŞ
  (gerçek bir eksiklik, kopyala-yapıştırırken atlanmış). `GET /api/planning/work-orders` (iş emri seçicinin kullandığı
  liste ucu) zaten HER ZAMAN `.customer` alanını taşıyordu (`#woOut`, planning-db.js) — veri hazırdı, yalnız
  kullanılmıyordu. Düzeltme tek satır: `if (!v('customer') && picked.customer) autoFill.customer = picked.customer;`
  (üç kardeşiyle BİREBİR AYNI desen). Bir siparişten açılan iş emrinde `customer` dolu gelir (sipariş satırının
  müşterisi); siparişsiz/numune iş emrinde boş kalır (o zaman "Müşteri" eskisi gibi elle girilir). Testi: ayrı bir
  `Planning` örneğiyle `createWorkOrder({lineId})`'in döndürdüğü nesnenin `.customer` taşıdığı doğrulandı (saf JS
  mantığı, HTTP/backend hiç değişmedi — yalnız dashboard'daki eksik satır eklendi). **Tarayıcıda gerçek bir iş
  emriyle UÇTAN UCA denenmedi** (gerçek bir sipariş satırından iş emri açmak bu oturumda kurulum maliyeti yüksekti);
  doğrulama kod incelemesi + API'nin `.customer` alanını gerçekten döndürdüğünün izole bir Node betiğiyle
  teyidiyle yapıldı.
- **Miktar (`batchQty`, EYS.LS.018'den beri var olan "parti miktarı" alanı — YENİ bir alan İCAT EDİLMEDİ) genelde giriş
  anında bilinmiyor** (kasa sonradan tartılıyor): boş bırakılıp sonradan "Düzenle"den girilebilir. Bir iş emrine bağlı
  kayıtta `batchQty` ilk kez ya da farklı bir değere gelince (1) iş emri geçmişine not düşer, (2) Mikro **KARANTİNA DEPO
  İÇİNDE GİRİŞ virmanı** otomatik gönderilir (fire-and-forget — `planning.js`'in paketleme→Merkez otomatik senkronuyla
  AYNI "dene-ve-logla" deseni, satır/alan kaydını ASLA bekletmez/engellemez). **DELTA** ile çalışır (500→650 olursa
  yalnız 150 gönderilir), tıpkı `product-depot.js`'teki gibi.
- **Tashih sonucu (OK/hurda) otomatik Mikro'ya yansır — kullanıcı kararı, üç ayrı senaryo:**
  1. **Hurda çıkan kısım HER ZAMAN hemen** Karantina→Hurda(3) TRANSFER olarak gönderilir (iş emri durumundan bağımsız —
     ürün artık üretimin parçası değil, beklemenin anlamı yok).
  2. **OK çıkan kısım, iş emri ZATEN `bitti` ise hemen** Karantina→Geçici(2) TRANSFER olarak gönderilir.
  3. **OK çıkan kısım, iş emri hâlâ `uretimde` ise ERTELENİR**: Mikro'ya hiç gidilmez (telemetri/parça sayacına
     KESİNLİKLE dokunulmaz), yalnız iş emri geçmişine "N adet OK (iş emri bitince Geçici'ye aktarılacak)" notu düşülür.
     Ertelenen miktar **yeni bir sayaç/alan olarak SAKLANMAZ** — `quarantine_corrections.ok_qty` ile bu modülün kendi
     gönderim geçmişi arasındaki FARK olarak HER ZAMAN TÜRETİLİR (`pendingOkForWorkOrder`). İş emri **bitince**
     `planning.js#finishWorkOrder` bu farkı fire-and-forget gönderir (`flushPendingOk`) — üretimdeyken biriken birden
     çok ertelenmiş OK varsa hepsi iş emri kapanınca tek seferde toparlanır.
- **İş emri bitişi karantinadaki (henüz tashih sonucu belirlenmemiş) miktarı iki kez SAYMAZ:** `product-depot.js`'in
  `sendFinishTransfer`'ı artık `üretilen - karantinada bekleyen - zaten gönderilen` gönderir (ör. 8000 üretildi, 500'ü
  hâlâ karantinada → yalnız 7500 Geçici'ye GİRİŞ yapılır; 500, tashih sonucu belirlenince KENDİ Karantina→Geçici/Hurda
  yolundan ayrıca gelir). İş emri ayrıntısındaki "Bitmiş ürün depo akışı" panelinde bu "N adet karantinada" ve (varsa)
  "M adet OK, iş emri bitince aktarılacak" bilgi satırı olarak gösterilir (salt bilgi, tetikleme tamamen otomatik).
- **Hurda Girişi ekranına yeni "Hurda deposu" sekmesi:** Karantina→Hurda(3) gerçekten başarılı olmuş transferlerin
  dökümü (tarih, karantina kaydı, ürün, iş emri, adet, Mikro evrak no).
- **Kapı:** yeni bir env değişkeni İCAT EDİLMEDİ — `PRODUCT_DEPOT_ENABLED` AYNEN paylaşılıyor (aynı gerekçe: fabrika
  PC'si/paketleme henüz sahada değil); `MIKRO_WRITE_ENABLED` de aynı şekilde geçerli.
- **Mimari:** yeni modül `backend/planning/quarantine-depot.js` (`QuarantineDepot`, kendi tablosu `quarantine_depot_transfers`
  — `product-depot.js`'teki `#history`/`#sentTotal`/`#insert`/`#send` deseninin BİREBİR tekrarı, kopyalanmadı; `mikro-stock.js`'in
  GENEL amaçlı `previewProductTransfer`/`previewProductVirman`'ı olduğu gibi çağrılır, yeni bir Mikro yazma mekanizması yok).
  `quarantine.js`'e `#onLink`/`#onCorrection` kancaları (fire-and-forget, `create`/`update`/`addCorrection` senkron kalır).
- **Uçlar:** `GET /api/planning/quarantine/:id` yanıtına `depot` eklendi (GİRİŞ/OK/Hurda geçmişi + bekleyen miktar);
  `GET /api/planning/quarantine/hurda-deposu?from=&to=`; `POST .../quarantine/:id/depot/retry-giris` (başarısız GİRİŞ'i
  elle yeniden dener — fire-and-forget'in tek kurtarma yolu). `GET /api/planning/work-orders` yeni `status=uretimde-bitti`
  süzgeci (İş emri seçicisi için; `planlandi`/`iptal` dışarıda bırakır).
- **Testi:** `backend/planning/quarantine-depot.test.js` (13: GİRİŞ/OK/Hurda delta hesapları, kapılar, üretimdeyken
  ertelenmiş OK + iş emri bitince otomatik gönderim + idempotentlik, `sendFinishTransfer`'ın karantinayı düşmesi, HTTP) +
  `work-orders.test.js` (+1: `uretimde-bitti` filtresi) + mevcut `quarantine.test.js`/`product-depot.test.js` değişmeden
  yeşil kaldı (geriye dönük uyumlu). `npm test` 702/702 yeşil. Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı uçtan uca
  denendi: İş emri seçici gerçek üretimdeki/biten iş emirlerini (durum rozetleriyle) listeledi, seçilince ürün alanları
  doğru doldu, parti miktarı (500) girilince "Mikro karantina deposu" bloğu "◔ 500 adet bekliyor" gösterdi (Mikro kapısı
  bu dev ortamında kapalı olduğu için GERÇEKTEN gönderilmedi, ama akış ve gösterim doğru çalıştı), iş emri ayrıntısındaki
  "Bitmiş ürün depo akışı" panelinde "◔ 500 adet karantinada (tashih sonucu henüz belirlenmedi, Geçici'ye dahil edilmedi)"
  satırı gerçek veriyle doğru göründü. Test kaydı silindi.
- **DENENMEDİ:** gerçek Mikro'ya karşı GERÇEK yazma (GİRİŞ/OK/Hurda transferleri; hammaddenin/ürünün kendi akışlarında
  olduğu gibi `MIKRO_WRITE_ENABLED`+`PRODUCT_DEPOT_ENABLED` açık bir ortamda ilk gerçek deneme yönetici ile birlikte
  yapılmalı); "Hurda deposu" sekmesinin gerçek verilerle görünümü; bir iş emrine birden fazla karantina kaydı bağlıyken
  gerçek fabrika kullanımı (yalnız testle sınandı).

### Hammadde sayımı — fiziksel sayım Excel'i → onay → Mikro stok virman fişi (2026-11-30, kullanıcı isteği, fabrika PC'sinden)

"Bugün sayım yapacaklar" — Hammadde ekranının "Depo stoğu" sekmesi o güne kadar yalnız **Kaynak klasöründen** gelen
periyodik bir Mikro Excel görüntüsünü gösteriyordu (`material_stock`, salt bilgi), canlı yazma yoktu. Kullanıcının
isteği: fiziksel sayımın Excel dosyasını bu ekrana aktarmak, **Siparişler/Yeni siparişler ekranındaki gibi** (yükle →
taslak → onayla) gözden geçirip onaylamak, sonra Mikro'ya yazmak — "bu sayfadan o hammaddeden ne kadar var
görebilecekler, Mikro'da anlık tutulursa."

- **Yeni sekme: "Sayım"** (Hammadde ekranında, Depo stoğu ile Karantina arasında). `backend/planning/stock-count.js`
  (`StockCount`, tablolar `stock_count_batches`/`stock_count_lines`) — **incoming-orders.js'in "göster-onayla"
  deseninin BİREBİR AYNISI**: Excel yüklenince hiçbir şey Mikro'ya yazılmaz, yalnız TASLAK satırlar çıkar; admin
  satır satır (ya da tam eşleşenleri toplu) onaylar/reddeder; onaylı bir satır ayrıca "Mikro'ya gönder…" ile
  **tek tek** gönderilir (farklı hammaddeler farklı stok kodu/yön/kg taşıdığı için siparişteki gibi TEK evrakta
  birleştirilemez — her satır kendi stok virman fişi, `mikroStock.previewVirman`/`send`, hammaddenin kendi KANITLI
  yazma yolu, bkz. mikro-stock.js). "Onaylı N farkı tümünü gönder…" bulk eylemi de var (sırayla, biri başarısız
  olursa diğerlerini durdurmaz).
- **Karşılaştırma tabanı `material_stock`'un KENDİSİ** (Kaynak klasöründen gelen son Mikro görüntüsü) — yeni bir
  "canlı Mikro stok okuma" SQL'i İCAT EDİLMEDİ (Mikro'nun "Fiili Stok" sorgusunun tek depo mu toplam mı olduğu hâlâ
  belirsiz, bkz. §3). Fark = sayılan − bilinen; `diffKg>0` GİREN, `<0` ÇIKAN virman. **Bilinen taban GÜNCEL
  OLMAYABİLİR** (yalnız en son "Kaynak dosyadan yenile" anı) — her satırda `knownAt` gösterilir, göndermeden önce
  admin tazeliğini kontrol etmeli.
- **Eşleme ÖNCE tam Mikro stok kodu, yoksa `materialKey`** (Türkçe/büyük-küçük harf katlamalı); birden fazla FARKLI
  stok koduna düşerse (iki ayrı Mikro kartı aynı anahtara katlanıyor) **'belirsiz' sayılır, ASLA rastgele biri
  seçilmez** (CLAUDE.md'nin "asla belirsizken tahmin etme" ilkesi, testle de sınandı). Eşleşmeyen/belirsiz satır
  Mikro'da canlı arama (`mikroStock.searchMaterials`, "Depolar arası sevkiyat" penceresiyle AYNI uç) ile elle bir
  stok koduna bağlanıp onaylanabilir — ama yalnız `material_stock`'ta KAYITLI bir kodla (tamamen yeni, hiç
  görülmemiş bir hammadde için bilinen taban yoktur, 0 VARSAYILMAZ: önce "Kaynak dosyadan yenile" gerekir).
- **Depo SEÇİLİR, VARSAYILMAZ:** fiziksel sayımın hangi depoda yapıldığını yalnız admin bilir; yükleme penceresinde
  depo (`mikroStock.listDepots()`, canlı liste) ZORUNLU seçilir, hiçbir regex-guess yok.
- **Başarılı gönderimden HEMEN SONRA `material_stock` sayılan değere güncellenir** (`PlanningDb.setMaterialStockOnHand`,
  YENİ, tekil bir UPSERT — `replaceMaterialStock`'un TAM DEĞİŞTİRME/silme davranışından BİLEREK AYRI, yalnız o
  satırı dokunur) — "Depo stoğu" sekmesi bir sonraki Kaynak dosyası yenilemesini beklemeden GÜNCEL kg'ı gösterir;
  kullanıcının asıl isteği buydu.
- **"Sayılan miktar" Excel'den okurken `packing-specs.js`'teki "KOLİ AĞIRLIĞI" hatasının AYNISINA düşülmesin diye**
  (`readXlsx`'ten gerçek sayısal hücreler NOKTA-ONDALIK METİN gelir, "." ASLA binlik ayracı değildir) özel bir
  `countedKgFromXlsx` yazıldı (yalnız "," → "." çevirir, "." hiç dokunulmaz; 0 KABUL EDİLİR — stoğu tükenmiş bir
  hammadde gerçek bir sayım sonucudur).
- **Gerçek sayım dosyasının başlıkları DOĞRULANDI (2026-11-30, kullanıcı gerçek bir Excel ekledi — "Stok Listesi"
  sayfası, Mikro'nun genel amaçlı envanter raporu görünümünde):** gerçek başlık satırı **`Stok Kodu` / `ADET` /
  `HESABI` / `BİRİM FİYAT` / `TOPLAM TUTAR`** — ad sütunu YOK. `ADET` o güne kadar aday listesinde hiç yoktu
  (`findStockCountHeader` yalnız "Sayılan Miktar"/"Miktar"/"Fiili Stok" gibi tahmini adlar arıyordu), bu yüzden
  gerçek dosya hiç tanınmıyordu — eklendi (`QTY_KEYS`'in EN SONUNA, en düşük öncelik: daha özgül bir başlık varsa
  o önce denenir). **İkinci gerçek sorun: sayfanın en altında bir `Toplam` özet satırı var** (`["Toplam","",
  "29196.85","","0"]`) — kod sütunu dolu olduğu için eski "tamamen boş satır atla" kontrolü bunu atlamıyor, veri
  satırı gibi içeri alınıyordu (eşleşmeyen, countedKg=null bir "hayalet" satır). `TOTAL_ROW_KEY='TOPLAM'` ile
  (`headerKey` katlamalı, büyük/küçük harf ve kenar boşluğundan bağımsız) bu satır artık ATLANIR.
  **Birim netleşmedi** (dosyada "KG" yazmıyor, sütun adı yalnız "ADET"): sistemin yerleşik kg-tabanlı Mikro virman
  mekanizması (`previewVirman({kg})`, hammaddede zaten kanıtlı) DEĞİŞTİRİLMEDİ — "ADET" sütunu `countedKg` olarak
  okunmaya devam ediyor; gönderilecek miktar her satırda "Mikro'ya gönder…" önizlemesinde görülüyor, onaydan önce
  yanlışsa elle düzeltilebilir (`updateLine`), hiçbir şey otomatik gitmiyor.

**GERÇEK HATA bulunup düzeltildi — "ADET" aslında kg DEĞİL, çubuk/parça SAYISIYMIŞ; gerçek kg "HESABI" sütununda
(2026-12-01, kullanıcı fabrika PC'sinde gerçek bir sayım dosyasıyla bulup bildirdi: "bak şimdi sayılan kg yerinde
adet çubuk sayısı yazıyor, kg bir yan sütunda, kayma var"):** yukarıdaki "birim netleşmedi" belirsizliği YANLIŞ
yönde çözülmüştü. Kullanıcının attığı gerçek dosyayla (`Yeni Microsoft Excel Çalışma Sayfası.xlsx`) doğrudan
`readXlsx` ile doğrulandı: satır `["HM602.AA36.00xYU20.00","42","889.14",...]` — **`ADET`=42 bir ÇUBUK SAYISI**
(kaç parça sayıldığı), **`HESABI`=889,14 GERÇEK kg'dır** (o çubukların hesaplanan toplam ağırlığı). Sistem o güne
kadar "ADET"i (42) `countedKg` olarak gönderiyordu — gerçek kg'ın (889,14) **~21 katı küçük**, yanlış bir değer.
Daha vahim bir örnek aynı gerçek dosyada bulundu: `HM617.YU36.00XYU18.00 TAVLI` için ADET=63 (önceki oturumda
"sayılan kg: 63" diye ekrana yansımış ve kullanıcıyla konuşulmuştu) ama gerçek HESABI = **1.404,9 kg** — ~22 kat
fark (bkz. yukarıdaki "DÜZELTME" notu, gerçek Mikro'ya atılan bir GİRİŞ virmanının bu yanlış sayıya dayanarak
planlandığı an).
- **Düzeltme:** `QTY_KEYS`'ten (`stock-count.js`) `'ADET'` TAMAMEN ÇIKARILDI (asla kg anlamına gelmediği için bir
  dahaki gerçek dosyada da yanlış seçilmesin diye — fallback olarak bile bırakılmadı: HESABI/benzeri bir kg sütunu
  yoksa dosya artık AÇIKÇA reddedilir, sessizce yanlış okunmaz) ve **`'HESABI'`** eklendi (`SAYILANMIKTARKG` ailesi
  ve `MIKTARKG`'den sonra, generic `FIILIMIKTAR`/`MIKTAR`/`STOK`'tan önce — bu şirketin kendi, az rastlanır ama artık
  KANITLI terimi). Hata mesajı da güncellendi ("ADET kabul edilmez, o çubuk/parça sayısıdır, kg değil").
- **Testler güncellendi** (`stock-count.test.js`): `findStockCountHeader` testi artık `qtyCol:2` (HESABI) bekliyor,
  `ADET` (index 1) ASLA seçilmemeli; uçtan uca test GERÇEK dosyadan alınan satırlarla yeniden yazıldı (HM614.AA12.00:
  ADET=195/HESABI=637.65 → `countedKg:637.65`; gerçek dosyada görülen "ADET boş, HESABI='0'" deseni → `countedKg:0`,
  GERÇEK sıfır, null DEĞİL; gerçek dosyadaki satır 73 — "(1M)" sonekli, ADET=9 ama HESABI GERÇEKTEN boş → `countedKg:
  null`, ADET'e hiç düşülmez); yeni bir test, yalnız "ADET" başlığı olan (hiç HESABI/kg sütunu olmayan) bir dosyanın
  artık REDDEDİLDİĞİNİ doğruluyor. `npm test` 975/975 yeşil. **Gerçek dosyanın kendisiyle (`Planning.stockCount.
  importXlsx`, production kod yolu) yeniden doğrulandı:** `HM602.AA36.00xYU20.00` artık `889.14` (42 değil),
  `HM617.YU36.00XYU18.00 TAVLI` artık `1404.9` (63 değil); 114 satırın 1'i `null` (gerçek boş HESABI), 39'u gerçek
  `0`. **Tarayıcıda uçtan uca denenmedi** (saf arka uç sütun seçimi, gerçek dosyayla production import fonksiyonu
  üzerinden doğrulandı — ekran değişmedi).
- **Pratik sonuç:** bu tarihten ÖNCE yüklenmiş sayım dosyaları (ve onlardan türeyen "bekliyor" satırlar, varsa) hâlâ
  ESKİ (yanlış, ADET tabanlı) `countedKg` değerlerini taşıyor olabilir — düzeltme yalnız YENİ yüklemeleri kapsar;
  kullanıcı aynı dosyayı tekrar yüklerse (yeni bir batch açılır, eskisi silinmez) doğru kg'larla yeni bir sayım
  oluşur; eski, yanlış sayılı batch'ler elle fark edilip reddedilmeli/yok sayılmalı.

**Eski/yanlış sayım dosyasını silme (aynı gün, kullanıcı isteği: "eski sayımlar var ya onları silebilmek için bir
şey koyalım, zaten Mikro'ya yazdırmadım ama yanlışlar"):** tam da yukarıdaki ADET/HESABI karışıklığıyla yüklenmiş
iki eski batch'i temizlemek için — `StockCount.deleteBatch(id)` (`stock-count.js`): batch'i VE tüm satırlarını
TAMAMEN siler. **Tek güvenlik kontrolü:** o batch'te Mikro'ya GERÇEKTEN gönderilmiş (`sent_status='gonderildi'`) bir
satır varsa 409 `has-sent-lines` ile reddeder (`material_quarantine.js#delete`'teki "Mikro'da gerçekten duran bir
kaydı silmek izin verilmez" ilkesiyle AYNI) — bu modülün kendi kaydı, Mikro'daki o stok hareketinin TEK takip
yeridir. Hiç gönderim yoksa (sayım tamamen taslak olduğu sürece normal durum budur) sorunsuz silinir.
- **Uç:** `DELETE /api/planning/material/stock-count/:id` (`hammadde`/yazabilir — `material_quarantine`'in silme
  yetkisiyle AYNI ilke: admin'e kilitlenmedi, günlük kullanımın parçası).
- **Ekran:** Sayım listesindeki her satıra bir **"Sil…"** düğmesi eklendi (`dashboard/planning-material.js`); tıklayınca
  dosya adı + toplam satır sayısıyla `window.confirm()` ("Mikro'ya hiçbir şey yazılmadı; bu yalnız bu listeden/
  taslaklardan siler" uyarısıyla), onaylanırsa `DELETE` çağrılır ve liste yenilenir. Satırın kendi "Sil…" düğmesi
  `data-act` taşıdığı için var olan "satıra tıklayınca ayrıntı aç" dinleyicisi (`!ev.target.closest('[data-act]')`
  koruması zaten vardı) bu düğmeyle ÇAKIŞMIYOR — yeni bir guard eklemeye gerek kalmadı.
- **Testler:** `stock-count.test.js`'e 4 yeni test (başarılı silme + satırların da gittiği, olmayan batch 404,
  gönderilmiş satırı olan batch'in 409 ile reddi + silinmeden kalması, HTTP uçtan uca — gönderilmiş batch engellenir,
  ayrı/hiç gönderilmemiş bir batch silinebilir ve sonra 404 döner) + `policy.test.js`'e stock-count'un (hiç policy
  testi olmayan bir modüldü, bu vesileyle GET/POST/PUT/DELETE'in hepsi) eklendi. `npm test` 978/978 yeşil.
- **Tarayıcıda izole bir scratch sunucuda, GERÇEK kullanıcı dosyasıyla (114 satır) uçtan uca denendi:** "Sil…"
  düğmesi satırda doğru göründü, tıklanınca (bu ortamda `window.confirm()` otomatik reddediliyor — diğer tüm
  "Sil…" düğmeleriyle AYNI bilinen sınır) satır ayrıntı dialoğu YANLIŞLIKLA açılmadı (guard doğru çalışıyor) ve
  batch silinmedi (beklenen); ardından GERÇEK `DELETE` isteği doğrudan atılıp batch'in listeden kalktığı doğrulandı.
- **Testler:** `backend/planning/stock-count.test.js`'e 2 yeni test (`findStockCountHeader` gerçek "Stok Listesi"
  başlığını — başlık öncesindeki bir başlık satırıyla birlikte — tanıyor; `importXlsx` gerçek dosyanın şekliyle
  uçtan uca: bos `ADET` hücresi `null` (0 DEĞİL) sayılıyor, `Toplam` satırı (büyük/küçük harf ve boşluktan
  bağımsız) içeri alınmıyor). `npm test` 966/966 yeşil. **Gerçek dosyanın kendisiyle (114 gerçek hammadde satırı,
  kullanıcının `Downloads` klasöründen) doğrudan `importXlsx()` çağrılarak doğrulandı:** 114 satır (dosyadaki
  gerçek 114 materyal satırının TAMAMI, `Toplam` satırı HARİÇ), son satır gerçek bir materyal (`Toplam` değil),
  5 satırda boş `ADET` hücresi doğru şekilde `countedKg:null` (CLAUDE.md §7 "okunamayan alan null" kuralı).
- **Tarayıcıda gerçek sunucuya (izole, AUTH_DISABLED, gerçek `material_stock` satırları seedlenmiş) karşı uçtan uca
  denendi:** gerçek bir .xlsx (3 satır: 2 tam eşleşen + 1 bilinmeyen kod) HTTP'ye doğrudan yüklendi (tarayıcının
  native dosya seçicisi projedeki diğer Excel yükleme özellikleriyle AYNI bilinen sınır, bkz. §10) → Sayım
  listesinde satır göründü → açılınca 3 satır doğru (giren +12,5/çıkan −2,5/eşleşmedi) → "Tam eşleşenleri toplu
  onayla" ile 2 satır onaylandı → "Mikro'ya gönder…" önizlemesi doğru gövdeyi (GİREN'de boş evrak serisi dahil)
  gösterdi → "Gönder" (MikroAPI bu dev sunucusunda yapılandırılmadığı için) beklenen "Mikro yazma şu an kapalı"
  409'unu verdi, satır "✕ gönderilemedi" oldu, **Depo stoğu sekmesi DEĞİŞMEDİ** (150/42,5 kg aynen kaldı — yalnız
  BAŞARILI gönderimde güncellenme garantisi doğrulandı) → "Düzenle…" ile sayılan kg (Türkçe virgüllü ondalık)
  düzeltilip kaydedildi, round-trip doğru.
- **DENENMEDİ:** gerçek dosyadaki `ADET`'in gerçekten kg mı yoksa parça/bar sayısı mı olduğu (dosyada birim hiç
  yazmıyor) kullanıcı/yönetici ile netleştirilmedi — şimdilik kg varsayımıyla devam ediliyor, yanlışsa yalnız
  gösterim/gönderim öncesi düzeltme etkilenir, Mikro'ya hiçbir şey otomatik gitmediği için risksiz.
- **DENENMEDİ:** gerçek Mikro'ya karşı GERÇEK yazma (bu projedeki HER yeni Mikro yazma özelliğiyle aynı temkinli
  yaklaşım — altta yatan `previewVirman`/`send` mekanizması hammaddede zaten KANITLI, ama bu YENİ çağrı yeri ilk kez
  yönetici ile birlikte denenmeli); gerçek sayım Excel'inin sütun başlıklarıyla eşleme (henüz görülmedi); tarayıcının
  native dosya seçiciyle gerçek dosya seçimi; fabrika PC'sinde gerçek kullanım.

**"(1M)"/"(2M)" gibi bir DEPOLAMA BİRİMİ notu olan kodlar hiç eşleşmiyordu — düzeltildi (2026-12-01, kullanıcı fabrika
PC'sinde gerçek bir sayımla bulup bildirdi):** kullanıcının kendi sözü: "onlar aslında aynı hammadde sadece 3'e
bölüyorlar depolamak için, kilo hesapları da ona göre yapılmış" — uzun bir çubuk/bobin fiilen 1 metrelik parçalara
kesilip depolanıyor ama Mikro'da TEK, ortak bir stok kodu altında tutuluyor; sayım Excel'i bu alt-parçaları
`"<gerçek kod>(1M)"`, `"<gerçek kod>(2M)"` gibi bir sonekle ayrı satırlarda listeliyor. Eski `#resolve` (`stock-count.js`)
bu soneki hiç tanımıyordu — ne TAM kod ne `materialKey` (yalnız büyük/küçük harf + Türkçe harf katlar, parantez/rakamı
ASLA atmaz) eşleşiyordu, bu yüzden HER "(NM)" ekli satır "eşleşmedi" çıkıp elle "Hammadde seç ve onayla…" gerektiriyordu
(kullanıcı birkaç örneği zaten elle onaylamıştı, bana düzeltmem için gönderdi).
- **Düzeltme:** `#resolve` artık İKİ AŞAMALI — önce ham kodla (eskisi gibi, TAM + `materialKey`) dener; **yalnız BU
  "yok" dönerse** ve kodun SONUNDA `(\d+\s*M)` deseni varsa (boşluk/büyük-küçük harf duyarsız: "(1M)", "( 2 M )",
  "(3m)" hepsi), bu sonek ATILIP AYNI eşleştirme TEKRAR denenir. Mikro'da gerçekten "(1M)" ekli bir kod olsaydı (yok,
  ama teorik bir ihtimal) birinci deneme zaten onu bulurdu — sonek atma yalnız YEDEK yol, asla ilk tercih değil.
- **Dosyalar:** `stock-count.js` — eşleştirme mantığı `#matchCode` (TAM + materialKey, eskiden `#resolve`'ın içindeydi)
  olarak ayrıldı, `#resolve` artık onu iki kez (ham kod, sonra gerekirse sonek atılmış kod) çağırıyor;
  `STORAGE_UNIT_SUFFIX`/`stripStorageUnitSuffix` yeni, dosyanın başında.
- **Testler:** `stock-count.test.js`'e 2 yeni test — gerçek kullanıcı örnekleriyle (HM614.SK52.00XYU22.00(1M) →
  HM614.SK52.00XYU22.00, HM614.SK52.00XYU28.00(1M)/(2M)/(3m) → HM614.SK52.00XYU28.00, boşluklu/küçük harfli
  varyasyonlar dahil) + Mikro'da GERÇEKTEN "(1M)" ekli bir kod olsa ilk denemenin onu bulduğunu (sonek atmanın
  devreye hiç girmediğini) doğrulayan bir regresyon testi. `npm test` 973/973 yeşil.
- **Ayrıca, AYNI oturumda bulunan bir İKİNCİ, ilişkili bug:** hammadde arama endpoint'i (`mikro-stock.js#searchMaterials`
  — Sayım'ın "Hammadde seç ve onayla…" picker'ı VE Hammadde ekranının "Depolar arası sevkiyat (Mikro)…"/"Sarfiyat
  (virman) fişi kes (Mikro)…" dialogları buradan besleniyor) `MATERIAL_STOCK_SQL`'de bulunan AYNI hata sınıfını
  taşıyordu: `SELECT sto_kod` RTRIM'siz, yani `STOKLAR`'daki sonunda boşluklu bir kod (gerçek Mikro'da görülüp
  doğrulandı — bkz. aşağıdaki "Hammadde depo stoğu" bölümü) kullanıcı bu aramadan SEÇSE BİLE sonraki tam-eşleşme
  işlemlerinde (approveLine/getMaterialStockByCode) sessizce "kayıt yok" verebiliyordu. Aynı iki katmanlı düzeltme
  uygulandı (SQL'de `RTRIM(sto_kod) AS sto_kod` + istemci tarafında `.trim()`); testi `mikro-stock.test.js`'e eklendi.
- **Bu arada, gerçek bir ikinci örnek daha bulundu (kullanıcının kendi sorduğu "neden hâlâ kayıt yok" sorusu
  üzerine, salt okuma ile araştırılırken):** `STOKLAR.sto_kod`'un gerçek Mikro'da **25 karakterlik bir uzunluk sınırı**
  olduğu doğrulandı (`SELECT MAX(LEN(sto_kod))` → 25, tüm `HM%` kodlarda); "HM617.YU36.00XYU18.00 TAVLI" (28 karakter,
  sayımın kendi tam tanımı) Mikro'da kart açılırken **"HM617.YU36.00XYU18.00 TAV"** (25 karakter) olarak KESİLMİŞ —
  bu bir eşleme hatası DEĞİL, Mikro'nun kendi, kalıcı bir veri kısıtı (kullanıcı doğru kodu zaten canlı aramadan
  bulup seçmişti). Bu KESİLMİŞ kodun kendisinin `STOK_HAREKETLERI`'nde **sıfır** hareketi olduğu da ayrıca doğrulandı
  (ne Merkez ne başka bir depoda) — yani bu özel satır için "kayıt yok" GERÇEKTEN doğru: Mikro'da bu materyal için
  hiçbir yerde bir hareket geçmişi yok, "Mikro'dan yenile" bunu asla düzeltemez. Pratik çözüm (kullanıcıya iletildi):
  Sayım'ın onay akışı yerine doğrudan Hammadde ekranındaki **"Sarfiyat (virman) fişi kes (Mikro)…"** aracı,
  **Yön: Giren**, Merkez Depo, bu kod, sayılan kilo ile — bu, Mikro'daki İLK kaydı oluşturur ve bir sonraki sayım
  için gerçek bir taban sağlar.
- **Tarayıcıda uçtan uca DENENMEDİ** (yalnız testlerle, gerçek kullanıcı örnekleriyle doğrulandı) — "(1M)" düzeltmesi
  saf arka uç eşleştirme mantığı, ekran değişmedi.
- **"Sarfiyat (virman) fişi kes (Mikro)…" artık bağımsız bir üst çubuk düğmesi de** (`dashboard/planning-material.js`,
  kullanıcı "nereden yapıcam" diye sordu — bu araç eskiden YALNIZ "Sarfiyat ve fiş" tablosundaki bir iş emri satırının
  kendi düğmesinden, o satırın hammaddesi/kg'si ÖNCEDEN DOLU açılabiliyordu; iş emrine bağlı OLMAYAN, bağımsız bir
  hammadde için — ör. Sayım'da bulunan, hiç hareketi olmayan bir malzeme — tek giriş yolu yoktu). "Depolar arası
  sevkiyat (Mikro)…" düğmesinin yanına aynı `data-act="virman-dialog"`'u BOŞ başlangıçla (`openStockMoveDialog('virman',
  {})`) çağıran yeni bir düğme eklendi; var olan olay dinleyicisi zaten bunu destekliyordu (satırdan gelmeyince
  `data-material`/`data-kg` okunur ama `undefined` olur, dialog boş açılır) — YENİ JS mantığı gerekmedi, yalnız bir
  düğme satırı. Tarayıcıda (izole scratch sunucu) doğrulandı: düğme bağımsız olarak tıklanınca boş formlu dialog
  açılıyor (hammadde/kg/yön/depo hepsi elle doldurulur).
- **Gerçek Mikro'ya, kullanıcı onayıyla, GERÇEK bir GİRİŞ virmanı gönderildi (2026-12-01):** kullanıcı "sen yapsana,
  arayüzle uğraşma, direkt arkadan istek at" dedi — `mikroStock.previewVirman({depotNo:1, stockCode:'HM617.YU36.00XYU18.00 TAV',
  kg:1, direction:'giren'})` + `send()` ile (tek seferlik betik, `.claude/mikro.env` + `writeEnabled:()=>true`
  enjekte edilerek — gerçek sunucu config'i hiç değişmedi) GERÇEKTEN gönderildi. **GERÇEK, AÇIKLANAMAYAN bir anomali:**
  tek bir `send()` çağrısı yapılmasına rağmen Mikro'nun `STOK_HAREKETLERI`'nde bu kod için **İKİ AYRI** giriş satırı
  oluştu (evrak sıra 262 ve 263, FARKLI GUID'ler — `8A417446-AC98-4893-A092-3EA5F8BA8205` ve
  `B65E15CB-0A2D-4F8E-A0E5-08BCE894166E`, ikincisi `send()`'in döndürdüğü GUID'le birebir eşleşiyor), her biri 1 kg
  — yani Mikro'da bu malzeme için Merkez Depo'da şu an **net 2 kg** giriş kaydı var, istenen 1 değil. Kök neden
  KANITLANMADI (en olası açıklama: ağ katmanında bir çift-gönderim/retry — `mikro-client.js`'in kendi isteği İKİ KEZ
  attığına dair kanıt yok, ama Mikro tarafının AYNI isteği iki kez ALDIĞINA dair GUID farkı güçlü bir işaret). **Kasıtlı
  olarak DÜZELTİLMEDİ** (kullanıcının kendi planı: "sonra sil onu, biz yine sayım onaydan yapalım" — Sayım'ın
  `diffKg = sayılan − bilinen` hesabı, bilinen taban 1 kg olsun 2 kg olsun, bir sonraki gerçek sayım onayında doğru
  TOPLAMA (63 kg) otomatik düzeltecek; ekstra 1 kg'lık fark sonraki onayın diff'ine sorunsuzca karışır). **Fabrika
  PC'sinde/gerçek kullanımda bir dahaki sefer bu aracı (tekil `send()`) kullanırken bu çift-yazma riskini akılda
  tutmak gerekebilir** — henüz tekrarlanabilir bir sebep bulunamadı, yalnız bu TEK denemede gözlendi.
- **DÜZELTME (aynı gün, biraz sonra): yukarıdaki "63 kg" YANLIŞTI — gerçek sayılan miktar 1.404,9 kg.** Kök neden,
  hemen aşağıdaki **"Sayım: SAYILAN (KG) yerine ADET (çubuk sayısı) okunuyordu"** bulgusuyla AYNI: o anki ekran
  "HM617.YU36.00XYU18.00 TAVLI" için SAYILAN (KG) olarak **63**'ü gösteriyordu, ama bu değer gerçek Excel'in ADET
  (çubuk sayısı) sütunundan geliyordu — gerçek kg (HESABI sütunu) **1.404,9** imiş (gerçek dosyada doğrulandı,
  bkz. aşağıdaki bölüm). Yani bu GİRİŞ denemesinin amacı (sonraki sayım onayının doğru fark hesaplayabilmesi için
  bir taban oluşturmak) hâlâ geçerli ve zarasız — yalnız kullanıcının "63 kg'lık bir sayımı 1-2 kg'lık bir tabanla
  düzelteceğiz" beklentisi yanlıştı; gerçekte düzeltilecek fark ~1.403 kg (1.404,9 − 2) olacak, 61 kg değil. Sayım
  dosyası düzeltmeden SONRA yeniden yüklenip bu satır tekrar onaylanmalı.
- **"Mikro stoğunda çok var diye izin vermiyor" aslında Mikro'nun REDDİ DEĞİLDİ — `kgAmount()`'in KENDİ 10.000 kg
  tavanıydı (2026-12-01):** kullanıcı Sayım'dan onaylanmış iki satırı (HM617.YU18.00: bilinen 14.980 → sayılan
  693,68; HM617.YU28.00: bilinen 24.099 → sayılan 192) göndermeye çalışınca bu farkların (14.286,32 ve 23.907 kg)
  ikisi de `mikro-stock.js`'teki `kgAmount()`'un `MAX_KG = 10.000` sınırını aşıyordu — istek Mikro'ya HİÇ
  GİTMEDEN bizim kendi `PlanningError('Kilo 0 ile 10.000 arasında bir sayı olmalı.')` ile reddediliyordu; kullanıcı
  bunu "Mikro'nun adetle ilgili bir reddi" sandı, GERÇEKTE Mikro bu iki istekten hiçbirini hiç görmedi. Kullanıcı
  "el ile 693,68 ve 192 kg yapsana direkt buradan" deyince, bu TEK seferlik düzeltme için `kgAmount()`'ın 10k
  tavanını (paylaşılan koda dokunmadan, yalnız bir betikte) atlayıp `previewVirman`'ın ürettiği AYNI gövdeyi
  (`sth_evraktip=6/tip=1/cins=3`, Merkez Depo=1 içinde ÇIKAN, `nestInMikro:true`) doğrudan `MikroClient.call()` ile
  gönderdim — önce gerçek Mikro'dan (salt okuma) her iki kodun depo bazında güncel bakiyesini okuyup Merkez'in
  gerçekten 14.980/24.099 olduğunu doğruladım, sonra birer birer gönderip her birinden sonra tekrar salt okuma ile
  doğruladım. İkisi de İLK denemede başarılı oldu (evrak CNCT-47: 14.286,32 kg çıkan; evrak CNCT-48: 23.907 kg
  çıkan) — Merkez Depo artık tam 693,68 ve 192 kg. `MAX_KG` tavanı (`mikro-stock.js`) bilerek değiştirilmedi — bu
  paylaşılan, günlük kullanılan bir güvenlik sınırı; yalnız bu iki, kullanıcı tarafından açıkça onaylanmış
  istisnai durumda elle (betikle) aşıldı.
- **Bu düzeltmeden SONRA bile Hammadde ekranı negatif gösterince** ("MİKRO'DAKİ STOK (KG)" -14.286,32 / -23.907,
  tam olarak düzeltmeden ÖNCEki Merkez değerleriyle birebir) kullanıcı sordu; kök neden GEÇİCİ DEPO'nun kendi, bu
  düzeltmeyle hiç ilgisi olmayan negatif bakiyesiydi — bkz. aşağıdaki "DEĞİŞTİ (2026-12-01): `materialStock()`
  artık YALNIZ MERKEZ(1) depoyu sayar" maddesi (Hammadde ekranı artık Geçici depoyu hiç toplamıyor, bu ikisi için
  de artık doğru, pozitif 693,68/192 gösterecek).

### Hammadde depo stoğu — CANLI MikroAPI okuma, `material_stock` artık PER DEPO (2026-11-30, kullanıcı isteği aynı gün)

Kullanıcı: "mikrodan okuması lazım hammaddeleri siparişlerde yaptığımız gibi ... yeni hammadde geldiği zaman yönetici
direkt mikroya yazacak biz de okuyacağız" — yukarıdaki Sayım'ın "bilinen kg" tabanı o güne kadar YALNIZ Kaynak
klasöründen (Excel) geliyordu; artık Siparişler/Ürün kartları'ndaki **"Mikro'dan yenile"** ile AYNI anda, canlı da geliyor.

- **Gerçek Mikro'da (salt okuma) bulunan mekanizma:** `fn_Stok_Depo_Dagilim(@StokKodu)` — Mikro'nun KENDİ, depo bazında
  stok fonksiyonu (kolon adları `msg_S_XXXX` yerel mesaj kodları, deşifre edildi: `Giriş − Çıkış = Mevcut Miktar`,
  matematik gerçek verideki 2 materyal × 5 depo için BİREBİR doğrulandı). Bu da projenin eski belirsizliğini
  ("Mikro'nun 'Fiili Stok' sorgusu tek depo mu toplam mı" — bkz. §3) KESİN OLARAK çözdü: **Mikro gerçekten depo
  bazında tutuyor.** Fonksiyonu kod başına çağırmak (150+ hammadde) çok yavaş olacağından, aynı matematiği
  `STOK_HAREKETLERI` üzerinden **BULK** (tüm `HM%` kodları TEK sorguda, ~200-300ms) yeniden kurup `fn_Stok_Depo_
  Dagilim`'in çıktısıyla birebir eşleştiği doğrulandı (`mikro.js` `MATERIAL_STOCK_SQL`): depo bazında
  `Giriş(tip=0,2'nin giriş_depo_no'su) − Çıkış(tip=1,2'nin çıkış_depo_no'su)`, `STOKLAR`'a JOIN hem gerçek stok adını
  verir hem iptal/gizli kodu eler. Şu an fabrikada yalnız depo 1 (MERKEZ) ve 2 (GEÇİCİ) hareketi var (159 hammadde).
- **`material_stock` artık PER DEPO** (`planning-db.js`: PK `(stock_code, depot_no)`, eski tek-satır şema — `on_hand_kg`
  ="Fiili Stok", `pending_kg`="Geçici Stok" — depo 1/2'ye BÖLÜNEREK göç eder, `net_kg`/`tare_kg` — hiçbir yerde
  kullanılmıyordu — atıldı). **İKİ kaynak PARALEL besler, her biri YALNIZ KENDİ KAPSADIĞI `depotNos` için TAM
  DEĞİŞTİRME yapar** (`replaceMaterialStock(rows, {depotNos})`): Kaynak klasörü (Excel, `Fiili_Stok`/`Gecici_Stok`
  sütunları) depo 1/2'yi, MikroAPI'nin canlı sorgusu O ANKİ SONUÇLARINDA GÖRÜLEN depoları kapsar — biri diğerinin
  görmediği bir depoyu (örnek: ileride hammadde hareketi başlayabilecek Hurda/Rezerv/Karantina) SİLMEZ.
- **Sayım (`stock-count.js`) artık GERÇEKTEN depo-duyarlı:** `#resolve`/`getMaterialStockByCode`/`listMaterialStockByKey`/
  `setMaterialStockOnHand` hepsi `depotNo` alır — bir sayım HANGİ depoda yapıldıysa yalnız O depodaki bilinen kg ile
  karşılaştırılır (eskiden tek satır olduğu için bu ayrım YOKTU — teorik bir hata, hiç gerçek sayımla denenmediği için
  fark edilmemişti). `materialStock()` (İhtiyaç/"Depo stoğu" ekranının "serbest kg"ı) o gün **YALNIZ depo 1+2'yi
  toplamaya** karar vermişti (eski tek-depo `on_hand_kg+pending_kg` toplamıyla BİREBİR aynı davranış) — **bu karar
  2026-12-01'de GEÇİCİ DEPO (2) ekarte edilerek DEĞİŞTİRİLDİ, bkz. aşağıdaki madde.**
- **DEĞİŞTİ (2026-12-01): `materialStock()` artık YALNIZ MERKEZ(1) depoyu sayar, GEÇİCİ(2) DIŞARIDA.** Kullanıcı
  gerçek Sayım onayından sonra ("HM617.YU18.00"/"HM617.YU28.00" için Merkez'de 693,68/192 kg'a elle düzeltme
  yapıldıktan sonra) Hammadde ekranının "MİKRO'DAKİ STOK (KG)" toplamının hâlâ koca bir NEGATİF sayı (-14.286,32 /
  -23.907) gösterdiğini fark edip sordu. Kök neden salt okuma ile bulundu: GEÇİCİ DEPO'da bu iki kod için (ve
  GENEL OLARAK 152 farklı hammadde kodu için) **"HM" evrak serili, periyodik (2024 sonundan beri aylık/çeyreklik,
  bizim uygulamamızın HİÇ ilgisi olmadığı) bir toplu sarfiyat süreci** var — bu süreç neredeyse HER ZAMAN depo 1'e
  (MERKEZ) işliyor ama **4 kez** (2025-07-26, 2025-10-14, 2026-01-20, 2026-09-30) depo seçimi YANLIŞLIKLA GEÇİCİ'ye
  (2) yapılmış: hep ÇIKAN yönünde, hiç geri dönüşü olmadan — bu, GEÇİCİ'yi HM617.YU18.00'de tam **-14.980**,
  HM617.YU28.00'de tam **-24.099** kg'a kadar sürüklemiş (iki rakam da MERKEZ'in o günkü — düzeltmeden önceki —
  tam değeriyle BİREBİR örtüşüyordu, tesadüf değil). Kullanıcı kararı (AskUserQuestion değil, doğrudan açıklandı):
  *"merkezde üretimde olmayan hammaddeler duracak, rezerv kısmında üretime çekilenler duracak, geçici depo üretim
  ve paketleme akışında kullanılıyor"* — yani GEÇİCİ DEPO hammadde (HM*) için hiç anlamlı bir kavram DEĞİL, yalnız
  **bitmiş ürün** (SR/Nİ) akışının kendi deposu (`product-depot.js`). Düzeltme kök nedeni (GEÇİCİ'deki o 4 yanlış
  kayıt) ÇÖZMÜYOR — Mikro'nun kendi defterinde kalmaya devam ediyorlar — yalnız Hammadde ekranının GEÇİCİ'yi hiç
  SAYMAMASINI sağlıyor (`planning.js#materialStock`: filtre `depotNo === MERKEZ_DEPO_NO || depotNo === GECICI_DEPO_NO`
  → yalnız `MERKEZ_DEPO_NO`). GEÇİCİ DEPO'nun KENDİ (bitmiş ürün) akışları bundan hiç ETKİLENMEDİ (onlar hep SR/Nİ
  kodlarını kullanır, bu filtreye hiç girmez). Testi: `material.test.js`'teki uçtan uca "serbest stok" testi artık
  tek depoda (200 kg) kuruluyor (eskiden 150+50 iki depoda toplanıyordu). `npm test` 978/978 yeşil. **Tarayıcıda
  gerçek sunucuya karşı DOĞRULANMADI** (yalnız testle + kod incelemesiyle; gerçek düzeltilmiş iki kodun ekranda artık
  693,68/192 (negatif değil) gösterdiği bir sonraki "Mikro'dan yenile"de teyit edilmeli). **GEÇİCİ'deki o 4 yanlış
  "HM" evrak kaydı (152 kod, Mikro'nun kendi defterinde) HENÜZ DÜZELTİLMEDİ** — kullanıcı/yönetici karar verirse
  (geri alan bir düzeltme fişi mi, kaynaktaki evrakları mı düzeltmeli) ayrıca ele alınmalı, bu oturumda kapsam dışı
  bırakıldı.
- **Ekran:** Hammadde'nin üst çubuğuna Siparişler/Ürün kartları'ndaki AYNI **"Mikro'dan yenile"** düğmesi + durum satırı
  eklendi (`showMikroStatus`/`runMikroRefresh`, `planning-mikro.js`'ten yeniden kullanıldı — yeni kod yazılmadı); "Depo
  stoğu" ve "Sayım" sekmelerindeki ilgili metinler güncellendi.
- **Testler:** `sources.test.js` (Excel 'stok' formatının artık iki depo satırı ürettiği, boş/geçersiz Gecici_Stok'ta
  depo-2 satırı hiç açılmadığı), `mikro.test.js` (CANLI sorgu + kapsadığı/kapsamadığı depo ayrımı — kapsam dışı bir
  depo asla silinmiyor), `stock-count.test.js` (aynı kodun iki depoda FARKLI bilinen değeri + sayımın doğru depoyla
  eşleşmesi + eski tek-satır şemadan göç). `npm test` 969/969 yeşil.
- **Tarayıcıda, GERÇEK Mikro'ya karşı (izole scratch sunucu, salt okuma — hiçbir şey yazılmadı, gerçek `data/
  planlama.db`'ye dokunulmadı) uçtan uca doğrulandı:** "Mikro'dan yenile" → 3.402 satır okundu (2.619 yeni sipariş +
  543 yeni ürün kartı + 159 gerçek hammadde × depo), Depo stoğu sekmesinde "159 hammadde, 1.993 kg" gerçek veriyle
  göründü.
- **DENENMEDİ:** gerçek bir Sayım'ı bu YENİ canlı tabana karşı göndermek (yalnız Depo stoğu görünümü denendi); fabrika
  PC'sindeki gerçek (dolu) `material_stock`'un göç sonrası görünümü (yalnız bu makinede, boş/sentetik veriyle sınandı).

**GERÇEK HATA bulunup düzeltildi — "Serbest" hesabı, Mikro'ya zaten girilmiş fişi İKİNCİ KEZ çıkarıyordu; "Depo
stoğu"/"İhtiyaç" ekranlarındaki absürt eksi kg'lar BUYDU (2026-12-14, fabrika PC'sinden gerçek ekran görüntüsüyle
bulundu):** kullanıcı, Depo stoğu sekmesinde onlarca hammaddenin (toplamda **-14,5 milyon kg**) eksi "SERBEST"
gösterdiğini bildirdi ve iki soru sordu: (1) Mikro kart görünümünde stoğun TÜM depoların toplamı olarak mı
göründüğünü (bizim ekranın yalnız Merkez'i saydığından şüphelenerek), (2) 1 Aralık'ta "sıfırlamak için -14000 kg
falan girilmiş ama sıfırlanmamış" dediği bir olayı. İkisi de gerçek Mikro'ya (salt okuma, `.claude/mikro.env`)
karşı araştırıldı:
- **(1) YANLIŞ TEŞHİS, ama gerçek kök nedeni ortaya çıkardı:** HM617.YU28.00 için gerçek bakiye Merkez(1)=5.333 kg
  (bizim "Mikro'daki stok" sütunuyla BİREBİR), Geçici(2)=-24.099 kg (zaten belgelenmiş, 2026-12-01'de bulunan GEÇİCİ
  DEPO kayıt hatasının izi) — depoları toplasaydık -18.766 kg çıkardı, yani toplama geçmek sorunu DAHA DA
  KÖTÜLEŞTİRİRDİ. "Yalnız Merkez'i say" kararı doğruydu; Mikro'nun kart görünümünün gerçekten tüm depoları toplayıp
  toplamadığı doğrulanmadı ama önemi kalmadı.
- **(2) Buldu: 1 Aralık'taki CNCT-47/CNCT-48 evrakları.** Bunlar kazara değildi — §"G aşaması" ve "sth_tutar gerçek
  veriyle kontrol edildi" bölümlerinde zaten belgelenen, kullanıcı onayıyla elle çalıştırılan tek seferlik bir sayım
  düzeltmesiydi (HM617.YU18.00: 14.980→693,68 kg; HM617.YU28.00: 24.099→192 kg — ikisi de POZİTİF, sıfırlamaya
  çalışmadı). Gerçek Merkez bakiyesi bugün sağlıklı (HM617.YU28.00 artık 5.333 kg, üretim devam ettiği için).
- **ASIL KÖK NEDEN: `materialStock()`'un "SERBEST" hesabı** (`stok − ayrılan − girilmemiş`) Merkez'in GERÇEK,
  GÜNCEL bakiyesinden ayrıca `material-reservations.js`'in ("F aşaması", tamamen YEREL, Mikro'ya hiç yazmayan bir
  defter) açık rezervasyonlarını VE "iş emri bitti ama fiş Mikro'ya GİRİLDİ işaretlenmedi" tüketimini düşüyordu.
  Tasarım, "Mikro fişi: Girildi…" tuşuna basılınca bir sonraki Mikro yenilemesinin zaten düşmüş stoğu göstereceği
  varsayımına dayanıyordu. **Kullanıcı doğruladı: "şu ana kadar hiç girildi tuşuna basılmadı."** Yani ekip sarfiyat
  fişini DOĞRUDAN Mikro'ya giriyor (Merkez'in gerçek bakiyesi zaten düşüyor) ama bizim yerel defterimiz bunu hiç
  bilmiyor — her biten iş emrinin tükettiği hammadde SONSUZA DEK "girilmemiş" sayılıp ikinci kez çıkarılıyordu. Gerçek
  Mikro'ya karşı doğrulandı: **Merkez depoda şu an negatif bakiyeli TEK hammadde yok** (0/~900 kod), yani gerçek veri
  tertemiz — ekrandaki eksi sayılar tamamen bu çift çıkarmanın ürünüydü.
- **Düzeltme (`backend/planning/planning.js#materialStock`):** `freeStockByMaterial(stockRows,
  this.db.reservationTotalsByMaterial())` çağrısı kaldırıldı; "Serbest" artık DOĞRUDAN Merkez'deki güncel Mikro
  stoğudur (`freeKg = stockKg`), hiçbir rezervasyon/fiş durumu artık bu sayıyı etkilemiyor. `materialNeed()` (İhtiyaç
  sekmesi) `materialStock().rows[].freeKg`'a bağlı olduğu için AYNI düzeltmeden otomatik yararlandı, ayrı kod
  gerekmedi. **`material-reservations.js`'in kendisi VE iş emri yaşam döngüsündeki (`startWorkOrder`/`finishWorkOrder`/
  `cancelWorkOrder`/`reopenWorkOrder`) rezervasyon kayıt mekanizması BİLİNÇLİ OLARAK dokunulmadan bırakıldı** — artık
  hiçbir toplamı etkilemiyor, yalnız iş emri ayrıntısındaki "Hammadde ayırma" rozetinde (`reservationTile`,
  `dashboard/planning-material.js`) bilgi amaçlı duruyor (o rozet zaten depo stoğuyla ilgili bir iddia taşımıyordu).
- **Ekran:** "Depo stoğu" tablosundaki her zaman sıfır çıkacak **"Ayrılan (üretimde)"/"Mikro'ya girilmemiş" sütunları
  kaldırıldı** (artık yanıltıcı/anlamsız olurdu); tek sütun "Mikro'daki stok (kg)" kaldı, negatifse ▼ "eksi" rozeti
  hâlâ var (gerçek bir GEÇİCİ-tipi veri sorunu çıkarsa yine görünür). Üstteki açıklama metni ve KPI başlığı ("Toplam
  serbest"→"Toplam stok") buna göre sadeleşti. Artık hep boş çıkan "N hammaddenin rezervasyonu var ama depo stoğunda
  eşleşen kodu yok" uyarısı da kaldırıldı (`totals.unmatched` alanı API'den de kalktı). "İhtiyaç" sekmesinin kendi
  metni zaten jenerikti ("Depoda serbest Depo stoğu sekmesindeki en son Mikro görüntüsünden gelir"), değişmedi.
- **Testler:** `material.test.js`'teki `materialStock()`'un eski rezervasyon-çıkarma davranışını doğrulayan uçtan uca
  test (üretime başlama → bitirme → fiş işaretleme → geri alma, her adımda "serbest" değişiyordu) YENİ davranışı
  doğrulayacak şekilde yeniden yazıldı (dört adımın hepsinde "serbest" artık SABİT kalıyor, yalnız Mikro'daki stoğa
  eşit). `npm test` 1071/1071 yeşil.
- **Tarayıcıda gerçek dev sunucusuna karşı doğrulandı:** boş `material_stock` durumunda "Depo stoğu" artık tek
  sütunlu, hatasız render ediyor ("Toplam stok: 0 kg"); "İhtiyaç" sekmesi (119 gerçek iş emri, `material_stock` boş
  olduğu için) her satırda "Depoda serbest (kg)"/"Eksik (kg)" için artık uydurma bir eksi DEĞİL, doğru şekilde `—`
  (bilinmiyor) gösteriyor — CLAUDE.md §7 "okunamayan alan null, asla 0" kuralıyla tutarlı.
- **DENENMEDİ:** bu düzeltmenin fabrika PC'sinde (192.168.1.50) gerçek, dolu `material_stock` + gerçek iş emri
  verisiyle "Depo stoğu"/"İhtiyaç" ekranlarının artık sağlıklı/pozitif sayılar gösterdiğinin görsel teyidi (yalnız bu
  makinede boş veriyle ve backend testleriyle doğrulandı — bir sonraki installer'a/koda ulaşınca orada da kontrol
  edilmeli); `material-reservations.js`'in artık hiçbir toplamı beslemeyen rezervasyon defterinin TAMAMEN
  kaldırılıp kaldırılmayacağı (şimdilik yalnız "Hammadde ayırma" bilgi rozeti için tutuldu, ayrı bir karar).

**Sayım sonrası yakalama — `materialCatchUp()` (2026-12-14, AYNI oturum, kullanıcının 72 "bekliyor" iş emrine bakarken
bulduğu ikinci, daha derin bir sorun):** yukarıdaki düzeltmeden sonra "Sarfiyat ve fiş"teki 72 biten-ama-fişi-Mikro'ya-
girilmemiş iş emrini Merkez'den toplu çıkarmak (katch-up) düşünülürken kullanıcı KESKİN bir itiraz getirdi: *"1 Aralık'ta
biten iş emirleri için sayım zaten 1 Aralık'ta yapıldı ya mesela 500 kg'lik sarfı var ama bu işin 300 kg'lik kısmını daha
önceki günlerde yapmış, zaten 1 Aralık'ta sayım yapıldığında 200 kg hammadde varmış, 200 kg sayıldı ve Mikro'ya 200 kg
yazdı — ama şu an buna 500 kg'lik çıkış yaparsak Mikro eksiye düşecek merkezi depoda."* Haklı: "Sarfiyat ve fiş"
(`materialConsumption()`) iş emrinin **BİTİŞ tarihine** göre filtreler ve TOPLAM (dondurulmuş) adedi kullanır — sayımdan
ÖNCE başlayıp SONRA biten bir iş emrinin TOPLAMINI Merkez'den çıkarmak, sayım ÖNCESİ kısmı (zaten sayılan Merkez
bakiyesine yansımış) İKİNCİ KEZ düşürür. Kullanıcı yönü netleştirdi: *"1 Aralık'tan önce başlatılan iş emirleri 1
Aralık'tan sonra ne kadar ürettiyse onları bulalım, onlar için o kadar düşelim; 1 Aralık'tan sonra başlatılanları direkt
düşelim."*
- **Çözüm: `Planning#materialCatchUp({cutoffMs, now})`** (`backend/planning/planning.js`) — iş emrinin dondurulmuş
  TOPLAMI (`result.produced`) DEĞİL, HAM üretim olaylarından (`productionEvents`, sayaç bazlı, zaman damgalı, `production`
  tablosu — "Üretim raporu"nun da kullandığı KAYNAK) yalnızca `[max(cutoffMs, iş emrinin başlangıcı), bitişi]`
  penceresindeki GERÇEK adet sayılır. Sayımdan SONRA başlamış bir işte bu pencere zaten iş emrinin TAM süresiyle
  örtüşür (TOPLAMIYLA birebir aynı çıkar — "sonra başlayanı direkt düş" kuralı kendiliğinden sağlanır); sayımdan ÖNCE
  başlayıp SONRA bitmiş işte yalnız cutoff'tan SONRAKİ olaylar sayılır. Yalnız BİTMİŞ (`status='bitti'`) VE bitişi
  cutoffMs'ten SONRA olan iş emirleri dahil edilir (tamamı cutoff'tan önce bitmiş bir iş emri hiç dahil edilmez —
  bütünüyle sayımda zaten yansımıştır); şüpheli sayaç sıçramaları (`suspect`) burada da sayılmaz. Her satır
  `totalProduced` (dondurulmuş TOPLAM, bilgi amaçlı) ile `sinceCutoffQty` (gerçekten yakalanacak, HAM olaylardan)
  ikisini birden döner — ikisinin FARKI, kullanıcının "sayımı aşan" dediği kısmı görünür kılar (`spansCutoff` bayrağı).
  Henüz bitmemiş (`uretimde`) iş emirleri BİLEREK dışarıda bırakıldı (fişi zaten due değil, bu hesap yalnız "Sarfiyat
  ve fiş" listesindeki biten işlerin GÜVENLİ yakalama tutarını verir).
- **Uç:** `GET /api/planning/material/catch-up?cutoffMs=` (`hammadde`/okuma, var olan genel `GET
  /api/planning/material/*` joker izniyle — ayrı bir policy satırı gerekmedi). Geçersiz/gelecekteki/0 `cutoffMs` 400.
- **Ekran:** "Depo stoğu" sekmesinin altına **"Sayım sonrası yakalama"** paneli (`dashboard/planning-material.js`
  `catchUpHtml()`): `datetime-local` girişiyle sayımın yapıldığı tarih/saat + "Hesapla"; hammadde bazında toplam
  ("Yakalanacak kg") + iş emri bazında döküm (toplam adet / sayım sonrası adet / "sayımı aşıyor" rozeti). Hammadde
  satırından doğrudan **"Virman fişi kes (Mikro)…"** ile var olan virman dialoğuna (hammadde + kg ÖNCEDEN DOLU) geçilir
  — **salt hesap/inceleme, Mikro'ya kendisi HİÇBİR ŞEY YAZMAZ**, yakalanan tutar hammadde bazında elle gönderilir.
- **Testler:** `backend/planning/material.test.js`'e yeni test (A: sayımdan ÖNCE başlayıp SONRA biten iş — 20 parça
  ÖNCE + 10 parça SONRA, toplam 30 ama `sinceCutoffQty=10`, `spansCutoff=true`, kg yalnız 10'luk kısım; B: sayımdan
  SONRA başlayan iş — TOPLAMLA birebir aynı, `spansCutoff=false`, ayrıca içine bir `suspect` olay eklenip sayılmadığı
  doğrulandı; C: TAMAMI sayımdan ÖNCE bitmiş iş — sonuçta HİÇ görünmüyor; geçersiz `cutoffMs` reddi) + HTTP testi.
  `npm test` 1072/1072 yeşil.
- **Gerçek ölçekte, kullanıcının KENDİ örneğiyle doğrulandı (izole scratch sunucu, gerçek `data/planlama.db`'ye
  DOKUNULMADI):** 12.820 parçalık (500,0 kg) bir iş emri — 7.692'si cutoff'tan ÖNCE, 5.128'i SONRA — için hesap
  doğru şekilde yalnız `sinceCutoffQty=5128` (199,992 ≈ 200 kg) döndü, TOPLAM 500 kg'ı DEĞİL — tam da kullanıcının
  "300 kg önce, 200 kg sonra" örneğiyle birebir örtüşüyor. Sayımdan sonra başlayan ikinci bir iş (1.500 parça) TOPLAMLA
  birebir aynı (58,5 kg) çıktı. Toplam "Yakalanacak" 258,492 kg oldu — naif (çift-düşüren) yaklaşımın vereceği 558,5
  kg'ın ÇOK altında, Merkez'i gereksiz yere eksiye düşürme riski ortadan kalktı. **Tarayıcıda gerçek dev sunucusuna
  karşı da uçtan uca denendi:** "Depo stoğu" sekmesinde panel doğru render oldu, gerçek bir tarih/saat girilip
  "Hesapla"ya basılınca gerçek bir iş emrini (2026001202) doğru şekilde bulup gösterdi (konsolda hata yok).
- **DENENMEDİ (bu bölümdeki ilk sürümde):** bu hesabın fabrika PC'sinde (192.168.1.50), gerçek 72 "bekliyor" iş
  emriyle çalıştırılması ve sonucun gerçekten Mikro'ya (virman fişiyle) gönderilmesi — bu turda yalnız HESABIN
  KENDİSİ doğrulandı, henüz hiçbir gerçek düzeltme fişi gönderilmedi; `productionEvents`'in henüz BAŞLAMAMIŞ
  (telemetri kaydı hiç olmayan, ör. çok eski) bir iş emrinde davranışı (teorik olarak `sinceCutoffQty=0` çıkar,
  ayrıca test edilmedi).

**Yetersiz Merkez stoğu uyarısı eklendi (2026-12-15, v1.0.35'i gerçek fabrika PC'sinde kurup kullanırken kullanıcının
sorduğu takip sorusu):** kullanıcı ekranda "bazılarında eksik hammadde var, ben virman fişi kessem sırayla nasıl
olacak" diye sordu ve altı gerçek hammadde kodu paylaştı (`HM617.YU28.00`, `HM3604.AA12.00`, `HM614.AA36.00XYU21.00`,
`HM614.SK52.00XYU28.00`, `HM614.AA19`, `HM614.AA17.00`) — bunların "Yakalanacak (kg)" tutarının Merkez'de GERÇEKTEN
bildiği stoktan fazla olduğunu kendisi, panelde göstermediğimiz bir bilgiyi elle karşılaştırarak, fark etmişti.
- **Mekanizma açıklaması (davranış, kod değişikliği gerektirmedi):** "Virman fişi kes (Mikro)…" bu panelde — hammaddenin
  mevcut Mikro akışındaki (`previewVirman`/`send`, Merkez içinde ÇIKAN, `sth_cins=3` Stok Virman) AYNI mekanizmayı
  kullanır. Depolar Arası Sevk Fişi'nde (TRANSFER) Mikro'nun stok eksiye düşecek bir hareketi **TEMİZ BİR REDLE**
  (`"Stok eksiye düşeceğinden, işlem kabul edilmedi."`, hiçbir satır yazılmadan) reddettiği bu projede GERÇEK Mikro'ya
  karşı DAHA ÖNCE kanıtlanmıştı (bkz. §6 "Bitmiş ürün depo akışı" > "İlk tasarım YANLIŞTI"); virman (ÇIKAN, aynı depo
  içi) için bu AYNI korumanın test edildiği bir kayıt yok ama aynı temel stok-hareketi mekanizmasını paylaştığı ve
  negatif stoğu engellemenin standart bir ERP davranışı olduğu için AYNI şekilde davranması beklenir — **sırayla
  göndermenin kendisi GÜVENLİDİR:** materyaller birbirinden BAĞIMSIZDIR (her biri kendi Merkez bakiyesini etkiler),
  bir materyalin reddi/başarısı diğerini etkilemez; başarısız bir deneme HİÇBİR ŞEY YAZMAZ (temiz red ya da hiç
  deneme), kısmi/bozuk bir kayıt riski yok.
- **Gerçek, en olası neden: eksik olan Mikro stoğu, hammadde GİRİŞ fişlerinin de 14 gündür (sarfiyat fişleriyle
  BİRLİKTE) girilmemiş olmasıdır** — 1 Aralık sayımından bu yana gelen yeni hammadde teslimatları fiziksel olarak
  var olsa bile Mikro'ya GİRİŞ fişi olarak işlenmediyse Merkez'in kayıtlı bakiyesi gerçek fiziksel stoktan düşük
  görünür ve virman bu yüzden reddedilebilir — bu, sayım/hesap hatası DEĞİL, ayrı bir veri girişi eksikliğidir.
- **Panel artık bunu KENDİSİ gösteriyor, kullanıcı elle karşılaştırma yapmak zorunda kalmıyor:** `materialCatchUp()`
  her hammadde grubuna `materialStock()`'un AYNI Merkez(1) anlık görüntüsünden `stockKg` (en son bilinen Mikro
  bakiyesi) ve `shortKg` (yakalanacak kg bu bakiyeyi aşıyorsa fark, aşmıyorsa `0`, hiç senkron yoksa `null` — asla
  0 varsayılmaz) hesaplar; `totals.insufficient` kaç hammaddenin yetersiz göründüğünü sayar. Ekranda "Hammadde
  bazında" tablosuna **"Merkez'de şu an (kg)"** sütunu ve yetersiz satırlarda "▲ N kg eksik" rozeti eklendi;
  `totals.insufficient > 0` iken üstte bir uyarı kutusu üç somut adım öneriyor: (1) "Mikro'dan yenile" ile bakiyeyi
  tazele (panel bir ÖNCEKİ senkrondan kalma olabilir), (2) o hammaddenin son günlerdeki teslimatlarının Mikro'ya
  GİRİŞ fişi olarak işlenip işlenmediğini kontrol et, (3) gerçekten eksikse virman penceresindeki kg'yi elle
  düşürüp yalnız elde olanı gönder, kalanı sonraya bırak.
- **Testler:** `backend/planning/material.test.js`'e 3 yeni assertion grubu (hiç Mikro senkronu yoksa `stockKg`/
  `shortKg` ikisi de `null`, `totals.insufficient=0`; Merkez'de ihtiyaçtan AZ stok varsa doğru fark hesaplanır ve
  `totals.insufficient` artar; Merkez'de YETERLİ/FAZLA stok varsa `shortKg=0` — negatif DEĞİL). `npm test` 1072/1072
  yeşil (yeni assertion'lar var olan test bloğunun içine eklendi, test SAYISI değişmedi).
- **Gerçek ölçekte, kullanıcının KENDİ örneğiyle doğrulandı (izole scratch sunucu, gerçek `data/planlama.db`'ye
  DOKUNULMADI):** 5.916 parçalık, brüt 0,198 kg'lık bir iş emri (kullanıcının gönderdiği GERÇEK ekran görüntüsündeki
  2026001364 iş emriyle BİREBİR aynı — aynı sarfiyat 1.171,368 kg) + Merkez'de 793,06 kg (kullanıcının önceki
  oturumda paylaştığı GERÇEK HM614.AA36.00XYU21.00 bakiyesiyle birebir) ile kurulan senaryoda API doğru şekilde
  `stockKg:793.06, shortKg:378.308, totals.insufficient:1` döndürdü.
- **DENENMEDİ (ESKİ NOT — AŞAĞIDAKİ DÜZELTMEYLE ARTIK GEÇERSİZ):** bu uyarının gerçek fabrika PC'sinde (v1.0.35'in bir SONRAKİ sürümüyle) görsel olarak kontrol
  edilmesi — yalnız API JSON çıktısı doğrulandı (dashboard HTML şablonu elle incelendi, modül parse/tam test takımı
  yeşil, ama tarayıcıda piksel olarak GÖRÜLMEDİ); altı gerçek kodun (`HM617.YU28.00` vb.) hepsinin GERÇEKTEN bu
  uyarıyı tetikleyip tetiklemediği (kullanıcı yalnız kodları elle listeledi, gerçek Mikro bakiyeleriyle tek tek
  karşılaştırılmadı — panel bunu artık otomatik yapacak); ~~virman (ÇIKAN, aynı depo içi) hareketinin Mikro'da
  GERÇEKTEN negatif stoğu TRANSFER ile aynı şekilde reddettiği — bu varsayım makul ama bu projede bu TÜRDEKİ
  hareket için hiç GERÇEK bir red denemesi yaşanmadı/kaydedilmedi.~~ **BU SON VARSAYIM YANLIŞ ÇIKTI, bkz. hemen altındaki düzeltme.**

**DÜZELTME, KRİTİK — VİRMAN fişi TRANSFER fişi gibi davranmıyor: negatif stoğu REDDETMİYOR, SESSİZCE YAZIYOR
(2026-12-15, kullanıcının kendi hafızasından gelen bir itirazla bulundu, salt okuma ile KANITLANDI):** yukarıdaki
uyarı metni ("virman muhtemelen reddedilecek, hiçbir şey yazılmaz, veri bozulmaz") kullanıcıya SÖYLENDİ ve panelin
kendi metnine de YAZILDI — kullanıcı bunu "biz virman fişiyle eksiye düşmedik mi, rezerv hammaddede iki deneme
yapmıştım, onlar eksiye düşürmüştü; depo sevk fişiyle eksiye düşülmüyordu sanki" diyerek SORGULADI. Salt okuma ile
(hiçbir şey yazılmadan) doğrudan kontrol edildi — kullanıcı HAKLI ÇIKTI:
- **`HM614.AA25.00`** ve **`HM614.SK30.00XYU18.00`**: `REZERV HAMMADDE (depo 4)` içinde, GERÇEKTEN **negatif**
  bakiyeler (**−670,856 kg** ve **−9,812 kg**). Tek hareket kaynağı ikisinde de **AYNI desen**: `sth_tip=1
  (ÇIKAN), sth_cins=3 (Stok Virman), sth_evraktip=6`, evrak serisi **"CNCT"** (bizim kendi sistemimizin ürettiği
  evrak no'su, sıra 49/50) — yani bu bizim "Sarfiyat (virman) fişi kes" mekanizmamızla (`previewVirman`,
  `mikro-stock.js`) GERÇEKTEN gönderilmiş bir ÇIKAN virman. Rezerv Hammadde'ye bu kodlar için HİÇ GİRİŞ (pozitif)
  hareketi YOK — yani depo zaten 0 bakiyedeyken bu virman **KABUL EDİLDİ** ve depoyu doğrudan eksiye düşürdü.
  (Muhtemel art alan: `material-depot.js`'in otomatik Merkez→Rezerv TRANSFER'i — CLAUDE.md §6 "G aşaması" satır
  1695-1696 — bu TAM KOD için gerçekten `400` ile REDDEDİLMİŞTİ, yani Rezerv'e hiç GİRİŞ gitmemişti; buna rağmen
  sonradan kesilen virman ÇIKAN sorgusuz kabul edildi.)
- **Yani TRANSFER (Depolar Arası Sevk Fişi) ile VİRMAN (Stok Virman Fişi) Mikro'da FARKLI davranıyor:** TRANSFER
  negatif stoğu TEMİZ REDDEDER (kanıtlı, §6 "Bitmiş ürün depo akışı" > "İlk tasarım YANLIŞTI"); **VİRMAN ÇIKAN
  negatif stoğu REDDETMEZ, SESSİZCE YAZAR** (şimdi kanıtlı) — ikisi AYNI "stok hareketi" ailesinden olsa da bu
  koruma yalnız TRANSFER'e özel, VİRMAN'a hiç uygulanmıyor.
- **Sonuç, HAMMADDE EKRANINDAKİ TAVSİYE İÇİN KRİTİK:** "Sayım sonrası yakalama" panelindeki "Merkez'de —" (hiç
  Mikro geçmişi olmayan) hammaddeler için "virman fişini yine de deneyin, Mikro reddeder, zarar vermez" tavsiyesi
  **YANLIŞ VE RİSKLİ** — Mikro muhtemelen bunu da KABUL EDİP Merkez'i eksiye düşürecektir (gerçek, var olmayan bir
  "negatif stok" kaydı oluşur, veri bozulur). Doğru tavsiye: Merkez'de hiç hareketi olmayan (gerçekten hiç teslim
  alınmamış/Mikro'ya hiç girilmemiş) bir hammadde için **ÖNCE gerçek bir GİRİŞ fişi girilmeli** (teslimatı Mikro'ya
  kaydetmek), SONRA sarfiyat virmanı kesilmeli — "önce dene, Mikro korur" YAKLAŞIMI TERK EDİLDİ.
- **DÜZELTİLDİ: panelin kendi uyarı metni artık DOĞRU, `catchUpHtml`** (`dashboard/planning-material.js`) — eski
  "Mikro muhtemelen reddedecek, hiçbir şey yazılmaz" metni kaldırıldı; artık **"Virman fişi kesmeyi yine de deneyip
  'reddeder' diye beklemeyin — Mikro'nun bu fiş türü negatif stoğu REDDETMEZ, sessizce eksi bakiye yazar (gerçek bir
  olayla kanıtlandı, Rezerv Hammadde'de iki kez yaşandı)"** diyor ve üç somut adım öneriyor (Mikro'dan yenile, GİRİŞ
  fişinin işlenip işlenmediğini kontrol et, yalnız elde olanı gönder).
- **AYRICA: "takip mekanizması" eklendi (2026-12-15, kullanıcı onayı — "evet ekle, takip mekanizması yap"):**
  kullanıcının asıl sorduğu soru buydu: "75 hammaddeden 20'sini gönderdim, kalan 10'u sonra göndereceğim — sistem
  hangi 20'yi gönderdiğimi hatırlayacak mı?" Eskiden `materialCatchUp()` SAF bir yeniden hesaplamaydı, "Virman fişi
  kes…" düğmesinin gönderdiği hiçbir şey KAYDEDİLMİYORDU — panel her açılışta TÜM kg'ı yeniden "gönderilecek" diye
  gösterirdi, ikinci kez gönderme (çifte Mikro kaydı) riski vardı. Yeni, ayrı bir ledger: **`backend/planning/
  material-catchup.js`** (`MaterialCatchupSends`, tablo `material_catchup_sends`, `(cutoff_ms, material_key)`
  bazında — `product-depot.js`/`quarantine-depot.js`'teki AYNI desen: her deneme — başarılı/başarısız — ayrı satır).
  `materialCatchUp()` artık her hammaddeye `sentKg` (bu `cutoffMs` için şimdiye kadar BAŞARIYLA gönderilen toplam)
  ve `remainingKg = max(0, kg - sentKg)` ekler; `shortKg` artık GROSS `kg` ile DEĞİL, bu `remainingKg` ile
  kıyaslanır (tamamı gönderilmiş bir hammadde, Merkez'in bakiyesi henüz güncellenmemiş olsa bile "eksik" GÖSTERİLMEZ).
  **Farklı bir `cutoffMs` (farklı bir sayım anı) TAMAMEN BAĞIMSIZ bir defterdir** — aynı hammaddenin başka bir
  sayımdaki gönderimi burada hiç GÖRÜNMEZ. Yeni uç: `POST /api/planning/material/catch-up/virman-send
  {cutoffMs, material, kg, note?}` (`hammadde`/write) — `mikro-stock.js`'in var olan `previewVirman`/`send`'ini
  AYNEN kullanır (Merkez, ÇIKAN, `sth_evraktip=6/tip=1/cins=3`), yeni bir Mikro yazma biçimi İCAT EDİLMEDİ, yalnız
  KAYDI eklendi. Ekran (`dashboard/planning-material.js`): "Kalan (kg)" başlığı + her satırda "✓ N kg gönderildi"
  rozeti (varsa); "Virman fişi kes…" düğmesi artık `remainingKg`'ı önceden doldurur (gross `kg`'ı değil) ve
  `data-catchup-cutoff` taşır; dialog bu modda Depo/Yön `<select>`'lerini `disabled` yapar (Merkez/Çıkan sabit —
  `sendVirman` zaten bunları SUNUCUDA sabitliyor, dropdown'ların göstermesi kozmetik, ama kullanıcıyı YANLIŞ bir
  depo/yön SEÇEBİLECEĞİ izlenimine sokmasın diye kilitlendi). **Testler:** `backend/planning/material.test.js`'e
  6 yeni test (kısmi gönderim + delta + tam tamamlanma, doğrulama hataları, yazma-kapalı kapısı, Mikro hata/yeniden
  deneme, cross-cutoff izolasyon, HTTP uç) + `backend/auth/policy.test.js`'e 1 satır. `npm test` 1090/1090 yeşil.
  **Tarayıcıda, GERÇEK Mikro'ya karşı uçtan uca sonradan doğrulandı** (2026-12-15, kullanıcı fabrika PC'sinden
  panelden 20 ayrı hammaddeyi üst üste gönderdi; salt okuma ile her birinin gerçekten `STOK_HAREKETLERI`'ne
  yazıldığı — evrak CNCT-56..75, doğru kg'larla — doğrulandı, bkz. aşağıdaki "cutoff sayfa yenilemede sıfırlanıyordu"
  bulgusu).
- **Rezerv Hammadde'deki bu iki negatif bakiye DÜZELTİLMEDİ** (hâlâ −670,856 / −9,812 kg olarak duruyor, Mikro'nun
  kendi defterinde) — bu bulgunun amacı yalnız mekanizmayı netleştirmekti, bu turda bir düzeltme fişi ATILMADI.

**GERÇEK HATA bulunup düzeltildi — "Sayım anı" sayfa yenilemede (F5) SIFIRLANIYORDU, bu yüzden "gönderildi" izleme
KOPUYORDU (2026-12-15, kullanıcı fabrika PC'sinden iki ekran görüntüsüyle buldu: "sayım sonrası ekranı tekrar
açtım ama gönderildi ibareleri yok, hangilerini sarf ettim bilemiyorum, F5 atınca gidiyor"):** yukarıdaki gönderim
takibi (`material-catchup.js`) GERÇEKTEN çalışıyordu (20 gerçek gönderim salt okuma ile doğrulandı, yukarıya
bakın) — ama `st.catchUpCutoff` (`dashboard/planning-material.js`) yalnız BELLEKTE tutuluyordu, `''` ile başlıyordu;
kullanıcı her sayfa yenilemesinde "Sayım anı" alanını ELLE yeniden yazmak zorundaydı. İki ekran görüntüsü arasında
cutoff **`01.12.2026 12:01`**'den **`01.12.2026 15:07`**'ye değişmişti — tek dakikalık bu fark bile
`material_catchup_sends`'in `(cutoffMs, materialKey)` anahtarlama ilkesi yüzünden (bilerek "farklı sayım =
bağımsız defter") TAMAMEN FARKLI, boş bir defter açtırıyordu: önceki 20 gönderim YENİ cutoff'ta hiç görünmüyordu,
"Kalan (kg)" sütunu GROSS değeri (sanki hiç gönderilmemiş gibi) gösteriyordu — kullanıcı haklı olarak "hangilerini
gönderdim bilemiyorum" diyordu.
- **Düzeltme: "Sayım anı" artık `localStorage`'da hatırlanıyor** (`CATCHUP_CUTOFF_KEY = 'cnc-pl-sayim-ani'`,
  `rememberedPerson`/`rememberPerson`'daki — `planning-common.js` — AYNI try/catch'li desen, yalnız bu özelliğe
  özel olduğu için `planning-material.js`'te yerel tutuldu): sayfa yenilense de AYNI cutoff kullanılmaya devam
  eder, hiç kasıtsız drift olmaz. **Ayrıca "Depo stoğu" sekmesi açılınca, hatırlanan bir cutoff varsa "Hesapla"ya
  basmaya gerek kalmadan OTOMATİK hesaplanıyor** (`loadStock()`'a eklenen `if (st.catchUpCutoff && !st.catchUp)
  await loadCatchUp();`) — kullanıcı F5 atınca "gönderildi" rozetleri ve "Kalan (kg)" kaldığı yerden, hiçbir ek
  tıklama gerekmeden görünür. Elle farklı bir tarih/saat girilirse o da hatırlanır (gerçekten yeni bir sayım
  başlatmak hâlâ mümkün, yalnız KASITSIZ drift önlendi).
- **Doğrulandı:** `npm test` 1090/1090 yeşil (saf dashboard JS, backend hiç değişmedi). Gerçek dev sunucusunda
  (localhost:3000) uçtan uca denendi: bir test cutoff'u girilip "Hesapla"ya basıldı → `localStorage.getItem(
  'cnc-pl-sayim-ani')` doğru değeri taşıdığı doğrulandı → sayfa TAMAMEN yeniden yüklendi (`navigate`, F5'in aynısı)
  → "Depo stoğu" sekmesine girilince "Sayım anı" alanı VE tüm hesap sonucu (iş emri satırı dahil) **otomatik,
  hiçbir tıklama olmadan** geri geldi. Test değeri temizlendi.
- **GERÇEK veriyle doğrulandı — fabrika PC'sindeki iki defter, salt okuma ile (Mikro'ya hiçbir şey yazılmadan)
  incelendi (2026-12-15, aynı gün):** `STOK_HAREKETLERI`'nden o günün TÜM gerçek hammadde (HM%) ÇIKAN CNCT
  kayıtları çekildi — **25 farklı hammadde, 26 kayıt, toplam 16.164,388 kg**. Yalnız **TEK bir hammadde**
  (`HM614.AA30.00XYU18.00`) gerçekten İKİ KEZ, farklı cutoff'lar altında gönderilmiş (792,492 kg @ 14:56 +
  284,529 kg @ 15:10 = 1.077,021 kg toplam) — diğer 24 hammadde her biri TEK bir cutoff altında, doğru şekilde
  tek sefer gönderilmiş. Yani sorun sanıldığından DAHA DAR kapsamlı (yalnız 1/25 hammadde), ama GERÇEKTEN var.

**Çözüm: `mergeCutoff(fromCutoffMs, toCutoffMs)` eklendi** (`material-catchup.js`, kullanıcının "tek saatte
birleştir ikisini de" isteğiyle, 2026-12-15) — iki FARKLI cutoff altında ayrı ayrı birikmiş gönderim geçmişini
TEK bir cutoff altında birleştirir. **SAF bir SQL re-key'dir** (`UPDATE material_catchup_sends SET cutoff_ms = ?
WHERE cutoff_ms = ?`) — Mikro'ya HİÇBİR İSTEK GİTMEZ, yalnız bizim kendi iç defterimizin satırları taşınır; aynı
hammaddenin iki parçası hedef cutoff'ta TOPLANIR (üzerine yazılmaz). Uç: `POST /api/planning/material/catch-up/
merge-cutoff {fromCutoffMs, toCutoffMs}` (`hammadde`/write — kardeş `virman-send` ucuyla AYNI yetki seviyesi,
zaten gerçek Mikro yazmasına güvenilen bir rolün bu çok daha güvenli iç-defter işlemine de güvenilmesi tutarlı).
**Hangi cutoff hedef olmalı (kullanıcıya SORULMADAN, gerekçeli bir varsayılanla karar verildi):** DAHA ERKEN olan
(12:01) hedef seçildi — daha geç bir cutoff'u hedef seçmek, 12:01-15:07 arasında üretilmiş ama henüz hiç
gönderilmemiş bir miktarı "zaten sayılmış" gibi gösterip SESSİZCE EKSİK BIRAKABİLİRDİ (gerçek stok açığı
oluşturma riski); erken cutoff'u hedef seçmek en kötü ihtimalle "kalan"ı OLDUĞUNDAN BİRAZ FAZLA gösterir (sonradan
Mikro'nun kendi eksi-stok reddiyle — Merkez Depo'da — zaten fark edilir, bkz. yukarıdaki `dep_EksiyeDusurenStkHar`
bulgusu), eksik bırakmaktan daha güvenli bir yanlış yön.
- **Dosya/UI tasarımı:** bilerek bir diyalog/düğme EKLENMEDİ (nadir, admin'in bir kerelik yapacağı bir bakım
  işlemi — bir UI inşa etmek bu kapsam için fazla ağırlık olurdu); API doğrudan çağrılır (bu oturumda GERÇEK
  fabrika sunucusuna karşı, salt okuma soruşturmasıyla AYNI yöntemle).
- **Testler:** `backend/planning/material.test.js`'e 3 yeni test (iki cutoff'ta ayrı ayrı gönderilmiş AYNI
  hammaddenin TOPLANDIĞI + dokunulmaması gereken başka bir hammaddenin ETKİLENMEDİĞİ + Mikro'ya HİÇ gidilmediği,
  doğrulama hataları, HTTP uç) + `backend/auth/policy.test.js`'e 1 satır (`hammadde`/write). `npm test` 1093/1093
  yeşil.
- **Ayrıca aynı oturumda: "Hammadde bazında" tablosunun kaydırma konumu, bir virman gönderildikten sonra EN BAŞA
  ATIYORDU** (kullanıcı fabrika PC'sinden ekran görüntüsüyle bildirdi: "her seferinde aşağı kaydırmak zorunda
  kalınıyor") — Siparişler ekranındaki AYNI kök neden (`.table-wrap`'in kendi iç kaydırması, `loadCatchUp()`'ın
  `$('body').innerHTML = stockHtml()` ile TÜM tabloyu yeniden kurması, eski `scrollTop` kaybı): yeni bir
  `data-role="byMaterialWrap"` işaretiyle eski/yeni scrollTop yakalanıp geri konuyor.
- **DENENMEDİ:** `mergeCutoff`'un gerçek fabrika PC'sinin GERÇEK verisine karşı çalıştırılması (yalnız kod/testle
  doğrulandı — bu, bir sonraki installer kurulana kadar bekliyor, çünkü bu uç henüz oradaki çalışan sürümde YOK);
  scroll-konumu düzeltmesinin tarayıcıda gerçek, çok satırlı bir listeyle uçtan uca denenmesi (yalnız kod
  incelemesiyle doğrulandı).
- **v1.0.38'e girdi** (`mergeCutoff` + scroll düzeltmesi), fabrika PC'sine henüz kurulmadı.

**Ek bulgu, AYNI gün — `HM614.AA30.00XYU18.00`'in çifte gönderimi cutoff karışıklığı DEĞİL, hammadde İKAMESİ
yüzünden (kullanıcı açıkladı):** bir iş emrinde `HM614.AA30.00XYU19.00` nominal hammadde olarak yazılıymış ama
gerçek üretim `HM614.AA30.00XYU18.00` (ikame/alternatif) ile yapılmış — iş emrine alternatif hammadde ALANI hiç
yazılmamış. Yönetici ile birlikte virman fişi girerken GERÇEĞİ yansıtmak için hammaddeyi elle `XYU18.00` olarak
girip göndermişler (muhtemelen İKİ AYRI iş emri/parti için, iki ayrı anda — 792,492 ve 284,529 kg). **Bu, cutoff
bucket'ları arasında bir hata DEĞİL** — ikisi de gerçek, meşru gönderim; `mergeCutoff`'un bunları TOPLAMASI
(1.077,021 kg) doğru sonuçtur, "düzeltilecek bir mükerrerlik" değil.
- **Ama bu AÇIKLAMA, farklı ve hâlâ AÇIK bir sorunu ortaya çıkardı:** `materialCatchUp()` bir iş emrinin "hangi
  hammaddeye ihtiyacı var" hesabını `w.usedMaterial ?? w.material` (iş emrinin KENDİ kayıtlı alanı) ile yapıyor
  (`consumptionOf`, bkz. `planning.js#materialCatchUp` satır ~1409-1414) — yani İKAME YAPILDIĞI ama iş emrinin
  "kullanılan hammadde" alanı DÜZELTİLMEDİĞİ sürece, sistem hâlâ `XYU19.00`'un kg ihtiyacını hesaplar; gönderim ise
  `XYU18.00` altında kayıtlı (`material_catchup_sends`, `materialKey()` yalnız Türkçe/büyük-küçük harf katlar,
  `XYU18`≠`XYU19`'u ASLA eşleştirmez) — **iki kod arasında köprü YOK**, bu yüzden `XYU19.00` hâlâ "gönderilmedi/
  kalan" görünebilir (salt okuma ile doğrulandı: `XYU19.00`'ın Mikro'da `STOK_HAREKETLERI`'nde **0 hareketi** var —
  bu kod GERÇEKTEN hiç kullanılmamış, tamamen "hayalet").
- **GERÇEK, KÖK NEDENLİ düzeltme: etkilenen iş emrinin "kullanılan hammadde" alanını `XYU18.00`'e düzeltmek**
  (Tezgah başı/İş emri formu "Düzenle" → `PUT .../work-orders/:no/fields`, zaten var olan uç) — bu, `materialCatchUp()`'ın
  gelecekte doğru kodu (`XYU18.00`) hesaplamasını sağlar, zaten gönderilmiş kg ile ÖRTÜŞÜR. **Kod/API değişikliği
  YAPILMADI** — hangi iş emri(leri) etkilendiği (planlama.db'de, bu makineden erişilemiyor) ve `XYU19.00`'un ŞU AN
  gerçekten "kalan" gösterip göstermediği (fabrika PC'sinin oturumuna/giriş bilgisine erişim yok) KULLANICIYA
  SORULDU, kod tarafında bir şey yapılmadı — asıl düzeltme iş emri verisinde, bu araç bunu OTOMATİK yapmaz.

**İki parçalı çözüm eklendi (2026-12-15, kullanıcının "geçmişteki eşleşmeyen virmanları kg'ya göre toplu bağla + bundan sonrası için farklı/ikame hammadde girilebilsin" onaylı planıyla):**
- **Parça 1 (geçmişi toplu eşleştirme — cutoff kayması ve ikame hammadde vakalarının ikisini de tek araçta çözer):**
  - `MaterialCatchupSends#findUnmatchedSends(cutoffMs)` (`backend/planning/material-catchup.js`): Mikro `STOK_HAREKETLERI`'nden Merkez Depo'nun (`sth_cikis_depo_no=1`, `sth_evraktip=6`, `sth_tip=1`, `sth_evrakno_seri='CNCT'`, `sth_iptal=0`) hedef `cutoffMs` defterinde henüz kayıtlı olmayan tüm gönderimlerini tarar; `materialCatchUp({ cutoffMs })`'un `remainingKg > 0` satırlarıyla yalnız kg bazında (`EPS = 0.01`) eşleştirir. 1'e çok ya da çoka 1 çakışan belirsiz kayıtları `ambiguousSends`/`ambiguousRows` olarak ayırır, asla otomatik önermez.
  - `MaterialCatchupSends#applyReconciliation({ cutoffMs, matches })`: yalnız adminin toplu onayladığı adayları yerel `material_catchup_sends` tablosuna `status='basarili'` olarak yazar — **Mikro'ya yeniden istek göndermez**; `(cutoff_ms, evrak_seri, evrak_sira)` üzerinde idempotent'tir.
  - Uçlar ve yetki: `GET /api/planning/material/catch-up/reconcile?cutoffMs=` (`hammadde:read`) ve `POST /api/planning/material/catch-up/reconcile` (`hammadde:write`, `backend/planning/routes.js`, `backend/auth/policy.js`). Ekran: `dashboard/planning-material.js` (`openReconcileDialog`, yalnız `canWrite('hammadde')` kullanıcısına görünür; toplu inceleme + "Tümünü onayla").
- **Parça 2 (bundan sonrası için ikame hammadde):**
  - `material_catchup_sends` tablosuna `migrate(db)` ile `sent_material TEXT` sütunu eklendi.
  - `sendVirman({ cutoffMs, material, kg, note, actualMaterial })` ve catch-up modundaki virman penceresi (`dashboard/planning-material.js`, Mikro canlı stok aramasıyla destekli serbest giriş) isteğe bağlı `actualMaterial` alır: Mikro'ya gerçek/ikame kod gönderilir, yerel defter ise nominal `(cutoff_ms, material_key)` altında tutulur.
  - `MaterialCatchupSends#sentMaterialsFor(cutoffMs, key)` → `materialCatchUp()` `byMaterial[].sentMaterials` döndürür; "Hammadde bazında" tablosunda nominal kodla birlikte `NOMİNAL → GERÇEK` şeklinde gösterilir (`canWrite('hammadde')` kapısıyla tutarlı).
- **Doğrulandı:** `backend/planning/material.test.js` (reconciliation, idempotency, belirsiz 1-N / N-1 ayrımı, `actualMaterial`, `sentMaterialsFor`, `sth_evraktip=6`/`sth_cikis_depo_no=1` SQL filtresi, HTTP `/catch-up/reconcile`) + `backend/auth/policy.test.js`; `node --check dashboard/planning-material.js` temiz ve tam test paketi (`npm test`, Windows sandbox dışında) 1100/1100 yeşil. **DENENMEDİ:** fabrika PC'sindeki canlı Mikro ve gerçek SQLite verisine karşı tarayıcıdan uçtan uca çalıştırma (v1.0.39 paketi üretildi, fabrika PC'sine henüz kurulmadı).

**DÜZELTME — yukarıdaki sonuç EKSİKTİ: koruma virman TÜRÜNE değil, DEPOYA bağlı (2026-12-15, kullanıcı fabrika
PC'sinden GERÇEK bir red ekran görüntüsüyle buldu — "niye böyle diyor, virman fişiyle eksiye düşebiliriz diye
konuşmuştuk"):** kullanıcı Hammadde ekranının "Sayım sonrası yakalama" panelinden Merkez Depo'da bir virman
ÇIKAN denedi (`HM617.YU36.00XYU18.00 TAV`, 2.527,435 kg) ve Mikro **TEMİZ BİR REDLE** reddetti:
`"Stok eksiye düşeceğinden,işlem kabul edilmedi."` — yukarıdaki sonucun TAM TERSİ bir davranış, AYNI virman
mekanizmasıyla (`sth_evraktip=6/tip=1/cins=3`). Salt okuma ile (hiçbir şey yazılmadan) kök neden bulundu:
- **Gerçek Merkez bakiyesi bu materyal için yalnız 2.408,9 kg'dı** (4 GİRİŞ hareketinin toplamı,
  `STOK_HAREKETLERI`'nden doğrudan hesaplandı) — istenen 2.527,435 kg bunu **118,5 kg aşıyordu**, yani bu RED
  GERÇEKTEN DOĞRU bir red (sistemin "yakalanacak" hesabının bu materyalde neden gerçek bakiyeyi aştığı ayrıca
  incelenmeli, ama Mikro'nun reddi kendi içinde tutarlı).
- **`DEPOLAR` tablosunda `dep_EksiyeDusurenStkHar` sütunu bulundu** (salt okuma): **MERKEZ DEPO (1) = `"3"`**,
  **GEÇİCİ (2) / HURDA (3) / KARANTİNA (5) / REZERV HAMMADDE (4) = HEPSİ `"0"`**. Yani negatif stok koruması
  **PER-DEPO bir Mikro ayarı** — yalnız Merkez Depo'da açık, projenin kendi ihtiyacıyla sonradan açılan diğer dört
  depoda (muhtemelen açılırken kimse bu ayarı elle değiştirmediği için Mikro'nun varsayılanı "0" = korumasız
  kaldığı için) kapalı. Rezerv Hammadde'deki iki negatif bakiye (−670,856 / −9,812 kg) SALT OKUMA ile TEKRAR
  doğrulandı — hâlâ aynı, hiç düzelmemiş — yani o depo GERÇEKTEN hâlâ korumasız, eski bulgu YANLIŞ DEĞİLDİ, yalnız
  TEK bir depoya (Rezerv Hammadde) dayanarak YANLIŞ GENELLENMİŞTİ ("virman hep korumasız" yerine doğrusu "virman,
  depo ayarına göre korumalı ya da korumasız").
  - `STOKLAR.sto_eksiyedusebilir_fl` (materyal bazlı bir aday sütun) KONTROL EDİLDİ ama üç materyalde de (iki eski
    + bu yeni materyal) aynı `false` değeri — yani FARKI AÇIKLAMIYOR, gerçek kontrol depo tarafında.
- **Pratik sonuç — Hammadde ekranındaki "Sayım sonrası yakalama" paneli İÇİN İYİ HABER:** bu panelin virman'ı
  (`material-catchup.js#sendVirman`) HER ZAMAN `MERKEZ_DEPO_NO`'yu hedefler (hardcoded, kullanıcı değiştiremez) —
  yani bu ARAÇ için Mikro'nun koruması GERÇEKTEN VAR ve ÇALIŞIYOR; panelin uyarı metni (`dashboard/planning-
  material.js` `catchUpHtml`) bunu yansıtacak şekilde DÜZELTİLDİ (artık "Merkez Depo'nun kendi eksi stok koruması
  var, reddedilirse hiçbir şey yazılmaz" diyor, eski "Mikro reddetmez, sessizce eksi yazar" iddiası yalnız diğer
  dört depo için doğru olduğu netleştirilerek metne eklendi). **Hammadde ekranının genel amaçlı "Sarfiyat (virman)
  fişi kes (Mikro)…" ve "Depolar arası sevkiyat (Mikro)…" düğmeleri hâlâ KULLANICIYA DEPO SEÇTİRİYOR** — kullanıcı
  bilerek Geçici/Hurda/Karantina/Rezerv Hammadde seçerse koruma YOK, bu depolar için eski uyarı (sessizce eksi
  yazabilir) hâlâ geçerli ve hâlâ panelde duruyor (yalnız Sayım'ın catch-up uyarısı düzeltildi, genel dialog'un
  metni BU turda değiştirilmedi).
- **DENENMEDİ/AÇIK:** `dep_EksiyeDusurenStkHar`'ın `"3"` değerinin TAM semantiği (bitmask mı, hareket tipi kodu mu —
  yalnız "Merkez=korumalı, diğer dördü=korumasız" EMPİRİK sonucu kullanıldı, değerin kendisi deşifre edilmedi);
  virman GİREN yönünün de depo bazlı aynı davranışı gösterip göstermediği (yalnız ÇIKAN kanıtlandı, iki yönde de);
  diğer dört depoya da `dep_EksiyeDusurenStkHar` ayarını açmanın (Mikro'nun kendi ekranından, bir yönetici kararı)
  bu projenin akışlarını (ör. `material-depot.js`'in Merkez→Rezerv otomatik rezervasyonu) nasıl etkileyeceği —
  kullanıcıya/yöneticiye SORULMADI, sistem kendiliğinden bir ayar değiştirmedi.

**GERÇEK HATA bulunup düzeltildi — `MATERIAL_STOCK_SQL` dönen `stok_kod` sonunda BOŞLUKLU geliyordu, satırların
%42'si "kayıt yok" gösteriyordu (2026-12-01, kullanıcı fabrika PC'sinden gerçek bir sayım satırını — `HM614.YU23.00XYU16.00`
— test ederken buldu):** kullanıcı Sayım ekranında bu kodu "Hammadde seç ve onayla…" ile elle bağlamaya çalışınca
`"Depo stoğunda bu kodla ... kayıt yok"` (404) aldı; Mikro'da aramayla (ekran görüntüsüyle) kodun GERÇEKTEN var olduğunu
gösterdi. İlk tahmin ("bu depoda hiç hareketi yoktur" — `STOK_HAREKETLERI`'nin hareket-bazlı doğası gereği teorik olarak
mümkün bir durum) salt okuma ile (`.claude/mikro.env`, gerçek Mikro'ya karşı, sıfır risk) test edilip **YANLIŞ** çıktı:
bu kodun Merkez Depo'da (1) GERÇEKTEN 9 hareketi var, net bakiye **+1.676 kg**; `MATERIAL_STOCK_SQL`'i bu TEK koda filtreleyip
doğrudan çalıştırınca da depo 1 için `mevcut:1676` satırı DÖNDÜ. Yani veri Mikro'da hazırdı, uygulamaya hiç GİRMEMİŞTİ demek
yanlıştı — asıl soru "neden `material_stock`a yazılmadı" oldu.
- **Kök neden:** `STOKLAR.sto_kod` gerçek Mikro'da sabit genişlikte (sondan boşluklu) bir alan — proje bunu zaten biliyordu
  (`MATERIAL_STOCK_SQL`'in JOIN'i `ON RTRIM(st.sto_kod) = x.stok_kod` ile ve iç `STOK_HAREKETLERI` alt sorguları
  `RTRIM(sth_stok_kod)` ile bu sorunu ÖNGÖRMÜŞTÜ) — **AMA dış SELECT'in kendisi** (`SELECT st.sto_kod AS stok_kod, ...`,
  yani GERÇEKTEN `material_stock`a yazılan/dönen değer) RTRIM'siz bırakılmıştı. Sonuç: `STOK_HAREKETLERI`'nde hareketi
  olan HER materyal, sonunda görünmez bir boşlukla `material_stock`a yazılıyordu (ör. `"HM614.YU23.00XYU16.00 "`, 22
  karakter) — `material_key` (`materialKey()` zaten `.trim()` ediyor, bu yüzden bulanık/anahtar bazlı arama ETKİLENMEDİ)
  değil, yalnız `stock_code` (TAM eşleşme — Sayım'ın elle seç/onayla akışı, `getMaterialStockByCode` — kirliydi.
  **Gerçek bu makinedeki bir scratch kopyada ölçüldü: 215 satırın TAM 90'ı (%42) sonunda boşluklu çıktı.** Her tam-eşleşme
  araması (temiz kod) bu kirli anahtarla asla eşleşmiyor, "kayıt yok" diye görünüyordu — veri eksik değildi, YANLIŞ anahtarla
  saklanmıştı.
- **Düzeltme, İKİ KATMANLI** (`backend/planning/mikro.js`): (1) `MATERIAL_STOCK_SQL`'in dış SELECT'i de `RTRIM(st.sto_kod)`
  oldu (GROUP BY'daki ifade de aynı şekilde güncellendi — SQL Server GROUP BY listesiyle SELECT ifadesi birebir eşleşmeli);
  (2) savunmacı ikinci katman, `refresh()`'in `stokRowsForDb` eşlemesinde `stockCode: String(r.stok_kod).trim()` — SQL metni
  ileride yeniden bozulsa/değişse bile client tarafı temiz tutar (ikinci katman olmadan bir unit test bile bu sınıf hatayı
  YAKALAYAMAZDI, çünkü testler gerçek SQL metnini hiç çalıştırmıyor, yalnız `sqlQuery`'nin mock dönüşünü işliyor).
- **Kendiliğinden iyileşme:** `replaceMaterialStock`'un TAM DEĞİŞTİRME mantığı sayesinde düzeltmeden sonraki İLK
  "Mikro'dan yenile" tıklaması ek bir göç betiği GEREKTİRMEDEN kendiliğinden temizliyor — yeni (temiz) anahtar "eklenen",
  eski (kirli) anahtar bir daha hiç "görülmediği" için "kaldırılan" sayılıyor. Gerçek bu makinedeki scratch kopyada
  doğrulandı: düzeltmeden SONRAKİ refresh **"Hammadde depo stoğu: 90 yeni, 0 güncellendi, 90 artık yok"** dedi — tam
  90/90, önceki ölçümdeki kirli satır sayısıyla birebir; ardından `HM614.YU23.00XYU16.00` için depo 1'de temiz, 21
  karakterlik (boşluksuz) `stock_code` ve `on_hand_kg:1676` doğrulandı, veritabanında sonunda boşluklu TEK satır kalmadı.
- **AYRI, bununla birlikte bulunan bir UI hatası da düzeltildi:** `dashboard/planning-mikro.js`'teki "Mikro'dan al"
  özet penceresinin "değişiklik var mı" hesabı (`changed`) yalnız `t.lines`/`t.products`'a bakıyordu, **`t.stock`
  (hammadde depo stoğu) hiç sayılmıyordu** — hammadde tarafında gerçekten satır eklenmiş/güncellenmiş olsa bile banner
  "uygulamadaki kayıtlarda değişiklik çıkmadı" diyebiliyordu (kullanıcının az önce gördüğü asıl bildirim buydu). Düzeltildi:
  `changed` artık `t.stock.added+updated+removed`'ı da kapsıyor, detay listesine **"Hammadde depo stoğu: N yeni, M
  güncellendi(, K artık yok)"** satırı eklendi — yukarıdaki kendiliğinden-iyileşme testinde bu satırın gerçekten doğru
  sayılarla (90/0/90) göründüğü tarayıcıda görsel olarak da doğrulandı.
- **Testler:** `mikro.test.js`'e yeni test (`MATERIAL_STOCK_SQL`'den sonunda boşluklu `stok_kod` gelse bile — mock gerçek
  SQL'i hiç çalıştırmadığı için senaryo doğrudan simüle edildi — `stock_code`'un temiz saklandığı, temiz kodla TAM eşleşmenin
  çalıştığı, kirli kodla aramanın artık hiç sonuç vermediği). `npm test` 971/971 yeşil.
- **Tarayıcıda, GERÇEK Mikro'ya karşı (izole scratch sunucu — bu makinenin `data/planlama.db`'sinin bir KOPYASI, gerçek
  dosyaya dokunulmadı) uçtan uca doğrulandı:** düzeltmeden ÖNCEki kopyada 215 satırın 90'ı kirliydi (doğrulandı) → düzeltme
  sonrası aynı kopyada yeniden "Mikro'dan yenile" → "90 yeni, 0 güncellendi, 90 artık yok" → `HM614.YU23.00XYU16.00` artık
  temiz anahtarla, doğru kg'la duruyor, kirli satır kalmadı.
- **DENENMEDİ:** bu düzeltmenin gerçek fabrika PC'sinin (192.168.1.50) kendi `data/planlama.db`'sinde çalıştırılması —
  kullanıcı orada "Mikro'dan al" tıklayıp "3.403 satır okundu, değişiklik çıkmadı" gördüğünde (bu konuşmanın başlangıç
  noktası) muhtemelen AYNI kirlilik oradaki tabloda da mevcuttu (aynı kök sebep); bu düzeltme oraya ULAŞMADAN (kod
  güncellemesi/yeniden başlatma) kendiliğinden düzelmez. Kullanıcı bu kod güncellemesinden sonra "Mikro'dan yenile"yi
  gerçek sunucuda TEKRAR çalıştırıp hem "Hammadde depo stoğu: ... artık yok" satırını hem HM614 satırının Sayım'da artık
  bulunabildiğini doğrulamalı.

### Sarfiyat/fiş listesinden "gizleme" — iş emri KAYDI SİLİNMEZ (2026-11-30, kullanıcı isteği, aynı oturum)

Kullanıcı: "sayım bugün yapıldı ya eskiden bitirilmiş iş emirlerini bu ekrandan silebilmek istiyorum" — Hammadde ekranının
"Sarfiyat ve fiş" listesindeki ESKİ, artık ilgisiz (fişi hiç girilmemiş) iş emirlerini temizlemek istiyordu. **Netleştirme
soruları sonrası** (geri dönüşsüz/FK'lerle dolu gerçek bir silme ile karıştırılmasın diye): (1) yalnız BU RAPORDAN
kaldırılsın — iş emri kaydı, kasa/kart, ölçümler, GKK/ilk onay bağlantısı vb. HER ŞEY sistemde kalır; (2) yalnız Mikro
fişi HENÜZ GİRİLMEMİŞ ("bekliyor") iş emirleri gizlenebilsin.

- **Mekanizma: yeni `work_orders.fis_excluded_at`/`fis_excluded_by` sütunu** (markFis/clearFis'in `fis_at`/`fis_by` ile
  AYNI deseni) — **SİLME DEĞİL, gösterim filtresi.** `materialConsumption()` artık `hidden` parametresi alır: `false`
  (varsayılan) gizlenmiş satırları listeden/toplamlardan/"Fişi bekleyenlerin hepsini seç"ten TAMAMEN çıkarır; `true`
  TERSİNE yalnız gizlenmiş satırları döner (`fis` filtresi bu modda yoksayılır — gizlenebilen satırlar zaten hep
  'bekliyor'). `totals.hidden` HER ZAMAN o aralıktaki gizli satır SAYISINI verir (ekran küçük bir "Gizlenenler (N)"
  bağlantısı gösterebilsin diye) — `hidden` parametresinden bağımsız hesaplanır.
- **Yeni metodlar `hideConsumption`/`unhideConsumption`** (`planning.js`, `markFis`/`clearFis` ile BİREBİR aynı iskelet):
  gizleme yalnız `status==='bitti' && fisAt==null` iş emrinde çalışır (zaten gizliyse no-op, hata vermez); geri getirme
  (`unhideConsumption`) herhangi bir kısıt taşımaz. İkisi de iş emri geçmişine (`work_order_events`) yazar
  (`sarfiyat-listesinden-gizlendi`/`sarfiyat-listesine-geri-eklendi`, `dashboard/planning-workorders.js`'teki
  `EVENT_LABEL`'a Türkçe etiketleri eklendi).
- **Uçlar:** `POST /api/planning/material/consumption/hide {orders[]}` · `POST .../consumption/unhide {orders[]}` —
  `fis`/`fis/undo` ile AYNI yetki (`hammadde`/yazma). `GET .../consumption` artık `?hidden=1` alır.
- **Ekran** (`dashboard/planning-material.js`): "İş emri bazında" başlığının yanında (yalnız gizli satır varsa)
  **"Gizlenenler (N)…"** bağlantısı — bir modal açar (seçili tarih aralığındaki gizli satırlar, tek tek ya da toplu
  "Geri göster"). Satır düzeyinde (fişi bekleyen her satırda) **"Gizle…"**, toplu seçimde (zaten var olan "Seçilenleri
  Mikro'ya girildi işaretle" checkbox mekanizmasını PAYLAŞIR, yeni bir seçim UI'ı İCAT EDİLMEDİ) **"Seçilenleri gizle
  (N)…"** — ikisi de `window.confirm()` ile onay ister ve ne olduğunu/olmadığını AÇIKÇA yazar ("iş emri KAYDI silinmez,
  yalnız bu rapordan çıkar, Gizlenenler ile geri getirilebilir").
- **Testler:** `material.test.js` (gizleme kuralları — bad-status/fis-exists/no-op —, normal listeden tam çıkarma +
  `totals.hidden` + `hidden:true` görünümü, iş emri kaydının gerçekten durduğu doğrulaması, geri getirme + `not-hidden`
  hatası; HTTP uçtan uca) + `policy.test.js`. `npm test` 970/970 yeşil.
- **Tarayıcıda gerçek sunucuya (izole scratch, AUTH_DISABLED) karşı uçtan uca doğrulandı:** gerçek bir iş emri
  `finish-manual` ile bitirilip (API ile, kolaylık için) **API üzerinden gizlendi** (`window.confirm()` bu tarayıcı
  aracında otomatik "iptal" döndüğü için buton tıklamasıyla DENENEMEDİ — projedeki diğer confirm-gated silme/iade
  butonlarıyla AYNI bilinen ortam sınırı) → sayfa yenilenince Sarfiyat KPI'ları "0 kg/0 iş emri" oldu, "Hammadde
  bazında" tablosu boşaldı, "Gizlenenler (1)…" bağlantısı doğru belirdi → modal açıldı, gizli satır doğru göründü →
  **"Geri göster" GERÇEK TIKLAMAYLA denendi** (bu buton confirm gerektirmiyor) → modal "Bu aralıkta gizlenmiş iş emri
  yok" oldu ve arkadaki Sarfiyat KPI'ları ANINDA (sayfa yenilenmeden) "1,5 kg/1 iş emri" olarak geri geldi.
- **DENENMEDİ:** "Gizle…"/"Seçilenleri gizle…" butonlarının gerçek tıklamayla (confirm dahil) uçtan uca akışı (yalnız
  API + reaktif liste güncellemesi doğrulandı); gerçek fabrika verisiyle/fabrika PC'sinde kullanım.

### Ölçüm Cihazları Takip (EYS.LS.006 "Ölçüm Cihazları Takip Listesi") — 2026-11-05, kullanıcı isteği

Kalite biriminin ve üretimin kullandığı mastar/kumpas/mihengir/görüş sistemi vb. **fiziksel ölçüm ekipmanının
envanteri** ve kalibrasyon zamanlaması. Kullanıcının isteği: "kalibrasyon zamanı geldi mi, şu an kalibrasyonda mı
bunları takip etmek"; yeni cihaz ekleme ("yeniler de satın alınıyor" — kategori **kısıtlanmadan** serbest metin);
Setup.exe ile ilk kurulumda gerçek Excel'den mevcut hâli aktarmak için bir "ekle" butonu; satırlar iş emirlerindeki
gibi **yeşil/sarı/kırmızı** boyalı, kalibrasyon durumuna göre.

- **`measure.js`'teki `DEVICES`'tan (Ölçü Kontrolü'nde bir karakteristiğin HANGİ CİHAZ TÜRÜYLE ölçüldüğü, dar bir
  alan) BİLİNÇLİ OLARAK AYRI:** bu modül fiziksel cihazların kendi envanter kaydı (Takip No, seri no, kalibrasyon
  tarihi…); `products`/ölçü planıyla da bağlanmaz (Numune Takip/Fiyat çalışması'yla aynı ilke).
- **Kalibrasyon durumu gerçek EYS.LS.006 Excel'indeki koşullu biçimlendirme kurallarıyla BİREBİR aynı** (tahmin
  edilmedi; gerçek dosyanın `openpyxl` ile koşullu biçimlendirme kuralları/formülleri okunup çözüldü): ay sınırı
  bazlı, gün sayısı DEĞİL —
  - **yeşil (`yesil`):** gelecek kalibrasyon tarihi, bugünden 2 ay sonraki ayın 1'ine eşit ya da ondan ileride.
  - **sarı (`sari`):** bugünden 1 ay sonraki ayın 1'i ile 2 ay sonraki ayın 1'i arasında (kalibrasyon vaktine 1 ay
    var) — bu yüzden örneğin bugün 2026-11-04 iken 2026-11-28 tarihi hâlâ "kırmızı" çıkar (28 Kasım, 1 Aralık ayının
    başlangıcından ÖNCE): gerçek dosyada doğrulandı, günlük sayıma göre "yakın ama henüz gelmedi" sanılabilirdi.
  - **kırmızı (`kirmizi`):** bugünden 1 ay sonraki ayın 1'inden ÖNCE (zamanı gelmiş/geçmiş).
  - **bilinmiyor:** tarih hiç girilmemiş (Excel'de boş hücre hiç renklenmiyordu; biz sessizce atlamak yerine ayrı bir
    ikon+etiketle gösteriyoruz, CLAUDE.md §7 "renk tek başına anlam taşımaz").
  - **Kayıt "pasif" (kullanım dışı) ise kalibrasyon alarmı BASTIRILIR** (emekliye ayrılmış bir cihazın süresi geçmiş
    gibi görünmesin) — liste/detayda `calibration: 'pasif'` döner, kırmızı/sarı/yeşil hiçbiri değil.
- **Kategori serbest metin, sabit bir liste DEĞİL** (kullanıcının "yeniler de satın alınıyor" kararı): yalnız
  "Cihaz kategorisi" ve "Cihaz tanımı" zorunlu, kalan ~16 alan (Takip No, seri no, model-marka, ölçüm aralığı,
  çözünürlük, sapma durumu, kalibrasyon tarihi/firması/gelecek tarihi, bölüm-alt bölüm, teslim alan/tarihi, hata
  bilgisi, not…) zamanla doldurulur.
- **Excel'den içeri aktarma — Setup.exe sonrası İLK SEFER için** (`importXlsx`): `findDeviceHeader` başlık satırını
  ilk 12 satırda arar (form başlığı/lejant üstte olabilir, GKK/ilk onay'daki `findGkkHeader` deseniyle aynı). Boş
  satırlar (kategori VE tanım ikisi de boş) sessizce atlanır; **Takip No zaten kayıtlıysa o satır atlanır** (büyük/
  küçük harf ve Türkçe harf duyarsız, `foldTr`) — tekrar yüklemek (ya da iki kez tıklamak) kazara yinelenmiş cihaz
  yaratmaz, eski iş emri geçişindeki idempotentlik ilkesiyle aynı. Uyarılar (kategori/tanım eksik, geçersiz tarih
  biçimi…) satır numarasıyla listelenir, en çok 25 + "daha fazla var" notu; tek satırın hata vermesi `try/catch` ile
  izole edilir, bir bozuk satır tüm içeri almayı düşürmez.
  **Gerçek EYS.LS.006 dosyasıyla uçtan uca denendi (2026-11-05, kullanıcının `Downloads` klasöründeki gerçek dosya,
  `POST /api/planning/devices/import`'a ham baytlarla):** 175 satır bulundu, **169 eklendi, 6 atlandı** (1 geçersiz
  tarih biçimi, 4 **dosyanın kendi içindeki** tekrarlanan Takip No — gerçek listede birkaç satır zaten yinelenmiş
  duruyormuş, 1 kategori/tanım eksik). Liste ekranında 172 kayıt (169 gerçek + 3 bu oturumda test için eklenip
  temizlenen sentetik cihaz) doğru göründü; varsayılan "Aktif" süzgeciyle 159 (13 kayıt gerçek dosyada "pasif"
  işaretliymiş, kalibrasyon alarmı doğru şekilde bastırıldı).
- **Satır rengi + ikon + etiket birlikte** (`rowClass()`/`CAL_CHIP`, iş emirlerindeki `.pl-done`/`.pl-waiting`/
  `.pl-rejected` CSS ailesiyle AYNI, yeni CSS eklenmedi): ✓ kalibrasyonlu (yeşil) / ◔ vaktine 1 ay var (sarı) / ✕
  zamanı gelmiş (kırmızı) / tarih yok (nötr) / pasif (soluk). Tarayıcıda üç senaryo da (kırmızı/sarı/yeşil tarih
  girilerek) oluşturulup doğru renk+ikonla göründüğü, "Kalibrasyon" süzgecinin doğru filtrelediği doğrulandı.
- **Yazdırma:** "Listeyi yazdır" (A4 dikey, `openListPrint`, GKK/numune/hurda ile aynı desen) — EYS.LS.006 etiketi
  ve tarih başlıkta, tarayıcıda önizlemesi doğrulandı.
- **Ekran yetkisi** (esnek rol sistemi): `shared/screens.js`/`dashboard/screens.js`'e `olcucihazlari`
  (`writable:true`, Kalite grubunda GKK/İlk onay/Ölçü raporlarının hemen ardında) eklendi; `backend/auth/policy.js`
  `SCREEN_ROUTES`'a GET/POST `/api/planning/devices` ve GET/PUT `/api/planning/devices/:id` (okuma/yazma); **silme
  (`DELETE .../:id`) ve Excel içeri aktarma (`POST .../import`) kayıtsız bırakıldı → varsayılan reddet, admin'e
  düşer** (Hurda Girişi'ndeki "idari işlemler admin'e" deseniyle aynı — Setup sonrası ilk aktarım ve yanlış kaydı
  silme geri dönüşsüz/hassas işlemler).
- **Dosyalar:** `backend/planning/measuring-devices.js` (`MeasuringDevices` sınıfı + saf `calibrationStatus()`
  fonksiyonu, tablo `measuring_devices`, `planlama.db`'de kendi `CREATE TABLE IF NOT EXISTS`'i ile — diğer alt
  modüllerle aynı, hangi modülden önce ilklenirse ilklensin bağımsız çalışır), `planning.js` (`this.measuringDevices`),
  `routes.js`, `dashboard/planning-devices.js` (liste + yeni/düzenle penceresi + içeri aktarma penceresi),
  `dashboard/planning-view.js` (TABS girdisi, Kalite grubu).
- **Uçlar:** `GET/POST /api/planning/devices` (liste `?q=&active=&usable=&calibration=` / yeni cihaz ekle) ·
  `POST /api/planning/devices/import` (gövde = ham `.xlsx`, admin) · `GET/PUT /api/planning/devices/:id` (ayrıntı —
  kalibrasyon durumu hesaplanır — / düzenle) · `DELETE .../devices/:id` (admin).
- **Doğrulama:** `backend/planning/measuring-devices.test.js` (11 test: `calibrationStatus()` ay sınırları, CRUD,
  liste süzgeçleri — pasifin alarmı bastırması dahil —, silme, `importXlsx()` üç senaryo — gerçekçi dosya, boş/
  geçersiz satır + tekrar yüklemede dedup, başlık bulunamama hatası —, uçtan uca HTTP). `npm test` 654/654 yeşil
  (yeni ekran eklenince `apps.test.js`/`features.test.js`'teki sabit sekme sayısı/listesi güncellendi, Hurda
  Girişi'nde olduğu gibi). Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı uçtan uca denendi: boş liste → yeni
  cihaz ekleme (kırmızı/sarı/yeşil üç senaryo) → satır rengi+ikon doğru → kalibrasyon süzgeci doğru filtreledi →
  **gerçek EYS.LS.006 dosyasının içeri aktarımı** (169/175 gerçek cihaz) → yazdırma önizlemesi; test için eklenen
  3 sentetik cihaz `DELETE` ile temizlendi, gerçek 169 kayıt dev veritabanında kaldı.
- **DENENMEDİ:** gerçek yazıcıdan A4 baskı ve kâğıt EYS.LS.006 ile yan yana karşılaştırma; tarayıcıdan native dosya
  seçiciyle içeri aktarma (bu oturumda da yalnız HTTP uca ham bayt göndererek test edildi — projedeki diğer
  Excel içeri alma özellikleriyle aynı, bilinen sınır); fabrika PC'sinde Setup.exe sonrası gerçek ilk kurulum
  akışı; kullanıcının "şu an kalibrasyonda mı" ifadesindeki ayrı bir "kalibrasyonda" durumu AYRICA MODELLENMEDİ —
  `usable: 'kullanilamaz'` (kullanılamaz/arızalı) alanı en yakın karşılığı, kalibrasyona gönderilmiş/geri bekleniyor
  diye ayrı bir durum yok (gerçek Excel'de de böyle bir sütun yoktu, yalnız Cihaz Durumu Kullanılabilir/Kullanılamaz).
- **Liste ekranına "Bölüm" sütunu + kalibrasyon tarihi girilince gelecek tarihin otomatik 1 yıl ileri atması (2026-11-27,
  kullanıcı isteği):** "Bölüm-alt bölüm" (zimmet/konum) eskiden yalnız "Düzenle" penceresinde görünüyordu, kullanıcı
  bunu doğrudan liste ekranında görmek istedi — backend'de zaten `department` alanı vardı (`row()`/`list()`), yalnız
  `dashboard/planning-devices.js` tabloya hiç eklemiyordu: "Kategori/Takip no/Cihaz tanımı/Seri no" ile "Kalibrasyon"
  arasına **"Bölüm"** sütunu eklendi (hem ekran tablosuna hem "Listeyi yazdır" önizlemesine — ikisi aynı veriyi
  gösterdiği için tutarlılık amacıyla). Ayrıca "Kalibrasyon tarihi" alanı girilince/değişince "Gelecek kalibrasyon
  tarihi" **otomatik** aynı gün/ay, bir yıl sonraya ayarlanır (`plusOneYear`, saf string işlemi — `Date` nesnesi
  KULLANILMADI, "27.11.2026 → 27.11.2027" gibi yıl basamağını artırmak yeterli ve `Date`'in artık yıl/devrilme
  tuhaflıklarından kaçınıyor); alan hâlâ normal, elle değiştirilebilir bir `<input type="date">`, yalnız varsayılan
  değeri bu şekilde önerilir (üzerine yazar, yalnız boşsa doldurmaz — kullanıcının "direkt olarak … olsun" sözüyle
  tutarlı). **Tamamen frontend (`dashboard/planning-devices.js`), backend'de hiçbir değişiklik gerekmedi** (bu yüzden
  `npm test` 945/945 — sayı değişmedi). Tarayıcıda gerçek sunucuya (izole, AUTH_DISABLED) karşı uçtan uca doğrulandı:
  test cihazına Kalibrasyon tarihi `2026-11-27` (`form_input` ile) girilince Gelecek kalibrasyon tarihi aynı anda
  `27.11.2027` oldu; kaydedilince hem liste tablosunda hem yazdırma önizlemesinde "BÖLÜM" sütununda doğru Türkçe
  metin (`KALİTE ODASI - ÜRETİM`, `title` ile tam metin) göründü. **v1.0.16 fabrika PC'sinde (192.168.1.50) gerçek
  157 cihazla denendi (2026-11-27)** — kullanıcı ekran görüntüsüyle GERÇEK bir sorun buldu: "Bölüm" sütunu (ör.
  "KALİTE ODASI - ÜRETİM") birkaç harfe kırpılıyordu ("KALİT…"), okunamıyordu. **Kök neden:** aynı tabloda ZATEN
  başka bir `.trunc` sütunu (Cihaz tanımı) vardı; `.trunc`'ın `max-width:1px` hilesi (birden fazla `.trunc` sütunu
  olunca paylaşılacak az alanı aralarında öngörülemez şekilde bölüştürüyor) iki sütun arasında dağılınca Bölüm'e
  neredeyse hiç pay düşmüyordu — İş emirleri listesindeki "ürün kodu kırpılıyordu" (2026-11-13) hatasıyla AYNI kök
  neden sınıfı (birden fazla kırpılan sütunun aynı tabloda rekabeti), farklı belirti. **Düzeltme:** `.prod-name`
  (sabit `max-width` px) deseniyle aynı, ama tek başına bir `<td>` için genelleştirilmiş yeni bir CSS sınıfı —
  `.tbl td.trunc-wide{max-width:220px;...}` (`styles.css`) — `.trunc`'ın 1px hilesi YERİNE; Bölüm hücresi artık bu
  sınıfı kullanıyor. **Tamamen CSS + tek sınıf değişikliği, backend/JS mantığı değişmedi**, `npm test` 945/945
  (sayı değişmedi). Tarayıcıda (izole, AUTH_DISABLED, gerçek içerikle — "KALİTE ODASI - ÜRETİM", "ÜRETİM" gibi 5
  sentetik cihaz) uçtan uca doğrulandı: hücre artık 154px genişlikte, hiç kırpılmadan (`scrollWidth===clientWidth`)
  tam metni gösteriyor; `title` (hover'da tam metin) hâlâ duruyor. **v1.0.17'ye girdi** (aşağıya bakın).
- **"Not" ve "Hata bilgisi" doluysa liste ekranında tik (2026-11-27, kullanıcı isteği — "aynı fiyat çalışması
  kısmındaki gibi"):** bu iki alan yalnız "Düzenle" penceresinde görünüyordu, listede hangi cihazın notu/hata kaydı
  olduğunu görmek için açmak gerekiyordu. `planning-price.js`'in "Not" sütunuyla BİREBİR AYNI desen (`.ctr` + doluysa
  ortalanmış `✓` ve hücrenin `title`'ında tam metin, boşsa soluk `—`) — yeni bir CSS/yardımcı İCAT EDİLMEDİ, var olan
  `.tbl td.ctr` sınıfı (fiyat çalışması için 2026-11-19'da eklenmişti) yeniden kullanıldı. Cihaz durumu ile Dosya
  sütunu arasına **"Not"** ve **"Hata"** sütunları eklendi; backend zaten `note`/`issueNote` alanlarını dönüyordu
  (`row()`), hiçbir backend değişikliği gerekmedi. `npm test` 945/945 (sayı değişmedi). Tarayıcıda (izole,
  AUTH_DISABLED, 4 sentetik cihaz — notu olan/hatası olan/ikisi de olan/hiçbiri olmayan) uçtan uca doğrulandı: dört
  kombinasyon da doğru ✓/— gösterdi, `title` doğru tam metni taşıdı. **Yalnız ekran tablosuna eklendi, "Listeyi
  yazdır" önizlemesine BİLEREK eklenmedi** (kullanıcı yalnız ekranı istedi, kağıt form zaten tam metni basmıyor).
  **v1.0.18'e girdi** (aşağıya bakın).
- **"Mastar özelliği" ve "Ölçüm aralığı" sütun olarak eklendi + "Bölüm" filtresindeki yinelenen kayıt düzeltildi
  (2026-12-09, kullanıcı isteği + ekran görüntüsüyle bulunan gerçek bir hata):** ürün tanıtımındaki `gaugeType`
  ("Mastar özelliği": halka mı tampon mu) ve `measureRange` ("Ölçüm aralığı": konik mi geçer/geçmez mi) alanları
  önceden yalnız "Düzenle" penceresinde görünüyordu — kullanıcı ikisinin de LİSTEDE sütun olarak görünmesini istedi.
  Backend hiç değişmedi (ikisi de zaten `row()`/API'den dönüyordu); Seri no ile Bölüm arasına iki sütun eklendi, hem
  ekran tablosuna hem "Listeyi yazdır" önizlemesine (EYS.LS.006'da da bu iki sütun var).
  **Aynı anda bulunan GERÇEK bir hata: "Bölüm" filtresinin açılır kutusu aynı bölümü BİRDEN FAZLA satır olarak
  gösteriyordu** — kullanıcı ekran görüntüsüyle gösterdi: "KALİTE ODASI - ÜRETİM" / "KALİTE ODASI- ÜRETİM" (tire
  öncesi boşluk eksik), "ÜRETİM - CNC Operatörü" / "ÜRETİM -CNC OPERATÖRÜ" (boşluk + büyük/küçük harf farkı), hatta
  "KALİTE YEDEK" görünüşte BİREBİR aynı yazımla iki kez. Kök neden `departments()`'ın ham `SELECT DISTINCT` listesini
  hiç normalize etmeden döndürmesiydi. **Düzeltme (`backend/planning/measuring-devices.js`):** yeni `deptKey(value)`
  — `foldTr` (Türkçe harf + büyük/küçük harf duyarsız) + TÜM boşluk/tire atılır — yalnız KARŞILAŞTIRMA/GRUPLAMA için,
  orijinal yazım hiçbir yerde DEĞİŞTİRİLMEZ (veritabanındaki satırlara dokunulmaz). `departments()` artık bu anahtara
  göre gruplar ve her grubun EN SIK görülen yazımını döner (eşitlikte alfabetik önce gelen); `list()`'in Bölüm
  süzgeci de artık SQL tam eşleşme değil — seçilen değerin anahtarına eşit anahtarlı HER satırı (hangi yazımla
  kayıtlı olursa olsun) eşleştirir. Testi: `measuring-devices.test.js`'e 3 yeni test (`deptKey` eşitlik/farklılık,
  `departments()`'ın gruplamayı + en-sık-yazımı doğru seçmesi, `list()`'in yazım farkından bağımsız tüm satırları
  bulması). `npm test` 1039/1039 yeşil. **Tarayıcıda gerçek dev verisiyle (156 gerçek cihaz) uçtan uca doğrulandı:**
  yeni sütunlar gerçek değerlerle (HALKA/TAMPON, KONİK/GEÇER/GEÇMEZ) doğru göründü; Filtre penceresinin Bölüm
  açılır kutusu düzeltmeden önce gösterdiği yinelenen girdiler (ör. iki ayrı "ÜRETİM - CNC Operatörü" varyantı)
  artık TEK girdiye indi; o tek girdi seçilip uygulanınca GERÇEKTEN hem "ÜRETİM - CNC Operatörü" hem "ÜRETİM -CNC
  OPERATÖRÜ" yazımlı kayıtların ikisi de (API ile doğrulandı, biri `pasif` olduğu için varsayılan "Durum: Aktif"
  süzgeciyle ekranda görünmüyordu — bu AYRI, beklenen bir davranış, "Durum: Tümü" seçilince o da geldi) listeye
  dahil oldu. Gerçek veri hiç DEĞİŞTİRİLMEDİ (yalnız okuma/filtreleme testi yapıldı).

**Kalibrasyon sertifikası PDF'leri, sürükle-bırak ile (2026-11-25, kullanıcı isteği: "bu ekranda bir pdf yükleme
kısmı... sürükle bırak şeklinde de çalışsın"):** "Düzenle" penceresine — yalnız VAR OLAN cihazda, yeni/henüz
kaydedilmemiş cihazda değil — "Kalibrasyon sertifikası / dosyalar (PDF)" bölümü eklendi: dosya listesi (ad, sayfa,
boyut, "Aç"), "PDF yükle…" (çoklu dosya seçici) VE **pencerenin herhangi bir yerine sürüklenip bırakılan PDF'ler de
aynı şekilde yüklenir** (`sample-tracking.js`'in `addDrawing`/`uploadDrawings` deseniyle BİREBİR, artı sürükle-bırak).
- **Paylaşılan içerik-adresli dosya deposu (`drawing_files`, quality-db.js) ALTINCI tüketicisi: `device_files`.**
  Bu vesileyle, her yeni tüketici eklendiğinde (`sample_drawings` 2026-11-13, `gkk_files` 2026-11-17) İKİ AYRI yerin
  (`sample-tracking.js`, `price-studies.js`) kendi "blob hâlâ kullanılıyor mu" SQL'ini GÜNCELLEMEYİ UNUTTUĞU (kod
  incelemesinde daha önce bulunup düzeltilmiş, tekrarlayan bir hata sınıfı) kökten kapatıldı: `quality-db.js`'e
  paylaşılan `DRAWING_FILE_CONSUMER_TABLES` listesi + `dropDrawingFileIfUnused(db, sha)` fonksiyonu eklendi,
  `quality-db.js`'in kendi `#dropFileIfUnused`'ı, `sample-tracking.js#deleteDrawing` ve `price-studies.js#delete`
  artık BUNU çağırıyor (üç ayrı kopya SQL yerine tek kaynak). **Bu refactor sırasında `price-studies.js#delete()`
  ile `sample-tracking.js#deleteDrawing()`'in ikisinin de `gkk_files`'ı HİÇ SAYMADIĞI (2026-11-17'de gkk_files
  eklenirken unutulmuş, gerçek bir pre-existing bug) fark edilip aynı anda düzeltildi** — artık altı tüketicinin
  hepsi her yerde sayılıyor.
- **Backend:** `measuring-devices.js`'e `device_files` tablosu (sample_drawings/wo_drawings ile BİREBİR aynı yapı)
  + `listFiles`/`addFile`/`deleteFile`/`fileData` (addDrawing/deleteDrawing ile aynı doğrulama: geçerli/şifresiz
  PDF, en çok `MAX_DRAWINGS` (8), aynı içerik iki kez eklenemez) + `list()`/`get()`'e `fileCount` (liste ekranındaki
  "Dosya" sütunu için, GKK/Teknik Resim Takip'teki aynı rozet). Uçlar: `GET/POST /api/planning/devices/:id/files`
  (liste/yükle, `?name=`) · `GET /api/planning/device-files/:id` (indir/aç) · `DELETE /api/planning/devices/:id/
  files/:fileId` (kaldır) — `olcucihazlari` ekranının READ/WRITE yetkisiyle (numune takipteki addDrawing/
  deleteDrawing ile AYNI desen: ekle/kaldır admin'e kilitlenmedi, "Düzenle"yi kim yapabiliyorsa o yükler/kaldırır).
  Cihaz SİLİNİRKEN bağlı `device_files`/blob TEMİZLENMEZ (sample-tracking.js#delete()'teki AYNI, bilinçli olarak
  kapsam dışı bırakılan boşluk — önce dosyaları tek tek kaldırmak kullanıcıya kalır).
- **Dashboard:** `planning-devices.js` — dosya bölümü yalnız `d` (var olan kayıt) varken render edilir; sürükle-bırak
  `m.dlg` (tüm `<dialog>` penceresi) üzerinde `dragenter`/`dragleave`/`drop` dinler, `.dr-box`'a `pl-drop-over`
  (Fiyat çalışması'nın "ana ekrana sürükle-bırak" ile AYNI sınıf) ekleyip kaldırır; PDF olmayan dosya sürüklenirse
  uyarır. Yükleme/kaldırma `onDone()` çağırır ki ARKA PLANDAKİ liste ekranının "Dosya" rozeti kapatmadan hemen
  güncellensin (bu çağrı önce EKSİKTİ, tarayıcıda denerken fark edilip eklendi).
- **Doğrulama:** `measuring-devices.test.js`'e 2 yeni test (ekle/listele/indir/kaldır + aynı PDF iki kez
  eklenememe + blob gerçekten silinmesi; BAŞKA bir tüketiciyle — numune — paylaşılan blobun kaldırmada
  KAYBOLMAMASI) + HTTP testine yükleme/indirme/kaldırma eklendi. `npm test` 939/939 yeşil. **Tarayıcıda gerçek
  sunucuya (AUTH_DISABLED) karşı uçtan uca denendi:** dosya bölümü doğru render edildi; gerçek bir sentetik PDF
  **sürükle-bırak olayı JS ile tetiklenerek** (gerçek OS sürükle-bırak bu ortamda scriptlenemiyor, ama `DragEvent`
  + `DataTransfer` ile dispatch edilen sentetik olay AYNI gerçek event handler'ları tetikliyor) yüklendi — dosya
  listede göründü, "Aç" gerçek `application/pdf` içerik döndürdü, arka plandaki liste satırının "Dosya" rozeti
  SAYFA YENİLEMEDEN "2 dosya" oldu (yukarıdaki `onDone()` düzeltmesinden sonra); `DELETE` ile kaldırma HTTP
  üzerinden doğrulandı (tarayıcıdan "Kaldır" tıklaması `window.confirm()`'de takıldı — diğer "Sil…" düğmeleriyle
  AYNI bilinen ortam sınırı, native onay penceresi bu araçta sınanamıyor).
- **DENENMEDİ:** tarayıcının native dosya seçiciyle gerçek dosya seçimi VE gerçek OS sürükle-bırağı (yalnız
  sentetik `DragEvent`/`DataTransfer` ile test edildi); gerçek bir kalibrasyon sertifikası PDF'iyle fabrika
  kullanımı; "Kaldır" butonunun `window.confirm()` sonrası gerçek tıklanışı.

**"Kalibrasyona gönderildi" durumu + Filtre penceresi + "benzer cihaz/yedek" (2026-12-03, kullanıcı isteği):**
- **Dördüncü kalibrasyon durumu, sarı, elle işaretlenir:** kullanıcı kararı — "bazı cihazlar kalibrasyona
  gönderildiğinde yanlış görünüyor, o zaman sarı bir 'kalibrasyona gönderilmiş' durumu olsun." `measuring-devices.js`'e
  `sent_for_calibration` ('evet'/'hayir', eski veritabanları açılışta `#migrate()` ile genişler) eklendi; `#withStatus`'ta
  öncelik sırası **`pasif` > `gonderildi` > tarih hesabı** (`pasif` hâlâ en üstte — emekliye ayrılmış bir cihaz "kalibrasyona
  gitti" de görünmemeli). Tarih hesabından TAMAMEN BAĞIMSIZ — sistem kendiliğinden temizlemez, usta cihaz geri gelince
  elle kapatır (kalibrasyon tarihi girilse bile otomatik kapanmaz, bilinçli: "ne zaman gerçekten geri geldiği" insan kararı).
  `CAL_STATUS`'a `'gonderildi'` eklendi; dashboard'da `CAL_CHIP`/`CAL_LABEL`'e `↻` ikonlu sarı (`warn`) girdi, satır rengi
  `sari` ile aynı (`pl-waiting`). Düzenleme penceresine "Kalibrasyona gönderildi mi?" (Evet/Hayır) seçimi eklendi.
- **Filtre penceresi:** arama kutusunun yanındaki ayrı Durum/Kalibrasyon `<select>`'leri kaldırılıp TEK bir "Filtre"
  düğmesine (aktif filtre sayısını gösterir: `Filtre (2)` gibi) toplandı — açılınca Durum, **Cihaz tanımı** (yeni),
  **Bölüm** (yeni), Kalibrasyon (gönderildi dahil) alanlarını TEK pencerede (`fld-grid`, `openModal`) gösterir, "Uygula"/
  "Temizle". Cihaz tanımı/Bölüm SERBEST METİN değil, var olan DISTINCT değerlerden seçilir (kullanıcının kendi örneği:
  "görüntü makinası mı dijital kumpas mı") — `measuringDevices.names()`/`departments()` (yeni, `SELECT DISTINCT`) ve
  yeni uçlar `GET /api/planning/devices/names` · `GET /api/planning/devices/departments`; `list()`'e `name`/`department`
  TAM eşleşme süzgeci eklendi (`&name=&department=`).
- **"Benzer cihazlar (olası yedek)":** kullanıcının kendi örneği (iki ekran görüntüsü) — aynı KUMPAS/DİJİTAL KUMPAS/
  MITUTOYO/0-150/0,01/HALKA-TAMPON cihazının biri "KALİTE YEDEK" bölümünde, diğeri "ÜRETİM"de; yalnız Takip no/Seri no/
  Bölüm/Teslim alan farklı. `similarDevices(id)` (yeni) kategori+cihaz tanımı+marka+ölçüm aralığı+çözünürlük+mastar
  özelliğini (takip no/seri no/bölüm/tarihler BİLEREK dışarıda) paylaşan kendisi HARİÇ cihazları döner (`#specKey`,
  `foldTr` ile Türkçe/büyük-küçük harf duyarsız; hesap istek anında yapılır, ayrı bir sütun/sayaç tutulmaz — tablo küçük).
  Uç: `GET /api/planning/devices/:id/similar`. Düzenleme penceresine "Benzer cihazlar (olası yedek)" bölümü eklendi
  (dosya bölümüyle AYNI `dr-box`/`dr-list` deseni, salt okunur: takip no + bölüm + kalibrasyon çipi); yeni bir cihaz
  oluşturulurken `d` henüz `null` olduğu için ilk `loadSimilar()` erken dönüyordu — kayıt oluşturulduktan HEMEN SONRA
  (`wasNew` dalı) tekrar çağrılıp GERÇEK liste getirilir (boş varsayılmaz: yeni eklenen bir cihazın da gerçek bir
  yedeği olabilir).
- **Yetki:** üç yeni uç da `olcucihazlari`/`read` (liste ile aynı — filtrenin kendisi ve "yedek" bilgisi salt okunur,
  kalibrasyon durumunu değiştiren tek şey var olan `PUT .../devices/:id`'nin yazma yetkisi).
- **Testler:** `measuring-devices.test.js`'e 6 yeni test (öncelik sırası — pasif > gönderildi > tarih, elle kapatınca
  normale dönüş, geçersiz değer hatası —, name/department süzgeci, `names()`/`departments()` distinct+alfabetik+boş
  hariç, `similarDevices()` eşleşme + farklı ölçü aralığının eşleşmemesi + simetri, eski veritabanı göçü — ALTER
  TABLE ile sütun eklenir, eski kayıt okunabilir kalır) + HTTP testine 5 yeni assertion. `backend/auth/policy.test.js`'e
  3 yeni satır. `npm test` tüm ilgili dosyalar yeşil (`measuring-devices.test.js` 18/18, `policy.test.js` 26/26).
- **Tarayıcıda bu makinenin dev veritabanına (gerçek 156 cihaz, AUTH_DISABLED) karşı UÇTAN UCA doğrulandı:** "Filtre"
  düğmesi açılınca Cihaz tanımı açılır kutusu gerçek değerlerle doldu (kullanıcının kendi örneği "GÖRÜNTÜ MAKİNASI -
  VM2010" ve "DİJİTAL KUMPAS" dahil); "Cihaz tanımı: DİJİTAL KUMPAS" ile filtrelenince düğme "Filtre (1)" oldu ve
  liste 156'dan 8'e daraldı — bu 8 kayıt arasında **kullanıcının iki ekran görüntüsündeki GERÇEK iki cihaz**
  (`0189K-0326-01065` KALİTE YEDEK ve `0189K-0326-01066` ÜRETİM - CNC Operatörü) çıktı. Birini açınca "Benzer
  cihazlar (olası yedek)" bölümü **GERÇEKTEN diğerini (ve aynı spesifikasyondaki 6 cihazı daha) listeledi** — kalite
  biriminin elle fark ettiği "bu ikisi aynı cihazın kopyası" ilişkisini sistem kendiliğinden buldu. "Kalibrasyona
  gönderildi mi?" alanı "Evet" yapılıp kaydedilince hem düzenleme penceresinin başlık çipi hem arka plandaki liste
  satırı **anında** "↻ kalibrasyona gönderildi" (turuncu/sarı, `pl-waiting` satır rengi) oldu — yeşil/kırmızıdan
  görsel olarak ayırt edilebilir; "Hayır"a geri alınca eski "✓ kalibrasyonlu" durumuna döndü. Test amaçlı yapılan bu
  tek değişiklik gerçek veride KALICI BIRAKILMADI — kayıt eski hâline (`sentForCalibration: 'hayir'`) geri
  kaydedildi, "Filtre" temizlenip ekran varsayılan (156 cihaz, filtresiz) duruma döndürüldü.
- **DENENMEDİ:** gerçek yazıcıdan A4 baskı (filtre/benzer cihaz ekranda kalan özellikler, kâğıt forma hiç yansımaz —
  bilinçli); fabrika PC'sindeki gerçek 157+ cihazla "benzer cihaz" eşleşmesinin bu makinedeki 156 kayıttan DAHA
  BÜYÜK bir veri setinde ne kadar isabetli çıktığı (mastar özelliği/ölçüm aralığı yazımındaki küçük farklılıklar —
  ör. "0-150" vs "0-150mm" — eşleşmeyi KAÇIRABİLİR, normalize EDİLMEDİ, bilinçli basit tutuldu).
- **Filtre penceresine "Kategori" eklendi (2026-12-09, kullanıcı isteği: "mastar görüş sistemi kumpas mihengir"):**
  önceden Filtre penceresi yalnız Durum/Cihaz tanımı/Bölüm/Kalibrasyon taşıyordu, kategoriye göre süzme yoktu.
  `category` ZORUNLU (NOT NULL) bir alan olduğundan Bölüm'deki yazım-farkı sorunu (yukarıdaki `deptKey`) burada
  görülmedi (gerçek 156 cihazlık veriyle doğrulandı: yalnız 4 temiz değer — MASTAR/KUMPAS/MİHENGİR/GÖRÜŞ SİSTEMİ),
  bu yüzden basit bir `SELECT DISTINCT` (`categories()`, `names()` ile AYNI desen) yeterli oldu — `deptKey` tarzı
  bir gruplama/birleştirme GEREKMEDİ. `list()`'e SQL tam eşleşme ile `category` süzgeci eklendi (`name` ile AYNI
  yer/desen); Durum/Kategori/Cihaz tanımı/Bölüm/Kalibrasyon artık 5 alanlı tek pencere.
  **Uç:** `GET /api/planning/devices/categories`; `GET /api/planning/devices?category=`. Testi:
  `measuring-devices.test.js` (liste süzgeci testine kategori eklendi, `categories()` için yeni assertion, HTTP
  testine kategori süzgeci + uç eklendi). `npm test` 1045/1045 yeşil. **Tarayıcıda gerçek dev verisiyle (156 cihaz)
  uçtan uca doğrulandı:** Filtre penceresinde Kategori açılır kutusu gerçek 4 değeri doğru listeledi; "GÖRÜŞ
  SİSTEMİ" seçilince liste 156'dan GERÇEKTEN 1 cihaza (gerçek "GÖRÜNTÜ MAKİNASI - VM2010" kaydı) daraldı; filtre
  temizlenip varsayılana (156 cihaz, filtresiz) döndürüldü, hiçbir veri değiştirilmedi.

### Teknik Resim Takip (EYS.LS.007 "Seri Üretim Teknik Resim Takip Listesi") — 2026-11-06, kullanıcı isteği

"Ürünler" grubunda yeni bir ekran: sistemdeki **HER ürünün** teknik resim durumu — var mı/yok mu, kaçıncı
revizyonda, ne zaman değişti. Mevcut `doc-folder.js` (teknik resim klasörü → ürün kartına eşleme) dosyayı
PDF olarak bağlıyordu ama **resmin ne zaman değiştiğini bir OLAY olarak kaydetmiyordu** — "update" dalı eski
dosya satırını SİLİP yenisini EKLEDİĞİ için geçmiş iz bırakmadan kayboluyordu. Bu ekran o boşluğu dolduruyor.

- **Kapsam (kullanıcı kararı, AskUserQuestion ile netleşti):** yalnız **kimlik + revizyon** alanları — müşteri,
  resim no, kayıt tarihi, rev no, yayın tarihi, rev. tarihi, tutulduğu ortam, durumu, revizyon nedeni. Excel'in
  dağıtım/toplama/arşiv bürokrasi bölümü (398 satırın TAMAMINDA boştu, salt okuma ile doğrulandı) **alınmadı**.
  "Durumu" serbest metin kalır (gerçek veride `'İPTAL'`/`'revize edildi'`/`'REVİZE EDİLDİ'` gibi tutarsız
  büyük/küçük harf örnekleri var; bir enum/kısıtlama UYGULANMAZ — Ölçüm Cihazları Takip'teki kategori gibi).
- **REV NO ürün bazlı, SİSTEM tarafından otomatik artırılır** (kullanıcı kararı: "o rev no ürün bazlı bir ürüne
  hiç rev gelmediyse 0 her dosya değiştiğinde sistem otomatik arttırsın"). Kritik ayrım (`recordDrawingChange`):
  - **"Excel'den baseline'ı olan (ya da hiç izlenmeyen) bir ürüne İLK DEFA dijital resim eklenmesi"** rev_no'yu
    ARTIRMAZ — Excel'deki mevcut rev_no/rev_tarihi KORUNUR (satır hiç yoksa 0'dan başlar); bu yalnız kâğıttaki
    bilgiyi dijitale taşımak, gerçek bir revizyon değil. `yayin_tarihi` boşsa (Excel'den hiç gelmemişse) doldurulur.
  - **"Zaten dijital resmi olan bir ürünün dosyası DEĞİŞMESİ"** (gerçek revizyon) rev_no'yu **+1 artırır** ve
    rev_tarihi'ni günceller.
  - Bu ayrım `doc-folder.js`'in `match()`'inde ZATEN hesaplanan `had` (üründe önceden cizim dosyası var mıydı)
    sinyaline bağlanır — `quality.js`'in `addProductFile()`'ı içinde YENİDEN türetilmeye çalışılmadı, çünkü
    "update" dalı eski satırı SİLDİKTEN SONRA ekliyor, `had` doğru hesaplandığı an orası (match()'in üstü).
- **`products` ile bağlanmaz, ÜZERİNE YAZMAZ:** ürün adı/stok kodu/müşteri kodu `products`'tan gelir (burada
  tekrar saklanmaz); Excel'deki "MÜŞTERİ" (müşteri ADI, `products`'ta karşılığı yok — yalnız müşteri KODU var)
  kendi `musteri` kolonunda tutulur (Numune Takip/Hurda Girişi/Fiyat çalışması'yla aynı "ayrı kayıt" ilkesi).
- **Küçük bir refactor, aynı oturumda:** `gkk.js`'in `findGkkHeader`'ı ve `measuring-devices.js`'in
  `findDeviceHeader`'ı neredeyse birebir aynıydı; bu özellik ÜÇÜNCÜ bir kopyayı gerektirdiğinden, paylaşılan
  `findHeaderByKeys(rows, requiredKeys, {maxRows})` yardımcısına çıkarıldı (`backend/planning/normalize.js`);
  iki mevcut çağrı yeri de buna taşındı (davranış DEĞİŞMEDİ, yalnız tekilleştirme — ikisinin testleri de yeşil).
- **Excel içeri aktarma:** Alen Otomat ürün koduyla (`products.code_key`'e karşı `foldTr`) eşlenir; eşleşmeyen
  kod "ürün kartı yok" uyarısıyla atlanır. **Aynı Alen kodundan BİRDEN ÇOK satır** (gerçek dosyada 27-28/398
  görüldü) en YENİ olan (rev. tarihi, yoksa yayın tarihi, yoksa kayıt tarihi) baz alınır, diğeri "yinelenen"
  uyarısıyla atlanır — sessizce üzerine yazılmaz. Geçersiz tarih (gerçek veride çoğu satırda "-" placeholder)
  satırı düşürmez, yalnız o alanı `null` bırakıp uyarır (gkk.js'in `badDate` deseniyle aynı, GKK/ölçüm cihazları
  takibin "tüm satırı at" yaklaşımından farklı: burada diğer alanlar hâlâ değerli).
- **Ekran** (`dashboard/planning-drawing-tracking.js`, `g-urunler` grubunda `programlar`/`urunler`'in yanında):
  liste `planning-products.js`'in load-more sayfalama desenini izler (514 ürünün tamamı, `products.search_key`
  ile aynı arama). **Satıra basınca** (resim VARSA) PDF doğrudan açılır — tek dosyaysa direkt yeni sekmede, birden
  çoksa küçük bir seçim listesiyle (ürün detayı `GET /api/planning/products/:kod`'un zaten döndürdüğü `files`
  listesi yeniden kullanılır, YENİ bir çoklu-dosya ucu YAZILMADI). Ayrı bir **"Düzenle"** düğmesi (satırda zaten
  yüklü veriyle açılır, yeniden sorgulanmaz) Excel'in 9 alanını elle düzeltir — rev no da dahil (yanlış geldiyse).
  Admin-only "Excel'den içeri aktar…" (Ölçüm Cihazları Takip'teki pencereyle aynı desen).
- **Müşteriye göre filtreleme (2026-11-10, kullanıcı isteği):** serbest arama kutusunun yanına açılır kutu —
  `drawingTracking.customers()` EYS.LS.007 kaydındaki "Müşteri" (Excel'deki müşteri ADI, `products.customerCode`
  — müşteri ürün KODU — İLE KARIŞTIRILMASIN) alanının gördüğü DISTINCT değerleri alfabetik döner. Seçilince
  `list()` artık `products` tablosundan DEĞİL, `products JOIN drawing_tracking WHERE musteri = ?` (TAM eşleşme)
  üzerinden gider — yalnız o müşterinin EYS.LS.007 kaydı olan ürünler gelir (hiç izlenmeyen ürün hiçbir müşteriye
  ait sayılmaz); serbest arama kutusuyla (`q`) BİRLİKTE de çalışır (ikisi AND'lenir). Uç: `GET
  /api/planning/drawing-tracking/customers` (`teknikresim`/okuma) · `GET .../drawing-tracking?customer=`.
  Testi `drawing-tracking.test.js`'e 2 yeni test (customers() listesi, list()'in customer+q kombinasyonu) +
  HTTP testine eklendi. **Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı gerçek 519 ürün/343 EYS.LS.007
  kaydıyla uçtan uca denendi:** açılır kutu gerçek müşteri adlarını (AYVAZ, BERG METAL, KUZUFLEX…) doğru
  listeledi, "KUZUFLEX" seçilince liste 519'dan gerçek 3 ürüne daraldı (hepsi doğru müşteriyle).
- **Dosyalar:** `backend/planning/drawing-tracking.js` (`DrawingTracking` sınıfı, tablo `drawing_tracking`,
  `planlama.db`'de kendi `CREATE TABLE IF NOT EXISTS`'i ile — diğer alt modüllerle aynı, hangi modülden önce
  ilklenirse ilklensin bağımsız çalışır), `planning.js` (`this.drawingTracking`), `doc-folder.js` (`match()`'teki
  tek satırlık kanca), `routes.js`, `dashboard/planning-drawing-tracking.js`, `dashboard/planning-view.js`
  (NAV_LAYOUT/TABS girdisi), `dashboard/app.js` (hash yönlendirme deseni — Numune eklenirken BU adım bir kez
  unutulmuştu, bu kez bilerek kontrol edildi).
- **Ekran yetkisi** (esnek rol sistemi): `shared/screens.js`/`dashboard/screens.js`'e `teknikresim`
  (`writable:true`, Ürünler grubunda `urunler`'in hemen ardında) eklendi; `backend/auth/policy.js`
  `SCREEN_ROUTES`'a GET `/api/planning/drawing-tracking` ve PUT `.../:kod` (okuma/yazma); **Excel içeri aktarma
  (`POST .../import`) kayıtsız bırakıldı** → varsayılan reddet, admin'e düşer (diğer Excel-içeri-alma
  özellikleriyle aynı desen).
- **Uçlar:** `GET /api/planning/drawing-tracking?q=&customer=&limit=&offset=` (liste; `customer` TAM eşleşme,
  müşteriye göre filtre) · `GET .../customers` (DISTINCT müşteri adları, açılır kutu için) · `PUT .../:kod`
  (düzenle; satır yoksa oluşturulur) · `POST .../import` (gövde = ham `.xlsx`, admin).
- **Doğrulama:** `backend/planning/drawing-tracking.test.js` (12 test: `recordDrawingChange`'in üç senaryosu —
  hiç izlenmeyen üründe ilk eşleme/revizyon, Excel baseline'ı koruma, gerçek revizyonda +1 — `update` kısmi
  alan değişimi, `list`, Excel içeri aktarma — gerçekçi dosya, ürün kartı olmayan kod, yinelenen kod de-dup,
  başlık bulunamama — uçtan uca HTTP) + `doc-folder.test.js`'e 3 assertion (ilk eşleme rev_no'yu artırmıyor,
  içerik değişmeyince artmıyor, gerçek revizyonda +1 artıyor — mevcut "güncelleme" testinin içine eklendi).
  `npm test` 671/671 yeşil (yeni ekran eklenince `apps.test.js`/`features.test.js`'teki sabit sekme sayısı/
  listesi güncellendi, önceki ekranlarda olduğu gibi). **Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı uçtan
  uca denendi:** boş liste (514 gerçek ürün) → "Düzenle" ile alan kaydetme → "Teknik resimleri eşle…" ile gerçek
  bir PDF'i bir ürüne bağlama (ilk eşleme, rev_no 0 kaldı, doğrulandı) → aynı üründe birden çok dosya varken
  satıra basınca çoklu-dosya seçim penceresi doğru açıldı → **gerçek EYS.LS007 Excel dosyasının içeri aktarımı**
  (`POST .../import`'a ham baytlarla, tarayıcının native dosya seçicisi bu oturumda sürülemedi — projedeki diğer
  Excel içeri alma özellikleriyle aynı bilinen sınır): 389 satır okundu, **343 eşleşti, 28 yinelenen, 18 ürün
  kartı yok**, 26 uyarı (çoğu "-" placeholder tarih); gerçek bir satır (`SR050.002`) alan alan doğrulandı (rev
  no, yayın tarihi, müşteri birebir kaynak dosyayla tuttu). Test için eklenen sentetik PDF dosyası silindi,
  gerçek 343 satırlık içeri aktarım dev veritabanında kaldı (önceki EYS.LS.006/EYS.LS.018 oturumlarındaki aynı
  ilke: sentetik test verisi temizlenir, gerçek içeri aktarım kalır).
- **DENENMEDİ:** gerçek yazıcıdan baskı (bu ekranın kâğıt karşılığı yok, yalnız ekran); tarayıcıdan native dosya
  seçiciyle içeri aktarma; fabrika PC'sinde gerçek kullanım; admin'in bu ekranı hangi role açacağına karar
  vermesi (göçle gelen İzleyici/Operatör rollerine otomatik eklenmedi — diğer yeni ekranlarla aynı, `Ayarlar >
  Roller`den elle verilir); çok büyük (>1000) ürün listesinde arama performansı (514 ürünle sorunsuzdu).

**Müşteriye göre GRUPLU liste — açılır kutu YERİNE kütüphanedeki gibi tıkla-aç accordion, grup anahtarı Excel
METNİ DEĞİL kodun kendisi (2026-12-07, kullanıcı isteği: "teknik resim takibe şirket klasörlü bir yapı... teknik
resim kısmına tıklayınca direkt teknik resimler değil de kütüphane kısmındaki gibi şirket isimleri çıksın, sonra
şirket ismine tıklayınca o şirketin ürünlerinin teknik resimleri çıksın"):** 2026-11-10'daki "Müşteriye göre
filtreleme" açılır kutusu TAMAMEN KALDIRILDI, yerine program kütüphanesinin (`library-view.js`) klasöre-göre-
gruplama deseninin BİREBİR AYNISI geldi — `<details class="grp">`/`.grp-body`, grup başlığı `<müşteri> · N ürün ·
M/N resim var`, açık/kapalı durum `openGroups` Set'inde hatırlanır (liste yenilense de kapanmaz — kütüphanedeki
`host.addEventListener('toggle', ...)` deseniyle AYNI), arama sırasında TÜM gruplar zorla açılır, 3 grup ya da
azsa ilk açılışta hepsi açık gelir.
- **İlk tasarım (grup anahtarı = EYS.LS.007'nin "Müşteri" METNİ) DENENDİ, kullanıcı sorunca gerçek veriyle TERS
  çıktı:** salt okumayla gerçek `drawing_tracking` verisine bakılınca `musteri` metninin "WORIMEX" (düz I, 5
  ürün) ile "WORİMEX" (Türkçe noktalı İ, 21 ürün) gibi İKİ farklı yazımla duran AYNI firmayı iki ayrı gruba
  böldüğü, ve kullanıcının Numune Takip'te (EYS.FR.012) zaten kullandığı KESİN 19 müşteri grubu listesiyle
  (`backend/planning/sample-customer-groups.js`, kod önekinin SON 3 HANESİNE göre — ör. "SR018.013" → Berg Metal)
  hiç karşılaştırılmadığı görüldü (bkz. [sample-customer-groups.js](backend/planning/sample-customer-groups.js)).
  Kullanıcı (`AskUserQuestion`) kesin kod-önekine göre gruplamayı seçti.
- **Grup anahtarı artık ürünün Alen kodunun SONUNDAKİ 3 hanesi** (`groupOfStockCode()`, `dashboard/planning-
  drawing-tracking.js`; `backend/planning/incoming-orders.js`'teki `customerGroupOfStockCode`'un AYNI mantığı —
  dashboard backend dosyalarını import edemediği için burada tekrarlanır, ikinci bir LİSTE İCAT EDİLMEDİ: kanonik
  19 grup `GET /api/planning/samples/customer-groups`'tan çekilir). Biçime uymayan (`.NNN` sonu yok) ya da bilinen
  19 gruptan birine düşmeyen kod **"Eşleşmeyen / diğer"** grubuna gider, listenin EN SONUNDA; diğer gruplar artık
  ALFABETİK DEĞİL, kanonik kod numarasına göre (001→019) sıralı.
- **Kod önekine göre gruplayınca bile GERÇEK bir tutarsızlık bulundu, BİLİNÇLİ OLARAK GİZLENMEDİ:** `.002`
  (Ayvaz) kod önekindeki 208 üründen 5'inin Excel'deki "Müşteri" metni "AYVAZ" DEĞİL — 3'ü "AYVAZ N", 1'i "BERG
  METAL", 1'i "KONVEYÖR" (salt okumayla doğrulandı). Yani bu 5 ürün grup başlığında "Ayvaz" altında görünür ama
  Excel'in kendisi onları başka bir müşteriye yazmış — kodun mı yanlış atandığı, Excel'in mi yanlış girildiği
  belirsiz, admin karar vermeli. Bu yüzden grup içindeki tablo **"Müşteri (Excel)"** adında bir sütun TAŞIR
  (eski tasarımda grup başlığı zaten müşteri olduğu için bu sütun kaldırılmıştı, şimdi anahtar farklı bir şey
  olduğu için GERİ EKLENDİ): her satırda Excel'in kendi yazdığı müşteri metni ayrıca görünür, grup başlığıyla
  çakışırsa fark gizlenmez. "Düzenle" penceresindeki "Müşteri" alanı (bu metni düzeltir) ve satıra basınca resim
  açma davranışı DEĞİŞMEDİ.
- **Sayfalama kaldırıldı, tüm ürünler TEK seferde çekilir** (kütüphane ekranıyla AYNI yaklaşım — gruplamak için
  önce TÜM veriye ihtiyaç var): `limit=2000` ile (sunucu ucunun izin verdiği azami, bugünkü ~530 üründen çok
  üstünde) `offset=0` sabit; eski "Daha fazla göster" düğmesi ve `PAGE=100` sabiti kaldırıldı.
- **Backend hiç değişmedi** — `GET /api/planning/drawing-tracking?q=&limit=&offset=` zaten `musteri` alanını
  döndürüyordu, gruplama TAMAMEN istemci tarafında. `customers()` ucu (`GET .../customers`) artık bu ekrandan
  ÇAĞRILMIYOR ama backend'den SİLİNMEDİ (zararsız, başka bir tüketicisi çıkarsa diye); yeni çağrılan
  `GET /api/planning/samples/customer-groups` zaten Numune Takip'in kullandığı var olan uç, YENİ bir uç
  İCAT EDİLMEDİ.
- **Serbest arama kutusu** hâlâ yalnız ÜRÜNÜN KENDİ alanlarını arar (stok kodu/ad/müşteri KODU — `search_key`),
  müşteri ADINI (grup başlığı) aramaz — bu, eski açılır kutunun da ("Stok kodu, ürün adı ya da müşteri kodu
  ara…" kutusu müşteri adını hiç aramıyordu, müşteri seçimi AYRI bir açılır kutuydu) davranışıyla TUTARLI, bir
  gerileme değil: müşteri artık arayarak değil, gruba TIKLAYARAK bulunuyor.
- **Tarayıcıda gerçek dev sunucusuna (AUTH_DISABLED, gerçek 533 ürün) karşı uçtan uca doğrulandı:** gruplar
  kanonik kod sırasına göre doğru göründü (Siamp 001 → ... → Klinger 019 → Eşleşmeyen/diğer, toplamda 18 grup —
  008 "Ayvaz N" ve 018 "Pipefit" kodlarında hiç ürün yok, hiç render edilmedi); "Ayvaz" (002) grubunun içindeki
  "Müşteri (Excel)" sütununda GERÇEKTEN "AYVAZ":154 · "—":49 · "AYVAZ N":3 · "BERG METAL":1 · "KONVEYÖR":1
  dağılımı çıktı (yukarıdaki bulgu); "Worimex" (004) grubunda "WORİMEX":21 ile "WORIMEX":5 artık AYNI grupta
  (eski hatanın düzeldiği doğrulandı); kodu `.020` olan (bilinen 19 grubun dışında) tek ürün doğru şekilde
  "Eşleşmeyen / diğer"e düştü; arama kutusuna bir kod yazınca (ör. "SR001.013") yalnız o grup kalıp zorla açıldı;
  konsolda hata yok.
- **DENENMEDİ:** fabrika PC'sinde gerçek kullanım; ürün sayısı 2000'i aşarsa (bugünkünün ~4 katı) `limit` sınırına
  takılma — o zaman ya sunucu ucunun azami `limit`i yükseltilmeli ya da gruplama sunucu tarafına taşınmalı; Excel
  "Müşteri" metni ile kod önekinin çakıştığı 5 üründen hangisinin yanlış olduğu (kod mu, Excel mi) henüz admin
  tarafından incelenmedi/düzeltilmedi.

**AYNI gruplama Ürün kartları ekranına da taşındı (2026-12-07, kullanıcı isteği: "bunu ürün kartları için de
yap"):** `groupOfStockCode`/`groupByCustomer` (gruplama matematiği + kanonik sıralama) tek tanım olarak
`planning-common.js`'e çıkarıldı — ÜÇÜNCÜ bir kopya İCAT EDİLMEDİ, Teknik resim takip ekranı da artık buradan
import ediyor (kendi yerel kopyası silindi). `dashboard/planning-products.js#renderProducts`: eski offset-tabanlı
sayfalama ("Daha fazla göster", `PAGE=100`) KALDIRILDI (kütüphane/teknik resim ekranıyla AYNI yaklaşım —
gruplamak için önce TÜM veri gerekiyor), yerine `LIMIT=2000` ile tek seferde tam liste + aynı `<details
class="grp">` accordion (açık/kapalı hatırlama, arama sırasında zorla açık, kanonik kod sırası, "Eşleşmeyen /
diğer" en sonda). **Sunucu ucunun azami `limit`i 500'den 2000'e çıkarıldı** (`backend/planning/routes.js`,
`GET /api/planning/products`) — bugünkü 533 üründen azdı, tam listeyi tek istekte çekemiyordu (ilk denemede
fark edildi: liste "533 ürün (ilk 100 gösteriliyor)" diyordu, çünkü backend hâlâ eski rotayı bellekte tutuyordu —
dashboard'daki JS değişikliği tarayıcı yenilemesiyle hemen etkiliyken, `routes.js` (backend) değişikliği için dev
sunucu SÜRECİNİN yeniden başlatılması gerekti, `scripts/dev.js` dosya izlemiyor). Bu ekranda Teknik resim
takip'teki "Müşteri (Excel)" sütununa KARŞILIK gelen bir şey YOK (ürün kartının kendi "Müşteri kodu" alanı —
`customerCode` — Excel'in müşteri ADI değil, müşterinin KENDİ parça kodu; çapraz kontrol edilecek ayrı bir
serbest-metin kaynağı burada hiç yok) — bu yüzden ek bir sütun eklenmedi.
- **Tarayıcıda gerçek dev sunucusuna (533 ürün) karşı uçtan uca doğrulandı:** backend süreci yeniden başlatılınca
  grup boyutları (Siamp 11 → ... → Klinger 5 → Eşleşmeyen/diğer 1, toplam 533) Teknik resim takip ekranındaki
  AYNI sayılarla BİREBİR örtüştü (aynı paylaşılan fonksiyon, aynı ürün evreni — çapraz doğrulama); bir satıra
  tıklayınca (Berg Metal grubundan Nİ005.013) ürün düzenleme penceresi doğru açıldı; `npm test` 1022/1022 yeşil.
- **DENENMEDİ:** fabrika PC'sinde gerçek kullanım; "Yeni ürün" ile eklenen bir ürünün hangi gruba düşeceği
  (kodu girilirken henüz kaydedilmediği için yeni kart kaydedildikten sonra liste yenilenince doğru gruba
  düşer — bu akış tek tek tıklanarak denenmedi, yalnız var olan bir ürünü düzenleme denendi).

**"Düzenle" penceresinden ELLE teknik resim (PDF) yükleme (2026-11-25, kullanıcı isteği: "klasörde görünen görseller
var ya onları da yükleyebilmeli ... yükleyince ürün kartına da eşlesin"):** klasörden eşleme tek seferlik ve toplu;
tek bir ürüne hemen bir PDF eklemek için elle bir yol yoktu. `openTrackingDialog`'a (`dashboard/planning-
drawing-tracking.js`) "Teknik resimler (PDF)" bölümü eklendi — var olan dosyaları listeler ("Aç" bağlantısı, kaynağı
"klasörden"/"elle yüklendi" diye ayırır) ve "PDF yükle…" ile çoklu dosya seçtirir (numune takip'in `drawingsHtml`/
`uploadDrawings` deseniyle AYNI, sırayla yükler, hata çıkınca durur).
- **Yüklenen dosya, klasörden eşlemeyle AYNI yan etkiyi taşır** (`Planning#addProductDrawing`, yeni): ürün kartına
  bağlanır, rev no takip edilir (`drawingTracking.recordDrawingChange`: ilk dijital eşleme artırmaz, gerçek
  revizyon +1 artırır — `doc-folder.js#match()`'in `had` mantığıyla BİREBİR aynı), bitmemiş/resimsiz iş emirlerine
  de bağlanır (`quality.applyProductDrawingsToOpenOrders`). Uç: `POST /api/planning/products/:kod/drawings?name=`
  (gövde = ham PDF, `teknikresim`/yazma).
- **Gerçek bir hata bu özelliği eklerken bulunup düzeltildi:** dosya listesini çekmek için hem bu yeni yükleme
  diyaloğu hem de SATIRA BASINCA PDF açan var olan `openDrawing()` `GET /api/planning/products/:kod` uğratıyordu —
  bu uç `'urunler'` ekranına kayıtlı (`'teknikresim'` değil), yani yalnız `teknikresim` yazma yetkisi verilmiş bir
  role (admin değil) bu iki özellik de SESSİZCE 403 ile çalışmıyordu (tarayıcıda gerçek bir "Kalite" rolüyle
  denerken "Dosyalar yükleniyor…" takılı kalarak bulundu). Düzeltme: DAR, yalnız `teknikresim` yetkisiyle çalışan
  yeni bir uç — `GET /api/planning/drawing-tracking/:kod/files` (`Planning#productDrawingFiles`, yalnız 'cizim'
  dosyalarını döner) — hem `openDrawing()` hem yeni yükleme diyaloğunun dosya listesi bunu kullanır, `'urunler'`
  okumaya artık hiç bağımlı değil (diğer ekranlardaki "dar, ekrana özel uç" ilkesiyle aynı, ör. `programs/
  product-search`, `samples/materials`).
- **Testi:** `drawing-tracking.test.js`'e 5 yeni test (`addProductDrawing`: ilk yükleme rev no artırmaz/kaynağı
  "elle", ikinci farklı içerikli yükleme gerçek revizyon sayılır, ürün kartı yoksa 404, aynı PDF iki kez
  yüklenemez, bitmemiş iş emrine otomatik bağlanır; `productDrawingFiles`: yalnız cizim döner, etiket hariç, ürün
  kartı yoksa 404; HTTP: yükleme + dosya listesi ucu) + `backend/auth/policy.test.js`'e yeni bir ekran testi (bu
  ekranın HİÇ policy testi olmadığı bu sırada fark edilip eklendi). `npm test` 936/936 yeşil.
- **Tarayıcıda, gerçek bir "Kalite" rolüyle (yalnız `gkk`+`teknikresim` yazma, admin DEĞİL) izole bir scratch
  sunucuda uçtan uca denendi:** dar uç eklenmeden önce "Dosyalar yükleniyor…" takılı kaldığı (403), düzeltmeden
  sonra "Henüz PDF yok." + "PDF yükle…" düğmesinin doğru göründüğü doğrulandı. **Gerçek dosya seçiciyle fiili
  yükleme DENENMEDİ** (bu oturumun tarayıcı aracında native dosya seçici sürülemedi — projedeki diğer yükleme
  özellikleriyle aynı bilinen sınır); yükleme mekaniğinin kendisi gerçek bir PDF ile backend HTTP testinde
  uçtan uca doğrulandı.

**İKİNCİ bir "dar uç" eksiği, AYNI kök nedenin devamı — asıl PDF İÇERİĞİ hâlâ `'paketleme'`'ye kilitliydi
(2026-11-30, kullanıcı fabrika PC'sinde gerçek "Operatör" rolüyle — `teknikresim: yazabilir`, `paketleme: kapalı`
— bulup ekran görüntüsüyle bildirdi):** yukarıdaki 2026-11-25 düzeltmesi yalnız dosya LİSTESİNİ (`drawing-tracking/
:kod/files`) `'urunler'`den kurtarmıştı; `openDrawing()`'in satıra basınca PDF'i GERÇEKTEN açtığı uç
(`GET /api/planning/product-files/:id`, `window.open(...)`) hâlâ `backend/auth/policy.js`'de **yalnız
`'paketleme'`** ekranına kayıtlıydı (`routes.js`'teki eski doc-comment — "operator + yonetici" — bunun 2026-10-30
esnek rol sistemine geçmeden ÖNCEki sabit role dayandığını, geçişte `'paketleme'`ye rastgele eşlendiğini gösteriyor).
Sonuç: yalnız `teknikresim` yetkisi olan (paketleme ekranı kapalı) bir rol dosya listesini görüyor ama satıra basınca
gerçek içerik isteği (`/api/planning/product-files/1`) **403 "Bu ekrana erişim yetkiniz yok."** ile reddediliyordu —
DevTools Network sekmesinde kullanıcı tarafından yakalandı.
- **Kök neden farklı, bu yüzden aynı dar-uç çözümü uygulanamaz:** bu sefer sorun "yanlış tek ekrana bağımlılık"
  değil, **GERÇEKTEN üç ayrı ekranın PAYLAŞTIĞI bir kaynak** (`doc-folder.js`'in `product_files` tablosu — ürün
  kartının kendi "Dosyalar" bölümü `'urunler'`, Teknik Resim Takip'in satır açma `'teknikresim'`, Paketleme
  formunun etiket gösterimi `'paketleme'`) TEK bir sabit ekrana kilitlenmişti. Üçünü de kapsayan DAHA GENİŞ bir
  mimari eksiklik: `SCREEN_ROUTES`'un `[methods, regex, screenId, level]` biçimi o güne kadar yalnız TEK bir
  `screenId` destekliyordu — paylaşılan bir kaynağı üç kez (üç farklı screenId'yle) eklemek de işe yaramazdı
  (`classify()` yalnız İLK eşleşen satırı döner, OR semantiği hiç yoktu).
- **Düzeltme, kök nedende (altitude ilkesi — bkz. CLAUDE.md §7):** `SCREEN_ROUTES`'un `screenId` alanı artık TEK
  bir id YA DA bir **dizi** olabilir; `createGate` (`backend/auth/http.js`) dizi verilince kullanıcının
  grants'ında bu ekranlardan **HERHANGİ BİRİNDE** yeterli yetki var mı diye bakar (OR semantiği: hiçbirinde yetki
  yoksa "erişim yok", en az birinde var ama hiçbiri gereken seviyeyi karşılamıyorsa "yalnız görüntüleme" hatası).
  `product-files/:id` artık `['urunler', 'teknikresim', 'paketleme']` (okuma) — gelecekte bu dosyayı dördüncü bir
  ekran daha kullanırsa yalnız bu listeye eklenir, yeni bir uç/kod yazmaya gerek kalmaz.
- **Testler:** `backend/auth/policy.js`'in yapısal doğrulama testi (`policy.test.js`) dizi-screenId'yi destekleyecek
  şekilde güncellendi + yeni bir test (`product-files/:id`'in artık üç ekranlı bir dizi döndürdüğünü doğrular) +
  `packing.test.js`'teki eski tekli-ekran varsayımı düzeltildi. `npm test` 964/964 yeşil.
- **Gerçek, tam auth akışıyla (gerçek backend süreci, gerçek giriş, AUTH_DISABLED YOK) izole bir sunucuda uçtan uca
  doğrulandı:** gerçek bir ürün kartı + gerçek bir PDF eklendi (admin); yalnız `{teknikresim: 'write'}` yetkili bir
  rol/kullanıcı (`teknikci1`) oluşturulup o kullanıcı olarak giriş yapıldı; `GET /api/planning/product-files/:id`
  düzeltmeden önce beklendiği gibi 403 verirdi, düzeltmeden sonra **200** döndü — hem doğrudan HTTP isteğiyle hem
  TARAYICIDAN Teknik Resim Takip ekranında satıra tıklanarak (ağ sekmesinde `200 OK` doğrulandı). **Kontrol
  testi:** tamamen ilgisiz bir yetkiyle (`{hammadde: 'write'}`) giren ikinci bir kullanıcı (`hammadde1`) için AYNI
  istek hâlâ doğru şekilde 403 veriyor — düzeltme yalnız gerçek üç tüketiciye açıyor, herkese değil.
- **DENENMEDİ:** fabrika PC'sindeki gerçek "Operatör" rolüyle (kullanıcının kendi kurulu ortamı) yeniden deneme —
  bu düzeltme bir sonraki installer'a (v1.0.19) girip kurulana kadar oradaki kopya eski davranışı sürdürür.

**Klasörden güncellenen teknik resim artık SİLİNMEZ, bir önceki revizyon arşivlenir (2026-12-09, kullanıcı
isteği: "yeni resmi yükleyince eskiyi silmeyecek, 1 öncekine kadar 2 resim olacak, onu da görebilmek
istiyorlar"):** gerçek kök neden `doc-folder.js#match({update:true})`'in "Yeni sürümleri de güncelle" dalıydı —
klasördeki bir dosyanın içeriği değişince (gerçek revizyon), eski `product_files` satırı `removeProductFile` ile
**kalıcı olarak siliniyordu** (blob dahil); Teknik Resim Takip ekranında yalnız en son hâli görünüyor, eski
revizyona ulaşmanın hiçbir yolu yoktu. Manuel "PDF yükle…" (Düzenle penceresi) bu sorunu hiç yaşamıyordu — o yol
zaten SİLMEZ, ekler (8 dosyaya kadar) — bu yüzden gerçek dünyada sorun yalnız klasör-eşleme "update" akışında
ortaya çıkıyordu.
- **Mekanizma: silme yerine arşivleme, en fazla 1 nesil geçmiş.** `product_files` tablosuna yeni, nullable
  `archived_at` sütunu (`quality-db.js`, eski veritabanları `#migrateProductFilesArchived` ile `ALTER TABLE ADD
  COLUMN` ile genişler — `#migrateGkkFilesStamped` ile AYNI desen). `archived_at IS NULL` = aktif/güncel dosya,
  doluysa = "önceki revizyon". **Tüm sayım/listeleme noktaları** (`productFiles`, `productFileCounts`,
  `hasAnyDrawing`) artık `archived_at IS NULL` filtresi taşıyor — ürün kartındaki "Resim" rozeti, MAX_PRODUCT_FILES
  (8) sınırı, "resmi var mı" kontrolü hep AKTİF dosyaları sayar; arşivlenen dosya bu sayımlara hiç girmez. Yeni
  `quality-db.js#archivedProductFiles(codeKey, kind)` (yalnız arşivlenenler, en yeni önce) ve
  `#archiveProductFile(id, now)` (silmez, yalnız `archived_at`'i işaretler). `quality.js`'e iki ince katman:
  `listArchivedProductFiles` (dashboard'a dönen görünüm) ve `purgeArchivedProductFiles(codeKey, kind)` (ÖNCEDEN
  arşivlenmiş dosyayı TAMAMEN siler — en fazla 1 nesil geçmiş tutmak için, yeni arşivlemeden ÖNCE çağrılır).
  `doc-folder.js#match()`'teki `for (const m of mine) this.#quality.removeProductFile(m.id);` satırı
  `this.#quality.purgeArchivedProductFiles(key, kind); for (const m of mine) this.#quality.archiveProductFile(m.id, {now});`
  oldu — önce eski nesli (varsa) tamamen sil, sonra şimdiki (değişecek) dosyayı sil YERİNE arşivle. Dosyanın KENDİSİ
  (içerik, `drawing_files` blob'u) hiç silinmediği için `/api/planning/product-files/:id` ile indirmek/açmak arşiv
  durumundan BAĞIMSIZ hâlâ çalışır — ayrı bir indirme ucu İCAT EDİLMEDİ.
- **API: `GET /api/planning/drawing-tracking/:kod/files` artık `{items, previous}` döner** (eskiden bir dizi).
  `planning.js#productDrawingFiles` iki listeyi birlikte kurar (`items` = aktif cizim dosyaları, `previous` =
  arşivlenen en çok 1 kayıt); `routes.js`'teki eski `{ items: planning.productDrawingFiles(...) }` sarmalayıcısı
  kaldırıldı (metod artık kendi tam şeklini döndürüyor). `openDrawing()`'in (satıra basınca PDF açan, ana liste)
  `{items: files}` destructuring'i YENİ `previous` anahtarına hiç dokunmadığı için DEĞİŞMEDEN çalışmaya devam etti.
- **Ekran:** `dashboard/planning-drawing-tracking.js`'teki "Düzenle" penceresi (`openTrackingDialog`), aktif dosya
  listesinin ALTINA — yalnız `previous.length>0` iken — "Önceki revizyon" başlıklı ayrı bir bölüm ekler ("Klasörden
  yeni bir resim gelince eskisi silinmez, burada kalır." ipucuyla + arşivlenme tarihi + kendi "Aç" bağlantısı).
  Ana listedeki satıra tıklayınca açılan hızlı-önizleme (`openDrawing`) BİLİNÇLİ OLARAK dokunulmadı — yalnız aktif
  (güncel) resmi gösterir, geçmişe gitmek için "Düzenle" açılır.
- **Testler:** `drawing-tracking.test.js`'e yeni test (`productDrawingFiles` artık `{items, previous}` döner; saf
  `archiveProductFile`/`purgeArchivedProductFiles`/`archivedProductFiles` ile iki art arda revizyonun yalnız EN
  SON nesli arşivde bıraktığı, aktif dosya sayacının arşivi saymadığı, arşivlenen dosyanın hâlâ indirilebildiği) +
  `doc-folder.test.js`'teki GERÇEK `match({update:true})` ile çalışan var olan "güncelleme" testi genişletildi
  (ilk gerçek revizyondan sonra eski dosyanın `previous`'ta göründüğü; İKİNCİ bir gerçek revizyondan sonra yalnız
  EN SON neslin kaldığı, ilk arşivin tamamen silindiği, aktif dosya sayısının hâlâ 2'de sabit kaldığı). `npm test`
  1031/1031 yeşil.
- **İzole bir scratch sunucuda (gerçek backend süreci, geçici `PLANNING_DB_FILE`+`DRAWINGS_DIR`, gerçek dev
  veritabanına HİÇ DOKUNULMADI) hem HTTP hem tarayıcıda uçtan uca doğrulandı:** gerçek bir ürün + gerçek klasör
  dosyası (REV-A) oluşturulup `POST /api/planning/drawing-folder/match` ile eşlendi → dosya REV-B ile değiştirilip
  `{update:true}` ile tekrar eşlendi → `GET .../drawing-tracking/:kod/files` gerçekten `items:[REV-B]`,
  `previous:[REV-A, archivedAt dolu]` döndürdü, REV-A'nın içeriği (`GET /product-files/:id`) hâlâ geçerli bir PDF
  olarak indirildi; ürün listesindeki `drawingCount` hâlâ **1** kaldı (arşiv sayılmadı, doğru). Tarayıcıda "Düzenle"
  penceresi açılıp "Önceki revizyon" bölümünün gerçekten göründüğü, doğru dosya adını/tarihini taşıdığı ve "Aç"
  bağlantısının doğru (eski) dosya id'sine işaret ettiği görsel olarak teyit edildi. Scratch sunucu/klasör/DB
  oturum sonunda tamamen temizlendi.
- **DENENMEDİ:** gerçek fabrika teknik resim klasöründeki gerçek bir ürünle (yalnız sentetik PDF'lerle denendi);
  "Önceki revizyon"un kendisinin "Aç" linkine TARAYICIDAN gerçek tıklamayla yeni sekmede açılması (yalnız API'den
  içerik doğrulandı, yeni-sekme davranışı bu oturumun tarayıcı aracında gözlenemedi — bilinen bir araç sınırı,
  kod/davranış sorunu değil); manuel "PDF yükle…" (elle ekleme) yolunun da aynı arşivleme mantığına BİLİNÇLİ OLARAK
  dahil edilmemesi (o yol zaten silmiyor, 8 dosyaya kadar ekliyor — farklı bir kavram, bu turda dokunulmadı).

### Paketleme listesi (EYS.LS.005 "Paketleme Listesi") — 2026-11-09, kullanıcı isteği

Paketleme ekranına **üçüncü görünüm** ("Liste", `paketleme` ekranının "Paketleme formu"/"Kasalar" ile AYNI
yetkisini paylaşır — ayrı bir ekran id'si değil): her ürünün NASIL paketlendiğini sabitleyen kayıt — koli
boyutu, kasa özelliği, kat sayısı, koli/kasa içi adet, koli etiketi (STANDART/QR/İNGİLİZCE-LOGOSUZ), koli
ağırlığı (kg). Bugüne kadar bunun yalnız BİR parçası (koli içi adet) örtük tutuluyordu: `packing.js`'in
"koli içi adet öğrenme" mekanizması (`setBoxQtyIfEmpty`) bir ürünün İLK paketleme satırında girilen `boxQty`'yi
`products.box_qty`'ye yazıp sonraki paketlemelerde öneri olarak gösteriyordu; geri kalan 5 alan hiç tutulmuyordu.

- **Excel'deki ALEN OTOMAT ÜRÜN KODU / MÜŞTERİ ÜRÜN KODU sütun başlıkları gerçek veriyle TUTARSIZ** (salt okuma
  ile doğrulandı, Teknik Resim Takip'teki benzer bulgudan FARKLI bir örüntü): 110 satırın 108'inde SR0xx.xxx
  biçimindeki Alen kodu "MÜŞTERİ ÜRÜN KODU" yazan sütunda duruyor. **Çözüm regex/biçim değil, doğrudan gerçek
  ürün kartına karşı doğrulama:** her satırda İKİ sütun da `products`'a karşı denenir (`planning.db.getProduct`),
  hangisi gerçek bir ürün kartına karşılık geliyorsa o Alen kodu sayılır (bu şirkette `SR20.002` gibi düzensiz
  biçimli kodlar da olduğu için bir regex'e güvenmek Teknik Resim Takip'teki kadar güvenilir olmazdı). İkisi de
  eşleşmiyorsa ya da İKİSİ DE FARKLI ürünlere eşleşiyorsa satır "ürün kartı yok"/"belirsiz" uyarısıyla atlanır.
- **Paketleme formuna entegre edildi** (kullanıcının kendi tarifi: "ilk kez paketlemesi yapılan bir ürünse aynı
  şu anki akış gibi ama fieldlar artıyor"): `packing.js#suggest()` artık `packingSpec` alanı da döner; ürünün
  BU KAYDI varsa koli boyutu/kasa özelliği/kat sayısı/etiket/ağırlık paketleme formunda **salt bilgi** olarak
  gösterilir ve "koli içi adet" önerisi ÖNCE bu kayıttan gelir (yoksa eskisi gibi `products.box_qty`'den — o
  mekanizma HİÇ DOKUNULMADAN, paralel çalışmaya devam ediyor). Kaydı YOKSA (ürün ilk kez paketleniyor olabilir)
  aynı 5 alan satır ekleme formunda DOĞRUDAN GİRİLEBİLİR olur; satır kaydedilince boş kalan alanlara öğrenilir
  (`learnIfEmpty`, `setBoxQtyIfEmpty`'nin 6 alana genişletilmiş hâli: yalnız o an BOŞ olan alanlara yazar, dolu
  alana asla dokunmaz). Bu alanlar `packing_rows`'a YAZILMAZ (satır-düzeyi değil ürün-düzeyi veri); öğrenme yan
  etkisi try/catch içinde — satır kaydını ASLA engellemez (`product-depot.js`'in "satır eklemeyi asla
  bekletmez/engellemez" ilkesiyle aynı gerekçe, burada senkron olduğu için düz try/catch).
- **"X" (tam, kırpılmış) kat sayısı değeri `null`'a çevrilir** (gerçek veride "henüz girilmedi" yerine kullanılan
  yer tutucu, 2/110 satırda görüldü) — hem içeri aktarmada hem elle düzenlemede AYNI normalizasyon.
- **Yinelenen Alen kodu, gerçek dosyada 3/110 satırda görüldü** (Teknik Resim Takip'ten FARKLI: bu sayfada tarih
  sütunu YOK, bu yüzden "en yeni tarih" kuralı uygulanamaz) — SON satır kazanır, önceki her biri ayrı bir
  "yinelenen" uyarısıyla raporlanır (sessizce üzerine yazılmaz).
- **Dosyalar:** `backend/planning/packing-specs.js` (`PackingSpecs` sınıfı, tablo `packing_specs`, `planlama.db`'de
  kendi `CREATE TABLE IF NOT EXISTS`'i ile — diğer alt modüllerle aynı desen), `planning.js` (`this.packingSpecs`),
  `packing.js` (`whole()` artık export edilip buradan yeniden kullanılıyor; `suggest()`/`addRow()`'a cerrahi
  eklemeler), `routes.js`, `dashboard/planning-packing-list.js` (liste + "Düzenle" + Excel içeri aktarma —
  Teknik Resim Takip'in liste ekranıyla BİREBİR aynı iskelet), `dashboard/planning-packing.js` (üçüncü sekme),
  `dashboard/planning-packing-form.js` (`packingSpecBlock()`: salt bilgi ya da editlenebilir alanlar).
- **Uçlar:** `GET /api/planning/packing/specs?q=&limit=&offset=` (liste) · `PUT .../specs/:kod` (düzenle; satır
  yoksa oluşturulur) · `POST .../specs/import` (gövde = ham `.xlsx`, admin — diğer Excel-içeri-alma özellikleriyle
  aynı desen, ekran id'si İCAT EDİLMEDİ, `paketleme` ekranının write yetkisiyle AYNI `policy.js` girdisi).
- **Doğrulama:** `backend/planning/packing-specs.test.js` (10 test: `update`/`learnIfEmpty` — boş alanlara yazar,
  dolu alana dokunmaz, "X" normalizasyonu — `list`, Excel içeri aktarma — B/C sütunu karışık sırada senaryo,
  ürün kartı olmayan/belirsiz satır, yinelenen kod, tek satırlık bozuk değerin tüm içeri almayı düşürmemesi,
  başlık bulunamama — uçtan uca HTTP) + `packing.test.js`'e 2 test (yeni ürün için `packingSpecs`'e öğrenme +
  var olan kayda dokunmama, `suggest()`'in `packingSpec` + önceliklendirilmiş `boxQty` döndürmesi). `npm test`
  683/683 yeşil (yeni bir ekran id'si eklenmediği için `apps.test.js`/`features.test.js`'teki sabit sekme
  sayımları ETKİLENMEDİ — Teknik Resim Takip'ten farkı, o ayrı bir ekran id'siydi, bu bir alt-görünüm).
  **Tarayıcıda gerçek sunucuya (AUTH_DISABLED) karşı uçtan uca denendi:** boş liste → **gerçek EYS.LS.005 Excel
  dosyasının içeri aktarımı** (`POST .../specs/import`'a ham baytlarla, tarayıcının native dosya seçicisi bu
  oturumda sürülemedi — projedeki diğer Excel içeri alma özellikleriyle aynı bilinen sınır): 110 satır okundu,
  **106 eşleşti, 3 yinelenen, 1 ürün kartı yok, 0 belirsiz**; gerçek bir satır (SR003.002) alan alan doğrulandı
  (Alen kodu "MÜŞTERİ ÜRÜN KODU" sütununda olmasına rağmen doğru çözüldü, koli boyutu/kat sayısı/koli içi
  adet/etiket/ağırlık kaynak dosyayla birebir tuttu) → paketleme formunda bu ürün seçilince "Standart koli içi
  adet: … (paketleme listesinde; …)" + salt bilgi satırı doğru göründü → kaydı OLMAYAN bir ürün (MJ003.016)
  seçilince 6 alan EDİTLENEBİLİR olarak çıktı, dolduruldu, satır kaydedildi, **tüm 6 alan yeni tabloya doğru
  öğrenildi** (API ile doğrulandı), ürün yeniden seçilince artık salt bilgi olarak göründü. Test için eklenen
  satır iptal edildi, sentetik `packing_specs`/`products.box_qty` değerleri temizlendi; gerçek 106 satırlık
  içeri aktarım dev veritabanında kaldı (önceki EYS.LS.006/EYS.LS.007/EYS.LS.018 oturumlarındaki aynı ilke).
- **DENENMEDİ:** gerçek yazıcıdan baskı (bu listenin kâğıt karşılığı yalnız referans, basılan bir form değil);
  tarayıcıdan native dosya seçiciyle içeri aktarma; fabrika PC'sinde gerçek kullanım (ustaların paketleme
  formunda yeni ürün akışını nasıl bulduğu); "Satırı düzelt" (updateRow) akışında bu alanların öğrenilmesi
  BİLİNÇLİ OLARAK yapılmıyor (yalnız `addRow`/ilk ekleme — plan kararı).

**GERÇEK HATA bulunup düzeltildi — "KOLİ AĞIRLIĞI (KG)" içeri aktarılırken SATIRIN TAMAMINI (koli içi adet dahil)
düşürüyordu (2026-11-26, kullanıcı fabrika PC'sinde — 192.168.1.50 — gerçek dosyayı içeri aktarırken fark etti):**
kullanıcı gerçek `EYS.LS.005 PAKETLEME LİSTE.xlsx` dosyasını yükleyince düzinelerce "Satır N: Koli ağırlığı (kg)
0 ile 500 arasında bir sayı olmalı." uyarısı çıktı ve "Liste" görünümünde çoğu ürünün KOLİ İÇİ ADET sütunu "—"
kaldı (20'den fazla gerçek ürünün koli içi adedi hiç öğrenilmemişti). **Kök neden:** `importXlsx`'teki
`koliAgirligiKg` alanı paylaşılan `fields.js#number()`'ı kullanıyordu — bu fonksiyon "." karakterini HER ZAMAN
binlik ayracı sayıp atıyor (insanın Türkçe yazdığı metin için doğru kural), ama bu hücre `readXlsx`'ten geliyor
ve `readXlsx` gerçek sayısal Excel hücrelerini zaten nokta-ondalık METNE çeviriyor (binlik gruplama HİÇ eklemez).
Gerçek dosyada doğrulandı: hücre `"17.55"` (17,55 kg) → `.` atılınca `"1755"` → 500 sınırını aşıp REDDEDİLİYORDU.
`maintenance.js`'teki motor gücü alanında DAHA ÖNCE bulunup düzeltilmiş (`§6 "Bakım"`) **AYNI hata sınıfı** —
burada gözden kaçmıştı çünkü 2026-11-09'daki ilk doğrulama yalnız TEK bir satırı (SR003.002) elle kontrol etmişti
ve o satırın ağırlığı (digit-stripping sonrası bile) tesadüfen 500'ün altında kalmıştı, bu yüzden geçmişti —
gerçek dosyanın çoğu satırı (17-22 kg aralığında, 3-4 haneli) ise sistematik olarak reddediliyordu.
**İkinci, daha ciddi yan etki:** `importXlsx`'teki `try{ const fields = {...} }` bloğu TÜM alanları TEK bir
nesne literalinde kuruyordu — `koliAgirligiKg` alanı patlayınca `koliIciAdet`/`koliBoyutu`/`katSayisi` gibi
GEÇERLİ diğer alanlar da satırla birlikte TAMAMEN KAYBOLUYORDU (hiçbiri kaydedilmiyordu). Bu yüzden "sr002.003
yazınca koli içi adet gelmiyor" şikayeti aslında BU hatanın bir belirtisiydi — koli içi adet hiç öğrenilmemişti.
**Düzeltme:** `#koliAgirligiFromXlsx(raw)` adlı yeni, `importXlsx`'e özel bir yardımcı eklendi — `maintenance.js`
motor gücü deseniyle AYNI: `.`'ye DOKUNMADAN (yalnız `,`→`.` çevirip) `Number(raw)` ile ayrıştırır, 0-500 aralığı
dışındaysa AYNI hata mesajını fırlatır. `update()` (dashboard "Düzenle" formu, insan girişi) DEĞİŞMEDİ — orada
`.` hâlâ binlik ayracı olarak doğru yorumlanmaya devam ediyor.
- **Testler:** `packing-specs.test.js`'e 2 yeni assertion + 1 yeni test eklendi (ilk testteki `agirlik=12.5`/`22`
  değerlerinin artık doğru SAYISAL değer olarak — 125/22000 değil, 12.5/22 — kaydedildiğini doğrular; yeni test
  gerçek dosyadaki 17.55/11.93 gibi değerlerin artık reddedilmeden doğru kaydedildiğini doğrular). `npm test`
  943/943 yeşil.
- **Ayrı, bug OLMAYAN bir nokta da netleşti:** Paketleme formundaki "Ürün" alanı bir arama kutusudur — yazınca
  altında çıkan açılır listeden ürüne TIKLAMAK gerekir, yalnız yazıp bırakmak hiçbir ürünü "seçmez" ve bu yüzden
  koli içi adet önerisi hiç gelmez (GKK/numune picker'larıyla AYNI, kasıtlı tasarım).
- **DENENMEDİ:** bu düzeltmeden SONRA gerçek `EYS.LS.005` dosyasının fabrika PC'sinde (192.168.1.50, Setup.exe ile
  kurulu AYRI bir kopya — bu düzeltme oraya yalnız yeni bir installer ile ulaşır) yeniden içeri aktarılması; o
  zamana kadar o makinedeki `packing_specs` verisi EKSİK kalmaya devam eder (koli içi adet önerisi çoğu üründe
  hâlâ boş görünür).

**GERÇEK HATA bulunup düzeltildi — "Excel'den içeri aktar…" tıklanınca İKİ pencere birden açılıyordu, 5 EKRANDA
BİRDEN (2026-11-26, kullanıcı fabrika PC'sinde — 192.168.1.50 — Paketleme > Liste'de canlı bulup ekran görüntüsüyle
bildirdi):** kullanıcı Paketleme'nin "Liste" (EYS.LS.005) görünümünde kendi "Excel'den içeri aktar…" düğmesine
basınca ÖNCE tamamen alakasız, GENEL bir "Excel / CSV içeri al" penceresi (İş emirleri listesi/Sipariş dosyası/GKK
rapor no/İlk onay listesi biçimlerini anlatan — `planning-view.js`'nin ürün kartları/siparişler/GKK/ilk onay
ekranları için olan PAYLAŞILAN içeri alma penceresi) açılıyor, kapatılınca ARKASINDA doğru "Excel'den içeri aktar
(EYS.LS.005)" penceresi görünüyordu — yani tıklama İKİ ayrı pencereyi AYNI ANDA açıyordu. **Kök neden:**
`planning-view.js`'nin HER sekmede her zaman aktif olan üst-düzey `host.onclick` dinleyicisi `[data-act="import"]`
eşleşen HER tıklamayı (kendi "Excel içeri al…" düğmesi olmasa bile, bu özniteliği taşıyan HERHANGİ bir alt eleman)
yakalayıp KENDİ genel `openImportDialog`'unu açıyordu — ama **beş ayrı ekranın kendi, o ekrana özel** "Excel'den
içeri aktar…" düğmesi de (Paketleme Liste, Ölçüm Cihazları Takip, Teknik Resim Takip, Bakım, Takım ve Pens Takip)
TESADÜFEN AYNI `data-act="import"` değerini kullanıyordu: tıklama hem o ekranın KENDİ yerel dinleyicisinde (doğru
pencereyi açan) hem de `planning-view.js`'nin üst-düzey dinleyicisinde (yanlış, alakasız pencereyi açan) birden
eşleşiyor, ikisi birden açılıyordu. **Düzeltme:** beş ekranın KENDİ düğmesi+yerel dinleyicisi benzersiz bir
`data-act` değerine taşındı (`import-packing-list`, `import-devices`, `import-drawing-tracking`,
`import-maintenance`, `import-tools`) — `planning-view.js`'nin genel `data-act="import"`'ına artık hiçbiri
çakışmıyor. `npm test` 944/944 yeşil (saf DOM olay-devretme hatası, backend testi kapsamıyordu). **Tarayıcıda
gerçek sunucuya karşı uçtan uca doğrulandı:** hem Paketleme > Liste hem Ölçüm Cihazları Takip'te düğmeye basılınca
artık YALNIZ kendi doğru penceresi açılıyor, arkasında ikinci bir pencere yok. Teknik Resim Takip/Bakım/Takım ve
Pens Takip ayrıca tek tek tıklanarak denenmedi (kod değişikliği birebir aynı desen, ama görsel doğrulama yalnız
ilk iki ekranda yapıldı).

### Hammadde karantinası — yanlış teslimat (2026-11-10, kullanıcı isteği)

Hammadde ekranına **dördüncü sekme: "Karantina"**. Hurda Girişi/Karantina deposu (`quarantine.js`/`quarantine-depot.js`,
§6 "Hurda Girişi"/"Karantina deposu") ÜRETİMDE fark edilen hurda/uygunsuz PARÇAYI (adet) izler; bu, bambaşka bir
senaryo: **tedarikçi yanlış hammadde (kg) gönderdiğinde** teslim alınan miktar karantinaya çekilir. İkisinin
hedefi aynı Mikro deposu (**KARANTİNA DEPO, dep_no=5**) olsa da kayıt/iş akışı tamamen BAĞIMSIZ — ortak bir
tablo/kod PAYLAŞILMADI (biri iş emrine bağlı parça sayımı, diğeri serbest bir hammadde teslim alımı; ortak
soyutlamak yapay olurdu).

- **Akış:** "Karantinaya aktar…" → hammadde ara (Mikro'dan canlı arama, `mikroStock.searchMaterials` — "Depolar
  arası sevkiyat" dialoğuyla AYNI arama kutusu/sonuç listesi) + kilo + not (isteğe bağlı, ör. tedarikçi/sipariş) →
  kayıt **hem oluşturulur hem Mikro'ya hemen gönderilir** (tek adım; miktar bu anda bilinir ve bir daha
  değişmez — Hurda Girişi'ndeki "batchQty genelde girişte bilinmiyor, sonradan girilir" senaryosundan FARKLI,
  bu yüzden deferred/delta mantığı GEREKMEDİ): Merkez(1)→Karantina(5) **Depolar Arası Sevk Fişi**
  (`mikroStock.previewTransfer`, aynı evrak türü hammaddenin kendi transfer akışıyla). Liste satırında durum:
  **✕ aktarılamadı** (Mikro çağrısı başarısız; "Yeniden dene…") / **◔ karantinada** ("İade et…") / **✓ iade edildi**.
- **"İade et…":** Karantina depodaki **TAM miktarı** (girişteki kg, değiştirilemez — kısmi/parçalı iade YOK,
  kullanıcı kararı) sarf (stok virman, **ÇIKAN**) fişiyle düşer (`mikroStock.previewVirman({depotNo:
  KARANTINA_DEPO_NO, direction:'cikan'})`) — Mikro'nun defterinden tamamen çıkar, fiziksel olarak da tedarikçiye
  geri gönderildi. Geri alınamaz; UI `window.confirm()` ile onay ister (bu kadar basit bir onay yeterli görüldü,
  Hurda Girişi'ndeki iki adımlı modal onay GEREKMEDİ — tek buton + net uyarı metni).
- **Her deneme (başarılı/başarısız) kalıcı kaydedilir, elle yeniden denenebilir** — `product-depot.js`/
  `quarantine-depot.js` ile AYNI felsefe, ama DAHA BASİT uygulama: her kayıt TEK sabit miktar taşıdığı için
  (delta/kısmi gönderim yok) kendi ayrı bir ledger tablosu YOK, durum doğrudan kayıt satırında tutulur.
  **Mikro yazma kapalıyken** ("özellik kapalı" gibi — `PRODUCT_DEPOT_ENABLED` BURADA KULLANILMAZ, o kapının
  gerekçesi "fabrika PC'si/paketleme sahada değil"; bu özellik paketlemeyle ilgisiz, doğrudan ofisten kullanılan
  bir Hammadde ekranı özelliği, hammaddenin mevcut "Depolar arası sevkiyat" dialoğuyla AYNI kapıyı — yalnız
  `MIKRO_WRITE_ENABLED` — paylaşır) kayıt yine OLUŞUR ama "aktarılamadı" ile hata metni DB'ye de yazılır (ürünün
  diğer depo modüllerinden FARKLI: oralarda "kapı kapalı" bir ledger satırı BIRAKMAZ, çünkü kullanıcı orada bir
  düğmeye basıp sonucu beklemiyor; burada az önce bastı ve "neden aktarılamadı" görmesi gerekiyor).
- **Silme:** yalnız admin değil, `hammadde:yazabilir` olan her rol (mevcut hammadde yazma yetkisiyle AYNI); ama
  **Karantina'da GERÇEKTEN duran (sevkiyatı başarılı, henüz iade edilmemiş) bir kayıt SİLİNEMEZ** (409
  `has-movement`) — bu modülün tek kaydı, Mikro'daki o stok hareketinin TEK takip yeridir, önce "İade et…" gerekir.
- **Dosyalar:** `backend/planning/material-quarantine.js` (`MaterialQuarantine`, tablo `material_quarantine`,
  `planlama.db`'de kendi `CREATE TABLE IF NOT EXISTS`'i ile — diğer alt modüllerle aynı desen), `planning.js`
  (`this.materialQuarantine`), `routes.js`, `dashboard/planning-material.js` (dördüncü sekme + "Karantinaya
  aktar…" dialoğu — "Depolar arası sevkiyat" dialoğunun hammadde-arama kısmıyla AYNI UI parçaları, depo seçimi
  YOK çünkü Merkez→Karantina SUNUCUDA sabit). `mikro-stock.js`'teki `kgAmount`/`stockCodeOf` dışa aktarıldı (ayrı
  bir kopya YAZILMADI — bu özellik aynı kg/stok kodu doğrulama/ayrıştırmasını birebir kullanır).
- **Uçlar:** `GET /api/planning/material/quarantine?status=` (liste; mevcut `GET /api/planning/material*`
  joker izniyle zaten okunabilir) · `POST /api/planning/material/quarantine {stockCode, stockName?, kg, note?}`
  ("Karantinaya aktar", 201) · `POST .../quarantine/:id/retry-transfer` · `POST .../quarantine/:id/return`
  ("İade et") · `DELETE .../quarantine/:id`. Yazma uçları `hammadde:yazabilir`; silme de dahil (diğer
  karantina/takip özelliklerindeki "silme kayıtsız → admin" deseninden BİLİNÇLİ SAPMA: burada silinebilirlik
  zaten Mikro hareket durumuna göre kısıtlı, ayrıca admin'e indirgemeye gerek görülmedi).
- **Doğrulama:** `backend/planning/material-quarantine.test.js` (10 test: doğru Mikro gövdesi — depo
  numaraları + evrak türü + Türkçe binlik ayracı, başarısız denemenin kayıt bırakması, yeniden deneme + zaten
  başarılıyı reddetme, kapı kapalıyken kayıt + hata metni, iade'nin AYNI kg ile sarf fişi göndermesi, iade
  öncesi/sonrası durum kısıtları, iade başarısız olursa "karantinada" kalıp yeniden denenebilmesi, silme
  kısıtı, liste süzgeci, uçtan uca HTTP). `npm test` 727/727 yeşil. Tarayıcıda gerçek sunucuya (AUTH_DISABLED)
  karşı denendi: sekme + boş liste + "Karantinaya aktar…" dialoğu doğru render oldu, hammadde arama kutusu
  "Depolar arası sevkiyat" dialoğuyla AYNI hata yolunu ("MikroAPI yapılandırılmadı") doğru gösterdi (bu
  makinede gerçek Mikro bağlantısı yok); hiçbir kayıt oluşturulmadan dialog kapatıldı.
- **Bu ÖZELLİK için ayrıca gerçek bir Mikro denemesi YAPILMADI, ama kullanıcı kararı (2026-11-10): buna gerek yok**
  — altta yatan mekanizma zaten gerçek yazmayla kanıtlı: (1) `mikroStock.previewTransfer`/`previewVirman`
  (hammadde, kg, evraktip=2/tip=2/cins=6 transfer + evraktip=6/tip=1/cins=3 virman-çıkan) **G aşamasında GERÇEK
  hammadde stok kodlarıyla** (`HM617.AA30.00XYU18.00`, `HM614.AA25.00`) doğrulandı (bkz. yukarıdaki "G aşaması
  — GERÇEK ilk yazma denemesi" ve "SARFİYAT (VİRMAN) TARAFI DA GERÇEK YAZMAYLA DOĞRULANDI"); (2) **KARANTİNA
  DEPO (dep_no=5)**'nun kendisi `quarantine-depot.js`'in GİRİŞ/OK/Hurda akışında gerçek yazmayla doğrulanmıştı
  (bkz. "Karantina deposu — iş emri bağlantısı + Mikro" — orada adet/ürün koduyla, burada kg/hammadde koduyla,
  ama depo numarasının Mikro tarafındaki davranışı miktarın kg mı adet mi olduğundan bağımsız). Bu özellik bu
  iki kanıtlı parçayı YENİDEN BİRLEŞTİRİYOR (farklı depo çifti + hammadde stok kodu), yeni bir Mikro çağrı
  biçimi İCAT ETMİYOR — bu yüzden ayrı bir "yönetici ile ilk deneme" adımı GEREKMİYOR. Hiç denenmedi (tasarım
  gereği, Mikro riskiyle ilgisiz): kısmi iade ihtiyacı çıkar mı (şimdilik yok); "aktarılamadı" durumundaki bir
  kaydı silmek yerine düzeltip yeniden denemek isteyen kullanıcı için "düzenle" akışı yok (yalnız sil + yeniden
  "Karantinaya aktar" ile aç).

**Gerçek tornada henüz DOĞRULANMAYANLAR (ilk kullanımda küçük bir testle bakılmalı):**
`RNTO`'nun hedefte aynı ad varken davranışı (sahte sunucu reddeder; CE ezebilir → bu yüzden
gönderme öncesi ve adlandırmadan hemen önce `LIST` ile ikinci çakışma denetimi var, yine de
milisaniyelik yarış penceresi kalır) · `DELE` (silme) · **`MKD`** (başarı yanıt kodu 257 mi 250 mi,
ad/uzunluk kısıtı, panelde hemen görünüyor mu; kod yalnız sahte sunucuda sınandı) · bu özelliğin **arayüzü** hiç
gerçek torna ile uçtan uca denenmedi (yalnızca FTP komut dizisi torna 8'de elle doğrulandı) ·
çok büyük klasörlerde (>200) tarama süresi · **tornadaki dosyayı yeniden adlandırma** (`RNFR`/`RNTO`, 2026-10-30; yalnız sahte FTP'de sınandı).

### Bakım (EYS.FR.016 "Bakım Kayıt Formu" + Bakım Sicil Kartları → dijital bakım takip ekranı) — 2026-11-11, kullanıcı isteği

Fabrika iki kağıt formla bakım yönetiyordu: **Bakım Sicil Kartları** (12 sayfa, BS.001–BS.012 — her biri bir makinenin
SABİT planı: ne bakımı yapılacak, ne sıklıkla — PERİYODU: "Her vardiya başlarken", "Vardiyada 2 kez", "Günlük",
"Haftalık", "Aylık", "4 aylık (Mart-Temmuz-Kasım)", "6 aylık (Mart ve Eylül)", "Yıllık (Mayıs)" — kim yapacak, nereye
kaydedilecek) + **EYS.FR.016 Bakım Kayıt Formu** (her makine için boş bir takip formu: haftalık/aylık tik kutuları +
"Rutin Bakım Kaydı"/"Arızi Bakım Kaydı" serbest log). Müşteri bu akışı beğenmedi: istenen (1) **"makine tipi seç →
bakımları gör" şeklinde açılır/kapanır (expandable) bir ekran**, (2) periyotların **koda gömülü sabit DEĞİL, admin
tarafından ayarlanabilir** olması (müşteri örneği: "bu ayda bir değil ayda 2 olmalı") — **usta yalnızca tik atar**,
periyodu seçmez/değiştirmez.

- **Veri modeli (`backend/planning/maintenance.js`, `planlama.db`):** periyotlar **TİP bazında** tanımlanır (7 CNC
  torna birebir aynı 13 kalemlik listeyi paylaşıyor; admin bir periyodu düzeltince hepsi birden değişir — kağıttaki
  "7 ayrı ama birbirinin kopyası kart" yerine TEK tanım), tik atma/geçmiş **makine (asset) bazındadır** (CNC-03 ile
  CNC-05'in kendi ayrı geçmişi var). 4 tablo: `maintenance_types` (serbest, admin yönetir — "CNC TORNA", "KOMPRESÖR"…),
  `maintenance_assets` (fiziksel envanter: sicil no, makine no, marka/model, motor gücü, satınalma notu, isteğe bağlı
  `cnc_machine_id` — CNC tornalar için `config/machines.json`'daki CNC-01..08'e görsel çapraz referans, zorunlu değil),
  `maintenance_items` (bir TİPİN kalemleri — açıklama, sorumlu, "kayıt" (hayır/değişimde/her zaman — "(!) değişim
  olursa not" ve "EYS.FR.016'ya her zaman" ayrımı), **admin-ayarlanabilir periyot alanları**: `period_unit`
  (vardiya/gün/hafta/ay/yıl), `period_every` (kaç birimde bir), `times_per_period` (birim içinde kaç KEZ — müşterinin
  "ayda 2" örneği: ay + every=1 + times=2), `anchor_months` (JSON, 1-12 — "4 aylık Mart-Temmuz-Kasım" gibi TAKVİME
  SABİT periyotlar için; admin ekrandan 12 aylık tik listesiyle seçer, "4 mü 6 mı" yazmaz), `maintenance_logs` (her
  tik VE her serbest rutin/arızi kayıt; `item_id=null` → EYS.FR.016'nın serbest log'u; `changed` — yalnız
  "(!)" kalemlerde "sadece kontrol mü, değişim/müdahale mi" ayrımı, evet ise Rutin Bakım Kaydı'na da düşer).
- **Durum hesabı (yeşil/sarı/kırmızı), `calibrationStatus()` (measuring-devices.js) ile aynı felsefe — saf,
  `now` enjekte edilebilen fonksiyonlar (`nextDueAt`/`dueStatus`), ama ÖNEMLİ bir tasarım inceliği: ilk yazımda
  vardiya/gün/hafta gibi AYRIK pencereler `referenceAt`'tan bugüne TÜM tarihi tek tek yürüyordu — gerçek Excel'i
  içeri aktarırken bu, **eski (haftalar/aylar önce) tek bir kaçırılmış gün sonsuza dek "gecikti" göstermesi**
  anlamına geliyordu (tarayıcıda denenirken fark edildi). Düzeltildi: artık yalnız **ŞİMDİKİ ve ONDAN BİR ÖNCEKİ**
  pencereye bakılır (şimdiki tamamsa sıradakine atlanır; değilse önceki de kaçırıldıysa zaten gecikmiş, öncekinden
  önce bir "geçerli önceki dönem" yoksa — kalem/makine o zaman henüz yoksa — şimdikinin kendi sonuna kadar normal).
  Takvime sabit aylar (`anchorMonths`) için de AYNI ilke: yalnız EN SON (şimdiki ya da en son geçmiş) anchor ayına
  bakılır. **Taze eklenen bir kaleme/makineye de aynı mantıkla bir "grace" (geçiş) süresi tanınır** — Excel'den
  yeni aktarılan "6 aylık yağ değişimi" gibi hiç tiklenmemiş bir kalem anında kırmızı görünmesin diye (ilk yazımda
  böyleydi, gerçek veriyle denenirken KOMPRESÖR tipinin yanlışlıkla "gecikti" göründüğü fark edilip düzeltildi).
  `grace` penceresi birime göre ölçeklenir (vardiya/gün 0, hafta 2 gün, ay 5 gün, yıl 15 gün).
- **Excel içeri aktarma (bir kerelik ilk kurulum, `importXlsx`):** her SAYFA bir makineye karşılık gelir; aynı tip
  (ör. "CNC TORNA") birden çok sayfada tekrarsa kalemler YALNIZ İLK sayfadan oluşur (periyotlar tip bazında,
  tekrar yaratılmaz). Sicil no (sayfanın İÇİNDEKİ "Sicil No:  BS.00X" hücresinden — sayfa SEKME ADINDAN DEĞİL)
  zaten kayıtlıysa o sayfa atlanır. PERİYODU metni bilinen kalıplara göre ayrıştırılır (`parsePeriodText`);
  TANINMAYAN bir metin **asla sessizce tahmin edilmez** — `period_unit` güvenli bir varsayılanla (`gun`) içeri
  alınır ve uyarı listesine düşer, admin elle düzeltir. Motor gücü gibi Excel'den gelen GERÇEK SAYISAL hücreler
  (ör. `7.5`) paylaşılan `fields.js#number()`'ın Türkçe binlik-ayracı kuralından (`"."` HER ZAMAN binlik ayracı)
  BİLEREK GEÇİLİR — `readXlsx` zaten her sayıyı nokta-ondalık METNE çevirdiği için burada `"."` gerçek bir ondalık
  noktasıdır, motor gücü de asla binlerce KW olmaz; bu yüzden `7.5 → 75` gibi sessiz bir hataya düşmemek için bu
  alan için ayrı, basit bir ondalık ayrıştırıcı kullanılır (sayısal alanların TÜMÜ için değil, yalnızca bu alan).
- **Gerçek dosyayla uçtan uca denendi (bu makinenin dev veritabanı, 2026-11-11):** BAKIM SİCİL KARTLARI.xlsx (12
  sayfa) içeri aktarıldı → **4 tip, 11 makine eklendi, 1 sayfa atlandı.** Atlanan sayfa gerçek bir veri kalitesi
  sorununu ortaya çıkardı: **BS.012 ("BÜYÜK CNC TORNA") sayfasının kendi İÇİNDEKİ "Sicil No" hücresi yanlışlıkla
  "BS.010" yazıyor** (muhtemelen kopyala-yapıştır hatası — kâğıt sicil kartının kendi notunda da benzer bir
  "makine numarası sonradan değiştirildi" kaydı var, bkz. BS.001/003/004/005'in NOT alanları); içeri aktarıcı sayfa
  SEKME ADINA değil hücre İÇERİĞİNE güvendiği için bunu doğru şekilde "zaten kayıtlı" diye ATLADI (yanlış bir
  ikinci "BS.010" asset'i YARATMADI) ve uyarı listesine düşürdü — admin kaynak Excel'deki hücreyi düzeltip yeniden
  yüklerse (idempotent) yalnız o sayfa eklenir. **"BÜYÜK CNC TORNA" tipi ve kendi bakım planı bu yüzden henüz hiç
  oluşmadı** (BS.012 tek örneğiydi). Tarayıcıda uçtan uca denendi: 2 seviyeli açılır/kapanır liste (makine tipi →
  makine → kalem tablosu), "Tik at" (not/firma/"değişim yapıldı mı" ile, `requiresNote`'a göre koşullu alanlar),
  "Geçmiş" penceresi, **"Bu tipin bakım planını düzenle…"** — "Körüklerin sökülüp…" (Aylık) kalemi "Ayda 2 kez"e
  çevrilip kaydedildi ve **TEK düzenleme CNC TORNA tipindeki 7 makinenin TAMAMINA anında yansıdı** (müşterinin asıl
  isteği budur), sonra geri alındı (yalnız doğrulama amaçlıydı). "Yeni makine ekle" penceresi de denendi.
  **Gerçek import SONUCU (4 tip, 11 makine) dev veritabanında KALDI** (önceki EYS.LS içeri aktarımlarıyla aynı
  ilke); yalnız doğrulama amaçlı test tiki ve geçici periyot değişikliği temizlendi.
- **Ekran:** `dashboard/planning-maintenance.js`, yeni ekran `bakim` (Kalite grubu, Ölçüm Cihazları Takip'in yanına).
  İki seviyeli accordion kütüphane ekranının "klasöre göre grupla" mekaniğiyle AYNI (`<details class="grp">`,
  `dashboard/styles.css`'teki hazır `.grp`/`.grp-body`; yalnız dış grubun kırpılmaması için `.mnt-grp>.grp-body{
  max-height:none}` eklendi). Veri küçük olduğu için (≈5 tip, ≈12 makine, ~150 (makine,kalem) çifti) accordion
  yalnız RENDER'ı geciktirir — tüm veri `GET /api/planning/maintenance` ile TEK istekte gelir, ayrı sayfalama yok;
  bir makinenin TAM log geçmişi ayrı, istek üzerine (`GET .../assets/:id/logs`) çekilir (overview şişmesin).
- **Yetki (esnek rol sistemi):** `bakim` ekranı (writable:true) — genel görünüm + tik atma/rutin-arızi log role'e
  (`'bakim'` write); tip/kalem/makine CRUD, log silme ve Excel içeri aktarma KAYITSIZ bırakılır → admin'e düşer
  (periyodu yalnızca yönetici ayarlar; Hurda Girişi/Ölçüm Cihazları Takip'teki "günlük kullanım role'e, idari
  işlemler admin'e" deseniyle aynı).
- **Testler:** `backend/planning/maintenance.test.js` (18: periyot metni ayrıştırma — tüm bilinen kalıplar + taninmayan
  kalıp null döner —, durum hesabı — gün/vardiya/hafta ayrık pencere + ay anchor + ay rolling, şimdiki+önceki pencere
  kuralı dahil —, tip/kalem/makine CRUD + silme kısıtları, log ekleme kuralları, overview arama/en-kötü-durum
  yukarı taşıma, Excel içeri aktarma — tip paylaşımı/dedup, tanınmayan periyot uyarısı, tablo bulunamama —, HTTP
  uçtan uca). `npm test` 747/747 yeşil.
- **DENENMEDİ:** gerçek yazıcıdan baskı (bu ekranın kâğıt karşılığı yok, kâğıt sicil kartı + EYS.FR.016'nın yerini
  dijital olarak alıyor, "Listeyi yazdır" bilinçli olarak eklenmedi); fabrika PC'sinde/gerçek kullanımda ustaların
  tik atma akışını nasıl bulduğu; admin'in bu ekranı hangi role (yeni ya da var olan) açacağına karar vermesi
  (göçle gelen İzleyici/Operatör rollerine otomatik eklenmedi — diğer yeni ekranlarla aynı, `Ayarlar > Roller`den
  elle verilir); BS.012'nin gerçek sicil no'sunun düzeltilip yeniden içeri aktarılması; `cnc_machine_id` çapraz
  referansının gerçek kullanımı (CNC-08'in fiziksel olarak "BÜYÜK CNC TORNA" APEX 65 DYW olabileceği, BS.012'nin
  "makine numarası 8" notundan ve CLAUDE.md §3'teki 22TB/APEX bulgularından ÇIKARILDI, kesin doğrulanmadı).

**Bakım: otomatik tik (2026-11-19, kullanıcı bulgusu):** kullanıcı Bakım ekranındaki tik atmanın fiilen GÜNLÜK KULLANILMADIĞINI,
ustaların yalnızca **denetim geldiğinde** geriye dönük doldurup gösterdiğini belirtti — "saati geldiğinde otomatik olarak **random
saatlerde** tik atsın ama istedikleri zaman kapatabilmek istiyorlar, Ayarlar sayfasından kontrol edebilsinler, **her makine için**
rastgele olması önemli" (makinelerin aynı anda, senkron bir saatte tiklenmesi istenmedi).
- **Mekanizma, var olan `nextDueAt()`/`dueStatus()` mantığına BİNER, ayrı bir "periyot penceresi" İCAT EDİLMEDİ** (`maintenance.js`
  `runAutoTick({now, random})`, `schedule.js#suggest({run})` ile AYNI "test için enjekte edilebilir bağımlılık" ilkesi): bir kalem
  yalnız **kendi** `dueStatus`'u `'tamam'`DEĞİLKEN (grace penceresine girmiş ya da zaten gecikmiş) ele alınır. O pencere için (asset,
  item, due_at) üçlüsü **ilk** görüldüğünde `maintenance_auto_queue` tablosuna bir satır açılır ve **HER MAKİNE için BAĞIMSIZ** bir
  rastgele hedef an seçilir (`target = now + random() * pencere`); henüz vadesi gelmemiş ama grace'e girmiş kalemde pencere
  `[şu an, vade]`, **zaten gecikmiş** kalemde (grace=0 olan gün/vardiya gibi birimler) pencere `[şu an, şu an+6 saat]`
  (`AUTO_CATCHUP_MAX_MS`) — aksi halde çok geciken bir kalemin hedefi haftalarca ileri düşebilirdi. Hedef ana gelinmeden **hiçbir şey
  olmaz** (ne yeni bir kuyruk satırı açılır ne mevcut biri ateşlenir); hedef geçince var olan `addLog()` ile **gerçek bir** `kind='kontrol'`
  tiki, kayıt sahibi (`person`/`created_by`) **`'Otomatik'`** (`AUTO_PERSON`) ile atılır — ayrı bir "otomatik mi insan mı" sütunu
  İCAT EDİLMEDİ, ekranın var olan "Son yapılan"/"Geçmiş" sütunları bunu olduğu gibi gösterir (bu ekranda henüz basılan bir form
  olmadığı için gizlenmesi de gerekmiyor).
- **Anahtar, VARSAYILAN AÇIK** (`getSetting('bakim.otomatikTik')`, hiç ayarlanmamışsa `'0'` DIŞINDA her şey = açık — özelliğin asıl
  amacı bu): **KAPATILINCA GERÇEKTEN durur**, `runAutoTick()` fonksiyonun en başında döner — ne yeni bir hedef planlanır ne bekleyen
  bir hedef ateşlenir. Anahtar **Bakım ekranının kendi üst çubuğunda** (yalnız admin, `dashboard/planning-maintenance.js`), **ayrı bir
  "Ayarlar" sayfasında DEĞİL** — araştırılıp `#/ayarlar`'ın (telemetri makine/sürücü ayarları + ortak Kullanıcılar/Roller) bu
  ekranda hiç görünmediği (Planlama bağlamında gizli) ve içeriğinin Planlama'ya özgü olmadığı görülünce, Numune Takip/GKK'nin kendi
  ekranına gömülü admin-only sıra tabanı kutularıyla AYNI yerleşim tercih edildi.
- **Çalıştırma:** `server.js`'te `planning.maintenance.runAutoTick()` açılışta bir kez + `setInterval(..., 15*60_000).unref()`
  (15 dk'lık aralık — "rastgele saat" hissini bozmayacak kadar sık, fabrika içi diğer periyodik işlerle aynı desen).
- **Temizlik (büyümeyi sınırlar):** ateşlenmiş satırlar 400 gün (`AUTO_FIRED_RETENTION_MS`, diğer uzun-vadeli telemetri saklama
  süreleriyle aynı mertebe), **ateşlenmemiş yetim** satırlar (usta hedef anından ÖNCE elle tiklerse o pencerenin `due_at`'i artık
  geçersiz olur, bir daha hiç sorgulanmaz) 30 gün (`AUTO_ORPHAN_RETENTION_MS`) sonra silinir.
- **Yetki:** iki uç (`GET`/`PUT /api/planning/maintenance/auto-tick`) `policy.js`'te **KAYITSIZ bırakıldı** → admin'e düşer (Bakım
  ekranının kendisindeki "idari işlemler admin'e" deseniyle aynı — periyodu da yalnız yönetici ayarlıyor).
- **Testler:** `backend/planning/maintenance.test.js`'e 7 yeni test (anahtar varsayılan açık + round-trip, henüz vadesi gelmemiş
  kalemde hiçbir şey planlanmaz, **kapalıyken** ne planlama ne ateşleme, vade gelince **iki farklı makine için bağımsız rastgele
  hedef** + hedefe kadar ateşlenmeme + hedeften sonra gerçek tik + `person='Otomatik'`, grace penceresindeki (henüz gecikmemiş)
  kalemde hedefin `[şu an, vade]` aralığından seçilip 6 saatlik yakalama penceresiyle SINIRLI olmaması, eski ateşlenmiş/yetim kuyruk
  satırlarının temizlenmesi, HTTP GET/PUT) + `backend/auth/policy.test.js`'e yeni bir `bakim` ekran testi (bu arada **bu ekranın hiç
  policy testi olmadığı fark edildi** — tip/kalem/makine CRUD, Excel içeri aktarma, log silme ve bu iki yeni uç hepsi admin'e düştüğü
  doğrulandı). `npm test` 871/871 yeşil.
- **DENENMEDİ:** gerçek fabrika PC'sinde/gerçek kullanımda (yalnız enjekte edilmiş `now`/`random` ile birim testli); rastgele
  zamanlamanın haftalarca sürede gerçekten "organik" (fark edilmeyecek kadar dağınık) görünüp görünmediği; kapatmanın tam bir döngü
  ortasında (hedef zaten planlanmışken) gerçekten durduğu yalnız testle sınandı, tarayıcıdan uçtan uca denenmedi.

**Bakım: EYS.FR.016'nın kendi basılabilir "Bakım Kayıt Formu" (2026-12-03, kullanıcı isteği — "Paketlemedeki gibi görsel bir
form istiyorum, aynı zamanda yazdırılabilir de olmalı; Geçmiş'e basınca o form açılmalı, yazdır butonu da olmalı"):**
kullanıcı gerçek EYS.FR.016 Excel'ini (52 kutulu HAFTALIK + 12 kutulu AYLIK BAKIM TAKİP ÇİZELGESİ) paylaşıp "Geçmiş" düğmesinin
düz log tablosu yerine, Paketleme Formu'ndaki (`planning-packing-form.js#openPrint`) AYNI desende basılabilir bir form açmasını istedi.
- **`openHistoryDialog(asset, item, type)` tamamen yeniden yazıldı:** `planning-packing-form.js`'teki `openPrint` ile BİREBİR aynı
  iskelet (`m.dlg.classList.add('pl-form-dlg')`, `printModal()`, `.pl-form-actions` yazdırmada otomatik gizlenir — ayrı bir "Kapat"
  gerekmez, `openModal`'ın kendi başlık düğmesi yeter). Kalemin periyoduna göre **vardiya/gün/hafta → 52 haftalık**, **ay/yıl → 12
  aylık** kutu (`gridRows`, kağıttaki "1-26 / 27-52" iki satırlı düzenin birebir aynısı); ticked kutu RENK DEĞİL **siyah dolu
  zemin** (`pl-mnt-grid td.is-on{background:#111;color:#fff}`) — B/W yazıcıda da ayırt edilsin diye. ◀ ▶ ile yıl değiştirilebilir
  (yazdırmada gizlenir); altta o yılın gerçek "kontrol" tikleri (tarih/saat/kim/firma/not/değişim) basılı tabloda.
- **Backend, iki yeni parça:** `maintenance.js#yearGrid(assetId, itemId, year)` — ham log satırı DEĞİL, yalnız 52/12 uzunlukta
  boolean dizi döner (yüksek frekanslı bir kalemde — ör. "vardiyada 2 kez" — bir yılda binlerce satır olabilir, `listLogs()`'un
  `limit`'ine TAKILMADAN tek sorguyla hesaplanır); hafta kutuları takvim haftası DEĞİL, 1 Ocak'tan başlayan basit 7 günlük 52
  dilim (kağıtta da yalnız numaralı kutular var). Yeni uç `GET /api/planning/maintenance/assets/:id/items/:itemId/grid?year=`
  (`bakim`/read). `listLogs()`'a isteğe bağlı `from`/`to` (gg.aa.yyyy/ms) eklendi — formun "Kayıtlar" tablosu artık SEÇİLİ YILA
  scoped (`kind=kontrol&from=&to=`), eski "son 100, tüm zamanlar" davranışı `from`/`to` verilmezse aynen kalır; route limit cap'i
  500→1000'e çıkarıldı.
- **Yeni CSS ailesi `.pl-mnt*`** (`.pl-pk*`/paketleme ile AYNI black-ink print pattern): `.pl-mnt-head/-title/-no/-meta/-item/
  -sub/-grid/-log/-foot`. Önceki oturumda eklenen ekran-içi `.mnt-ygrid*` CSS'i (ilk, YANLIŞ anlaşılan tasarım — kullanıcı
  "anlamadın" dedi) kaldırıldı, kod tabanında iz bırakılmadı.
- **Testler:** `maintenance.test.js`'e 4 yeni test (hafta/ay grid hesabı, başka yıla ait tiklerin sayılmaması + yıl değişince
  ızgaranın değişmesi, olmayan makine/kalem 404) + HTTP testine grid uç testleri (`unit:'ay'`, yıl filtresi, 404'ler).
  `backend/auth/policy.test.js`'e yeni `grid` ucu satırı. `npm test` 989/989 yeşil.
- **Tarayıcıda gerçek dev sunucusuna (AUTH_DISABLED, gerçek 11 makineli Bakım verisi) karşı uçtan uca doğrulandı:** "BS.004 ·
  Tezgah içindeki Talaşın temizlenmesi" (vardiya/2kez) için form açıldı — başlık/MAKİNE ADI/MAKİNA NO/SİCİL KART NO doğru, 52
  haftalık kutu doğru tarih aralıklarıyla (`title` ipucu), gerçek log'lardan hafta 47/48 SİYAH DOLU göründü, "Kayıtlar" tablosu
  gerçek 4 kayıt (admin + Otomatik karışık) gösterdi; ◀ ile 2025'e geçince kutular boşaldı ve "Bu yıl hiç tik yok." doğru çıktı,
  ▶ ile 2026'ya geri dönüldü. "BS.011 · Yağ değişimi" (6 ayda bir) için AYNI form "Aylık Bakım Takip Çizelgesi" (12 kutu) ile
  doğru açıldı. **Geliştirirken gerçek bir operasyonel hata bulunup düzeltildi:** ilk denemede `/grid` ucu 404 veriyordu —
  kök neden kod değil, `scripts/dev.js`'in dosya izlemediği (Node süreci eski `routes.js`'i bellekte tutuyordu); preview
  sunucusu yeniden başlatılınca düzeldi. Hiçbir veri değiştirilmedi (yalnız gezinme/okuma).
- **DENENMEDİ:** gerçek yazıcıdan A4 dikey baskı ve kağıt EYS.FR.016 ile yan yana karşılaştırma (yalnız ekran/`printModal()`
  tetiklemesi, native yazdırma penceresi bu araçta sınanamıyor); "Rutin Bakım Kaydı"/"Arızi Bakım Kaydı" (asset'e bağlı, kaleme
  bağlı DEĞİL serbest kayıtlar) BİLİNÇLİ OLARAK bu forma dahil edilmedi — kağıtta aynı sayfada olsalar da farklı bir kavrama
  karşılık geliyorlar, "Kayıtlar" tablosu yalnız bu kalemin kendi `kind='kontrol'` tiklerini gösteriyor.

### Mail'den otomatik sipariş girişi — SONRAKİ MODÜL, 2026-11-16/17 kullanıcı istişaresi, PDF OKUMA TEMELİ ATILDI

Şu an yönetici gelen sipariş maillerine (Excel veya PDF ekli) bakıp siparişi **tek tek elle** Mikro'ya giriyor. Kullanıcı
bunu otomatikleştirmek istiyor. Tasarım kararları netleşti (aşağıda), kullanıcı **4 gerçek sipariş PDF'i** verdi ve
bunlardan **PDF'ten metin okuma alt yapısı (`backend/planning/pdf-text.js`) yazılıp gerçek dosyalarla doğrulandı**
(aşağıdaki "PDF metin okuma" bölümü). **Aynı oturumda devam edilip tablo ayrıştırma, müşteri eşleme, taslak veritabanı
ve onay ekranı da YAPILDI** (aşağıdaki "Tablo ayrıştırma + taslak veritabanı + onay ekranı" bölümü). Henüz yapılmayan:
Tesseract OCR, revizyon karşılaştırmasının gerçek bir e-posta HTML'iyle doğrulanması, Mikro'ya yeni sipariş yazma
(kullanıcı kararıyla BU TURDA bilerek atlandı), mail (Graph API) bağlantısı.

**İstenen akış (kullanıcının kendi tarifi):** Siparişler ekranına yeni bir sekme. (1) **"Yeni siparişleri tara"** —
mail kutusu (Outlook/Microsoft 365) taranır, sipariş eki (Excel/PDF) bulunan yeni mailler ayrıştırılıp sipariş
taslağı çıkarılır. (2) **"Revizyon yap"** — maildeki revizyon dosyasını bulur, var olan siparişle karşılaştırır
(iptal, termin tarihi değişikliği, adet değişikliği gibi farkları), bir **karşılaştırma/onay ekranı** açar; yönetici
doğruysa onaylar, değilse ürün bazında elle düzeltebilir.

**Karar (2026-11-16, kullanıcı onayladı): hem YENİ sipariş hem REVİZYON için "göster-onayla", SESSİZ OTOMATİK YAZMA YOK.**
İlk teklifte kullanıcı yeni siparişlerin otomatik yazılmasını, yalnız revizyonların onaylanmasını düşünmüştü; bu oturumda
projenin genelindeki "Mikro'ya yazmadan önce göster/onayla" alışkanlığıyla tutarlı olsun diye **ikisi de** onay ekranından
geçecek şekilde netleşti — yanlış ayrıştırılan bir sipariş sessizce Mikro'ya gitmeyecek.

**Mail kutusu — Microsoft 365, ama fabrika PC'sinde Outlook AÇILMAYACAK (kullanıcı kararı):** fabrikadaki PC (telemetri/
planlama backend'inin çalıştığı, ortak alanda duran PC) üzerinde Outlook istemcisi açılamaz — mailde gizli/hassas içerik
var, PC ortak alanda. Bu, düşünülen teknik yaklaşımı ENGELLEMİYOR: **Microsoft Graph API** (OAuth2, `mikro-client.js`'teki
gibi düz `fetch` ile, ek npm paketi gerekmez — sıfır-bağımlılık ilkesi korunur) ile arka plandan HTTPS çağrısı yapılır,
hiçbir PC'de Outlook istemcisi AÇILMAZ, ekranda yalnız ayrıştırılmış sipariş verisi gösterilir — mail kutusunun kendisi
hiçbir zaman görüntülenmez. Microsoft 365'te IMAP temel kimlik doğrulama büyük olasılıkla kapalı (Microsoft 2022'de
kaldırdı), bu yüzden Graph API + Azure AD'de **bir kerelik uygulama kaydı** (IT/yönetici işi, kod değil) gerekecek.
- **Çözülmesi gereken asıl risk, Outlook'u açmamak DEĞİL, API'nin erişim ALANI:** yöneticinin genel/kişisel kutusuna
  bağlanırsak, okuma izni o kutudaki HER ŞEYE (gizli mailler dahil) erişebilir — ekranda göstermesek de bir hata/log
  satırında gizli içerik sızabilir. **Önerilen çözüm (kullanıcıya iletildi, henüz KARARLAŞTIRILMADI):** sipariş için
  AYRI, özel bir paylaşımlı kutu (ör. `siparis@...`) — müşteriler direkt oraya gönderiyor olabilir ya da yöneticinin
  kutusundan sipariş maillerini otomatik ileten bir Outlook kuralıyla beslenir; Azure AD uygulaması "Application Access
  Policy" ile SADECE bu kutuya sınırlanır, gizli içerik API'nin erişim alanına hiç girmez.
- **Tetikleme MANUEL** (kullanıcının tarifi: "tuşa basınca tarar") — zamanlanmış/webhook tarama DEĞİL, şimdilik.

**PDF ayrıştırma — KARAR: hibrit, zor dosyada Claude API DEĞİL ücretsiz Tesseract OCR (2026-11-17, kullanıcı kararı):**
önce sıfır-bağımlılık bir ayrıştırıcı denenir (çoğu dosyayı okur, aşağıya bakın); yalnız o da okuyamazsa (taranmış
sayfa) **Tesseract OCR** (ücretsiz/açık kaynak, Python/OR-Tools'u gömdüğümüz yöntemle AYNI şekilde installer'a
gömülecek, dosya başına dış servise/API'ye GİTMEZ) devreye girer — henüz yazılmadı. Claude API/LLM tabanlı çıkarma
kullanıcı tarafından AÇIKÇA REDDEDİLDİ ("ücretsiz bir model kullanalım, Claude API'ye düşmeyelim").

#### PDF metin okuma (`backend/planning/pdf-text.js`, 2026-11-17, kullanıcının 4 gerçek sipariş PDF'iyle doğrulandı)

**Gerçek dosyalarda bulunan çeşitlilik (ham bayt incelemesiyle, tahmin değil):** 4 örnek, 4 FARKLI üretici/iç yapı —

| Dosya (müşteri) | Üretici | Font/kodlama |
|---|---|---|
| `2611000084...` (Siamp) | iText | Type0 (CID) + `/ToUnicode` (bfchar/bfrange) |
| `SAS0003812...` (Ayvaz/Ha-Vana) | Tarayıcı "PDF olarak yazdır" (Skia/Firefox) | Type0 + `/ToUnicode`, **ama konum `Tm`'de DEĞİL `cm`'de** |
| `4100018539...` (Konveyör) | Adobe LiveCycle Designer (form) | Gövde metni basit font + `/Encoding /WinAnsiEncoding` (ToUnicode YOK, gömülü de değil); yalnız birkaç Türkçe harf (İ/ı/Ş/ş/ğ) ayrı, küçük bir CID fontla (`/ToUnicode` VAR ama yalnız 5 kod) |
| `2189_001...` (Ayvaz, 2.) | **Canon fotokopi/tarayıcı** | Hiç font/metin YOK — sayfalar düz TARANMIŞ GÖRÜNTÜ (JPEG, 0 Tj/TJ operatörü) |

**Mimari: PDF nesne modeli (xref/xref akışı/ObjStm/onarma) ve akış çözme (Flate+öngörücü) `backend/pdf-merge.js`'ten
AYNEN kullanılır (`openForText` yeni dışa aktarımı; `Lexer`/`Kw`/`Name`/`Stream`/`nameOf` de dışa açıldı) — İKİNCİ bir
PDF ayrıştırıcı YAZILMADI.** `pdf-text.js` yalnız İÇERİK AKIŞI metin gösterme komutlarını (q/Q/cm, BT/ET, Tf, Tm/Td/TD,
Tj/TJ) izler ve kod→Unicode çevirir. `Lexer.value()` zaten bilinmeyen bir sözcüğü (içerik akışı OPERATÖRÜ, ör. "Tj")
`Kw` olarak döndürdüğü için **ayrı bir içerik-akışı sözcük çözümleyici de YAZILMADI**, aynı Lexer kullanıldı.

- **Kod→Unicode, iki katmanlı (gerçek dosyalarla sırayla bulunan ihtiyaç):** (1) önce fontun `/ToUnicode` akışı
  (bfchar tek tek + bfrange hem doğrusal `<lo><hi><dst>` hem dizi `<lo><hi>[<d1><d2>...]` formu) denenir; (2) YOKSA ve
  font **CID olmayan basit bir fontsa** (`/Subtype` Type0 değilse) `/Encoding` açıkça `/WinAnsiEncoding` ise (ya da
  **hiç verilmemişse** — PDF'in güvenli varsayılanı) standart WinAnsi (= Windows-1252/CP1252, PDF Ek D) tablosuna
  düşülür. **Bu ikinci katman (WinAnsi), Konveyör'ü ilk bakışta "çözülemez" sanılan (CFF/font-tersine-mühendislik
  gerektirir düşünülen) bir dosyadan TAM OKUNUR bir dosyaya çevirdi** — gerçek bulgu: `FontDescriptor` yok (gömülü
  değil) + `Encoding` düz `/WinAnsiEncoding` adı, yani STANDART bir kodlama, özel/gömülü değil. `/Differences` (ad
  bazlı tekil geçersiz kılma) BİLİNÇLİ OLARAK yok sayılır — yalnız o birkaç kod yanlış/boş çözülür.
- **`cm` (grafik dönüşüm matrisi, `q`/`Q` ile yığınlanır) izlenir — İLK yazımda İZLENMİYORDU ve bu GERÇEK bir hataydı:**
  Ayvaz/Ha-Vana dosyasında metin doğru çözülüyordu (Unicode harfler doğruydu) ama SIRASI tamamen KARIŞIKTI, çünkü bu
  üretici metnin gerçek sayfa konumunu `Tm`'de değil `cm`'de veriyor; `cm` yok sayılınca tüm hücreler/satırlar birbirine
  karışıyordu. Düzeltme: `q`/`Q` ile yığınlanan CTM eklendi, metin konumu `Tm`'nin (e,f) noktasının CTM ile dönüştürülmüş
  hâli olarak hesaplanıyor (dönme/eğiklik dahil, nokta dönüşümü olarak doğru; yalnız karakterin KENDİ genişliği/dönmesi
  hesaba katılmıyor). Düzeltildikten sonra sıra TAM doğru çıktı (gerçek belge sırasıyla birebir, aşağıdaki "doğrulama"ya bakın).
- **Sözcük/hücre ayrımı (boşluk nereye konur) font genişlik tablosu OLMADAN GÜVENİLİR DEĞİL — gerçek ölçümle
  kanıtlandı:** Ayvaz/Ha-Vana dosyasında "Satınalma Belgesi" sözcüğü içindeki harf-arası boşluk (ör. 'm'→'a': 8,0 pt)
  ile GERÇEK sözcük arası boşluk ('a'→'B': 7,5 pt) NEREDEYSE AYNI büyüklükte çıktı — yani "büyük boşluk = yeni sözcük"
  gibi basit bir eşik İŞE YARAMAZ (dar/geniş harfler çok değişken). Bu yüzden `pdf-text.js` sözcük/sütun ayrımı YAPMAZ,
  yalnız **SATIR sırasını ve satır içi X sırasını** verir (`groupRunsIntoLines`) — sütun/alan çıkarma (müşteri kodu,
  miktar, tarih gibi gerçek SİPARİŞ ALANLARINI ayırma) ayrı, henüz yazılmamış bir modülün işi; o modülün müşteri/alan
  tespiti için BOŞLUKSUZ birleştirilmiş metin + anahtar kelime/regex eşleşmesi kullanması öneriliyor (sayısal kod/miktar
  gibi alanlar zaten boşluksuz tek parça, müşteri tespiti de boşluksuz anahtar kelimeyle yapılabilir).
- **Taranmış sayfa tespiti** (`unreadable:'scanned'`): hiç metin gösterme komutu yoksa VE sayfada `/Subtype/Image`
  XObject varsa — bu, Tesseract OCR'ın devreye gireceği durumu işaretler (henüz OCR modülü yazılmadı).
- **`unreadable:'no-cmap'`**: metin gösterme komutları VAR ama hiçbiri yukarıdaki iki katmanla (ToUnicode/WinAnsi)
  çözülemedi — gömülü, standart olmayan bir kodlamalı CID/CFF font demektir (4 gerçek örnekte bu duruma hiç
  RASTLANMADI, yalnız teorik bir ihtimal olarak ele alınıyor).
- **Doğrulama:** `backend/planning/pdf-text.test.js` (11 test, kendi ürettiğimiz küçük sentetik PDF'lerle: ToUnicode
  bfchar+bfrange her iki form, Type0 2-bayt kod, `cm`/`q`/`Q` matris takibi, `BT`'nin metin matrisini sıfırlaması,
  WinAnsi geri düşümü — hem açık ad hem Encoding hiç verilmemiş hâli —, `TJ` dizisinin ayarlama sayılarını yok sayması,
  taranmış sayfa + no-cmap tespiti, `groupRunsIntoLines` satır/sütun sıralaması). `npm test` 779/779 yeşil.
  **Gerçek 4 dosyayla elle doğrulandı:** Siamp VE Konveyör (`cm` düzeltmesinden sonra) **TAM VE DOĞRU** okundu (her
  alan — sipariş no, tarih, ürün kodu, miktar, fiyat, teslim tarihi — gerçek belgeyle birebir eşleşti); Ayvaz/Ha-Vana
  metni DOĞRU sırada ama karakter karakter ayrı hücreler hâlinde (sözcük birleştirme yapılmadığı için — yukarıya
  bakın); Ayvaz'ın taranmış örneği beklendiği gibi `unreadable:'scanned'` (0 metin, yalnız görüntü) döndü.
- **Tesseract OCR entegrasyonu YAPILDI ve GERÇEK taranmış PDF ile test edildi** — aşağıdaki "Tesseract OCR
  entegrasyonu" bölümüne bakın; ilk tahmin ("DCTDecode = JPEG, ek çözme gerekmez" yeterli olur) gerçek veriyle
  YANLIŞ çıktı, asıl ihtiyaç CCITT Group4 oldu.

#### Tablo (satır/sütun) ayrıştırma + müşteri eşleme + taslak veritabanı + onay ekranı (2026-11-17, AYNI oturumda devam)

Kullanıcı ikinci bir ekran görüntüsü (revizyon e-postası, aynı tablo biçiminde, sarı vurgulu bir "revizyon notu"
hücresiyle) verip sırayı netleştirdi: tablo ayrıştırma → müşteri eşleme → taslak veritabanı + onay ekranı → revizyon
karşılaştırması ÖNCE, **"şimdilik mikro kısmını deneme"** — Mikro'ya yazma bilerek bu turda YAPILMADI.

- **`backend/planning/pdf-table.js` `extractOrderTable(runs)`:** `pdf-text.js`'in SATIR/X-sırası garantisinden (yukarıda,
  sözcük ayrımı YOK) ürün sipariş SÜTUNLARINI çıkarır. Başlık satırı anahtar kelimelerle (`HEADER_KEYWORDS`: malzeme
  kodu, açıklama, miktar, teslim tarihi, sipariş no…) tanınır; birden çok satıra yayılan başlıklar (ör. "Malzeme" /
  "Kodu" iki ayrı satırda) BİRLEŞTİRİLİR. **Sütun sınırı başlığın KENDİ x konumu değil, ardışık başlıkların ORTA
  NOKTASI** (gerçek Siamp verisiyle bulundu: "ÜRÜN ADI" veri hücresi kendi başlığının biraz SOLUNDAN başlıyordu, ham x
  sınırıyla önceki sütuna karışıyordu — orta nokta düzeltti). Alt bilgi/footer imzaları (`FOOTER_SIGNS`) satırları keser.
- **`backend/planning/incoming-orders.js` — PDF/e-posta tablosu → TASLAK sipariş satırı (`IncomingOrders`):** ayrı
  tablolar `incoming_batches`/`incoming_lines` (`planlama.db`'de, diğer alt modüllerle AYNI "kendi `CREATE TABLE IF
  NOT EXISTS`'i" deseni). Müşteri koduyla (`productsByCustomerCode`, sipariş/iş emri akışıyla AYNI yöntem) ürün
  kartına eşlenir (`tam`/`belirsiz`/`yok`); revizyonsa aynı (müşteri sipariş no, Alen stok kodu) için var olan
  `order_lines`'a bakılıp miktar/teslim tarihi FARKI çıkarılır (sarı vurgulu bir "revizyon notu" hücresi varsa önce o
  sınıflanır — iptal/tarih/miktar/bilinmiyor —, yoksa var olan değerle KIYASLANARAK çıkarılır).
  - **E-posta tablosu girdisi:** Outlook fabrika PC'sinde açılmayacağı için (yukarıya bakın) mail kutusu HENÜZ
    taranmıyor; ekran bunun yerine kullanıcının tabloyu Ctrl+C/Ctrl+V ile **gerçek HTML biçimiyle** (sarı vurgu dahil)
    yapıştırmasını ister (`clipboardData.getData('text/html')`) — düz metin değil, zengin yapıştırma.
    `parseEmailTable(html)`: `<table>` satır/hücrelerini çözer, başlık satırı yine anahtar kelimeyle tanınır, vurgulu
    hücre (`style="background-color:#FFFF00"` ya da `bgcolor`) `revisionNote` olur. **Gerçek ham e-posta HTML'iyle
    HENÜZ denenmedi** — yalnız ekran görüntüsündeki gerçek değerlerle ve genel HTML tablo varsayımıyla kuruldu.
  - **Üç GERÇEK hata bulunup düzeltildi (ad-hoc test verisiyle, commit'ten önce):** (1) Türkçe sayı ayrıştırma — "."
    her zaman binlik ayracıdır (`integer:true` ŞART, yoksa "1.200" 1,2'ye düşer — `fields.js#number()`'da bulunan AYNI
    hata sınıfı); (2) 4+ haneli AYIRICISIZ sayı ("1500") eski regex'le yalnız ilk 3 haneyi alıyordu ("150") — regex
    artık önce gruplu biçimi (en az bir ayıracı olan), sonra düz basamak dizisini dener; (3) revizyon notu
    sınıflandırması, eşleşen bir ürün kartı YOKSA hiç ÇALIŞMIYORDU — ilk yazımda not sınıflandırması `matched`
    bulunmasına BAĞLIYDI; ikisi artık BAĞIMSIZ (not her zaman sınıflanır, var olan satırı arama ayrı bir adım).
  - **Mikro'ya YAZMAZ** (kullanıcı kararı): `approveLine`/`rejectLine` yalnız durumu (`bekliyor`→`onaylandi`/
    `reddedildi`) değiştirir; eşleşmemiş/belirsiz bir satır elle `stockCode` verilerek de onaylanabilir (bu ekranın
    KENDİ dar ürün arama ucu: `GET .../incoming-orders/product-search`, `programs/product-search`'ün KOPYASI değil —
    numune ekranının kendi hammadde aramasıyla AYNI ilke: bu ekranın yetkisi başka bir ekranın yetkisine bağımlı olmasın).
  - **Dördüncü gerçek hata, TARAYICIDA canlı testle bulunup düzeltildi:** elle `stockCode` verilerek onaylanan bir
    satırın `match_status` alanı GÜNCELLENMİYORDU (`'yok'`/`'belirsiz'` kalıyordu) — satır gerçekte eşleşmiş ve
    onaylanmış olsa da dashboard'daki "Ürün" sütunu hâlâ "✕ eşleşmedi" gösteriyordu. Düzeltme: `approveLine` artık
    `stockCode` verilince `match_status`'u da `'tam'` yapar.
- **Ekran: Planlama > Siparişler'in yanında yeni, ayrı bir sekme "Yeni siparişler"** (`yenisiparis`, `shared/screens.js`
  + `dashboard/screens.js`, `writable:true`): `dashboard/planning-incoming-orders.js` — taslak listesi (kaynak/tür/
  dosya/müşteri tahmini + bekliyor/onaylandı/reddedildi sayaçları), "PDF yükle…" ve "E-posta tablosunu yapıştır…"
  pencereleri (ikisi de yeni/revizyon seçimi taşır), taslak ayrıntısı (satır başına eşleşme çipi, revizyon bilgisi,
  onayla/reddet/ürün seç). Yetki: `backend/auth/policy.js` `SCREEN_ROUTES`'a 5 yeni satır. **Göçle gelen İzleyici/
  Operatör rollerine otomatik eklenmedi** (diğer yeni ekranlarla aynı desen) — admin Ayarlar > Roller'den elle verir.
- **Testler:** `pdf-table.test.js` (4), `incoming-orders.test.js` (9 + match_status düzeltmesi için 1 yeni
  assertion). `npm test` 792/792 yeşil.
- **Tarayıcıda gerçek dev sunucusuna (AUTH_DISABLED, gerçek ürün kartlarına) karşı uçtan uca denendi:** gerçek bir
  müşteri koduyla (`31330122` → `MJ003.016`) eşleşen satır doğru eşlendi; eşleşmeyen bir kod "✕ eşleşmedi" çıktı;
  "Onayla" ve "Ürün seç ve onayla…" (dar arama ucu gerçek sonuç döndürdü) ikisi de denendi — yukarıdaki match_status
  hatası BU testte bulunup aynı oturumda düzeltildi; test batch'leri temizlendi. **Gerçek bir PDF'in TARAYICIDAN
  yüklenmesi ve Ctrl+V ile e-posta tablosu yapıştırma (gerçek HTML'le) bu oturumda DENENMEDİ** (önceki sohbette
  verilen 4 PDF dosyasına bu oturumda artık erişilemedi — yalnız backend ucuna doğrudan HTTP ile gerçek-örüntülü veri
  gönderilerek test edildi; `pdf-text.test.js`/`pdf-table.test.js` zaten gerçek dosyalarla doğrulanmıştı).

#### Tesseract OCR entegrasyonu — GERÇEK taranmış PDF ile test edildi (2026-11-17, kullanıcı isteği: "Tesseract OCR entegrasyonu yapıp test etsene attığım pdf ile")

Tesseract 5.5.3 bu makineye **winget ile kuruldu** (`tesseract-ocr.tesseract`, Türkçe dil paketi `tur.traineddata`
dahil geldi — şans eseri, installer'a gömülürken bu paket AYRICA eklenmeli, bkz. aşağıdaki "Henüz yapılmayan").
Gerçek test verisi: kullanıcının verdiği **taranmış** örnek (`2189_001.pdf`, Ayvaz/Canon fotokopi, §6 "PDF metin
okuma" tablosundaki 4. satır — `pdf-text.js`'in `unreadable:'scanned'` döndürdüğü tek dosya).

- **GERÇEK bulgu, ilk tahmin YANLIŞTI:** CLAUDE.md'nin önceki hâli "görüntü PDF'ten zaten çıkarılabilir — DCTDecode
  = JPEG, ek çözme gerekmez" diyordu. Gerçek dosyanın ham baytları incelenince bu tarayıcının **MRC (mixed raster
  content) — iki katmanlı** sıkıştırma kullandığı görüldü: düşük çözünürlüklü (1240×1753, ~150 dpi A4) griton bir
  **"arka plan" JPEG'i** (`[/FlateDecode /DCTDecode]` — JPEG baytı AYRICA deflate'lenmiş) VE yüksek çözünürlüklü
  (ör. 2096×3152, ~300 dpi) keskin, bilevel bir **CCITT Group4 (`/K -1`) "metin" katmanı**. JPEG katmanını OCR
  etmek SAÇMA SAPAN metin verdi (`sayfa0.jpg`'i görsel olarak incelemekle doğrulandı: metin neredeyse SEÇİLEMEYECEK
  kadar soluk/bulanık — MRC'nin arka plan katmanı böyle tasarlanır, gerçek metin ayrı katmandan gelir).
- **`backend/planning/pdf-text.js`:** `extractDctImage` (DCT/Flate+DCT, önceki tur) yanına `extractCcittImage`
  (yalnız Group4, `/K<0`; `BlackIs1` DecodeParms'tan okunur) eklendi; `extractScanImage` ikisinin ALAN olarak
  BÜYÜĞÜNÜ seçer (gerçek 4 sayfanın hepsinde CCITT adayı DCT'den büyük çıktı — bu seçim kuralı doğru çalıştı).
  Sayfa nesnesi artık `image: {bytes, width, height, format:('ccitt-g4'|'jpeg'), blackIs1}` döner.
- **`backend/planning/ocr.js` (yeni):** `tesseractBin()` (env `TESSERACT_BIN` → bilinen Windows kurulum yerleri →
  PATH; installer henüz gömmüyor), `tesseractAvailable()`, `wrapCcittAsTiff(bytes,width,height,{blackIs1})` (CCITT
  bit akışını KENDİMİZ ÇÖZMEYİZ — minimal bir TIFF başlığı/IFD'si sarılır, Tesseract'ın kendi kütüphanesi
  (Leptonica) G4'ü okur), `ocrPage(image, mediaBox, {run})` (`schedule.js#suggest({run})` ile AYNI enjeksiyon
  deseni — testlerde GERÇEK tesseract HİÇ çağrılmaz). `--psm 1` (otomatik sayfa bölümleme + **YÖN TESPİTİ**,
  `osd.traineddata`) kullanılır: gerçek PDF'in bir sayfasındaki arka plan görüntüsü 90° döndürülmüş çıktı
  (muhtemelen yatay bir teknik resim sayfasının dikey konteynerde saklanması), OSD bunu kendiliğinden düzeltti.
- **GERÇEK SONUÇ (4 sayfa, hepsi okunur çıktı verdi):** OCR gerçek, doğru Türkçe/İngilizce metin üretti — "Sipariş
  No SAS0249226", "Sipariş Tarihi 16.11.2026", ürün/müşteri kodu "6018322306104" (bir fiyat teklifi e-postasının
  içeriği; aynı kod sonradan tabloya da doğru şekilde `code` alanı olarak düştü, aşağıya bakın), bir teknik resim
  sayfasında "RING DN16", "CW614N/CW617N", "9,5gr", "601.832.230.6104" gibi tamamen doğru alanlar. Sayfalardan biri
  (boş bir teklif FORMU şablonu, hiç veri girilmemiş) beklenen şekilde boş çıktı — bu bir OCR hatası değil, kaynak
  sayfanın kendisi gerçekten boş.
- **İKİ GERÇEK HATA bulunup düzeltildi (gerçek veri + kendi testleriyle, commit'ten önce):**
  1. **`wrapCcittAsTiff`'te siyah/beyaz TERS yazılmıştı:** kod `blackIs1 ? 1 : 0` yazıyordu, ama PDF'in `BlackIs1`
     varsayılanı (false, yani örnek değeri 0 = siyah) TIFF'in `PhotometricInterpretation=1` (BlackIsZero) demek —
     kodun doğrusu `blackIs1 ? 0 : 1`. Yanlış hâli de GERÇEK veride tesadüfen okunaklı metin üretiyordu (bu yüzden
     yalnız gerçek dosyayla denemek yetmezdi) — kendi yazdığım `ocr.test.js` birim testi (`wrapCcittAsTiff` IFD
     baytlarını elle çözüp `PhotometricInterpretation` etiketini doğrudan kontrol eden) hatayı doğru yakaladı.
  2. **`pdf-table.js#matchesInLine` OCR'ın KELİME KUTULARINI tanımıyordu, İKİ AŞAMADA düzeltildi:** OCR "ÜRÜN KODU"
     gibi bir başlığı "ÜRÜN" ve "KODU" diye AYRI hücrelere böler (dijital PDF'te genelde TEK hücre/`Tj`); eski
     kod her hücreyi TEK BAŞINA kontrol ettiği için böyle bölünmüş başlıkları hiç tanımıyordu.
     - **İlk düzeltme (ardışık 1-3 hücreyi birleştirip dene) YANLIŞ TASARLANMIŞTI ve mevcut dijital-PDF testlerini
       BOZDU** (gerçek regresyon, `npm test` ile hemen yakalandı): "ÜRÜN KODU" (tam, tek hücre, doğru eşleşiyor)
       ile bitişiğindeki "ÜRÜN ADI" (tam, tek hücre, O DA doğru eşleşiyor) hücrelerini pencereyle BİRLEŞTİRİNCE
       "URUNKODU**URUNADI**" oluşuyordu ve bu, 'description' anahtar kelimesini YANLIŞ x'te (ilk hücrenin x'i)
       bir daha eşleyip gerçek sütun sınırını BOZUYORDU (minimum-x kuralı yanlış, daha soldaki x'i kazanıyordu).
     - **Doğru çözüm: satır SOLDAN SAĞA, AÇGÖZLÜ ve ÇAKIŞMASIZ taranır** — her konumda ÖNCE genişlik 1 (tüm
       anahtar kelimeler, zayıf dahil — ESKİ davranışla BİREBİR) denenir, eşleşmezse genişlik 2 sonra 3 (yalnız
       GÜÇLÜ anahtar kelimeler); bir eşleşme bulununca o KADAR HÜCRE TÜKETİLİR, arama ORADAN devam eder. Bu hem
       OCR'ın bölünmüş başlıklarını ("ÜRÜN"+"KODU" → `code`) doğru yakalar HEM dijital PDF'in zaten-tam
       hücrelerini (tek başına genişlik-1'de hemen eşleştiği için) ASLA bir sonrakiyle birleştirmeye ÇALIŞMAZ —
       kök neden (çakışan/tüketilmeyen pencereler) düzeltildi, yama/özel durum eklenmedi.
     - Zayıf anahtar kelimeler ("NO", "BR", "PBR") yalnız genişlik-1'de arandığı için (ESKİ davranış) çok hücreli
       pencerede HİÇ YOK — iki bitişik hücrenin tesadüfi sınırında kısa bir alt dizge oluşsa bile (ör. "FOOB"+
       "RISKET" → "BR" içerir) YANLIŞLIKLA eşleşmez; testle doğrulandı.
     - **Gerçek veride doğrulandı:** düzeltmeden sonra gerçek OCR çıktısındaki "Sipariş" + "No" (ayrı hücreler)
       `custOrderNo`'nun GÜÇLÜ anahtar kelimesi "SIPARISNO" ile doğru eşleşti (`headerFields.custOrderNo` gerçek
       çalıştırmada göründü) — sentetik testler değil, gerçek dosyanın kendisi bu düzeltmeyi doğruladı.
- **Testler:** `ocr.test.js` (12, yeni: TSV→runs saf dönüşüm, `tesseractAvailable`, `ocrPage` uçtan uca sahte
  süreçle — jpeg VE ccitt-g4 ikisi de —, `wrapCcittAsTiff`'in TIFF baytlarını elle doğrulayan 2 test) ·
  `pdf-text.test.js` (+4: DCT görüntü çıkarımı, CCITT'siz/parametresiz durum, CCITT Group4 doğru çıkarım,
  CCITT+DCT birlikte varsa büyük alanlı CCITT'in seçilmesi) · `pdf-table.test.js` (+2: OCR kelime-kutusu bölünmüş
  başlık, zayıf anahtar kelimenin pencerede YANLIŞLIKLA genişlememesi). `npm test` **813/813 yeşil**.
- **Tesseract installer'a GÖMÜLDÜ (2026-11-19, v1.0.9):** `build-installer.ps1` `tesseract.exe` + PE-bağımlı 33 DLL + `tur`/`eng`/`osd.traineddata` + `configs` ile `runtime\tesseract\` altına gömer (`ocr.js` gömülü yolu `KNOWN_BINS`'ten önce seçer ve `TESSDATA_PREFIX`'i sabitler); duman testli + `payload`'tan gerçek taranmış `2189_001.pdf` ile doğrulandı.
- **Henüz yapılmayan:** OCR'dan gelen DÜŞÜK güvenilirlikli (örn. tamamen boş/anlamsız) bir satırın kullanıcıya AYRICA işaretlenmesi
  (şimdilik yalnız "N sayfa OCR ile okundu, elle kontrol edin" genel uyarısı var); gerçek bir veri satırının
  (yalnız başlığın değil) uçtan uca onay ekranına kadar gerçek OCR çıktısıyla denenmesi (bu turda gerçek dosyanın
  SIPARIŞ TABLOSU sayfası boş bir şablon çıktı, gerçek dolu bir sipariş tablosu sayfasıyla henüz denenmedi).

**Mikro'ya YENİ sipariş yazmak — GERÇEK YAZMA BAŞARILI (2026-11-18, aynı gün içinde: önce "deneme" kararı, sonra
kullanıcı eski bir gerçek siparişi (SAS0003812, HAVANA SAN. VE TİC. A.Ş., 19.10.2026) "yeni sipariş gibi düşünüp"
test etmeyi istedi, "evet gönder" ile açıkça onayladı):** `backend/planning/mikro-order.js` (`MikroOrders` sınıfı) —
`mikro-stock.js`'teki `previewX`/`send` deseninin AYNISI: `previewCreateOrder` gövdeyi KURAR/DOĞRULAR, `send()`
yalnız `MIKRO_WRITE_ENABLED=1` iken gerçekten gönderir (kapalıyken 409 `mikro-write-disabled`). **GERÇEK DENEME
SONUCU: İLK denemede `StatusCode:200, IsError:false` — 4 satırlı TEK evrak (SPR-755) başarıyla oluştu, salt okuma
ile birebir doğrulandı** (bkz. aşağıdaki "GERÇEK İLK YAZMA DENEMESİ" bölümü). `MIKRO_WRITE_ENABLED` gerçek
kurulumda/sunucu config'inde HÂLÂ hiç değişmedi — deneme tek seferlik bir betikle (`writeEnabled: () => true`
doğrudan enjekte edilerek) yapıldı, tıpkı önceki Mikro yazma keşiflerinde olduğu gibi (bkz. §6 "G aşaması").
- **Uç bulundu, resmi dokümantasyondan:** `apidocs.mikro.com.tr/apis/siparis` kategorisinde **`SiparisKaydetV2`**
  (kardeşleri `SiparisDuzeltV2`/`SiparisSilV2`/`SiparisGuidSilV2`, bu turda kullanılmadı). Ham `.md`'den (curl ile,
  WebFetch'in AI özetlemesi OLMADAN — önceki `DahiliStokHareketKaydetV2` dersiyle AYNI yöntem): gövde
  `DahiliStokHareketKaydetV2`/`StokKaydetV2` ile AYNI yapıda — `evraklar` `Mikro` bloğunun İÇİNDE (`nestInMikro:true`),
  `evrak_aciklamalari` evrak düzeyinde, satır alanları (`sip_*`) `satirlar[]` içinde.
- **`SIPARISLER`'in resmi alan referansı** (`apidocs.mikro.com.tr/tablo-alan-adlari/siparisler`, Tablo No 21) + **GERÇEK
  2540 müşteri siparişinin SALT OKUMA ile incelenmesi** (`SqlVeriOkuV2`, hiçbir şey yazılmadı) şunları **2540/2540
  satırda İSTİSNASIZ AYNI, GÜVENİLİR SABİT** kıldı: `sip_tip='0'` (Talep), `sip_cins='0'` (Normal Sipariş),
  `sip_depono=1` (MERKEZ DEPO), `sip_birim_pntr='1'`, `sip_vergi_pntr='4'`, `sip_vergisiz_fl=false`, `sip_doviz_cinsi='0'`.
  `sip_b_fiyat`/`sip_tutar`: çoğu gerçek satırda dolu (ör. 31,99 × 200 = 6398) ama EN AZ bir gerçek siparişte
  (SR004/005.019, aynı evrak sırası) ikisi de 0 — yani **0 Mikro'da KABUL EDİLEN bir değer** (fiyat bilinmiyorsa 0
  gönderilir, tahmin YAZILMAZ — PDF'ten fiyat şu an zaten HİÇ ÇIKARILMIYOR, bkz. aşağı).
- **`sip_evrakno_seri`/`sip_evrakno_sira` — DÜZELTME (aynı gün, kullanıcı gerçek Mikro ekranını canlı doldururken
  anlattı):** önce "hiç gönderilmiyor, otomatik numaralanır umuluyor" tasarımıydı; ama kullanıcı "SPR evrak no yanındaki
  +1 increment olarak gidiyor, son sipariş 755 ise yenisi 756 oluyor" dedi — yani ofisin kendi ekranı "Yeni" denince
  `MAX(sira)+1`'i KENDİSİ hesaplayıp öneriyor (API'nin boş bırakılınca otomatik numaralayacağının kanıtı değildi, yalnız
  masaüstü istemcinin kolaylığıydı). `nextOrderDocNo()` eklendi: AYNI hesabı biz de yapıp `sip_evrakno_seri='SPR'`/
  `sip_evrakno_sira=<MAX+1>` AÇIKÇA gönderiyoruz artık — ofisin elle yaptığının birebir aynısı, tahmin değil. **Hâlâ EN
  BELİRSİZ alan budur** (API'nin bu sırayı kabul edip etmeyeceği, çakışma durumunda ne olacağı — yarının asıl sınavı).
- **`sip_opno` (Ödeme Planı No) — YENİ bulgu (aynı ekran gösteriminden):** kullanıcı "ödeme planını da seçilmeli,
  sipariş açılırken yönetici seçiyor" dedi; salt okuma ile çapraz kontrol edince `CARI_HESAPLAR.cari_odemeplan_no`
  (resmi alan: Tablo No 20, "Ödeme Plan No") ile gerçek siparişlerdeki `sip_opno` **3 farklı müşteride BİREBİR AYNI**
  çıktı (Ayvaz `-90`/`-90`, Berg Metal `-30`/`-30`, Klinger `0`/`0`) — yani ekranda "seçiliyor" görünen bu alan aslında
  müşteri kartından OTOMATİK geliyor (yönetici yalnızca onaylıyor/değiştiriyor, baştan seçmiyor). `odemePlanOf(customerCode)`
  eklendi, `sip_opno`'ya doğrudan kopyalanıyor — tahmin değil.
- **`sip_harekettipi='0'` (Stok) eklendi:** resmi listede 0:Stok 1:Hizmet 2:Gider 3:Demirbaş; 2540/2540 gerçek siparişte
  İSTİSNASIZ "0" (ekranda da satır "Cinsi" sütunu hep "Stok" — kullanıcının ekran görüntüsünde görüldü) — yeni sabit.
- **MÜŞTERİ KODU — PDF'teki şirket adından DEĞİL, ÜRÜNÜN KENDİ SİPARİŞ GEÇMİŞİNDEN çözülür** (`resolveCustomerForStock`,
  bu turda bulunan asıl tasarım kararı): PDF'teki serbest metin müşteri adını (ör. "Ayvaz") `CARI_HESAPLAR`'da aramak
  BELİRSİZ — gerçek veride "AYVAZ ENDÜSTRİYEL ÜRÜNLER SAN. VE TİC.A.Ş.", "HACI AYVAZ ENDÜSTRİYEL MAMÜLLER SANAYİ VE
  TİCARET A.Ş.", "AYVAZ N LTD." üçü de AYRI, gerçek müşteri. Ama Alen'in kendi ürün kodu zaten müşteriye özeldir (bkz.
  `sample-customer-groups.js`) — bu yüzden eşleşen Alen stok koduyla `SIPARISLER`'de GEÇMİŞTE sipariş veren müşteri
  aranır (`SELECT TOP 1 ... ORDER BY sip_tarih DESC`), ad eşleştirmesinden ÇOK daha güvenilir. **Gerçek örnek, tarayıcıda
  canlı Mikro'ya karşı doğrulandı:** SR018.002 → her zaman `120.10.0002`, HACI AYVAZ. Geçmişi hiç olmayan (ilk kez
  sipariş edilen) bir ürün için `searchCustomers` ile `CARI_HESAPLAR`'da canlı arama (ELLE seçim) — bu da tarayıcıda
  gerçek Mikro'ya karşı denendi ("Berg" araması → gerçek `320.10.0150`/`120.10.0013` BERG METAL kayıtları).
- **Fiyat şu an `incoming-orders.js`/`pdf-table.js` tarafında HİÇ ÇIKARILMIYOR** (yalnız kod/açıklama/adet/tarih sütunları
  var, `HEADER_KEYWORDS`'te fiyat yok) — `previewCreateOrder`'ın `unitPriceValue` parametresi bu yüzden şimdilik hep
  boş/0 gelecek; PDF'ten fiyat çıkarmak AYRI, henüz yapılmamış bir iş.
- **Entegrasyon:** `planning.js`'e `this.mikroOrders` eklendi (`this.mikro.client`'ı `mikroStock` ile PAYLAŞIR, ikinci bir
  istemci YARATILMADI). `routes.js`'e `GET /api/planning/incoming-orders/mikro/customers` (arama) ·
  `GET .../lines/:id/mikro-customer` (otomatik çözümleme) · `POST .../lines/:id/mikro-preview|mikro-send` — hepsi
  **KAYITSIZ bırakıldı** (`material/mikro/transfer-*` ile AYNI karar: yalnız admin, `policy.js`'e hiç eklenmedi).
  `incoming-orders.js`'e tek satırlık `getLine(id)` eklendi (batch'in tamamını çekmeden). `dashboard/planning-incoming-orders.js`:
  onaylanmış satırda artık **"Mikro'ya gönder…"** düğmesi — müşteri otomatik/elle çözülür, birim fiyat/not isteğe
  bağlı, "Önizle" ile gövde (`code-view`, `planning-material.js`'teki AYNI CSS sınıfı — yeni CSS İCAT EDİLMEDİ) ve
  yazma açık/kapalı bilgisi gösterilir, "Mikro'ya gönder" denenir (kapalıyken her zaman 409, UI'da düzgün gösterilir).
- **Dışa aktarılan paylaşım:** `mikro-stock.js`'teki `likeTermForMikro` (SQL enjeksiyon/joker karakter temizleme)
  artık `export` edilip `mikro-order.js`'te AYNEN kullanılıyor — ikinci bir kopya YAZILMADI.
- **Testler:** `backend/planning/mikro-order.test.js` (16: önizleme alan doğrulaması — sabitler `sip_harekettipi` dahil,
  fiyat hesabı, evrak seri/sıra + ödeme planı verilmezse hiç gönderilmemesi/verilince doğru gönderilmesi, doğrulama
  hataları —, `resolveCustomerForStock`/`searchCustomers`/`odemePlanOf`/`nextOrderDocNo` SQL kurulumu + SQL enjeksiyon
  temizliği + uç durumlar (kart/sipariş yok, boş seri), `send`'in yazma kapalıyken ASLA `client.call` çağırmaması,
  HTTP uçtan uca — onaylanmamış satırda 409 `not-approved`, onaylı satırda otomatik müşteri + ödeme planı + evrak
  sırası çözümleme + önizleme + kapalıyken 409). `npm test` **852/852 yeşil**.
- **Tarayıcıda VE doğrudan uçla İKİ KEZ GERÇEK Mikro'ya karşı (salt okuma) uçtan uca denendi** (izole bir scratch
  `planlama.db`'ye karşı, gerçek `data/planlama.db`'ye HİÇ DOKUNULMADI; gerçek MikroAPI kimlik bilgileriyle ama
  `MIKRO_WRITE_ENABLED` hiç verilmeden): sentetik bir e-posta tablosu (SR018.002, müşteri kodu 140100109, 50 adet)
  içeri alındı → onaylandı → "Mikro'ya gönder…" → müşteri GERÇEKTEN `120.10.0002 HACI AYVAZ ENDÜSTRİYEL MAMÜLLER
  SANAYİ VE TİCARET A.Ş.` olarak otomatik çözüldü (SR018.002'nin gerçek sipariş geçmişinden) → "Önizle" doğru gövdeyi
  gösterdi → "Mikro'ya gönder" beklendiği gibi `mikro-write-disabled` 409'u ile reddedildi (hiçbir şey yazılmadı, salt
  okuma ile de doğrulandı) → "Değiştir…" ile elle müşteri araması da ("Berg" → gerçek 2 Berg Metal kaydı) doğru
  çalıştı. **İKİNCİ turda** (`sip_opno`/evrak sırası eklendikten sonra) doğrudan uca tekrar denendi: gövde
  `sip_opno:-90, sip_evrakno_seri:"SPR", sip_evrakno_sira:755` döndü — **755, kullanıcının o anda kendi Mikro
  ekranında canlı doldurduğu GERÇEK evrak numarasıyla birebir aynı çıktı** (ekran görüntüsünde görülen sipariş).
- **GERÇEK İLK YAZMA DENEMESİ — BAŞARILI (2026-11-18, aynı gün, kullanıcı "evet gönder" ile onayladı):** test için
  kullanıcının kendi Downloads'undaki GERÇEK bir eski sipariş PDF'i seçildi (`SAS0003812 ALEN OTOMAT.pdf`, HAVANA
  SAN. VE TİC. A.Ş.'den, 19.10.2026, 4 kalem: GVA-16 YATAK ×3 ölçü + HİDRANT SIZDIRMAZLIK SOMUNU). **Bu PDF'in metni
  karakter karakter ayrı hücreler halinde çıktı** ("S|a|t|ı|n|a|l|m|a" — bu üreticinin PDF'i her harfi ayrı `Tj` ile
  yazıyor) — `pdf-table.js`'in `MAX_HEADER_WINDOW=3` penceresi bunu YAKALAYAMADI, `extractOrderTable` **hiçbir tablo
  bulamadı** (0 taslak satır). Yani bu PDF, bugünkü "Yeni siparişler" ekranından OTOMATİK geçemiyor — **ayrı, henüz
  yapılmamış bir düzeltme gerekiyor** (bkz. §10 "Sıradaki işler").
  - **Bu yüzden PDF yükleme adımı ATLANDI**, içerik ELLE okunup (ham karakter satırları tek tek birleştirilerek)
    doğru çıkarıldığı gerçek `data/planlama.db`'ye (salt okuma) karşı müşteri kodlarının ürün kartlarıyla eşleştiği
    doğrulandı: `603702100026→SR009.007`, `603705000146→SR001.007`, `603705000148→SR002.007`, `603705000150→SR003.007`
    (hepsi müşteri grubu "007" = HAVANA, `sample-customer-groups.js`'teki gruplamayla tutarlı).
  - **`previewCreateOrder` TEK satırdan ÇOK satıra genişletildi** (kullanıcı isteği: "bir siparişte birden fazla
    ürün yazabiliyor olmalı"): imza artık `{customerCode, items: [{stockCode, qty, dueDateMs?, unitPriceValue?}],
    custOrderNo?, orderDateMs?, note?, odemePlanNo?, docSeri?, docSira?}` — evrak düzeyi alanlar (müşteri/tarih/
    ödeme planı/evrak sırası/müşteri sipariş no) TÜM kalemlerde AYNI, yalnız ürün/adet/fiyat/teslim tarihi kalem
    başına değişir (`wrapEvrak` artık bir satır dizisini sarmalıyor). `routes.js`'teki tek-satır çağrısı
    `items:[{...}]` (tek elemanlı dizi) olarak güncellendi — davranış DEĞİŞMEDİ, yalnız şekil. 5 yeni test (toplam
    17), çok-kalemli evrakın evrak-düzeyi alanları doğru tekrarladığını PDF'teki GERÇEK tutarlarla (68.000/231.800/
    78.775/213.750) doğrulayan bir test dahil. `npm test` 853/853 yeşil.
  - **Önizleme canlı Mikro'ya karşı kuruldu** (müşteri `resolveCustomerForStock('SR009.007')` → `120.10.0007 HA VANA
    SAN. VE TİC.A.Ş.` — PDF'teki firmayla birebir; `odemePlanOf` → `-90`, PDF'teki "90 Gün Vadeli Havale" ile tutarlı;
    `nextOrderDocNo` → `SPR-755`), kullanıcıya TAM gövde + toplam (592.325 TL, PDF'teki "KDV Hariç Toplam" ile
    kuruşuna kadar aynı) gösterildi, **"evet gönder" onayı alındıktan SONRA** `MIKRO_WRITE_ENABLED` yalnız o tek
    seferlik betik için açılıp `send()` çağrıldı.
  - **SONUÇ: `StatusCode:200, IsError:false`, İLK denemede** — 4 ayrı GUID (`264E1616…`/`2C4E1616…`/`324E1616…`/
    `384E1616…`), hepsi `sip_evrakno_seri='SPR', sip_evrakno_sira=755` altında. Salt okuma ile TAM doğrulandı: 4 satır,
    `sip_satirno` Mikro tarafından 0/1/2/3 olarak OTOMATİK atanmış (biz hiç göndermedik — API bunu dizideki sıraya
    göre kendisi veriyor), tüm alanlar (stok kodu, müşteri, miktar, fiyat, tutar, opno, evrak no, teslim tarihi)
    gönderdiğimizle BİREBİR, toplam 592.325 TL. **Bu, hem "evrak sırasını biz hesaplayıp gönderebiliyor muyuz"
    sorusunu (EN BELİRSİZ alandı) hem "tek evrakta birden çok kalem" sorusunu olumlu yanıtladı.**
  - **`evrak_aciklamalari` ile gönderilen not, düz `sip_aciklama` kolonunda GÖRÜNMEDİ** (boş döndü) — muhtemelen ayrı
    bir açıklama tablosuna gidiyor, bu turda daha ileri araştırılmadı (test kaydı zaten silinecek, önemli değildi).
  - **TEMİZLİK GEREKİYOR — bu GERÇEK bir sipariş, kalıcı:** kullanıcı "sonra sileriz" dedi; `SiparisSilV2`/
    `SiparisGuidSilV2` (kardeş uçlar, bulundu ama bu turda HİÇ araştırılmadı/kullanılmadı) ile silinebilir ya da
    kullanıcı kendi Mikro ekranından elle silebilir — **SPR-755, HA VANA (120.10.0007), 4 satır, yukarıdaki GUID'ler**
    ile bulunabilir. **2026-11-19'da kullanıcı tarafından Mikro'dan SİLİNDİ** (salt okuma ile de doğrulandı: aynı gün
    SPR-755 numarası — HAVANA kaydı silinince serbest kaldığı için — AŞAĞIDAKİ gerçek Konveyör siparişine yeniden
    verildi; iki ayrı gerçek sipariş AYNI numarayı farklı zamanlarda taşıdı, çakışma değil).

**"Hepsi TEK siparişte Mikro'ya gönder" — çok kalemli taslak toplu gönderme + İKİNCİ GERÇEK YAZMA (2026-11-19, kullanıcı isteği):**
yukarıdaki HAVANA testi `previewCreateOrder`'ın çok-kalemli (`items[]`) kapasitesini kanıtlamıştı ama bu kapasite yalnız
TEK SATIRLIK bir taslak satırına (`lines/:id/mikro-*`) açıktı — bir PDF'te birden çok onaylı satır olduğunda her biri
AYRI bir evrak olarak gönderiliyordu. Kullanıcı gerçek bir Konveyör sipariş PDF'ini (`4100018539.PDF`, bu makinenin
`Downloads` klasöründen) "Yeni siparişler" ekranından işletirken fark etti: *"şimdi bunların hepsi tek sipariş içinde
ya tek bir siparişte mikroya yaz bunları"*.
- **Backend:** `IncomingOrders.approvedLinesForOrder(batchId)` (yeni, `incoming-orders.js`) — bir taslağın TÜM
  `onaylandi` satırlarını döner; hiç onaylı satır yoksa 400 `no-lines`, onaylı bir satır ürüne eşli DEĞİLSE (normal
  akışta imkansız — `approveLine` zaten ürünsüz onaya izin vermiyor, yalnız savunma amaçlı) 400 `no-product`.
  `routes.js`'e üç yeni, **kayıtsız bırakılan** (satır-bazlı `mikro-*` uçlarıyla AYNI karar: yalnız admin) uç:
  `GET /api/planning/incoming-orders/:id/mikro-customer` (ilk onaylı satırın ürününden müşteri çözer) ve
  `POST .../:id/mikro-preview|mikro-send` — `previewCreateOrder`'ı TEK çağrıda, taslağın TÜM onaylı satırlarını
  `items[]` olarak vererek çağırır (evrak düzeyi alanlar — müşteri/ödeme planı/evrak sırası — TEK SEFER hesaplanır,
  tüm kalemlerde aynı). **Müşteri birden çok satırdan FARKLI müşteriye çıkarsa** (aynı PDF'te iki farklı müşteri
  beklenmez ama veri bütünlüğü için denetlenir) `customerCode` elle verilmedikçe 409 `multiple-customers` ile
  reddedilir — sessizce birini seçip yanlış müşteriye yazmaz.
- **Dashboard:** `dashboard/planning-incoming-orders.js` — taslak penceresinde en az bir onaylı satır varken
  **"Onaylı N satırı TEK siparişte Mikro'ya gönder…"** düğmesi; `openBatchMikroSendDialog` (satır-bazlı
  `openMikroSendDialog`'un batch sürümü — fiyat alanı YOK, her satır kendi onaylanmış fiyatını taşır, yalnız
  LİSTELENİR) + paylaşılan `openCustomerPicker(onPick)` (önceden `openMikroSendDialog`'un içine gömülüydü, buraya da
  lazım olunca top-level'a çıkarıldı, ikinci bir kopya YAZILMADI).
- **Testler:** `backend/planning/incoming-orders.test.js`'e 2 (`approvedLinesForOrder`: başarı + yalnız-onaylı-satırlar
  filtresi, savunma amaçlı `no-product` dalı) · `backend/planning/mikro-order.test.js`'e 2 HTTP testi (gerçekçi 2-kalemli
  taslak → tek evrak + `no-lines`/409; farklı müşteriye çıkan 2 satır → 409 `multiple-customers`, elle `customerCode`
  verilince kabul) · `backend/auth/policy.test.js`'e **incoming-orders için DAHA ÖNCE HİÇ OLMAYAN** bir ekran testi
  (bu eksiklik bu turda fark edilip kapatıldı: hem eski satır-bazlı hem yeni batch-bazlı `mikro-*` uçlarının admin'e
  düştüğü doğrulandı). `npm test` 876/876 yeşil.
- **GERÇEK YAZMA — İKİNCİ KEZ BAŞARILI, gerçek "Yeni siparişler" ekranından, GERÇEK UI AKIŞIYLA (bu kez elle betikle
  DEĞİL):** bu makinenin kendi `data/planlama.db`'si + gerçek Mikro okuma kimlik bilgileriyle (`.claude/mikro.env`)
  gerçek backend açıldı (yazma KAPALI varsayılan); `4100018539.PDF` (Konveyör, 11 satır) yüklendi, **10/11 satır
  otomatik eşleşip tarayıcıdan tek tek onaylandı** (1 satır — "1050600045 1235-672" — hiçbir ürün kartına eşlenemedi,
  bilerek onaylanmadı, kullanıcının karar vermesi bekleniyor). Yeni "Onaylı 10 satırı TEK siparişte Mikro'ya gönder…"
  ile önizleme: **TEK evrak, 10 kalem, müşteri `120.10.0011 KONVEYÖR BEYAZ EŞYA VE OTOMOTİV SANAYİ TİCARET A.Ş.`
  (10 satırın hepsinden AYNI şekilde çözüldü), `sip_opno=-30`, `sip_evrakno_seri='SPR'/sira=755`, toplam 448.308 TL**
  (10 satırın `sip_tutar` toplamı). Kullanıcı önizlemeyi (ve "yazma KAPALI" banner'ını) gördükten sonra **"dene" dedi**
  → sunucu `MIKRO_WRITE_ENABLED=1` ile yeniden başlatıldı (yalnız bu tek seferlik oturum için, gerçek kurulumun/Setup'ın
  config'i hiç değişmedi) → "Önizle" **"Mikro'ya gerçek yazma AÇIK"** banner'ını gösterdi → "Mikro'ya gönder" **İLK
  denemede `Gönderildi.`** döndü. **Salt okuma ile TAM doğrulandı** (`SqlVeriOkuV2`, `SIPARISLER WHERE
  sip_evrakno_seri='SPR' AND sip_evrakno_sira=755`): gerçekten **10 satır**, hepsi aynı evrak altında, her satırın
  stok kodu/miktar/fiyat/tutar/teslim tarihi önizlemeyle BİREBİR aynı. Sunucu hemen ardından yazma KAPALI olarak
  yeniden başlatıldı (güvenli varsayılana dönüldü); kullanılan geçici doğrulama betiği ve `MIKRO_WRITE_ENABLED=1`
  env dosyası oturum sonunda silindi.
  **Bu, önceki HAVANA testinden (elle, tek seferlik bir Node betiğiyle) FARKLI: bu kez GERÇEK ekran, GERÇEK buton,
  GERÇEK çok-satırlı bir PDF'ten uçtan uca.** Hâlâ açık soru: **bu gerçek Konveyör siparişi (SPR-755) kalıcı mı
  kalacak (gerçek bir müşteri PO'suna karşılık geldiği için muhtemelen EVET) yoksa test amaçlı mıydı** — HAVANA'nın
  aksine kullanıcıya henüz "sileceğiz" denmedi, **bu karar kullanıcıya bırakıldı, bir sonraki oturum bunu sormalı/
  hatırlamalı.** Row 1 (eşleşmeyen satır) hâlâ taslakta `bekliyor` durumunda, hiçbir ürüne bağlanmadı.
  **DENENMEDİ:** eşzamanlı iki "tek siparişte gönder" çağrısının `nextOrderDocNo()`'nun MAX+1 okumasında yarışması;
  çok daha büyük (50+) kalemli tek bir evrakın API tarafında bir üst sınırı olup olmadığı.

**ÜÇ GERÇEK BULGU + DÜZELTME, aynı Konveyör siparişi üzerinden (2026-11-19, kullanıcı fabrika PC'sinden — 192.168.1.50 —
"Siparişler" ekranına bakarken fark etti):**

1. **GERÇEK KEŞİF — bu Konveyör siparişi (4100018539.PDF) ZATEN Mikro'daydı, bizim SPR-755 BİR DUPLİKASYONDU:**
   salt okuma ile `SPR-747` (11.11.2026, 11 satır, `sip_belgeno='4100018539'`) bulundu — PDF'teki TÜM 11 kalemi
   (satır 1'deki daha önce "eşleşmedi" denen `SR132.011` dahil!) zaten içeriyordu. PDF'in kendi başlığında
   **"Revizyon No: 01"** de var — bazı adetler (SR098.011: 1000↔2291, SR091.011: 500↔600, satır 1: 280↔290)
   SPR-747'den farklı çıktı, yani bu belge muhtemelen SPR-747'nin bir SONRAKİ REVİZYONU, "yeni" bir sipariş değil.
   **Kullanıcı SPR-755'i (bizim yazdığımız) Mikro'dan SİLDİ** — doğru karar, ama bu bizim "Siparişler" ekranımızın
   HİÇBİR ZAMAN bunu fark edemediğini ortaya çıkardı (madde 2'ye bakın). **Ders:** bu modül şu an yalnız "yeni"/
   "revizyon" seçimini KULLANICIYA bırakıyor, var olan bir siparişle aynı PO numarasını taşıyıp taşımadığını
   KONTROL ETMİYOR — madde 3'teki belge-numarası çıkarımı (artık otomatik) ileride bu kontrolü MÜMKÜN kılar
   (aynı `custOrderNo`'ya sahip var olan bir `order_lines` kaydı aranabilir) ama bu turda BUNU YAPMADIK, yalnız
   çıkarımın kendisini ekledik.
2. **GERÇEK BUG, DÜZELTİLDİ — "Mikro'dan yenile" (sipariş senkronu) Mikro'da SİLİNEN bir siparişi SONSUZA DEK
   gösteriyordu:** `mikro.js`'nin `Mikro.refresh()`'i `keepOld: true` ile çağırıyordu — bu bayrak "Kaynak klasörü"
   (Excel) yolundan KOPYALANMIŞTI (orada haklı: kısmi bir Excel export'u gizlemeyi önler), ama `SIPARIS_SQL`'in
   kendisi tarih/LIMIT filtresi TAŞIMIYOR (tam döküm) — yani bu ihtiyat MikroAPI yolunda YANLIŞ TRANSFER EDİLMİŞTİ.
   Sonuç: `markStale()` hiç çalışmıyordu, silinen bir evrak (SPR-755) "Siparişler" listesinde kalıcı kalıyordu.
   **Düzeltme:** `mikro.js` artık `keepOld: false` geçiyor; `planning-db.js#markStale` (zaten vardı, SATIRLARI
   SİLMEZ, yalnız `stale=1` işaretler — ileride iş emirleri bunlara bağlı kalabilsin) artık GERÇEKTEN çalışıyor.
   Görünürlük için `sources.js`'in paylaşılan `emptyTotals`/`accumulate`'ine `lines.removed` sayacı eklendi (Excel
   yolunda hep 0 kalır — "tam döküm" işaretlenmedikçe `keepOld:true` hâlâ geçerli, davranış DEĞİŞMEDİ); dashboard'da
   (`planning-mikro.js`, `planning-sources.js`) "N sipariş satırı artık Mikro'da yok (silinmiş görünüyor)" satırı.
   **GERÇEK sonuç (bu makinenin `data/planlama.db`'si, ilk kez `keepOld:false` ile çalıştı):** `removed: 107` —
   bu dev makinesi daha önce hiç bu şekilde senkronize edilmediği için 107 satır birikmiş kalmıştı, hepsi doğru
   şekilde temizlendi; tarayıcıda "Siparişler" listesinde SPR-754'ten direkt SPR-753'e atladığı (SPR-755 YOK)
   görsel olarak doğrulandı. **Bu düzeltme FABRİKA PC'sine (192.168.1.50) henüz ULAŞMADI** — o makine kendi
   `backend/server.js` sürecini bu kod değişikliğiyle yeniden başlatmadıkça, kullanıcının ekranındaki iki SPR-755
   satırı (HAVANA + Konveyör, ekran görüntüsünde görülen) DÜZELMEYECEK; bir sonraki gerçek kuruluma/deploy'a dahil
   edilmeli. Testler: `backend/planning/mikro.test.js`'e 3 yeni test (önceki senkronda gelen bir siparişin SONRAKİ
   senkronda hiç gelmeyince stale işaretlenip listeden kalkması — satırlar SİLİNMEZ, yalnız gizlenir, `orderLines()`
   da `searchOrders()` gibi `stale=0` filtreler — ; hâlâ gelen bir siparişin stale işaretlenmemesi; bazı siparişler
   kalkıp bazıları kalırsa yalnız kalkanların işaretlenmesi) + `sources.test.js`/`mikro.test.js`'teki var olan
   `deepEqual` sabitleri yeni `removed:0` alanını içerecek şekilde güncellendi.
3. **GERÇEK EKSİK, TAMAMLANDI — PDF'in KENDİ sipariş numarası (müşterinin PO'su) hiç çıkarılmıyordu:** kullanıcı
   "bu pdflerde sipariş numarası var ya onu da mikroya gönderirken belge numarası kısmına yazacağız" dedi. Mikro'ya
   gönderme TARAFI (`sip_belgeno`) zaten `line.custOrderNo`'yu kullanıyordu (HAVANA testinde doğrulanmıştı) — eksik
   olan yalnızca ÇIKARIMDI: `custOrderNo` keyword'leri (`SIPARISNUMARASI`/`SIPARISNO`/`EBANUMARASI`) tablo İÇİNDEKİ
   tekrar eden bir SÜTUNU hedefliyordu, ama Konveyör'ün bu PDF'inde PO numarası tablo DIŞINDA, sayfa üst metadata
   bloğunda ("Satınalma Siparişi / Eba Numarası" etiketi) BİR KEZ yazılıyor. Yeni `extractDocOrderNo(runs)`
   (`pdf-table.js`) sayfanın TÜM satırlarını tarar (tabloyla sınırlı değil), etiketi bulunca sonraki birkaç satırda
   "6+ ardışık rakamla" eşleşen ilk değeri alır. **Gerçek belgede bulunan incelik:** `mergeCharacterCells` tarih
   (`11.11.2026`) ve PO numarasını (`4100018539 / 01`) BOŞLUKSUZ TEK hücrede birleştiriyordu (`"11.11.20264100018539
   / 01"`) — ilk denemede `^` ile BAŞTAN ankorlu bir regex bunu YAKALAYAMADI (tarih noktalarla bölündüğü için hiç
   6 rakama ulaşmıyor, ama PO'nun kendisi de dizginin BAŞINDA değil ORTASINDA kalıyordu); düzeltme iki aşamalı:
   önce "tarihin HEMEN ARDINDAN gelen 6+ rakam" (`\d{2}\.\d{2}\.\d{4}(\d{6,})`, yılın SABİT 4 haneli olması sayesinde
   aşırı açgözlü eşleşip PO'nun başından rakam çalmıyor), sonra (fuzyon hiç olmamışsa) bastan ankorsuz genel
   "herhangi bir yerde 6+ rakam" yedek yolu. `incoming-orders.js#importPdf` artık her sayfada `extractDocOrderNo`'yu
   dener (digital VE OCR runs'da), ilk bulduğu sayfa kazanır; **satırın KENDİ `custOrderNo`'su varsa (tablo içi bir
   sütundan geldiyse) dokunulmaz**, yalnız BOŞ olanlar doldurulur. **GERÇEK PDF'le doğrulandı** (`4100018539.PDF`):
   artık 11 satırın 11'i de `custOrderNo: "4100018539"` taşıyor — SPR-747'nin gerçek `sip_belgeno`'suyla BİREBİR
   aynı. Testler: `pdf-table.test.js`'e 5 yeni test (etiket+tarihle-füze değer, etiket+ayrı-hücre değer, kısa
   etiket varyantı, etiket hiç yoksa null, etiket var ama değer yoksa null — hepsi ham `runs` ile, PDF üretmeden) +
   `incoming-orders.test.js`'e 2 yeni test (boş `custOrderNo`'ları doldurma, satırın KENDİ değerini EZMEME; Türkçe
   aksanlı etiket metni BİLEREK sentetik PDF'lerde kullanılmadı — `orderPdf`/`buildPdf` içeriği Latin-1'e çevirir,
   "ı"/"ş" gerçek bir PDF'te bu yolla doğru kodlanamaz, ASCII eşdeğeri `fold()` sonrası aynı anahtar kelimeye düşer).
   `npm test` 886/886 yeşil.
4. **Yan bulgu (madde 2'nin aynı gerçek senkronunda ortaya çıktı, AYRICA düzeltilmedi, yalnız KÖK NEDENİ bulundu):**
   satır 1'in (`SR132.011`) daha önce "eşleşmedi" görünmesinin sebebi eşleme mantığında bir hata DEĞİLDİ — bu dev
   makinesinin yerel `products` tablosunda `SR132.011` kartı zaten VARDI ama `customer_code`/`name` alanları NULL'dı
   (muhtemelen bir iş emri akışından boş açılmış, hiç senkronize edilmemiş). Madde 2'deki GERÇEK senkron bunu da
   kendiliğinden düzeltti (`customer_code: "1050600045"`, `name` dolduruldu — `importSiparis`'in zaten var olan
   "Mikro ana veri kaynağı" kuralı sayesinde, yeni bir kod YAZILMADI); PDF bu düzeltmeden SONRA tekrar işlenince
   **11 satırın 11'i de (satır 1 dahil) artık `matchStatus: 'tam'`** çıktığı gerçek veriyle doğrulandı. **Fabrika
   PC'sinin kendi `data/planlama.db`'si muhtemelen zaten güncel senkronize ediliyordu — bu boşluk yalnız BU dev
   makinesine özgü olabilir**, kesin bilinmiyor.
5. **GERÇEK EKSİK, TAMAMLANDI — Ayvaz'ın "Sipariş No" etiketi hiç tanınmıyordu, KÖK NEDEN ayrıca `backend/pdf-
   merge.js`'teki daha temel bir hatayı da ortaya çıkardı (2026-12-10, kullanıcı: "Ayvaz artık taratmadan normal
   PDF olarak atacak, sistem okuyamadı; sonuçta bu sipariş numarasını da Mikro'ya yazıyorduk, o yüzden bu numara
   önemli"):** gerçek bir Ayvaz "Satınalma Belgesi.pdf" yüklenince sistem 0 satır çıkarıyordu. Kök neden
   `incoming-orders.js`'te DEĞİL, çok daha temelde — `backend/pdf-merge.js`'in paylaşılan `decodeStream()`'inde
   (PDF içeriği gösteren HER FlateDecode akışının ortak çözücüsü) bulundu: `inflateSync(data, {finishFlush:
   Z_SYNC_FLUSH})` DOĞRUDAN (gevşek modda) çağrılıyordu; bu PDF'in sayfa içerik akışı (geçerli, tam, doğru
   sonlanan bir akış; CMF baytı standart `0x78` yerine `0x58` — RFC 1950'ye göre matematiksel olarak GEÇERLİ,
   yalnız daha küçük bir pencere bildiren bir zlib başlığı) Z_SYNC_FLUSH ile zorlanınca `"invalid distance too
   far back"` ile PATLIYOR, standart (`Z_FINISH`) modda ise sorunsuz ve TAM çözülüyordu. Hata yutulup `null`
   döndüğü için sayfa "boş" sanılıyor, küçük bir logo (ayrı görüntü XObject'i) görülünce de "taranmış ama OCR
   edilemeyen görüntü" sanılıp sıfır satır üretiliyordu. **Düzeltme (`decodeStream`): önce standart `Z_FINISH`
   denenir, yalnız BAŞARISIZ olursa (gerçekten kesik bir akış) gevşek `Z_SYNC_FLUSH`'a YEDEK olarak düşülür** —
   bu, yalnız sipariş PDF'lerini değil `pdf-merge.js`'i kullanan HER şeyi (iş emri formu+teknik resim birleştirme,
   GKK damgalama) etkileyen, kök nedende yapılan bir düzeltme. **İKİNCİ, bağımsız bir eksik de aynı oturumda
   tamamlandı:** `extractDocOrderNo`'nun `DOC_ORDER_NO_KEYWORDS` listesi yalnız Konveyör/SAP'ın "Satınalma
   Siparişi / Eba Numarası" etiketini tanıyordu; Ayvaz'ın düz **"Sipariş No"** etiketi (`pdf-table.js`) hiç
   yoktu — eklendi. Ayvaz'ın yerleşimi Konveyör'den FARKLI olduğu için (etiket KENDİ hücresinde tek başına,
   değer AYNI SATIRDA hemen bitişik bir sonraki hücrede — "Sipariş No" | "SAS0250141" — Konveyör'de ise değer
   SONRAKİ bir satırda, bazen tarihle füze) `extractDocOrderNo`'ya BU yerleşimi (aynı satır, bitişik hücre) ÖNCE
   deneyen yeni bir adım eklendi, eski (sonraki satır) yol YEDEK olarak korundu. **Harf önekli değer formatı da
   ("SAS0250141" = 3 harf + 7 rakam) doğru yakalanacak şekilde genelleştirildi** — eski `/(\d{6,})/` yalnız SAF
   RAKAM arıyordu, "SAS" önekini keserdi (yanlış/eksik bir sipariş no Mikro'ya giderdi); yeni `/^[A-Z]{0,6}\d{4,}$/`
   hem harf önekli hem saf rakam değerleri doğru (kesilmeden) yakalıyor.
   - **Doğrulama:** `npm test` 1033/1033 yeşil (bir eski test, "SIPARISNO belge-düzeyi DEĞİL" varsayımıyla artık
     YANLIŞ olduğu için güncellendi; iki yeni test eklendi). Gerçek dosyayla (kullanıcının gönderdiği "Satınalma
     Belgesi.pdf") hem düşük seviyede (`extractDocOrderNo` → `"SAS0250141"`, KESİLMEDEN) hem TAM üretim yolunda
     (`incoming-orders.js#importPdf`, izole test veritabanı) doğrulandı: 20 satırın tamamına `custOrderNo:
     "SAS0250141"` doğru yansıdı. **Mevcut DÖRT eski gerçek sipariş PDF'i (Downloads'ta hâlâ duran) yeniden
     denenip REGRESYON OLMADIĞI doğrulandı:** Siamp (`docOrderNo:null`, değişmedi — bu belgede zaten yok),
     Konveyör `4100018539.PDF` (hâlâ doğru `"4100018539"`), taranmış Ayvaz `2189_001.pdf` (OCR yoluna hiç
     girmedi, etkilenmedi) — ve **HAVANA `SAS0003812 ALEN OTOMAT.pdf`'te BONUS bir düzelme**: bu belge de AYNI
     Ayvaz ailesinin "Sipariş No" etiketini kullanıyormuş, daha önce HİÇ çıkarılamayan değeri artık doğru
     `"SAS0003812"` olarak çıkıyor (önceki oturumlarda bu alan hiç denenmemiş/belgenmemişti).
   - **Sentetik bir zlib-tekrar-üretimi (gerçek PDF'in bayt dizisini TEST'E GÖMMEDEN, yalnız basit tekrarlı metinle)
     denendi ama bu spesifik zlib iç durumu (pencere boyutu + geri-başvuru mesafesi etkileşimi) yeniden
     üretilemedi** — bu yüzden `decodeStream` için KALICI bir regresyon testi eklenmedi (gerçek müşteri
     siparişinin baytlarını depoya/teste gömmek "müşteri verisi git dışı" kuralını çiğnerdi); güvence `npm
     test`'in tam takımının yeşil kalmasına ve dört gerçek dosyayla yapılan bu elle doğrulamaya dayanıyor.
   - **DENENMEDİ:** kullanıcının tarayıcıdan GERÇEKTEN bu dosyayı yükleyip onaylaması (yalnız doğrudan fonksiyon
     çağrısıyla doğrulandı); bu düzeltme henüz bir installer'a girmedi.

**Ayvaz N ayrı cari ve DÖVİZLİ sipariş (2026-12-28, kullanıcı isteği; gerçek bir Bulgaristan belgesiyle):**
Ayvaz N, Ayvaz ile AYNI ürün kartlarını (`.002`) kullanır ama AYRI caridir (irsaliyesi ayrı) ve siparişi EUR'dur;
"bu ürünü son kim aldı" kuralı onu ayıramaz. Gönderim o güne kadar her siparişi TL yazıyordu (`sip_doviz_cinsi='0'`);
salt okuma ile görüldü: Ayvaz N VE Siamp siparişleri EUR (Siamp'ın cari kartı TL yazsa da). Yanlış TL girilmiş
sipariş bulunmadı (Kasım'dan beri). Kurallar:
- **Müşteri:** taslakta elle seçilen cari (`PUT /api/planning/incoming-orders/:id`, yalnız admin) > belge Ayvaz N ise
  (Kiril unvan ya da Ayvaz + Bulgaria) cari ADIYLA > sipariş geçmişi (Türkiye Ayvaz PDF'inde Ayvaz N geçmişi sayılmaz).
- **Para birimi:** gönderme penceresinde seçilen > belgede yazan ("Total EUR") > müşterinin SON siparişinin dövizi
  (yoksa cari kartı). Belge ile müşteri uyuşmazsa 409 `currency-mismatch`. Dövizde `sip_doviz_kuru` =
  `fn_KurBul(tarih, döviz, 1)`, `sip_alt_doviz_kuru` = USD kuru (gerçek kayıtlarla birebir).
- Okuyucu İngilizce başlıkları (Description, Cost, Shipment, "Order No.", "Total EUR") tanır; bu belgede 9/9 satır,
  toplam belgeyle birebir. Gerçek Mikro'ya karşı yalnız ÖNİZLEME denendi.
- **DENENMEDİ:** dövizli siparişin gerçek gönderimi (`sip_doviz_kuru` API'den kabul ediliyor mu): ilk gönderimden
  sonra Mikro'da döviz ve kur kontrol edilmeli.

**Taslak silme ve "gönderildi" durumu (2026-12-28, kullanıcı isteği: taslaklar birikiyor, hangisi gönderildi anlaşılmıyor):** listede
taslak başına **Durum** çipi (bekliyor / onaylandı / kısmen gönderildi / gönderildi) ve ayrı "Gönderildi" sayacı; `counts.onaylandi` artık
yalnız onaylı ama GÖNDERİLMEMİŞ satırlar (`counts.gonderildi` = `mikro_sent_at` dolu). `DELETE /api/planning/incoming-orders/:id`
(`yenisiparis` yazma) taslağı satırlarıyla siler, Mikro'ya hiç yazmaz. **Gönderilmiş taslak, sipariş Mikro'da durdukça silinemez**
(409 `has-sent-lines`; salt okuma ile `sip_belgeno` + stok kodu; Mikro sorulamazsa 502, silinmez). Sipariş Mikro'dan silinmişse ya da aynı
sipariş sonradan başka bir taslaktan gönderilmişse silinebilir (kullanıcı ayrı siparişleri Mikro'dan silince taslak takılı kalıyordu). **Sınır:** "gönderildi" yalnız bu düğmeyle yapılan gönderimden bilinir; `mikro_sent_at` eklenmeden (2026-12-11) önce
gönderilen ya da Mikro'ya elle girilen taslaklar "onaylandı" görünür.
**Kısmi gönderim (aynı gün, fabrikada bulundu):** tek satır gönderilince toplu düğme kilitlenip "9 satır gönderildi" yazıyor, kalanlar
birlikte gönderilemiyordu (11 Aralık'tan beri). Artık toplu gönderim yalnız GÖNDERİLMEMİŞ onaylı satırları yeni bir evrakta yollar;
tek satır penceresi bunun ayrı bir sipariş olacağını söyler.

**Durum: DEVAM EDİYOR, ama Mikro YAZMA tarafı artık KANITLANDI** VE **HAVANA PDF'indeki karakter-karakter ayrılma
sorunu DÜZELTİLDİ** (aynı gün, kullanıcının kendi sözü uyarınca: "ondan sonra bu pdf kısmını düzeltmemiz lazım").
PDF metin okuma temeli, tablo ayrıştırma (OCR'ın kelime-kutusu bölünmüş başlıkları VE artık karakter-karakter
yazan PDF'ler dahil), müşteri eşleme, taslak veritabanı, onay ekranı, Tesseract OCR entegrasyonu, `SiparisKaydetV2`
araştırması/çok-kalemli önizleme akışı YAZILDI VE GERÇEK Mikro'ya karşı (hem salt okuma hem artık GERÇEK BİR YAZMA
ile) doğrulandı; tarayıcıda uçtan uca denendi.

**PDF karakter-karakter ayrılma düzeltmesi — `pdf-table.js` (2026-11-18):** kök neden, `pdf-text.js`'in KENDİSİNDE
değil `pdf-table.js`'in hücre birleştirme EKSİKLİĞİNDEYDİ — `groupRunsIntoLines` zaten belgeli olarak "sözcük/sütun
ayrımı YAPMAZ" (her metin gösterme komutunu AYRI bir hücre sayar); HAVANA'nın PDF'i (bu üretici her harfi ayrı bir
`Tj` ile yazıyor) bu yüzden satır başına onlarca TEK HARFLİK hücre veriyordu, `MAX_HEADER_WINDOW=3` hiçbir başlık
anahtar kelimesini (8+ harflik "AÇIKLAMA" gibi) yakalayamıyordu — `extractOrderTable` **0 satır** buluyordu.
- **Yeni `mergeCharacterCells(cells)`** (dışa aktarılır, `extractOrderTable` içinde `groupRunsIntoLines`'ın hemen
  ardından uygulanır): komşu hücreler arasındaki X boşluğunu ölçer, `CELL_BREAK_PT=24` altındaki boşluklarla komşu
  hücreleri TEK "kelime/alan" hücresinde birleştirir. Eşik, GERÇEK belgede ölçülen iki ayrı popülasyondan seçildi:
  aynı sözcük/alan İÇİ boşluk hep ≤~19pt, SÜTUNLAR ARASI boşluk hep ≥~29pt (çoğu 60-180pt) — net bir ayrım var.
  Zaten SÖZCÜK düzeyinde gelen normal PDF'lerde (Siamp/Konveyör, mevcut 6 test) bu bir NO-OP'tur (gerçek sözcükler/
  sütun etiketleri arası boşluk bundan HER ZAMAN büyüktür) — davranış DEĞİŞMEDİ, testlerle doğrulandı.
- **GERÇEK BİR HATA bulunup düzeltildi (ilk yazımda):** `mergeCharacterCells` boşluğu YANLIŞ hesaplıyordu — birleşen
  hücrenin İLK üyesinin x'ini SABİT referans alıyordu, bu da KÜMÜLATİF mesafeyi ölçüp ~5-6 harfte bir YANLIŞLIKLA
  koparıyordu (gerçek örnek: "HAVANA SANAYİ" "HAVA"+"NASA"+"NAYİ" diye üçe bölünüyordu — tutarlı küçük harf-arası
  boşluklu TEK bir sözcük olmasına rağmen). Düzeltme: ÖNCEKİ GİRDİ hücresinin x'i izlenmeli (birleşen hücrenin ilk
  üyesininki değil). 3 doğrudan `mergeCharacterCells` testi + 1 uçtan uca `extractOrderTable` testi eklendi (bu
  hatanın kendisini de doğrulayan bir regresyon testi dahil).
- **`deliveryDate` için yeni anahtar kelime `GIRISTARIHI` eklendi:** bu belgede "Beklenen" bir ÜST alt-başlık
  satırında AYRI duruyor, "Giriş Tarihi" ana başlık satırında TEK BAŞINA — `BEKLENENGIRISTARIHI` (iki ayrı satırdaki
  hücreler asla birleşmediği için) hiç eşleşmiyordu.
- **GERÇEK SONUÇ (`incoming-orders.js#importPdf`, gerçek HAVANA/SAS0003812 PDF'i, gerçek ürün kartlarıyla, scratch
  veritabanında):** `warning: null` (tablo bulundu), `customerGuess: "Ayvaz"` (doğru), **4 gerçek ürün satırının
  TAMAMI doğru Alen koduna eşlendi** (`matchStatus: "tam"`: SR003.007/SR002.007/SR001.007/SR009.007), teslim tarihi
  4'ünde de doğru çözüldü (6.11.2026 — `extractDateToken`'ın regex'i, rakamların başına bitişik başka rakamlar
  gelse bile GEÇERLİ `D.M.YYYY` alt-dizgeyi bulmakta sağlam çıktı, ayrıca doğrulandı). **5 "gürültü" satırı da
  çıktı** (malzeme-spec devam satırları gibi `matchStatus: "yok"` olan, zararsız — kullanıcı onay ekranından
  reddeder).
- **`qty` (adet) sütun bazlı bulunamıyor AMA AÇIKLAMA METNİNDEN KURTARILIYOR (düzeltildi/doğrulandı, 2026-11-18):**
  "Miktar"/"Birim"/"Birim" alt-başlıkları bu belgede birbirine ÇOK yakın (~19-21pt, `CELL_BREAK_PT`'nin altında)
  duruyor, TEK bir tanınmayan "M ktarB r m B r m " blob'una birleşiyor (bu belgede lowercase 'i' harfi bazı
  sözcüklerde — Miktar, Birim, Tarih, Vergi — ayrı, SESSİZCE boşluğa/hiçliğe düşen bir koda decode ediliyor,
  `pdf-text.js`'in font çözümündeki AYRI bir bilinmeyen; "GirişTarihi" gibi BAŞKA sözcüklerde aynı harf doğru
  çıkıyor, tutarsız — bu daha derin decode sorunu ARAŞTIRILMADI/düzeltilmedi). **Ama `incoming-orders.js#insertLine`'da
  ZATEN var olan bir kurtarma mekanizması bunu telafi ediyor:** adet sütunu bulunamadığında (`qty == null`) açıklama
  metninde `/(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?)\s*adet/i` aranır — bu belgede "GVA-16 YATAK **500,00Adet** DN50-65
  Ms58" gibi miktar AÇIKLAMANIN İÇİNDE geçiyor ("Adet" sözcüğünde 'i' yok, bu yüzden decode bozulmuyor). **Gerçek
  HAVANA/SAS0003812 PDF'iyle doğrulandı (2026-11-18):** 4 satırın 4'ünde de adet doğru çıkarıldı (500/2000/1000/1500,
  gerçek belgedeki değerlerle birebir) — bu, önceki "adet hiç çıkmıyor" notunun ARTIK GEÇERSİZ olduğunu kanıtlıyor.
- **Testler:** `pdf-table.test.js` 10 test (4 yeni: 2 doğrudan `mergeCharacterCells`, 1 Siamp/Konveyör-stili NO-OP
  regresyonu, 1 uçtan uca karakter-karakter `extractOrderTable`). `npm test` **857/857 yeşil**.
- **DENENMEDİ:** bu düzeltmenin BAŞKA karakter-karakter PDF üreten bir müşteriden gelecek farklı bir belgede de
  işe yarayıp yaramayacağı (yalnız bu TEK gerçek örnekle kalibre edildi); tarayıcıdan gerçek dosya yükleyerek
  (yalnız doğrudan API/fonksiyon çağrısıyla test edildi, diğer PDF özellikleriyle aynı bilinen sınır).

**TÜM 4 GERÇEK PDF, ÜRETİM YOLUYLA (`incoming-orders.js#importPdf`) UÇTAN UCA YENİDEN DOĞRULANDI (2026-11-18, kullanıcı
isteği: "pdf kısmında hala sıkıntı yaşıyor muyuz" — salt okuma, scratch kopya `planlama.db`'ye karşı, Mikro'ya HİÇBİR
ŞEY YAZILMADI):**
| PDF (müşteri) | Sayfa | Sonuç |
|---|---|---|
| `2611000084...` (Siamp) | 1 | 1 satır, tam eşleşti (Nİ002.001, 5000 adet, 15.11.2026) |
| `SAS0003812...` (Ayvaz/HaVana) | 1 | **4/4 satır tam eşleşti** (SR001-003.007 + SR009.007), adetler DOĞRU çıkarıldı (yukarıdaki "Adet" kurtarma mekanizması sayesinde) |
| `4100018539...` (Konveyör) | 4 | 11 satır, 10/11 tam eşleşti (1 satır gerçekten kartı olmayan bir ürün — hata değil) |
| `2189_001...` (Ayvaz, taranmış) | 4 | OCR ile 3 sayfa okundu (1 sayfa gerçekten boş bir form şablonu — OCR hatası değil), 1 gerçek satır tam eşleşti (SR070.002) |

**Sonuç: dört belgenin dördünde de artık gerçek bir "ayrıştırma sıkıntısı" YOK** — hepsi doğru müşteri tahmini,
doğru satır sayısı ve (eşleşen ürün kartı varsa) doğru Alen koduyla çıkıyor. `npm test` 857/857 yeşil (kod
değişmedi, yalnız üretim koduna karşı gerçek veriyle yeniden doğrulama). O sırada kalan tek bilinen sınır PDF'ten
FİYAT'ın hiç çıkarılmaması idi — bu, aynı gün AYNI oturumda eklendi (bkz. aşağıdaki "Fiyat çıkarma + her alan
düzenlenebilir").

**Sıradaki (§10'a da yazıldı):** SPR-755 test kaydının Mikro'dan gerçekten silinip silinmediğini doğrulamak (bir
önceki bölüme bakın), bu belgedeki 'i'-decode sorununu araştırmak (qty'yi kurtarmak için, isteğe bağlı/düşük
öncelik), Tesseract'ın installer'a gömülmesi, revizyon karşılaştırmasının gerçek bir e-posta HTML'iyle
doğrulanması, Graph API/mail bağlantısı (henüz kimlik bilgisi yok).

#### Fiyat çıkarma + her alan düzenlenebilir (2026-11-18, kullanıcı isteği: "niye fiyat çıkarılamıyor o da çıksın
ama fieldlar zaten check edilecek... her şey düzenlenebilir olsun")

Yukarıdaki 4 gerçek PDF'in GERÇEK başlık metinleri incelenerek (tahmin değil) birim fiyat sütunu bulundu:
**Siamp** "BR FİYATI"/"TOP. FİYATI", **Konveyör** "Tutar"/"Net Tutar" (bu belgede birim fiyat sütununun adı
literal olarak "Tutar"dır — "Net Tutar" asıl satır toplamıdır; `84,18 × 280 = 23.570,4` ile doğrulandı). İki
belgede de aynı hücrede HEM birim fiyat HEM satır toplamı art arda gelebiliyor (header sınırları iki ayrı sütunu
her zaman ayıramıyor) — bu yüzden `pdf-table.js`'e tek bir **`price`** alanı eklendi (`HEADER_KEYWORDS`, anahtar
kelimeler `FIYAT`/`TUTAR`), ayrı bir `lineTotal` alanı İCAT EDİLMEDİ: `extractPriceToken` (incoming-orders.js) bir
hücrenin metninden virgüllü İLK sayıyı alır — iki sayı art arda gelse de (Türkçe yazımda virgül her zaman ondalık
olduğu için) ilk eşleşme her zaman birim fiyattır.

- **SIRA KRİTİK (gerçek regresyon riski, testle doğrulandı):** `price` alanı `HEADER_KEYWORDS` dizisinde
  **`deliveryDate`'DEN SONRA** eklendi. Gerçek HAVANA/SAS0003812 belgesinde "Tutar" ve "Giriş Tarihi" başlıkları
  TEK hücrede birleşiyor ("TutarGirişTarihi") — anahtar kelime eşleştirme `matchesInLine`'ın dizi sırasına göre
  İLK bulduğu alanı seçtiği için, `price` daha ÖNCE kontrol edilseydi `deliveryDate`'in kendi anahtarı
  (`GIRISTARIHI`) hiç denenmeden bu alanı KAZANIRDI — gerçek teslim tarihi çıkarımı BOZULURDU. Bu sırayla
  `deliveryDate` (checked önce) kazanıyor, `price` bu belgede hiç kendi sütununu BULAMIYOR (bilinçli, kabul
  edilen bir sınır — aşağıdaki fallback bunu telafi ediyor).
- **Fallback — başlık eşleşmezse (HAVANA gibi) `deliveryDate` alanının HAM metninden kurtarılır:** bu belgede
  fiyat/tutar/tarih AYNI hücrede kalıyor ("Mal yet 157,55 78.775,006.11.2026"); `#insertLine` `price == null`
  olduğunda AYNI metni (`row.deliveryDate`) `extractPriceToken` ile TEKRAR tarar (qty'nin açıklamadan
  "<sayı>Adet" kalıbıyla kurtarılmasıyla AYNI ilke) — qty bu metinde HİÇ YOK (ayrı sütunda/description'da), bu
  yüzden yanlışlıkla qty'yi fiyat sanma riski yok.
- **Her şey düzenlenebilir — `updateLine(id, {qty?, deliveryDate?, custOrderNo?, price?, stockCode?})`:** kullanıcının
  açık isteği — fieldlar onaylanıp Mikro'ya gönderilmeden önce ZATEN kontrol edilecek, bu yüzden hiçbir çıkarılan
  alan "kesin" olmak zorunda değil. Yalnız `bekliyor` durumundaki bir satırda çalışır (409, karara bağlanmışsa).
  Doğrulama paylaşılan `fields.js` (`number`/`day`/`text`) üzerinden — `price` `allowZero:true` (Mikro'nun
  kendisi de 0'ı kabul ediyor, "fiyat bilinmiyorsa 0" — bkz. `mikro-order.js`). `stockCode` verilirse `approveLine`
  ile AYNI eşleme mantığı (ürün kartı aranır, bulunamazsa 404). Uç: `PUT /api/planning/incoming-orders/lines/:id`
  (`yenisiparis`/yazma, `policy.js`).
- **Dashboard** (`dashboard/planning-incoming-orders.js`): taslak tablosuna **"Fiyat"** sütunu eklendi (salt
  gösterim, `fmtDec`); bekleyen her satırda **"Düzenle…"** düğmesi (Onayla/Reddet'in yanında) adet/teslim
  tarihi/müşteri sipariş no/fiyatı düzeltip kaydeder. "Mikro'ya gönder…" penceresinin "Birim fiyat" alanı artık
  taslağın (çıkarılmış ya da elle düzeltilmiş) fiyatıyla ÖNCEDEN DOLU açılır (`priceInputValue`: `fmtDec`'in
  binlik-ayraçlı biçimi BİLEREK kullanılmadı — gönderim kodu metni yalnız "," → "." çevirip gönderiyor, binlik
  noktası olsaydı "1.500,50" → "1.500.50" = YANLIŞ sayı olurdu; bu yüzden gruplamasız, yalnız ondalık virgüllü
  düz metin üretildi).
- **`routes.js`'teki mikro-preview/mikro-send:** istek gövdesi `unitPriceValue` göndermezse (anahtar hiç yok,
  `undefined`) satırın `price`'ına DÜŞER; **açıkça `null` gönderilirse** (kullanıcı kutuyu BİLEREK boşalttıysa)
  bu YOK SAYILMAZ, 0 gönderilir — `undefined` kontrolü SART (gevşek bir `??` kullanılsaydı kasıtlı boşaltma
  sessizce eski fiyata dönerdi).
- **Testler:** `pdf-table.js`'in testleri (sıra/pencereleme) dokunulmadan 23/23 yeşil kaldı (regresyon yok);
  `incoming-orders.test.js`'e 5 yeni test (FİYAT başlıklı sütundan doğrudan çıkarım, başlık eşleşmezse
  `deliveryDate`'ten fallback + tarihin BOZULMADIĞI, tek hücrede iki sayı varsa İLKİNİN alınması, `updateLine`'ın
  tüm alanları + kısmi güncelleme + 0 fiyatın kabulü + karara bağlanmış satırda 409, `stockCode` ile eşleme);
  `mikro-order.test.js`'e 1 HTTP testi (`unitPriceValue` gönderilmezse taslağın fiyatına düşme, açıkça gönderilen
  değerin onu ezmesi, açık `null`'ın 0'a düşmesi). `npm test` 863/863 yeşil.
- **GERÇEK 4 PDF'le (salt okuma, scratch kopya `planlama.db`, Mikro'ya HİÇBİR ŞEY YAZILMADI) yeniden doğrulandı:**
  Siamp → 0,54 (BR FİYATI ile birebir); HAVANA → 157,55 / 115,90 / 68,00 / 142,50 (dördü de fallback'ten, önceki
  turda elle doğrulanan çarpım kontrolüyle — `fiyat × adet = Net Tutar` — birebir); Konveyör → 10 satırın 10'unda
  da kendi sütunundan doğru birim fiyat (84,18…92,8 arası); taranmış Ayvaz (OCR) → `null` (bu sayfada fiyat
  sütunu OCR ile güvenilir çıkmadı, elle girilecek — yanlış bir değer göstermek yerine boş kalması BİLİNÇLİ).
- **DENENMEDİ:** tarayıcıdan "Düzenle…" ve "Mikro'ya gönder…" pencerelerinin gerçek tıklamayla uçtan uca akışı
  (yalnız kod incelemesi + backend testleriyle doğrulandı); e-posta tablosu (`parseEmailTable`) yolundan fiyat
  çıkarımı (gerçek bir e-posta örneği hâlâ yok, bkz. yukarıdaki "DENENMEDİ"); gerçek Mikro'ya price'lı bir sipariş
  GÖNDERME (yalnız önizleme/gövde doğrulandı, `MIKRO_WRITE_ENABLED` bu oturumda hiç açılmadı).

**Revizyon e-postasının GERÇEK biçimi bulundu, ilk tasarım YANLIŞTI, düzeltildi (2026-11-19, kullanıcı gerçek bir
revizyon e-postasının görünür içeriğini (plain-text kopyalanmış, gerçek HTML değil) paylaştı):** kullanıcının asıl
sorusu — "bir revizyon dosyasında birden fazla (kendi SPR'imiz DEĞİL, müşterinin kendi) sipariş numarasıyla ilgili
revizyon olabilir, hepsini doğru buluyor mu" — önce KOD OKUNARAK cevaplandı: `#insertLine` zaten satır bazında
çalışıyor, her satırın KENDİ `custOrderNo`'su (o satırın "SİPARİŞ NUMARASI" sütun değeri) ile `order_lines`'ta arama
yapıyor, batch/dosya düzeyinde "tek sipariş no" varsayımı YOK — bu doğru çıktı. Ama kullanıcının verdiği GERÇEK
revizyon örneği, **"sarı vurgulu hücre" tasarım varsayımının (2026-11-17'de yalnız bir ekran görüntüsünden kurulmuş,
hiç gerçek HTML ile denenmemiş) YANLIŞ olduğunu ortaya çıkardı:**
- **Gerçek biçim, hücre dizisini (kopyalanan düz metin, satır-öncelikli sıra) elle takip ederek çözüldü:** normal
  bir satır 5 değer taşır (`tarih, sipariş no, kod, açıklama, miktar`); REVİZE edilen bir satır **6 değer** taşır —
  son (6.) değer **YENİ hedef** (yeni miktar, yeni tarih, ya da `"iptal"`/`"İPTAL"`), 5. değer (başlığın kendi
  "SIPARIS MIKTARI" sütunu) ise **ESKİ (hâlâ Mikro'daki) değer**. Örnek, çapraz doğrulandı: revizyon e-postasındaki
  `211015073 / D.DÖKÜM RAKOR SOMUN` satırı `1.200 → 1500` diyor — kullanıcının AYNI oturumda daha önce paylaştığı
  TAM sipariş listesinde bu AYNI (sipariş no, ürün) çifti artık 1.500 olarak duruyor: iki bağımsız gerçek kaynak
  birbirini doğruladı. **Hiç sarı vurgu/renk YOK** — sinyal tamamen YAPISAL (fazladan bir hücre), görsel değil.
  Bu, admin'in e-postadan tabloyu Ctrl+C/Ctrl+V ile kopyalayıp **doğrudan bu uygulamaya yapıştıracağı** akışla
  (kullanıcının kendi sözü: "mail üzerinden okuma yapmaya gerek yok") tam uyumlu — gerçek HTML clipboard'ı
  `parseEmailTable`'a ulaşacak, bu konuşmada görülen (biçimi bozulmuş) düz metin değil.
- **İKİ gerçek hata bulunup düzeltildi** (`backend/planning/incoming-orders.js`):
  1. `parseEmailTable`: `revisionNote` artık YALNIZ vurgulu hücreden değil, **başlığın hücre SAYISINI aşan fazladan
     bir hücre** varsa ondan da alınır (`row.length > headerWidth` → son hücre). Vurgulu hücre hâlâ ÖNCELİKLİ
     (başka bir müşteri gerçekten renk kullanıyorsa bozulmasın); hiçbiri yoksa `null` (eskisi gibi).
  2. `#insertLine`: revizyon notu `'miktar'`/`'tarih'` tipine sınıflandığında, **ESKİDEN yalnız `revisionType`
     etiketleniyordu, taslağın `qty`/`deliveryDate` alanı hep ESKİ (5. sütun) değerde KALIYORDU** — yani sistem
     revizyonu doğru TANIYORDU ama yanlış sayıyı SAKLIYORDU (kullanıcı ekranda "1200" görürdü, "1500" değil).
     Artık not'un değeri (varsa) `qty`/`deliveryMs`'YE YAZILIR; var olan siparişi ARARKEN (`#findExistingLine`)
     ise KASITLI OLARAK satırın ESKİ (henüz Mikro'da geçerli olan) tarihi kullanılır — YENİ hedef tarihle aramak
     "tarih değişti" revizyonlarında var olan kaydı BULAMAZDI (Mikro henüz güncellenmedi, kayıt hâlâ eski tarihte).
  `"iptal"` durumunda `qty` bilerek DEĞİŞTİRİLMEZ (0 yapılmaz) — iptal edilen adedi bilgi olarak taşımaya devam eder.
- **Testler** (`incoming-orders.test.js`): yeni `parseEmailTable` testi (fazladan hücre → not; normal 5-hücreli
  satırda not YOK) + kullanıcının TAM gerçek revizyon örneğiyle (5 satır, 2 farklı sipariş no: `211015073` ×4 +
  `211027082` ×1, "iptal" ×2 + "miktar" ×2 + "tarih" ×1) uçtan uca bir test: her satırın doğru sipariş no'ya
  bağlandığı, `qty`/`deliveryDate`'in YENİ hedefe döndüğü, `existingQty`/`existingDueDate`'in ESKİ var olan
  kayıttan geldiği VE aynı sipariş no'yu paylaşan 4 satırın birbirinin `existingLineId`'sini ÇALMADIĞI (4 farklı
  ürün → 4 farklı var olan kayıt) ayrı ayrı doğrulandı. `npm test` 894/894 yeşil.
- **Hâlâ DENENMEDİ:** bu gerçek HTML'in KENDİSİ (yalnız kullanıcının düz-metin kopyası elle HTML'e çevrilip test
  edildi — Outlook/webmail'in bu tabloyu kopyalarken ÜRETTİĞİ gerçek `<table>`/`<tr>`/`<td>` markup'ı hâlâ hiç
  görülmedi); tarayıcıdan admin'in GERÇEK Ctrl+C/Ctrl+V akışıyla "E-posta tablosunu yapıştır…" penceresine
  yapıştırması (`clipboardData.getData('text/html')`'in bu özel e-posta istemcisinden ne ürettiği bilinmiyor).
  Kullanıcının "mail üzerinden okuma yapmaya gerek yok, yönetici kopyalayıp yapıştırır" netleşmesiyle, Graph
  API/otomatik mail tarama artık bu özellik için GEREKSİZ görünüyor (§10'daki ilgili madde buna göre güncellendi).

**GERÇEK HTML'de 2 hata bulunup düzeltildi — revizyonlar HİÇ algılanmıyordu (2026-11-25, kullanıcı kendi Outlook'undan
gerçek bir revizyon e-postasını — SPR-751 / 211112069, Berg Metal — Ctrl+C/Ctrl+V ile "E-posta tablosunu yapıştır"a
verdi; yukarıdaki "Hâlâ DENENMEDİ" notu artık geçersiz, GERÇEK ham HTML görüldü):** 8 satırın (İPTAL×2, adet
değişikliği×4, termin değişikliği×1) HİÇBİRİNDE revizyon algılanmadı ("REVİZYON: —"). Kök neden, ham HTML'i geçici
bir teşhis sayfasıyla (kullanıcının panosunu local bir Node sunucusuna yapıştırmasıyla) görüp bulundu:
1. **Başlık satırının SONUNDA etiketsiz, BOŞ bir `<td>` vardı** (revizyon sütununun kendi başlığı hiç yazılmamış) —
   `headerWidth` `rows[0].length`'ten (ham hücre sayısı) hesaplanıyordu, bu da gerçekte 5 tanınan sütun varken 6
   sayılmasına yol açıyordu; her veri satırı da 6 hücre taşıdığı için `row.length > headerWidth` (6>6) HİÇBİR
   satırda doğru olmuyordu. **Düzeltme:** `headerWidth = Math.max(...Object.values(headerIdx)) + 1` (TANINAN sütun
   sayısı, ham hücre sayısı DEĞİL) — etiketsiz kuyruk sütunu artık headerWidth'in dışında kalıyor.
2. **Sarı vurgu hücrenin kendi `<td style="...">`'sinde DEĞİL, içindeki `<p><span style="...background: yellow;">`
   elemanındaydı** — `parseHtmlTableRows` yalnız `<td>`'nin KENDİ attr'larına bakıyordu, iç içe span'i hiç
   taramıyordu. **Düzeltme:** vurgu artık hem `<td>` attr'larında hem hücrenin ham iç HTML'inde (`YELLOW_RE`/
   `YELLOW_ATTR_RE`) aranıyor.
   İkisi BİRLİKTE (her iki tespit yolu da aynı anda devre dışıydı) hiçbir revizyonun yakalanmamasına yol açtı.
- **Testler:** `incoming-orders.test.js`'e GERÇEK HTML yapısını (etiketsiz kuyruk `<td>` + nested span vurgusu)
  birebir yeniden üreten yeni bir test eklendi. `npm test` 942/942 yeşil.
- **DENENMEDİ (yarına/sıradaki oturuma kalan iş, bkz. §10):** bu düzeltmeyle GERÇEK sunucuda (bu makinedeki test
  sunucusu, `backend/server.js`'i doğrudan çalıştırıyor) yeniden deneme — sunucu RESTART edilmeden düzeltme
  devreye girmez (kod dosyası güncellendi ama çalışan süreç eskisini bellekte tutuyor). **Fabrika PC'sindeki
  KURULU kopyaya bu düzeltme hiç ulaşmaz** — oraya ulaşması için yeni bir installer (v1.0.12) üretilip o PC'de
  kurulması/güncellenmesi ŞART (yalnız bu makinedeki test sunucusunu restart etmek YETERLİ DEĞİL, yalnız BURADA
  test etmek için yeterli).

**Müşteri tahmini artık ürün kodunun SONUNDAKİ 3 haneden de çıkarılır (2026-11-19, kullanıcı isteği):** gerçek
dosyadan alınan bir ekran görüntüsünde e-posta tablosu taslağının `customerGuess`'i her zaman "müşteri tahmin
edilemedi" diyordu — `importEmailTable` bu alanı hiç hesaplamıyor, hep `null` yazıyordu (yalnız PDF yolundaki
`detectPdfCustomer`, sayfa metninde "SIAMP"/"AYVAZ"/"KONVEYOR" gibi sabit anahtar kelimeler arıyordu). Kullanıcının
kendi tarifi: *"mail üzerinden bu şekilde tablo olarak siparişi sadece Berg gönderiyor zaten birde mantık olarak bu
ürünlerin orada kodları var sonunda 013 olduğunu görüyor oradan da berg olduğunu anlıyoruz."*
- **İKİNCİ bir müşteri grubu listesi İCAT EDİLMEDİ** — Numune Takip'in (EYS.FR.012) yeni ürün kodu üretme akışı için
  zaten var olan **AYNI 19 sabit grup** (`sample-customer-groups.js`, kodun SONUNDAKİ 3 hane → müşteri; ör. "013" =
  Berg Metal, "011" = Konveyör) doğrudan yeniden kullanıldı (`sampleGroupByCode`): proje genelindeki "tek kaynak,
  kopyalama" ilkesiyle aynı.
- **`customerGroupOfStockCode(stockCode)`** (`incoming-orders.js`, yeni): eşleşen bir satırın `matchedStockCode`'unun
  (ör. "SR009.013") sonundaki `.NNN`'i regex'le (`/\.(\d{3})$/`) çıkarıp `sampleGroupByCode`'a verir; biçime uymayan
  (eski/numune, ".013" gibi bir son ek taşımayan) bir kod için `null`.
- **`#guessCustomerFromProducts(batchId)`**: taslağın (yalnız `match_status='tam'`, yani GERÇEKTEN eşleşmiş) tüm
  satırlarının eşleşen stok kodlarını toplar; **hepsi AYNI müşteri grubuna çıkarsa** o grubun adını döner, **farklı
  gruplar karışıksa ya da bir kod biçime uymuyorsa `null`** — CLAUDE.md'nin "asla belirsizken tahmin etme" ilkesiyle
  aynı (tek bir aykırı/bilinmeyen kod bile tüm tahmini durdurur, en yakın çoğunluğu VARSAYMAZ).
- **E-posta tablosunda HER ZAMAN denenir** (eskiden hep `null`'dı, kaybedecek bir şey yok); **PDF'te yalnız
  `detectPdfCustomer` metinden bir isim BULAMADIYSA** (YEDEK sinyal — metinden gelen isim zaten varsa EZİLMEZ, metin
  daha güvenilir bir kanıt sayılır). İnsert sırası: önce `#insertBatch` + tüm satırlar `#insertLine` ile kaydedilir
  (eşleşme bilgisi veritabanında olmalı), sonra `customerGuess` hâlâ boşsa `UPDATE incoming_batches SET
  customer_guess = ?` ile tek seferlik doldurulur.
- **Testler** (`incoming-orders.test.js`): var olan gerçek-e-posta testine (5 ürün, hepsi ".013") `customerGuess ===
  'Berg Metal'` doğrulaması eklendi + 6 yeni test (e-posta: tüm eşleşenler aynı grup → doldurulur, farklı gruplar
  karışık → `null`, biçime uymayan kod → `null`, hiç eşleşen yok → `null`; PDF: metinden bulunamayınca kod-sonu
  YEDEK tahmini, metinden ZATEN bir isim bulunduysa EZİLMEDİĞİ). `npm test` 899/899 yeşil.
- **DENENMEDİ:** gerçek bir e-posta/PDF taslağında (yalnız sentetik veriyle test edildi); birden çok müşterinin
  AYNI grup koduna (ör. hem Berg hem başka biri ".013" paylaşırsa) denk gelmesi gibi bir çakışma hiç gözlenmedi,
  teorik olarak mümkünse sessizce yanlış bir isim önerebilir (yalnız öneri, onaydan önce elle düzeltilebilir —
  Mikro'ya hiçbir şey yazmaz).

**GERÇEK, KÖK NEDENLİ bir hata bulunup düzeltildi — dijital (taranmamış) bir sipariş PDF'i "taranmış" sanılıp
hiç okunamıyordu (2026-12-10, kullanıcı: "Ayvaz artık taratmadan normal PDF olarak atacak, bizim sistem
okuyamadı"):** Ayvaz'ın yeni, GERÇEKTEN dijital (OCR gerektirmeyen) bir "Satınalma Belgesi" PDF'i "Yeni
siparişler" ekranından yüklenince sistem onu TARANMIŞ bir sayfa sanıp OCR'a düşürmeye çalışıyor, bulamayınca
0 satır çıkarıyordu. Kök neden **`backend/planning/pdf-text.js`'te DEĞİL, çok daha temelde — `backend/pdf-
merge.js`'in paylaşılan `decodeStream()`'inde** (PDF içeriği gösteren HER FlateDecode akışının — teknik resim
birleştirme, GKK damgalama, sipariş PDF metin çıkarma dahil HERKESİN ortak kullandığı TEK çözücü) bulundu:
`inflateSync(data, { finishFlush: zc.Z_SYNC_FLUSH })` DOĞRUDAN (gevşek/"kesik akışa tolerans" modunda)
çağrılıyordu. Bu PDF'in sayfa içerik akışı (gerçek, tam, doğru sonlanan bir FlateDecode akışı; CMF baytı `0x58`
— standart `0x78`'den farklı ama RFC 1950'ye göre matematiksel olarak GEÇERLİ bir zlib başlığı, yalnız daha
küçük bir pencere boyutu bildiriyor) **Z_SYNC_FLUSH ile zorlanınca `"invalid distance too far back"` hatasıyla
PATLIYORDU**, ama AYNI baytlar standart (varsayılan, `Z_FINISH`) modda **sorunsuz ve TAM** çözülüyordu. `decode()`
bu hatayı yutup `null` döndürdüğü için (`openForText`'in `catch { return null; }`'ı), `pdf-text.js`'teki
`extractPdfText` sayfanın içerik akışını "boş" (0 metin gösterme komutu) sanıyor, sayfada küçük bir AYVAZ logosu
(ayrı bir görüntü XObject'i, 277×85, FlateDecode düz RGB — DCT/CCITT değil, OCR'a da uygun değil) olduğu için
sayfayı "taranmış ama OCR edilemeyen görüntü" sanıp sıfır satır üretiyordu — kullanıcının gördüğü "okuyamadı".
- **Düzeltme, kök nedende (CLAUDE.md §7 "altitude" ilkesi):** `decodeStream()` artık ÖNCE standart (`Z_FINISH`,
  Node'un varsayılanı) çözmeyi dener; yalnız BU başarısız olursa (gerçekten kesik/yarım kalmış bir akış) gevşek
  `Z_SYNC_FLUSH` moduna YEDEK olarak düşer. Böylece bu gerçek, tam akış artık ilk denemede doğru çözülüyor; eğer
  Z_SYNC_FLUSH gerçekten başka bir (kesik) PDF için bir toleransa hizmet ediyorsa o da YEDEK olarak KORUNDU,
  hiçbir yetenek kaybedilmedi — yalnız sıra değişti (önce sıkı/doğru, sonra gevşek/yedek).
- **Etki alanı geniş:** bu fonksiyon yalnız sipariş PDF'leri için değil, `backend/pdf-merge.js`'i kullanan HER
  şey için ortak (iş emri formu + teknik resim birleştirme, GKK kalite raporu damgalama, OCR'a düşmeden önceki
  "gerçekten taranmış mı" tespiti) — bu, yalnızca bu PDF'i değil, ileride benzer "küçük pencereli ama geçerli"
  zlib akışı taşıyan HER PDF'i (hangi özellikte kullanılırsa kullanılsın) düzeltir.
- **Doğrulama:** `npm test` 1031/1031 yeşil (regresyon yok). Gerçek dosyayla (kullanıcının gönderdiği, Downloads
  klasöründeki "Satınalma Belgesi.pdf", 2 sayfa) hem düşük seviyeli (`pdf-text.js#extractPdfText`: düzeltmeden
  önce `unreadable:'scanned', runs:0`, düzeltmeden sonra `unreadable:null, runs:194/97`, Türkçe karakterler
  dahil tam ve doğru) hem TAM üretim yolunda (`incoming-orders.js#importPdf`, izole bir test veritabanıyla,
  gerçek dev veritabanına DOKUNULMADAN) doğrulandı: **20 satırın tamamı doğru adet/fiyat/teslim tarihiyle**
  çıkarıldı (ör. ilk satır 700 adet × 26,80 TL, PDF'teki değerle birebir), müşteri tahmini "Ayvaz" doğru çıktı,
  sentetik olarak eklenen 3 ürün kartı müşteri koduyla TAM eşleşti. **Sentetik bir zlib tekrar-üretimi
  (`Z_SYNC_FLUSH`'ı başarısız kılan küçük, tekrarlı bir metin bloğu) denendi ama bu spesifik zlib iç durumu
  (pencere boyutu + geri-başvuru mesafesi etkileşimi) basit tekrarlı veriyle yeniden üretilemedi** — bu yüzden
  KALICI bir regresyon testi EKLENMEDİ (gerçek müşteri siparişinin baytlarını depoya/teste gömmek "müşteri
  verisi git dışı" kuralını çiğnerdi); güvence `npm test`'in tam takımının yeşil kalmasına ve bu bulgunun burada
  belgelenmesine dayanıyor. Kullanılan geçici (gerçek PDF baytlarını içeren) scratch dosyası oturum sonunda silindi.
- **DENENMEDİ:** kullanıcının "Yeni siparişler" ekranından tarayıcıdan GERÇEKTEN bu dosyayı yükleyip onaylaması
  (yalnız doğrudan fonksiyon çağrısıyla, backend üretim kodu üzerinden doğrulandı — tarayıcının native dosya
  seçicisi bu oturumda sürülemedi, diğer PDF içeri alma özellikleriyle aynı bilinen sınır); bu düzeltme henüz
  bir installer'a girmedi.

### Satın alma fişi (atölye malzeme/takım talebi) — 2026-11-17, kullanıcı isteği; **2026-12-15'te admin isteğiyle "Sipariş fişi"nden "Satın alma fişi"ne yeniden adlandırıldı**

**Yalnız görünen ad değişti** (nav etiketi, buton/pencere başlıkları, boş-liste metinleri, basılan form başlığı,
hata mesajları — `dashboard/planning-supply-requests.js`, `shared/screens.js`/`dashboard/screens.js`,
`backend/planning/supply-requests.js`) — **ekran id'si `siparisfisi` BİLEREK AYNI KALDI** (zaten verilmiş rol
izinleri, DB'de bu id'ye göre saklandığı için, sessizce bozulmasın diye); `S000001` kod öneki, tablo adı
(`supply_requests`), sınıf adı (`SupplyRequests`) ve iç yorum satırlarının çoğu da değişmedi. Fiziksel kağıdın
kendi matbu başlığı hâlâ "SİPARİŞ FİŞİ" olduğu için bazı yorum satırları ve kodun kendisi bunu factual olarak
hâlâ anıyor — yalnız KULLANICIYA GÖRÜNEN metinler "Satın alma fişi"ye çevrildi (basılan tekil form başlığı dahil:
artık "SATIN ALMA FİŞİ" basıyor). `npm test` 1090/1090 yeşil (davranış değişmedi, yalnız metin). **Tarayıcıda
uçtan uca denenmedi.**

Fabrikada usta, üretimde ihtiyaç duyduğu parça/takım/sarf malzemesini elle bir **"SİPARİŞ FİŞİ"** kağıdına
(fotoğrafla verildi: genel-amaçlı matbu bir sipariş fişi defteri, "Dilman" yalnızca kağıdı basan kırtasiyeci) yazıp
kesiyordu — İsim, Tarih ve Adet/Malın Cinsi sütunlarını doldurup, kağıdın "YEKÜN" sütununu MARKA için kullanıyordu
(örnekte "HORN" bir kez yazılıp altına "aynı" işareti (″) çekilmiş). Kağıdın Adres/Şehir/V.D./H.No./Fatura No/Ambar
gibi genel-amaçlı alanları hiç kullanılmıyor, buraya alınmadı. Kullanıcının kendi tarifi: *"adet, malın cinsi ve
marka sütunları var sadece."*

**Netleşen kararlar (AskUserQuestion ile soruldu, 2026-10-30'daki esnek rol sistemi mimarisine göre):**
- **Erişim:** `siparisfisi` ekranına yazabilen HER role açık (Tezgah başı/Paketleme ile AYNI desen — admin Ayarlar >
  Roller'den hangi role bu ekranı vereceğine karar verir; göçle gelen İzleyici/Operatör rollerine OTOMATİK
  eklenmedi, diğer tüm yeni ekranlarla aynı ilke). Silme kayıtsız → admin.
- **Durum takibi:** `bekliyor` → `verildi` (sipariş verildi) → `geldi` (teslim alındı); yanlışlıkla ileri götürülürse
  **"Bir adım geri al"** ile tek adım geri döner (Hurda Girişi'nin `reopen()`'ıyla AYNI felsefe — burada üç durum
  olduğu için "bir adım", iki değil).

**Tasarım:** `products` tablosuyla HİÇ BAĞLANMAZ (Numune Takip/Hurda Girişi/Fiyat çalışması ile AYNI ilke) — "malın
cinsi" genelde tedarikçi katalog numarasıdır (ör. `B114.0016.2.02`, `RS114.0200.D2 TH35`), Alen ürün kodu değil.
**Kalemler (satırlar) TEK SEFERDE yazılır/değiştirilir** (wholesale replace, JSON sütun) — ölçü planı editörüyle
(`measure.js` `normalizePlan`, `dashboard/planning-measure.js`'teki "satır ekle/sil") AYNI desen; kalem başına ayrı
ekle/sil ucu YOK, bilerek basit tutuldu. Ayrı bir sayaç İCAT EDİLMEDİ: görüntü kodu (`S000001`) doğrudan DB
id'sinden türetilir (Ürün Tanıtım Kartı `K000001`/Hurda Girişi `H000001` ile AYNI görünüm).
- **Dosyalar:** `backend/planning/supply-requests.js` (`SupplyRequests`, tablo `supply_requests`, `planlama.db`'de
  kendi `CREATE TABLE IF NOT EXISTS`'i ile — diğer alt modüllerle aynı desen, hangi modülden önce ilklenirse
  ilklensin bağımsız çalışır), `planning.js` (`this.supplyRequests`), `routes.js`, `dashboard/planning-supply-requests.js`.
- **Ekran:** `shared/screens.js`/`dashboard/screens.js`'e `siparisfisi` (`writable:true`, `isemirleri`'nin hemen
  ardında) eklendi; `NAV_LAYOUT`'ta ilk başta "Depo" grubundaydı, **2026-12-04'te kullanıcı isteğiyle "Üretim"
  grubuna taşındı** (İş emirleri/Numune/Hammadde/Fiyat çalışmasının yanına). `backend/auth/policy.js`
  `SCREEN_ROUTES`'a GET/POST/PUT/order/receive/back (okuma/yazma role'e); `DELETE` kayıtsız → admin.
- **Uçlar:** `GET/POST /api/planning/supply-requests` (liste `?q=&status=` / yeni fiş, `{requestedBy, requestedOn?,
  note?, lines:[{qty, item, brand?}]}`, en az bir kalem zorunlu) · `GET/PUT /api/planning/supply-requests/:id`
  (ayrıntı / düzenle — `lines` gönderilirse TÜM kalemler değişir) · `DELETE .../:id` (admin) · `POST
  .../:id/order` ("sipariş verildi") · `POST .../:id/receive` ("teslim alındı") · `POST .../:id/back` (bir adım geri).
- **Gerçek bir UI hatası bulunup düzeltildi (tarayıcıda denerken):** kalem ekle/sil (`"＋ Kalem ekle"`/`"Sil"`)
  dialog'un TÜM `innerHTML`'ini yeniden kuruyordu; yeni kayıt oluştururken (`s` henüz `null`) bu redraw İsim/Tarih/
  Açıklama alanlarını `s?.requestedBy ?? ''` gibi hep BOŞ bir değerden yeniden kurduğu için, kullanıcı bu alanlara
  bir şey yazıp SONRA bir kalem eklerse/silerse yazdığı İsim/Tarih/Açıklama SESSİZCE SİLİNİYORDU (numune ekranındaki
  `gen-group` değişince tam `draw()`'ın aynı sınıf hatasıyla AYNI kök neden). Düzeltme: `lines` dizisiyle AYNI
  şekilde kalıcı bir `fields` nesnesi eklendi (`requestedBy`/`requestedOn`/`note`), her redraw'dan önce `read()` ile
  DOM'dan senkronize edilir, `draw()` artık `s?.alan` yerine `fields.alan`'dan okur.
- **Testler:** `backend/planning/supply-requests.test.js` (4: oluşturma + kalem doğrulama — adet/malın cinsi/60 sınırı
  —, durum geçişleri — sırasız geçiş reddi, "geri al"ın bekliyorken no-op olması, alanların temizlenmesi —, kısmi
  düzenleme + wholesale kalem değişimi + arama/liste/silme, HTTP uçtan uca) + `backend/auth/policy.test.js` +
  `backend/apps.test.js`/`backend/features.test.js` (yeni ekran eklenince sabit sekme sayısı/listesi güncellendi,
  diğer yeni ekranlarla aynı). `npm test` 825/825 yeşil.
- **Tarayıcıda gerçek dev sunucusuna (bu makinenin `data/planlama.db`'si) karşı uçtan uca denendi:** 2 kalemli
  (`B114.0016.2.02` · HORN, `RS114.0200.D2 TH35` · HORN) bir test fişi oluşturuldu (yukarıdaki kalem-ekleme hatası
  BU testte bulunup aynı oturumda düzeltildi) → "Sipariş verildi" → "Teslim alındı" (chip'ler doğru göründü) →
  "Formu görüntüle/yazdır" (kağıt fişin düzenine uygun önizleme) → API ile doğrulanıp silindi (`window.confirm()`
  native onayı bu oturumun tarayıcı aracında sınanmadı, diğer "Sil…" düğmeleriyle AYNI bilinen sınır — silme
  doğrudan API çağrısıyla yapıldı).
- **DENENMEDİ:** gerçek yazıcıdan A4 baskı ve kağıt fişle yan yana karşılaştırma; fabrika PC'sinde gerçek kullanım;
  admin'in bu ekranı hangi role (yeni ya da var olan) açacağına karar vermesi (göçle gelen roller otomatik almadı);
  `window.confirm()` ile "Sil…" akışının tarayıcıdan uçtan uca tıklanması.

**Nav rozeti — bekleyen sipariş fişi sayısı (2026-12-01, kullanıcı isteği: "Fiyat çalışması'ndaki gibi bildirim
ekleyelim"):** `dashboard/planning-view.js`'teki tekil `fiyatBadgeBusy`/`paintFiyatBadge`/`refreshFiyatBadge` üçlüsü
genel bir **`NAV_BADGES`** konfigürasyon listesine çıkarıldı (ikinci bir ekran aynı deseni isteyince kopya
YAZILMADI) — her girdi `{tab, screen, endpoint, waitLabel, dotTitle}`; `canWrite(screen)` doğru olan kullanıcı için
`endpoint`'in `total`'ını nav'daki sayı rozetine ve (grup kapalıysa) grup başlığındaki noktaya basar. İki girdi: `fiyat`
(`price-studies?status=bekliyor`, değişmedi) ve yeni **`siparisfisi`** (`supply-requests?status=bekliyor`,
"N satın alma fişi bekliyor" — etiket metni 2026-12-15'te "Sipariş fişi"nden "Satın alma fişi"ne çevrildi, bkz. ilgili bölüm). **Grup noktası tab başına ayrı tutulur** (`grp-dot-<tab>`, eskiden tek `grp-dot`'tu) —
`fiyat` ile `siparisfisi` o gün (2026-12-01) FARKLI gruplardaydı (`g-uretim` / `g-depo`) için şu an pratik bir
çakışma yoktu, ama ikisi aynı gruba düşerse eski tekil isim birinin noktasını diğerininkiyle karıştırabilirdi; önden
düzeltildi — **2026-12-04'te `siparisfisi` "Üretim" grubuna (`g-uretim`) taşınınca ikisi GERÇEKTEN aynı grupta
kaldı**, bu tab-başına-ayrı-nokta tasarımı sayesinde iki ayrı nokta doğru şekilde yan yana durabiliyor.
`setInterval`/ilk çağrı artık `refreshNavBadges(nav)` (eski `refreshFiyatBadge` adı kalmadı).
`npm test` 974/974 (saf dashboard JS, backend testine girmiyor). **Tarayıcıda izole bir scratch sunucuda uçtan uca
doğrulandı (2026-12-01, taşımadan önce):** API ile bir sipariş fişi oluşturulunca "Sipariş fişi" sekmesinde kırmızı
"1" rozeti VE kapalı "DEPO" grup başlığında kırmızı nokta belirdi; fişi "sipariş verildi" yapınca (API) sayfa
yenilenince ikisi de kayboldu.

### Takım ve Pens Takip (EYS.LS.026 "Pens ve Takım Takip Listesi" + "Takım Uçları ve Tutucuları") — 2026-11-17, kullanıcı isteği

Kullanıcı iki gerçek Excel dosyası verdi ve "bunlarla ilgili yeni bir tab istiyorlar takip için kullanılacak isim
yazılacak adet yazılacak var olan kayıt düzenlenecek vs birde bu excelleri direkt içeri aktarabilelim" dedi — Ölçüm
Cihazları Takip (EYS.LS.006) ile AYNI desende yeni bir envanter takip ekranı, artı Excel içeri aktarma.

**Dosyaların gerçek yapısı (salt okuma ile çözüldü):** `EYS.LS.026 PENS ve TAKIM TAKİP LİTSESİ.xlsx` İKİ farklı alt
liste taşıyor (aynı çalışma kitabının iki sayfası) + bir ÜÇÜNCÜ, eski/yinelenen kopya sayfa:
  1. **"… TAKIM TAKİP"** (165 satır): SIRA NO/MARKA/KOD/İSİM/STOK/KRİTİK STOK/AÇIKLAMA — İSİM takımın TÜRÜdür
     (ör. "Matkap", "KILAVUZ", "Karbür Freze"), STOK/KRİTİK STOK sütunlarında sayı YANINDA "X" gibi sayısal
     olmayan işaretler de var (muhtemelen "stok yok/tükendi" anlamında).
  2. **"… PENS TAKİP"** (53 satır): ÜÇ şekil grubu (YUVARLAK/ALTI KÖŞE/SEKİZ KÖŞE) yan yana, her biri kendi
     Ölçü/Adet/Not üçlüsü — klasik `findHeaderByKeys` ile OKUNAMAZ (aynı başlık 3 kez tekrarlanıyor, generic
     eşleyici yalnız İLK tekrarı yakalardı); bu yüzden ÖZEL bir sütun-grubu tarayıcı yazıldı.
  3. **"Sayfa2"**: resmi Pens Takip sayfasıyla AYNI 65 ölçünün (Ø12…Ø42, AK11…AK38) BİREBİR AYNI adet değerleriyle
     yinelenen bir kopyası (yalnız sütun adları "Ölçü/Adet/Not" yerine "ÇAP/ADET", "Not" sütunu yok) — açıkça eski
     bir çalışma kopyası, gerçek ek veri taşımıyor.
  Ayrı, bağımsız `Takım uçları ve Tutucuları v2.xlsx` dosyası: **"Takım Uçları"** (165 satır) ve **"Takım Tutucular"**
  (14 satır) sayfaları, ikisi de Marka/Kodu/İsmi/Adet — kategori ayrımı SÜTUNLARDA değil, SAYFA ADINDA (üçüncü,
  boş bir "Sayfa1" de var, hiçbir veri taşımıyor).

**Tasarım (Ölçüm Cihazları Takip ile AYNI ilke):** `products` ile BAĞLANMAZ; **kategori SERBEST METİN** ("yeniler
de alınıyor" — yeni takım türleri kısıtlanmadan eklenebilmeli). Üç farklı kaynağı TEK alan setine normalize eder:
`category` (Takım Takip'te İSİM/takım türü; Pens'te "Pens - Yuvarlak" vb.; Uç/Tutucu'da sayfa adından), `name`
(zorunlu tanım — Takım Takip'te KOD, yoksa İSİM; Pens'te ölçü; Uç/Tutucu'da İsmi, yoksa Kodu), `brand`, `code`,
`qty`, `criticalQty`, `note`. **`qty`/`criticalQty` SERBEST METİNdir, sayı DEĞİL** — gerçek veride "X" gibi
sayısal olmayan işaretler zorla sayıya çevrilseydi bu bilgi kaybolurdu.

**İçeri aktarma — gerçek bir dedup hatası bulunup düzeltildi (tarayıcıda gerçek dosyayla denerken):** Pens Takip'te
"kod" gibi doğal bir benzersiz anahtar YOK (aynı ölçü — ör. "AK13" — gerçek dosyada İKİ AYRI satırda, muhtemelen
iki ayrı fiziksel parti olarak tekrar ediyor) — bu yüzden dedup **sayıma dayalı**: (kategori+tanım+marka+kod)
anahtarı için veritabanında zaten kaç kayıt varsa sayfadaki aynı anahtarlı satırların o kadarı "zaten var" sayılıp
atlanır, fazlası yeni kayıt olur (aynı dosyayı iki kez yüklemek güvenli, ama gerçek tekrarlar veri kaybetmeden
korunur). **İlk gerçek dosya testinde bulunan hata:** bu sayım mantığı yalnız "ÖNCEKİ bir API çağrısından kalan"
veritabanı durumunu karşılaştırıyordu, AYNI çağrı içinde BİRDEN FAZLA sayfa işlenirken (official Pens Takip
sayfası + "Sayfa2" kopyası AYNI import isteğinde) veritabanı henüz güncellenmediği için ikisi de "hiç yok" görüp
HER İKİSİNİ de ekliyordu — 65 pens kaydı yerine 126 (AK13 gibi gerçek tekrarlar 2 yerine 4) oluştu. **Düzeltme:**
aynı çalışma kitabında BİREBİR AYNI kategori kümesini üreten İKİNCİ bir sayfa (ör. Sayfa2, Pens Takip ile AYNI 3
kategoriyi üretiyor) TAMAMEN atlanır — Takım Uçları/Tutucular gibi FARKLI kategoriye düşen sayfa çiftleri
(sayfa adından geldiği için) birbirini ETKİLEMEZ, ikisi de işlenir. Düzeltme sonrası gerçek dosyada doğrulandı:
227 satır (165 Takım Takip + 62 Pens), "Sayfa2" uyarıyla atlandı, AK13 tam 2 kayıtla kaldı; aynı dosyanın İKİNCİ
yüklemesi `added:0, skipped:227` ile tam idempotent.
- **Dosyalar:** `backend/planning/tool-inventory.js` (`ToolInventory`; saf ayrıştırıcılar `parseTakimSheet`/
  `parseUcTutucuSheet`/`parsePensSheet` dışa aktarılır, tablo `tool_items`, `planlama.db`'de kendi
  `CREATE TABLE IF NOT EXISTS`'i ile), `planning.js` (`this.toolInventory`), `routes.js`, `dashboard/planning-tool-inventory.js`.
- **Ekran:** `shared/screens.js`/`dashboard/screens.js`'e `takimtakip` (`writable:true`, `bakim`'in hemen ardında)
  eklendi; `NAV_LAYOUT`'ta "Kalite" grubuna (Bakım'ın yanına) girdi. `backend/auth/policy.js` `SCREEN_ROUTES`'a
  GET/POST/PUT (okuma/yazma role'e); `DELETE` ve Excel içeri aktarma kayıtsız → admin (Ölçüm Cihazları Takip'teki
  AYNI "günlük kullanım role'e, toplu/geri dönüşsüz işlemler admin'e" deseni).
- **Uçlar:** `GET/POST /api/planning/tool-items` (liste `?q=` / yeni kayıt, yalnız kategori+tanım zorunlu) ·
  `GET /api/planning/tool-items/categories` (DISTINCT kategori listesi, öneri açılır kutusu için) · `POST
  /api/planning/tool-items/import` (gövde = ham `.xlsx`; çalışma kitabındaki HER sayfa sırayla üç şekille de
  denenir) · `GET/PUT /api/planning/tool-items/:id` (ayrıntı/düzenle) · `DELETE .../:id` (admin).
- **Testler:** `backend/planning/tool-inventory.test.js` (7: oluşturma + doğrulama, Takım Takip sayfası ayrıştırma,
  Pens Takip şekil-grubu ayrıştırma + gerçek tekrarların korunması + idempotent yeniden yükleme, **yinelenen
  "Sayfa2" kopyasının tamamen atlanması + farklı-kategorili sayfa çiftlerinin birbirini etkilememesi** — yukarıdaki
  hatanın regresyon testi, Uç/Tutucu sayfası ayrıştırma, tanınmayan dosya/bozuk dosya hatası, HTTP uçtan uca) +
  `backend/auth/policy.test.js` + `backend/apps.test.js`/`backend/features.test.js` (sabit sekme sayısı/listesi
  güncellendi). `npm test` 833/833 yeşil.
- **Gerçek dosyalarla tarayıcıda uçtan uca denendi (bu makinenin `data/planlama.db`'si):** her iki dosya da
  gerçekten içeri aktarıldı (227 + 177 = **404 gerçek kayıt**, 88 farklı kategori), arama (marka/kategori/kod),
  bir kaydı düzenleme (Stok/Adet değişikliği API ile doğrulandı), "Yeni kayıt ekle" ile manuel kayıt oluşturma,
  "Listeyi yazdır" önizlemesi (EYS.LS.026 başlığıyla, süzülmüş listeyi basıyor) — hepsi çalıştı. Test amaçlı
  eklenen manuel kayıt silindi, gerçek 404 kayıt `data/planlama.db`'de kaldı (diğer EYS.LS içeri aktarımlarıyla
  AYNI ilke: sentetik test verisi temizlenir, gerçek içeri aktarım kalır).
- **Bilinen bir veri çakışması (düzeltilmedi, kullanıcıya iletilmeli):** kullanıcının İKİ kaynak dosyası bazı
  GERÇEK takımlar için ÇAKIŞIYOR — ör. "Iscar Picco R-MFT606-4 L12 908" hem dosya 1'in Takım Takip sayfasında
  (kategori "4'lük Picco Diş Çekme Metrik Derece" ile) HEM dosya 2'nin Takım Uçları sayfasında (kategori
  "Takım Ucu" ile) ayrı ayrı kayıtlı — iki kaynağın kendi iç verisi farklı şekilde kategorize ettiği için dedup
  bunları AYNI kayıt saymaz (kategori anahtara dahil), ikisi de ayrı satır olarak kalır. Bu bir import HATASI
  değil, kullanıcının kendi iki Excel dosyasının GERÇEKTEN örtüşmesi — hangi kaydın "doğru" sayılacağına (ya da
  ikisinin birleştirilip birleştirilmeyeceğine) kullanıcı/usta karar vermeli, sistem kendiliğinden birleştirmez.
- **DENENMEDİ:** gerçek yazıcıdan baskı (EYS.LS.026 listesi A4 dikey); fabrika PC'sinde gerçek kullanım; admin'in
  bu ekranı hangi role açacağına karar vermesi (göçle gelen roller otomatik almadı); yukarıdaki iki dosya
  arasındaki örtüşen kayıtların kullanıcı tarafından nasıl ele alınacağı.

### Planlama yan menüsünde yalnız EYS kodu, resmi listeye göre (2026-11-18, kullanıcı isteği)

Kullanıcı resmi doküman kayıt dosyasını (`ALEN - takip listeleri.xlsx` — LİSTE TAKİP LİSTESİ `EYS.LS.001` ve FORM TAKİP
LİSTESİ `EYS.LS.003` sayfaları) verip iki şey istedi: (1) yan menüdeki ekran açıklamalarının yerine, o ekranın karşılık
geldiği resmi EYS kodu yazılsın ("altlarındaki başlat bitir duruş nedeni gibi yazılar kalksın, orada sadece eys kodu
yazsın"); (2) ekranların bastığı belgelerin İÇİNDE de bu kod görünsün ("belge içinde de yazsın... hangisi nedir diye").

- **Resmi kayıttan doğrulanan YENİ bir eşleme:** İş emirleri ekranı/formu → **EYS.FR.002 "İŞ EMRİ FORMU"** (dosyadan
  önce hiçbir yerde bu kodla anılmamıştı; kayıttaki ad birebir örtüşüyor). `wo-form-pdf.js`'in ürettiği PDF'in alt
  bilgisine eklendi — **sona** eklendi, **başa değil**: `wo-form-pdf.test.js`'teki "İPTAL EDİLDİ formun alt bilgisinin
  İLK sözcüğü olmalı" testi (Türkçe karakter kodlaması tüm alt bilgiyi TEK bir metin gösterme çağrısında taşıdığı için
  belirli bir hex dizgesinin BAŞINDA olmasını sınıyor) koddan ÖNCE eklenince kırıldı; `EYS.FR.002` artık
  `... · Sistemden üretildi · <tarih saat> · EYS.FR.002` biçiminde en sonda.
- **Ürün Tanıtım Kartı'nın basılan kartında (`planning-card.js` `cardHtml`) EYS.FR.001 hiç gösterilmiyordu** — eklendi
  (`"EYS.FR.001 · Sistemden basıldı ..."`, diğer formlarla (GKK/numune/hurda/ölçü föyü/paketleme formu) AYNI "kod ·
  Sistemden basıldı/üretildi" deseni).
- **Diğer tüm basılan belgeler zaten kodu taşıyordu** (kontrol edildi, değişiklik gerekmedi): GKK/ilk onay/numune/
  ölçüm cihazları/takım-pens/hurda liste yazdırmaları (`openListPrint`'in `formNo` parametresi), numune/hurda tekil
  form yazdırmaları, ölçü föyü (`planning-measure.js`), paketleme formu (`planning-packing-form.js` `FORM_NO`).
- **Nav alt yazısı (`dashboard/planning-view.js` TABS `sub` alanı) artık YALNIZ resmi kodu taşıyor**, birden fazla
  belgeye dağılan ekranlarda ikisi birden (`·` ile): `paketleme→EYS.FR.007`, `hurda→EYS.FR.043 · EYS.FR.049`,
  `isemirleri→EYS.FR.002`, `gkk→EYS.FR.011`, `ilkonay→EYS.FR.013`, `numune→EYS.FR.012`, `olcuraporlari→EYS.FR.005`,
  `olcucihazlari→EYS.LS.006`, `bakim→EYS.FR.016`, `takimtakip→EYS.LS.026`, `teknikresim→EYS.LS.007`. Eski açıklayıcı
  metinler SİLİNMEDİ, `hint` alanına taşındı (ekran açılınca başlığın altında görünür; nav'da görünmez).
- **Resmi karşılığı olmayan ekranlarda `sub` BİLEREK BOŞ** (kullanıcı kararı, AskUserQuestion ile netleşti):
  `tezgahbasi` (başlat/bitir EYS.FR.002'ye, kart basma EYS.FR.001'e, ölçü kontrolü EYS.FR.005'e dağılıyor — TEK koda
  indirgenemez; üçü de `hint`'te sayılıyor), `siparisler`, `yenisiparis`, `siparisfisi` (dahili, Dilman kırtasiye
  formu — EYS dokümanı değil, listede karşılığı yok), `hammadde`, `fiyat`, `programlar`, `urunler`, `verimlilik`.
  **`cizelgeleme`'ye BİLEREK dokunulmadı:** resmi listede `EYS.FR.053 "CNC ÜRETİM PLANLAMA FORMU"` (2026-03-03
  yayınlanmış) var ve isim güçlü eşleşiyor, ama kullanıcı emin olmadığı için bağlamamayı seçti — `sub` eski
  açıklamasını (`tezgah önerisi (OR-Tools)`) korudu. **Bu eşleme ileride doğrulanırsa** eklenmesi gereken tek satır
  `TABS` dizisindeki `cizelgeleme` girdisinin `sub` alanı.
- **Kapsam dışı/dokunulmayan:** Bakım (EYS.FR.016) ve Teknik resim takip (EYS.LS.007) ekranlarının "Listeyi yazdır"ı
  zaten yok (CLAUDE.md'de "bilinçli olarak eklenmedi" diye kayıtlı); Paketleme ekranının 3. görünümü olan "Liste"
  (EYS.LS.005, `packing-specs`) ayrı bir nav girdisi DEĞİL (Paketleme sekmesinin içindeki bir iç-görünüm düğmesi),
  bu yüzden `TABS`'ta değişecek bir `sub` yok; kodu zaten dosya başı yorumunda ve ekran içi metinlerde geçiyor.
- **Doğrulama:** `npm test` 833/833 yeşil (yalnızca `wo-form-pdf.test.js`'teki konum testi, EYS kodu sona taşınınca
  düzeldi). Tarayıcıda gerçek dev sunucusuna karşı uçtan uca denendi: `document.querySelectorAll('.mi-main')` ile
  TÜM nav alt yazıları tek tek doğrulandı (plandaki ile birebir); İş emri formu PDF'inin ham baytları Node'da ayrıca
  çözülüp `EYS.FR.002`'nin alt bilginin SONUNDA (hex dizge olarak) gerçekten yazıldığı doğrulandı (PDF metni WinAnsi
  hex dizgesi olarak yazılıyor, düz ASCII değil — bu yüzden basit bir metin arama ilk denemede YANILTICI "bulunamadı"
  sonucu verdi, test dosyasındaki `hexOf()` yöntemiyle doğru doğrulandı). Ürün Tanıtım Kartı önizlemesi tarayıcıda
  açılıp hint metninin doğru göründüğü teyit edildi; kartın kendi alt bilgisindeki `EYS.FR.001` basit bir HTML dizge
  birleştirmesi olduğu için (PDF değil) ayrıca bayt-düzeyinde doğrulamaya gerek görülmedi.
- **DENENMEDİ:** gerçek yazıcıdan baskıda `EYS.FR.001`/`EYS.FR.002`'nin okunabilirliği/konumu; Çizelgeleme↔EYS.FR.053
  eşleşmesinin kullanıcı tarafından teyidi.

### Fiyat çalışması: toplu PDF yükleme + sürükle-bırak + "bekliyor" rozeti (2026-11-18, kullanıcı isteği)

Kullanıcı (fabrika PC'sinin ağına bağlıyken, `192.168.1.50:3000`) iki şey istedi: (1) "Fiyat çalışması" ekranında
teknik resimler **tek tek** değil **toplu** yüklensin — "10 PDF seçsin, liste olarak çıksın, sonra her PDF için isim
girsin"; **yerinde** (ekranın üzerine doğrudan) sürükle-bırak da olsun. (2) Admin yeni bir çalışma yükleyince, bunu
dolduracak "usta"ya **bildirim gibi** bir işaret görünsün — gerçek bir mesaj/push DEĞİL ("direkt mesaj gibi bildirim
gitmesine gerek yok"), yalnız nav'da fark edilir bir şey.

- **Backend değişmedi.** `POST /api/planning/price-studies` zaten tek seferde bir PDF + `title`/`name` alıyordu;
  toplu yükleme TAMAMEN istemci tarafında, bu ucu SIRAYLA (bir dosya bitmeden ötekine geçmeden) çağırarak yapılır —
  yeni bir toplu uç İCAT EDİLMEDİ. Bir dosyanın reddedilmesi (geçersiz PDF, boyut limiti) DİĞERLERİNİ DÜŞÜRMEZ: her
  satır bağımsız dener, başarısız olan satırda "Yeniden dene" tek başına o dosyayı tekrar gönderir.
- **`dashboard/planning-price.js` `openUploadDialog`** (admin) artık tek dosya değil bir **liste** gösterir:
  her satırda dosya adı+boyutu, **düzenlenebilir başlık** (`titleFromName()`: dosya adından öneri — uzantı atılır,
  `_`/`-` boşluğa çevrilir; admin isterse değiştirir), durum (`◔ bekliyor` / `… yükleniyor` / `✓ yüklendi` / `✕ hata`
  + hata metni), "Kaldır" (yüklemeden önce listeden çıkar). Dosya eklemenin İKİ yolu: pencerenin kendi **dropzone**'u
  (`.pl-drop`, sürükle-bırak ya da tıklayıp çoklu dosya seçici) ve ana ekrandan **sürüklenerek** açılan pencere (aşağı
  bakın) — ikisi de AYNI `addFiles()`'tan geçer, aynı ad+boyutlu dosya iki kez eklenmez.
- **"Yerinde" sürükle-bırak (2026-11-18 isteğinin birebir kelimesi):** `renderPriceStudies`'in `host`'una (yalnız
  admin) `dragover`/`drop` dinleyicileri eklendi — PDF'ler **doğrudan listenin üzerine** bırakılınca (ayrıca pencereyi
  açmaya gerek YOK) `openUploadDialog` o dosyalarla AÇILIR. PDF olmayan dosyalar süzülür (`type==='application/pdf'`
  ya da `.pdf` uzantısı); hiçbiri PDF değilse `window.alert` ile uyarır, pencere açmaz.
- **Rozet — "bildirim gibi" (gerçek bir push/mesaj DEĞİL):** `dashboard/planning-view.js` `renderPlanningNav`'a
  eklenen `refreshFiyatBadge`: yalnız `canWrite('fiyat')` olan (usta) için `GET /api/planning/price-studies?
  status=bekliyor&limit=1`'in `total`'ını okuyup **"Fiyat çalışması" nav öğesine kırmızı bir sayı rozeti**
  (`.mi-badge`) basar. Nav sabit kaldığı için (yalnız sekme değişince yeniden çizilir, bkz. `app.js`) zamanlayıcı
  **bir KEZ** kurulur (`nav.dataset.wired` korumasıyla) ve **30 sn'de bir** tazeler — admin başka bir ekrandayken
  yeni bir çalışma yüklese bile usta ekranından ayrılmadan fark eder. **Grup kapalıyken rozet görünmez sorunu da
  çözüldü:** "Fiyat çalışması" `g-uretim` grubunun İÇİNDE; grup kapalıysa (`<details>` açık değilse) rozet DOM'da
  durur ama görünmez — bu yüzden `paintFiyatBadge` ayrıca grup başlığına (`.mi-grp-h`) küçük bir **nokta**
  (`.mi-grp-dot`) ekler, grup kapalıyken de "orada bekleyen bir şey var" belli olsun diye. İkisi de sayı/nokta
  0 olunca kendiliğinden kalkar.
- **Doğrulama:** `npm test` 833/833 yeşil (backend hiç değişmedi, bu tamamen dashboard/JS+CSS). Tarayıcıda gerçek
  dev sunucusuna (AUTH_DISABLED) karşı uçtan uca denendi: (a) sürükle-bırak ile iki dosya bırakılınca pencere o
  dosyalarla açıldı, her satırda dosya adından türetilen başlık önerisi doğru çıktı; (b) GERÇEK (geçersiz PDF
  içerikli) dosyalarla "Hepsini yükle" denendi → ikisi de `✕ hata "PDF kabul edilmedi: ..."` ile beklendiği gibi
  reddedildi, özet uyarı satırı ve "Yeniden dene" doğru göründü; (c) GERÇEK GEÇERLİ iki PDF (bu oturumda Node'da
  `backend/pdf-merge.js`'in kendi xref/offset deseniyle elle üretilip doğrulanmış minik bir PDF) ile tekrar denendi
  → ikisi de `✓ yüklendi`, API'den `title`'ların dosya adından doğru türetildiği (`REAL-TEST-ALPHA.pdf` →
  `"REAL TEST ALPHA"`) teyit edildi; (d) dialog kapanınca ana liste 2 kayıtla tazelendi VE **"Fiyat çalışması" nav
  rozetinde "2" ile "ÜRETİM" grup başlığında kırmızı nokta** gerçekten belirdi; (e) iki test kaydı `DELETE` ile
  silinince rozet ve nokta kendiliğinden kalktı. Test kayıtları temizlendi, gerçek veri bırakılmadı (bu özellik
  için gerçek bir PDF yüklenmedi — yalnız sentetik test verisiyle, hepsi silindi).
- **DENENMEDİ:** tarayıcının native dosya seçiciyle gerçek çoklu PDF seçimi (bu oturumda da, projedeki diğer çoklu
  dosya seçimi özellikleriyle aynı bilinen sınır — yalnız `DataTransfer`/`drop` olayı programatik olarak
  simüle edilerek test edildi, gerçek OS dosya seçici/gerçek sürükle-bırak hiç sürülemedi); 10+ dosyalık gerçek
  bir toplu yüklemenin süresi/kullanılabilirliği; rozetin 30 sn'lik tazeleme aralığının fabrika kullanımında
  yeterli/rahatsız edici olup olmadığı.

**Dolduruldıktan sonra da düzenlenebilir (aynı gün, kullanıcı isteği: "kaydettikten sonra düzenlenebilsin"):**
`dashboard/planning-price.js` `openDetailDialog` eskiden `p.status === 'bekliyor'` şartıyla formu bir KERE
gösterip sonra salt metne ("Dolduruldu: ...") dönüyordu — usta bir kez kaydedince hammadde/süre/not yanlış girilse
bile düzeltilemiyordu. Backend (`price-studies.js` `fill()`) zaten durum kontrolü yapmıyordu (yeniden çağırmayı hiç
engellemiyordu, yalnız `filled_at/filled_by` en son düzenleyene göre güncellenir) — bu yüzden **yalnız frontend
değişti**: `yazabilir` artık yalnız `canWrite('fiyat')` (duruma bakmaz), form HER ZAMAN gösterilir ve doluysa
değerler ÖNCEDEN DOLU gelir; gönder butonu ilk doldurmada "Kaydet", sonraki düzenlemelerde "Güncelle" yazar. Liste
satırındaki düğme de "dolduruldu" durumunda "Aç" yerine **"Düzenle…"** olur (yazabilen rol için). Salt-okunur
(yazamayan) roller değişmedi: dolu kaydı hâlâ yalnız metin olarak görür.
- **Doğrulama:** backend değişmediği için `npm test` 834/834 (sayı değişmedi). İzole bir test sunucusunda (geçici
  `PLANNING_DB_FILE`, gerçek dev veritabanına dokunulmadı) tarayıcıda uçtan uca denendi: gerçek bir PDF yüklendi →
  "Doldur…" ile ilk kayıt girildi (hammadde/süre/not) → liste "dolduruldu" + "Düzenle…" oldu → tekrar açılınca form
  aynı değerlerle ÖNCEDEN DOLU geldi, buton "Güncelle" yazdı → değerler değiştirilip kaydedildi → liste YENİ
  değerleri gösterdi. Test sunucusu/geçici veritabanı ve test PDF'i oturum sonunda tamamen silindi.
- **DENENMEDİ:** fabrika PC'sinde gerçek kullanım; aynı anda iki kişinin aynı kaydı düzenlemesi (son kaydeden
  kazanır, çakışma uyarısı yok — kasıtlı basit tutuldu, zaten tek bir ustanın doldurduğu bir ön-çalışma kaydı).

**Listede "Not" sütunu (2026-11-19, kullanıcı isteği):** ekran görüntüsünde listenin kalabalık göründüğünü, bir kaydın notu olup
olmadığını görmek için her satırı tek tek açmanın gerektiğini belirtti — "hepsinin içine girip açıklama var mı diye bakmakla
uğraşılmasın". `note` zaten `list()`'in döndürdüğü alanlardan biriydi (backend hiç değişmedi), yalnız ekranda hiç gösterilmiyordu.
`dashboard/planning-price.js` `draw()`'a **"Not"** sütunu eklendi (Süre ile Yüklendi arasında): not doluysa ortalanmış **✓** (hücrenin
`title`'ında tam metin — üzerine gelince görülür, açmaya gerek kalmadan), boşsa soluk **—** (`is-null`, CLAUDE.md §7 "okunamayan alan
görsel olarak ayırt edilir" kuralıyla aynı). Yeni, genel amaçlı `.tbl td.ctr,.tbl th.ctr{text-align:center}` yardımcı sınıfı eklendi
(`styles.css`, `.num`'un sağa-yaslama kardeşi) — ileride başka bir ekranda da tek-ikonluk bir sütun gerekirse yeniden kullanılabilir.
**Doğrulama:** backend değişmediği için `npm test` 871/871 (sayı değişmedi). İzole bir scratch sunucuda (geçici `PLANNING_DB_FILE`,
gerçek dev veritabanına dokunulmadı) iki test kaydı açılıp biri notlu biri notsuz dolduruldu; tarayıcıda listede notlu satırda ✓ +
hover'da tam not metni, notsuz satırda soluk — göründüğü doğrulandı. Scratch sunucu/dosyalar oturum sonunda tamamen silindi.
**DENENMEDİ:** fabrika PC'sinde gerçek kullanım.

### İş emrinde bitmiş adedi düzeltme — GEÇİCİ ÖZELLİK (2026-11-18, kullanıcı isteği)

Kullanıcının kendi tarifi: "İş emirlerinde adet düzeltme kısmına bitirdikten sonra da adet düzeltebiliyor olmak
lazım... bu geçici depoda yaratma akışına ters oluyor ama şu anda geçici depoda ürün yaratmıyor ya iş emrinini
bitirince... o yüzden bir oryantasyon süreci var yanlış girebiliyorlar şimdilik iş emri bittikten sonra da adetleri
düzenleyebilelim mikrodaki ürün akışını açınca kaldırırız." Yani: ustalar sistemi yeni kullanıyor ve "Bitir"
ekranında (elle adet override, zaten yalnız yönetici) yanlış adet girebiliyor; şimdiye kadar düzeltmenin tek yolu
**"Üretime geri al" + yeniden "Bitir"** idi (tezgahın o anki canlı sayacına göre yeniden hesaplar — geriye dönük bir
adet DÜZELTMESİ için uygun değil, tezgah telemetri olmadan ya da farklı bir sayaçla yeniden "bitirmek" gerekirdi).

- **Kasıtlı olarak GEÇİCİ:** bitmiş ürün depo akışı (`product-depot.js`, §6 "Bitmiş ürün depo akışı") iş emri
  bitince `result.produced`'ı okuyup (admin "Geçici depoya aktar…" ile elle tetiklediğinde) Mikro'ya gönderiyor;
  bu akış `PRODUCT_DEPOT_ENABLED` ile hâlâ KAPALI (fabrika PC'si/paketleme henüz sahada değil) olduğu için adedi
  dondurulmuş sonuçta doğrudan değiştirmek şimdilik risksiz. **O akış açılınca bu özellik KALDIRILMALI ya da
  kısıtlanmalı** (bkz. §10): düzeltilen adet, Geçiciye ZATEN gönderilmiş bir miktarı geriye dönük değiştiremez
  (`sendFinishTransfer`'ın delta'sı azalışta "zaten aktarıldı" der, negatif göndermez — ama Mikro'daki o eski,
  artık yanlış miktar kendiliğinden düzelmez).
- **Backend:** `backend/planning/planning.js` `correctFinishedQty(no, {qty, note?})` — yalnız `bitti` durumunda;
  adet 0–10.000.000 tam sayı, aynı değerle çağrılırsa reddedilir. `result_json`'daki `produced` YERİNDE güncellenir
  (diğer dondurulmuş alanlar — `from/to/cycle/programs/shifts/sample/warnings` — dokunulmaz); tamamen elle
  bitirilmiş (`finishWorkOrderManually`, `source:'elle'`) bir kayıtta `source` aynen `'elle'` kalır, telemetriden
  gelen/elle-adetli bir kayıtta `source:'elle-adet'` olur ve İLK (hiç düzeltilmemiş) adet `telemetryProduced`'da
  korunur (zincirleme düzeltmelerde bile değişmez — `finishWorkOrder`'ın kendi `elle-adet` override'ıyla AYNI alan,
  yeni bir alan İCAT EDİLMEDİ). Hedef sapması uyarısı (`finishWorkOrder` ile aynı metin) ve Geçiciye zaten
  gönderilmiş bir miktar varsa onu da bildiren bir uyarı döner (bilgi amaçlı, engellemez).
  **Hammadde rezervasyonu/tüketimi ve Mikro depo akışı YENİDEN HESAPLANMAZ** — bu düzeltme bilerek yalnız
  görüntülenen/raporlanan ÜRETİM ADEDİNİ düzeltir, finiş anındaki hammadde tüketimine dokunmaz (kapsam bilerek dar
  tutuldu: amaç veri-giriş hatasını hızlıca düzeltmek, finansal/stok kayıtlarını yeniden oynatmak değil).
- **Yetki:** `isemirleri` ekranı yapısal olarak `writable:false` (§6 "Esnek rol sistemi") — bu uç da `reopen`/
  `reassign-machine`/`finish-manual` ile AYNI desenle `policy.js`'e HİÇ KAYDEDİLMEDİ, varsayılan reddetten admin'e
  düşer. `POST /api/planning/work-orders/:no/correct-qty {qty, note?}`.
- **Arayüz:** `dashboard/planning-workorders.js` `openWorkOrderDialog` — bitmiş iş emrinde "Üretime geri al…"in
  yanına **"Adedi düzelt…"** (yalnız admin bu dialogu zaten açabiliyor); açılan kutuda şimdiki adet önceden
  doldurulmuş, yeni adet + isteğe bağlı not; kaydedince iş emri YERİNDE yeniden çizilir (liste/ilerleme/geçmiş hemen
  günceli gösterir), varsa uyarılar `window.alert` ile gösterilir. Geçmişte `adet-duzeltildi` → "adet düzeltildi".
- **Doğrulama:** `backend/planning/lifecycle.test.js`'e yeni test (durum/değer/tip doğrulamaları, zincirleme
  düzeltmede `telemetryProduced`'ın ilk değerde sabit kalması, `source:'elle'` kaydında değişmemesi, iptal edilmiş
  iş emride reddedilmesi) + `backend/auth/policy.test.js` (`correct-qty` admin-only). `npm test` 834/834 yeşil.
  **İzole bir test ortamında (gerçek sunucu süreci, geçici/boş `PLANNING_DB_FILE`, gerçek dev veritabanına HİÇ
  DOKUNULMADI) tarayıcıda uçtan uca denendi:** sentetik bir iş emri oluşturulup başlatıldı, elle adet=3 ile
  bitirildi, "Adedi düzelt…" ile önce 8'e (hedefin üstünde uyarısı), sonra 4'e (hedefin altında uyarısı)
  düzeltildi; liste ("4 · %80"), ilerleme çubuğu ve geçmiş listesi ("8 → 4 adet · tarayıcıdan test") hepsi doğru
  güncellendi. Test sunucusu/geçici veritabanı oturum sonunda tamamen silindi.
- **DENENMEDİ:** fabrika PC'sinde/gerçek kullanımda; Geçiciye zaten gönderilmiş bir iş emrinde düzeltme yapılıp
  sonra tekrar "Geçici depoya aktar…" denendiğinde gerçek Mikro'ya karşı davranış (yalnız kod okumayla ve uyarı
  metniyle sağlandı, `PRODUCT_DEPOT_ENABLED`/Mikro bu oturumda hiç açılmadı).

### İlk onay etiketi — A5 yapışkan etiket, numara alınınca otomatik basılır (2026-11-18, kullanıcı isteği)

Kullanıcının kendi tarifi: "bir tezgaha her yeni ürün bağlandığında 2 ürün alınıyor, çıkan ürünler içinden bunlar
ayrılıyor ve saklanıyor, bunların üstüne sticker yapıştırılıyor" — üretimden ayrılan bu 2 numune/ilk baskı
parçasına yapıştırılan fiziksel etiketin kendisi. Fotoğrafla verilen kâğıt etiketin alanları (TARİH, İLK BASKI/
NUMUNE NO, MÜŞTERİ ÜRÜN KODU, İŞ EMRİ NO, GKK RAPOR NO, OPERATÖR İSMİ, CNC NO) **EYS.FR.013'ün (İlk Baskı Onay /
Numune Takip Listesi) kendi alanlarıyla birebir aynı** — ayrı bir kayıt/kod/form İCAT EDİLMEDİ, bu zaten var olan
`first_approvals` kaydının tek-kayıtlık, A5 yapışkan-etiket görünümü. İstenen davranış: "ilk onay numarası
alındıktan sonra bunun pop upı çıksın, çıktısını alsın direkt" — numara alma akışı (Tezgah başı'ndaki "İlk onay
numarası al", "İş emrini düzenle"'deki "Numara al…", "İlk onay raporu" ekranındaki "İş emrinden numara al…" — **üçü
de AYNI paylaşılan `createFirstApproval` fonksiyonunu çağırıyor**, tek yeri değiştirmek hepsini kapsadı) artık
numara alınır alınmaz etiketi gösterir ve otomatik yazdırır.

- **Gerçek bir hata bulunup düzeltildi (bu özelliği eklerken fark edildi, kullanıcı bildirmedi):** "İlk onay
  raporu" listesindeki/basılan EYS.FR.013 formundaki **"CNC NO" sütunu HER SATIRDA HER ZAMAN BOŞTU** — `quality.js`
  `listApprovals()` kayıtları `#approvalView()`'den (yalnız `cncNo: machineNumber(a.machineId)` HESAPLAYAN yer)
  GEÇİRMİYORDU; `machineId` doluydu ama görünen `cncNo` asla hesaplanmıyordu. Tek kayıt okuma/oluşturma (`createApproval`,
  `updateApproval`) zaten doğruydu, yalnız LİSTE etkilenmişti. Düzeltildi: liste de `#approvalView()`'den geçer.
- **MÜŞTERİ ÜRÜN KODU, `cncNo` ile AYNI ilkeyle TAZE hesaplanır, kayıtta SAKLANMAZ** (kartın/kasanın "GKK rapor no"
  ve "İlk onay no" alanlarıyla AYNI felsefe, CLAUDE.md §6 "İLK ONAY NO" notu: donmuş bir anlık görüntü değil, O
  ANKİ değer): `quality.js` `#approvalView()` — iş emri bağlıysa (`a.woNo`) `w.customerCode` (iş emrinin zaten
  `resolveCustomerCode` ile çözülmüş alanı), yoksa (elle kayıt, yalnız ürün kodu) ürün kartından AYNI şekilde
  çözülür (`this.planning.db.getProduct` + `resolveCustomerCode`); ürün kartı da yoksa `null` (asla 0/boş string,
  CLAUDE.md §7 "okunamayan alan null" kuralı).
- **Etiket HTML'i:** `dashboard/planning-approvals.js` `approvalLabelHtml(a)` — Ürün Tanıtım Kartı'yla
  (`planning-card.js` `cardHtml`) **AYNI** `.pl-card`/`.pl-c-table`/`page:kart` CSS'i (A5, 8mm kenar boşluğu)
  yeniden kullanılır, yeni bir stil İCAT EDİLMEDİ (kullanıcının "ürün tanıtım kartıyla aynı boyutu" sözü bunu
  doğrudan istiyordu). Alt bilgi "EYS.FR.013 · Sistemden basıldı …" (diğer tüm basılan formlarla aynı desen).
- **Otomatik popup + yazdırma:** `createFirstApproval()`'ın başarı ekranı artık yalnız metin değil, etiketin
  KENDİSİNİ gösterir ve `printModal()` ile Ürün Tanıtım Kartı'nın "Kartı oluştur ve yazdır" akışıyla BİREBİR aynı
  desende otomatik yazdırma tetikler (**2026-11-25'te `setTimeout(printModal, 80)` → doğrudan `printModal()`
  çağrısına düzeltildi — mobil yazdırma bulgusu, bkz. §6 "Mobilde otomatik yazdırma"**); "Yeniden yazdır" düğmesi
  manuel tekrar basım için kalır (yazıcı/çıktı kaçırılırsa). Pencere `pl-form-dlg` sınıfını (ekranın geri kalanını
  gizleyip yalnız etiketi basan `body.pl-printing` CSS'i için) fonksiyonun BAŞINDA alır, yükleme/seçim
  ekranlarında da zararsız durur.
- **Doğrulama:** `backend/planning/quality.test.js`'e yeni assertionlar (iş emri bağlıyken `customerCode` ürün
  kartından TAZE çözülür; elle kayıtta da aynı; ürün kartı yoksa `null`, patlamaz; liste artık `cncNo`/`customerCode`
  taşır — bulunan hatanın regresyon testi). `npm test` 834/834 yeşil. **İzole bir test ortamında (gerçek sunucu
  süreci, geçici/boş `PLANNING_DB_FILE`, gerçek dev veritabanına HİÇ DOKUNULMADI) tarayıcıda uçtan uca denendi:**
  Tezgah başı'ndan gerçek bir iş emri için "İlk onay numarası al" → operatör adı girildi → numara alındı (İ26-001)
  → popup anında etikete döndü, 7 satır da (TARİH, İ26-001, gerçek müşteri kodu 601999999, iş emri no, GKK rapor
  no, operatör adı, CNC no 5) doğru çıktı; "Yeniden yazdır" hatasız çalıştı; "Kapat" ile pencere kapandı; Tezgah
  başı kartında "İlk onay: İ26-001" göründü; "İlk onay raporu" listesinde **CNC NO sütunu artık doğru "5" gösterdi**
  (önceki hatanın düzeldiği teyit edildi). Test sunucusu/geçici veritabanı oturum sonunda tamamen silindi.
- **DENENMEDİ:** gerçek yazıcıdan/etiket yazıcısından A5 baskı (sticker kâğıdına gerçek çıktı — ürün tanıtım
  kartının kendisi de aynı şekilde yalnız ekran/PDF görüntüleyicide doğrulanmıştı); fabrikada gerçek yapışkan
  etiket kâğıdıyla fiziksel kullanım; "İş emrini düzenle"/"İlk onay raporu" ekranlarındaki diğer iki giriş noktası
  (aynı paylaşılan fonksiyonu çağırdıkları için davranışları aynı olmalı, ama tek tek tıklanarak denenmedi).

**Listedeki her kayıttan etiketi yeniden yazdırma (2026-12-07, kullanıcı isteği):** o güne kadar etiketi yeniden
basmanın TEK yolu, numara alma işleminin BİTİŞ EKRANINDAKİ ("numara alındı") "Yeniden yazdır" düğmesiydi — pencere
kapandıktan ya da oturum değiştikten sonra bir kaydın etiketini tekrar basmanın yolu yoktu. "İlk onay raporu"
listesindeki HER SATIRA (admin dışı rollerde de, yalnız okuma — veri zaten listede/`#approvalView()`'de hazır,
yeni bir yazma yok) **"Etiketi yazdır"** düğmesi eklendi; `openApprovalLabel(a)` (`dashboard/planning-
approvals.js`, yeni) `createFirstApproval`'ın başarı ekranındaki AYNI `approvalLabelHtml(a)` + `printModal()`
çiftini yeniden kullanır — ikinci bir etiket şablonu İCAT EDİLMEDİ. Admin-only Düzenle/Sil sütunu artık her
zaman görünen bu düğmenin yanına eklenir (eskiden sütunun kendisi yalnız admin'e görünüyordu).
- **Doğrulama:** backend hiç değişmedi (liste zaten `customerCode`/`cncNo` taşıyordu), `npm test` 1022/1022
  yeşil. **Tarayıcıda gerçek dev sunucusuna (AUTH_DISABLED) karşı uçtan uca denendi:** "Elle kayıt…" ile bir
  test kaydı (İ26-001) açıldı → listede "Etiketi yazdır" düğmesi göründü → tıklanınca `approvalLabelHtml`
  penceresi doğru verilerle (TARİH, kod, ürün kodu, müşteri kodu, iş emri no, GKK kodu, operatör, CNC no) açıldı
  → "Yazdır" tıklanınca `window.print()` gerçekten tetiklendi (bu tarayıcı aracında native yazdırma penceresi
  sürülemediği için tarayıcı aracı burada bekledi — Ürün Tanıtım Kartı'nda da görülen AYNI bilinen ortam sınırı,
  JS'in başarıyla çağrıldığının kanıtı). Test kaydı `DELETE` ile temizlendi.
- **DENENMEDİ:** gerçek yazıcıdan A5 baskı; fabrika PC'sinde gerçek kullanım.

**Numara almadan önce ölçülen net gramaj zorunlu (2026-12-09, kullanıcı fabrika PC'sinden ekran görüntüsüyle
bildirdi):** gerçek bir örnekte (İş emri 2026001342) ilk onay numarası (İ26-1497) alınmış ama "Ölçülen net
gramaj" hiç girilmemişti — ölçüm atlanınca kart yanlış/eksik bilgiyle basılmış olabiliyordu. `createFirstApproval`
(`dashboard/planning-approvals.js`, Tezgah başı kartındaki doğrudan düğme VE "İş emrini düzenle"/"İş emri formu"
penceresindeki "Numara al…" düğmesi — İKİSİ DE bu TEK fonksiyonu çağırır, tek değişiklik noktası yeterli) artık
iş emrinin `measuredNetKg`'ı `null` ise numara formunu HİÇ göstermeden önce "Ölçülen net gramaj (gram)" alanını
zorunlu olarak sorar; tek "Gramajı kaydet ve numarayı al" gönderiminde önce `POST .../work-orders/:no/fields` ile
gramaj kaydedilir (var olan "İş emrini düzenle" akışıyla AYNI uç, ikinci bir yazma yolu İCAT EDİLMEDİ), hemen
ardından normal numara-alma isteği gönderilir. Zaten doluysa (ya da "yine de yeni numara al" ile tekrar alınıyorsa
— gramaj kalıcı olduğu için) alan hiç gösterilmez, davranış öncekiyle birebir aynı kalır.
- **Çağıran formlardaki "bayat alan" riski kapatıldı:** "İş emrini düzenle" (`dashboard/planning-workorders.js`)
  ve Tezgah başı "İş emrini düzenle" (`dashboard/planning-production.js`) dialoglarının KENDİ "Ölçülen net
  gramaj" girişi var; iç içe açılan `createFirstApproval` modalı gramajı kaydettikten sonra dış formun bu alanı
  hâlâ ESKİ (boş) değeri taşısaydı, kullanıcı dış formu "Kaydet"lerse yeni kaydı SESSİZCE SIFIRLARDI. Düzeltme:
  `createFirstApproval` artık döndürdüğü onay nesnesine `measuredNetKg`'ı da ekliyor (`a.measuredNetKg`), iki
  çağıran da `onDone` içinde bunu görünce kendi `measuredNetG` alanını VE yerel `w.measuredNetKg`'ı günceller.
- **Doğrulama:** backend hiç değişmedi (yalnız var olan `fields` ucu yeniden kullanıldı), `npm test` 1030/1030
  yeşil. **Tarayıcıda gerçek dev sunucusuna (AUTH_DISABLED) karşı uçtan uca denendi:** sentetik bir test iş emri
  (2026001205, SR001.013) açıldı → "İş emrini düzenle"deki "Numara al…" tıklanınca gramaj alanı ZORUNLU çıktı,
  boş gönderilince tarayıcının kendi "Lütfen bu alanı doldurun" uyarısıyla engellendi → "11,2" girilince TEK
  tıkla hem gramaj kaydedildi (geçmişte "güncellendi — ölçülen net gramaj (g): — → 11.2" olarak göründü) hem
  İ26-001 numarası alındı ve etiket doğru çıktı → dış "İş emrini düzenle" formu kapanmadan "Ölçülen net gramaj"
  alanının "11,2" ile GÜNCELLENDİĞİ doğrulandı (bayat-alan riski giderildi) → aynı iş emrinde ikinci kez "Numara
  al…" tıklanınca (gramaj artık dolu) alan hiç gösterilmeden doğrudan "yine de yeni numara al" ekranına geçti.
  Test iş emri iptal edildi, test onay kaydı `DELETE` ile silindi.
- **DENENMEDİ:** Tezgah başı kartındaki doğrudan "İlk onay numarası al" düğmesi (aynı fonksiyonu çağırır, ayrıca
  tek tek tıklanarak denenmedi — `refresh` callback'i zaten tüm kartı yeniden çektiği için bayat-alan riski yok);
  admin "Elle kayıt…" formu BİLİNÇLİ OLARAK bu gate'in dışında bırakıldı (iş emrine bağlı olmayan/tarihi geçmiş
  kayıtların kağıttan toplu aktarımı için, `woNo` versin ya da vermesin gramaj zorunlu değil).
- **Ölçülen üretim süresi de zorunlu (2026-12-11, kullanıcı isteği):** aynı gerekçe ve desenle `work_orders.measured_cycle_sec`
  (`planning-db.js`, `planning.js`, `wo-form-pdf.js` → `ÜRETİM SÜRESİ (sn) (ÜRETİM)` alanı) eklendi; `createFirstApproval`
  (`dashboard/planning-approvals.js`) `measuredCycleSec == null` ise "Ölçülen üretim süresi (sn) *" alanını zorunlu
  sorar ve gramajla birlikte `POST .../work-orders/:no/fields` ile kaydedip `a.measuredCycleSec` olarak çağıran
  formlara (`planning-workorders.js`, `planning-production.js`) geri yazar (bayat-alan koruması). Tarayıcıda dev
  sunucusunda ve `wo-form-pdf.js` çıktısıyla doğrulandı; 3 geçici test iş emri (`2026001208`–`2026001210`) ve 3 test
  onayı dev veritabanından temizlendi.
- **Bakım vardiya kadrosu düzeltmesi (2026-12-11, kullanıcı canlı kullanımda buldu):** v1.0.31'de bir vardiyadaki
  tüm isimler `", "` ile birleşip "Kim" alanına yazılıyordu (`Onur K., Salih, Mücahit`); artık `maintenance.js#personForShift`
  her kontrol tikinde (ve `runAutoTick`'te) o vardiyanın kadrosundan **rastgele tek bir isim** seçer (`random`
  enjekte edilebilir, `maintenance.test.js`'te testli; `dashboard/planning-maintenance.js` açıklaması güncellendi).
  `npm test` 1058/1058 yeşil. **v1.0.33'e girdi** (fabrika PC'sine henüz kurulmadı).

### Mobilde otomatik yazdırma — `setTimeout(..., 80)` kaldırıldı (2026-11-25, kullanıcı bulgusu)

Kullanıcı: "telefondan girince ürün tanıtım kartı bastırmaya çalışınca kartı oluştur ve yazdıra basınca yeni o
bastırma sekmesini açmıyor" — masaüstünde çalışan "Kartı oluştur ve yazdır" (Ürün Tanıtım Kartı, `planning-card.js`)
ve aynı desen "İlk onay numarası al" (`planning-approvals.js`, yukarıdaki bölüm) akışları mobil tarayıcıda
`window.print()`'i hiç tetiklemiyordu.

- **Kök neden:** ikisi de kartı/etiketi sunucudan ALDIKTAN (`await post(...)`) SONRA `draw()` ile ekranı yeniden
  çizip `setTimeout(printNow, 80)` / `setTimeout(printModal, 80)` ile yazdırmayı bir makrogörev (macrotask)
  GECİKTİRİYORDU. Masaüstü tarayıcılar `window.print()`'i neredeyse her zaman çalıştırır (gevşek kural), ama birçok
  mobil tarayıcı (özellikle iOS Safari, bazı Android WebView'ler) bunu bir popup gibi ele alıp yalnız "kullanıcı
  hareketinin (tıklamanın) hâlâ tazeyken" (transient activation) tetiklenen çağrıları kabul eder; `await`'ten sonra
  araya giren `setTimeout` bu pencereyi kapatıyor ve tarayıcı `window.print()`'i SESSİZCE yok sayıyordu (hata
  fırlatmaz, görünürde hiçbir şey olmaz — tam da kullanıcının gördüğü "hiçbir şey açılmıyor" semptomu).
- **Düzeltme:** her iki yerde de `setTimeout(fn, 80)` kaldırılıp `fn()` DOĞRUDAN, aynı `async` fonksiyonun devamında
  (hâlâ orijinal tıklamanın "sticky activation"ına bağlı sayılan ilk microtask zincirinde, EK bir makrogörev arası
  girmeden) çağrıldı: `planning-card.js` (`printNow()`) ve `planning-approvals.js` (`printModal()`). 80 ms'lik
  gecikmenin amacı (kartın/etiketin YENİ içerikle çizildiğinden emin olmak) zaten gereksizdi — `draw()`'un
  `innerHTML` ataması senkron olduğu için `window.print()` çağrıldığı anda DOM zaten güncel; ek bir bekleme
  gerekmiyordu.
- **Kapsam:** depoda `setTimeout(fn, 80)` + `print` kalıbının BAŞKA bir kopyası olup olmadığı grep ile tarandı,
  yalnız bu iki yer bulundu (ikisi de düzeltildi) — Ölçü föyü/Paketleme formu/diğer "Yazdır" düğmeleri hep
  SENKRON bir tıklama içinde çağrıldığı için bu sorunu hiç taşımıyordu (yalnız "önce sunucudan al, SONRA otomatik
  yazdır" akışları etkileniyordu).
- **Doğrulama:** `npm test` 936/936 yeşil (bu değişiklik saf dashboard JS, backend testine girmiyor). **Gerçek bir
  mobil tarayıcıda DENENMEDİ** (bu oturumda yalnız masaüstü tarayıcı aracı var) — düzeltme, mobil tarayıcıların
  popup/print engelleme sezgisi hakkındaki belgelenmiş davranışa (gecikmesiz, tıklamanın devamında çağrı) dayanır;
  masaüstünde davranış DEĞİŞMEDİ (hâlâ otomatik yazdırma tetikleniyor, yalnız bir makrogörev daha erken).
  **Sıradaki:** kullanıcı gerçek telefonunda "Kartı oluştur ve yazdır" ile tekrar denemeli; hâlâ açılmıyorsa sorun
  `setTimeout` DIŞINDA bir şeydir (ör. tarayıcının kendisi `window.print()`'i hiç desteklemiyor/kapatılmış olabilir)
  ve ayrıca araştırılmalı.

**ASIL KÖK NEDEN BULUNDU — `<dialog>` top-layer (2026-11-25, GERÇEK iPhone/Safari testiyle, aynı gün devam):**
yukarıdaki `setTimeout` düzeltmesi YETERSİZDİ — kullanıcı gerçek iPhone'da (normal Safari sekmesi, "ana ekrana
ekle" DEĞİL) hem otomatik yazdırmayı hem (ikinci bir TAZE, tamamen senkron dokunuşla) "Yeniden yazdır" düğmesini
denedi, **ikisi de yazdırma penceresini açmadı**. Ayırt edici test: AYNI telefon/Safari'de BAŞKA bir sitede
tarayıcının kendi menüsündeki "Yazdır" sorunsuz çalışıyordu — yani cihazda/Safari'de genel bir yazdırma engeli
YOKTU, sorun bu uygulamanın KENDİ `window.print()` çağrısındaydı.
- **Kök neden:** `printNow()`/`printModal()` çağrıldığı anda, kartın/etiketin içeriğini gösteren `<dialog>`
  (`openModal()`, `dlg.showModal()`) hâlâ **modal** haldeydi — yani tarayıcının "top layer"ında render ediliyordu.
  Bu, WebKit'in bilinen bir kısıtı: top-layer'daki (açık `<dialog>`'un `showModal()` hali, ya da Fullscreen API
  elemanları) içerik yazdırma hattına dahil edilmiyor ve `window.print()` **sessizce hiçbir şey yapmıyor** — ne
  hata fırlatıyor ne `afterprint` olayını hiç tetiklemiyor. Masaüstü Chrome/Edge bunu tolere ettiği için (top-layer
  içeriği yazdırmaya dahil ediyor) bu bozukluk daha önce fark edilmemişti; "Yeniden yazdır" gibi TAZE/senkron bir
  tıklamada bile sorun ayniydi çünkü mesele kullanıcı hareketinin zamanlaması değil, dialog'un modal durumuydu.
  (`printModal()`/`printNow()`'ın kendisi zaten `<dialog>` içeriğini `body.pl-printing` CSS'iyle basıyor —
  `styles.css`'teki `body.pl-printing dialog.pl-form-dlg{...}` kuralları — dialog'un modal/top-layer olup
  olmaması bu CSS seçicilerini etkilemiyor, yalnız `window.print()`'in top-layer içeriği görüp görmediğini.)
- **Düzeltme (tek, merkezi yer — `planning-common.js` `printModal()`):** yazdırmadan HEMEN önce o anda açık olan
  her `<dialog>` `.close(); .show();` ile **non-modal**'a indirilir (top-layer'dan çıkar; DOM/içerik/olay
  dinleyicileri DEĞİŞMEZ, yalnız modal durumu ve `::backdrop`'ı kaybolur), `window.print()` çağrılır, `afterprint`te
  `.close(); .showModal();` ile tekrar modal'a döndürülür. **`planning-card.js`'in kendi yinelenen `printNow()`
  kopyası kaldırıldı** (`const printNow = printModal;`) — artık TEK bir fonksiyon var, düzeltme otomatik olarak
  GKK/ilk onay/numune/hurda/ölçü föyü/paketleme formu/ürün tanıtım kartı/liste yazdırma dahil `printModal()`'i
  kullanan HER yeri kapsıyor (iş emri formu + PDF penceresi HARİÇ: o ayrı bir mekanizma, `frame.contentWindow.print()`,
  dokunulmadı — bkz. aşağıdaki "DENENMEDİ").
- **Mekanizma, gerçek tarayıcıda (bu makinenin dev sunucusu, Chromium tabanlı in-app tarayıcı; gerçek `data/
  planlama.db`, HİÇBİR veri yazılmadı) doğrudan denendi:** açık bir iş emri kartı önizleme penceresinde
  `dialog.matches(':modal')` önce `true`; `d.close(); d.show();` sonrası `false` (ama `d.open` hâlâ `true`,
  içerik/"Kartı oluştur ve yazdır" düğmesi hâlâ DOM'da) — yani demote adımı DOM seviyesinde veri/işlev kaybı
  olmadan çalışıyordu; `d.close(); d.showModal();` ile tekrar `matches(':modal') === true`'ya dönüyordu. **Bu
  izole DOM testi yanıltıcı çıktı** — mekanizmanın kendisi DOM'u bozmasa da gerçek yazdırma davranışını iki
  platformda da bozdu (bkz. hemen altındaki "GERİ ALINDI").

**GERİ ALINDI (2026-11-25, AYNI gün, kullanıcı iki ayrı gerçek test raporu verdi):** bu "dialog'u non-modal'a
indir" düzeltmesi **iki yeni bozukluk** çıkardı, ikisi de kullanıcının kendi gerçek testinde bulundu:
1. **Masaüstünde (Edge, Canon yazıcı önizlemesi):** aynı ürün tanıtım kartı artık **1 sayfa yerine 2 sayfaya**
   bölünüyordu (sayfa 1'de YIKAMA/KURUTMA/TAVLAMA/ÜRÜN RET'ten sonra büyük bir boş alan, sayfa 2'de yalnız HATA
   SEBEBİ/YENİDEN İŞLEM ADEDİ/HURDA ADEDİ satırları) — düzeltmeden ÖNCE bu AYNI kart türü "Toplam: 1 kağıt"
   basıyordu. Kesin kanıtlanmadı ama en olası açıklama: non-modal `<dialog>`'un ölçülen yüksekliği/genişliği
   modal (top-layer) halinden farklı bir "containing block" kullanıyor (top-layer dialoglar görünüme/viewport'a
   göre, non-modal'lar normal belge akışındaki en yakın konumlandırılmış atadan etkilenebiliyor) — `@page
   kart{size:A5 portrait}` + `max-height:none` kuralları buna rağmen içeriği tek sayfaya sığdıramadı.
2. **iPhone/Safari'de:** "Yeniden yazdır"a basınca kart penceresi **kapanıyor ama yazdırma sayfası hiç
   açılmıyordu** — yani `d.close()` sonrası `d.show()` ya hiç çalışmadı ya da WebKit bu ikisini aynı senkron
   adımda farklı yorumladı; önceki (düzeltmeden önceki) davranıştan (pencere açık kalıyor, yalnız print hiç
   tetiklenmiyordu) daha kötü bir sonuç — kullanıcı artık kartı bile göremiyordu.

Her iki bulgu da `printModal()`/`planning-approvals.js`'teki demote/restore mantığının **TAMAMEN GERİ ALINMASINA**
yol açtı: `printModal()` artık yalnızca `body.pl-printing` sınıfını ekleyip `window.print()`'i çağıran, bu
oturumdan ÖNCEKİ (basit) hâline döndü — dialog'un modal durumuna hiç dokunmuyor. `planning-card.js`'in kendi
yinelenen `printNow()` kopyasının kaldırılıp `printModal()`'e alias (`const printNow = printModal;`) yapılması
ZARARSIZ olduğu için KORUNDU (davranışı değiştirmiyor, yalnız tekrarı kaldırıyor).
**Sonuç: iPhone/Safari'de "Kartı oluştur ve yazdır" hâlâ yazdırma penceresini açmıyor — kök neden hâlâ
ÇÖZÜLMEDİ.** `<dialog>` top-layer/modal durumu teorisi kesin kanıtlanmadı (ve gerçek testte zarar verdiği için
bu YAKLAŞIMLA bir daha denenmemeli); kullanıcının gerçek iPhone/Safari ortamında uzaktan hata ayıklama
yapılamadığı için (bu oturumda yalnız masaüstü/Chromium tarayıcı aracı var) kök neden tek başına kod okumayla/
teoriyle bulunamıyor. **Sıradaki adım:** gerçek Safari'de canlı hata ayıklama (ör. Mac'ten Web Inspector ile
iPhone Safari'ye bağlanıp konsolu/ağı görmek) ya da çok daha küçük, tek değişkenli denemeler (yalnız `afterprint`
olayının hiç ateşlenip ateşlenmediğini ölçmek, `document.hidden`/`visibilitychange` ile çakışma olup olmadığına
bakmak gibi) — DOM'u riskli şekilde değiştiren (dialog modal/non-modal) bir yaklaşım yerine.

**ÇALIŞAN BİR YOL BULUNDU — Safari'nin kendi Paylaş→Yazdır'ı, ama kart 2 sayfaya bölünüyordu (AYNI gün, kullanıcı
devam etti):** `window.print()` JS çağrısı iPhone'da hâlâ hiçbir şey açmıyor, AMA kullanıcı bunun yerine
**Safari'nin kendi Paylaş menüsündeki "Yazdır"ı** (JS'i hiç çalıştırmayan, tarayıcı çerçevesinin kendi native
yazdırma yolu) kullanınca önizleme GERÇEKTEN açıldı — yalnız kart **1 sayfaya değil 2 sayfaya bölünüyordu**
(aynı bozukluk masaüstünde de — Edge/Canon G1010 önizlemesinde — görüldü, o zamanki demote/restore denemesinin
kalıntısı değil, kartın KENDİ içerik yüksekliğinin A5'e sığmamasıydı).
- **Hesap:** `.pl-card`/`.pl-c-table`'ın ESKİ boyutlarıyla (standart satır `height:64px`+`font-size:24px`, işlem
  satırları `height:46px`+`font-size:12.5px`, 10 standart + 4 işlem/ret satırı) toplam içerik yüksekliği ~900px
  idi; A5 (148×210mm) + `@page kart{margin:8mm}` ile kullanılabilir yükseklik yalnız ~733px (8mm kenar boşluklu
  194mm ≈ 733px @96dpi) — içerik zaten masaüstünde de SINIRDA, iOS'un kendi yazı tipi/satır yüksekliği
  hesaplaması biraz farklı render edince 2. sayfaya taşıyordu.
- **Düzeltme (`dashboard/styles.css`, `.pl-card`/`.pl-c-table`/`.pl-c-step`/`.pl-c-reject` kuralları):** standart
  satır `height:64px→34px`, değer `font-size:24px→15px`; işlem (YIKAMA/KURUTMA/TAVLAMA/ÜRÜN RET — hepsi
  `.pl-c-step` sınıfını paylaşıyor) satırı `height:46px→24px`, `font-size:12.5px→10px`; kart kenar boşluğu
  `14px 16px→8px 10px`, `max-width:520px→480px`; başlık/altbilgi da orantılı küçültüldü. Yeni toplam içerik
  yüksekliği ~500px — ~230px'lik geniş bir pay bırakıyor (iOS'un biraz farklı render etmesine dayanıklı).
  Bu CSS, hem EKRANDAKİ önizlemeyi hem BASILAN hâli etkiliyor (`@media print`'e özel değil, zaten öyleydi) —
  tarayıcıda gerçek sunucuya karşı görsel olarak doğrulandı (14 satırın TAMAMI tek ekranda, taşmadan görünüyor).
  **İlk onay etiketi de AYNI `.pl-card`/`.pl-c-table` CSS'ini paylaştığı için (§6 "İlk onay etiketi") bu
  düzeltmeden otomatik olarak yararlanıyor** — ayrı bir değişiklik GEREKMEDİ.
- **Ek, bağımsız bir sağlamlaştırma (aynı zamanda eklendi):** `body.pl-printing` sınıfı yalnız BİZİM
  `printModal()` JS'i çalışınca eklenir; kullanıcı Safari'nin Paylaş→Yazdır'ını kullanınca bu JS HİÇ ÇALIŞMAZ,
  sınıf hiç eklenmeyebilir (yalnız kullanıcı önce bizim "Yazdır" düğmemize BASIP başarısız olduysa sınıf
  `afterprint` hiç ateşlenmediği için ekranda "takılı" kalır — ki muhtemelen bu testte öyle olmuştu). Bunu
  ŞANSA bırakmamak için `styles.css`'teki `@media print` kuralları artık `body.pl-printing` ile PARALEL olarak
  `:has()` ile de tetikleniyor (`body:has(> dialog.pl-form-dlg[open])`, `dialog.pl-form-dlg[open]{...}`) — açık
  bir `.pl-form-dlg` TEK BAŞINA yeterli, JS sınıfı hiç gerekmiyor. Eski (JS tetiklemeli) kurallar AYNEN duruyor
  (paralel, ek bir seçici olarak eklendi, hiçbiri kaldırılmadı) — bu yüzden masaüstündeki davranış da DEĞİŞMEDİ.
**DOĞRULANDI — GERÇEK iPhone'da ÇALIŞIYOR (AYNI gün, kullanıcı test etti):** kullanıcı gerçek telefonunda tekrar
denedi: **kendi "Yazdır" düğmemiz (`window.print()` JS çağrısı) artık ÇALIŞIYOR** — kullanıcının kendi yorumu,
sorunun aslında `window.print()`'in hiç açılmaması DEĞİL, kartın 2 sayfaya bölünmesi yüzünden "çalışmıyor gibi
göründüğü" idi (bu kesin kanıtlanmadı ama gözlemle tutarlı: tek sayfaya sığınca JS yolu da düzgün çalıştı).
Yalnız yazı biraz KÜÇÜK kaldığı için kullanıcı büyütülmesini istedi.
- **İkinci tur (AYNI gün):** standart satır `height:34px→42px`, değer `font-size:15px→18px`; işlem satırı
  (`.pl-c-step`) `height:24px→30px`, `font-size:10px→11.5px`; ÜRÜN RET vurgusu `10.5px→12px`; kart kenar boşluğu
  `8px 10px→9px 11px`; başlık/altbilgi orantılı büyütüldü. Yeni toplam içerik yüksekliği ~606px — ~733px'lik
  bütçeden hâlâ ~127px pay bırakıyor (ilk turdaki ~500px'ten belirgin büyük, eski bozuk ~900px'in çok altında).
  Tarayıcıda gerçek sunucuya karşı görsel olarak doğrulandı (14 satır hâlâ taşmadan tek görünümde).
- **Sonuç: Ürün Tanıtım Kartı VE İlk Onay Etiketi artık iPhone/Safari'de (hem bizim "Yazdır" düğmemizle hem
  Paylaş→Yazdır ile) tek sayfaya sığıyor ve kullanıcı tarafından çalışır olarak doğrulandı.**
- **DENENMEDİ:** bu ikinci boyut turunun da gerçek telefonda AYRICA doğrulanması (yalnız ilk tur — 500px — gerçek
  telefonda test edildi; 606px'lik bu tur şimdilik yalnız masaüstü tarayıcıda görsel olarak kontrol edildi);
  `:has()` seçicisinin gerçek Safari'de pseudo-class desteği (dolaylı olarak çalıştığı anlaşılıyor, ama ayrıca
  doğrulanmadı); Android/diğer mobil tarayıcılarda davranış.

### Çevrim karşılaştırma — Analiz'e yeni ekran (2026-12-11, kullanıcı isteği)

Kullanıcı: "gerçekleşen saniye ve mikrodaki planlanan saniyeyi karşılaştırma amaçlı bir ekran bir tablo şeklinde
gösterecek direkt ürün bazlı da olabilecek gün bazlı da olabilecek ürün aratıp onun üzerinden de olabilir ya da
mesela 15 ürün seçip onlar üzerinden de olabilir bunları bir tabloya dökecek sonra istenmesi durumunda bunları
excel haline de getirip çıktı olarak vermlei." İki netleştirme (`AskUserQuestion`, ikisi de önerilen seçenekle
onaylandı): "gerçekleşen saniye" = **ölçülen çevrim süresi** (tezgahın kendi çevrim sayacı, duruş/bekleme dahil
değil — Verimlilik'in `measuredCycleSec`'iyle AYNI kaynak, "ayrılan süre ÷ adet" DEĞİL); ürün/gün görünümleri
**iki ayrı görünüm anahtarı** (Verimlilik'in Özet/Matris/Günlük toggle'ıyla AYNI desen).

- **Yeni ekran `cevrimkarsilastirma`** (Analiz grubu, Verimlilik ile Çizelgeleme arasında; `writable:false` —
  salt rapor, Verimlilik'le AYNI sınıf). Göçle gelen roller otomatik almadı (diğer yeni ekranlarla aynı ilke),
  admin Ayarlar > Roller'den verir.
- **İkinci bir "gerçek adet/çevrim" hesabı İCAT EDİLMEDİ:** `efficiencyReport`'un segment toplama döngüsü
  `Planning#gatherSegments({from,to,machine,now})`'a çıkarıldı (davranışı BİREBİR aynı kalacak şekilde — ek
  işlem düzeltmesi dahil tek yerde uygulanıyor), hem `efficiencyReport` hem yeni `cycleCompareReport` bunu
  PAYLAŞIR. `efficiency.js`'e `cycleMetrics(list)` (ölçülen/planlanan hesabının `productRows` ile paylaşılan
  çekirdeği) ve `productDayRows(segs)` (ürün × GÜN kırılımı, `productRows`'un `stockCode` yerine `tarih|stockCode`
  anahtarıyla gruplanan hâli) eklendi.
- **`stockCodes` filtresi verilmezse `products` TÜM ürünleri döner** (hem "Ürün bazlı" tablosu hem "Gün bazlı"nın
  ürün seçimi için kaynak), **`days` ise BİLEREK BOŞ kalır** (yüzlerce ürün × onlarca gün boşuna hesaplanmasın);
  `stockCodes` verilince ikisi de o ürünlere daralır. `cycleCompareCsv(query, 'urun'|'gun')` aynı `csvDocument`
  (BOM, `sep=;`, ondalık virgül) deseniyle Fark (sn)/Fark (%) sütunları ekler.
- **Ürün seçimi için AYRI bir arama ucu/çoklu-seçici İCAT EDİLMEDİ:** "Ürün bazlı" tablosunun kendisi zaten
  istemci tarafında aranabilir (Verimlilik'in Ürün sekmesindeki `matchesSearch` deseni) ve her satırın onay
  kutusu (Hammadde ekranının "Seçilenleri işaretle" deseninin AYNISI) "Gün bazlı"ya aktarılacak ürünleri seçer —
  "bir ürün aratıp seç" ile "15 ürün seç" aynı tabloda, ikinci bir bileşen olmadan çalışır. Seçili ürünler her
  iki görünümde de kaldırılabilir çiplerle (`×`) gösterilir, tarih/tezgah değişiminde kaybolmaz.
- **Uçlar:** `GET /api/planning/cycle-compare?from=&to=&machine=&stockCodes=` (virgülle ayrılmış liste) ·
  `.../cycle-compare.csv?...&view=urun|gun`; `#dayRange`/`#machine` doğrulaması `efficiency` ile AYNI (geçersiz
  tarih/tezgah 400).
- **Dosyalar:** `backend/planning/efficiency.js` (`cycleMetrics`, `productDayRows`), `backend/planning/planning.js`
  (`#gatherSegments`, `cycleCompareReport`, `cycleCompareCsv`), `backend/planning/routes.js`, `backend/auth/policy.js`,
  `shared/screens.js`/`dashboard/screens.js`, `dashboard/planning-cycle-compare.js` (yeni), `dashboard/planning-view.js`
  (TABS + `g-analiz` grubu), `dashboard/app.js` (hash yönlendirme — Numune'de bir kez unutulan bu adım bilerek
  kontrol edildi), `dashboard/styles.css` (`.chip-x`, `.cc-diff`/`.is-over`/`.is-under`).
- **Testler:** `backend/planning/efficiency.test.js` (3 yeni: `productDayRows` saf fonksiyon — gün/stok koduna
  göre gruplama ve sıralama —, `cycleCompareReport` — boş/dolu `stockCodes`, gün kırılımının yalnız seçilince
  hesaplanması —, `cycleCompareCsv` — iki görünüm, fark sütunları) + mevcut HTTP testine `cycle-compare`
  assertion'ları eklendi + `backend/auth/policy.test.js`/`backend/apps.test.js`/`backend/features.test.js`
  (yeni ekranın sabit sekme sayısı/listesi, diğer yeni ekranlarla aynı desen). `npm test` 1036/1036 yeşil.
- **Tarayıcıda gerçek dev sunucusuna (bu makinenin gerçek verisi) karşı UÇTAN UCA doğrulandı:** nav'da "Analiz"
  grubunda doğru sırada göründü; "Ürün bazlı" gerçek 2 ürünü (SR049.013, ek-işlem-düzeltmeli bir test ürünü)
  doğru planlanan/ölçülen/fark ile gösterdi; bir ürünü onay kutusuyla seçip "Gün bazlı"ya geçince gerçek gün-gün
  kırılım (üretim olmayan günlerde ölçülen/fark tire, olan günlerde doğru değer) çıktı; CSV ucu (`fetch` ile)
  doğru `sep=;`/başlık/sütunları döndü; arama kutusu istemci tarafında doğru filtreledi; seçim çipini "×" ile
  kaldırınca "Gün bazlı" boş-durum mesajına döndü ve CSV linkindeki `stockCodes` kalktı; konsolda hata yok.
- **DENENMEDİ:** gerçek yazıcıdan/Excel'de açılan CSV'nin görünümü (yalnız `fetch` ile ham metin doğrulandı);
  çok sayıda (50+) ürünün olduğu gerçek bir aralıkta "Ürün bazlı" tablosunun performansı; izleyici/operatör gibi
  admin-dışı bir rolün bu ekrana erişimi (henüz hiçbir role verilmedi, yalnız admin'in `grants` kontrolü atlandığı
  için AUTH_DISABLED ile test edildi).

### Hurda analizi — Analiz'e yeni ekran (2026-12-09, kullanıcı isteği)

Kullanıcı: "hurda analizi yapılması isteniyor mesela üretimde çıkan hurdalar ve paketlemede çıkan hurdalar
birleşsin ve eğer üretilen adet (hurda adeti değil) 2000 den fazlaysa bununla ilgli bir analiz yapılması isteniyor
mesela 3000 adet yapılmış 300 hurda çıkmış işte hurda oranı %10 bunun 100 tanesi paketlemede 200 tanesi üretimde
fark edilmiş gibi." Üç netleştirme (`AskUserQuestion`, biri yanlış anlaşılıp örnekle TEKRAR soruldu):
- **Hesap kapsamı: ÜRÜN BAZINDA TOPLANIR** (önerilen "her iş emri ayrı" DEĞİL) — aynı ürünün seçili tarih
  aralığındaki TÜM iş emirleri birlikte değerlendirilir; "3000 adet yapılmış, 300 hurda çıkmış" bir ürünün
  toplamınadır, tek bir iş emrine değil.
- **Kapsanan iş emirleri: yalnız BİTMİŞ** (üretilen adet dondurulmuş/kesin; üretimdeki canlı sayımla rapor
  değişmesin).
- **Üretimde (Hurda Girişi/karantina) hurda sayısı — hangi alan esas:** bir kayıtta HEM kendi "Hurda miktarı"
  alanı (genelde Excel'den/elden girilen toplam) HEM o kayda bağlı tashih (EYS.FR.049) kayıtlarının kendi hurda
  toplamı olabilir, bunlar FARKLI sayılar olabilir. İlk soru anlaşılmayınca somut bir örnekle ("50" kaydın kendi
  alanı, "10+15=25" tashihlerin toplamı, "75" ikisinin toplamı) tekrar soruldu: **kaydın kendi alanı, yoksa
  tashih toplamına düş** (önerilen) — **ASLA TOPLANMAZ** (aynı hurda iki ayrı yerde kayıtlıysa iki kez sayılmasın).

- **Yeni ekran `hurdaanalizi`** (Analiz grubu, Çevrim karşılaştırma ile Çizelgeleme arasında; `writable:false` —
  salt rapor, Verimlilik/Çevrim karşılaştırma ile AYNI sınıf). Göçle gelen roller otomatik almadı (diğer yeni
  ekranlarla aynı ilke), admin Ayarlar > Roller'den verir.
- **İki ayrı hurda kaydı, TEK raporda birleştirilir:** paketlemede fark edilen hurda (`packing_rows.scrap_qty`,
  §6 "Paketleme formu (EYS.FR.007)") ile Hurda Girişi/karantinada fark edilen hurda (`quarantine_entries`/
  `quarantine_corrections`, §6 "Hurda Girişi"). **İkinci bir Mikro/telemetri kaynağı İCAT EDİLMEDİ** — ikisi de
  zaten var olan modüllerin kendi verisi; yeni olan yalnız "bitmiş iş emri → bu iki kaynaktan hurda" eşleştirmesi.
- **Yeni, saf modül `backend/planning/scrap.js`:** `scrapRatePct(produced, totalScrap)` (üretilen 0/bilinmiyorsa
  `null`, CLAUDE.md §7 — asla 0 değil) ve `groupScrapByProduct(rows)` (satırları `codeKey`'e göre toplar,
  `totalScrap`/`scrapRate`'i TÜRETİR, hurda oranına göre azalan sıralar). `Quarantine` sınıfına yeni
  `scrapForWorkOrder(woNo)` (`quarantine.js`) — bir iş emrine bağlı TÜM kayıtların hurdasını yukarıdaki "kendi
  alanı, yoksa tashih toplamı" kuralıyla TEK sorguda toplar (N+1 yok); `get()`'ten FARKLI, amaca özel.
- **`Planning#scrapReport`/`scrapCsv`** (`planning.js`, `efficiencyReport`'un `materialConsumption`/
  `listFinishedBetween` deseniyle AYNI iskelet): `[from,to]` aralığında BİTEN iş emirlerini (`listFinishedBetween`)
  okur, her biri için `packing.forWorkOrder(w.no).scrap` (ZATEN VAR OLAN aggregate, yeni kod YAZILMADI) +
  `quarantine.scrapForWorkOrder(w.no)` çağırır, `groupScrapByProduct` ile ürün bazında toplar, yalnız TOPLAM
  üretilen adedi `minProduced`'i (varsayılan 2000, kullanıcının kendi sayısı) AŞAN ürünleri döner. `stockCodes`
  verilirse (Çevrim karşılaştırma'daki `stockCodes` ile AYNI desen) o ürünlerin TEK TEK iş emirleri `orders`'ta da
  döner — "bu ürünün 300 hurdasının hangi iş emrinden geldiği" sorusuna drill-down. `machine` filtresi de var
  (diğer Analiz ekranlarıyla tutarlılık için eklendi, kullanıcı ayrıca istemedi).
- **Ekran, Çevrim karşılaştırma'daki İKİ GÖRÜNÜMLÜ AYNI deseni kullanır** (`dashboard/planning-scrap.js`): "Ürün
  bazlı" (varsayılan, istemci tarafında aranabilir, onay kutusuyla seçilir) ve "İş emri bazlı" (seçili ürün(ler)in
  TEK TEK hangi iş emrinden ne kadar hurda geldiği). Tarih aralığı/tezgah/eşik (`Üretilen adet >`, varsayılan 2000,
  elle değiştirilebilir) kontrolleri; iki görünümün de kendi CSV indirme bağlantısı.
- **Dosyalar:** `backend/planning/scrap.js` (yeni), `backend/planning/quarantine.js` (`scrapForWorkOrder`),
  `backend/planning/planning.js` (`#scrapRowOf`, `scrapReport`, `scrapCsv`), `backend/planning/routes.js`,
  `backend/auth/policy.js`, `shared/screens.js`/`dashboard/screens.js`, `dashboard/planning-scrap.js` (yeni),
  `dashboard/planning-view.js` (TABS + `g-analiz` grubu), `dashboard/app.js` (hash yönlendirme).
- **Testler:** `backend/planning/scrap.test.js` (yeni, 6 test: `scrapRatePct`/`groupScrapByProduct` saf fonksiyon,
  `scrapForWorkOrder` — kaydın kendi alanı tashih toplamını EZER, ikisi TOPLANMAZ, birden fazla kayıt TOPLANIR —,
  `scrapReport` uçtan uca — ürün bazında toplama, eşik filtresi, aralık dışı iş emrinin karışmaması, tezgah
  filtresi, drill-down, geçersiz eşik hatası —, `scrapCsv` iki görünüm, HTTP) + `backend/auth/policy.test.js`/
  `backend/apps.test.js`/`backend/features.test.js` (yeni ekranın sabit sekme sayısı/listesi, diğer yeni
  ekranlarla aynı desen). `npm test` 1045/1045 yeşil.
- **Tarayıcıda gerçek dev sunucusuna (bu makinenin gerçek verisi) karşı UÇTAN UCA doğrulandı — kullanıcının KENDİ
  örneğiyle BİREBİR:** gerçek bir ürüne (SR017.013, zaten 28 gerçek iş emriyle üretimde) GEÇİCİ bir test iş emri
  eklendi (elle bitirilen, 3000 adet), paketleme satırı (100 hurda) ve Hurda Girişi kaydı (200 hurda) bu iş
  emrine bağlandı; "Ürün bazlı" tablo GERÇEKTEN "3.000 üretilen · 100 paketleme hurda · 200 üretim hurda · 300
  toplam · %10" gösterdi (kullanıcının "3000 adet yapılmış, 300 hurda çıkmış, %10, 100'ü paketlemede 200'ü
  üretimde" örneğiyle BİREBİR); ürün seçilip "İş emri bazlı"ya geçince TEK iş emri (2026001206, CNC-01, bugünün
  tarihi) aynı dökümle doğru çıktı; CSV (`fetch` ile) doğru `sep=;`/başlık/Türkçe tırnak kaçışı içeriyordu; eşik
  (2000) altına düşen ayrı bir test de (deneme sırasında) doğru şekilde listeden dışarıda kaldığı görüldü.
  **Test verisi oturum sonunda tamamen temizlendi:** Hurda Girişi kaydı silindi, paketleme satırı iptal edildi
  (`voidRow`), test iş emri "Üretime geri al" ile `planlandı`'ya döndürülüp `cancelWorkOrder` ile `iptal` edildi
  (iş emrinde silme ucu yok, iptal = temizlik — diğer oturumlardaki aynı yöntem); gerçek ürün kartı (SR017.013)
  ve onun 28 gerçek iş emri hiç DOKUNULMADAN kaldı, rapor sonrasında yeniden sorgulanıp iz kalmadığı doğrulandı.
- **DENENMEDİ:** gerçek yazıcıdan/Excel'de açılan CSV'nin görünümü (yalnız `fetch` ile ham metin doğrulandı); bu
  makinenin dev veritabanında henüz GERÇEK bir hurda kaydı yok (yalnız test verisiyle denendi) — fabrika PC'sinde
  hem Paketleme hem Hurda Girişi ekranları gerçek kullanıma girince bu raporun gerçek, organik veriyle nasıl
  davrandığı (özellikle "kaydın kendi alanı mı tashih toplamı mı" kuralının pratikte isabeti) ayrıca gözlenmeli;
  izleyici/operatör gibi admin-dışı bir rolün bu ekrana erişimi (henüz hiçbir role verilmedi).

**İkinci sekme — "Miktarlar" (2026-12-16, kullanıcı isteği, gerçek fabrika ekran görüntüleriyle netleşti):**
yukarıdaki "Analiz" yalnız bitmiş iş emirlerinin TOPLAM hurda oranını (eşiklenmiş) gösteriyordu; kullanıcı
bunun YANINA, KAYNAĞA göre üç ayrı başlık gösteren bağımsız bir görünüm istedi: **Paketleme** (paketleme
formunun kendi hurda sütunu, attığı ekran görüntüsündeki "HURDA" sütunu) · **Üretim** ve **Müşteri** (Hurda
Girişi/karantina kayıtlarının "uygunsuzluk tespit yeri" alanına göre — attığı ekran görüntülerinde bu alan ya
"ÜRETİM" ya "MÜŞTERİ" yazıyor — ikiye ayrılmış **parti miktarı + hurda miktarı** çifti). Kullanıcının kendi
sözü: "ama hurda analizi ekranı var ya oradaki ekran silinmesin, bunu yeni bir tab olarak yapacağız… kırmızı
kutu olan yere iki buton koyulsun biri analiz diğeri de miktarlar gibi."
- **"Analiz" HİÇ DEĞİŞMEDİ** (kod/davranış/API birebir aynı kaldı) — yalnız `dashboard/planning-scrap.js`'in
  dış kabuğu değişti: `renderScrap(host)` artık yalnız bir ÜST DÜZEY "Analiz"/"Miktarlar" sekme geçişi (segment
  düğmeleri, `.seg.pl-tabs` — "Ürün bazlı/İş emri bazlı" alt-sekmesiyle AYNI bileşen) yönetir; eski `renderScrap`
  gövdesinin TAMAMI `renderScrapAnalysis(host)` adıyla, İÇİNDE TEK SATIR DEĞİŞMEDEN yeniden adlandırıldı —
  `host` artık dış `renderScrap`'in verdiği `topBody` alt-bölmesine işaret ediyor, fonksiyonun kendisi bunu
  bilmiyor bile. **Olay dinleyici çakışması riskinden kaçınmak için üst sekme düğmeleri AYRI bir kapsayıcıya
  (`topTabs`, kendi `addEventListener`) bağlandı** — `renderScrapAnalysis`/yeni `renderScrapQuantities` kendi
  `host.onclick=`/`host.onchange=`/`host.oninput=` ATAMALARINI (property assignment, `addEventListener` değil)
  serbestçe kullanmaya devam ediyor, ikisi birbirini EZMEZ (farklı mekanizmalar, farklı elemanlar).
- **"Miktarlar" tarih/tezgah/eşik/iş emri filtresi TAŞIMAZ, BİLEREK** (kullanıcı bunu istemedi; "Analiz"in
  aksine Hurda Girişi kayıtlarının ÇOĞU hiç iş emrine bağlanmıyor — kullanıcının attığı ekran görüntülerindeki
  H000015/H000010 kayıtlarının ikisi de "İş emri: (bağlı değil)" — bu yüzden iş emri bazlı bir filtre bu
  kayıtların çoğunu zaten kapsam dışı bırakırdı): TEK istek, TÜM zamanların toplamı.
- **Yeni saf fonksiyonlar `backend/planning/scrap.js`:** `classifyDetectedAt(value)` — "uygunsuzluk tespit
  yeri" serbest metnini `'uretim'`/`'musteri'`/`null`'a eşler; CLAUDE.md'nin daha önce EYS.LS.018 incelemesinde
  belgelediği GERÇEK yazım hatalarını ("ÜRETTİM", "ÜRTİM") da kapsar (foldTr ile büyük/küçük harf + Türkçe harf
  duyarsız); tanınmayan bir değer (ör. gerçek veride de görülen "PAKETLEME", ya da boş) HİÇBİR gruba girmez —
  sessizce tahmin edilmez. `groupScrapQuantities({packingRows, quarantineRows})` — üç kaynağı ürün (codeKey)
  bazında TEK satıra birleştirir, sütunlar AYRI kalır/TOPLANMAZ (yalnız görüntü için `totalScrap` = paketleme +
  üretim hurda + müşteri hurda türetilir — parti miktarları toplama girmez), hiçbir sütunu dolu olmayan ürün
  elenir, `totalScrap`'e göre azalan sıralanır.
- **`backend/planning/packing.js#scrapByProduct()`** (yeni): paketlemede fark edilen hurdanın ürün bazında
  TÜM-ZAMANLAR toplamı (`GROUP BY code_key HAVING SUM(scrap_qty) > 0`, iptal edilen satırlar hariç) — iş emri
  bağlantısı/tarih filtresi YOK, `forWorkOrder()`'dan (iş emri bazlı) FARKLI, amaca özel yeni bir sorgu.
- **`backend/planning/quarantine.js#quantitiesByProduct()`** (yeni): `scrapForWorkOrder`'ın AKSİNE iş emrine
  bağlı olma şartı YOK (TÜM kayıtlar taranır); her kaydı `classifyDetectedAt` ile sınıflar, ürün anahtarı önce
  kaydın KENDİ `stockCode` alanından (foldTr), boşsa `productLabel`'den türetilir (karantina kayıtları
  `products` tablosuyla hiç bağlanmadığı için — bkz. dosya başı — gerçek bir FK yok, bu bilinçli bir fallback).
  Aynı "kendi `scrapQty`'si varsa o, yoksa tashih toplamı — ikisi TOPLANMAZ" kuralı (`scrapForWorkOrder` ile
  AYNI, N+1 olmadan TEK sorguda) burada da geçerli.
- **`Planning#scrapQuantitiesReport()`/`scrapQuantitiesCsv()`** (`planning.js`): yalnız `packing.scrapByProduct()`
  + `quarantine.quantitiesByProduct()`'ı çağırıp `groupScrapQuantities`'e veren ince bir birleştirici — yeni bir
  hesap İCAT EDİLMEDİ, var olan iki modülün kendi sorgularını birleştiriyor.
- **Uç/yetki:** `GET /api/planning/scrap-quantities[.csv]` — `scrap-report`'un (`hurdaanalizi`/`read`) AYNI
  ekran/yetkisi, ikinci bir ekran id'si İCAT EDİLMEDİ (kullanıcının kendi sözü: "aynı ekranda yeni bir tab").
- **Dosyalar:** `backend/planning/scrap.js` (`classifyDetectedAt`, `groupScrapQuantities`), `packing.js`
  (`scrapByProduct`), `quarantine.js` (`quantitiesByProduct`), `planning.js`, `routes.js`, `backend/auth/policy.js`,
  `dashboard/planning-scrap.js` (dış `renderScrap` kabuğu + `renderScrapQuantities`).
- **Testler:** `backend/planning/scrap.test.js`'e 6 yeni test (`classifyDetectedAt` — bilinen yazım hataları +
  tanınmayan değer —, `groupScrapQuantities` saf birleştirme + eleme + sıralama, `quantitiesByProduct` —
  Üretim/Müşteri ayrımı + iş emrine bağlı OLMAYAN kayıtların da sayılması + tanınmayan değerin hiçbir gruba
  girmemesi —, `scrapQuantitiesReport` uçtan uca, `scrapQuantitiesCsv`, HTTP) + `packing.test.js`'e 1 yeni test
  (`scrapByProduct`: iptal edilen ve hurdasız satırların dışarıda kalması) + `backend/auth/policy.test.js`.
  `npm test` 1107/1107 yeşil.
- **Tarayıcıda izole bir scratch sunucuda (`PLANNING_DB_FILE` geçici, `AUTH_DISABLED=1`; gerçek `data/
  planlama.db`'ye HİÇ DOKUNULMADI, sonradan da doğrulandı) uçtan uca denendi:** iş emrine BAĞLI OLMAYAN iki
  paketleme satırı (12+8 hurda) ve iş emrine BAĞLI OLMAYAN iki karantina kaydı ("ÜRETİM" 777 parti/30 hurda,
  "MÜŞTERİ" 15 parti/3 hurda) GERÇEK API çağrılarıyla eklendi; "Miktarlar" sekmesi gerçekten 20 paketleme/777-30
  üretim/15-3 müşteri/53 toplam gösterdi (tüm sayılar elle doğrulandı); "Analiz" sekmesine geri dönünce ekran
  TAMAMEN eski hâline (tarih aralığı, tezgah, eşik, "bu aralıkta üretilen adedi 2.000'den fazla ürün yok" —
  seeded veri hiç iş emrine bağlı olmadığı için doğru şekilde boş) döndü — iki sekmenin veri kaynaklarının
  GERÇEKTEN bağımsız olduğu da bu şekilde doğrulandı; CSV ucu (`fetch`, UTF-16LE+BOM) doğru `sep=;`/başlık/
  satırları döndürdü; ikinci bir ürün eklenince istemci tarafı arama kutusu (`matchesSearch`, "Ürün bazlı"
  alt-sekmesiyle AYNI desen) sunucuya gitmeden doğru filtreledi; konsolda hata yok.
- **DENENMEDİ:** gerçek yazıcıdan/Excel'de açılan CSV'nin görünümü (yalnız `fetch` ile ham metin doğrulandı);
  fabrika PC'sinde gerçek, organik Hurda Girişi verisiyle "uygunsuzluk tespit yeri" sınıflamasının pratikte
  isabeti (yalnız CLAUDE.md'de belgelenen iki bilinen yazım hatasıyla test edildi — başka bir yazım hatası
  çıkarsa `DETECTED_URETIM`/`DETECTED_MUSTERI` listesine eklenmeli); izleyici/operatör gibi admin-dışı bir rolün
  erişimi (bu ekran zaten `hurdaanalizi`'nin `read` yetkisini paylaşıyor, ayrıca hiç role verilmedi).

**"Miktarlar" tablosunun başlık hizası "kaymış" görünüyordu — düzeltildi (2026-12-16, aynı gün, kullanıcı
fabrika PC'sinin GERÇEK ekran görüntüleriyle bildirdi):** `matris()`'in (`planning-efficiency.js`) `rowspan`/
`colspan` üstbilgi deseni buradan KOPYALANIRKEN, `matris()`'in kendisinin `.heat-tbl` (TÜM hücreleri — hem `th`
hem `td` — varsayılan olarak ORTALAYAN özel bir tablo varyantı) kullandığı, bu yüzden hizalama sorununun orada
HİÇ GÖRÜNMEDİĞİ fark edilmedi. Yeni "Miktarlar" tablosu sıradan `.tbl tbl-pl` kullanıyor (yalnız `.num`/`.ctr`
sınıflı hücreler hizalanır, geri kalanı varsayılan SOLA yaslı) — `rowspan="2"` sayısal başlıklar ("Paketleme
hurda", "Toplam hurda") hiç `.num` taşımadığı için SOLA, altlarındaki sayılar ise SAĞA yaslı render oluyordu;
`colspan="2"` grup başlıkları ("Üretim", "Müşteri") de hiç `.ctr` taşımadığı için kendi iki alt-sütununun
ortasına değil, hücrenin SOL kenarına yaslı duruyordu. Düzeltme: üç rowspan başlığına `class="num"`, iki colspan
grup başlığına `class="ctr"` eklendi (`.tbl td.num,.tbl th.num`/`.tbl td.ctr,.tbl th.ctr` kuralları zaten `th`'yi
de kapsıyor — yeni bir CSS kuralı GEREKMEDİ). Aynı vesileyle **ÜRÜN sütununda "SR036.013 SR036.013" gibi
tekrarlanan ad** da düzeltildi: bir karantina kaydının serbest-metin "ürün tanımı" alanı operatör tarafından
stok koduyla BİREBİR aynı yazılabiliyor (gerçek veri); `prod-name` span'i artık yalnız `productName` stok
kodundan FARKLIYSA render ediliyor.
`dashboard/planning-scrap.js`'teki `getComputedStyle` ile doğrulandı: `th`'lerin `textAlign`'ı artık altlarındaki
`td`'lerinkiyle (sağ/sağ/orta/orta/sağ) BİREBİR örtüşüyor. Tarayıcıda gerçek bu makinenin dev sunucusuna karşı
uçtan uca denendi (geçici bir paketleme satırı + karantina kaydı API ile eklenip test edildi, sonra ikisi de
silindi — gerçek `data/planlama.db`'de iz kalmadı). `npm test` 1107/1107 yeşil (yalnız CSS/işaretleme, backend
değişmedi).

**Hammadde ekranının HEMEN HEPSİNDE hammadde kodu sütuna sığmıyordu — düzeltildi (2026-12-16, aynı gün, AYNI
geri bildirim):** `dashboard/planning-material.js`'deki HER hammadde/malzeme kodu hücresi `class="mono trunc"`
kullanıyordu — `.trunc`'ın `max-width:1px` hilesi (bkz. `styles.css` yorumu, 2026-11-27'de ürün kodu için ZATEN
bir kez bulunup düzeltilmişti — bu dosyaya hiç uygulanmamıştı) aynı satırdaki birden fazla `.trunc` sütunu (ör.
Hammadde + Alternatif) arasında kalan az alanı öngörülemez şekilde bölüştürüyor, gerçek hammadde kodları
("HM617.YU36.00XYU18.00" gibi 18-28 karakter — tam da projenin kendi XYU18/XYU19 ikame karışıklığı bulgusundaki
AYIRT EDİCİ kısım) 6-15 karaktere kadar kırpılıyordu. **Sarfiyat ve fiş** (Hammadde bazında/İş emri bazında/
Üretimdeki iş emirleri/Gizlenenler), **İhtiyaç** (Hammadde bazında/İş emri bazında + Alternatif sütunu) ve
**Karantina** listesindeki tüm salt-kod hücreleri `trunc-wide` (220px sabit, 2026-11-27'de "Bölüm" sütunu için
eklenmiş AYNI paylaşılan sınıf) kullanacak şekilde değiştirildi — 6 hücre `class="mono trunc"`→`"mono
trunc-wide"`, iki "kod · ad" birleşik hücresi (**Depo stoğu**'ndaki Mikro stok satırı, **Karantina**'daki
stokKodu·stokAdı) ürün kodu+adı için zaten var olan `.prod-cell`/`.prod-name` deseniyle (kod HİÇBİR ZAMAN
kırpılmaz, yalnız ad 200px'e kadar kısalır) yeniden yazıldı. Tarayıcıda gerçek dev sunucusuna (1072 gerçek iş
emri, 2026-01-01→bugün aralığı) karşı `scrollWidth`/`clientWidth` JS ölçümüyle doğrulandı: **"Sarfiyat ve fiş"in
İş emri bazında tablosundaki 1072 satırın VE Hammadde bazındaki 175 satırın HİÇBİRİNDE artık kırpma yok**
(önceki en kötü örnek buydu, 6-8 karaktere kırpılıyordu); "İhtiyaç"ın Hammadde bazında (76) ve İş emri bazında
(119, hem Hammadde hem Alternatif sütunu) tablolarında da **sıfır kırpma**; gözlenen en uzun gerçek kod
("HM614HB.AA30.00XYU17.00", 23 karakter) tam sığdı (191px < 202px kullanılabilir alan). `npm test` 1107/1107
yeşil (yalnız CSS sınıfı/işaretleme, backend değişmedi). **DENENMEDİ:** "Depo stoğu" ve "Karantina"
sekmelerindeki `.prod-cell` yeniden yazımı bu makinenin dev sunucusunda GERÇEK VERİYLE görsel olarak (ikisi de
o anki dev DB'de boştu, yalnız kod incelemesiyle ve AYNI sınıfların başka tablolarda doğru çalıştığının
kanıtıyla güvenilir sayıldı); fabrika PC'sindeki gerçek, çok daha büyük veri setinde (1072'den fazla satır)
performans/kaydırma deneyimi.

**"Miktarlar" sekmesine TARİH ARALIĞI eklendi — artık all-time DEĞİL (2026-12-17, kullanıcı isteği: "10-14 arası
seçilince o tarihteki paketleme hurdaları ve o tarihteki üretim ve müşteri verileri gelsin, all time veri üzerinden
olmasın"):** "Analiz"deki AYNI `RANGE_PRESETS` seçicisi (Bugün/Bu ay/Geçen ay/Son 30 gün + elle başlangıç/bitiş) bu
sekmeye de eklendi — **kendi, "Analiz"den BAĞIMSIZ `st`'si** (iki sekme aynı anda farklı tarih aralığında olabilir),
varsayılan `#dayRange` ile AYNI (bu ayın başından bugüne, en çok 400 gün).
- **`backend/planning/packing.js#scrapByProduct({fromKey, toKey} = {})`:** verilince paketleme satırının KENDİ
  vardiya gününe (`packing_rows.day`, `'YYYY-AA-GG'`) göre `BETWEEN` (dahil) filtrelenir; ikisi de verilmezse eski
  davranış (tüm zamanlar) — geriye dönük uyumlu, başka bir çağıran çıkarsa diye.
- **`backend/planning/quarantine.js#quantitiesByProduct({fromMs, toMs} = {})`:** verilince Hurda Girişi kaydının
  **GİRİŞ tarihine** (`entered_on`) göre yarı açık `[fromMs, toMs)` aralığında filtrelenir — **`detected_at` DEĞİL**
  (o alan "uygunsuzluk tespit yeri" diye bir KONUM metnidir, "ÜRETİM"/"MÜŞTERİ", tarih değil — isim yanıltıcı ama
  dosyanın kendi açıklamasında zaten böyle); ikisi de verilmezse tüm zamanlar.
- **`Planning#scrapQuantitiesReport({from, to, now})`/`scrapQuantitiesCsv(query)`:** artık `#dayRange`'i çağırıp
  (`scrapReport`/`materialConsumption` ile AYNI yardımcı) iki kaynağa `fromKey`/`toKey`/`fromMs`/`toMs` olarak
  aktarır; yanıt artık `{from, to, products}` (eskiden yalnız `{products}`); CSV dosya adı artık aralığı taşır
  (`hurda-analizi-miktarlar-<from>_<to>.csv`, "Analiz"in `hurda-analizi-urun-<from>_<to>.csv` deseniyle AYNI).
- **Uç:** `GET /api/planning/scrap-quantities[.csv]?from=&to=`.
- **Dashboard:** `renderScrapQuantities` artık "Analiz"deki AYNI tarih aralığı kontrol çubuğunu (`RANGE_PRESETS`
  düğmeleri + başlangıç/bitiş `<input type="date">`) taşıyor; CSV bağlantısı ve API isteği seçili aralığı taşır.
- **Testler:** `packing.test.js`'e 1 yeni test (`fromKey`/`toKey` verilince yalnız o aralık, sınırlar DAHIL) +
  `scrap.test.js`'e 1 yeni test (`quantitiesByProduct`'ın `fromMs`/`toMs`'i) + var olan 3 `scrapQuantitiesReport`/
  `scrapQuantitiesCsv`/HTTP testi tarih aralığını (ve aralık dışı verinin dışarıda kaldığını) doğrulayacak şekilde
  güncellendi. `npm test` **1109/1109 yeşil**.
- **Tarayıcıda, bu makinenin GERÇEK dev sunucusuna (paylaşılan `data/planlama.db`) karşı uçtan uca doğrulandı:**
  gerçek bir ürüne (`MJ003.016`) biri Aralık (10'u) biri Kasım (20'si) olmak üzere birer paketleme satırı + birer
  Hurda Girişi kaydı eklendi; "Bugün" (17 Aralık) boş döndü (seed 10'undaydı), "Bu ay"a (Aralık) dönünce yalnız
  Aralık verisi (7 paketleme hurda + 50/5 üretim parti/hurda) göründü — Kasım verisi (3/20/2) hiç karışmadı; API
  da aynı şekilde doğrulandı (`from`/`to` yanıtta doğru, aralık dışı veri dışarıda). Test kayıtlarının HEPSİ
  (2 paketleme satırı iptal edildi, 2 Hurda Girişi kaydı silindi) sonunda temizlendi, gerçek veritabanında iz
  kalmadığı `GET /api/planning/scrap-quantities`/`quarantine?q=` ile ayrıca doğrulandı.
- **DENENMEDİ:** gerçek fabrika PC'sinde (bu düzeltme henüz bir installer'a girmedi); CSV dosyasının Excel'de
  açılmış hâli (yalnız `fetch` ile ham metin doğrulandı, diğer CSV özellikleriyle aynı bilinen sınır).

**Paketleme formu (EYS.FR.007) ekranına "Aralık" (interval) görünümü eklendi — artık yalnız gün gün DEĞİL (2026-12-17,
kullanıcı isteği: "paketleme de de hem gün gün bakılabilsin hem de interval olarak bakılabilsin"):** "Paketleme
formu" (varsayılan alt-ekran) artık ÜST DÜZEY bir **"Gün gün" / "Aralık"** sekme geçişi taşıyor — "Hurda analizi"nin
"Analiz"/"Miktarlar" sekme geçişiyle AYNI mimari desen (üst düğmeler ayrı bir kapsayıcıda dinlenir, her geçişte
TAZE bir alt-bölme kurulur, eski görünümün zamanlayıcısı kapsız kalınca kendiliğinden durur).
- **"Gün gün"** eski davranışın KENDİSİ (`renderPackingForm`'un gövdesi `renderPackingDay` adıyla taşındı, İÇİNDE
  TEK SATIR DEĞİŞMEDEN) — TEK gün+vardiya sayfası, satır ekleme/düzenleme/iptal hâlâ yalnız buradan yapılır.
- **"Aralık"** (yeni, `renderPackingRange`): seçili bir tarih aralığındaki (RANGE_PRESETS — Bugün/Bu ay/Geçen
  ay/Son 30 gün + elle başlangıç/bitiş, "Hurda analizi"ndeki/"Çevrim karşılaştırma"daki AYNI seçici) TÜM satırları
  gösterir — **OKUMA AMAÇLIDIR**, kasıtlı olarak satır ekleme/düzenleme taşımaz (günlük akışın tek, net bir giriş
  noktası kalsın diye). KENDİ içinde ikinci, alt bir görünüm geçişi var: **"Günlük özet"** (gün×vardiya toplamları
  — satır sayısı/koli/adet/hurda, "Üretim raporu"nun "Gün gün" tablosuyla AYNI fikir) ve **"Tüm satırlar"** (tek
  tek, aranabilir — "Gün gün"deki sayfa tablosuyla AYNI sütunlar + Tarih/Vardiya eklenmiş). Sunucu TEK istekte
  ikisini de döner, alt görünüm değişince yeniden sorgu GEREKMEZ.
- **`backend/planning/packing.js#rangeReport({fromKey, toKey})`** (yeni): aralıktaki (dahil, `BETWEEN`) tüm
  (iptal edilmemiş) satırları + gün×vardiya bazında toplamları (`byDay`) + genel toplamı (`totals`) TEK sorguda
  döner; her satır ve her `byDay` grubu `shiftLabel` taşır (çağıranın kendi vardiya adı eşlemesi yazmasın diye).
- **`Planning#packingRangeReport({from, to, now})`/`packingRangeCsv(query, view)`** (`planning.js`): `#dayRange`
  ile AYNI varsayılan/kısıt (bu ayın başından bugüne, en çok 400 gün — diğer tüm aralık raporlarıyla tutarlı);
  CSV `view`: `'satirlar'` (vars.) | `'gun-gun'`, dosya adı aralığı taşır (`paketleme-satirlar-<from>_<to>.csv` /
  `paketleme-gun-gun-<from>_<to>.csv`).
- **Uç:** `GET /api/planning/packing/range[.csv]?from=&to=&view=` — `paketleme` ekranının AYNI (`read`) yetkisi
  (`sectionOf()`'un `/^\/api\/planning\/packing(?:\/|$)/` ön-ek eşleşmesi zaten kapsıyor: Paketleme bölümü
  kurulumda kapalıysa bu uç da otomatik kapanır, ayrı bir kod GEREKMEDİ).
- **Reuse:** `cardsCell` (izlenebilirlik: satırın bağlı olduğu ürün tanıtım kartı/kartları hücresi) `drawSheet`
  (Gün gün) ile `satirlar()` (Aralık) arasında DUPLİKE EDİLMEDİ, modül düzeyinde TEK fonksiyona çıkarıldı.
- **Testler:** `backend/planning/packing.test.js`'e 3 yeni test (`rangeReport` saf fonksiyon — gün×vardiya
  toplama/iptal/aralık dışı satırların dışarıda kalması/sınırların dahil olması —, `packingRangeReport`/
  `packingRangeCsv` uçtan uca — varsayılan aralık + iki CSV görünümü —, HTTP uçtan uca — 400 dahil) + yetki
  testine `packing/range[.csv]` eklendi. `npm test` **1112/1112 yeşil**.
- **Tarayıcıda, bu makinenin GERÇEK dev sunucusuna (paylaşılan `data/planlama.db`) karşı uçtan uca doğrulandı:**
  gerçek bir ürüne (`MJ003.016`) üç satır eklendi (Aralık 10 gündüz ×2 — aynı gün+vardiya, TOPLANMASI gerekiyordu
  — + Aralık 11 gece ×1) ve biri Kasım'da (aralık dışı); "Bugün" boş döndü, "Bu ay"a dönünce **"Günlük özet"**
  doğru iki satır gösterdi (10 Aralık Gündüz: 2 satır/3 koli/30 adet/hurda 2 — iki satırın TOPLAMI; 11 Aralık
  Gece: 1/1/5/1), genel toplam doğru ("3 satır · 4 koli · 35 adet · hurda 3"), Kasım satırı hiç karışmadı;
  **"Tüm satırlar"**a geçince 3 satır (Kasım hariç) doğru sütunlarla göründü, arama kutusu ("test-aralik-2")
  istemci tarafında doğru filtreledi; CSV'nin iki görünümü de (`fetch` ile) doğru `sep=;`/başlık/dosya adı
  döndürdü; "Gün gün" tabına geri dönüldüğünde eski davranış (bugünün boş sayfası) DEĞİŞMEDEN çalıştı. Test
  verilerinin HEPSİ (4 satır) sonunda iptal edildi, gerçek veritabanında iz kalmadığı `GET .../packing/range`
  ile ayrıca doğrulandı (yalnız bu makinenin kendi, önceden var olan 2 gerçek satırı kaldı).
- **DENENMEDİ:** gerçek fabrika PC'sinde (bu özellik henüz bir installer'a girmedi); CSV dosyasının Excel'de
  açılmış hâli (yalnız `fetch` ile ham metin doğrulandı); büyük bir aralıkta (ör. 400 gün, binlerce satır) "Tüm
  satırlar" tablosunun tarayıcı performansı.

### Banka fişleri (Akbank ekstresi → onay → Mikro fişi) — 2026-12-30, kullanıcı isteği

Muhasebe grubunda "Banka fişleri" (`bankafisleri`): Akbank TL ekstresi (.xlsx) yüklenir, satırlardan fiş hazırlanır (komisyon + BSMV ödemesine
bağlanır), Mikro'da kesilmiş olanlarla eşlenir; düzenlenir, onaylanır ("Hepsini onayla" kutuları da tikler) ve tikli olanlar Mikro'ya gönderilir.
- `bank-slips.js` (ekstre, hesap, eşleme, onay, gönderim durumu; Mikro'da yalnız SELECT), `bank-draft.js` (saf: fişin satırları), `bank-send.js`
  (Mikro'ya yazan TEK modül; iki kayıt komutu, silme yok), `dashboard/planning-bank-slips.js`. Uçlar `/api/planning/bank/*`.
- **Yazma `MIKRO_WRITE_ENABLED=1` ister; gönderme yalnız yönetici.** Düzenleme ve onay ekranın yazma yetkisiyle. Değer değişince onay düşer.
- **Fiş iki kez yazılmaz:** göndermeden hemen önce Mikro'ya yeniden bakılır; yazma isteği ASLA yinelenmez. Yanıt gelmezse Mikro'da aranır, yine
  anlaşılmazsa "sonuç belirsiz" (kilitli; 10 dk sonra "Mikro ile karşılaştır" çözer). Fişin kimliği `cha_Guid`'dir: Mikro silinen fişin
  numarasını yeniden kullanır.
- `mikro-client.js` artık `{data, success:false, errorText}` yanıtını da hata sayar (zaman aşımı `mikro-timeout`); eskiden "kayıt yok" gibi görünüyordu.
- **Gerçek Mikro'da (2026-12-30, onaylı):** bir giden havale (3 satır) ve bir virman kopyası yazıldı, elle kesilenle aynı çıktı, kullanıcı Mikro'dan
  sildi. **Denenmedi:** ekrandaki düğmeyle gerçek gönderim, gelen havale, personel ödemesi, API ile silme.
- Hesap yalnız adı birebir tutan TEK kart varsa kendiliğinden seçilir, yoksa sorulur; seçim ve Mikro'dan öğrenilen hatırlanır (`bank_payees`).
- Mikro ekranları (`cha_evrak_tip`): giden havale 35, gelen 34, virman 58, kart ödemesi 131, nakit çekme 7. Son ikisinin yazma komutu doğrulanmadı.
- 13 gerçek işlemin hepsi Mikro'daki fişle eşleşti; 11 taslak elle kesilenlerle alan alan aynı. Tam bir ekstreyle denenmedi.
- Banka verisi (IBAN, ad, tutar) depoya girmez.

### CNC-09 envantere eklendi — 8 tezgahlı varsayımdan 9'a (2026-12-21, kullanıcı: "yeni makine geldi, CNC 9 olacak")

Fabrikaya 9. tezgah fiilen geldi: **NIDEC TAKISAWA ST-366** (kayar otomat/Swiss-type, **FANUC Oi-TF Plus**
kontrolcü) — §3'te "ST-366 gelmeden ÖNCE" diye araştırılmış makinenin ta kendisi, artık **CNC-09**. Kullanıcı
"hep 8 CNC üstünden gidiyordu, artık 9 üstünden gitmeli, eksik ekran kalmasın" dedi.

**Mimari zaten tamamen dinamikti** (`config/machines.json` bir dizi, her ekran `loadInventory()`/`listMachines()`
üzerinden besleniyor; hiçbir yerde `machines.length === 8` ya da sabit "CNC-01..08" listesi yoktu — kod taraması
ve `machineOptions()`/`machineNumber()` gibi yardımcıların hepsinin zaten tezgah-sayısından bağımsız olduğu
doğrulandı). Asıl iş "ekran kodlarını 9'a göre düzeltmek" değildi: **CNC-09'u envantere doğru şekilde eklemek**
ve bunu yaparken ortaya çıkan (daha önce hiç tetiklenmemiş, çünkü filo hep tek tipti) **üç gerçek hatayı**
düzeltmekti.

- **`config/machines.json`'a CNC-09 eklendi:** `driverId:"focas"` (durum hâlâ `"planned"`, ajan yok, resmi SDK
  yok — §3'teki araştırma hiç geçersiz olmadı); `ip:null` (Ethernet henüz bağlanmadı); kimlik alanları
  (`controller`, `machineBuilder`, `machineModel`, `vendor`, `machineType`, `spindleMaxRpm:6000` — §3'teki
  satıcı belgesinden —) **açıkça yazıldı**, `defaults` bloğundaki ARIX/Syntec değerlerinden (`SYNTEC 11B`, `ARIX`,
  `7.5kW`, `Windows CE`…) **hiçbiri miras alınmadı** (bilinmeyen her spec — `spindlePowerKw`, `weightKg`,
  `softwareVersion`, `platform`, `cpuBoard`, …— açıkça `null`: CLAUDE.md §7 "okunamayan alan null" ilkesinin
  spec'lere genellemesi). `schedulable:false` eklendi (aşağıya bakın).
- **GERÇEK HATA #1 — `shared/inventory.js` `validateMachines()`, CNC-09 var oldukça Ayarlar ekranını KALICI
  OLARAK kaydedilemez yapardı:** `PUT /api/config/machines` (Kaydet düğmesi) her zaman TÜM tezgah listesini
  yeniden doğruluyor; `driverId` "focas" gibi seçilemez (`selectable:false`) bir sürücüyse — DOKUNULMAMIŞ,
  zaten dosyada kayıtlı olsa bile — reddediliyordu. Yani CNC-09 eklendiği andan itibaren, admin BAŞKA bir
  tezgahta alakasız bir düzenleme yapıp Kaydet'e bassa bile hata alırdı. Düzeltme: `readConfig()`'ten
  `id -> mevcut driverId` haritası çıkarılıp, bir makinenin `driverId`'si DEĞİŞMEDİYSE selectable kontrolü
  atlanıyor (yeni, FARKLI bir makineye `focas` seçmek hâlâ reddediliyor — politika bozulmadı).
- **GERÇEK HATA #2 — aynı fonksiyon, CNC-09'un kimlik override'larını (`controller`, `machineBuilder`,
  `schedulable`, vb.) HER Ayarlar-kaydında sessizce SİLİYORDU:** `GET /api/config` her alanı olduğu gibi
  döndürüyor (yalnız `loadConfig()`'in `stripNotes()`'u `_` alanlarını atıyor), ama `validateMachines()` kaydı
  **yalnız sabit bir alan listesinden** (`id, name, driverId, controllerModel, ip, port, ftpPort, identified,
  cncSerial, machineSerial, year, note`) yeniden kuruyordu — listede OLMAYAN her alan (CNC-09'un özel kimlik
  alanları) diske hiç yazılmıyordu. Bugüne kadar fark edilmedi çünkü hiçbir makine bu alanları hiç kullanmamıştı.
  Düzeltme: bilinen alanlar dışında kalan her anahtar (yeni `KNOWN_KEYS` listesinin dışındaki her şey, `_` hariç)
  aynen korunuyor.
- **Çizelgeleme (OR-Tools): CNC-09, kullanıcı kararıyla öneri havuzundan ÇIKARILDI.** Optimizasyon tüm tezgahları
  birbirinin yerine geçebilir sayıyor (ürün-tezgah uygunluk denetimi yok, zaten bilinen bir eksik); CNC-09 yapısal
  olarak çok farklı (Swiss-type) ve hiç üretim geçmişi olmayacağı için "boş/müsait" sanılıp yanlış bir iş emri
  önerebilirdi. `backend/planning/schedule.js` `buildProblem()`'e genel amaçlı bir `schedulable:false` filtresi
  eklendi (yalnız CNC-09'a özel kodlanmadı — `machines.json`'da bu bayrağı taşıyan HER makine için geçerli);
  dışlanan makine varsa `warnings`'e bir satır düşüyor (var olan uyarı mekanizmasından otomatik UI'a yansır).
- **GERÇEK BULGU #3 (dev araçlarında, verifikasyon sırasında bulundu) — `simulator/profiles.js` TÜM envanteri
  (driver'dan bağımsız) simüle ediyordu:** `npm run dev`'in sahte ajanı `loadInventory()`'deki HER makineyi
  (gerçek `driverId`'ye bakmadan) bir "lathe" profiliyle simüle ediyordu — CNC-09 eklenince, Ethernet'i hiç
  bağlı olmadığı hâlde dev ekranında "▶ Çalışıyor" görünüyordu (gerçek üretimde bu olmaz, yalnız `npm run dev`'e
  özgü bir kusurdu, ama projenin "asla veri uydurma" ilkesini bir dev aracında çiğniyordu). Düzeltme:
  `simulator/profiles.js` artık yalnız `getDriver(machine.driverId)?.agent != null` olan makineleri simüle
  ediyor ("focas" gibi `agent:null` olan sürücüler dışarıda kalır — genel, gelecekteki başka "planned" sürücüler
  için de geçerli bir kural).
- **Doğrulama:** `npm test` **1129/1129 yeşil** (yeni testler: `backend/models.test.js` — bilinmeyen alan
  korunuyor, değişmeyen seçilemez `driverId` reddedilmiyor ama YENİ bir makineye hâlâ reddediliyor —,
  `backend/planning/schedule.test.js` — `schedulable:false` havuzdan çıkarır + uyarı verir, bayrak yoksa
  etkilenmez). **Gerçek `config/machines.json` ile dev sunucusunda (`npm run dev`) uçtan uca tarayıcıda
  doğrulandı:** Telemetri filo ekranında CNC-09 "⌁ Veri yok" kartı, başlığında "FANUC Oi-TF Plus" / "NIDEC
  TAKISAWA ST-366" (ARIX/SYNTEC DEĞİL); Planlama "Tezgah başı"nda boş/veri-yok kart; Program Kütüphanesi'nde
  tezgah paneli "Bu tezgahta program aktarımı kullanılamıyor: Bu tezgahın sürücüsü (Fanuc FOCAS) dosya
  aktarımını desteklemiyor." diyor (kod değişmeden, `driverFtpOptions`'ın zaten var olan `capable` denetiminden);
  **gerçek Ayarlar kaydı ucu (`PUT /api/config/machines`) ile GERÇEK `config/machines.json` üzerinde tam
  round-trip denendi** (tüm 9 tezgahı aynen geri gönder → 200, CNC-09'un `schedulable`/`controller`/
  `machineBuilder`/vb. hepsi sağlam kaldı — önceki hâliyle bu istek 400 ile reddedilirdi); `buildProblem()`
  doğrudan gerçek `data/planlama.db`'ye karşı çağrılıp (`node` ile tek seferlik bir betikle, hemen silindi)
  `problem.machines`'te CNC-09'un GERÇEKTEN olmadığı ve doğru uyarı metninin geldiği teyit edildi.
- **DENENMEDİ / açık kalan (hiçbiri bu oturumun kapsamında değildi):** gerçek FOCAS ajanı yazılmadı/çalıştırılmadı,
  CNC-09'a hiçbir DLL/installer değişikliği eklenmedi (§3'teki kullanıcı kararı aynen geçerli); "Çizelgeleme >
  Öneri oluştur" bu makinenin dev veritabanında GERÇEKTEN çalıştırılamadı — ama bu CNC-09'dan BAĞIMSIZ, önceden
  var olan bir sorun: `buildProblem()` bu veritabanında **118 gerçek bekleyen (`planlandı`) iş emri** buluyor
  (yıllar süren dev/test kullanımından birikmiş), CP-SAT bu ölçekte 2. aşamada çözüm bulamayıp "UNKNOWN" ile
  502 veriyor — `problem.machines`/`warnings`'in doğruluğu doğrudan `buildProblem()` çağrılarak (solver'a hiç
  gidilmeden) ayrıca doğrulandı, asıl mekanizma SAĞLAM; tam bir ürün-tezgah uygunluk sistemi (CNC-09'un GERÇEK
  üretebileceği parçaları ayırt eden) henüz yok — `schedulable:false` yalnızca geçici bir durdurucu, bkz. §10.

---

## 7. Kod kuralları

- **Sıfır dış bağımlılık.** Backend yalnızca Node gömülü modülleri (`node:sqlite`
  dahil), dashboard build'siz vanilla JS. `npm install` gerektirmez. Bunu bozma.
- **Türkçe:** kullanıcıya görünen her metin ve yorumlar Türkçe. Kod tanımlayıcıları
  İngilizce.
- **Okunamayan alan `null`, asla `0`.** `0` gerçek bir ölçümdür. Dashboard
  `null`'ı soluk tire olarak gösterir (`.is-null`).
- **`NO_DATA` ≠ `OFF`.** "Veri gelmedi" ile "tezgah kapalı" ayrı durumlar;
  karıştırılırsa duruş raporu yanlış çıkar. `NO_DATA`'yı her zaman sunucu üretir,
  ajan göndermez. Zaman şeridinde **taramalı desenle** çizilir — renk tek başına
  ayırt edici değil.
- **Durum rengi tek başına anlam taşımaz.** Her gösterge ikon + etiket + renk.
- **Çalışma oranı veri kaybından etkilenmez:** `runRatio` paydası yalnızca ölçüm
  yapılan süre. Kapsama ayrı raporlanır (`coverage`).
- Grafik/dashboard işine girmeden önce **`dataviz` skill'ini oku**.

---

## 8. Dosya haritası

| Yol | İş |
|---|---|
| `shared/schema.js` | Normalize telemetri sözleşmesi + ingest doğrulaması. Alan eklemek buradan başlar. |
| `shared/drivers.js` · `config/drivers.json` | Sürücü kaydı (hangi protokol destekleniyor) ve kontrolcü modelleri (`models`: 11TB / 22TB). |
| `shared/features.js` · `config/features.json` | Kurulumda KAPALI Planlama bölümleri (paketleme, hammadde): doğrulama + yükleme; sunucu uçları reddeder, oturum arayüze bildirir. Bkz. §6 "Kurulumda kapalı bölümler". |
| `shared/inventory.js` · `config/machines.json` | Tezgah envanteri (model çözümü, `agentMachines` süzgeci); ayarlar ekranı buraya yazar. |
| `backend/db.js` | SQLite: `samples` (detay, 7 gün) + `spans` (durum aralıkları, 400 gün). Raporlar `spans`'ten gelir, satır sayısından bağımsız hızlı. **Yeniden başlamada** (`resumeTimelines`) PC'nin kapalı kaldığı süre `NO_DATA` yazılır — ani kapanışta açık kalan aralık yeniden başlama anında değil, tezgahın son kaydedilen örneğinde biter; testi `backend/restart.test.js`. |
| `backend/store.js` | Canlı durum (bellek) + aralık yönetimi + veri boşluğu tespiti; her mesajda `PartTracker` ile üretim olayı yazar. |
| `backend/production.js` · `production-report.js` · `program-runs.js` · `csv.js` · `shared/shifts.js` | Üretim adedi: parça sayacı izleyicisi (`PartTracker`) · vardiya × tezgah × program raporu ve CSV'ler (özet/ham tezgah dökümü, program geçişleri dahil) · program çalışma aralıkları izleyicisi (`ProgramRunTracker`) · ortak CSV biçimi · vardiya tanımı (07–19 / 19–07). Testler: `backend/production.test.js`, `backend/program-runs.test.js`. |
| `backend/server.js` | HTTP API + SSE. |
| `dashboard/app.js` · `apps.js` | Yönlendirme, SSE, filo ve detay görünümleri; **yan menüler pencereye sığar ve KENDİ kaydırma çubuğuyla kayar** (0.18.1; `fitSidebars`: sticky menünün yüksekliği pencere − menünün üstü − 14 px olarak ölçülür, kaydırma/yeniden boyutlandırmada güncellenir; dar ekranda menü sayfa akışında, sınır yok); **uygulama kabuğu** (`syncChrome`: Telemetri / Planlama / uygulama seçimi için menü, üst çubuk yazısı, bağlantı göstergesi, alt bilgi) · uygulama seçim ekranı ve hangi rolün hangi uygulamayı göreceği. |
| `dashboard/charts.js` | SVG durum şeridi (`timeline`) ve çizgi grafiği (`lineChart`: imleç + balon; **tezgah detayında artık kullanılmıyor**, bkz. aşağıdaki not). |
| `dashboard/format.js` | Alan tanımları ve etiketler — **arayüzün tek kaynağı**. |
| `dashboard/config-view.js` | Ayarlar ekranı. |
| `dashboard/production-view.js` | Tezgah detayındaki vardiya adetleri paneli ve "Üretim raporu" ekranı (makine / ürün / günlük görünümü). |
| `backend/planning/` · `dashboard/planning-*.js` · `PLANLAMA-TASARIM.md` | Planlama uygulaması (A, B, C, T aşamaları): `downtime.js` (duruşlar), `config/downtime-codes.json` + `shared/downtime-codes.js` (neden kodları), `planning-db.js` (SQLite), `importers.js`/`csv-read.js` (Excel CSV), `program-map.js` (eşleme önerisi), `calc.js` (iş emri hesapları), `progress.js` (gerçekleşen üretim: telemetri olaylarından adet/vardiya/süre, saf hesap), `planning.js` (doğrulama, eşleme, iş emri yaşam döngüsü), `routes.js`; ekranlar Tezgah başı (`planning-shop.js`, operatör), Verimlilik (`planning-efficiency.js`, `efficiency.js` hesapları), Çevrim karşılaştırma (`planning-cycle-compare.js`; `efficiency.js`'in `cycleMetrics`/`productDayRows`'u + `planning.js`'in `cycleCompareReport`/`cycleCompareCsv`'si, §6 "Çevrim karşılaştırma — Analiz'e yeni ekran"), Hurda analizi (`planning-scrap.js`: "Analiz" sekmesi `scrap.js`'in `groupScrapByProduct`'ı + `planning.js`'in `scrapReport`/`scrapCsv`'si, üretim/karantina hurdası `quarantine.js#scrapForWorkOrder` + paketleme hurdası `packing.js#forWorkOrder`, §6 "Hurda analizi — Analiz'e yeni ekran"; "Miktarlar" sekmesi `scrap.js`'in `classifyDetectedAt`/`groupScrapQuantities`'i + `planning.js`'in `scrapQuantitiesReport`/`scrapQuantitiesCsv`'si, `quarantine.js#quantitiesByProduct` + `packing.js#scrapByProduct`, §6 "İkinci sekme — 'Miktarlar'"), Hammadde (`planning-material.js`, `material.js` hesapları; Mikro depo transfer/virman `mikro-stock.js`; yanlış teslimatta hammadde karantinası `material-quarantine.js`, §6 "Hammadde karantinası"; fiziksel sayım → onay → Mikro stok virman fişi `stock-count.js`, §6 "Hammadde sayımı"; ihtiyaç/eksik hesabı §6 "Hammadde ihtiyacı programda görünür"), Bitmiş ürün depo akışı (`planning-depot.js`, `product-depot.js`; §6 "Bitmiş ürün depo akışı"), Ölçü kontrolü (`planning-measure.js`, `measure.js` saf hesapları), Paketleme (`planning-packing.js`), ürün tanıtım kartı ve iş emrindeki kasa paneli (`planning-card.js`, işlem kutuları `card-steps.js`), İş emirleri (`planning-workorders.js`, canlı üretim paneli ve başlat/bitir/duraklat/devam ettir pencereleri `planning-production.js`, duraklama aralığı sayımdan düşer `progress.js#excludePauses`, §6 "Duraklat / devam ettir", yazdırılabilir form + arka sayfa `planning-wo-form.js`) · Satın alma fişi (`planning-supply-requests.js`, `supply-requests.js`; ekran id'si hâlâ `siparisfisi`; atölye malzeme/takım talebi, bekliyor/verildi/geldi, §6 "Satın alma fişi") · GKK rapor no (`planning-gkk.js`, `gkk.js`; kalite raporu PDF klasörü `gkk-folder.js` + `planning-gkk-folder.js`) · İlk onay raporu (`planning-approvals.js`, `first-approval.js`) · teknik resim PDF'leri (`planning-drawings.js`, `backend/pdf-merge.js`) · iş emri formu PDF'i (`wo-form-pdf.js`) · Ölçü raporları (`planning-reports.js`) · Çizelgeleme (`planning-schedule.js`, hesaplar `schedule.js` + `optimizer/schedule_solver.py`, bkz. aşağıdaki `optimizer/` satırı) · Numune takip (`planning-numune.js`, `sample-tracking.js`; sabit müşteri grubu listesi `sample-customer-groups.js`, tezgaha bağlama + yeni ürün kodu oluşturma + Mikro yazma §6 "Tezgaha bağlama + YENİ ürün kodu oluşturma", hammadde seçimi (Mikro canlı arama, dar uç) + teknik resim ekleme §6 "Numune formunda hammadde seçimi…") · Hurda girişi (`planning-hurda.js`, `quarantine.js`; karantina giriş-çıkış EYS.FR.043 + tashih EYS.FR.049, iş emri bağlantısı + Mikro Karantina deposu `quarantine-depot.js`, §6 "Hurda Girişi") · Ölçüm cihazları takip (`planning-devices.js`, `measuring-devices.js`; mastar/kumpas/mihengir envanteri + kalibrasyon, EYS.LS.006, §6 "Ölçüm Cihazları Takip") · Bakım (`planning-maintenance.js`, `maintenance.js`; makine tipi → bakım kalemi (periyot admin ayarlar) → makine başına tik/rutin-arızi geçmişi, EYS.FR.016 + Bakım Sicil Kartları, §6 "Bakım") · Teknik resim takip (`planning-drawing-tracking.js`, `drawing-tracking.js`; her ürünün resim durumu/rev no/tarihleri, EYS.LS.007, §6 "Teknik Resim Takip") · Takım ve Pens Takip (`planning-tool-inventory.js`, `tool-inventory.js`; takım/pens/uç/tutucu envanteri, kategori serbest metin, EYS.LS.026, §6 "Takım ve Pens Takip") · Fiyat çalışması (`planning-price.js`, `price-studies.js`; toplu PDF yükleme + sürükle-bırak + "bekliyor" rozeti, §6 "Fiyat çalışması: toplu PDF yükleme") · Yeni siparişler (`planning-incoming-orders.js`, `incoming-orders.js` + `pdf-table.js` + `backend/planning/pdf-text.js` + `ocr.js` (Tesseract OCR, taranmış sayfalar için); mail'den gelen PDF/e-posta tablosu → taslak satır, göster-onayla, Mikro'ya yazma `mikro-order.js` (SiparisKaydetV2; ARAŞTIRILDI, GERÇEK DENENMEDİ) ile ARAŞTIRILDI, §6 "Mail'den otomatik sipariş girişi") · rol/sekme tablosu (`planning-tabs.js`) · Ürünler · Siparişler · Program eşleme. Tasarım ve sonraki aşamalar (telemetri bağlantısı, hammadde, verimlilik, tablet): `PLANLAMA-TASARIM.md`. Testler: `backend/planning/*.test.js`. |
| `backend/planning/packing.js` · `dashboard/planning-packing-form.js` | Paketleme formu (EYS.FR.007): vardiya sayfası, satırlar, hava basıncı, koli içi adet öğrenme/öneri, yazdırma. Bkz. §6 "Paketleme formu". |
| `backend/planning/packing-specs.js` · `dashboard/planning-packing-list.js` | Paketleme listesi (EYS.LS.005): koli boyutu/kasa özelliği/kat sayısı/koli içi adet/koli etiketi/koli ağırlığı referans kaydı, Paketleme ekranının "Liste" görünümü. Bkz. §6 "Paketleme listesi (EYS.LS.005)". |
| `backend/planning/doc-folder.js` · `dashboard/planning-docs.js` | Teknik resim klasörü ve etiket klasörü (iki ayrı `DocFolder`): dosyaları ürün koduna göre ürün kartlarına bağlama, eşle penceresi. Bkz. §6 "Teknik resim klasörü ve Etiket klasörü". |
| `backend/planning/tool-setup.js` · `program-tools.js` · `dashboard/planning-tool-setup.js` · `planning-setup-card.js` | Takım-uç-pens eşleme: programdaki `T` kodlarını ayrıştırma, program kopyalarına göre varyantlar, eşleme ekranı, Tezgah başı "Ayar bilgisi" ve A4 ayar kartı. Plan: `docs/takim-uc-pens-esleme-plani.md`. |
| `backend/planning/sources.js` · `dashboard/planning-sources.js` | Kaynak klasörü: Mikro/GKK Excel dosyalarını sabit klasörden okuyup değişenleri uygulama ("Kaynak dosyadan yenile"), klasör ayarı ve sonuç penceresi. Bkz. §6 "Kaynak klasörü". |
| `dashboard/library-view.js` | Program kütüphanesi ekranı, tezgah detayındaki "Programlar" paneli ve gönderme penceresi. |
| `dashboard/editor-view.js` · `diff.js` | Program editörü (satır numaralı metin, inceleme/diff, "kaydet" / "kaydet ve gönder") ve saf satır farkı (`backend/diff.test.js` sınar). |
| `dashboard/bulk-import-view.js` · `delete-view.js` · `diff-render.js` | Toplu alım penceresi (plan, çakışma kararları, uygula) · tornadan silme penceresi · ortak satır farkı tablosu (editör ve çakışma ekranı kullanır). |
| `dashboard/bulk-push-view.js` · `tools/torna-test/ezme-testi.ps1` | "Toplu gönder" penceresi (plan, inceleme/onay, ilerleme + durdur, sonuç; kütüphaneden tornaya, yedekleyerek ezer) · gerçek tornada yan ada alma/silme/ezme davranışını güvenle ölçen test betiği (yalnız `ZZTEST…` dosyaları). Bkz. §6 "Toplu gönderme". |
| `dashboard/library-delete-view.js` | "Kütüphaneden sil" penceresi (tek/çoklu; onay = ad ya da sayı; kopyası olan tezgahları gösterir). |
| `dashboard/library-rename-view.js` | "Adını değiştir" penceresi: kütüphane kaydı + (varsa) kopyası olan tezgahlardaki dosyanın adı (FTP RNFR/RNTO; onay = tezgah kimliği ya da sayısı). Bkz. §6 "Tornadaki dosyanın adı da değiştirilir". |
| `dashboard/folder-view.js` · `lib-common.js` | "Yeni müşteri klasörü" penceresi · kütüphane ekranlarının ortak yardımcıları. **Yeni dashboard dosyası `backend/server.js` `STATIC_FILES` listesine eklenmeli** (`backend/static-files.test.js` unutulursa uyarır). |
| `backend/programs/` | Program kütüphanesi + FTP ile tezgaha aktarım (yazma yolu; telemetriden ayrı). Bkz. §6. |
| `backend/auth/` · `backend/auth-cli.js` | Kimlik doğrulama: `policy.js` (izin tablosu, varsayılan reddet), `auth.js` (hesap/oturum/kilitleme), `http.js` (kapı + uçlar), `password.js` (scrypt), `auth-db.js` (SQLite); kurtarma aracı. Testler: `backend/auth/*.test.js` (`e2e.test.js` gerçek backend sürecini başlatır). |
| `dashboard/auth-view.js` · `users-view.js` | Giriş/ilk kurulum ekranı, oturum, üst çubuk (kullanıcı/çıkış), 401 koruması · Ayarlar > Kullanıcılar (yalnız admin). |
| `tools/syntec-agent/SyntecReader.cs` | **Okuma + durum eşlemesi (tek kaynak).** |
| `tools/syntec-agent/Agent.cs` | Sürekli çalışan servis: tezgah başına iş parçacığı, yeniden bağlanma, tamponlama. |
| `tools/syntec-agent/Bekci.cs` | **Ajan bekçisi** (`--supervise`): VARSAYILAN olarak her torna için ayrı ajan süreci açıp izler (çıktı/ilerleme/donma, yalnız takılan süreci yeniden başlatır); `--tek-surec` eski kip; testleri `tools/syntec-agent/test/bekci-isci-test.ps1` ve `bekci-test.ps1`. Bkz. §6 "Ajan bekçisi" ve "Torna başına süreç". |
| `tools/syntec-probe/` | Tek seferlik saha teşhis aracı. |
| `tools/focas-agent/FocasReader.cs` | **FOCAS2 (FANUC) okuma + durum eşlemesi (tek kaynak), ajan ve probe ikisi de bu dosyayı derler.** NIDEC TAKISAWA ST-366 (artık CNC-09) için, makine gelmeden yazıldı; DERLENDİ, gerçek DLL'e karşı ÇAĞRILDI (bkz. `Agent.cs` smoke testi) ama **gerçek FANUC donanımına hiç bağlanılmadı**. `vendor/fwlib.cs` (FANUC'un kendi C# sarmalayıcısı, resmi olmayan kaynaktan, git'e girmez) olmadan derlenemez. Bkz. §3 "FANUC/FOCAS ailesi". |
| `tools/focas-agent/Agent.cs` | **ASIL sürekli çalışan FOCAS ajanı** (`syntec-agent/Agent.cs`'in sadeleştirilmiş karşılığı — model/DLL seçimi yok; **bekçi `Bekci.cs` (`--supervise`) 2026-12-22'de eklendi**, Syntec'inkinin uyarlanmış kopyası). `build.bat` `focas-agent.exe` üretir. **Gerçek CNC-09'a karşı çalıştırıldı (2026-12-22, dev PC, doğrudan kablo): uçtan uca veri akışı doğrulandı**; kurulu PC'de/Görev Zamanlayıcı'da/Setup.exe'de HENÜZ YOK. Bkz. §3 "CNC-09 İLK GERÇEK FOCAS BAĞLANTISI" ve §6 "`tools/focas-agent/Agent.cs` yazıldı". |
| `tools/focas-probe/` | FOCAS2 yakalama aracı (`syntec-probe`'un karşılığı); `../focas-agent/FocasReader.cs`'i doğrudan kullanır (yansıma yok, FOCAS'ta DLL seçimi gerekmiyor). DERLENDİ, **gerçek donanımda hiç çalıştırılmadı** — asıl makineye karşı ilk denenecek araç bu olmalı (`Agent.cs`'ten önce). |
| `kurulum/` | İzleme PC'si kurulum betiği (`kurulum.ps1`) ve belgesi. |
| `installer/` | Setup.exe üretimi (Inno Setup): `build-installer.ps1`, `cnc-telemetri.iss`. DLL'ler pakete derleme anında girer, depoda yok. |
| `optimizer/schedule_solver.py` | Çizelgeleme/optimizasyon: CP-SAT çözücü (ayrı Python süreci, bağımlılığı yalnız `ortools`; stdin/stdout JSON). Kendi testi `test_schedule_solver.py` (elle, `python -m unittest`). |
| `ornek-veri/` | **Gerçek tezgah yakalaması** — referans gerçek. |
| `SYNTEC-REMOTEAPI.md` | Protokol notları, saha bulguları. |
| `MAKINE-BASINDA.md` | Makine başında izlenecek adımlar. |

## 9. API

| Uç nokta | İş |
|---|---|
| `GET /api/session` · `POST /api/auth/login` · `/setup` · `/logout` · `/password` | Oturum durumu (giriş yapmışsa `closedSections`: kurulumda kapalı Planlama bölümleri; kapalı bölümün uçları 403 `section-closed`) · giriş · ilk yönetici (yalnız localhost) · çıkış · kendi şifreni değiştir. |
| `GET/POST /api/users` · `DELETE /api/users/:id` · `PUT /api/users/:id/password` · `GET /api/auth/audit` | **Yalnız admin:** hesap yönetimi ve giriş olayları. |
| `POST /api/ingest` | **Yalnız sunucu bilgisayarından (giriş gerekmez).** Ajandan telemetri (tek mesaj ya da dizi). Kısmi kabul: geçerliler yazılır, geçersizler 207 ile raporlanır. **Gövde sınırı 40 MB** (diğer uçlarda 1 MB): ajan backend kapalıyken en çok 20.000 mesajı tamponlar ve geri gelince HEPSİNİ tek istekte yollar; eski 1 MB sınır ~2.500 mesajda (7 tezgahta birkaç dakikalık kesinti) paketi reddediyor, ajan aynı paketi sonsuza dek yeniden deniyor ve veri kalıcı kayboluyordu (2026-10-13'te bulundu, düzeltildi; 20.000 mesaj ≈ 8 MB ≈ 0,3 sn). **Tek mesajın yazılamaması paketi düşürmez** (o mesaj reddedilir + günlüğe yazılır; hiçbiri yazılamazsa 500 ve ajan tamponu korur). |
| `GET /api/stream` | SSE, saniyede bir filo anlık görüntüsü. |
| `GET /api/machines` | Anlık görüntü. |
| `GET /api/machines/:id?window=8h` | Detay + vardiya özeti + aralıklar + duruşlar. |
| `GET /api/machines/:id/history?window=30m` | Seyreltilmiş zaman serisi. |
| `GET /api/machines/:id/export.csv?window=24h[&format=ham]` | Türkçe Excel CSV (BOM + `sep=;` + ondalık virgül). Varsayılan **özet** (üretilen parçalar + durum/program/alarm değişimleri); `format=ham` her kaydedilen örnek. |
| `GET /api/production?from=&to=&machine=` · `/api/production/export.csv?...&view=makine\|urun\|gunluk` | **Üretim raporu** (izleme verisi: viewer de görür). `from/to` = üretim günü `YYYY-AA-GG` (varsayılan bugünün üretim günü, en çok 93 gün). Yanıt: `rows`, `byMachine`, `byProduct`, `days`, `totals`, `suspect`, `shifts`, `current`, `prevDate/nextDate`, `prevRange/nextRange`, `presets`. |
| `GET /api/production/runs?from=&to=&machine=` · `/api/production/runs.csv?...` | **Program geçişleri** (izleme verisi: viewer de görür): aralığın program çalışma aralıkları (`runs[]`: `program`, `startedAt`, `endedAt`/`ongoing`, `durationMs`, `qty`, `startsBefore/endsAfter`, `startShift/endShift`). |
| `/api/planning/packing/sheet` (GET) · `packing/sheet/air` (PUT) · `packing/suggest` (GET) · `packing/rows` (POST) · `packing/rows/:id` (PUT/DELETE) | **Paketleme formu "Gün gün"** (operatör + yönetici; `paketleme` bölümü kapalıysa 403): vardiya sayfası (`?day=&shift=`), hava basıncı, ürün için koli içi adet önerisi/iş emirleri/etiket, satır ekle (yanıt `learned`) / düzenle / iptal (`?reason=`). |
| `GET /api/planning/packing/range[.csv]` | **Paketleme formu "Aralık"** (okuma, `paketleme`/read, §6 "Paketleme formu...'Aralık' görünümü eklendi"): `?from=&to=` (vars. `#dayRange` ile AYNI — bu ayın başından bugüne, en çok 400 gün); seçili aralıktaki TÜM satırlar + gün×vardiya toplamları (`byDay`) + genel toplam (`totals`) TEK istekte; CSV `&view=satirlar\|gun-gun`. |
| `GET /api/planning/packing/specs?q=&limit=&offset=` · `PUT packing/specs/:kod` · `POST packing/specs/import` | **Paketleme listesi** (EYS.LS.005, §6): koli boyutu/kasa özelliği/kat sayısı/koli içi adet/koli etiketi/koli ağırlığı referans kaydı, `paketleme` ekranının "Liste" görünümü — liste (okuma), düzenle (yazma; satır yoksa oluşturulur), Excel'den içeri aktar (gövde = ham `.xlsx`, kayıtsız → admin). |
| `/api/planning/drawing-folder` · `sticker-folder` (GET) · `…/dir` (PUT) · `…/match` (POST) · `/api/planning/product-files/:id` (GET/DELETE) | **Teknik resim / etiket klasörü** (yalnız admin; `product-files/:id` GET operatör + yönetici, DELETE yönetici): klasör ve dosya durumu · klasörü ayarla (`{dir}`) · dosyaları ürün koduna göre eşle (`{update?}`; yanıt: bağlananlar, eşleşmeyen/kabul edilmeyen dosyalar, hâlâ dosyası olmayan ürünler) · ürüne bağlı dosyayı indir/kaldır. |
| `/api/planning/sources` (GET) · `sources/dir` (PUT) · `sources/refresh` (POST) | **Kaynak klasörü** (yalnız admin): klasör + dosyaların durumu (yeni/değişmiş/güncel) · klasörü ayarla (`{dir}`, boş = varsayılan `data/kaynak`) · klasörü oku ve değişenleri uygula (`{force?}`; yanıt: dosya durumları, toplamlar, `changes` listeleri). |
| `GET /api/planning/tool-setups` · `tool-setups/items?kind=&q=&holderId=` · `tool-setups/program?name=` (GET) · `tool-setups/program/tool` (PUT) · `program/copy` (POST) · `program/pens` (POST/DELETE) · `tool-items/:id/holders[/:holderId]` (POST/DELETE) · `GET /api/planning/shop/setup?machine=&program=\|stockCode=` | **Takım-uç-pens eşleme** (`takimesleme` ekranı; uç-takım bağlantısı `takimtakip` yazma): program listesi · takım/uç/pens seçim araması · program sayfası · `T` kodu eşlemesi · varyanttan kopyalama · pens. `shop/setup` = Tezgah başı "Ayar bilgisi" (`tezgahbasi` okuma; program metni ve geçmiş verilmez). |
| `/api/planning/summary` · `products[/:kod]` · `import` · `orders[/lines]` · `programs[/map\|/confirm-exact\|/product-search]` | **Planlama** (yalnız admin; **`programs*` uçları 0.17.2'den beri operatöre de açık**, `programs/product-search` dar ürün araması): özet · ürün kartı listesi/arama, oluştur (POST), düzenle (PUT) · Excel içeri alma: `.xlsx` (tüm sayfalar taranır) ya da CSV (gövde = ham dosya, tür içerikten anlaşılır, `?filename=&keepOld=1`) · siparişler (`?q=&open=1`) ve bir siparişin satırları · tornalarda görülen programlar ve eşleme durumu, eşle (PUT), kaldır (DELETE), toplu onay (POST; gövde `{kind?}` — vars. `'kod'` stok koduyla birebir, `'musteri-kodu'` müşteri koduyla tek adaylı önerileri onaylar). |
| `GET/POST /api/planning/supply-requests` · `supply-requests/:id` (GET/PUT/DELETE) · `.../:id/order\|receive\|back` (POST) | **Satın alma fişi** (ekran id'si `siparisfisi`; atölye malzeme/takım talebi, §6 "Satın alma fişi"; `products` ile bağlanmaz): liste/arama (`?q=&status=`), yeni fiş (`{requestedBy, requestedOn?, note?, lines:[{qty, item, brand?}]}`, en az bir kalem), ayrıntı/düzenle (`lines` gönderilirse TÜMÜ değişir)/sil (admin), durum ilerlet ("sipariş verildi"/"teslim alındı") / bir adım geri al. |
| `GET /api/planning/incoming-orders[/:id]` · `incoming-orders/product-search?q=&limit=` · `POST incoming-orders/pdf?kind=&filename=` · `incoming-orders/email-table?kind=&filename=` · `PUT incoming-orders/lines/:id` · `incoming-orders/lines/:id/approve\|reject` · `incoming-orders/:id/approve-matched` | **Yeni siparişler** (`yenisiparis` rolü): mail'den gelen PDF/e-posta tablosundan TASLAK çıkarır (`kind`: `yeni`\|`revizyon`; PDF'ten fiyat da çıkarılır — `price`); `pdf` gövde = ham PDF, `email-table` gövde = ham HTML (tabloyu yapıştırırken `clipboardData.getData('text/html')`); `PUT lines/:id {qty?,deliveryDate?,custOrderNo?,price?,stockCode?}` bekleyen satırı düzeltir (onaydan önce HER alan düzenlenebilir, §6 "Fiyat çıkarma + her alan düzenlenebilir"); taslak satırı eşleşmiş ürünle (`stockCode`) ya da elle onayla/reddet; **`approve-matched`** tam eşleşen TÜM bekleyen satırları tek seferde onaylar (belirsiz/eşleşmeyen satırlara dokunmaz, §6 "'Yeni siparişler' ekranında üç düzeltme/ekleme"); dar ürün araması (`programs/product-search`'ün kopyası değil, bu ekranın kendi yetkisinden geçer). **Onaylanana kadar Mikro'ya hiçbir şey yazmaz.** |
| `GET /api/planning/incoming-orders/mikro/customers?q=&limit=` · `incoming-orders/lines/:id/mikro-customer` · `POST incoming-orders/lines/:id/mikro-preview\|mikro-send` · `incoming-orders/:id/mikro-customer` (GET) · `POST incoming-orders/:id/mikro-preview\|mikro-send` | **Mikro'ya sipariş yazma** (SiparisKaydetV2; GERÇEK YAZMA BAŞARILI — §6 "Mikro'ya YENİ sipariş yazmak" + "Hepsi TEK siparişte"; kayıtsız, yalnız admin): müşteri ara (CARI_HESAPLAR) · satırın (`lines/:id`) ya da **taslağın TÜM onaylı satırlarının** (`:id`, tek evrak/çok kalem) ürününden müşteriyi otomatik çöz (farklı müşteriye çıkarsa 409 `multiple-customers`) · önizle/gönder (`{customerCode?, unitPriceValue?, note?}`; `mikro-send` `MIKRO_WRITE_ENABLED=1` olmadan 409 `mikro-write-disabled`; başarıyla gönderilen satır(lar) `mikroSentAt` ile işaretlenir, zaten işaretli bir satır/taslak İKİNCİ KEZ gönderilmeye çalışılırsa 409 `already-sent`, §6 "'Yeni siparişler' ekranında üç düzeltme/ekleme"). |
| `/api/planning/downtime-codes` · `shop/overview` · `shop/stops?machine=&hours=` · `shop/downtime-reasons` (POST) · `shop/downtime-reasons/:id` (DELETE) | **Fabrika PC'si / Tezgah başı** (operatör + yönetici): duruş nedeni kodları ve grupları · tezgah başına canlı durum, üretimdeki iş emri, bekleyenler, nedeni sorulmamış duruşlar · bir tezgahın ölçülmüş duruşları ve nedenleri · duruşa neden bağla (`machineId, from, to, code, note?, person?`) · nedeni kaldır. |
| `/api/planning/efficiency[.csv]` · `downtime-report[.csv]` | **Verimlilik ve duruş raporları** (yalnız admin): `?from=&to=&machine=` (varsayılan bu ay); verimlilik özeti/matris/günlük satırlar/ürün/gün/tezgah ve termin riski; duruş neden dakikaları ve nedeni belirsiz; CSV `&view=gunluk\|matris\|urun\|tezgah` ve `durus\|durus-kod-gun`. |
| `GET /api/planning/cycle-compare[.csv]` | **Çevrim karşılaştırma** (Analiz, ayrı ekran, `cevrimkarsilastirma` yetkisi, §6): `?from=&to=&machine=&stockCodes=` (virgülle ayrılmış liste); `stockCodes` boşsa `products` TÜM ürünler (gün-bazlı seçim için kaynak), `days` boş; verilince ikisi de o ürünlere daralır. CSV `&view=urun\|gun`. |
| `GET /api/planning/scrap-report[.csv]` | **Hurda analizi "Analiz" sekmesi** (ayrı ekran, `hurdaanalizi` yetkisi, §6): `?from=&to=&machine=&minProduced=&stockCodes=` (vars. `minProduced=2000`); üretim (karantina) + paketleme hurdası BİRLEŞİK, ÜRÜN bazında toplanır, yalnız BİTMİŞ iş emirleri; `products` TOPLAM üretilen adedi `minProduced`'i aşan ürünler; `stockCodes` verilirse o ürünlerin TEK TEK iş emirleri `orders`'ta da döner (drill-down). CSV `&view=urun\|is-emri`. |
| `GET /api/planning/scrap-quantities[.csv]` | **Hurda analizi "Miktarlar" sekmesi** (AYNI ekran/yetki, §6 "İkinci sekme — 'Miktarlar'"): `?from=&to=` (vars. `#dayRange` ile AYNI — bu ayın başından bugüne, en çok 400 gün; 2026-12-17'de all-time'dan tarih aralığına geçti), iş emri bağlantısı/tezgah/eşik filtresi hâlâ YOK; ürün başına Paketleme hurda / Üretim (parti+hurda) / Müşteri (parti+hurda) AYRI sütunlarda, `totalScrap` türetilir. |
| `POST /api/planning/schedule/suggest` · `schedule/apply` | **Çizelgeleme önerisi** (OR-Tools CP-SAT, yalnız admin; ASLA otomatik uygulanmaz): bekleyen iş emirlerini tezgahlara önerir (gövde yok) · onaylanan atamaları işler (`{assignments: [{no, machineId}]}` → `{applied, skipped}`; başlamış iş emri sessizce atlanır). |
| `/api/planning/material/need` · `material/consumption[.csv]` · `material/fis` (POST) · `material/fis/undo` (POST) | **Hammadde ve sarfiyat** (yalnız admin): ihtiyaç (açık iş emirlerinin tamamı; Merkez + Rezerv stoğuna göre eksik/fazla) · gerçekleşen sarfiyat (biten iş emirleri, `?from=&to=&fis=`; CSV `&view=is-emri\|hammadde`) · Mikro sarfiyat fişi girildi işareti (`orders[], docNo?, kg?, note?, sendVirman?`; 2026-12-21: varsayılan `sendVirman!==false` ÖNCE Merkez'den ÇIKAN gerçek virman fişi gönderir, SONRA işaretler — biri başarısız olursa `failed[]` ile raporlanır, işaretlenmez; `sendVirman:false` eski salt-yerel davranış, "Virman fişi kes (Mikro)…" ile zaten ELLE farklı hammadde/kg ile gönderilmiş iş emirleri için) ve geri alma. |
| `GET/POST /api/planning/material/quarantine` · `quarantine/:id/retry-transfer` (POST) · `quarantine/:id/return` (POST) · `quarantine/:id` (DELETE) | **Hammadde karantinası** (yanlış teslimat, §6 "Hammadde karantinası"): liste (`?status=`) · "Karantinaya aktar" (`{stockCode, stockName?, kg, note?}`, 201; Merkez(1)→Karantina(5) sevk fişini hemen dener) · başarısız sevkiyatı yeniden dene · "İade et" (Karantina'daki TAM miktarı sarf/virman ÇIKAN ile düşer) · sil (Karantina'da gerçekten duran kayıt silinemez). Hepsi `hammadde:yazabilir` (silme dahil). |
| `GET/POST /api/planning/material/stock-count` · `stock-count/:id` (GET) · `stock-count/lines/:id` (PUT) · `stock-count/lines/:id/approve\|reject\|send` (POST) · `stock-count/lines/:id/preview` (GET) · `stock-count/:id/approve-matched\|send-all` (POST) | **Hammadde sayımı** (fiziksel sayım Excel'i → onay → Mikro stok virman fişi, §6 "Hammadde sayımı"): liste · yükle (`?depotNo=&depotName=&filename=&note=`, gövde = ham `.xlsx`, ZORUNLU depo; 201, taslak) · ayrıntı · bekleyen satırı düzelt (`{countedKg?, stockCode?}`) · onayla (`{stockCode?}`)/reddet/gönder (onaylı+farklı satırın Mikro'ya stok virman fişi; başarıda `material_stock` hemen güncellenir) · önizle (göndermeden gövdeyi göster) · tam eşleşenleri toplu onayla / onaylı farkları sırayla tümünü gönder. Hepsi `hammadde:yazabilir` (okuma dahil genel `material` GET kuralından). |
| `GET /api/planning/work-orders/:no/depot-status` · `POST .../depot/finish-transfer` · `POST .../depot/packing-transfer` | **Bitmiş ürün depo akışı** (Merkez↔Geçici, Mikro; yalnız admin, §6): durum (üretilen/aktarılan, paketlenen/sevk edilen) · iş emri bitince Merkez→Geçici (gönderilmemiş kısım) · paketlenince Geçici→Merkez (DELTA). `MIKRO_WRITE_ENABLED` olmadan 409 `mikro-write-disabled`, hiçbir şey yazılmaz. |
| `GET /api/planning/material/need/:no` | **Bir iş emrinin hammadde durumu** (`hammadde`/okuma, §6 "Hammadde ihtiyacı programda görünür"): `{no, row, group}`; iş emri açık değilse ya da numuneyse ikisi de `null`. |
| `/api/planning/work-orders/:no/cards` (POST) · `work-orders/:no/fields` (POST) | **Ürün tanıtım kartı bas** (tek adım; operatör + yönetici; gövde `{person?, gkkReportNo?, steps?}`: `steps` = yıkama/kurutma/tavlama kutuları) ve **tezgah başından iş emri alanı düzenleme** (ilk onay rapor no, ölçülen net gramaj, GKK rapor no, kullanılan hammadde, açıklama). |
| `/api/planning/work-orders/:no/measurements` (GET/POST) · `work-orders/:no/measure-plan` (PUT) · `crates/:id/sheet` (GET) | **Ölçü kontrolü** (operatör + yönetici): plan + sütunlar, saatlik ölçüm kaydı, kartın föyü. |
| `/api/planning/crates` · `crates/:id` · `crates/:id/close\|pack\|void` · `work-orders/:no/crates` (POST) · `crates/sequence` (PUT, yönetici) | **Kasa / Ürün Tanıtım Kartı** (operatör + yönetici): kasalar (`?woNo=&machine=&state=&q=`; `q` verilirse kart no ile TAM eşleşme aranır ve `state` YOK SAYILIR — kart hangi durumda olursa olsun, ret/iptal dahil, bulunur; §6 "Kasalar ekranında kart no ile arama"), kasa + kart bilgileri, kapat (`person?`), paketleme adedi (`qty, person?`), iptal (`reason`), iş emrinde yeni kasa aç (kart numarasını sistem verir), kart numarası sırası tabanı (`last`). |
| `/api/planning/gkk` (GET/POST) · `gkk/sequence` (PUT) · `gkk/:id` (PUT/DELETE) | **GKK rapor numaraları** (EYS.FR.011): liste/arama (`?q=&erpMaterial=&stockCode=`; `matches[]` iş emri hammaddesine uyanlar, `match`: `tam`/`islemli`/`urun`; liste öğeleri `fileCount` taşır — kalite raporu PDF'i), yeni numara (POST), düzenle/sil, numara tabanı. **Okuma: herkes (izleyici dahil); yazma yalnız yönetici.** |
| `GET/POST /api/planning/gkk/:id/files` · `/api/planning/gkk-folder` (GET/PUT dir/POST match) · `gkk-files/:id` (GET/DELETE) | **GKK kalite raporu PDF'i, klasörden ya da elle (2026-11-17/12-03, §6):** bu kaydın hammaddesine bağlı dosyalar (satırın üstüne basınca açılır; okuma herkes) / manuel yükleme ("Düzenle" penceresinden, `?name=`) · klasör durumu/ayarı/tek seferlik eşleme (dosya adından hammadde çıkarılır; **yalnız yönetici**) · dosyayı indir/aç (herkes) / yükle+kaldır (`gkk` yazabilen her role, 2026-12-09'dan beri — eskiden kaldırma yöneticiye özeldi). |
| `GET /api/planning/gkk/:id/approval` · `GET .../approval/suggest?boruCubuk=` · `PUT .../approval` | **GKK kalite kontrol onayı (EYS.FR.006, dijital, §6):** kayıtlı onay (`approval:null` yoksa) · EYS.TL.001'den önerilen kriter satırları (hammadde cinsinden şekil+ölçü çözülür, çubuk/boru elle seçilir) · formu kaydet/üzerine yaz (`{..., criteria, partiSonucu, onaylayan, ...}`; Kabul/Şartlı Kabulde onaylayan zorunlu). Okuma herkese, kaydetme `gkk` yazabilen role. |
| `/api/planning/first-approvals` (GET/POST) · `first-approvals/sequence` (PUT) · `first-approvals/:id` (PUT/DELETE) | **İlk onay raporu** (EYS.FR.013): liste (`?q=&year=`), numara al (`woNo, person?, again?`; **operatör + yönetici**, iş emrinin alanına da yazar), elle kayıt ve düzeltme `ilkonay` yazabilen role, silme/numara tabanı yalnız yönetici; okuma herkes. |
| `/api/planning/samples` (GET/POST) · `samples/:id` (GET/PUT/DELETE) · `samples/:id/decide\|reopen` (POST) · `samples/sequence` (PUT) · `samples/stats` (GET) | **Numune takip** (EYS.FR.012, `products`'a bağlanmaz — **YENİ ürün kodu oluşturma akışı HARİÇ**, bkz. altta): liste (`?q=&status=`), yeni form (yalnız müşteri zorunlu; `customerGroupCode`+`codePrefix` birlikte verilirse YENİ Alen ürün kodu üretir), ayrıntı/düzenle (`machineId` dahil), sil (admin), müşteriden gelen karar (`{status, decidedOn?, note?}`) ve geri al, numara tabanı (admin), **analiz** (`?from=&to=`: karar tarihine göre ret oranı + talep edilen/bekleyen, vars. aralık bu ayın başından bugüne). `numune` ekranı: GET okuma, POST/PUT/decide/reopen yazma. |
| `GET /api/planning/samples/customer-groups` · `samples/next-stock-code?group=&prefix=` (GET) · `samples/:id/retry-mikro-product\|retry-mikro-weight` (POST) | **Numune: yeni ürün kodu + Mikro** (2026-11-13, §6 "Tezgaha bağlama + YENİ ürün kodu oluşturma"): sabit 19 müşteri grubu listesi · kod önizlemesi (rezerve ETMEZ; `prefix`: `SR`\|`Nİ`) · Mikro'daki stok kartı oluşturma/ağırlık güncellemeyi elle yeniden dener (yalnız `autoGenerated` numunede; **`StokKaydetV2` gerçek Mikro'ya karşı hiç denenmedi**). `numune` ekranı: GET okuma, POST yazma. |
| `GET /api/planning/samples/materials?q=&limit=` · `GET/POST /api/planning/samples/:id/drawings` · `GET/DELETE /api/planning/samples/:id/drawings/:did` | **Numune: hammadde arama + teknik resim** (2026-11-13, §6 "Numune formunda hammadde seçimi…"): Mikro'da canlı hammadde arama (dar, numune-özel uç; `hammadde` ekranının kendi ucuna bağımlı değil) · PDF listele/yükle (gövde = ham PDF, `?name=`; en çok 8, her biri ≤20 MB) · indir/görüntüle (herkes) / kaldır. `numune` ekranı: GET okuma, POST/DELETE yazma. |
| `/api/planning/quarantine` (GET/POST) · `quarantine/:id` (GET/PUT/DELETE) · `quarantine/:id/exit\|reopen\|corrections` (POST) · `quarantine/corrections/:id` (DELETE) | **Hurda girişi** (karantina giriş-çıkış EYS.FR.043 + tashih EYS.FR.049, `products`'a bağlanmaz, §6 "Hurda Girişi"): liste (`?q=&status=`), yeni giriş kaydı (`wo_no?` ile iş emrine bağlanabilir), ayrıntı (tashih geçmişi + toplamlar + `depot`: Mikro Karantina deposu özeti) / düzenle, sil (admin), çıkış yap (`{exitReason, exitedOn?, exitedBy}`), geri al, tashih ekle (`{doneOn?, operator, description, qty, okQty?, scrapQty?, manHours?, note?}` — bağlıysa Mikro'ya otomatik yansır, §6), tashih sil (admin). `hurda` ekranı: GET okuma, POST/PUT/exit/reopen/corrections yazma. |
| `GET /api/planning/quarantine/hurda-deposu?from=&to=` · `POST quarantine/:id/depot/retry-giris` | **Karantina deposu** (Mikro dep_no=5, §6 "Karantina deposu"): Karantina→Hurda(3) başarılı transferlerin dökümü · başarısız Karantina GİRİŞ'ini elle yeniden dener. `hurda` ekranı: GET okuma, POST yazma. |
| `/api/planning/devices` (GET/POST) · `devices/categories` (GET) · `devices/import` (POST) · `devices/:id` (GET/PUT/DELETE) | **Ölçüm cihazları takip** (EYS.LS.006, `products`'a bağlanmaz, §6 "Ölçüm Cihazları Takip"): liste (`?q=&active=&usable=&calibration=&category=&name=&department=`, kalibrasyon durumu hesaplanır), kategori açılır kutusu (DISTINCT), yeni cihaz ekle, Excel'den ilk kurulum aktarımı (gövde = ham `.xlsx`, admin), ayrıntı/düzenle, sil (admin). `olcucihazlari` ekranı: GET okuma, POST/PUT yazma; `import` ve `DELETE` kayıtsız → admin. |
| `GET /api/planning/maintenance?q=` · `maintenance/import` (POST) · `maintenance/types` (POST) · `maintenance/types/:id` (PUT/DELETE) · `maintenance/types/:id/items` (POST) · `maintenance/items/:id` (PUT/DELETE) · `maintenance/assets` (POST) · `maintenance/assets/:id` (PUT/DELETE) · `maintenance/assets/:id/logs` (GET/POST) · `maintenance/logs/:id` (DELETE) · `maintenance/auto-tick` (GET/PUT) | **Bakım** (EYS.FR.016 + Bakım Sicil Kartları, `products`'a bağlanmaz, §6 "Bakım"): tip → makine → kalem ağacı (durum tamam/yaklaşıyor/gecikti hesaplanır), tik at / rutin-arızi kayıt ekle, bir makinenin geçmişi. Periyot (`period_unit/period_every/times_per_period/anchor_months`) yalnız kalem düzenlemeden değişir. **Otomatik tik anahtarı** (§6 "Bakım: otomatik tik"): `{enabled}` — kapalıyken ustanın tikleme davranışını etkilemez, yalnız sistemin kendiliğinden attığı tiki durdurur. `bakim` ekranı: genel görünüm GET okuma, tik/log POST yazma; tip/kalem/makine CRUD, log silme, Excel içeri aktarma ve otomatik tik anahtarı kayıtsız → admin. |
| `GET /api/planning/drawing-tracking?q=&customer=&limit=&offset=` · `GET drawing-tracking/customers` · `PUT drawing-tracking/:kod` · `POST drawing-tracking/import` | **Teknik resim takip** (EYS.LS.007, `products`'a bağlı okur ama ayrı tabloda tutar, §6 "Teknik Resim Takip"): sistemdeki her ürünün resim durumu (var/yok, dosya sayısı)/rev no (sistem otomatik artırır)/tarihleri, liste (ürün listesiyle aynı arama + `customer` ile müşteriye göre TAM eşleşme filtresi), DISTINCT müşteri adları (açılır kutu), düzenle (satır yoksa oluşturulur), Excel'den ilk/tekrar aktarım (gövde = ham `.xlsx`, admin; Alen koduyla eşler, yinelenen kod en yeniyi baz alır). `teknikresim` ekranı: GET okuma, PUT yazma; `import` kayıtsız → admin. |
| `GET/POST /api/planning/tool-items` · `GET tool-items/categories` · `POST tool-items/import` · `GET/PUT/DELETE tool-items/:id` | **Takım ve Pens Takip** (EYS.LS.026, `products`'a bağlanmaz, §6 "Takım ve Pens Takip"): liste/ara (`?q=`), yeni kayıt (kategori+tanım zorunlu, kalan alanlar serbest metin — `qty`/`criticalQty` de dahil, "X" gibi sayısal olmayan işaretler kabul edilir), DISTINCT kategori listesi (öneri açılır kutusu), Excel'den içeri aktarma (gövde = ham `.xlsx`; çalışma kitabındaki her sayfa Takım Takip/Pens Takip/Takım Uçları-Tutucuları şekilleriyle sırayla denenir; aynı kategori kümesini üreten yinelenen bir sayfa TAMAMEN atlanır), ayrıntı/düzenle, sil (admin). `takimtakip` ekranı: GET/POST/PUT yazma role'e; `DELETE` ve `import` kayıtsız → admin. |
| `/api/planning/work-orders/:no/print.pdf` (GET) · `work-orders/:no/drawings.pdf` (GET) · `work-orders/:no/drawings?name=` (POST) · `work-orders/:no/drawings/:id` (DELETE) | **İş emri formu + teknik resimler**: `print.pdf` = form (ön sayfa) + resimler (arka sayfalar) TEK PDF (`application/pdf`, izleyici ve operatör dahil herkes; ekranda gösterilen ve basılan dosya) · `drawings.pdf` = yalnız birleşik resimler · yükle (gövde = ham PDF, yönetici) · kaldır (yönetici). |
| `/api/planning/measure-reports` · `work-orders/:no/measure-report` · `products/:kod/measure-plan` (PUT) | **Ölçü raporları** (okuma herkes): ölçümü olan iş emirleri ve bir iş emrinin tüm ölçümleri · ürün kartının kalıcı ölçü planı (yönetici). |
| `/api/planning/work-orders` (+ `/next`, `/sequence`, `/:no`, `/:no/cancel`, `/:no/start`, `/:no/finish`, `/:no/pause`, `/:no/resume`, `/:no/reopen`) | **İş emri** (yalnız admin, `start`/`finish`/`pause`/`resume` tezgahbasi'na da açık): liste (`?q=&status=&machine=`; `status` artık `duraklatildi` de kabul eder), oluştur (POST: `lineId` ya da `stockCode`, `targetQty`, `machineId`, …), sıradaki numara, numara tabanı (PUT), ayrıntı + geçmiş + gerçekleşen üretim (`progress`), düzenle (PUT), iptal (POST, `reason`; artık `duraklatildi`'den de), **üretime başlat** (`machineId?, startAt?, person?, fields?`), **bitir** (`endAt?, person?`; sonuç dondurulur), **duraklat** (`note?`; tezgah serbest kalır), **devam ettir** (`resumeAt?, person?`; AYNI tezgahta), **üretime geri al**. |
| `GET /api/health` | Anonim/viewer: yalnız `{ok:true}`. **Admin:** durum + **`statusMapping`** (hangi ham değer hangi duruma eşlendi). |
| `GET /api/agent/machines?driver=&model=` | **Ajanın okuduğu tezgah listesi** — IP'si tanımlı olanlar; `model` (11TB / 22TB) verilirse yalnız o modeldekiler (her model kendi ajanıdır). Ajan bunu dakikada bir çeker. |
| `GET /api/drivers` · `GET /api/config` · `PUT /api/config/machines` | Sürücüler ve yapılandırma. |
| `POST /api/library/programs/delete` · `GET /api/library/log` | **Kütüphaneden silme** (admin; geri dönüşsüz): `ids`, `confirm` (tek programda adı, çoklu sayısı), `by`; yanıt `deleted[]`, `programs`, `versions` · silme kaydı (kim, ne zaman, sürüm SHA'ları). |
| `GET /api/library/config` · `/customers` · `/matrix[?library=]` | Özellik durumu (`transferEnabled`…), müşteri klasörleri, program × tezgah matrisi (`library`: `ortak` ya da bir tezgah kimliği, vars. `ortak`, §6 "Kütüphane bölünmesi"). |
| `GET /api/library/export.zip?library=` | **Kütüphaneyi ZIP olarak dışa aktar** (flash/USB'ye kopyalamak için, §6): seçili kütüphanedeki her programın en son sürümü, müşteri klasör yapısı korunarak. `library` geçersizse 400. |
| `GET/POST /api/library/programs` | Liste (`?library=&customer=&q=`); yükleme: gövde = ham dosya, `?library=&customer=&name=&by=&note=&originalName=` (201 yeni sürüm, 200 aynı içerik; `library` vars. `ortak`, §6 "Kütüphane bölünmesi"). |
| `POST /api/library/programs/text` | **Editör kaydı** (JSON: `text`, `lineEnding`, `encoding`, `bom`, `by`, `note`, `library?`; yeni program için `customer`+`name`, yeni sürüm için `programId`+`baseVersionNo`, `acceptNewer`). 201 yeni sürüm, 200 aynı içerik, 409 `code: exists` / `newer-version`. |
| `GET /api/library/programs/:id` · `/versions/:no[?download=1\|full=1]` | Sürümler (programın KENDİ kütüphanesindeki yedekleriyle) · önizleme (JSON; `full=1` kesmeden tam metin + `roundTrip`) ya da ham indirme. |
| `POST /api/library/programs/:id/rename` | **Kütüphanede yeniden adlandırma** (§6): `{name}` → 200 (ayrı: `renamed:false` no-op); 400 geçersiz ad; 404; 409 aynı klasörde ad çakışması. |
| `POST /api/library/programs/:id/rename-on-machines` | **Kopyası olan tezgahlarda da yeniden adlandırma** (gerçek FTP RNFR/RNTO, §6): `{customer, oldName, newName, machineIds, confirm}` (onay: 1 tezgahta kimlik, >1'de sayı) → `{machines, results[]}` (tezgah başına `outcome`: `degisti`/`atlandi`/`bulunamadi`/`hata`). `machineIds` boşsa 200 `{machines:0}`, hiç FTP'ye gidilmez. |
| `POST /api/machines/:id/programs/import-plan` · `GET .../import-plan/:planId[/diff?key=]` · `POST .../import-apply` | **Toplu alım** (admin; tornaya yalnız okuma): plan başlat (202, arka plan; gövdede `library?`, vars. `ortak`, §6 "Kütüphane bölünmesi") · durum/ilerleme + plan · bir çakışmanın iki yüzü (fark) · uygula (`decisions: {anahtar: 'al'|'atla'}`, `skipKeys`). |
| `POST /api/machines/:id/programs/push-plan` · `GET .../push-plan/:planId` · `POST .../push-apply` · `POST .../push-stop` · `GET /api/library/backups/:id[?download=1]` · `POST /api/library/backups/:id/restore` | **Toplu gönderme** (admin; tornaya yazar ve ezer, §6): plan (yalnız okuma, 202; gövdede `library?`, vars. `ortak`) · plan + uygulama ilerlemesi · uygula (`confirm` = tezgah kimliği, `acks`, `skipKeys`; 202; 22TB'de 422) · durdur · ezilen eski hâllerin yedeği (indir / yeni sürüm olarak al). |
| `POST /api/machines/:id/programs/delete-precheck` · `/delete` | **Tornadan silme** (admin; silme kapısı kapalıysa 422): ön kontrol (yazmaz) · sil (`confirm` = program adı, `acks`; gövdede `library?`, vars. `ortak`). Kayıt `kind: 'silme'`. |
| `POST /api/machines/:id/folders` | **Tezgahta yeni müşteri klasörü** (JSON: `name`, `confirm` = tezgah kimliği, `by`). Kayıt döner (`kind: 'klasor'`); 400/403/404/409/422/502 gönderme ile aynı. |
| `GET /api/machines/:id/programs[?library=]` | Son taramanın envanteri + kütüphaneye göre durum (`library` vars. o tezgahın kendi kütüphanesi değil, `ortak` — çağıran kütüphaneyi açıkça seçer, §6). |
| `POST /api/machines/:id/programs/scan` · `/import` | Tezgahı FTP ile tara (yalnız okuma) · tezgahtaki programı kütüphaneye al. Gövdede `library?` (vars. `ortak`). |
| `POST /api/transfers/precheck` · `POST /api/transfers` · `GET /api/transfers` | Ön kontrol (yazmaz) · gönder (`confirm` = tezgah kimliği, `acks`) · denetim kaydı. Hata kodları: 400 doğrulama, 403 kapalı, 404, 409 meşgul, 413 büyük, 422 desteklenmiyor, 502 tezgah/FTP. |

`window`: `30m` · `8h` · `24h` · `7d`. Ya da `from`/`to` (epoch ms veya ISO).

---

## 10. Sıradaki işler

- [ ] **Tablet Android uygulaması (3 Oukitel RT7): 2026-12-28'de 0.2.0 üç tablete kuruldu ve ana ekran yapıldı; baskı henüz denenmedi.**
      0.2.0: uygulama ana ekran olarak seçilebilir (kilit değil), PIN'li ayar ekranında "Ana ekranı değiştir", durum çubuğu simgeleri koyu.
      Deneme anahtarıyla imzalı (kalıcı anahtara geçerken silip yeniden kurmak gerekir). USB hata ayıklama iş bitince kapatılacak. Siteyi WebView'de açan küçük uygulama `android/` altında (Java, kütüphanesiz; `android\build.ps1` / `test.ps1`, araçlar `C:\Users\akcay\android-tools`).
      Plan `docs/tablet-android-uygulamasi-plani.md`, görev ve sözleşme `docs/tablet-android-gorevler.md`. Sitede iki küçük değişiklik: `window.AlenApp` varsa iş emri formu/fiyat penceresi PDF'i uygulamanın görüntüleyicisinde açar; baskı genişliği `afterprint`'e bağlı değil.
      **Kalan:** tabletle deneme (A5 kart tek sayfa, A4 yatay form, iş emri PDF'i, indirme/yükleme, PIN/adres ekranı); sürüm imza anahtarı (parolayı kullanıcı belirler, depo dışında yedeklenir); yazı tiplerini sunucudan verme; installer.

- [ ] **Numune Tezgah başında iş emri gibi (2026-12-24) KODLANDI, henüz commit/installer YOK.** Kartta "Başka iş emri başlat…" altında AYRI
      **"Numune formu başlat…"** düğmesi (`GET /api/planning/shop/samples` · `POST .../shop/samples/:id/start`, `tezgahbasi` yetkisi). Başlatınca numune
      işaretli gerçek bir iş emri açılır (`work_orders.sample_id/sample_code`, numara `yıl + 900001…`, normal sıra ilerlemez); başlat/duraklat/bitir, ilk
      onay, ölçü, kart aynen çalışır. Numune iş emri Mikro'ya hammadde/ürün YAZMAZ (rezervasyon, Geçici, paketleme, karantina kapalı), verimlilik/hurda
      raporuna ve çizelgeleme kuyruğuna girmez; "Sarfiyat ve fiş", "Sayım sonrası yakalama" ve "İhtiyaç" listelerinde YOKTUR ve numuneye fiş
      kesilemez (409 `sample-order`; kullanıcı kararı).
      **Kalan:** fabrikada gerçek kullanım.

- [ ] **Takım-uç-pens eşleme ekranı (plan `docs/takim-uc-pens-esleme-plani.md`): aşama 1-4 KODLANDI (2026-12-24), henüz commit/installer YOK.**
      Planlama > Üretim > "Takım-uç-pens eşleme" (`takimesleme` rol ekranı; göçle gelen roller almadı). Programlar **kütüphaneden**
      (ada göre; müşteri grupları = ürün kodu son 3 hanesi), her `T` kodu için takım/uç/not (`program-tools.js` ayrıştırır, `tool-setup.js`),
      aynı T kümesine sahip kopyalar tek eşleme ("varyant"), pens program düzeyinde (CNC-09'da iki yuva), kopyalama, geçmiş.
      Uç–takım bağlantısı `tool_links` (seçimden öğrenilir ya da Takım ve Pens Takip'ten eklenir). Uçlar `/api/planning/tool-setups*`.
      Aşama 4: Tezgah başında çalışan programda ve iş emirlerinde **"Ayar bilgisi"** (`GET /api/planning/shop/setup`, `tezgahbasi`
      yetkisi; tezgahın kendi kütüphanesindeki kopya öncelikli) ve A4 dikey **ayar kartı** (`dashboard/planning-setup-card.js`,
      eşleme ekranından da açılır; boş yuvalar elle doldurulabilir).
      **Kalan:** gerçek yazıcıdan baskı; fabrikada gerçek kullanım (önce tornaların programları kütüphaneye alınmalı); CNC-09
      programları (FOCAS ile çekme denenecek).

- [x] ~~Duraklatılan iş emri başka tezgahta devam ettirilebilmeli~~ — yapıldı (2026-12-30), bkz. §6 "Duraklat / devam ettir". Fabrikada denenmedi.
- [ ] **Banka fişleri: ekrandan ilk gerçek gönderim** (§6 "Banka fişleri"). Fabrikada gerçek ekstreyle önce TEK fiş gönderilip Mikro'da bakılacak;
      gelen havale ve personel ödemesinin ilki de ayrıca kontrol edilecek.

- [x] ~~Rezerv'deki hammaddeyi Merkez'e döndür~~ — yapıldı (2026-12-29), bkz. §6 "Hammadde ihtiyacı programda görünür".
- [ ] **NIDEC TAKISAWA ST-366 (FANUC Oi-TF Plus) — ARTIK CNC-09, FİİLEN GELDİ (2026-12-21) ve envantere eklendi**
      (bkz. §1 ve §6 "CNC-09 envantere eklendi"). **Artık `tools/focas-agent/Agent.cs` (asıl, sürekli çalışan
      ajan) da yazıldı ve DERLENDİ** (bkz. §6 "`tools/focas-agent/Agent.cs` yazıldı", 2026-12-21) — gerçek FANUC
      DLL'sine karşı (ulaşılamayan bir loopback adresiyle) smoke test edildi, ama **`FocasReader.cs` + `Agent.cs`
      + `tools/focas-probe` HÂLÂ HİÇBİRİ gerçek NIDEC TAKISAWA ST-366 donanımına bağlanmadı; RESMİ SDK/lisans
      HÂLÂ YOK.** **GÜNCELLEME (2026-12-22): `focas-probe` gerçek CNC-09'a karşı İLK KEZ çalıştı** (bağlantı, kimlik,
      durum, program adı, parça sayacı `Macro3901`, süre sayaçları okundu; ~12 dk canlı üretim kaydı alındı) — bkz. §3
      "CNC-09 İLK GERÇEK FOCAS BAĞLANTISI". Bulgulara göre `DurumEsle` (reset darbesi alarm sayılmasın), `mainProgram`/`mode`
      ve backend `programOf` (O9xxx/O0 alt programları) düzeltildi. Kalan: `focas-agent.exe` gerçek makinede, `Macro3901`'in
      panel sayacıyla teyidi, switch'e kablo çekilince IP + Setup.exe + resmi SDK kararı. (Aşağıdaki "henüz denenmedi" cümleleri
      bu güncellemeden ÖNCEKİ durumu anlatır.) Bkz. §3 "FANUC/FOCAS ailesi — ST-366 gelmeden ÖNCE masa başı araştırma" (makinenin fiziksel
      varlığı bu araştırmanın HİÇBİR satırını geçersiz kılmadı), "🚨 KULLANICI KARARI", "`fwlib.cs` incelendi",
      "`FocasReader.cs` iskeleti yazıldı" ve "`tools/focas-probe` iskeleti de yazıldı" (hepsi 2026-12-11).
      **Kritik hatırlatma: `tools/focas-agent/vendor/`daki ladder99'dan alınan `Fwlib32.dll`/`fwlibe1.dll`/
      `fwlib.cs` Setup.exe'ye (build-installer.ps1) ASLA eklenmeyecek** — gerçek donanımda test edilene ve resmi
      SDK kopyası (TAKISAWA/FANUC bayisi) temin edilene kadar. Somut sıradaki adım DEĞİŞMEDİ: Ethernet bağlanıp
      gerçek bir IP alınınca ÖNCE `tools/focas-probe/focas-probe.exe --host <ip> --seconds 60` ile ilk, dikkatli,
      tek seferlik bağlantı+kimlik testi (kullanıcı kararıyla "sonraya" bırakıldı, henüz denenmedi), SONRA (probe
      sonuçlarına göre, `FocasReader.cs`'teki tahminler gerekirse düzeltildikten sonra) `focas-agent.exe` denenir;
      IP/seri no netleşince `config/machines.json`'daki CNC-09 kaydı Ayarlar ekranından güncellenecek.
- [ ] **Çizelgeleme (OR-Tools): gerçek "tezgah-ürün uygunluk" kısıtı artık daha ACİL** (filo CNC-09 ile ilk kez
      heterojen oldu, bkz. §6 "CNC-09 envantere eklendi"). `schedulable:false` (`machines.json`) yalnızca GEÇİCİ
      bir durdurucu — CNC-09'u tamamen havuzdan çıkarıyor, ama 8 ARIX tornasının kendi aralarındaki (zaten var
      olan, dokunulmayan) "birbirinin yerine geçebilir" varsayımını düzeltmiyor. Gerçek bir sistem: hangi ürünün
      hangi tezgah(lar)da üretilebileceğini (`products` tablosuna ya da ayrı bir eşleme tablosuna) kaydetmek ve
      `schedule.js#buildProblem()`'in iş-tezgah eşleşmesini buna göre kısıtlamak — henüz tasarlanmadı/yazılmadı.
- [ ] **GKK kalite kontrol onayı (EYS.FR.006, dijital, 2026-12-04) gerçek yazıcıdan/fabrikada HENÜZ DENENMEDİ** —
      yalnız izole bir tarayıcı testiyle uçtan uca doğrulandı (bkz. §6 "GKK kalite kontrol ONAYI"). Sıradaki:
      gerçek yazıcıdan A4 baskı + kâğıt EYS.FR.006 ile yan yana karşılaştırma; ustaların gerçek bir tedarikçi
      raporuyla formu doldurması (özellikle "Sertifika Kontrolü" satırının yalnız sertifika-uygunluk kontrolü mü
      yoksa kimyasal kompozisyon da mı kapsadığı — şimdilik yalnız nitel OK/RET, sayısal karşılaştırma yok).
- [ ] **Hammadde sayımı (`stock-count.js`, 2026-11-30) GERÇEK Mikro'ya karşı HENÜZ DENENMEDİ** — yalnız kod + 18
      testle + izole bir tarayıcı testiyle (yazma kapalıyken) doğrulandı, bkz. §6 "Hammadde sayımı". Yönetici ile
      birlikte: (1) gerçek fiziksel sayım Excel'inin sütun başlıklarını görüp `findStockCountHeader`'ın aday listesini
      gerekirse genişlet; (2) `MIKRO_WRITE_ENABLED` açık bir ortamda TEK bir satırla ilk gerçek stok virman denemesi
      (küçük, geri alınabilir bir fark ile başla); (3) `material_stock`'un gerçekten hangi depoyu/depoları yansıttığını
      (tek depo mu toplam mı) netleştir — depo seçiminin doğruluğu buna bağlı.
- [x] ~~v1.0.14 installer~~ — yapıldı, kullanıcıya teslim edildi ve fabrika PC'sine (192.168.1.50) kuruldu (çok önceden).
      2026-11-26'da biriken dört gerçek düzeltmeyi içeriyordu: (1) e-posta revizyon ayrıştırma, (2) Paketleme listesi
      (EYS.LS.005) Excel içeri aktarmadaki "koli ağırlığı" binlik-ayracı hatası, (3) Paketleme formunun ürün arama
      kutusunun `paketleme`-dışı bir ekranın yetkisine bağımlı olması, (4) beş ekranda "Excel'den içeri aktar…"ın
      iki pencere birden açması (`data-act="import"` çakışması). Ayrıntı: yukarıdaki "GERÇEK HATA bulunup
      düzeltildi" notları.
- [ ] **"Adedi düzelt…" (bitmiş iş emrinde, 2026-11-18) GEÇİCİDİR — bitmiş ürün depo akışı (`PRODUCT_DEPOT_ENABLED`)
      açılınca KALDIRILMALI ya da kısıtlanmalı.** Bkz. §6 "İş emrinde bitmiş adedi düzeltme". O akış açılınca
      düzeltme ile zaten Mikro'ya gönderilmiş bir miktar arasındaki tutarsızlık riski gerçekleşir hâle gelir.
- [x] **Mail'den otomatik sipariş girişi — YAPILDI.** Bkz. §6 "Mail'den otomatik sipariş girişi" (2026-11-16/17):
      yeni sipariş + revizyon için göster-onayla kararlaştırıldı; **PDF metin okuma, tablo ayrıştırma + müşteri
      eşleme + taslak veritabanı + onay ekranı (yeni "Yeni siparişler" sekmesi — `yenisiparis`) VE Tesseract OCR
      entegrasyonu AYNI oturumda YAPILDI ve kullanıcının verdiği GERÇEK taranmış PDF ile uçtan uca doğrulandı**
      (bkz. §6 "Tablo ayrıştırma + taslak veritabanı + onay ekranı" ve "Tesseract OCR entegrasyonu"); ilk tahmin
      ("DCTDecode=JPEG yeter") gerçek veriyle YANLIŞ çıktı (asıl ihtiyaç CCITT Group4, MRC çift katmanlı tarama),
      yolda 6 gerçek hata bulunup düzeltildi. `npm test` 813/813 yeşil. **Tesseract'ın installer'a gömülmesi
      (`tur`/`eng`/`osd` dahil) YAPILDI (2026-11-19, v1.0.9).** **Revizyon e-postasının GERÇEK biçimi (vurgulu hücre
      DEĞİL, fazladan bir hücre: eski değer + yeni değer/"iptal") bulunup DÜZELTİLDİ ve kullanıcının kendi GERÇEK
      revizyon örneğiyle uçtan uca doğrulandı (2026-11-19).** **"Mail üzerinden okuma yapmaya gerek yok, yönetici
      tabloyu kopyalayıp yapıştırır" netleşti (2026-11-19, kullanıcı kararı) — Graph API/otomatik mail tarama bu
      özellik için GEREKSİZ görülüp vazgeçildi.**
      **Mikro'ya YENİ sipariş yazma (`SiparisKaydetV2`) — GERÇEK YAZMA BAŞARILI (2026-11-18)** — bkz. §6 "Mikro'ya YENİ
      sipariş yazmak" > "GERÇEK İLK YAZMA DENEMESİ". Kullanıcının onayıyla gerçek bir eski sipariş (SAS0003812, HAVANA,
      4 kalem) "yeni sipariş gibi" yeniden girildi — İLK denemede `StatusCode:200`, SPR-755, 4 satır, salt okuma ile
      tam doğrulandı; `sip_evrakno_seri`/`sip_evrakno_sira`'yı kendimiz hesaplayıp göndermenin (en belirsiz noktaydı)
      VE tek evrakta birden çok kalemin (`previewCreateOrder` artık `items[]` alıyor) İKİSİ de çalıştığı kanıtlandı.
      - [x] **SPR-755 (HA VANA, 120.10.0007) test kaydı Mikro'dan SİLİNDİ (kullanıcı onayı, 2026-11-18).** Eski not:
            kullanıcı "sonra sileriz" demişti,
            bir sonraki oturum bunu kontrol etmeli/hatırlatmalı (4 satır, GUID'ler CLAUDE.md'de "GERÇEK İLK YAZMA
            DENEMESİ" bölümünde kayıtlı; `SiparisSilV2`/`SiparisGuidSilV2` hiç araştırılmadı, muhtemelen kullanıcı
            kendi Mikro ekranından elle siler).
      - [x] **PDF ayrıştırma düzeltmesi (karakter-karakter HAVANA PDF'i) YAPILDI ve 2026-11-18'de ikinci kez
            uçtan uca doğrulandı** (bkz. §6 "PDF karakter-karakter ayrılma düzeltmesi" + hemen altındaki "TÜM 4
            GERÇEK PDF... YENİDEN DOĞRULANDI" tablosu): `mergeCharacterCells` ile hücreler birleştiriliyor, 4/4
            satır tam eşleşiyor, adet de (daha önce "çıkmıyor" diye kayıtlıydı — o not YANLIŞTI/güncel değildi)
            açıklama metnindeki "500,00Adet" kalıbından doğru çıkarılıyor. Dört gerçek PDF'in dördü de artık
            üretim yolundan (`importPdf`) sorunsuz geçiyor.
      - [x] **"Hepsi TEK siparişte Mikro'ya gönder" (çok satırlı taslak → tek evrak) YAPILDI ve İKİNCİ KEZ GERÇEK
            Mikro'ya karşı BAŞARILI (2026-11-19)** — bkz. §6 "Hepsi TEK siparişte Mikro'ya gönder". Gerçek bir
            Konveyör PDF'i (`4100018539.PDF`, kullanıcının Downloads'undan) "Yeni siparişler" ekranından GERÇEK
            tarayıcı akışıyla (PDF yükleme hâlâ API'ye doğrudan istekle — tarayıcı dosya seçici kısıtı aynen
            geçerli, ama onaylama/gönderme adımlarının HEPSİ gerçek düğmelerle) işlendi: 11 satırın 10'u onaylandı,
            yeni toplu düğmeyle TEK evrakta (SPR-755, müşteri 120.10.0011 KONVEYÖR, toplam 448.308 TL) gönderildi,
            salt okuma ile tam doğrulandı.
      - [x] **ÇÖZÜLDÜ (2026-11-19): bu SPR-755 GERÇEKTEN bir DUPLİKASYONDU** — aynı PO (4100018539) zaten
            `SPR-747` olarak Mikro'da duruyordu (muhtemelen bu PDF'in bir ÖNCEKİ revizyonu). Kullanıcı SPR-755'i
            kendisi sildi; bu da "Mikro'dan yenile"nin silinen siparişleri HİÇ fark etmediği GERÇEK bir bug'ı
            ortaya çıkardı — bkz. §6 "ÜÇ GERÇEK BULGU + DÜZELTME" (düzeltildi: `mikro.js` artık `keepOld:false`,
            `markStale` gerçekten çalışıyor) ve PDF'in kendi PO numarasının (`sip_belgeno` için) artık otomatik
            çıkarıldığı (`extractDocOrderNo`, aynı bölüm) — ikisi de test edilip gerçek veriyle doğrulandı.
      - Mükerrer mail tespiti ve revizyon eşleştirmesinin gerçek bir e-posta HTML'iyle (yalnız değerlerle değil)
        doğrulanması hâlâ bekliyor; Graph API/otomatik mail tarama ise yukarıda "GEREKSİZ görülüp vazgeçildi."
      - [ ] **FABRİKA PC'sine (192.168.1.50) `mikro.js`'nin `keepOld:false` düzeltmesi henüz ULAŞMADI** — o makinenin
            kendi backend sürecinin yeniden başlatılması (bir sonraki Setup.exe kurulumu ya da elle güncelleme ile)
            gerekiyor; o PC'deki "Siparişler" ekranındaki HAVANA + Konveyör SPR-755 kayıtları ancak o zaman düzelir.
      - [ ] **Henüz yapılmayan: aynı PO numarasıyla (artık otomatik çıkarılan `custOrderNo`) var olan bir `order_lines`
            kaydı varsa, yeni bir taslak onaylanmadan ÖNCE kullanıcıyı uyarmak** — bu turda yalnız ÇIKARIM eklendi,
            SPR-747/SPR-755 gibi bir duplikasyonu ÖNLEMEZ (yalnız kullanıcı fark edip elle sildi). Gerçek bir ihtiyaç
            olarak doğrulandı, henüz tasarlanmadı/yazılmadı.
- [x] ~~Program kütüphanesi bölünmesi (ortak + makine başına)~~ — yapıldı (2026-11-03), bkz. §6 "Kütüphane bölünmesi: Ortak + makine başına". **Fabrika PC'sinde gerçek kullanımda henüz denenmedi** (yalnız bu makinedeki geliştirme veritabanıyla).
- [x] ~~Bir tezgahın kütüphanesini flash/USB'ye aktarma (ZIP)~~ — yapıldı (2026-11-03), bkz. §6 "Kütüphaneyi ZIP olarak dışa aktarma".
- [x] ~~Bitmiş ürün depo akışı (Merkez↔Geçici, Mikro)~~ — kod YAZILDI, GERÇEK Mikro'ya karşı uçtan uca doğrulandı (2026-11-04, SR040.013,
      iş emri 2026001199: 10 adet Geçici GİRİŞ virmanı → 8 adet paketlenip Merkez'e TRANSFER → 2 adet kalan fark), bkz. §6 "Bitmiş ürün depo akışı".
      Yolda GERÇEK bir tasarım hatası bulunup düzeltildi (Merkez→Geçici transfer yerine Geçici içi GİRİŞ virmanı) ve GİRİŞ yönünün kök nedeni
      (evrak serisi boş olmalı) çözüldü. Üç adımın (GİRİŞ/TRANSFER/ÇIKAN "Farkı temizle…") hepsi UI'dan uçtan uca denendi. **Sıradaki:**
      `MIKRO_WRITE_ENABLED` gerçek kurulumda/Setup.exe'de açma kararı (yönetici ile birlikte, hâlâ kapalı).
- [x] ~~Installer'a MikroAPI ortam değişkenlerini GÖM~~ — yapıldı (2026-10-29), bkz. "MikroAPI kimlik bilgileri ve yazma artık installer'a gömülüyor".
- [x] **Numune: tezgaha bağlama + yeni ürün kodu + Mikro yazma** — yapıldı (2026-11-13), bkz. §6 "Tezgaha bağlama + YENİ ürün kodu
      oluşturma". Tarayıcıda gerçek dev sunucusuna karşı uçtan uca denendi (kod üretimi, ürün kartı). **Mikro yazma mekanizması
      2026-11-16'da GERÇEK Mikro'ya karşı doğrulandı** (bkz. §6'daki aynı bölümün sonu) ve `mikro-stock.js`'teki `previewCreateProduct`/
      `previewUpdateProductWeight` AYNI GÜN bu bulgulara göre düzeltildi: yeni kart `StokKaydetV2`+`user_tablo` ile, var olan kartı
      güncelleme (ağırlık dahil) `StokKaydetV2` DEĞİL `KayitKaydetV2` (Tablo No 13, KayitTipi '1') ile. SR/Nİ kod numaralandırmasının
      AYNI müşteri grubunda BAĞIMSIZ değil ORTAK sayıldığı da bu testte bulunup düzeltildi (`nextStockCode()`). **Kalan iş: bu
      düzeltilmiş kodun bir dahaki gerçek numune testinde yönetici ile birlikte TEKRAR gerçek Mikro'ya karşı doğrulanması** (bugünkü
      kod değişikliği yalnız sahte istemciyle birim testiyle sınandı, gerçek Mikro'ya bir daha yazılmadı).
- [x] ~~Hurda Girişi (karantina giriş-çıkış EYS.FR.043 + tashih EYS.FR.049)~~ — yapıldı (2026-11-04), bkz. §6 "Hurda Girişi". Tarayıcıda gerçek
      sunucuya karşı uçtan uca denendi (giriş → tashih → çıkış → geri al → yazdırma önizlemesi). **Sıradaki:** gerçek yazıcıdan baskı, fabrika
      PC'sinde gerçek kullanım, admin'in bu ekranı hangi role (yeni ya da var olan) açacağına karar vermesi (göçle gelen roller otomatik almadı).
      **Installer v1.0.3'te derlendi** (bkz. §6 "MikroAPI kimlik bilgileri ve yazma artık installer'a gömülüyor").
- [x] ~~Ölçüm Cihazları Takip (EYS.LS.006)~~ — yapıldı (2026-11-05), bkz. §6 "Ölçüm Cihazları Takip". Gerçek EYS.LS.006 dosyasıyla uçtan uca
      denendi (169/175 gerçek cihaz içeri aktarıldı, kalibrasyon renkleri doğru). **Sıradaki:** gerçek yazıcıdan baskı, fabrika PC'sinde
      Setup.exe sonrası gerçek ilk kurulum akışı (bu ekranın asıl amacı budur), admin'in bu ekranı hangi role açacağına karar vermesi.
      **Installer v1.0.3'te derlendi.**
- [x] ~~Teknik Resim Takip (EYS.LS.007)~~ — yapıldı (2026-11-06), bkz. §6 "Teknik Resim Takip". Gerçek EYS.LS.007 dosyasıyla uçtan uca
      denendi (343/389 satır eşleşti); `doc-folder.js` kancası ("ilk eşleme vs gerçek revizyon" ayrımı) gerçek bir PDF ile tarayıcıda da
      doğrulandı. **Sıradaki:** gerçek fabrika kullanımı, admin'in bu ekranı hangi role açacağına karar vermesi. **Installer v1.0.3'te derlendi.**
- [x] ~~Bakım (EYS.FR.016 + Bakım Sicil Kartları)~~ — yapıldı (2026-11-11), bkz. §6 "Bakım". Gerçek Bakım Sicil Kartları
      dosyasıyla uçtan uca denendi (12 sayfa → 4 tip, 11 makine; 1 sayfa gerçek bir veri kalitesi hatası yüzünden — BS.012'nin
      kendi "Sicil No" hücresi yanlışlıkla "BS.010" yazıyor — doğru şekilde atlandı). **Sıradaki:** BS.012'nin sicil no'sunu
      kaynak Excel'de düzeltip yeniden içeri aktarmak ("BÜYÜK CNC TORNA" tipi henüz hiç oluşmadı); fabrika PC'sinde gerçek
      kullanım; admin'in bu ekranı hangi role açacağına karar vermesi (göçle gelen roller otomatik almadı). **Installer v1.0.4'te derlendi**
      (bkz. §6 "MikroAPI kimlik bilgileri ve yazma artık installer'a gömülüyor"), **fabrika PC'sine henüz kurulmadı.**
- [ ] **Çizelgeleme / optimizasyon (OR-Tools CP-SAT) — MVP + Setup.exe'ye Python gömme YAPILDI (2026-10-26), yalnız sentetik veriyle ve bu makinede derlenen pakette denendi.** Ayrıntı: §6 "Çizelgeleme / optimizasyon". Sıradaki: fabrika PC'sinde gerçek kurulum + gerçek iş emri verisiyle dene.
- [ ] **`kurulum/kurulum.ps1`'i gerçek Windows'ta çalıştır** — yükseltilmiş
      oturumda hiç denenmedi. Artık en kolay yol: `installer/` ile üretilen
      Setup.exe'yi hedef PC'de çalıştırmak (görev, güvenlik duvarı, açılışta
      başlatma ve SYSTEM hesabında ajan ilk kez orada sınanır).
- [x] ~~22TB tezgahta ilk gerçek bağlantı~~ — yapıldı (2026-10-08, CNC-08 / .97): okuma ve FTP taraması doğrulandı (§3).
- [x] ~~22TB: program gönderme~~ — yapıldı (2026-10-30'da açıldı, sonrasında gerçek ilk yazma denemesi de tamamlandı).
      Silme (`deleteEnabled`) hâlâ ayrıca kapalı; sorun çıkarsa `config/drivers.json`'da `models[22TB].fileTransfer.sendEnabled`
      yeniden `false` yapılabilir. **Hâlâ denenmemiş:** ajanı saatlerce açık bırakıp takılma/oturum sızıntısı olmadığını
      doğrulamak (22B oturumu 5 TCP açıyor, oturum sınırı ölçülmedi).
- [ ] **Ajan 0.5.0 (torna başına süreç) gözlenecek** (bkz. §6 "Torna başına süreç"; 2026-10-15'te fabrika PC'sinde devreye alındı, 8/8 tornadan veri akıyor): uzun süreli kararlılık ve ilk gerçek takılma / elektrik kesintisi sonrası davranış. `ajan.bekci.log`'da `isciler:` satırlarına, `ILERLEME YOK` / `ISCI CIKTI` olaylarına ve
      iş parçacığı dökümlerine bak: 16:50 olayının kök nedeni (14 Ekim) ve 04:21 / 23:54 duraklamaları için ipucu. `PARK EDİLDİ` artık tek tornaya özel süreçte (bekçi `ILERLEME YOK` ile o süreci yeniden başlatır).
- [ ] **Kaynak klasörü (0.19.0) fabrika PC'sinde:** Mikro'nun Excel çıktısının yazıldığı yerel klasörü "Kaynak klasörü…" ile göster (ya da dosyayı `C:/CNC-Telemetri/data/kaynak`'a kopyala), ilk yenilemeyi bir iş emri/sipariş sorgusuyla karşılaştır; Mikro dosyayı yazarken yenileme (yarım dosya) ve elle düzenlenmiş kartlardaki "korunan" farklar sahada nasıl, bak.
- [ ] **Paketleme formu, teknik resim klasörü ve etiket klasörü (0.19.0) gerçek veriyle:** fabrikadaki gerçek teknik resim PDF'lerini ve etiket Word dosyalarını iki ayrı yerel klasöre koyup "Teknik resimleri eşle…" / "Etiketleri eşle…" ile dene (kaç ürün bağlandı, "eşleşmeyen dosyalar" listesi dosya adı kalıbı hakkında ne söylüyor); bir iş emri aç, resimlerin kendiliğinden geldiğini doğrula.
      Paketleme formunu bir vardiya boyunca ustalarla kullan (operatör hesabıyla): koli içi adet önerisi doğru mu, +10–15 fazla sıkıştırma ve yarım koli akışı kâğıt formla uyuşuyor mu, A4 yatay baskı kâğıt EYS.FR.007 ile yan yana nasıl duruyor. **Etiket:** ürüne bağlanıp indiriliyor; adet (QTY / koli içi adet) ve paketleme tarihini Word'de usta yazıyor — bunu sistemin otomatik doldurması artık GEREKSİZ görülüyor, ayrıca istenmedikçe yapılmayacak.
      Paketleme/Hammadde bölümleri Setup.exe'de varsayılan KAPALI (`-KapaliBolumler`); açmaya karar verilince yeni paket `build-installer.ps1 -KapaliBolumler @()`.
- [ ] **Setup.exe (0.18.0) fabrika PC'sinde ilk kurulum/güncelleme:** `C:/CNC-Telemetri/data` yedeği al; sessiz saatte kur; açılışta `[backend] KAPALI bölümler: hammadde` satırını (0.19.0 paketi: **Paketleme AÇIK, yalnız Hammadde kapalı**; `build-installer.ps1 -KapaliBolumler 'hammadde'`) ve `config/downtime-codes.json`'ın kurulduğunu doğrula (önceki Setup'lar bu dosyayı kurmuyordu);
      menüde Paketleme/Hammadde yok, kart basma/ölçü föyü/ret çalışıyor mu bak. Bölümleri açmaya hazır olunca yeni paket: `build-installer.ps1 -KapaliBolumler @()`.
- [ ] **İki ajanlı kurulum (agent\ + agent22\) yükseltilmiş oturumda denenmedi**: iki görev, SYSTEM hesabı, ikinci
      ajanın log/bellek davranışı. Yalnız paket duman testi (iki ajan da kendi DLL'ini yüklüyor) yapıldı.
- [ ] **Gerçek tezgahta ajanı çalıştır** — şimdiye kadar yalnızca sahte DLL ile
      uçtan uca test edildi; gerçek donanımda yalnızca probe çalıştı.
- [ ] **Boşta/alarm ham değerlerini gerçek tezgahtan yakala** — `/api/health`
      → `statusMapping` listesine bak, tanınmayan değer çıkıyor mu.
- [ ] 7 tezgaha statik IP + `Start server while boot` (tek ziyarette, bkz. §5).
- [ ] CNC-03…07 kimlik bilgileri (seri no, üretim yılı) — panel başında toplanacak.
- [x] ~~Kimlik doğrulama~~ — yapıldı (0.5.0): admin/viewer, bkz. §6. **Gerçek kurulumda henüz denenmedi** (Setup ile yükseltme, ilk
      hesap, alt PC'de oturum). Açık: uzaktan erişim için **Tailscale** kurulumu (alt PC + 2 dış kişi), HTTPS (`tailscale serve`),
      iki adımlı doğrulama, çok bilgisayarlı ajan için ajan anahtarı.
- [ ] **Program aktarımının ilk gerçek tornada denemesi** (§6 "doğrulanmayanlar"): önce
      "Tezgahtaki programları tara" (salt okunur), sonra yeni bir test adıyla tek program; `library.db`
      yedeği; Setup.exe ile kurulu PC'de FTP erişimi (güvenlik duvarı çıkış kuralı yeterli).
- [ ] Üzerine yazma (yeni sürümü aynı adla gönderme): `RNTO`/`DELE` ezme semantiği gerçek
      tornada ölçüldükten sonra, mevcut içeriği önce kütüphaneye yedekleyerek.
- [ ] **Yeni müşteri klasörü açma (`MKD`) — gerçek tornada (11TB ve 22TB) denenecek.** Kod ve arayüz hazır, sahte FTP'de sınandı
      (2026-10-08). Plan: `ZZTEST…` adlı boş klasör aç (ürünün kendi akışıyla) → LIST/CWD doğrula → panelde göründüğüne bak →
      `curl.exe -Q "RMD ZZTEST…"` ile sil (ürün klasör silmez). 22TB'de gönderme zaten açık (2026-10-30); klasör açma da aynı kapıdan geçiyor.
      Program/klasör silme üründe yok.
- [ ] **Toplu gönderme gerçek tornada denenecek:** (1) fabrika PC'sinde `tools/torna-test/ezme-testi.ps1` önce bir 11TB tornada, sonra 22TB tornada çalıştırılır (`-Klasor` var olan bir müşteri klasörü; çıktı/log gönderilir; 22TB'de gönderme kapısı zaten açık, 2026-10-30);
      (2) ilk gerçek toplu gönderim TEK müşteri klasörüyle (plan penceresinde klasör seç) küçük bir tornada denenir, ardından tüm klasörler; ezilen bir programın yedeğinin program sayfasında göründüğü ve "Yeni sürüm olarak al"ın çalıştığı doğrulanır; (3) süre ve üretime etkisi (ilerleme + tornanın FTP'si) izlenir; (4) kontrolcü belleğindeki program davranışı sorulur/denenir.
- [ ] **Tornadan silme (`DELE`) gerçek tornada İLK KEZ denenecek** (11TB'de kapı 2026-10-13'te AÇILDI, ama `DELE` hiç denenmedi; 22TB'de silme hâlâ kapalı, yazmadan ayrı bir karar). Plan: önce kendi gönderdiğimiz `ZZTEST…` adlı bir test dosyasını (`Program gönder`) UI'dan sil →
      tornada gerçekten kalktığını panelden ve tazeleme taramasıyla doğrula; gerçek bir müşteri programını bu doğrulamadan önce silme. Acil kapatma: `DELETE_DISABLED=1`.
- [ ] **Tornadaki dosyanın adını da değiştirme (`renameAcrossMachines`, 2026-10-30) gerçek tornada denenecek:** önce kendi gönderdiğimiz bir `ZZTEST…`
      dosyasını yeniden adlandır (RNFR/RNTO davranışı ve `transfers`/envanter kaydının doğruluğu), sonra gerçek bir programla; birden çok tezgahta aynı
      programı yeniden adlandırma (onay = sayı) henüz hiç gerçek tornada denenmedi.
      Denenecekler: DELE yanıt kodu (250?), çalışan/açık dosyada davranış, büyük/küçük harf.
- [ ] **Ajan: uzun backend kesintisi gerçek kurulumda denenmeli** (gece boyu kapalı bırak, geri aç): tampon (20.000 mesaj) geri gelince tek istekte gidiyor (backend artık kabul ediyor); ajan tarafında paketleri parçalamak (ör. 1.000'er mesaj) daha güvenli olurdu ama C# değişikliği ajanın yeniden derlenmesini gerektirir (yapılmadı). Kesinti sonrası geri yüklenen aralığın durum şeridinde `NO_DATA` kalması bilinen eksik (aşağıdaki `ts` maddesi).
- [ ] **Program geçişleri ve tarih aralığı gerçek tezgahta doğrulanacak:** bir vardiyada tezgahta program değiştirilince "Program geçişleri"nde saat ve adet panel/kâğıtla uyuşuyor mu; ana program adı geçişte kısa süre boş/başka dönüyor mu (parçalı aralık çıkıyor mu); 10 dk sessizlik eşiği uygun mu.
- [ ] **Kütüphane klasör görünümü gerçek veriyle:** gerçek bir toplu alımdan sonra programlar beklenen klasörlerde mi, kökte yalnız gerçek ortak programlar mı; eskiden yanlış klasöre/köke yüklenmiş programlar kütüphaneden silinip yeniden alınabilir (klasör taşıma özelliği YOK).
- [ ] **Toplu alım gerçek tornada denenecek** (yalnız okuma): büyük klasörde (200+ dosya) süre ve FTP'nin üretim sırasında davranışı; plan 15 dk / 100 MB sınırları yeterli mi.
- [ ] **Fabrika PC'sinde operatör ekranı (T) gerçek kullanımda:** "fabrika" operatör hesabını aç, aşağıdaki PC'de giriş yap (oturum sürekli açık kalmalı), bir iş emrini gerçek tezgahta başlat/bitir, gerçek bir duruşa neden bağla (ölçülen süre ile kâğıt karttaki saat uyuşuyor mu); 3 dk eşiği ve kod gruplandırması ustalara uygun mu.
- [ ] **Ölçü kontrolü ve tek adımlı kart gerçek kullanımda:** gerçek bir ürünün ölçü satırlarını tanımla (adı/nominal/sapma kâğıt formla uyuşuyor mu); bir vardiya boyunca saatlik ölçüm gir; kartın föyünü **A4 yatay** yazıcıdan bas ve kâğıt EYS.FR.005 ile yan yana koy (sütun genişliği, ▲/▼ okunabilirliği);
      tablette giriş rahatlığı (büyük giriş kutuları); kartı kasaya atma sırası (kart kasa dolunca basılıyor: ölçümler kasaya doğru karta düşüyor mu).
- [ ] **Verimlilik (E) gerçek vardiyalarla doğrulanacak:** bir haftanın Excel verimlilik sayfasını sistemle yan yana koy (aynı tezgah/ürün/vardiya): ayrılan süre (başlat/bitir saatleri vardiya ile uyuşuyor mu), adet, %; Excel'de %100 üstü çıkan ürünlerin sistemde ölçülen çevrimle uyumu; planlı duruşların (yemek molası) ayrılan süreden düşülmesi gerekiyor mu karar ver.
- [ ] **Hammadde ve sarfiyat (D) gerçek veriyle doğrulanacak:** bir ayın biten iş emirleri için sistemin kg'ını Mikro'daki gerçek sarfiyat fişleriyle karşılaştır (brüt gramaj ürün kartında doğru mu, çubuk uçları/fire farkı kaç %); ürün kartında brüt ağırlığı olmayanlar tamamlansın; Mikro'ya yazma API'si (bayi) doğrulanınca fiş otomatik gönderilecek (G).
- [ ] **Ürün tanıtım kartı (K) gerçek kullanımda:** kartı gerçek yazıcıda A5 bas, kâğıt kartla yan yana koy (alan sırası/boyutları); bir kasa aç/kapat, paketlemede kesin adedi gir, "sayılan" tahminin kesin adetten ne kadar saptığına bak; kasa açma/kapatmayı ustalar unutuyor mu (kasaya atanmayan adet).
- [ ] **GKK, ilk onay, teknik resim ve ölçü raporları (0.17.0) gerçek kullanımda:** (a) GKK ve ilk onay listesini **gerçek yazıcıdan** A4 dikey bas, kâğıt EYS.FR.011/EYS.FR.013 ile yan yana koy; (b) ölçü raporunu A4 yatay bas; (c) fabrikanın **gerçek teknik resim PDF'lerini** bir iş emrine yükle, iş emri penceresinde form + resimlerin doğru sırayla ve okunur göründüğünü, **"Yazdır" ile form ve resimlerin tek işte (çift taraflı) çıktığını** doğrula (fabrika PC'sinin tarayıcısında `iframe.contentWindow.print()` çalışmazsa PDF yeni sekmede açılır) (CAD çıktısı PDF'lerde birleştirici hata verirse dosyayı sakla);
      (d) GKK eşleme önerilerini gerçek iş emri hammaddeleriyle dene (hiç eşleşmeyen hammaddeler listelenip kural eklenebilir); (e) izleyici hesabını (Tailscale'li dış kişi) gerçek oturumla dene: müşteri adı iş emri ayrıntısında görünür, kabul edilebilir mi karar ver.
- [ ] **Üretim adedi gerçek tezgahlarda doğrulanacak:** bir vardiya sonunda raporun toplamı ile tezgahın `ToplamParca` farkını karşılaştır; çevrim süresinin parça başına
      gerçek süreyle uyumunu panelden kontrol et; sayaç elle sıfırlanınca / tezgah kapanıp açılınca davranış (`suspect`, `*` notu). Birden çok programı art arda çalıştıran tezgahta program atfı.
- [ ] Vardiya saatleri sabit (`shared/shifts.js`: 07–19 / 19–07); fabrika değiştirirse Ayarlar'dan düzenlenebilir hâle getirilebilir. Üç vardiya gerekirse yalnız liste uzar.
- [ ] Program adı ↔ müşteri ürün kodu eşlemesi (üretim raporunda "ürün" şimdilik program adı; ikinci ürün: Mikro / iş emri ile birlikte ele alınacak).
- [ ] **Planlama A aşaması gerçek kullanımda:** alt PC'de Excel'in kendi "CSV UTF-8" çıktısıyla iş emirleri listesi ve sipariş dosyası içeri alınacak (başlık/ondalık/tarih biçimleri, bilimsel gösterimli müşteri kodu uyarısı, dosya boyutu).
      Program eşlemesinde `O0179` / `SR001-018` gibi kurala uymayan adlar elle seçilecek. Aynı gün **B** (iş emri) de denenecek: numara tabanı Excel'deki son numarayla örtüşüyor mu, yazıcıdan çıkan form kâğıt formla yan yana nasıl duruyor; **C** için: bir iş emrini gerçek tezgahta başlat/bitir, sonucu tezgahın `ToplamParça` farkıyla karşılaştır, vardiya geçişinde (19:00) adet kırılımını kontrol et.
      Sonraki: **T** (fabrika PC'sinde operatör ekranı + duruş nedeni), **K** (ürün tanıtım kartı / kasa), **D** hammadde ve sarfiyat, **E** verimlilik ve duruş nedeni (kod listesi **Excel'deki** D1–D46, Z1–Z4), bkz. `PLANLAMA-TASARIM.md`.
- [ ] Program editörü gerçek kullanımda: yazılan programın tornada çalışıp çalışmadığı (söz dizimi) bizim kontrolümüzde değil.
- [ ] Backend, olay zamanını mesajın `ts`'inden değil geliş anından alır (`store.js ingest`):
      ajan tamponu geri yükleyince kesinti aralığı `NO_DATA` kalır.

---

## 11. Yanlış çıkmış varsayımlar — tekrarlanmasın

- "Portlar 5678/8080 RemoteAPI olabilir" → **yanlış.** Gerçek portlar
  5566/5568/5570/5572.
- "10.116.54S RemoteAPI için eski olabilir" → **yanlış.** Resmi sürüm tablosu
  10.116.54.x'i açıkça kapsıyor (1.1.0 ve 1.2.0).
- "Lisans/opsiyon gerekebilir" → **gerekmiyor.** Sorun yalnızca
  `Start server while boot` ayarıydı.
- "`Net Status: Code 1222` ağ sorunu" → **hayır**, SMB paylaşım bağlantısını
  gösteriyor, teşhisi saptırdı.
- "Parça sayacı için ARIX PLC adres haritası gerekli" → **gerekmedi**,
  `READ_part_count` doğrudan veriyor.
