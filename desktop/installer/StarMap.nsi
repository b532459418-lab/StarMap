Unicode True
!include "x64.nsh"

!ifndef PACKAGE_VERSION
  !define PACKAGE_VERSION "0.1.8"
!endif
!ifndef OUTPUT_FILE
  !define OUTPUT_FILE "packages\StarMap-${PACKAGE_VERSION}-x64-setup.exe"
!endif

Name "StarMap Desktop"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\StarMap Desktop Prototype"
RequestExecutionLevel user

; Solid LZMA compression drastically reduces runtime/node.exe, StarMap.exe, and web bundle size.
SetCompressor /SOLID lzma
SetCompressorDictSize 32

VIProductVersion "${PACKAGE_VERSION}.0"
VIAddVersionKey "ProductName" "StarMap Desktop"
VIAddVersionKey "FileDescription" "StarMap Windows x64 setup"
VIAddVersionKey "FileVersion" "${PACKAGE_VERSION}.0"
VIAddVersionKey "ProductVersion" "${PACKAGE_VERSION}"
VIAddVersionKey "LegalCopyright" "StarMap Contributors"

Page directory
Page instfiles

Section "StarMap"
  ; 1. Detect existing Microsoft Edge WebView2 Runtime (already present on Windows 11 and updated Windows 10).
  SetRegView 32
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" webview_user
  StrCmp $0 "0.0.0.0" webview_user webview_ready

  webview_user:
  ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" webview_install
  StrCmp $0 "0.0.0.0" webview_install webview_ready

  webview_install:
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
!ifdef WEBVIEW2_INSTALLER
  File "/oname=WebView2Setup.exe" "${WEBVIEW2_INSTALLER}"
  ClearErrors
  ExecWait '"$PLUGINSDIR\WebView2Setup.exe" /silent /install' $0
  IfErrors webview_failed
  StrCmp $0 "0" webview_ready webview_failed
!else
  ; On-demand Evergreen WebView2 Bootstrapper fallback when no offline/bundled bootstrapper is embedded.
  ClearErrors
  ExecWait `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop'; $$p='$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe'; Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $$p; $$proc = Start-Process -FilePath $$p -ArgumentList '/silent /install' -Wait -PassThru; exit $$proc.ExitCode"` $0
  IfErrors webview_failed
  StrCmp $0 "0" webview_ready webview_failed
!endif

  webview_failed:
    SetErrorLevel 2
    Abort "Microsoft WebView2 Runtime is required and could not be installed automatically."

  webview_ready:
    SetOutPath "$INSTDIR"
    SetOverwrite on
!ifdef PAYLOAD_DIR
    File /r "${PAYLOAD_DIR}\*.*"
!else
    ; Legacy fallback mode (inputs\payload.tar.gz)
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "inputs\payload.tar.gz"
    ${DisableX64FSRedirection}
    ClearErrors
    ExecWait '"$WINDIR\System32\tar.exe" -xzf "$PLUGINSDIR\payload.tar.gz" -C "$INSTDIR"' $1
    ${EnableX64FSRedirection}
    IfErrors payload_failed
    StrCmp $1 "0" payload_ready
  payload_failed:
    SetErrorLevel 3
    Abort "The StarMap application files could not be extracted."
  payload_ready:
    SetOutPath "$INSTDIR"
    File /oname=version.txt "inputs\version-${PACKAGE_VERSION}.txt"
!endif
SectionEnd
