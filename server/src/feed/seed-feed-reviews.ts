// The feed scene's posts that have a review or a card of their own (seed-feed.ts): a review ended with findings, a
// design of several screens, a check of finished work, two pull requests that need the user (one with its card, one whose
// card the user turned off) and, from one factory, a gate, a factory card and its foreman's question. SAMPLE data. The
// factory's three are not written as cards: a run and an arrival are started, and the scripted agent takes them there
// (agents/scripted-feed.ts), so an answer goes the whole way.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatMessage, SessionState } from '@kestrel/agent-contract/core';
import { VERIFY_KIND, type DesignShot, type VerifyReport } from '@kestrel/agent-contract/reviews';
import { FEED_FACTORY, FEED_REPOSITORY } from '../agents/scripted-feed.ts';
import type { Persistence } from '../persistence/types.ts';
import { sampleLinksOn } from '../pull-requests/fake.ts';
import { checkoutReview } from '../seed-findings.ts';
import { makeStoryCheckout } from '../seed-demo.ts';
import { DESIGN_REVIEW_STARTER, seedDesignReview } from '../seed-design-review.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';

const MINUTE = 60_000;
const preview = (name: string) => fileURLToPath(new URL(`../../../ui/src/preview/tides/${name}`, import.meta.url));
const agent = (id: string, message: Partial<ChatMessage>): ChatMessage => ({ id, author: 'agent', time: '08:00', text: '', ...message });

interface Sample { id: string; title: string; project: string; state: SessionState; note: string; ask: string; said: ChatMessage[]; branch?: string }

/** One session with a conversation the scripted agent can go on with; one of a branch has a checkout on it. */
async function addSample(ws: Workspace, dataDir: string, s: Sample): Promise<void> {
  await ws.addSession({ id: s.id, title: s.title, agent: 'claude', startedIn: s.project, landedIn: s.project, state: s.state, note: s.note });
  if (s.branch) await ws.attachWorktree(s.id, { path: makeStoryCheckout(dataDir, s.id, s.project, s.branch), branch: s.branch });
  await ws.setDetail(s.id, { messages: [{ id: 'ask', author: 'you', time: '07:50', text: s.ask, turnEndedAt: Date.now() }, ...s.said], files: [], agentOutput: '', agentSessionId: `demo-${s.id}` });
}

const REQUESTS: readonly Sample[] = [
  { id: 'feed-request', title: 'Sign-in form', project: 'app', state: 'done', note: 'Finished', branch: 'feat/sign-in-polish', ask: 'Polish the sign-in form and open a pull request.', said: [agent('q1', { text: 'The form is ready for review.' })] },
  { id: 'feed-conflicts', title: 'Keyboard shortcuts', project: 'app', state: 'done', note: 'Finished', branch: 'feat/shortcuts', ask: 'Add shortcuts to the command palette.', said: [agent('k1', { text: 'The shortcuts are in a draft pull request.' })] },
];

/** The sessions written before the runtime is up. Resolves with nothing; their times are set like the other scenes'. */
export async function seedFeedReviews(ws: Workspace, db: Persistence, dataDir: string): Promise<void> {
  const reviewer = checkoutReview.reviewerId;
  await ws.addSession({ id: reviewer, title: 'Review checkout pricing', agent: 'claude', startedIn: 'api', landedIn: 'api', state: 'done', note: 'Review complete' });
  await ws.setDetail(reviewer, { messages: [agent('checkout-verdict', { text: checkoutReview.summary })], files: [], agentOutput: '' });
  await addSample(ws, dataDir, {
    id: 'feed-findings', title: 'Checkout price cache', project: 'api', state: 'attention', note: 'Needs you · Review findings', branch: 'feat/price-cache', ask: 'Cache the price lookups at checkout.',
    said: [
      agent('checkout-round', { roundFindings: checkoutReview }),
      agent('checkout-end', { reviewEnd: { reviewer: checkoutReview.reviewer, reviewerId: reviewer, rounds: 2, state: 'open', card: 'checkout-round' } }),
    ],
  });
  for (const request of REQUESTS) {
    await addSample(ws, dataDir, request);
    await ws.recordRequests(request.id, sampleLinksOn(request.branch!));
  }
  const now = Date.now();
  for (const [i, id] of [...REQUESTS.map((r) => r.id), 'feed-findings', reviewer].entries()) await db.updateSession(id, { updatedAt: now - (60 + i * 4) * MINUTE });
}

