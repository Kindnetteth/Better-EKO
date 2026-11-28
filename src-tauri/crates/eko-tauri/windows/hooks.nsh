; EKO installer hooks (Windows / NSIS).
;
; Adds "Play next in EKO" to Explorer's right-click menu for every audio type EKO opens.
; The verb runs `EKO.exe --play-next "<file>"`; a running EKO receives it through the
; single-instance plugin and queues the file right after the current track. Per-user keys
; (HKCU), matching the per-user install, and removed again on uninstall.

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aac\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aac\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aac\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aac\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aif\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aif\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aif\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aif\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aifc\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aifc\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aifc\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aifc\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aiff\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aiff\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aiff\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.aiff\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.caf\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.caf\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.caf\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.caf\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.flac\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.flac\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.flac\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.flac\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4a\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4a\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4a\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4a\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4b\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4b\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4b\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.m4b\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.mp3\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.mp3\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.mp3\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.mp3\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.oga\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.oga\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.oga\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.oga\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.ogg\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.ogg\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.ogg\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.ogg\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wav\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wav\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wav\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wav\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wave\shell\EKO.PlayNext" "" "Play next in EKO"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wave\shell\EKO.PlayNext" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wave\shell\EKO.PlayNext" "MultiSelectModel" "Player"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.wave\shell\EKO.PlayNext\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --play-next "%1"'
  ; Tell Explorer the menu changed.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.aac\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.aif\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.aifc\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.aiff\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.caf\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.flac\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.m4a\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.m4b\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.mp3\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.oga\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.ogg\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.wav\shell\EKO.PlayNext"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.wave\shell\EKO.PlayNext"
!macroend
