// Bearings on one computer (docs/designs/bearings.md, stage 1): switched on, a session is read after its turn ends and
// its moments are stored; the view lists recent moments by time; backfill, the limits and the tally of what was spent.
//
// What is owed is derived, never queued (owed.ts). Nothing runs on a timer that looks for work, and nothing runs
// because a page was opened: a pass is started by a turn ending (one wake for that session once its quiet minutes are
// over, through the injected scheduler), by Refresh, by switching on, by a backfill, or for the recap at startup and local midnight. One pass at a time, one ask
// at a time, off the turn path. The view is computed once per change, cached, serialized once, and pushed on its own
// channel, never through the workspace state. No moment, title or request text is ever logged.
import type { Agent, ChatMessage, Project, WorkspaceState } from '@kestrel/agent-contract/core';
import type { Persistence } from '../persistence/types.ts';
import type { Background, Settles } from '../background/registry.ts';
import { chooseSideAsk, SideAskFailed, CODEX_LEFT_OUT, type SideAsk, type SideAskChoice } from '@kestrel/agent-host/agents/side-ask';
import type { ModelPreset } from '@kestrel/agent-contract';
import { AGENT_LABEL } from '@kestrel/agent-contract/core';
import { tightestWindow, type PlanUsageView } from '@kestrel/agent-contract';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { checkBearingsLimits } from '@kestrel/bearings';
import { bearingsModel, sinceOf, type BackfillChoice, type BearingsSettings } from '@kestrel/bearings';
import { addAsk, asksOn, lastDays, localDay, SPEND_DAYS_KEPT, spendRowOf, spendSummary, type AskSpent, type SpendRow, type SpendSummary } from '@kestrel/bearings';
import { contribution, features, parseRecap, recapInput, RECAP_FIELD, RECAP_INSTRUCTION, type Contribution } from './recap.ts';
import { READ_TIMEOUT_MS } from './reader.ts';
import { firstInScope, firstPastMark, readingPlan, type MomentMark, type SessionMoments } from '@kestrel/bearings';
import { KEPT_OFF_NOTE, dailyPeriod, type DailyFeature, type BackfillCount, type BearingsMomentRow, type BearingsPause, type BearingsStatus, type BearingsView } from '@kestrel/bearings';
import { bearingsActivityAt, readableSessions, hasNew, isWorking, owedSessions } from './owed.ts';
import { bearingsPass, historySessionIds, type ReadingPeriod } from './pass.ts';
import { bearingAlias, bearingId } from './objectives.ts';
import type { BearingsBook } from './book.ts';
import { dismissField, hideField, othersSpend } from '../shared/account-bearings.ts';
import { HERE, LEAD_GONE_NOTE as LEAD_GONE, leadChoices, leadOf, mayLead, type LeadCheck, type LeadChoice, type LeadFacts } from '../shared/bearings-lead.ts';
import type { BearingsSettingsStore } from './settings-store.ts';

/** One wake at a time, for a known reason: never a polling loop. Returns a cancel. */
export interface Scheduler {
  at(when: number, run: () => void): () => void;
}

export const timerScheduler = (now: () => number): Scheduler => ({
  at(when, run) {
    const timer = setTimeout(run, Math.max(0, when - now()));
    timer.unref?.();
    return () => clearTimeout(timer);
  },
});

/** What Bearings reads of the rest of Kestrel, so a test can stand in for it. */
export interface BearingsSource {
  /** This computer's workspace (never another computer's sessions in stage 1). */
  state(): Promise<WorkspaceState>;
  messages(sessionId: string): Promise<readonly ChatMessage[] | null>;
  onChange(listener: () => void): () => void;
  /** The agents that can run on this computer now, asked afresh: what a pass or a choice of the lead acts on. */
  available(): Promise<Agent[]>;
  /** The same for the view, which is worked out on every change: a recent answer will do. Absent: `available`. */
  recentlyAvailable?(): Promise<Agent[]>;
  presets(): Promise<readonly ModelPreset[]>;
  /** The id an agent lists a saved model under now (runtime/agent-info.ts). */
  modelToSend?(agent: Agent, id: string): string;
  planUsage(): PlanUsageView;
  /** Projects kept off Kestrel Connect; empty with no account. */
  keptOff(): readonly string[];
  /** The project as the account names it. */
  projectName(project: Project): Promise<string | null>;
  /** Who this computer is in the account, and the account's computers (shared/bearings-lead.ts); none: no account. */
  lead?(): LeadFacts | Promise<LeadFacts>;
}

const NO_ACCOUNT: LeadFacts = { me: null, computers: null, nameOf: () => null };

export interface BearingsDeps {
  db: Pick<Persistence, 'getMoments' | 'putMoments' | 'listMoments' | 'listMomentMarks' | 'listUnclassifiedSessionIds' | 'listSpend' | 'putSpend' | 'deleteSpendBefore' | 'transaction' | 'getSetting'>;
  settings: BearingsSettingsStore;
  /** The account's settings, corrections and spend (bearings/book.ts): the hidden bearings and dismissed follow-ups. */
  book: Pick<BearingsBook, 'hidden' | 'dismissed' | 'set' | 'onChange' | 'ready' | 'book'>;
  /** Told when moments another computer wrote were taken in (moments-store.ts); returns an unsubscribe. */
  incoming?: (listener: () => void) => () => void;
  source: BearingsSource;
  sideAsks: Partial<Record<Agent, SideAsk>>;
  now: () => number;
  scheduler: Scheduler;
  dayOf?: (ms: number) => string;
  /** When the day after `now` starts (local midnight by default). */
  nextDay?: (now: number) => number;
  timeoutMs?: number;
  /** Told when a turn of this computer's session ends (turn-ends.ts); returns an unsubscribe. */
  turnEnds?: (listener: (sessionId: string) => void) => () => void;
  /** The server's registry of background work (`workspace.background`), so `quiesce()` waits for a pass; absent in a unit test. */
  registry?: Background | null;
}

