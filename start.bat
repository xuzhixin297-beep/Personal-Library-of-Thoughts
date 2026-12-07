@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  ============================================
echo   思想藏书室 · 正在启动…
echo   启动后请保持本窗口不要关闭。
echo   浏览器会打开 http://127.0.0.1:3000/library/
echo  ============================================
echo.
start "" http://127.0.0.1:3000/library/
node --env-file=.env server.mjs
echo.
echo   [服务器已停止] 按任意键关闭窗口…
pause >nul
