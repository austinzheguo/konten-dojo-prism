@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo 请先双击 install_prism.bat 完成安装。
    pause
    exit /b 1
)
if exist ".git" ".venv\Scripts\python.exe" auto_update.py

".venv\Scripts\python.exe" server.py --open
pause
