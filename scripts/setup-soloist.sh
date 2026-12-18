#!/usr/bin/env bash
# Installiert bzw. aktualisiert Spotify Soloist und den systemd-User-Service.
#
#   ./scripts/setup-soloist.sh            # installieren/aktualisieren + starten
#   ./scripts/setup-soloist.sh --force    # Binary neu herunterladen
#   ./scripts/setup-soloist.sh --no-start # nur installieren, Service nicht starten
#
# Der API-Key wird nicht hier abgelegt, sondern per `soloist setup-api-key`
# im Datenverzeichnis (Rechte 600). Fehlt er, fragt das Skript einmalig danach.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
INSTALL_DIR="$HOME/.local/share/soloist"
BIN="$INSTALL_DIR/soloist"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/soloist.service"
TEMPLATE="$REPO_DIR/contrib/soloist.service"
CREDENTIALS="$INSTALL_DIR/credentials"

DEVICE_NAME="${SOLOIST_DEVICE_NAME:-Party Screen}"
WS_ADDR="${SOLOIST_WS:-127.0.0.1:9090}"
BASE_URL="https://soloist-builds.spotifycdn.com"

FORCE=0
START=1
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --no-start) START=0 ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unbekannte Option: $arg" >&2; exit 2 ;;
  esac
done

case "$(uname -m)" in
  x86_64) ARCH=x86_64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  armv7l|armv7) ARCH=arm32 ;;
  *) echo "Nicht unterstützte Architektur: $(uname -m)" >&2; exit 1 ;;
esac

mkdir -p "$INSTALL_DIR"

if [ "$FORCE" = 1 ] || [ ! -x "$BIN" ]; then
  echo "→ Lade Soloist ($ARCH) …"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl --fail --location --silent --show-error \
    -o "$tmp/soloist.tar.gz" "$BASE_URL/soloist_release_${ARCH}.tar.gz"
  tar -xzf "$tmp/soloist.tar.gz" -C "$tmp"
  test -x "$tmp/soloist"
  install -m 755 "$tmp/soloist" "$BIN"
  echo "→ Installiert: $BIN"
else
  echo "→ Vorhandenes Binary wird behalten ($BIN, --force lädt neu)"
fi

VERSION_LINE="$("$BIN" --version)"
echo "  $VERSION_LINE"

# Build-Zeitstempel aus "soloist 2.0.0.37 build 1797530526 (20261217) (g…) …"
BUILD_TS="$(sed -n 's/.* build \([0-9]\{9,11\}\) .*/\1/p' <<<"$VERSION_LINE")"
if [ -n "$BUILD_TS" ]; then
  BUILT="$(date -d "@$BUILD_TS" +%Y-%m-%d)"
  EXPIRES="$(date -d "@$((BUILD_TS + 90 * 86400))" +%Y-%m-%d)"
  DAYS_LEFT=$(( (BUILD_TS + 90 * 86400 - $(date +%s)) / 86400 ))
  echo "  Build vom $BUILT, gültig bis $EXPIRES (noch $DAYS_LEFT Tage)"
  if [ "$DAYS_LEFT" -lt 14 ]; then
    echo "  ⚠ Build läuft bald ab – Skript erneut ausführen." >&2
  fi
fi

# API-Key: liegt als Datei im Datenverzeichnis, nicht in der Unit.
if [ ! -d "$CREDENTIALS" ] || [ -z "$(ls -A "$CREDENTIALS" 2>/dev/null)" ]; then
  if [ -t 0 ]; then
    echo
    echo "Es ist noch kein Soloist-API-Key hinterlegt."
    echo "Key erzeugen: https://developer.spotify.com/ (Spotify for Developers → Soloist API Key)"
    read -r -s -p "API-Key (Eingabe bleibt unsichtbar): " api_key
    echo
    if [ -n "$api_key" ]; then
      printf '%s' "$api_key" | "$BIN" setup-api-key
      unset api_key
      # setup-api-key legt die Datei je nach umask mit 644 an (Key ist ein Secret).
      chmod 700 "$CREDENTIALS"
      chmod 600 "$CREDENTIALS"/*
      echo "→ Key gespeichert (Rechte 600, $CREDENTIALS)"
    fi
  fi
fi

if [ ! -d "$CREDENTIALS" ] || [ -z "$(ls -A "$CREDENTIALS" 2>/dev/null)" ]; then
  echo
  echo "Ohne API-Key startet Soloist nicht. Nachholen mit:"
  echo "  printf '%s' \"\$KEY\" | $BIN setup-api-key && systemctl --user start soloist.service"
  echo "→ Service wird nur enabled, nicht gestartet."
  START=0
fi

echo "→ Schreibe $UNIT"
mkdir -p "$UNIT_DIR"
sed -e "s|@BIN@|$BIN|g" \
    -e "s|@DEVICE_NAME@|$DEVICE_NAME|g" \
    -e "s|@WS@|$WS_ADDR|g" \
    "$TEMPLATE" > "$UNIT"

systemctl --user daemon-reload

if [ "$START" = 1 ]; then
  systemctl --user enable --now soloist.service
  echo "→ Warte auf den WebSocket auf $WS_ADDR …"
  ws_host="${WS_ADDR%%:*}"
  ws_port="${WS_ADDR##*:}"
  for _ in $(seq 1 40); do
    if (exec 3<>"/dev/tcp/$ws_host/$ws_port") 2>/dev/null; then break; fi
    sleep 0.25
  done
  systemctl --user --no-pager --lines=0 status soloist.service || true
  if "$BIN" ctl -w "$WS_ADDR" status 2>/dev/null; then
    echo "→ WebSocket erreichbar unter ws://$WS_ADDR"
  else
    echo "⚠ WebSocket nicht erreichbar – Logs: journalctl --user -u soloist -n 50" >&2
  fi
else
  systemctl --user enable soloist.service
fi

echo
echo "Gerät \"$DEVICE_NAME\" in der Spotify-App auswählen, dann:"
echo "  $BIN ctl status"
