; Require one in-app setup pass for this installer version. The app records
; completion in per-user config so it does not need to delete a protected file
; from $INSTDIR and can still preserve existing userData.
!macro customInstall
  FileOpen $0 "$INSTDIR\.memex-setup-required" w
  FileWrite $0 "${VERSION}"
  FileClose $0
!macroend
