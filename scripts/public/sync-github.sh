#!/usr/bin/env bash
# The public copy of Kestrel on GitHub: this repository's tree at one commit, without the paths in
# exclude.txt, as one new commit on top of what GitHub has. GitHub never receives this repository's
# history, its commit authors or its commit bodies: only the tree, the commit's first line and its
# short id. A public pull request accepted upstream (pr-bridge) is also named, its accepted head,
# fetched from GitHub, becomes a second parent so GitHub shows it merged, and its public commits'
# authors are credited (below, "accepted public pull requests").
#
#   scripts/public/sync-github.sh --check          build the public tree and check it; push nothing
#   scripts/public/sync-github.sh                  the same, then commit it to GitHub and push
#
# The check refuses a tree with no LICENSE, with a path from exclude.txt in it, with a README that
# points at a left-out path, or with anything that looks private: a home folder path, a private
# network address, a key or token, or a line matching GITHUB_SYNC_DENY.
#
# Environment, names only (set as CI variables; nothing here is a secret's value):
#   GITHUB_SYNC_REPO          "owner/name" on GitHub. Required to push.
#   GITHUB_SYNC_KEY           a deploy key with write access: the private key, or the path of a
#                             file holding it (a File-type CI variable). Required to push.
#   GITHUB_SYNC_KNOWN_HOSTS   github.com's host keys, as known_hosts lines. When unset they are
#                             fetched with ssh-keyscan, which trusts the network at that moment.
#   GITHUB_SYNC_AUTHOR_NAME   the public commits' author. Required to push.
#   GITHUB_SYNC_AUTHOR_EMAIL  and address. Required to push. GitHub credits a commit to the account
#                             this address belongs to, so it must be one verified on your GitHub
#                             account, or that account's "<id>+<login>@users.noreply.github.com".
#                             There is no default: a made-up "<name>@users.noreply.github.com" is
#                             some other person's address, and they would get the credit.
#   GITHUB_SYNC_BRANCH        the branch on GitHub (default "main").
#   GITHUB_SYNC_REMOTE       for a test: any git remote to push to instead of GitHub (no key used).
#   GITHUB_SYNC_DENY          an extended regular expression that must match nothing in the tree,
#                             for what only you know to be private (an address, a host name).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
EXCLUDE="$ROOT/scripts/public/exclude.txt"
check_only=0
case "${1:-}" in
  --check) check_only=1 ;;
  "") ;;
  *) echo "unknown option: $1 (--check, or nothing)" >&2; exit 2 ;;
esac
fail() { echo "!! public tree: $*" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tree="$work/tree"
mkdir -p "$tree"

# ---- the tree: what is committed at HEAD, minus the left-out paths ------------------------------
excluded=()
while IFS= read -r line; do
  case "$line" in ""|\#*) continue ;; esac
  excluded+=("${line%/}")
done < "$EXCLUDE"
# They are never read, not only removed afterwards: a CI checkout does not have every file of design/ (.gitlab-ci.yml).
# Without --worktree-attributes git looks at each of them first, for a .gitattributes, and reports the ones it lacks.
git -C "$ROOT" archive --worktree-attributes HEAD -- . "${excluded[@]/#/:(exclude)}" | tar -x -C "$tree"

# ---- the check ----------------------------------------------------------------------------------
[ -s "$tree/LICENSE" ] || fail "there is no LICENSE"
for path in "${excluded[@]}"; do [ ! -e "$tree/$path" ] || fail "$path is still in the tree"; done
for path in "${excluded[@]}"; do
  case "$path" in .gitlab-ci.yml|.claude) continue ;; esac
  if grep -nF "]($path" "$tree/README.md" >&2; then fail "README.md links to $path, which the public copy leaves out"; fi
done

