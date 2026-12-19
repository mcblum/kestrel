// The release scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=release; `pnpm demo --release`): the demo workspace
// (seed.ts and seed-demo.ts) with what 0.0.34 changed in the sidebar laid out to try by hand. SAMPLE data
// only, made through the same Workspace operations real sessions use.
//
// What it adds to the demo:
// - two delegate trees for a row's Mark as read: one with four unread rows two levels deep, one with one;
// - Harbor, a project with 64 sessions over two months, short Instructions and two Files, for the
//   project page's scrollbar;
// - five workstreams across projects: working, waiting on the user, idle, pinned by its lead, complete,
//   each lead in a project that has other sessions and a delegate child of its own;
// - six coloured tags (two on many sessions, two with near names, one on a single session), a pinned
//   group, a group inside a project;
// - the window open on a session with sessions under it, in a group in a project, with PROJECTS, the
//   project and the group folded, so only the kept path shows.
// RELEASE_TRY is the list of what to try, printed when the scene is made.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent, SessionState } from '@kestrel/agent-contract/model';
import type { Persistence } from './persistence/types.ts';
import { ProjectFileStore } from './project-material/files.ts';
import { SavedActionsPrefs } from './saved-actions/prefs.ts';
import { ColourPrefs } from './colours/prefs.ts';
import { demoProjectsDir, makeDemoProjects, seedDemoExtras } from './seed-demo.ts';
import { seedFakeWorkspace } from './seed.ts';
import type { PaletteColour } from './shared/colours.ts';
import { sanitizeSidebar } from '@kestrel/agent-contract/shared/sidebar';
import type { Tab } from '@kestrel/agent-contract/shared/tabs';
import { Workspace } from './workspace.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The sessions the scene's checks and its list of what to try name. */
export const RELEASE_IDS = {
  readTree: 'settings-redesign',
  oneUnreadTree: 'node-24',
  working: 'search-relevance',
  waiting: 'account-deletion',
  idle: 'dark-mode',
  pinnedLead: 'release-24',
  complete: 'pricing-refresh',
} as const;

/** What to try, and where: printed by start-server.ts when the scene is first made, and in DEVELOPMENT.md. */
export const RELEASE_TRY = [
  'Caret opens the path: the window opens on "Upgrade to Node 24" with PROJECTS, Platform and "Runtime upgrades" folded; click each caret on the kept path.',
  'Mark as read: right-click "Redesign the settings pages" (Bellbird): it and three sessions under it are unread, two levels deep; Mark as read, then Undo in the toast. "Upgrade to Node 24" has one unread under it.',
  'Project page scrollbar: open Harbor (64 sessions) and click through Sessions, Instructions, Files; the gutter should not jump.',
  'Workstreams: "Search relevance" is working and "Account deletion" waits on you (their Archive items are dimmed with a short reason); "Dark mode" is idle (Archive works); "Release 2.4" is pinned by its lead, under PINNED; "Pricing page refresh" is complete (WORKSTREAMS says "2 completed" at its right, with the demo\'s own "New onboarding").',
  'Lead in one place: each lead above is drawn only as its workstream, not in Bellbird, Platform or Docs, and its own child there is drawn a level up; "Pricing page refresh" is complete, so its lead is back in Docs.',
  'Pins: "Version bump in the app" is pinned and inside the pinned "Release 2.4"; "Auth flow polish" is a plain pinned session; Docs a pinned project; "November launch" a pinned group.',
  'Tags: v2.3 and perf are on many sessions; rename "front-end" to "frontend" to merge them; spike is on one session.',
] as const;

type Clock = { now: number };

const WORKSTREAM_COLOURS: Readonly<Record<string, PaletteColour>> = { working: 'teal', waiting: 'pink', idle: 'indigo', pinned: 'purple', complete: 'grey' };

const talk = (task: string, answer: string) => ({
  messages: [
    { author: 'you' as const, time: '09:10', text: task },
    { author: 'agent' as const, time: '09:34', text: answer },
  ],
  files: [],
  agentOutput: '',
});

const ago = (base: number, ms: number): number => base - ms;

