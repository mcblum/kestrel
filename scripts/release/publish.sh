#!/usr/bin/env bash
# Publish signed Mac artifacts, desktop artifacts, or worker bundles.
# The default accepts a signed Mac folder and any accompanying artifacts for manual recovery.
# CI uses --mac-only or --companion desktop|node to publish each independently.
# --dry-run performs read-only lookups and prints planned writes.
# Environment (names only; nothing secret is in the repo):
#   KESTREL_GITLAB_TOKEN      api-scoped token; else the keychain item (account vireo, service gitlab-token)
#   GITLAB_HOST               default starfish.nationalmachine.io
#   KESTREL_RELEASES_PROJECT  default kestrel/releases
#   GITLAB_UPLOAD_HOST        optional direct URL for the big uploads (e.g. the GitLab box on the
#                             LAN, past the edge's upload cap); the Host header is set for it
#   KESTREL_NODE_DIR          where the worker node's bundles are; default dist/node
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HOST="${GITLAB_HOST:-starfish.nationalmachine.io}"
PUBLIC="https://$HOST"
PROJECT="${KESTREL_RELEASES_PROJECT:-kestrel/releases}"
PACKAGE="kestrel"
UPLOAD="${GITLAB_UPLOAD_HOST:-$PUBLIC}"
DIR="$ROOT/dist/release"
NODE_DIR="${KESTREL_NODE_DIR:-$ROOT/dist/node}"
DRY=0; MODE=all
while [ $# -gt 0 ]; do
  case "$1" in
    --mac-only) MODE=mac ;;
    --companion)
      MODE="${2:?--companion needs desktop or node}"; shift
      case "$MODE" in desktop|node) ;; *) echo "Unknown companion $MODE" >&2; exit 2 ;; esac ;;
    --dry-run) DRY=1 ;;
    --dir) DIR="$(cd "${2:?--dir needs a folder}" && pwd)"; shift ;;
    -h|--help) echo "Usage: publish.sh [--dry-run] [--dir PATH] [--mac-only | --companion desktop|node]"; exit 0 ;;
    *) echo "!! unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
