; Custom NSIS hooks for Whacky Hub.
; 1. Default fresh installs to C:\Games\WhackySuite\Whacky Hub.
; 2. Do not nest a second folder when the user points the installer at an
;    existing Whacky Hub or WhackyHub folder.

!ifndef WHACKYHUB_INSTALL_DIR
  !define WHACKYHUB_INSTALL_DIR "C:\Games\WhackySuite\Whacky Hub"
!endif

!macro customInit
  ; Keep an existing installation path (or an explicit /D= override).
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}
  ${If} $0 == ""
    !insertmacro GetDParameter $1
    ${If} $1 == ""
      StrCpy $INSTDIR "${WHACKYHUB_INSTALL_DIR}"
    ${EndIf}
  ${EndIf}
!macroend

; The uninstaller build never inserts customPageAfterChangeDir. Defining the
; function there would leave it unreferenced, and electron-builder treats the
; resulting NSIS warning 6010 as an error.
!ifndef BUILD_UNINSTALLER
Function whackyHubInstFilesPre
  ; Remember the folder chosen in the directory page.
  StrCpy $5 $INSTDIR

  ; Keep electron-builder's own pre-function referenced and preserve its
  ; normal behavior of appending the app folder when needed.
  !ifdef allowToChangeInstallationDirectory
    Call instFilesPre
  !endif

  ; Trim trailing backslashes from the originally chosen path, leaving drive
  ; roots intact.
  StrLen $1 $5
whackyhub_trim_loop:
  IntCmp $1 4 whackyhub_trim_done whackyhub_trim_done whackyhub_trim_check
whackyhub_trim_check:
  StrCpy $0 $5 1 -1
  StrCmp $0 "\" whackyhub_trim_strip whackyhub_trim_done
whackyhub_trim_strip:
  StrCpy $5 $5 -1
  IntOp $1 $1 - 1
  Goto whackyhub_trim_loop
whackyhub_trim_done:

  ; The chosen folder is already a dedicated Whacky Hub folder: install there
  ; instead of the nested path electron-builder appended.
  StrCpy $0 $5 11 -11
  StrCmp $0 "\Whacky Hub" whackyhub_keep_dir
  StrCpy $0 $5 10 -10
  StrCmp $0 "\WhackyHub" whackyhub_keep_dir
  Return

whackyhub_keep_dir:
  StrCpy $INSTDIR $5
  Return
FunctionEnd

!macro customPageAfterChangeDir
  ; electron-builder defines this for its own instFilesPre hook. Replace it
  ; rather than redefining it (which NSIS treats as an error), and call the
  ; original function from ours so it stays referenced.
  !ifdef MUI_PAGE_CUSTOMFUNCTION_PRE
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_PRE whackyHubInstFilesPre
!macroend
!endif
