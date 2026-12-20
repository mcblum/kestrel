// A change to the session's ticket, as an optional action (docs/designs/tickets.md, section 7): move it
// to In progress or In review, or add a comment. Proposed by the agent through `ticket_update`, and by
// Kestrel itself when work on a ticket starts. It never blocks: the turn goes on whatever the user does.
//
// Allow makes the change; Allow always makes it and keeps that answer for this kind of change on this
// tracker; Deny leaves the ticket; Don't ask again leaves it and keeps that answer. The × is Deny. The
// standing answers are listed in Settings → Tickets, where each can be set back to Ask. A move made
// (asked or not) is said in the conversation with Undo, which moves it back the same way; a comment has
// no Undo, as a posted comment cannot be taken back from here. Every move goes through `moveTicket`.
//
// A workflow's ticket steps raise the same card (Factories design, section 15, "Pre-made steps"): a move or a comment on a
// named ticket, or creating a ticket, which only a step asks for. Its payload names the run (`run`), and the run waits on
// the card: whatever is answered, the run is told (`stepAnswered`), and Deny is its fail way. A ticket created is said with
// its key on the card (`created`), which the run records.
import { alreadyAtOrPast, answerSourceOf, isTicketChange, MAX_TICKET_COMMENT, standingAnswer, TICKET_CHANGE_LABEL, type TicketChange, type TicketMoveTo } from '../shared/ticket-changes.ts';
import { CREATE_SOURCES, STEP_CARD_GONE, STEP_CARD_PAUSED, TICKET_TITLE_MAX } from '@kestrel/agent-contract/shared/workflow-steps';
import { Refused } from '@kestrel/agent-contract/refused';
import type { NewTicket } from '../tickets/source.ts';
import type { Ticket } from '@kestrel/agent-contract/shared/tickets';
import type { TicketMoved } from '../tickets/move.ts';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export const TICKET_KIND = 'ticket';

/** What the kind needs of the tickets: the session's ticket, and the changes, each through `moveTicket` or the source. */
export interface TicketKindDeps {
  /** The ticket the session works on, or why it has none Kestrel can change (tickets off, none attached, its tracker not connected). */
  ticketOf(sessionId: string): Promise<Ticket | { reason: string }>;
  ticketNamed?(key: string): Promise<Ticket>;
  /** Move the ticket to the tracker's first status of that category. Throws a `Refused` with the tracker's reason. */
  moveTo(key: string, category: TicketMoveTo): Promise<TicketMoved>;
  /** Move it back to the status named (Undo). */
  moveBack(key: string, to: string): Promise<TicketMoved>;
  /** Add the comment. Throws a `Refused` with the tracker's reason. */
  comment(key: string, body: string): Promise<void>;
  /** Create a ticket in the tracker named (a workflow's create-ticket step). Throws a `Refused` with the reason. */
  create?(tracker: string, ticket: NewTicket): Promise<Ticket>;
  /**
   * A card a workflow's step raised was answered: the run waiting on it looks again. `step` is the card's try and what the
   * press did (`pressed`, absent when it failed), with the run's computer when that is another (`runOn`, set by
   * workflows/run-lead.ts when the run's lead is here and the run there): the answer is sent there.
   */
  stepAnswered?(run: string, step?: { stage: string; attempt: string; runOn?: string; pressed?: Pressed }): void;
  /**
   * How a card a workflow's step raised stands with its run now (workflows/step-actions.ts `ticketCardStand`): asked at
   * the moment of an Allow, before anything is changed on the tracker.
   */
  stepStand?(step: { run: string; stage: string; attempt: string; runOn?: string }): Promise<'live' | 'paused' | 'gone'>;
  /** Where an Allow on a step's card is tracked while it changes the tracker, and what it did (`StepPresses`). */
  presses?: StepPresses;
}

/** One visit of a stage, from a try of it (`attemptOf`'s `stage:runs:tries`): every try of the visit shares it. */
export const visitOfAttempt = (attempt: string): string => attempt.slice(0, Math.max(0, attempt.lastIndexOf(':')));

/**
 * The Allows on a workflow step's ticket cards while they change the tracker, and what each did, by the visit of its
 * stage. A Try again pressed while an Allow is under way starts a new try of the same visit: that try waits for the Allow
 * (`settled`) and takes what it did (`landed`), so the ticket is created or the comment posted once, never again.
 */
