import { publishStoreLaunch, storeBin } from './factories/store-launch.ts';
import { hostPlatform } from '@kestrel/agent-host/host';
import { startJobs } from './jobs/start.ts';
import { startWorkflowInputs } from './workflows/inputs/start.ts';
import { FactoryWorkStore } from './workflows/inputs/factory-work.ts';
import { workflowInputSources } from './workflows/inputs/wiring.ts';
import { factoryTakes, factoryTakesWords } from './workflows/inputs/pull-requests.ts';
import { LOCAL_AGENT_MACHINE } from '@kestrel/agent-contract/factories';
// Starts Kestrel's server: the one start function both entries call, index.ts for the app (Electron, `pnpm dev:server`,
// `pnpm demo`) and node.ts for a worker node (docs/designs/worker-nodes.md, section 3). Everything that was wired at
// the top of index.ts is wired here, in the same order; the entry says what kind of server this is, where its data is
// and which port, and what it read from the environment. It ends no process: `close()` stops the server in order and
// the entry ends the process (process-exit.ts).
import { createProject } from './project-store.ts';
import { AdoptHere } from './account-adopt.ts';
import { folderHere, lookReport, oneLook } from './account-project-here.ts';
import { fileURLToPath } from 'node:url';
import { hasNoWindow, type KestrelKind } from '@kestrel/agent-contract/core';
import { applyNodeDefaults } from './node-control/defaults.ts';
import type { AgentAdapter } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import type { ConnectStorage } from '@kestrel/agent-contract/connect';
import type { KestrelConnect } from './connect/link/connect.ts';
import { notesSource } from './whats-new/notes.ts';
import { WhatsNew } from './whats-new/store.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { reviewingComments } from './review-requests/reviewing.ts';
import { join } from 'node:path';
import { claudeAdapter } from '@kestrel/provider-claude';
import { codexAdapter } from '@kestrel/provider-codex';
import { opencodeAdapter } from '@kestrel/provider-opencode';
import { scriptedAdapter } from './agents/scripted.ts';
import { titleProviders } from './agents/title-providers.ts';
import { createKestrelServer } from './http.ts';
import { realSideAsks, startBearings } from './bearings/start.ts';
import { FollowupsService } from './followups/service.ts';
import { scriptedFollowupAsk } from './followup.ts';
import { computerName, nodeClones, startConnect } from './connect/link/start.ts';
import { wireElsewhere } from './delegate-elsewhere/wire.ts';
import { ProjectMirror } from './project-clone/mirror.ts';
import { NodeProjectPrefsStore } from './project-clone/prefs.ts';
import { NodePusher } from './runtime/node-push.ts';
import { nodeUpdater } from './node-update/start.ts';
import { nodeSettings } from './node-settings/start.ts';
import { CLONES_FOLDER } from '@kestrel/agent-contract/projects';
import { commands, startCommandHelper } from '@kestrel/agent-host/commands';
import { StallWatch } from './background/stall-watch.ts';
import { startCrashReporter } from './crash-reports/start.ts';
import { crashReportSetup } from '@kestrel/settings';
import { detailsSources, watchBasePipeline } from './details-api.ts';
import { sessionRoutes } from './session-routes.ts';
import { syncPullRequests } from './pull-request-sync.ts';
import { originUrl } from './git.ts';
import { sharedGlabSignIn } from './pull-requests/glab.ts';
import { sampleReviewCount, sampleReviewRequests, sampleUnreadCount, storyReviewRequests } from './review-requests/fake.ts';
import { asReviewArrivals } from './review-requests/arrivals.ts';
import { githubReviewRequests } from './review-requests/github.ts';
import { gitlabReviewRequests } from './review-requests/gitlab.ts';
import { ReviewRequestStore } from './review-requests/store.ts';
import { trackReviewed } from './review-requests/reviewed.ts';
import { REVIEW_CHECK_MS, syncReviewRequests } from './review-requests/sync.ts';
import { reviewStarter } from './review-requests/auto.ts';
import { asDismissedKeys, asReviewOrder, reviewSessionTitle } from '@kestrel/agent-contract/reviews';
import { ready } from '@kestrel/agent-contract/core';
import { asClosedTickets, asStoredTickets, asTicketLinks, asTicketSettings } from '@kestrel/agent-contract/tickets';
import { madeTicketsKept } from './tickets/made.ts';
import { TicketStore } from './tickets/store.ts';
import { syncTickets } from './tickets/sync.ts';
import { sessionTickets } from './tickets/session.ts';
import { ticketSources } from './tickets/sources/index.ts';
import { sampleSeenKeys, sampleTicketLinks } from './tickets/sources/fake.ts';
import { plainCredentials, sealedCredentials } from './tickets/credentials.ts';
import { PROTECTED_FILES } from '@kestrel/agent-contract/core';
import { accountPorts, McpServerStore, portsBeforeAccount } from './mcp-servers/store.ts';
import { plainSecrets, sealedSecrets } from './mcp-servers/secrets.ts';
import { JiraConnection, SAMPLE_TRACKERS_REASON } from './tickets/jira-connection.ts';
import { LinearConnection } from './tickets/linear-connection.ts';
import { readVaultKey } from './connect/link/vault.ts';
import { SHUTDOWN_DEADLINE_MS, timedSteps } from '@kestrel/agent-contract/core';
import { FollowupRuns } from './followups/runs.ts';
import { SessionRuntime } from './runtime.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { sqlitePersistence } from './persistence/sqlite.ts';
import type { Persistence } from './persistence/types.ts';
import { sampleBackgroundTasks, sampleCommands, seedFakeWorkspace } from './seed.ts';
import { makeDemoProjects, makeStoryProjects, seedDemoExtras } from './seed-demo.ts';
import { seedStory } from './seed-story.ts';
import { askFeedCards, seedFeed, seedFeedDesign } from './feed/seed-feed.ts';
import { FEED_REPOSITORY } from './agents/scripted-feed.ts';
import { seedFeedCards, seedFeedFactory, seedFeedReviews } from './feed/seed-feed-reviews.ts';
import { seedPRWorkflow, seedPRWorkflowFollowups } from './seed-pr-workflow.ts';
import { seedFactoryRuns } from './workflows/seed-factory-runs.ts';
import { seedSidebar } from './seed-sidebar.ts';
import { RELEASE_TRY, seedRelease } from './seed-release.ts';
import { seedDesignReview } from './seed-design-review.ts';
import { seedDemoArtifacts } from './artifacts/demo-seed.ts';
import { vaultProjects } from './kestrel-vault/projects.ts';
import { LOOPBACK_HOST, newLaunchToken, sessionToken } from './security.ts';
import { mcpUrl } from './kestrel-mcp.ts';
import { previewStartComputers, seedAccountPreview } from './seed-account.ts';
import { Workspace } from './workspace.ts';
import { githubLoginLookup, sampleUsername } from './git-settings/github-login.ts';

