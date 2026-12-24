// The PR workflow scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=pr-workflow; `pnpm demo --pr-workflow`): sessions whose pull
// request workflow (pull-requests/workflow.ts) is at different steps, for looking at the card and the sidebar column. One
// asks how its draft request should go on; three are under way (working, needs you, watching the main pipeline); one
// has changes ready and no request yet, for the Create pull request form's own workflow question. SAMPLE data: with
// fake data the workflow engine does not run, so every step stays where it is set here.
import type { ChatMessage } from '@kestrel/agent-contract/core';
import { diff, SAMPLE_SLASH_COMMANDS } from './seed.ts';
import type { PRWorkflowRecord } from './pull-requests/workflow.ts';
import { DEFAULT_PR_WORKFLOW, type PRWorkflowChoices } from '@kestrel/agent-contract/reviews';
import { sanitizeSidebar } from '@kestrel/agent-contract/sidebar';
import type { Tab } from '@kestrel/agent-contract/sidebar';
import type { Workspace } from './workspace.ts';

const READ: NonNullable<ChatMessage['activity']> = [
  { icon: 'check', text: 'Read project instructions' },
  { icon: 'check', text: 'Inspected relevant files' },
];

const EVERYTHING: PRWorkflowChoices = { order: 'draft', ci: true, merge: true, pipeline: true, complete: true };

interface Scene {
  id: string;
  title: string;
  project: string;
  branch: string;
  ask: string;
  answer: string;
  file: Parameters<typeof diff>;
  workflow?: PRWorkflowRecord;
  parent?: string;
}

async function session(ws: Workspace, s: Scene): Promise<void> {
  if (s.parent) {
    await ws.delegate(s.parent, [{ id: s.id, title: s.title, projectId: s.project, brief: s.ask }]);
    await ws.setBranch(s.id, s.branch);
    await ws.setState(s.id, 'done', 'Finished');
  } else await ws.addSession({ id: s.id, title: s.title, agent: 'claude', startedIn: s.project, landedIn: s.project, state: 'done', note: 'Finished', branch: s.branch });
  await ws.setDetail(s.id, {
    messages: [
      { author: 'you', time: '09:12', text: s.ask },
      { author: 'agent', time: '09:40', text: s.answer, activity: [...READ, { icon: 'file-diff', text: 'Updated 1 file in this worktree' }] },
    ],
    files: [diff(...s.file)],
    agentOutput: '',
    slashCommands: SAMPLE_SLASH_COMMANDS,
  });
  if (s.workflow) await ws.setPRWorkflow(s.id, s.workflow);
}