fail() { echo "!! publish: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

ZIP=""; DMG=""
if [ "$MODE" = desktop ] || [ "$MODE" = node ]; then
  VERSION="$(node -p "require(process.argv[1]).version" "$ROOT/app/package.json")"
  CHANNEL="$(node "$ROOT/scripts/release/version.mjs" channel "$VERSION")"
else
  # Every Mac build writes beta-mac.yml (a release writes latest-mac.yml beside it); a folder made
  # before there was a beta channel has latest-mac.yml alone.
  MAC_FEED="$DIR/beta-mac.yml"; [ -f "$MAC_FEED" ] || MAC_FEED="$DIR/latest-mac.yml"
  VERSION="$(sed -n 's/^version: *//p' "$MAC_FEED" 2>/dev/null | head -1)"
  [ -n "$VERSION" ] || fail "no release in $DIR (run scripts/release/make-release.sh)"
  CHANNEL="$(node "$ROOT/scripts/release/version.mjs" channel "$VERSION")" || fail "$MAC_FEED says $VERSION, which cannot be published"
  ZIP="Kestrel-$VERSION-arm64-mac.zip"
  DMG="Kestrel-$VERSION-arm64.dmg"
  for f in "$ZIP" "$ZIP.blockmap" "$DMG"; do [ -f "$DIR/$f" ] || fail "missing $DIR/$f"; done
  if [ "$CHANNEL" = stable ]; then
    [ "$(sed -n 's/^version: *//p' "$DIR/latest-mac.yml" 2>/dev/null | head -1)" = "$VERSION" ] || fail "latest-mac.yml in $DIR does not say $VERSION"
    [ -f "$DIR/Kestrel.dmg" ] || fail "missing $DIR/Kestrel.dmg"
    cmp -s "$DIR/$DMG" "$DIR/Kestrel.dmg" || fail "Kestrel.dmg is not the same file as $DMG"
  fi
fi

# The other platforms' builds of this version, when they are here. Each line of OTHERS is
# "<platform> <arch> <feed file> <artifact> <permanent download name>".
OTHERS=""
other() { # platform arch feed artifact permalink
  [ -f "$DIR/$4" ] || return 0
  [ -f "$DIR/$3" ] || fail "$4 is here without its feed $3 (run scripts/release/make-release-desktop.sh)"
  local said; said="$(sed -n 's/^version: *//p' "$DIR/$3" | head -1)"
  [ "$said" = "$VERSION" ] || fail "$3 says ${said:-nothing}, the publication version is $VERSION"
  grep -q "url: $4$" "$DIR/$3" || fail "$3 does not name $4"
  OTHERS="$OTHERS$1 $2 $3 $4 $5"$'\n'
}
feed_of() { node "$ROOT/scripts/release/version.mjs" feed "$VERSION" "$1" "$2"; }
if [ "$MODE" = all ] || [ "$MODE" = desktop ]; then
  other win x64 "$(feed_of win x64)" "Kestrel-Setup-$VERSION-x64.exe" Kestrel-Setup.exe
  other linux x64 "$(feed_of linux x64)" "Kestrel-$VERSION-x86_64.AppImage" Kestrel.AppImage
  other linux arm64 "$(feed_of linux arm64)" "Kestrel-$VERSION-arm64.AppImage" Kestrel-arm64.AppImage
  DEBS=""
  for arch in amd64 arm64; do
    deb="Kestrel-$VERSION-$arch.deb"
    [ ! -f "$DIR/$deb" ] || DEBS="$DEBS $deb"
  done
else
  DEBS=""
fi
OTHER_FILES="$DEBS"
while read -r _ _ feed artifact _; do
  [ -n "${artifact:-}" ] || continue
  OTHER_FILES="$OTHER_FILES $artifact"
  [ ! -f "$DIR/$artifact.blockmap" ] || OTHER_FILES="$OTHER_FILES $artifact.blockmap"
done <<< "$OTHERS"
[ "$MODE" != desktop ] || [ -n "$OTHERS" ] || fail "no desktop packages of $VERSION in $DIR"

# The worker node's bundles of this version, by architecture, when they are here.
NODE_ARCHES=""
NODE_FILES=""
if [ "$MODE" = all ] || [ "$MODE" = node ]; then
  for arch in x64 arm64; do
    f="kestrel-node-linux-$arch.tar.gz"
    [ -f "$NODE_DIR/$f" ] || continue
    [ -f "$NODE_DIR/$f.sha256" ] || fail "$f is here without its checksum $f.sha256 (scripts/release/node-bundle/build.sh)"
    NODE_ARCHES="$NODE_ARCHES $arch"
    NODE_FILES="$NODE_FILES $f $f.sha256"
  done
fi
[ "$MODE" != node ] || [ -n "$NODE_FILES" ] || { echo "No worker bundles to publish."; exit 0; }
# Where a file to upload is: the node's bundles in NODE_DIR, everything else in DIR.
source_of() { case "$1" in kestrel-node-*) echo "$NODE_DIR/$1" ;; *) echo "$DIR/$1" ;; esac; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The release's notes on the host are whats-new/<version>.md, the same file the app shows (release-notes.mjs).
# Read before anything is sent, so a release without them stops here.
NOTES_BODY=""
if [ "$CHANNEL" = stable ]; then
  said="$(node "$ROOT/scripts/release/release-notes.mjs" check "$VERSION" 2>&1)" || fail "${said#!! }"
  node "$ROOT/scripts/release/release-notes.mjs" body "$VERSION" > "$WORK/notes.md" || fail "could not read the notes of $VERSION"
  NOTES_BODY="$WORK/notes.md"
fi

# ---- 1. checks ------------------------------------------------------------------------------
if [ -n "$DMG" ]; then
  step "Check Kestrel $VERSION ($CHANNEL): signing, notarization and private-string scan"
  xcrun stapler validate "$DIR/$DMG" >/dev/null || fail "the DMG has no stapled notarization ticket"
  spctl -a -t open --context context:primary-signature "$DIR/$DMG" 2>/dev/null || fail "Gatekeeper rejects the DMG"
  ditto -x -k "$DIR/$ZIP" "$WORK/zip"
  APP="$WORK/zip/Kestrel.app"
  [ -d "$APP" ] || fail "the zip does not hold Kestrel.app at its top"
  codesign --verify --deep --strict "$APP" 2>/dev/null || fail "the app in the zip does not verify"
  xcrun stapler validate "$APP" >/dev/null || fail "the app in the zip has no stapled ticket"
  spctl -a -t exec "$APP" 2>/dev/null || fail "Gatekeeper rejects the app in the zip"
  zipped_version="$(plutil -extract CFBundleShortVersionString raw "$APP/Contents/Info.plist")"
  [ "$zipped_version" = "$VERSION" ] || fail "the zip holds Kestrel $zipped_version, the feed says $VERSION"
  echo "    DMG and app: signed, notarized, stapled; Gatekeeper accepts both"

