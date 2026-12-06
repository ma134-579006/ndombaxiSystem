# 05 — Autorização dinâmica (Fase E)

Ambiente: API local contra PostgreSQL 16 de teste (BD nova por corrida), empresa A «Grupo Kwanza Distribuição (QA)» com 8 lojas e utilizadores de todos os papéis, empresa B «Kwanza Serviços (QA)», SUPER_ADMIN de teste. Scripts em `AUDIT/scripts/`, resultados em `AUDIT/evidence/antes/` (main @ 440fced7) e `AUDIT/evidence/depois/` (main + PRs #362–#365).

## 1. Matriz RBAC (todas as rotas × papéis) — `e-rbac-matriz.mjs`
Método: as rotas são lidas dos `*.controller.ts` com o `@Roles` efetivo (método > classe) e `@Public` (também quando vem antes de `@Controller`). Para cada rota chama-se **sem token** e com **cada papel abaixo do exigido** (só papéis que NÃO deviam passar, para não escrever nada). `:id` → UUID aleatório, corpo vazio.

| Medida | Valor |
|---|---|
| Rotas encontradas | 671 (582 não públicas) |
| Chamadas feitas | 2 614 |
| Rota não pública que responde sem token | **0** (E-RBAC-01 PASS) |
| Papel inferior com 2xx | **0** (E-RBAC-02 PASS) |
| COMPANY_ADMIN em rotas SUPER_ADMIN | **0** (E-RBAC-03 PASS) |
| 5xx com papel não autorizado | **0** (E-RBAC-04 PASS) |
| SUPER_ADMIN em rotas de empresa → 5xx | **0** (403 «exige sessão de empresa») |

Rotas sem `@Roles` (qualquer autenticado), chamadas como ATTENDANT — 45; 2xx em 27, todas leitura da própria conta/empresa ou ações sobre a própria conta (perfil, 2FA, histórico de IA, preferências). Ponto de atenção: `GET /pos/products` (e `/changes`) mostravam `cost_price` a um ATTENDANT (**AUD-007**, P3, corrigido em #367; `/erp/stock` não traz custo) e `/auth/offline-credentials` dá verificadores PBKDF2 de PINs de colegas do mesmo nível (**AUD-009**, compromisso conhecido). Lista completa: `evidence/*/e-rbac-matriz-findings.json`.

## 2. BOLA/IDOR entre empresas — `e-idor-tenants.mjs` (28/28 PASS)
Objetos criados na empresa B (produto, cliente, fatura emitida, utilizador) e atacados com tokens de A (COMPANY_ADMIN e CASHIER): GET/cancel/return de fatura, PATCH/DELETE de produto e cliente, PATCH utilizador, set-pin, entrada de stock. Todos 4xx; estado de B verificado **na BD de B** intacto (fatura sem NC, preço 1 000, nomes inalterados). Listagens e pesquisas de A não devolvem dados de B. JWT com `tenantSchema` trocado → 401; token offline `alg:none` da Caixa → 401. O tenant vem **só** do JWT assinado (`TenantContext.requireTenantSchema`).

## 3. Isolamento entre lojas da mesma empresa — `e-idor-lojas.mjs` (6/6 PASS) e `c-caixa-stock.mjs`
- caixa SUP1 não lê venda da SUP2 (400 «Documento não encontrado» — **AUD-011** P4, 404 depois de #367), lista só a sua loja;
- supervisor/gerente SUP1 não devolvem nem anulam venda da SUP2 (403);
- caixa não abre turno noutra loja indicando `storeId`;
- **FALHAVA:** gerente SUP1 transferia/abatia/contava stock da SUP2 pelo `/inventory/*` → **AUD-003** (corrigido, #363).

## 4. Manipulação no `POST /pos/invoices` — `e-pos-manipulacao.mjs`
| Ataque | Resultado |
|---|---|
| `unitPrice` na linha | 400 (forbidNonWhitelisted) ✔ |
| linha livre com preço | 400 ✔ |
| total calculado | preço do servidor × qtd × 1,14 ✔ |
| qtd 0 / −1 / 1e12 / "abc" | 400 ✔ |
| desconto −0,1 / 1 / 1,5 | 400 ✔ |
| caixa com 50 % sem PIN / PIN errado | 403 ✔ |
| PIN do supervisor da loja | 201 com 50 % ✔ |
| **caixa com rede + `offline:true` + 99,99 %** | **201 — 0,07 Kz** ✘ → **AUD-001** (corrigido, #362) |
| **sem turno + `offline:true` + 100 000 un.** | **201 — 79 M Kz, stock −99 937, sem rasto** ✘ → **AUD-002** (#366: auditoria + alerta ao gerente) |
| valor entregue < total | 400 ✔ |
| troco enviado pelo cliente (99 999) | ignorado, recalculado ✔ |
| pagamento misto que não soma | 400 ✔ |
| `docType: NC` pelo caixa | convertido em FT ✔ |
| série `WEB` pedida | ignorada ✔ |
| ATTENDANT / sem token | 403 / 401 ✔ |
| cliente de outra empresa / inexistente em venda a crédito | 4xx ✔ |

## 5. Checkout da loja online — `e-checkout-loja.mjs`
`unitPrice`/`total` enviados → 400; total = preço do servidor; quantidade negativa → 400; acima do stock livre (stock − reservas) → 400; linhas repetidas somadas corretamente; cupão sem sessão → 401; código de associado inexistente não altera preço; sem consentimento GPS → 400. **FALHAVA:** acompanhamento público da encomenda expunha PII → **AUD-004** (corrigido, #364).

## 6. Associados LPS Kwanza
Verificado por leitura de código (não dinamicamente — exige 2FA real e saldo de comissões): todas as rotas `me/*` derivam o associado do token (`k.verify`), apagar contas/notificações filtra por `associateId`, saque usa `pg_try_advisory_xact_lock` por associado e confirma saldo dentro da transação; contas de saque da loja filtram por `customer_id` do email verificado. Estado: **NÃO VERIFICADO dinamicamente** (sem achados no código).