/** The design of several screens, and the check of finished work: cards Kestrel raises, so they need the runtime. */
export async function seedFeedCards(ws: Workspace, runtime: Pick<SessionRuntime, 'suggestions' | 'attachments' | 'gitPrefs'>): Promise<void> {
  const { suggestions } = runtime;
  const shotsDir = (id: string) => runtime.attachments.sessionDir(id);
  // The user turned the card about conflicts off, so that request is a post of its own (Settings → Git).
  await runtime.gitPrefs.setAttention({ reason: 'conflicts', card: 'never' });
  await seedDesignReview(ws, suggestions, shotsDir, 'docs');
  await ws.setState(DESIGN_REVIEW_STARTER, 'done', 'Finished');
  await ws.addSession({ id: 'feed-verify', title: 'Tide alerts', agent: 'claude', startedIn: 'app', landedIn: 'app', state: 'done', note: 'Finished' });
  await ws.setDetail('feed-verify', { messages: [agent('v1', { text: 'The alerts are built.' })], files: [], agentOutput: '', agentSessionId: 'demo-feed-verify' });
  const { children } = await ws.delegate('feed-verify', [{ projectId: 'app', brief: 'Try the tide alerts', title: 'Try the tide alerts', agent: 'claude' }]);
  const verifierId = children[0]!.id;
  await ws.setState(verifierId, 'done', 'Reported');
  await ws.setDetail(verifierId, { messages: [agent('v2', { text: 'Tried the alerts on a phone-sized window.' })], files: [], agentOutput: '' });
  const dir = shotsDir(verifierId);
  mkdirSync(dir, { recursive: true });
  const shot = (from: string, name: string): DesignShot => {
    const to = join(dir, name);
    if (existsSync(preview(from))) copyFileSync(preview(from), to);
    return { name, sessionId: verifierId, kind: 'raw', ref: to };
  };
  const report: VerifyReport = {
    verifierId, title: 'Try the tide alerts', agent: 'claude', verifier: 'Quality check', authorId: 'feed-verify', authorTitle: 'Tide alerts', starterId: 'feed-verify', limit: 3,
    rounds: [{
      round: 1, tokens: 18_400, at: Date.now(), summary: 'The alert arrives on time and opens the right station. Turning one off does not survive a restart.',
      claims: [
        { claim: 'An alert opens the station it is about', result: 'works', note: 'Opened three alerts from the lock screen.', shots: [shot('alert-Light.png', 'alert.png')] },
        { claim: 'A station’s alerts stay off after a restart', result: 'fails', note: 'Turned Marina Pier off, restarted, and it was on again.', shots: [shot('alert-settings-Light.png', 'alert-settings.png')] },
      ],
    }],
  };
  await suggestions.raise('feed-verify', verifierId, { kind: VERIFY_KIND, ...report });
}

const GATE_FLOW = {
  name: FEED_FACTORY.notice, stages: {
    approve: { name: 'Approve the notice', does: { gate: true }, prompt: 'Publish the notice about Sunday’s fare change?\n\nIt goes to every rider with a saved route.', to: [{ stage: 'end', when: 'Publish' }, { stage: 'rewrite', when: 'Rewrite it' }] },
    rewrite: { name: 'Rewrite the notice', does: { role: 'build' }, prompt: 'Rewrite the notice.', to: [{ stage: 'approve', when: 'Rewritten' }] },
  },
};

const list = (label: string) => ({ kind: 'list', label, required: true, maxItems: 20 });
const CARD_FLOW = {
  name: FEED_FACTORY.maintenance, start: 'inspect',
  cards: {
    plan: {
      title: 'Authorize maintenance', summary: 'A dry run, for approval before anything is applied.',
      slots: {
        summary: { kind: 'text', label: 'What changes', required: true, max: 2000 },
        targets: { kind: 'table', label: 'Dry-run targets', required: true, columns: ['Target', 'Action', 'Dry-run result'], maxItems: 200 },
        plan: { kind: 'digest', label: 'Plan digest', required: true },
        recovery: list('How it is undone'),
      },
      blocks: [{ type: 'text', from: 'summary' }, { type: 'fact', from: 'plan' }, { type: 'table', title: 'Dry-run targets', from: 'targets' }, { type: 'scope', title: 'How it is undone', from: 'recovery' }],
      plan: 'plan',
    },
  },
  stages: {
    inspect: { name: 'Dry run', does: { role: 'build' }, prompt: 'Dry-run the maintenance and report the plan card. /plancard', card: { template: 'plan' }, to: [{ stage: 'authorize', when: 'Plan ready for approval' }] },
    authorize: {
      name: 'Authorize', does: { gate: 'card' }, prompt: 'Authorize this maintenance plan?', card: { template: 'plan', from: 'inspect' },
      to: [
        { stage: 'rotate', when: 'Approve', decision: { role: 'approve' } },
        { stage: 'inspect', when: 'Revise', decision: { role: 'revise', note: 'required' } },
        { stage: 'end', when: 'Decline', decision: { role: 'decline', note: 'optional' } },
      ],
    },
    rotate: { name: 'Rotate the logs', does: { command: 'echo "Sample: nothing is rotated."' }, requires: 'authorize', to: [{ stage: 'end', when: 'Rotated', on: 'pass' }] },
  },
};

const LEADS = [
  { id: 'feed-gate', title: 'Sunday fare notice', ask: 'Tell riders about Sunday’s fare change.', flow: GATE_FLOW },
  { id: 'feed-card', title: 'Rotate export logs', ask: 'Rotate the logs on the export hosts.', flow: CARD_FLOW },
] as const;

/** One factory with two workflows: a run of each, led by a session, and one request its foreman asks about. */
export async function seedFeedFactory(runtime: SessionRuntime, ws: Workspace, dataDir: string): Promise<void> {
  await runtime.agentBook.setFactories(true);
  await runtime.agentBook.switch.whenRead();
  await runtime.whoDoesWhat.set({ presets: [{ id: 'sample', name: 'Sample', agent: 'claude', model: 'opus', effort: '', fast: false }], roles: { design: 'sample', build: 'sample', review: 'sample' }, reviewers: ['sample'], orchestrators: ['sample'], instruction: '' });
  const { id: factory } = await runtime.factories.create({ name: FEED_FACTORY.name, projects: [FEED_REPOSITORY] });
  for (const lead of LEADS) {
    const { id } = await runtime.workflows.save(null, lead.flow, factory);
    await addSample(ws, dataDir, { id: lead.id, title: lead.title, project: 'api', branch: lead.id, state: 'done', note: 'Finished', ask: lead.ask, said: [agent('r1', { text: 'I started the run.' })] });
    await runtime.workflowRunner.start(id, lead.id, lead.ask);
  }
  await runtime.foreman.fromYou(factory, { text: 'The Harbour line closes for track work next weekend.' });
}