fi

# ---- token ---------------------------------------------------------------------------------
TOKEN="${KESTREL_GITLAB_TOKEN:-$(security find-generic-password -a vireo -s gitlab-token -w 2>/dev/null || true)}"
[ -n "$TOKEN" ] || fail "no GitLab token: set KESTREL_GITLAB_TOKEN or store one in the keychain (account vireo, service gitlab-token)"
# The token goes to curl and grep in files, never on a command line or in the output.
HEADER="$WORK/auth-header"
PRIVATE="$WORK/private-strings"
EMAIL="$(git -C "$ROOT" config user.email || true)"
( umask 077
  printf 'PRIVATE-TOKEN: %s\n' "$TOKEN" > "$HEADER"
  {
    # Vendor binaries can embed /root/ from their build environment. Scan only named user homes.
    case "$HOME" in /Users/?*|/home/?*) printf '%s\n' "$HOME/" ;; esac
    printf '%s\n' "$TOKEN"
    [ -z "$EMAIL" ] || printf '%s\n' "$EMAIL"
  } > "$PRIVATE" )
unset TOKEN
# A GitLab token's shape. (The bare prefix is not enough: the Claude binary and the Agent SDK carry
# secret-scanner rules that name it.)
TOKEN_SHAPE='glpat-[A-Za-z0-9_-]{20,}'
private_in() { grep -qaF -f "$PRIVATE" "$@" 2>/dev/null || grep -qaE "$TOKEN_SHAPE" "$@" 2>/dev/null; }

# Scan for the named user home when applicable, the owner's email and tokens.
if [ -n "$ZIP" ]; then
  unzip -Z1 "$DIR/$ZIP" > "$WORK/zip-list"
  ! private_in "$WORK/zip-list" || fail "a file name in the zip contains a private string"
  for f in "$DIR/latest-mac.yml" "$DIR/beta-mac.yml"; do [ ! -f "$f" ] || ! private_in "$f" || fail "${f##*/} contains a private string"; done
  hits="$( { grep -rlaF -f "$PRIVATE" "$APP"; grep -rlaE "$TOKEN_SHAPE" "$APP"; } 2>/dev/null | sed "s|$WORK/zip/||" | sort -u | head -5 || true)"
  [ -z "$hits" ] || { echo "$hits" >&2; fail "files in the app contain a private string (listed above)"; }
  echo "    private-string scan passed for the zip's names, the app's files and the feeds"
fi
while read -r platform arch feed artifact _; do
  [ -n "${artifact:-}" ] || continue
  ! private_in "$DIR/$feed" || fail "$feed contains a private string"
  echo "    also publishing $artifact ($platform $arch; not code-signed, its contents are not opened here)"
done <<< "$OTHERS"

for arch in x64 arm64; do
  f="kestrel-node-linux-$arch.tar.gz"
  case " $NODE_ARCHES " in *" $arch "*) ;; *) echo "    no worker node bundle for linux-$arch in $NODE_DIR: not published"; continue ;; esac
  grep -q "^[0-9a-f]\{64\}  $f\$" "$NODE_DIR/$f.sha256" || fail "$f.sha256 is not one checksum line for $f"
  [ "$(cut -d' ' -f1 "$NODE_DIR/$f.sha256")" = "$(shasum -a 256 "$NODE_DIR/$f" | cut -d' ' -f1)" ] || fail "$f does not match its checksum"
  mkdir -p "$WORK/node-$arch"
  tar -xzf "$NODE_DIR/$f" -C "$WORK/node-$arch" || fail "$f does not unpack"
  said="$(tr -d '[:space:]' < "$WORK/node-$arch/VERSION" 2>/dev/null || true)"
  [ "$said" = "$VERSION" ] || fail "$f holds ${said:-no version}, the publication version is $VERSION"
  hits="$( { grep -rlaF -f "$PRIVATE" "$WORK/node-$arch"; grep -rlaE "$TOKEN_SHAPE" "$WORK/node-$arch"; } 2>/dev/null | sed "s|$WORK/||" | sort -u | head -5 || true)"
  [ -z "$hits" ] || { echo "$hits" >&2; fail "files in $f contain a private string (listed above)"; }
  rm -rf "$WORK/node-$arch"
  echo "    also publishing $f (worker node, linux $arch; checksum, version and private-string scan passed)"
