#!/usr/bin/env bash
# Open Kestrel on the demo workspace: sample projects, sessions, groups, workstreams, pull requests,
# code reviews and settings, with a scripted agent behind "Claude" (no model, no network, nothing
# posted anywhere). For screenshots. It has its own data in ~/.kestrel-demo and its own app state,
# so it runs beside your real Kestrel and never touches it.
#
#   pnpm demo                 open the demo (made on the first run, kept afterwards)
#   pnpm demo --sidebar      busy organization workspace for sidebar demos
#   pnpm demo --release       the demo with this release's sidebar changes laid out to try by hand
#                             (its own data, ~/.kestrel-demo-release; what to try is printed when made)
#   pnpm demo --fresh         throw the demo's data away first and make it again
#   pnpm demo --story         the one-moment scene instead: one task across three projects, one
#                             question waiting, the rest folded (its own data, ~/.kestrel-demo-story)
#   pnpm demo --story --reviews   the same scene with two review requests waiting in CODE REVIEWS
#                             (its own data, ~/.kestrel-demo-story-reviews)
#   pnpm demo --tickets       the demo with a sample sprint of tickets to work (its own data,
#                             ~/.kestrel-demo-tickets): open Tickets in the top menu
#   pnpm demo --factory-runs  a factory's runs: failed after a retried review, waiting at a gate, running elsewhere
#                             (its own data, ~/.kestrel-demo-factory-runs)
#   pnpm demo --pr-workflow   pull request workflows at different steps: one asking, three under way, one
#                             ready for a pull request (its own data, ~/.kestrel-demo-pr-workflow)
#   pnpm demo --design-review the demo with one open design review of two designs, to try its full-screen
#                             view (its own data, ~/.kestrel-demo-design-review)
#   pnpm demo --artifacts     the demo with a library of artifacts in folders, previews and expiry dates to try
#                             (its own data, ~/.kestrel-demo-artifacts): open Artifacts in the top menu
#   pnpm demo --feed          a session for every kind of post Kestrel Feed shows: open Feed in the top menu
#                             (its own data, ~/.kestrel-demo-feed)
#   pnpm demo --light|--dark  force the theme
#
# KESTREL_DEMO_DIR puts the data somewhere else.
#
# Started from a shell inside Kestrel (a session's terminal or agent), the environment carries that
# Kestrel's own variables: ELECTRON_RUN_AS_NODE would run Electron as plain Node (no window) and
# KESTREL_PORT, KESTREL_PACKAGED and the rest would point the demo's server at the wrong things. They
# are cleared here; only the demo's own (KESTREL_DEMO_DIR and the KESTREL_APP_* screenshot switches)
# are kept.
set -euo pipefail
unset ELECTRON_RUN_AS_NODE
for var in $(compgen -e); do
  case "$var" in
    KESTREL_DEMO_DIR|KESTREL_APP_THEME|KESTREL_APP_DEBUG_PORT|KESTREL_APP_CAPTURE|KESTREL_APP_DEVTOOLS) ;;
    KESTREL_*) unset "$var" ;;
  esac
done
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
fresh=0
story=0
sidebar=0
release=0
reviews=0
tickets=0
prworkflow=0
designreview=0
factoryruns=0
artifacts=0
feed=0
for arg in "$@"; do
  case "$arg" in
    --fresh) fresh=1 ;;
    --story) story=1 ;;
    --sidebar) sidebar=1 ;;
    --release) release=1 ;;
    --reviews) story=1; reviews=1 ;;
    --tickets) tickets=1 ;;
    --pr-workflow) prworkflow=1 ;;
    --design-review) designreview=1 ;;
    --factory-runs) factoryruns=1 ;;
    --artifacts) artifacts=1 ;;
    --feed) feed=1 ;;
    --light) export KESTREL_APP_THEME=light ;;
    --dark) export KESTREL_APP_THEME=dark ;;
    -h|--help) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

if [ "$feed" = 1 ]; then
  export KESTREL_DEMO_SCENE=feed
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-feed}"
elif [ "$artifacts" = 1 ]; then
  export KESTREL_DEMO_SCENE=artifacts
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-artifacts}"
elif [ "$factoryruns" = 1 ]; then
  export KESTREL_DEMO_SCENE=factory-runs
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-factory-runs}"
elif [ "$designreview" = 1 ]; then
  export KESTREL_DEMO_SCENE=design-review
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-design-review}"
elif [ "$prworkflow" = 1 ]; then
  export KESTREL_DEMO_SCENE=pr-workflow
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-pr-workflow}"
elif [ "$tickets" = 1 ]; then
  export KESTREL_DEMO_SCENE=tickets
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-tickets}"
elif [ "$release" = 1 ]; then
  export KESTREL_DEMO_SCENE=release
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-release}"
elif [ "$sidebar" = 1 ]; then
  export KESTREL_DEMO_SCENE=sidebar
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-sidebar}"
elif [ "$reviews" = 1 ]; then
  export KESTREL_DEMO_SCENE=story-reviews
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-story-reviews}"
elif [ "$story" = 1 ]; then
  export KESTREL_DEMO_SCENE=story
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo-story}"
else
  DIR="${KESTREL_DEMO_DIR:-$HOME/.kestrel-demo}"
fi

if [ "$fresh" = 1 ]; then
  # Only ever the demo's own folder: it must be named for the demo and hold nothing but what the demo makes.
  case "$(basename "$DIR")" in
    *kestrel-demo*) ;;
    *) echo "!! refusing to delete $DIR: --fresh only removes a folder whose name contains 'kestrel-demo'" >&2; exit 1 ;;
  esac
  echo "==> Removing $DIR"
  rm -rf "$DIR"
fi

mkdir -p "$DIR"
echo "==> Opening the demo (data in $DIR)"
cd "$ROOT"
KESTREL_DEMO=1 KESTREL_DATA_DIR="$DIR" KESTREL_APP_USER_DATA="$DIR/app" exec pnpm dev:app
