// A run's lead on another computer (docs/designs/factories.md section 18; shared/run-lead.ts). On the run's computer,
// what a lead is given is written down first (the elsewhere record's `leadOutbox`, through the Persistence facade) and
// then sent as `run.lead` through the one funnel, to the computer the run recorded for its lead; it is taken off only
// once that computer answered. One that got no answer stays, and it and those after it for that computer are sent
// again under the same key when that computer can next be asked: with the next event, when Kestrel Connect's link
// comes up, when heads from that computer are read, and at start (delegate-elsewhere/wire.ts, as held reports are).
// On the lead's computer, `apply` carries an event out with the code a local lead uses and remembers its key.
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/refused';
import { withLeadDelivered, withLeadEvent, withoutLeadEvent, withoutTicketAnswerHeld, withTicketAnswer, withTicketAnswerHeld } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import type { RunLeadArgs, RunTicketArgs } from '@kestrel/agent-contract/shared/run-lead';
import { STEP_CARD_GONE } from '@kestrel/agent-contract/shared/workflow-steps';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { asCardPayload, CARD_KIND } from '@kestrel/agent-contract/shared/factory-card-payload';
import { NotAnswered, type HeldFunnel } from '@kestrel/held';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import { requestCardHome } from '../shared/request-cards.ts';
import { asGatePayload, GATE_KIND } from '../shared/workflow-gates.ts';
import { TICKET_KIND, visitOfAttempt, type StepPresses } from '../suggestions/ticket-kind.ts';
import { NOT_AGAIN } from './step-actions.ts';
import type { Workspace } from '../workspace.ts';

/** The cards of the sessions a run's cards are shown in. */
export interface RunCards {
  cardsIn(sessionId: string): Promise<Suggestion[]>;
  raise(home: string, about: string, draft: Record<string, unknown>): Promise<Suggestion | null>;
  replace(next: Suggestion): void;
  /** A workflow step's card, raised as the step raises one here (Suggestions.raiseForStep). */
  raiseForStep(home: string, about: string, args: Record<string, unknown>): Promise<{ card: Suggestion } | { done: Suggestion } | { skipped: string }>;
}

/** A run's open ask cards in `home` (gate, options, ticket step, decision card) taken down with a line; a report card stays. */
export async function closeRunCards(cards: RunCards, home: string, runId: string, line: string, now = Date.now()): Promise<void> {
  for (const card of await cards.cardsIn(home)) {
    if (card.state !== 'open') continue;
    const factoryCard = card.kind === CARD_KIND ? asCardPayload(card.payload) : null;
    const mine = (card.kind === GATE_KIND && asGatePayload(card.payload)?.runId === runId)
      // A ticket step's card (workflows/step-actions.ts): nothing is changed on the tracker for a run that has stopped.
      || (card.kind === TICKET_KIND && card.payload.run === runId)
      || (factoryCard?.runId === runId && factoryCard.mode === 'decision');
    if (mine) cards.replace({ ...card, state: 'expired', answeredAt: now, line });
  }
}

export interface RunLeadsDeps {
  workspace: Pick<Workspace, 'elsewhere' | 'updateElsewhere' | 'state'>;
  held: () => HeldFunnel;
  cards: RunCards;
  /** What a local lead is told: the line in its conversation, with its wake (SessionRuntime.deliverWorkflowResult). */
  deliver: (session: string, text: string) => Promise<void>;
  /** Its delegate parent told too (Delegation.reportWorkflow). */
  reportWorkflow: (session: string, orchestrator: string, text: string) => Promise<void>;
  /** The Allows on step cards under way here and what they did (suggestions/ticket-kind.ts). */
  presses?: StepPresses;
  /** The runs' steps look again: a ticket card's answer for one of them came in (WorkflowRunner.nudgeActions). */
  nudge?: () => void;
  registry?: Background | null;
  now?: () => number;
}

/** What a step reads of a ticket card that shows on its lead's computer (step-actions.ts `TicketCardState`). */
export type LeadTicketState = { state: 'open' } | { state: 'answered'; line: string; key?: string } | { state: 'denied'; line: string };

export class RunLeads {
  /** One flush at a time; one asked for during one runs after it. */
  private readonly runner: Runner;

  constructor(private readonly deps: RunLeadsDeps) {
    this.runner = new Runner({
      name: 'run-leads',
      failure: 'could not send events to runs\' leads',
      pass: () => this.flushOnce(),
      onError: (error) => console.error('[kestrel] could not send events to runs\' leads', error),
      registry: deps.registry ?? null,
    });
  }