const localMidnight = (now: number): number => {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
};

export class BearingsRefused extends Error {}

/** Said of a pass that threw: fixed words and the error's kind, never its message, which could carry conversation text. */
const PASS_FAILED = 'A Bearings pass failed; it is tried again with the next';

/**
 * Registered with the server's `Background` as a `Settles`, not a `Runner`: a pass asked for during one follows it only
 * when that one neither failed nor was held back, and Stop or switching off ends it, which the runner's queue does not
 * say. Busy while a pass runs; a wake waiting on the scheduler (quiet minutes, tomorrow, a plan's reset) is not work
 * owed now and is neither counted nor flushed, as a runner's retry timer is not.
 */
export class BearingsService implements Settles {
  readonly name = 'bearings';
  private readonly dayOf: (ms: number) => string;
  private readonly nextDay: (now: number) => number;
  private readonly wakes = new Map<string, () => void>();
  private readonly listeners = new Set<(json: string) => void>();
  private readonly unsubscribe: () => void;
  private readonly unregister: () => void;
  private running: Promise<void> | null = null;
  private regenerating = false;
  private again = false;
  private stopAsked = false;
  private closed = false;
  // What the status says of the last pass.
  private lastRead: BearingsStatus['lastRead'] = null;
  private lastChecked: number | null = null;
  private paused: BearingsPause | null = null;
  private historyHeld = false;
  private lastFailure: BearingsStatus['lastFailure'] = null;
  // Update cached records after writes and reload after a session disappears. An in-flight read from an older
  // generation cannot replace newer data.
  private savedMoments: { sessionId: string; record: SessionMoments }[] | null = null;
  private marks: Map<string, MomentMark> | null = null;
  private momentsGen = 0;
  private spend: { rows: SpendRow[]; at: string } | null = null;
  private spendGen = 0;
  // The view: `json` is the one built for `viewGen`; a build that finishes behind it is built again, never kept.
  private viewGen = 0;
  private json: string | null = null;
  private building: { gen: number; promise: Promise<string> } | null = null;
  private pushQueued = false;

  constructor(private readonly deps: BearingsDeps) {
    this.dayOf = deps.dayOf ?? localDay;
    this.nextDay = deps.nextDay ?? localMidnight;
    const unsource = deps.source.onChange(() => this.changed());
    // The account's settings and corrections changed, here or on another device.
    const unbook = deps.book.onChange(() => this.changed());
    // Moments the lead wrote, taken in here: read again.
    const unincoming = deps.incoming?.(() => this.reloadMoments()) ?? (() => undefined);
    const unchange = () => {
      unsource();
      unbook();
      unincoming();
    };
    const unturn = deps.turnEnds?.((id) => void this.turnEnded(id).catch((error: unknown) => console.error('[kestrel] Bearings could not note a turn’s end', error instanceof Error ? error.message : 'unknown error'))) ?? (() => undefined);
    this.unsubscribe = () => {
      unchange();
      unturn();
    };
    this.unregister = deps.registry?.register(this) ?? (() => undefined);
  }

  // ---- the view --------------------------------------------------------------------------------

  /**
   * The view, serialized once per change. A build that started before the latest change is not kept or handed out as
   * current: when it finishes behind, the view is built again (one build per generation, shared by every caller).
   */
  viewJson(): Promise<string> {
    if (this.json !== null) return Promise.resolve(this.json);
    if (this.building?.gen === this.viewGen) return this.building.promise;
    const gen = this.viewGen;
    const building = {
      gen,
      promise: this.buildView().then(
        (view): string | Promise<string> => {
          if (this.building === building) this.building = null;
          if (gen !== this.viewGen) return this.viewJson();
          this.json = JSON.stringify(view);
          return this.json;
        },
        (error: unknown) => {
          if (this.building === building) this.building = null;
          throw error;
        },
      ),
    };
    this.building = building;
    return building.promise;
  }

  async view(): Promise<BearingsView> {
    return JSON.parse(await this.viewJson()) as BearingsView;
  }

