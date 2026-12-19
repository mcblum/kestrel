// A ticket a workflow's create-ticket step made is kept through the persistence facade, so a later step of its run still
// finds it after Kestrel restarts (tickets/made.ts, `TicketStore.hold`).
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import type { Persistence } from '../persistence/types.ts';
import type { Ticket } from '@kestrel/agent-contract/shared/tickets';
import { madeTicketsKept } from './made.ts';
import { sessionTickets } from './session.ts';
import { ready, unavailable } from '@kestrel/agent-contract/shared/sourced';
import { vi } from 'vitest';
import { MADE_TICKETS_MAX, TicketStore } from './store.ts';

const NOW = Date.UTC(2026, 11, 18, 12, 0);
const made = (ref: string): Ticket => ({
  key: `jira:${ref}`, source: 'jira', tracker: 'Jira', ref, title: `Follow up ${ref}`, status: { name: 'To Do', category: 'todo' },
  project: 'Platform', url: '', openedAt: NOW, updatedAt: NOW, sprint: null,
});
const settled = () => new Promise((r) => setTimeout(r, 10));

describe('the tickets Kestrel made', () => {
  const path = () => join(realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-made-'))), 'k.sqlite');

  it('are still known after a restart, at their last status, on the database on disk', async () => {
    const file = path();
    const first = sqlitePersistence(file);
    const store = new TicketStore(await madeTicketsKept(first));
    store.hold(made('PLAT-900'));
    store.setStatus('jira:PLAT-900', { name: 'In Review', category: 'in-review' } as never, NOW);
    await settled();
    // Kestrel stops; nothing in memory survives.
    const reopened = sqlitePersistence(file);
    const after = new TicketStore(await madeTicketsKept(reopened));
    expect(after.ticket('jira:PLAT-900')).toMatchObject({ ref: 'PLAT-900', title: 'Follow up PLAT-900', status: { name: 'In Review' } });
  });

  it.each<[string, () => Persistence]>([['memory', memoryPersistence], ['sqlite', () => sqlitePersistence(':memory:')]])('keeps only the newest %s copies, one per ticket', async (_name, open) => {
    const db = open();
    const store = new TicketStore(await madeTicketsKept(db));
    for (let i = 0; i <= MADE_TICKETS_MAX; i++) store.hold(made(`PLAT-${i}`));
    store.hold(made('PLAT-5'));
    await settled();
    const after = new TicketStore(await madeTicketsKept(db));
    expect(after.ticket('jira:PLAT-0')).toBeUndefined();
    expect(after.ticket('jira:PLAT-5')).toBeDefined();
    expect(after.ticket(`jira:PLAT-${MADE_TICKETS_MAX}`)).toBeDefined();
    const saved = JSON.parse((await db.getSetting('ticket-made'))!) as Ticket[];
    expect(saved).toHaveLength(MADE_TICKETS_MAX);
    expect(saved.at(-1)!.ref).toBe('PLAT-5');
  });

  it('gives way to what a tracker lists for the same ticket', () => {
    const store = new TicketStore({ made: [made('PLAT-1')], held: [{ ...made('PLAT-1'), title: 'Renamed in Jira' }] });
    expect(store.ticket('jira:PLAT-1')?.title).toBe('Renamed in Jira');
  });

  describe('held again from the run that made it', () => {
    const world = (status: () => Promise<unknown>) => {
      const store = new TicketStore({ settings: { on: true, off: [], show: 'page' } });
      const source = { kind: 'jira', name: 'Jira', status: vi.fn(status) };
      const tickets = sessionTickets({ store, sync: { read: async () => unavailable('no') as never, sourceOf: async () => source as never }, workstreams: async () => [], liveSessions: async () => new Set(), tag: async () => undefined, untag: async () => undefined });
      return { store, tickets, source };
    };

    it('is held at the status its tracker reports now, never the old copy\'s, so a move is never decided from a stale status', async () => {
      const w = world(async () => ready({ name: 'Done', category: 'done' }));
      await w.tickets.remember(made('PLAT-900'));
      expect(w.store.ticket('jira:PLAT-900')?.status).toEqual({ name: 'Done', category: 'done' });
      expect((await w.tickets.named('jira:PLAT-900')).status.name).toBe('Done');
    });

    it('is not held when that status cannot be read: the step fails with the reason and can be tried again', async () => {
      const w = world(async () => unavailable('Jira did not answer'));
      await expect(w.tickets.remember(made('PLAT-900'))).rejects.toThrow(/could not read PLAT-900’s status from Jira \(Jira did not answer\)/);
      expect(w.store.ticket('jira:PLAT-900')).toBeUndefined();
    });
  });
});
