@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules\wrangler\package.json (
    call pnpm install --frozen-lockfile
    if errorlevel 1 goto done
)
node scripts\local.mjs
:done
pause
