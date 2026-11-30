; Tellr im Windows-Installer als E-Mail-Programm (mailto:) anmelden, damit es unter
; „Einstellungen → Apps → Standard-Apps" auswählbar ist. Festlegen muss es der Nutzer selbst.

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\Tellr.mailto" "" "Tellr E-Mail-Link"
  WriteRegStr SHCTX "Software\Classes\Tellr.mailto\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\Tellr.mailto\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHCTX "Software\Clients\Mail\Tellr" "" "Tellr"
  WriteRegStr SHCTX "Software\Clients\Mail\Tellr\Capabilities" "ApplicationName" "Tellr"
  WriteRegStr SHCTX "Software\Clients\Mail\Tellr\Capabilities" "ApplicationDescription" "E-Mail, Kalender, Kontakte und Chat"
  WriteRegStr SHCTX "Software\Clients\Mail\Tellr\Capabilities\URLAssociations" "mailto" "Tellr.mailto"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Tellr" "Software\Clients\Mail\Tellr\Capabilities"
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\Tellr.mailto"
  DeleteRegKey SHCTX "Software\Clients\Mail\Tellr"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Tellr"
!macroend
