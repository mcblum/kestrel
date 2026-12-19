// Keeps the ticket store (store.ts) current while a window is connected: every source is asked
// every TICKET_POLL_MS, and at once when the set of sources changes (a project added on a new
// GitLab server, Jira connected). A ticket's description and comments are asked for when its page
// opens (`read`), and again on the next round while it is held. The server is loopback only, so a
// tracker cannot tell it anything: it asks. While tickets are off (`ticketsOn`) it asks nothing, and a
// source switched off in Settings → Tickets (`ticketSourceOn`) is never asked.
// A ticket that left a source's list in a ready answer is asked about on its own (`status`): done, it is
// held in Closed; anything else, it was reassigned. A failed ask decides nothing and is asked again
// after the next ready answer.
import { reasonOf, unavailable } from '@kestrel/agent-contract/shared/sourced';
import { TICKETS_OFF_REASON, ticketSourceOn, ticketsOn } from '@kestrel/agent-contract/shared/tickets';
import type { TicketSource } from './source.ts';
import type { Ticket } from '@kestrel/agent-contract/shared/tickets';
import type { TicketStore } from './store.ts';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';

export const TICKET_POLL_MS = 120_000;
export const TICKET_CHECK_MS = 5_000;

export interface TicketSync {
  /** Ask every source now, and wait for it. */
  check(): Promise<void>;
  tick(): Promise<void>;
  /** Ask the ticket's source for its description and comments, and hold the answer. */
  read(key: string): Promise<void>;
  /** The source a ticket is from, while tickets and that source are on; else null. */
  sourceOf(ticket: Ticket): Promise<TicketSource | null>;
  /** The sources switched on and connected now (a workflow's create-ticket step picks one by its tracker). */
  sourcesOn(): Promise<TicketSource[]>;
  stop(): void;
}

export function syncTickets(allSources: () => Promise<readonly TicketSource[]>, store: TicketStore, watched: () => boolean, now: () => number = Date.now, timers = true, registry: Background | null = null): TicketSync {
  let askedAt: number | null = null;
  let askedFor = '';
  let held: readonly TicketSource[] = [];
  const sources = async (): Promise<TicketSource[]> => (await allSources()).filter((s) => ticketSourceOn(store.view().settings, s.kind));

  const ask = async (list: readonly TicketSource[]): Promise<void> => {
    held = list;
    store.keep(list.map((s) => s.kind));
    const at = Date.now();
    await Promise.all(
      list.map(async (source) => {
        const answer = await source.assignedToMe().catch((error: unknown) => unavailable(reasonOf(error)));
        store.set(source.kind, answer, at);
        if (answer.state === 'ready') await settleLeaving(source);
      }),
    );
    // Details already asked for are kept current with the list; those of tickets no longer held go.
    store.forgetDetails();
    const keys = Object.keys(store.view().details);
    await Promise.all(keys.map((key) => read(key)));
  };

  /** Ask the tracker about each ticket that left this source's list: closed, or reassigned. */
  const settleLeaving = async (source: TicketSource): Promise<void> => {
    await Promise.all(
      store.leavingOf(source.kind).map(async (ticket) => {
        const answer = await source.status(ticket).catch((error: unknown) => unavailable(reasonOf(error)));
        if (answer.state !== 'ready') return; // decided by a later round
        if (answer.value.category === 'done') store.closedFound(ticket.key, answer.value, now());
        else store.stillOpen(ticket.key, answer.value);
      }),
    );
  };

  const kindsOf = (list: readonly TicketSource[]): string => list.map((s) => s.kind).join('\n');
  // One round at a time. Sources that changed while one was running (one connected, one switched on) are asked as
  // soon as it ends; the same sources asked for again wait for the round under way.
  const runner = new Runner<readonly TicketSource[]>({
    name: 'ticket-sync', answer: 'under-way',
    failure: 'could not check tickets',
    pass: (list) => {
      askedAt = now();
      askedFor = kindsOf(list);
      return ask(list);
    },
    covers: (running, asked) => kindsOf(running) === kindsOf(asked),
    onError: (error) => console.error('[kestrel] could not check tickets', error),
    registry,
  });
  const run = (list: readonly TicketSource[]): Promise<void> => runner.run(list);

  const tick = async (): Promise<void> => {
    if (runner.running || !watched() || !ticketsOn(store.view())) return;
    const list = await sources();
    if (askedAt !== null && now() - askedAt < TICKET_POLL_MS && list.map((s) => s.kind).join('\n') === askedFor) return;
    await run(list);
  };

  const sourceOf = async (ticket: Ticket): Promise<TicketSource | null> => {
    if (!ticketSourceOn(store.view().settings, ticket.source)) return null;
    return held.find((s) => s.kind === ticket.source) ?? (await sources()).find((s) => s.kind === ticket.source) ?? null;
  };

  const read = async (key: string): Promise<void> => {
    if (!ticketsOn(store.view())) return store.setDetail(key, unavailable(TICKETS_OFF_REASON));
    const ticket = store.ticket(key);
    if (ticket && !ticketSourceOn(store.view().settings, ticket.source)) return store.setDetail(key, unavailable('This ticket’s tracker is switched off in Settings → Tickets.'));
    const source = ticket && (held.find((s) => s.kind === ticket.source) ?? (await sources()).find((s) => s.kind === ticket.source));
    if (!ticket) return; // not a ticket Kestrel holds: nothing to keep a detail for
    if (!source) return store.setDetail(key, unavailable('This ticket’s tracker is not connected now.'));
    store.loading(key);
    store.setDetail(key, await source.read(ticket).catch((error: unknown) => unavailable(reasonOf(error))));
  };

  const timer = timers ? setInterval(() => void tick().catch((error: unknown) => console.error('[kestrel] could not check tickets', error)), TICKET_CHECK_MS) : null;
  if (timers) void tick();

  return {
    sourceOf,
    sourcesOn: async () => (ticketsOn(store.view()) ? sources() : []),
    // Never rejects: it is called without waiting, from a setting or a connection changing.
    check: async () => {
      try {
        if (ticketsOn(store.view())) await run(await sources());
      } catch (error) {
        console.error('[kestrel] could not check tickets', error);
      }
    },
    tick,
    read,
    stop: () => {
      if (timer) clearInterval(timer);
      void runner.close();
    },
  };
}