done

# ---- API -------------------------------------------------------------------------------------
ENC_PROJECT="$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$PROJECT")"

api_get() { # path -> body on stdout; fails on HTTP errors
  echo "    GET  $PUBLIC/api/v4$1" >&2
  curl -fsS -H @"$HEADER" "$PUBLIC/api/v4$1"
}
api_send() { # method path [curl args...]: printed only on --dry-run
  local method="$1" path="$2"; shift 2
  if [ "$DRY" = 1 ]; then echo "    (dry run) $method $PUBLIC/api/v4$path $*" >&2; return 0; fi
  echo "    $method $PUBLIC/api/v4$path" >&2
  curl -fsS -X "$method" -H @"$HEADER" "$@" "$PUBLIC/api/v4$path"
}
json() { local expr="$1"; shift; python3 -c "import json,sys; d=json.load(sys.stdin); print($expr)" "$@"; }

step "Project $PROJECT on $HOST"
PROJ_JSON="$(api_get "/projects/$ENC_PROJECT")" || fail "cannot read $PROJECT (does it exist, and can the token see it?)"
PROJECT_ID="$(echo "$PROJ_JSON" | json 'd["id"]')"
VISIBILITY="$(echo "$PROJ_JSON" | json 'd.get("visibility")')"
DEFAULT_BRANCH="$(echo "$PROJ_JSON" | json 'd.get("default_branch") or ""')"
[ "$VISIBILITY" = "public" ] || fail "$PROJECT is $VISIBILITY; the updater and the download need it public"
echo "    id $PROJECT_ID, public, default branch ${DEFAULT_BRANCH:-none yet}"
[ -z "$DEFAULT_BRANCH" ] || [ "$DEFAULT_BRANCH" = "main" ] || fail "$PROJECT's default branch is $DEFAULT_BRANCH; the feed URL reads main"
REGISTRY="$PUBLIC/api/v4/projects/$PROJECT_ID/packages/generic/$PACKAGE/$VERSION/"
RAW="$PUBLIC/$PROJECT/-/raw/main/"
MAC_FEED_NAME="$(feed_of mac arm64)"

# Read the exact file and distinguish a missing file from an unavailable service.
read_public() {
  local url="$1" file="$2" code
  code="$(curl -sSL --max-time 60 -o "$file" -w '%{http_code}' "$url?nocache=$(date +%s)-$RANDOM")" || fail "could not read $url"
  case "$code" in
    200) [ -s "$file" ] || fail "$url is empty" ;;
    404) : > "$file" ;;
    *) fail "$url returned HTTP $code" ;;
  esac
}
file_version() {
  local name="$1" file="$2" served
  case "$name" in
    *.sh) served="$(sed -n 's/^KESTREL_LATEST=//p' "$file")" ;;
    *) served="$(sed -n 's/^version: *//p' "$file" | tr -d "'\"\r ")" ;;
  esac
  node "$ROOT/scripts/release/version.mjs" channel "$served" >/dev/null || fail "invalid version in $name"
  printf '%s\n' "$served"
}
live_version() {
  read_public "$RAW$1" "$WORK/live"
  [ -s "$WORK/live" ] || return 0
  file_version "$1" "$WORK/live"
}
newer() { node "$ROOT/scripts/release/version.mjs" newer "$1" "$2"; }

