#!/usr/bin/env bash
# Corre no emulador: a app instalada com a chave antiga aceita a atualização com a chave nova, sem desinstalar.
set -u
cd prova
adb wait-for-device; adb shell settings put global package_verifier_enable 0; sleep 10
api=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
adb install base.apk || { echo "FALHOU: não instala a base"; exit 1; }
adb shell am start -W -n "$PKG/.MainActivity" >/dev/null; sleep 8
adb install -r rodada.apk || { echo "FALHOU (API $api): a chave nova não atualiza por cima"; exit 1; }
adb shell am start -W -n "$PKG/.MainActivity" >/dev/null; sleep 8
adb shell pidof "$PKG" >/dev/null || { echo "FALHOU (API $api): a app não abre depois de atualizar"; exit 1; }
adb install -r rodada.apk || { echo "FALHOU (API $api): não atualiza de novo com a chave nova"; exit 1; }
if adb install -r base.apk; then
  [ "$api" -ge 28 ] && { echo "FALHOU (API $api): ainda aceita um APK só com a chave antiga"; exit 1; }
  echo "API $api: Android antigo, a chave antiga continua a ser aceite (esperado)"
else
  [ "$api" -ge 28 ] || { echo "FALHOU (API $api): devia aceitar a chave antiga"; exit 1; }
  echo "API $api: recusa um APK assinado só com a chave pública"
fi
echo OK
