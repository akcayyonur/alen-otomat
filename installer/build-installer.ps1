<#
    CNC Telemetri - kurulum paketi (Setup.exe) uretir.

    Ne yapar:
      1. Yuklenecek her seyi installer\payload\ altinda toplar:
           proje kodu + gomulu Node + Python/OR-Tools + Tesseract OCR (tur+eng+osd)
           + Syntec Bin klasoru (DLL'ler) + x86 ajan + masaustu uygulamasi (CNC Telemetri.exe)
      2. Paketi duman testinden gecirir (backend, Python/OR-Tools, Tesseract ve ajan paketten acilir mi)
      3. Inno Setup ile tek bir Setup.exe derler  ->  installer\output\

    Syntec DLL'leri DEPOYA GIRMEZ: her derlemede dis bir klasorden (-SyntecBin)
    alinip payload'a konur. payload\ ve output\ .gitignore'da.

    Kullanim:
        .\build-installer.ps1 -SyntecBin   "C:\...\11BLathe_W32_10.116.56Q\DiskC\OpenCNC\Bin" `
                              -SyntecBin22 "C:\...\22BLathe_W32_10.118.88Z\DiskC\OpenCNC\Bin"

    -SyntecBin verilmezse CNC_SYNTEC_BIN ortam degiskenine, o da yoksa
    Indirilenler klasorune bakar.

    -SyntecBin22 (22TB kontrolcu ailesi, ikinci Syntec paketi): verilmezse
    CNC_SYNTEC_BIN22'ye, o da yoksa Indirilenler'deki 22BLathe* klasorune bakar;
    bulunamazsa paket 22TB DESTEGI OLMADAN uretilir (yalniz 11TB tezgahlar okunur).
    Iki paketin yerel DLL'leri ayni adi tasidigi icin ayni surecte yuklenemez: her
    model kurulumda kendi klasorunde (agent\ ve agent22\) ayri bir ajandir.

    -KapaliBolumler: bu kurulumda KAPALI Planlama bolumleri (varsayilan: HEPSI ACIK, @()).
    Kapali bolum hic kimseye (yonetici dahil) gorunmez ve sunucu ilgili uclari reddeder
    (config\features.json). KULLANICI KARARI (2026-11-02, tekrar tekrar belirtildi): yonetici
    icin Planlama'da HICBIR bolum kapali kurulmamali - varsayilani elle KAPATMAK gerekir, acik
    birakmak degil:
        .\build-installer.ps1                                        # varsayilan: hepsi acik
        .\build-installer.ps1 -KapaliBolumler 'hammadde'            # yalniz hammadde kapali (BILINCLI istisna)
    Depodaki config\features.json zaten her seyi ACIK birakir (gelistirme/demo); paketteki dosyayi bu parametre yazar.

    -MikroEnvFile: MikroAPI kimlik bilgilerini (host/port/firma kodu/kullanici/sifre/anahtar) ICEREN bir .env
    dosyasi (ornek: .claude\mikro.env formati) - verilirse paketlenir, ILK kurulumda data\mikro.env olarak
    kopyalanir (zaten varsa dokunulmaz - guncelleme mevcut yapilandirmayi EZMEZ). Verilmezse ".claude\mikro.env"
    otomatik aranir (depo kokunde, .gitignore'da - COMMIT EDILMEZ); o da yoksa HICBIR SEY gomulmez, kurulum.ps1
    bos bir dosya olusturur (MikroAPI "yapilandirilmadi" sayilir, sunucu yine acilir). Bu dosya SyntecBin gibi
    yalniz derleme ANINDA okunur, depoya YAZILMAZ; cikan Setup.exe GERCEK kimlik bilgilerini icerir - depoya
    koyma, herkese acik paylasma (SyntecBin DLL'leriyle ayni kural).
    -MikroWriteEnabled: verilirse embedded mikro.env'e MIKRO_WRITE_ENABLED=1 satiri eklenir - Depolar arasi
    sevkiyat / sarfiyat (virman) fisi GERCEKTEN Mikro'ya yazar (varsayilan KAPALI kalir, yalniz onizler).

    -ProductDepotEnabled: verilirse embedded mikro.env'e PRODUCT_DEPOT_ENABLED=1 satiri eklenir - "Bitmis urun
    depo akisi" (is emri bitince Gecici'de GIRIS, paketlenince Merkez'e TRANSFER, kalan farki ELLE temizleme)
    acilir. MIKRO_WRITE_ENABLED'DAN AYRI, DAHA DAR bir kapi: hammaddenin kendi Mikro akisini (Hammadde ekrani)
    ETKILEMEZ. Varsayilan KAPALI (2026-11-04, kullanici karari, v1.0.2): fabrika PC'si henuz uretim sahasina
    inmedi, paketleme orada kullanilmiyor - acik kalirsa is emirleri bitirildikce Gecici depoda paketlenmeyi hic
    bekleyen bir "hayalet stok" birikir. Panel/ekran GIZLENMEZ (kullanici karari: "kapali ekran olmasin") -
    yalniz butonlar devre disi, nedeni gorunur. Fabrika PC'si kurulup paketleme sahada basladiktan SONRA bir
    sonraki pakette acilacak.

    -TesseractDir: Tesseract OCR kurulum klasoru (taranmis siparis PDF'leri icin). Verilmezse
    CNC_TESSERACT_DIR ortam degiskenine, standart Windows kurulum yerlerine (Program Files\Tesseract-OCR),
    PATH'e ve installer\prereq\tesseract klasorune bakar. Pakete yalniz calisma zamaninin ihtiyaci
    olan tesseract.exe + bagimli DLL'ler + tur/eng/osd tessdata dosyalari girer (egitim araclari/doc haric).

    Gereken: Inno Setup 6 (winget install JRSoftware.InnoSetup), Node 22.5+ (x64),
             Tesseract OCR 5+ (tur+eng+osd, winget install tesseract-ocr.tesseract),
             .NET Framework 4.0 derleyicisi (Windows'ta hazir gelir).
#>

[CmdletBinding()]
param(
    [string]$SyntecBin = $env:CNC_SYNTEC_BIN,

    # 22TB ailesinin Syntec paketi (OpenCNC\Bin). Istege bagli.
    [string]$SyntecBin22 = $env:CNC_SYNTEC_BIN22,

    # Pakete gomulecek node.exe. Verilmezse PATH'teki Node kullanilir.
    [string]$NodeExe,

    # Bu kurulumda KAPALI Planlama bolumleri (shared/features.js: paketleme, hammadde). Bos liste = hepsi acik.
    # VARSAYILAN HEPSI ACIK (2026-11-02, kullanici karari): yonetici icin kapali bolum OLMAMALI.
    # Bir bolumu bilincli olarak kapatmak gerekiyorsa -KapaliBolumler ile ACIKCA verilir.
    [string[]]$KapaliBolumler = @(),

    # MikroAPI kimlik bilgileri (.env dosyasi) - verilirse ILK kurulumda data\mikro.env olarak gomulur.
    [string]$MikroEnvFile = $env:CNC_MIKRO_ENV,

    # Gomulu mikro.env'e MIKRO_WRITE_ENABLED=1 ekler (gercek Mikro yazmasi acik gelir). Varsayilan KAPALI.
    [switch]$MikroWriteEnabled,

    # Gomulu mikro.env'e PRODUCT_DEPOT_ENABLED=1 ekler ("Bitmis urun depo akisi" acilir). Varsayilan KAPALI
    # (2026-11-04, kullanici karari: fabrika PC'si henuz sahada degil, bkz. yukaridaki yardim metni).
    [switch]$ProductDepotEnabled,

    # Pakete gomulecek Tesseract OCR klasoru (tur+eng+osd). Verilmezse standart kurulum/PATH aranir.
    [string]$TesseractDir = $env:CNC_TESSERACT_DIR,

    # FANUC FOCAS ajanini (agent-focas\) pakete KATMA. Varsayilan: tools\focas-agent\vendor\ icinde
    # Fwlib32.dll + fwlibe1.dll + fwlib.cs varsa FOCAS ajani otomatik paketlenir (kullanici karari 2026-12-22:
    # makineyi aldigi yer acik kaynak projelerinin kullanilabilecegini soyledi; resmi SDK HALA yok - bkz. CLAUDE.md).
    [switch]$FocasHaric,

    # Duman testini atla (onerilmez).
    [switch]$TestAtla
)

$ErrorActionPreference = 'Stop'

$Kok      = Split-Path -Parent $PSScriptRoot
$Payload  = Join-Path $PSScriptRoot 'payload'
$CiktiDiz = Join-Path $PSScriptRoot 'output'

function Adim($m)  { Write-Host ''; Write-Host "  $m" -ForegroundColor Cyan }
function Tamam($m) { Write-Host "  [+] $m" -ForegroundColor Green }
function Bilgi($m) { Write-Host "  [ ] $m" -ForegroundColor Gray }
function Hata($m)  { Write-Host "  [X] $m" -ForegroundColor Red }

# Indirilen Syntec paketleri Windows tarafindan "internetten" isaretli gelir (Zone.Identifier).
# Copy-Item bu isareti de kopyalar ve .NET bloke DLL'leri yuklemeyi reddeder (0x80131515);
# duman testi paketten calistigi icin isaret kaldirilir. (Kurulu PC'de dosyalari Setup yeniden
# olusturur, isaret tasimaz; kurulum.ps1 ayrica Unblock-File yapar.) Kaldirilan dosya sayisini doner.
function BlokeKaldir($dizin) {
    $n = 0
    Get-ChildItem $dizin -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
        if (Get-Content -LiteralPath $_.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue) {
            $n++
            Unblock-File -LiteralPath $_.FullName
        }
    }
    return $n
}

function Vazgec($m) {
    Write-Host ''
    Hata $m
    Write-Host ''
    exit 1
}

# tesseract.exe'nin PE iceri-aktarma (import) tablosunu gecisli olarak yuruyup yalniz calisma zamaninin
# ihtiyac duydugu yerel DLL'leri toplar (~46 MB; egitim araclari, ICU 33 MB ve doc haric tutulur).
function TesseractBagimliDosyalar($dizin) {
    $goruldu = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $kuyruk  = [System.Collections.Generic.Queue[string]]::new()
    $kuyruk.Enqueue('tesseract.exe')
    while ($kuyruk.Count -gt 0) {
        $ad = $kuyruk.Dequeue()
        $tam = Join-Path $dizin $ad
        if (-not (Test-Path $tam -PathType Leaf)) { continue }
        if (-not $goruldu.Add((Get-Item $tam).Name)) { continue }
        $b = [IO.File]::ReadAllBytes($tam)
        $pe = [BitConverter]::ToInt32($b, 0x3C)
        if ($pe -le 0 -or $pe + 24 -ge $b.Length) { continue }
        if ([Text.Encoding]::ASCII.GetString($b, $pe, 4) -ne "PE`0`0") { continue }
        $magic   = [BitConverter]::ToUInt16($b, $pe + 24)
        $secSayi = [BitConverter]::ToUInt16($b, $pe + 6)
        $optBoy  = [BitConverter]::ToUInt16($b, $pe + 20)
        $secBas  = $pe + 24 + $optBoy
        $impRva  = [BitConverter]::ToUInt32($b, $pe + 24 + $(if ($magic -eq 0x20B) { 112 } else { 96 }) + 8)
        if ($impRva -eq 0) { continue }
        $secs = for ($i = 0; $i -lt $secSayi; $i++) {
            $o = $secBas + $i * 40
            [pscustomobject]@{
                Va = [BitConverter]::ToUInt32($b, $o + 12); Vs = [BitConverter]::ToUInt32($b, $o + 8)
                Raw = [BitConverter]::ToUInt32($b, $o + 20); Rs = [BitConverter]::ToUInt32($b, $o + 16)
            }
        }
        $rvaToOff = { param($rva)
            foreach ($s in $secs) {
                $boy = [Math]::Max($s.Vs, $s.Rs)
                if ($rva -ge $s.Va -and $rva -lt ($s.Va + $boy)) { return $s.Raw + ($rva - $s.Va) }
            }
            return -1
        }
        $off = & $rvaToOff $impRva
        if ($off -lt 0) { continue }
        while ($off + 20 -le $b.Length) {
            $adRva = [BitConverter]::ToUInt32($b, $off + 12)
            if ($adRva -eq 0) { break }
            $adOff = & $rvaToOff $adRva
            if ($adOff -ge 0) {
                $son = $adOff
                while ($son -lt $b.Length -and $b[$son] -ne 0) { $son++ }
                $kuyruk.Enqueue([Text.Encoding]::ASCII.GetString($b, $adOff, $son - $adOff))
            }
            $off += 20
        }
    }
    return @($goruldu | Sort-Object)
}

# ------------------------------------------------------------- on kosullar

Adim 'On kosullar'

# --- Syntec Bin ---
if (-not $SyntecBin) {
    Bilgi 'Syntec Bin verilmedi, Indirilenler araniyor...'
    $bulunan = Get-ChildItem (Join-Path $env:USERPROFILE 'Downloads') -Recurse `
        -Filter 'Syntec.RemoteCNC.Win32.dll' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($bulunan) { $SyntecBin = $bulunan.DirectoryName }
}
if (-not $SyntecBin) {
    Vazgec 'Syntec Bin klasoru bulunamadi. -SyntecBin "C:\...\DiskC\OpenCNC\Bin" ver.'
}
if (-not (Test-Path $SyntecBin)) { Vazgec "Syntec Bin klasoru yok: $SyntecBin" }

