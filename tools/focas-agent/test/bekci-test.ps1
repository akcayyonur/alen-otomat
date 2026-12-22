# FOCAS ajan bekcisi (--supervise) testi: gercek CNC GEREKMEZ (CNC-09 yerine kapali bir yerel porta baglanilir),
# ama GERCEK Fwlib32.dll/fwlibe1.dll ve gercek focas-agent.exe kullanilir. Gecici sahte "backend" (HttpListener)
# tezgah listesini (driver=focas) ve /api/ingest'i sunar, boylece gercek backend'e/veriye dokunulmaz.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\focas-agent\test\bekci-test.ps1
#
# On kosul: tools\focas-agent\vendor\ icinde Fwlib32.dll + fwlibe1.dll + fwlib.cs (resmi olmayan kaynak, git'e girmez).
#
# Senaryolar (her biri PASS/FAIL yazar, hata varsa cikis kodu 1):
#   A  backend YOKKEN bekci acilir ve BEKLER (kapanmaz): elektrik kesintisi sonrasi PC backend'den once kalkarsa
#   B  backend gelince tezgah listesi alinir, alt surec --host/--machine-id/--port ile acilir
#   C  alt surec disaridan OLDURULUR -> yeniden baslar (yeni pid)
#   D  alt surec DONAR (NtSuspendProcess: gunluk yazmaz) -> "ISCI DONMUS" + is parcacigi dokumu, YALNIZ o surec yeniden baslar
#   F  backend GIDER: calisan alt surec oldugu gibi surer (liste alinamaz uyarisi, surec ayni pid, bekci kapanmaz)
#   E  alt surec yasar ama tornadan okuyamaz (kapali port) -> "ILERLEME YOK" -> yeniden baslar
#   G  bekci oldurulur -> alt surec de olur (job nesnesi)
# (F, E'den ONCE: E'nin --idle-sec 30 esigi F'nin "ayni pid" kontrolunu bozardi.) Sure ~3 dk.
# DIKKAT: gercek CNC-09 ajanini/probe'unu ayni anda ACMA (FOCAS oturum siniri bilinmiyor).
#
# Yazim notlari (ilk surumde yaniltici FAIL uretmisti): PowerShell tek elemanli diziyi acar (Cocuklar'in sonucu
# HER cagri yerinde @() ile sarilir); oldurulmus ama tutacagi acik surec WMI listesinde kalabilir
# (donduruldugumuz surecin tutacagini hemen birakiriz, ayrica Get-Process ile HASEXITED denetlenir); "yeniden basladi"
# bekci gunlugundeki "surec baslatildi" sayisindan okunur, pid karsilastirmasindan degil (yarissiz).

$ErrorActionPreference = 'Stop'
$kok = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$kaynak = Join-Path $kok 'tools\focas-agent'
$vendor = Join-Path $kaynak 'vendor'
foreach ($f in 'fwlib.cs', 'Fwlib32.dll', 'fwlibe1.dll') {
    if (-not (Test-Path (Join-Path $vendor $f))) { throw "vendor\$f yok (bkz. build.bat)" }
}

