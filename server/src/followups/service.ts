// The followups of the whole account (Matt, 2026-12-06: "There's just always one set of things."; design doc,
// "Followups are the account's"). Every followup, whichever computer's session offered it or wherever it was written,
// lives in one book (book.ts, shared/account-followups.ts), which followups-sync.ts shares with the account's other
// computers; every view reads it and every change (a check, an edit, an archive, a run's assignment, the pin) writes it.
// A checklist a reply offers is first saved on its turn (runtime `updateFollowup`) and taken into the book from there.
import { randomUUID } from 'node:crypto';
import { HELD_BY_HAND } from './words.ts';
import { changeChecklist, CHOOSE_FIRST, readChecklist } from './edit.ts';
import { planSessionsIn } from './plan-sessions.ts';
import type { FollowupBook } from './book.ts';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { stampSet, type Fields } from '@kestrel/agent-contract/sidebar';
import { type FollowupRunner, type LetGo, factoryOfFollowup, letGoOf, bookWithChange, bookWithHead, bookWithNew, bookWithRunner, runnerOf, followupOf, followupsOf, outlineFits, PIN_FIELD, pinnedOf, withKeys, wasDeletedAsQuestion } from '../shared/account-followups.ts';
import { bookWithByHand, bookWithPlan, byHandsOf, planOf, plansOf } from '../shared/followup-plan-fields.ts';
import { byHandStands, heldBy, keptSettings, sessionAvailability, followupsView, type FollowupEntry, type FollowupRow, type FollowupsView, layoutOf, needsDecision, planItems } from '@kestrel/factories';
import { EMPTY_PLAN, type ByHand, type Followup, type FollowupPlan, type RunInstructions } from '@kestrel/agent-contract/core';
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

export const PLAN_HAS_ITEM = 'The run plan has started this item already. Open the plan to follow it.';

export const HAS_SESSION = 'This item already has a session. Archive that session to start another.';

type Availability = ReturnType<typeof sessionAvailability>;

export const CHOICE_IN_PLAN = 'The run plan has this choice. Remove it from the plan to change it.';

/** Throws where an answer would change under a plan that has it: what the user confirms there stays what they saw. */
function checkChoiceFree(book: Fields, id: string, followup: Followup, body: Record<string, unknown>, state: Pick<WorkspaceState, 'sessions' | 'archived'>, now: number): void {
  if (body.choose === undefined) return;
  const key = (body.choose as { key?: unknown } | null)?.key;
  const item = followup.items.find((entry) => entry.key === key);
  const plan = planOf(book, id);
  if (!item || !plan) return;
  checkPlanLetsGo(book, id, item, sessionAvailability(state));
  if (byHandsOf(book, id, item.key!).some((hold) => stands(hold, sessionAvailability(state), now))) throw new Refused(HELD_BY_HAND);
  if (planItems(layoutOf(plan, followup, { sessionOf: planSessionsIn(state), now })).some((entry) => entry.key === key)) throw new Refused(CHOICE_IN_PLAN);
}

/** Throws while the plan has an item: a try of it is starting, a factory is asked for it, or its session is not known to be archived. */
function checkPlanLetsGo(book: Fields, id: string, item: Followup['items'][number], availability: Availability, session?: unknown): void {
  const held = item.checked ? [] : Object.values(planOf(book, id)?.work ?? {}).flatMap((work) => heldBy(work, item.key!) ?? []);
  if (held.some((w) => w.id !== session && (w.state === 'starting' || (w.state === 'started' && (w.kind === 'request' || availability(w.id) !== 'archived'))))) throw new Refused(PLAN_HAS_ITEM);
}

/** Too large for one record, a list would leave the account's other computers. */
export const LIST_IS_FULL = 'This list is as long as a followup can be. Shorten some details or remove some items first.';

function checkFits(id: string, before: Followup | null, after: Followup): void {
  if ((!before || outlineFits(id, before)) && !outlineFits(id, after)) throw new Refused(LIST_IS_FULL);
}

export const WAS_A_QUESTION = 'This item was a question with options, which this window is too old to put back. Reload the window or update Kestrel, then add the question again.';

/** Throws where an item comes back without the question it was deleted with: Undo in a window from before questions, which would make it ordinary work. */
function checkQuestionsKept(book: Fields, id: string, before: Followup, after: Followup): void {
  const had = new Set(before.items.map((item) => item.key));
  if (after.items.some((item) => !had.has(item.key) && !item.decision && wasDeletedAsQuestion(book, id, item.key!))) throw new Refused(WAS_A_QUESTION);
}

export const RUN_KEEPS_PROJECT = 'This followup already has a run, and its work goes to the project it started with. The project can’t be changed.';

/** A workflow writes its results into the list it keeps, so the project decides which computers may have them (`staysPrivate`). */
export const WORKFLOW_KEEPS_PROJECT = 'A workflow keeps this followup up to date, in the project its results come from. The project can’t be changed.';

const stands = (hold: ByHand, availability: Availability, now: number): boolean =>
  byHandStands(hold, hold.session ? availability(hold.session) : 'missing', now);

