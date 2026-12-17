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
  echo "FEHLER: Node.js nicht gefunden. Bitte Node.js >= 18 installieren" >&2
  echo "        (z. B. über die Paketverwaltung deiner Distribution)." >&2
  exit 1
fi
NODE_MAJOR="$(node -v | sed 's/v//; s/\..*//')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "FEHLER: Node.js >= 18 ist nötig (gefunden: $(node -v))." >&2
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

echo
echo "Fertig! Jetzt starten mit:"
echo "  ./scripts/start-display.sh"
echo "Danach einmalig in der App (F1): Jam-Link setzen (und optional API-Keys)."
