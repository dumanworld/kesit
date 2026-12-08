; Kurulum veya güncelleme sonrası Windows simge önbelleğini yenile (görev çubuğu ve kısayollar yeni ikonu görsün).
!macro NSIS_HOOK_POSTINSTALL
  System::Call 'shell32::SHChangeNotify(i 0x00002000, i 0x0005, w "$INSTDIR\Kesit.exe", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x0000, p 0, p 0)'
  ExecWait '"$SYSDIR\ie4uinit.exe" -show'
!macroend

; Kaldırırken sağ tık menüsündeki "Kesit ile düzenle" kaydını da sil.
!macro NSIS_HOOK_PREUNINSTALL
  ExecWait '"$INSTDIR\Kesit.exe" --sag-tik-kaldir'
!macroend
