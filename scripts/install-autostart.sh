#!/usr/bin/env bash
# Plug-and-Play einrichten: App startet künftig automatisch beim Login
# (Fullscreen), Soloist-Dienst wird (soweit vorhanden) aktiviert.
# Einmalig auf dem Ziel-PC ausführen, danach reicht: Strom + HDMI an, PC an.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

if [ ! -d node_modules ] || [ ! -f out/main/index.js ]; then
  echo "Dependencies/Build fehlen – führe zuerst aus:"
  echo "  npm install && npm run build"
  exit 1
fi

mkdir -p ~/.config/autostart
sed "s|__ULTIMATE_SPOTIFY_DIR__|${ROOT}|g" contrib/ultimate-spotify.desktop \
  > ~/.config/autostart/ultimate-spotify.desktop
echo "Autostart installiert: ~/.config/autostart/ultimate-spotify.desktop"

if systemctl --user cat soloist.service >/dev/null 2>&1; then
  systemctl --user enable soloist.service
  systemctl --user start soloist.service
  echo "Soloist-Dienst aktiviert und gestartet."
else
  echo "WARNUNG: Kein soloist.service gefunden (systemctl --user).
Installiere Soloist einmalig und logge dich damit in Spotify ein,
sonst startet die App ohne Musikquelle."
fi

echo
echo "Fertig. Ab jetzt: PC einschalten – Soloist und Ultimate Spotify"
echo "starten automatisch im Vollbild. Jam-Link/API-Key einmalig in F1 setzen."
