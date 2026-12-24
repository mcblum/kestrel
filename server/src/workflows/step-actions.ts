// The pre-made steps carried out (shared/workflow-steps.ts; Factories design, section 15, "Pre-made steps"): notify,
// the ticket steps, a comment or label on the run's pull request, wait, store, and followup. Like every action module it only
// carries out the stage a run is at and answers the engine with an event (done, waiting, failed); nothing here picks a
// stage or reads a `when`, and nothing names a workflow. Each step is carried out once per try of its stage (`attempt`,
// kept under `data.steps`), so a pass that looks again never sends twice. What writes outside the computer goes through
// the parts of Kestrel that already do it (`StepDeps`): Kestrel's own notification is the one news rule's, a channel's
// secret is read from Vault, a ticket change is the ticket card, a request note goes through the pull request host,
// the store through `FactoryStore`. Tests give fakes for all of them; nothing here opens a socket.
import { Refused } from '@kestrel/agent-contract/core';
import { attemptOf, flatAnswers, landedOf, visitOf, type ActionResult, type Run, type RunData, type RunEvent } from '@kestrel/agent-contract/workflows';
import { stageKind } from '@kestrel/agent-contract/workflows';
import { DEDUP_KEY_MAX, emptyRefsIn, filledParts, filledText, filledTextProblem, NOTIFY_TEXT_MAX, pagerFieldsOf, REQUEST_COMMENT_MAX, REQUEST_NOTES_PER_RUN, STEP_LABEL, stepOf, TICKET_TEXT_MAX, waitLine, waitUntil, writtenParts, type CreateSource, type StepAction, type StepParams, type TextSource, type TicketMoveTo, type WriteValue } from '@kestrel/agent-contract/workflows';
import { localMinute, zonedMinute } from '@kestrel/agent-contract/workflows';
import type { StoreValue } from '@kestrel/agent-contract/factories';
import { asStoredTickets, type Ticket } from '@kestrel/agent-contract/tickets';
import type { WorkflowActions } from './runner.ts';
import type { NotifyText, PagerParams } from './notify-send.ts';

/** A ticket change a step asks for on the ticket card. */
export type TicketProposal =
  | { change: TicketMoveTo; ticket: string }
  | { change: 'comment'; ticket: string; body: string }
  | { change: 'create'; source: CreateSource; in: string; title: string; body: string };

/** How a ticket card raised for a step stands. */
export type TicketCardState = { state: 'open' } | { state: 'answered'; line: string; key?: string } | { state: 'denied'; line: string };

export interface StepDeps {
  now(): number;
  /**
   * Tell the user through the channel named: `kestrel` when it is Kestrel's own notification (the run keeps it). `pager`: what
   * the step says for a PagerDuty channel, when it says any. Throws a Refused with the reason.
   */
  notify(run: Run, channel: string, message: NotifyText, pager?: PagerParams): Promise<{ kestrel: boolean; line: string }>;
  /** The ticket card: raised for the run (or carried out at once under a standing "Allow always"), then looked at. */
  tickets: {
    /** `pending`: an Allow of an earlier try of this visit is still changing the tracker; asked again once it ends. */
    propose(run: Run, stage: string, attempt: string, proposal: TicketProposal): Promise<{ card: string } | { done: string; key?: string } | { pending: true }>;
    card(run: Run, card: string): Promise<TicketCardState>;
    /** A ticket Kestrel holds by its full key (one a create-ticket step made), to keep on the run. */
    held?(key: string): Ticket | undefined;
    /** Hold again a ticket the run made, so a later step finds it after a restart or after it left the held list. */
    remember?(ticket: Ticket): Promise<void>;
  } | null;
  /** A comment or a label on the run's own open pull request (its lead's branch). Throws a Refused with the reason. */
  requests: {
    comment(run: Run, body: string): Promise<string>;
    label(run: Run, label: string): Promise<string>;
  } | null;
  /** The run's factory's store. Throws a Refused with the reason. */
  store: {
    write(factory: string, collection: string, id: string, fields: Record<string, StoreValue>, writer: string): Promise<void>;
    read(factory: string, collection: string, id: string): Promise<Readonly<Record<string, StoreValue>> | null>;
  } | null;
  /** Bring the factory's followup of this key up to date from a collection of its store: what it did, in a line. Throws a Refused with the reason. */
  followup?(run: Run, factory: string, step: { key: string; title: string; collection: string }): Promise<string>;
}

