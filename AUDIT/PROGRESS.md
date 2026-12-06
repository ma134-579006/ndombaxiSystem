# PROGRESS — retomar a auditoria

Última atualização: 2026-12-06 (sessão cloud, branch `claude/nice-bohr-r8axuj`).

## Feito
- [x] Fase A estática (sessão local anterior).
- [x] Ambiente dinâmico: PostgreSQL 16 + API local + seed de 2 empresas/todos os papéis (`AUDIT/scripts/run-all.sh`).
- [x] Fase E: matriz RBAC (671 rotas), IDOR entre empresas, entre lojas, manipulação POS e checkout — `05`.
- [x] Fase C: oráculo decimal + 20 000 aleatórias, caixa, stock, concorrência, lucros — `07`.
- [x] Fase F: numeração concorrente, hash, imutabilidade, FKs — `08`.
- [x] Bugs registados (`12`), PRs #362–#365 abertos com regressão (`13`, `14`).

## Por fazer
- [ ] Decisão do dono sobre AUD-002 (e AUD-007) e, depois, correção.
- [ ] Rever/integrar #362–#365; após o deploy da Caixa, confirmar `/downloads/latest` nas 7 plataformas (sha256 + fileSize).
- [ ] Corrigir P3/P4: AUD-008, AUD-010, AUD-011, AUD-013.
- [ ] Associados Kwanza dinâmico (saques concorrentes com 2FA de teste).
- [ ] Carga prolongada (`qa/carga*.mjs`), SAF-T/XSD, fila offline real no aparelho, UI.

## Como retomar
1. `pg_ctlcluster 16 main start`; criar o utilizador `nexus` (ver `13`).
2. `pnpm install --frozen-lockfile`; compilar `packages/{types,agt-xml,replication}`.
3. `AUDIT/scripts/run-all.sh <etiqueta>` — cria BD nova, arranca a API em 3901, faz o seed e corre todos os scripts; resultados em `AUDIT/evidence/<etiqueta>/`.
