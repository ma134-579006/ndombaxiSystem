# 14 — Correções e PRs

Regra seguida: uma correção mínima por tema, num branch `audit/<tema>` a partir de `main`, com teste de regressão unitário + verificação dinâmica (antes FAIL → depois PASS em BD nova). Nada foi integrado em `main` — os PRs aguardam revisão.

| PR | Branch | Bugs | Ficheiros | Regressão |
|---|---|---|---|---|
| [#362](https://github.com/ma134-579006/ndombaxiSystem/pull/362) | `audit/desconto-offline` | AUD-001 (P1) | `apps/api/src/pos/discount-approval-token.ts` (novo), `discount-guard.service(.spec).ts`, `dto/emit-invoice.dto.ts`, `pos.controller.ts`; `apps/pos/src/{api/client.ts, api/types.ts, components/DiscountModal.tsx, offline/db.ts, offline/sync.ts, pages/PosPage.tsx}` | jest 453/453; E-POS-09, 21, 22, 23 |
| [#363](https://github.com/ma134-579006/ndombaxiSystem/pull/363) | `audit/transferencia-loja` | AUD-003 (P2) | `auth/store-scope(.spec).ts`, `cashbox/cashbox.controller.ts`, `erp/erp.controller.ts` | jest 454/454; C-TR-04 |
| [#364](https://github.com/ma134-579006/ndombaxiSystem/pull/364) | `audit/encomenda-publica-pii` | AUD-004 (P2) | `ecommerce/storefront.controller.ts`, `storefront-track-pii.spec.ts` | jest 452/452; E-WEB-11 |
| [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) | `audit/relatorios-lucro` | AUD-005 (P2), AUD-006 (P3) | `profit/profit.service.ts`, `profit-range.spec.ts` | jest 454/454; C-REL-SERIE, PRODUTO, TZ |

Os quatro branches juntam-se sem conflitos (verificado com um merge local).

## Notas para a entrega
- **#362 muda a Caixa (POS):** sai nova versão das apps — pela regra permanente de atualização automática, as versões anteriores ficam bloqueadas. Antes de dar a entrega por concluída, confirmar `GET /downloads/latest?platform=<p>` nas 7 plataformas (sha256 + fileSize), como manda o `CLAUDE.md`.
- **#362, comportamento novo:** uma venda já em fila numa versão antiga com desconto manual de **caixa** sem token passa a ficar em «erro, rever» na Caixa (não há forma de provar a aprovação). Supervisores/gerentes não são afetados.

## Por corrigir (sem PR)
- **AUD-002 (P1, BLOQUEADO):** `offline:true` dispensa turno e stock — precisa de decisão de arquitetura (ver opções em `12-BUG-REGISTER.md`).
- **AUD-007 … AUD-013 (P3/P4):** descritos no registo, com a correção proposta; nenhum é explorável para fraude sem condições adicionais.