  /** Told the view, whole, whenever it changes. */
  onChange(listener: (json: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Something the view is built from changed: build it again once, and push it if it differs. */
  private changed(): void {
    this.viewGen += 1;
    this.json = null;
    if (this.pushQueued || this.closed) return;
    this.pushQueued = true;
    const before = this.lastPushed;
    queueMicrotask(() => {
      this.pushQueued = false;
      if (this.listeners.size === 0) {
        // Nobody is told of this change: what was pushed last is no longer what a window has.
        this.lastPushed = null;
        return;
      }
      void this.viewJson().then(
        (json) => {
          if (json === before || json === this.lastPushed) return;
          this.lastPushed = json;
          for (const listener of this.listeners) listener(json);
        },
        () => undefined,
      );
    });
  }
  private lastPushed: string | null = null;

  /** Moments changed under Bearings (another computer's, taken in): read them and the marks again. */
  reloadMoments(): void {
    this.momentsGen += 1;
    this.savedMoments = null;
    this.marks = null;
    this.changed();
  }

  /** Who reads: this computer, or which other. */
  private async leadCheck(settings: BearingsSettings): Promise<LeadCheck & { facts: LeadFacts }> {
    const facts = (await this.deps.source.lead?.()) ?? NO_ACCOUNT;
    return { ...leadOf(settings.lead, facts), facts };
  }

  /** Update the cached moment record and invalidate the view and reading marks. */
  private momentsChanged(sessionId: string, record: SessionMoments): void {
    this.momentsGen += 1;
    if (this.savedMoments !== null) {
      this.savedMoments = [...this.savedMoments.filter((entry) => entry.sessionId !== sessionId), { sessionId, record }];
    }
    this.marks = null;
    this.changed();
  }

  /** The stored sessions' moments, kept until they change; read again when one they name has gone. */
  private async storedMoments(sessions: ReadonlyMap<string, unknown>) {
    const kept = this.savedMoments;
    if (kept && kept.every((r) => sessions.has(r.sessionId))) return kept;
    const gen = this.momentsGen;
    const read = await this.deps.db.listMoments(Number.MAX_SAFE_INTEGER);
    if (gen === this.momentsGen) this.savedMoments = read;
    return read;
  }

  private async momentMarks(): Promise<Map<string, MomentMark>> {
    if (this.marks) return this.marks;
    const gen = this.momentsGen;
    const read = new Map((await this.deps.db.listMomentMarks()).map((m) => [m.sessionId, m]));
    if (gen === this.momentsGen) this.marks = read;
    return read;
  }

  /** Hide or show a bearing: the account's, on every device. */
  async setHidden(id: string, hidden: boolean): Promise<void> {
    const current = await this.deps.db.getSetting(bearingAlias(id)) ?? id;
    await this.deps.book.set({ [hideField(current)]: hidden ? true : null });
  }

  /** Dismiss or bring back a follow-up: the account's, on every device. */
  async dismissFollowUp(id: string, dismissed: boolean): Promise<void> {
    const stored = await this.deps.db.listMoments(Number.MAX_SAFE_INTEGER);
    const retained = new Set(stored.flatMap(({ record }) => record.moments.map((moment) => moment.id)));
    if (dismissed && !retained.has(id)) throw new BearingsRefused('This follow-up is no longer available.');
    // A dismissal whose moment is gone (its session deleted) is cleared with this change.
    const gone = [...(await this.deps.book.dismissed())].filter((old) => old !== id && !retained.has(old));
    await this.deps.book.set({ ...Object.fromEntries(gone.map((old) => [dismissField(old), null])), [dismissField(id)]: dismissed ? true : null });
  }

  private async recapData(start: number, end: number, settings: BearingsSettings) {
    if (!settings.on || settings.since === null || settings.since >= end) return null;
    const from = Math.max(start, settings.since);
    const state = await this.deps.source.state();
    const sessions = [...state.sessions, ...state.archived.sessions];
    // A delegated session can still have messages the user typed directly into it.
    const eligible = new Set(readableSessions({ sessions, links: [], keptOff: this.deps.source.keptOff(), includeImported: settings.includeImported }).map(s => s.id));
    const hidden = new Set(await this.deps.book.hidden());
    const excluded = new Map<string, Set<string>>();
    for (const { sessionId, record } of await this.storedMoments(new Map(sessions.map(s => [s.id, s])))) {
      const skip = new Set<string>();
      for (const m of record.moments) {
        if (hidden.has(bearingId(m)) || m.brief?.role === 'omit') skip.add(m.ref.from);
        else if (m.at >= start && m.at < end) return null; // The brief already has a story.
      }
      excluded.set(sessionId, skip);
    }
    const streams = new Map([...state.workstreams, ...state.archivedWorkstreams].flatMap(w => w.sessionIds.map(id => [id, w.name] as const)));
    const rows: Contribution[] = [];
    for (const session of sessions) {
      if (!eligible.has(session.id) || activityAt(session) < from || session.createdAt >= end) continue;
      const messages = await this.deps.source.messages(session.id);
      const row = contribution(session, messages ?? [], from, end, excluded.get(session.id), streams.get(session.id));
      if (row) rows.push(row);
    }
    if (!rows.length) return null;
    rows.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    const request = recapInput(rows, settings.limits.charsAnAsk, from, end);
    const saved = (await this.deps.book.book())[RECAP_FIELD]?.[1];
    const copy = request && saved && typeof saved === 'object' && 'digest' in saved && saved.digest === request.digest
      ? parseRecap(saved.features, request.count) : null;
    return { rows, request, copy };
  }

  async dailySessions(start: number, end: number): Promise<DailyFeature[]> {
    const data = await this.recapData(start, end, await this.deps.settings.read());
    return data ? features(data.rows, data.copy) : [];
  }

  // A calendar boundary, like a turn end, can make new work due without opening the page.
  private recapDue = false;
  private cancelRecap?: () => void;
  private recapRetry?: { digest: string; ready: boolean; cancel: () => void };

  private clearRecapRetry(): void {
    this.recapRetry?.cancel();
    this.recapRetry = undefined;
  }

  /** One delayed retry per failed input. The next pass still checks the lead, evidence and spend limits. */
  private retryRecap(digest: string): void {
    if (this.closed || this.stopAsked || this.recapRetry?.digest === digest) return;
    this.clearRecapRetry();
    const cancel = this.deps.scheduler.at(this.deps.now() + 60_000, () => {
      if (this.recapRetry?.digest !== digest) return;
      this.recapRetry.ready = true;
      this.recapDue = true;
      void this.pass();
    });
    this.recapRetry = { digest, ready: false, cancel };
  }

  startRecaps(): void {
    if (this.closed) return;
    this.cancelRecap?.();
    this.cancelRecap = this.deps.scheduler.at(this.nextDay(this.deps.now()), () => this.startRecaps());
    this.recapDue = true;
    void this.pass();
  }

  private async writeRecap(settings: BearingsSettings, ask: SideAsk, model: string, effort: string | undefined, force: boolean) {
    const { date, end } = dailyPeriod(new Date(this.deps.now()));
    const data = await this.recapData(+date, end, settings);
    if (this.recapRetry?.digest !== data?.request?.digest) this.clearRecapRetry();
    // A failed explicit regeneration leaves the previous valid copy visible until the retry succeeds.
    if (!data?.request || (data.copy && !force && !this.recapRetry?.ready) || this.stopAsked || this.closed) return;
    // Only a finished turn still waiting out its quiet window can defer the recap.
    // Running and attention sessions need a state change, not a timer.
    const state = await this.deps.source.state();
    const marks = await this.momentMarks();
    const now = this.deps.now();
    const quietMs = settings.limits.quietMinutes * 60_000;
    const since = Math.max(+date, settings.since ?? 0);
    const readable = readableSessions({
      sessions: [...state.sessions, ...state.archived.sessions], links: state.links,
      includeImported: settings.includeImported, keptOff: this.deps.source.keptOff(),
    });
    for (const session of readable) {
      const quietAt = activityAt(session) + quietMs;
      if (isWorking(session) || quietAt <= now) continue;
      const activity = bearingsActivityAt(session, marks);
      if (activity < since || activity >= end || !hasNew(session, marks)) continue;
      this.wake(`session|${session.id}`, quietAt);
      this.recapDue = true;
    }
    if (this.recapDue) return;
    const held = await this.gate(ask.agent, model, settings);
    if (held) return { kind: 'held' as const, held };
    if (this.recapRetry) {
      this.recapRetry.cancel();
      this.recapRetry.ready = false;
    }
    let reason = 'The daily recap response was invalid.';
    let tokens = null;
    let copy = null;
    try {
      const answer = await ask.ask({ instruction: RECAP_INSTRUCTION, input: data.request.input, model, effort,
        timeoutMs: this.deps.timeoutMs ?? READ_TIMEOUT_MS });
      tokens = answer.tokens;
      copy = parseRecap(JSON.parse(answer.text)?.features, data.request.count);
    } catch (error) {
      // JSON errors can include private response text. Only surface the agent's own failure reason.
      if (error instanceof SideAskFailed) {
        if (error.refused) return { kind: 'failed' as const, reason: error.message };
        reason = error.message;
        tokens = error.tokens;
      }
    }
    await this.spent({ kind: 'summary', agent: ask.agent, model, tokens, failed: !copy, moments: 0 });
    if (!copy) {
      this.retryRecap(data.request.digest);
      return { kind: 'failed' as const, reason };
    }
    this.clearRecapRetry();
    if (!this.stopAsked && !this.closed) {
      const current = await this.recapData(+date, end, await this.deps.settings.read());
      if (current?.request?.digest === data.request.digest) {
        await this.deps.book.set({ [RECAP_FIELD]: { digest: data.request.digest, features: copy } });
      }
    }
    return { kind: 'written' as const };
  }

  private async buildView(): Promise<BearingsView> {
    const [settings, state] = await Promise.all([this.deps.settings.read(), this.deps.source.state()]);
    const sessions = new Map([...state.sessions, ...state.archived.sessions].map((s) => [s.id, s]));
    const archived = new Set(state.archived.sessions.map((s) => s.id));
    // A deleted session's moments went with it: they are read again.
    const stored = await this.storedMoments(sessions);
    const dismissed = await this.deps.book.dismissed();
    const rows: BearingsMomentRow[] = stored
      .flatMap(({ sessionId, record }) => {
        const session = sessions.get(sessionId);
        if (!session) return [];
        return record.moments.map((m): BearingsMomentRow => {
          // Earlier betas marked a prepared review card as an ongoing action.
          const draft = session.review && m.kind === 'decision' && m.completed === false && m.brief?.role === 'open';
          return { id: m.id, ...(dismissed.has(m.id) && { dismissed: true }), sessionId, title: session.title, projectId: projectOfSession(session), kind: m.kind,
            brief: draft ? { ...m.brief!, role: 'detail' } : m.brief, objective: m.objective, bearingId: bearingId(m),
            completed: m.completed ?? m.kind === 'change', text: m.text, quote: m.quote, at: m.at, ref: m.ref, archived: archived.has(sessionId) };
        });
      })
      .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : Number(a.id !== b.id)));
    return { recapStamp: (await this.deps.book.book())[RECAP_FIELD]?.[0], status: await this.status(settings, state), moments: rows, hiddenBearings: await this.deps.book.hidden(), spend: await this.spendSummary() };
  }

