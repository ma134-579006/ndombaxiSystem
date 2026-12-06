# 01 — Âmbito e método

- **Fase A (estática)** — feita na sessão local anterior: 762 rotas; guards globais JwtAuthGuard + RolesGuard + Throttler; 22 rotas de escrita sem `@Roles`, todas da própria conta; `/auth/switch-store` exige PIN de gerente. (O varrimento dinâmico desta fase encontrou 671 decoradores de rota com o extrator usado — a diferença vem de rotas registadas fora dos `*.controller.ts` e de contagens diferentes; não afeta as conclusões.)
- **Fases C, E, F (dinâmicas)** — esta sessão, na nuvem, em contentor isolado: PostgreSQL 16 via apt, `pnpm install`, `prisma db push` + seed, API em `127.0.0.1:3901` com variáveis de teste (agendadores e sincronização de releases desligados). Scripts em `AUDIT/scripts/`, todos baseados em `qa/lib.mjs` (que recusa correr fora de localhost).
- **Oráculos independentes:** aritmética em BigInt para faturas; SQL direto na BD para lucros, stock, numeração e hash.
- **Critério de bug:** reproduzido dinamicamente (CONFIRMADO) ou indicado pelo código sem prova completa (PROVÁVEL). Cada correção: branch `audit/<tema>`, teste unitário, verificação dinâmica antes/depois em BD nova, PR para `main`.
- **Fora desta sessão (NÃO VERIFICADO):** UI/UX, apps instaladas (Electron/Android) e fila offline real no aparelho, carga prolongada, SAF-T/XSD e comunicação AGT real, Vendus real.