export class StepPresses {
  private readonly inFlight = new Map<string, Set<Promise<unknown>>>();
  private readonly done = new Map<string, { line: string; key?: string }>();

  private static at(run: string, stage: string): string {
    return `${run}|${stage}`;
  }

  /** An Allow on a card of this run's stage, tracked until it settles. */
  track<T>(run: string, stage: string, work: Promise<T>): Promise<T> {
    const at = StepPresses.at(run, stage);
    const set = this.inFlight.get(at) ?? new Set();
    // Untracked before whoever awaits it goes on, so the run woken after it (`stepAnswered`) finds it settled.
    const tracked = work.finally(() => {
      set.delete(tracked);
      if (set.size === 0 && this.inFlight.get(at) === set) this.inFlight.delete(at);
    });
    set.add(tracked);
    this.inFlight.set(at, set);
    return tracked;
  }

  /** Whether an Allow on a card of this run's stage is under way now. */
  busy(run: string, stage: string): boolean {
    return (this.inFlight.get(StepPresses.at(run, stage))?.size ?? 0) > 0;
  }

  /** What an Allow changed on the tracker for this visit (`visitOfAttempt`). */
  land(run: string, visit: string, line: string, key?: string): void {
    this.done.set(`${run}|${visit}`, { line, ...(key ? { key } : {}) });
  }

  landed(run: string, visit: string): { line: string; key?: string } | undefined {
    return this.done.get(`${run}|${visit}`);
  }
}

const BUTTONS = [
  { id: 'allow', label: 'Allow', primary: true },
  { id: 'always', label: 'Allow always' },
  { id: 'deny', label: 'Deny' },
  { id: 'never', label: 'Don’t ask again' },
];

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function draftOf(ticket: Ticket, change: Exclude<TicketChange, 'create'>, body: string, reason: string, once: string, step: Record<string, string> = {}) {
  const payload = { change, key: ticket.key, ref: ticket.ref, source: ticket.source, ...(body ? { body } : {}), ...(once ? { once } : {}), ...step };
  // The comment itself, whole: what is allowed is what is read (Matt, 2026-11-23).
  if (change === 'comment') return { title: `Add this comment to ${ticket.ref}?`, ...(reason ? { reason } : {}), detail: body, payload, buttons: BUTTONS };
  const to = change === 'in-progress' ? 'In progress' : 'In review';
  return { title: `Move ${ticket.ref} to ${to}?`, reason: reason || `It is ${ticket.status.name} now.`, payload, buttons: BUTTONS };
}

const TICKET_BATCH_MAX = 80;
type TicketBatchItem = { key: string; ref: string; body: string };
type TicketBatch = { batch: string; items: TicketBatchItem[]; source: string; change: Exclude<TicketChange, 'create'> };

function batchDraft(batch: TicketBatch, reason: string) {
  const { items, change } = batch;
  const refs = items.map(({ ref }) => ref).join(', ');
  const title = change === 'comment' ? `Comment on ${items.length} ticket${items.length === 1 ? '' : 's'}?`
    : `${TICKET_CHANGE_LABEL[change]} for ${items.length} ticket${items.length === 1 ? '' : 's'}?`;
  const detail = change !== 'comment' ? refs : items.every(({ body }) => body === items[0]?.body)
    ? `${refs}

${items[0]?.body ?? ''}`
    : items.map(({ ref, body }) => `${ref}
${body}`).join('\n\n');
  return { title, detail, reason, buttons: BUTTONS, payload: batch };
}

/** The card asking to create a ticket, its title and description whole: what is allowed is what is read. */
function createDraft(tracker: string, where: string, title: string, body: string, step: Record<string, string>) {
  return {
    title: `Create a ticket in ${where}?`,
    reason: `A workflow step asks to create it in ${tracker === 'github' ? 'GitHub' : tracker === 'gitlab' ? 'GitLab' : tracker === 'jira' ? 'Jira' : 'Linear'}.`,
    detail: body ? `${title}\n\n${body}` : title,
    payload: { change: 'create', source: tracker, in: where, title, ...(body ? { body } : {}), ...step },
    buttons: BUTTONS,
  };
}

