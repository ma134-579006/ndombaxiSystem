!include "${PROJECT_DIR}\installer\atualizacao.nsh"
; Fecha o LPS Vendas antes de instalar/desinstalar — substitui a verificação padrão
; do electron-builder, que falhava com "Não é possível fechar o LPS Vendas":
;  • o nome do executável tem um espaço ("LPS Vendas.exe");
;  • a API local corre como um 2.º "LPS Vendas.exe" (ELECTRON_RUN_AS_NODE) e o
;    PostgreSQL portátil (postgres.exe) fica a correr se a app fechou mal —
;    processos órfãos que prendiam os ficheiros da instalação.
; Fecha-os à força (só os do LPS Vendas: o postgres apenas se vier da pasta da app).
!macro customCheckAppRunning
  DetailPrint "A fechar o LPS Vendas e o servidor local…"
  ; INSTALAÇÃO RÁPIDA: as pausas e o PowerShell (2–6 s num posto lento, a dobrar: instalador +
  ; desinstalador da versão anterior) só correm se houver mesmo alguma coisa aberta.
  Push $1
  StrCpy $1 "0"
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "LPS Vendas.exe"`
  Pop $0
  ${if} $0 == "0"
    StrCpy $1 "1"
  ${endif}
  ; PostgreSQL órfão desta instalação: o ficheiro não se deixa abrir para escrita.
  ${if} ${FileExists} "$INSTDIR\resources\pgsql\bin\postgres.exe"
    ClearErrors
    FileOpen $0 "$INSTDIR\resources\pgsql\bin\postgres.exe" a
    ${if} ${Errors}
      StrCpy $1 "1"
    ${else}
      FileClose $0
    ${endif}
    ClearErrors
  ${endif}
  ${if} $1 == "1"
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-Process -Name 'LPS Vendas' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Get-Process -Name 'postgres','pg_ctl' -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '*\LPS Vendas\*' } | Stop-Process -Force -ErrorAction SilentlyContinue"`
    Pop $0
    ; 2.ª passagem: o vigilante do servidor local pode ter relançado a API entretanto.
    Sleep 800
    nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "LPS Vendas.exe"`
    Pop $0
    ; Dá tempo ao Windows para libertar os ficheiros antes de os substituir.
    Sleep 1500
  ${endif}
  Pop $1
!macroend

; Página de BOAS-VINDAS (com o painel lateral do design do instalador).
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Bem-vindo ao LPS Vendas"
  !define MUI_WELCOMEPAGE_TEXT "Gestão, caixa e faturação certificada pela AGT, num só programa — mesmo sem internet.$\r$\n$\r$\nEste assistente instala o LPS Vendas neste computador. Os dados que já existem são mantidos.$\r$\n$\r$\nClique em Seguinte para continuar."
  ; Atualização (--updated): sem boas-vindas — só a barra de instalação.
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend
