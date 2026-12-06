#!/usr/bin/env bash
# AUDITORIA DINÂMICA — corrida completa e reprodutível numa BD NOVA (só local).
#   AUDIT/scripts/run-all.sh <etiqueta>      ex.: antes | depois
# Requisitos: PostgreSQL 16 local com o utilizador nexus/nexus_qa (superuser), pnpm install feito
# e pacotes do workspace compilados (types, agt-xml, replication). NUNCA aponta a produção:
# qa/lib.mjs recusa qualquer anfitrião que não seja localhost.
set -euo pipefail
LABEL="${1:-run}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCR="${AUDIT_SCRATCH:-/tmp/audit-run}"
mkdir -p "$SCR"
DBNAME="nexus_audit_${LABEL//[^a-z0-9]/_}"
PGURL="postgresql://nexus:nexus_qa@127.0.0.1:5432"
psql "$PGURL/postgres" -qc "DROP DATABASE IF EXISTS $DBNAME" -c "CREATE DATABASE $DBNAME"

cat > "$SCR/api.env" <<EOF
NODE_ENV=development
PORT=3901
API_PREFIX=
CORS_ORIGINS=http://localhost:3000
DATABASE_URL=$PGURL/$DBNAME?schema=nexus_public
JWT_ACCESS_SECRET=qa_access_secret_0123456789abcdef0123456789abcdef
JWT_REFRESH_SECRET=qa_refresh_secret_0123456789abcdef0123456789abcdef
JWT_ACCESS_TTL=2h
JWT_REFRESH_TTL=7d
RATE_LIMIT_USER_PER_MIN=100000
RATE_LIMIT_TENANT_PER_MIN=1000000
AUTH_RATE_LIMIT_PER_MIN=100000
SUPER_ADMIN_EMAIL=superadmin@plataforma.qa.test
SUPER_ADMIN_PASSWORD=QaSuper!2026x
RELEASE_SYNC=off
EINVOICE_SCHEDULER=off
FISCAL_ENGINE_SCHEDULER=off
TWOFA_DEV_LOG=1
CONFIG_ENCRYPTION_KEY=qa_config_key_0123456789abcdef0123456789abcdef
REDIS_URL=redis://127.0.0.1:6399
SMTP_HOST=127.0.0.1
SMTP_PORT=2525
EOF

cd "$ROOT/apps/api"
set -a; . "$SCR/api.env"; set +a
npx prisma db push --skip-generate >/dev/null
npx ts-node prisma/seed.ts >/dev/null
npx nest build >/dev/null
pkill -f "node dist/main.js" || true; sleep 1
nohup node dist/main.js > "$SCR/api-$LABEL.log" 2>&1 &
for i in $(seq 1 60); do [ "$(curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:3901/health)" = 200 ] && break; sleep 2; done

cd "$ROOT"
export QA_API=http://127.0.0.1:3901 QA_DB="$PGURL/$DBNAME" QA_STATE="$SCR/state-$LABEL.json" AUDIT_OUT="AUDIT/evidence/$LABEL"
mkdir -p "$AUDIT_OUT"
node qa/seed-empresa.mjs 60 30 | tail -1
for s in e-rbac-matriz e-idor-tenants e-idor-lojas e-checkout-loja c-matematica-faturas c-caixa-stock c-relatorios e-pos-manipulacao e-p3p4-regressao f-integridade; do
  echo "== $s"; node "AUDIT/scripts/$s.mjs" 2>&1 | grep -E '^(FAIL|.*: [0-9]+/[0-9]+ PASS)' || true
done
git rev-parse --short HEAD > "$AUDIT_OUT/COMMIT"
