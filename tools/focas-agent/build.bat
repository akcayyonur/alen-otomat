@echo off
REM FOCAS Edge Agent derleme - syntec-agent\build.bat ile AYNI desen.
REM
REM /platform:x86 ZORUNLU - Fwlib32.dll native 32-bit (fwlibe1.dll de ayni).
REM
REM vendor\fwlib.cs resmi olmayan bir kaynaktan (bkz. CLAUDE.md "KULLANICI
REM KARARI" 2026-12-11) gelistirme icin alindi, git'e GIRMEZ (.gitignore).
REM Bu dosya olmadan derleme BASARISIZ olur - bu BEKLENEN davranistir: vendor\
REM klasorune Fwlib32.dll + fwlibe1.dll + fwlib.cs konmadan hic kimse
REM yanlislikla "derliyor" sanmasin. Ayni kural Syntec DLL'leri icin de gecerli.
REM Setup.exe'ye (installer/build-installer.ps1) bu vendor\ DLL'leri varsa OTOMATIK eklenir
REM (kullanici karari 2026-12-22: makine saticisi acik kaynak kullanimina izin verdi - sozlu;
REM resmi FANUC SDK lisansi YOK, bkz. CLAUDE.md). -FocasHaric ile paketlenmez.
REM
REM Kullanim:
REM   build.bat                -> focas-agent.exe uretir
REM   build.bat "C:\...\klasor" -> uretir, vendor DLL'leriyle birlikte o klasore kopyalar
REM
REM Ajan, Fwlib32.dll + fwlibe1.dll'in bulundugu klasorden calistirilmalidir
REM (derleme aninda statik baglaniyorlar - Syntec'teki calisma-anindaki
REM Assembly.LoadFrom'dan FARKLI, bkz. FocasReader.cs basindaki yorum).
REM
REM Gercek CNC-09'da (FANUC Oi-TF Plus) 2026-12-22'de dogrulandi (bkz. CLAUDE.md). Yeni bir
REM makinede once tools/focas-probe ile tek seferlik, salt okunur bir baglanti testi yapin.

setlocal
set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe

if not exist "%CSC%" (
  echo HATA: csc.exe bulunamadi: %CSC%
  echo .NET Framework 4.0 kurulu olmali.
  exit /b 1
)

if not exist "vendor\fwlib.cs" (
  echo HATA: vendor\fwlib.cs yok.
  echo Resmi olmayan kaynaktan ^(ladder99/fanuc-driver, bkz. CLAUDE.md^) indirip
  echo vendor\ klasorune koyun: Fwlib32.dll  fwlibe1.dll  fwlib.cs
  exit /b 1
)

echo [build] derleniyor...
"%CSC%" /nologo /target:exe /platform:x86 /optimize+ ^
        /out:focas-agent.exe Agent.cs Bekci.cs FocasReader.cs vendor\fwlib.cs
if errorlevel 1 (
  echo [build] derleme BASARISIZ
  exit /b 1
)
echo [build] focas-agent.exe hazir
echo [build] NOT: yeni bir makinede once tools/focas-probe ile tek seferlik test edin.

if "%~1"=="" goto son
if not exist "%~1" (
  echo [build] hedef klasor yok: %~1
  exit /b 1
)
copy /Y focas-agent.exe "%~1" >nul
copy /Y vendor\Fwlib32.dll "%~1" >nul
copy /Y vendor\fwlibe1.dll "%~1" >nul
if exist machines.txt copy /Y machines.txt "%~1" >nul
echo [build] kopyalandi: %~1
echo [build] oradan calistir:  focas-agent.exe --ingest http://OFIS-PC:3000/api/ingest

:son
endlocal
