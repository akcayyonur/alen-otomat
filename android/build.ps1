# Alen Otomat tablet uygulamasini derler (Android Studio / Gradle yok).
# Kullanim:  .\build.ps1 [-SourceDir <android klasoru>] [-OutDir <cikti klasoru>]
# Imza: ALEN_KEYSTORE + ALEN_KEYSTORE_PASS + ALEN_KEY_ALIAS verilirse o anahtar,
# yoksa yerel deneme anahtari (debug.keystore) kullanilir. Anahtarlar depoya girmez.
param(
    [string]$SourceDir = $PSScriptRoot,
    [string]$OutDir = (Join-Path $PSScriptRoot 'build')
)
$ErrorActionPreference = 'Stop'

$Tools = $env:ALEN_ANDROID_TOOLS
if (-not $Tools) { $Tools = Join-Path $env:USERPROFILE 'android-tools' }
$Jdk = (Get-ChildItem $Tools -Directory -Filter 'jdk-17*' | Select-Object -First 1).FullName
if (-not $Jdk) { throw "JDK 17 bulunamadi: $Tools" }
$env:JAVA_HOME = $Jdk
$BuildTools = Join-Path $Tools 'sdk\build-tools\35.0.0'
$AndroidJar = Join-Path $Tools 'sdk\platforms\android-35\android.jar'
if (-not (Test-Path $AndroidJar)) { throw "Android platformu bulunamadi: $AndroidJar" }

function Invoke-Tool([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Arac basarisiz ($LASTEXITCODE): $Exe" }
}

$SourceDir = (Resolve-Path $SourceDir).Path
New-Item -ItemType Directory -Force $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path
$Obj = Join-Path $OutDir 'obj'
if (Test-Path $Obj) { Remove-Item -Recurse -Force $Obj }
foreach ($dir in 'gen', 'classes', 'dex') { New-Item -ItemType Directory -Force (Join-Path $Obj $dir) | Out-Null }

# 1) Kaynaklar
Invoke-Tool (Join-Path $BuildTools 'aapt2.exe') @('compile', '--dir', (Join-Path $SourceDir 'res'), '-o', (Join-Path $Obj 'res.zip'))
Invoke-Tool (Join-Path $BuildTools 'aapt2.exe') @('link', '-o', (Join-Path $Obj 'base.apk'), '-I', $AndroidJar,
    '--manifest', (Join-Path $SourceDir 'AndroidManifest.xml'), '--java', (Join-Path $Obj 'gen'), (Join-Path $Obj 'res.zip'))

# 2) Java -> class -> dex
$sources = @(Get-ChildItem (Join-Path $SourceDir 'src'), (Join-Path $Obj 'gen') -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$boot = "$AndroidJar;" + (Join-Path $BuildTools 'core-lambda-stubs.jar')
Invoke-Tool (Join-Path $Jdk 'bin\javac.exe') (@('-encoding', 'UTF-8', '-source', '8', '-target', '8', '-Xlint:-options',
    '-bootclasspath', $boot, '-d', (Join-Path $Obj 'classes')) + $sources)
Invoke-Tool (Join-Path $Jdk 'bin\jar.exe') @('--create', '--no-manifest', '--file', (Join-Path $Obj 'classes.jar'), '-C', (Join-Path $Obj 'classes'), '.')
Invoke-Tool (Join-Path $BuildTools 'd8.bat') @('--lib', $AndroidJar, '--min-api', '29', '--output', (Join-Path $Obj 'dex'), (Join-Path $Obj 'classes.jar'))

# 3) Paketle, hizala, imzala
$unaligned = Join-Path $Obj 'unaligned.apk'
Copy-Item (Join-Path $Obj 'base.apk') $unaligned
Invoke-Tool (Join-Path $Jdk 'bin\jar.exe') @('--update', '--no-manifest', '--file', $unaligned, '-C', (Join-Path $Obj 'dex'), 'classes.dex')
$apk = Join-Path $OutDir 'alen-otomat.apk'
Invoke-Tool (Join-Path $BuildTools 'zipalign.exe') @('-f', '-p', '4', $unaligned, $apk)

if ($env:ALEN_KEYSTORE) {
    $keystore = $env:ALEN_KEYSTORE
    $passArg = 'env:ALEN_KEYSTORE_PASS'
    $alias = $env:ALEN_KEY_ALIAS
} else {
    $keystore = Join-Path $Tools 'debug.keystore'
    $passArg = 'pass:android'
    $alias = 'androiddebugkey'
    if (-not (Test-Path $keystore)) {
        Invoke-Tool (Join-Path $Jdk 'bin\keytool.exe') @('-genkeypair', '-keystore', $keystore, '-storepass', 'android',
            '-keypass', 'android', '-alias', $alias, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
            '-dname', 'CN=Android Debug, O=Android, C=US')
    }
}
Invoke-Tool (Join-Path $BuildTools 'apksigner.bat') @('sign', '--ks', $keystore, '--ks-pass', $passArg, '--ks-key-alias', $alias, $apk)
Invoke-Tool (Join-Path $BuildTools 'apksigner.bat') @('verify', $apk)
Invoke-Tool (Join-Path $BuildTools 'zipalign.exe') @('-c', '-p', '4', $apk)
Write-Host "Hazir: $apk ($((Get-Item $apk).Length) bayt)"