# Each pattern is something that should never be published. /Users/me and /Users/you are the
# made-up homes tests and docs use.
found=0
look() { # look <what it is> <extended regex> [grep -v filter]
  local hits
  hits="$(grep -rnIE -- "$2" "$tree" 2>/dev/null | grep -vE -- "${3:-^$}" | sed "s|^$tree/||" | cut -c1-200 || true)"
  [ -z "$hits" ] && return 0
  echo "!! $1:" >&2
  printf '%s\n' "$hits" | head -20 >&2
  found=1
}
look "a home folder path" '/(Users|home)/[A-Za-z0-9._-]+' '/(Users|home)/(me|you|[a-z]|runner|node|someone|dev|user|name|x|linuxbrew|\$|<|\{|[A-Za-z0-9._-]*example)([^A-Za-z0-9._-]|$)|pnpm-lock\.yaml'
look "a private network address" '(^|[^0-9.])(192\.168|10\.[0-9]{1,3})\.[0-9]{1,3}\.[0-9]{1,3}([^0-9]|$)' '10\.0\.0\.|192\.168\.[01]\.[0-9]+[^0-9]|pnpm-lock\.yaml'
look "a key or token" '(glpat-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|sk-ant-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)' 'scripts/public/sync-github\.sh'
if [ -n "${GITHUB_SYNC_DENY:-}" ]; then look "a line matching GITHUB_SYNC_DENY" "$GITHUB_SYNC_DENY"; fi
[ "$found" = 0 ] || fail "it holds what should not be published (above). Fix it, or leave the path out in scripts/public/exclude.txt."

files="$(find "$tree" -type f | wc -l | tr -d ' ')"
echo "==> public tree: $files files, ${#excluded[@]} paths left out, nothing private found"
if [ "$check_only" = 1 ]; then exit 0; fi

# ---- the push -----------------------------------------------------------------------------------
branch="${GITHUB_SYNC_BRANCH:-main}"
if [ -n "${GITHUB_SYNC_REMOTE:-}" ]; then
  # A test: any git remote (a local bare repository), with no key and no GitHub.
  remote="$GITHUB_SYNC_REMOTE"
else
  [ -n "${GITHUB_SYNC_REPO:-}" ] || fail "GITHUB_SYNC_REPO is not set (owner/name)"
  [ -n "${GITHUB_SYNC_KEY:-}" ] || fail "GITHUB_SYNC_KEY is not set (a deploy key with write access)"
  key="$work/key"
  # A key pasted into a CI variable form often arrives with CRLF line ends or without its last
  # newline, and ssh then cannot read it ("error in libcrypto"): both are put right here.
  if [ -f "$GITHUB_SYNC_KEY" ]; then tr -d '\r' < "$GITHUB_SYNC_KEY" > "$key"; else printf '%s' "$GITHUB_SYNC_KEY" | tr -d '\r' > "$key"; fi
  [ -z "$(tail -c 1 "$key")" ] || printf '\n' >> "$key"
  chmod 600 "$key"
  ssh-keygen -y -f "$key" >/dev/null 2>&1 || fail "GITHUB_SYNC_KEY is not a private key ssh can read. It must be the whole key, from the BEGIN line to the END line, with no passphrase."
  hosts="$work/known_hosts"
  if [ -n "${GITHUB_SYNC_KNOWN_HOSTS:-}" ]; then printf '%s\n' "$GITHUB_SYNC_KNOWN_HOSTS" > "$hosts"; else ssh-keyscan -t ed25519,rsa github.com > "$hosts" 2>/dev/null; fi
  [ -s "$hosts" ] || fail "no host key for github.com"
  export GIT_SSH_COMMAND="ssh -i $key -o IdentitiesOnly=yes -o UserKnownHostsFile=$hosts -o StrictHostKeyChecking=yes"
  remote="git@github.com:$GITHUB_SYNC_REPO.git"
fi

pub="$work/pub"
git init -q -b "$branch" "$pub"
git -C "$pub" remote add origin "$remote"
# An empty repository has no branch yet: the first sync makes its first commit.
if git -C "$pub" fetch -q --depth 1 origin "$branch" 2>/dev/null; then git -C "$pub" reset -q --soft FETCH_HEAD; fi
# The work tree becomes exactly the public tree: files gone from it are deleted on GitHub too.
git -C "$pub" --work-tree="$tree" add -A

