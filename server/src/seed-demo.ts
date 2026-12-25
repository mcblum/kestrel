// The demo workspace (KESTREL_DEMO=1; `pnpm demo`): the fake workspace (seed.ts) with the rest of
// the app filled in, for screenshots and, later, a preview on the website. Everything here is
// SAMPLE data, made through the same Workspace operations real sessions use.
//
// What it adds to seed.ts: real folders for the four projects (so a project's Files pane and
// terminal have something in them), tags, pins, a group inside a project, an archived session, a
// second workstream that is complete, a wait between two sessions of the first, and saved actions.
// Review requests and a finished review come from index.ts (review-requests/fake.ts), and the
// scripted agent stands behind "Claude", so a new session answers.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Persistence } from './persistence/types.ts';
import { storedBearingsSettings } from './bearings/settings-store.ts';
import { DEFAULT_BEARINGS_SETTINGS } from '@kestrel/bearings';
import { parseFollowupItems } from '@kestrel/factories';
import type { SavedActionsPrefs } from './saved-actions/prefs.ts';
import type { Workspace } from './workspace.ts';

/** The sample projects' folders live here, under the demo's own data directory. */
export const demoProjectsDir = (dataDir: string): string => join(dataDir, 'projects');

const FILES: Record<string, Record<string, string>> = {
  bellbird: {
    'README.md': '# Bellbird\n\nThe storefront: search, cart and checkout.\n\n```bash\npnpm install\npnpm dev\n```\n',
    'package.json': '{\n  "name": "bellbird",\n  "private": true,\n  "scripts": { "dev": "vite", "test": "vitest run" }\n}\n',
    'src/search/cache.ts': 'const cache = new Map<string, Result[]>();\n\nexport async function search(query: string): Promise<Result[]> {\n  const cached = cache.get(query);\n  if (cached) return cached;\n  const result = await api.search(query);\n  cache.set(query, result);\n  return result;\n}\n',
    'src/cart/useCartTotals.ts': 'export function useCartTotals(lines: Line[]) {\n  const settled = useDebounced(lines, 250);\n  useEffect(() => {\n    recalculate(settled);\n  }, [settled]);\n}\n',
    'src/auth/session.ts': 'export async function onExpired() {\n  const draft = await saveDraft();\n  openRecoveryDialog({ draft, returnTo: location.pathname });\n}\n',
    'tests/search.test.ts': 'describe("search cache", () => {\n  it("discards stale responses", async () => {\n    expect(await race("a", "ab")).toEqual(resultsFor("ab"));\n  });\n});\n',
  },
  platform: {
    'README.md': '# Platform\n\nThe API, the workers and the search index.\n',
    'package.json': '{\n  "name": "platform",\n  "private": true,\n  "scripts": { "dev": "tsx watch src/server.ts", "test": "vitest run" }\n}\n',
    'src/pricing/lookup.ts': 'export async function priceFor(sku: string, list: string) {\n  return requestCache.remember(`${list}:${sku}`, () => db.prices.find({ sku, list }));\n}\n',
    'src/worker/retry.ts': 'export async function runJob(job: Job) {\n  await retry(() => run(job), { attempts: 3, backoff: "exponential" });\n}\n',
    'src/index/writer.ts': 'export async function writeBatch(docs: Doc[]) {\n  const staging = await segment.stage();\n  for (const doc of docs) await staging.put(doc);\n  await segment.swap(staging);\n}\n',
    'migrations/021_billing.sql': "CREATE TABLE billing_accounts (\n  id uuid PRIMARY KEY,\n  account_id uuid NOT NULL,\n  status text DEFAULT 'pending'\n);\n",
  },
  docs: {
    'README.md': '# Docs\n\nThe public documentation and the API reference.\n',
    'api/accounts.md': '## Create an account\n\nPOST /v2/accounts\n\nReturns the account and billing status.\n\n```json\n{ "id": "acct_123", "status": "active" }\n```\n',
    'api/pricing.md': '## Pricing\n\nResponses carry `X-Price-Cache` when the price came from the per-request cache.\n',
    'examples/account.json': '{\n  "id": "acct_123",\n  "status": "active"\n}\n',
  },
  'field-notes': {
    'november-release.md': '# November release\n\n- Search answers as you type\n- Expired sessions keep your draft\n- Switch sessions from the keyboard\n',
    'interviews/2026-11-03.md': '# Interview notes\n\nThree of five people looked for search before anything else.\n',
  },
};

/** The projects that are git repositories; the fourth is a plain folder. */
const GIT_PROJECTS = ['bellbird', 'platform', 'docs'];

type GitRunner = (...args: string[]) => void;