/**
 * Keep an Allow always after the tracker already changed. Its failure never undoes the answer: what changed stays recorded
 * on the card (and for a workflow step, against its visit), so nothing is changed again; the line says it was not kept.
 */
async function keepAlways(save: () => Promise<unknown>): Promise<string> {
  try {
    await save();
    return '';
  } catch (error) {
    return `Allow always was not kept (${error instanceof Error ? error.message : String(error)}), so it will ask next time`;
  }
}

/** What a step's card carries to find its run again. */
function stepOfPayload(payload: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['run', 'stage', 'attempt', 'runOn'] as const) if (typeof payload[key] === 'string' && payload[key]) out[key] = payload[key] as string;
  return out;
}

export function ticketKind(deps: TicketKindDeps): SuggestionKind {
  const kind = baseTicketKind(deps);
  return {
    ...kind,
    async press(ctx, suggestion, button, ...rest) {
      const run = typeof suggestion.payload.run === 'string' ? suggestion.payload.run : null;
      // A step's card changes the tracker only while its run is still at the try that raised it: a run that was skipped
      // past it, tried it again or stopped has left the card behind, and an Allow on it then changes nothing.
      if (run && deps.stepStand && (button === 'allow' || button === 'always')) {
        const stand = await deps.stepStand({ run, stage: str(suggestion.payload.stage), attempt: str(suggestion.payload.attempt), ...(str(suggestion.payload.runOn) ? { runOn: str(suggestion.payload.runOn) } : {}) });
        // Not a Refused: the card is taken down with this line (suggestions/service.ts).
        if (stand === 'gone') throw new Error(STEP_CARD_GONE);
        if (stand === 'paused') throw new Refused(STEP_CARD_PAUSED);
      }
      const stage = str(suggestion.payload.stage);
      const attempt = str(suggestion.payload.attempt);
      const runOn = str(suggestion.payload.runOn);
      let result: Pressed | undefined;
      const work = (async () => {
        const pressed = await kind.press(ctx, suggestion, button, ...rest);
        result = pressed;
        // Changed on the tracker: kept for this visit, so a try of it started meanwhile does not change it again.
        if (run && pressed.state === 'answered' && attempt) {
          const created = pressed.payload?.created;
          deps.presses?.land(run, visitOfAttempt(attempt), pressed.line ?? 'Done', typeof created === 'string' ? created : undefined);
        }
        return pressed;
      })();
      try {
        return await (run && stage && deps.presses ? deps.presses.track(run, stage, work) : work);
      } finally {
        if (run) deps.stepAnswered?.(run, { stage, attempt, ...(runOn ? { runOn } : {}), ...(result ? { pressed: result } : {}) });
      }
    },
  };
}

