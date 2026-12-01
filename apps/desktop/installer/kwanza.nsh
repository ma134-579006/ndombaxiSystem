!include "${PROJECT_DIR}\installer\atualizacao.nsh"
; Instalador do LPS Kwanza: página de BOAS-VINDAS (com o painel lateral do design).
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Bem-vindo ao LPS Kwanza"
  !define MUI_WELCOMEPAGE_TEXT "O marketplace dos associados LPS: compre sem criar conta, ganhe comissões a vender e acompanhe cada encomenda.$\r$\n$\r$\nEste assistente instala o LPS Kwanza neste computador.$\r$\n$\r$\nClique em Seguinte para continuar."
  ; Atualização (--updated): sem boas-vindas — só a barra de instalação.
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend
