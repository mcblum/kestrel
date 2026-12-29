#!/bin/sh
# The CI images (DEVELOPMENT.md, "CI images"). POSIX sh: `build` runs in Docker's Alpine image, which has no Node.
#
#   image.sh tag <node|browser>              the image's tag: a hash of everything that decides its contents
#   image.sh build <node|browser> [--push]   build it, try it without a network, and with --push publish it
#   image.sh note                            in a job: say when the image's packages are behind pnpm-lock.yaml
#
# build reads CI_IMAGE_REPOSITORY, the registry path the image's name is added to (<repository>/ci-node:<tag>). The
# address is configuration: this file is public.
set -eu
cd "$(dirname "$0")/../../.."
images=scripts/ci/images

lockfile_hash() { sha256sum pnpm-lock.yaml | cut -c1-16; }
pnpm_version() { sed -n 's/^ *"packageManager": *"pnpm@\([0-9.]*\).*/\1/p' package.json; }
dockerfile() {
  case "${1:-}" in
    node|browser) echo "$images/$1.Dockerfile" ;;
    *) echo "image.sh: name an image, node or browser" >&2; return 2 ;;
  esac
}
tag() {
  file=$(dockerfile "${1:-}")
  { cat "$file" pnpm-lock.yaml pnpm-workspace.yaml; pnpm_version; } | sha256sum | cut -c1-16
}

# Install this checkout's dependencies in a new container with no network, then use them: it fails if the store lacks a
# package, pnpm would be downloaded, node-pty is not compiled, or Playwright cannot find its Chromium.
smoke() {
  if [ "$1" = node ]; then
    flags=''
    try='require("node-pty").spawn("true", [], {}).onExit(({ exitCode }) => process.exit(exitCode))'
  else
    flags='--ignore-scripts'
    try='require("playwright-core").chromium.launch().then(async b => { const p = await b.newPage(); await p.setContent("<title>ok</title>"); if (await p.title() !== "ok") throw new Error("no page"); await b.close(); })'
  fi
  # shellcheck disable=SC2046 # one argument a manifest; no path here has a space
  tar -cf - pnpm-lock.yaml pnpm-workspace.yaml scripts/enable-git-hooks.mjs \
    $(find . -name node_modules -prune -o -name package.json -print) |
    docker run -i --rm --network none -e CI=true -e ELECTRON_SKIP_BINARY_DOWNLOAD=1 -e "FLAGS=$flags" -e "TRY=$try" "$2" \
      sh -ec 'mkdir /smoke; cd /smoke; tar -xf -; pnpm install --frozen-lockfile --offline $FLAGS; cd server; node -e "$TRY"'
}

# Whether the registry already holds this tag: 0 yes, 1 no. Anything but a clear answer ends the job, because a push
# would then replace a published image. (`docker manifest inspect` can report a registry's error as a missing image.)
published() {
  host=${CI_IMAGE_REPOSITORY%%/*}
  path=${CI_IMAGE_REPOSITORY#*/}
  if [ "$(wget -q -T 20 -O - "https://$host/v2/")" != '{}' ]; then
    echo "The registry does not answer as one, so nothing is built." >&2
    exit 1
  fi
  if answer=$(wget -T 20 -O - "https://$host/v2/$path/ci-$1/tags/list" 2>"$work/error"); then
    # The whole answer has to be this image's list: a truncated one, or another image's, says nothing about the tag.
    if printf '%s' "$answer" | tr '\n' ' ' |
      grep -Eqx "\\{\"name\":\"$path/ci-$1\",\"tags\":(null|\\[(\"[A-Za-z0-9_.-]+\"(,\"[A-Za-z0-9_.-]+\")*)?\\])\\} *"; then
      case "$answer" in *"\"$2\""*) return 0 ;; *) return 1 ;; esac
    fi
    printf 'It answered: %s\n' "$answer" | cut -c1-500 >&2
  elif grep -q ' 404' "$work/error"; then
    return 1 # no image of this name yet
  fi
  cat "$work/error" >&2
  echo "The registry did not say whether ci-$1:$2 exists, so nothing is built." >&2
  exit 1
}

build() {
  name=${1:-}
  file=$(dockerfile "$name")
  : "${CI_IMAGE_REPOSITORY:?is not set}"
  tag=$(tag "$name")
  ref="$CI_IMAGE_REPOSITORY/ci-$name:$tag"
  work=$(mktemp -d)
  trap 'status=$?; rm -rf "$work"; [ "$status" = 0 ] || echo "image.sh: failed while $step" >&2' EXIT
  step="asking the registry about $ref"
  # An image already there is neither used nor replaced: anyone who can reach the registry may have pushed it.
  if [ "${2:-}" = --push ] && published "$name" "$tag"; then
    echo "Already in the registry: $ref" >&2
    echo "The log of the job that pushed it has its digest. If no job did, change $file (a comment will do) for a new tag." >&2
    exit 1
  fi
  step="building $ref"
  echo "==> $step"
  # Only the pnpm files are given to the build, so no source code can end up in the image.
  mkdir "$work/context"
  cp pnpm-lock.yaml pnpm-workspace.yaml "$work/context/"
  docker build --pull -f "$file" --build-arg "PNPM_VERSION=$(pnpm_version)" \
    --build-arg "LOCKFILE_HASH=$(lockfile_hash)" -t "$ref" "$work/context"
  step="trying $ref without a network"
  echo "==> $step"
  smoke "$name" "$ref"
  if [ "${2:-}" != --push ]; then echo "Built and tried, not pushed: $ref"; return 0; fi
  step="pushing $ref"
  echo "==> $step"
  # Shown as it goes: Docker names each layer it sends and retries. A pipe hides its exit status, so that goes in a file.
  { docker push "$ref" 2>&1 || : > "$work/push-failed"; } | tee "$work/push"
  [ ! -e "$work/push-failed" ] || exit 1
  digest=$(sed -n 's/.*digest: \(sha256:[0-9a-f]\{64\}\).*/\1/p' "$work/push" | tail -n 1)
  [ -n "$digest" ] || { echo "docker push named no digest for $ref" >&2; exit 1; }
  # By digest, so what runs is what was tried here even if the tag is moved.
  echo "To use it, set the jobs' image in .gitlab-ci.yml to: $ref@$digest"
}

note() {
  # Set only in our images.
  [ -n "${KESTREL_CI_IMAGE_LOCKFILE:-}" ] || return 0
  now=$(lockfile_hash)
  [ "$KESTREL_CI_IMAGE_LOCKFILE" != "$now" ] || return 0
  echo "NOTE: this CI image was built for another pnpm-lock.yaml (image $KESTREL_CI_IMAGE_LOCKFILE, checkout $now)."
  echo "      Nothing is wrong: pnpm downloads what is missing. Rebuild the image to make this faster (DEVELOPMENT.md, \"CI images\")."
}

case "${1:-}" in
  tag) tag "${2:-}" ;;
  build) build "${2:-}" "${3:-}" ;;
  note) note ;;
  *) echo "usage: image.sh tag <node|browser> | build <node|browser> [--push] | note" >&2; exit 2 ;;
esac
