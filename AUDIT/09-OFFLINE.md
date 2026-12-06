# 09 — Offline

Verificado (servidor): idempotência da fila (`clientOpId` → mesma fatura, stock 1×); a flag `offline:true` é confiada ao cliente — origem de AUD-001 (corrigido: token de aprovação assinado) e AUD-002 (BLOQUEADO: turno e stock). AUD-009: verificadores de PIN no pacote offline.

NÃO VERIFICADO: fila offline real no aparelho (IndexedDB, reenvio, troca de servidor), servidor local do posto (`apps/local-server`), replicação.
