// The parts the account's agents ran (shared/agent-parts.ts), as this computer holds them: one row per part's session
// through the Persistence facade, this computer's and the other computers'. Each fact is one method, called from the
// place it already happens (a turn ending, a design card answered, review findings sent, a review round ending, a
// part passed to a fallback); a session no agent of the book ran is never counted. Nothing here reads a conversation.
//
// It is also the book the account's sync carries (connect/link/agent-parts-sync.ts): `book` gives the rows as fields,
// `saveBook` keeps what the pass worked out, and a fact written here asks for a pass.
import { mergeFields, keepFields, sameFields, sameStamped, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { LOCAL_PART_MACHINE, newPart, partOfField, partsAsFields, withFact, type AgentPart, type PartFact } from '../shared/agent-parts.ts';
import { isNotesKey, notesFieldsOf, notesKey, withOwnNotes, type NotesAnswers } from '@kestrel/agent-contract/shared/agent-notes';
import type { Persistence } from '../persistence/types.ts';

type PartsDb = Pick<Persistence, 'getSession' | 'listAgentParts' | 'getAgentPart' | 'putAgentPart' | 'deleteAgentParts' | 'transaction' | 'getSetting' | 'putSetting'>;

/** Where the notes answers are kept (shared/agent-notes.ts): every computer's, as fields, in one setting through the facade. */
const NOTES_SETTING = 'agent-notes';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class AgentParts {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly ownListeners = new Set<() => void>();
  /** This computer's id on the account, or `local` before it has one: whose a part written here is. */
  machine: () => string = () => LOCAL_PART_MACHINE;

  constructor(private readonly db: PartsDb, private readonly clock: () => number = Date.now) {}

  // ---- the facts, each written where it happens ---------------------------------------------------------------------

  /** A turn of the part ended complete. */
  finished(sessionId: string): Promise<void> {
    return this.note(sessionId, { kind: 'done' });
  }
  /** Its design was sent back (design-reviews.ts, where the card is answered). */
  sentBack(sessionId: string): Promise<void> {
    return this.note(sessionId, { kind: 'sent-back' });
  }
  /** Review findings were handed to it (delegation.ts, where `findingsText` is sent). */
  findings(sessionId: string, count: number): Promise<void> {
    return this.note(sessionId, { kind: 'findings', count });
  }
  /** A review of its work ended, after this many rounds. */
  rounds(sessionId: string, count: number): Promise<void> {
    return count > 0 ? this.note(sessionId, { kind: 'rounds', count }) : Promise.resolve();
  }
  /** It was passed on to a fallback because its runner could not run (`passOn`). */
  passedOn(sessionId: string): Promise<void> {
    return this.note(sessionId, { kind: 'fallback' });
  }
  /** A verify round's claims on its work, or that it tried (verify-reports.ts, when the round's report arrives). */
  claims(sessionId: string, tried: number, failed: number): Promise<void> {
    return tried > 0 ? this.note(sessionId, { kind: 'claims', tried, failed }) : Promise.resolve();
  }
  /** Tokens a turn of it used (where the turn's usage is recorded). */
  tokens(sessionId: string, count: number): Promise<void> {
    return count > 0 ? this.note(sessionId, { kind: 'tokens', count }) : Promise.resolve();
  }

  /**
   * One fact for one session's part: made on its first fact, from the session's record of the agent that ran it.
   * Never throws to its caller: a count that could not be written is logged, and the work it was part of goes on.
   */
  private note(sessionId: string, fact: PartFact): Promise<void> {
    return this.serial(async () => {
      let changed = false;
      await this.db.transaction(async (tx) => {
        const session = await tx.getSession(sessionId);
        if (!session?.ranBy) return;
        const now = this.clock();
        const before = (await tx.getAgentPart(sessionId)) ?? newPart({ session: sessionId, machine: this.machine(), agent: session.ranBy.id, version: session.ranBy.version, project: session.landedIn ?? session.startedIn ?? null }, now);
        const after = withFact(before, fact, now);
        if (after === before) return;
        await tx.putAgentPart(after);
        changed = true;
      });
      if (changed) this.told(true);
    }).catch((error: unknown) => console.error(`[kestrel] could not count a part of ${sessionId}: ${message(error)}`));
  }

  /** Every part held. */
  list(): Promise<AgentPart[]> {
    return this.db.listAgentParts();
  }

  // ---- which projects have notes (shared/agent-notes.ts) -------------------------------------------------------------

  /** Every computer's answers, as fields `n|<machine>|<agent>`. */
  async notes(): Promise<Fields> {
    const raw = await this.db.getSetting(NOTES_SETTING);
    if (!raw) return {};
    try {
      return notesFieldsOf(JSON.parse(raw) as Fields);
    } catch {
      return {};
    }
  }

  /** This computer's answers (agent-book/notes.ts), kept and sent when they changed; told only then. */
  setOwnNotes(answers: NotesAnswers): Promise<void> {
    return this.serial(async () => {
      const me = this.machine();
      const before = await this.notes();
      // Answers written before this computer had an account are its own: replaced by what it answers now.
      const start = me === LOCAL_PART_MACHINE ? before : Object.fromEntries(Object.entries(before).filter(([key]) => !key.startsWith(notesKey(LOCAL_PART_MACHINE, ''))));
      const next = withOwnNotes(start, me, answers, this.clock());
      if (sameFields(next, before)) return;
      await this.db.putSetting(NOTES_SETTING, JSON.stringify(next));
      this.told(true);
    });
  }

  // ---- the book the sync carries -------------------------------------------------------------------------------------

  async book(): Promise<Fields> {
    return { ...partsAsFields(await this.db.listAgentParts()), ...(await this.notes()) };
  }

  /** Keeps what a pass worked out; a part changed here since the pass read it stays as it is now, the later stamp winning. */
  saveBook(all: Fields, read: Fields): Promise<void> {
    const fields = keepFields(all, (key) => !isNotesKey(key));
    return this.serial(async () => {
      let changed = await this.saveNotes(keepFields(all, (key) => isNotesKey(key)), read);
      await this.db.transaction(async (tx) => {
        const latest = partsAsFields(await tx.listAgentParts());
        const since = keepFields(latest, (key, stamped) => !sameStamped(read[key], stamped));
        const next = Object.keys(since).length > 0 ? mergeFields([fields, since]) : fields;
        if (sameFields(next, latest)) return;
        const gone = Object.keys(latest).filter((key) => !(key in next));
        if (gone.length > 0) await tx.deleteAgentParts(gone.map((key) => key.slice(2)));
        for (const [key, stamped] of Object.entries(next)) {
          if (sameStamped(latest[key], stamped)) continue;
          const part = partOfField(key, stamped[0], stamped[1]);
          if (part) await tx.putAgentPart(part);
        }
        changed = true;
      });
      if (changed) this.told(false);
    });
  }

  /** The notes fields a pass worked out, kept as the parts are: one changed here since the pass read it stays as it is now. */
  private async saveNotes(fields: Fields, read: Fields): Promise<boolean> {
    const latest = await this.notes();
    const since = keepFields(latest, (key, stamped) => !sameStamped(read[key], stamped));
    const next = notesFieldsOf(Object.keys(since).length > 0 ? mergeFields([fields, since]) : fields);
    if (sameFields(next, latest)) return false;
    await this.db.putSetting(NOTES_SETTING, JSON.stringify(next));
    return true;
  }

  /** Told after every change, here or from the account. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Told after a fact written here, which the account has not seen yet. */
  onOwnChange(listener: () => void): () => void {
    this.ownListeners.add(listener);
    return () => this.ownListeners.delete(listener);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.catch(() => undefined);
    return next;
  }

  private told(own: boolean): void {
    for (const listener of this.listeners) listener();
    if (own) for (const listener of this.ownListeners) listener();
  }
}
