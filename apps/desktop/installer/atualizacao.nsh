; ATUALIZAÇÃO AUTOMÁTICA (regra permanente — ver CLAUDE.md).
;
; A app corre o instalador novo com `/currentuser --updated` (sem /S). Assim a
; instalação VÊ-SE no ecrã — a janela do instalador com a barra de progresso —
; em vez de correr escondida (parecia que a app tinha fechado e não voltava).
; Numa atualização não há páginas nem cliques:
;   • boas-vindas e página final: saltadas (skipPageIfUpdated);
;   • a barra de instalação avança sozinha no fim (SetAutoClose);
;   • a app reabre logo a seguir (o comando que a app deixou a correr).
; Numa instalação nova (sem --updated) tudo fica como antes.

!macro lpsPaginaFinal
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_FINISH
!macroend

; Mesmo sítio que o electron-builder reserva para uma página antes da instalação:
; aqui só se liga uma função ao MOSTRAR a página da barra (MUI_PAGE_INSTFILES).
!macro customPageAfterChangeDir
  ; O System::Call vai no PRE: no SHOW a instalação já corre noutra linha de execução e o
  ; System.dll não aceita duas chamadas ao mesmo tempo.
  !define MUI_PAGE_CUSTOMFUNCTION_PRE lpsJanelaNaFrente
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW lpsBarraDeInstalacao
  Function lpsJanelaNaFrente
    ${if} ${isUpdated}
      ; Por cima de tudo: lançado em segundo plano, o Windows deixava-a ATRÁS das
      ; outras janelas e parecia que nada acontecia.
      System::Call 'user32::SetWindowPos(p $HWNDPARENT, p -1, i 0, i 0, i 0, i 0, i 0x0043)'
    ${endif}
  FunctionEnd
  Function lpsBarraDeInstalacao
    ${if} ${isUpdated}
      BringToFront
      ; Só a barra e a linha de estado — escrever cada ficheiro na lista duplicava o tempo.
      SetDetailsPrint textonly
    ${endif}
  FunctionEnd
!macroend

!macro customFinishPage
  !insertmacro lpsPaginaFinal
!macroend

!macro customInstall
  ; Atualização: a página da barra fecha sozinha no fim (sem «Seguinte»/«Concluir»).
  ${if} ${isUpdated}
    SetAutoClose true
  ${endif}
!macroend