LIVE_STABLE="$(live_version latest-mac.yml)"
LIVE_BETA="$(live_version beta-mac.yml)"
if [ -z "$ZIP" ]; then
  mac_version="$LIVE_STABLE"
  if [ "$CHANNEL" = beta ]; then
    mac_version="$LIVE_BETA"
    if ! newer "$VERSION" "$LIVE_STABLE"; then echo "Stable macOS supersedes $VERSION."; exit 0; fi
  fi
  if [ "$mac_version" != "$VERSION" ]; then
    if [ -n "$mac_version" ] && newer "$mac_version" "$VERSION"; then echo "macOS $mac_version supersedes $VERSION."; exit 0; fi
    fail "macOS $VERSION is not live yet; retry this job after its publication"
  fi
else
  due=0
  said="$(node "$ROOT/scripts/release/version.mjs" due "$VERSION" "$LIVE_STABLE" "$LIVE_BETA")" || due=$?
  case "$due" in
    0) ;;
    1) echo "$said"; exit 0 ;;
    *) fail "$said" ;;
  esac
fi

if [ "$CHANNEL" = stable ] && [ -n "$OTHER_FILES" ]; then
  (cd "$ROOT" && KESTREL_SMOKE_VERSION="$VERSION" KESTREL_SMOKE_ARTIFACTS="$DIR" bash scripts/release/desktop-smoke.sh verify)
fi

# Existing package files are immutable. A retry can resume after any successful PUT.
step "Upload to the package registry ($PACKAGE $VERSION)"
UPLOAD_ARGS=()
# The direct upload route (the GitLab box itself) needs the public name; the public route must not get one.
[ "$UPLOAD" = "$PUBLIC" ] || UPLOAD_ARGS=(--http1.1 -H "Host: $HOST")
MAC_FILES=""
[ -z "$ZIP" ] || MAC_FILES="$ZIP $ZIP.blockmap $DMG"
for f in $MAC_FILES $OTHER_FILES $NODE_FILES; do
  code="$(curl -sSLI --max-time 60 -o /dev/null -w '%{http_code}' "$REGISTRY$f")" || fail "checking $f failed"
  case "$code" in
    200)
      uploaded="$(curl -fsSL --max-time 1800 "$REGISTRY$f" | shasum -a 256 | cut -d' ' -f1)" || fail "reading existing $f failed"
      [ "$uploaded" = "$(shasum -a 256 "$(source_of "$f")" | cut -d' ' -f1)" ] || fail "existing $f differs; retry with the original artifact"
      continue ;;
    404) ;;
    *) fail "checking $f returned HTTP $code" ;;
  esac
  path="/projects/$PROJECT_ID/packages/generic/$PACKAGE/$VERSION/$f"
  if [ "$DRY" = 1 ]; then echo "    (dry run) PUT $UPLOAD/api/v4$path  <- $f ($(du -h "$(source_of "$f")" | cut -f1))"; continue; fi
  echo "    PUT  $UPLOAD/api/v4$path" >&2
  curl -fsS --max-time 1800 -X PUT -H @"$HEADER" "${UPLOAD_ARGS[@]+"${UPLOAD_ARGS[@]}"}" --upload-file "$(source_of "$f")" "$UPLOAD/api/v4$path" >/dev/null \
    || fail "uploading $f failed"
done

# A Release hangs its tag on a ref: an empty project gets a first commit on main.
if [ -z "$DEFAULT_BRANCH" ]; then
  readme="$(printf '# Kestrel releases\n\nDownloads and the update feeds for Kestrel.\n\n- Download: %s/%s/-/releases/permalink/latest/downloads/Kestrel.dmg\n- Update feed: %s\n' "$PUBLIC" "$PROJECT" "${RAW}latest-mac.yml")"
  python3 -c 'import json,sys; print(json.dumps({"branch":"main","content":sys.argv[1],"commit_message":"Kestrel releases"}))' "$readme" > "$WORK/readme.json"
  api_send POST "/projects/$PROJECT_ID/repository/files/README.md" -H "Content-Type: application/json" --data @"$WORK/readme.json" >/dev/null
fi

# ---- 4. the release --------------------------------------------------------------------------
if [ "$CHANNEL" = beta ]; then
  step "No Release for a beta"
  echo "    Publishing to the beta channel"
