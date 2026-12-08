#!/usr/bin/env bash
# What the `release` CI job runs on the Mac runner: build, sign and notarize the Mac app
# (make-release.sh), then publish it (publish.sh). By hand the same two scripts are run one after
# the other.
#
# Environment: KESTREL_GITLAB_TOKEN (publish.sh), and make-release.sh's and publish.sh's own.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
# Fail before signing or uploading anything if a desktop job supplied an incomplete artifact.
version="$(node -p "require('./app/package.json').version")"
for file in "Kestrel-Setup-$version-x64.exe" "Kestrel-Setup-$version-x64.exe.blockmap" \
  "Kestrel-$version-x86_64.AppImage" "Kestrel-$version-amd64.deb" \
  "$(node scripts/release/version.mjs feed "$version" win x64)" \
  "$(node scripts/release/version.mjs feed "$version" linux x64)"; do
  [ -s "dist/release/$file" ] || { echo "Missing required desktop artifact: $file" >&2; exit 1; }
done
# The live feeds are asked again by make-release.sh's preflight (release-needed.sh), so a version
# already out stops there too. A beta (1.2.3-beta.4) takes the same path: its channel decides the
# feeds it is compared with and written to (app/release-channel.mjs).
scripts/release/make-release.sh --feeds "${KESTREL_RELEASE_FEEDS:-https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/}"
scripts/release/publish.sh
