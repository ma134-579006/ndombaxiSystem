# 14 — Correções e PRs

Regra seguida: uma correção mínima por tema, num branch `audit/<tema>` a partir de `main`, com teste de regressão unitário + verificação dinâmica (antes FAIL → depois PASS em BD nova). **Todos integrados em `main` em 2026-12-06** (pedido do dono), pela ordem #362 → #368, depois de tratar os reparos da revisão automática (ver `12`).

| PR | Branch | Bugs | Ficheiros | Regressão |
|---|---|---|---|---|
| [#362](https://github.com/ma134-579006/ndombaxiSystem/pull/362) | `audit/desconto-offline` | AUD-001 (P1) | `apps/api/src/pos/discount-approval-token.ts` (novo), `discount-guard.service(.spec).ts`, `dto/emit-invoice.dto.ts`, `pos.controller.ts`; `apps/pos/src/{api/client.ts, api/types.ts, components/DiscountModal.tsx, offline/db.ts, offline/sync.ts, pages/PosPage.tsx}` | jest 453/453; E-POS-09, 21, 22, 23 |
| [#363](https://github.com/ma134-579006/ndombaxiSystem/pull/363) | `audit/transferencia-loja` | AUD-003 (P2) | `auth/store-scope(.spec).ts`, `cashbox/cashbox.controller.ts`, `erp/erp.controller.ts` | jest 454/454; C-TR-04 |
| [#364](https://github.com/ma134-579006/ndombaxiSystem/pull/364) | `audit/encomenda-publica-pii` | AUD-004 (P2) | `ecommerce/storefront.controller.ts`, `storefront-track-pii.spec.ts` | jest 452/452; E-WEB-11 |
| [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) | `audit/relatorios-lucro` | AUD-005 (P2), AUD-006 (P3) | `profit/profit.service.ts`, `profit-range.spec.ts` | jest 454/454; C-REL-SERIE, PRODUTO, TZ |
| [#366](https://github.com/ma134-579006/ndombaxiSystem/pull/366) | `audit/offline-turno-stock` | AUD-002 (P1), AUD-013 (P3) | `pos/invoice.service.ts`, `cashbox/alerts.service.ts`, `cashbox/alerts-offline.spec.ts` | jest 453/453; E-POS-10b, 10c, 12b |
| [#367](https://github.com/ma134-579006/ndombaxiSystem/pull/367) | `audit/p3-p4` | AUD-007, AUD-008 (P3), AUD-010, AUD-011 (P4) | `pos/product-visibility(.spec).ts`, `pos/pos.controller.ts`, `common/idempotency.interceptor.ts`, `common/idempotency-binding.spec.ts`, `prisma/tenant_migrations.sql`, `pos/invoice.service.ts` | jest 455/455; P3-007-*, P3-008-*, F-IMU-09, E-LOJA-01b |
| [#368](https://github.com/ma134-579006/ndombaxiSystem/pull/368) | `audit/pin-offline` | AUD-009 (P3) | `auth/auth.service.ts`, `auth/offline-bundle-scope.spec.ts` | jest 455/455 |

Os seis branches juntam-se sem conflitos (merge local `d21c578f`: jest 466/466, dinâmica **153/153**).

**Finais de linha:** as primeiras versões de #362, #364 e #365 convertiam ficheiros CRLF para LF, e o diff parecia reescrever ficheiros inteiros. Cada branch tem agora um commit «repor finais de linha CRLF originais», e o diff mostra só as alterações reais.

## Notas para a entrega
- **#362 muda a Caixa (POS):** sai nova versão das apps — pela regra permanente de atualização automática, as versões anteriores ficam bloqueadas. Antes de dar a entrega por concluída, confirmar `GET /downloads/latest?platform=<p>` nas 7 plataformas (sha256 + fileSize), como manda o `CLAUDE.md`.
- **#362, comportamento novo:** uma venda já em fila numa versão antiga com desconto manual de **caixa** sem token passa a ficar em «erro, rever» na Caixa (não há forma de provar a aprovação). Supervisores/gerentes não são afetados.

- **#366 e #367 só mudam a API** — não sai versão nova das apps por causa deles.

## Integração (2026-12-06)
- `main` = merge local testado `a2a85f87` (diff vazio fora de `AUDIT/`); jest 476/476; dinâmica **153/153** (`evidence/depois3/`).
- API publicada pela Railway (último merge `4ef467eb`: sucesso). Os deploys cancelados são os substituídos pelo seguinte, no próprio workflow.
- **Apps — versão 3.5.296 lançada** (2026-12-06, commit `4ef467eb`): Windows, Windows 7/8 e Android LPS Vendas (as que incluem a Caixa). Os builds terminaram com sucesso, e cada instalador está `uploaded` no GitHub com SHA-256 e tamanho. Loja e Kwanza não mudaram (3.5.273). **Confirmado em produção (2026-12-07, só leitura):** `GET /downloads/latest` devolve, em todas as plataformas, `sha256`, `fileSize` igual ao GitHub e versão obrigatória — windows, windows7 e windows7-32 em 3.5.296; android em 3.5.296; android-loja, android-kwanza e windows-kwanza em 3.5.273. O iOS não tem release. Antes, os builds eram manuais (`workflow_dispatch`) e não arrancavam com o merge. A Caixa atual continua compatível: envia aprovações sem `maxRate`, e o token fica sem limite de taxa mas de uso único. Quando se lançar a Caixa nova (com a taxa no token), confirmar `/downloads/latest` nas 7 plataformas (sha256 + fileSize).

## Sem PR (com motivo)
- **AUD-012 (P4):** não é bug — tolerância de numerário < 1 Kz.
- **AUD-002, evolução:** recibo offline assinado no aparelho — decisão do dono: ficar no alerta (#366).
