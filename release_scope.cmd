@echo off
setlocal
pushd "%~dp0" || exit /b 1
python -X utf8 scripts\package_scope.py --release %*
set "result=%errorlevel%"
popd
if not "%result%"=="0" echo Build failed. Check the log above.
if not defined CI pause
exit /b %result%