  private async status(settings: BearingsSettings, state: WorkspaceState): Promise<BearingsStatus> {
    const marks = await this.momentMarks();
    const keptOff = this.deps.source.keptOff();
    const owed = settings.on && settings.since !== null ? owedSessions({ sessions: [...state.sessions, ...state.archived.sessions], links: state.links, marks, since: settings.since, includeImported: settings.includeImported, keptOff, now: this.deps.now(), quietMs: settings.limits.quietMinutes * 60_000 }) : { due: [], pending: [] };
    const onAt = settings.onAt ?? Infinity;
    const lead = await this.leadCheck(settings);
    const reader = await this.reader(settings, () => this.deps.source.recentlyAvailable?.() ?? this.deps.source.available());
    return {
      lead: lead.lead && { ...lead.lead, here: lead.here },
      leadNote: settings.on ? lead.note : null,
      computers: this.choices(reader, lead.facts),
      on: settings.on,
      since: settings.since,
      includeImported: settings.includeImported,
      backfilling: settings.since !== null && settings.since < onAt && owed.pending.some((p) => p.activity < onAt),
      waiting: owed.pending.length,
      reading: this.running !== null,
      regenerating: this.regenerating,
      lastRead: this.lastRead,
      lastChecked: this.lastChecked,
      paused: settings.on && (owed.pending.length > 0 || this.historyHeld) ? this.paused : null,
      lastFailure: this.lastFailure,
      reader,
      keptOffNote: keptOff.length > 0 ? KEPT_OFF_NOTE : null,
      settings: { customModel: settings.customModel, reading: settings.reading, placing: settings.placing, limits: settings.limits },
    };
  }

