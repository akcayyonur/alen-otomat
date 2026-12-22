@echo off
REM FOCAS2 yakalama araci derleme - syntec-probe\build.bat ile ayni desen.
REM
REM /platform:x86 ZORUNLU - Fwlib32.dll native 32-bit.
REM
REM FocasReader.cs VE vendor\fwlib.cs ..\focas-agent\ icinde durur (tek kaynak,
REM ajan ve probe AYNI dosyayi derler - bkz. FocasReader.cs basindaki yorum).
REM vendor\fwlib.cs resmi olmayan bir kaynaktan gelistirme icin alindi, git'e
REM GIRMEZ (bkz. CLAUDE.md "KULLANICI KARARI" 2026-12-11); bu dosya olmadan
REM derleme BASARISIZ olur, bu BEKLENEN davranistir.

setlocal
set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
set FOCAS_AGENT=%~dp0..\focas-agent

if not exist "%CSC%" (
  echo HATA: csc.exe bulunamadi - %CSC%
  echo .NET Framework 4.x kurulu olmali ^(Windows'ta genelde hazir gelir^).
  exit /b 1
)

if not exist "%FOCAS_AGENT%\vendor\fwlib.cs" (
  echo HATA: %FOCAS_AGENT%\vendor\fwlib.cs yok.
  echo Resmi olmayan kaynaktan ^(ladder99/fanuc-driver, bkz. CLAUDE.md^) indirip
  echo tools\focas-agent\vendor\ klasorune koyun: Fwlib32.dll  fwlibe1.dll  fwlib.cs
  exit /b 1
)

"%CSC%" /nologo /platform:x86 /out:"%~dp0focas-probe.exe" ^
        "%~dp0Program.cs" "%FOCAS_AGENT%\FocasReader.cs" "%FOCAS_AGENT%\vendor\fwlib.cs"
if errorlevel 1 exit /b 1
echo Derlendi: %~dp0focas-probe.exe
echo.
echo NOT: Calistirmadan once Fwlib32.dll + fwlibe1.dll'in bu klasorde ^(ya da
echo PATH'te^) oldugundan emin olun. Gercek CNC-09'da 2026-12-22'de dogrulandi.

if not "%~1"=="" (
  copy /Y "%~dp0focas-probe.exe" "%~1\" >nul
  if errorlevel 1 ( echo Kopyalanamadi: %~1 & exit /b 1 )
  copy /Y "%FOCAS_AGENT%\vendor\Fwlib32.dll" "%~1\" >nul
  copy /Y "%FOCAS_AGENT%\vendor\fwlibe1.dll" "%~1\" >nul
  echo Kopyalandi: %~1
)
