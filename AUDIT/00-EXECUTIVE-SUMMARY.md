# 00 — Resumo executivo (auditoria dinâmica, 2026-12-06)

**Âmbito desta fase:** testes DINÂMICOS (Fases C, E, F) da API `apps/api` contra uma BD PostgreSQL 16 de teste, com 2 empresas fictícias, todos os papéis e um SUPER_ADMIN de teste. Produção nunca foi tocada; sem credenciais reais; sem operações financeiras reais.

## Veredicto
O núcleo fiscal e financeiro é **sólido**: motor de faturação exato ao cêntimo (20 000 faturas aleatórias contra um oráculo decimal independente, 0 divergências), numeração fiscal contígua com 120 vendas em paralelo, cadeia de hash íntegra, imutabilidade das faturas na BD, isolamento entre empresas sem falhas (28/28), matriz RBAC sem escaladas (671 rotas, 2 614 chamadas), stock correto em venda/devolução/anulação/transferência e na corrida pelo último artigo.

Foram **confirmados 6 bugs relevantes**, 5 já corrigidos em PR com regressão aprovada:

| ID | Sev. | Resumo | Estado |
|---|---|---|---|
| AUD-001 | P1 | Caixa com rede vendia com 99,99 % de desconto sem PIN dizendo `offline:true` | PR [#362](https://github.com/ma134-579006/ndombaxiSystem/pull/362) |
| AUD-002 | P1 | `offline:true` também dispensa turno aberto e stock (venda de 79 M Kz sem turno, stock −99 937) | **BLOQUEADO — decisão do dono** |
| AUD-003 | P2 | Gerente de uma loja retirava/abatia/contava stock de outra (`/inventory/*`) | PR [#363](https://github.com/ma134-579006/ndombaxiSystem/pull/363) |
| AUD-004 | P2 | Rota pública da encomenda expunha email, telefone, NIF e GPS do cliente | PR [#364](https://github.com/ma134-579006/ndombaxiSystem/pull/364) |
| AUD-005 | P2 | Lucro por dia/produto ignorava devoluções parciais | PR [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |
| AUD-006 | P3 | Período dos lucros em UTC e não hora de Luanda | PR [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |

Mais 7 achados P3/P4 (ver `12-BUG-REGISTER.md`). Resultado global: **135/147 → 143/146** verificações (os 3 restantes são AUD-002 e um P4).

## Decisões pedidas ao dono
1. **AUD-002** — como provar que uma venda foi feita sem rede (recibo assinado pelo posto recomendado).
2. **AUD-007** — o custo/margem deve ser visível a ATTENDANT/CASHIER?
3. Aprovar e integrar #362–#365; #362 publica nova versão da Caixa (atualização obrigatória automática).