/**
 * The book once a session the user started is named on its item (`launchAttempt`, the attempt that held it). While the
 * followup has a plan the hold stays, with that session: the computer that runs the list may not have heard of either.
 */
function bookLinkedByHand(book: Fields, id: string, items: Followup['items'], body: Record<string, unknown>, availability: Availability, now: number): Fields {
  if (body.launchKey === undefined) return book;
  const entry = typeof body.item === 'number' ? items[body.item] : items.find((i) => i.launchKey === body.launchKey);
  if (!entry?.key) return book;
  checkPlanLetsGo(book, id, entry, availability, body.launchedSessionId);
  if (typeof body.launchAttempt !== 'string' || typeof body.launchedSessionId !== 'string') return book;
  const attempt = body.launchAttempt;
  const standing = byHandsOf(book, id, entry.key).filter((hold) => stands(hold, availability, now));
  // An attempt that still has its hold was let through; another's beside it is on its way to be refused.
  if (standing.length && !standing.some((hold) => hold.id === attempt)) throw new Refused('That item now belongs to another session.');
  return bookWithByHand(book, id, entry.key, attempt, planOf(book, id) ? { id: attempt, at: now, session: body.launchedSessionId } : null, now);
}

/** The project a followup written by hand is given: none, the one it has, or one of this computer's. Throws for any other. */
function projectNamed(state: Pick<WorkspaceState, 'projects'>, asked: unknown, current: string | null = null): string | null {
  if (asked === null || asked === current) return asked as string | null;
  const project = state.projects.find((p) => p.id === asked && !p.away);
  if (!project) throw new Refused('This project is no longer available.');
  return project.id;
}

/** The followup listed after this one of those not archived, else the one before it; null when it is the only one. */
function nextActive(rows: readonly FollowupRow[], id: string): string | null {
  const at = rows.findIndex((row) => row.id === id);
  const active = (row: FollowupRow) => !row.followupArchived && row.id !== id;
  return (rows.slice(at + 1).find(active) ?? rows.slice(0, Math.max(at, 0)).findLast(active))?.id ?? null;
}

/**
 * The book once `id` is archived: the pin on it goes to the next followup, in the same write, so the sidebar stays open
 * for the next one in every window. The last one keeps the pin, which no view shows while it is archived.
 */
