# PROGRESS — retomar a auditoria

Última atualização: 2026-12-06 (sessão cloud, branch `claude/nice-bohr-r8axuj`).

## Feito
- [x] Fase A estática (sessão local anterior).
- [x] Ambiente dinâmico: PostgreSQL 16 + API local + seed de 2 empresas/todos os papéis (`AUDIT/scripts/run-all.sh`).
- [x] Fase E: matriz RBAC (671 rotas), IDOR entre empresas, entre lojas, manipulação POS e checkout — `05`.
- [x] Fase C: oráculo decimal + 20 000 aleatórias, caixa, stock, concorrência, lucros — `07`.
- [x] Fase F: numeração concorrente, hash, imutabilidade, FKs — `08`.
- [x] Bugs registados (`12`), PRs #362–#365 abertos com regressão (`13`, `14`).
- [x] «Corrija tudo»:
  - #366 (AUD-002 deteção + alerta, AUD-013) e #367 (AUD-007/008/010/011) abertos;
  - AUD-012 classificado como não-bug;
  - finais de linha CRLF repostos em #362/#364/#365;
  - corrida `depois2` (todos juntos): 153/153.

## Por fazer
- [x] Reparos da revisão automática (#362–#366) e AUD-009 (#368); todos integrados em `main` (2026-12-06); `depois3` 153/153.
- [x] Versão 3.5.296 lançada (Windows, Windows 7/8, Android LPS Vendas); instaladores com SHA-256 e tamanho no GitHub.
- [ ] Confirmar `GET /downloads/latest` na produção nas 7 plataformas (sha256 + fileSize) — bloqueado pela rede da sessão cloud.
- [ ] Associados Kwanza dinâmico (saques concorrentes com 2FA de teste).
- [ ] Carga prolongada (`qa/carga*.mjs`), SAF-T/XSD, fila offline real no aparelho, UI.

## Como retomar
1. `pg_ctlcluster 16 main start`; criar o utilizador `nexus` (ver `13`).
2. `pnpm install --frozen-lockfile`; compilar `packages/{types,agt-xml,replication}`.
3. `AUDIT/scripts/run-all.sh <etiqueta>` — cria BD nova, arranca a API em 3901, faz o seed e corre todos os scripts; resultados em `AUDIT/evidence/<etiqueta>/`.