  /** The Computer menu: every computer that could create the bearings, this one first. */
  private choices(reader: SideAskChoice, facts: LeadFacts): LeadChoice[] {
    return leadChoices(facts, reader.agent === null ? reader.reason : null);
  }

  /** Who reads, and on what; or why nobody can. Asks the agents afresh unless told where to ask. */
  private async reader(settings: BearingsSettings, ask = () => this.deps.source.available()): Promise<SideAskChoice> {
    const [available, presets] = await Promise.all([ask(), this.deps.source.presets()]);
    const custom = settings.customModel;
    if (custom) {
      if (!available.includes(custom.agent) || !this.deps.sideAsks[custom.agent]) return { agent: null, reason: AGENT_LABEL[custom.agent] + ' is unavailable for Bearings on this computer.' };
      return { ...custom, model: this.toSend(custom.agent, custom.model), preset: null, note: null };
    }
    const choice = chooseSideAsk(settings.reading, presets, available.filter((a) => this.deps.sideAsks[a]), 'read');
    // An agent this computer has that has no side ask at all (Codex's always refuses) still names why.
    if (choice.agent === null && available.includes('codex') && !this.deps.sideAsks.claude && !this.deps.sideAsks.opencode) return { agent: null, reason: `Bearings reads with Claude or OpenCode, and this computer has only Codex. ${CODEX_LEFT_OUT}` };
    return choice.agent === null ? choice : { ...choice, model: this.toSend(choice.agent, choice.model) };
  }

  /** The id to ask for: a saved model under the id its agent lists it by now. */
  private toSend(agent: Agent, model: string): string {
    return this.deps.source.modelToSend?.(agent, model) ?? model;
  }

  // ---- the tally -------------------------------------------------------------------------------

  private async spendRows() {
    const today = this.dayOf(this.deps.now());
    if (this.spend?.at === today) return this.spend.rows;
    const gen = this.spendGen;
    const from = lastDays(this.deps.now(), SPEND_DAYS_KEPT, this.dayOf).at(-1)!;
    await this.deps.db.deleteSpendBefore(from);
    const rows = (await this.deps.db.listSpend(from)).map(spendRowOf);
    // An ask counted meanwhile is not in these rows: they are used once, never kept.
    if (gen === this.spendGen) this.spend = { rows, at: today };
    return rows;
  }

  /** What every computer of the account spent: this one's tally and the others' from the account's book. */
  private async spendSummary(): Promise<SpendSummary> {
    const [own, book, facts] = await Promise.all([this.spendRows(), this.deps.book.book(), this.deps.source.lead?.() ?? NO_ACCOUNT]);
    return spendSummary([...own, ...othersSpend(book, facts.me)], this.deps.now(), this.dayOf);
  }

  /** One ask, counted in today's row for its kind, agent and model. */
  private async spent(ask: AskSpent): Promise<void> {
    const day = this.dayOf(this.deps.now());
    await this.spendRows();
    await this.deps.db.transaction(async (tx) => {
      const rows = await tx.listSpend(day);
      const row = rows.find((r) => r.day === day && r.kind === ask.kind && r.agent === ask.agent && r.model === ask.model) ?? null;
      await tx.putSpend(addAsk(row === null ? null : spendRowOf(row), day, ask));
    });
    this.spendGen += 1;
    this.spend = null;
    this.changed();
  }

  /** Before each ask: Stop, the day's limit, then the plan's hold-back. */
  private async gate(agent: Agent, model: string, settings: BearingsSettings): Promise<string | null> {
    if (this.stopAsked || this.closed) return 'Stopped.';
    const now = this.deps.now();
    const used = asksOn(await this.spendRows(), this.dayOf(now));
    const limit = settings.limits.asksADay;
    if (used >= limit) {
      this.paused = { kind: 'day-limit', used, limit, text: `Paused until tomorrow: ${used} of ${limit} asks used.` };
      this.wake('day', this.nextDay(now));
      return this.paused.text;
    }
    const modelParts = model.toLowerCase().split(/[^a-z0-9]+/);
    const window = tightestWindow(this.deps.source.planUsage()[agent], now, (window) => {
      if (agent !== 'claude' || window.id === 'five_hour' || window.id === 'seven_day') return true;
      const quota = window.id.replace(/^seven_day_/, '').split('_').filter(Boolean);
      return window.id.startsWith('seven_day_') && quota.length > 0 &&
        modelParts.some((_, i) => quota.every((part, j) => part === modelParts[i + j]));
    });
    const holdBack = settings.limits.holdBackPercent;
    if (window && (window.reached || (window.usedPercent ?? 0) >= holdBack)) {
      const percent = window.usedPercent;
      this.paused = { kind: 'plan', agent, percent, holdBack, text: `Held back: ${AGENT_LABEL[agent]}'s ${window.label} window is ${window.reached ? 'used up' : `${Math.round(percent ?? 0)}% used`}, past the ${holdBack}% Bearings stops at.` };
      if (window.resetsAt !== null) this.wake('plan', window.resetsAt);
      return this.paused.text;
    }
    this.paused = null;
    return null;
  }

