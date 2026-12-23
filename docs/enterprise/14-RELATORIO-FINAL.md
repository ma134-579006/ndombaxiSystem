# Relatório final — LPS Vendas Enterprise (22 e 23/12/2026)

Só entram números medidos. Todos os dados de teste são fictícios e correram em máquinas isoladas do GitHub, sem internet. A produção só foi lida, nunca carregada.

## Resumo

- O sistema aguentou **1 000 empresas, 6 000 vendas e 1 000 utilizadores ao mesmo tempo sem perder nem repetir uma venda**. A resposta é rápida até 250 utilizadores; daí para cima fica lenta.
- Foi corrigido um problema que parava o serviço: o LPS Kwanza e a Loja não abriam em iPhones e Macs antigos.
- As provas passaram a correr sozinhas no GitHub. Antes nenhuma corria.
- Falta decidir: conta Apple, repositório público e servidor pago.

## 1. Estado inicial

Sistema completo e em uso, mas sem verificação automática: 12 baterias de testes estavam partidas sem ninguém saber, e as bibliotecas tinham 68 avisos de segurança graves.

## 2 e 3. Arquitetura, infraestrutura e hospedagem

Ver o [mapa do sistema](01-MAPA-DO-SISTEMA.md). Em resumo: servidor NestJS no Render com reserva no Railway, base PostgreSQL única na Aiven com um esquema por empresa, sites na Cloudflare, ficheiros no R2 e instaladores no GitHub.

## 4 a 9. Problemas, vulnerabilidades, bugs, design e desempenho

