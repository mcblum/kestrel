// The design review scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=design-review; `pnpm demo --design-review`): the demo
// workspace with one open design card, three screens in light and dark, raised on "Redesign the tide journal" about its
// Design part: its second pass, one screen redrawn after a note (two versions), the others approved on the first. For trying the card and its full-screen view by hand. Sample data only: nothing is drawn or sent.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { DESIGN_KIND, passDrawings, type DesignShot } from '@kestrel/agent-contract/shared/design-review';
import type { Workspace } from './workspace.ts';
import type { Suggestions } from './suggestions/service.ts';

export const DESIGN_REVIEW_STARTER = 'design-review-starter';

const repoFile = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** Each screen's light and dark picture, from the checkout's own preview images; `first`, what it was on the first pass when it was redrawn. */
const SCREENS: readonly { name: string; light: string; dark: string; first?: { light: string; dark: string } }[] = [
  { name: 'north-beach', light: 'ui/src/preview/tides/0-Light.png', dark: 'ui/src/preview/tides/0-Dark.png' },
  { name: 'marina-pier', light: 'ui/src/preview/tides/1-Light.png', dark: 'ui/src/preview/tides/1-Dark.png', first: { light: 'design/issue-145/discuss-light.png', dark: 'design/issue-145/discuss-dark.png' } },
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
  const copied = (screen: { name: string }, scheme: 'light' | 'dark', path: string, folder: string): DesignShot => {
    mkdirSync(folder, { recursive: true });
    const to = join(folder, `${screen.name}-${scheme}.png`);
    const from = repoFile(path);
    if (existsSync(from)) copyFileSync(from, to);
    return { name: `${screen.name}-${scheme}.png`, sessionId: designerId, kind: 'raw', ref: to };
  };
  // The first pass: Marina Pier as it was before the note, the rest as they are now.
  const first: DesignShot[] = SCREENS.flatMap((screen) => (['light', 'dark'] as const).map((scheme) => copied(screen, scheme, screen.first?.[scheme] ?? screen[scheme], join(dir, 'pass-1'))));
  // The second pass hands over only what was redrawn; the screens approved before stay on the card as they were.
  const redrawn: DesignShot[] = SCREENS.filter((screen) => screen.first).flatMap((screen) => (['light', 'dark'] as const).map((scheme) => copied(screen, scheme, screen[scheme], dir)));
  // Each screen a drawing of the card, as a pass is raised (design-reviews.ts), so it is reviewed screen by screen. The card
  // on show is the second pass: North Beach and the station card approved on the first, Marina Pier sent back and redrawn.
  const opened = passDrawings(first, null);
  const [north, marina, card] = opened.drawings.map((d) => d.key);
  const { drawings, pass, shots } = passDrawings(redrawn, {
    drawings: opened.drawings, shots: first, pass: opened.pass,
    decisions: { [north!]: 'approved', [marina!]: { note: 'Put the next high tide first, larger than the rest.' }, [card!]: 'approved' },
  });
  await suggestions.raise(DESIGN_REVIEW_STARTER, designerId, {
    kind: DESIGN_KIND, designerId, title: 'Design: tide journal stations', agent: 'codex', designer: 'Design and Visual+',
    model: 'Codex · gpt-6.2-astra', starterId: DESIGN_REVIEW_STARTER, shots, live: null, spend: { pass: 184_200, total: 184_200 }, drawings, pass,
  });
}
