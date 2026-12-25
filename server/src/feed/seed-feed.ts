// The feed scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=feed; `pnpm demo --feed`): one session for every kind of post Kestrel
// Feed shows, for trying the feed by hand: a design to look at, a permission, questions, a long plan, a next step, a
// failure, results (one of three sessions together, one whose agent wrote nothing for the reader) and work still
// running; what has a review or a card of its own is in seed-feed-reviews.ts. SAMPLE data, made through the same Workspace operations real sessions use. The permission, the questions and
// the plan are asked by the scripted agent (agents/scripted-feed.ts), so answering them here goes the whole way.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatMessage, SessionState } from '@kestrel/agent-contract/core';
import { DESIGN_KIND, passDrawings, type DesignShot } from '@kestrel/agent-contract/reviews';
import { sanitizeSidebar, type Tab } from '@kestrel/agent-contract/sidebar';
import type { Persistence } from '../persistence/types.ts';
import type { Suggestions } from '../suggestions/service.ts';
import type { Workspace } from '../workspace.ts';
import { FEED_ASKS } from '../agents/scripted-feed.ts';
import type { SessionRuntime } from '../runtime.ts';

const MINUTE = 60_000;
const DESIGN_HOLDER = 'feed-design';

const agent = (id: string, message: Partial<ChatMessage>): ChatMessage => ({ id, author: 'agent', time: '08:00', text: '', ...message });

interface Scene {
  id: string;
  title: string;
  project: string;
  state: SessionState;
  note: string;
  /** Minutes before the scene opens. */
  ago: number;
  ask: string;
  said: ChatMessage[];
}

const SCENES: readonly Scene[] = [
  {
    id: 'feed-failed', title: 'Nightly reconciliation', project: 'api', state: 'attention', note: 'Failed · Reconciliation stopped before posting balances', ago: 56, ask: 'Run the nightly reconciliation.',
    said: [
      agent('f1', { text: 'The bank export arrived 11 minutes late. The file is now complete and the ledger has no entries for this batch. A retry will post 62 balances.' }),
      agent('f2', { text: 'Reconciliation stopped before posting balances\n\nexport.csv: expected at 02:00, found at 02:11\nexit code 3', notice: 'error' }),
    ],
  },
  {
    id: 'feed-next', title: 'Platform signs', project: 'app', state: 'done', note: 'Finished', ago: 52, ask: 'Make the platform signs readable at night.',
    said: [agent('n1', { next: { headline: 'The night signs are ready to go out', recap: 'Contrast is up from 3.1 to 7.4 on every sign. **Two older displays were not tried**: none is on staging.', ask: 'Release them tonight?', details: 'Measured on the three display types on staging, at full and at half brightness. The older displays use the same colours but an earlier renderer.', replies: ['Release tonight', 'Wait for the older displays'] } })],
  },
  {
    id: 'feed-stops', title: 'Stop announcements', project: 'app', state: 'done', note: 'Finished', ago: 44, ask: 'Give every stop a spoken name.',
    said: [agent('s1', { next: { headline: 'All 46 stops now have spoken names', recap: 'The screen reader skipped seven stops that had only an icon. I added labels and replayed the downtown route in both directions.', details: 'The replay used the recorded 08:00 run. Names come from the stop list, so a renamed stop is read correctly without another change.', replies: [] } })],
  },
  {
    id: 'feed-export', title: 'Statement export', project: 'api', state: 'done', note: 'Finished', ago: 38, ask: 'Why does the March preview not add up?',
    said: [agent('e1', { text: 'Two refunds were missing from the March preview. Both settled just after midnight UTC. Using the merchant’s local date brings the preview total down by $86. No statements were sent.\n\nThe change is in the date filter of the preview query. The export itself was already right, because it reads the settled table. I ran the preview for January to April again: only March changes.' })],
  },
  {
    id: 'feed-thin', title: 'Tidy the import folder', project: 'docs', state: 'done', note: 'Finished', ago: 30, ask: 'Tidy the import folder.',
    said: [agent('t1', { text: 'Done.' })],
  },
];

const RUNNING = ['Compare fare tables', 'Index the help pages', 'Replay last week’s orders'];
const SHOTS = ['Light', 'Dark'] as const;
const preview = (name: string) => fileURLToPath(new URL(`../../../ui/src/preview/tides/${name}`, import.meta.url));

async function addScene(ws: Workspace, s: Scene): Promise<void> {
  await ws.addSession({ id: s.id, title: s.title, agent: 'claude', startedIn: s.project, landedIn: s.project, state: s.state, note: s.note });
  await ws.setDetail(s.id, { messages: [{ id: 'ask', author: 'you', time: '07:50', text: s.ask, turnEndedAt: Date.now() - s.ago * MINUTE }, ...s.said], files: [], agentOutput: '', agentSessionId: `demo-${s.id}` });
}