/** `paths`: each project's real folder, by project id (seed-demo.ts `makeStoryProjects`). */
export async function seedPRWorkflow(ws: Workspace, paths: Readonly<Record<string, string>> = {}): Promise<void> {
  await ws.addProject({ id: 'app', name: 'App', path: paths.app ?? '~/Code/app', isGit: true });
  await ws.addProject({ id: 'api', name: 'API', path: paths.api ?? '~/Code/api', isGit: true });
  await ws.addProject({ id: 'docs', name: 'Docs', path: paths.docs ?? '~/Code/docs', isGit: true });

  // Asking: the agent opened a draft itself, so the card asks how it should go on.
  await session(ws, {
    id: 'asking', title: 'Document the pricing cache header', project: 'docs', branch: 'kestrel/pricing-cache-docs',
    ask: 'Document the new pricing cache header in the API reference.',
    answer: 'The header is documented under Responses, with an example. I opened a draft merge request so you can see it.',
    file: ['reference/responses.md', [[' ', '## Response headers'], ['+', '### `X-Price-Cache`'], ['+', '`hit` when the price list came from the request cache, `miss` otherwise.']], 4],
    workflow: { title: 'Document the X-Price-Cache header', choices: DEFAULT_PR_WORKFLOW, existing: 'draft', number: 412, host: 'gitlab', base: 'main', canReview: true, awaitingStart: true, index: 1, status: 'working', line: 'Adversarial review' },
  });

  // Under way: review done, marked ready, Autopilot watching CI.
  await session(ws, {
    id: 'working', title: 'Cache the pricing lookup', project: 'api', branch: 'kestrel/pricing-cache',
    ask: 'Cache the pricing lookup so it runs once per cart, not once per line.',
    answer: 'The lookup is cached per request and keyed by price list. Tests pass locally.',
    file: ['src/pricing/lookup.ts', [[' ', 'export async function priceFor(sku: string, list: string) {'], ['-', '  return db.prices.find({ sku, list });'], ['+', '  return requestCache.remember(`${list}:${sku}`, () => db.prices.find({ sku, list }));'], [' ', '}']], 11],
    workflow: { title: 'Cache the pricing lookup per cart', choices: EVERYTHING, number: 408, host: 'gitlab', base: 'main', index: 3, status: 'working', line: 'Watch CI with Autopilot' },
  });

  // Needs you: Autopilot stopped after the same check failed twice.
  await session(ws, {
    id: 'needs-you', parent: 'working', title: 'Fix the flaky checkout test', project: 'app', branch: 'kestrel/checkout-flake',
    ask: 'The checkout end-to-end test fails about one run in five. Make it reliable.',
    answer: 'The test raced the totals request. It now waits for the total to settle before asserting.',
    file: ['e2e/checkout.spec.ts', [[' ', "await page.fill('#qty', '3');"], ['-', "expect(await total()).toBe('$29.97');"], ['+', "await expect(page.locator('#total')).toHaveText('$29.97');"]], 22],
    workflow: { title: 'Wait for checkout totals to settle', choices: { ...EVERYTHING, order: 'review' }, number: 405, host: 'gitlab', base: 'main', index: 2, status: 'needs your input', line: 'The same check failed twice: e2e / checkout. Look at the job, then send a message to carry on.' },
  });

  // Several requests of one session, each with its own workflow (design/workflow-dock/): the pricing session also
  // opened the cache's invalidation and its metrics as requests of their own; the flaky test's session a second fix.
  await ws.setPRWorkflow('working', { title: 'Invalidate cached prices on list edits', choices: { ...EVERYTHING, order: 'review' }, number: 409, host: 'gitlab', base: 'main', index: 0, status: 'working', line: 'Adversarial review' }, null);
  await ws.setPRWorkflow('working', { title: 'Report pricing cache hit rate', choices: { ...EVERYTHING, order: 'skip' }, number: 411, host: 'gitlab', base: 'main', index: 1, status: 'working', line: 'Watch CI with Autopilot' }, null);
  await ws.setPRWorkflow('needs-you', { title: 'Retry the totals request once', choices: { ...EVERYTHING, order: 'skip' }, number: 406, host: 'gitlab', base: 'main', index: 1, status: 'working', line: 'Watch CI with Autopilot' }, null);

  // Merged, watching the pipeline on main.
  await session(ws, {
    id: 'pipeline', parent: 'working', title: 'Debounce cart recalculation', project: 'app', branch: 'kestrel/cart-debounce',
    ask: 'The cart recalculates on every keystroke. Make it wait until typing settles.',
    answer: 'The cart now recalculates 250 ms after the last edit. The rapid-edit test passes.',
    file: ['src/cart/useCartTotals.ts', [[' ', 'export function useCartTotals(lines: Line[]) {'], ['-', '  useEffect(() => { recalculate(lines); }, [lines]);'], ['+', '  const settled = useDebounced(lines, 250);'], ['+', '  useEffect(() => { recalculate(settled); }, [settled]);'], [' ', '}']], 8],
    workflow: { choices: { ...EVERYTHING, order: 'skip' }, number: 401, host: 'gitlab', base: 'main', mergedAt: Date.now() - 2 * 3_600_000, index: 3, status: 'working', line: 'Monitor main pipeline' },
  });

  // No request yet: Create pull request (from the session's header) shows the workflow question before anything opens.
  await session(ws, {
    id: 'ready', title: 'Show the price cache in the admin panel', project: 'app', branch: 'kestrel/admin-cache',
    ask: 'Show whether a price came from the cache in the admin price inspector.',
    answer: 'The inspector shows a Cached badge on prices served from the request cache. Ready for a pull request.',
    file: ['src/admin/PriceInspector.tsx', [[' ', '<td>{price.amount}</td>'], ['+', "<td>{price.cached ? <Badge>Cached</Badge> : null}</td>"]], 40],
  });

  // More under way, so the column's list runs past five: one failed on main, one finished, one just opened.
  await session(ws, {
    id: 'release', parent: 'ready', title: 'Repair the release pipeline', project: 'api', branch: 'kestrel/release-fix',
    ask: 'The release job cannot find the signing key. Fix it.',
    answer: 'The job now reads the key from the protected variable. The pipeline on main is running.',
    file: ['.gitlab-ci.yml', [[' ', 'release:'], ['-', '  script: ./release.sh'], ['+', '  script: ./release.sh --key "$SIGNING_KEY_FILE"']], 31],
    workflow: { choices: { ...EVERYTHING, order: 'skip' }, number: 398, host: 'gitlab', base: 'main', mergedAt: Date.now() - 5 * 3_600_000, index: 3, status: 'failed', line: 'The pipeline on main failed: release / sign.' },
  });
  await session(ws, {
    id: 'previews', parent: 'needs-you', title: 'Clean up preview builds', project: 'app', branch: 'kestrel/preview-cleanup',
    ask: 'Delete preview builds once their merge request closes.',
    answer: 'Closed merge requests now remove their preview build. Merged and the pipeline on main passed.',
    file: ['ci/previews.yml', [[' ', 'stop_preview:'], ['+', '  when: on_close']], 12],
    workflow: { choices: { ...EVERYTHING, order: 'skip', complete: false }, number: 390, host: 'gitlab', base: 'main', mergedAt: Date.now() - 26 * 3_600_000, index: 4, status: 'working', line: 'Workflow complete' },
  });
  await session(ws, {
    id: 'invoices', parent: 'ready', title: 'Update invoice exports', project: 'api', branch: 'kestrel/invoice-export',
    ask: 'Add the tax number column to the invoice CSV export.',
    answer: 'The export has a Tax number column after Customer. Opening a draft.',
    file: ['src/invoices/export.ts', [[' ', "const columns = ['Number', 'Customer',"], ['+', "  'Tax number',"]], 18],
    workflow: { title: 'Add the tax number to invoice exports', choices: EVERYTHING, number: 415, host: 'gitlab', base: 'main', index: 0, status: 'working', line: 'Open a draft PR' },
  });

  // Repairing itself: one asks about a hook that refuses its push, after its agent looked into it; one waits to try again.
  const HOOK_COMMIT = '3f9a1c7e5b2d4860a1b2c3d4e5f60718293a4b5c';
  const asked = Date.now() - 4 * 60_000;
  const tooLarge = 'The pre-push hook refused the push: the diff is too large to scan (68 MB)';
  await session(ws, {
    id: 'hook', title: 'Remove the recorded fixtures', project: 'api', branch: 'kestrel/remove-fixtures',
    ask: 'Delete the recorded API fixtures and generate them in the tests instead.',
    answer: 'The hook scans the whole diff, and the deleted fixtures make it 68 MB. The 39 lines this change adds hold no secret: I ran the same scanner on them. Splitting the push does not help, since one commit deletes them all.',
    file: ['test/fixtures.ts', [[' ', "import { build } from './build';"], ['+', 'export const fixtures = build({ seed: 7 });']], 2],
    workflow: {
      title: 'Generate the API fixtures', choices: { ...EVERYTHING, order: 'draft' }, branch: 'kestrel/remove-fixtures', base: 'main', index: 0, status: 'needs your input',
      line: `${tooLarge}. The agent looked into it once (its last message says what it found). Skip every check of this hook once for commit ${HOOK_COMMIT.slice(0, 7)}, or try again once it is solved?`,
      tried: [{ at: asked, step: 'draft', key: 'hook#1', text: `Asked the agent to fix it (1 of 2): ${tooLarge}` }],
      repair: {
        step: 'draft', failure: 'hook', line: tooLarge, tries: {}, rounds: 1, failures: 2, since: asked,
        check: { by: 'hook', commit: HOOK_COMMIT, hook: { path: '.git/hooks/pre-push', hash: 'b'.repeat(40) } },
        question: { at: asked, check: { id: 'sample', name: 'the pre-push hook', commit: HOOK_COMMIT } },
      },
    },
  });
  await ws.setPRWorkflow('hook', {
    title: 'Speed up the fixture build', choices: { ...EVERYTHING, order: 'skip' }, number: 417, host: 'gitlab', base: 'main', index: 1, status: 'working',
    line: 'Trying again in 2 minutes: glab did not answer within 10 seconds',
    tried: [
      { at: asked - 60_000, step: 'open', key: 'timeout', text: 'Fixed: glab did not answer in time.' },
      { at: asked, step: 'ci', key: 'timeout', text: 'Trying again (3 times): glab did not answer within 10 seconds' },
    ],
  }, null);

  const tabs: Tab[] = ['asking', 'working', 'needs-you', 'pipeline', 'ready', 'hook'].map((id) => ({ id: `t-${id}`, kind: 'session', sessionId: id }));
  await ws.setUiState(JSON.stringify({ tabs: { tabs, activeId: 't-asking' }, remembered: null, sidebar: sanitizeSidebar({}) }));
}

