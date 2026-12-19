// The tickets Kestrel made (a workflow's create-ticket step), kept with the app's settings through the persistence
// facade, so a run's later step (a comment on its ticket, a move) still finds the ticket after Kestrel restarts, before its
// tracker lists it (Factories design, section 15, "Pre-made steps").
import { asStoredTickets, type Ticket } from '@kestrel/agent-contract/shared/tickets';
import type { Persistence } from '../persistence/types.ts';
import type { TicketStoreOptions } from './store.ts';

export const MADE_TICKETS_KEY = 'ticket-made';

/** The saved tickets Kestrel made, and how to save them again, for `TicketStore`'s options. */
export async function madeTicketsKept(db: Pick<Persistence, 'getSetting' | 'putSetting'>): Promise<Pick<TicketStoreOptions, 'made' | 'saveMade'>> {
  const made: Ticket[] = await db.getSetting(MADE_TICKETS_KEY).then((raw) => (raw ? asStoredTickets(JSON.parse(raw)) : [])).catch(() => []);
  return {
    made,
    saveMade: (tickets) => void db.putSetting(MADE_TICKETS_KEY, JSON.stringify(tickets)).catch((error: unknown) => console.error('[kestrel] could not store the tickets Kestrel made', error)),
  };
}