/** Harbor's 64 sessions, newest first: [title, agent]. Dates are spread over two months. */
const HARBOR: readonly (readonly [string, Agent])[] = [
  ['Booking form loses the time zone on submit', 'claude'],
  ['Move the calendar sync to a background job', 'codex'],
  ['Empty state for a harbour with no berths', 'claude'],
  ['Retry webhook deliveries with backoff', 'codex'],
  ['Berth map: zoom to the selected pier', 'opencode'],
  ['Split the invoices module in two', 'claude'],
  ['Flaky test: tide table fixture', 'codex'],
  ['Upgrade React Router to 7.4', 'claude'],
  ['CSV export for the season report', 'opencode'],
  ['Accessible names for the map controls', 'claude'],
  ['Cache the weather lookup per harbour', 'codex'],
  ['Remove the old pricing feature flag', 'claude'],
  ['Mooring fees: VAT rounding off by a cent', 'claude'],
  ['Guest Wi-Fi codes on the arrival email', 'opencode'],
  ['Paginate the crew list', 'codex'],
  ['Postgres 17 upgrade dry run', 'claude'],
  ['Bulk edit for berth sizes', 'claude'],
  ['Dark map tiles for night mode', 'opencode'],
  ['Login link expires too soon on mobile', 'codex'],
  ['Notify the harbour master on late arrivals', 'claude'],
  ['Season calendar: drag to extend a stay', 'claude'],
  ['Audit log for fee changes', 'codex'],
  ['Translate the arrival email into German', 'opencode'],
  ['Speed up the occupancy query', 'codex'],
  ['Storybook for the booking widgets', 'claude'],
  ['Fix double booking when two tabs submit', 'claude'],
  ['Print layout for the daily berth sheet', 'opencode'],
  ['Rate limit the public availability API', 'codex'],
  ['Shorter error when a card is declined', 'claude'],
  ['Move uploads to signed URLs', 'codex'],
  ['Harbour photos: lazy load the gallery', 'opencode'],
  ['Investigate memory growth in the worker', 'claude'],
  ['Season pass: prorate a late start', 'claude'],
  ['Keyboard shortcuts for the berth map', 'codex'],
  ['Clean up unused icons', 'opencode'],
  ['Customer notes on the booking page', 'claude'],
  ['Stripe API version bump', 'codex'],
  ['Show fuel dock hours in the app', 'claude'],
  ['Onboarding checklist for new harbours', 'claude'],
  ['Migrate cron jobs to the scheduler', 'codex'],
  ['Weekly digest email for owners', 'opencode'],
  ['Tide times: handle daylight saving', 'claude'],
  ['Lint rule against default exports', 'codex'],
  ['Search bookings by boat name', 'claude'],
  ['Spike: offline mode for the dock app', 'opencode'],
  ['Refund flow for cancelled stays', 'claude'],
  ['Make the berth size units configurable', 'codex'],
  ['Error page when the map fails to load', 'claude'],
  ['Deduplicate customer records', 'codex'],
  ['Show the waiting list on the berth map', 'claude'],
  ['Health check for the payments queue', 'opencode'],
  ['Split the booking reducer', 'claude'],
  ['Owner dashboard: occupancy by month', 'codex'],
  ['SMS reminders the day before arrival', 'claude'],
  ['Upgrade Vite to 7', 'opencode'],
  ['Cancel button hidden on small screens', 'claude'],
  ['Seed data for local development', 'codex'],
  ['Harbour rules PDF on the booking page', 'claude'],
  ['Sentry noise from aborted fetches', 'codex'],
  ['Prices with three decimals in Bahrain', 'claude'],
  ['First draft of the public API docs', 'opencode'],
  ['Move feature flags to the database', 'codex'],
  ['Set up the Harbor repository', 'claude'],
  ['Pick a map library', 'opencode'],
];

const HARBOR_INSTRUCTIONS = [
  'Harbor is the booking app for marinas: berths, stays, fees and the harbour master\'s day.',
  '- Money is in minor units everywhere; round only when showing it.',
  '- Times are stored in UTC and shown in the harbour\'s own time zone.',
  '- Run `pnpm test` before you say a change is done.',
].join('\n');

const HARBOR_FILES = [
  ['brand-guidelines.md', '# Harbor brand\n\nNavy for chrome, sand for surfaces, one accent colour for actions.\n'],
  ['release-checklist.md', '# Release checklist\n\n1. Changelog\n2. Version bump\n3. Smoke test the booking flow\n'],
] as const;

