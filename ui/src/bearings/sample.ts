import { DEFAULT_COLOURS, sessionColour, type PaletteColour } from '@kestrel/server/colours';

export interface Project {
  name: string;
  colour: PaletteColour;
}
export interface Moment {
  id: string;
  thread?: string;
  kind: 'decision' | 'change' | 'deferred';
  text: string;
  quote: string;
  session: string;
  sessionTitle: string;
  project: Project;
  at: number;
  ref: { from: string; at: string };
  mine?: boolean;
  resolves?: string;
  source?: 'waiting' | 'nearest' | 'archived' | 'imported';
}
export interface Claim {
  text: string;
  cites: string[];
  inferred?: boolean;
}
export interface Thread {
  id: string;
  title: string;
  leftOff: string;
  claims?: Claim[];
  touched?: boolean;
  note?: string;
  done?: boolean;
  into?: string;
}
const colours = { ...DEFAULT_COLOURS, projects: { Kestrel: 'indigo', Website: 'teal' } } as const;
function project(name: keyof typeof colours.projects): Project {
  return { name, colour: sessionColour(colours, { filing: { projectId: name } })! };
}
const release = project('Kestrel');
const website = project('Website');
export const now = Date.UTC(2026, 10, 30, 16);
export const switchedOn = now - 4 * 86400000;
export const lastVisit = now - 3 * 86400000;
const titles = [
  ['0.0.35 release announcement', 'The copy is ready. The new screenshot can follow publication.'],
  ['Offline search', 'Index older imports once the reader is idle.'],
  ['Keyboard navigation', 'The next pass covers where focus goes after closing a tab.'],
  ['Shorter setup guide', 'The first-run instructions fit on one page.'],
  ['Search imported sessions', 'Imported conversations now appear in search.'],
  ['Release checklist', 'The desktop build has passed the smoke test.'],
  ['Account invitations', 'The invite email includes the workspace name.'],
  ['Print the handbook', 'The print layout keeps captions with their figures.'],
  ['Restore closed tabs', 'Tab order survives reopening the window.'],
  ['Navigation labels', 'The shorter labels fit at compact widths.'],
  ['Download history', 'Past releases are listed by date.'],
  ['Retire the old landing page', 'The redirect is live.'],
  ['Website launch copy', 'The announcement uses the approved headline.'],
  ['Billing receipt links', 'Receipts now open from the account page.'],
  ['Footer links', 'The footer links to support.'],
  ['Image captions', 'Captions use sentence case.'],
  ['Archive dates', 'Dates include the year.'],
  ['Help index', 'Help topics use shorter titles.'],
  ['Print margins', 'The handbook prints with wider margins.'],
  ['Contact details', 'The contact page lists the new address.'],
];
export const threads: Thread[] = titles.map(([title, leftOff], i) => ({
  id: 'thread-' + (i + 1),
  title: title!,
  leftOff: leftOff!,
  touched: i >= 7 && i <= 11,
  done: i === 11 || i === 19,
  into: i === 12 ? 'thread-1' : undefined,
  note: i === 0 ? 'Keep the website wording in step with the release notes.' : undefined,
}));
export const clearThreadIds = new Set(threads.slice(13).map((t) => t.id));