/**
 * The tickets a run's create-ticket steps made, by key, as Kestrel held them then (`data.made`): kept on the run itself, so
 * a later step of it still names its ticket after a restart, however many tickets other runs made meanwhile.
 */
function madeOf(run: Run): Record<string, Ticket> {
  const held = run.data.made;
  if (typeof held !== 'object' || held === null || Array.isArray(held)) return {};
  return Object.fromEntries(asStoredTickets(Object.values(held)).map((t) => [t.key, t]));
}

/** What a run keeps of each step's try, under `data.steps`. */
interface StepRecord {
  card?: string;
  done?: true;
}

const live = (run: Run): boolean => run.state === 'running' || run.state === 'waiting';

/** One try of a stage, as a step's record and its ticket card name it (the engine's own rule). */
export { attemptOf };

/**
 * How a ticket card a step raised stands with its run now. `live`: the run is at that try of that stage, so the card's
 * answer is the run's to act on. `paused`: it is, and the run is paused. `gone`: the run left that try (skipped, tried
 * again, stopped, ended, came round to the stage again), so the card must change nothing on the tracker.
 */
export type StepCardStand = 'live' | 'paused' | 'gone';
export function ticketCardStand(run: Run | null | undefined, stage: string, attempt: string): StepCardStand {
  if (!run || run.at !== stage || attemptOf(run, stage) !== attempt) return 'gone';
  if (run.state === 'paused') return 'paused';
  return live(run) ? 'live' : 'gone';
}

/** Whether a run has raised any ticket card: only then is there one to take down when it moves on. */
export const hasStepCards = (run: Run): boolean => Object.values((run.data.steps ?? {}) as Record<string, StepRecord>).some((s) => typeof s?.card === 'string');

/** The step a run is at, with its parameters. */
function stepAt(run: Run): { stage: string; name: string; prompt: string; step: { action: StepAction } & StepParams } | null {
  const stage = run.at ? run.def.stages[run.at] : undefined;
  if (!run.at || !stage || stageKind(stage.does) !== 'action') return null;
  const step = stepOf(stage.does);
  return step ? { stage: run.at, name: stage.name, prompt: stage.prompt, step } : null;
}

/** What a run's texts are made from: its answers by reference and each stage's last summary. */
export function textSourceOf(run: Run): TextSource {
  const summaries: Record<string, string> = {};
  for (const [id, rec] of Object.entries(run.stages)) if (rec.report?.summary) summaries[id] = rec.report.summary;
  return { id: run.id, workflowName: run.def.name, answers: flatAnswers(run), summaries };
}

/** The ticket a step acts on: its own `ticket`, else the run's (what came in from a ticket input), else the one it created last. */
export function ticketOfRun(run: Run, given: string | undefined): string | null {
  if (given) return filledText(given, textSourceOf(run)).trim() || null;
  if (typeof run.input.data?.ticket === 'string') return run.input.data.ticket;
  for (let i = run.history.length - 1; i >= 0; i--) {
    const id = run.history[i]!.stage;
    const key = run.answers[id]?.key;
    if (stepOf(run.def.stages[id]?.does)?.action === 'create-ticket' && typeof key === 'string' && key) return key;
  }
  return null;
}

/** A step that failed after it did something outside the run (a store write before its read failed): `landed` stands. */
class StepFailed extends Refused {
  constructor(message: string, readonly landed: Record<string, string> | undefined) {
    super(message);
  }
}