function bookPinPassedOn(book: Fields, id: string, state: Pick<WorkspaceState, 'sessions' | 'archived'>, now: number): Fields {
  const next = pinnedOf(book) === id ? nextActive(viewOfBook(book, state).rows, id) : null;
  return next ? stampSet(book, { [PIN_FIELD]: next }, now) : book;
}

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
  return followupsView(entries, state.sessions, state.archived.sessions, pinnedOf(book), manual, plansOf(book));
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
      const state = await this.deps.workspace.view();
      const availability = sessionAvailability(state);
      await this.deps.book.change((book, now) => {
        const current = followupOf(book, id);
        if (!current || current.head.session !== null) throw new Refused('That followup is no longer listed.');
        checkChoiceFree(book, id, current.followup, body, state, now);
        const linked = bookLinkedByHand(book, id, current.followup.items, body, availability, now);
        const next = withKeys(changeChecklist(current.followup, body, internal, availability), mint);
        checkFits(id, current.followup, next);
        const changed = bookWithChange(linked, id, current.followup, next, now);
        const saved = next.followupArchived && !current.followup.followupArchived ? bookPinPassedOn(changed, id, state, now) : changed;
        // The editor names the project only when it was changed there, so an edit never puts back one chosen elsewhere.
        const project = body.projectId === undefined ? current.head.project : projectNamed(state, body.projectId, current.head.project);
        if (project === current.head.project) return { book: saved, answer: undefined };
        if (factoryOfFollowup(id) !== null || current.followup.source) throw new Refused(WORKFLOW_KEEPS_PROJECT);
        if (current.followup.runSessionId) throw new Refused(RUN_KEEPS_PROJECT);
        return { book: bookWithHead(saved, id, { ...current.head, project }, now), answer: undefined };
      });
      return this.view();
    }
    const projectId = body.projectId == null ? null : projectNamed(await this.deps.workspace.view(), body.projectId);
    const checklist = withKeys(readChecklist(body), mint);
    const key = randomUUID();
    checkFits(key, null, checklist);
    await this.deps.book.change((book, now) => ({
      book: stampSet(bookWithNew(book, key, { session: null, turn: key, project: projectId, replyId: null, at: now }, checklist, now), { [PIN_FIELD]: key }, now),
      answer: undefined,
    }));
    return this.view();
  }

  /**
   * The one write of a change to a followup: a check, an edit, an archive, a run's assignment or completion. `allowed`
   * throws when the followup as the book has it in this very step is not one the caller may change so.
   */
  async patch(row: Pick<FollowupRow, 'id'> & Partial<FollowupRow>, body: Record<string, unknown>, internal = true, allowed?: (now: Followup & { sessionId: string | null }) => void): Promise<FollowupRow> {
    await this.taken();
    const state = await this.deps.workspace.view();
    const availability = sessionAvailability(state);
    const changed = await this.deps.book.change((book, now) => {
      const current = followupOf(book, row.id);
      if (!current) throw new Refused('The source followup is unavailable.');
      allowed?.({ ...current.followup, sessionId: current.head.session });
      checkChoiceFree(book, row.id, current.followup, body, state, now);
      const next = withKeys(changeChecklist(current.followup, body, internal, availability), mint);
      checkFits(row.id, current.followup, next);
      const written = bookWithChange(bookLinkedByHand(book, row.id, current.followup.items, body, availability, now), row.id, current.followup, next, now);
      const saved = next.followupArchived && !current.followup.followupArchived ? bookPinPassedOn(written, row.id, state, now) : written;
      // A run begins with the review of its list, in the very write that names its session: never a run with no plan.
      const begun = internal && body.review === true ? bookWithPlan(saved, row.id, planOf(saved, row.id), { ...EMPTY_PLAN, at: now, ...keptSettings(planOf(saved, row.id)), ...(body.instructions ? { instructions: body.instructions as RunInstructions } : {}) }, now) : saved;
      return { book: internal && typeof body.runner === 'string' && next.runSessionId ? bookWithRunner(begun, row.id, { session: next.runSessionId, machine: body.runner }, now) : begun, answer: next };
    });
    const latest = (await this.view()).rows.find((entry) => entry.id === row.id);
    if (latest) return latest;
    // Its session is gone from the view since: what was saved, on the row as it was.
    return { ...(row as FollowupRow), ...changed };
  }

  /**
   * Holds an item for a session the user is about to start of it (`attempt`), in the book of the computer that runs the
   * list, where the plan's own starts are decided: so of the two only one goes on. Refused when the plan, a
   * session or another attempt has the item.
   */
  async holdByHand(id: string, item: string, attempt: string): Promise<void> {
    await this.taken();
    const availability = sessionAvailability(await this.deps.workspace.view());
    await this.deps.book.change((book, now) => {
      const current = followupOf(book, id)?.followup;
      if (!current || current.followupArchived) throw new Refused('Restore this followup before starting its items.');
      const entry = current.items.find((i) => i.key === item);
      if (!entry) throw new Refused('That item was removed.');
      if (needsDecision(entry)) throw new Refused(CHOOSE_FIRST);
      checkPlanLetsGo(book, id, entry, availability);
      // The computer that asks may not have heard of this session, so its own check of the item is not enough.
      if (entry.launchedSessionId && availability(entry.launchedSessionId) !== 'archived') throw new Refused(HAS_SESSION);
      const others = byHandsOf(book, id, item).filter((hold) => hold.id !== attempt);
      if (others.some((hold) => stands(hold, availability, now))) throw new Refused(HELD_BY_HAND);
      const cleared = others.reduce((next, hold) => bookWithByHand(next, id, item, hold.id, null, now), book);
      return { book: bookWithByHand(cleared, id, item, attempt, { id: attempt, at: now }, now), answer: undefined };
    });
  }

  /** The user's own starts that hold an item now, as this computer's book says. */
  async heldByHand(id: string, item: string): Promise<ByHand[]> {
    const [book, view] = await Promise.all([this.deps.book.book(), this.deps.workspace.view()]);
    const availability = sessionAvailability(view);
    return byHandsOf(book, id, item).filter((hold) => stands(hold, availability, Date.now()));
  }

  /** The session an attempt held an item for did not start. A hold of any other attempt stays, and one that made its session. */
  async releaseByHand(id: string, item: string, attempt: string): Promise<void> {
    await this.deps.book.change((book, now) => {
      const hold = byHandsOf(book, id, item).find((h) => h.id === attempt);
      return { book: hold && !hold.session ? bookWithByHand(book, id, item, attempt, null, now) : book, answer: undefined };
    });
  }

  /**
   * The one write of a followup's plan. `change` is given the plan and the checklist as the book has them in this very
   * step, so nothing decided on an older look is written; the same plan back writes nothing, null takes it away.
   */
  async plan(id: string, change: (plan: FollowupPlan | null, followup: Followup) => FollowupPlan | null): Promise<FollowupPlan | null> {
    return this.run(id, (plan, list) => ({ plan: change(plan, list), list }));
  }

  /** The same, for a change of the list and its plan together: both are stored in this one write, or neither. */
  async run(id: string, change: (plan: FollowupPlan | null, list: Followup) => { plan: FollowupPlan | null; list: Followup }): Promise<FollowupPlan | null> {
    await this.taken();
    return this.deps.book.change((book, now) => {
      const current = followupOf(book, id);
      if (!current || current.followup.followupArchived) throw new Refused('Restore this followup before running it.');
      const before = planOf(book, id);
      const after = change(before, current.followup);
      checkQuestionsKept(book, id, current.followup, after.list);
      const listed = after.list === current.followup ? book : bookWithChange(book, id, current.followup, after.list, now);
      return { book: bookWithPlan(listed, id, before, after.plan, now), answer: after.plan };
    });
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
    void this.runs?.close();
    this.listeners.clear();
  }
}
