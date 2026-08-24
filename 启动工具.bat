@echo off
setlocal
rem 清屏：去掉 cmd 启动时 AutoRun（conda 钩子）打印的无关报错（如 DOSKEY 找不到）
cls

rem --- 查找 node（PATH 里可能没有 System32，用绝对路径的 where） ---
set "WHERE=%SystemRoot%\System32\where.exe"
"%WHERE%" node >nul 2>nul && set "NODE_CMD=node"
if not defined NODE_CMD if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_CMD=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_CMD if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_CMD=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_CMD if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_CMD=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_CMD (
    echo [错误] 未找到 Node.js，请先安装：https://nodejs.org/
    echo 安装完成后重新双击本文件即可。
    pause
    exit /b 1
)

echo 正在启动 DSH 插件应急工具箱服务...
rem 在当前窗口内启动服务（不再弹出第二个黑色窗口）
start "" /b "%NODE_CMD%" "%~dp0server.mjs" >nul 2>nul

rem --- 等待服务就绪（最多约 10 秒；不依赖 timeout 命令） ---
set "PWSH=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
"%PWSH%" -NoProfile -Command "for($i=0;$i -lt 40;$i++){ try{ $r=Invoke-WebRequest -Uri 'http://127.0.0.1:8765/' -UseBasicParsing -TimeoutSec 1; if($r.StatusCode -eq 200){ exit 0 } }catch{}; Start-Sleep -Milliseconds 250 }; exit 1"
if errorlevel 1 (
    echo [错误] 服务 10 秒内未能启动。
    echo 可能是端口 8765 已被占用，或 server.mjs 文件缺失。
    echo 请先关闭其它工具箱窗口，再重新双击本文件。
    pause
    exit /b 1
)

echo 工具箱已就绪：http://127.0.0.1:8765
start "" "http://127.0.0.1:8765"

echo.
echo 关闭本窗口即可停止服务。
echo 如需强制停止，请在任务管理器里结束 node.exe。
pause
