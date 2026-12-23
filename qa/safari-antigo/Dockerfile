# Motor VERDADEIRO do Safari de 2018 e 2019 (WebKit), o que corre num iPhone com iOS 11 a 17. A Apple já não deixa
# correr esses iPhones nos Macs atuais; o Ubuntu guarda as versões exatas do WebKit dessa época:
#   18.04 → 2.20 = Safari 11.1 (iOS 11.3) · 18.10 → 2.22 = Safari 12.0 (iOS 12.0)
#   19.04 → 2.24 = Safari 12.1 (iOS 12.2) · 19.10 → 2.26 = Safari 13.0 (iOS 13.0)
#   20.10 → 2.30 = Safari 14 · 21.10 → 2.34 = Safari 15 · 22.10 → 2.38 = Safari 16 · 23.10 → 2.42 = Safari 17
ARG UBUNTU=18.04
FROM ubuntu:${UBUNTU}
ARG NOME=bionic
ARG ARQUIVO=http://archive.ubuntu.com/ubuntu
RUN echo "deb ${ARQUIVO} ${NOME} main universe" > /etc/apt/sources.list && rm -f /etc/apt/sources.list.d/* \
 && apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends --allow-downgrades \
    libwebkit2gtk-4.0-37 webkit2gtk-driver epiphany-browser xvfb xauth dbus-x11 fonts-dejavu-core fonts-liberation gstreamer1.0-plugins-good glib-networking >/dev/null \
 && dpkg -s libwebkit2gtk-4.0-37 | grep Version && (dpkg -L webkit2gtk-driver libwebkit2gtk-4.0-37 | grep -iE "MiniBrowser|WebDriver$" || true)
