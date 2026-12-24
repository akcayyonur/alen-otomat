# Android'e bagimli olmayan siniflarin testleri (test catisi yok: her *Test sinifinin main'i).
# "import android." icermeyen kaynaklar saf sayilir.
param(
    [string]$SourceDir = $PSScriptRoot,
    [string]$OutDir = (Join-Path $PSScriptRoot 'build')
)
$ErrorActionPreference = 'Stop'

$Tools = $env:ALEN_ANDROID_TOOLS
if (-not $Tools) { $Tools = Join-Path $env:USERPROFILE 'android-tools' }
$Jdk = (Get-ChildItem $Tools -Directory -Filter 'jdk-17*' | Select-Object -First 1).FullName
if (-not $Jdk) { throw "JDK 17 bulunamadi: $Tools" }

$classes = Join-Path $OutDir 'test-classes'
if (Test-Path $classes) { Remove-Item -Recurse -Force $classes }
New-Item -ItemType Directory -Force $classes | Out-Null

$SourceDir = (Resolve-Path $SourceDir).Path
$pure = @(Get-ChildItem (Join-Path $SourceDir 'src') -Recurse -Filter *.java |
    Where-Object { -not (Select-String -Path $_.FullName -Pattern 'import android\.' -Quiet) } |
    ForEach-Object { $_.FullName })
$tests = @(Get-ChildItem (Join-Path $SourceDir 'test') -Recurse -Filter *Test.java)

& (Join-Path $Jdk 'bin\javac.exe') -encoding UTF-8 -d $classes @($pure + ($tests | ForEach-Object { $_.FullName }))
if ($LASTEXITCODE -ne 0) { throw 'Test derlemesi basarisiz' }

$testRoot = (Join-Path $SourceDir 'test') + '\'
foreach ($test in $tests) {
    $name = $test.FullName.Substring($testRoot.Length) -replace '\.java$', '' -replace '\\', '.'
    & (Join-Path $Jdk 'bin\java.exe') -ea -cp $classes $name
    if ($LASTEXITCODE -ne 0) { throw "Test basarisiz: $name" }
}
Write-Host "Testler gecti: $($tests.Count)"
