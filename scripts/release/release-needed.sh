#!/usr/bin/env bash
# Is macOS publication due? The Mac feeds are the record.
# --include-current also accepts the version already live so companions can finish later.
# --mac-ready accepts only that exact live version (3 means still waiting, 1 superseded).
#
#   scripts/release/release-needed.sh [--feeds <base URL ending in / or a folder>] [--version <v>]
#
# The version is app/package.json's (or --version). Its channel decides what it is compared with
# (app/release-channel.mjs, through version.mjs):
#   1.2.3          a release: due when newer than what latest-mac.yml serves
#   1.2.3-beta.4   a beta:    due when newer than both latest-mac.yml and beta-mac.yml, so a beta
#                             never follows the release it leads to
#
# Exit 0   due: nothing is published yet, or the feeds serve an older version.
# In CI the branch decides first (scripts/release/release-branches.mjs): main publishes betas, release/<x>.<y> stable
# x.y versions.
#
# Exit 0   due: nothing is published yet, or the feeds serve an older version.
# Exit 1   not due, with one line saying why (the feeds already serve this version or a later one, or this branch
#          does not publish this kind of version).
# Exit 2   cannot tell, or a mistake (a feed could not be fetched, the version is not 1.2.3 or 1.2.3-beta.4, or a
#          release branch holds a version of another line): never read as "not due", so it fails loudly instead
#          of quietly skipping a release.
#
# The feeds are public; no token is needed.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FEEDS="${KESTREL_RELEASE_FEEDS:-https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/}"
VERSION=""
MODE=due
while [ $# -gt 0 ]; do
  case "$1" in
    --include-current) MODE=include ;;
    --mac-ready) MODE=ready ;;
    --feeds) FEEDS="${2:?--feeds needs a base URL or a folder}"; shift ;;
    --version) VERSION="${2:?--version needs a version}"; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "!! unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

[ -n "$VERSION" ] || VERSION="$(node -p "require('$ROOT/app/package.json').version" 2>/dev/null)"
channel="$(node "$ROOT/scripts/release/version.mjs" channel "$VERSION")" || exit 2

# Which branch may publish this version (scripts/release/release-branches.mjs, .gitlab-ci.yml rule 4): main betas,
# release/<x>.<y> stable x.y versions. Not this branch's kind of version: 1, so its jobs skip and stay green. A version
# of another line on a release branch: 2, so the pipeline fails instead of quietly skipping.
node "$ROOT/scripts/release/release-branches.mjs" allows "${CI_COMMIT_BRANCH:-}" "${CI_DEFAULT_BRANCH:-}" "$VERSION" || exit $?

body="$(mktemp)"; trap 'rm -f "$body"' EXIT
# The version a feed file serves, '' when it is not there (nothing published on that feed yet).
served() {
  local name="$1" code
  case "$FEEDS" in
    http://*|https://*)
      local url="${FEEDS%/}/$name"
      code="$(curl -sS -L -o "$body" -w '%{http_code}' --max-time 20 "$url?nocache=$(date +%s)-$RANDOM" 2>/dev/null)" || code=000
      case "$code" in
        # A page that is not a feed (a sign-in page, when the releases project is not public) is not "nothing published".
        200) grep -q '^version: ' "$body" || { echo "!! $url answered, but not with a feed (is the releases project public?)" >&2; return 2; } ;;
        404) : > "$body" ;;
        *) echo "!! could not fetch the feed $url (HTTP $code)" >&2; return 2 ;;
      esac ;;
    *)
      if [ -f "$FEEDS/$name" ]; then cat "$FEEDS/$name" > "$body"; else : > "$body"; fi ;;
  esac
  sed -n 's/^version: *//p' "$body" | head -1 | tr -d "'\"\r "
}

stable="$(served latest-mac.yml)" || exit 2
beta="$(served beta-mac.yml)" || exit 2
due=0
node "$ROOT/scripts/release/version.mjs" due "$VERSION" "$stable" "$beta" || due=$?
[ "$due" -le 1 ] || exit "$due"
if [ "$MODE" != due ]; then
  live="$stable"
  if [ "$channel" = beta ] && node "$ROOT/scripts/release/version.mjs" newer "$VERSION" "$stable"; then
    live="$beta"
  fi
  if [ "$live" = "$VERSION" ]; then
    # On main, retries use the original push range. Avoid rebuilding shipped
    # artifacts for an unrelated edit to app/package.json at the same version.
    if [ "$MODE" = include ] && [ "${CI_PIPELINE_SOURCE:-}" = push ] && [ -n "${CI_COMMIT_BEFORE_SHA:-}" ]; then
      if before="$(git -C "$ROOT" show "$CI_COMMIT_BEFORE_SHA:app/package.json" 2>/dev/null)"; then
        previous="$(node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).version' <<< "$before")" || exit 2
        [ "$previous" != "$VERSION" ] || exit 1
      fi
    fi
    exit 0
  fi
  # A readiness probe uses 3 for a Mac publication still pending and 1 for superseded.
  if [ "$MODE" = ready ] && [ "$due" = 0 ]; then exit 3; fi
fi
exit "$due"
