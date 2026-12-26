// Opening a file of a session on another computer, with what that computer answers as a stand-in: its refusals come
// back as they are, and one from a Kestrel that does not know the operation says what to update.
import { describe, expect, it } from 'vitest';
import { checkRequest } from '@kestrel/agent-contract/connect';
import type { RemoteRouteAnswer } from './remote-actions.ts';
import { openElsewhereRoute } from './open-elsewhere.ts';

function asked(answer: RemoteRouteAnswer, canOpen = true) {
  const brought: string[] = [];
  const ran: string[] = [];
  const deps = {
    canOpen,
    editors: () => [],
    run: async (command: string) => void ran.push(command),
    machine: 'Mac mini',
    bring: async (path: string) => (brought.push(path), answer),
  };
  const post = (action: string, body: Record<string, unknown>, method = 'POST') => openElsewhereRoute(['api', 'sessions', 's1', action], method, async () => body, deps);
  return { brought, ran, post };
}

describe('openElsewhereRoute', () => {
  it('leaves every other route alone', async () => {
    const a = asked({ status: 204 });
    expect(await a.post('reply', { path: 'a.txt' })).toBeNull();
    expect(await a.post('reveal-file', { path: 'a.txt' }, 'GET')).toBeNull();
    expect(a.brought).toEqual([]);
  });

  it('brings nothing over where nothing can be opened', async () => {
    const a = asked({ status: 204 }, false);
    expect(await a.post('reveal-file', { path: 'a.txt' })).toMatchObject({ status: 409 });
    expect(a.brought).toEqual([]);
  });

  it('keeps that computer’s refusal, and opens nothing', async () => {
    const refusal = { status: 503, body: { error: 'Mac mini cannot be reached.' } };
    const a = asked(refusal);
    expect(await a.post('reveal-file', { path: 'a.txt' })).toEqual(refusal);
    expect(a.ran).toEqual([]);
  });

  it('names the computer to update when it does not know the operation', async () => {
    const unknown = checkRequest({ op: 'session.notYetKnown', args: {} });
    const a = asked({ status: 409, body: { error: unknown.ok ? '' : unknown.reason } });
    expect(await a.post('reveal-file', { path: 'a.txt' })).toEqual({ status: 409, body: { error: 'Update Kestrel on Mac mini to open its files on this computer.' } });
  });
});
