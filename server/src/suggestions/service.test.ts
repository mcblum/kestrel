// The suggestion service's own steps, over a stand-in conversation (Matt, 2026-11-28: optimistic UI, and
// "x should always work on any card"): a press whose work carries on after the answer, what is left when
// that work fails, and the x, which is never refused and never waits behind a button pressed meanwhile.
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kestrel/agent-contract/core';
import { suggestionMessageId, suggestionsIn, type Suggestion } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import { memorySettings, SuggestionPrefs } from './prefs.ts';
import { SuggestionRegistry, type Pressed, type SuggestionKind } from './registry.ts';
import { moveInterruptedLine, movedNotice } from '../shared/session-move.ts';
import { moveKind } from './move-kind.ts';
import { INTERRUPTED_LINE, Suggestions } from './service.ts';

/** A promise and the hands that settle it. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

/** A kind whose buttons do what the test says: `press` per button, and the x's "not now". */
function slowKind(press: Record<string, () => Promise<Pressed>>): SuggestionKind {
  return {
    kind: 'slow',
    dismiss: 'later',
    async propose(_ctx, payload) {
      return { type: 'show', draft: { title: String(payload.title ?? 'Do it?'), payload: {}, buttons: [{ id: 'go', label: 'Go', primary: true }, { id: 'later', label: 'Not now' }] } };
    },
    press: (_ctx, _s, button) => (press[button] ?? (() => Promise.reject(new Error(`no button ${button}`))))(),
  };
}

function world(kind: SuggestionKind, stored: ChatMessage[] = []) {
  const conversations = new Map<string, ChatMessage[]>([['s1', stored]]);
  const logs: string[] = [];
  const host = {
    messages: async (id: string) => conversations.get(id) ?? null,
    show: (id: string, suggestion: Suggestion) => {
      const messages = conversations.get(id) ?? [];
      const msgId = suggestionMessageId(suggestion.id);
      const at = messages.findIndex((m) => m.id === msgId);
      const message: ChatMessage = { id: msgId, author: 'agent', time: '', text: '', suggestion };
      conversations.set(id, at >= 0 ? messages.map((m, i) => (i === at ? message : m)) : [...messages, message]);
    },
  };
  const workspace = { state: async () => ({ sessions: [] }) as never, tagSession: async () => [], untagSession: async () => [], tagSessionsUnder: async () => [], untagSessions: async () => undefined };
  const service = new Suggestions(host, { registry: new SuggestionRegistry([kind]), workspace, prefs: new SuggestionPrefs(memorySettings()), log: (line) => logs.push(line) });
  const card = (id: string) => suggestionsIn(conversations.get('s1') ?? []).find((s) => s.id === id)!;
  const raise = async (title = 'Do it?') => {
    await service.suggest('s1', { kind: kind.kind, title });
    return suggestionsIn(conversations.get('s1')!).at(-1)!;
  };
  return { service, logs, card, raise, messages: () => conversations.get('s1') ?? [] };
}

describe('a press whose work carries on after the answer', () => {
  it('answers at once with the in-progress line, then leaves what the work did', async () => {
    const work = deferred<string>();
    const w = world(slowKind({ go: async () => ({ state: 'answered', line: 'Moving to Docs…', after: { run: () => work.promise, failed: () => 'Not moved' } }) }));
    const raised = await w.raise();
    const answered = await w.service.answer('s1', raised.id, 'go');
    expect(answered).toMatchObject({ state: 'answered', line: 'Moving to Docs…', working: true });
    expect(w.card(raised.id).working).toBe(true);
    work.resolve('Moved to Docs.');
    await w.service.idle();
    expect(w.card(raised.id)).toMatchObject({ state: 'answered', line: 'Moved to Docs.' });
    expect(w.card(raised.id).working).toBeUndefined();
  });

  it('says it did not happen when the work fails, Refused or not, and logs only what is not a refusal', async () => {
    const reasons: string[] = [];
    const after = (error: unknown) => ({ run: () => Promise.reject(error), failed: (reason: string) => (reasons.push(reason), 'Not moved to Docs') });
    let error: unknown = new Refused('That project is no longer registered.');
    const w = world(slowKind({ go: async () => ({ state: 'answered', line: 'Moving…', after: after(error) }) }));
    const first = await w.raise();
    await w.service.answer('s1', first.id, 'go');
    await w.service.idle();
    expect(w.card(first.id)).toMatchObject({ state: 'answered', line: 'Not moved to Docs' });
    expect(w.logs).toEqual([]);
    error = new Error('git worktree add failed');
    const second = await w.raise('Again?');
    await w.service.answer('s1', second.id, 'go');
    await w.service.idle();
    expect(reasons).toEqual(['That project is no longer registered.', 'git worktree add failed']);
    expect(w.logs.join('\n')).toContain('git worktree add failed');
  });

  it('keeps the reason on the card when a press fails for a reason that is not a refusal', async () => {
    const w = world(slowKind({ go: () => Promise.reject(new Error('the session was archived')) }));
    const raised = await w.raise();
    await expect(w.service.answer('s1', raised.id, 'go')).rejects.toThrow('the session was archived');
    expect(w.card(raised.id)).toMatchObject({ state: 'expired', line: 'That suggestion no longer applies: the session was archived' });
    expect(w.logs.join('\n')).toContain('the session was archived');
  });
});

