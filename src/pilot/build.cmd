@echo off
call "D:\Program Files\Microsoft Visual Studio\2022\Community\Common7\Tools\VsDevCmd.bat" -no_logo -arch=x64 -host_arch=x64
if errorlevel 1 exit /b 1
cl /nologo /W3 /EHsc /O2 /std:c++17 /utf-8 /D_WIN32_WINNT=0x0A00 scene.cpp /Fe:scene.exe d3d11.lib d3dcompiler.lib dxgi.lib mfplat.lib mfreadwrite.lib mfuuid.lib ole32.lib
exit /b %ERRORLEVEL%