# ---- accepted public pull requests -------------------------------------------------------------
# A public pull request taken in upstream (pr-bridge) arrives as commits carrying trailers: Public-PR
# (its address), Public-Commit (each public commit it came from) and, on the last, Public-Head (the
# head a maintainer accepted). When one of those lands between the last published source commit
# and this one, and the pull request's head on GitHub is still that exact head, the public commit
# gets that head as one more parent: GitHub then shows the pull request as merged, and its commits,
# already public, stay the contributor's. Parents are fetched from GitHub only, never from here, so
# no commit of this repository ever enters the public graph. Credit (Co-authored-by) is read from
# those public commits alone. Anything that does not hold (the head moved, a commit is missing, a
# left-out path in its tree) prevents attaching the parent. The accepted public objects can
# still supply credit if available. The bridge can close the PR with a link to the publication.
pr_parents=()
pr_lines=()
credits=()
last_source=""
if git -C "$pub" rev-parse -q --verify HEAD >/dev/null; then
  last_source="$(git -C "$pub" log -1 --format=%B HEAD | sed -n 's/^Source commit \([0-9a-f]\{7,40\}\)\.$/\1/p' | tail -1)"
fi
range=""
if [ -n "$last_source" ] && [ -n "${GITHUB_SYNC_REPO:-}" ] \
  && from="$(git -C "$ROOT" rev-parse -q --verify "$last_source^{commit}")" \
  && git -C "$ROOT" merge-base --is-ancestor "$from" HEAD; then
  range="$from..HEAD"
elif [ -n "$last_source" ] && [ -n "${GITHUB_SYNC_REPO:-}" ]; then
  echo "==> source commit $last_source is not in this history (is the clone shallow?); no pull request is marked merged"
fi
if [ -n "$range" ]; then
  pr_url_re="^https://github\.com/${GITHUB_SYNC_REPO//./\\.}/pull/([0-9]+)$"
  seen_prs=" "
  # Newest first, so a pull request imported twice is judged by the head it was last accepted at.
  for commit in $(git -C "$ROOT" rev-list "$range"); do
    url="$(git -C "$ROOT" log -1 --format='%(trailers:key=Public-PR,valueonly)' "$commit" )"
    accepted="$(git -C "$ROOT" log -1 --format='%(trailers:key=Public-Head,valueonly)' "$commit" )"
    [[ "$url" =~ $pr_url_re ]] || continue
    number="${BASH_REMATCH[1]}"
    [[ "$accepted" =~ ^[0-9a-f]{40}$ ]] || continue
    git -C "$ROOT" log -1 --format='%(trailers:key=Public-Commit,valueonly)' "$commit" | grep -Fxq "$accepted" || continue
    case "$seen_prs" in *" $number "*) continue ;; esac
    seen_prs="$seen_prs$number "
    # Every public commit the import names, across all of this pull request's commits in the range.
    publics="$(git -C "$ROOT" log --format='%(trailers:key=Public-Commit,valueonly)' --grep="^Public-PR: $url\$" "$range" | grep -E '^[0-9a-f]{40}$' | sort -u || true)"
    depth=$(( $(printf '%s\n' "$publics" | grep -c . || true) + 1 ))
    if ! git -C "$pub" fetch -q --depth "$depth" origin "+refs/pull/$number/head:refs/accepted/$number" 2>/dev/null; then
      echo "==> #$number: its head could not be read from GitHub; published without it"; continue
    fi
    head_now="$(git -C "$pub" rev-parse "refs/accepted/$number")"
    if [ "$head_now" != "$accepted" ]; then
      echo "==> #$number: its head on GitHub moved since it was accepted; published without it"
      if ! git -C "$pub" fetch -q --depth "$depth" origin "+$accepted:refs/credit/$number" 2>/dev/null; then
        echo "==> #$number: accepted public commits unavailable for attribution"
        continue
      fi
    fi
    ok=1
    for sha in $publics; do
      if ! git -C "$pub" merge-base --is-ancestor "$sha" "$accepted" 2>/dev/null; then ok=0; echo "==> #$number: public commit $sha is not in its head's history; published without it"; break; fi
      for path in "${excluded[@]}"; do
        if [ -n "$(git -C "$pub" ls-tree --name-only "$sha" -- "$path")" ]; then ok=0; echo "==> #$number: a public commit holds $path; published without it"; break 2; fi
      done
    done
    [ "$ok" = 1 ] || continue
    if [ "$head_now" = "$accepted" ]; then
      pr_parents+=("$accepted")
      pr_lines+=("Merges public pull request #$number ($url).")
    fi
    for sha in $publics; do
      credits+=("$(git -C "$pub" log -1 --format='%an <%ae>' "$sha")")
      while IFS= read -r line; do [ -n "$line" ] && credits+=("$line"); done \
        < <(git -C "$pub" log -1 --format='%(trailers:key=Co-authored-by,valueonly)' "$sha")
    done
  done