else
step "Release v$VERSION"
printf '%s' "$OTHERS" > "$WORK/others"
python3 - "$VERSION" "$REGISTRY" "$ZIP" "$DMG" "$WORK/others" "$NOTES_BODY" "$NODE_ARCHES" "${RAW}install.sh" "$DEBS" > "$WORK/release.json" <<'PY'
import json, sys
v, registry, zip_name, dmg, others, notes, node_arches, installer, debs = sys.argv[1:10]
links = [
    {"name": "Kestrel.dmg", "url": registry + dmg, "filepath": "/Kestrel.dmg", "link_type": "package"},
    {"name": zip_name, "url": registry + zip_name, "filepath": f"/{zip_name}", "link_type": "package"},
] if zip_name else []
text = [open(notes).read().strip(), "## Download"] if notes else [f"Kestrel {v}."]
text += ["**Mac** (Apple Silicon, macOS 12 or later): download Kestrel.dmg, open it, and drag Kestrel to Applications. Signed with Developer ID and notarized."]
for line in open(others).read().splitlines():
    platform, arch, _feed, artifact, permalink = line.split()
    links.append({"name": permalink, "url": registry + artifact, "filepath": f"/{permalink}", "link_type": "package"})
    if platform == "win":
        text.append(f"**Windows** ({arch}): download and run {permalink}. It is not code-signed yet, so Windows SmartScreen asks before it runs.")
    else:
        text.append(f"**Portable Linux AppImage** ({arch}): download {permalink}, make it executable (`chmod +x`) and run it. It requires FUSE 2 and permission to create unprivileged user namespaces. On stock Ubuntu 24.04, install the .deb instead.")
for deb in debs.split():
    arch = deb.rsplit("-", 1)[1].split(".")[0]
    name = f"Kestrel-{arch}.deb"
    links.append({"name": name, "url": registry + deb, "filepath": "/" + name, "link_type": "package"})
    text.append(f"**Ubuntu and Debian** ({arch}): download {name} and install it with `sudo apt install ./{name}`. Open Kestrel from Applications. To update, install the newer package.")
node_arches = node_arches.split()
for arch in node_arches:
    for name in (f"kestrel-node-linux-{arch}.tar.gz", f"kestrel-node-linux-{arch}.tar.gz.sha256"):
        links.append({"name": name, "url": registry + name, "filepath": f"/{name}", "link_type": "package"})
if node_arches:
    text.append(f"**Linux worker node** ({', '.join(node_arches)}): on the server, as the user it will run as, `curl -fsSL {installer} | sh`. It needs no administrator; the bundles and their checksums are below.")
text.append("Windows and Linux downloads appear here after native smoke passes. Their in-app updates become available when their feeds advance.")
text.append(f"Linux worker bundles appear when available. Install with `curl -fsSL {installer} | sh`.")
print(json.dumps({"tag_name": f"v{v}", "ref": "main", "name": f"Kestrel {v}", "description": "\n\n".join(text), "assets": {"links": links}}))
PY
release="/projects/$PROJECT_ID/releases/v$VERSION"
code="$(curl -sS --max-time 60 -o "$WORK/release-live.json" -w '%{http_code}' -H @"$HEADER" "$PUBLIC/api/v4$release")"
case "$code" in
  404)
    [ -n "$ZIP" ] || fail "the Mac release v$VERSION is missing"
    api_send POST "/projects/$PROJECT_ID/releases" -H "Content-Type: application/json" --data @"$WORK/release.json" >/dev/null ;;
  200)
    python3 - "$WORK/release-live.json" "$WORK/release.json" "$WORK" <<'PYLINKS'
import json, pathlib, sys

live, planned = [json.load(open(path))["assets"]["links"] for path in sys.argv[1:3]]
for index, link in enumerate(planned):
    matches = [item for item in live if item["name"] == link["name"] or item["url"] == link["url"]]
    if matches:
        if len(matches) != 1 or any(matches[0][key] != link[key] for key in ("name", "url")):
            sys.exit(f"Conflicting release link: {link['name']}")
        if not matches[0].get("direct_asset_url", "").endswith("/downloads" + link["filepath"]):
            sys.exit(f"Conflicting download path: {link['name']}")
        continue
    link["direct_asset_path"] = link.pop("filepath")
    (pathlib.Path(sys.argv[3]) / f"link-{index}.json").write_text(json.dumps(link))
PYLINKS
    for link in "$WORK"/link-*.json; do
      [ -f "$link" ] || continue
      api_send POST "$release/assets/links" -H "Content-Type: application/json" --data @"$link" >/dev/null
    done ;;
  *) fail "reading v$VERSION returned HTTP $code" ;;
