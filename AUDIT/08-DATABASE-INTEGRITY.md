# 08 — Integridade da base de dados (Fase F)

Script: `AUDIT/scripts/f-integridade.mjs` — corre no fim de todos os outros testes, numa BD nova. 15/16 PASS antes; **16/16** depois de #367.

## 1. Numeração fiscal sob concorrência
- **120 vendas em paralelo** (6 caixas × 20, mesma série FT A): 120 × 201, sem 5xx, 3,6 s.
- Sequências 33…152 **contíguas, sem buracos nem duplicados**.
- Todas as séries (FT A, NC A) começam em 1 e `MAX = COUNT = COUNT DISTINCT`.
- Mecanismo: `INSERT … ON CONFLICT` em `fiscal_series` + bloqueio da linha da série dentro da transação da venda; índice único `invoices_series_seq_unique (doc_type, series, year, sequence)` como rede de segurança.

## 2. Cadeia de hash (AGT)
Para cada documento (ordenado por série/ano/sequência): `previous_hash` = hash do anterior (génese `0×64`), `signable_string` = `data;data-hora;número;bruto;hash-anterior` coerente com a linha, e `hash = SHA-256(signable_string)` recalculado. **0 quebras** em todos os documentos (incluindo 120 emitidos em paralelo e as NC).

## 3. Imutabilidade (ataque direto na BD com o utilizador da aplicação)
| Tentativa | Resultado |
|---|---|
| `UPDATE invoices SET gross_total=1` | sem efeito (regra `DO INSTEAD NOTHING`) ✔ |
| `DELETE FROM invoices` | sem efeito ✔ |
| `UPDATE/DELETE invoice_items` | sem efeito ✔ |
| `TRUNCATE invoices` | ERRO «FISCAL: … não pode ser esvaziada» ✔ |
| anulada → normal (A→N) | ERRO ✔ |
| estado inventado | ERRO ✔ |
| apagar / alterar `tenant_audit_log` | ERRO ✔ |
| `UPDATE invoices SET signature_key_version=999` | aceite ✘ → AUD-010 (P4); sem efeito depois de #367 ✔ |

Nota: a imutabilidade depende de regras/gatilhos no schema de cada empresa (`tenant_migrations.sql` + `tenancy/fiscal-guards.ts`); um superutilizador da BD pode desligá-los — é proteção contra a aplicação e erros, não contra o DBA.

## 4. Integridade referencial e coerência
- 134 FKs declaradas no schema da empresa.
- 0 linhas de fatura órfãs, 0 NC sem documento de origem, 0 faturas sem linhas, 0 cabeçalhos ≠ Σ linhas, 0 movimentos de caixa sem turno.
- `products.stock_qty` = Σ `stock_items.quantity` por loja (0 divergências na BD nova).

## 5. Transações
Venda (`InvoiceService.emit`): produtos `SELECT … FOR UPDATE` → cálculo → numeração → hash → linhas → stock → movimento de caixa, tudo dentro de `runInTenant` (uma transação). Prova: 10 vendas simultâneas do último artigo → 1 aceite; 120 vendas paralelas sem buracos. Idempotência por `client_op_id` (índice único) e por `X-Client-Op-Id` (`sync_operations`, com reserva antes de executar).
