# CevrimSayaci testi (FocasReader.cs): parca sayaci artislarindan "o anki cevrimde gecen calisma suresi".
# Tezgah/DLL gerektirmez; yalniz vendor\fwlib.cs (derleme icin) gerekir. Kullanim: .\cevrim-test.ps1
$ErrorActionPreference = 'Stop'
$kaynak = Split-Path $PSScriptRoot -Parent
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$dll = Join-Path $env:TEMP ("cevrim-test-{0}.dll" -f [Guid]::NewGuid().ToString('N'))

& $csc /nologo /target:library "/out:$dll" (Join-Path $kaynak 'FocasReader.cs') (Join-Path $kaynak 'vendor\fwlib.cs') | Where-Object { $_ -notmatch 'CS1692' }
if ($LASTEXITCODE -ne 0) { Write-Host 'DERLEME BASARISIZ'; exit 1 }
# Bayt olarak yukle: dosya kilitlenmesin, hemen silinebilsin.
[void][System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes($dll))
Remove-Item $dll -ErrorAction SilentlyContinue

$script:hata = 0
function Kontrol($ad, $beklenen, $gercek) {
    $ayni = if ($null -eq $beklenen) { $null -eq $gercek } else { $null -ne $gercek -and [Math]::Abs($beklenen - $gercek) -lt 0.01 }
    if ($ayni) { Write-Host "  GECTI  $ad" }
    else { Write-Host "  KALDI  $ad (beklenen: $beklenen, gelen: $gercek)"; $script:hata++ }
}
function New-Sayac { New-Object FocasAgent.Telemetri.CevrimSayaci }

# 1) Ilk parca artisina kadar cevrimin baslangici bilinmez
$s = New-Sayac
Kontrol 'ilk ornek bilinmiyor' $null $s.Isle(0, $true, 100)
Kontrol 'artis gorulmeden bilinmiyor' $null $s.Isle(1, $true, 100)
Kontrol 'ilk artista onceki cevrim bilinmiyor' $null $s.Isle(2, $true, 101)
Kontrol 'ilk artistan sonra sure akar' 1 $s.Isle(3, $true, 101)

# 2) Sonraki artista cevrimin TAMAMI verilir, ardindan sifirdan baslar
foreach ($t in 4..46) { [void]$s.Isle($t, $true, 101) }
Kontrol 'artis mesaji tam cevrimi tasir' 45 $s.Isle(47, $true, 102)
Kontrol 'artistan sonra yeniden sayar' 1 $s.Isle(48, $true, 102)

# 3) Tezgah dururken sure sayilmaz
Kontrol 'calisirken artar' 2 $s.Isle(49, $true, 102)
Kontrol 'dururken artmaz' 2 $s.Isle(55, $false, 102)
Kontrol 'yine calisinca kaldigi yerden' 3 $s.Isle(56, $true, 102)

# 4) 10 sn'den uzun kopukluk cevrimi gecersiz kilar, sonraki artista yeniden baslar
Kontrol 'kopukluktan sonra bilinmiyor' $null $s.Isle(70, $true, 102)
Kontrol 'kopukluk sonrasi ilk artis bilinmiyor' $null $s.Isle(71, $true, 103)
Kontrol 'sonra yeniden sayar' 1 $s.Isle(72, $true, 103)

# 5) Sayac sicramasi ya da sifirlanmasi: o cevrim bilinmez
Kontrol 'birden fazla artis' $null $s.Isle(73, $true, 106)
Kontrol 'sicramadan sonra bilinmiyor' $null $s.Isle(74, $true, 106)
Kontrol 'sifirlama' $null $s.Isle(75, $true, 0)
[void]$s.Isle(76, $true, 1)
Kontrol 'sifirlamadan sonraki artistan itibaren sayar' 1 $s.Isle(77, $true, 1)

# 6) Sayac okunamazsa
Kontrol 'sayac okunamadi' $null $s.Isle(78, $true, $null)
Kontrol 'okunamamanin ardindan bilinmiyor' $null $s.Isle(79, $true, 1)

if ($script:hata -gt 0) { Write-Host "$($script:hata) kontrol KALDI"; exit 1 }
Write-Host 'hepsi gecti'
