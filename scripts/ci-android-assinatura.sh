#!/usr/bin/env bash
# Confere que o APK está assinado com a chave fixa do projeto (apps/mobile-shell/keystore).
set -euo pipefail
CERTO=945aae80571d646c13dd107a015e4b0d3ee1dfc2452da42c0f6e7d785267310f
S=$(ls "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)
for apk in "$@"; do
  c=$("$S" verify --print-certs "$apk" | grep -oiE 'SHA-256 digest: [0-9a-f]{64}' | head -1 | awk '{print $3}')
  [ "$c" = "$CERTO" ] || { echo "::warning::$apk assinado com outra chave ($c)"; exit 1; }
  echo "$apk: assinatura certa"
done
