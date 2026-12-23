// The followups of the whole account (Matt, 2026-12-06: "There's just always one set of things."; design doc,
// "Followups are the account's"). Every followup, whichever computer's session offered it or wherever it was written,
// lives in one book (book.ts, shared/account-followups.ts), which followups-sync.ts shares with the account's other
// computers; every view reads it and every change (a check, an edit, an archive, a run's assignment, the pin) writes it.
// A checklist a reply offers is first saved on its turn (runtime `updateFollowup`) and taken into the book from there.
import { randomUUID } from 'node:crypto';
import { changeChecklist, readChecklist } from './edit.ts';
import type { FollowupBook } from './book.ts';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { stampSet } from '@kestrel/agent-contract/sidebar';
import { type FollowupRunner, type LetGo, letGoOf, bookWithChange, bookWithNew, bookWithRunner, runnerOf, followupOf, followupsOf, PIN_FIELD, pinnedOf, withKeys } from '../shared/account-followups.ts';
import { sessionAvailability, followupsView, type FollowupEntry, type FollowupRow, type FollowupsView } from '@kestrel/factories';
import type { Followup } from '@kestrel/agent-contract/core';
import type { FollowupRuns } from './runs.ts';
import { Refused } from '@kestrel/agent-contract/core';

export interface FollowupSaved {
  sessionId: string;
  turn: string;
  replyId: string | null;
  followup: Followup;
}

export interface FollowupsDeps {
  book: FollowupBook;
  /** What a window draws: this computer's sessions and the account's other computers' (`Workspace.view`). */
  workspace: { view(): Promise<WorkspaceState>; onChange(listener: () => void): () => void };
  runtime: { onFollowup(listener: (saved: FollowupSaved) => void): () => void };
}

const mint = (): string => randomUUID();

/** The book's followups as every view draws them. Pure. */
export function viewOfBook(book: Parameters<typeof followupsOf>[0], state: Pick<WorkspaceState, 'sessions' | 'archived'>): FollowupsView {
  const entries: FollowupEntry[] = [];
  const manual: FollowupRow[] = [];
  for (const { id, head, followup } of followupsOf(book)) {
    if (head.session !== null) {
      entries.push({ ...followup, sessionId: head.session, turn: head.turn, replyId: head.replyId, at: head.at, ...(head.anchors ? { anchors: head.anchors } : {}) });
      continue;
    }
    manual.push({ ...followup, id, turn: head.turn, at: head.at, sessionId: null, sessionTitle: '', projectId: head.project, archived: false, replyId: null });
  }
  return followupsView(entries, state.sessions, state.archived.sessions, pinnedOf(book), manual);
}

export class FollowupsService {
  runs?: FollowupRuns;
  private json: Promise<string> | null = null;
  private viewGeneration = 0;
  private lastPushed: string | null = null;
  private pushQueued = false;
  private readonly listeners = new Set<(json: string) => void>();
  private readonly unsubscribe: (() => void)[];

  constructor(private readonly deps: FollowupsDeps) {
    this.unsubscribe = [
      // A checklist saved on a turn: the next view takes it into the book (`taken`).
      deps.runtime.onFollowup(() => this.changed()),
      deps.book.onChange(() => this.changed()),
      // A session renamed, filed, archived or deleted, here or on another computer, changes what a row says.
      deps.workspace.onChange(() => this.changed()),
    ];
  }

  /** The transcripts' checklists the book does not hold yet, taken in; as the view used to read them, once per build. */
  private async taken(): Promise<void> {
    await this.deps.book.takeTranscripts().catch((error: unknown) => console.error('[kestrel] could not read the followups saved on transcripts', error instanceof Error ? error.message : error));
  }

  async view(): Promise<FollowupsView> {
    return JSON.parse(await this.viewJson()) as FollowupsView;
  }

  viewJson(): Promise<string> {
    const generation = this.viewGeneration;
    this.json ??= (async () => {
      await this.taken();
      const [book, state] = await Promise.all([this.deps.book.book(), this.deps.workspace.view()]);
      // A slower refresh must not publish the pre-archive snapshot after the new one.
      if (generation !== this.viewGeneration) return this.viewJson();
      return JSON.stringify(viewOfBook(book, state));
    })();
    const built = this.json;
    built.catch(() => { if (this.json === built) this.json = null; });
    return built;
  }

