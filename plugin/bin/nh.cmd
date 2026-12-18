@echo off
rem novel-harness launcher (Windows). Finds a host Node (>=22) and runs dist\nh.mjs.
rem Search order (platform-support.md section 2.3, mirrors OpenAI launch_codex_app_tools_mcp.cmd):
rem   NH_NODE -> CODEX_MCP_NODE_PATH -> CODEX_BROWSER_USE_NODE_PATH
rem   -> %CODEX_ELECTRON_RESOURCES_PATH%\cua_node\bin\node.exe -> cua_node next to %CODEX_CLI_PATH%
rem   -> %USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe
rem   -> %LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*\bin\node.exe
rem   -> newest OpenAI.CodexPrimaryRuntime* package: dependencies\node\bin\node.exe
rem   -> newest OpenAI.Codex_* package: app\resources\cua_node\bin\node.exe
rem   -> where node
rem Private paths and variables live only in this file and bin/nh.
rem This file must stay ASCII-only with CRLF line endings.
setlocal EnableExtensions DisableDelayedExpansion
set "NH_HERE=%~dp0"
set "NH_BUNDLE=%NH_HERE%..\dist\nh.mjs"
set "NH_PICK="
set "NH_APPS=%ProgramFiles%\WindowsApps"
if not defined ProgramFiles set "NH_APPS=C:\Program Files\WindowsApps"

call :consider "%NH_NODE%"
call :consider "%CODEX_MCP_NODE_PATH%"
call :consider "%CODEX_BROWSER_USE_NODE_PATH%"
if defined CODEX_ELECTRON_RESOURCES_PATH call :consider "%CODEX_ELECTRON_RESOURCES_PATH%\cua_node\bin\node.exe"
if defined CODEX_CLI_PATH for %%I in ("%CODEX_CLI_PATH%") do call :consider "%%~dpIcua_node\bin\node.exe"
if defined CODEX_CLI_PATH for %%I in ("%CODEX_CLI_PATH%") do call :consider "%%~dpI..\cua_node\bin\node.exe"
if defined USERPROFILE call :consider "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if defined LOCALAPPDATA for /d %%D in ("%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*") do call :consider "%%~fD\bin\node.exe"
if not defined NH_PICK for /f "delims=" %%D in ('dir /b /ad /o-d "%NH_APPS%\OpenAI.CodexPrimaryRuntime*" 2^>nul') do call :consider "%NH_APPS%\%%D\dependencies\node\bin\node.exe"
if not defined NH_PICK for /f "delims=" %%D in ('dir /b /ad /o-d "%NH_APPS%\OpenAI.Codex_*" 2^>nul') do call :consider "%NH_APPS%\%%D\app\resources\cua_node\bin\node.exe"
if not defined NH_PICK for /f "delims=" %%N in ('where node 2^>nul') do call :consider "%%~fN"

if not defined NH_PICK goto :no_node
if not exist "%NH_BUNDLE%" goto :no_bundle
"%NH_PICK%" "%NH_BUNDLE%" %*
exit /b %ERRORLEVEL%

:no_node
echo novel-harness: Node 22 or newer was not found. Please update the Codex app. 1>&2
exit /b 127

:no_bundle
echo novel-harness: dist\nh.mjs is missing. Please reinstall the plugin. 1>&2
exit /b 1

rem ---- :consider <path> : pick the path if it is an existing Node >= 22 ----
rem The candidate is read with delayed expansion so parentheses in a path cannot end the FOR set.
:consider
if defined NH_PICK exit /b 0
set "NH_CAND=%~1"
if not defined NH_CAND exit /b 0
if not exist "%NH_CAND%" exit /b 0
set "NH_MAJOR="
setlocal EnableDelayedExpansion
set "NH_V="
for /f "usebackq tokens=1 delims=." %%V in (`""!NH_CAND!" -p process.versions.node 2>nul"`) do if not defined NH_V set "NH_V=%%V"
endlocal & set "NH_MAJOR=%NH_V%"
if not defined NH_MAJOR exit /b 0
echo %NH_MAJOR%| findstr /r /x "[0-9][0-9]*" >nul || exit /b 0
if %NH_MAJOR% GEQ 22 set "NH_PICK=%NH_CAND%"
exit /b 0