# Ajanin calismasi icin sart olan cekirdek DLL'ler. Eksikse paket calismaz.
foreach ($dll in 'Syntec.RemoteCNC.Win32.dll', 'OCApi.dll', 'OCUser.dll', 'MMICommon32.dll') {
    if (-not (Test-Path (Join-Path $SyntecBin $dll))) {
        Vazgec "Syntec Bin klasorunde $dll yok: $SyntecBin"
    }
}
Tamam "Syntec Bin (11TB): $SyntecBin"

# --- Syntec Bin, 22TB ailesi (istege bagli) ---
# 22B paketinde yonetilen istemci ayri bir DLL degil: SyntecRemoteCNC sinifi
# Syntec.OpenCNC.dll'in ICINDE. (11B paketinde de bir Syntec.OpenCNC.dll var ama sinifi
# icermez; bu yuzden dosyanin varligi yetmez, icinde sinif adi aranir.)
if (-not $SyntecBin22) {
    $ind = Join-Path $env:USERPROFILE 'Downloads'
    $aday = Get-ChildItem $ind -Directory -Filter '22BLathe*' -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'DiskC\OpenCNC\Bin' } |
        Where-Object { Test-Path (Join-Path $_ 'Syntec.OpenCNC.dll') } | Select-Object -First 1
    if ($aday) { $SyntecBin22 = $aday; Bilgi "22TB paketi Indirilenler'de bulundu" }
}
$bin22Var = $false
if ($SyntecBin22) {
    if (-not (Test-Path $SyntecBin22)) { Vazgec "Syntec Bin (22TB) klasoru yok: $SyntecBin22" }
    if ((Resolve-Path $SyntecBin22).Path -eq (Resolve-Path $SyntecBin).Path) {
        Vazgec '-SyntecBin22, 11TB paketiyle ayni klasor: iki farkli Syntec paketi gerekir.'
    }
    foreach ($dll in 'Syntec.OpenCNC.dll', 'OCApi.dll', 'OCUser.dll', 'MMICommon32.dll') {
        if (-not (Test-Path (Join-Path $SyntecBin22 $dll))) {
            Vazgec "Syntec Bin (22TB) klasorunde $dll yok: $SyntecBin22"
        }
    }
    $oc = [Text.Encoding]::GetEncoding(28591).GetString([IO.File]::ReadAllBytes((Join-Path $SyntecBin22 'Syntec.OpenCNC.dll')))
    if (-not $oc.Contains('SyntecRemoteCNC')) {
        Vazgec 'Syntec.OpenCNC.dll (22TB) SyntecRemoteCNC sinifini icermiyor: bu RemoteAPI icin dogru paket degil.'
    }
    $bin22Var = $true
    Tamam "Syntec Bin (22TB): $SyntecBin22"
} else {
    Bilgi '22TB paketi verilmedi/bulunamadi: kurulum 22TB destegi OLMADAN uretilecek (-SyntecBin22).'
}

# --- Node ---
if (-not $NodeExe) { $NodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source }
if (-not $NodeExe -or -not (Test-Path $NodeExe)) { Vazgec 'node.exe bulunamadi (-NodeExe ile ver).' }