/** Make Harbor's folder, once, and its 64 sessions over the last two months. */
async function seedHarbor(ws: Workspace, clock: Clock, dataDir: string): Promise<string[]> {
  const path = join(demoProjectsDir(dataDir), 'harbor');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'README.md'), '# Harbor\n\nSample project for the release demo: a booking app for marinas.\n');
  await ws.addProject({ id: 'harbor', name: 'Harbor', path, isGit: false });
  const base = clock.now;
  const ids: string[] = [];
  for (const [i, [title, agent]] of HARBOR.entries()) {
    // Newest first: a few today, then about one a day, with the hour varying so no two look alike.
    clock.now = ago(base, i < 3 ? (i + 1) * 40 * MINUTE : i * 0.95 * DAY + ((i * 7) % 11) * HOUR);
    const id = `harbor-${String(i + 1).padStart(2, '0')}`;
    const state: SessionState = i === 0 ? 'running' : i === 2 ? 'attention' : 'done';
    const note = state === 'running' ? 'Reproducing in the booking form' : state === 'attention' ? 'Waiting for your decision' : i % 5 === 0 ? 'Pull request merged' : 'Finished';
    await ws.addSession({ id, title, agent, startedIn: 'harbor', landedIn: 'harbor', state, note });
    await ws.setDetail(id, talk(title, 'This conversation is sample data for the release demo.'));
    ids.push(id);
  }
  clock.now = base;
  await ws.projectMaterial.setInstructions('harbor', HARBOR_INSTRUCTIONS);
  const files = new ProjectFileStore(dataDir, ws.projectMaterial, () => clock.now);
  for (const [name, text] of HARBOR_FILES) await files.add('harbor', { name, bytes: Buffer.from(text) });
  return ids;
}

/** One session with a short sample conversation. */
async function addOne(ws: Workspace, s: { id: string; title: string; agent: Agent; project: string; state: SessionState; note: string; groupId?: string }): Promise<void> {
  await ws.addSession({ id: s.id, title: s.title, agent: s.agent, startedIn: s.project, landedIn: s.project, state: s.state, note: s.note, groupId: s.groupId ?? null });
  await ws.setDetail(s.id, talk(s.title, 'Sample data for the release demo: this conversation is made up.'));
}

/** Delegate one level and file each child where it started, in the given state. Returns the children's ids and the workstream made, if any. */
async function split(
  ws: Workspace,
  parentId: string,
  parts: readonly { project: string; title: string; agent?: Agent; state: SessionState; note: string }[],
  named: { name?: string; objective?: string } = {},
): Promise<{ ids: string[]; workstreamId: string | null }> {
  const made = await ws.delegate(parentId, parts.map((p) => ({ projectId: p.project, brief: p.title, title: p.title, ...(p.agent ? { agent: p.agent } : {}) })), named);
  for (const [i, child] of made.children.entries()) {
    const part = parts[i]!;
    await ws.setLandedIn(child.id, part.project);
    await ws.setState(child.id, part.state, part.note);
    await ws.setDetail(child.id, talk(part.title, 'Sample data for the release demo: this conversation is made up.'));
  }
  return { ids: made.children.map((c) => c.id), workstreamId: made.workstream?.id ?? null };
}

/** The two delegate trees for a row's Mark as read. Returns the ids to leave unread. */
async function seedReadTrees(ws: Workspace, runtimeGroup: string): Promise<{ unread: string[] }> {
  // Four unread, two levels deep, inside Bellbird (one project, so no workstream).
  await addOne(ws, { id: RELEASE_IDS.readTree, title: 'Redesign the settings pages', agent: 'claude', project: 'bellbird', state: 'done', note: 'Three parts done · one left to read' });
  const first = await split(ws, RELEASE_IDS.readTree, [
    { project: 'bellbird', title: 'Settings: navigation rail', state: 'done', note: 'Pull request open' },
    { project: 'bellbird', title: 'Settings: form controls', agent: 'codex', state: 'done', note: 'Two parts under it' },
    { project: 'bellbird', title: 'Settings: keyboard focus order', agent: 'opencode', state: 'done', note: 'Finished' },
  ]);
  const [rail, controls] = first.ids as [string, string, string];
  const second = await split(ws, controls, [
    { project: 'bellbird', title: 'Form controls: date picker', state: 'done', note: 'Finished' },
    { project: 'bellbird', title: 'Form controls: toggle switch', agent: 'codex', state: 'done', note: 'Finished' },
  ]);
  const [datePicker] = second.ids as [string, string];

  // One unread, in a group inside Platform: the window opens on its top (see `windowState`).
  await addOne(ws, { id: RELEASE_IDS.oneUnreadTree, title: 'Upgrade to Node 24', agent: 'claude', project: 'platform', state: 'done', note: 'Three parts done', groupId: runtimeGroup });
  const node = await split(ws, RELEASE_IDS.oneUnreadTree, [
    { project: 'platform', title: 'Node 24: native fetch in the workers', agent: 'codex', state: 'done', note: 'Finished' },
    { project: 'platform', title: 'Node 24: rebuild the native modules', state: 'done', note: 'Finished' },
    { project: 'platform', title: 'Node 24: CI images', agent: 'opencode', state: 'done', note: 'Pull request open' },
  ]);
  const [, nativeModules] = node.ids as [string, string, string];
  await split(ws, nativeModules, [{ project: 'platform', title: 'Native modules: sharp prebuilds', agent: 'codex', state: 'done', note: 'Finished' }]);

  return { unread: [RELEASE_IDS.readTree, rail, controls, datePicker, node.ids[2]!] };
}

