# Developing Kestrel

Build, run, and test Kestrel locally. For the Mac app download and a product overview, see the [README](README.md).

## Run it from source

Needs Node 24 or newer (the server uses Node's built-in SQLite) and pnpm.

```bash
pnpm install
```

Start the server first, then the UI, each in its own terminal:

```bash
pnpm dev:server
```

```bash
pnpm dev:ui
```

Open http://localhost:5173. The server listens on `127.0.0.1:4317` only.

### The native app

```bash
pnpm dev:app
```

Opens Kestrel in an Electron window. It starts its own server (on a free port, as a child process
on Electron's Node), so it does not collide with `pnpm dev:server` / `pnpm dev:ui`. Both use
`~/.kestrel-dev` unless you set `KESTREL_DATA_DIR`, so give one of them its own if you run both
at once. (`~/.kestrel` is kept for an installed app; nothing run from this checkout opens it.) Quitting the app stops the server and any agents; with agents at work it asks first (`app/quit-guard.mjs`), except when stopped from its terminal (Ctrl-C, `pnpm dev:restart`), which goes ahead and says so. To run the built UI instead of Vite:
`pnpm --filter @kestrel/ui build`, then `pnpm --filter @kestrel/app start`.

A signed, notarized `Kestrel.dmg` (Apple Silicon) is built by `scripts/release/make-release.sh`,
and the Windows installer and Linux AppImage by `scripts/release/make-release-desktop.sh`;
the installed app uses `~/.kestrel` and updates itself. See [RELEASING.md](RELEASING.md).

Kestrel runs from source on macOS, Linux and Windows. What differs between them is asked in one
place, `server/src/host.ts` (which shell, how a command is ended) with the names and words in
`server/src/shared/platform.ts`; a feature that cannot work on a platform refuses with the reason.
On Linux, install `bubblewrap` and `socat` for the sandbox that holds a child session's commands.

Tabs: ⌘N or ⌘T new session tab, ⌘W close tab, ⌘1–9 switch, ⌘K switch session. Right-click the
sidebar to add a project, folder or session. (Browsers reserve some of these shortcuts; the
buttons and the menu always work.)

The server makes a new access token every time it starts and writes it to
`~/.kestrel-dev/launch.json` (readable by you only). The Vite dev server hands that token
to the page; in the app the Electron shell makes the token and hands it over itself. If the
server restarts, an open page fetches the new token by itself.

### A worker node (no window)

```bash
pnpm --filter @kestrel/server kestrel node run        # starts the node: the same server, no window, no UI origin
pnpm --filter @kestrel/server kestrel                 # one line of how the node is, and the commands
pnpm --filter @kestrel/server kestrel node            # the node's commands
pnpm --filter @kestrel/server kestrel node status     # asks the running node, over its socket
pnpm --filter @kestrel/server kestrel node stop       # ends its sessions' turns and stops it
pnpm --filter @kestrel/server kestrel node join       # signs in with a code typed on another device, then asks to join
pnpm --filter @kestrel/server kestrel node configure  # join, agents, git and the administrator's steps, one after another
pnpm --filter @kestrel/server kestrel version         # the version
```

(`kestrel` here is the package script; installed, the command is `kestrel` too. `kestrel` is a general command, and the
worker node's commands are its `node` group. The first version's words with no group, `kestrel-node run`, `kestrel status`,
`kestrel setup` and the rest, are still taken: an installed node's unit and install script type them. The `kestrel-node`
package script is kept for the same reason.) `server/src/node.ts` calls the same start function as `server/src/index.ts` (`startKestrel` in
`server/src/start-server.ts`) with kind `node`. It listens on loopback only (the token and the Host and Origin checks stand,
and no browser origin is allowed), keeps Kestrel Connect's sign-in in the file only you can read, and talks to the terminal over
`node.sock` in its data folder (mode 600; `KESTREL_DATA_DIR` for another folder, kept short: a Unix socket's path is limited
to about a hundred bytes). What needs a screen refuses with the reason (`server/src/shared/no-window.ts`).

`join` signs in to Kestrel Connect by a device authorization grant as the realm's `kestrel-node` client (it prints an address
and a short code to open on any device), then asks to join the account: a device already in it opens the request and types
the six-digit code the node prints, and the node asks for the second code that device shows. Ctrl-C withdraws. The tests drive it
with fakes and reach no network (`server/src/node-control/node-join.test.ts`).

```bash
pnpm --filter @kestrel/server kestrel node start              # starts the installed service, or says how to run it
pnpm --filter @kestrel/server kestrel node logs [-f] [-n 500] # the node's log: journalctl for its unit, else its log file
pnpm --filter @kestrel/server kestrel node uninstall          # leaves the account and removes the installed node
```

`status`, `stop`, `join` and the node's part of `uninstall` go over the socket, from one closed list (`NODE_COMMANDS` in
`server/src/shared/node-commands.ts`); `start` and `logs` are the terminal's alone (`TERMINAL_COMMANDS`), since the node
may not be running to answer. `status` still says what it can when nothing answers: lingering, the service, free disk
and the installed bundle. A node not started by systemd writes its log to `logs/node.log` in its data folder (mode 600,
one rotation).

