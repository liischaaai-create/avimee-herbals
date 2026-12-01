@echo off
title Avimee - Check RTO Addresses
cd /d "%~dp0"
if "%~1"=="" (
  node check-excel.js "RTO_Address_Test_Template.xlsx"
) else (
  node check-excel.js "%~1"
)
echo.
pause
