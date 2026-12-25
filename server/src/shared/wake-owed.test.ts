// Reports stored before Kestrel kept whether they should start a turn are known by their words, so each text a session is
// woken with is built here by what builds it: a changed wording fails.
import { describe, expect, it } from 'vitest';
import type { Session } from '@kestrel/agent-contract/core';
import { cannotStartTold } from '@kestrel/agent-contract/delegation';
import { requestOutcomeText } from '@kestrel/agent-contract/factories';
import { verifyAnsweredText, type VerifyRound } from '@kestrel/agent-contract/reviews';
import { designAnsweredText, handBackText, REDRAW_TEXT } from '@kestrel/factories';
import { cutOffNews, stepNews } from '@kestrel/settings';
import { removedWorkText, reportText } from '../delegation.ts';
import { askCutOffNews, lostRequestNews } from '../runtime/start-options.ts';
import { movedQuietly } from './session-move.ts';
import { moreOwed, owesWake } from './wake-owed.ts';

const child = { id: 'c-1', title: 'Fix "quoted" (it)' } as Session;
const report = { state: 'done' as const, detail: 'a question', said: 'All\ndone.', where: 'Shop', waitReason: 'its API' };
const roles = ['parent', 'asker', 'waiter'] as const;
const design = { title: 'Checkout', id: 'd-1' };
const verify = { title: 'Try it', verifierId: 'v-1', authorTitle: 'Build' };
const round = (...results: ('works' | 'fails')[]) => ({ round: 1, claims: results.map((result) => ({ claim: 'It opens', result, shots: [] })) }) as unknown as VerifyRound;
const card = { tool: 'delegate', title: 'Start "Part"?' } as Parameters<typeof cutOffNews>[0];

const waking: [string, string][] = [
  ...roles.flatMap((as): [string, string][] => [
    [`${as}, finished`, reportText(as, child, report)],
    [`${as}, needs attention`, reportText(as, child, { ...report, state: 'attention' })],
    [`${as}, stopped`, reportText(as, child, { ...report, stopped: { title: 'Lead', reason: 'not needed' } as never })],
  ]),
  ['asker of a review', reportText('asker', child, { ...report, reviewAsked: true, outcome: 'it passed.' })],
  ['cut off', askCutOffNews(child.title, child.id)],
  ['work the user removed', removedWorkText(child.title, child.id)],
  ['queued part that cannot start', cannotStartTold(child.title, child.id, 'No such project.')],
  ['guest handing back', handBackText({ title: child.title, id: child.id, runner: 'Codex', role: 'build' } as never, '', null, 'delegate')],
  ...(['approved', 'returned', 'cancelled'] as const).map((a): [string, string] => [`design ${a}`, designAnsweredText(a, design)]),
  ['verify accepted', verifyAnsweredText('accept', verify, round('works'))],
  ['verify sent, one', verifyAnsweredText('send', verify, round('fails'))],
  ['verify sent, two', verifyAnsweredText('send', verify, round('fails', 'fails'))],
  ['verify declined', verifyAnsweredText('decline', verify, round('fails'))],
  ...(['done', 'declined', 'failed'] as const).map((result): [string, string] => [`factory request ${result}`, requestOutcomeText('Shop', { result, summary: 'Said so.' } as never)]),
];

const quiet: [string, string][] = [
  ['moved', movedQuietly('Shop', '/w', 'main')],
  ['step declined', stepNews(card, { approved: false, refusal: null, result: null })],
  ['step cut off', cutOffNews(card)],
  ['request lost', lostRequestNews({ kind: 'question', title: 'The session "x"?', tool: undefined } as never)],
  ['redraw', REDRAW_TEXT],
  ['a report quoted in other news', `[Kestrel] Note:\n${reportText('parent', child, report)}`],
];

describe('news stored before whether it wakes was kept', () => {
  it.each(waking)('wakes: %s', (_name, text) => expect(owesWake({ inbox: [text] })).toBe(true));
  it.each(quiet)('goes along with the next turn: %s', (_name, text) => expect(owesWake({ inbox: [text] })).toBe(false));
  it('wakes for one with a card, whatever it says', () => expect(owesWake({ inbox: ['news', { text: 'x' }] })).toBe(true));
});

it('what was kept decides, and a workflow’s outcome is never taken for less', () => {
  expect(owesWake({ inbox: [{ text: 'x' }], wakeOwed: false })).toBe(false);
  expect(owesWake({ inbox: [], wakeOwed: true })).toBe(false);
  expect(owesWake({ inbox: ['news'], wakeOwed: 'workflow' })).toBe(true);
  expect([moreOwed('workflow', true), moreOwed(true, 'workflow'), moreOwed(false, true), moreOwed(false, false)]).toEqual(['workflow', 'workflow', true, false]);
});
