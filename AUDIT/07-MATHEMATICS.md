# 07 — Matemática, contabilidade e stock (Fase C)

## 1. Faturas — oráculo decimal independente (`c-matematica-faturas.mjs`, 23/23 PASS)
Oráculo em **inteiros BigInt** (sem vírgula flutuante), escrito de raiz:
`net = ROUND_HALF_UP(qtd × preço × (1 − desconto), 2)`, `iva = ROUND_HALF_UP(net × taxa/100, 2)`, `bruto = net + iva`, totais = soma das linhas; taxas NOR 14, INT 7, RED 5, ISE/OUT 0.

| Caso | Motor | Oráculo |
|---|---|---|
| 3 × 158 NOR | 474,00 / 66,36 / 540,36 | igual |
| 0,1 + 0,2 (ISE) | 0,30 | 0,30 |
| 0,01 NOR (IVA 0,0014) | 0,01 / 0,00 / 0,01 | igual |
| 12 × 11 828,65 × 0,875 (meio cêntimo exato) | 124 200,83 / 17 388,12 / 141 588,95 | igual |
| IVA a meio cêntimo (0,25 × 14 % = 0,035) | 0,04 | 0,04 |
| desconto 99,99 % | 0,10 / 0,01 / 0,11 | igual |
| 0,333 kg × 2 999,99 | 999,00 / 139,86 | igual |
| 99 999 999 × 9 999,99 | 999 998 990 000,01 | igual |
| taxas mistas 14/7/5/ISE/OUT | 663,29 / 64,89 / 728,18 | igual |
| 1 000 linhas de 0,07 | 70,00 / 10,00 / 80,00 | igual |
| **20 000 faturas aleatórias** (1–8 linhas, qtd inteira/fracionária, preços até 5 M, descontos 0–99,99 %, todas as taxas) | **0 divergências ao cêntimo** | |

Entradas inválidas recusadas pelo motor: desconto 100 %, > 100 %, negativo, qtd 0, preço negativo, ISE sem motivo de isenção.
Fatura real pela API (6 linhas, 3 com desconto, qtd 0,5 e 1,25): linhas e cabeçalho gravados na BD = oráculo; preço unitário = preço do produto no servidor. Total acima de `numeric(14,2)` → 400 (não 500).
**Desconto global:** o POS não tem desconto global no servidor — só `discountRate` por linha (o ecrã reparte). Desconto fixo (Kz) é convertido em taxa no posto.

## 2. Fecho de caixa (`c-caixa-stock.mjs` C-CX-01..03 PASS)
Turno com fundo 5 000; venda 2 un. numerário; venda cartão; venda mista (100 numerário + resto TPA); reforço 1 000; sangria 2 500,50; devolução parcial em numerário feita pelo admin.
`esperado = fundo + vendas numerário + reforços − sangrias − reembolsos numerário − adiantamentos` → API **5 064,40** = oráculo **5 064,40**; contado −0,01 → diferença −0,01 «QUEBRA». O reembolso da NC sai do turno onde a venda entrou (1 464,90).

## 3. Stock
| Teste | Resultado |
|---|---|
| venda de 4 desconta 4 (loja e global) | ✔ |
| reenvio com o mesmo `clientOpId` → mesma fatura, desconta 1× | ✔ |
| devolução parcial de 1 repõe 1 | ✔ |
| devolver 4 de 3 restantes → 400 | ✔ |
| anulação depois de devolução parcial repõe só os 3 restantes | ✔ |
| segunda anulação → 400, stock não sobe | ✔ |
| NC parcial + NC da anulação = valor da venda (4 135,92) | ✔ |
| transferência 5: origem −5, destino +5, global igual | ✔ |
| transferir mais do que existe / negativo → 400 | ✔ |
| gerente de outra loja retira stock | ✘ → AUD-003 (corrigido) |
| **10 vendas simultâneas do último artigo** (2 caixas) | **1 aceite, 9 × 400, stock 0** ✔ |
| stock global = Σ stock por loja (BD nova, depois de todos os testes) | ✔ |

## 4. Lucro / margem vs dados originais (`c-relatorios.mjs`)
Oráculo na BD: FT/FS não anuladas − NC parciais (origem não anulada), custo = `unit_cost × qtd` da linha.
`/profit/summary`: salesNet, ivaTotal, salesGross, costTotal, grossProfit, marginPct, netProfit **= oráculo ao cêntimo**; gerente SUP1 com `storeId=SUP2` recebe só SUP1.
**Falhavam:** Σ série e Σ por produto ≠ resumo (devoluções parciais ignoradas) → AUD-005; dia em UTC e não Luanda → AUD-006. Ambos corrigidos (#365), 11/11 PASS depois.
