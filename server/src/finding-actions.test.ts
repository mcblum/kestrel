// The order of a finding's answer and fix: saved on the card first, then relayed, once per finding of one card.
import { describe, expect, it } from 'vitest';
import { FindingActions, type FindingActionsHost } from './finding-actions.ts';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { openCardsOf, recoverFindingRelays } from '@kestrel/agent-contract/shared/open-cards';
import type { Finding } from '@kestrel/agent-contract/shared/findings';
import type { RoundFindings } from '@kestrel/agent-contract/shared/round-findings';

const finding = (id: string, extra: Partial<Finding> = {}): Finding => ({ id, brief: `Finding ${id}.`, priority: 'high', blocking: true, refs: [], ...extra });

const round = (reviewerId: string, findings: Finding[]): RoundFindings => ({
  reviewer: reviewerId, reviewerId, round: 1, rounds: 2, verdict: 'findings', summary: 'Things.', findings, final: true,
});

/** A conversation held as the runtime holds it: a card shown again replaces the one with its id. */
function conversation(cards: Record<string, RoundFindings>, send?: (text: string) => Promise<unknown>) {
  let messages: ChatMessage[] = Object.entries(cards).map(([id, roundFindings]) => ({ id, author: 'agent', time: '', text: '', roundFindings }));
  const sent: { text: string; answered: (string | undefined)[] }[] = [];
  const cardOf = (id: string) => messages.find((m) => m.id === id)?.roundFindings;
  const host: FindingActionsHost = {
    messages: () => messages,
    showCard: (_session, card) => {
      messages = messages.map((m) => (m.id === card.id ? { ...m, ...(card.roundFindings ? { roundFindings: card.roundFindings } : {}) } : m));
    },
    send: async (_session, text) => {
      // What the card says at the moment the message goes: the answer must be there already.
      sent.push({ text, answered: Object.keys(cards).flatMap((id) => cardOf(id)!.findings.map((f) => f.answer)) });
      await (send?.(text) ?? Promise.resolve());
    },
  };
  return { host, sent, cardOf, messages: () => messages };
}

describe('answering a finding', () => {
  it('saves the answer on the card before the message goes', async () => {
    const c = conversation({ card: round('astra', [finding('f1', { question: 'Archive them?' })]) });
    const actions = new FindingActions(c.host);
    await actions.act('s', 'card', 'f1', 'answer', ' Yes. ');
    expect(c.sent).toHaveLength(1);
    expect(c.sent[0]!.answered).toEqual(['Yes.']);
    expect(c.cardOf('card')!.findings[0]!.answer).toBe('Yes.');
  });

  it('reopens only the interrupted answer and preserves completed answers', async () => {
    const c = conversation({ card: round('reviewer', [
      finding('f1', { question: 'Keep it?' }),
      finding('f2', { question: 'Archive it?', answer: 'Already relayed.' }),
    ]) }, () => new Promise(() => {}));
    void new FindingActions(c.host).act('s', 'card', 'f1', 'answer', 'Yes.');
    const recovered = recoverFindingRelays(c.messages())[0]!.roundFindings!;
    expect(recovered.findings[0]?.answer).toBeUndefined();
    expect(recovered.findings[0]?.pendingRelay).toBeUndefined();
    expect(recovered.findings[1]?.answer).toBe('Already relayed.');
    const restarted = conversation({ card: recovered });
    await new FindingActions(restarted.host).act('s', 'card', 'f1', 'answer', 'Yes.');
    expect(restarted.sent).toHaveLength(1);
    expect(restarted.cardOf('card')!.findings[0]?.pendingRelay).toBeUndefined();
  });

  it('relays two answers given at the same moment once, and refuses the second', async () => {
    let release!: () => void;
    const c = conversation({ card: round('astra', [finding('f1', { question: 'Archive them?' })]) }, () => new Promise<void>((resolve) => { release = resolve; }));
    const actions = new FindingActions(c.host);
    const first = actions.act('s', 'card', 'f1', 'answer', 'Yes.');
    await expect(actions.act('s', 'card', 'f1', 'answer', 'No.')).rejects.toThrow('That is being sent.');
    release();
    await first;
    await expect(actions.act('s', 'card', 'f1', 'answer', 'No.')).rejects.toThrow('answered already');
    expect(c.sent).toHaveLength(1);
    expect(c.cardOf('card')!.findings[0]!.answer).toBe('Yes.');
  });

  it('keeps an answer over a restart: a new instance on the stored card refuses to send it again', async () => {
    const c = conversation({ card: round('astra', [finding('f1', { question: 'Archive them?' })]) });
    await new FindingActions(c.host).act('s', 'card', 'f1', 'answer', 'Yes.');
    const after = new FindingActions(c.host);
    await expect(after.act('s', 'card', 'f1', 'answer', 'Yes.')).rejects.toThrow('answered already');
    await expect(after.fix('s', 'card', [], { f1: 'Again.' })).rejects.toThrow('no longer open');
    expect(c.sent).toHaveLength(1);
  });

  it('puts the card back when the message cannot go, so it can be answered again', async () => {
    let refuse = true;
    const c = conversation({ card: round('astra', [finding('f1', { question: 'Archive them?' })]) }, async () => {
      if (refuse) throw new Error('The session is gone.');
    });
    const actions = new FindingActions(c.host);
    await expect(actions.act('s', 'card', 'f1', 'answer', 'Yes.')).rejects.toThrow('The session is gone.');
    expect(c.cardOf('card')!.findings[0]!.answer).toBeUndefined();
    refuse = false;
    await actions.act('s', 'card', 'f1', 'answer', 'Yes.');
    expect(c.cardOf('card')!.findings[0]!.answer).toBe('Yes.');
  });
});

