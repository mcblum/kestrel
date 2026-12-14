// A change to the session's ticket, as an optional action (docs/designs/tickets.md, section 7): move it
// to In progress or In review, or add a comment. Proposed by the agent through `ticket_update`, and by
// Kestrel itself when work on a ticket starts. It never blocks: the turn goes on whatever the user does.
//
// Allow makes the change; Allow always makes it and keeps that answer for this kind of change on this
// tracker; Deny leaves the ticket; Don't ask again leaves it and keeps that answer. The × is Deny. The
// standing answers are listed in Settings → Tickets, where each can be set back to Ask. A move made
// (asked or not) is said in the conversation with Undo, which moves it back the same way; a comment has
// no Undo, as a posted comment cannot be taken back from here. Every move goes through `moveTicket`.
import { alreadyAtOrPast, answerSourceOf, isTicketChange, MAX_TICKET_COMMENT, standingAnswer, TICKET_CHANGE_LABEL, type TicketChange } from '../shared/ticket-changes.ts';
import type { Ticket } from '../shared/tickets.ts';
import type { TicketMoved } from '../tickets/move.ts';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export const TICKET_KIND = 'ticket';

/** What the kind needs of the tickets: the session's ticket, and the changes, each through `moveTicket` or the source. */
export interface TicketKindDeps {
  /** The ticket the session works on, or why it has none Kestrel can change (tickets off, none attached, its tracker not connected). */
  ticketOf(sessionId: string): Promise<Ticket | { reason: string }>;
  ticketNamed?(key: string): Promise<Ticket>;
  /** Move the ticket to the tracker's first status of that category. Throws a `Refused` with the tracker's reason. */
  moveTo(key: string, category: Exclude<TicketChange, 'comment'>): Promise<TicketMoved>;
  /** Move it back to the status named (Undo). */
  moveBack(key: string, to: string): Promise<TicketMoved>;
  /** Add the comment. Throws a `Refused` with the tracker's reason. */
  comment(key: string, body: string): Promise<void>;
}

const BUTTONS = [
  { id: 'allow', label: 'Allow', primary: true },
  { id: 'always', label: 'Allow always' },
  { id: 'deny', label: 'Deny' },
  { id: 'never', label: 'Don’t ask again' },
];

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function draftOf(ticket: Ticket, change: TicketChange, body: string, reason: string, once: string) {
  const payload = { change, key: ticket.key, ref: ticket.ref, source: ticket.source, ...(body ? { body } : {}), ...(once ? { once } : {}) };
  // The comment itself, whole: what is allowed is what is read (Matt, 2026-11-23).
  if (change === 'comment') return { title: `Add this comment to ${ticket.ref}?`, ...(reason ? { reason } : {}), detail: body, payload, buttons: BUTTONS };
  const to = change === 'in-progress' ? 'In progress' : 'In review';
  return { title: `Move ${ticket.ref} to ${to}?`, reason: reason || `It is ${ticket.status.name} now.`, payload, buttons: BUTTONS };
}

const TICKET_BATCH_MAX = 80;
type TicketBatchItem = { key: string; ref: string; body: string };
type TicketBatch = { batch: string; items: TicketBatchItem[]; source: string; change: TicketChange };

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

export function ticketKind(deps: TicketKindDeps): SuggestionKind {
  return {
    kind: TICKET_KIND,
    kestrelOnly: true,
    dismiss: 'deny',
    async propose(ctx, payload): Promise<Proposal> {
      const change = payload.change;
      if (!isTicketChange(change)) return { type: 'refuse', reason: 'change must be "in-progress", "in-review" or "comment". Nothing else about a ticket is changed from here.' };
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
      return { type: 'show', draft: draftOf(ticket, change, body, str(payload.reason), once), ...(standing === 'always' ? { apply: 'allow' } : {}) };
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
        if (button === 'always' && failed.length === 0) await ctx.prefs.setTicketAnswer(change, answerSourceOf(source), 'always');
        const lines = [
          applied.length ? `${change === 'comment' ? 'Commented on' : 'Moved'} ${applied.join(', ')}` : '',
          failed.length ? `Could not apply: ${failed.join(' · ')}` : '',
        ];
        return { state: 'answered', line: lines.filter(Boolean).join('. '), ...(moved.length ? { undo: { moves: moved } } : {}) };
      }
      const { change, key, ref, source, body } = suggestion.payload as { change: TicketChange; key: string; ref: string; source: string; body?: string };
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
      if (button === 'always') await ctx.prefs.setTicketAnswer(change, answerSourceOf(source), 'always');
      return pressed;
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
