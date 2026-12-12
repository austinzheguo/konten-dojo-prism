@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" setup_prism.py
) else (
    where py.exe >nul 2>&1
    if errorlevel 1 (
        python.exe setup_prism.py
    ) else (
        py.exe -3.12 setup_prism.py
    )
)
if errorlevel 1 (
    echo 安装未完成。请检查上方错误信息。需要 Python 3.12 64 位和网络连接。
    pause
    exit /b 1
)
echo 安装完成。双击“启动魂天道场.bat”开始使用。首次启动会下载推理运行库。
pause