  /** A followup written by hand: made (`id` null), pinned as it is made, or changed. */
  async saveManual(id: string | null, body: Record<string, unknown>, internal = false): Promise<FollowupsView> {
    await this.taken();
    if (id !== null) {
      // The account's view: an archived session on another computer frees its item as one here does.
      const availability = sessionAvailability(await this.deps.workspace.view());
      await this.deps.book.change((book, now) => {
        const current = followupOf(book, id);
        if (!current || current.head.session !== null) throw new Refused('That followup is no longer listed.');
        return { book: bookWithChange(book, id, current.followup, withKeys(changeChecklist(current.followup, body, internal, availability), mint), now), answer: undefined };
      });
      return this.view();
    }
    let projectId: string | null = null;
    if (body.projectId != null) {
      const { projects } = await this.deps.workspace.view();
      const project = projects.find(p => p.id === body.projectId && !p.away);
      if (!project) throw new Refused('This project is no longer available.');
      projectId = project.id;
    }
    const checklist = withKeys(readChecklist(body), mint);
    const key = randomUUID();
    await this.deps.book.change((book, now) => ({
      book: stampSet(bookWithNew(book, key, { session: null, turn: key, project: projectId, replyId: null, at: now }, checklist, now), { [PIN_FIELD]: key }, now),
      answer: undefined,
    }));
    return this.view();
  }

  /** The one write of a change to a followup: a check, an edit, an archive, a run's assignment or completion. */
  async patch(row: Pick<FollowupRow, 'id'> & Partial<FollowupRow>, body: Record<string, unknown>, internal = true): Promise<FollowupRow> {
    await this.taken();
    const availability = sessionAvailability(await this.deps.workspace.view());
    const changed = await this.deps.book.change((book, now) => {
      const current = followupOf(book, row.id);
      if (!current) throw new Refused('The source followup is unavailable.');
      const next = withKeys(changeChecklist(current.followup, body, internal, availability), mint);
      const saved = bookWithChange(book, row.id, current.followup, next, now);
      return { book: internal && typeof body.runner === 'string' && next.runSessionId ? bookWithRunner(saved, row.id, { session: next.runSessionId, machine: body.runner }, now) : saved, answer: next };
    });
    const latest = (await this.view()).rows.find((entry) => entry.id === row.id);
    if (latest) return latest;
    // Its session is gone from the view since: what was saved, on the row as it was.
    return { ...(row as FollowupRow), ...changed };
  }

  /** A followup this computer let go of past its limit: where it came from; null when it is still here or never was. */
  async letGoOf(id: string): Promise<LetGo | null> {
    return letGoOf(await this.deps.book.book(), id);
  }

  /** Who runs a followup's list, as the book says it; null when it says nobody. */
  async runnerOf(id: string): Promise<FollowupRunner | null> {
    return runnerOf(await this.deps.book.book(), id);
  }

  /** Pin one followup (the one shown beside every page), or none. */
  async setPinned(id: string | null): Promise<FollowupsView> {
    if (id !== null && !(await this.view()).rows.some((row) => row.id === id && !row.followupArchived)) throw new Refused('That followup is no longer listed.');
    await this.deps.book.set({ [PIN_FIELD]: id });
    return this.view();
  }

  /** Told the view, whole, whenever it changes. */
  onChange(listener: (json: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.viewGeneration++;
    this.json = null;
    if (this.pushQueued) return;
    this.pushQueued = true;
    queueMicrotask(() => {
      this.pushQueued = false;
      if (!this.listeners.size) return;
      void this.viewJson().then((json) => {
        if (json === this.lastPushed) return;
        this.lastPushed = json;
        for (const listener of this.listeners) listener(json);
      }, () => undefined);
    });
  }

  close(): void {
    for (const stop of this.unsubscribe) stop();
    this.listeners.clear();
  }
}
