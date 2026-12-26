#!/usr/bin/env bash
# Confere que o APK continua a atualizar por cima do instalado: a chave original (apps/mobile-shell/keystore) tem de lá estar.
# Com a chave nova configurada, exige também a rotação (ver ci-android-rodar-chave.sh).
set -euo pipefail
CERTO=945aae80571d646c13dd107a015e4b0d3ee1dfc2452da42c0f6e7d785267310f
S=$(ls "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)
digestos() { grep -i 'SHA-256 digest' | grep -oiE '[0-9a-f]{64}' || true; }
for apk in "$@"; do
  # O que um Android 8 ou anterior verifica: sempre a chave original.
  c=$("$S" verify --max-sdk-version 27 --print-certs "$apk" | digestos)
  echo "$c" | grep -qx "$CERTO" || { echo "::warning::$apk assinado com outra chave ($c)"; exit 1; }
  if [ -n "${LPS_ANDROID_KEY_B64:-}" ]; then
    l=$("$S" lineage --in "$apk" --print-certs | digestos)
    echo "$l" | grep -qx "$CERTO" || { echo "::error::$apk: a rotação não parte da chave instalada"; exit 1; }
    echo "$l" | grep -vqx "$CERTO" || { echo "::error::$apk saiu sem a chave nova"; exit 1; }
  fi
  echo "$apk: assinatura certa"
done