#### A bundle and the install script

The bundle is built on Linux (node-pty is compiled for it). From a Mac, in Docker, with the checkout mounted:

```bash
docker run --rm -v "$PWD":/src -w /src node:24-bookworm sh -c \
  'corepack enable && pnpm install --frozen-lockfile && scripts/release/node-bundle/build.sh x64'
```

On an Apple Silicon Mac that container is arm64 unless `--platform linux/amd64` is given (emulated, slow); for
`arm64` the build is native there and runs its own check. Either leaves `dist/node/kestrel-node-linux-<arch>.tar.gz`
and its `.sha256` (RELEASING.md, "The worker node's bundles"). `pnpm install` inside the container replaces the
checkout's `node_modules` with Linux ones: run `pnpm install` again on the Mac afterwards, or build from a second
clone.

To try the install script without publishing, point it at that folder; it reads
`<url>/kestrel-node-linux-<arch>.tar.gz` and its `.sha256` from there, whichever version is asked for:

```bash
KESTREL_NODE_URL=file:///src/dist/node sh scripts/release/install.sh
```

On a test machine or container, copy the bundle, its `.sha256` and the script over and run it there as the node's
user, the same way (`KESTREL_NODE_URL=file://$HOME/bundle sh install.sh`). As through `curl | sh`, it goes on
to `kestrel node configure` on the terminal; `KESTREL_NODE_TTY=/nowhere` shows what it does with no terminal. On a machine or
container with a systemd user manager (a plain `docker run` has none: the script then says so and how to run
`kestrel node run` by hand, then `kestrel node configure`). Run it twice to see an upgrade in place. `KESTREL_NODE_START_WAIT`
(seconds, default 20) is how long it waits for the node's socket. Its tests run it against stub `uname`, `id`,
`systemctl`, `loginctl` and a package manager in a temporary home, fetching over `file://`, with no network:

```bash
node --test scripts/release/install.test.mjs
```

### Sessions from another computer, without a second computer

```bash
KESTREL_DATA_DIR=~/.kestrel-remote-sessions-preview pnpm --filter @kestrel/server exec tsx scripts/seed-remote-sessions.ts
```

Puts four sessions of a pretend "Studio Laptop" into that store's replica (`server/scripts/seed-remote-sessions.ts`):
a short one, a long one of 320 messages with attachments and a tool's picture, one running, and one whose copy is
behind its head (the page asks the laptop, which is never there, and says it did not answer). It needs
`KESTREL_DATA_DIR` and refuses the installed app's store; run it with the server stopped, then start the server and
UI on that store (the `kestrel-remote-sessions` entry of `.claude/launch.json` does both, on ports 4387 and 5243).
Nothing in the app runs it.

### The demo workspace

```bash
pnpm demo            # --fresh makes it again from nothing; --light or --dark forces the theme
```

Opens the Electron app on a workspace made for screenshots: four sample projects with real
folders, sessions in every state on all three agents, groups (one inside a project), tags, pins,
an archived session, two workstreams (one complete, one with a session waiting on another), a
handoff, pull requests in several states, code reviews with a finished review, and saved actions.
A scripted agent stands behind "Claude", so a new session answers (`server/src/agents/scripted.ts`
lists what a message does: `/review`, `/approve`, `/stream 20`, …). No model is called and nothing
is posted anywhere. Its data is in `~/.kestrel-demo` and it keeps its own app state, so it runs
beside your real Kestrel. `KESTREL_DEMO=1` is the switch (`server/src/seed-demo.ts`); the browser
and simulator panes and the terminal are live parts, so they are empty until you use them.

`pnpm demo --story` opens one chosen moment instead, for a screenshot that has to be read at a
glance: one task split across App, API and Docs as one workstream, one of the three sessions
waiting on a question (the window opens on it), and the unrelated folders folded. It keeps its own
data in `~/.kestrel-demo-story`; `KESTREL_DEMO_SCENE=story` is the switch
(`server/src/seed-story.ts`). `pnpm demo --story --reviews` is the same moment with two review
requests waiting in CODE REVIEWS (`KESTREL_DEMO_SCENE=story-reviews`, data in
`~/.kestrel-demo-story-reviews`).

`pnpm demo --tickets` is the demo with tickets switched on and a sample tracker holding one sprint
of tickets, one of them under way: open Tickets in the top menu, and try Work this ticket, moving a
status and the cards that propose a change (`KESTREL_DEMO_SCENE=tickets`, data in
`~/.kestrel-demo-tickets`). The sample tracker forgets its moves and comments when the server
restarts. `pnpm demo --sidebar` seeds a busy organization's workspace, for looking at the sidebar
with many projects, colours and pins.

`pnpm demo --design-review` is the demo with one open design review of two designs (five screens), light and dark, on
"Redesign the tide journal" (Platform), for trying the card docked and full screen (`KESTREL_DEMO_SCENE=design-review`,
`server/src/seed-design-review.ts`, data in `~/.kestrel-demo-design-review`).

