# Missão Enterprise — registo de progresso

Regra do dono do produto: **não fugir da lógica do sistema e, no design, ser fiel ao que existe.**

| Fase | Estado | Evidência |
|---|---|---|
| 1. Reconhecimento | Feita | [Mapa do sistema](01-MAPA-DO-SISTEMA.md) |
| 2. Exploração visual | Feita | 382 páginas, 0 falhas graves · «Percurso visual» |
| 3. Design | Feita | Aperfeiçoado sobre o visual atual: leitura, ecrã do cliente, tema escuro |
| 4. Segurança | Feita | 100 provas de pentest, 626 chamadas por perfil, 0 bibliotecas graves por tratar |
| 5. Mundo simulado | Feita | 1 000 empresas, 17/17, duas corridas |
| 6. Carga | Feita | 10 → 1 000 utilizadores, 0 % de erros; rápida até 250 |
| 7. Offline | Feita | «Visual · offline» 15/15; motor offline 32 |
| 8. Fiscal | Feita | 28 provas; SAF-T no esquema oficial. Certificação cabe à AGT |
| 9. GPS, lojas, caixa | Feita | `qa/gps.mjs` 24 provas, `qa/loja.mjs`, `ecra-cliente.mjs` 21 |
| 10. Novas funcionalidades | Previsão do mês feita; restantes propostas | `previsao.mjs`; no [relatório final](14-RELATORIO-FINAL.md#16-funcionalidades-novas) |
| 11. Testes automáticos | Feita | «Qualidade», «Laboratório», «Percurso visual», «Instalar…» |
| 12. Correções | Feita | Tabela abaixo; Electron planeado |
| 13. Painel do laboratório | Feita | [painel](painel/index.html) |
| 14. Relatório final | Feita | [relatório](14-RELATORIO-FINAL.md) |
| Pedido · ecrã duplo da caixa com publicidade | Feita | Windows com dois monitores: 21/21 com a app publicada; ecrã do cliente 21/21 |
| Pedido · instalar o LPS Kwanza e a Loja online com um clique | Feita, menos Apple | 1 clique em Chrome, Edge, Samsung e Opera; no iPhone e no Safari a Apple obriga aos passos dela |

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
| E-17 | P1 | LPS Kwanza e Loja com o ecrã branco enquanto carregavam: 7,6 s numa rede 3G lenta. Visto pelo dono no iPhone dele | Logótipo e «A abrir…» logo de início; se a rede falha, explica e dá «Tentar de novo» (PR #476) | Site publicado, 3G lenta: 0,1 s · `arranque.mjs` 14 provas |
| E-18 | P2 | Cada «Adicionar» no iPhone cria mais um ícone, sem aviso | O site pergunta antes de criar o segundo (PR #476) | `arranque.mjs`; Safari do simulador da Apple |
| E-19 | P3 | O teclado da Loja abria sozinho e tapava o botão de instalar do Safari | Só abre ao tocar no campo (PR #476) | `arranque.mjs` |
| E-20 | P1 | Fluxo de Caixa: as vendas de cada dia apareciam no dia anterior | O dia conta-se na hora de Luanda (PR #477) | `previsao.mjs` PM-7 |
| E-21 | P1 | Fatura em PDF tirada mais tarde levava a data de hoje como data de emissão | Leva a data original, também no QR (PR #477) | PDF gerado e lido; `datas.test.ts` |
| E-22 | P2 | Entre a meia-noite e a 1h, o histórico da caixa, as despesas, as comissões e os vencimentos usavam o dia anterior | Dia de Luanda em todos (PR #477), também num aparelho com o fuso errado (PR #479) | `luanda-range.spec.ts`, `multiloja.mjs` |
| E-23 | P2 | Um gerente via no Dashboard as vendas por dia de todas as lojas | Só a loja dele (PR #477) | `previsao.mjs` PM-6 |
| E-24 | P2 | Num aparelho com outro fuso, o gráfico do Dashboard punha as vendas no dia anterior | Dia de Luanda em qualquer aparelho (PR #479) | `datas.test.ts`: Londres, Nova Iorque, Los Angeles, Tóquio |
| E-25 | P2 | A construção do Android parava quando o Maven Central recusava pedidos (429) | Espelho da Google, bibliotecas guardadas e nova tentativa (PR #478) | «Android — testar instalação»: 3 apps |
| E-26 | P1 | Se a ligação caía logo a seguir à página, as apps ficavam presas em «A abrir…» sem nenhum botão. Visto no simulador da Apple | O aviso e o «Tentar de novo» vêm na própria página, só com CSS (PR #475, #480) | `arranque.mjs` com todos os ficheiros cortados; botão usado no Safari do iPhone |
| E-27 | P2 | Ao abrir pelo ícone do iPhone via-se um ecrã branco durante segundos, e no Kwanza uma faixa branca em baixo | Imagem de abertura desenhada para o ecrã do aparelho (PR #475) | Fotografias do simulador, iOS 18 |
| E-28 | P2 | O guia de instalação usava nomes em português num iPhone noutra língua, e não falava do botão que abre a lista no iOS 26 («Mais» ou «Ver mais», conforme a versão) | Nomes na língua do aparelho, tirados das páginas da Apple (PR #481, #482) | `arranque.mjs`; iOS 18 em português, iOS 26 em inglês |
| E-29 | P1 | No iPhone, «Instalar» dava «Já deve ter o LPS Kwanza neste aparelho» sem haver ícone nenhum, e não havia saída. Visto pelo dono com iOS 27. O site adivinhava, porque a Apple não diz o que está instalado | Os passos aparecem sempre; o cartão diz que é a Apple que instala (PR #484) | `arranque.mjs`; simulador: segundo toque mostra os passos |
| E-30 | P0 | Em iPhones com iOS 11 e 12.0 nada abria, e até ao iOS 13.3 o Kwanza dava ecrã de erro | `navegadores-antigos.ts` dá as funções que faltam; `antigo.css` dá os espaços que o iOS só tem desde o 14.5 (PR #485) | `safari-antigo.yml`: motor verdadeiro do iOS 11, 12.0, 12.5, 13, 14, 15, 16 e 17, 14 provas cada |
