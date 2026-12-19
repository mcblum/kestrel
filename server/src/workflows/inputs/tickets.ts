// A factory's ticket input (Factories design, sections 7 and 16): a ticket in Jira or Linear assigned to the user, or
// carrying a label the input names, that the factory has not taken before (one arrival per ticket, shared/arrivals.ts). Read only through the ticket sources
// (tickets/source.ts) and the ticket store, never a tracker directly, and only while tickets are switched on (Settings
// → Tickets) as well as this input (Settings → Factories → Inputs). The tracker keeps its rule: the run's lead is
// attached to the ticket, so its agent proposes moves and comments through `ticket_update`'s own card; nothing here
// moves, reassigns or edits a ticket.
import type { TicketSource } from '../../tickets/source.ts';
import type { TicketStore } from '../../tickets/store.ts';
import { sourceIdOf, ticketSourceOn, type Ticket, type TicketLink } from '@kestrel/agent-contract/shared/tickets';
import type { Arrival, TicketInput } from '@kestrel/agent-contract/shared/workflow-input';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { InputRef, InputSource } from './sources.ts';

/** The trackers a workflow may be started from. */
const TRACKERS = new Set(['jira', 'linear']);

export interface TicketInputDeps {
  store: Pick<TicketStore, 'view' | 'onChange' | 'attach'>;
  /** Every ticket source that is ready (the store says which are switched on). */
  sources(): Promise<readonly TicketSource[]>;
  /** A run, to attach its lead to the ticket once it started. */
  run(id: string): Promise<Run | null>;
  now(): number;
}

/** What a ticket arrives as: its tracker's words about it, never its description (the stage reads that with its own tools). */
export function ticketArrival(ref: InputRef, ticket: Ticket): Arrival {
  return {
    factory: ref.factory.id,
    input: ref.input.id,
    text: `${ticket.tracker} ${ticket.ref}: ${ticket.title}\n${ticket.url}`,
    data: { ticket: ticket.key, ref: ticket.ref, tracker: ticket.tracker, status: ticket.status.name, ...(ref.input.collect ? { ticketUpdatedAt: ticket.updatedAt } : {}), ...(ticket.assignee ? { assignee: ticket.assignee } : {}) },
    key: `ticket|${ticket.key}`,
    from: { kind: 'ticket', label: `${ticket.tracker} ${ticket.ref}`, repository: null },
  };
}

/** Whether a ticket's tracker is one the input takes. */
const fromTracker = (input: TicketInput, ticket: Pick<Ticket, 'source'>): boolean => {
  const id = sourceIdOf(ticket.source);
  return id !== null && TRACKERS.has(id) && (input.source === null || input.source === id);
};

/** How often a label is asked of its trackers: the store's changes ask for a pass far more often than that. */
export const LABEL_EVERY_MS = 5 * 60_000;

export function ticketInputSource(deps: TicketInputDeps): InputSource {
  const labelled = new Map<string, { at: number; tickets: Promise<Ticket[]> }>();
  return {
    kind: 'ticket',
    async look(inputs: readonly InputRef[]): Promise<Arrival[]> {
      const view = deps.store.view();
      if (!view.settings.on) return [];
      const withLabel = (label: string): Promise<Ticket[]> => {
        const held = labelled.get(label);
        if (held && deps.now() - held.at < LABEL_EVERY_MS) return held.tickets;
        {
          let found: Promise<Ticket[]>;
          found = deps.sources().then(async (sources) => {
            const used = sources.filter((s) => s.labelled && TRACKERS.has(sourceIdOf(s.kind) ?? '') && ticketSourceOn(view.settings, s.kind));
            const answers = await Promise.all(used.map((s) => s.labelled!(label)));
            return answers.flatMap((a) => (a.state === 'ready' ? a.value : []));
          });
          labelled.set(label, { at: deps.now(), tickets: found });
          return found;
        }
      };
      const out: Arrival[] = [];
      for (const ref of inputs) {
        const input = ref.input.spec;
        if (input.kind !== 'ticket') continue;
        const tickets = [...(input.assigned ? view.tickets : []), ...(input.label ? await withLabel(input.label) : [])];
        const seen = new Set<string>();
        for (const t of tickets) {
          if (seen.has(t.key) || !fromTracker(input, t)) continue;
          seen.add(t.key);
          out.push(ticketArrival(ref, t));
        }
      }
      return out;
    },
    async settled(arrival, answer) {
      if (answer.taken !== 'started' || !answer.run) return;
      const run = await deps.run(answer.run);
      const ticketKey = typeof arrival.data.ticket === 'string' ? arrival.data.ticket : null;
      if (!run?.lead || !ticketKey) return;
      const link: TicketLink = { ticketKey, attachedTo: 'session', id: run.lead, role: 'lead', at: deps.now() };
      deps.store.attach(link);
    },
    onChange: (kick) => deps.store.onChange(() => kick()),
  };
}