esac
fi

# ---- 5. the feeds ----------------------------------------------------------------------------
step "Feeds on main"
COMMITTED=""
commit_file() { # name local-file: committed to main of the releases project as <name>
  local name="$1" file="$2" current="" last_commit="" method path code
  path="/projects/$PROJECT_ID/repository/files/$name"
  code="$(curl -sS --max-time 60 -o "$WORK/file.json" -w '%{http_code}' -H @"$HEADER" "$PUBLIC/api/v4$path?ref=main")"
  case "$code" in
    200)
      last_commit="$(json 'd["last_commit_id"]' < "$WORK/file.json")"
      python3 -c 'import base64,json,sys; sys.stdout.buffer.write(base64.b64decode(json.load(sys.stdin)["content"]))' < "$WORK/file.json" > "$WORK/live"
      current="$(file_version "$name" "$WORK/live")" || exit 1
      method=PUT ;;
    404) method=POST ;;
    *) fail "reading $name returned HTTP $code" ;;
  esac
  if [ -n "$current" ] && newer "$current" "$VERSION"; then
    echo "    $name already serves newer $current"
    return 0
  fi
  if [ "$current" = "$VERSION" ] && diff -q <(sed '/^releaseDate:/d' "$file") <(sed '/^releaseDate:/d' "$WORK/live") >/dev/null; then
    COMMITTED="$COMMITTED $name"
    return 0
  fi
  python3 - "$file" "$VERSION" "$name" "$last_commit" > "$WORK/feed.json" <<'PYFILE'
import json, sys

file, version, name, last_commit = sys.argv[1:]
payload = {"branch": "main", "content": open(file).read(), "commit_message": f"Kestrel {version} ({name})"}
if last_commit:
    payload["last_commit_id"] = last_commit
print(json.dumps(payload))
PYFILE
  api_send "$method" "$path" -H "Content-Type: application/json" --data @"$WORK/feed.json" >/dev/null
  COMMITTED="$COMMITTED $name"
}
commit_feed() { # platform arch feed-file-name
  local platform="$1" arch="$2" name="$3"
  node "$ROOT/scripts/release/write-feed.mjs" --dir "$DIR" --version "$VERSION" --platform "$platform" --arch "$arch" --base "$REGISTRY" --out "$WORK/$name" >/dev/null
  ! private_in "$WORK/$name" || fail "$name contains a private string"
  echo "    $name:"; sed 's/^/      /' "$WORK/$name"
  commit_file "$name" "$WORK/$name"
}
# Each platform's feeds, from the channel rule: a beta's beta feed; a release's own feed, then its
# beta twin unless the beta feed serves a newer beta (version.mjs feeds).
commit_feeds() { # platform arch
  local name
  for name in $(node "$ROOT/scripts/release/version.mjs" feeds "$VERSION" "$LIVE_BETA" "$1" "$2"); do commit_feed "$1" "$2" "$name"; done
}
if [ "$CHANNEL" = stable ] && ! node "$ROOT/scripts/release/version.mjs" feeds "$VERSION" "$LIVE_BETA" | grep -qx beta-mac.yml; then
  echo "    the beta feed serves $LIVE_BETA, newer than $VERSION: beta copies keep it, and its feed is left alone"
fi
while read -r platform arch feed _ _; do
  [ -n "${feed:-}" ] || continue
  commit_feeds "$platform" "$arch"
