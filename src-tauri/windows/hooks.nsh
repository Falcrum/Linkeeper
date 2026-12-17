; Po odinstalowaniu usuwamy rejestrację hosta rozszerzenia Linkeeper Connector.
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.falcrum.linkeeper"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.falcrum.linkeeper"
  DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\com.falcrum.linkeeper"
  DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.falcrum.linkeeper"
!macroend