  /**
   * Holds an event for a lead on `machine` (written before it is sent), then starts sending every held event. Resolves
   * once it is written: the run's step never waits on the other computer's answer.
   */
  async send(machine: string, event: Omit<RunLeadArgs, 'key'>): Promise<void> {
    const args = { ...event, key: randomUUID() } as RunLeadArgs;
    await this.deps.workspace.updateElsewhere((r) => withLeadEvent(r, { machine, args, at: (this.deps.now ?? Date.now)() }));
    void this.flush();
  }

  /** Sends every held event now, in order per computer. Never rejects: a failure is logged. */
  flush(): Promise<void> {
    return this.runner.run();
  }

  settled(): Promise<void> {
    return this.runner.settled();
  }

  /** Whether events are held for `machine`: heads read from it mean it is awake. */
  async heldFor(machine: string): Promise<boolean> {
    return !!(await this.deps.workspace.elsewhere()).leadOutbox?.some((e) => e.machine === machine);
  }

  private async flushOnce(): Promise<void> {
    const asleep = new Set<string>();
    for (const { machine, args } of (await this.deps.workspace.elsewhere()).leadOutbox ?? []) {
      // Kept in order: nothing more goes to a computer that did not answer.
      if (asleep.has(machine)) continue;
      try {
        await this.deps.held().perform('run.lead', args, { at: machine });
      } catch (error) {
        if (error instanceof NotAnswered) {
          asleep.add(machine);
          continue;
        }
        // Refused there (the session is gone, or not there any more): nobody to give it to, so it is not sent again.
        console.error('[kestrel] a run\'s lead refused its event', args.run, args.event, error instanceof Error ? error.message : String(error));
      }
      await this.deps.workspace.updateElsewhere((r) => withoutLeadEvent(r, args.key));
    }
    for (const { machine, args } of (await this.deps.workspace.elsewhere()).ticketOutbox ?? []) {
      if (asleep.has(machine)) continue;
      try {
        await this.deps.held().perform('run.ticket', args, { at: machine });
      } catch (error) {
        if (error instanceof NotAnswered) {
          asleep.add(machine);
          continue;
        }
        console.error('[kestrel] a run\'s computer refused a ticket card\'s answer', args.run, error instanceof Error ? error.message : String(error));
      }
      await this.deps.workspace.updateElsewhere((r) => withoutTicketAnswerHeld(r, args.key));
    }
  }

  /**
   * On the lead's computer: a ticket step card's answer for the run's computer (`machine`), written before it is sent and
   * sent as `run.ticket`, held until answered as the run's events are.
   */
  async answerTicket(machine: string, answer: Omit<RunTicketArgs, 'key'>): Promise<void> {
    const args: RunTicketArgs = { ...answer, key: randomUUID() };
    await this.deps.workspace.updateElsewhere((r) => withTicketAnswerHeld(r, { machine, args, at: (this.deps.now ?? Date.now)() }));
    void this.flush();
  }

  /** `run.ticket` on the run's computer: kept (the first for its try), and the steps look again. */
  async takeTicketAnswer(args: RunTicketArgs): Promise<{ done: true }> {
    await this.deps.workspace.updateElsewhere((r) => withTicketAnswer(r, args));
    this.deps.nudge?.();
    return { done: true };
  }

  /** How the ticket card of a run's try stands on its lead's computer, as far as this computer was told. */
  async ticketState(run: string, attempt: string): Promise<LeadTicketState> {
    const answer = (await this.deps.workspace.elsewhere()).ticketAnswers?.find((a) => a.run === run && a.attempt === attempt);
    if (!answer) return { state: 'open' };
    return answer.state === 'answered' ? { state: 'answered', line: answer.line || 'Done', ...(answer.created ? { key: answer.created } : {}) } : { state: 'denied', line: answer.line || 'The ticket change was declined.' };
  }