`pnpm demo --artifacts` is the demo with a library of artifacts to try by hand: folders in the account and in two
projects (Platform's Findings holds many reports and a nested December), pictures, a PDF, Markdown, code, a log and a
zip for the previews, long names, and expiry dates a few hours, a day and weeks away (`KESTREL_DEMO_SCENE=artifacts`,
`server/src/artifacts/demo-seed.ts`, data in `~/.kestrel-demo-artifacts`).

`pnpm demo --feed` seeds one session for every kind of post Kestrel Feed shows, for trying the feed by hand
(`KESTREL_DEMO_SCENE=feed`, `server/src/feed/seed-feed.ts`, data in `~/.kestrel-demo-feed`). The scripted
agent asks its permission, questions, plan and delegation, so an answer goes the whole way. The reviews and
cards other parts of Kestrel raise come from `seed-feed-reviews.ts`: a design of one screen and one of several, the
findings a review ended with, a verify report, a pull request with its card and one without, and a factory with a gate,
a stage's card and a foreman's question. The factory's posts appear about half a minute after the start.

`pnpm demo --release` is the demo with 0.0.34's sidebar changes laid out to try by hand
(`KESTREL_DEMO_SCENE=release`, `server/src/seed-release.ts`, data in `~/.kestrel-demo-release`; add
`--fresh` to make it again). The server log prints the same list when it makes the scene:

- **Caret opens the path:** the window opens on "Upgrade to Node 24" with PROJECTS, Platform and
  its group "Runtime upgrades" folded, so only the kept path shows; click each caret on it.
- **Mark as read for a subtree:** right-click "Redesign the settings pages" (Bellbird): it and three
  sessions under it are unread, two levels deep. Mark as read, then Undo in the toast. "Upgrade to
  Node 24" has one unread under it.
- **Project page scrollbar:** open Harbor (64 sessions over two months) and click through Sessions,
  Instructions (four lines) and Files (two); the gutter should not jump.
- **Workstreams:** "Search relevance" has a session working and "Account deletion" one waiting on you
  (their Archive items are dimmed with a short reason); "Dark mode" is idle, so Archive works;
  "Release 2.4" is pinned by its lead and drawn under PINNED; "Pricing page refresh" is complete
  (WORKSTREAMS says "2 completed", with the demo's "New onboarding").
- **Lead in one place:** each lead above is drawn only as its workstream, not in Bellbird, Platform or
  Docs, and its own child there is drawn a level up; the complete one's lead is back in Docs.
- **Pins:** "Version bump in the app" is pinned and inside the pinned "Release 2.4"; "Auth flow polish"
  is a plain pinned session, Docs a pinned project, "November launch" a pinned group.
- **Tags:** v2.3 and perf are on many sessions; rename "front-end" to "frontend" to merge the two;
  spike is on one session.

`pnpm demo` clears the variables a Kestrel session's shell carries (`ELECTRON_RUN_AS_NODE` and every
`KESTREL_*` but the demo's own), so it can be started from inside Kestrel and opens a window beside it.

To start again from clean fake data, run with `KESTREL_FAKE=1` and delete
`~/.kestrel-dev/kestrel-fake.sqlite*`. Worktrees live in `~/.kestrel-dev/worktrees/`.

| Variable | Default | Meaning |
|---|---|---|
| `KESTREL_PORT` | `4317` | Server port (always on loopback) |
| `KESTREL_UI_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Origins allowed to call the server |
| `KESTREL_DATA_DIR` | `~/.kestrel-dev` from this checkout, `~/.kestrel` in an installed app | Database, launch file, worktrees |
| `KESTREL_FAKE` | off | `1` opens a separate seeded fake store instead of the real one. Real sessions work in both |
| `KESTREL_DEMO` | off | `1` opens the demo workspace (`pnpm demo`): fake data with the rest of the app filled in, the scripted agent, a store of its own |
| `KESTREL_SETUP_PREVIEW` | off | `1` in a checkout: Set up this computer shows the list a new Mac would be shown for this computer's real set-up, with no account and no second computer. Nothing is uploaded |
| `KESTREL_ACCOUNT_PREVIEW` | off | `1` in a checkout: a second computer, Studio Mac, is put into this store's replica with its projects and sessions (`server/src/seed-account.ts`): one project this computer also has (by the repository key of its first project with an `origin`; none is shown when there is no such project), one it does not have with two sessions, one with none, and a plain folder. No account is needed and nothing is uploaded. Never active in the installed app |
| `KESTREL_SAMPLE_REVIEWS` | 9 | With fake data, how many sample review requests wait in CODE REVIEWS (up to 1000) |
| `KESTREL_SAMPLE_UNREAD` | all | With fake data, how many of those are unread (the most recent ones); the rest are marked read |
| `KESTREL_SAMPLE_TICKETS` | 6 | With fake data or the demo, how many tickets the sample tracker holds (up to 1000), to see a long list |
| `KESTREL_PERSISTENCE` | `sqlite` | `memory` keeps everything in memory |
| `KESTREL_NODE_PORT` | `4318` | The worker node's loopback port (`pnpm --filter @kestrel/server kestrel-node`); `0` takes any free one |
| `KESTREL_CRASH_DSN` | none | A test address for crash reports. A checkout never reports without it; with it, it reports there as `development` |
| `KESTREL_TEST_CRASH_REPORT` | off | `1` sends one crash report from the server at launch and prints whether it left |
| `KESTREL_STARTUP_STATS` | off | `1` logs one local `[kestrel-startup]` JSON line at the end of a new session’s first run |

### Comparing startup costs

Start the server with `KESTREL_STARTUP_STATS=1`. Group the log lines by provider and compare
the same task, model, role, permission mode and project setup on each revision. Keep cold and
warm runs separate. Include scratch, ordinary edits, delegation, review, verification, scheduled
jobs and workflows. Check both successful discovery and refusals under read-only or disabled
features. A faster launch that misses a required action is a regression.

- Times are milliseconds from the start of workspace preparation. `launchMs` ends at adapter
  launch, `readyMs` at its startup event, `firstTextMs` at the first nonblank assistant message,
  `firstToolMs` at the first tool other than discovery, and `runMs` at completion or failure.
  `lookups` counts explicit tool search events. Provider-internal searches may be invisible.
- `instructionChars` and `sections` measure generated text before provider-specific translation
  in UTF-16 code units. Section counts exclude separators. `firstInput` includes cached tokens
  and `firstCached` is the cache-read subset. Compare with `runInput` and `runOutput` across
  the whole first run to spot work shifted into extra requests.
- `activeMcpTokens` and `deferredMcpTokens` are end-of-run estimates across all MCP servers
  when the adapter reports those categories. Missing fields mean unavailable. The diagnostics
  record no prompts, tool arguments, paths or session identifiers. An adapter that never emits
  a terminal event produces no line.

## Test

A merge request's pipeline runs the [affected checks](#merge-request-checks), so there is no need to run whole suites
before opening one. Run a single file while you work on it, for example
`pnpm --filter @kestrel/server exec vitest run src/roles.test.ts`. Everything at once:

```bash
pnpm test
```

```bash
pnpm --filter @kestrel/server typecheck
```

```bash
pnpm --filter @kestrel/ui build
```

The server and the UI are typechecked by TypeScript 7, the native compiler, which takes seconds for the whole program.
There is no incremental build or project reference to keep up to date: they would save only a few seconds more. The workspace
root stays on TypeScript 5 because `scripts/ci/check-module-boundaries.mjs` parses source through the compiler's older
JavaScript API, which TypeScript 7 does not have. Do not raise the root's version without moving that script.

The server's tests run in as many Vitest workers as the CPUs and memory the process may really use: one per CPU less
one on a laptop, and in a CI pod the cgroup's CPU quota and memory limit rather than the node's CPU count
(`server/src/test-workers.ts`; on CI the count is printed as `Test workers: …`).

Vitest runs the tests of one file one after another, so the slowest file is the least time the suite can take, on
any number of CPUs or runners. Split a file of integration tests before it takes a minute or two on CI, and put what the
parts share in a `*-test-support.ts` beside them (`server/src/delegate-elsewhere/across-test-support.ts`). A UI test that
draws components takes its modules from `freshModules()` (`ui/tests/vite-modules.ts`) rather than starting a Vite server
for each render: what Vite compiled is shared by the file's tests, and each test still evaluates the modules anew. A test in a browser
opens pages built once by `servePages()` (`ui/tests/built-pages.ts`), not Vite's development server, and is named
`*-browser.test.ts`: CI's `test-browser` runs every file with that name. `pnpm --filter @kestrel/ui test` (`ui/tests/run.ts`)
builds those pages once for all the files it runs, when there is a browser to open them, and takes file names to run only those.

### Merge request checks

The `choose-checks` job runs `scripts/ci/checks.mjs --choose` once, for the entire MR diff against
`CI_MERGE_REQUEST_DIFF_BASE_SHA`. Each verification job reads that decision before installing dependencies, shows it in
its log, and fails without it. A skipped
job still starts a runner, but reserves next to nothing there. To force all checks, add the `full-ci` label
before creating a new MR pipeline or set `KESTREL_FULL_CI=1` for that pipeline.

- UI source, tests and card gallery changes run UI typechecking, UI tests, Chromium and Vite.
  UI source changes also run the server tests that read the UI directly.
- Changes confined to individual desktop helpers listed in the selector run the app tests.
- Server and package test edits run those tests and server typechecking.
- Any other source in `server/src` runs server typechecking and the server tests that reach it by import
  (`vitest related`), split over two `test-server` runners, and the browser tools' test on a real page. Provider source
  edits also run that provider's unit and integration tests.
- A source in `packages/agent-contract` runs every server and UI job, with only the server tests that import it. The app
  job joins when the installer's tests reach the file. Its package manifest still runs everything.
- Vitest follows imports only. A test that reads the repository's files or runs one as a program is listed with the
  paths it reads in `scripts/ci/server-test-readers.mjs`, and runs when one of them changes. `typecheck-server` fails
  when a file in `server/src` finds another by its own path (`import.meta.dirname`, `import.meta.url`) and is not listed.
- A deletion is checked like an edit, and a move like a deletion and an addition: what imported the file had to change
  too, and brings its tests. A file that comes or goes at the top of `server/src` or `ui/src` also runs the layout check.
- Mixed changes combine their checks. A valid version bump by itself adds no checks, nor does Markdown under
  `agents/` and `docs/`. File mode changes and missing diff history trigger full verification.
- Any other file (a manifest, a fixture, configuration, the lockfile, `design/`, `scripts/`) is asked of
  `nx show projects --affected`, and every suite of the projects it names runs whole. What a suite reads outside its project
  is an input of that project's `test` target in its `package.json`; `suiteRunner` in `nx.json` is what runs the suites
  themselves, `.gitlab-ci.yml` included, and a change to it also runs every library's tests. **When a test starts reading a file elsewhere, add it there**, or a change to that
  file will not run the test. Name what to include: `affected` ignores a `!` pattern outside the project. Nothing reads the
  pictures and PDFs of `design/`, so they run nothing. `choose-checks` installs the packages only when it has to ask, and
  without an answer everything runs.
- A push to main whose commit passed in its merge request is not tested again. Merges are fast-forward only, so it is the same
  commit; the merge request must also have been into main and from the commit main was at, or it may have tested fewer changes
  (`scripts/ci/passed.mjs`). Only the cached checks run, because main fills the shared Nx cache. Everything runs when
  no such pipeline is found, with `KESTREL_FULL_CI=1`, and on the first push after a day without a full run, which records the
  test times. Release lines always run everything.
- Imported GitHub requests keep their
  isolated checks without the trusted cache or browser.

`node scripts/ci/timings.mjs` shows where full pipelines spend their time: wall time, then queue, start-up, git, cache,
install and work for each job and runner. It reads the last 20 from GitLab through a signed-in `glab`. Pass pipeline
ids to read those instead, `--before <id>` to look further back, or `--json` for the data.

Run `node --test scripts/ci/checks.test.mjs scripts/ci/server-test-readers.test.mjs` when changing the selector.

### What a job fetches

`design/` is most of this repository's size, nearly all of it pictures and PDFs, and every job on the k3s runner starts with an
empty folder. So there the `pre_get_sources_script` hook in `.gitlab-ci.yml` turns the fetch into a partial clone with a sparse
checkout: `design/**/*.png`, `*.gif` and `*.pdf` are neither downloaded nor written. The rest of `design/` is, because the
browser tests build pages from it.

- A test or a script that reads one of those files finds it missing in CI. Keep what a test needs outside `design/`.
- `git` in a job cannot read a file that was left out, or an old version of 16 KiB or more. `git diff --name-only`,
  `git log` and `git status` work. Give a job that needs more `GIT_DEPTH: "0"`: it gets everything.
- The VM runner keeps its checkout between jobs and fetches only what is new, so the hook does nothing there. It must not:
  a later job of a branch without the hook would fail on the files missing from that checkout.

### CI images

`scripts/ci/images/` has a Dockerfile for each of the two images CI jobs run in. `node.Dockerfile` is Node 24 with
the compiler node-pty needs. `browser.Dockerfile` is Playwright's image, whose version has to be `playwright-core`'s in
`server/package.json` (`images.test.mjs` checks it). Both add the pinned pnpm and a pnpm store, `/opt/pnpm-store`,
holding every package of `pnpm-lock.yaml`. Neither holds source code or secrets.

An image's tag is a hash of its Dockerfile, `pnpm-lock.yaml`, `pnpm-workspace.yaml` and the pnpm version
(`scripts/ci/images/image.sh tag node`). There is no `latest`. Jobs name an image by tag and by
the digest of the push that made it, so they run what was tried even if the tag is moved. A build job refuses a tag that is
already in the registry: it neither uses nor replaces it. It also stops when the registry gives no clear answer.

Nothing rebuilds them automatically. After one of those files changed on `main`, when you want the speed back:

1. In a pipeline of `main`, play `ci-image-node` and `ci-image-browser`. Each builds its image, installs the workspace in it
   with no network, loads node-pty or opens a page in Chromium, and pushes it. A merge request that changes those
   files has the same two jobs, which push nothing.
2. Put the reference the build job printed where the jobs name their image in `.gitlab-ci.yml`, in a merge request. Its own
   jobs run in the new image, so its pipeline shows that the runners can pull it and that the checks pass in it.
3. Put the same references in the list of images the runner's nodes pull ahead of time, kept with the runner's
   configuration. Until then the first job on each node waits for the pull.

An image that is behind is slower, never wrong: each job still runs `pnpm install --frozen-lockfile`, which downloads
what the store lacks, and its log starts with a note that the image was built for another lockfile. 
A merge request that raises `playwright-core` also raises the version in `browser.Dockerfile`. It keeps naming the old
browser image, because only `main` pushes a new one, and `test-browser` downloads the matching Chromium
itself (about 20 seconds). After the merge, follow the steps above.

If that Chromium needs a system library the old image lacks, `test-browser` fails. Run it in Playwright's own image in
that merge request, with these two changes to the job. `pipeline-rules.test.mjs` accepts exactly this:

- `image: mcr.microsoft.com/playwright:v<version>-noble`, with `playwright-core`'s version from `server/package.json`.
- As a line of `before_script` ahead of `pnpm install`, because that image has no pnpm:

  ```yaml
  - npm install --global "$(node -p 'require("./package.json").packageManager')"
  ```

Take both out again when you name the new browser image.

The image's store takes the place of a pnpm cache in CI, so no job restores or saves one. The checks of an imported
GitHub request (`pr-bridge-import-checks`) use neither: they run in the public Node image and download their packages.

#### How the suites are split

`test-server`, `test-ui` and `test-browser` run in parts. A push to `main` records how long every test file and design page
took, and `record-test-times` keeps the last 20 runs as an artifact (`scripts/ci/test-times.mjs`). Each pipeline loads that
history once (`load-test-times`), and its parts share the files out by the median of the five newest runs
(`scripts/ci/test-parts.mjs`). Nothing has to be listed: a new test file counts as an average one until it has been timed.

- Only as many parts run as it takes to bring each to about 100 seconds. The others stop before installing anything.
  The parts written out in `.gitlab-ci.yml` are the most there can be.
- Server tests chosen by import always take two parts, shared out by the same times: only Vitest knows how many there are.
- With fewer than three recorded runs, none in the last two weeks, or no answer from GitLab, the split is fixed: two server
  parts, two browser parts and one UI part.
- `record-test-times` fails, as a warning, when the parts did not run every test file exactly once.
- If you retry `load-test-times` or `choose-checks` by hand, retry every part after it too: parts that read different
  answers split differently.
- Run `node --test scripts/ci/test-parts.test.mjs scripts/ci/test-times.test.mjs scripts/ci/time-budget.test.mjs` when
  changing the split or the budgets.

#### What the jobs reserve

A job on the k3s runner waits until a node has the CPU and memory it requests, before it can find out that it has nothing to
do. So `choose-checks` works out what every job of the test stage will run and hands each its request: the amounts in
`RESERVATIONS` (`scripts/ci/checks.mjs`), or next to nothing (`IDLE`) for one that will stop at once. They travel as a dotenv
report. `KUBERNETES_CPU_REQUEST` and `KUBERNETES_MEMORY_REQUEST` of each job name its own two variables, and its log starts
with the values the runner took. The limits are in `.gitlab-ci.yml`.

- The parts are jobs of their own because all parts of one `parallel` job share their variables. To add a part, add it to
  `RESERVATIONS`, `.gitlab-ci.yml` and the `needs` of the release jobs and `record-test-times`; `pipeline-rules.test.mjs`
  fails while they differ.
- A job started again uses the request its pipeline made.
- Every job of the test stage ends its log with the most memory it held and the CPU time it took. Compare that with
  its request before changing one. The memory includes file cache, which the kernel takes back when it needs to.

Measured on 2026-12-29 on a worker node with 4 CPUs, each job's own commands in a control group of its own, without the Nx
cache (the server suite's figures are from CI). The CPU request is what a job is sure of on a full node; all may use up to 8
(`test-server` 16).

| Job | Most memory | CPU time | Requests |
| --- | --- | --- | --- |
| `typecheck-server` | 1.6 GiB | 44s in 25s | 1 CPU, 1800Mi |
| `typecheck-ui` | 0.9 GiB | 31s in 20s | 1 CPU, 1Gi |
| `build-ui` | 1.7 GiB | 52s in 43s | 1 CPU, 1900Mi |
| `test-app` | 0.35 GiB | 70s in 44s | 1 CPU, 512Mi |
| `test-ui`, its one full part | 3.2 GiB | 489s in 143s | 1 CPU, 2Gi |
| `test-browser`, two full parts | 3.3 and 2.9 GiB | 268s in 236s, 157s in 258s | 2 CPU, 2Gi |
| `test-server` | 5.3 to 6.6 GB | - | 4 CPU, 8Gi |

`pnpm install` from the image's store takes 0.3 GiB, so it no longer sets the least a job needs. `test-ui` and `test-browser`
use more memory than they request. They stay within their 6Gi limit, but on a node that runs out of memory they are among the
first to be stopped.

A test file has a budget of 60 seconds and a job of the test stage one of 240, by their medians on `main`
(`scripts/ci/time-budget.mjs`). Going over warns and never fails a pipeline. `record-test-times` lists the files over budget
in its log. `node scripts/ci/time-budget.mjs` reports files and jobs and names the next thing to fix; it needs `glab` signed
in, and exits 1 when there is nothing to do, so a scheduled job can use it as its check.

### Nx workspace checks

Use the pnpm workspace package as the project boundary. A reusable module under
`packages/` declares its public source entry point in `exports` and exposes its
isolated tests as a `test-unit` script. Consumers declare a `workspace:*`
dependency and import through the package name. Keep platform I/O and integration
tests in the app or server that owns them.

```bash
pnpm exec nx show projects --affected --base=origin/main --head=HEAD
pnpm exec nx affected -t test-unit --base=origin/main --head=HEAD
pnpm exec nx run-many -t test-unit
```

CI uses Nx for these isolated tests, typechecking, and the Vite build. The MR
selector still runs the server and browser integration checks when their inputs
can change. Release branches select the full check set. Tests involving Electron,
Chromium, Git subprocesses or external state run through the existing jobs.

Nx stores task results locally under `.nx/`. A result is replayed only while everything the
check reads is unchanged. `nx.json` lists that, and `ui/package.json` and `server/package.json`
narrow or widen their typechecks:

- Every check depends on the lockfile, the pnpm and Nx configuration, the root `package.json`
  without its `scripts` and `version`, and what `scripts/ci/nx-environment.mjs` prints: the Node
  version, the system, the job's image and a few settings.
- `production` leaves out tests. The UI build and a package's dependencies use it, so a changed
  test reruns that package's tests and the server typecheck, which covers every package's tests.
- `.gitlab-ci.yml` is not an input. If a job starts passing something new to a cached check, such
  as an environment variable or a file outside the project, add it as an input in the same change.

A missing input replays an old pass over a broken change, so prefer one too many.
`scripts/ci/nx-inputs.test.mjs` holds files that must and must not count for each kind of check. To ask about a file:

```bash
pnpm exec nx show target inputs @kestrel/ui:build-ci --check ui/src/main.tsx
```

#### The shared Nx cache

CI can share results between jobs and pipelines through a server that speaks Nx's
[self-hosted cache protocol](https://nx.dev/docs/kb/self-hosted-caching) on the internal network.
Without one, everything still runs, only slower. Three CI variables turn it on, each limited to the
environment `ci/nx-cache`, which only the jobs that run Nx name:

| Variable | Protected | Holds |
| --- | --- | --- |
| `NX_SELF_HOSTED_REMOTE_CACHE_SERVER` | no | The server's address |
| `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` | yes, and masked | The token that reads and writes |
| `NX_CACHE_READ_TOKEN` | no, but masked | The token that only reads |

Only pipelines of protected branches write. A merge request could otherwise store a doctored result
that main replays ([CVE-2025-36852](https://nx.dev/blog/cve-2025-36852-critical-cache-poisoning-vulnerability-creep)).
The server enforces this: it refuses writes from the read token and never replaces a stored result.

**Before adding the write token**, clear **Settings > CI/CD > Variables > Allow merge request pipelines to
access protected variables and runners**. While it is on, GitLab gives a merge request between two protected
branches, such as a release line into `main`, the protected variables, and its own code runs with the write token in
reach. No script here can prevent that. Then open such a merge request and read its `typecheck-ui` log: it must say
`Shared Nx cache: read (ready)`. If a job warns that a merge request was given the write token, clear the
setting, replace the token and empty the cache.

Imported GitHub requests get neither address nor token. Never use a bucket plugin such as
`@nx/s3-cache`, which hands jobs the storage credentials, and never build a release from the cache.

`scripts/ci/nx-cache.mjs` picks the token and tries it once, because Nx stops a run whose token is refused.
It also checks that the server refuses a request without a token, as a proxy with no cache behind it does not.
A server that is down or misconfigured turns the cache off for that job, and the job log says why.

### Where code goes

Group code by the concern it serves, so the layout says what a module does:

- A concern shared by the server and the UI with no I/O of its own (shapes, checks, pure rules) is a module in
  the matching section of `packages/agent-contract/src/` (`core/`, `workflows/`, `reviews/`...) when every feature uses it, in its feature's `type:domain` library
  (`@kestrel/conversation`, `@kestrel/navigation`, `@kestrel/factories`...) when one feature does, or a workspace package of its own under `packages/` when it has its own
  logic and tests (for example `@kestrel/held`, the funnel for operations on held items). A package declares its
  layer as an Nx tag in its `package.json` (`"nx": { "tags": ["type:…"] }`) and may depend only on lower layers;
  `scripts/ci/check-module-boundaries.mjs` checks it.
- Server code lives in the folder of its domain, `server/src/<domain>/` (`workflows/`, `factories/`, `jobs/`...),
  with its routes, service, tests and held operations together. Add no new files at the top of `server/src/`. When
  you rewrite a top-level file, move it into its domain's folder in the same change.
- UI code lives with its feature, `ui/src/<feature>/` (`factories/`, `artifacts/`...), shared controls in
  `ui/src/components/`. Add no new files at the top of `ui/src/`.
- Each domain registers its operations on held items in `<domain>/held-ops.ts`, exporting
  `register<Domain>Ops(held, deps)`, called from the `SessionRuntime` constructor (see `workflows/held-ops.ts`).
- Import another package through its name and exports, never by a relative path into it.
- `scripts/ci/layout.test.mjs` fails the build on a new file at the top of `server/src` or `ui/src`. The files
  already there are listed in `scripts/ci/layout-legacy.json`, which only shrinks. The pre-commit hook runs the same
  test when a commit adds or removes such a file. `pnpm install` turns on the hooks (`scripts/enable-git-hooks.mjs`)
  unless the clone already has hooks of its own.

### Provider boundaries

Session lifecycle and transcript application live in the server. Each adapter
implements `AgentAdapter` from `@kestrel/agent-contract`. The contract also owns
the session and tool shapes shared by adapters, the server and the UI.
Provider-neutral process and host helpers live in `@kestrel/agent-host`.

Claude, Codex and OpenCode are separate packages. Put provider-specific wire
types, configuration and unit tests in the provider that owns them. Consumers
import the package entry point or an exported subpath. When the launcher and
protocol client share a type such as `OpencodeEndpoint`, define it in that
provider. Provider packages depend on the contract and host helpers. They must
have no dependency on the server, UI or another provider. CI verifies the Nx
module boundaries with `scripts/ci/check-module-boundaries.mjs`. Session integration
tests stay in the server.

### Module boundaries

Each workspace project carries one layer tag in its `package.json`
(`"nx": { "tags": ["type:…"] }`): `type:util`, `type:contract`, `type:domain`, `type:host`,
`type:provider`, `type:app` or `type:tooling`. A project depends only on lower
layers; utilities may use each other, and projects in one layer never import each
other. Another project is reached by its package name and a path its `exports`
lists: never by a relative path, a path into its `src`, or an undeclared
dependency. Workspace dependencies are checked as declared in `package.json` and
as imported in parsed source. Every package lists each entry point by name; a
wildcard export is refused, and so is any dependency of one app on another (the UI
reaches shared rules through the `type:domain` libraries and `agent-contract`, never
through the server). There is no list of exceptions. The `typecheck-server` and
`typecheck-ui` jobs run the check:

```bash
node scripts/ci/check-module-boundaries.mjs
node --test scripts/ci/check-module-boundaries.test.mjs
```

### Test temp folders

Tests make their scratch folders with `mkdtemp(join(tmpdir(), …))` or `testTempDir()` (`server/src/test-temp.ts`),
and they are cleaned up for you:

- **Server tests.** Vitest's global setup (`server/src/test-temp-global.ts`) makes one folder for the run,
  `kestrel-test-<stamp>`, in `/tmp` where it can be written to (a short path, so a worker node's Unix socket fits),
  otherwise in the system temp folder. The setup file `server/src/test-temp-setup.ts`, which must stay first in
  `setupFiles`, gives each test file a folder `f-XXXXXX` inside it and points `TMPDIR`, `TMP` and `TEMP` there, so
  everything the file makes, helpers, product code and child processes included, lands in it. That folder is removed
  after the file's own `afterAll` hooks, and the run's folder is removed whole when the run ends. A test may leave a
  folder for a later test in the same file. A removal that fails is logged and never fails a test.
- **Guard.** When the run ends, the global teardown names the test files whose folder could not be removed, and lists
  any `kestrel-*` folder that appeared directly in `/tmp` or the system temp folder during the run (something ignored
  `TMPDIR`). That is a failure on CI and a warning elsewhere, because the Kestrel app may be making such folders on
  the same computer.
- **The app's tests.** `pnpm --filter @kestrel/app test` runs `node --test` through `app/scripts/test-temp.mjs`, which
  points `TMPDIR` at one `kestrel-apptest-*` folder and removes it afterwards; the server's guard leaves that folder
  alone, since both run at once under `pnpm test`.
- **Interrupted runs.** The next run removes run folders of the same user older than a day whose process is gone.

New tests need nothing special: use `tmpdir()` or `testTempDir()`, never a hard-coded `/tmp`.

## Layout

```
server/   Node + TypeScript. HTTP and WebSocket on loopback: the session store, filing rules,
          agent adapters, worktrees, pull requests and the tools agents are given.
  src/model.ts          Project / Session / Group / Link, and what the UI receives
  src/workspace.ts      Operations: handoff, delegate, move, limits; the cached derived state
  src/filing.ts         Where a session is filed, from git evidence (pure functions)
  src/tree.ts           How groups and links become sidebar rows
  src/agents/           One adapter per agent, and the tools every session gets
  src/persistence/      The storage facade and its providers (SQLite, in-memory)
  src/shared/           Pure rules used by the server and the UI alike
  src/http.ts           API routes and the state socket
  src/security.ts       Launch token, Origin and Host checks
ui/       React + TypeScript + Vite. Talks only to the server; works in a plain browser.
  src/store.ts          The one copy of server data, transport, drafts
  src/components/       Sidebar, conversation, panes
  src/pages/            What the main canvas shows
app/      The Electron shell: window, menus, updater, notifications, packaging.
scripts/  Release, demo and public-copy scripts.
Brand/    The icon and its exports.
```

## Releases

[RELEASING.md](RELEASING.md) describes the build: signing, notarization, the update feed.

