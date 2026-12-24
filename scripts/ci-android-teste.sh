#!/usr/bin/env bash
# Corre dentro do emulador (ver .github/workflows/android-teste.yml): mede e prova a app Android nova.
set -u
cd prova
ms() { date +%s%3N; }
mediana() { sort -n | sed -n 3p; }
instalar() { # ficheiro → ms do «pm install» (só a instalação, sem a cópia pelo cabo)
  adb shell pm uninstall "$PKG" >/dev/null 2>&1
  adb push "$1" /data/local/tmp/a.apk >/dev/null
  local a b; a=$(ms); adb shell pm install -r /data/local/tmp/a.apk >/tmp/o; b=$(ms)
  grep -q Success /tmp/o || { cat /tmp/o >&2; echo 999999; return; }
  echo $((b - a))
}
abrir() { adb shell am force-stop "$PKG"; sleep 2; adb shell am start -W -n "$PKG/.MainActivity" | awk -F': ' '/TotalTime/{print $2}' | tr -d '\r'; }

adb wait-for-device; adb shell settings put global package_verifier_enable 0; sleep 10
rm -f i.* a.*
instalar antiga.apk >/dev/null; instalar nova.apk >/dev/null # aquecimento
for i in 1 2 3 4 5; do for v in antiga nova; do instalar $v.apk >> i.$v; abrir >> a.$v; done; done
for v in antiga nova; do
  eval "I_$v=\$(mediana < i.$v)"; eval "A_$v=\$(mediana < a.$v)"; eval "T_$v=\$(stat -c %s $v.apk)"
done
{ echo "### $PKG"; echo "| | Publicada | Nova |"; echo "|---|---|---|"
  echo "| Tamanho (MB) | $((T_antiga/1000000)) | $((T_nova/1000000)) |"
  echo "| Instalar (ms) | $I_antiga | $I_nova |"; echo "| Abrir (ms) | $A_antiga | $A_nova |"; } | tee medidas.md | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"

# Atualizar por cima (da publicada; se ela ainda tiver uma chave antiga, por cima da própria) e ver a app a funcionar.
base=nova.apk; [ -f mesma-chave ] && base=antiga.apk; echo "a atualizar por cima de $base"
adb shell pm uninstall "$PKG" >/dev/null 2>&1
adb install $base; adb shell am start -W -n "$PKG/.MainActivity" >/dev/null; sleep 15
# Com a app ABERTA, como na atualização real: tem de instalar por cima e deixar o aviso para reabrir.
adb install -r nova.apk || { echo "FALHOU: não instala por cima da versão publicada"; exit 1; }
sleep 12; adb shell dumpsys notification --noredact | grep -A25 "pkg=$PKG" | tee aviso.txt | grep -m1 "atualizado" || { cat aviso.txt; echo "FALHOU: sem aviso para reabrir a app"; exit 1; }
# Quem ligou «Aparecer sobre outras apps»: a app volta a abrir sozinha depois de se atualizar (Android 10+).
# (-g: com as autorizações já dadas; senão a pergunta da câmara fica por cima da app acabada de reabrir)
adb shell appops set "$PKG" SYSTEM_ALERT_WINDOW allow; adb install -r -g nova.apk || exit 1; adb shell am start -W -n "$PKG/.MainActivity" >/dev/null; sleep 10
adb install -r -g nova.apk || exit 1; reabriu=
for i in $(seq 1 20); do sleep 1; adb shell dumpsys activity activities | grep -m1 -E "(mResumedActivity|topResumedActivity|ResumedActivity:).*$PKG/" && { reabriu=$i; break; }; done
[ -n "$reabriu" ] && echo "| Reabre sozinha depois de atualizar | | ${reabriu} s |" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}" || { adb shell dumpsys activity activities | grep -i resumed; echo "FALHOU: não reabriu sozinha depois de atualizar"; exit 1; }
adb exec-out screencap -p > reaberta.png
for p in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION CAMERA RECORD_AUDIO; do adb shell pm grant "$PKG" android.permission.$p 2>/dev/null; done
adb logcat -c; adb shell am start -W -n "$PKG/.MainActivity"
sleep 25; adb exec-out screencap -p > ecra-1.png; sleep 20; adb exec-out screencap -p > ecra-2.png
adb logcat -d > logcat.txt
adb shell dumpsys package "$PKG" | grep -E "versionName|pkgFlags|primaryCpuAbi" | tee pacote.txt
if grep -E "FATAL EXCEPTION|ClassNotFoundException|NoSuchMethodError|UnsatisfiedLinkError|Unable to load plugin|not implemented on android" logcat.txt; then echo "FALHOU: erro na app"; exit 1; fi
adb shell pidof "$PKG" || { echo "FALHOU: a app fechou"; exit 1; }
[ "$I_nova" -lt 999999 ] || exit 1
echo OK
