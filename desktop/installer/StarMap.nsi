Unicode True
!include "x64.nsh"
Name "StarMap Desktop Prototype"
OutFile "packages\StarMap-${PACKAGE_VERSION}-x64-setup.exe"
InstallDir "$LOCALAPPDATA\StarMap Desktop Prototype"
RequestExecutionLevel user
SetCompress off
VIProductVersion "${PACKAGE_VERSION}.0"
VIAddVersionKey "ProductName" "StarMap Desktop Prototype"
VIAddVersionKey "FileDescription" "StarMap Windows x64 setup"
VIAddVersionKey "FileVersion" "${PACKAGE_VERSION}.0"
VIAddVersionKey "ProductVersion" "${PACKAGE_VERSION}"

Page directory
Page instfiles

Section "StarMap"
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
  File "inputs\WebView2-x64.exe"
  ClearErrors
  ExecWait '"$PLUGINSDIR\WebView2-x64.exe" /silent /install' $0
  IfErrors webview_failed
  StrCmp $0 "0" webview_ready webview_failed

  webview_failed:
    SetErrorLevel 2
    Abort "The bundled Microsoft WebView2 Runtime could not be installed."

  webview_ready:
    InitPluginsDir
    SetOutPath "$INSTDIR"
    SetOutPath "$PLUGINSDIR"
    File "inputs\payload.tar.gz"
    ${DisableX64FSRedirection}
    ClearErrors
    ExecWait '"$WINDIR\System32\tar.exe" -xzf "$PLUGINSDIR\payload.tar.gz" -C "$INSTDIR"' $1
    IfErrors payload_failed
    StrCmp $1 "0" payload_ready
  payload_failed:
    ${EnableX64FSRedirection}
    SetErrorLevel 3
    Abort "The StarMap application files could not be extracted."
  payload_ready:
    ${EnableX64FSRedirection}
    SetOutPath "$INSTDIR"
    SetOverwrite on
    File /oname=version.txt "inputs\version-${PACKAGE_VERSION}.txt"
SectionEnd
