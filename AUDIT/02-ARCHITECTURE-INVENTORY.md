# 02 — Inventário de arquitetura

Monorepo pnpm: `apps/api` (NestJS + Prisma, PostgreSQL multi-tenant por schema `tenant_<id>`, template `prisma/tenant_template.sql` + `tenant_migrations.sql` + `tenancy/fiscal-guards.ts`), `apps/web` (painel + landing), `apps/pos` (caixa, com fila offline IndexedDB), `apps/store` (loja + LPS Kwanza), `apps/desktop`, `apps/mobile*`, `apps/local-server`; pacotes `agt-xml` (motor fiscal: `computeInvoice`, `mulRound2`, hash), `types`, `replication`, `update-core`, `offline-core`, `shop-link`, `tokens`, `ui`, `i18n`.

Pontos de segurança verificados dinamicamente: tenant resolvido só do JWT (`TenantContext`); `ValidationPipe` com `whitelist` + `forbidNonWhitelisted` (campos extra → 400); throttling por IP nos segredos; idempotência por `client_op_id` (vendas) e `X-Client-Op-Id` (`IdempotencyInterceptor`).