$d = Join-Path $env:TEMP ('cnc-focas-bekci-test-' + (Get-Random -Maximum 99999))
$port = 39000 + (Get-Random -Maximum 900)
New-Item -ItemType Directory -Force $d | Out-Null

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
& $csc /nologo /target:exe /platform:x86 /optimize+ "/out:$d\focas-agent.exe" `
    (Join-Path $kaynak 'Agent.cs') (Join-Path $kaynak 'Bekci.cs') (Join-Path $kaynak 'FocasReader.cs') (Join-Path $vendor 'fwlib.cs') | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'focas-agent derlenemedi' }
Copy-Item (Join-Path $vendor 'Fwlib32.dll') $d
Copy-Item (Join-Path $vendor 'fwlibe1.dll') $d

$exe = Join-Path $d 'focas-agent.exe'
$log = Join-Path $d 'ajan-focas.log'
$bekciLog = Join-Path $d 'ajan-focas.bekci.log'
$ingest = "http://127.0.0.1:$port/api/ingest"

$sorun = 0
function Kontrol($ad, $kosul, $ek = '') {
    if ($kosul) { Write-Host "  PASS  $ad" -ForegroundColor Green }
    else { Write-Host "  FAIL  $ad  $ek" -ForegroundColor Red; $script:sorun++ }
}
function BekciMetni { if (Test-Path $bekciLog) { [string](Get-Content $bekciLog -Raw) } else { '' } }
function Say($desen) { ([regex]::Matches((BekciMetni), $desen)).Count }
function Bekle($kosulBlok, $sn) {
    $son = (Get-Date).AddSeconds($sn)
    while ((Get-Date) -lt $son) { if (& $kosulBlok) { return $true }; Start-Sleep -Milliseconds 500 }
    return $false
}
# Bu testin alt surecleri (bekci HARIC), gercekten YASAYANLAR. Daima dizi doner.
function Cocuklar {
    $liste = @(Get-CimInstance Win32_Process -Filter "Name='focas-agent.exe'" |
        Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($d, [StringComparison]::OrdinalIgnoreCase) -and $_.CommandLine -match '--machine-id' } |
        Where-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; $p -and -not $p.HasExited })
    return $liste   # 0/1/n eleman: cagri yerinde @(Cocuklar) ile SARILIR (', $liste' bos diziyi tek elemanli yapardi)
}
function BekciBaslat($stale, $idle) {
    Remove-Item $log, $bekciLog -ErrorAction SilentlyContinue
    return Start-Process $exe -ArgumentList @('--supervise', '--ingest', $ingest, '--log', "`"$log`"",
        '--stale-sec', "$stale", '--idle-sec', "$idle", '--list-sec', '3', '--summary-sec', '5') `
        -WorkingDirectory $d -PassThru -WindowStyle Hidden
}

Add-Type -Namespace Nt -Name Yardim -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("ntdll.dll")] public static extern int NtSuspendProcess(System.IntPtr h);
'@

# Sahte backend (ayri is): driver=focas listesi + /api/ingest. 127.0.0.1:8193 KAPALI -> okunan sabit 0 kalir.
$sahteBackend = {
    param($p)
    $l = New-Object System.Net.HttpListener
    $l.Prefixes.Add("http://127.0.0.1:$p/")
    $l.Start()
    while ($l.IsListening) {
        try {
            $c = $l.GetContext()
            if ($c.Request.Url.AbsolutePath -eq '/api/agent/machines') {
                $govde = '{"machines":[{"id":"CNC-09","ip":"127.0.0.1","port":8193,"driverId":"focas","controllerModel":null}]}'
            } else { $govde = '{"ok":true}' }
            $b = [Text.Encoding]::UTF8.GetBytes($govde)
            $c.Response.ContentType = 'application/json'
            $c.Response.OutputStream.Write($b, 0, $b.Length)
            $c.Response.Close()
        } catch { }
    }
}

$bekci = $null; $is = $null
try {
    Write-Host ''
    Write-Host "  FOCAS bekci testi  (gecici klasor: $d, sahte backend portu: $port)" -ForegroundColor Cyan

    # ---- A: backend YOK iken bekci acilir ve bekler
    $bekci = BekciBaslat 15 600
    $acildi = Bekle { (Say 'bekci basladi') -ge 1 } 15
    Kontrol 'A bekci backend YOKKEN acildi' $acildi
    $bekledi = Bekle { (Say 'backend henuz hazir degil') -ge 1 } 10
    Kontrol 'A bekci backend yokken KAPANMADI, "liste bekleniyor" yazdi' ($bekledi -and (-not $bekci.HasExited))
    Kontrol 'A backend yokken alt surec ACILMADI' (@(Cocuklar).Count -eq 0)

    # ---- B: backend gelince liste alinir, alt surec port dahil acilir
    $is = Start-Job -ScriptBlock $sahteBackend -ArgumentList $port
    $cocukGeldi = Bekle { @(Cocuklar).Count -ge 1 } 30
    Kontrol 'B backend gelince liste alindi' ((Say 'tezgah listesi alindi: 1') -ge 1)
    $kl = if ($cocukGeldi) { @(Cocuklar)[0].CommandLine } else { '(alt surec yok)' }
    Kontrol 'B alt surec acildi (--host 127.0.0.1 --machine-id CNC-09 --port 8193)' ($cocukGeldi -and ($kl -match '--host 127\.0\.0\.1 --machine-id "?CNC-09"? --port 8193')) $kl
    $ilk = @(Cocuklar)[0]
    $basla0 = Say 'surec baslatildi'

    # ---- C: disaridan oldurme -> bekci yeniden baslatir
    Stop-Process -Id $ilk.ProcessId -Force
    $yeniden = Bekle { ((Say 'surec baslatildi') -gt $basla0) -and (@(Cocuklar).Count -ge 1) } 30
    Kontrol 'C oldurulen alt surec yeniden baslatildi' $yeniden
    Kontrol 'C bekci "ISCI CIKTI" yazdi' ((Say 'ISCI CIKTI') -ge 1)
    Kontrol 'C yeni alt surec FARKLI pid' ($yeniden -and (@(Cocuklar)[0].ProcessId -ne $ilk.ProcessId))

    # ---- D: DONMA (surec yasiyor ama hic cikti yok) -> yalniz o surec yeniden baslar
    $donacak = @(Cocuklar)[0]
    $basla1 = Say 'surec baslatildi'
    $pr = Get-Process -Id $donacak.ProcessId
    [void][Nt.Yardim]::NtSuspendProcess($pr.Handle)
    $pr.Dispose()   # tutaci BIRAK: bekci oldurunce surec listeden gercekten dussun
    Write-Host "  .. alt surec (pid $($donacak.ProcessId)) DONDURULDU, 15 sn'lik esik bekleniyor" -ForegroundColor DarkGray
    $donmaYeniden = Bekle { ((Say 'surec baslatildi') -gt $basla1) -and (@(Cocuklar).Count -ge 1) } 60
    Kontrol 'D donan alt surec yeniden baslatildi' $donmaYeniden
    Kontrol 'D bekci "ISCI DONMUS" yazdi' ((Say 'ISCI DONMUS') -ge 1)
    Kontrol 'D oldurmeden once is parcacigi dokumu yazildi' ((Say 'is parcacigi \d+') -ge 1)
    Kontrol 'D yeni alt surec FARKLI pid ve donan surec artik YOK' ($donmaYeniden -and (@(Cocuklar)[0].ProcessId -ne $donacak.ProcessId) -and -not (Get-Process -Id $donacak.ProcessId -ErrorAction SilentlyContinue))

    # ---- F: backend GIDER -> calisan alt surec oldugu gibi surer (idle-sec 600: ilerleme yok tetiklenmez)
    $pidF = @(Cocuklar)[0].ProcessId
    Stop-Job $is; Remove-Job $is -Force; $is = $null
    $uyardi = Bekle { (Say "backend'e ulasilamiyor") -ge 1 } 15
    Start-Sleep 5
    Kontrol 'F bekci "backend ulasilamiyor, surecler oldugu gibi surer" yazdi' $uyardi
    Kontrol 'F backend gidince alt surec DOKUNULMADI (ayni pid, hala yasiyor)' ((@(Cocuklar).Count -eq 1) -and (@(Cocuklar)[0].ProcessId -eq $pidF))
    Kontrol 'F bekci kapanmadi' (-not $bekci.HasExited)

    # ---- E: ILERLEME YOK (surec saglikli, gunluk akiyor, ama okunan= artmiyor) - idle-sec 30
    $bekci.Kill(); Start-Sleep 2
    foreach ($c in @(Cocuklar)) { try { Stop-Process -Id $c.ProcessId -Force } catch { } }
    # YENI port: F'de durdurulan dinleyicinin portu hemen serbest kalmayabiliyor (ilk surumde E bu yuzden
    # sallanti yapti); bekci de yeni portun --ingest adresiyle baslatilir.
    $port2 = $port + 1
    $script:ingest = "http://127.0.0.1:$port2/api/ingest"
    $is = Start-Job -ScriptBlock $sahteBackend -ArgumentList $port2
    Start-Sleep 2
    $bekci = BekciBaslat 60 30
    # NOT: bekcinin ACILIS satiri da "...ILERLEME YOK sayilir..." metnini icerir; gercek tespit satiri "ILERLEME YOK: "
    # ile baslar (iki nokta ust uste ayirt eder; onsuz test sahte PASS verip erken ilerliyordu).
    $ilerlemesiz = Bekle { (Say 'ILERLEME YOK: ') -ge 1 } 70
    Kontrol 'E tornadan okuyamayan (kapali port) surec icin "ILERLEME YOK" tespit edildi' $ilerlemesiz
    $ipucu = Bekle { (Say 'KOPUK.*EW_SOCKET') -ge 1 } 10
    Kontrol 'E "ajanin son bildirdigi durum" ipucu yazildi (KOPUK ... EW_SOCKET)' $ipucu
    $basla2 = Say 'surec baslatildi'
    $yeniden = Bekle { ((Say 'surec baslatildi') -gt $basla2) -and (@(Cocuklar).Count -ge 1) } 20
    Kontrol 'E ilerlemesiz surec yeniden baslatildi' $yeniden

    # ---- G: bekci oldurulur -> alt surec de olur
    Kontrol 'G (on kosul) bekci oldurulmeden once alt surec yasiyor' (@(Cocuklar).Count -ge 1)
    $bekci.Kill()
    $temiz = Bekle { @(Cocuklar).Count -eq 0 } 10
    Kontrol 'G bekci oldurulunce alt surec de oldu (job nesnesi)' $temiz
}
finally {
    if ($is) { Stop-Job $is -ErrorAction SilentlyContinue; Remove-Job $is -Force -ErrorAction SilentlyContinue }
    if ($bekci -and -not $bekci.HasExited) { $bekci.Kill() }
    foreach ($c in @(Cocuklar)) { try { Stop-Process -Id $c.ProcessId -Force } catch { } }
    Start-Sleep 1
    Write-Host ''
    if ($sorun -eq 0) { Write-Host '  HEPSI GECTI' -ForegroundColor Green } else { Write-Host "  $sorun KONTROL BASARISIZ" -ForegroundColor Red }
    Write-Host "  bekci gunlugu: $bekciLog" -ForegroundColor DarkGray
}
if ($sorun -ne 0) { exit 1 }
