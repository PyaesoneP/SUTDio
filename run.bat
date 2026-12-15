@echo off
rem Start H3 Studio with ComfyUI's Python (it already has aiohttp). Open http://127.0.0.1:8190
rem Set COMFY_PY to use another interpreter with aiohttp installed.
rem Flat lines with goto, not an if/else block: cmd parses a parenthesized block whole, so a )
rem or & anywhere in COMFY_PY or in the passed arguments (%*) would break the block. A --log
rem path like "C:\logs\My (old) runs.jsonl" is normal usage. Delayed expansion keeps the
rem echo below safe for a COMFY_PY holding those characters too.
setlocal EnableDelayedExpansion
if not defined COMFY_PY set "COMFY_PY=%USERPROFILE%\comfyui\repo\venv\Scripts\python.exe"
if not exist "!COMFY_PY!" goto fallback
"!COMFY_PY!" "%~dp0server.py" %*
goto :EOF

:fallback
echo !COMFY_PY! not found, falling back to py -3 1>&2
py -3 "%~dp0server.py" %*