$nodeSurum = (& $NodeExe -v).TrimStart('v')
$nodeMimari = (& $NodeExe -p 'process.arch').Trim()
$sp = $nodeSurum.Split('.')
if ([int]$sp[0] -lt 22 -or ([int]$sp[0] -eq 22 -and [int]$sp[1] -lt 5)) {
    Vazgec "Node v$nodeSurum yetersiz (backend node:sqlite icin 22.5+ ister)."
}
if ($nodeMimari -ne 'x64') { Vazgec "Node mimarisi $nodeMimari - paket x64 bekliyor." }
Tamam "Node v$nodeSurum ($nodeMimari): $NodeExe"

# --- Python + OR-Tools (cizelgeleme optimizasyonu) ---
# Node gibi PATH'ten DEGIL: tasinabilir (embeddable) Python indirilip icine `pip install ortools`
# yapilir, boylece hedef PC'de Python kurulu olmasi gerekmez (bkz. CLAUDE.md "Cizelgeleme").
# Ilk derlemede internet gerekir (indirme + pip); sonraki derlemeler installer\prereq\python-embed\
# onbellegini kullanir (ortools zaten kuruluysa yeniden indirilmez/kurulmaz). Bu klasor buyuk ve
# ikili oldugu icin depoya girmez (.gitignore).
$PythonSurum = '3.10.11'
$OrtoolsSurum = '9.15.6755'
$pythonOnbellek = Join-Path $PSScriptRoot 'prereq\python-embed'
$pythonExe = Join-Path $pythonOnbellek 'python.exe'
$ortoolsVar = $false
if (Test-Path $pythonExe) {
    & $pythonExe -c "import ortools; assert ortools.__version__ == '$OrtoolsSurum'" 2>$null
    $ortoolsVar = $LASTEXITCODE -eq 0
}
if (-not $ortoolsVar) {
    Adim "Python v$PythonSurum + OR-Tools v$OrtoolsSurum hazirlaniyor (ilk seferde internet gerekir)"
    if (Test-Path $pythonOnbellek) { Remove-Item $pythonOnbellek -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $pythonOnbellek | Out-Null

    $zipAdi = "python-$PythonSurum-embed-amd64.zip"
    $zipYol = Join-Path $PSScriptRoot "prereq\$zipAdi"
    if (-not (Test-Path $zipYol)) {
        Bilgi "indiriliyor: $zipAdi (python.org)"
        Invoke-WebRequest "https://www.python.org/ftp/python/$PythonSurum/$zipAdi" -OutFile $zipYol -UseBasicParsing
    } else {
        Bilgi "onbellekten: $zipAdi"
    }
    Expand-Archive $zipYol -DestinationPath $pythonOnbellek -Force

    # Embeddable dagitimda site-packages/pip KAPALI gelir (kucuk/sabit kalsin diye): ._pth dosyasinda
    # "import site" satiri yorumlu durur, acilir; site-packages dizini de eklenir.
    $pth = Get-ChildItem $pythonOnbellek -Filter '*._pth' | Select-Object -First 1
    if (-not $pth) { Vazgec 'python ._pth dosyasi bulunamadi (beklenmeyen embeddable paket yapisi).' }
    (Get-Content $pth.FullName) -replace '^#\s*import site', 'import site' | Set-Content $pth.FullName
    Add-Content $pth.FullName 'Lib\site-packages'

    Bilgi 'pip kuruluyor (bootstrap.pypa.io)'
    $getPip = Join-Path $pythonOnbellek 'get-pip.py'
    Invoke-WebRequest 'https://bootstrap.pypa.io/get-pip.py' -OutFile $getPip -UseBasicParsing
    & $pythonExe $getPip --no-warn-script-location 2>&1 | ForEach-Object { Bilgi $_ }
    if ($LASTEXITCODE -ne 0) { Vazgec 'pip kurulamadi' }
    Remove-Item $getPip -Force

    Bilgi "ortools==$OrtoolsSurum kuruluyor (PyPI)"
    & $pythonExe -m pip install --no-warn-script-location "ortools==$OrtoolsSurum" 2>&1 | ForEach-Object { Bilgi $_ }
    if ($LASTEXITCODE -ne 0) { Vazgec 'ortools kurulamadi' }

    & $pythonExe -c "from ortools.sat.python import cp_model; print(cp_model.CpModel)" 2>&1 | ForEach-Object { Bilgi $_ }
    if ($LASTEXITCODE -ne 0) { Vazgec 'ortools kuruldu ama CP-SAT ice aktarilamadi' }
}
Tamam "Python v$PythonSurum + OR-Tools v$OrtoolsSurum (onbellek: $pythonOnbellek)"

# --- Tesseract OCR (taranmis siparis PDF'leri: backend\planning\ocr.js) ---
if (-not $TesseractDir) {
    $pathTess = Get-Command tesseract -ErrorAction SilentlyContinue
    $adaylar = @(
        "$env:ProgramFiles\Tesseract-OCR",
        "${env:ProgramFiles(x86)}\Tesseract-OCR",
        $(if ($pathTess) { Split-Path -Parent $pathTess.Source }),
        (Join-Path $PSScriptRoot 'prereq\tesseract')
    ) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'tesseract.exe')) }
    $TesseractDir = $adaylar | Select-Object -First 1
}
if (-not $TesseractDir -or -not (Test-Path (Join-Path $TesseractDir 'tesseract.exe'))) {
    Vazgec "Tesseract OCR bulunamadi. Kurmak icin: winget install tesseract-ocr.tesseract (ya da -TesseractDir ver)."
}
foreach ($gerekli in 'tessdata\tur.traineddata', 'tessdata\eng.traineddata', 'tessdata\osd.traineddata', 'tessdata\configs\tsv') {
    if (-not (Test-Path (Join-Path $TesseractDir $gerekli))) {
        Vazgec "Tesseract klasorunde gerekli dosya yok ($gerekli): $TesseractDir (tur+eng+osd dil paketleri zorunlu)."
    }
}
$tessDosyalar = TesseractBagimliDosyalar $TesseractDir
if (-not ($tessDosyalar -contains 'tesseract.exe')) { Vazgec "Tesseract dosyalari cozulmedi: $TesseractDir" }
$tessSurum = ((& (Join-Path $TesseractDir 'tesseract.exe') --version 2>&1) | Select-Object -First 1).ToString().Trim()
Tamam "Tesseract OCR ($tessSurum, $($tessDosyalar.Count) dosya): $TesseractDir"

# --- derleyiciler ---
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { Vazgec '.NET Framework 4.0 derleyicisi (csc.exe) yok.' }

$iscc = @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { Vazgec 'Inno Setup 6 yok.  winget install JRSoftware.InnoSetup' }
Tamam "Inno Setup: $iscc"

$surum = (Get-Content (Join-Path $Kok 'package.json') -Raw | ConvertFrom-Json).version
Tamam "surum: $surum"

# --- Visual C++ 2005 SP1 (x86) calisma zamani ---
# Syntec'in native DLL'leri (OCApi.dll vb.) buna bagimli; yoksa DLL yuklenmez
# (0x800736B1) ve ajan tornaya baglanamaz. Setup eksikse sessizce kurar. Dosya
# depoda yok (*.exe ignore'da); bkz. installer\prereq\README.md.
$VcRedist = Join-Path $PSScriptRoot 'prereq\vcredist_x86.exe'
$VcRedistSha256 = '8648C5FC29C44B9112FE52F9A33F80E7FC42D10F3B5B42B2121542A13E44ADFD'
if (-not (Test-Path $VcRedist)) {
    Vazgec ("vcredist_x86.exe yok: $VcRedist`n" +
            "  Microsoft'tan indirin ve oraya koyun (adres ve dogrulama: installer\prereq\README.md):`n" +
            "  https://www.microsoft.com/en-us/download/details.aspx?id=26347")
}
$vcHash = (Get-FileHash $VcRedist -Algorithm SHA256).Hash
if ($vcHash -ne $VcRedistSha256) {
    Vazgec "vcredist_x86.exe beklenen dosya degil (SHA256 $vcHash). Imzasini dogrulayip prereq\README.md'deki degeri guncelleyin."
}
$vcImza = Get-AuthenticodeSignature $VcRedist
if ($vcImza.Status -ne 'Valid' -or $vcImza.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation') {
    Vazgec "vcredist_x86.exe Microsoft imzali degil (durum: $($vcImza.Status))."
}
Tamam 'Visual C++ 2005 SP1 (x86): SHA256 dogru, Microsoft imzasi gecerli'

