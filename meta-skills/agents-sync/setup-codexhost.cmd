@echo off
setlocal
python -X utf8 "%~dp0scripts\setup_codexhost.py" --apply --keep-roles --inspect
set "result=%errorlevel%"
pause
exit /b %result%
