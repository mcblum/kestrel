// The agent tools' operations on the computer that holds the session (delegate-elsewhere/held-ops.ts), through a real
// funnel: each reaches its delegation function with the device that asked, and a session not held here, kept off
// Kestrel Connect, or a sidebar is refused with the reason before anything is done.
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@kestrel/agent-contract/model';
import { ASIDE_FROM_SESSIONS } from '@kestrel/agent-contract/shared/connect-ops';
import { HeldFunnel } from '@kestrel/held';
import { registerDelegateOps, type DelegateOpsDeps } from './held-ops.ts';
import { registerSessionHolders } from '../sessions/held-ops.ts';
import { notHeldHere } from '@kestrel/agent-contract/shared/held';
import { lessonFactsOf } from '../agent-book/learn.ts';

const session = (id: string, extra: Partial<Session> = {}) => ({ id, title: id, startedIn: null, landedIn: null, ...extra }) as Session;

function world() {
  const sessions = new Map([['here', session('here')], ['private', session('private', { startedIn: 'secret' })], ['side', session('side', { aside: { sessionId: 'here' } as unknown as Session['aside'] })]]);
  const delegation = { askFrom: vi.fn(async () => ({ queued: false })), noteFrom: vi.fn(async () => ({ outcome: 'next-turn' })), waitFrom: vi.fn(), reviewFrom: vi.fn(), reportFromElsewhere: vi.fn(async () => ({ delivered: true })), foldFrom: vi.fn(), refold: vi.fn(), detachFold: vi.fn(), controls: { takeBackFor: vi.fn() } };
  const held = new HeldFunnel({ port: () => null });
  const away = session('away', { runsOn: 'mini' } as Partial<Session>);
  registerSessionHolders(held, { state: async () => ({ sessions: [...sessions.values(), away], archived: { sessions: [] } }) as never });
  const deps = { session: async (id: string) => sessions.get(id), projectKeptOff: (p: string | null) => p === 'secret', delegation: delegation as unknown as DelegateOpsDeps['delegation'], releaseRemoteFold: vi.fn(async () => {}), checkWorkerTurn: vi.fn(async () => ({ active: true })), saveDraft: vi.fn(async () => ({ id: 'a1' })), lessonFacts: vi.fn(async () => FACTS) };
  registerDelegateOps(held, deps);
  return { held, delegation, deps };
}

const FACTS = { sentBackNote: 'Calmer.', typed: 'Make it calmer', places: { notesPath: 'agents/design.md', mayWrite: true, knowledge: false } };

const ask = (toId: string) => ({ fromId: 'lead', fromTitle: 'Lead', toId, message: 'Crop them.' });

describe('the agent tools on the computer that holds the session', () => {
  it('carries ask_session to the session here with the computer that asked', async () => {
    const w = world();
    expect(await w.held.receive('session.ask', ask('here'), 'laptop')).toEqual({ queued: false });
    expect(w.delegation.askFrom).toHaveBeenCalledWith('laptop', ask('here'));
  });

  it('refuses a session held elsewhere, one kept off Kestrel Connect, a sidebar, and one asked from this computer itself', async () => {
    const w = world();
    await expect(w.held.receive('session.ask', ask('away'), 'laptop')).rejects.toThrow(notHeldHere('session'));
    await expect(w.held.receive('session.ask', ask('private'), 'laptop')).rejects.toThrow('That session is kept off Kestrel Connect.');
    await expect(w.held.receive('session.note', { fromId: 'lead', fromTitle: 'Lead', toId: 'side', note: 'x' }, 'laptop')).rejects.toThrow(ASIDE_FROM_SESSIONS);
    await expect(w.held.perform('session.ask', ask('here'))).rejects.toThrow(/comes from a session on another computer/);
    expect(w.delegation.askFrom).not.toHaveBeenCalled();
  });

  it('takes a report and a fold\'s release only with the device that sent them, which the relation is checked against', async () => {
    const w = world();
    const report = { reportId: 'r1', fromId: 'child', toId: 'here', as: 'parent' as const, text: 'Done.' };
    expect(await w.held.receive('session.report', report, 'mini')).toEqual({ delivered: true });
    expect(w.delegation.reportFromElsewhere).toHaveBeenCalledWith('mini', report);
    await w.held.receive('session.detachFold', { childId: 'away', foldId: 'f1', side: 'parent' }, 'mini');
    expect(w.deps.releaseRemoteFold).toHaveBeenCalledWith('away', 'f1', 'parent', 'mini');
    await expect(w.held.receive('session.attach', { draftId: 'd1', name: 'a.png', mediaType: 'image/png', data: '' }, 'mini')).rejects.toThrow();
  });

  it('reads what taught a session here a lesson for agent_learn on another computer, and not one kept off Connect', async () => {
    const w = world();
    expect(lessonFactsOf(await w.held.receive('session.lessonFacts', { sessionId: 'here' }, 'laptop'))).toEqual(FACTS);
    expect(w.deps.lessonFacts).toHaveBeenCalledWith('here');
    await expect(w.held.receive('session.lessonFacts', { sessionId: 'private' }, 'laptop')).rejects.toThrow('That session is kept off Kestrel Connect.');
    await expect(w.held.receive('session.lessonFacts', { sessionId: 'away' }, 'laptop')).rejects.toThrow(notHeldHere('session'));
  });

  it('takes no answer about a lesson that is not one', () => {
    for (const bad of [null, 'x', { ...FACTS, typed: 3 }, { ...FACTS, places: { ...FACTS.places, mayWrite: 'yes' } }, { ...FACTS, sentBackNote: 'x'.repeat(20_001) }]) expect(lessonFactsOf(bad)).toBeNull();
  });
});
