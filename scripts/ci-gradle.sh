#!/usr/bin/env bash
# Corre o Gradle sem depender de um só servidor de bibliotecas. O Maven Central recusa pedidos a mais das
# máquinas do GitHub (erro 429) e a construção do Android parava sem culpa do código:
#  1. procura primeiro no espelho oficial do Maven Central alojado pela Google;
#  2. se a rede falhar, espera e tenta outra vez (até 3 vezes). Um erro do código pára logo.
# Uso, dentro da pasta android: bash "$GITHUB_WORKSPACE/scripts/ci-gradle.sh" assembleRelease
set -uo pipefail
mkdir -p ~/.gradle/init.d
cat > ~/.gradle/init.d/espelho.gradle <<'G'
def espelho = 'https://maven-central.storage-download.googleapis.com/maven2/'
allprojects {
  buildscript { repositories { maven { url espelho } } }
  repositories { maven { url espelho } }
}
G
log=$(mktemp)
for t in 1 2 3; do
  ./gradlew "$@" --no-daemon 2>&1 | tee "$log"; r=${PIPESTATUS[0]}
  [ "$r" = 0 ] && exit 0
  grep -qE 'status code (429|5[0-9][0-9])|Could not (GET|HEAD)|timed out|Connection (reset|refused)|UnknownHost' "$log" || exit "$r"
  [ "$t" = 3 ] && exit "$r"
  echo "::warning::As bibliotecas do Android não vieram (tentativa $t); repete daqui a $((t * 40)) s"; sleep $((t * 40))
done
