# 12 — Registo de bugs da auditoria dinâmica

Estados: **CONFIRMADO** (reproduzido) · **PROVÁVEL** (código indica, sem prova dinâmica completa) · **NÃO VERIFICADO** · **CORRIGIDO** (correção em PR) · **REGRESSÃO APROVADA** (teste falhava antes e passa depois, em BD nova) · **BLOQUEADO** (precisa de decisão do dono).

Severidade: P0 perda/fraude grave e imediata · P1 fraude/erro financeiro ou fiscal explorável · P2 fuga de dados / erro de gestão relevante · P3 menor · P4 cosmético/defesa em profundidade.

Ambiente: API local (`main` @ `440fced7`) contra PostgreSQL 16 de teste, empresas fictícias `*.qa.test`. Produção nunca foi tocada (`qa/lib.mjs` recusa qualquer anfitrião que não seja localhost).

| ID | Sev. | Área | Título | Estado | PR |
|----|------|------|--------|--------|----|
| AUD-001 | P1 | POS / descontos | `offline:true` dispensava a aprovação do desconto manual (99,99 % sem PIN) | CORRIGIDO · REGRESSÃO APROVADA | [#362](https://github.com/ma134-579006/ndombaxiSystem/pull/362) |
| AUD-002 | P1 | POS / caixa+stock | `offline:true` (vindo do cliente) também dispensa turno aberto e controlo de stock | CORRIGIDO (deteção: auditoria + alerta ao gerente) · REGRESSÃO APROVADA — prova criptográfica fica como evolução | [#366](https://github.com/ma134-579006/ndombaxiSystem/pull/366) |
| AUD-003 | P2 | Stock multi-loja | Gerente de loja transferia/abatia/contava stock de OUTRA loja (`/inventory/*`) | CORRIGIDO · REGRESSÃO APROVADA | [#363](https://github.com/ma134-579006/ndombaxiSystem/pull/363) |
| AUD-004 | P2 | Loja online / RGPD | Acompanhamento público da encomenda expunha email, telefone, NIF e GPS do cliente | CORRIGIDO · REGRESSÃO APROVADA | [#364](https://github.com/ma134-579006/ndombaxiSystem/pull/364) |
| AUD-005 | P2 | Relatórios | `/profit/series` e `/profit/by-product` não descontavam devoluções parciais | CORRIGIDO · REGRESSÃO APROVADA | [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |
| AUD-006 | P3 | Relatórios | Período dos lucros no fuso do servidor (UTC) e não de Luanda | CORRIGIDO · REGRESSÃO APROVADA | [#365](https://github.com/ma134-579006/ndombaxiSystem/pull/365) |
| AUD-007 | P3 | Permissões | ATTENDANT/CASHIER liam `cost_price` (margens) em `GET /pos/products` e `/pos/products/changes` (`/erp/stock` não traz custo — corrigido o registo) | CORRIGIDO · REGRESSÃO APROVADA | [#367](https://github.com/ma134-579006/ndombaxiSystem/pull/367) |
| AUD-008 | P3 | Idempotência | Resposta guardada por `X-Client-Op-Id` não estava ligada à operação (método/rota) | CORRIGIDO · REGRESSÃO APROVADA | [#367](https://github.com/ma134-579006/ndombaxiSystem/pull/367) |
| AUD-009 | P3 | Offline | `/auth/offline-credentials` dava a um caixa os verificadores PBKDF2 dos PINs dos colegas de nível igual (PIN de 6 dígitos parte-se offline) | CORRIGIDO (só o próprio verificador; decisão do dono) | [#368](https://github.com/ma134-579006/ndombaxiSystem/pull/368) |
| AUD-010 | P4 | Fiscal / BD | `signature_key_version` (e `fiscal_engine`) de fatura emitida podiam ser alterados (fora da regra `fiscal_no_update_invoices`) | CORRIGIDO · REGRESSÃO APROVADA | [#367](https://github.com/ma134-579006/ndombaxiSystem/pull/367) |
| AUD-011 | P4 | API | Venda de outra loja: `GET /pos/invoices/:id` respondia 400 «Documento não encontrado» em vez de 404 | CORRIGIDO · REGRESSÃO APROVADA | [#367](https://github.com/ma134-579006/ndombaxiSystem/pull/367) |
| AUD-012 | P4 | Caixa | Valor entregue aceite até 1 Kz abaixo do total (`tendered < total − 1`) | NÃO É BUG — tolerância de numerário (não há moedas de cêntimos); sem alteração | — |
| AUD-013 | P3 | Caixa offline | Venda `offline:true` gravava `changeGiven` tal como vinha (sem recálculo) | CORRIGIDO · REGRESSÃO APROVADA | [#366](https://github.com/ma134-579006/ndombaxiSystem/pull/366) |

---

## AUD-001 — P1 — desconto manual sem aprovação com `offline:true`
- **Reprodução:** caixa com rede → `POST /pos/invoices {lines:[{productCode, quantity:1, discountRate:0.9999}], offline:true, clientOpId:<uuid>}` → **201**, `FT A2026/0011` de **0,07 Kz** (artigo de 1 559 Kz). Auditoria grava `MANUAL_DISCOUNT_UNVERIFIED`. Sem `offline` → 403. Evidência: `evidence/antes/e-pos-manipulacao.json` (E-POS-09, E-POS-20).
- **Causa raiz:** `apps/api/src/pos/discount-guard.service.ts` aceitava qualquer desconto com `opts.offline`; a flag vem do cliente e o controlador só exige um `clientOpId` (que o atacante inventa).
- **Correção:** token de aprovação assinado (HMAC) emitido por `POST /pos/discount/approve`, ligado ao caixa e à empresa (7 dias); a Caixa guarda-o na venda em fila; sem token → 403 + `MANUAL_DISCOUNT_REJECTED`.
- **Regressão:** `discount-guard.service.spec.ts` (3 novos) + E-POS-09/21/22/23 → PASS em `evidence/depois/`.

## AUD-002 — P1 — `offline:true` dispensa turno e stock
- **Reprodução:** `caixa7` **sem turno aberto** → venda normal 409 (correto); com `offline:true` + `clientOpId` → **201** venda de **79 002 000 Kz** de 100 000 unidades; stock da loja **63 → −99 937**. A venda não entra em nenhum turno (o fecho de caixa não a vê) e nada avisava o gerente. E-POS-10b/10c.
- **Causa raiz:** o desenho «a venda offline já aconteceu, não se recusa» confia numa flag do cliente. O servidor não distingue uma venda realmente feita sem rede de uma feita com rede.
- **Correção (#366):** mantém-se a regra do dono (venda offline nunca é recusada), mas nada passa sem rasto:
  - `emit()` grava na auditoria `OFFLINE_SALE_NO_SHIFT` quando o operador não tem turno aberto (os turnos abertos sem rede sobem antes das vendas, por isso uma venda offline legítima tem turno);
  - grava `OFFLINE_NEGATIVE_STOCK` com as linhas cujo stock ficou negativo por causa da venda;
  - `/alerts` mostra ambos ao gerente como «perigo» (por operador, 7 dias).
- **Regressão:** `cashbox/alerts-offline.spec.ts`; E-POS-10b/10c passam a exigir «recusada OU auditada e em /alerts» → PASS (`evidence/depois2/`: auditoria `FT A2026/0011` e alertas «Vendas offline sem turno: QA caixa7», «Stock negativo por venda offline: QA caixa7»).
- **Evolução (decisão do dono: não fazer agora):** recibo offline assinado no aparelho (chave por posto em `/devices`) para o servidor *provar* que a venda foi feita sem rede. Muda o protocolo das apps e o fluxo de lançamento, por isso fica para decisão própria.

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
- **AUD-007 (#367):** `GET /pos/products` e `/pos/products/changes` (sem `@Roles`) davam `cost_price` a qualquer autenticado. Agora `pos/product-visibility.ts` tira-o abaixo de SHIFT_SUPERVISOR (o supervisor mantém-no porque o painel o usa em stock e produção). A Caixa guardava o campo, mas nenhum ecrã o usa. `/erp/stock` não devolve custo (o registo inicial estava errado). Regressão: P3-007-*.
- **AUD-008 (#367):** a resposta guardada só é devolvida ao reenvio da mesma operação (método + rota); o mesmo UUID noutra operação dá 409 e não executa. O utilizador **não** é comparado de propósito: a fila da Caixa reenvia com o token do aparelho quando a sessão do operador expira, e um 409 aí deixaria uma operação já feita presa em «erro». Regressão: P3-008-*.
- **AUD-009 (#368):** decisão do dono: o pacote offline leva só o verificador de quem o pede. Um colega continua a entrar sem rede onde já entrou com rede (cofre local); deixa de poder entrar sem rede num posto onde nunca entrou. As apps já ignoravam quem não vem no pacote: não foi preciso versão nova.
- **AUD-010 (#367):** `fiscal_no_update_invoices` redefinida no fim de `tenant_migrations.sql` com `signature_key_version` e `fiscal_engine` (nenhum fluxo os altera depois da emissão). Regressão: F-IMU-09.
- **AUD-011 (#367):** `getSaleDetail` → `NotFoundException` (404). Regressão: E-LOJA-01b.
- **AUD-012 (não é bug):** em Angola não há moedas de cêntimos. Um total de 452,58 Kz paga-se com 452 Kz, e o troco nunca é negativo (`max(0, …)`). A perda máxima é < 1 Kz por venda e é deliberada. Mantido.
- **AUD-013 (#366):** nas vendas offline o troco passa a ser sempre `tendered − total`, calculado pelo servidor. Regressão: E-POS-12b.

## Reparos da revisão automática (antes de integrar)
| PR | Reparo | Correção |
|---|---|---|
| #362 | Token de aprovação reutilizável e sem limite de taxa (uma aprovação de 5 % dava 99,99 % offline) | Token com `maxRate` e `jti`. O servidor aceita-o só até à taxa aprovada e numa única venda; o reenvio da mesma venda, pelo `clientOpId`, continua aceite. A Caixa envia a taxa e volta a pedir o PIN para um desconto maior. |
| #363 | `assertOwnStore` falhava em aberto (loja vazia / «ALL»); leituras de contagens e lotes sem filtro | Falha fechada; «ALL» só na entrada de stock; `GET counts`, `counts/:id` e `batches/expiring` filtrados pela loja |
| #364 | Lista de bloqueio sobre `SELECT *` | Lista de permissão (`publicOrderView`): só os campos do ecrã, sem morada nem colunas futuras |
| #365 | **Regressão:** despesas da véspera no lucro líquido (`::date` sobre timestamp UTC); ABC sem NC parciais; datas inválidas | Despesas por dia de Luanda; ABC desconta NC parciais; datas impossíveis caem no período padrão |
| #366 | Venda offline sem `cashierId` não ficava auditada | Auditada também sem operador |
