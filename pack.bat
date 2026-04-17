@echo off
setlocal

echo ============================================
echo   Contrary PDF - Chrome Extension Packer
echo   Author: ayush.ue5
echo ============================================
echo.

set "ZIP_FILE=contrary-pdf.zip"

if exist "%ZIP_FILE%" del /f "%ZIP_FILE%"

echo [1/2] Validating...
if not exist "manifest.json" (echo ERROR: manifest.json not found! & pause & exit /b 1)
if not exist "background.js" (echo ERROR: background.js not found! & pause & exit /b 1)
if not exist "src\viewer.html" (echo ERROR: src\viewer.html not found! & pause & exit /b 1)
if not exist "lib\pdf.min.js" (echo ERROR: lib\pdf.min.js not found! & pause & exit /b 1)
echo    OK
echo.

echo [2/2] Packing %ZIP_FILE%...
powershell -NoProfile -ExecutionPolicy Bypass -File "pack_helper.ps1"

if exist "%ZIP_FILE%" (
    echo.
    echo ============================================
    for %%A in ("%ZIP_FILE%") do echo   Output: %%~nxA  [%%~zA bytes]
    echo.
    echo   Install in Chrome:
    echo     chrome://extensions ^> Developer mode ^> Load unpacked
    echo.
    echo   Upload to Web Store:
    echo     https://chrome.google.com/webstore/devconsole
    echo     New Item ^> Upload %ZIP_FILE%
    echo ============================================
) else (
    echo ERROR: Failed to create zip!
)
echo.
pause
