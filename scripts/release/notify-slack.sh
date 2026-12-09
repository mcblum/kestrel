#!/bin/sh
# Announces automatic macOS publication from CI and links to its job.
#
#   scripts/release/notify-slack.sh            post it
#   scripts/release/notify-slack.sh --print    print the message instead (no webhook needed)
#
# Environment:
#   KESTREL_SLACK_WEBHOOK_URL  a Slack incoming webhook (a CI variable, masked). Without it nothing
#                              is posted and the job says so: the release can still be watched
#                              from the pipeline page.
#   KESTREL_SLACK_MENTION      optional: who to tag, as Slack writes a mention (<@MEMBERID>)
#   and GitLab's own CI_* variables.
# Needs curl and jq.
set -eu
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
print=0
[ "${1:-}" = "--print" ] && print=1

version="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$ROOT/app/package.json" | head -1)"
[ -n "$version" ] || { echo "!! notify-slack: app/package.json has no version" >&2; exit 1; }
# A beta (1.2.3-beta.4) says so: it goes to the beta channel only (app/release-channel.mjs).
what="Kestrel $version"
headline="is releasing"
body="macOS publishes automatically after signing and notarization. Windows and Linux follow after native smoke."
link="Watch the release"
RELEASE_JOB="${KESTREL_RELEASE_JOB:-release}"
if [ "$(node "$ROOT/scripts/release/version.mjs" channel "$version" 2>/dev/null)" = beta ]; then
  what="Kestrel $version (beta channel only)"
  headline="is releasing"
  body="No click needed: the Mac app is being built, notarized and published to the beta channel."
  link="Watch the release"
fi
mention="${KESTREL_SLACK_MENTION:-}"
commit_url="${CI_PROJECT_URL:-}/-/commit/${CI_COMMIT_SHA:-}"

# Link to the job, falling back to the pipeline page.
jobs='[]'
if [ -n "${CI_JOB_TOKEN:-}" ]; then
  jobs="$(curl -sf -H "JOB-TOKEN: $CI_JOB_TOKEN" "$CI_API_V4_URL/projects/$CI_PROJECT_ID/pipelines/$CI_PIPELINE_ID/jobs?per_page=100&include_retried=false" || echo '[]')"
fi
release_url="$(printf '%s' "$jobs" | jq -r --arg name "$RELEASE_JOB" --arg fallback "${CI_PIPELINE_URL:-}" '(if type == "array" then map(select(.name == $name)) else [] end) | first.web_url // $fallback')"

payload="$(jq -n \
  --arg version "$version" --arg what "$what" --arg mention "$mention" --arg title "${CI_COMMIT_TITLE:-}" --arg short "${CI_COMMIT_SHORT_SHA:-}" \
  --arg headline "$headline" --arg body "$body" --arg link "$link" \
  --arg commit_url "$commit_url" --arg release_url "$release_url" --arg pipeline_url "${CI_PIPELINE_URL:-}" '
  def esc: gsub("&"; "&amp;") | gsub("<"; "&lt;") | gsub(">"; "&gt;");
  ($mention | if . == "" then "" else . + " " end) as $who
  | {
      text: "\($who)\($what) \($headline)",
      blocks: [
        {type: "header", text: {type: "plain_text", text: "\($what) \($headline)"}},
        {type: "section", text: {type: "mrkdwn",
          text: "\($who)<\($commit_url)|\($short)> \($title | esc)\n\($body)"}},
        {type: "section", text: {type: "mrkdwn",
          text: "<\($release_url)|\($link)> · <\($pipeline_url)|See the pipeline>"}}
      ]
    }')"

if [ "$print" = 1 ]; then
  printf '%s\n' "$payload"
  exit 0
fi
if [ -z "${KESTREL_SLACK_WEBHOOK_URL:-}" ]; then
  echo "No KESTREL_SLACK_WEBHOOK_URL (Settings → CI/CD → Variables): nothing posted. Watch the release here: $release_url"
  exit 0
fi
printf '%s' "$payload" | curl -sSf -X POST -H 'Content-Type: application/json' --data-binary @- "$KESTREL_SLACK_WEBHOOK_URL" >/dev/null
echo "Posted to Slack: $what $headline ($release_url)"