  // ---- passes ----------------------------------------------------------------------------------

  /** Reads everything owed now. One pass at a time: asked while one runs, another follows it. */
  pass(regenerate = false, period?: ReadingPeriod): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.stopAsked = false;
    this.regenerating = regenerate;
    this.running = (async () => {
      try {
        // Asked again while one ran: another follows, unless this one failed or was held back (tried again only by the next wake or Refresh).
        if (regenerate) await this.resetGrouping(period);
        let ended = false;
        do {
          this.again = false;
          ended = await this.passOnce(regenerate, regenerate ? period : undefined);
          regenerate = false;
        } while (this.again && !ended && !this.closed && !this.stopAsked);
      } catch (error) {
        console.error(`[kestrel] ${PASS_FAILED} (${error instanceof Error ? error.name : typeof error}).`);
      } finally {
        this.regenerating = false;
        this.running = null;
        this.changed();
      }
    })();
    this.changed();
    return this.running;
  }

  async resumeHistory(): Promise<void> {
    const settings = await this.deps.settings.read();
    if (!settings.on) return;
    const [ids, marks] = await Promise.all([this.deps.db.listUnclassifiedSessionIds(), this.momentMarks()]);
    const posts = new Set<string>();
    for (const mark of marks.values()) {
      if (mark.reviewPostedAt !== undefined && mark.reviewPostedAt > mark.through &&
        settings.since !== null && mark.reviewPostedAt >= settings.since) posts.add(mark.sessionId);
    }
    if (!ids.length && !posts.size) return;
    const state = await this.deps.source.state();
    const keptOff = this.deps.source.keptOff();
    const now = this.deps.now();
    const quietMs = settings.limits.quietMinutes * 60_000;
    for (const session of readableSessions({ sessions: [...state.sessions, ...state.archived.sessions], links: state.links, keptOff, includeImported: settings.includeImported })) {
      if (!posts.has(session.id) || !session.review) continue;
      const quietAt = activityAt(session) + quietMs;
      if (quietAt > now) this.wake(`session|${session.id}`, quietAt);
      ids.push(session.id);
    }
    if (historySessionIds(state, settings, keptOff, now, ids).length) await this.pass();
  }

  /** One pass; true when it ended on a failed ask or was held back. */
  private async passOnce(regroupOnly: boolean, period: ReadingPeriod | undefined): Promise<boolean> {
    let settings = await this.deps.settings.read();
    if (!settings.on) return false;
    // Only the lead asks (section 4); with none recorded yet, this computer becomes it.
    const lead = await this.leadCheck(settings);
    if (!lead.here) return false;
    if (lead.claim && lead.facts.me !== null) {
      settings = { ...settings, lead: lead.facts.me };
      await this.deps.settings.write(settings);
    }
    const choice = await this.reader(settings);
    if (choice.agent === null) return false;
    const ask = this.deps.sideAsks[choice.agent]!;
    const report = await bearingsPass({
      period,
      db: this.deps.db,
      settings,
      state: () => this.deps.source.state(),
      messages: (id) => this.deps.source.messages(id),
      ask,
      model: choice.model,
      effort: choice.effort,
      keptOff: () => this.deps.source.keptOff(),
      projectName: (p) => this.deps.source.projectName(p),
      now: this.deps.now,
      gate: () => this.gate(choice.agent, choice.model, settings),
      spent: (a) => this.spent(a),
      stored: (id, record) => this.momentsChanged(id, record),
      stopped: () => this.stopAsked || this.closed,
      hidden: () => this.deps.book.hidden(),
      ...(this.deps.timeoutMs ? { timeoutMs: this.deps.timeoutMs } : {}),
    }, regroupOnly);
    const daily = dailyPeriod(new Date(this.deps.now()));
    const forceRecap = period?.start === +daily.date && period.end === daily.end;
    let recapFailure: string | undefined;
    if ((this.recapDue || forceRecap) && !report.failure && !report.held && !this.stopAsked && !this.closed) {
      this.recapDue = false;
      const recap = await this.writeRecap(settings, ask, choice.model, choice.effort, forceRecap);
      if (recap?.kind === 'held') {
        report.held = recap.held;
        this.recapDue = true;
      } else if (recap?.kind === 'failed') recapFailure = recap.reason;
      else if (recap?.kind === 'written') report.asks++;
    }
    this.historyHeld = report.historyHeld === true;
    if (report.held === null) this.paused = null;
    const at = this.deps.now();
    if (report.asks > 0 || report.moments > 0) this.lastRead = { at, sessions: report.sessions, moments: report.moments, asks: report.asks };
    // Looked and found nothing to ask about: said apart, so the last pass that read something stays what Settings shows.
    this.lastChecked = report.asks === 0 && report.moments === 0 && report.held === null && report.failure === null && recapFailure === undefined ? at : null;
    if (recapFailure !== undefined) {
      this.lastFailure = { at, agent: choice.agent, reason: recapFailure, sessionId: null, title: 'Yesterday recap' };
      return true;
    }
    if (report.failure) {
      const state = await this.deps.source.state();
      const title = [...state.sessions, ...state.archived.sessions].find((s) => s.id === report.failure!.sessionId)?.title ?? '';
      this.lastFailure = { at: this.deps.now(), agent: choice.agent, reason: report.failure.reason, sessionId: report.failure.sessionId, title };
    }
    return report.failure !== null || report.held !== null;
  }

  /** One wake for a reason (a session's quiet minutes, tomorrow, a plan window's reset), replacing that reason's earlier one. */
  private wake(reason: string, when: number): void {
    this.wakes.get(reason)?.();
    this.wakes.set(
      reason,
      this.deps.scheduler.at(when, () => {
        this.wakes.delete(reason);
        void this.pass();
      }),
    );
  }

  /** A turn of this computer's session ended: read it once it has been quiet for the quiet minutes. */
  async turnEnded(sessionId: string): Promise<void> {
    if (this.closed) return;
    const settings = await this.deps.settings.read();
    this.marks = null;
    this.momentsGen += 1;
    this.changed();
    if (!settings.on) return;
    this.wake(`session|${sessionId}`, this.deps.now() + settings.limits.quietMinutes * 60_000);
  }

  // ---- what the user does ----------------------------------------------------------------------

  /** Switched on (with an optional backfill, as the first look offers) or off. */
  async setOn(on: boolean, backfill?: { choice: BackfillChoice; includeImported: boolean }): Promise<void> {
    const before = await this.deps.settings.read();
    const now = this.deps.now();
    if (!on) {
      await this.deps.settings.write({ ...before, on: false });
      this.stopAsked = true;
      this.cancelWakes();
      this.changed();
      return;
    }
    const since = backfill ? sinceOf(backfill.choice, now) : now;
    // Switched on here: this computer reads, until the user picks another (section 4).
    // A computer already chosen (on or off) keeps it; otherwise this one.
    const facts = (await this.deps.source.lead?.()) ?? NO_ACCOUNT;
    const chosen = before.lead !== null && leadOf(before.lead, facts).note !== LEAD_GONE;
    const lead = chosen ? before.lead : facts.me;
    await this.deps.settings.write({ ...before, on: true, lead, since: before.on && before.since !== null ? Math.min(before.since, since) : since, onAt: before.on && before.onAt !== null ? before.onAt : now, includeImported: backfill?.includeImported ?? before.includeImported });
    this.changed();
    this.recapDue = true;
    void this.pass();
  }

  /** "Read earlier sessions": the scope moves back, newest first, within the day's limit. Refused while off. */
  async backfill(choice: BackfillChoice, includeImported: boolean): Promise<void> {
    const before = await this.deps.settings.read();
    if (!before.on || before.since === null) throw new BearingsRefused('Bearings is off: switch it on first.');
    await this.deps.settings.write({ ...before, since: Math.min(before.since, sinceOf(choice, this.deps.now())), includeImported: before.includeImported || includeImported });
    this.changed();
    this.recapDue = true;
    void this.pass();
  }

  /** Stop: the scope goes back to now, imported sessions are left out again, and the pass under way ends after its ask. */
  async stop(): Promise<void> {
    const before = await this.deps.settings.read();
    await this.deps.settings.write({ ...before, since: before.on ? this.deps.now() : before.since, includeImported: false });
    this.clearRecapRetry();
    this.stopAsked = this.running !== null;
    this.historyHeld = false;
    this.changed();
  }

  private async regroupSessions(settings: BearingsSettings) {
    const state = await this.deps.source.state();
    return readableSessions({
      sessions: [...state.sessions, ...state.archived.sessions], links: state.links,
      keptOff: this.deps.source.keptOff(), includeImported: settings.includeImported,
    }).filter(session => !session.review);
  }

  async regenerateCount(): Promise<{ sessions: number; moments: number; asks: number }> {
    const settings = await this.deps.settings.read();
    const hidden = new Set(await this.deps.book.hidden());
    const eligible = new Set((await this.regroupSessions(settings)).map(s => s.id));
    let moments = 0;
    let sessions = 0;
    for (const { sessionId, record } of await this.deps.db.listMoments(Number.MAX_SAFE_INTEGER)) {
      if (!eligible.has(sessionId)) continue;
      const count = record.moments.filter(m => !hidden.has(bearingId(m))).length;
      if (count) sessions++;
      moments += count;
    }
    return { sessions, moments, asks: Math.ceil(moments / settings.limits.momentsAnAsk) };
  }

  /** Keep the current headings visible while the saved evidence is reconsidered. */
  private async resetGrouping(period?: ReadingPeriod): Promise<void> {
    const settings = await this.deps.settings.read();
    if (!settings.on || this.stopAsked || this.closed) return;
    const readable = await this.regroupSessions(settings);
    const hidden = new Set(await this.deps.book.hidden());
    await this.deps.db.transaction(async (tx) => {
      for (const session of readable) {
        const record = await tx.getMoments(session.id);
        if (!record?.moments.some((moment) => moment.activityGrouped || moment.activityGroupingAttempts)) continue;
        const moments = record.moments.map((moment) => {
          if (period && (moment.at < period.start || moment.at >= period.end)) return moment;
          if (hidden.has(bearingId(moment))) return moment;
          const { activityGrouped, activityGroupingAttempts, ...saved } = moment;
          return saved;
        });
        if (moments.some((moment, i) => moment !== record.moments[i])) await tx.putMoments(session.id, { ...record, moments });
      }
    });
    this.savedMoments = null;
    this.momentsGen += 1;
    this.changed();
  }

  async regenerate(period?: ReadingPeriod): Promise<void> {
    const settings = await this.deps.settings.read();
    if (!settings.on) throw new BearingsRefused('Switch Bearings on to regenerate.');
    const lead = await this.leadCheck(settings);
    if (!lead.here) throw new BearingsRefused(`${lead.note ?? 'Another computer creates the bearings.'} Regenerate there.`);
    const reader = await this.reader(settings);
    if (reader.agent === null) throw new BearingsRefused(reader.reason);
    if (this.running) throw new BearingsRefused('A Bearings pass is running. Regenerate when it finishes.');
    void this.pass(true, period);
  }

  /** Refresh: everything owed, now. */
  async refresh(): Promise<void> {
    const settings = await this.deps.settings.read();
    if (!settings.on) throw new BearingsRefused('Bearings is off: switch it on first.');
    this.recapDue = true;
    void this.pass();
  }

  /** The reading model and the numbers. A preset that does not exist, or one on Codex, is refused with the reason; a limit out of range too. */
  async setSettings(change: { customModel?: unknown; reading?: unknown; placing?: unknown; limits?: unknown; lead?: unknown }): Promise<void> {
    const before = await this.deps.settings.read();
    const presets = await this.deps.source.presets();
    const presetOf = (value: unknown, what: string): string | null => {
      if (value === null) return null;
      const preset = typeof value === 'string' ? presets.find((p) => p.id === value) : undefined;
      if (!preset) throw new BearingsRefused(`There is no model preset with that id for ${what}.`);
      if (preset.agent === 'codex') throw new BearingsRefused(CODEX_LEFT_OUT);
      return preset.id;
    };
    const custom = bearingsModel(change.customModel);
    if (change.customModel != null && !custom) throw new BearingsRefused('Choose a supported Bearings provider, model and effort.');
    const customModel = custom ?? (change.reading !== undefined || change.customModel === null ? undefined : before.customModel);
    const reading = custom ? null : change.reading === undefined ? before.reading : presetOf(change.reading, 'reading');
    const placing = change.placing === undefined ? before.placing : presetOf(change.placing, 'placing and summarising');
    let limits = before.limits;
    if (change.limits !== undefined) {
      const checked = checkBearingsLimits(change.limits, before.limits);
      if (!checked.ok) throw new BearingsRefused(checked.reason);
      limits = checked.limits;
    }
    let lead = before.lead;
    if (change.lead !== undefined) {
      const facts = (await this.deps.source.lead?.()) ?? NO_ACCOUNT;
      const choices = this.choices(await this.reader(before), facts);
      if (typeof change.lead !== 'string' || !choices.some((c) => c.id === change.lead)) throw new BearingsRefused('Choose a computer of the account to create the bearings.');
      const picked = choices.find((c) => c.id === change.lead)!;
      if (!mayLead(picked.id, choices)) throw new BearingsRefused(`${picked.name} cannot create the bearings: ${picked.cannot}`);
      // With no account this computer is the only one, and nothing is recorded.
      lead = picked.id === HERE ? before.lead : picked.id;
    }
    await this.deps.settings.write({ ...before, customModel, reading, placing, limits, lead });
    this.changed();
    // Picked as the lead: read what is owed now.
    if (lead !== before.lead) {
      this.recapDue = true;
      void this.pass();
    }
  }

  /** What a backfill as far back as `choice` would read: sessions, about how many asks, and the imported sessions in that range. */
  async backfillCount(choice: BackfillChoice, includeImported: boolean): Promise<BackfillCount> {
    const settings = await this.deps.settings.read();
    const state = await this.deps.source.state();
    const since = sinceOf(choice, this.deps.now());
    const marks = new Map((await this.deps.db.listMomentMarks()).map((m) => [m.sessionId, m]));
    const all = [...state.sessions, ...state.archived.sessions];
    const inRange = (ids: { id: string }[]) => new Set(ids.map((s) => s.id));
    const pick = (include: boolean) => readableSessions({ sessions: all, links: state.links, keptOff: this.deps.source.keptOff(), includeImported: include }).filter((s) => bearingsActivityAt(s, marks) >= since && hasNew(s, marks));
    const sessions = pick(includeImported);
    const without = inRange(pick(false));
    let asks = 0;
    for (const s of sessions) {
      if (s.review) continue;
      const messages = (await this.deps.source.messages(s.id)) ?? [];
      const mark = marks.get(s.id)?.mark ?? null;
      const from = mark === null ? firstInScope(messages, since) : firstPastMark(messages, mark);
      asks += readingPlan(messages, from, { project: '', session: s.id, tags: [], workstream: null }, { chars: settings.limits.charsAnAsk, asks: Number.MAX_SAFE_INTEGER }).spans.length;
    }
    const imported = pick(true).filter((s) => !without.has(s.id)).length;
    return { sessions: sessions.length, asks, imported };
  }

  private cancelWakes(): void {
    this.clearRecapRetry();
    for (const cancel of this.wakes.values()) cancel();
    this.wakes.clear();
  }

  /** Whether a pass is running (`Settles`). */
  busy(): boolean {
    return this.running !== null;
  }

  describe(): string {
    return `bearings (${this.running ? 'a pass running' : 'idle'})`;
  }

  /** Waits for the pass under way. */
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  close(): void {
    this.closed = true;
    this.cancelRecap?.();
    this.cancelWakes();
    this.unsubscribe();
    // The pass under way ends after its ask (`stopped`); a test's `quiesce()` waits for it until then.
    void this.settled().then(this.unregister);
    this.listeners.clear();
  }
}
