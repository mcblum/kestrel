#!/usr/bin/env bash
# Hash the exact files sent to the native runner. Recompute before
# publishing so a retried package job cannot substitute untested bytes.
set -euo pipefail

artifacts="${KESTREL_SMOKE_ARTIFACTS:-$PWD/dist/release}"
evidence="$PWD/dist/smoke"
proof="$evidence/packages.sha256"

manifest() (
  cd "$artifacts" || exit 1
  files=(
    "Kestrel-Setup-$version-x64.exe"
    "Kestrel-$version-amd64.deb"
    "Kestrel-$version-x86_64.AppImage"
    "Kestrel-Setup-$version-x64.exe.blockmap"
    latest.yml
    latest-linux.yml
  )
  for file in "${files[@]}"; do
    [ -s "$file" ] || { echo "Missing desktop package: $file" >&2; exit 1; }
  done
  # A new architecture needs its own native coverage before it can ship.
  for file in Kestrel-Setup-*.exe Kestrel-*.deb Kestrel-*.AppImage; do
    case "$file" in
      "${files[0]}"|"${files[1]}"|"${files[2]}") ;;
      *) echo "Unexpected desktop package: $file" >&2; exit 1 ;;
    esac
  done
  if command -v sha256sum >/dev/null; then
    sha256sum "${files[@]}"
  else
    shasum -a 256 "${files[@]}"
  fi
)

case "${1:-}" in
  run)
    version="${KESTREL_SMOKE_VERSION:?Missing planned smoke version}"
    mkdir -p "$evidence/guest"
    : > "$proof"
    before="$(manifest)"
    kestrel-desktop-smoke --version "$version" --artifacts "$artifacts" --evidence "$evidence/guest" 2>&1 | tee "$evidence/runner.log"
    [ -n "$(find "$evidence/guest" -type f -size +0c -print -quit)" ] ||
      { echo "Native smoke produced no guest evidence." >&2; exit 1; }
    after="$(manifest)"
    [ "$after" = "$before" ] || { echo "Desktop packages changed during smoke." >&2; exit 1; }
    printf '%s\n' "$before" > "$proof"
    ;;
  verify)
    version="${KESTREL_SMOKE_VERSION:-$(node -p "require('./app/package.json').version")}"
    actual="$(manifest)"
    [ -s "$proof" ] && [ "$actual" = "$(cat "$proof")" ] ||
      { echo "Missing or mismatched desktop smoke proof. Run desktop-smoke for these package artifacts before retrying desktop publication." >&2; exit 1; }
    ;;
  *) echo "Usage: desktop-smoke.sh run|verify" >&2; exit 2 ;;
esac