describe('the x', () => {
  it('is not refused on a card already answered, or with its work under way, and changes nothing', async () => {
    const work = deferred<string>();
    const w = world(slowKind({ go: async () => ({ state: 'answered', line: 'Moving…', after: { run: () => work.promise, failed: () => 'Not moved' } }), later: async () => ({ state: 'dismissed', line: 'Not now' }) }));
    const raised = await w.raise();
    await w.service.answer('s1', raised.id, 'go');
    await expect(w.service.dismiss('s1', raised.id)).resolves.toMatchObject({ state: 'answered', working: true });
    work.resolve('Moved.');
    await w.service.idle();
    await expect(w.service.dismiss('s1', raised.id)).resolves.toMatchObject({ state: 'answered', line: 'Moved.' });
    expect(w.card(raised.id).line).toBe('Moved.');
  });

  it('does not wait behind a button pressed in the same session, and a card being answered is left to its answer', async () => {
    const slow = deferred<Pressed>();
    const w = world(slowKind({ go: () => slow.promise, later: async () => ({ state: 'dismissed', line: 'Not now' }) }));
    const a = await w.raise('A?');
    const b = await w.raise('B?');
    const answering = w.service.answer('s1', a.id, 'go');
    await new Promise((r) => setTimeout(r, 0));
    // B's x goes through while A's button is still being pressed.
    await expect(w.service.dismiss('s1', b.id)).resolves.toMatchObject({ state: 'dismissed', line: 'Not now' });
    // A's x while its answer runs: not refused, and the answer stands.
    await expect(w.service.dismiss('s1', a.id)).resolves.toMatchObject({ state: 'open' });
    slow.resolve({ state: 'answered', line: 'Done' });
    await expect(answering).resolves.toMatchObject({ state: 'answered', line: 'Done' });
    expect(w.card(a.id)).toMatchObject({ state: 'answered', line: 'Done' });
  });

  it('puts the card away even when the kind cannot take its "not now"', async () => {
    for (const error of [new Refused('Not now is not possible.'), new Error('the prefs could not be saved')]) {
      const w = world(slowKind({ later: () => Promise.reject(error) }));
      const raised = await w.raise();
      await expect(w.service.dismiss('s1', raised.id)).resolves.toMatchObject({ state: 'dismissed' });
      expect(w.card(raised.id).state).toBe('dismissed');
      // And a button pressed afterwards does nothing more.
      await expect(w.service.answer('s1', raised.id, 'go')).rejects.toThrow('already been answered');
    }
  });
});

