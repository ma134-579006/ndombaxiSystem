#!/usr/bin/env bash
# Troca a chave de assinatura do APK SEM obrigar a reinstalar (rotação v3 do Android).
# A chave antiga está no repositório (público); a nova vive só nos segredos LPS_ANDROID_KEY_B64 e LPS_ANDROID_KEY_PASS.
# Android 9+ passa a exigir a chave nova; Android 8 e anteriores continuam com a antiga. Sem os segredos, não faz nada.
set -euo pipefail
[ -n "${LPS_ANDROID_KEY_B64:-}" ] || { echo "sem chave nova: o APK fica como está"; exit 0; }
RAIZ=$(cd "$(dirname "$0")/.." && pwd)
S=$(ls "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
printf '%s' "$LPS_ANDROID_KEY_B64" | base64 -d > "$T/nova.p12"
ANTIGA=(--ks "$RAIZ/apps/mobile-shell/keystore/debug.keystore" --ks-key-alias androiddebugkey --ks-pass pass:android)
NOVA=(--ks "$T/nova.p12" --ks-key-alias lps --ks-pass env:LPS_ANDROID_KEY_PASS)
"$S" rotate --out "$T/linhagem" --old-signer "${ANTIGA[@]}" --new-signer "${NOVA[@]}"
for apk in "$@"; do
  "$S" sign "${ANTIGA[@]}" --next-signer "${NOVA[@]}" --lineage "$T/linhagem" --rotation-min-sdk-version 28 "$apk"
  rm -f "$apk.idsig"; echo "$apk: chave nova aplicada"
done
