// The design review scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=design-review; `pnpm demo --design-review`): the demo
// workspace with one open design card, three screens in light and dark, raised on "Redesign the tide journal" about its
// Design part. For trying the card and its full-screen view by hand. Sample data only: nothing is drawn or sent.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { DESIGN_KIND, type DesignShot } from '@kestrel/agent-contract/shared/design-review';
import type { Workspace } from './workspace.ts';
import type { Suggestions } from './suggestions/service.ts';

export const DESIGN_REVIEW_STARTER = 'design-review-starter';

const repoFile = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** Each screen's light and dark picture, from the checkout's own preview images. */
const SCREENS: readonly { name: string; light: string; dark: string }[] = [
  { name: 'north-beach', light: 'ui/src/preview/tides/0-Light.png', dark: 'ui/src/preview/tides/0-Dark.png' },
  { name: 'marina-pier', light: 'ui/src/preview/tides/1-Light.png', dark: 'ui/src/preview/tides/1-Dark.png' },
  { name: 'station-card', light: 'design/issue-145/pending-light.png', dark: 'design/issue-145/pending-dark.png' },
];

const talk = (task: string, answer: string) => ({
  messages: [
    { author: 'you' as const, time: '09:10', text: task },
    { author: 'agent' as const, time: '09:34', text: answer },
  ],
  files: [],
  agentOutput: '',
});

/** `shotsDir` is the designer's attachments folder: the only place outside its folder the picture route serves from. */
export async function seedDesignReview(ws: Workspace, suggestions: Pick<Suggestions, 'raise'>, shotsDir: (sessionId: string) => string): Promise<void> {
  await ws.addSession({ id: DESIGN_REVIEW_STARTER, title: 'Redesign the tide journal', agent: 'claude', startedIn: 'platform', landedIn: 'platform', state: 'attention', note: 'Needs you · Look at the design' });
  // An agent conversation of its own, so it has a live record the card can be shown in (runtime/bring-up.ts).
  await ws.setDetail(DESIGN_REVIEW_STARTER, { ...talk('Redesign the tide journal’s station pages.', 'I asked Design for a pass; its screenshots are on the card below. Sample data for the design review demo.'), agentSessionId: 'demo-design-review' });
  const made = await ws.delegate(DESIGN_REVIEW_STARTER, [{ projectId: 'platform', brief: 'Draw the tide journal’s station pages', title: 'Design: tide journal stations', agent: 'codex' }]);
  const designerId = made.children[0]!.id;
  await ws.setState(designerId, 'done', 'Drew three screens');
  await ws.setDetail(designerId, talk('Draw the tide journal’s station pages.', 'Drew North Beach, Marina Pier and the station card, light and dark. Sample data for the design review demo.'));

  const dir = shotsDir(designerId);
  mkdirSync(dir, { recursive: true });
  const shots: DesignShot[] = [];
  for (const screen of SCREENS) {
    for (const scheme of ['light', 'dark'] as const) {
      const from = repoFile(screen[scheme]);
      const to = join(dir, `${screen.name}-${scheme}.png`);
      if (existsSync(from)) copyFileSync(from, to);
      shots.push({ name: `${screen.name}-${scheme}.png`, sessionId: designerId, kind: 'raw', ref: to });
    }
  }
  await suggestions.raise(DESIGN_REVIEW_STARTER, designerId, {
    kind: DESIGN_KIND, designerId, title: 'Design: tide journal stations', agent: 'codex', designer: 'Design and Visual+',
    model: 'Codex · gpt-6.2-astra', starterId: DESIGN_REVIEW_STARTER, shots, live: null, spend: { pass: 184_200, total: 184_200 },
  });
}
