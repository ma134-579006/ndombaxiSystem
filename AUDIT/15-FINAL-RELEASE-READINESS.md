# 15 — Prontidão para lançamento

| Critério | Estado |
|---|---|
| Matemática fiscal ao cêntimo | ✔ |
| Numeração / hash / imutabilidade | ✔ (AUD-010 fechado em #367) |
| Isolamento entre empresas | ✔ |
| RBAC sem escaladas | ✔; custo escondido a caixa e atendente depois de #367 |
| Isolamento entre lojas | ✔ depois de #363 |
| Fraude de desconto no caixa | ✔ depois de #362 |
| Dados pessoais na loja online | ✔ depois de #364 |
| Relatórios de lucro coerentes | ✔ depois de #365 |
| Venda «offline» sem turno/stock (AUD-002) | ✔ **detetada e alertada** depois de #366; não impedida (regra do dono) |
| Idempotência ligada à operação | ✔ depois de #367 |
| PIN offline (AUD-009) | ⚠ risco residual: BLOQUEADO, decisão do dono |

**Recomendação:** integrar #362–#367. Corrida completa em BD nova com todos juntos: 153/153; jest 466/466.

Depois do deploy:
- confirmar `/downloads/latest` nas 7 plataformas (sha256 + fileSize), por causa da versão nova da Caixa (#362);
- o gerente passa a ver em `/alerts` as vendas offline sem turno e as que deixaram stock negativo, e deve rever esses alertas diariamente.