  /**
   * A ticket step's card raised here for a run on `from`, as the step raises one (workflows/step-host.ts `propose`): what
   * an earlier try of the visit changed is taken rather than asked again, a standing answer is carried out at once, and
   * either is sent back as the card's answer. The card names the run's computer (`runOn`), so its press is sent there.
   */
  private async raiseTicket(home: string, args: RunLeadArgs, from: string | null): Promise<void> {
    const payload = args.payload ?? {};
    const run = String(payload.run), stage = String(payload.stage), attempt = String(payload.attempt);
    const answer = (state: RunTicketArgs['state'], line: string, created?: string) => from ? this.answerTicket(from, { run, attempt, state, line, ...(created ? { created } : {}) }) : Promise.resolve();
    const visit = visitOfAttempt(attempt);
    const earlier = this.deps.presses?.landed(run, visit) ?? (await this.answeredInVisit(home, run, stage, visit));
    if (earlier) return answer('answered', `${earlier.line} ${NOT_AGAIN}`, earlier.key);
    let raised: Awaited<ReturnType<RunCards['raiseForStep']>>;
    try {
      raised = await this.deps.cards.raiseForStep(home, args.session, { ...payload, kind: TICKET_KIND, ...(from ? { runOn: from } : {}) });
    } catch (error) {
      return answer('denied', error instanceof Error ? error.message : String(error));
    }
    if ('skipped' in raised) {
      // "is already" there: the move has nothing to do, so the step has passed. Anything else is the user's standing no.
      return / is already /.test(raised.skipped) ? answer('answered', raised.skipped.replace(/, so nothing was proposed\. Carry on\.$/, '.')) : answer('denied', raised.skipped);
    }
    if ('done' in raised) {
      const created = typeof raised.done.payload.created === 'string' ? raised.done.payload.created : undefined;
      return raised.done.state === 'answered' ? answer('answered', raised.done.line ?? 'Done', created) : answer('denied', raised.done.line ?? 'The ticket change was not made.');
    }
  }

  /** A card of an earlier try of this visit that was answered (so the tracker changed), as kept in the conversation. */
  private async answeredInVisit(home: string, run: string, stage: string, visit: string): Promise<{ line: string; key?: string } | undefined> {
    const card = (await this.deps.cards.cardsIn(home)).find((c) => c.kind === TICKET_KIND && c.state === 'answered' && c.payload.run === run && c.payload.stage === stage &&
      typeof c.payload.attempt === 'string' && visitOfAttempt(c.payload.attempt) === visit);
    if (!card) return undefined;
    const key = typeof card.payload.created === 'string' ? card.payload.created : undefined;
    return { line: card.line ?? 'Done', ...(key ? { key } : {}) };
  }

  /** A run's open ticket step cards of any try but `live`, taken down as a run here takes down the cards of a try it left. */
  private async closeStale(home: string, run: string, live: string, line: string): Promise<void> {
    for (const card of await this.deps.cards.cardsIn(home)) {
      if (card.kind !== TICKET_KIND || card.state !== 'open' || card.payload.run !== run || card.payload.attempt === live) continue;
      this.deps.cards.replace({ ...card, state: 'expired', answeredAt: (this.deps.now ?? Date.now)(), line: line || STEP_CARD_GONE });
    }
  }

  /** `run.lead` on the lead's computer: carried out once per key, by the code a local lead uses. */
  async apply(args: RunLeadArgs, from: string | null = null): Promise<{ done: true; already?: true }> {
    if ((await this.deps.workspace.elsewhere()).leadDelivered?.includes(args.key)) return { done: true, already: true };
    const state = await this.deps.workspace.state();
    const session = state.sessions.find((s) => s.id === args.session);
    if (!session || session.runsOn) throw new Refused('The session that leads that run is not on this computer.');
    const home = requestCardHome(args.session, state.links, state.workstreams, (id) => state.sessions.some((s) => s.id === id));
    if (args.event === 'raise' && args.kind === 'ticket') {
      await this.raiseTicket(home, args, from);
    } else if (args.event === 'stale') {
      await this.closeStale(home, args.run, args.live ?? '', args.line ?? '');
    } else if (args.event === 'raise') {
      if (args.again) await closeRunCards(this.deps.cards, home, args.run, 'Asked again', (this.deps.now ?? Date.now)());
      await this.deps.cards.raise(home, args.session, { ...args.payload, kind: args.kind });
    } else if (args.event === 'close') {
      await closeRunCards(this.deps.cards, home, args.run, args.line ?? '', (this.deps.now ?? Date.now)());
    } else {
      const text = args.text ?? '';
      await Promise.all([this.deps.deliver(args.session, text), args.orchestrator && this.deps.reportWorkflow(args.session, args.orchestrator, text)]);
    }
    // Remembered before the answer: the computer that sent it takes it off only once answered.
    await this.deps.workspace.updateElsewhere((r) => withLeadDelivered(r, args.key));
    return { done: true };
  }
}
