# 00 — Resumo executivo (auditoria dinâmica, 2026-12-06)

**Âmbito desta fase:** testes DINÂMICOS (Fases C, E, F) da API `apps/api` contra uma BD PostgreSQL 16 de teste, com 2 empresas fictícias, todos os papéis e um SUPER_ADMIN de teste. Produção nunca foi tocada; sem credenciais reais; sem operações financeiras reais.

## Veredicto
O núcleo fiscal e financeiro é **sólido**: motor de faturação exato ao cêntimo (20 000 faturas aleatórias contra um oráculo decimal independente, 0 divergências), numeração fiscal contígua com 120 vendas em paralelo, cadeia de hash íntegra, imutabilidade das faturas na BD, isolamento entre empresas sem falhas (28/28), matriz RBAC sem escaladas (671 rotas, 2 614 chamadas), stock correto em venda/devolução/anulação/transferência e na corrida pelo último artigo.

Foram **confirmados 6 bugs relevantes**. Todos estão corrigidos em PR, com regressão aprovada:

| ID | Sev. | Resumo | Estado |
|---|---|---|---|
| AUD-001 | P1 | Caixa com rede vendia com 99,99 % de desconto sem PIN dizendo `offline:true` | PR [#362](https://github.com/ma134-579006/ndombaxiSystem/pull/362) |
| AUD-002 | P1 | `offline:true` também dispensava turno aberto e stock (venda de 79 M Kz sem turno, stock −99 937), sem rasto | PR [#366](https://github.com/ma134-579006/ndombaxiSystem/pull/366): a venda não é recusada (regra do dono), mas fica na auditoria e aparece como alerta ao gerente |
| AUD-003 | P2 | Gerente de uma loja retirava/abatia/contava stock de outra (`/inventory/*`) | PR [#363](https://github.com/ma134-579006/ndombaxiSystem/pull/363) |
| AUD-004 | P2 | Rota pública da encomenda expunha email, telefone, NIF e GPS do cliente | PR [#364](https://github.com/ma134-579006/ndombaxiSystem/pull/364) |
| AUD-005 | P2 | Lucro por dia/produto ignorava devoluções parciais | PR [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |
| AUD-006 | P3 | Período dos lucros em UTC e não hora de Luanda | PR [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |

P3/P4:
- AUD-007, 008, 010 e 011 estão corrigidos em PR [#367](https://github.com/ma134-579006/ndombaxiSystem/pull/367);
- AUD-013 está corrigido em #366;
- AUD-012 não é bug (tolerância de numerário);
- **AUD-009 fica BLOQUEADO**: mexe no login offline das apps.

Resultado global (BD nova, todos os PRs juntos): **135/147 → 153/153** verificações; jest 466/466.

## Decisões pedidas ao dono
1. Aprovar e integrar #362–#367. #362 publica uma versão nova da Caixa (atualização obrigatória automática; confirmar `/downloads/latest` nas 7 plataformas). #363–#367 só mudam a API.
2. **AUD-009:** PIN offline mais longo ou outro verificador. Obriga a lançar versões novas das apps.
3. **AUD-002, evolução:** recibo offline assinado no aparelho, para *provar* que a venda foi feita sem rede. Hoje a fraude é detetada e alertada, mas não impedida.