fi

if git -C "$pub" diff --cached --quiet 2>/dev/null && git -C "$pub" rev-parse -q --verify HEAD >/dev/null && [ "${#pr_parents[@]}" = 0 ] && [ "${#credits[@]}" = 0 ]; then
  echo "==> GitHub already has this tree; nothing to push"
  exit 0
fi
subject="$(git -C "$ROOT" log -1 --format=%s HEAD)"
[ -n "${GITHUB_SYNC_AUTHOR_NAME:-}" ] && [ -n "${GITHUB_SYNC_AUTHOR_EMAIL:-}" ] || fail "set GITHUB_SYNC_AUTHOR_NAME and GITHUB_SYNC_AUTHOR_EMAIL: the public commit is credited to the GitHub account that address belongs to"
message="$work/message"
{
  printf '%s\n\nSource commit %s.\n' "$subject" "$(git -C "$ROOT" rev-parse --short HEAD)"
  if [ "${#pr_lines[@]}" -gt 0 ]; then printf '%s\n' "${pr_lines[@]}"; fi
  if [ "${#credits[@]}" -gt 0 ]; then
    printf '\n'
    # One line a person, never the publishing account itself, and only "Name <address>" shapes.
    printf '%s\n' "${credits[@]}" | grep -E '^[^<>]+ <[^<> ]+@[^<> ]+>$' | grep -viF "<$GITHUB_SYNC_AUTHOR_EMAIL>" | awk '!seen[tolower($0)]++' | sed 's/^/Co-authored-by: /' || true
  fi
} > "$message"
if grep -nE '(glpat-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|sk-ant-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})' "$message" >&2; then fail "the commit message holds what looks like a key"; fi
if [ -n "${GITHUB_SYNC_DENY:-}" ] && grep -nE -- "$GITHUB_SYNC_DENY" "$message" >&2; then fail "the commit message matches GITHUB_SYNC_DENY"; fi
parents=()
if git -C "$pub" rev-parse -q --verify HEAD >/dev/null; then parents+=(-p "$(git -C "$pub" rev-parse HEAD)"); fi
for parent in ${pr_parents[@]+"${pr_parents[@]}"}; do parents+=(-p "$parent"); done
new="$(GIT_AUTHOR_NAME="$GITHUB_SYNC_AUTHOR_NAME" GIT_AUTHOR_EMAIL="$GITHUB_SYNC_AUTHOR_EMAIL" \
  GIT_COMMITTER_NAME="$GITHUB_SYNC_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GITHUB_SYNC_AUTHOR_EMAIL" \
  git -C "$pub" commit-tree "$(git -C "$pub" write-tree)" ${parents[@]+"${parents[@]}"} -F "$message")"
git -C "$pub" push -q origin "$new:refs/heads/$branch"
echo "==> pushed to ${GITHUB_SYNC_REMOTE:-github.com/$GITHUB_SYNC_REPO} ($branch): $subject${pr_lines[0]+ (marks ${#pr_lines[@]} pull request(s) merged)}"