/** How often a computer with no account id yet tries naming itself the holder of its addresses again. */
const HELD_ON_RETRY_MS = 60_000;


export interface StartOptions {
  /** The app's server, or a worker node's: with no window to serve, nothing that needs one (shared/no-window.ts). */
  kind: KestrelKind;
  dataDir: string;
  /** 0: any free port, which `port` on the handle then names. Always on loopback. */
  port: number;
  /** The origins the UI is served from. A worker node has none: every browser origin is refused. */
  uiOrigins: readonly string[];
  /** The launch token the shell made (at least 32 characters); absent, the server makes one. */
  token?: string;
  /** The KESTREL_* switches (KESTREL_DEMO, KESTREL_FAKE, ...), read once here; the entries pass `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The key for the protected store, read by the caller; null: a file only the user can read. Absent: read from the app's pipe. */
  vaultKey?: Buffer | null;
  /** Tests: a store of their own, and the agents behind each name. */
  persistence?: Persistence;
  adapters?: Partial<Record<Agent, AgentAdapter>>;
}

/** A running server. */
export interface KestrelHandle {
  kind: KestrelKind;
  dataDir: string;
  version: string;
  /** The port really bound. */
  port: number;
  token: string;
  runtime: SessionRuntime;
  workspace: Workspace;
  connect: KestrelConnect;
  /** Stops the server in order, each step timed into the log; once, however often it is asked for. Resolves with the timings. Does not end the process. */
  close(): Promise<string>;
}

/** A checkout's version, from app/package.json, so the dev page knows its release too. */
function checkoutVersion(): string {
  try {
    return String(JSON.parse(readFileSync(new URL('../../app/package.json', import.meta.url), 'utf8')).version ?? '');
  } catch {
    return '';
  }
}

/** This copy's version: the app's, or a checkout's. */
export const kestrelVersion = (env: NodeJS.ProcessEnv = process.env): string => env.KESTREL_APP_VERSION || checkoutVersion();

