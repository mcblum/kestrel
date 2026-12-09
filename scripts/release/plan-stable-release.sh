#!/usr/bin/env bash
set -euo pipefail

version="$(node -p "require('./app/package.json').version")"
channel="$(node scripts/release/version.mjs channel "$version")"
if [ "$channel" = stable ]; then
  due=0
  scripts/release/release-needed.sh --include-current --version "$version" || due=$?
  case "$due" in
    0)
      {
        printf 'variables:\n  KESTREL_SMOKE_VERSION: "%s"\n' "$version"
        cat scripts/release/ci-stable.yml
      } > stable-release.yml
      exit 0
      ;;
    1) ;;
    *) exit "$due" ;;
  esac
fi

cat > stable-release.yml <<'YAML'
stable-release-not-due:
  image: alpine:3.20
  variables:
    GIT_STRATEGY: none
  script:
    - echo "No stable release due."
YAML