type Checklist = { title: string; projectId: string; items: { text: string; checked: boolean; depth?: number }[] };

/** Standalone followups for the scene, saved through the service as Bearings saves one, then none left open. */
export const PR_WORKFLOW_FOLLOWUPS: readonly Checklist[] = [
  { title: 'Pricing cache rollout', projectId: 'api', items: [
    { text: 'Cache the pricing lookup', checked: true },
    { text: 'Document the X-Price-Cache header', checked: false },
    { text: 'Show cache hits in the admin panel', checked: false },
    { text: 'Watch the hit rate for a week', checked: false },
  ] },
  { title: 'Release 4.2', projectId: 'app', items: [
    { text: 'Repair the release pipeline', checked: false },
    { text: 'Fix the flaky checkout test', checked: true },
    { text: 'Release notes', checked: false },
    { text: 'Checkout and cart', checked: false, depth: 1 },
    { text: 'Admin panel', checked: false, depth: 1 },
  ] },
  { title: 'Preview builds', projectId: 'app', items: [
    { text: 'Delete previews when a merge request closes', checked: true },
    { text: 'Cap previews at ten per project', checked: false },
  ] },
];

export async function seedPRWorkflowFollowups(followups: { saveManual(id: null, body: Record<string, unknown>): Promise<unknown>; setPinned(id: null): Promise<unknown> }): Promise<void> {
  for (const checklist of PR_WORKFLOW_FOLLOWUPS) await followups.saveManual(null, checklist);
  await followups.setPinned(null);
}