describe('two reviewers', () => {
  it('knows a finding by its card: f1 of one reviewer never blocks or stands in for f1 of another', async () => {
    let release!: () => void;
    const c = conversation({
      astra: round('astra', [finding('f1', { question: 'Archive them?' })]),
      sol: round('sol', [finding('f1', { question: 'Rename it?' })]),
    }, () => new Promise<void>((resolve) => { release = resolve; }));
    const actions = new FindingActions(c.host);
    const first = actions.act('s', 'astra', 'f1', 'answer', 'Archive.');
    const releaseFirst = release;
    const second = actions.act('s', 'sol', 'f1', 'answer', 'Rename.');
    releaseFirst();
    release();
    await Promise.all([first, second]);
    expect(c.cardOf('astra')!.findings[0]!.answer).toBe('Archive.');
    expect(c.cardOf('sol')!.findings[0]!.answer).toBe('Rename.');
    expect(c.sent).toHaveLength(2);
  });
});

describe('asking for a fix', () => {
  it('marks the fix as asked for before it goes, and once only', async () => {
    const c = conversation({ card: round('astra', [finding('f1'), finding('f2')]) });
    const actions = new FindingActions(c.host);
    await actions.fix('s', 'card', ['f1']);
    expect(c.cardOf('card')!.findings.map((f) => !!f.fixAsked)).toEqual([true, false]);
    await expect(actions.act('s', 'card', 'f1', 'fix')).rejects.toThrow('asked for already');
    expect(c.sent).toHaveLength(1);
  });

  it('keeps what a legacy card already holds: an earlier answer and fix stay as they were', async () => {
    const c = conversation({ card: round('astra', [finding('f1', { question: 'Q?', answer: 'Old answer.', fixAsked: true }), finding('f2')]) });
    const actions = new FindingActions(c.host);
    await actions.act('s', 'card', 'f2', 'dismiss');
    expect(c.cardOf('card')!.findings[0]).toMatchObject({ answer: 'Old answer.', fixAsked: true });
    expect(c.cardOf('card')!.findings[1]!.dismissed).toBe(true);
    expect(c.sent).toHaveLength(0);
  });
});

it('deduplicates accepted comments by round across restarts while allowing new feedback and another review', async () => {
  const first = conversation({ a: round('r1', [finding('f1'), finding('f2')]) });
  await new FindingActions(first.host).fix('s', 'a', [], {}, { f1: 'Keep it.' });
  const after = conversation({ a: JSON.parse(JSON.stringify(first.cardOf('a'))), b: round('r2', [finding('f1')]) });
  const actions = new FindingActions(after.host);
  await expect(actions.fix('s', 'a', [], {}, { f1: ' Keep it. ' })).rejects.toThrow(/already/);
  await actions.fix('s', 'a', ['f2'], {}, { f1: 'Keep it.' });
  expect(after.sent[0]?.text).not.toContain('Keep it.');
  await actions.fix('s', 'a', [], {}, { f1: 'New feedback.' });
  await actions.fix('s', 'b', [], {}, { f1: 'Keep it.' });
  expect(after.sent).toHaveLength(3);
});

it('leaves the whole submission retryable if the child refused it', async () => {
  let refuse = true;
  const c = conversation({ a: round('r', [finding('f1')]) }, async () => {
    if (refuse) throw Error('No child');
  });
  const submit = () => new FindingActions(c.host).fix('s', 'a', ['f1'], {}, { f1: 'Please check.' });
  await expect(submit()).rejects.toThrow('No child');
  expect(c.cardOf('a')?.submitted).toBeUndefined();
  refuse = false;
  await submit();
  expect(c.sent[1]?.text).toContain('Please check.');
  expect(c.cardOf('a')?.findings[0]?.fixAsked).toBe(true);
});

describe('Cancel review on optional findings', () => {
  it('closes the card at its owner, so it is no longer an open card anywhere, and sends nothing', async () => {
    const c = conversation({ card: round('astra', [finding('f1')]) });
    const persisted: string[] = [];
    const actions = new FindingActions({ ...c.host, persist: async (id) => void persisted.push(id) });
    expect(openCardsOf(c.messages())?.reviews).toEqual([{ reviewerId: 'astra', cardId: 'card' }]);
    await actions.close('s', 'card');
    expect(c.cardOf('card')).toMatchObject({ closed: true, findings: [{ id: 'f1' }] });
    expect(c.cardOf('card')!.findings[0]!.dismissed).toBeUndefined();
    expect(openCardsOf(c.messages())).toBeUndefined();
    expect(c.sent).toEqual([]);
    expect(persisted).toEqual(['s']);
    // Again changes nothing; a finding action on it later keeps it closed.
    await actions.close('s', 'card');
    await actions.act('s', 'card', 'f1', 'dismiss');
    expect(c.cardOf('card')!.closed).toBe(true);
  });

  it('is the card’s action, never a finding’s, and refuses a card whose review waits on its decision', async () => {
    const c = conversation({ card: round('astra', [finding('f1')]) });
    const actions = new FindingActions(c.host);
    await expect(actions.act('s', 'card', 'f1', 'close')).rejects.toThrow('names the card only');
    await expect(actions.close('s', 'missing')).rejects.toThrow('no such review card');
    const decided = conversation({ card: round('astra', [finding('f1')]) });
    const withEnd = { ...decided.host, messages: () => [...decided.messages(), { id: 'end', author: 'agent' as const, time: '', text: '', reviewEnd: { reviewer: 'astra', reviewerId: 'astra', rounds: 1, card: 'card', state: 'open' as const } }] };
    await expect(new FindingActions(withEnd).close('s', 'card')).rejects.toThrow('waits on its decision');
  });
});