function baseTicketKind(deps: TicketKindDeps): SuggestionKind {
  return {
    kind: TICKET_KIND,
    kestrelOnly: true,
    dismiss: 'deny',
    async propose(ctx, payload): Promise<Proposal> {
      const change = payload.change;
      if (!isTicketChange(change)) return { type: 'refuse', reason: 'change must be "in-progress", "in-review" or "comment". Nothing else about a ticket is changed from here.' };
      const step = stepOfPayload(payload);
      if (change === 'create') {
        // Only a workflow's create-ticket step creates a ticket; an agent's ticket_update never does.
        if (!step.run || !deps.create) return { type: 'refuse', reason: 'change must be "in-progress", "in-review" or "comment". Nothing else about a ticket is changed from here.' };
        const tracker = str(payload.source);
        if (!(CREATE_SOURCES as readonly string[]).includes(tracker)) return { type: 'refuse', reason: `A ticket is created in one of: ${CREATE_SOURCES.join(', ')}.` };
        const title = str(payload.title);
        const where = str(payload.in);
        const description = str(payload.body);
        if (!title || title.length > TICKET_TITLE_MAX) return { type: 'refuse', reason: `A ticket's title is 1 to ${TICKET_TITLE_MAX} characters.` };
        if (!where) return { type: 'refuse', reason: 'Say where the ticket goes, as in.' };
        if (description.length > MAX_TICKET_COMMENT) return { type: 'refuse', reason: `A ticket's description is at most ${MAX_TICKET_COMMENT} characters.` };
        const standing = standingAnswer(await ctx.prefs.ticketAnswers(), 'create', tracker);
        if (standing === 'never') return { type: 'skip', text: 'The user chose not to be asked to create tickets on this tracker.' };
        return { type: 'show', draft: createDraft(tracker, where, title, description, step), ...(standing === 'always' ? { apply: 'allow' } : {}) };
      }
      const body = str(payload.body);
      if (change === 'comment' && !body) return { type: 'refuse', reason: 'Give the comment to add, as body.' };
      if (body.length > MAX_TICKET_COMMENT) return { type: 'refuse', reason: `A comment is at most ${MAX_TICKET_COMMENT} characters.` };
      const key = str(payload.key);
      const ticket = key && deps.ticketNamed ? await deps.ticketNamed(key) : await deps.ticketOf(ctx.sessionId);
      if ('reason' in ticket) return { type: 'refuse', reason: ticket.reason };
      if (change !== 'comment' && alreadyAtOrPast(ticket.status.category, change)) return { type: 'skip', text: `${ticket.ref} is already ${ticket.status.name}, so nothing was proposed. Carry on.` };
      const standing = standingAnswer(await ctx.prefs.ticketAnswers(), change, ticket.source);
      if (standing === 'never') return { type: 'skip', text: `The user chose not to be asked to ${TICKET_CHANGE_LABEL[change].toLowerCase()} on this tracker. Leave ${ticket.ref} as it is and carry on.` };
      if (key && typeof payload.batch === 'string') {
        const item = { key: ticket.key, ref: ticket.ref, body };
        const batch = payload.batch;
        const earlier = ctx.messages.map((m) => m.suggestion).find((s) => s?.kind === TICKET_KIND &&
          s.state === 'open' && s.payload.batch === batch && s.payload.change === change &&
          typeof s.payload.source === 'string' && answerSourceOf(s.payload.source) === answerSourceOf(ticket.source));
        const items = Array.isArray(earlier?.payload.items) ? earlier.payload.items as TicketBatchItem[] : [];
        if (items.some((previous) => previous.key === item.key && previous.body === item.body)) return { type: 'skip', text: 'That ticket is already on the user’s card.' };
        if (items.length >= TICKET_BATCH_MAX) return { type: 'refuse', reason: `This card already names ${TICKET_BATCH_MAX} tickets. Let the user answer it before adding more.` };
        const draft = batchDraft({ batch, items: [...items, item], source: ticket.source, change }, str(payload.reason));
        return { type: 'show', draft, ...(earlier ? { replace: earlier.id } : standing === 'always' ? { apply: 'allow' } : {}) };
      }
      // `once` names a moment (a pull request, the work finished): proposed once for the ticket, whatever was answered.
      const once = str(payload.once);
      const earlier = ctx.messages.flatMap((m) => (m.suggestion?.kind === TICKET_KIND && m.suggestion.payload.change === change && m.suggestion.payload.key === ticket.key ? [m.suggestion] : []));
      const same = once ? earlier.filter((e) => e.payload.once === once) : earlier;
      if (once && same.length > 0) return { type: 'skip', text: 'That was proposed once already. Carry on.' };
      if (same.some((e) => e.state === 'open')) return { type: 'skip', text: 'The user has already been asked about that. Carry on.' };
      return { type: 'show', draft: draftOf(ticket, change, body, str(payload.reason), once, step), ...(standing === 'always' ? { apply: 'allow' } : {}) };
    },
    async press(ctx, suggestion, button): Promise<Pressed> {
      const batch = suggestion.payload as Partial<TicketBatch>;
      if (batch.items && batch.change && batch.source) {
        const { items, change, source } = batch;
        const refs = items.map(({ ref }) => ref).join(', ');
        if (button === 'deny' || button === 'never') {
          if (button === 'never') await ctx.prefs.setTicketAnswer(change, answerSourceOf(source), 'never');
          return { state: 'dismissed', line: `Left ${refs} as they were${button === 'never' ? ' and won’t ask again' : ''}` };
        }
        if (button !== 'allow' && button !== 'always') throw new Error(`A ticket suggestion has no button "${button}".`);
        const moved: { key: string; ref: string; from: string }[] = [];
        const failed: string[] = [];
        const applied: string[] = [];
        for (const item of items) {
          try {
            if (change === 'comment') await deps.comment(item.key, item.body);
            else {
              const move = await deps.moveTo(item.key, change);
              moved.push({ key: item.key, ref: item.ref, from: move.from.name });
            }
            applied.push(item.ref);
          } catch (error) {
            failed.push(`${item.ref}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        const kept = button === 'always' && failed.length === 0 ? await keepAlways(() => ctx.prefs.setTicketAnswer(change, answerSourceOf(source), 'always')) : '';
        const lines = [
          applied.length ? `${change === 'comment' ? 'Commented on' : 'Moved'} ${applied.join(', ')}` : '',
          failed.length ? `Could not apply: ${failed.join(' · ')}` : '',
          kept,
        ];
        return { state: 'answered', line: lines.filter(Boolean).join('. '), ...(moved.length ? { undo: { moves: moved } } : {}) };
      }
      if (suggestion.payload.change === 'create') {
        const p = suggestion.payload as { source: string; in: string; title: string; body?: string };
        if (button === 'deny') return { state: 'dismissed', line: 'No ticket was created' };
        if (button === 'never') {
          await ctx.prefs.setTicketAnswer('create', answerSourceOf(p.source), 'never');
          return { state: 'dismissed', line: 'No ticket was created, and won’t ask again (Settings → Tickets)' };
        }
        if (button !== 'allow' && button !== 'always') throw new Error(`A ticket suggestion has no button "${button}".`);
        if (!deps.create) throw new Error('Tickets cannot be created here.');
        const made = await deps.create(p.source, { in: p.in, title: p.title, body: p.body ?? '' });
        const kept = button === 'always' ? await keepAlways(() => ctx.prefs.setTicketAnswer('create', answerSourceOf(p.source), 'always')) : '';
        return { state: 'answered', line: `Created ${made.ref}${kept ? `. ${kept}` : ''}`, payload: { created: made.key, createdRef: made.ref }, ...(made.url ? { link: made.url } : {}) };
      }
      const { change, key, ref, source, body } = suggestion.payload as { change: Exclude<TicketChange, 'create'>; key: string; ref: string; source: string; body?: string };
      if (button === 'deny') return { state: 'dismissed', line: `Left ${ref} as it is` };
      if (button === 'never') {
        await ctx.prefs.setTicketAnswer(change, answerSourceOf(source), 'never');
        return { state: 'dismissed', line: `Left ${ref} as it is, and won’t ask again (Settings → Tickets)` };
      }
      if (button !== 'allow' && button !== 'always') throw new Error(`A ticket suggestion has no button "${button}".`);
      // The change first: when the tracker refuses, no standing answer is kept for it.
      let pressed: Pressed;
      if (change === 'comment') {
        await deps.comment(key, body ?? '');
        pressed = { state: 'answered', line: `Commented on ${ref}` };
      } else {
        const moved = await deps.moveTo(key, change);
        pressed = { state: 'answered', line: `Moved ${ref} to ${moved.to.name}`, undo: { from: moved.from.name } };
      }
      const kept = button === 'always' ? await keepAlways(() => ctx.prefs.setTicketAnswer(change, answerSourceOf(source), 'always')) : '';
      return kept ? { ...pressed, line: `${pressed.line}. ${kept}` } : pressed;
    },
    async undo(_ctx, suggestion): Promise<string> {
      if (Array.isArray(suggestion.undo?.moves)) {
        const lines: string[] = [];
        for (const item of suggestion.undo.moves as { key: string; ref: string; from: string }[]) {
          try {
            const moved = await deps.moveBack(item.key, item.from);
            lines.push(`Moved ${item.ref} back to ${moved.to.name}`);
          } catch (error) {
            lines.push(`Could not move ${item.ref} back: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        return lines.join(' · ');
      }
      const { key, ref } = suggestion.payload as { key: string; ref: string };
      const from = String(suggestion.undo?.from ?? '');
      const moved = await deps.moveBack(key, from);
      return `Moved ${ref} back to ${moved.to.name}`;
    },
  };
}
