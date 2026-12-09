#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
version="$(node -p "require('./app/package.json').version")"
channel="$(node scripts/release/version.mjs channel "$version")"
case "${1:?desktop or node}" in
  desktop)
    [ "$channel" = "${RELEASE_CHANNEL:?}" ] || exit 0
    due=0
    scripts/release/release-needed.sh --include-current || due=$?
    [ "$due" != 1 ] || exit 0
    [ "$due" = 0 ] || exit "$due"
    for file in "Kestrel-Setup-$version-x64.exe" "Kestrel-Setup-$version-x64.exe.blockmap" \
      "Kestrel-$version-x86_64.AppImage" "Kestrel-$version-amd64.deb" \
      "$(node scripts/release/version.mjs feed "$version" win x64)" \
      "$(node scripts/release/version.mjs feed "$version" linux x64)"; do
      [ -s "dist/release/$file" ] || { echo "Missing required desktop artifact: $file" >&2; exit 1; }
    done
    ;;
  node) ;;
  *) exit 2 ;;
esac
scripts/release/publish.sh --companion "$1"
