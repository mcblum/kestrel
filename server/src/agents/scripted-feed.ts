// SCRIPTED: what the stand-in asks in the feed's demo scene (feed/seed-feed.ts): "/ask permission", "/ask question",
// "/ask questions" and "/ask plan" each say why and raise that card, so every answer a post of Kestrel Feed gives can be
// tried the whole way: the card is answered, the turn goes on, and what was typed comes back in the reply.
//
// It also stands in for the scene's factory (feed/seed-feed-reviews.ts): a stage
// told "/plancard" reports a plan on its card, and a foreman asks which workflow takes a request before it starts one.
import type { ForemanRouteArgs, InputAnswer, InputRequest } from '@kestrel/agent-contract';

const PLAN = `# Keep the last map available during updates

A failed download currently leaves riders with a blank map. I propose keeping both versions until the new one passes validation. Peak storage rises by 84 MB.

1. Measure free space before downloading. Skip the update below 100 MB and explain why.
2. Write the new map to a temporary file alongside the active one. Leave the current route visible.
3. Check the file against the signed manifest and open a sample route. Discard partial downloads on failure.
4. Switch the active file in one transaction. Keep the previous version until the first successful launch.
5. Test interrupted downloads, low storage, and restarting during the swap on both mobile platforms.
6. Open a draft pull request with test evidence. Stop before release.

## What stays the same

- The download schedule and its Wi-Fi rule
- The map format, so an older app still reads it
- Saved routes, which never depended on the map file

## How it is checked

Each step has a test that stops the update halfway and opens the app again.`;

interface FeedAsk {
  name: string;
  title: string;
  project: string;
  prompt: string;
  /** What the agent says before it asks; none for one that only asks. */
  says?: string;
  request: Omit<InputRequest, 'id'>;
}

export const FEED_ASKS: readonly FeedAsk[] = [
  {
    name: 'permission', title: 'Cleanup rehearsal', project: 'api', prompt: 'Rehearse the invoice cleanup on staging. /ask permission',
    says: 'The import test needs an empty table. This permanently removes 18,420 rows from staging. The 06:00 snapshot misses 37 rows. I haven’t tested a restore.',
    request: { kind: 'approval', tool: 'Bash', title: 'Drop the staging copy of last month’s invoices?', detail: 'psql --dbname=ledger_staging --command="DROP TABLE invoices_march;"', options: [{ id: 'allow', label: 'Allow once', role: 'allow' }, { id: 'deny', label: 'Deny', role: 'deny' }] },
  },
  {
    name: 'question', title: 'Mail preferences', project: 'docs', prompt: 'Set up the weekly digest. /ask question',
    says: 'Of 860 subscribers, 214 opted into product updates. Nobody has explicitly asked for a weekly email. I recommend inviting those 214 to opt in.',
    request: { kind: 'question', tool: 'AskUserQuestion', title: 'Digest', detail: '', options: [], questions: [{ question: 'Who should get the new weekly digest?', header: 'Audience', options: [{ label: 'Invite the 214 subscribers to opt in' }, { label: 'Offer sign-up in the app only' }, { label: 'Keep the digest internal for now' }] }] },
  },
  {
    name: 'questions', title: 'Release checks', project: 'app', prompt: 'Decide how the next version goes out. /ask questions',
    request: { kind: 'question', tool: 'AskUserQuestion', title: 'Two questions', detail: '', options: [], questions: [
      { question: 'Which checks should gate the rollout?', header: 'Checks', multi: true, options: [{ label: 'Route suite', description: '212 tests, about two minutes.' }, { label: 'Load test', description: 'Replays Tuesday’s traffic on staging.' }] },
      { question: 'Who signs off?', header: 'Owner', options: [{ label: 'You', description: 'You read the diff.' }, { label: 'On-call', description: 'They get a review request.' }] },
    ] },
  },
  {
    name: 'plan', title: 'Offline maps', project: 'app', prompt: 'Riders lose the map when an update fails. Plan a fix. /ask plan',
    request: { kind: 'approval', tool: 'ExitPlanMode', title: 'Plan ready', detail: PLAN, markdown: true, options: [{ id: 'approve', label: 'Approve plan', role: 'allow' }, { id: 'deny', label: 'Keep planning', role: 'deny' }] },
  },
];

export const feedAskIn = (text: string): FeedAsk | undefined => {
  const name = /\/ask\s+([a-z]+)/.exec(text)?.[1];
  return FEED_ASKS.find((a) => a.name === name);
};

/** What the stand-in says once answered: the answer it got, so it can be read in the conversation. */
export function feedAskAnswered(ask: FeedAsk, answer: InputAnswer): string {
  const picked = ask.request.options.find((o) => o.id === answer.optionId)?.label;
  const got = [picked, answer.text, ...Object.values(answer.answers ?? {})].filter(Boolean);
  return `You answered: ${[...new Set(got)].join(' · ') || 'cancelled'}. I will carry on with that.`;
}

/** The scene's factory: its name and its two workflows. */
export const FEED_FACTORY = { name: 'Transit Operations', notice: 'Publish a notice', maintenance: 'Infrastructure maintenance' } as const;
/** The repository the scene's Ledger project says it is; nothing answers there. */
export const FEED_REPOSITORY = 'git.example.invalid/sample/ledger';

/** The card a stage told "/plancard" reports; undefined for every other stage. */
export const stagePlanCard = (text: string): Record<string, unknown> | undefined => (text.includes('/plancard') ? {
  summary: 'Rotate the logs on both export hosts. The exports keep running.',
  targets: [['export-a', 'rotate', 'would rotate 3 files'], ['export-b', 'rotate', 'would rotate 2 files']],
  plan: `sha256:${'a'.repeat(64)}`,
  recovery: [{ label: 'Rotated logs are kept for 7 days' }],
} : undefined);

/** What a foreman does with its turn: it asks first, and starts the notice once answered. Null when it is not one. */
export function foremanTurn(text: string): ForemanRouteArgs | null {
  if (text.startsWith('[Kestrel] Something came into the factory')) return { action: 'ask', question: 'Should riders hear about this now, or is it maintenance first?' };
  if (text.startsWith('[Kestrel] You asked the user')) return { action: 'start', starts: [{ project: FEED_REPOSITORY, workflow: FEED_FACTORY.notice }] };
  return null;
}
