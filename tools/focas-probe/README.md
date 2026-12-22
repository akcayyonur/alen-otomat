# FOCAS2 (FANUC) Yakalama Aracı

`syntec-probe`'un FOCAS karşılığı: kontrolcüye Ethernet üzerinden bağlanır,
`FocasReader.cs`'teki okuma fonksiyonlarını periyodik çağırır ve **hangilerinin
gerçekten çalıştığını** raporlar.

**Hedef makine: NIDEC TAKISAWA ST-366 (FANUC Oi-TF Plus, CNC-09).** Bu araç 2026-12-11'de,
makine henüz sahaya gelmeden yazıldı; **2026-12-22'de gerçek CNC-09 üzerinde ilk kez
çalıştırıldı ve doğrulandı** (bağlantı, kimlik, durum, program adı, parça sayacı
`Macro3901`, süre sayaçları). Salt okunurdur; yeni bir FANUC makinede ilk deneme için de
önce bu araç kullanılır. Bulgular: `CLAUDE.md` §3 "CNC-09 İLK GERÇEK FOCAS BAĞLANTISI".

## Ön koşullar

- Windows (`Fwlib32.dll`/`fwlibe1.dll` 32-bit yerel kod içeriyor, `/platform:x86`)
- .NET Framework 4.x — Windows'ta hazır gelir, kurulum gerekmez
- `tools/focas-agent/vendor/` klasöründe üç dosya: `Fwlib32.dll`, `fwlibe1.dll`,
  `fwlib.cs` — **resmi olmayan bir kaynaktan** (ladder99/fanuc-driver GitHub
  deposu, `fanuc/` klasörü) alınmış, **git'e GİRMEZ** (`.gitignore`), yalnız
  geliştirme/deneme için. Gerçek makine test edilip resmi bir SDK kopyası
  (TAKISAWA/FANUC bayisi) temin edilene kadar bu dosyalar **hiçbir Setup.exe'ye
  girmeyecek** (kullanıcı kararı, 2026-12-11).

## Derleme

```bat
build.bat
```

Parametre verilirse (`build.bat "C:\hedef\klasor"`) `focas-probe.exe` +
`Fwlib32.dll` + `fwlibe1.dll` o klasöre kopyalanır.

## Kullanım (henüz gerçek makineye karşı DENENMEDİ)

```bat
focas-probe.exe --host 192.168.1.60 --port 8193 --seconds 60
```

| Parametre | Varsayılan | Açıklama |
|---|---|---|
| `--host` | `127.0.0.1` | Kontrolcü IP |
| `--port` | `8193` | FOCAS2'nin resmi varsayılan portu (bazı kaynaklarda yapılandırılabilir deniyor) |
| `--timeout` | `5` | Bağlantı zaman aşımı (saniye) |
| `--seconds` | `60` | Yakalama süresi (`0` = süresiz, Edge Agent gibi) |
| `--interval` | `1000` | Örnekleme aralığı (ms) |
| `--out` | otomatik | JSONL dosya adı |
| `--ingest` | yok | Verilirse her örnek bu adrese POST edilir |
| `--machine-id` | `CNC-09` | `config/machines.json`'daki tezgah kimliği |

## Neden FocasReader.cs'i DOĞRUDAN kullanıyor (syntec-probe'tan farkı)

`syntec-probe\Program.cs` kendi `Cagir`/`DurumEsle` kopyasını taşır, çünkü
Syntec istemcisi çalışma anında `Assembly.LoadFrom` ile yüklenip **yansımayla**
çağrılıyor (11TB/22TB iki ayrı paket seçimi gerektiği için). FOCAS'ta böyle bir
seçim yok: `FocasReader.cs` zaten derleme anında tipli çağırıyor, bu yüzden bu
araç `FocasReader` sınıfını **doğrudan** kullanır — durum/alan eşlemesi tek
yerde durur, ajan ve probe ayrışamaz.

## Çıktı

Ekranda kontrolcü kimliği (`cnc_sysinfo`), sonra örnekleme, sonunda özet:

```
=== SONUC (60 ornek) ===
  cnc_sysinfo             CALISTI
  cnc_statinfo            CALISTI
  cnc_rdspeed             CALISTI
  cnc_rdprgnum            CALISTI
  cnc_exeprgname          CALISTI
  cnc_rdseqnum            CALISMADI  - rc=-17 (EW_PROTOCOL)
  cnc_rdmacro#3901        CALISMADI  - rc=6 (EW_NOOPT)
  cnc_rdmacro#3902        CALISMADI  - rc=6 (EW_NOOPT)
```

(Yukarıdaki örnek **hayalidir** — gerçek tezgahta ne döneceği bilinmiyor.)
`rc=6 (EW_NOOPT)` beklenen bir sonuçtur: makine parametresinde "Macro B"
seçeneği kapalıysa parça sayacı denemesi böyle başarısız olur; bu durumda
`pmc_rdpmcrng` (PMC veri penceresi) yolu denenmeli — henüz yazılmadı.

Her örnek **iki dosyaya** kaydedilir (`syntec-probe` ile aynı Türkçe Excel
biçimi: BOM + `sep=;`, ondalık virgül):

- `.jsonl` — ham veri
- `.csv` — Excel'de açmak için

## Durum eşlemesi — DOĞRULANMADI

`FocasReader.DurumEsle`'deki `run` kodları (`0/1/2`→IDLE, `3/4`→RUNNING) FOCAS'ın
**genel** dokümantasyonundan bilinen bir varsayım; `fwlib.cs` bu kodların anlamını
yazmıyor ve bu projede hiç test edilmedi. Tanınmayan bir `run` değeri sessizce
eşlenmez — özette "DIKKAT - taninmayan run kodu" diye listelenir, böylece gerçek
tezgahta eşleme buradan düzeltilebilir (Syntec'teki aynı ilke).

## Bağlantı kurulamazsa

1. Kontrolcüde FOCAS/Ethernet seçeneği açık mı (gömülü CD38A portu mu, isteğe
   bağlı CD38R kartı mı — ST-366'da hangisi olduğu henüz netleşmedi)
2. PC güvenlik duvarında TCP 8193 açık mı
3. IP ve port doğru mu
4. `Fwlib32.dll`/`fwlibe1.dll` bu klasörde mi (yüklenemezse farklı bir hata gelir)

## Notlar

`FocasReader.cs` (ve onun derleme bağımlılığı `vendor/fwlib.cs`) `tools/focas-agent/`
içinde durur, bu araç ona relatif yoldan (`build.bat`) başvurur. Ayrıntı ve
doğrulanmış/doğrulanmamış fonksiyon listesi: `CLAUDE.md` §3 "fwlib.cs incelendi"
ve "FocasReader.cs iskeleti yazıldı" bölümleri.