describe('a card whose work was under way when Kestrel stopped', () => {
  const HERE = { startedIn: null, branch: null };

  it('is settled when its conversation is loaded again, and one still being carried on is left alone', async () => {
    const never = deferred<string>();
    const kind = slowKind({ go: async () => ({ state: 'answered', line: 'Doing it…', after: { run: () => never.promise, failed: () => 'Not done' } }) });
    const before = world(kind);
    const raised = await before.raise();
    await before.service.answer('s1', raised.id, 'go');
    // The run that carries the work on does not call it interrupted.
    before.service.interrupted(HERE, before.messages());
    expect(before.card(raised.id)).toMatchObject({ working: true, line: 'Doing it…' });
    // After a restart nothing carries it on: the stored card says so and is no longer in progress.
    const after = world(kind, before.messages());
    after.service.interrupted(HERE, after.messages());
    expect(after.card(raised.id)).toMatchObject({ state: 'answered', line: INTERRUPTED_LINE });
    expect(after.card(raised.id).working).toBeUndefined();
  });

  it('says what became of it when its kind can tell', async () => {
    const kind: SuggestionKind = { ...slowKind({}), interrupted: (_s, session) => (session.startedIn ? 'It was done' : 'It was not done') };
    const stored = (id: string): ChatMessage => ({ id: suggestionMessageId(id), author: 'agent', time: '', text: '', suggestion: { id, sessionId: 's1', kind: 'slow', title: 'Do it?', payload: {}, buttons: [], state: 'answered', createdAt: 1, line: 'Doing it…', working: true } });
    const w = world(kind, [stored('a')]);
    w.service.interrupted({ startedIn: 'p1', branch: null }, w.messages());
    expect(w.card('a').line).toBe('It was done');
  });

  it('is open again, to be answered again, when its kind says so', async () => {
    const kind: SuggestionKind = { ...slowKind({ go: async () => ({ state: 'answered', line: 'Done' }) }), interrupted: () => ({ reopen: 'Answer again' }) };
    const before = world(slowKind({ go: async () => ({ state: 'answered', line: 'Doing it…', after: { run: () => deferred<string>().promise, failed: () => 'Not done' } }) }));
    const raised = await before.raise();
    await before.service.answer('s1', raised.id, 'go');
    const after = world(kind, before.messages());
    after.service.interrupted(HERE, after.messages());
    const card = after.card(raised.id);
    expect(card).toMatchObject({ state: 'open', line: 'Answer again', reopened: expect.any(Number) });
    expect([card.working, card.answer, card.answeredAt]).toEqual([undefined, undefined, undefined]);
    expect(await after.service.answer('s1', raised.id, 'go')).toMatchObject({ state: 'answered', line: 'Done' });
  });

  it('a move says it moved when the session is in the project now, and that it did not otherwise', () => {
    const kind = moveKind({ where: async () => 'Docs', refusal: async () => null, move: async () => '', failed: () => undefined });
    const card = { id: 'm', sessionId: 's1', kind: 'move', title: '', payload: { project: 'p1', folder: 'f1', where: 'Docs' }, buttons: [], state: 'answered', createdAt: 1, working: true } as Suggestion;
    expect(kind.interrupted!(card, { startedIn: 'p1', branch: 'kestrel/x' })).toBe(movedNotice('Docs', 'kestrel/x'));
    expect(kind.interrupted!(card, { startedIn: null, branch: null })).toBe(moveInterruptedLine('Docs'));
  });
});

describe('a card the user cancelled, proposed again by the agent', () => {
  it('is not shown again until the user writes, and Kestrel’s own proposals keep their rules', async () => {
    const w = world(slowKind({}));
    const first = await w.raise('Tag it?');
    await w.service.dismiss('s1', first.id);
    const again = await w.service.suggest('s1', { kind: 'slow', title: 'Tag it?' }, true);
    expect(again.text).toMatch(/cancelled this same suggestion/);
    expect(suggestionsIn(w.messages())).toHaveLength(1);
    // The card carries which button its Cancel stands for.
    expect(w.card(first.id).dismiss).toBe('later');
    // Kestrel's own call is not held back.
    await w.service.suggest('s1', { kind: 'slow', title: 'Tag it?' });
    expect(suggestionsIn(w.messages())).toHaveLength(2);
  });

  it('is shown again once the user wrote after cancelling it', async () => {
    const w = world(slowKind({}));
    const first = await w.raise('Tag it?');
    await w.service.dismiss('s1', first.id);
    w.messages().push({ id: 'u1', author: 'you', time: '', text: 'go ahead and tag it' });
    await w.service.suggest('s1', { kind: 'slow', title: 'Tag it?' }, true);
    expect(suggestionsIn(w.messages())).toHaveLength(2);
  });
});