/** The five workstreams. Each lead sits in a project with other sessions and has a child of its own there. Returns ids for pins, colours and reads. */
async function seedWorkstreams(ws: Workspace): Promise<{ workstreams: Record<string, string>; pinnedMember: string; unread: string[] }> {
  const workstreams: Record<string, string> = {};
  const keep = (key: string, id: string | null) => {
    if (id) workstreams[key] = id;
  };

  // Working: a session under it is running.
  await addOne(ws, { id: RELEASE_IDS.working, title: 'Search relevance', agent: 'claude', project: 'bellbird', state: 'done', note: 'Two parts out' });
  const working = await split(ws, RELEASE_IDS.working, [
    { project: 'bellbird', title: 'Ranking: boost exact matches', state: 'done', note: 'Pull request open' },
    { project: 'platform', title: 'Index synonyms for product names', agent: 'codex', state: 'running', note: 'Rebuilding the index' },
  ], { name: 'Search relevance', objective: 'Search should find what people typed first: exact matches up, synonyms in.' });
  keep('working', working.workstreamId);

  // Waiting: a session under it asks the user.
  await addOne(ws, { id: RELEASE_IDS.waiting, title: 'Account deletion', agent: 'codex', project: 'platform', state: 'done', note: 'One part waits on you' });
  const waiting = await split(ws, RELEASE_IDS.waiting, [
    { project: 'platform', title: 'Purge job for deleted accounts', state: 'attention', note: 'Waiting for your decision' },
    { project: 'docs', title: 'Document account deletion', agent: 'opencode', state: 'done', note: 'Finished' },
  ], { name: 'Account deletion', objective: 'People can delete their account, and everything of theirs goes within 30 days.' });
  keep('waiting', waiting.workstreamId);

  // Idle: everything finished, so Archive works.
  await addOne(ws, { id: RELEASE_IDS.idle, title: 'Dark mode', agent: 'claude', project: 'bellbird', state: 'done', note: 'Finished' });
  const idle = await split(ws, RELEASE_IDS.idle, [
    { project: 'bellbird', title: 'Dark mode: colour tokens', agent: 'codex', state: 'done', note: 'Pull request open' },
    { project: 'docs', title: 'Dark mode screenshots', agent: 'opencode', state: 'done', note: 'Finished' },
  ], { name: 'Dark mode', objective: 'The app and the docs in a dark theme that follows the system.' });
  keep('idle', idle.workstreamId);

  // Pinned by its lead; one of its sessions is pinned too.
  await addOne(ws, { id: RELEASE_IDS.pinnedLead, title: 'Release 2.4', agent: 'claude', project: 'platform', state: 'done', note: 'Three parts done' });
  const pinned = await split(ws, RELEASE_IDS.pinnedLead, [
    { project: 'platform', title: 'Changelog for 2.4', state: 'done', note: 'Finished' },
    { project: 'bellbird', title: 'Version bump in the app', agent: 'codex', state: 'done', note: 'Pull request open' },
    { project: 'field-notes', title: 'Release announcement', agent: 'opencode', state: 'done', note: 'Draft ready' },
  ], { name: 'Release 2.4', objective: 'Ship 2.4: the changelog, the version in the app and the announcement.' });
  keep('pinned', pinned.workstreamId);
  await ws.setPinned('session', RELEASE_IDS.pinnedLead, true);
  await ws.setPinned('session', pinned.ids[1]!, true);

  // Complete: its lead is back in Docs.
  await addOne(ws, { id: RELEASE_IDS.complete, title: 'Pricing page refresh', agent: 'opencode', project: 'docs', state: 'done', note: 'Finished' });
  const complete = await split(ws, RELEASE_IDS.complete, [
    { project: 'docs', title: 'Pricing page: comparison table', state: 'done', note: 'Merged' },
    { project: 'bellbird', title: 'Link the pricing page from the app', agent: 'codex', state: 'done', note: 'Merged' },
  ], { name: 'Pricing page refresh', objective: 'A pricing page that answers which plan to pick.' });
  keep('complete', complete.workstreamId);
  if (complete.workstreamId) await ws.setWorkstreamStatus(complete.workstreamId, 'complete');

  return { workstreams, pinnedMember: pinned.ids[1]!, unread: [idle.ids[1]!] };
}

