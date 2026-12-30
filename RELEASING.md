# Releasing Kestrel

CI publishes macOS arm64 first. Windows x64 and Linux x64 follow when their packages are ready.

| Platform | What is built | Feed | Signed | Built by |
|---|---|---|---|---|
| macOS, Apple Silicon | `Kestrel.dmg`, an update zip | `latest-mac.yml` | Developer ID, notarized | `make-release.sh`, by hand on a Mac |
| Windows, x64 | `Kestrel-Setup-<v>-x64.exe` (NSIS, per user, no administrator prompt) | `latest.yml` | **not signed**: SmartScreen asks on first run | `make-release-desktop.sh --platform windows` (the `package-windows` CI job) |
| Ubuntu and Debian | `Kestrel-<v>-amd64.deb` or `Kestrel-<v>-arm64.deb` | install the newer package | unsigned | `package-linux` |
| Linux, the builder's architecture | `Kestrel-<v>-x86_64.AppImage` | `latest-linux.yml` | an AppImage carries none | `make-release-desktop.sh --platform linux` (the `package-linux` CI job) |
| Linux worker node, x64 and arm64 | `kestrel-node-linux-<arch>.tar.gz` and its `.sha256` | none yet (self-update is a later item) | a SHA-256 checksum beside each | `node-bundle/build.sh <arch>` (the `package-node-x64` and `package-node-arm64` CI jobs) |

A release is cut by CI when a merge raises the version (below); every step can still be run by
hand. What each platform has and lacks once installed is in the design doc ("Windows and Linux").

## Branches

| Branch | Holds | Publishes | Fixes |
|---|---|---|---|
| `main` (the default branch) | the next version (`0.5.0-beta.N`) | **betas only** | land here first |
| `release/<major>.<minor>` (`release/0.4`) | one shipped minor | **stable `x.y.z` of that minor only** | cherry-picked from `main` (`git cherry-pick -x`) |

Fix on `main` first, then backport. Nothing merges between branches by itself: a fix reaches a release line only
through a merge request into it ("Patches and backports", below).

The branch decides what may publish (`scripts/release/release-branches.mjs`, asked by `release-needed.sh` in every
release job): a stable version on `main` or a beta on a release line is not due, and the jobs skip; a release line
holding another line's version (`0.5.0` on `release/0.4`) fails the pipeline, with the reason. Any other branch
publishes nothing. The stable desktop pipeline (`plan-stable-release`, `stable-release`) exists only on a release
line and `release-beta-desktop` only on `main`. Creating a release branch starts no pipeline, and neither does a
schedule or a trigger on any branch.

`main` and every `release/*` branch are protected, because the publish token is a protected variable that GitLab
hands only to protected branches. For `release/*`: Maintainers merge, nobody pushes, nobody force-pushes. Merge
requests stay fast-forward only. On a release line a Maintainer's Run pipeline (or
`POST /projects/:id/pipeline?ref=release/<x>.<y>`) retries whatever is due there.

## What a merge does