A lista completa, com correção e reteste, está no [registo da missão](README.md#problemas-encontrados). Os principais:

| Gravidade | Problema | Antes | Depois |
|---|---|---|---|
| P0 | Kwanza e Loja em iPhones com iOS 11 a 14 | não abriam ou davam erro | abrem e mostram como instalar |
| P1 | Servidor levado a visitar endereços internos (SSRF) | 6 de 11 ataques passavam | 0 de 11 |
| P1 | Entrar só com e-mail e senha | procurava em 100 empresas | procura em todas |
| P1 | Backup sem as regras que protegem as faturas | faltavam no ficheiro | reposto e comparado, igual |
| P1 | Abrir a caixa com a internet em baixo | mais de 25 s | 0,4 s |
| P1 | Bibliotecas com avisos graves por tratar | 68 | 0 |
| P1 | Kwanza e Loja em rede 3G lenta | 7,6 s de ecrã branco | 0,1 s até ao logótipo |
| P1 | Fluxo de Caixa | vendas no dia anterior | no dia certo |
| P1 | Data na fatura em PDF tirada mais tarde | a de hoje | a da emissão |
| P2 | Registar 1 000 empresas | cerca de 10 min | 6 a 7 min |
| P3 | Páginas da Gestão com textos de pouco contraste | 123 de 123 | 3 de 123 |

**Pentest:** 100 provas, 0 falhas. **Permissões:** 626 chamadas a 313 rotas de escrita com cada perfil.

## 10. Simulação empresarial

1 000 empresas · 2 000 funcionários · 1 000 associados · 8 000 produtos · 1 000 fornecedores · 6 000 vendas · 1 000 devoluções · 1 000 anulações. As 17 provas passaram em duas corridas seguidas: stock, numeração fiscal, painel igual aos documentos, isolamento entre empresas e 1 000 caixas fechadas sem diferença.

## 11 e 12. Carga e limites

Máquina de 4 processadores e 16 GB, com as 1 000 empresas na base:

| Utilizadores | Pedidos/s | Vendas/s | Resposta p95 | Processador | Memória | Erros |
|---|---|---|---|---|---|---|
| 10 | 10 | 2,9 | 47 ms | 11 % | 615 MB | 0 % |
| 50 | 48 | 14,4 | 53 ms | 45 % | 615 MB | 0 % |
| 100 | 96 | 28,7 | 66 ms | 79 % | 650 MB | 0 % |
| 250 | 196 | 59,8 | 970 ms | 138 % | 613 MB | 0 % |
| 500 | 189 | 63,1 | 5,2 s | 136 % | 690 MB | 0 % |
| 1 000 | 218 | 73,4 | 12,7 s | 135 % | 772 MB | 0 % |

O limite é o processador de um só servidor, não a base: houve sempre 7 ou 8 ligações e nenhum bloqueio mortal. Cada empresa ocupa cerca de 5,5 MB mesmo vazia, por isso 1 000 empresas são 5,6 GB. **O Render gratuito é mais fraco do que esta máquina: a capacidade real é menor e não foi medida, para não sobrecarregar a produção.**

## 13. Sem internet

- Motor offline: 32 testes certos. Memória do aparelho separada por empresa.
- «Visual · offline», 15 provas certas: 5 vendas com a rede cortada (cerca de 0,1 s cada), reabertura sem rede em 0,4 s com as vendas guardadas, e 6 vendas enviadas em 5,5 s quando a ligação volta. Uma resposta do servidor foi perdida de propósito e nenhuma fatura se repetiu; valores e stock iguais aos da caixa.
- Vender sem internet é das apps instaladas. No navegador a caixa precisa de ligação.

## 14. Documentos fiscais

28 provas certas: faturas que não se apagam nem alteram, cadeia de assinatura, 2.ª via com os dados da emissão e SAF-T aceite pelo esquema oficial `SAFTAO1.01_01`. **Isto não é certificação:** a validação do programa cabe à AGT, e o próprio relatório do sistema avisa quando faltam o NIF do produtor ou o número de validação.

## 15. Melhorias feitas

PRs #462 a #486. Além das correções acima: 60 clientes a enviar GPS ao mesmo tempo sem misturar pontos; ecrã do cliente legível em 8 tamanhos; telefone da conta na encomenda; instaladores 3.5.763.

## 16. Funcionalidades novas

O sistema já tem alertas inteligentes, deteção de comportamentos anormais, previsão de stock e de tesouraria, fidelização, comissões, várias lojas e armazéns. Nada foi acrescentado só para aumentar a lista.

**Feita a pedido: previsão do mês.** No cartão «Faturação Mensal», soma o que já se vendeu ao que é normal vender nos dias que faltam, olhando para as últimas 8 semanas e para cada dia da semana. Com menos de 14 dias de vendas não mostra nenhum número: diz quantos dias faltam. Cada gerente vê só a sua loja.

Propostas, por ordem:

| Proposta | Problema que resolve | Benefício | Complexidade | Depende de | Risco | Prioridade |
|---|---|---|---|---|---|---|
| App do Kwanza na App Store | No iPhone instalar exige 3 toques | 1 toque | Média | conta Apple (99 USD/ano) | Revisão da Apple | Alta |
| Vários processos do servidor | Lento acima de 250 utilizadores | Mais empresas por servidor | Média | servidor pago | Avisos em tempo real têm de passar entre processos | Média |
| API pública documentada | Clientes com contabilidade própria copiam dados à mão | Vender a empresas maiores | Alta | chaves e limites por empresa | Segurança | Média |

## 17. Testes aprovados

718 testes de programa · 531 provas do laboratório · 144 de instalação em 6 navegadores · 21 do ecrã do cliente · 15 da caixa sem internet · 21 do ecrã duplo em Windows com a app publicada · 382 páginas fotografadas sem falhas graves.

## 18. Testes reprovados

- **Em aberto:** nenhum.
- **Reprovaram durante a missão e foram corrigidos:** 1 000 empresas (a base de testes caía depois do registo), instalação no Safari (toque perdido ao abrir), ecrã do cliente (sinal × demasiado pequeno).
- A verificação `review` do GitHub falha sempre por limite da conta. Não é um teste do sistema.

## 19. Riscos que continuam

1. Uma só base de dados: se a Aiven parar, a nuvem pára. As caixas instaladas continuam a vender.
2. Electron 33, a base da app Windows, tem avisos de segurança. Atualização planeada até 28/02/2027.
3. O código está público no GitHub, incluindo os relatórios de segurança.
4. Avisos em tempo real não passam entre o Render e o Railway. Só se nota durante uma troca.
5. O mapa da equipa continua a mostrar o último ponto de encomendas já entregues. O cliente deixa de ser seguido, mas o ponto fica visível.
6. Não foi testado em aparelhos físicos: iPhone, impressora e PC tátil da loja. No simulador da Apple, com iOS 18 e iOS 26, o Kwanza e a Loja instalam-se com um só ícone e abrem com conteúdo.

## 20. Próxima fase

1. Provar num iPhone e no PC tátil da loja.
2. Decidir a conta Apple, o repositório privado e o servidor pago.
3. Atualizar o Electron.

## Evidências

[Painel do laboratório](painel/index.html) · workflows «Qualidade», «Laboratório», «Mundo LPS», «Percurso visual», «Instalar em todos os navegadores», «Windows — testar app publicada» no separador Actions, com fotografias e registos.