done <<< "$OTHERS"
# The worker node's install scripts, beside the feeds, where their one-line commands fetch them. Each names the newest
# version of its channel, written in here, so the copy served is the feed: a beta writes install-beta.sh; a
# release writes install.sh, and install-beta.sh too unless the betas serve a newer beta (the beta-mac.yml
# rule, version.mjs feeds).
INSTALLERS=""
if [ -n "$NODE_ARCHES" ]; then
  [ "$CHANNEL" != stable ] || INSTALLERS="install.sh"
  if [ "$CHANNEL" = beta ] || node "$ROOT/scripts/release/version.mjs" feeds "$VERSION" "$LIVE_BETA" | grep -qx beta-mac.yml; then INSTALLERS="$INSTALLERS install-beta.sh"; fi
  for name in $INSTALLERS; do
    case "$name" in *-beta.sh) ch=beta ;; *) ch=stable ;; esac
    sed -e "s/^KESTREL_CHANNEL=.*/KESTREL_CHANNEL=$ch/" -e "s/^KESTREL_LATEST=.*/KESTREL_LATEST=$VERSION/" "$ROOT/scripts/release/install.sh" > "$WORK/$name"
    { grep -qx "KESTREL_CHANNEL=$ch" "$WORK/$name" && grep -qx "KESTREL_LATEST=$VERSION" "$WORK/$name"; } || fail "could not write $ch and $VERSION into $name"
    ! private_in "$WORK/$name" || fail "$name contains a private string"
    echo "    $name (the worker node's install for the ${ch} channel, naming $VERSION, for linux:$NODE_ARCHES)"
    commit_file "$name" "$WORK/$name"
  done
fi

if [ -n "$ZIP" ]; then
  # Mark Mac publication complete only after both eligible Mac feeds are written.
  for name in $(node "$ROOT/scripts/release/version.mjs" feeds "$VERSION" "$LIVE_BETA" mac arm64); do
    [ "$name" = "$MAC_FEED_NAME" ] || commit_feed mac arm64 "$name"
  done
  commit_feed mac arm64 "$MAC_FEED_NAME"
fi

if [ "$DRY" = 1 ]; then
  step "Dry run: nothing was changed"
  exit 0
fi

# ---- 6. verify, as an installed copy and a browser would (no token) -------------------------
step "Verify"
urls=""
for name in $COMMITTED; do
  served="$(curl -fsSL "$RAW$name?nocache=$(date +%s)-$RANDOM")" || fail "the public feed does not load: $RAW$name"
  case "$name" in
    *.sh) echo "$served" | grep -Fxq "KESTREL_LATEST=$VERSION" || fail "$name does not name $VERSION"; continue ;;
    *) echo "$served" | grep -Fxq "version: $VERSION" || fail "the public $name does not say $VERSION yet" ;;
  esac
  urls="$urls $(echo "$served" | sed -n 's/^ *- url: //p; s/^path: //p' | sort -u)"
done
permalinks=""
if [ "$CHANNEL" = stable ]; then
  downloads="$PUBLIC/$PROJECT/-/releases/v$VERSION/downloads"
  [ -z "$DMG" ] || permalinks="$downloads/Kestrel.dmg"
  while read -r _ _ feed _ permalink; do
    [ -n "${feed:-}" ] || continue
    permalinks="$permalinks $downloads/$permalink"
  done <<< "$OTHERS"
  for f in $DEBS; do permalinks="$permalinks $downloads/Kestrel-${f##*-}"; done
  for f in $NODE_FILES; do permalinks="$permalinks $downloads/$f"; done
fi
for f in $MAC_FILES $OTHER_FILES $NODE_FILES; do urls="$urls $REGISTRY$f"; done
for u in $(printf '%s\n' "$urls $permalinks" | tr ' ' '\n' | sort -u); do
  code="$(curl -sS -o /dev/null -I -L -w '%{http_code}' "$u")"
  [ "$code" = 200 ] || fail "$u answers $code"
  echo "    200  $u"
done
echo
if [ "$CHANNEL" = beta ]; then
  echo "Published Kestrel $VERSION to the beta channel only"
  for name in $COMMITTED; do echo "    feed:     $RAW$name"; done
  [ -z "$DMG" ] || echo "    download: $REGISTRY$DMG"
  echo "    (install it by hand once on a copy without the beta switch; it comes up on the beta channel)"
  echo "    latest-mac.yml, the permanent download link and the release notes are unchanged."
  for name in $INSTALLERS; do echo "    worker node (beta): curl -fsSL $RAW$name | sh"; done
else
  echo "Published Kestrel $VERSION"
  for name in $COMMITTED; do echo "    feed:     $RAW$name"; done
  for u in $permalinks; do echo "    download: $u"; done
  # No case inside $(...): macOS's bash 3.2 cannot parse its pattern's unbalanced ")".
  for name in $INSTALLERS; do
    case "$name" in *-beta.sh) beta=' (beta)' ;; *) beta='' ;; esac
    echo "    worker node$beta: curl -fsSL $RAW$name | sh"
  done
fi