/** Write one sample project's folder, once: its files and, for a git project, one commit by a made-up author (never the user's identity, never signed). */
function makeFolder(dir: string, files: Readonly<Record<string, string>>, isGit: boolean): void {
  if (existsSync(dir)) return;
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  if (!isGit) return;
  const git: GitRunner = (...args) => execFileSync('git', ['-c', 'user.name=Kestrel Demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, stdio: 'ignore' });
  git('init');
  git('add', '-A');
  git('commit', '-m', 'Sample project for the Kestrel demo');
}

/** Make the sample projects' folders, once: a few files each. Returns each project's path. */
export function makeDemoProjects(dataDir: string): Record<string, string> {
  const root = demoProjectsDir(dataDir);
  const paths: Record<string, string> = {};
  for (const [project, files] of Object.entries(FILES)) {
    paths[project] = join(root, project);
    makeFolder(paths[project], files, GIT_PROJECTS.includes(project));
  }
  // The checkout review can send a reply or fork a sidebar in the scripted demo.
  paths['checkout-findings'] = join(dataDir, 'worktrees', 'checkout-findings');
  makeFolder(paths['checkout-findings'], FILES.platform!, true);
  return paths;
}

/** The story scene's three projects (seed-story.ts), each with the files of one of the demo's. */
const STORY_PROJECTS: Readonly<Record<string, string>> = { app: 'bellbird', api: 'platform', docs: 'docs' };

/** Make the story scene's project folders, once. `remotes`: what a project says its repository is. Returns each project's path. */
export function makeStoryProjects(dataDir: string, remotes: Readonly<Record<string, string>> = {}): Record<string, string> {
  const root = demoProjectsDir(dataDir);
  const paths: Record<string, string> = {};
  for (const [project, source] of Object.entries(STORY_PROJECTS)) {
    paths[project] = join(root, project);
    const made = !existsSync(paths[project]);
    makeFolder(paths[project], FILES[source]!, true);
    if (made && remotes[project]) execFileSync('git', ['remote', 'add', 'origin', remotes[project]], { cwd: paths[project], stdio: 'ignore' });
  }
  return paths;
}

/** A checkout of its own on `branch`, for a session of the story scene's `project`. Returns its path. */
export function makeStoryCheckout(dataDir: string, name: string, project: string, branch: string): string {
  const dir = join(dataDir, 'worktrees', name);
  if (existsSync(dir)) return dir;
  makeFolder(dir, FILES[STORY_PROJECTS[project]!]!, true);
  execFileSync('git', ['checkout', '-q', '-b', branch], { cwd: dir, stdio: 'ignore' });
  return dir;
}

/** What the demo adds once the fake workspace is seeded (seed.ts `seedFakeWorkspace`). */
export async function seedDemoExtras(ws: Workspace, savedActions: SavedActionsPrefs, db: Persistence): Promise<void> {
  // ---- tags: a ticket, a release and a feature, some on more than one session ----------------
  await ws.tagSession('search', 'perf');
  await ws.tagSession('queue', 'PROJ-482');
  await ws.tagSession('billing', 'PROJ-482');
  await ws.tagSession('auth', 'v2.3');
  await ws.tagSession('docs', 'v2.3');
  await ws.tagSession('shortcuts', 'v2.3');

  // ---- a group inside a project --------------------------------------------------------------
  const billing = await ws.addGroup('Billing v2', { projectId: 'platform' });
  await ws.moveSession('billing', billing.id);

  // ---- a lead with a request of its own and three of the sessions it brought in --------------
  // "Billing migration" already delegated "usage reports" (seed.ts); two more parts inside Platform make
  // three requests under its own pill, one with failed checks (shared/brought-in-requests.ts).
  const before = await ws.state();
  const reports = before.sessions.find((s) => s.title === 'Billing v2: usage reports');
  if (reports) await ws.moveSession(reports.id, billing.id);
  const parts = await ws.delegate('billing', [
    { projectId: 'platform', brief: 'Billing v2: invoice export' },
    { projectId: 'platform', brief: 'Billing v2: proration', agent: 'codex' },
  ]);
  const branches = ['feat/billing-invoices', 'feat/billing-proration'];
  for (const [i, child] of parts.children.entries()) {
    await ws.attachWorktree(child.id, { path: `~/.kestrel/worktrees/platform/${branches[i]!.replace('/', '-')}`, branch: branches[i]! });
    await ws.setLandedIn(child.id, 'platform');
    await ws.moveSession(child.id, billing.id);
    await ws.setState(child.id, 'done', i === 0 ? 'Checks failed on the pull request' : 'Pull request open · checks running');
  }

  // ---- a workstream whose lead has a request of its own, and two of its three sessions do ----------
  // The common case: the lead's own pill, with "2 PRs" under it on the elbow (one ready, one failed); the
  // third session, a plain folder, has none (shared/brought-in-requests.ts).
  await ws.addSession({ id: 'usage-pricing', title: 'Usage-based pricing', agent: 'claude', startedIn: 'platform', landedIn: 'platform', state: 'done', note: 'Pull request open · two parts out', branch: 'feat/usage-pricing', worktreePath: '~/.kestrel/worktrees/platform/usage-pricing' });
  await ws.setDetail('usage-pricing', {
    messages: [
      { author: 'you', time: '10:02', text: 'Move billing to usage-based pricing: the metering in Platform, the plan picker in the app, the pricing page, and a note for the changelog.' },
      { author: 'agent', time: '10:40', text: 'Metering is done here and its pull request is open. The plan picker, the pricing page and the changelog note are with three sessions.', activity: [{ icon: 'split', text: 'Delegated to 3 sessions: Bellbird, Docs, Field notes' }] },
    ],
    files: [],
    agentOutput: '',
  });
  const usage = await ws.delegate(
    'usage-pricing',
    [
      { projectId: 'bellbird', brief: 'Plan picker for usage-based pricing' },
      { projectId: 'docs', brief: 'Pricing page for usage-based plans', agent: 'opencode' },
      { projectId: 'field-notes', brief: 'Changelog note for usage-based pricing' },
    ],
    { name: 'Usage-based pricing', objective: 'Move billing to usage-based pricing across Platform, the app and the docs.' },
  );
  const [picker, page, note] = usage.children as [typeof usage.children[number], typeof usage.children[number], typeof usage.children[number]];
  await ws.attachWorktree(picker.id, { path: '~/.kestrel/worktrees/bellbird/usage-plan-picker', branch: 'feat/usage-plan-picker' });
  await ws.attachWorktree(page.id, { path: '~/.kestrel/worktrees/docs/usage-pricing-page', branch: 'docs/usage-pricing-page' });
  await ws.setLandedIn(picker.id, 'bellbird');
  await ws.setLandedIn(page.id, 'docs');
  await ws.setLandedIn(note.id, 'field-notes');
  await ws.setState(picker.id, 'done', 'Pull request ready to merge');
  await ws.setState(page.id, 'done', 'Checks failed on the pull request');
  await ws.setState(note.id, 'running', 'Drafting the note');

  // ---- a group whose name is longer than the header's picker allows ---------------------------
  const keyboard = await ws.addGroup('Keyboard navigation and accessibility follow-ups for the November launch', { projectId: 'bellbird' });
  await ws.moveSession('shortcuts', keyboard.id);

  // ---- pins: a session and a project (a pinned review request is the user's to add) ----------
  await ws.setPinned('session', 'auth', true);
  await ws.setPinned('project', 'docs', true);

  // ---- an archived session -------------------------------------------------------------------
  await ws.addSession({ id: 'old-spike', title: 'Spike: server-side rendering for search', agent: 'codex', startedIn: 'bellbird', landedIn: 'bellbird', state: 'done', note: 'Finished · not pursued', branch: 'spike/ssr-search' });
  await ws.setDetail('old-spike', {
    messages: [
      { author: 'you', time: '14:02', text: 'Try rendering search results on the server and tell me if it is worth it.' },
      { author: 'agent', time: '14:31', text: 'It works, but first paint is only 40 ms faster and the cache gets harder to reason about. I would not pursue it.' },
    ],
    files: [],
    agentOutput: '',
  });
  await ws.setArchived('session', 'old-spike', true);

  // ---- a second workstream, finished ---------------------------------------------------------
  await ws.addSession({ id: 'onboarding', title: 'Ship the new onboarding', agent: 'claude', startedIn: null, landedIn: null, state: 'done', note: 'Finished' });
  await ws.setDetail('onboarding', {
    messages: [
      { author: 'you', time: '09:10', text: 'Ship the guided first task we settled on: the app change and the docs page for it.' },
      { author: 'agent', time: '09:12', text: 'That is one change in Bellbird and one page in Docs, so I split it. Both are done and their pull requests are open.', activity: [{ icon: 'split', text: 'Delegated to 2 sessions: Bellbird, Docs' }] },
    ],
    files: [],
    agentOutput: '',
  });
  const rollout = await ws.delegate(
    'onboarding',
    [
      { projectId: 'bellbird', brief: 'Build the guided first task' },
      { projectId: 'docs', brief: 'Write the getting-started page', agent: 'opencode' },
    ],
    { name: 'New onboarding', objective: 'Ship the guided first task: the app change and the docs page for it.' },
  );
  for (const child of rollout.children) {
    await ws.setLandedIn(child.id, child.startedIn);
    await ws.setState(child.id, 'done', 'Finished · pull request open');
    await ws.setDetail(child.id, {
      messages: [
        { author: 'you', time: '09:12', text: `From “Ship the new onboarding”: ${child.title}.` },
        { author: 'agent', time: '09:48', text: 'Done, with tests. The pull request is open and ready for review.', activity: [{ icon: 'check', text: 'Read project instructions' }, { icon: 'file-diff', text: 'Updated 4 files in this worktree' }] },
      ],
      files: [],
      agentOutput: '',
    });
  }
  if (rollout.workstream) await ws.setWorkstreamStatus(rollout.workstream.id, 'complete');

  // ---- a wait: in the first workstream, the docs session waits on Platform's ------------------
  const state = await ws.state();
  const checkout = state.workstreams.find((w) => w.name === 'Checkout latency');
  const pricing = state.sessions.find((s) => s.title === 'Cache the pricing lookup');
  const header = state.sessions.find((s) => s.title === 'Document the pricing cache header');
  if (checkout && pricing && header) await ws.putWait({ workstreamId: checkout.id, waiterId: header.id, targetId: pricing.id, reason: 'The name of the cache header' });

  // Saved checklists of different heights for the Bearings masonry view.
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(10, 1, 0, 0);
  const at = yesterday.getTime();
  for (const [id, project, title, outcome, next, outline] of [
    ['checkout-rollout', 'bellbird', 'Roll out the checkout update', 'Loaded the sample carts for checkout testing.', 'Compare staging totals with the previous release before opening the pilot. The sample carts cover expired discounts and mixed tax rates. Check payment retries too, so a declined payment can be retried without creating a second order.', [
      'Prepare the staging checkout', { text: 'Load the sample carts', depth: 1 },
      { text: 'Include a cart with an expired discount', depth: 2 }, { text: 'Include a cart with mixed tax rates', depth: 2 },
      { text: 'Verify totals against the previous release', depth: 1 }, 'Exercise the payment flow',
      { text: 'Complete a successful payment', depth: 1 }, { text: 'Retry a declined payment', depth: 1 },
      { text: 'Confirm that the retry creates only one order', depth: 2 }, 'Release to the pilot group',
      { text: 'Check the first ten orders', depth: 1 }, { text: 'Compare payment latency', depth: 1 },
      'Publish the rollout summary',
    ]],
    ['pricing-guide', 'docs', 'Update the pricing guide', 'Verified the links to the plan picker.', 'Refresh the example invoice before publishing the pricing guide.', ['Refresh the example invoice', 'Check links to the plan picker', 'Publish the guide']],
    ['worker-retries', 'platform', 'Verify worker retries', 'Confirmed the retry delay after a timeout.', 'Check the worker log for duplicate jobs after a retry.', ['Simulate a timeout', { text: 'Check the retry delay', depth: 1 },
      { text: 'Confirm the job completes once', depth: 1 }, 'Review the worker log']],
  ] as const) {
    const items = parseFollowupItems(outline);
    items[1]!.checked = true;
    await ws.addSession({ id, title: id === 'checkout-rollout' ? 'Verify the checkout migration before enabling the pilot rollout' : title, agent: 'claude', startedIn: project, landedIn: project, state: 'done', note: 'Finished' });
    await ws.setDetail(id, { agentSessionId: 'scripted-' + id, messages: [
      { id: id + '-plan', author: 'you', time: '10:00', text: 'What steps are left?', followup: { title, description: next, items }, followupCreatedAt: Date.now() },
      { id: id + '-reply', author: 'agent', time: '10:01', text: [outcome, next, ...items.map(item => '  '.repeat(item.depth ?? 0) + '- ' + item.text)].join('\n') },
    ], files: [], agentOutput: '' });
    const ref = { from: id + '-plan', at: id + '-reply', place: 1 };
    const source = { session: id, project, objective: title, at, ref, activityGrouped: true };
    await db.putMoments(id, { mark: ref.at, through: at, moments: [
      { ...source, id: id + ':' + ref.at + ':0', kind: 'change', completed: true, text: outcome, quote: outcome,
        brief: { topic: title, headline: outcome.slice(0, -1), role: 'outcome' } },
      { ...source, id: id + ':' + ref.at + ':1', kind: 'deferred', completed: false, text: next, quote: next,
        brief: { topic: title, headline: title, role: 'open' } },
    ] });
  }
  await storedBearingsSettings(ws.bearings).write({ ...DEFAULT_BEARINGS_SETTINGS, on: true, since: at, onAt: at });

  // ---- saved actions, for the ▶ button of the Terminal pane ----------------------------------
  await savedActions.set('bellbird', [
    { id: 'dev', name: 'Dev server', command: 'pnpm dev', folder: '', previewUrl: 'http://localhost:5173' },
    { id: 'test', name: 'Tests', command: 'pnpm test', folder: '', previewUrl: '' },
  ]);
  await savedActions.set('platform', [
    { id: 'api', name: 'API', command: 'pnpm dev', folder: '', previewUrl: '' },
    { id: 'migrate', name: 'Validate migrations', command: 'pnpm migration:validate', folder: '', previewUrl: '' },
  ]);
}