[GitLab CI](.gitlab-ci.yml) runs these checks in parallel after lint. For code changes on
`main` and release lines, all seven must pass before publishing. On `main`,
a commit that passed in its merge request is accepted without running the test suites again. Ordinary merge requests
run the [affected checks](DEVELOPMENT.md#merge-request-checks); a merge request into a release line
always runs all of them, because a backport goes into a shipping branch.

| Job | What it checks |
|---|---|
| `typecheck-server`, `typecheck-ui` | TypeScript in each workspace |
| `test-server` | Server unit and integration tests with Vitest, in up to four parts |
| `test-app` | Desktop, release scripts and CI selection |
| `test-ui` | UI tests with Node, in up to two parts |
| `test-browser` | Every `ui/tests/*-browser.test.ts` and the server's browser tools in headless Chromium, in up to four parts |
| `build-ui` | Production Vite build after splitting out the UI typecheck |

A version-only MR into `main` skips automatic verification before installing dependencies. Manual
package jobs still run on request. A version bump pushed to `main` or a release line runs all checks.

On a merge request `package-linux`, `package-windows`, `package-node-x64` and `package-node-arm64` are
there to start by hand (the play button), to try a build before merging. Nothing is published from a
merge request.

## A release: raise the version and merge

Bump `version` in `app/package.json` in a merge request, and merge it. Both channels publish automatically:

- **A beta:** a merge request to `main` that sets `x.y.z-beta.n` ("Cutting a beta", below).
- **A stable release:** a merge request to `release/x.y` that sets `x.y.z`. For a new minor, cut `release/x.y`
  from `main` first ("Cutting a minor").

Stable releases need notes; a patch can reuse its minor release’s page ("Release notes").

| Job | What it does |
|---|---|
| `release` | Runs on macOS after typecheck, tests and the UI build. Signs, notarizes and publishes macOS. |
| `release-notify` | Posts the automatic release job to Slack after the checks. |
| `desktop-smoke` | Runs the parent pipeline's Windows installer, Debian package and AppImage on native guests for stable releases. |
| `release-stable-desktop` | Publishes Windows and Linux after smoke and the matching macOS publication. |
| `release-beta-desktop` | Publishes Windows and Linux to beta after packaging and macOS. Betas skip native smoke. |
| `release-worker` | Publishes the available Linux worker bundles after macOS and worker packaging, independently of desktop smoke. |
| `clean-old-releases` | Last: lists, or deletes, published versions nothing needs any more ("Old versions"). |

### Cutting a minor

1. Cut `release/x.y` from `main` at the commit that should ship (`release/0.5` for 0.5.0). Creating it runs nothing.
2. On a branch from it, open a merge request into `release/x.y` that sets `x.y.0` and adds `whats-new/x.y.0.md`.
   Merging it is the release.
3. Move `main` to the next minor's first beta (`0.6.0-beta.1`) when the next beta is wanted, so the version on
   `main` is never a stable one.

### Patches and backports

1. Merge the fix to `main`.
2. Cut a branch from `release/x.y` and run `git cherry-pick -x <sha>` for each commit; the `-x` line says which
   commit on `main` it came from. Open a merge request into `release/x.y`.
3. Raise the patch version (`x.y.z+1`) in that merge request or a separate one. A patch reuses
   `whats-new/x.y.0.md` unless it needs its own page.

`check-backport-origin` runs on every merge request into a release line. It lists each commit without a
`(cherry picked from commit <sha>)` line naming a commit on `main`, and warns: for now it blocks nothing.
Label the merge request `release-only` when its commits are for that line alone (a version bump, a fix that does
not apply to `main`).

### Which lines publish

A stable version is due only when it is newer than what `latest-mac.yml` serves, and there is one stable feed.
So only the newest line can publish: once `0.5.0` ships, `release/0.4` can no longer reach users through the
updater, and `release-needed.sh` says so on that line. An older line is kept for reference. Betas from `main` and
stable versions from the newest line interleave: a stable `0.4.9` leaves the beta feed on `0.5.0-beta.3`, the next
beta is due against both, and `0.5.0` is written to both feeds.

### Publication

Stable desktop packaging and smoke run independently of macOS publication. The child pipeline’s
`wait-for-mac` job checks the matching macOS feed on an ordinary runner. A newer
same-channel macOS version supersedes pending desktop work. The Windows and Linux feeds
continue serving their previous releases while smoke or publication is pending. A new stable
GitLab Release initially links to macOS. Stable desktop download links appear on that release
after smoke. During the interval, use the previous version's release page for its desktop links.

If smoke fails, inspect `dist/smoke/` and retry the smoke job. If either package job is retried and its outputs
change, run smoke again before retrying desktop publication. Publication verifies the hashes of all three packages,
the update feeds and the Windows blockmap. A desktop or worker publication failure can be retried independently. Keep
the same package artifacts for a retry after any uploads succeeded. GitLab keeps package artifacts for three days and
smoke evidence for two weeks. After three days a retry needs the package jobs run again. If some of that version's
files were already uploaded, the rebuilt bytes differ and the publisher refuses them, so release the next version
instead. For a partially uploaded macOS release, use the original signed `dist/release` from the failed job with
`publish.sh --mac-only`; GitLab keeps it for two weeks. GitLab's artifact size limit can also affect that failed-job archive.

What it needs, once:

- The CI variable `KESTREL_GITLAB_TOKEN` on this project (protected, masked): api scope, may commit
  to `main` of `kestrel/releases`. The job refuses to start without it, saying so.
- The CI variables `KESTREL_SLACK_WEBHOOK_URL` (a Slack incoming webhook; masked) and
  `KESTREL_SLACK_MENTION` (who to tag, as Slack writes it: `<@MEMBERID>`). They are variables, not
  in the script, because `scripts/` is published.
- On the Mac runner (looked at 2026-11-21, changing nothing): Node 24.18 and corepack are there
  and the job turns pnpm on with `corepack enable`; Xcode 26.6 with swiftc, notarytool and stapler;
  the Developer ID identity; jq, python3; npm, GitHub and the releases feed are reachable. Two
  thing to mind: the `Vireo` notarytool profile could not be read over SSH,
  which is expected (the login keychain is unlocked only in the runner's own session, where Vireo's
  and Shrike's releases use it) but was therefore not confirmed for Kestrel.

The Mac runner's disk is 130 GB and shared by every app. It had 11 GB free; on 2026-11-21 the
watchOS, tvOS and visionOS simulator runtimes (which no app's CI uses; `xcodebuild -downloadPlatform`
brings one back), the Sparkle appcast cache and Homebrew's download cache were removed, leaving
39 GB free. A Kestrel release needs roughly 5 to 6 GB while it runs, and `release` cleans up after
itself whether it passed or failed (`scripts/release/ci-cleanup.sh`): dependencies, the staged app,
electron-builder's output and the fetched binaries go; only `dist/release` stays, for the artifact
upload after a failure, until the next job's checkout removes it. pnpm's and Electron's download caches are kept,
since they are what makes the next release quick.

**None of this has run yet** (written 2026-11-21). The first release through it should be watched:
the likeliest fix is something the Mac runner lacks for an Electron build that it has for the
Swift apps.

The three jobs run only when Kestrel's code changed: `server/`, `ui/`, `app/`, `scripts/release/`, the lockfile and
workspace files, or the CI file itself. A change to docs, the design prototype or the spike
scripts runs a single `no-code-changes` job instead, so the merge request still has a passing
pipeline. The same rule applies again on `main` or the release line after the merge. Nothing is built for release,
tagged or deployed by a merge.

Two more jobs concern the public copy on GitHub (Kestrel is open source, AGPL 3.0):

| Job | What it does |
|---|---|
| `check-public-tree` | on every merge request, on `main` and on release lines: builds the tree GitHub would get and fails if it has no LICENSE or holds anything private (a home path, a private address, a key, a line matching `GITHUB_SYNC_DENY`) |
| `sync-github` | on `main` only, last: commits that tree to GitHub as one new commit |

GitHub gets the tree without the paths in `scripts/public/exclude.txt` (the design doc,
`CLAUDE.md`, the spike, the prototype, this CI file), the commit's first line and its short id.
It never gets this repository's history, authors or commit bodies, so write the first line of a
commit as something the public may read. `sync-github` is off until the CI variables
`GITHUB_SYNC_REPO` (owner/name) and `GITHUB_SYNC_KEY` (a deploy key with write access) exist;
`scripts/public/sync-github.sh` lists the rest. Run `scripts/public/sync-github.sh --check`
locally to see what a merge would publish.

Merge requests are fast-forward only and need a passing pipeline. Nobody pushes to `main` or a
release line directly.

## Release notes

The app and release host use the same public Markdown file. For a patch such as 0.2.1, use
`whats-new/0.2.1.md` only when the patch needs its own page. Otherwise both use
`whats-new/0.2.0.md`. A later patch also defaults to 0.2.0 even if 0.2.1 has a page.
The app remembers the page it showed, so an update that reuses unchanged notes leaves it closed.

- **Shape** (Matt, 2026-11-25: "A headline for the feature, a brief description, and then a link to
  where to enable / configure / use it"). The first line is the title, `# Kestrel 0.0.32`. Then, for the
  page's spotlight layout:

  ```
  ## Kestrel Connect                      the headline feature's name (optional)
  ### See your sessions from any computer.
  One or two sentences.
  [Open Connections](#/settings/connections)
  ![End-to-end encrypted](images/connect-devices.svg)   optional; the alt text is its caption
  ## Also in this release
  ### MCP servers                         one ### per entry: headline, a sentence or two, a link
  ## More changes                         optional; folded on the page
  ```

  Every entry (and the spotlight) is at most `NOTES_ENTRY_MAX`, 200 characters, not counting its link or
  picture, with at most one link into the app, on a line of its own. No lists, no headings inside an
  entry, no commit lists, no names of private systems. A file with none of these headings is drawn as
  plain Markdown, each `##` section then read as one entry; one that has some of them but not the whole
  sequence fails the test, which says what is missing. A test over every notes file
  (`server/src/whats-new/whats-new.test.ts`, `notesFormatProblems` in `shared/whats-new-layout.ts`) fails
  and names the entry that breaks this. The pre-commit hook checks staged
  release notes against the same rules; `pnpm install` turns it on (or `git config --local core.hooksPath .githooks`). A picture is `![what it shows](images/<name>.png)` from
  `whats-new/images/`; the host's notes leave every picture out, captions included, and keep the headings.
- **The spotlight's illustration and caption.** They come from the release, not the app:
  1. Draw the illustration as an SVG and save it as `whats-new/images/<name>.svg` (0.0.32's is
     `connect-devices.svg`). Draw in `stroke="currentColor"` or `fill="currentColor"`, not fixed colours:
     the page draws it in the spotlight's blue and follows light and dark. Give the `<svg>` a `viewBox`
     and the `width` and `height` it should be drawn at (around 180 × 50). A shape that should hide what
     is behind it (a backing circle under a lock) gets `class="surface"` and takes the card's colour.
  2. Use plain shapes only: `path`, `circle`, `ellipse`, `rect`, `line`, `polyline`, `polygon`, `g`
     (with `transform`), `title`. Anything else (text, gradients, `use`, embedded images, styles, links,
     scripts) is left out when it is drawn; a file that is not one plain `<svg>` is not shown at all. A
     test checks every SVG in `whats-new/images/` reads as a plain drawing.
  3. In the spotlight section, after its link, put the picture line with the caption as its alt text:
     `![End-to-end encrypted](images/<name>.svg)`. A photo or screenshot works the same way with a
     `.png` or `.jpg`. Without a picture line the text takes the whole card.
  4. Look at it: `#/whats-new/<release>` in a checkout, light and dark. The drawing shows beside the text
     when the pane is wide and is hidden when it is narrow.
- **Links into the app.** A section can end with a link to where the feature lives:
  `[Open Settings → Git](#/settings/git)`, `[Open Code reviews](#/code-reviews)`. On the What's new page
  a click, and the spotlight's button, opens it in a new tab beside the notes (or the tab already
  showing it), so the notes stay open. The host's notes drop a line or sentence that is only such a link and keep a link inside
  a sentence as its words. A test fails when a notes file links to a page the app does not have.
- **Through a cycle.** Start the file with the first beta and add to it as features land. A beta
  (`0.0.32-beta.3`) shows its release's file; each time the file changes, copies on the beta channel
  show it again after they update. A beta with no file publishes as before and shows nothing.
- **A release must have it.** `preflight.sh` (the first step of `make-release.sh`, so of the `release`
  job) refuses a stable release if neither file exists or the selected file is invalid.

  ```
  !! preflight: Kestrel 0.0.33 has no release notes: write whats-new/0.0.33.md (…) and commit it before releasing
  ```

  `publish.sh` asks again, then makes the GitLab Release's description from the file: the text under
  the title, pictures left out, then the download lines. `scripts/release/release-notes.mjs check|body
  <version>` is the one reader; it uses the app's own rules (`packages/whats-new/src/whats-new.ts`).
- **Trying it.** The page is `#/whats-new` in a checkout too. A checkout never opens it by itself;
  `KESTREL_WHATS_NEW_AS_INSTALLED=1` on the server makes it behave as an installed copy would. The real
  path is an installed beta updating to the next beta whose notes changed (design doc, "What's new").

## Version

One source: `version` in `app/package.json`. It goes into the bundle (`CFBundleShortVersionString`),
the About panel, Settings > General, and the updater's comparison with the feed. Bump it in the
merge request that should become a release.

It is `1.2.3` for a release or `1.2.3-beta.4` for a beta; anything else (`1.2.3-rc.1`, `1.2`) is
refused by every script. The channel follows from the version alone, by one function
(`app/release-channel.mjs`; the shell scripts ask it through `scripts/release/version.mjs`).

## Beta versions

A beta is a build of the next version for the people who turned on **Get beta versions**
(Settings → General → Updates) and nobody else. It goes through the same scripts and the same CI
job as a release; only the version string differs.

| | A release (`0.0.32`) | A beta (`0.0.32-beta.1`) |
|---|---|---|
| Is due when newer than | `latest-mac.yml` | both `latest-mac.yml` and `beta-mac.yml` (a beta never follows its release) |
| Uploaded to the package registry | zip, blockmap, DMG | the same, as package version `0.0.32-beta.1` |
| GitLab Release, permanent `Kestrel.dmg` link, release notes | made, and moved to it; notes required, inherited from the minor release by default | **none**: they stay on the last release; `whats-new/<release>.md` is shown in the app if it is there |
| Feeds committed | `latest-mac.yml`, and the same text as `beta-mac.yml` unless that already serves a newer beta | `beta-mac.yml` only |
| Who gets it | every copy | copies with Get beta versions on |
| Printed at the end | the feeds and the permanent download | the beta feed and the beta DMG's own address in the registry |

An installed copy with Get beta versions off reads `latest-mac.yml`. With it on, it reads
`beta-mac.yml`, unless that is missing or older than `latest-mac.yml` (then the stable feed); it
reads both versions before each check to decide (`app/updater.mjs`). So a beta copy takes each new
beta, and moves to `0.0.32` when `0.0.32` ships (a beta comes before its release). No copy is ever
downgraded: electron-updater turns `allowDowngrade` on whenever its `channel` is set, and the updater
turns it off again every time. Turning betas off keeps the beta that is installed until a release
newer than it ships; a beta already downloaded when the switch is turned off is still installed
when Kestrel quits.

The choice is kept by the app shell, not the server, because the updater runs in the shell and
needs it before the server starts: `update-channel.json` in the shell's userData folder
(`~/Library/Application Support/Kestrel/`, or `KESTREL_APP_USER_DATA`), `{"beta": true}` or
`{"beta": false}`. Without the file a beta build is on the beta channel and a release is not, which
is how the first beta, installed by hand on a computer whose copy had no switch, comes up on the
beta channel. About and Settings → General show the version with `(beta)` and which channel the copy
is on.

### Cutting a beta

Betas come from `main`, which holds the next version ("Branches", above). A merge request to `main` that
changes `app/package.json` starts the beta release jobs when it is merged; they publish only when the version is a
beta newer than the served versions. A stable version is never released from `main`: there `release-needed.sh`
says no release is due, with the reason, so the jobs skip and `main` stays green.

1. In a merge request to `main`, set `version` in `app/package.json` to the next version with a beta number:
   `0.0.32-beta.1` (then `0.0.32-beta.2`, …; the release itself is `0.0.32`, from its release line), and merge it.
   The merge starts the release pipeline. To retry, retry the failed job in that pipeline: Run pipeline on `main`
   starts nothing.
2. `release-notify` posts "Kestrel 0.0.32-beta.1 (beta channel only) is releasing".
3. `release` starts by itself once the checks pass; there is nothing to press. It builds, signs, notarizes, uploads, commits `beta-mac.yml`, checks the
   public beta feed, and ends with:

   ```
   Published Kestrel 0.0.32-beta.1 to the beta channel only
       feed:     https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/beta-mac.yml
       download: https://starfish.nationalmachine.io/api/v4/projects/<id>/packages/generic/kestrel/0.0.32-beta.1/Kestrel-0.0.32-beta.1-arm64.dmg
   ```

4. **The first beta on a computer** is installed by hand: download that DMG, quit Kestrel, drag
   Kestrel to Applications replacing the old one, open it. Its switch starts on; Settings → General
   says "0.0.32-beta.1 (beta)" and "On the beta channel". From then on it updates itself. On a
   computer already running a beta, nothing is needed.
5. To go back to stable: turn off Get beta versions. The copy stays on its beta until a release
   newer than it ships (`0.0.32` is newer than every `0.0.32-beta.n`), then takes that.

By hand the same is `scripts/release/make-release.sh --feeds https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/`
then `scripts/release/publish.sh`, with `version` set as in step 1.

What a beta does not do: it makes no GitLab Release, so the permanent download link
(`…/permalink/latest/downloads/Kestrel.dmg`) and the release notes still give the last release; it
does not touch `latest-mac.yml`, so copies on the stable channel never see it; it is announced
nowhere except Matt's own Slack message from `release-notify`. The beta's DMG is public in the
package registry (the project is public), but nothing links to it.

What has been checked (2026-11-24): the updater's choice against a local feed, in Electron 45.3.2
with electron-updater 6.8.11, for every case above (scripts aside: a scratch Electron app with
the version under test and the real `release-channel.mjs`, as `app/updater.mjs` uses it); a
`--skip-notarize` build of `0.0.32-beta.1` (it wrote `beta-mac.yml` and no `latest-mac.yml` or
`Kestrel.dmg`), and that build, opened with empty userData against a local feed: it came up on the
beta channel, read both feeds, chose `beta-mac.yml`, and refused to downgrade. Not
checked until the first real beta: notarizing a prerelease version string, the registry accepting
the version `0.0.32-beta.1`, Squirrel installing a prerelease over a release on a real Mac, and the
public `beta-mac.yml`.

## Building a release

```bash
scripts/release/make-release.sh            # from a clean tree, on an Apple Silicon Mac
```

1. `preflight.sh`: clean tree (tracked files), the Developer ID identity in the keychain, the
   notarytool profile works, and with `--feed <url|file>` that the version is newer than the feed's.
2. `pnpm install`, the simulator helper (`build:simhelper`), the UI (`vite build`).
3. `app/scripts/package/stage.mjs` lays out the app in `dist/stage`: the shell bundled with
   electron-updater (esbuild), the built UI, the server bundled to one JavaScript file, node-pty,
   the Claude Code binary the Agent SDK runs, and `kestrel-sim`.
4. electron-builder (`app/electron-builder.config.cjs`) packages and signs it with the hardened
   runtime; its afterSign hook notarizes and staples the app (`notarize.sh`), so the DMG and the
   zip are made from the stapled app.
5. The DMG is signed, notarized and stapled.
6. `dist/release/`: `Kestrel.dmg`, `Kestrel-<v>-arm64.dmg`, `Kestrel-<v>-arm64-mac.zip` and its
   `.blockmap`, `latest-mac.yml` and the same text as `beta-mac.yml` (relative URLs, for a local
   test server). A beta writes no `Kestrel.dmg` and no `latest-mac.yml`: only `beta-mac.yml`.

Options: `--skip-notarize` (sign only, for quick local builds that will not open on another
Mac), `--allow-dirty`, `--feeds <base URL or folder>` (refuse a version that is not due against the
feeds there, by `release-needed.sh`), `--version x.y.z` or `x.y.z-beta.n` (put another version in
the bundle without touching `app/package.json`, for updater tests).

Environment, names only: `KESTREL_SIGN_ID` (default `Developer ID Application: Matthew Blum
(NLJAPE8842)`), `KESTREL_NOTARY_PROFILE` (default `Vireo`, a notarytool keychain profile).

The icon comes from `Brand/masters/bird.svg`; `scripts/release/make-icon.sh` regenerates
`Brand/exports/` (commit both).

## Building for Windows and Linux

```bash
scripts/release/make-release-desktop.sh --platform linux
```

```bash
scripts/release/make-release-desktop.sh --platform windows
```

The two CI jobs run these when started by hand. Stable publication uses the CI packages after
native smoke. What the script does: install, build the
UI, stage for the target (`stage.mjs --platform … --arch …`), package with electron-builder, write
the platform's feed.

- **Linux** must be built on Linux: node-pty has no Linux prebuild and is compiled when it is
  installed (python3, make, g++), so the packages use the runner's architecture. On Ubuntu or Debian install the .deb with
  `sudo apt install ./Kestrel-<version>-amd64.deb` (use arm64 on ARM), then open Kestrel from
  Applications. The package installs Chromium's sandbox support without requiring FUSE.
  The portable AppImage needs FUSE 2 and working unprivileged user namespaces.
- **Windows** can be built on Windows, or on Linux or a Mac with `wine` on PATH (electron-builder
  uses it to write the icon and version into `Kestrel.exe`). node-pty ships a Windows prebuild, and
  the Windows Claude Code binary is fetched from npm at the Agent SDK's exact version
  (`fetch-claude-binary.mjs`, into `dist/cache`). On Debian the NSIS uninstaller also requires
  `wine32:i386` even for an x64 build. On a Mac, `--no-exe-edit` allows a packaging check without
  Wine and leaves Electron's icon on the program.
- Neither is code-signed. `--allow-dirty` and `--version` work as for the Mac build.

Desktop verification (2026-12-08)

**0.0.36**

- The x86_64 AppImage built in GitLab. Its size and SHA-512 matched the update feed. On an Ubuntu
  24.04 worker the extracted app opened the welcome screen headlessly and started its local server.
  Its bundled node-pty ran a shell command and the bundled Claude Code printed its version.
- The Windows x64 installer, uninstaller, blockmap and feeds built on the Ubuntu runner in the
  CI Debian image with both 32-bit and 64-bit Wine installed. On Windows 11 the first launch
  timed out at 20 seconds. Relaunching reached Welcome.
- The 275 MiB AppImage uploaded and downloaded successfully after the shared GitLab proxy's
  upload limit was raised. Fresh Ubuntu 24.04 needed FUSE 2 for that AppImage.

**0.0.37 test builds**

- Windows beta.0 installed and opened dark Welcome. Ubuntu beta.1 installed offline from the .deb and opened from the GNOME app grid with the renderer sandbox active. Light persisted across restarts.
- Before stable, launch the published AppImage through AppRun on Ubuntu 24.04 and check its embedded desktop entry on a host that allows unprivileged user namespaces. Test updates on both systems. Exercise Codex
  and OpenCode on Windows, project paths with spaces and backslashes, and a signed commit inside
  the Linux sandbox.

## The worker node's bundles

A worker node (docs/designs/worker-nodes.md) is installed on a Linux server from a bundle that carries
everything it runs, so the server needs nothing but a C library (glibc; Alpine's musl is refused):

```bash
scripts/release/node-bundle/build.sh x64      # or arm64; on Linux, after `pnpm install`
```

It leaves `dist/node/kestrel-node-linux-<arch>.tar.gz` and `.tar.gz.sha256`. Inside, under the version's folder
once installed: `VERSION`; `bin/kestrel-node`, the launcher, which puts the bundle's Node first on `PATH` and sets
`KESTREL_PACKAGED=1`, `KESTREL_APP_VERSION` (from `VERSION`) and `KESTREL_CLAUDE_EXECUTABLE`; `bin/kestrel`, a link
to it by the name the unit runs (`kestrel node run`); `node/`, Node of the
version `scripts/release/node-bundle/node-runtime.json` pins, from nodejs.org, its tarball's checksum checked against
the pin before it is used; `server/kestrel-node.mjs`, the server with the `kestrel-node` entry built to one JavaScript
file by the same `build-server.mjs` the app uses; `server/node_modules/node-pty` with a `pty.node` built for the
architecture and laid out by the same `server-parts.mjs` as the app's; Claude Code's program for the architecture,
as the Agent SDK ships it (`@anthropic-ai/claude-agent-sdk-linux-<arch>`); `share/kestrel-node.service`, the systemd
user unit (`serviceUnitText` in `server/src/shared/node-service.ts`, which runs `bin/kestrel node run`; a bundle still
takes the first version's `kestrel-node run`, so an upgrade does not break the running service whichever unit systemd
has loaded); `share/install.sh`, the install script as in the checkout, which `kestrel upgrade` runs (a bundle from
before the rename carries it as `share/install-node.sh`, run only where the new name is missing); and `LICENSE`. Every program in it is checked
to be a Linux ELF of the right architecture before it is packed.

- **x64** is built natively on the k3s runner: node-pty is compiled by `pnpm install`, and the bundle's own check
  runs (`kestrel-node help` and `kestrel node help`, and node-pty opens a terminal with the bundle's Node).
- **arm64** has no runner of its own, so it is built on the same x64 runner: `build-pty.sh` cross-compiles
  `pty.node` with `aarch64-linux-gnu-g++` (installed with apt in the job) against Node's own headers, and Claude
  Code's arm64 program is fetched from npm at the Agent SDK's exact version (`fetch-claude-binary.mjs`). Its files'
  architecture is checked, but **the arm64 bundle is not run in CI**: the first arm64 server to install it is its
  first run.
- A Mac cannot build one (node-pty has to be compiled for Linux); `DEVELOPMENT.md` says how to build one in Docker.

On a version bump on `main` or a release line both jobs start automatically. `release-worker` takes the
available `dist/node` artifacts after the Mac job. Worker builds and publication may fail
independently of the Mac and desktop releases.

Published, by `publish.sh` (below), with a release or a beta: each bundle and its checksum to the same package
version as the Mac files (a release also links them from its Release as `/kestrel-node-linux-<arch>.tar.gz` and
`.sha256`), and the install script committed to `main` of `kestrel/releases` beside the feeds, with the version and
its channel written into it (`KESTREL_LATEST`, `KESTREL_CHANNEL`): a beta as `install-beta.sh`; a release as
`install.sh`, and as `install-beta.sh` too when the betas move to it (the `beta-mac.yml` rule). Which one is
fetched says the channel. On the server, as the user the node runs as (not root):

```bash
curl -fsSL https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/install.sh | sh        # the newest release
curl -fsSL https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/install-beta.sh | sh   # the newest beta
curl -fsSL https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/install.sh | sh -s -- 0.0.34   # a given version
```

Each fetches the version it names from the package registry, checksum first, so only a publish that carries the
node's bundles writes them (a Mac-only publish leaves both as they were). Then it goes straight on to `kestrel node configure`
on the terminal (join, agents, git, and the two steps an administrator runs, shown to paste). `kestrel upgrade` runs
the copy inside the bundle, which names no version and reads its channel's published copy. A node on 0.0.34-beta.1
carries the script by its old name, which reads a published name that was never served (`install-node-beta.sh`), so it
upgrades with the version given (`kestrel upgrade 0.0.34-beta.2`) or by the install command above. `KESTREL_NODE_URL` points
the script at a folder of bundles instead (over https, or `file://` for a test). What the script does is in its
header.

Not checked yet (2026-11-27): neither CI job has run; no bundle has been installed on a real server. The install
script's whole flow is tested against stubs (`scripts/release/install.test.mjs`).

## Publishing

```bash
scripts/release/publish.sh --dry-run       # checks, lookups, and every request it would send
scripts/release/publish.sh
```

For manual recovery use `--mac-only` for signed Mac artifacts,
`--companion desktop` for desktop artifacts, or `--companion node` for worker bundles.
For a CI stable desktop retry, use the publish job so it checks the smoke evidence first.
The publisher resumes file by file and requires identical bytes for any existing package
file. It adds missing asset links to the existing release and advances only eligible feeds
and install scripts. The Mac publisher verifies Developer ID signing, notarization and
stapling, and checks the app and feeds for private strings.

- Download: `https://starfish.nationalmachine.io/kestrel/releases/-/releases/permalink/latest/downloads/Kestrel.dmg`
- Windows and Linux: the same address ending in `Kestrel-Setup.exe` and `Kestrel.AppImage`
- Feed: `https://starfish.nationalmachine.io/kestrel/releases/-/raw/main/latest-mac.yml`, and
  `latest.yml` and `latest-linux.yml` beside it; the beta channel's `beta-mac.yml`, `beta.yml` and
  `beta-linux.yml` there too
  (the app's `FEED_URL` in `app/updater.mjs`; `KESTREL_UPDATE_FEED` overrides it for tests)

What `publish.sh` assumes about `kestrel/releases`: public; default branch `main` (or an empty
project: the script makes the first commit); the token (api scope, `KESTREL_GITLAB_TOKEN` or the
keychain item `-a vireo -s gitlab-token`) may commit to `main` through the files API, so `main`
must not be protected against that user; packages and releases enabled. `GITLAB_UPLOAD_HOST`
sends the big uploads straight to the GitLab box when the edge's upload size limit is in the way.

## Old versions

Each version is about 1.8 GB in the package registry. `clean-old-releases` ends every pipeline that may publish, also one
that found nothing due, and goes through the versions there by one rule (`scripts/release/package-retention.mjs`, run by `clean-packages.mjs`). It keeps:

- whatever an update feed, `install.sh`, `install-beta.sh` or the latest GitLab Release names;
- a version newer than its channel's feeds (a publication under way, or one to resume);
- for each platform, the newest 5 stable versions and the newest 3 betas that have files for it: these are what a
  rollback, a worker node behind the newest version, or the previous release's desktop links can use;
- the last patch of each of the newest 3 minor versions.

Everything else goes: the package only. The tag, the GitLab Release and its notes, the feeds and the compatibility
results stay, so an old release page remains with download links that no longer work, and installing one of those
versions on a worker node answers that it has no build. The updater only ever offers the version its feed names. A
Windows copy whose own version is gone downloads the update whole instead of only what changed.

The CI variable `KESTREL_RELEASE_CLEANUP` decides what the job does:

| Value | Effect |
|---|---|
| not set | lists what would go and why, deletes nothing |
| `delete` | deletes it (protect the variable) |
| `off` | the job is not there |

It refuses, and deletes nothing, when a feed, an install script or the latest release cannot be read or names a file that
is not in the registry, and when it would delete more than a quarter of the versions or of the bytes at once. It
stops when any of these change while it works. It holds both publishing jobs' resource groups, so CI never publishes beside
it, and its failure does not fail the release. It uses `KESTREL_GITLAB_TOKEN`, which must be Maintainer on
`kestrel/releases`, for the deletions alone.

By hand, from any checkout (listing needs no token):

```bash
node scripts/release/clean-packages.mjs                                # what would go
node scripts/release/clean-packages.mjs --delete --only approved.txt   # exactly these versions, one a line
```

`--only` is for a list somebody approved, such as the first clean-up: it is not held to the quarter, and it still
refuses a version the rule keeps.

## Testing an update locally

Build two signed versions (`--skip-notarize --version 0.0.2` for the newer one), serve the
newer `dist/release` with any static server, and open the older copy with
`KESTREL_UPDATE_FEED=http://127.0.0.1:<port>/`, its own `KESTREL_DATA_DIR` and
`--user-data-dir` (its `update-channel.json` is the beta switch). `KESTREL_UPDATE_FIRST_CHECK_MS` shortens the first check's delay;
`KESTREL_UPDATE_NO_RELAUNCH=1` makes Restart install without reopening (Squirrel reopens the
app with no arguments, which would land a test copy on the real profile).

## Claude Code's version

Kestrel ships Claude Code itself: the packaged app and the worker bundles run the binary of exactly the pinned
`@anthropic-ai/claude-agent-sdk` (`server/package.json` and `packages/provider-claude/package.json`). A new Claude
model reaches the model menu only when that pin moves and a release goes out. Codex and OpenCode are the user's own
installs and list new models without a Kestrel release.

`node scripts/ci/update-claude-sdk.mjs` says whether a newer SDK can be taken: the newest stable release on npm's
`latest` tag that is at least pnpm's `minimumReleaseAge` old (a day by default), so no `minimumReleaseAgeExclude`
entry is needed. `--apply` moves both pins and refreshes the lockfile. The hourly provider compatibility workflow
runs each new Claude Code against Kestrel's suite before the pin is moved to it.

## Not automated yet

- Code signing for Windows.
- Opening the version-bump merge request (Shrike's `release:cut`), and a release with no new commit.
- A CI image with wine already in it, so `package-windows` does not install it on every run.
- Rebuilding the [CI images](DEVELOPMENT.md#ci-images) when the lockfile changes. It is done by hand, a release never waits
  for it, and an image that is behind only makes jobs slower.
- Tagging the source repo, and the edge outage-cache group for the releases project.

## Provider compatibility results

Clean release builds record their source commit in the platform update YAML (`kestrelSource`).
Publication carries this field from the build feed after matching the artifact hashes. The hourly
provider workflow checks the development checkout and rotates through the distinct stable and beta
revisions served for its own platform. It installs each release checkout's locked dependencies.
Each release has its own provider/version claims within the existing daily model budget.

The separate publication stage merges that run's verdicts into
`compatibility/<Kestrel version>/<Node platform>-<architecture>.json` on the public releases
project's main branch. Its pinned copy of `scripts/release/provider-compatibility.mjs` consumes
the run-specific worker evidence on both success and failure. Update the factory tool bundle and
workflow checksum together when the evidence format changes. The Mac publisher uses the same
login Keychain item as the release script, or a stage-scoped `COMPATIBILITY_TOKEN` with API write
access to the releases project. Credentials are consumed by the publisher only.

The feed reports the exact versions that passed the probe, complete scripted sessions and regression
comparison, plus the number of completed real-model scenarios. Provider and suite failures carry
a public issue description. Skipped runs, missing evidence and infrastructure errors cannot certify
a version or clear an issue. The newest completed verdict for each pair wins by test start time.
Clients with feed support read their version's file at launch, periodically and on manual refresh.
A release which has left both channels keeps its published results. Platforms without a matching
test worker and older builds without source provenance have no inferred certification.
