#!/usr/bin/env bash
# Confere que o APK continua a atualizar por cima do instalado: a chave original (apps/mobile-shell/keystore) tem de lá estar.
# Com a chave nova configurada, exige também a rotação (ver ci-android-rodar-chave.sh).
set -euo pipefail
CERTO=945aae80571d646c13dd107a015e4b0d3ee1dfc2452da42c0f6e7d785267310f
S=$(ls "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)
for apk in "$@"; do
  c=$("$S" verify --print-certs "$apk" | grep -i 'SHA-256 digest' | grep -oiE '[0-9a-f]{64}')
  echo "$c" | grep -qx "$CERTO" || { echo "::warning::$apk assinado com outra chave ($c)"; exit 1; }
  if [ -n "${LPS_ANDROID_KEY_B64:-}" ]; then
    n=$("$S" lineage --in "$apk" --print-certs | grep -i 'SHA-256 digest' | grep -oiE '[0-9a-f]{64}' | grep -vx "$CERTO" || true)
    [ -n "$n" ] || { echo "::error::$apk saiu sem a chave nova"; exit 1; }
  fi
  echo "$apk: assinatura certa"
done