# ------------------------------------------------------------ paketi topla

Adim 'Paket hazirlaniyor'

if (Test-Path $Payload) { Remove-Item $Payload -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Payload | Out-Null

# Proje kodu. Simulator, saha araclari ve belgeler uretimde gerekmez.
# optimizer\: cizelgeleme cozucusu (schedule.js bunu gomulu Python'la child_process ile cagirir).
foreach ($d in 'backend', 'shared', 'dashboard', 'config', 'optimizer') {
    Copy-Item (Join-Path $Kok $d) (Join-Path $Payload $d) -Recurse
}
# Tezgah listesinin paketteki kopyasi her guncellemede yazilir (machines.json kullanicinindir, ezilmez):
# kurulum.ps1 > backend\envanter-ekle.js sonradan gelen tezgahi (CNC-09) buradan ekler.
Copy-Item (Join-Path $Payload 'config\machines.json') (Join-Path $Payload 'config\machines.paket.json')
# Cozucunun elle calistirilan Python testi (test_schedule_solver.py) gelistirme icindir, pakete girmez.
Remove-Item (Join-Path $Payload 'optimizer\test_schedule_solver.py') -Force -ErrorAction SilentlyContinue
# Kurulumda kapali bolumler: depodaki config\features.json her seyi acik birakir; paketteki dosyayi bu derleme yazar.
$izinliBolumler = 'paketleme', 'hammadde'
foreach ($b in $KapaliBolumler) {
    if ($izinliBolumler -notcontains $b) { Vazgec "Bilinmeyen kapali bolum '$b' (gecerli: $($izinliBolumler -join ', '))" }
}
$kapaliListe = @($izinliBolumler | Where-Object { $KapaliBolumler -contains $_ })
$ozellikJson = '{"_aciklama": "Bu kurulumda KAPALI Planlama bolumleri. Yeniden acmak icin yeni kurulum paketi uretilir (build-installer.ps1 -KapaliBolumler). Degisiklikten sonra sunucu yeniden baslatilir.", "closedSections": [' +
    (($kapaliListe | ForEach-Object { '"' + $_ + '"' }) -join ', ') + ']}'
# BOM'suz UTF-8: JSON.parse BOM'lu dosyada hata verirdi.
[System.IO.File]::WriteAllText((Join-Path $Payload 'config\features.json'), $ozellikJson + "`n", (New-Object System.Text.UTF8Encoding($false)))
if ($kapaliListe.Count -gt 0) { Bilgi "KAPALI bolumler (kimse gormez): $($kapaliListe -join ', ')" } else { Bilgi 'kapali bolum yok (hepsi acik)' }

# data\ ve logs\ kurulumda olusur, kaynak agacindan GELMEMELI.
foreach ($sil in 'data', 'logs') {
    $y = Join-Path $Payload "backend\$sil"
    if (Test-Path $y) { Remove-Item $y -Recurse -Force }
}
# Testler gelistirme icindir (npm test); uretim paketine girmez.
Get-ChildItem (Join-Path $Payload 'backend') -Recurse -Filter '*.test.js' | Remove-Item -Force
# Test yardimcilari (sahte FTP sunucusu, test .xlsx yazicisi, kurulum) da gelistirme icindir.
foreach ($testYard in (Join-Path $Payload 'backend\programs\test'), (Join-Path $Payload 'backend\planning\test')) {
    if (Test-Path $testYard) { Remove-Item $testYard -Recurse -Force }
}
New-Item -ItemType Directory -Force -Path (Join-Path $Payload 'kurulum') | Out-Null
Copy-Item (Join-Path $Kok 'kurulum\kurulum.ps1') (Join-Path $Payload 'kurulum')
Copy-Item (Join-Path $Kok 'kurulum\KURULUM.md')   (Join-Path $Payload 'kurulum')
# package.json: "type": "module" - bu olmadan .js dosyalari ES modulu sayilmaz.
Copy-Item (Join-Path $Kok 'package.json') $Payload
Tamam 'proje kodu'

# MikroAPI kimlik bilgileri: verilmisse (ya da .claude\mikro.env depoda varsa) data\mikro.env olarak gomulur -
# kurulum.ps1 bunu ILK kurulumda kopyalar (guncellemede dokunmaz). Dosya COMMIT EDILMEZ, yalniz bu derlemenin
# ciktisi olan Setup.exe'ye girer - cikti da depoya girmez (.gitignore), ama Syntec DLL'leri gibi GERCEK sir
# tasir: dagitimina dikkat.
if (-not $MikroEnvFile) {
    $aday = Join-Path $Kok '.claude\mikro.env'
    if (Test-Path $aday) { $MikroEnvFile = $aday }
}
if ($MikroEnvFile) {
    if (-not (Test-Path $MikroEnvFile)) { Vazgec "MikroEnvFile yok: $MikroEnvFile" }
    $satirlar = [System.Collections.Generic.List[string]](Get-Content $MikroEnvFile | Where-Object { $_ -notmatch '^\s*(MIKRO_WRITE_ENABLED|PRODUCT_DEPOT_ENABLED)=' })
    if ($MikroWriteEnabled) { $satirlar.Add('MIKRO_WRITE_ENABLED=1') }
    if ($ProductDepotEnabled) { $satirlar.Add('PRODUCT_DEPOT_ENABLED=1') }
    # BOM'suz UTF-8 ZORUNLU: Set-Content -Encoding utf8 BOM ekler, Node --env-file dosyanin ILK satirini/anahtarini
    # okuyamaz hale gelir (2026-10-28'de fabrika PC'sinde ayni hatayla karsilasildi, bkz. CLAUDE.md "MikroAPI").
    [System.IO.File]::WriteAllText((Join-Path $Payload 'kurulum\mikro.env.govde'), (($satirlar -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    Tamam "MikroAPI kimlik bilgileri gomuldu ($MikroEnvFile) - yazma: $(if ($MikroWriteEnabled) { 'ACIK' } else { 'kapali (onizleme)' }) - bitmis urun depo akisi: $(if ($ProductDepotEnabled) { 'ACIK' } else { 'KAPALI (fabrika PC henuz sahada degil)' })"
} else {
    Bilgi 'MikroAPI kimlik bilgileri gomulmedi (-MikroEnvFile verilmedi, .claude\mikro.env de yok): kurulumda bos data\mikro.env olusur, elle doldurulmali'
}

# Visual C++ 2005 SP1 (x86): Setup eksikse kurar, sonra siler.
New-Item -ItemType Directory -Force -Path (Join-Path $Payload 'prereq') | Out-Null
Copy-Item $VcRedist (Join-Path $Payload 'prereq')
Tamam 'Visual C++ 2005 SP1 (x86) onkosulu'

# Gomulu Node.
$rt = Join-Path $Payload 'runtime'
New-Item -ItemType Directory -Force -Path $rt | Out-Null
Copy-Item $NodeExe (Join-Path $rt 'node.exe')
@"
Bu klasordeki node.exe, Node.js'tir (https://nodejs.org).
Surum: v$nodeSurum
Lisans: MIT - https://github.com/nodejs/node/blob/main/LICENSE
"@ | Set-Content (Join-Path $rt 'NODE-NOTICE.txt') -Encoding UTF8
Tamam "gomulu Node v$nodeSurum"

# Gomulu Python + OR-Tools (cizelgeleme optimizasyonu icin; backend/planning/schedule.js bunu
# ihtiyac olunca child_process ile cagirir, surekli calisan bir hizmet degildir).
$rtPy = Join-Path $rt 'python'
Copy-Item $pythonOnbellek $rtPy -Recurse
@"
Bu klasordeki python, Windows icin resmi "embeddable" Python dagitimidir (https://python.org).
Surum: v$PythonSurum
Lisans: PSF License - https://docs.python.org/3/license.html

Ice pip ile Google OR-Tools kuruludur (https://github.com/google/or-tools, surum $OrtoolsSurum,
Apache License 2.0). Yalniz Planlama > Cizelgeleme onerisi icin kullanilir
(optimizer\schedule_solver.py); sunucunun geri kalani Node'dur, bu Python surekli calismaz.
"@ | Set-Content (Join-Path $rtPy 'PYTHON-NOTICE.txt') -Encoding UTF8
Tamam "gomulu Python v$PythonSurum + OR-Tools v$OrtoolsSurum"

# Gomulu Tesseract OCR (taranmis siparis PDF'leri icin; backend\planning\ocr.js bunu ihtiyac olunca
# child_process ile cagirir, surekli calisan bir hizmet degildir). Yalniz calisma zamaninin kullandigi
# tesseract.exe + bagimli DLL'ler ve tur/eng/osd tessdata dosyalari alinir (egitim araclari/ICU/doc haric).
$rtTess = Join-Path $rt 'tesseract'
$rtTessData = Join-Path $rtTess 'tessdata'
New-Item -ItemType Directory -Force -Path $rtTessData | Out-Null
foreach ($f in $tessDosyalar) {
    Copy-Item (Join-Path $TesseractDir $f) (Join-Path $rtTess $f)
}
foreach ($l in 'eng.traineddata', 'tur.traineddata', 'osd.traineddata') {
    Copy-Item (Join-Path $TesseractDir "tessdata\$l") (Join-Path $rtTessData $l)
}
foreach ($alt in 'configs', 'tessconfigs') {
    $kay = Join-Path $TesseractDir "tessdata\$alt"
    if (Test-Path $kay) { Copy-Item $kay (Join-Path $rtTessData $alt) -Recurse }
}
$tessLisans = Join-Path $TesseractDir 'doc\LICENSE'
if (Test-Path $tessLisans) { Copy-Item $tessLisans (Join-Path $rtTess 'LICENSE') }
$blokeTess = BlokeKaldir $rtTess
if ($blokeTess -gt 0) { Bilgi "Tesseract paketinde $blokeTess dosyanin internet (bloke) isareti kaldirildi" }
@"
Bu klasordeki tesseract.exe ve tessdata dosyalari Tesseract OCR'dir (https://github.com/tesseract-ocr/tesseract).
Surum: $tessSurum
Lisans: Apache License 2.0 (yanindaki LICENSE dosyasina bakin; tessdata dosyalari Apache 2.0).
Yalniz Planlama > Yeni siparisler ekraninda taranmis PDF'leri okumak icin kullanilir (backend\planning\ocr.js).
"@ | Set-Content (Join-Path $rtTess 'TESSERACT-NOTICE.txt') -Encoding UTF8
Tamam "gomulu Tesseract OCR ($tessSurum, $($tessDosyalar.Count) dosya + tur/eng/osd)"

# Syntec Bin: alt klasorleriyle (Windows CE\ ...) birlikte, BUTUN paket - ajan
# yalnizca DLL'lerin yanindan calisir, secip tasimak ilk denemede calisip sonra
# bozulur (bkz. CLAUDE.md). Bizim urettigimiz yakalama dosyalari haric.
$ajanDizin = Join-Path $Payload 'agent'
New-Item -ItemType Directory -Force -Path $ajanDizin | Out-Null
# Bizim yakalama dosyalarimiz VE Syntec sunucusunun (OCAPIServer, PC simulatoru ile
# calistirilinca) Bin'e yazdigi calisma artiklari (DipoleSettings.xml, ServLOG*.txt):
# bunlar paketin parcasi degil, hedef PC'ye gitmemeli.
$haric = { param($f) $f.Name -like 'syntec-*.exe' -or $f.Extension -in '.jsonl', '.csv' -or $f.Name -eq 'machines.txt' -or $f.Name -eq 'DipoleSettings.xml' -or $f.Name -like 'ServLOG*.txt' }

Get-ChildItem $SyntecBin -File | Where-Object { -not (& $haric $_) } |
    Copy-Item -Destination $ajanDizin
foreach ($alt in Get-ChildItem $SyntecBin -Directory) {
    Copy-Item $alt.FullName (Join-Path $ajanDizin $alt.Name) -Recurse
}
$dllSayi = (Get-ChildItem $ajanDizin -Recurse -File).Count
Tamam "Syntec paketi: $dllSayi dosya"
$bloke = BlokeKaldir $ajanDizin
if ($bloke -gt 0) { Bilgi "11TB paketinde $bloke dosyanin internet (bloke) isareti kaldirildi" }

# Ajan: kaynaktan, x86 - paketteki exe her zaman depodaki kodla ayni olsun.
$ajanExe = Join-Path $ajanDizin 'syntec-agent.exe'
$kaynak  = Join-Path $Kok 'tools\syntec-agent'
$cikti = & $csc /nologo /target:exe /platform:x86 /optimize+ "/out:$ajanExe" `
    (Join-Path $kaynak 'Agent.cs') (Join-Path $kaynak 'Bekci.cs') (Join-Path $kaynak 'SyntecReader.cs') 2>&1
if ($LASTEXITCODE -ne 0) { $cikti | ForEach-Object { Bilgi $_ }; Vazgec 'ajan derlenemedi' }

# /platform:x86 sessizce atlanirsa calisma aninda BadImageFormatException gelir;
# derleme sonrasi PE basligindan dogrula.
$b = [IO.File]::ReadAllBytes($ajanExe)
$makine = [BitConverter]::ToUInt16($b, [BitConverter]::ToInt32($b, 0x3C) + 4)
if ($makine -ne 0x014C) { Vazgec ('ajan x86 degil (PE makine kodu 0x{0:X})' -f $makine) }
Tamam 'ajan derlendi (x86)'

# 22TB ailesi: kendi Syntec paketi + AYNI ajan exe'si ayri klasorde (agent22\). Iki paketin
# yerel DLL'leri ayni adi tasidigi icin tek surecte yuklenemez; ajan hangi modeli konustugunu
# (--model 22TB) ve hangi DLL'i yukleyecegini klasorden/bayraktan bilir.
$ajan22Dizin = Join-Path $Payload 'agent22'
$ajan22Exe = Join-Path $ajan22Dizin 'syntec-agent.exe'
if ($bin22Var) {
    New-Item -ItemType Directory -Force -Path $ajan22Dizin | Out-Null
    Get-ChildItem $SyntecBin22 -File | Where-Object { -not (& $haric $_) } |
        Copy-Item -Destination $ajan22Dizin
    foreach ($alt in Get-ChildItem $SyntecBin22 -Directory) {
        Copy-Item $alt.FullName (Join-Path $ajan22Dizin $alt.Name) -Recurse
    }
    Copy-Item $ajanExe $ajan22Exe
    $dll22Sayi = (Get-ChildItem $ajan22Dizin -Recurse -File).Count
    Tamam "Syntec paketi (22TB): $dll22Sayi dosya"
    $bloke22 = BlokeKaldir $ajan22Dizin
    if ($bloke22 -gt 0) { Bilgi "22TB paketinde $bloke22 dosyanin internet (bloke) isareti kaldirildi" }
}

# FANUC FOCAS ailesi (CNC-09, NIDEC TAKISAWA ST-366): AYRI ajan (focas-agent.exe) + kendi DLL'leri, agent-focas\.
# Syntec ajaniyla ayni exe DEGIL (farkli kontrolcu ailesi, farkli DLL'ler). DLL'ler/fwlib.cs resmi olmayan
# bir kaynaktan (ladder99/fanuc-driver) gelistirme icin alindi ve git'e girmez; bu bolum onlar tools\focas-agent\vendor\
# icinde YOKSA ya da -FocasHaric verilmisse FOCAS ajanini sessizce paketlemez (11TB/22TB kurulumu etkilenmez).
$focasKaynak = Join-Path $Kok 'tools\focas-agent'
$focasVendor = Join-Path $focasKaynak 'vendor'
$focasDizin  = Join-Path $Payload 'agent-focas'
$focasExe    = Join-Path $focasDizin 'focas-agent.exe'
$focasVar = (-not $FocasHaric) -and `
    (Test-Path (Join-Path $focasVendor 'fwlib.cs')) -and `
    (Test-Path (Join-Path $focasVendor 'Fwlib32.dll')) -and `
    (Test-Path (Join-Path $focasVendor 'fwlibe1.dll'))
if ($focasVar) {
    New-Item -ItemType Directory -Force -Path $focasDizin | Out-Null
    # /platform:x86 ZORUNLU: Fwlib32.dll native 32-bit (fwlibe1.dll de), derleme aninda statik baglaniyor.
    $cikti = & $csc /nologo /target:exe /platform:x86 /optimize+ "/out:$focasExe" `
        (Join-Path $focasKaynak 'Agent.cs') (Join-Path $focasKaynak 'Bekci.cs') `
        (Join-Path $focasKaynak 'FocasReader.cs') (Join-Path $focasVendor 'fwlib.cs') 2>&1
    if ($LASTEXITCODE -ne 0) { $cikti | ForEach-Object { Bilgi $_ }; Vazgec 'FOCAS ajani derlenemedi' }
    $b = [IO.File]::ReadAllBytes($focasExe)
    $makine = [BitConverter]::ToUInt16($b, [BitConverter]::ToInt32($b, 0x3C) + 4)
    if ($makine -ne 0x014C) { Vazgec ('FOCAS ajani x86 degil (PE makine kodu 0x{0:X})' -f $makine) }
    Copy-Item (Join-Path $focasVendor 'Fwlib32.dll') $focasDizin
    Copy-Item (Join-Path $focasVendor 'fwlibe1.dll') $focasDizin
    @"
Bu klasordeki Fwlib32.dll ve fwlibe1.dll FANUC'un FOCAS2 kutuphanesidir (telif: FANUC CORPORATION).
Resmi olmayan bir kaynaktan (ladder99/fanuc-driver deposu) alinmistir; yalnizca bu isletmenin kendi izleme PC'lerinde
kullanilir, DAGITILMAZ. Kullanici beyani (2026-12-23): Istanbul Makina ile gorusuldu, FANUC'tan izin alindi.
Depoya koyma, herkese acik paylasma. Bkz. CLAUDE.md (FANUC/FOCAS ailesi).
"@ | Set-Content (Join-Path $focasDizin 'FOCAS-NOTICE.txt') -Encoding UTF8
    Tamam "FOCAS ajani derlendi (x86) + Fwlib32.dll/fwlibe1.dll -> agent-focas\ (FANUC, CNC-09)"
} else {
    Bilgi "FOCAS ajani paketlenmedi ($(if ($FocasHaric) { '-FocasHaric' } else { 'tools\focas-agent\vendor\ icinde Fwlib32.dll/fwlibe1.dll/fwlib.cs yok' }))"
}

# Masaustu uygulamasi: acinca backend ve ajani ayaga kaldirir, dashboard'u acar.
# Simgesi de burada cizilir (launcher\make-icon.ps1) - dis resim dosyasi yok.
# Syntec DLL'i yuklemez, bu yuzden x86 olmasi gerekmez.
$ara = Join-Path $Payload '_ara'
New-Item -ItemType Directory -Force -Path $ara | Out-Null
$simge = Join-Path $ara 'uygulama.ico'
& (Join-Path $PSScriptRoot 'launcher\make-icon.ps1') -Out $simge
$baslatici = Join-Path $Payload 'CNC Telemetri.exe'
$cikti = & $csc /nologo /target:winexe /optimize+ "/win32icon:$simge" "/out:$baslatici" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll (Join-Path $PSScriptRoot 'launcher\Baslatici.cs') 2>&1
if ($LASTEXITCODE -ne 0) { $cikti | ForEach-Object { Bilgi $_ }; Vazgec 'masaustu uygulamasi derlenemedi' }
Remove-Item $ara -Recurse -Force
Tamam 'masaustu uygulamasi derlendi (CNC Telemetri.exe)'

# ------------------------------------------------------------- duman testi

if (-not $TestAtla) {
    Adim 'Duman testi'

    # Backend: paketteki node.exe ile, paketteki kodla. Ayri port ve gecici
    # veritabani - gercek kurulumun ya da gelistirme verisinin yerine gecmesin.
    $port = 39000 + (Get-Random -Maximum 900)
    $db = Join-Path $env:TEMP "cnc-duman-$port.db"
    $kutuphaneDb = Join-Path $env:TEMP "cnc-duman-$port-kutuphane.db"
    $authDb = Join-Path $env:TEMP "cnc-duman-$port-auth.db"
    $planlamaDb = Join-Path $env:TEMP "cnc-duman-$port-planlama.db"
    $env:PORT = "$port"; $env:HOST = '127.0.0.1'; $env:DB_FILE = $db; $env:LIBRARY_DB_FILE = $kutuphaneDb; $env:AUTH_DB_FILE = $authDb; $env:PLANNING_DB_FILE = $planlamaDb
    # Giris sistemi ACIK denenir (AUTH_DISABLED verilmez): paketin gercek davranisi bu.
    Remove-Item Env:AUTH_DISABLED -ErrorAction SilentlyContinue
    # Kapali bolumler ve Tesseract paketin KENDI icinden okunmali (build PC ortam degiskenleri sonucu bozmasin).
    Remove-Item Env:FEATURES_FILE, Env:TESSERACT_BIN, Env:TESSDATA_PREFIX -ErrorAction SilentlyContinue
    $sunucu = $null
    try {
        $sunucu = Start-Process (Join-Path $rt 'node.exe') -ArgumentList 'backend\server.js' `
            -WorkingDirectory $Payload -PassThru -WindowStyle Hidden
        $saglik = $null
        foreach ($i in 1..20) {
            Start-Sleep -Milliseconds 500
            try { $saglik = Invoke-RestMethod "http://127.0.0.1:$port/api/health" -TimeoutSec 2; break } catch { }
        }
        if (-not ($saglik -and $saglik.ok)) { Vazgec 'paketlenmis backend acilmadi' }
        Tamam 'backend paketten aciliyor (node:sqlite dahil)'

        # Gomulu Python + OR-Tools: backend'in child_process ile cagiracagi TAM OLARAK bu dosya
        # (runtime\python\python.exe), ayri bir Python kurulumu DEGIL.
        $pyDuman = & (Join-Path $rtPy 'python.exe') -c "from ortools.sat.python import cp_model; print('ortools-tamam')" 2>&1
        if ($LASTEXITCODE -ne 0 -or $pyDuman -notmatch 'ortools-tamam') { Vazgec "paketlenmis Python OR-Tools'u calistiramadi:`n$pyDuman" }
        Tamam 'paketlenmis Python + OR-Tools (CP-SAT) calisiyor'

        # Gomulu Tesseract OCR: hem ocr.js paketteki binary'yi secmeli (C:\Program Files'i degil) hem tur+eng+osd
        # ile gercek bir TIFF uzerinde --psm 1 tsv calistirip baslik cikti vermeli.
        $tessOut = & (Join-Path $rtTess 'tesseract.exe') --list-langs 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0 -or $tessOut -notmatch '(?m)^tur\r?$' -or $tessOut -notmatch '(?m)^eng\r?$' -or $tessOut -notmatch '(?m)^osd\r?$') {
            Vazgec "paketlenmis Tesseract dil paketleri (tur/eng/osd) eksik:`n$tessOut"
        }
        $ocrBetik = @'
import { tesseractBin, tesseractAvailable } from './backend/planning/ocr.js';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const bin = tesseractBin();
if (path.resolve(bin).toLowerCase() !== path.resolve(process.argv[1]).toLowerCase()) {
  console.error('yanlis tesseract yolu: ' + bin + ' (beklenen: ' + process.argv[1] + ')'); process.exit(2);
}
if (!tesseractAvailable()) { console.error('tesseractAvailable false'); process.exit(3); }
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'duman-ocr-'));
try {
  const w = 64, h = 64, dataOff = 8 + 2 + 9 * 12 + 4;
  const buf = Buffer.alloc(dataOff + w * h, 0xFF);
  buf.write('II', 0); buf.writeUInt16LE(42, 2); buf.writeUInt32LE(8, 4); buf.writeUInt16LE(9, 8);
  [[256,4,1,w],[257,4,1,h],[258,3,1,8],[259,3,1,1],[262,3,1,1],[273,4,1,dataOff],[277,3,1,1],[278,4,1,h],[279,4,1,w*h]]
    .forEach(([t,ty,c,v], i) => { const o = 10 + i * 12; buf.writeUInt16LE(t,o); buf.writeUInt16LE(ty,o+2); buf.writeUInt32LE(c,o+4); buf.writeUInt32LE(v,o+8); });
  buf.writeUInt32LE(0, 10 + 9 * 12);
  const tif = path.join(d, 't.tif'), out = path.join(d, 'o');
  fs.writeFileSync(tif, buf);
  const r = spawnSync(bin, [tif, out, '-l', 'tur+eng', '--psm', '1', 'tsv'], { encoding: 'utf8' });
  const tsv = fs.existsSync(out + '.tsv') ? fs.readFileSync(out + '.tsv', 'utf8') : '';
  if (r.status !== 0 || !tsv.startsWith('level\t')) { console.error('ocr fail:', r.status, r.stderr, tsv); process.exit(4); }
  console.log('tesseract-tamam');
} finally { fs.rmSync(d, { recursive: true, force: true }); }
'@
        Push-Location $Payload
        try {
            $ocrDuman = & (Join-Path $rt 'node.exe') --input-type=module -e $ocrBetik (Join-Path $rtTess 'tesseract.exe') 2>&1 | Out-String
        } finally {
            Pop-Location
        }
        if ($LASTEXITCODE -ne 0 -or $ocrDuman -notmatch 'tesseract-tamam') {
            Vazgec "paketlenmis Tesseract OCR calismadi:`n$ocrDuman"
        }
        Tamam 'paketlenmis Tesseract OCR (tur+eng+osd, tsv) calisiyor'

        $sayfa = Invoke-WebRequest "http://127.0.0.1:$port/" -UseBasicParsing -TimeoutSec 5
        if ($sayfa.StatusCode -ne 200) { Vazgec 'dashboard sayfasi servis edilmedi' }
        Tamam 'dashboard sayfasi servis ediliyor'

        $liste = Invoke-RestMethod "http://127.0.0.1:$port/api/agent/machines" -TimeoutSec 5
        Tamam "ajan listesi uc noktasi cevap veriyor ($(@($liste.machines).Count) tezgah)"

        # Program kutuphanesi: modul paketten yukleniyor mu, ayri veritabani acildi mi.
        # Giris sistemi: hesap yok -> ilk kurulum bekliyor; veri uclari giris olmadan KAPALI (401); ajan ucu (yerel) acik.
        $oturum = Invoke-RestMethod "http://127.0.0.1:$port/api/session" -TimeoutSec 5
        if ($oturum.authenticated -ne $false -or $oturum.setupRequired -ne $true -or $oturum.setupAllowed -ne $true) { Vazgec 'giris sistemi beklenmedik durumda (ilk kurulum bekliyor olmaliydi)' }
        foreach ($yol in '/api/machines', '/api/library/config', '/api/config', '/api/planning/products') {
            $kod = 0
            try { Invoke-WebRequest "http://127.0.0.1:$port$yol" -UseBasicParsing -TimeoutSec 5 | Out-Null; $kod = 200 } catch { $kod = [int]$_.Exception.Response.StatusCode }
            if ($kod -ne 401) { Vazgec "$yol giris olmadan acik (HTTP $kod, 401 beklenirdi)" }
        }
        Tamam 'giris sistemi: veri uclari giris olmadan 401, ilk kurulum bekliyor (program kutuphanesi ve planlama modulleri de yuklu)'

        # Kapali bolumler paketlenmis sunucuda GERCEKTEN kapali mi: gecici veritabaninda tek kullanimlik yonetici hesabi acilir (rastgele sifre, sunucu
        # kapaninca silinir), oturum bolum listesini vermeli ve kapali bolumun uclari yonetici icin bile 403 olmali.
        $denemeSifre = 'Duman-' + [guid]::NewGuid().ToString('N')
        $kurBody = @{ username = 'duman'; password = $denemeSifre } | ConvertTo-Json
        Invoke-RestMethod "http://127.0.0.1:$port/api/auth/setup" -Method Post -ContentType 'application/json' -Body $kurBody -SessionVariable oturumCerezi -TimeoutSec 10 | Out-Null
        $girisli = Invoke-RestMethod "http://127.0.0.1:$port/api/session" -WebSession $oturumCerezi -TimeoutSec 5
        $beklenen = ($kapaliListe -join ',')
        if ((@($girisli.closedSections) -join ',') -ne $beklenen) { Vazgec "kapali bolumler oturumda beklenenden farkli: '$(@($girisli.closedSections) -join ',')' (beklenen '$beklenen')" }
        $bolumUclari = @{ paketleme = @('POST', '/api/planning/crates/1/pack'); hammadde = @('GET', '/api/planning/material/need') }
        foreach ($b in $izinliBolumler) {
            $yontem = $bolumUclari[$b][0]; $yol = $bolumUclari[$b][1]
            $kod = 0
            # Windows PowerShell 5.1 GET isteginde govde (-Body) gondermeyi reddeder (HTTP 0 gibi gorunur): yalniz POST'ta govde var.
            $istekArg = @{ Uri = "http://127.0.0.1:$port$yol"; Method = $yontem; WebSession = $oturumCerezi; UseBasicParsing = $true; TimeoutSec = 5 }
            if ($yontem -eq 'POST') { $istekArg.ContentType = 'application/json'; $istekArg.Body = '{}' }
            try {
                Invoke-WebRequest @istekArg | Out-Null; $kod = 200
            } catch { $kod = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { -1 } }
            if ($kapaliListe -contains $b) { if ($kod -ne 403) { Vazgec "$b kapali olmaliydi ama $yol HTTP $kod verdi (403 beklenirdi)" } }
            elseif ($kod -eq 403) { Vazgec "$b acik olmaliydi ama $yol 403 verdi" }
        }
        Tamam "kapali bolumler paketlenmis sunucuda dogru: $(if ($kapaliListe.Count -gt 0) { $kapaliListe -join ', ' } else { 'yok (hepsi acik)' })"
        $kutJs = Invoke-WebRequest "http://127.0.0.1:$port/library-view.js" -UseBasicParsing -TimeoutSec 5
        if ($kutJs.StatusCode -ne 200) { Vazgec 'kutuphane arayuz dosyasi servis edilmedi' }

        # Masaustu uygulamasi: --denetle yalniz bakar, hicbir gorev baslatmaz.
        $u = Start-Process $baslatici -ArgumentList '--denetle', '--port', "$port" -Wait -PassThru -WindowStyle Hidden
        if ($u.ExitCode -ne 0) { Vazgec 'masaustu uygulamasi calisan backend''i goremedi' }
        Tamam 'masaustu uygulamasi acik backend''i taniyor'
    } finally {
        if ($sunucu -and -not $sunucu.HasExited) { Stop-Process -Id $sunucu.Id -Force }
        Remove-Item "$db*", "$kutuphaneDb*", "$authDb*", "$planlamaDb*" -Force -ErrorAction SilentlyContinue
        Remove-Item Env:PORT, Env:HOST, Env:DB_FILE, Env:LIBRARY_DB_FILE, Env:AUTH_DB_FILE, Env:PLANNING_DB_FILE -ErrorAction SilentlyContinue
    }

    # Backend kapandi: ayni denetim simdi "yok" demeli.
    $u = Start-Process $baslatici -ArgumentList '--denetle', '--port', "$port" -Wait -PassThru -WindowStyle Hidden
    if ($u.ExitCode -ne 1) { Vazgec 'masaustu uygulamasi kapali backend''i fark etmedi' }
    Tamam 'masaustu uygulamasi kapali backend''i de dogru ayirt ediyor'

    # Ajan: DLL'leri yanindaki klasorden gercekten yukleyebiliyor mu. Ulasilamaz bir adrese
    # (kapali yerel port) baglanmaya calistirip gunluge bakiyoruz. OLUMLU kanit bekleriz: ajan,
    # istemci DLL'i yuklenip nesne olusturulunca "Syntec istemcisi yuklendi" yazar; yukleme hatasi
    # (BadImageFormat, eksik native DLL, bloke dosya) yazarsa hemen basarisiz. Sabit sure bekleyip
    # "hata yok" demek yaniltirdi: yavas baslangicta (taze paket, antivirus taramasi) hata satiri
    # henuz yazilmamis olabilir ve test bos yere gecerdi.
    # Ciktiyi --log ile alip kontrol ediyoruz: gorevlerin kullanacagi yol bu
    # (kabuk yonlendirmesi yok), yani gunluk ozelligi de ayni anda sinanir.
    function AjanDumanTesti($exe, $dizin, $id, $model, $dllAdi) {
        $log = Join-Path $env:TEMP "cnc-duman-$id.txt"
        Remove-Item "$log*" -Force -ErrorAction SilentlyContinue
        $argumanlar = @('--host', '127.0.0.1', '--machine-id', $id, '--model', $model, '--log', "`"$log`"")
        $p = Start-Process $exe -ArgumentList $argumanlar -WorkingDirectory $dizin -PassThru -WindowStyle Hidden
        $metin = ''
        $son = (Get-Date).AddSeconds(40)
        while ((Get-Date) -lt $son) {
            Start-Sleep -Milliseconds 500
            $metin = if (Test-Path $log) { Get-Content $log -Raw -ErrorAction SilentlyContinue } else { '' }
            if ($metin -match 'istemcisi yuklendi|DLL yuklenemedi|nesne olusturulamadi|tipi bulunamadi|BadImageFormat|KRITIK HATA') { break }
            if ($p.HasExited) { break }
        }
        if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
        Remove-Item "$log*" -Force -ErrorAction SilentlyContinue
        if (-not $metin) { Vazgec "ajan ($model) --log ile gunluk dosyasi yazmadi" }
        if ($metin -match 'DLL yuklenemedi|nesne olusturulamadi|tipi bulunamadi|BadImageFormat|KRITIK HATA') {
            Hata "Syntec DLL yuklenemedi ($model):"
            Write-Host $metin
            exit 1
        }
        if ($metin -notmatch 'Syntec Edge Agent') { Vazgec "ajan ($model) beklenen ciktiyi vermedi:`n$metin" }
        if ($metin -notmatch "model\s*:\s*$model") { Vazgec "ajan ($model) modelini bildirmedi:`n$metin" }
        if ($metin -notmatch ('istemcisi yuklendi: ' + [regex]::Escape($dllAdi))) {
            Vazgec "ajan ($model) $dllAdi yuklediginin kanitini yazmadi (40 sn):`n$metin"
        }
    }

    AjanDumanTesti $ajanExe $ajanDizin 'DUMAN' '11TB' 'Syntec.RemoteCNC.Win32.dll'
    Tamam 'ajan Syntec.RemoteCNC.Win32.dll yukleyebiliyor (x86, 11TB)'

    # 22TB: ayni sinav, kendi paketinden: SyntecRemoteCNC, Syntec.OpenCNC.dll icinden yuklenebiliyor mu.
    if ($bin22Var) {
        AjanDumanTesti $ajan22Exe $ajan22Dizin 'DUMAN22' '22TB' 'Syntec.OpenCNC.dll'
        Tamam 'ajan Syntec.OpenCNC.dll yukleyebiliyor (x86, 22TB)'
    }

    # FOCAS: ayni sinav. Kapali bir yerel porta (127.0.0.1:8193) baglanmaya calistirip gunluge bakiyoruz.
    # OLUMLU kanit: "cnc_allclibhndl3 basarisiz: rc=-16 (EW_SOCKET)" = Fwlib32.dll/fwlibe1.dll GERCEKTEN
    # yuklendi ve native cagri yapildi; DLL eksik/bozuksa "cagrilamadi"/BadImageFormat yazar (bkz. FocasReader.Baglan).
    # Ardindan bekci kipi (--supervise): backend yokken bile acilip beklemeli (elektrik kesintisi senaryosu).
    if ($focasVar) {
        $fLog = Join-Path $env:TEMP 'cnc-duman-focas.txt'
        Remove-Item "$fLog*" -Force -ErrorAction SilentlyContinue
        $fp = Start-Process $focasExe -ArgumentList @('--host', '127.0.0.1', '--machine-id', 'DUMAN-FOCAS', '--port', '8193',
            '--connect-timeout', '3', '--log', "`"$fLog`"") -WorkingDirectory $focasDizin -PassThru -WindowStyle Hidden
        $fMetin = ''
        $fSon = (Get-Date).AddSeconds(40)
        while ((Get-Date) -lt $fSon) {
            Start-Sleep -Milliseconds 500
            $fMetin = if (Test-Path $fLog) { Get-Content $fLog -Raw -ErrorAction SilentlyContinue } else { '' }
            if ($fMetin -match 'cnc_allclibhndl3 basarisiz: rc=|cagrilamadi|BadImageFormat|KRITIK HATA|yuklenemedi') { break }
            if ($fp.HasExited) { break }
        }
        if (-not $fp.HasExited) { Stop-Process -Id $fp.Id -Force }
        Remove-Item "$fLog*" -Force -ErrorAction SilentlyContinue
        if (-not $fMetin) { Vazgec 'FOCAS ajani --log ile gunluk dosyasi yazmadi' }
        if ($fMetin -match 'cagrilamadi|BadImageFormat|KRITIK HATA|yuklenemedi') {
            Hata 'FOCAS DLL yuklenemedi:'
            Write-Host $fMetin
            exit 1
        }
        if ($fMetin -notmatch 'FOCAS Edge Agent') { Vazgec "FOCAS ajani beklenen ciktiyi vermedi:`n$fMetin" }
        if ($fMetin -notmatch 'cnc_allclibhndl3 basarisiz: rc=-?\d+') {
            Vazgec "FOCAS ajani Fwlib32.dll'i cagirdigina dair kanit yazmadi (40 sn):`n$fMetin"
        }
        Tamam 'FOCAS ajani Fwlib32.dll + fwlibe1.dll yukleyebiliyor ve native cagri yapabiliyor (x86)'

        $bLog = Join-Path $env:TEMP 'cnc-duman-focas-bekci.txt'
        Remove-Item "$env:TEMP\cnc-duman-focas-bekci*" -Force -ErrorAction SilentlyContinue
        # Backend KAPALI (yukarida durduruldu): bekci "liste bekleniyor" der, cikmaz.
        $bp = Start-Process $focasExe -ArgumentList @('--supervise', '--log', "`"$bLog`"") `
            -WorkingDirectory $focasDizin -PassThru -WindowStyle Hidden
        $bMetin = ''
        $bSon = (Get-Date).AddSeconds(20)
        while ((Get-Date) -lt $bSon) {
            Start-Sleep -Milliseconds 500
            $bMetin = if (Test-Path "$env:TEMP\cnc-duman-focas-bekci.bekci.log") { Get-Content "$env:TEMP\cnc-duman-focas-bekci.bekci.log" -Raw -ErrorAction SilentlyContinue } else { '' }
            if ($bMetin -match 'backend henuz hazir degil|tezgah listesi alindi') { break }
            if ($bp.HasExited) { break }
        }
        $bCikti = $bp.HasExited
        if (-not $bp.HasExited) { Stop-Process -Id $bp.Id -Force }
        Remove-Item "$env:TEMP\cnc-duman-focas-bekci*" -Force -ErrorAction SilentlyContinue
        if ($bCikti) { Vazgec "FOCAS bekcisi backend yokken kapandi (beklemeliydi):`n$bMetin" }
        if ($bMetin -notmatch 'bekci basladi') { Vazgec "FOCAS bekcisi acilmadi (--supervise):`n$bMetin" }
        Tamam 'FOCAS bekcisi (--supervise) paketten aciliyor, backend yokken bekliyor'
    }
}

# ----------------------------------------------------------------- derleme

Adim 'Setup.exe derleniyor'

New-Item -ItemType Directory -Force -Path $CiktiDiz | Out-Null
Get-ChildItem $CiktiDiz -Filter 'CNC-Telemetri-Kurulum-*.exe' -ErrorAction SilentlyContinue | Remove-Item -Force

Push-Location $PSScriptRoot
try {
    & $iscc /Qp "/DSurum=$surum" 'cnc-telemetri.iss'
    if ($LASTEXITCODE -ne 0) { Vazgec 'Inno Setup derlemesi basarisiz' }
} finally {
    Pop-Location
}

$setup = Get-ChildItem $CiktiDiz -Filter 'CNC-Telemetri-Kurulum-*.exe' | Select-Object -First 1
if (-not $setup) { Vazgec 'Setup.exe uretilemedi' }
$hash = (Get-FileHash $setup.FullName -Algorithm SHA256).Hash

Write-Host ''
Write-Host '  HAZIR' -ForegroundColor Green
Write-Host ''
Write-Host "    $($setup.FullName)" -ForegroundColor White
Write-Host ('    {0:N1} MB   SHA256 {1}' -f ($setup.Length / 1MB), $hash.Substring(0, 16)) -ForegroundColor Gray
Write-Host ('    Kontrolcu aileleri: 11TB' + $(if ($bin22Var) { ' + 22TB (agent22\)' } else { ' (22TB paketlenmedi)' }) + $(if ($focasVar) { ' + FANUC FOCAS (agent-focas\)' } else { ' (FOCAS paketlenmedi)' })) -ForegroundColor Gray
Write-Host ''
Write-Host '  NOT: bu dosya Syntec DLL''lerini icerir. Depoya koyma, herkese acik paylasma.' -ForegroundColor Yellow
Write-Host ''
