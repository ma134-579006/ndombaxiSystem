# Missão Enterprise — registo de progresso

Regra do dono do produto: **não fugir da lógica do sistema e, no design, ser fiel ao que existe.**

| Fase | Estado | Evidência |
|---|---|---|
| 1. Reconhecimento | Feita | [Mapa do sistema](01-MAPA-DO-SISTEMA.md) |
| 2. Exploração visual | Por fazer | |
| 3. Design | Por fazer | Aperfeiçoar o visual atual, sem o trocar |
| 4. Segurança | Em curso | Pentest 62/62; bibliotecas: 68 avisos graves → 0 por tratar |
| 5. Mundo simulado | Em curso | `qa/mundo.mjs` · workflow «Mundo LPS» |
| 6. Carga | Em curso | Mesmo workflow, 10 → 1 000 utilizadores |
| 7. Offline | Em curso | Isolamento por empresa (PR #462) |
| 8. Fiscal | Em curso | Suítes fiscais no laboratório; regras no backup |
| 9. GPS, lojas, caixa | Por fazer | |
| 10. Novas funcionalidades | Por fazer | |
| 11. Testes automáticos | Em curso | Workflows «Qualidade» e «Laboratório» |
| 12. Correções | Em curso | Tabela abaixo |
| 13. Painel do laboratório | Por fazer | |
| 14. Relatório final | Por fazer | |

## Problemas encontrados

| ID | Gravidade | Problema | Correção | Reteste |
|---|---|---|---|---|
| E-01 | P1 | Login só com e-mail procurava em 100 empresas no máximo | Diretório global de utilizadores (PR #467) | Mundo V-1, `qa/diretorio.mjs` |
| E-02 | P1 | Backup sem as regras que protegem as faturas | Regras no backup e reposição no arranque (PR #467) | `qa/reposicao.mjs` |
| E-03 | P1 | Bibliotecas de produção com 68 avisos graves; o verificador respondia vazio | Atualizadas; verificador próprio (PR #466) | «Dependências vulneráveis» |
| E-04 | P1 | Nenhum teste corria sozinho; 12 suítes estavam partidas sem ninguém saber | Workflows em cada alteração (PR #466) | «Qualidade», «Laboratório» |
| E-05 | P2 | Electron 33 com avisos graves | Planeada até 28/02/2027 | — |
