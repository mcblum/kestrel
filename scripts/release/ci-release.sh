#!/usr/bin/env bash
# Build, sign, notarize and publish macOS as one job.
set -euo pipefail
cd "$(dirname "$0")/../.."
scripts/release/make-release.sh --feeds "${KESTREL_RELEASE_FEEDS:-https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/}"
scripts/release/publish.sh --mac-only
