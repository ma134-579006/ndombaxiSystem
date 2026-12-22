# Missão Enterprise — registo de progresso

Regra do dono do produto: **não fugir da lógica do sistema e, no design, ser fiel ao que existe.**

| Fase | Estado | Evidência |
|---|---|---|
| 1. Reconhecimento | Feita | [Mapa do sistema](01-MAPA-DO-SISTEMA.md) |
| 2. Exploração visual | Em curso | `qa/visual/percorrer.mjs` · workflow «Percurso visual» |
| 3. Design | Por fazer | Aperfeiçoar o visual atual, sem o trocar |
| 4. Segurança | Em curso | Pentest 62/62; bibliotecas: 68 avisos graves → 0 por tratar |
| 5. Mundo simulado | Em curso | `qa/mundo.mjs` · workflow «Mundo LPS» |
| 6. Carga | Em curso | Mesmo workflow, 10 → 1 000 utilizadores |
| 7. Offline | Em curso | Isolamento por empresa (PR #462) |
| 8. Fiscal | Em curso | Suítes fiscais no laboratório; regras no backup |
| 9. GPS, lojas, caixa | Em curso | `qa/gps.mjs` (23 provas), `qa/loja.mjs`, `ecra-cliente.mjs` |
| 10. Novas funcionalidades | Por fazer | |
| 11. Testes automáticos | Em curso | Workflows «Qualidade» e «Laboratório» |
| 12. Correções | Em curso | Tabela abaixo |
| 13. Painel do laboratório | Por fazer | |
| 14. Relatório final | Por fazer | |
| Pedido · ecrã duplo da caixa com publicidade | Em curso | «Windows — testar app publicada» na 3.5.716: tudo certo; `qa/visual/ecra-cliente.mjs` |
| Pedido · instalar o LPS Kwanza e a Loja online com um clique | Em curso | `qa/instalar`: 17 combinações de aparelho e navegador |

## Problemas encontrados

| ID | Gravidade | Problema | Correção | Reteste |
|---|---|---|---|---|
| E-01 | P1 | Login só com e-mail procurava em 100 empresas no máximo | Diretório global de utilizadores (PR #467) | Mundo V-1, `qa/diretorio.mjs` |
| E-02 | P1 | Backup sem as regras que protegem as faturas | Regras no backup e reposição no arranque (PR #467) | `qa/reposicao.mjs` |
| E-03 | P1 | Bibliotecas de produção com 68 avisos graves; o verificador respondia vazio | Atualizadas; verificador próprio (PR #466) | «Dependências vulneráveis» |
| E-04 | P1 | Nenhum teste corria sozinho; 12 suítes estavam partidas sem ninguém saber | Workflows em cada alteração (PR #466) | «Qualidade», «Laboratório» |
| E-05 | P2 | Electron 33 com avisos graves | Planeada até 28/02/2027 | — |
| E-06 | P1 | Câmaras de empresas depois da 100.ª nunca eram gravadas | Gravador percorre todas, à vez (PR #469) | `qa/pentest-3.mjs` |
| E-07 | P1 | O servidor visitava endereços internos a pedido de uma empresa (SSRF): 6 de 11 ataques passavam | `safe-request.ts` (PR #469) | 11/11 bloqueados |
| E-08 | P2 | Cada empresa vazia ocupa cerca de 5,5 MB na base | Medido: 1 000 empresas = 5 570 MB e 94 135 tabelas. A vigiar no plano da base | Mundo |
| E-09 | P2 | Registar uma empresa fazia cerca de 750 idas à base | Instruções em blocos (PR #470) | 1 000 registos: ~10 min → 7 min 14 s |
| E-10 | P1 | Com internet fraca, a caixa e a loja ficavam mais de 25 s em «A carregar…» à espera das letras do Google | Letras alojadas na própria loja (PR #468) | `ecra-cliente.mjs` EC-2, percurso visual |
| E-11 | P2 | Uma imagem de publicidade que não carregava deixava o ecrã do cliente preto | Salta para a seguinte ou mostra as boas-vindas (PR #468) | EC-18 |
| E-12 | P0 | No Safari anterior ao 15.4 (iPhone e Mac antigos) o LPS Kwanza e a Loja não abriam: «Ocorreu um erro inesperado» | Janelas próprias para esses navegadores (PR #471) | «Instalar em todos os navegadores»: Safari 14, Chrome 93, Firefox 89 e atuais |
| E-13 | P1 | No mesmo Safari, a caixa e a gestão falhavam ao abrir as janelas do telefone, do pass e dos PDF | A mesma peça | tipos e percurso visual |
| E-14 | P3 | Letras do pedido no ecrã do cliente mais pequenas do que o desenho (regra de estilo inválida) | Corrigida (PR #468) | EC-9, EC-11 |
| E-15 | P2 | A encomenda chegava à equipa sem telefone quando o cliente já tinha conta e o pedido não o trazia | Vai o telefone da conta (PR #472) | `gps.mjs` G-5b |
| E-16 | P3 | Texto azul da marca ilegível no tema escuro (contraste 2,9) e cores de estado fracas nos temas claros | Tom próprio para texto (PR #468, #472) | percurso visual (axe) |
