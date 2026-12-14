@echo off
rem Start H3 Studio with ComfyUI's Python (it already has aiohttp). Open http://127.0.0.1:8190
rem Set COMFY_PY to use another interpreter with aiohttp installed.
setlocal
if not defined COMFY_PY set "COMFY_PY=%USERPROFILE%\comfyui\repo\venv\Scripts\python.exe"
if exist "%COMFY_PY%" (
  "%COMFY_PY%" "%~dp0server.py" %*
) else (
  echo %COMFY_PY% not found, falling back to py -3 1>&2
  py -3 "%~dp0server.py" %*
)
