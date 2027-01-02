// The pre-made steps carried out (shared/workflow-steps.ts; Factories design, section 15, "Pre-made steps"): notify,
// the ticket steps, a comment or label on the run's pull request, wait, store, and followup. Like every action module it only
// carries out the stage a run is at and answers the engine with an event (done, waiting, failed); nothing here picks a
// stage or reads a `when`, and nothing names a workflow. Each step is carried out once per try of its stage (`attempt`,
// kept under `data.steps`), so a pass that looks again never sends twice. What writes outside the computer goes through
// the parts of Kestrel that already do it (`StepDeps`): Kestrel's own notification is the one news rule's, a channel's
// secret is read from Vault, a ticket change is the ticket card, a request note goes through the pull request host,
// the store through `FactoryStore`. The steps after a stage's work (`after`, shared/workflow-closing.ts) are carried out
// here too, by the same deliveries, for a run that is closing a visit. Tests give fakes for all of them; nothing here opens a socket.
import { Refused } from '@kestrel/agent-contract/core';
import { attemptOf, fieldScopeOf, flatAnswers, givenFor, landedOf, visitOf, type ActionResult, type Run, type RunData, type RunEvent } from '@kestrel/agent-contract/workflows';
import { afterTexts, closingAnswers, stepDoes, stepKeyOf, stepUnderWay, thisScope, type AfterResult } from '@kestrel/agent-contract/workflows';
import { stageKind } from '@kestrel/agent-contract/workflows';
import { artifactUrlStages, cutsWhole, DEDUP_KEY_MAX, emptyRefsIn, filledParts, filledText, filledTextProblem, NOTIFY_TEXT_MAX, pagerFieldsOf, REQUEST_COMMENT_MAX, REQUEST_NOTES_PER_RUN, severalLineRefs, STEP_LABEL, stepOf, stepTexts, TICKET_TEXT_MAX, waitLine, waitUntil, writtenParts, type CreateSource, type StepAction, type StepParams, type TextSource, type TicketMoveTo, type WriteValue } from '@kestrel/agent-contract/workflows';
import { localMinute, zonedMinute } from '@kestrel/agent-contract/workflows';
import { storeValueText, type StoreValue } from '@kestrel/agent-contract/factories';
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
  /** A run as it is now: a step that waited on something looks again before it does anything outside. */
  current(id: string): Promise<Run | null | undefined>;
  /**
   * Tell the user through the channel named: `kestrel` when it is Kestrel's own notification (the run keeps it). `pager`: what
   * the step says for a PagerDuty channel, when it says any. `how.still` is asked after each lookup and
   * before it is sent; `how.step` is the step after the run's stage that sends it. Throws a Refused with the reason.
   */
  notify(run: Run, channel: string, message: NotifyText, pager: PagerParams | undefined, how: { still(): Promise<void>; step?: { id: string; key: string } }): Promise<{ kestrel: boolean; line: string }>;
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
  /** A comment or a label on the run's own open pull request (its lead's branch), `still` asked once it is found. Throws a Refused with the reason. */
  requests: {
    comment(run: Run, body: string, still: () => Promise<void>): Promise<string>;
    label(run: Run, label: string, still: () => Promise<void>): Promise<string>;
  } | null;
  /** The run's factory's store. Throws a Refused with the reason. */
  store: {
    write(factory: string, collection: string, id: string, fields: Record<string, StoreValue>, writer: string): Promise<void>;
    read(factory: string, collection: string, id: string): Promise<Readonly<Record<string, StoreValue>> | null>;
  } | null;
  /**
   * The link that opens in Kestrel the artifact version a stage of the run saved last. Throws a Refused with the reason:
   * the stage saved none, or this computer's Kestrel Connect has no page to open one; a `NotSentYet` while the version is
   * still on its way to Kestrel Connect, which the step waits for.
   */
  artifactUrl?(run: Run, stage: string, since?: number): Promise<string>;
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
  if (!run || run.at !== stage || run.closing || attemptOf(run, stage) !== attempt) return 'gone';
  if (run.state === 'paused') return 'paused';
  return live(run) ? 'live' : 'gone';
}

/** Whether a run has raised any ticket card: only then is there one to take down when it moves on. */
export const hasStepCards = (run: Run): boolean => Object.values((run.data.steps ?? {}) as Record<string, StepRecord>).some((s) => typeof s?.card === 'string');

