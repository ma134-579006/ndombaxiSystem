# 13 — Evidência de testes (antes / depois)

Duas corridas completas e reprodutíveis, cada uma numa **BD PostgreSQL 16 nova** (`AUDIT/scripts/run-all.sh <etiqueta>`): schema `prisma db push`, seed de planos e super admin, API compilada a partir do commit indicado, `qa/seed-empresa.mjs 60 30` (2 empresas, 8 lojas, 21 utilizadores, 60 produtos, 30 clientes, 420 entradas de stock), depois os 9 scripts por ordem. Os JSON com cada verificação e a evidência estão em `AUDIT/evidence/antes/` e `AUDIT/evidence/depois/`.

| Script | antes (`main` 440fced7) | depois (main + #362–#365, 51d9d88a) | depois2 (main + #362–#367, d21c578f) |
|---|---|---|---|
| e-rbac-matriz (671 rotas, 2 614 chamadas) | 5/5 | 5/5 | 5/5 |
| e-idor-tenants | 28/28 | 28/28 | 28/28 |
| e-idor-lojas | 6/6 | 6/6 | **7/7** (+E-LOJA-01b 404) |
| e-checkout-loja | 11/12 (E-WEB-11) | **12/12** | 12/12 |
| c-matematica-faturas (+20 000 aleatórias) | 23/23 | 23/23 | 23/23 |
| c-caixa-stock | 15/16 (C-TR-04) | **16/16** | 16/16 |
| c-relatorios | 8/11 (SERIE, PRODUTO, TZ) | **11/11** | 11/11 |
| e-pos-manipulacao | 23/27 (E-POS-09, 10b, 10c, 20) | 24/26 (10b, 10c = AUD-002) | **27/27** (+12b) |
| e-pos-aud001-regressao | 1/3 | **3/3** | 3/3 |
| e-p3p4-regressao (AUD-007/008) | — | — | **5/5** |
| f-integridade | 15/16 (F-IMU-09) | 15/16 (F-IMU-09 = AUD-010) | **16/16** |
| **Total** | **135/147** | **143/146** | **153/153** |

`depois3` (= `main` integrada, a2a85f87, com os reparos da revisão e #368): **153/153**, igual a `depois2` em todos os scripts.

Em `depois2`, E-POS-10b/10c verificam a nova regra: venda offline recusada OU registada na auditoria e mostrada em `/alerts`.

(E-POS-20 só existe quando o ataque AUD-001 resulta; por isso o total de verificações muda.)

## Testes unitários (jest, `apps/api`)
| Branch | Resultado |
|---|---|
| `main` | 451/451 |
| `audit/desconto-offline` (#362) | 453/453 — `discount-guard.service.spec.ts` (+2 líquidos: token válido; token de outro caixa/empresa/adulterado; offline sem token recusado) |
| `audit/transferencia-loja` (#363) | 454/454 — `auth/store-scope.spec.ts` |
| `audit/encomenda-publica-pii` (#364) | 452/452 — `ecommerce/storefront-track-pii.spec.ts` |
| `audit/relatorios-lucro` (#365) | 454/454 — `profit/profit-range.spec.ts` |
| `audit/offline-turno-stock` (#366) | 453/453 — `cashbox/alerts-offline.spec.ts` |
| `audit/p3-p4` (#367) | 455/455 — `pos/product-visibility.spec.ts`, `common/idempotency-binding.spec.ts` |
| todos juntos (d21c578f) | 466/466 |
| `main` integrada (a2a85f87, + revisão + #368) | 476/476 |

Typecheck: `tsc --noEmit` limpo em `apps/api` (todos os branches) e em `apps/pos` (#362).

## Como reproduzir
```bash
pg_ctlcluster 16 main start
```
```bash
su postgres -c "psql -c \"create user nexus with superuser password 'nexus_qa'\""
```
```bash
pnpm install --frozen-lockfile && for p in types agt-xml replication; do (cd packages/$p && pnpm build); done
```
```bash
AUDIT/scripts/run-all.sh antes
```
