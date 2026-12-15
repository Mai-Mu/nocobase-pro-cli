@echo off
setlocal
node.exe "%~dp0dist\cli.js" %*
exit /b %errorlevel%
