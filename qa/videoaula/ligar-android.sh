#!/usr/bin/env bash
# Liga um Android verdadeiro (emulador da Google) em português. Uso: ligar-android.sh <api> <imagem> <abi>
# Cada pergunta ao aparelho tem limite de tempo: nos Android 5 a 7 um «adb shell» ficava pendurado e gastava a corrida toda.
API=$1; IMG=$2; ABI=${3:-x86_64}; N=${API%%.*}
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules >/dev/null; sudo udevadm control --reload-rules; sudo udevadm trigger --name-match=kvm
SDK=$ANDROID_HOME; export PATH="$SDK/cmdline-tools/latest/bin:$SDK/platform-tools:$SDK/emulator:$PATH"; echo "PATH=$PATH" >> "$GITHUB_ENV"
export ANDROID_AVD_HOME=$HOME/.android/avd; mkdir -p "$ANDROID_AVD_HOME"
yes | sdkmanager --install platform-tools emulator "system-images;android-$API;$IMG;$ABI" > sdk.log 2>&1 || tail -3 sdk.log
if [ "$N" -lt 26 ]; then DEV='Nexus 5'; MEM=2048; CPU=2; else DEV=pixel_5; MEM=4096; CPU=4; fi
echo no | avdmanager create avd -n lps -k "system-images;android-$API;$IMG;$ABI" -d "$DEV" --force | tail -1
printf 'hw.ramSize=%s\nhw.keyboard=yes\nhw.gpu.enabled=yes\ndisk.dataPartition.size=4G\n' $MEM >> ~/.android/avd/lps.avd/config.ini
nohup emulator -avd lps -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory $MEM -cores $CPU -camera-back none > emu.log 2>&1 &
A() { timeout 20 adb "$@" 2>/dev/null | tr -d '\r'; }
pronto() { # espera até o sistema responder; $1 = segundos
  local fim=$((SECONDS + $1)); while [ $SECONDS -lt $fim ]; do [ "$(A shell getprop sys.boot_completed)" = 1 ] && [ -n "$(A shell pm path android)" ] && A shell dumpsys window | grep -q mCurrentFocus && return 0; sleep 3; done; return 1; }
timeout 120 adb wait-for-device; pronto 330 || { echo "::error::O Android $API não ligou"; A devices; tail -25 emu.log; exit 1; }
echo "ligado em $SECONDS s"; A root; sleep 4; timeout 60 adb wait-for-device
A shell "setprop persist.sys.locale pt-PT; setprop persist.sys.language pt; setprop persist.sys.country PT; setprop persist.sys.timezone Africa/Luanda"
A shell "setprop sys.boot_completed 0"; A shell stop; sleep 3; A shell start; sleep 15
pronto 200 || { echo "AVISO: não confirmou o segundo arranque"; A shell "setprop sys.boot_completed 1"; }
sleep 15; echo "em português em $SECONDS s"; A shell getprop persist.sys.locale; A shell pm list packages | grep -iE 'chrome|browser|webview|gms|launcher'; A shell dumpsys package com.android.chrome | grep versionName; exit 0