/** Tags: two on many sessions, two with near names, one on a single session (and the demo's PROJ-482). */
async function seedTags(ws: Workspace, harbor: readonly string[]): Promise<void> {
  for (const id of harbor.filter((_, i) => i % 4 === 1)) await ws.tagSession(id, 'v2.3');
  for (const id of harbor.filter((_, i) => i % 6 === 3)) await ws.tagSession(id, 'perf');
  for (const id of ['shortcuts', RELEASE_IDS.pinnedLead]) await ws.tagSession(id, 'v2.3');
  for (const id of ['queue', RELEASE_IDS.working]) await ws.tagSession(id, 'perf');
  for (const id of [RELEASE_IDS.readTree, RELEASE_IDS.idle, 'sign-in']) await ws.tagSession(id, 'frontend');
  for (const id of ['harbor-04', 'harbor-10']) await ws.tagSession(id, 'front-end');
  await ws.tagSession('harbor-45', 'spike');
}

/** How the window opens: on "Upgrade to Node 24", with PROJECTS, Platform (folded unless opened) and its group folded. */
function windowState(runtimeGroup: string): string {
  const tabs: Tab[] = [{ id: 'release', kind: 'session', sessionId: RELEASE_IDS.oneUnreadTree }];
  return JSON.stringify({ tabs: { tabs, activeId: 'release' }, remembered: null, sidebar: sanitizeSidebar({ collapsed: ['projects', runtimeGroup] }) });
}

/**
 * Seeds the store behind `db`: the demo, then the release scene. It works through a workspace of its own
 * whose clock it sets back, so Harbor's sessions are spread over two months; the app's workspace reads the
 * result afterwards (as seed-sidebar.ts does).
 */
export async function seedRelease(db: Persistence, dataDir: string): Promise<void> {
  const base = Date.now();
  const clock: Clock = { now: ago(base, 3 * HOUR) };
  const ws = new Workspace(db, () => clock.now);

  // The demo as `pnpm demo` makes it, a little older, so what this scene adds is newest.
  await seedFakeWorkspace(ws, makeDemoProjects(dataDir));
  await seedDemoExtras(ws, new SavedActionsPrefs({ settings: db }), db);

  clock.now = ago(base, 2 * HOUR);
  const harbor = await seedHarbor(ws, clock, dataDir);

  clock.now = ago(base, 30 * MINUTE);
  const runtimeGroup = await ws.addGroup('Runtime upgrades', { projectId: 'platform' });
  const trees = await seedReadTrees(ws, runtimeGroup.id);
  clock.now = ago(base, 15 * MINUTE);
  const streams = await seedWorkstreams(ws);
  clock.now = base;

  await seedTags(ws, harbor);
  const launch = (await ws.state()).groups.find((g) => g.name === 'November launch');
  if (launch) await ws.setPinned('group', launch.id, true);

  await new ColourPrefs({ settings: db }).update((current) => ({
    ...current,
    projects: { bellbird: 'blue', platform: 'orange', docs: 'teal', 'field-notes': 'brown', harbor: 'indigo' },
    tags: { 'v2.3': 'purple', perf: 'orange', frontend: 'blue', 'front-end': 'teal', spike: 'grey', 'proj-482': 'pink' },
    workstreams: Object.fromEntries(Object.entries(streams.workstreams).map(([key, id]) => [id, WORKSTREAM_COLOURS[key] ?? 'grey'])),
  }));

  // Everything there is now counts as read (the first load of the record), then these are marked unread.
  await ws.seen.markUnread([...trees.unread, ...streams.unread]);
  await ws.setUiState(windowState(runtimeGroup.id));
}