export async function startKestrel(options: StartOptions): Promise<KestrelHandle> {
  const { kind, dataDir, port, uiOrigins } = options;
  const env = options.env ?? process.env;
  // Before the server has grown: git and every other short command is started by a small process from here on.
  startCommandHelper();
  // KESTREL_DEMO=1 (`pnpm demo`) is the demo workspace: fake data with the rest of the app filled in
  // and the scripted agent, in a store of its own (seed-demo.ts).
  const demo = env.KESTREL_DEMO === '1';
  // KESTREL_DEMO_SCENE=story (`pnpm demo --story`) is the demo cut down to one moment: one task across
  // three projects, one question waiting, nothing else asking for the eye (seed-story.ts).
  // KESTREL_DEMO_SCENE=story-reviews is the same moment with two review requests waiting in CODE REVIEWS.
  // KESTREL_DEMO_SCENE=tickets (`pnpm demo --tickets`) is the demo in a store of its own, for showing
  // tickets: the sample tracker's sprint (tickets/sources/fake.ts), which every fake run but the story
  // and sidebar scenes lists once tickets are turned on. This scene starts with them on.
  // KESTREL_DEMO_SCENE=release (`pnpm demo --release`) is the demo with this release's sidebar changes laid
  // out to try by hand (seed-release.ts): unread delegate trees, a project with 64 sessions, five workstreams.
  const releaseDemo = demo && env.KESTREL_DEMO_SCENE === 'release';
  const sidebarDemo = demo && env.KESTREL_DEMO_SCENE === 'sidebar';
  const storyReviews = demo && env.KESTREL_DEMO_SCENE === 'story-reviews';
  const story = storyReviews || (demo && env.KESTREL_DEMO_SCENE === 'story');
  const ticketsDemo = demo && env.KESTREL_DEMO_SCENE === 'tickets';
  // KESTREL_DEMO_SCENE=pr-workflow (`pnpm demo --pr-workflow`): pull request workflows at different steps (seed-pr-workflow.ts).
  const prWorkflowDemo = demo && env.KESTREL_DEMO_SCENE === 'pr-workflow';
  // KESTREL_DEMO_SCENE=feed (`pnpm demo --feed`): a session for every kind of post Kestrel Feed shows (feed/seed-feed.ts).
  const feedDemo = demo && env.KESTREL_DEMO_SCENE === 'feed';
  // KESTREL_DEMO_SCENE=design-review (`pnpm demo --design-review`): the demo with one open design card (seed-design-review.ts).
  const designReviewDemo = demo && env.KESTREL_DEMO_SCENE === 'design-review';
  // KESTREL_DEMO_SCENE=factory-runs (`pnpm demo --factory-runs`): a factory's runs at different points (workflows/seed-factory-runs.ts).
  const factoryRunsDemo = demo && env.KESTREL_DEMO_SCENE === 'factory-runs';
  // KESTREL_DEMO_SCENE=artifacts (`pnpm demo --artifacts`): the demo with a library of artifacts in folders (artifacts/demo-seed.ts).
  const artifactsDemo = demo && env.KESTREL_DEMO_SCENE === 'artifacts';
  // KESTREL_FAKE=1 opens the separate seeded fake store. Real sessions work in both.
  const fake = demo || env.KESTREL_FAKE === '1';

  mkdirSync(dataDir, { recursive: true });

  // The one place a provider is chosen. Everything else sees only `Persistence`.
  function openPersistence(): Persistence {
    if (options.persistence) return options.persistence;
    if (env.KESTREL_PERSISTENCE === 'memory') return memoryPersistence();
    return sqlitePersistence(join(dataDir, demo ? 'kestrel-demo.sqlite' : fake ? 'kestrel-fake.sqlite' : 'kestrel.sqlite'));
  }

  const db = openPersistence();
  const withGuide = kind === 'app' && !fake;
  const workspace = new Workspace(db, Date.now, withGuide);
  // Decide first-run setup before inserting anything. A fresh workspace gets the guide on Finish or Skip.
  if (withGuide) await workspace.onboarding.read();
  // What other devices call this computer, and what a refusal names (shared/no-window.ts).
  const here = computerName();
  await workspace.adoptEarlierDelegates();
  const seeded = fake && (await db.isEmpty());
  if (seeded && sidebarDemo) await seedSidebar(db, dataDir);
  else if (seeded && releaseDemo) {
    await seedRelease(db, dataDir);
    console.log(`[kestrel] release demo, what to try:\n${RELEASE_TRY.map((line) => `  - ${line}`).join('\n')}`);
  }
  else if (seeded && story) await seedStory(workspace, makeStoryProjects(dataDir));
  else if (seeded && prWorkflowDemo) await seedPRWorkflow(workspace, makeStoryProjects(dataDir));
  else if (seeded && feedDemo) {
    await seedFeed(workspace, db, makeStoryProjects(dataDir, { api: `https://${FEED_REPOSITORY}.git` }));
    await seedFeedReviews(workspace, db, dataDir);
  }
  else if (seeded) await seedFakeWorkspace(workspace, demo ? makeDemoProjects(dataDir) : {});
  // KESTREL_SCRIPTED_AGENT=1 (with fake data only) puts a scripted stand-in behind "Claude", for
  // trying the UI by hand: turns that last, approvals, failures (agents/scripted.ts).
  const scripted = demo || (fake && env.KESTREL_SCRIPTED_AGENT === '1');
  // Titles come from the real CLIs (Claude, then Codex), the scripted stand-in, or, with fake data
  // alone, nobody: no real calls.
  const titles = titleProviders(scripted ? 'scripted' : fake ? 'none' : 'real');
  // Tag rules and Settings → Git live in the store's settings; with fake data a sample GitHub login stands in for gh. The test-only `note` suggestion kind is offered to the scripted stand-in alone.
  // Codex is the user's own `codex app-server` (agents/codex/), OpenCode the user's own `opencode serve`
  // (agents/opencode/); the scripted stand-in replaces Claude only.
  // The app's key for the sealed store, read once from its private pipe (connect/link/vault.ts).
  const vaultKey = options.vaultKey !== undefined ? options.vaultKey : readVaultKey(env);
  // Kestrel's own MCP servers: definitions in the database, secret values sealed like the tracker keys (mcp-servers/).
  let connectNow: KestrelConnect | null = null;
  const mcpServers = new McpServerStore(db, vaultKey ? sealedSecrets(join(dataDir, PROTECTED_FILES.mcpSealed), vaultKey) : plainSecrets(join(dataDir, PROTECTED_FILES.mcpPlain)),
    (projectId) => connectNow?.secretSync?.credentials(projectId) ?? null, portsBeforeAccount(() => workspace.projectNames()));
  const runtime = new SessionRuntime(workspace, options.adapters ?? (scripted ? { claude: scriptedAdapter() } : { claude: claudeAdapter(), codex: codexAdapter(), opencode: opencodeAdapter({ dataDir }) }), dataDir, { window: { kind, name: here }, nodeBrowser: { settings: db }, titleProviders: titles, suggestions: { settings: workspace.settings, testKinds: scripted }, git: { settings: workspace.settings, username: fake ? sampleUsername : undefined }, projectEdits: { settings: workspace.settings }, loadRouting: { settings: workspace.settings }, completionPrefs: { settings: workspace.settings }, knowledge: { settings: workspace.settings }, remoteStarts: { settings: db }, startBase: { settings: db }, projectScripts: { settings: db }, projectEnv: { settings: db }, mcpServers, artifactsKey: vaultKey, savedActions: { settings: db }, gitDefaults: { settings: db }, notifications: { settings: db }, cleanup: { settings: db }, keepAwake: { settings: db }, commandsKept: { settings: workspace.settings }, planUsage: { settings: db }, openIn: { settings: db }, sandboxAllow: { settings: db }, commitSigning: { settings: db }, crashReports: { settings: db }, reviewPrefs: { settings: workspace.settings }, colours: { settings: db }, reviewing: fake ? null : reviewingComments(), ...(fake ? { reviewRunner: async () => ({ stdout: '' }) } : {}) });
  runtime.factoryStoreBin = storeBin(dataDir, env);
  runtime.factoryStoreHost = kind;
  if (demo && seeded && !story && !sidebarDemo && !releaseDemo && !prWorkflowDemo && !feedDemo) await seedDemoExtras(workspace, runtime.savedActions, db);
  if (artifactsDemo && seeded) {
    const projects = await vaultProjects(workspace, runtime.workflows.machine());
    await seedDemoArtifacts(runtime.artifacts, (localId) => projects.find((p) => p.localId === localId)?.id ?? localId);
  }
  if (feedDemo && seeded) {
    await seedFeedDesign(workspace, runtime.suggestions, (id) => runtime.attachments.sessionDir(id), db);
    await seedFeedCards(workspace, runtime);
  }
  if (designReviewDemo && seeded) await seedDesignReview(workspace, runtime.suggestions, (id) => runtime.attachments.sessionDir(id));
  // SAMPLE: with fake data, one running session shows background work left running (seed.ts).
  if (fake && !story && !sidebarDemo && !prWorkflowDemo && !feedDemo) {
    const sample = sampleBackgroundTasks(Date.now());
    runtime.background.showSample(sample.sessionId, sample.tasks);
    const commands = sampleCommands(Date.now());
    runtime.commands.showSample(commands.sessionId, commands.commands, commands.outputs);
  }
  // KESTREL_ACCOUNT_PREVIEW=1, in a checkout only: a second computer's projects and sessions in the replica (seed-account.ts).
  if (env.KESTREL_ACCOUNT_PREVIEW === '1' && env.KESTREL_PACKAGED !== '1') {
    for (const note of await seedAccountPreview(workspace)) console.log(`[kestrel] account preview: ${note}`);
  }
  // A project another computer lists whose folder is already on this disk is added by itself, at start and
  // when such a project first shows up (account-adopt.ts).
  const look = oneLook();
  const adoptHere = new AdoptHere({
    registry: workspace.background,
    allowed: () => connectNow?.mayAdoptProjects() === true,
    view: () => workspace.view(),
    begin: () => look.forget(),
    find: async (project) => folderHere(project, (await workspace.state()).projects.flatMap((p) => p.folders.map((f) => f.path)), look),
    create: (name, path) => createProject(workspace, { name, folders: [path] }),
    report: (project) => lookReport(project),
    settings: db,
    log: (text) => console.error(`[kestrel] ${text}`),
    quiet: kind === 'node',
  });
  // Reports that arrive from here on are queued until agents can reach this server (`releaseWakes`, below).
  runtime.delegation.holdWakes();
  const interrupted = await runtime.recoverAfterRestart();
  if (feedDemo) void (seeded ? seedFeedFactory(runtime, workspace, dataDir) : Promise.resolve()).then(() => askFeedCards(runtime, workspace)).catch((error) => console.error('[kestrel] could not raise the feed scene’s cards', error));
  // Each agent's plan usage, asked once now so Settings → Usage has it before any turn runs. Not waited for.
  if (!fake) void runtime.askPlanUsage();
  // Worktree folders removed by hand since the last run: their sessions say so, then their
  // repositories forget them. Not waited for.
  void runtime.markLostWorktrees().then(() => runtime.pruneWorktrees()).catch((error) => console.error('[kestrel] worktree check failed', error))
    // Then the automatic removal and the disk watch (worker-nodes.md 17.2, 17.4).
    .finally(() => runtime.startCleanup());
  // Files attached in a composer and never sent: no window from before this start can send them.
  runtime.attachments.cleanDrafts();
  // A project's files removed long enough ago that no Undo can bring them back, and the folders of projects that are gone.
  void runtime.projectFiles.purge().catch((error) => console.error('[kestrel] project files clean-up failed', (error as { code?: string }).code ?? 'unknown error'));
  if (interrupted > 0) console.log(`[kestrel] ${interrupted} running session(s) marked interrupted after restart`);

  // The Electron shell makes the token itself and passes it in; otherwise the server makes one.
  const suppliedToken = options.token;
  if (suppliedToken !== undefined && suppliedToken.length < 32) throw new Error('KESTREL_TOKEN must be at least 32 characters.');
  const token = suppliedToken ?? newLaunchToken();
  // An out-of-process agent (Codex) reaches its session's Kestrel tools here, with a token for that session only.
  let boundPort = port; // port 0 asks for any free one: known once the server listens
  runtime.setMcpAccess((sessionId) => ({ url: mcpUrl(boundPort, sessionId), token: sessionToken(token, sessionId) }));
  // With fake data, the Details pane's pull requests are sample data (pull-requests/fake.ts). A
  // generated pull request's text comes from the same providers as titles.
  const details = detailsSources(fake);
  // The order the user dragged the CODE REVIEWS rows into is kept with the app's settings.
  const REVIEW_ORDER_KEY = 'review-order';
  const storedReviewOrder = await db.getSetting(REVIEW_ORDER_KEY).then((raw) => (raw ? asReviewOrder(JSON.parse(raw)) : null)).catch(() => null);
  // So are the requests the user dismissed, by key.
  const REVIEW_DISMISSED_KEY = 'review-dismissed';
  const storedDismissed = await db.getSetting(REVIEW_DISMISSED_KEY).then((raw) => (raw ? asDismissedKeys(JSON.parse(raw)) : [])).catch(() => []);
  // And the ones they have looked at: a waiting request not among them is new.
  const REVIEW_SEEN_KEY = 'review-seen';
  const storedSeen = await db.getSetting(REVIEW_SEEN_KEY).then((raw) => (raw ? asDismissedKeys(JSON.parse(raw)) : [])).catch(() => []);
  // And which requests have been listed, and which were read because they arrived already approved.
  const REVIEW_ARRIVALS_KEY = 'review-arrivals';
  const storedArrivals = await db.getSetting(REVIEW_ARRIVALS_KEY).then((raw) => (raw ? asReviewArrivals(JSON.parse(raw)) : null)).catch(() => null);
  const reviewRequests = new ReviewRequestStore({
    arrivals: storedArrivals,
    saveArrivals: (arrivals) => void db.putSetting(REVIEW_ARRIVALS_KEY, JSON.stringify(arrivals)).catch((error: unknown) => console.error('[kestrel] could not store the listed reviews', error)),
    seen: storedSeen,
    saveSeen: (keys) => void db.putSetting(REVIEW_SEEN_KEY, JSON.stringify(keys)).catch((error: unknown) => console.error('[kestrel] could not store the read reviews', error)),
    dismissed: storedDismissed,
    saveDismissed: (keys) => void db.putSetting(REVIEW_DISMISSED_KEY, JSON.stringify(keys)).catch((error: unknown) => console.error('[kestrel] could not store the dismissed reviews', error)),
    order: storedReviewOrder ?? [],
    saveOrder: (order) => void db.putSetting(REVIEW_ORDER_KEY, JSON.stringify(order)).catch((error: unknown) => console.error('[kestrel] could not store the review order', error)),
  });
  // A request somebody else approved is set aside unless a review of it was started: the store hears which were, before any host answers.
  const stopTrackingReviewed = await trackReviewed(workspace, reviewRequests);
  // Colours, the review requests dismissed and the posts hidden from Feed are parts of the account's arrangement (arrangement-store.ts): a change of
  // any here travels, and the account's are taken here, as groups and tags are.
  workspace.arrangement.attach({
    colours: { current: () => runtime.colours.current(), take: async (next) => void (await runtime.colours.take(next)), onChange: (listener) => runtime.colours.onChange((_c, own) => own && listener()) },
    dismissed: { current: async () => reviewRequests.dismissedNow(), take: async (next) => reviewRequests.takeDismissed(next), onChange: (listener) => reviewRequests.onDismiss(listener) },
    feedHidden: workspace.feedHidden,
  });
  // A session's archive is the account's (issue 123): when the account archives or restores one of this computer's
  // sessions, it is carried out by the user's own archive (its plan and archive scripts, never skipped) and restore.
  workspace.arrangement.attachArchives({ archive: (id, agreed) => runtime.archiveSession(id, false, agreed), restore: (id) => workspace.setArchived('session', id, false) });
  // Settings → Git → Review requests: off, listed, or started on their own, and in which projects.
  const reviewPrefs = runtime.reviewPrefs;
  // How Kestrel behaves is the account's (settings/book.ts): a change from another computer is read again by each
  // setting's own reader, and whoever listens to one hears it as a change made here.
  workspace.settingsBook.onAccountChange(() => {
    workspace.limits.reread();
    workspace.reviewRounds.reread();
    runtime.knowledge.reread();
    void Promise.all([runtime.reviewPrefs.reread(), runtime.commandsKept.reread(), runtime.gitPrefs.reread()]).catch((error: unknown) => console.error('[kestrel] could not read the account settings again', error));
  });
  let reviewSettings = await reviewPrefs.current();
  // Kestrel's own failures are reported from the installed app only, never with fake data, and only
  // while Settings → General → Crash reports is on (crash-reports/). KESTREL_CRASH_DSN is a test
  // address; KESTREL_TEST_CRASH_REPORT=1 sends one report at launch to check the path.
  const crashReporting = fake ? null : crashReportSetup({ packaged: env.KESTREL_PACKAGED === '1', version: kestrelVersion(env), dsnOverride: env.KESTREL_CRASH_DSN });
  if (crashReporting) {
    await runtime.crashReports.prefs();
    try {
      const reporter = await startCrashReporter(crashReporting, () => runtime.crashReports.current().enabled);
      if (env.KESTREL_TEST_CRASH_REPORT === '1') console.log(`[kestrel] test crash report ${(await reporter.sendTest()) ? 'sent' : 'not sent'}`);
    } catch (error) {
      console.error(`[kestrel] crash reports could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // The user's tickets (tickets/): dismissed and read keys and the links to the work on them are kept
  // with the app's settings, through the persistence facade. With fake data the scripted sample
  // tracker stands in (tickets/sources/fake.ts); the story and sidebar scenes have none.
  const storedKeys = async (key: string): Promise<string[]> => db.getSetting(key).then((raw) => (raw ? asDismissedKeys(JSON.parse(raw)) : [])).catch(() => []);
  const keepSetting = (key: string, what: string) => (value: unknown) => void db.putSetting(key, JSON.stringify(value)).catch((error: unknown) => console.error(`[kestrel] could not store ${what}`, error));
  const tickets = new TicketStore({
    dismissed: await storedKeys('ticket-dismissed'),
    saveDismissed: keepSetting('ticket-dismissed', 'the dismissed tickets'),
    // A fresh data directory on the sample tracker starts with a couple of tickets new, not all of them.
    seen: (await db.getSetting('ticket-seen').catch(() => null)) === null && fake ? sampleSeenKeys() : await storedKeys('ticket-seen'),
    saveSeen: keepSetting('ticket-seen', 'the read tickets'),
    // The tickets demo starts with one ticket under way, so the Tickets page shows the group.
    links: await db.getSetting('ticket-links').then(async (raw) => (raw ? asTicketLinks(JSON.parse(raw)) : ticketsDemo ? sampleTicketLinks(Date.now(), (await workspace.state()).workstreams) : [])).catch(() => []),
    saveLinks: keepSetting('ticket-links', 'the tickets attached to work'),
    // Settings → Tickets: off until the user turns it on; the tickets demo starts with it on.
    settings: await db.getSetting('ticket-settings').then((raw) => (raw ? asTicketSettings(JSON.parse(raw)) : asTicketSettings({ on: ticketsDemo }))).catch(() => asTicketSettings(null)),
    saveSettings: keepSetting('ticket-settings', 'the tickets setting'),
    // The last list of every source, so a ticket that closes while Kestrel is not running is still found, and the closed ones.
    held: await db.getSetting('ticket-held').then((raw) => (raw ? asStoredTickets(JSON.parse(raw)) : [])).catch(() => []),
    saveHeld: keepSetting('ticket-held', 'the tickets last listed'),
    closed: await db.getSetting('ticket-closed').then((raw) => (raw ? asClosedTickets(JSON.parse(raw)) : [])).catch(() => []),
    saveClosed: keepSetting('ticket-closed', 'the closed tickets'),
    // The tickets a workflow's create-ticket step made, so a later step of its run still finds one after a restart.
    ...(await madeTicketsKept(db)),
  });
  // Jira Cloud's site, email and token are kept sealed under the app's key, as Connect's sign-in is.
  const credentials = vaultKey ? sealedCredentials(join(dataDir, PROTECTED_FILES.trackersSealed), vaultKey) : plainCredentials(join(dataDir, PROTECTED_FILES.trackersPlain));
  let checkTickets: () => void = () => undefined;
  const jira = new JiraConnection(credentials, { unavailable: fake ? SAMPLE_TRACKERS_REASON : null, changed: () => checkTickets() });
  const linear = new LinearConnection(credentials, { unavailable: fake ? SAMPLE_TRACKERS_REASON : null, changed: () => checkTickets() });
  const sourcesOfTickets = ticketSources({ fake, workspace, originOf: originUrl, glabSignIn: sharedGlabSignIn, githubLogin: githubLoginLookup(), jira: () => jira.ticketSource(), linear: () => linear.ticketSource() });
  const noTicketSources = story || sidebarDemo;
  // The sync is made before the server, which hands its routes to it, and asks only while a window is connected.
  let watchedNow: () => boolean = () => false;
  const ticketSync = syncTickets(async () => (noTicketSources ? [] : sourcesOfTickets.list()), tickets, () => watchedNow(), Date.now, true, workspace.background);
  const ticketWork = {
    projects: async () => (await workspace.state()).projects,
    sessions: async () => (await workspace.state()).sessions,
    workstreams: async () => (await workspace.state()).workstreams,
    originOf: originUrl,
    start: (req: Parameters<typeof runtime.start>[0]) => runtime.start(req),
    tag: (id: string, tag: string) => workspace.tagSession(id, tag),
    started: (id: string) => void runtime.proposeTicketStarted(id).catch((error: unknown) => console.error('[kestrel] could not propose the ticket’s move', error)),
  };
  // A session's ticket, for the `ticket` suggestion and the ticket tools (tickets/session.ts).
  runtime.useTickets(
    sessionTickets({
      store: tickets,
      sync: ticketSync,
      workstreams: async () => (await workspace.state()).workstreams,
      liveSessions: async () => new Set((await workspace.state()).sessions.map((s) => s.id)), // archived ones are not listed,
      tag: (id, tag) => workspace.tagSession(id, tag),
      untag: (id, tag) => workspace.untagSession(id, tag),
    }),
  );
  // The Tickets routes, for the window and a phone of the account alike (tickets/api.ts).
  const ticketsApi = { store: tickets, sync: ticketSync, work: ticketWork, jira, linear, sources: () => sourcesOfTickets.status() };
  // A worker node starts with Kestrel Connect on, where nobody has said otherwise (node-control/defaults.ts).
  if (kind === 'node') await applyNodeDefaults(db);
  // Kestrel Connect (connect/link/): signed in and switched on in Settings, it links to the relay.
  // A session's page beside its conversation, for this window and for another desktop that shows the session (session-routes.ts).
  const sessionPage = sessionRoutes({ workspace, runtime, details: { sources: details, sample: fake }, writers: titles, followupAsks: scripted ? { claude: scriptedFollowupAsk() } : fake ? {} : realSideAsks(dataDir) });
  runtime.sessionRoute = sessionPage.route;
  // A worker node mirrors the account's projects and pushes its sessions' branches (worker-nodes.md 9.3): one cloner,
  // the dispatcher's and the mirror's, so a project is cloned once. Made before Kestrel Connect, whose push sender reads
  // the pusher's refusals; what they need of Connect is read when they run.
  const clones = nodeClones(kind, dataDir, workspace);
  const keptOffNow = (): readonly string[] => connectNow?.keptOff() ?? [];
  const nodePrefs = new NodeProjectPrefsStore(db);
  const stopStallWatch = new StallWatch({ background: workspace.background, commands: () => commands.underWay(), database: () => db.heldThread?.() }).start();
  const mirror = clones ? new ProjectMirror({ workspace, registry: workspace.background, clones, root: join(dataDir, CLONES_FOLDER), here: () => connectNow?.view().computerName || here, keptOff: keptOffNow, prefs: nodePrefs, gate: runtime.heldTurns }) : null;
  runtime.useNodeProjects(mirror);
  runtime.cloner = clones?.cloner ?? null;
  const pusher = kind === 'node' ? new NodePusher({ kind, sessions: async () => (await workspace.state()).sessions, prefs: nodePrefs, keptOff: keptOffNow, notice: (id, text, level) => runtime.notice(id, text, level) }) : null;
  if (pusher) workspace.background.register(pusher);
  runtime.useNodePush(pusher);
  // A worker node follows the account's desktops (worker-nodes.md 4.2): made before Kestrel Connect, whose offers record
  // and dispatcher read it; it follows Connect's changes once Connect is made.
  const version = kestrelVersion(env);
  const updates = nodeUpdater({ kind, version, dataDir, settings: db, workspace, runtime, name: () => connectNow?.view().computerName || here, connect: () => connectNow, mirror, pusher });
  runtime.useNodeUpdate(updates?.updater ?? null);
  // A worker node's settings another computer may change, and its Restart (worker-nodes.md section 10): made before
  // Kestrel Connect, whose offers record publishes them and whose dispatcher carries out `node.settings.set`.
  const factoryWork = new FactoryWorkStore(db);
  runtime.takesFactoryWork = () => factoryWork.current();
  const settingsOfNode = nodeSettings({ kind, factoryWork, settings: db, version, dataDir, workspace, runtime, name: () => connectNow?.view().computerName || here, connect: () => connectNow, projects: nodePrefs, update: updates ? { store: updates.store, updater: updates.updater } : null, mirror });
  runtime.useNodeSettings(settingsOfNode);
  const connect = await startConnect({ kind, dataDir, settings: db, fake, workspace, runtime, reviewRequests, tickets, ticketsApi, pullRequests: details.store, mcpServers, vaultKey, sessionRoute: sessionPage.route, clones, version, desktopRoot: kind === 'app' ? env.KESTREL_DESKTOP_ROOT : undefined, setupRequired: kind === 'app' && env.KESTREL_ACCOUNT_SETUP_REQUIRED === '1' });
  connectNow = connect;
  mcpServers.join(accountPorts(connect, () => workspace.projectNames()));
  runtime.vault = connect.secretSync;
  const adoptNow = () => { if (connect.mayAdoptProjects()) void adoptHere.check(); };
  const unwatchWorkspaceAdopt = workspace.onChange(adoptNow);
  let couldAdopt = connect.mayAdoptProjects();
  const unwatchAdopt = connect.onChange(() => {
    const canAdopt = connect.mayAdoptProjects();
    if (canAdopt && !couldAdopt) adoptNow();
    couldAdopt = canAdopt;
  });
  adoptNow();
  // Other computers' project files, read from Kestrel Connect when a session or the Files tab needs them (issue 92).
  runtime.useHeldProjectFiles(connect.projectFiles);
  // What an imported session's filing line says about Kestrel Connect (import/sort-tools.ts): only while it holds anything.
  runtime.useHeldKeptOff(() => {
    const view = connect.view();
    if (!view.enabled || view.account.state !== 'signed-in') return null;
    return (projectId) => connect.projectKeptOff(projectId);
  });
  mirror?.start();
  const unfollowUpdates = updates?.follow(connect) ?? (() => undefined);
  // A node renamed from another device's Devices list takes the service's name: its page's record says it too.
  let nodeName = connect.view().computerName;
  const unfollowName = connect.onChange((view) => {
    if (view.computerName === nodeName) return;
    nodeName = view.computerName;
    settingsOfNode.changedElsewhere();
  });
  // The agent's set-up tools read and run the same checklist as the page (onboarding.md 18.14).
  runtime.useSetupSteps(connect.steps);
  // Work delegated to the account's other computers, and their children's reports back (delegate-elsewhere/).
  const unwireElsewhere = wireElsewhere(runtime, workspace, connect);
  // A worker node names itself, as other devices see it, when it says an agent cannot run there (runtime/agent-trouble.ts).
  runtime.nameAgentsBy(() => connect.view().computerName || here);
  // What's new: the notes shipped with this copy (the repository's whats-new/ from a checkout; the shell
  // names the installed app's copy), and the record of what was shown. Only the installed app opens
  // them by itself; KESTREL_WHATS_NEW_AS_INSTALLED=1 lets a checkout behave as one, to try it.
  // A worker node has no window to show them in (shared/no-window.ts).
  const whatsNewNotes = hasNoWindow(kind) ? null : notesSource(env.KESTREL_WHATS_NEW_DIR || fileURLToPath(new URL('../../whats-new', import.meta.url)));
  const whatsNew = whatsNewNotes ? { notes: whatsNewNotes, store: new WhatsNew({ settings: db, notes: whatsNewNotes, version: kestrelVersion(env), packaged: env.KESTREL_PACKAGED === '1' || env.KESTREL_WHATS_NEW_AS_INSTALLED === '1' }) } : null;
  await whatsNew?.store.view().catch((error: unknown) => console.error('[kestrel] could not read what is new', error));
  // The account preview's computers for New session (seed-account.ts), in a checkout only.
  const startComputers = env.KESTREL_ACCOUNT_PREVIEW === '1' && env.KESTREL_PACKAGED !== '1' ? previewStartComputers() : undefined;
  // Bearings on this computer (bearings/): read after a turn ends, never on a timer that looks for work.
  const bearings = startBearings({ db, workspace, runtime, connect, dataDir, noAsks: fake || scripted });
  // The followups of every session (followups/): listed for Bearings and the pinned followup.
  // An agent made here is by this computer once it has an account (shared/account-agents.ts adopts the ones made before).
  runtime.agentBook.machine = () => connect.deviceIdHere() ?? LOCAL_AGENT_MACHINE;
  workspace.agentParts.machine = () => connect.deviceIdHere() ?? LOCAL_AGENT_MACHINE;
  runtime.workflows.machine = () => connect.deviceIdHere() ?? LOCAL_AGENT_MACHINE;
  runtime.factories.machine = () => connect.deviceIdHere() ?? LOCAL_AGENT_MACHINE;
  const jobs = startJobs(workspace, runtime, connect, !fake, { hostKind: kind, hostPlatform: hostPlatform(), clones });
  // What starts a workflow from outside a session (workflows/inputs/): one computer takes each arrival.
  const workflowWiring = workflowInputSources({ workspace, runtime, connect, tickets, ticketSources: sourcesOfTickets, reviewRequests, dataDir, vaultKey, fake });
  const workflowInputs = startWorkflowInputs(workspace, runtime, connect, workflowWiring.sources, { takesWork: () => factoryWork.current(), ...(fake ? {} : { verdicts: { arrival: (f, k) => jobs.service.arrivalVerdict?.(f, k), onChange: (listener) => jobs.service.onChange(listener) } }) });
  const offFactoryWork = factoryWork.onChange(() => workflowInputs.sources.kick());
  runtime.factoryHooks = workflowWiring.hooks;
  // Names this computer as the holder of its own addresses made before `heldOn`, once (hooks-service.ts).
  const backfill = (): void => {
    const again = () => void setTimeout(backfill, HELD_ON_RETRY_MS).unref();
    void workflowWiring.hooks?.backfillHeldOn().then((done) => (done === null ? again() : undefined), again);
  };
  backfill();
  runtime.hookCounts = workflowWiring.hookCounts;
  runtime.inputNotes = (factory) => workflowInputs.sources.notesOf(factory);
  const followups = runtime.followups = new FollowupsService({ book: workspace.followups, workspace, runtime });
  followups.runs = runtime.followupRuns = new FollowupRuns(db, workspace, runtime, followups);
  if (seeded && prWorkflowDemo) await seedPRWorkflowFollowups(followups);
  if (seeded && factoryRunsDemo) await seedFactoryRuns(runtime, workspace.runs, runtime.workflows.machine(), workspace);
  const app = createKestrelServer(workspace, { token, allowedOrigins: uiOrigins, port }, runtime, { kind, details: { sources: details, sample: fake }, writers: titles, sessionRoutes: sessionPage, reviewRequests, tickets: ticketsApi, crashReporting, connect, bearings, followups, jobs: jobs.service, ...(whatsNew ? { whatsNew } : {}), ...(startComputers ? { startComputers } : {}) });
  watchedNow = () => app.watched();
  checkTickets = () => void ticketSync.check();
  await workflowInputs.ready;
  await app.listen();
  boundPort = app.port();
  // The one copy of every session's pull requests, kept current and pushed to every window.
  // Autopilot keeps it current with no window open too: it acts on what the store sees.
  // The knowledge base in use is fetched on the user's interval; the demo and scripted servers reach no network.
  if (!fake && !scripted) runtime.knowledge.start();
  const pullRequestSync = syncPullRequests(workspace, details, fake, () => app.watched() || (runtime.autopilot?.anyOn() ?? false), (sessionId) => app.watching(sessionId), (sessionId) => runtime.autopilot?.keepsAsking(sessionId) ?? false);
  // The cards about a pull request that needs the user, from the same store (suggestions/request-kind.ts), and
  // Autopilot, which also has the store keep the target branch's pipeline current while it watches one.
  runtime.watchRequestAttention(details.store, fake, (sessionId, base, sha) => watchBasePipeline(workspace, details, sessionId, base, sha));
  // A review of a session's own work that the last run left in its rounds, or closing: ended, or its card raised. Not waited for.
  // Then what the restart held begins, in the order it came (runtime/held-turns.ts): a review goes on with the step held for it.
  void runtime.delegation
    .recoverReviews()
    .catch((error: unknown) => console.error('[kestrel] could not recover the reviews under way', error))
    .then(() => runtime.beginHeldTurns())
    .catch((error: unknown) => console.error('[kestrel] could not begin what the restart held', error));
  // This computer's workflows picked up where they were (workflows/runner.ts).
  void runtime.workflowRunner.boot().catch((error: unknown) => console.error('[kestrel] could not pick up the workflows under way', error));
  // Reports queued before this start, or while it was starting, wake the sessions they are for. Not waited for.
  void runtime.delegation.releaseWakes().catch((error: unknown) => console.error('[kestrel] could not wake the sessions with reports waiting', error));
  // The requests the user was asked to review, asked of each host the projects are on and pushed.
  // With fake data they are samples, and no host is asked.
  const seedSampleReviews = async (): Promise<void> => {
    if (story) {
      if (storyReviews) reviewRequests.set('github.com', ready(storyReviewRequests(Date.now())));
      return;
    }
    const state = await workspace.state();
    // KESTREL_SAMPLE_REVIEWS=300 seeds that many, to see a long list.
    const samples = sampleReviewRequests(state.projects.map((p) => p.id), Date.now(), sampleReviewCount(env.KESTREL_SAMPLE_REVIEWS));
    reviewRequests.set('github.com', ready(samples));
    if (sidebarDemo) return;
    // SAMPLE: the second request has a review session, so CODE REVIEWS shows both kinds of row.
    const reviewed = samples[1];
    if (reviewed?.projectId && !state.sessions.some((s) => s.review?.key === reviewed.key)) {
      await workspace.addSession({ title: reviewSessionTitle(reviewed.title), agent: 'claude', startedIn: reviewed.projectId, state: 'done', note: 'Finished', review: { key: reviewed.key, host: reviewed.host, number: reviewed.number, sha: '4f9c2ab81d3e5f60718293a4b5c6d7e8f9a0b1c2', url: reviewed.url } });
    }
    // SAMPLE: a request with a review is read, as one whose review was started is; the rest are new.
    reviewRequests.markSeen([reviewed, scripted ? samples[2] : undefined].flatMap((r) => (r ? [r.key] : [])), true);
    // KESTREL_SAMPLE_UNREAD=10 leaves that many new, the most recent ones, and marks the rest read.
    const unread = sampleUnreadCount(env.KESTREL_SAMPLE_UNREAD);
    if (unread !== null) {
      reviewRequests.markSeen(samples.slice(0, unread).map((r) => r.key), false);
      reviewRequests.markSeen(samples.slice(unread).map((r) => r.key), true);
    }
    // SAMPLE: with the scripted agent the third request has a review that really ran (a scripted turn
    // that hands over a sample review), so the review card can be seen. It has no project or worktree.
    const scriptedReview = samples[2];
    if (scripted && scriptedReview && !state.sessions.some((s) => s.review?.key === scriptedReview.key)) {
      const session = await runtime.start({ agent: 'claude', projectId: null, prompt: '/review', title: reviewSessionTitle(scriptedReview.title), review: { key: scriptedReview.key, host: scriptedReview.host, number: scriptedReview.number, sha: '9ab3c1d27e4f5a60b1c2d3e4f5a6b7c8d9e0f1a2', url: scriptedReview.url } });
      // SAMPLE: as if its approval had been posted (it has no worktree to post from), so the offer to archive it can be seen when its turn ends.
      await runtime.approvalPosted(session.id, `#${scriptedReview.number}`);
    }
  };
  if (fake && reviewSettings.mode !== 'off') await seedSampleReviews();
  const reviewRequestSync = fake ? null : syncReviewRequests(workspace, { github: githubReviewRequests(), gitlab: gitlabReviewRequests(), glabSignIn: sharedGlabSignIn, originOf: originUrl }, reviewRequests, () => app.watched() && reviewSettings.mode !== 'off', Date.now, workspace.background);
  // Reviews that start on their own: whenever the list changes, and every few seconds, since a
  // review that finishes frees a place for one that waited.
  runtime.useReviewDismissed((key) => reviewRequests.isDismissed(key));
  // Archived review sessions count: a request whose review was archived after an approval is not started again.
  const reviewStarts = reviewStarter({ settings: () => reviewPrefs.current(), sessions: async () => { const state = await workspace.state(); return [...state.sessions, ...state.archived.sessions]; }, start: (request) => runtime.startReview(request, { automatic: true }), factoryTakes: async (request) => { const f = factoryTakes(await runtime.factories.allInputs(), await runtime.workflows.switches(), request); return f ? factoryTakesWords(f.factory.name) : null; }, registry: workspace.background }, reviewRequests);
  reviewRequests.onChange(() => void reviewStarts.run());
  const reviewStartTimer = setInterval(() => void reviewStarts.run(), REVIEW_CHECK_MS);
  reviewPrefs.onChange((next) => {
    reviewSettings = next;
    reviewRequests.clearNotes(); // a start that was refused may be tried again under the new setting
    if (next.mode === 'off') reviewRequests.keep([]);
    else if (fake) void seedSampleReviews();
    else void reviewRequestSync?.check();
    void reviewStarts.run();
  });

  // Stands in for the Electron shell handing the token to the UI: the Vite dev server reads this
  // file (owner-only) and injects it into the page it serves. It is rewritten on every launch.
  // (The Electron shell hands the token over directly and sets KESTREL_NO_LAUNCH_FILE.) A worker node has no page to hand it to.
  const unpublishStore = kind === 'app' ? publishStoreLaunch(dataDir, boundPort, token) : null;
  if (kind === 'app' && env.KESTREL_NO_LAUNCH_FILE !== '1') writeFileSync(join(dataDir, 'launch.json'), JSON.stringify({ port: boundPort, token }), { mode: 0o600 });

  console.log(`[kestrel] server on http://${LOOPBACK_HOST}:${boundPort} (loopback only) · ${fake ? (scripted ? 'fake data, scripted agent' : 'fake data') : 'real store'} · ${kind === 'node' ? 'worker node, no window' : `UI origins: ${uiOrigins.join(', ')}`}`);

  // Each step is timed into the log, and the whole thing runs once however often it is asked for (the entry's
  // signals and the node's `stop` both call it). Whoever calls it ends the process (process-exit.ts).
  let closing: Promise<string> | null = null;
  const close = (): Promise<string> =>
    (closing ??= (async () => {
      const took = await timedSteps([
        ['jobs', jobs.close],
        ['workflow inputs', async () => { offFactoryWork(); await workflowInputs.close(); }],
        ['agents', () => runtime.shutdown()],
        ['pull requests', async () => pullRequestSync.stop()],
        [
          'review requests',
          async () => {
            reviewRequestSync?.stop();
            clearInterval(reviewStartTimer);
            stopTrackingReviewed();
          },
        ],
        ['tickets', async () => ticketSync.stop()],
        ['projects', async () => mirror?.stop()],
        ['updates', async () => unfollowUpdates()],
        ['node settings', async () => {
          unfollowName();
          settingsOfNode.close();
        }],
        ['delegate-elsewhere', () => unwireElsewhere()],
        ['bearings', async () => bearings.close()],
        ['followups', async () => followups.close()],
        ['connect', () => { unwatchAdopt(); unwatchWorkspaceAdopt(); return connect.close(); }],
        ['http', () => { unpublishStore?.(); return app.close(); }],
        ['stall watch', async () => stopStallWatch()],
        ['store', () => db.close()],
      ]);
      console.log(`[kestrel] stopped (${took})`);
      return took;
    })());

  return { kind, dataDir, version, port: boundPort, token, runtime, workspace, connect, close };
}
