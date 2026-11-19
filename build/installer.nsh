; Require one in-app setup pass for this installer version. The app records
; completion in per-user config so it does not need to delete a protected file
; from $INSTDIR and can still preserve existing userData.
!macro customInstall
  FileOpen $0 "$INSTDIR\.memex-setup-required" w
  FileWrite $0 "${VERSION}"
  FileClose $0
!macroend

; Collapse "...\Memex Desktop\Memex Desktop" endings in $INSTDIR to one level.
; Browsing to an existing install folder makes Windows append the app folder name
; again, and the installer remembers that path (InstallLocation) as the next
; default, so each reinstall could nest one level deeper.
!macro memexCollapseNestedInstDir
  Push $1
  Push $2
  Push $3
  StrLen $1 "\${APP_FILENAME}"
  IntOp $2 $1 * 2
  ${Do}
    StrCpy $3 $INSTDIR "" -$2
    ${If} $3 == "\${APP_FILENAME}\${APP_FILENAME}"
      StrLen $3 $INSTDIR
      IntOp $3 $3 - $1
      StrCpy $INSTDIR $INSTDIR $3
    ${Else}
      ${ExitDo}
    ${EndIf}
  ${Loop}
  Pop $3
  Pop $2
  Pop $1
!macroend

; Runs after the remembered/default folder is chosen at startup.
!macro customInit
  !insertmacro memexCollapseNestedInstDir
!macroend

; An invisible page after the folder page: fix whatever the user browsed to.
!macro customPageAfterChangeDir
  Page custom memexNormalizeInstDir
  Function memexNormalizeInstDir
    !insertmacro memexCollapseNestedInstDir
    Abort
  FunctionEnd
!macroend
