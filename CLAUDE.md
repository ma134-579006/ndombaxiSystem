# CLAUDE.md
Ver `PROJECT-CONTEXT.md`, `STACK.md` e `AGENT-HANDOFF.md`.
- Incrementos pequenos: alterar → typecheck/build → browser → commit.
- Estilos novos usam tokens `--nx-*`; não remover temas legados sem decisão.
- Novo pacote workspace ⇒ atualizar `pnpm-lock.yaml`.
- Nunca inserir credenciais reais em formulários.
- REGRA PERMANENTE (atualizações): cada app publicada (Windows, Windows 7/8, Android LPS Vendas, Android LPS Loja, LPS Kwanza Android e Windows) bloqueia automaticamente as versões anteriores. A versão de cada build é `maior.menor.<nº de commits>` (`scripts/ci-version.mjs`); o servidor lê as releases do GitHub (`ReleaseSyncService`, a cada 2 min e em `POST /downloads/sync`) e publica-as como obrigatórias. Não remover nem tornar manual. Só o LPS Kwanza e a app LPS Loja (loja online) são diferentes (desde 22/12/2026): instalam-se pelo navegador, e as apps antigas delas são bloqueadas pelo servidor (`apps/api/src/downloads/web-apps.ts`) e mandadas para a instalação nova; já não se publicam APK/EXE delas. O LPS Vendas não muda.

## REGRA PERMANENTE — ATUALIZAÇÃO 100 % AUTOMÁTICA (decisão do dono do produto)

Todas as apps, em TODAS as versões lançadas, atualizam-se sozinhas — sem botão, sem ir à página de downloads e sem pedir administrador:

1. **Detetar** — com a app aberta (a ser usada) OU ao abrir, assim que há internet e o servidor anuncia uma versão nova.
2. **Descarregar** — começa sozinho, com a barra 0–100 % e os MB reais do instalador.
3. **Instalar** — sozinho, no perfil do utilizador e SEM administrador, com a BARRA DO INSTALADOR À VISTA e por cima de tudo (Windows: NSIS `/currentuser --updated` — sem páginas nem cliques, fecha sozinho no fim: `apps/desktop/installer/atualizacao.nsh`; nunca em silêncio total, que parecia que a app não voltava; Android: o sistema só pede o toque em «Instalar»).
4. **Fechar e reabrir** — no fim a app fecha e reabre JÁ na versão nova, sozinha (`launchInstaller` em `apps/desktop/src/main/updater.ts`).

Para isto funcionar, ao lançar qualquer versão nova:

- **Primeiro sincronizar, depois bloquear.** Uma versão só pode passar a obrigatória (bloquear as anteriores) depois de o instalador estar COMPLETO no GitHub e verificado: SHA-256 e tamanho. Uma versão publicada sem SHA-256 faz as apps abertas mostrarem o botão manual — proibido. O `ReleaseSyncService` recusa publicar sem SHA-256/tamanho (também no plano B sem a API: o SHA-256 vem da página pública `releases/expanded_assets/<tag>` e o tamanho de um `HEAD`). Não remover esta verificação.
- **Depois de cada entrega, confirmar** em `GET /downloads/latest?platform=<p>` (as 7 plataformas) que a versão nova tem `sha256` e `fileSize`. Se faltar, corrigir ANTES de dar a entrega por concluída.
- **Nunca** voltar ao fluxo «abrir a página de downloads e fechar», nem tornar a instalação manual, nem exigir administrador.
- Não cancelar builds a meio de uma entrega sem confirmar o que chegou a ser publicado.

## REGRA PERMANENTE — VER E MEXER NO COMPUTADOR (decisão do dono do produto)

Aplica-se automaticamente a qualquer pedido que implique fazer alguma coisa, sem ser preciso lembrar. O Claude faz ele próprio, em vez de só dar instruções.

- **Olhos:** ver o ecrã, as janelas e as páginas; confirmar o resultado com uma captura antes de dizer que está feito.
- **Mãos:** rato (clicar, arrastar, deslocar), teclado (escrever, editar) e ficheiros (criar, editar, mover, apagar), também em grande quantidade.
- **Ouvidos:** não há escuta em direto; ficheiros de áudio ou vídeo podem ser transcritos com um CLI.
- **Ordem das ferramentas:** 1) CLI do programa ([CLI-Anything](https://github.com/HKUDS/CLI-Anything): `cli-hub search <programa>`) ou terminal; 2) controlo do computador da app do Claude, para programas de Windows; 3) navegador integrado ou [Playwright MCP](https://github.com/microsoft/playwright-mcp), para sites. Usar só o que existir na sessão: no GitHub (Actions) não há ecrã nem rato.
- **Limites que esta regra não altera:** palavras-passe e códigos são escritos pelo utilizador; pedir confirmação antes de pagar, enviar, publicar ou apagar de vez (mostrar primeiro quantos e quais ficheiros); não contornar bloqueios nem permissões.