function moment(i: number, text: string, project: Project, thread?: string, kind: Moment['kind'] = 'change'): Moment {
  const session = project === release ? 'release-notes' : 'website-edits';
  return {
    id: session + ':reply-' + i + ':0',
    session,
    sessionTitle: project === release ? 'Prepare the release notes' : 'Edit the website',
    thread,
    kind,
    text,
    quote: text,
    project,
    at: lastVisit - (i + 1) * 1200000,
    ref: { from: 'question-' + i, at: 'reply-' + i },
  };
}
export const moments: Moment[] = [
  { ...moment(0, 'Publish the website copy with the release notes.', website, 'thread-13', 'decision'), mine: true },
  moment(1, 'The release notes use the approved headline.', release, 'thread-1'),
  { ...moment(2, 'The screenshot is still outstanding.', website, 'thread-1', 'deferred'), at: now - 6 * 86400000 },
  ...threads.slice(1, 12).map((t, i) => ({
    ...moment(i + 3, t.leftOff, i % 2 ? release : website, t.id, i === 1 ? 'deferred' : 'change'),
    ...(i === 1 ? { session: 'keyboard', sessionTitle: 'Keyboard navigation', at: now - 3600000 } : {}),
    ...(t.id === 'thread-7' ? { at: now - 7200000 } : {}),
  })),
  ...threads
    .slice(3, 7)
    .map((t, i) => ({
      ...moment(
        40 + i,
        ['Use one page for setup.', 'Include imported sessions in search.', 'Publish after the smoke test.', 'Name the workspace in each invitation.'][i]!,
        i === 3 ? website : release,
        t.id,
        'decision',
      ),
      ...(i === 3 ? { at: now - 86400000 } : {}),
    })),
  ...threads.slice(13).map((t, i) => moment(50 + i, t.leftOff, website, t.id)),
  moment(79, 'Show the print layout in the guide.', website, undefined, 'deferred'),
  moment(80, 'Add a printable keyboard shortcut guide.', website, undefined, 'deferred'),
  ...[
    'The receipt template includes the invoice number.',
    'The help page points to keyboard shortcuts.',
    'The old installer remains available.',
    'The guide includes a second example.',
    'The search box keeps its last query.',
    'The logo export includes a square crop.',
    'The changelog lists desktop fixes first.',
    'The caption uses sentence case.',
    'The table includes a date column.',
    'The footer uses the shorter name.',
    'The export includes hidden columns.',
    'The preview opens in a new tab.',
  ].map((s, i) => moment(i + 14, s, i % 2 ? release : website)),
];
const invitationClaim = {
  text: 'The team decided to name the workspace in each invitation, and the invite email now does.',
  cites: ['website-edits:reply-43:0', 'release-notes:reply-8:0'],
};
threads.find((t) => t.id === 'thread-7')!.claims = [invitationClaim];
export const claims: Claim[] = [
  invitationClaim,
  { text: 'The announcement and release notes use the same headline.', cites: [moments[1]!.id] },
  { text: 'The two pages appear ready to publish together.', cites: [moments[0]!.id], inferred: true },
];
export const statuses: Record<string, string> = {
  'Daily limit': 'Paused until tomorrow: 200 of 200 asks used. 14 sessions wait.',
  'Plan limit': 'Paused while the plan is over 80% used.',
  'Other lead': 'Bearings is read on Mac mini.',
  'Lead away': 'Bearings is read on Mac mini, which was last here 2 days ago.',
  'No lead': 'No computer is set to read Bearings.',
  'Agent unavailable': 'Bearings reads nothing. The only agent on this computer needs to sign in.',
};
export const sourceOptions = ['Available', 'Waiting for copy', 'Nearest message', 'Archived', 'Imported'] as const;
export const sources: Moment['source'][] = [undefined, 'waiting', 'nearest', 'archived', 'imported'];
export const computers = ['This computer', 'Mac mini'];
export const limits = [
  ['Asks a day', 200, 1, 2000],
  ['Hold back at this share of the plan (%)', 80, 1, 100],
  ['Quiet minutes before a session is read', 5, 1, 120],
  ['Characters an ask', 60000, 1000, 200000],
  ['Moments an ask', 12, 1, 100],
  ['Moments a session', 300, 1, 2000],
  ['Open threads', 500, 1, 5000],
  ['Threads a page', 10, 1, 100],
] as const;
export const history = [
  [7, 23, 40, 4],
  [30, 82, 145, 9],
  [90, 201, 370, 18],
  [0, 350, 610, 24],
] as const;
export const usage = [
  { period: 'Today', asks: [8, 3, 2], input: [16000, 7500, null], output: [1200, 310, null], bought: [6, 18, 3] },
  { period: 'Last 7 days', asks: [46, 19, 12], input: [94200, 43000, null], output: [8700, 1900, null], bought: [36, 109, 12] },
  { period: 'Last 30 days', asks: [161, 69, 38], input: [347000, 152000, null], output: [27000, 6200, null], bought: [130, 407, 42] },
];

export const conversation = {
  question: 'Where did we leave this?',
  onward: 'Thanks. Keep that for the next pass.',
  nearest: 'I will check the wording once the page is ready.',
};
export const presets = ['Automatic', 'Everyday coding', 'Design'];
export const recentRun = { waiting: 14, last: '20 minutes ago', agent: 'Claude', reason: 'Sign in to continue.' };

export interface Jot {
  id: string;
  text: string;
  at: number;
  project?: Project;
  thread?: string;
}
export const projects = [release, website];
export const jots: Jot[] = [
  { id: 'footer', text: 'Try a darker footer.', project: website, at: now - 1800000 },
  { id: 'shortcut', text: 'Keep a shortcut for the last open tab.', at: now - 7200000 },
];