/** Three sessions of one workstream, finished together: one result with its parts. */
async function addTogether(ws: Workspace): Promise<string[]> {
  await ws.addSession({ id: 'feed-checkout', title: 'Find the checkout delay', agent: 'claude', startedIn: 'docs', landedIn: 'docs', state: 'done', note: 'Finished' });
  const said = (text: string, next?: ChatMessage['next']) => ({ messages: [{ id: 'ask', author: 'you' as const, time: '07:10', text: 'Checkout takes four seconds. Find out why.' }, agent('w1', { text, ...(next ? { next } : {}) })], files: [], agentOutput: '' });
  await ws.setDetail('feed-checkout', said('', { headline: 'Checkout now takes 1.3 seconds instead of 3.8', recap: 'Three sessions traced the delay to repeated price lookups, shared a cache across line items and tested the fix. The change is on staging.', details: 'The same 40-item cart ran 100 times before and after the change. Times are medians. The slowest run took 2.6 seconds.', replies: [] }));
  const { children } = await ws.delegate('feed-checkout', [
    { projectId: 'docs', brief: 'Profile the price lookups', title: 'Profile price lookups' },
    { projectId: 'docs', brief: 'Cache the cart’s prices', title: 'Cache cart prices' },
    { projectId: 'docs', brief: 'Replay the checkout', title: 'Replay checkout' },
  ], { name: 'Checkout latency', objective: 'Make checkout fast again.' });
  const results = ['Trace 84 showed 40 calls for 12 unique products.', 'The cache expires at the end of each cart request.', 'All 100 totals matched the original checkout.'];
  for (const [i, child] of children.entries()) {
    await ws.setState(child.id, 'done', 'Finished');
    await ws.setDetail(child.id, said(results[i]!));
  }
  return ['feed-checkout', ...children.map((c) => c.id)];
}

/** One design of one screen, on the card a Design part's result is looked at on. */
export async function seedFeedDesign(ws: Workspace, suggestions: Pick<Suggestions, 'raise'>, shotsDir: (sessionId: string) => string, db: Persistence): Promise<void> {
  await ws.addSession({ id: DESIGN_HOLDER, title: 'Transfer guide', agent: 'claude', startedIn: 'app', landedIn: 'app', state: 'done', note: 'Finished' });
  await ws.setDetail(DESIGN_HOLDER, { messages: [{ id: 'ask', author: 'you', time: '07:05', text: 'Make the tide station page easier to read.' }, agent('d1', { text: 'Design has drawn the station page.' })], files: [], agentOutput: '', agentSessionId: 'demo-feed-design' });
  const { children } = await ws.delegate(DESIGN_HOLDER, [{ projectId: 'app', brief: 'Draw the station page', title: 'Station page', agent: 'claude' }]);
  const designerId = children[0]!.id;
  await ws.setState(designerId, 'done', 'Drew one screen');
  await ws.setDetail(designerId, { messages: [agent('d2', { text: 'Drew the station page, light and dark.' })], files: [], agentOutput: '', agentSessionId: 'demo-feed-designer' });
  const dir = shotsDir(designerId);
  mkdirSync(dir, { recursive: true });
  const shots: DesignShot[] = SHOTS.map((scheme) => {
    const to = join(dir, `station-${scheme.toLowerCase()}.png`);
    const from = preview(`card-${scheme}.png`);
    if (existsSync(from)) copyFileSync(from, to);
    return { name: `station-${scheme.toLowerCase()}.png`, sessionId: designerId, kind: 'raw', ref: to };
  });
  const { drawings, pass } = passDrawings(shots, null);
  await suggestions.raise(DESIGN_HOLDER, designerId, { kind: DESIGN_KIND, designerId, title: 'Station page', agent: 'claude', designer: 'Design', model: 'Claude', starterId: DESIGN_HOLDER, live: null, spend: { pass: 41_200, total: 41_200 }, shots, drawings, pass });
  const at = Date.now() - 108 * MINUTE;
  for (const id of [DESIGN_HOLDER, designerId]) await db.updateSession(id, { updatedAt: at });
}

/** `paths`: each project's real folder, by project id (seed-demo.ts `makeStoryProjects`). */
export async function seedFeed(ws: Workspace, db: Persistence, paths: Readonly<Record<string, string>> = {}): Promise<void> {
  for (const [id, name] of [['app', 'Wayline'], ['api', 'Ledger'], ['docs', 'Orchard']] as const) await ws.addProject({ id, name, path: paths[id] ?? `~/Code/${id}`, isGit: true });
  const now = Date.now();
  for (const scene of SCENES) {
    await addScene(ws, scene);
    await db.updateSession(scene.id, { updatedAt: now - scene.ago * MINUTE });
  }
  const together = await addTogether(ws);
  for (const [i, id] of together.entries()) await db.updateSession(id, { updatedAt: now - (49 - i) * MINUTE });
  for (const [i, title] of RUNNING.entries()) await ws.addSession({ id: `feed-running-${i}`, title, agent: 'claude', startedIn: 'docs', landedIn: 'docs', state: 'running', note: 'Working' });
  await ws.seen.markUnread([...SCENES.filter((s) => s.state === 'done').map((s) => s.id), ...together]);
  const tabs: Tab[] = [];
  await ws.setUiState(JSON.stringify({ tabs: { tabs, activeId: null }, remembered: null, sidebar: sanitizeSidebar({}) }));
}

/** One that asks before it starts a session in another project (Kestrel's own card). */
const DELEGATES = { title: 'Rider handbook', project: 'app', prompt: 'Check the handbook against the new fares. /delegate Orchard' };

/** The sessions that ask, started when the server is up: once each, and asked again where a restart ended the last asking. */
export async function askFeedCards(runtime: Pick<SessionRuntime, 'start' | 'reply'>, ws: Workspace): Promise<void> {
  for (const ask of [...FEED_ASKS, DELEGATES]) {
    const held = (await ws.state()).sessions.find((s) => s.title === ask.title);
    if (held?.state === 'interrupted') await runtime.reply(held.id, ask.prompt);
    if (held) continue;
    const { id } = await runtime.start({ agent: 'claude', projectId: ask.project, prompt: ask.prompt });
    await ws.renameSession(id, ask.title);
  }
}
