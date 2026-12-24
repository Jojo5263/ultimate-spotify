#!/usr/bin/env bash
# Startet den Partyfy-Display-Client (Standard: Vollbild auf dem gewählten Bildschirm).
# Zusätzliche Argumente werden an Electron durchgereicht, z. B.:
#   ./scripts/start-display.sh --windowed --demo
#
# Auto-Build: Bei jedem Start wird geprüft, ob Quellen (src/, package.json,
# electron.vite.config.ts) neuer sind als der letzte Build in out/. Falls ja
# (z. B. nach `git pull`), wird die App automatisch neu gebaut – kein manuelles
# `npm run build` mehr nötig. Abschaltbar mit PARTYFY_NO_AUTOBUILD=1 oder --no-build.
set -euo pipefail
cd "$(dirname "$0")/.."

# --no-build aus den Electron-Argumenten filtern
if [ "${PARTYFY_NO_AUTOBUILD:-0}" = "1" ]; then
  NO_BUILD=1
else
  NO_BUILD=0
fi
args=()
for a in "$@"; do
  if [ "$a" = "--no-build" ]; then
    NO_BUILD=1
  else
    args+=("$a")
  fi
done
set -- "${args[@]+"${args[@]}"}"

BUILD_MARKER="out/main/index.js"

needs_build() {
  [ -d node_modules ] || return 0
  [ -f "$BUILD_MARKER" ] || return 0
  # Ist irgendwas unter src/ oder eine der Build-relevanten Dateien neuer als der letzte Build?
  # hub/ muss mitgeprueft werden: electron-vite bundelt den Audio-Hub-Code in out/main.
  [ -n "$(find src hub electron.vite.config.ts package.json -newer "$BUILD_MARKER" -print -quit 2>/dev/null)" ]
}

if [ "$NO_BUILD" -ne 1 ]; then
  if [ ! -d node_modules ]; then
    echo "[partyfy] node_modules fehlt – installiere Dependencies ..."
    npm install
  fi
  if needs_build; then
    echo "[partyfy] Aktualisierung erkannt – baue App neu (npm run build) ..."
    if ! npm run build; then
      echo "[partyfy] WARNUNG: Build fehlgeschlagen – starte mit dem bisherigen Build." >&2
      [ -f "$BUILD_MARKER" ] || { echo "[partyfy] FEHLER: Kein Build vorhanden und Build fehlgeschlagen." >&2; exit 1; }
    fi
  fi
fi

exec ./node_modules/.bin/electron . --no-sandbox --disable-dev-shm-usage --enable-gpu-rasterization --enable-zero-copy --ignore-gpu-blocklist "$@"
