#!/usr/bin/env bash
# Corre um programa SEM internet: só fala com esta máquina e com a base de dados de teste. Nada sai para as Finanças, e-mail ou
# WhatsApp. Uso no GitHub:  bash qa/sem-internet.sh preparar   e depois   bash qa/sem-internet.sh node dist/main.js
#
# Corta-se a internet ao programa (pelo seu grupo), não à máquina. Com a máquina inteira cortada, o GitHub deixava de falar com ela
# ao fim de alguns minutos: a prova acabava, ninguém ficava a saber, e aos 60 minutos era deitada fora sem registo nenhum.
set -euo pipefail
G=semnet
if [ "${1:-}" = preparar ]; then
  sudo groupadd -f "$G"
  sudo iptables -I OUTPUT 1 -m owner --gid-owner "$G" -j REJECT
  sudo iptables -I OUTPUT 1 -m owner --gid-owner "$G" -d 172.16.0.0/12 -j ACCEPT # a base (rede interna do Docker)
  sudo iptables -I OUTPUT 1 -o lo -j ACCEPT
  sudo ip6tables -I OUTPUT 1 -m owner --gid-owner "$G" ! -o lo -j REJECT 2>/dev/null || true
  # Prova que está mesmo cortada: fora, pelo nome e pelo número; e que a própria máquina continua a responder.
  for u in https://dns.google https://1.1.1.1; do
    if bash "$0" curl -s -m 5 -o /dev/null "$u"; then echo "a internet continua ligada ($u)"; exit 1; fi
  done
  bash "$0" bash -c 'exec 3<>/dev/tcp/127.0.0.1/5432' || { echo "sem acesso à base de dados"; exit 1; }
  echo "sem internet para o sistema em teste"; exit 0
fi
# O sudo destas máquinas não aceita «-E»: as definições (base de dados, portas…) vão uma a uma.
mapfile -d '' -t D < <(env -0)
exec sudo env -i "${D[@]}" setpriv --reuid="$(id -u)" --regid="$G" --init-groups "$@"