/** What a step says when a try of the same visit already did its outside effect. */
export const NOT_AGAIN = '(Done on an earlier try of this stage, so not done again.)';

/** When each visit of a wait stage resumes (`visitOf`), as decided when it was entered. */
function waitsOf(run: Run): Record<string, number> {
  const held = run.data.waits;
  if (typeof held !== 'object' || held === null || Array.isArray(held)) return {};
  return Object.fromEntries(Object.entries(held as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
}

/** The user's standing "Don't ask again" for a ticket change: the step takes its fail way at once, without retrying. */
export class StepDenied extends Refused {}

const NO_TICKET = 'This run has no ticket to act on: it did not come from a ticket and created none. Name one with "ticket".';
const firstWords = (text: string): string => (text.length > 200 ? `${text.slice(0, 199)}…` : text).replace(/\s+/g, ' ').trim();
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * What a notify step says for a PagerDuty channel, its dedup key filled in; null when it says nothing. A key is never cut
 * or left with a gap: either would make it another alert's, and one incident's page would be lost in another's.
 */
function pagerParamsOf(name: string, step: StepParams, source: TextSource, fill: (text: string, max: number, what: string) => string): PagerParams | null {
  if (pagerFieldsOf(step).length === 0) return null;
  const { event, severity } = step;
  const said = { ...(event ? { event } : {}), ...(severity ? { severity } : {}) };
  if (step.dedupKey === undefined) return said;
  const empty = emptyRefsIn(step.dedupKey, source);
  if (empty.length > 0) throw new Refused(`"${name}" was not sent: its dedup key uses ${empty.map((ref) => `{{${ref}}}`).join(', ')}, which has no value in this run.`);
  const dedupKey = fill(step.dedupKey, Number.POSITIVE_INFINITY, 'dedup key');
  if (dedupKey.length > DEDUP_KEY_MAX) throw new Refused(`"${name}" was not sent: its dedup key came out ${dedupKey.length} characters long, and PagerDuty takes at most ${DEDUP_KEY_MAX}.`);
  return { ...said, dedupKey };
}

export class StepActions implements WorkflowActions {
  constructor(private readonly deps: StepDeps) {}

  handles(run: Run): boolean {
    return live(run) && stepAt(run) !== null;
  }

  async pass(runs: readonly Run[], send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    for (const run of runs) await this.look(run, send).catch((error: unknown) => console.error('[kestrel] a workflow step could not be carried out', run.id, reasonOf(error)));
  }

  private async look(run: Run, send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    const at = stepAt(run);
    if (!at) return;
    const attempt = attemptOf(run, at.stage);
    const steps = (run.data.steps ?? {}) as Record<string, StepRecord>;
    const kept = steps[attempt] ?? {};
    const answer = (result: ActionResult) => send(run.id, { type: 'action', stage: at.stage, result, attempt }).catch(() => null);
    const keep = (change: StepRecord): RunData => ({ steps: { ...steps, [attempt]: { ...kept, ...change } } as unknown as RunData[string] });
    if (at.step.action === 'wait') return this.wait(run, at.stage, at.step, answer, keep);
    if (at.step.action === 'propose-ticket-move' || at.step.action === 'ticket-comment' || at.step.action === 'create-ticket') return this.ticket(run, at, attempt, kept, keep, answer);
    // Once per try: a step done and not yet moved on (the event is in the queue) is not done twice.
    if (run.state !== 'running' || kept.done) return;
    let result: ActionResult;
    try {
      result = await this.once(run, at);
    } catch (error) {
      result = { outcome: 'failed', reason: reasonOf(error), ...(error instanceof StepFailed ? { landed: error.landed } : {}) };
    }
    await answer(result.outcome === 'done' ? { ...result, data: { ...result.data, ...keep({ done: true }) } } : result);
  }

  /**
   * A step that is carried out at once: notify, a request note, store, followup. What a notify or store step did outside the run is
   * `landed` for this visit of its stage, so a Try again pressed while it was under way (or after a try that did it and
   * then failed) does not send the message again or write the record again.
   */
  private async once(run: Run, at: NonNullable<ReturnType<typeof stepAt>>): Promise<ActionResult> {
    const source = textSourceOf(run);
    const visit = visitOf(run, at.stage);
    const already = landedOf(run)[visit];
    const fill = (text: string, max: number, what: string): string => {
      const filled = filledText(text, source).trim();
      if (!filled) throw new Refused(`"${at.name}" has nothing to send: its ${what} came out empty.`);
      const problem = filledTextProblem(filled);
      if (problem) throw new Refused(problem);
      return filled.length > max ? `${filled.slice(0, max - 1)}…` : filled;
    };
    const { step } = at;
    switch (step.action) {
      case 'notify': {
        if (already !== undefined) return { outcome: 'done', summary: `${already} ${NOT_AGAIN}` };
        const text = fill(at.prompt, NOTIFY_TEXT_MAX, 'text');
        const written = (as: WriteValue) => writtenParts(filledParts(at.prompt, source), NOTIFY_TEXT_MAX, as);
        const pager = pagerParamsOf(at.name, step, source, fill);
        const sent = await this.deps.notify(run, step.channel!, { text, written }, ...(pager ? [pager] : []));
        const summary = `${sent.line}: ${firstWords(text)}`;
        // Kestrel's own notification is the run's `told`, which only the try the run acts on keeps: nothing landed outside.
        return { outcome: 'done', summary, ...(sent.kestrel ? { told: text } : { landed: { [visit]: summary } }) };
      }
      case 'request-comment':
      case 'request-label': {
        if (!this.deps.requests) throw new Refused('Pull request notes are not wired on this computer.');
        const used = typeof run.data.requestNotes === 'number' ? run.data.requestNotes : 0;
        if (used >= REQUEST_NOTES_PER_RUN) throw new Refused(`A run puts at most ${REQUEST_NOTES_PER_RUN} comments and labels on its pull request, and this one has.`);
        const line = step.action === 'request-comment'
          ? await this.deps.requests.comment(run, fill(at.prompt, REQUEST_COMMENT_MAX, 'comment'))
          : await this.deps.requests.label(run, fill(step.label!, 50, 'label'));
        // Counted as an addition, not `used + 1`: a late write of a try the user replaced still counts (onAction's `added`).
        return { outcome: 'done', summary: line, added: { requestNotes: 1 } };
      }
      case 'store':
        return this.store(run, at.name, step, source, visit, already);
      case 'followup': {
        // Not kept as `landed`: doing it again with the same records changes nothing.
        if (!this.deps.followup) throw new Refused('Followups are not wired on this computer.');
        if (!run.inFactory) throw new Refused(`"${at.name}" keeps a followup of the factory, and this run is in no factory.`);
        return { outcome: 'done', summary: await this.deps.followup(run, run.inFactory.id, { key: step.key!, title: step.title!, collection: step.collection! }) };
      }
      default:
        throw new Refused(`"${STEP_LABEL[step.action]}" is not carried out this way.`);
    }
  }

  /** Writes, then reads: what is read is recorded once, under the stage, and named in its history line. */
  private async store(run: Run, name: string, step: StepParams, source: TextSource, visit: string, already: string | undefined): Promise<ActionResult> {
    if (!this.deps.store) throw new Refused('The factory store is not wired on this computer.');
    if (!run.inFactory) throw new Refused(`"${name}" uses the factory's store, and this run is in no factory.`);
    const id = filledText(step.id!, source).trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Refused(`"${name}" would use the record "${id.slice(0, 80)}", which is not a record id (letters, digits, - or _).`);
    const lines: string[] = [];
    let landed: Record<string, string> | undefined;
    if (step.write && already !== undefined) lines.push(`${already} ${NOT_AGAIN}`);
    else if (step.write) {
      const fields: Record<string, StoreValue> = {};
      for (const [field, text] of Object.entries(step.write)) fields[field] = filledText(text, source).trim();
      const problem = filledTextProblem(JSON.stringify(fields));
      if (problem) throw new Refused(problem);
      await this.deps.store.write(run.inFactory.id, step.collection!, id, fields, `Run ${run.id} stage ${run.at}`);
      const wrote = `Wrote ${Object.keys(fields).join(', ')} to ${step.collection}/${id}.`;
      lines.push(wrote);
      landed = { [visit]: wrote };
    }
    const answers: Record<string, string> = {};
    if (step.read) {
      let record: Readonly<Record<string, StoreValue>> | null;
      try {
        record = await this.deps.store.read(run.inFactory.id, step.collection!, id);
      } catch (error) {
        // The write stands: a try of this visit after a failed read does not write it again.
        throw new StepFailed(reasonOf(error), landed);
      }
      for (const field of step.read) {
        const v = record?.[field];
        if (v === undefined) continue;
        answers[field] = Array.isArray(v) ? v.join(', ') : String(v);
      }
      const read = step.read.map((f) => `${f} = ${f in answers ? JSON.stringify(answers[f]!.slice(0, 80)) : '(not set)'}`).join('; ');
      lines.push(record ? `Read ${step.collection}/${id}: ${read}.` : `Read ${step.collection}/${id}: there is no such record, so nothing was set.`);
    }
    return { outcome: 'done', summary: lines.join(' '), answers, ...(landed ? { landed } : {}) };
  }

  /**
   * A wait: entered, it says when it resumes and waits, its time not counted; once that time has come, it passes. The time
   * is decided once per visit of its stage (`data.waits`, kept by the run from the waiting answer and from a wait under
   * way when Try again is pressed): Try again waits for the same time, never a fresh wait from now.
   */
  private async wait(run: Run, stage: string, step: StepParams, answer: (r: ActionResult) => Promise<unknown>, keep: (c: StepRecord) => RunData): Promise<void> {
    const now = this.deps.now();
    const done = (until: number) => answer({ outcome: 'done', summary: `Waited until ${new Date(until).toISOString()}.`, data: keep({ done: true }) });
    if (run.state === 'waiting' && run.wait?.until !== undefined) {
      if (now >= run.wait.until) await done(run.wait.until);
      return;
    }
    if (run.state !== 'running') return;
    const visit = visitOf(run, stage);
    const waits = waitsOf(run);
    const decided = waits[visit];
    if (decided !== undefined) {
      if (now >= decided) return void (await done(decided));
      return void (await answer({ outcome: 'waiting', wait: { line: waitLine(decided, step.zone), tone: 'working', until: decided } }));
    }
    const until = waitUntil(step, now, zonedMinute, localMinute);
    if ('problem' in until) return void (await answer({ outcome: 'failed', reason: until.problem }));
    // The run keeps this time for the visit (`data.waits`, shared/workflow-run.ts), even when a Try again overtakes this answer.
    await answer({ outcome: 'waiting', wait: { line: waitLine(until.at, step.zone), tone: 'working', until: until.at } });
  }

  /** A ticket step: asked on the ticket card while the run waits on the user; Allow passes it, Deny takes the fail way. */
  private async ticket(run: Run, at: NonNullable<ReturnType<typeof stepAt>>, attempt: string, kept: StepRecord, keep: (c: StepRecord) => RunData, answer: (r: ActionResult) => Promise<unknown>): Promise<void> {
    const tickets = this.deps.tickets;
    if (!tickets) {
      if (run.state === 'running') await answer({ outcome: 'failed', reason: 'Tickets are not wired on this computer.' });
      return;
    }
    // The ticket the run made, held on the run (`data.made`): kept with the key a created ticket is answered with.
    const madeData = (key: string | undefined): RunData => {
      const ticket = key ? tickets.held?.(key) : undefined;
      return ticket ? { made: { ...madeOf(run), [ticket.key]: ticket } as unknown as RunData[string] } : {};
    };
    if (kept.card) {
      if (run.state !== 'waiting') return;
      const card = await tickets.card(run, kept.card);
      if (card.state === 'answered') await answer({ outcome: 'done', summary: card.line, ...(card.key ? { answers: { key: card.key } } : {}), data: madeData(card.key) });
      else if (card.state === 'denied') await answer({ outcome: 'failed', reason: card.line, final: true });
      return;
    }
    if (run.state !== 'running' || kept.done) return;
    // Made at once on an earlier try of this visit (a standing Allow always) while the user pressed Try again: not again.
    const visit = visitOf(run, at.stage);
    const landed = landedOf(run);
    if (landed[visit] !== undefined) {
      const key = landed[`${visit}:key`];
      return void (await answer({ outcome: 'done', summary: `${landed[visit]} ${NOT_AGAIN}`, ...(key ? { answers: { key } } : {}), data: { ...madeData(key), ...keep({ done: true }) } }));
    }
    // A ticket this run made that Kestrel no longer holds (a restart, or many made since): held again from the run.
    if (at.step.action !== 'create-ticket' && tickets.remember) {
      const key = ticketOfRun(run, at.step.ticket);
      const made = key ? madeOf(run)[key] : undefined;
      if (made && !tickets.held?.(made.key)) {
        try {
          await tickets.remember(made);
        } catch (error) {
          return void (await answer({ outcome: 'failed', reason: reasonOf(error) }));
        }
      }
    }
    let proposed: Awaited<ReturnType<typeof tickets.propose>>;
    try {
      proposed = await tickets.propose(run, at.stage, attempt, this.proposalOf(run, at));
    } catch (error) {
      // A refusal the user already gave ("Don't ask again") is a no, not a try to repeat.
      return void (await answer({ outcome: 'failed', reason: reasonOf(error), ...(error instanceof StepDenied ? { final: true } : {}) }));
    }
    // Left as it is (running, nothing recorded): the Allow under way wakes the actions when it ends.
    if ('pending' in proposed) return;
    if ('done' in proposed) {
      // Changed on the tracker at once: kept for this visit whatever try the run is at when the answer lands.
      const made = { [visit]: proposed.done, ...(proposed.key ? { [`${visit}:key`]: proposed.key } : {}) };
      return void (await answer({ outcome: 'done', summary: proposed.done, ...(proposed.key ? { answers: { key: proposed.key } } : {}), data: { ...madeData(proposed.key), ...keep({ done: true }) }, landed: made }));
    }
    await answer({ outcome: 'waiting', wait: { line: `"${at.name}" waits for your answer on the ticket card.`, tone: 'needs-you' }, data: keep({ card: proposed.card }) });
  }

  private proposalOf(run: Run, at: NonNullable<ReturnType<typeof stepAt>>): TicketProposal {
    const source = textSourceOf(run);
    const text = (t: string, max: number): string => {
      const filled = filledText(t, source).trim();
      const problem = filledTextProblem(filled);
      if (problem) throw new Refused(problem);
      return filled.length > max ? `${filled.slice(0, max - 1)}…` : filled;
    };
    const { step } = at;
    if (step.action === 'create-ticket') {
      const title = text(step.title!, 256);
      if (!title) throw new Refused(`"${at.name}" would create a ticket with no title: its title came out empty.`);
      return { change: 'create', source: step.source!, in: step.in!, title, body: text(at.prompt, TICKET_TEXT_MAX) };
    }
    const ticket = ticketOfRun(run, step.ticket);
    if (!ticket) throw new Refused(NO_TICKET);
    if (step.action === 'ticket-comment') {
      const body = text(at.prompt, TICKET_TEXT_MAX);
      if (!body) throw new Refused(`"${at.name}" has no comment to add: its text came out empty.`);
      return { change: 'comment', ticket, body };
    }
    return { change: step.to!, ticket };
  }
}
