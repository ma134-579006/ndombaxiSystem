# 12 — Registo de bugs da auditoria dinâmica

Estados: **CONFIRMADO** (reproduzido) · **PROVÁVEL** (código indica, sem prova dinâmica completa) · **NÃO VERIFICADO** · **CORRIGIDO** (correção em PR) · **REGRESSÃO APROVADA** (teste falhava antes e passa depois, em BD nova) · **BLOQUEADO** (precisa de decisão do dono).

Severidade: P0 perda/fraude grave e imediata · P1 fraude/erro financeiro ou fiscal explorável · P2 fuga de dados / erro de gestão relevante · P3 menor · P4 cosmético/defesa em profundidade.

Ambiente: API local (`main` @ `440fced7`) contra PostgreSQL 16 de teste, empresas fictícias `*.qa.test`. Produção nunca foi tocada (`qa/lib.mjs` recusa qualquer anfitrião que não seja localhost).

| ID | Sev. | Área | Título | Estado | PR |
|----|------|------|--------|--------|----|
| AUD-001 | P1 | POS / descontos | `offline:true` dispensava a aprovação do desconto manual (99,99 % sem PIN) | CORRIGIDO · REGRESSÃO APROVADA | [#362](https://github.com/ma134-579006/ndombaxiSystem/pull/362) |
| AUD-002 | P1 | POS / caixa+stock | `offline:true` (vindo do cliente) também dispensa turno aberto e controlo de stock | CONFIRMADO · BLOQUEADO (decisão de arquitetura) | — |
| AUD-003 | P2 | Stock multi-loja | Gerente de loja transferia/abatia/contava stock de OUTRA loja (`/inventory/*`) | CORRIGIDO · REGRESSÃO APROVADA | [#363](https://github.com/ma134-579006/ndombaxiSystem/pull/363) |
| AUD-004 | P2 | Loja online / RGPD | Acompanhamento público da encomenda expunha email, telefone, NIF e GPS do cliente | CORRIGIDO · REGRESSÃO APROVADA | [#364](https://github.com/ma134-579006/ndombaxiSystem/pull/364) |
| AUD-005 | P2 | Relatórios | `/profit/series` e `/profit/by-product` não descontavam devoluções parciais | CORRIGIDO · REGRESSÃO APROVADA | [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |
| AUD-006 | P3 | Relatórios | Período dos lucros no fuso do servidor (UTC) e não de Luanda | CORRIGIDO · REGRESSÃO APROVADA | [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |
| AUD-007 | P3 | Permissões | ATTENDANT (só consulta) lê `cost_price` (margens) em `GET /pos/products` e `/erp/stock` | CONFIRMADO (decisão de produto) | — |
| AUD-008 | P3 | Idempotência | Resposta guardada por `X-Client-Op-Id` não está ligada ao utilizador nem à rota | PROVÁVEL | — |
| AUD-009 | P3 | Offline | `/auth/offline-credentials` dá a um caixa os verificadores PBKDF2 dos PINs dos colegas de nível igual (PIN de 6 dígitos parte-se offline) | CONFIRMADO (compromisso conhecido) | — |
| AUD-010 | P4 | Fiscal / BD | `signature_key_version` de fatura emitida pode ser alterada (fora da regra `fiscal_no_update_invoices`) | CONFIRMADO | — |
| AUD-011 | P4 | API | Venda de outra loja: `GET /pos/invoices/:id` responde 400 «Documento não encontrado» em vez de 404 | CONFIRMADO | — |
| AUD-012 | P4 | Caixa | Valor entregue aceite até 1 Kz abaixo do total (`tendered < total − 1`) | CONFIRMADO (tolerância deliberada?) | — |
| AUD-013 | P3 | Caixa offline | Venda `offline:true` grava `tendered`/`changeGiven` tal como vieram (sem recálculo) | PROVÁVEL | — |

---

## AUD-001 — P1 — desconto manual sem aprovação com `offline:true`
- **Reprodução:** caixa com rede → `POST /pos/invoices {lines:[{productCode, quantity:1, discountRate:0.9999}], offline:true, clientOpId:<uuid>}` → **201**, `FT A2026/0011` de **0,07 Kz** (artigo de 1 559 Kz). Auditoria grava `MANUAL_DISCOUNT_UNVERIFIED`. Sem `offline` → 403. Evidência: `evidence/antes/e-pos-manipulacao.json` (E-POS-09, E-POS-20).
- **Causa raiz:** `apps/api/src/pos/discount-guard.service.ts` aceitava qualquer desconto com `opts.offline`; a flag vem do cliente e o controlador só exige um `clientOpId` (que o atacante inventa).
- **Correção:** token de aprovação assinado (HMAC) emitido por `POST /pos/discount/approve`, ligado ao caixa e à empresa (7 dias); a Caixa guarda-o na venda em fila; sem token → 403 + `MANUAL_DISCOUNT_REJECTED`.
- **Regressão:** `discount-guard.service.spec.ts` (3 novos) + E-POS-09/21/22/23 → PASS em `evidence/depois/`.

## AUD-002 — P1 — `offline:true` dispensa turno e stock (BLOQUEADO)
- **Reprodução:** `caixa7` **sem turno aberto** → venda normal 409 (correto); com `offline:true` + `clientOpId` → **201** venda de **79 002 000 Kz** de 100 000 unidades; stock da loja **63 → −99 937**. A venda não entra em nenhum turno (o fecho de caixa não a vê). E-POS-10b/10c.
- **Causa raiz:** o desenho «a venda offline já aconteceu, não se recusa» confia numa flag do cliente. O servidor não distingue uma venda realmente feita sem rede de uma feita com rede.
- **Porque está BLOQUEADO:** qualquer correção muda o contrato offline (regra do dono: vendas offline nunca ficam presas). Opções para decisão:
  1. Recibo offline **assinado no aparelho** (chave por posto registada em `/devices`), com hora local; o servidor aceita o «modo offline» só com assinatura válida.
  2. Aceitar a venda mas, sem turno no servidor, criar/atribuir um turno «offline» e gerar **alerta** ao gerente; limitar quantidade por linha (ex.: ≤ stock + N) com revisão manual acima disso.
  3. Só aceitar `offline:true` de utilizadores cuja última atividade com rede seja anterior à hora da venda (exige `createdAt` assinado — volta ao 1).
- **Recomendação:** opção 1 + alerta da opção 2.

## AUD-003 — P2 — stock de outra loja pelo `/inventory/*`
- **Reprodução:** gerente SUP1 → `POST /inventory/transfer {from: SUP2, to: SUP1, qty 3}` → 201 `TRF/2026/0002`, SUP2 86→83; `write-off` e `counts` com SUP2 → 201. C-TR-04.
- **Causa raiz:** `assertOwnStore` só existia em `erp.controller.ts`.
- **Correção:** helper partilhado em `auth/store-scope.ts`, aplicado a write-off, transfer, counts (criar/contar/fechar) e batches.

## AUD-004 — P2 — dados pessoais na rota pública da encomenda
- **Reprodução:** `GET /store/<empresa>/orders/<id>` sem sessão → 200 com `customer_email, customer_phone, customer_tax_id, geo_lat, geo_lng, admin_seen_at, affiliate_code`. E-WEB-11.
- **Correção:** `PRIVATE_ORDER_FIELDS` removidos da resposta pública (o ecrã `Track.tsx` não os usa).
- **Nota:** a rota continua a ser um «link-capacidade» (UUID v4). A fatura (`/orders/:id/invoice`) também é pública depois de confirmada — decisão de produto, registada.

## AUD-005 — P2 — lucros por série/produto sem devoluções parciais
- **Reprodução (BD nova):** resumo 27 919,25; Σ série = Σ por produto = 29 204,25; diferença = NC parciais 1 285,00. C-REL-SERIE/PRODUTO.
- **Correção:** série e por-produto somam FT/FS e subtraem NC parciais (mesma regra do resumo).

## AUD-006 — P3 — fuso dos relatórios
- **Reprodução:** fatura sintética (série `ZTZ`, hash válido) às 00:30 de Luanda → não entra no dia em `/profit/summary?from=hoje&to=hoje` (API 27 919,25 vs oráculo 27 920,25). C-REL-TZ.
- **Correção:** `range()` em dias de Africa/Luanda; buckets da série `AT TIME ZONE 'Africa/Luanda'`.

## AUD-007 … AUD-013 — menores
- **AUD-007:** `GET /pos/products` (sem `@Roles`) devolve `cost_price` a qualquer autenticado. Se o custo for confidencial, filtrar abaixo de STORE_MANAGER.
- **AUD-008:** `IdempotencyInterceptor` devolve `result` guardado para o mesmo `op_id` no mesmo tenant sem comparar `user_id`/URL. Exige conhecer um UUID de outro utilizador — baixo risco; corrigir comparando `user_id` e `local_id` (URL).
- **AUD-009:** já mitigado (só papéis iguais ou inferiores, mesma loja). Risco residual: caixa parte o PIN de outro caixa e vende em nome dele. Mitigação: subir iterações/Argon2 no bundle ou PINs de 8 dígitos.
- **AUD-010:** acrescentar `signature_key_version` (e `fiscal_engine`) à regra `fiscal_no_update_invoices` em `tenant_migrations.sql`.
- **AUD-011:** `getSaleDetail` usa `BadRequestException` para «não encontrado».
- **AUD-012:** confirmar se a tolerância de 1 Kz é intencional (arredondamento de numerário).
- **AUD-013:** recalcular o troco também nas vendas offline (o valor do turno não é afetado — só a linha do movimento).
