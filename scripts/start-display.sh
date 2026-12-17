#!/usr/bin/env bash
# Startet den Partyfy-Display-Client (Standard: Vollbild auf dem gewählten Bildschirm).
# Zusätzliche Argumente werden durchgereicht, z. B.:
#   ./scripts/start-display.sh --windowed --demo
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./node_modules/.bin/electron . --no-sandbox --disable-dev-shm-usage --enable-gpu-rasterization --enable-zero-copy --ignore-gpu-blocklist "$@"
