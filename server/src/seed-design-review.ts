// The design review scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=design-review; `pnpm demo --design-review`): the demo
// workspace with one open design review raised on "Redesign the tide journal", of its two Design parts (one review per
// conversation, Matt 2026-12-21). The stations design is on its second pass, one screen redrawn after a note (two
// versions), the others approved on the first; the alerts design joined it with two new screens. For trying the card and
// its full-screen view by hand. Sample data only: nothing is drawn or sent.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { DESIGN_KIND, passDrawings, type DesignShot } from '@kestrel/agent-contract/reviews';
import { mergedPayload } from '@kestrel/agent-contract/reviews';
import type { Workspace } from './workspace.ts';
import type { Suggestions } from './suggestions/service.ts';

export const DESIGN_REVIEW_STARTER = 'design-review-starter';

const repoFile = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const tides = (name: string, scheme: 'Light' | 'Dark') => `ui/src/preview/tides/${name}-${scheme}.png`;
const pictures = (name: string) => ({ light: tides(name, 'Light'), dark: tides(name, 'Dark') });

/**
 * Each screen's light and dark picture: plain sample screens of the tide journal (ui/src/preview/tides, rendered from its
 * index.html), with no card drawn in them; `first`, what it was on the first pass when it was redrawn.
 */
const SCREENS: readonly { name: string; light: string; dark: string; first?: { light: string; dark: string } }[] = [
  { name: 'north-beach', ...pictures('0') },
  { name: 'marina-pier', ...pictures('pier-next'), first: pictures('1') },
  { name: 'station-card', ...pictures('card') },
];

/** The second design, which joined the review: two screens of its first pass. */
const ALERTS: readonly { name: string; light: string; dark: string }[] = [
  { name: 'tide-alert', ...pictures('alert') },
  { name: 'alert-settings', ...pictures('alert-settings') },
];

const talk = (task: string, answer: string) => ({
  messages: [
    { author: 'you' as const, time: '09:10', text: task },
    { author: 'agent' as const, time: '09:34', text: answer },
  ],
  files: [],
  agentOutput: '',
});

/** `shotsDir` is the designer's attachments folder: the only place outside its folder the picture route serves from. `projectId`: the scene's project it is in. */
export async function seedDesignReview(ws: Workspace, suggestions: Pick<Suggestions, 'raise'>, shotsDir: (sessionId: string) => string, projectId = 'platform'): Promise<void> {
  await ws.addSession({ id: DESIGN_REVIEW_STARTER, title: 'Redesign the tide journal', agent: 'claude', startedIn: projectId, landedIn: projectId, state: 'attention', note: 'Needs you · Look at the design' });
  // An agent conversation of its own, so it has a live record the card can be shown in (runtime/bring-up.ts).
  await ws.setDetail(DESIGN_REVIEW_STARTER, { ...talk('Redesign the tide journal’s station pages.', 'I asked Design for a pass; its screenshots are on the card below. Sample data for the design review demo.'), agentSessionId: 'demo-design-review' });
  const made = await ws.delegate(DESIGN_REVIEW_STARTER, [
    { projectId, brief: 'Draw the tide journal’s station pages', title: 'Design: tide journal stations', agent: 'codex' },
    { projectId, brief: 'Draw the tide journal’s alerts', title: 'Design: tide alerts', agent: 'claude' },
  ]);
  const designerId = made.children[0]!.id;
  const alertsId = made.children[1]!.id;
  await ws.setState(designerId, 'done', 'Drew three screens');
  await ws.setDetail(designerId, talk('Draw the tide journal’s station pages.', 'Drew North Beach, Marina Pier and the station card, light and dark. Sample data for the design review demo.'));
  await ws.setState(alertsId, 'done', 'Drew two screens');
  await ws.setDetail(alertsId, talk('Draw the tide journal’s alerts.', 'Drew the tide alert and its settings, light and dark. Sample data for the design review demo.'));

  const dir = shotsDir(designerId);
  const copied = (screen: { name: string }, scheme: 'light' | 'dark', path: string, folder: string, owner = designerId): DesignShot => {
    mkdirSync(folder, { recursive: true });
    const to = join(folder, `${screen.name}-${scheme}.png`);
    const from = repoFile(path);
    if (existsSync(from)) copyFileSync(from, to);
    return { name: `${screen.name}-${scheme}.png`, sessionId: owner, kind: 'raw', ref: to };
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
  // The alerts design joined the open review with its first pass, as a pass raised where a review is open joins it.
  const alertShots = ALERTS.flatMap((screen) => (['light', 'dark'] as const).map((scheme) => copied(screen, scheme, screen[scheme], shotsDir(alertsId), alertsId)));
  const alerts = passDrawings(alertShots, null);
  const review = mergedPayload([
    { part: { designerId, title: 'Design: tide journal stations', agent: 'codex', designer: 'Design and Visual+', model: 'Codex · gpt-6.2-astra', starterId: DESIGN_REVIEW_STARTER, live: null, spend: { pass: 184_200, total: 184_200 }, pass }, drawings, shots, decisions: {} },
    { part: { designerId: alertsId, title: 'Design: tide alerts', agent: 'claude', designer: 'Kestrel Design', model: 'Claude · opus', starterId: DESIGN_REVIEW_STARTER, live: null, spend: { pass: 61_400, total: 61_400 }, pass: alerts.pass }, drawings: alerts.drawings, shots: alerts.shots, decisions: {} },
  ]);
  await suggestions.raise(DESIGN_REVIEW_STARTER, designerId, { kind: DESIGN_KIND, ...review });
}
