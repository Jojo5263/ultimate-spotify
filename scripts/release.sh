#!/usr/bin/env bash
# Ein-Kommando-Release: Tests + Typecheck, Version bumpen, committen,
# Tag vX.Y.Z setzen und pushen. Der Tag-Push startet automatisch die
# GitHub-Actions-Release-Builds (Linux/Windows/macOS) und erstellt das
# GitHub-Release mit allen Artefakten (siehe .github/workflows/release.yml).
#
# Nutzung:
#   npm run release                 # Patch-Bump (1.0.0 -> 1.0.1)
#   npm run release -- minor        # Minor-Bump (1.0.0 -> 1.1.0)
#   npm run release -- major        # Major-Bump (1.0.0 -> 2.0.0)
#   npm run release -- --dry-run    # nur zeigen, was passieren würde
set -euo pipefail

cd "$(dirname "$0")/.."

BUMP="${1:-patch}"
DRY_RUN=0
if [ "$BUMP" = "--dry-run" ]; then
  DRY_RUN=1
  BUMP="${2:-patch}"
fi

case "$BUMP" in
  patch|minor|major) ;;
  *)
    echo "Usage: npm run release -- [--dry-run] [patch|minor|major]" >&2
    exit 2
    ;;
esac

CURRENT="$(node -p "require('./package.json').version")"
IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT"
case "$BUMP" in
  patch) NEXT="$MAJOR.$MINOR.$((PATCH + 1))" ;;
  minor) NEXT="$MAJOR.$((MINOR + 1)).0" ;;
  major) NEXT="$((MAJOR + 1)).0.0" ;;
esac

echo "==> Release v$NEXT (Bump: $BUMP, aktuell: v$CURRENT)"

if [ "$DRY_RUN" = "1" ]; then
  echo "    [dry-run] Wuerde ausfuehren:"
  echo "      npm test && npm run typecheck && npm run build"
  echo "      npm version $BUMP --no-git-tag-version"
  echo "      git commit -m \"Release v$NEXT\" (package.json + package-lock.json)"
  echo "      git tag -a v$NEXT"
  echo "      git push origin main && git push origin v$NEXT"
  echo "    [dry-run] Nichts geaendert."
  exit 0
fi

# --- Voraussetzungen ---
if [ -n "$(git status --porcelain --untracked-files=all)" ]; then
  echo "FEHLER: Working Tree ist nicht sauber. Erst committen oder aufräumen." >&2
  git status --short >&2
  exit 1
fi
if [ "$(git branch --show-current)" != "main" ]; then
  echo "FEHLER: Release muss vom Branch 'main' erfolgen." >&2
  exit 1
fi
git fetch origin main --tags --quiet
if [ "$(git rev-list --count HEAD..origin/main)" != "0" ]; then
  echo "FEHLER: Lokaler Stand ist hinter origin/main. Erst pullen." >&2
  exit 1
fi
if git rev-parse "v$NEXT" >/dev/null 2>&1; then
  echo "FEHLER: Tag v$NEXT existiert bereits." >&2
  exit 1
fi

# --- Qualitätssicherung ---
echo "==> Tests, Typecheck & Build ..."
npm test
npm run typecheck
npm run build

# --- Version bumpen, committen, taggen, pushen ---
npm version "$BUMP" --no-git-tag-version
git add package.json package-lock.json
git commit -m "Release v$NEXT"
git tag -a "v$NEXT" -m "Ultimate Spotify v$NEXT"
git push origin main
git push origin "v$NEXT"

echo
echo "Fertig! GitHub Actions baut jetzt Linux/Windows/macOS."
echo "Release entsteht unter: https://github.com/Jojo5263/ultimate-spotify/releases/tag/v$NEXT"
echo "(Erstellung dauert = Build-Zeit, bei Cache-Treffern deutlich kürzer.)"
