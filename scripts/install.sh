#!/usr/bin/env bash
# Ultimate Spotify — Ein-Kommando-Installation (Linux, PipeWire vorausgesetzt)
# Einmal ausführen: prüft Voraussetzungen, installiert Dependencies, baut die App.
# Start danach ganz normal mit: ./scripts/start-display.sh
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> Ultimate Spotify Installation"
echo "    Verzeichnis: $(pwd)"

# --- Voraussetzungen prüfen (warnen statt abbrechen, außer Node) ---
if ! command -v node >/dev/null 2>&1; then
  echo "FEHLER: Node.js nicht gefunden. Bitte Node.js ^20.19.0 || >=22.12.0 installieren" >&2
  echo "        (z. B. über die Paketverwaltung deiner Distribution oder nvm; s. .nvmrc)." >&2
  exit 1
fi
# electron-vite/Vite 8 (Rolldown) verlangt ^20.19.0 || >=22.12.0.
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
NODE_MINOR="$(node -p "process.versions.node.split('.')[1]")"
NODE_OK=0
if [ "$NODE_MAJOR" -gt 22 ]; then NODE_OK=1; fi
if [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -ge 12 ]; then NODE_OK=1; fi
if [ "$NODE_MAJOR" -eq 20 ] && [ "$NODE_MINOR" -ge 19 ]; then NODE_OK=1; fi
if [ "$NODE_OK" -ne 1 ]; then
  echo "FEHLER: Node.js ^20.19.0 || >=22.12.0 ist nötig (gefunden: $(node -v))." >&2
  exit 1
fi

command -v pactl >/dev/null 2>&1 || echo "WARNUNG: pactl nicht gefunden – PipeWire/PulseAudio wird für Audio-Hub/Visualizer gebraucht."
command -v ffmpeg >/dev/null 2>&1 || echo "WARNUNG: ffmpeg nicht gefunden – Visualizer bleibt ohne Audio-Daten."

if [ ! -x "$HOME/.local/share/soloist/soloist" ] && ! command -v soloist >/dev/null 2>&1; then
  echo "WARNUNG: Soloist nicht gefunden (~/.local/share/soloist/soloist)."
  echo "         Bitte Soloist einmalig installieren und in Spotify einloggen"
  echo "         (siehe README im Abschnitt Soloist), sonst läuft die Musik nicht."
fi

# --- Dependencies (nur beim ersten Mal) ---
if [ ! -d node_modules ]; then
  echo "==> npm install (erster Start, kann ein paar Minuten dauern) ..."
  npm install
else
  echo "==> node_modules vorhanden – überspringe npm install"
fi

# --- Build ---
echo "==> Build ..."
npm run build

# --- Desktop-Integration (Eintrag im Anwendungsmenü + Icon) ---
echo "==> Installiere Desktop-Eintrag (Anwendungsmenü) ..."
mkdir -p ~/.local/share/applications ~/.local/share/icons/hicolor/scalable/apps
sed "s|__ULTIMATE_SPOTIFY_DIR__|${PWD}|g" contrib/ultimate-spotify.desktop \
  > ~/.local/share/applications/ultimate-spotify.desktop
cp assets/ultimate-spotify.svg ~/.local/share/icons/hicolor/scalable/apps/ultimate-spotify.svg
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database ~/.local/share/applications 2>/dev/null || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q ~/.local/share/icons/hicolor 2>/dev/null || true
echo "    Ultimate Spotify ist jetzt im Anwendungsmenü zu finden."

echo
echo "Fertig! Starten mit:"
echo "  ./scripts/start-display.sh   (oder über das Anwendungsmenü)"
echo "Danach einmalig in der App (F1): Jam-Link setzen."
echo ""
echo "------------------------------------------------------------------"
echo " HINWEIS ZU API-KEYS (Spotify / Lyrics / AI-Anbindung):"
echo " Ultimate Spotify benötigt im Regelfall KEINEN Spotify API Key,"
echo " da es als Read-only Display über den lokalen Spotify Soloist läuft."
echo " Falls du externe Lyrics-Dienste oder optionale API-Erweiterungen"
echo " nutzen möchtest:"
echo " 1. Öffne die App und drücke F1 (Einstellungen)."
echo " 2. Trage dort deinen Jam-Link sowie optionale API-Schlüssel ein."
echo " 3. Die Daten werden sicher lokal unter ~/.config/ultimate-spotify gespeichert."
echo "------------------------------------------------------------------"