/** The step a run is at, with its parameters. */
function stepAt(run: Run): { stage: string; name: string; prompt: string; step: { action: StepAction } & StepParams } | null {
  const stage = run.at ? run.def.stages[run.at] : undefined;
  if (!run.at || !stage || run.closing || stageKind(stage.does) !== 'action') return null;
  const step = stepOf(stage.does);
  return step ? { stage: run.at, name: stage.name, prompt: stage.prompt, step } : null;
}

/** A delivery to carry out: an action stage's, or a step's after a stage. */
interface Doing {
  name: string;
  /** The message, for an action that sends one. */
  text: string;
  step: { action: StepAction } & StepParams;
  /** What it did outside the run is kept under this (`landed`), so it is not done again. */
  mark: string;
  /** What it says when it had been done already. */
  again: string;
  /** Who a store record says wrote it. */
  writer: string;
  source: TextSource;
  /** Every text of it that may name an artifact. */
  texts: readonly string[];
  /** Throws `Overtaken` when the run is no longer at it, and a Refused when its time is up. */
  still(): Promise<void>;
  after?: { id: string; key: string };
}

/** What a run's texts are made from: its answers by reference and each stage's last summary. */
export function textSourceOf(run: Run): TextSource {
  const summaries: Record<string, string> = {};
  for (const [id, rec] of Object.entries(run.stages)) if (rec.report?.summary) summaries[id] = rec.report.summary;
  const scope = fieldScopeOf(run.def);
  return { id: run.id, workflowName: run.def.name, answers: flatAnswers(run), declared: new Set(scope.keys()), severalLines: severalLineRefs(scope), summaries };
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
const STEP_NOT_AGAIN = '(Done on an earlier try of this step, so not done again.)';

/** When each visit of a wait stage resumes (`visitOf`), as decided when it was entered. */
function waitsOf(run: Run): Record<string, number> {
  const held = run.data.waits;
  if (typeof held !== 'object' || held === null || Array.isArray(held)) return {};
  return Object.fromEntries(Object.entries(held as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
}

/** The user's standing "Don't ask again" for a ticket change: the step takes its fail way at once, without retrying. */
export class StepDenied extends Refused {}

/** What a text links to is not on Kestrel Connect yet: the step waits for it, up to `SEND_WAIT_MS`, and sends nothing meanwhile. */
export class NotSentYet extends Refused {}

/** How long one try waits for what it links to: longer than a refused upload waits before it is tried again (5 minutes). */
export const SEND_WAIT_MS = 10 * 60_000;

/**
 * Whether a step (not a wait) may be carried out now: the run is at it, or waits only for what it links to. That wait is
 * the one with a deadline: a ticket card's has none.
 */
const mayStart = (run: Run): boolean => run.state === 'running' || (run.state === 'waiting' && run.wait?.until !== undefined);

/** How a delivery after a stage came out, as its run takes it. */
const afterResult = (result: ActionResult): AfterResult =>
  result.outcome === 'done' ? { outcome: 'done', line: result.summary ?? 'Done', ...(result.answers ? { answers: result.answers } : {}), ...(result.told ? { told: result.told } : {}), ...(result.landed ? { landed: result.landed } : {}) }
    : { outcome: 'failed', reason: 'reason' in result ? result.reason : 'It could not be carried out.' };

/** The run left the step (stopped, paused, skipped, tried again) while it looked up what it links to: nothing is done or said. */
class Overtaken extends Error {}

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

/** What a step came to that its run could not take (its store was unreadable): said again, never done again. */
interface Unsaid {
  run: string;
  event: Extract<RunEvent, { type: 'step' }>;
}

export class StepActions implements WorkflowActions {
  private readonly unsaid = new Map<string, Unsaid>();

  constructor(private readonly deps: StepDeps) {}

  handles(run: Run): boolean {
    return live(run) && (run.closing ? stepUnderWay(run) !== null : stepAt(run) !== null);
  }

  async pass(runs: readonly Run[], send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    for (const run of runs) await (run.closing ? this.after(run, send) : this.look(run, send)).catch((error: unknown) => console.error('[kestrel] a workflow step could not be carried out', run.id, reasonOf(error)));
  }

  /**
   * The step after a stage that a closing run is at, carried out once per try. What came of it is said to the run; a
   * result the run could not take is kept and said again at the next look, so what was sent is not sent twice for it.
   */
  private async after(listed: Run, send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void> {
    const say = async (event: Unsaid['event']): Promise<void> => {
      const key = `${listed.id}|${event.attempt}|${event.step}|${event.try}`;
      this.unsaid.set(key, { run: listed.id, event });
      await send(listed.id, event);
      this.unsaid.delete(key);
    };
    for (const { run, event } of [...this.unsaid.values()]) if (run === listed.id) await say(event);
    // The list is from before the runs in front of this one were looked at: a run stopped or paused meanwhile sends nothing.
    const run = await this.deps.current(listed.id);
    const at = run?.state === 'running' ? stepUnderWay(run) : null;
    if (!run || !at) return;
    const doing = this.stepDoing(run, at);
    const of = { type: 'step' as const, stage: at.stage, attempt: at.attempt, step: at.id, try: at.try };
    let result: AfterResult;
    try {
      // The timer may not have been heard yet: past its time, nothing of it is begun.
      await doing.still();
      result = afterResult(await this.once(run, doing));
    } catch (error) {
      if (error instanceof Overtaken) return;
      if (error instanceof NotSentYet) {
        // Looked at again when what it links to is there, until the step's own time is up.
        if (run.closing?.wait !== error.message) await say({ ...of, result: { outcome: 'waiting', line: error.message } });
        return;
      }
      result = { outcome: 'failed', reason: reasonOf(error), ...(error instanceof StepFailed && error.landed ? { landed: error.landed } : {}) };
    }
    await say({ ...of, result });
  }

  /** A step after a stage as a delivery: its texts may also name the stage it belongs to, as `this`. */
  private stepDoing(run: Run, at: NonNullable<ReturnType<typeof stepUnderWay>>): Doing {
    const base = textSourceOf(run);
    const scope = thisScope(at.stage, run.def.stages[at.stage]!, at.index, fieldScopeOf(run.def));
    const key = stepKeyOf(at.attempt, at.id);
    return {
      name: at.name, text: at.step.text ?? '', step: stepDoes(at.step), mark: key, again: STEP_NOT_AGAIN,
      writer: `Run ${run.id} stage ${at.stage} step ${at.id}`,
      source: { ...base, answers: closingAnswers(run), summaries: { ...base.summaries, [at.stage]: run.closing!.summary }, declared: new Set([...base.declared, ...scope.keys()]), severalLines: severalLineRefs(scope) },
      texts: afterTexts(at.step, '').map((t) => t.text),
      after: { id: at.id, key: `${run.id}/${key}` },
      still: async () => {
        const now = await this.deps.current(run.id);
        const there = now?.state === 'running' ? stepUnderWay(now) : null;
        if (!there || there.attempt !== at.attempt || there.id !== at.id || there.try !== at.try) throw new Overtaken();
        if (now!.deadline !== null && this.deps.now() >= now!.deadline) throw new Refused(`"${at.name}" was not carried out: its time was up before it began.`);
      },
    };
  }

  private stageDoing(run: Run, at: NonNullable<ReturnType<typeof stepAt>>): Doing {
    return {
      name: at.name, text: at.prompt, step: at.step, mark: visitOf(run, at.stage), again: NOT_AGAIN,
      writer: `Run ${run.id} stage ${run.at}`, source: textSourceOf(run),
      texts: stepTexts(run.def.stages[at.stage]?.does, at.prompt, at.stage).map((t) => t.text),
      still: () => this.stillAt(run, at.stage, at.name),
    };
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
    if (kept.done || !mayStart(run)) return;
    let result: ActionResult;
    try {
      result = await this.once(run, this.stageDoing(run, at));
    } catch (error) {
      if (error instanceof Overtaken) return;
      if (error instanceof NotSentYet) return this.waitForSent(run, answer, error);
      result = { outcome: 'failed', reason: reasonOf(error), ...(error instanceof StepFailed ? { landed: error.landed } : {}) };
    }
    await answer(result.outcome === 'done' ? { ...result, data: { ...result.data, ...keep({ done: true }) } } : result);
  }

  /**
   * What the step links to is not on Kestrel Connect yet: the run waits, no other run held up, and looks again whenever a
   * send ends (`ArtifactStore.onSent`) and at the deadline. Past it this try fails, and the next one waits afresh.
   */
  private async waitForSent(run: Run, answer: (r: ActionResult) => Promise<unknown>, pending: NotSentYet): Promise<void> {
    const now = this.deps.now();
    const until = (run.state === 'waiting' ? run.wait?.until : undefined) ?? now + SEND_WAIT_MS;
    if (now >= until) return void (await answer({ outcome: 'failed', reason: `${pending.message} Nothing was sent. Try again once Kestrel Connect has it.` }));
    if (run.state === 'waiting') return;
    await answer({ outcome: 'waiting', wait: { line: `${pending.message} Waiting for it.`, tone: 'working', until } });
  }

  /**
   * A step that is carried out at once: notify, a request note, store, followup. What a notify or store step did outside the run is
   * `landed` for this visit of its stage, so a Try again pressed while it was under way (or after a try that did it and
   * then failed) does not send the message again or write the record again.
   */
  private async once(run: Run, at: Doing): Promise<ActionResult> {
    const already = landedOf(run)[at.mark];
    // What already went out is not written again, so nothing is looked up for it.
    const source = already === undefined ? await this.sourceOf(run, at) : at.source;
    const fill = (text: string, max: number, what: string, body = false): string => {
      const parts = filledParts(text, source, body);
      if (cutsWhole(parts, max)) throw new Refused(`"${at.name}" was not sent: its ${what} came out longer than ${max} characters, which would cut off a link in it. Put the link first, or shorten the text.`);
      const filled = parts.map((p) => p.text).join('').trim();
      if (!filled) throw new Refused(`"${at.name}" has nothing to send: its ${what} came out empty.`);
      const problem = filledTextProblem(filled);
      if (problem) throw new Refused(problem);
      return filled.length > max ? `${filled.slice(0, max - 1)}…` : filled;
    };
    const { step } = at;
    switch (step.action) {
      case 'notify': {
        if (already !== undefined) return { outcome: 'done', summary: `${already} ${at.again}` };
        const text = fill(at.text, NOTIFY_TEXT_MAX, 'text', true);
        const written = (as: WriteValue) => writtenParts(filledParts(at.text, source, true), NOTIFY_TEXT_MAX, as);
        const pager = pagerParamsOf(at.name, step, source, fill);
        const message = { text, written };
        const sent = await this.deps.notify(run, step.channel!, message, pager ?? undefined, { still: at.still, ...(at.after ? { step: at.after } : {}) });
        const summary = `${sent.line}: ${firstWords(text)}`;
        // Kestrel's own notification is the run's `told`, which only the try the run acts on keeps: nothing landed outside.
        return { outcome: 'done', summary, ...(sent.kestrel ? { told: text } : { landed: { [at.mark]: summary } }) };
      }
      case 'request-comment':
      case 'request-label': {
        if (!this.deps.requests) throw new Refused('Pull request notes are not wired on this computer.');
        const used = typeof run.data.requestNotes === 'number' ? run.data.requestNotes : 0;
        if (used >= REQUEST_NOTES_PER_RUN) throw new Refused(`A run puts at most ${REQUEST_NOTES_PER_RUN} comments and labels on its pull request, and this one has.`);
        const line = step.action === 'request-comment'
          ? await this.deps.requests.comment(run, fill(at.text, REQUEST_COMMENT_MAX, 'comment', true), at.still)
          : await this.deps.requests.label(run, fill(step.label!, 50, 'label'), at.still);
        // Counted as an addition, not `used + 1`: a late write of a try the user replaced still counts (onAction's `added`).
        return { outcome: 'done', summary: line, added: { requestNotes: 1 } };
      }
      case 'store':
        return this.store(run, at, source, already);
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

  /** What a delivery's texts are made from, with the link to each artifact they name. */
  private async sourceOf(run: Run, at: Pick<Doing, 'source' | 'texts' | 'still'>): Promise<TextSource> {
    const { source } = at;
    const stages = artifactUrlStages(at.texts, source);
    // Read again though nothing is looked up: the run may have been stopped while an earlier one of the pass was carried out.
    if (stages.length === 0) {
      await at.still();
      return source;
    }
    const { artifactUrl } = this.deps;
    if (!artifactUrl) throw new Refused('Links to artifacts are not wired on this computer.');
    const urls = await Promise.all(stages.map(async (stage) => [stage, stage === 'this' && run.closing ? await artifactUrl(run, run.closing.stage, run.stages[run.closing.stage]?.enteredAt) : await artifactUrl(run, stage)] as const));
    await at.still();
    return { ...source, artifactUrls: Object.fromEntries(urls) };
  }

  /**
   * After a lookup that took a while and before the step acts: the run must still be at this try, not stopped, paused or
   * past it (closing, its stage's work is over and only the steps after it are carried out), and one that waited must be within its deadline (the computer may have slept past it). Too late is a failed
   * try, so only another try, the user's or a configured one, sends it.
   */
  private async stillAt(run: Run, stage: string, name: string): Promise<void> {
    const now = await this.deps.current(run.id);
    if (!now || now.closing || now.at !== stage || attemptOf(now, stage) !== attemptOf(run, stage) || !mayStart(now)) throw new Overtaken();
    if (now.state === 'waiting' && now.wait?.until !== undefined && this.deps.now() >= now.wait.until) {
      throw new Refused(`"${name}" was not sent: what it links to reached Kestrel Connect only after the time the step waits for it. Try again to send it now.`);
    }
  }

  /** Writes, then reads: what is read is recorded once, under the stage, and named in its history line. */
  private async store(run: Run, { name, step, mark, again, writer }: Doing, source: TextSource, already: string | undefined): Promise<ActionResult> {
    if (!this.deps.store) throw new Refused('The factory store is not wired on this computer.');
    if (!run.inFactory) throw new Refused(`"${name}" uses the factory's store, and this run is in no factory.`);
    // An id with a gap would be another record's: every run without the value would write the same one.
    const empty = emptyRefsIn(step.id!, source);
    if (empty.length > 0) throw new Refused(`"${name}" was not done: its record id uses ${empty.map((ref) => `{{${ref}}}`).join(', ')}, which has no value in this run.`);
    const id = filledText(step.id!, source).trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Refused(`"${name}" would use the record "${id.slice(0, 80)}", which is not a record id (letters, digits, - or _).`);
    const lines: string[] = [];
    let landed: Record<string, string> | undefined;
    if (step.write && already !== undefined) lines.push(`${already} ${again}`);
    else if (step.write) {
      const fields: Record<string, StoreValue> = {};
      for (const [field, text] of Object.entries(step.write)) fields[field] = filledText(text, source).trim();
      const problem = filledTextProblem(JSON.stringify(fields));
      if (problem) throw new Refused(problem);
      await this.deps.store.write(run.inFactory.id, step.collection!, id, fields, writer);
      const wrote = `Wrote ${Object.keys(fields).join(', ')} to ${step.collection}/${id}.`;
      lines.push(wrote);
      landed = { [mark]: wrote };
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
        const v = givenFor(record ?? undefined, field);
        if (v === undefined) continue;
        answers[field] = storeValueText(v, ', ');
      }
      const read = step.read.map((f) => `${f} = ${Object.hasOwn(answers, f) ? JSON.stringify(answers[f]!.slice(0, 80)) : '(not set)'}`).join('; ');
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
    if (kept.done || !mayStart(run)) return;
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
      proposed = await tickets.propose(run, at.stage, attempt, this.proposalOf(run, at, await this.sourceOf(run, this.stageDoing(run, at))));
    } catch (error) {
      if (error instanceof Overtaken) return;
      if (error instanceof NotSentYet) return this.waitForSent(run, answer, error);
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

  private proposalOf(run: Run, at: NonNullable<ReturnType<typeof stepAt>>, source: TextSource): TicketProposal {
    const text = (t: string, max: number, body = false): string => {
      const parts = filledParts(t, source, body);
      if (cutsWhole(parts, max)) throw new Refused(`"${at.name}" came out longer than ${max} characters, which would cut off a link in it. Put the link first, or shorten the text.`);
      const filled = parts.map((p) => p.text).join('').trim();
      const problem = filledTextProblem(filled);
      if (problem) throw new Refused(problem);
      return filled.length > max ? `${filled.slice(0, max - 1)}…` : filled;
    };
    const { step } = at;
    if (step.action === 'create-ticket') {
      const title = text(step.title!, 256);
      if (!title) throw new Refused(`"${at.name}" would create a ticket with no title: its title came out empty.`);
      return { change: 'create', source: step.source!, in: step.in!, title, body: text(at.prompt, TICKET_TEXT_MAX, true) };
    }
    const ticket = ticketOfRun(run, step.ticket);
    if (!ticket) throw new Refused(NO_TICKET);
    if (step.action === 'ticket-comment') {
      const body = text(at.prompt, TICKET_TEXT_MAX, true);
      if (!body) throw new Refused(`"${at.name}" has no comment to add: its text came out empty.`);
      return { change: 'comment', ticket, body };
    }
    return { change: step.to!, ticket };
  }
}
