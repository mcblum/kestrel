// What the user says about the findings on a sub-session's review card, kept for the session that started it.
import { describe, expect, it, vi } from 'vitest';
import { until } from '../test-agent.ts';
import { reviewsOfSessions, ledWorld } from './review-test-support.ts';

reviewsOfSessions();

describe('what the user says about findings in a sub-session', () => {
  const CARD = 'round-feedback';
  const findings = [{ id: 'f1', brief: 'Divides by zero.', priority: 'high' as const, blocking: true, refs: [], question: 'Can it be empty?' }, { id: 'f2', brief: 'Logs too much.', priority: 'low' as const, blocking: false, refs: [] }];
  const withCard = async () => {
    const w = await ledWorld();
    w.runtime.showCard(w.sub.id, { type: 'card', id: CARD, roundFindings: { round: 1, rounds: 2, reviewer: 'Codex', verdict: 'findings', findings } as never });
    return w;
  };
  const recorded = async (w: Awaited<ReturnType<typeof ledWorld>>) => ((await w.workspace.storedDetail(w.lead.id))?.recordedReports ?? []).join('\n');

  it('is kept for the session that started it, in the user’s words, without giving it a turn; its next turn has it', async () => {
    const w = await withCard();
    const turns = w.told.length;
    await w.runtime.findingActions.fix(w.sub.id, CARD, ['f2'], { f1: 'Yes, on a first visit.' }, { f2: 'Keep the error line.' });
    await until(async () => (await recorded(w)).includes('Keep the error line.'), 'the lead is told');
    expect(await recorded(w)).toContain(`The user gave feedback on review findings in “Build the page” (${w.sub.id})`);
    expect(await recorded(w)).toContain('Yes, on a first visit.');
    expect(w.told.slice(turns).filter((t) => t.includes('Keep the error line.'))).toEqual([]);
    await w.runtime.idle(w.lead.id);
    await w.runtime.reply(w.lead.id, 'What did I say?');
    await until(() => w.told.some((t) => t.includes('What did I say?') && t.includes('Keep the error line.')), 'the lead’s next turn has it');
  });

  it('is kept for an archived parent, which has it on its next turn once restored', async () => {
    const w = await withCard();
    await w.runtime.idle(w.lead.id);
    await w.workspace.setArchived('session', w.lead.id, true);
    // News that would wake it: an archived session is given no turn, and nothing is said to be told that is not kept.
    expect(await w.runtime.delegation.tellFeedback(w.lead.id, w.sub.id, 'Yes, on a first visit.', true, w.sub.id)).toBeNull();
    expect(await recorded(w)).toContain('Yes, on a first visit.');
    expect(await w.runtime.delegation.tellFeedback('gone', w.sub.id, 'x', true, w.sub.id)).toBe('it has no conversation any more.');
    await w.workspace.setArchived('session', w.lead.id, false);
    await w.runtime.reply(w.lead.id, 'What did I say?');
    await until(() => w.told.some((t) => t.includes('What did I say?') && t.includes('Yes, on a first visit.')), 'the restored lead has it');
  });

  it('on the card of a session restored without its parent still reaches that archived parent', async () => {
    const w = await withCard();
    await w.runtime.idle(w.lead.id);
    await w.workspace.setArchived('session', w.lead.id, true, { only: [] });
    expect((await w.workspace.state()).links.some((l) => l.childId === w.sub.id)).toBe(false);
    await w.runtime.findingActions.act(w.sub.id, CARD, 'f1', 'answer', 'Yes, on a first visit.');
    expect(await recorded(w)).toContain('Yes, on a first visit.');
  });

  it('keeps the same words given twice as two, and keeps nothing of a delivery that could not be stored', async () => {
    const w = await withCard();
    await w.runtime.idle(w.lead.id);
    const keep = () => w.runtime.keepFeedback(w.lead.id, w.sub.id, 'Yes.', false);
    const count = async () => ((await w.workspace.storedDetail(w.lead.id))?.recordedReports ?? []).filter((t) => t === 'Yes.').length;
    const failing = vi.spyOn(w.workspace, 'setDetail').mockRejectedValueOnce(new Error('disk full'));
    await expect(keep()).rejects.toThrow('disk full');
    failing.mockRestore();
    await keep();
    expect(await count()).toBe(1);
    await keep();
    expect(await count()).toBe(2);
  });

  it('about a session nobody started tells nobody', async () => {
    const w = await withCard();
    w.runtime.showCard(w.lead.id, { type: 'card', id: 'own', roundFindings: { round: 1, rounds: 2, reviewer: 'Codex', verdict: 'findings', findings } as never });
    await w.runtime.findingActions.act(w.lead.id, 'own', 'f1', 'answer', 'Never empty.');
    await w.runtime.idle(w.lead.id);
    expect(await recorded(w)).toBe('');
  });
});
