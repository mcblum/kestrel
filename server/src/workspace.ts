import type { ArtifactStoreDb } from './artifacts/store.ts';
import { FactoryStore } from './factories/store.ts';
import { StoreBrowser } from './factories/store-browse.ts';
import { StoreEditor } from './factories/store-edit.ts';
import type { StoreLocation } from '@kestrel/agent-contract/factories';
import { JobsBook } from './jobs/book.ts';
import { AgentParts } from './agent-book/parts.ts';
import { OLD_WHO_DOES_WHAT_KEY, WhoBook } from './who-does-what/book.ts';
import { AgentsBook } from './agent-book/book.ts';
import { WorkflowsBook } from './workflows/book.ts';
import { FactoriesBook, FactoryDraftsBook } from './factories/book.ts';
import { Runs } from './workflows/runs.ts';
import { Arrivals } from './workflows/arrivals.ts';
import { isElsewherePRRun, isLocalPRRun, prRecordOf, prRunOf, type PRWorkflowRecord } from './pull-requests/pr-runs.ts';
import type { Run } from '@kestrel/agent-contract/workflows';
import { sameOpenCards, type LastReply, type OpenCards } from '@kestrel/agent-contract/sessions';
import { CleanupBook } from './cleanup/book.ts';
import { SessionPresets } from './session-presets/api.ts';
import { accountSettingStore, SESSION_TIMEOUT_KEY, SettingsBook } from './settings/book.ts';
import type { ProjectNames } from './shared/account-settings.ts';
import { bookScopeOf } from '@kestrel/settings';
import type { SettingStore } from './suggestions/prefs.ts';
import type { DiskNotice } from '@kestrel/agent-contract/computers';
import { sessionWorkflows, workflowRef, workflowSignature, workflowViewRevision, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import { primaryWorkflow, prunedWorkflows, putWorkflow, readWorkflowLists, visibleWorkflows, type WorkflowLists } from './pull-requests/workflow-records.ts';
// Workspace logic: the operations that keep sessions, groups and links consistent.
// Depends only on the Persistence facade. Holds the one cached copy of the derived state.
// Pure derivation is in workspace-derive.ts, the session record and limit checks in
// workspace-records.ts, and the settings-backed parts (archive, project setup) in workspace-settings.ts.
import { Background } from './background/registry.ts';
import type { FiledBefore } from '@kestrel/imported-sessions';
import { archiveSessions, restoreArchivedIds, pruneArchived, sessionHidden, setArchived, type ArchiveKind } from './shared/archive.ts';
import { ARCHIVE_AGREED_MAX, archivedValue, archivedWithOf, archivedField, tooManyAgreed } from '@kestrel/agent-contract/sidebar';
import { withArchiveRefusals } from '@kestrel/agent-contract/sidebar';
import { aboutReplyOf, fileRefusal, ownedByFollowup } from '@kestrel/agent-contract/sessions';
import { defaultFolder } from '@kestrel/agent-contract/projects';
import type { ProjectSetup } from '@kestrel/agent-contract/connect';
import { randomUUID } from 'node:crypto';
import { reconcileGuide } from './onboarding/sessions.ts';
import { Onboarding } from './onboarding/setup.ts';
import { arrangedElsewhere, sessionField, workstreamField } from './shared/account-arrangement.ts';
import { addTag, parseTag, removeTag } from '@kestrel/session-tags';
import { isPermutation, isPinned, placePin, pinKey, storedPinOrder, visiblePins, type PinRef } from '@kestrel/agent-contract/sidebar';
import { asPinsState, samePins, type PinsState } from './shared/account-pins.ts';
import { DelegationLimitsPrefs, limitMessage } from './limits.ts';
import { DEFAULT_TIMEOUT_MINUTES, validTimeoutMinutes, TIMEOUT_PROBLEM } from '@kestrel/agent-contract/core';
import { ReviewRoundsPrefs } from './review-rounds.ts';
import { depthOf, startLinkOf, workflowLinkId, isFoldLink, handoffChain, subtreeIds } from '@kestrel/agent-contract/core';

/** How many times in a row a task may be handed from session to session before it has to be done where it is. */
export const MAX_HANDOFFS_IN_A_ROW = 5;
import { worktreeRepo } from '@kestrel/agent-host/worktree-repo';
import { fitsGroup, joinRefusal, moveGroupRefusal } from '@kestrel/agent-contract/projects';
import { visibleWaits } from '@kestrel/agent-contract/sessions';
import { isOpenWork, afterUserMessage, archiveRefusal, removeRefusal, childGroupId, delegateWorkstream, earlierDelegates, leadOf, shownWorkstreams, visibleWorkstreams, workstreamName, workstreamObjective, workstreamOf } from '@kestrel/agent-contract/delegation';
import { nameTakenBy, projectRecord, type NewProject } from './project-record.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { FeedHidden } from './feed/feed-hidden.ts';
import { SeenStore } from './seen.ts';
import { AccountReplica, MACHINE, machineCards } from './account-replica.ts';
import { hiddenParentLinks, remoteLinks } from '@kestrel/agent-contract/delegation';
import { archivedOnAccountOf, takenOnAccount, withRemote } from './account-view.ts';
import { archiveScope, MORE_UNDER_IT } from '@kestrel/navigation';
import { TIMEOUT_NOTE } from '@kestrel/agent-contract/core';
import { lostWorkerNote, childLinks, holdFoldRelease, limitsOver, parentLinks, withParent, withoutParent, waitsElsewhere, waitsTakenOut, withChild, withChildrenElsewhere, withPutBack, withRemoval, withoutWorkstream, withPartsElsewhere, withoutChild, type ParentElsewhere, type ChildElsewhere, type ExpectElsewhere, type ElsewhereRecord } from '@kestrel/agent-contract/delegation';
import { AccountProjects, heldProjects, PROJECT } from './account-projects.ts';
import { AccountOffers } from './account-offers.ts';
import { ArrangementStore } from './arrangement-store.ts';
import { FollowupBook } from './followups/book.ts';
import { ScopeBook } from './scope-of-work/book.ts';
import { BearingsBook } from './bearings/book.ts';
import { MomentsStore } from './bearings/moments-store.ts';
import { RepoKeys } from './repo-keys.ts';
import { ProjectMaterial } from './project-material/material.ts';
import { deriveState, trailFor, withoutArchived } from './workspace-derive.ts';
import { checkLimits, checkLive, copyTags, EMPTY_DETAIL, importedRecord, insertSession, projectNamer, refuseWhileWorking, archivePlanOf, type DelegateTask, type ImportedSession, type NewSession } from './workspace-records.ts';
import * as settings from './workspace-settings.ts';
import type { ReviewMark } from '@kestrel/agent-contract/reviews';
import type { AutopilotRecord } from '@kestrel/agent-contract/reviews';
import { readFailures, withFailures, type ImportFailure } from './shared/import-failures.ts';
import type { Agent, ChatMessage, Group, Link, Pin, PinKind, Project, RequestLink, Session, SessionDetail, SessionRequestLink, SessionSettings, SessionState, SessionWait, WorkstreamStatus, WorkspaceState, Workstream } from '@kestrel/agent-contract/core';
import type { Persistence, StoredDetail } from './persistence/types.ts';

export { deriveState, withoutArchived };
export type { DelegateTask, ImportedSession, NewSession };

/** The setting that says `adoptEarlierDelegates` has run. */
const EARLIER_DELEGATES_ADOPTED = 'workstreams-earlier-delegates-adopted';

export type { FiledBefore } from '@kestrel/imported-sessions';

/** Continued in Kestrel since it was imported: an ordinary session, which Undo of the import leaves. */
/** Where the import failures are kept (shared/import-failures.ts). */
const IMPORT_FAILURES = 'import-failures';
/** When this computer's pins were taken off and its order last set by hand, for the account's merge (shared/account-pins.ts). */
const PIN_TIMES_KEY = 'pins-times';
type PinTimes = Pick<PinsState, 'unpinned' | 'orderAt'>;
/**
 * The times as stored. Pins kept before they were the account's have none: their order counts as set when the last of
 * them was pinned, so a computer's order from before is not lost to one that never had any.
 */
const pinTimesOf = (json: string | null, pins: readonly Pin[]): PinTimes => {
  if (json === null) return { unpinned: {}, orderAt: Math.max(0, ...pins.map((p) => p.pinnedAt)) };
  let raw: unknown = null;
  try {
    raw = JSON.parse(json);
  } catch {
    raw = null;
  }
  const { unpinned, orderAt } = asPinsState(raw);
  return { unpinned, orderAt };
};
const wasContinued = (s: Session): boolean => s.importedFrom?.continuedAt !== undefined;

/** The setting pull request workflows were kept in before they were workflows of the built-in workflow. */
const OLD_PR_WORKFLOWS = 'pr-workflows';

/** Each session's pull request workflows, oldest first, read from the workflows of the built-in workflow. */
function prListsOf(runs: readonly Run[]): WorkflowLists {
  const lists: WorkflowLists = Object.create(null);
  const ours = runs.filter(isLocalPRRun).sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
  for (const run of ours) if (run.lead) (lists[run.lead] ??= []).push(prRecordOf(run));
  return lists;
}

/** Where another computer's session's workflows are listed: by that computer's id and the session's. */
const elsewhereKey = (machine: string, session: string): string => `${machine}\u0000${session}`;

/**
 * Other computers' sessions' pull request workflows, oldest first, from the runs each sent (shared/account-runs.ts).
 * Only for drawing their card here; every action on one is carried out by the computer that runs it.
 */
function elsewherePRListsOf(runs: readonly Run[]): ReadonlyMap<string, PRWorkflowRecord[]> {
  const lists = new Map<string, PRWorkflowRecord[]>();
  const theirs = runs.filter(isElsewherePRRun).sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
  for (const run of theirs) {
    if (!run.lead) continue;
    const key = elsewhereKey(run.machine, run.lead);
    lists.set(key, [...(lists.get(key) ?? []), prRecordOf(run)]);
  }
  return lists;
}

/**
 * The view with each session of another computer carrying its pull request workflows, as one of this computer's does
 * (Matt, 2026-12-17: a card offered on one computer shows on every desktop of the account). A session keeps its identity
 * when it has none.
 */
export function withElsewhereWorkflows(view: WorkspaceState, runs: readonly Run[]): WorkspaceState {
  const lists = elsewherePRListsOf(runs);
  if (lists.size === 0) return view;
  let changed = false;
  const sessions = view.sessions.map((session) => {
    if (!session.runsOn || session.prWorkflows) return session;
    const shown = visibleWorkflows(lists.get(elsewhereKey(session.runsOn, session.id)) ?? []).map(progressOf);
    if (!shown.length) return session;
    changed = true;
    return { ...session, prWorkflow: shown.at(-1), prWorkflows: shown };
  });
  return changed ? { ...view, sessions } : view;
}

/** What a window is told of a stored workflow: its progress, without the form, branch and runs the server keeps. */
function progressOf(record: PRWorkflowRecord): PRWorkflowProgress {
  const { choices, index, status, line, awaitingStart, asked, route, existing, canReview, number, completion, mergedAt, reviewerId, viewRevision, repair, tried } = record;
  const base = record.base ?? record.form?.base;
  const title = record.title ?? record.form?.title;
  return { ...(record.id ? { id: record.id } : {}), ...(title ? { title } : {}), choices, index, status, line, awaitingStart, ...(awaitingStart && asked ? { asked } : {}), ...(awaitingStart && route ? { route } : {}), existing, canReview, number, base, completion, ...(reviewerId ? { reviewerId } : {}), ...(mergedAt === undefined ? {} : { mergedAt }), ...(viewRevision === undefined ? {} : { viewRevision }), ...(repair?.question ? { repair: { question: repair.question } } : {}), ...(tried?.length ? { tried } : {}) };
}

/** The last place given in the order this computer makes sidebars (`AsideOf.order`). This computer's own: never synced. */
const ASIDE_ORDER_KEY = 'asides.order';

/** A session's record as another write stores it along: what changes in it, by what is stored when that write runs. */
export interface SessionWrite { id: string; detail: (stored: StoredDetail) => Partial<StoredDetail> }

export class Workspace {
  readonly onboarding: Onboarding;
  /** Settings → Workflow → Delegation limits. */
  readonly limits: DelegationLimitsPrefs;
  /** Settings → Workflow → Review rounds (review-rounds.ts). */
  readonly reviewRounds: ReviewRoundsPrefs;
  /** The one record of what the user has looked at, for every window and a paired phone (seen.ts). */
  readonly seen: SeenStore;
  /** The posts hidden from Kestrel Feed, for every window and computer (feed/feed-hidden.ts). */
  readonly feedHidden: FeedHidden;
  /** Every session's open cards have been read since this start (runtime/start-options.ts `seedOpenCards`). */
  openCardsRead = false;
  /** What this computer keeps of the account's other machines' sessions (account-replica.ts). */
  readonly account: AccountReplica;
  /** What this computer keeps of the projects the account's other machines have (account-projects.ts). */
  readonly accountProjects: AccountProjects;
  /** What the account's other machines offer for a new session (account-offers.ts), pushed to the windows. */
  readonly accountOffers: AccountOffers;
  /** The account's arrangement as this computer holds it (arrangement-store.ts): groups, tags, titles, orders, colours, dismissals. */
  readonly arrangement: ArrangementStore;
  /** The account's followups as this computer holds them (followups/book.ts); the view is built by followups/service.ts. */
  readonly followups: FollowupBook;
  /** The account's Scopes of Work as this computer holds them (scope-of-work/book.ts, shared/scope-of-work.ts). */
  readonly scopes: ScopeBook;
  readonly jobs: JobsBook;
  /** The account's agents and the roles the user added, as this computer holds them (agent-book/book.ts, shared/account-agents.ts). */
  readonly agents: AgentsBook;
  /** Who does what, the model presets and the roles table, as this computer holds the account's (who-does-what/book.ts, shared/account-who.ts). */
  readonly whoDoesWhat: WhoBook;
  /** What the parts the account's agents ran came to (agent-book/parts.ts, shared/agent-parts.ts): the scorecard's facts. */
  readonly agentParts: AgentParts;
  /** The account's workflow definitions as this computer holds them (workflows/book.ts, shared/account-workflows.ts). */
  readonly workflows: WorkflowsBook;
  /** The workflows this computer runs and those the account's other computers run (workflows/workflows.ts). */
  readonly runs: Runs;
  /** What arrived at the factories, this computer's and the others' (shared/arrivals.ts). */
  readonly arrivals: Arrivals;
  /** The account's factories as this computer holds them (factories/book.ts, shared/account-factories.ts). */
  readonly factories: FactoriesBook;
  readonly factoryStore: FactoryStore;
  /** Kestrel Artifacts' records and wrapped keys, through the facade (artifacts/store.ts holds the sealed bytes). */
  readonly artifactDb: ArtifactStoreDb;
  /** The factories drafted by an agent, waiting for the person's approval (shared/factory-draft.ts). */
  readonly factoryDrafts: FactoryDraftsBook;
  /** What Kestrel cleans up by itself, the account's (cleanup/book.ts; worker-nodes.md 17.1). */
  readonly cleanup: CleanupBook;
  /** How Kestrel behaves, for the account (settings/book.ts; worker-nodes.md 18.6): the one copy. */
  readonly settingsBook: SettingsBook;
  /** New session's session presets, the account's (session-presets/api.ts). */
  readonly sessionPresets: SessionPresets;
  /** The settings table as the settings' own stores read it: the account's settings through the book. */
  readonly settings: SettingStore;
  /** Bearings' settings, the user's corrections and what each computer spent, as this computer holds them (bearings/book.ts). */
  readonly bearings: BearingsBook;
  /** Every session's moments, this computer's and the account's other computers' (bearings/moments-store.ts). */
  readonly bearingsMoments: MomentsStore;
  /** Each project's instructions and what is said about its files (project-material/material.ts); not in the state a window is sent. */
  readonly projectMaterial: ProjectMaterial;
  /** Which repositories each project is, as every computer of the account names them. */
  readonly repos = new RepoKeys();
  /** This server's background work (background/registry.ts): every runner registers here, and a test waits it out with `quiesce()`. */
  readonly background = new Background();
  private viewCache: WorkspaceState | null = null;
  private viewLoading: Promise<WorkspaceState> | null = null;
  private cache: WorkspaceState | null = null;
  private loading: Promise<WorkspaceState> | null = null;
  private version = 0;
  private listeners = new Set<() => void>();
  private readonly pendingInputs = new Map<string, readonly string[]>();
  /** This computer's low disk (cleanup/disk-watch.ts), held in memory and drawn into the state. */
  private diskNotice: DiskNotice | null = null;
  private readonly openCards = new Map<string, OpenCards>();
  private readonly lastReplies = new Map<string, LastReply>();

  constructor(
    private readonly db: Persistence,
    private readonly clock: () => number = Date.now,
    seedOnboarding = false,
  ) {
    this.onboarding = new Onboarding(db, seedOnboarding ? () => this.changed() : undefined);
    this.settingsBook = new SettingsBook(db, clock);
    this.settings = accountSettingStore(db, this.settingsBook, () => this.projectNames());
    this.limits = new DelegationLimitsPrefs({ settings: this.settings });
    this.sessionPresets = new SessionPresets({ settings: this.settings, names: () => this.projectNames(), projects: async () => (await this.state()).projects });
    this.reviewRounds = new ReviewRoundsPrefs({ settings: this.settings });
    this.account = new AccountReplica(db, unpinned => this.wrote(Boolean(unpinned)), async (tx, here, heads) => {
      const removed = await reconcileGuide(tx, here, heads);
      if (!removed.length) return;
      return await this.takePinsOff(tx, removed) ? 'unpinned' : 'removed';
    });
    this.accountProjects = new AccountProjects(db, () => this.changed());
    this.accountOffers = new AccountOffers(db);
    this.arrangement = new ArrangementStore(db, () => this.changed(), clock, () => {
      for (const listener of this.uiStateListeners) listener();
    });
    this.projectMaterial = new ProjectMaterial(db, clock);
    this.followups = new FollowupBook(db, clock);
    this.scopes = new ScopeBook(db, clock);
    this.jobs = new JobsBook(db, clock);
    this.agents = new AgentsBook(db, clock);
    this.agentParts = new AgentParts(db, clock);
    this.whoDoesWhat = new WhoBook(db, clock, () => this.settings.getSetting(OLD_WHO_DOES_WHAT_KEY));
    this.workflows = new WorkflowsBook(db, clock);
    this.factories = new FactoriesBook(db, clock);
    this.factoryStore = new FactoryStore(db, clock);
    this.artifactDb = db;
    this.factoryDrafts = new FactoryDraftsBook(db, clock);
    this.runs = new Runs(db);
    this.arrivals = new Arrivals(db, () => this.clock());
    // A workflow's change is a change of the workspace: a pull request workflow is drawn on its session.
    this.runs.onChange(() => this.changed());
    this.cleanup = new CleanupBook(db, clock);
    this.bearings = new BearingsBook(db, clock);
    this.bearingsMoments = new MomentsStore(db, async () => new Set((await this.account.heads()).map((h) => h.id)));
    this.seen = new SeenStore({
      settings: db,
      // What is drawn is what can be looked at: another computer's sessions are marked seen here too.
      sessions: async () => {
        const state = await this.view();
        return [...state.sessions, ...state.archived.sessions];
      },
      now: clock,
    });
    this.feedHidden = new FeedHidden({
      settings: db,
      own: async () => {
        const state = await this.state();
        return [...state.sessions, ...state.archived.sessions];
      },
      seen: () => this.seen.view(),
      cardsRead: () => this.openCardsRead,
    });
  }

  /** What a factory's Data page reads of the store; `location` says where a factory's store stands on this computer. */
  storeBrowser(location: (factory: string) => Promise<StoreLocation>): StoreBrowser {
    return new StoreBrowser(this.db, this.factoryStore, location);
  }

  /** What a person changes there. */
  storeEditor(location: (factory: string) => Promise<StoreLocation>): StoreEditor {
    return new StoreEditor(this.db, this.factoryStore, location);
  }

  /** Called after every committed write. Listeners should read `state()` when they are ready to. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.version++;
    this.cache = null;
    this.loading = null;
    this.viewCache = null;
    this.viewLoading = null;
    for (const listener of this.listeners) listener();
  }

  /** Publish request identities only when the owning session's set of open cards changes. */
  setPendingInputs(sessionId: string, ids: readonly string[]): void {
    const previous = this.pendingInputs.get(sessionId) ?? [];
    if (previous.length === ids.length && previous.every((id, i) => id === ids[i])) return;
    if (ids.length) this.pendingInputs.set(sessionId, ids);
    else this.pendingInputs.delete(sessionId);
    this.changed();
  }

  /** The end of a session's last reply (agent-contract sessions/last-reply.ts); drawn only of one another session started. */
  setLastReply(sessionId: string, reply: LastReply | undefined): void {
    const before = this.lastReplies.get(sessionId);
    if (before?.id === reply?.id && before?.text === reply?.text) return;
    if (reply) this.lastReplies.set(sessionId, reply);
    else this.lastReplies.delete(sessionId);
    this.changed();
  }

  /** What a session's conversation holds open (shared/open-cards.ts); published only when it changed. */
  setOpenCards(sessionId: string, cards: OpenCards | undefined): void {
    if (sameOpenCards(this.openCards.get(sessionId), cards)) return;
    if (cards) this.openCards.set(sessionId, cards);
    else this.openCards.delete(sessionId);
    this.changed();
  }

  // ---- reads --------------------------------------------------------------------

  /**
   * The derived workspace state. Computed once per change and shared by every reader;
   * concurrent callers during a load wait on the same promise instead of querying again.
   */
  state(): Promise<WorkspaceState> {
    if (this.cache) return Promise.resolve(this.cache);
    if (this.loading) return this.loading;
    const version = this.version;
    const load = Promise.all([this.db.listProjects(), this.db.listGroups(), this.db.listSessions(), this.db.listLinks(), settings.readArchived(this.db), this.db.listTags(), this.db.listPins(), this.db.listAllRequestLinks(), this.db.listWorkstreams(), this.db.listWaits(), settings.readAutopilot(this.db), settings.readElsewhere(this.db), this.prWorkflowLists()]).then(([projects, groups, sessions, stored, archived, tags, pins, requests, workstreams, waits, autopilot, elsewhere, workflows]) => {
      // A session started by a session on another computer is that session's delegate child here too (shared/delegate-elsewhere.ts).
      const links = elsewhere.parents.length > 0 ? [...stored, ...parentLinks(elsewhere, new Set(sessions.map((x) => x.id)))] : stored;
      const derived = withoutArchived(deriveState(projects, groups, sessions, links, tags, worktreeRepo, requests, autopilot), archived);
      const shown = { sessions: new Set(derived.sessions.map((x) => x.id)), projects: new Set(derived.projects.map((x) => x.id)), groups: new Set(derived.groups.map((x) => x.id)) };
      // An archived workstream is out of the sidebar's list and kept apart, still pointing at its sessions; a child on
      // another computer stays in it (the view draws it from its head).
      // Those children are kept in this computer's record, never in its workstream tables (which hold only its own sessions).
      const away = elsewhere.children.length > 0 ? new Set(elsewhere.children.map((c) => c.childId)) : null;
      const inWorkstreams = away ? new Set([...shown.sessions, ...away]) : shown.sessions;
      const all = withChildrenElsewhere(workstreams, elsewhere);
      const split = shownWorkstreams(all, inWorkstreams);
      // A wait shows only between sessions in sight, whether or not their workstream is archived; one on a session on
      // another computer is this computer's record's.
      const allWaits = elsewhere.expects.length > 0 ? [...waits, ...waitsElsewhere(elsewhere)] : waits;
      const startedByOne = new Set(links.flatMap((l) => (l.kind === 'delegate' ? [l.childId] : [])));
      const withWorkflows = derived.sessions.map(session => {
        const lastReply = startedByOne.has(session.id) ? this.lastReplies.get(session.id) : undefined;
        const pendingInputIds = this.pendingInputs.get(session.id);
        const openCards = this.openCards.get(session.id);
        const withCards = { ...session, ...(pendingInputIds ? { pendingInputIds } : {}), ...(openCards ? { openCards } : {}), ...(lastReply ? { lastReply } : {}) };
        const shown = visibleWorkflows(workflows[session.id] ?? []).map(progressOf);
        if (!shown.length) return pendingInputIds || openCards || lastReply ? withCards : session;
        return { ...withCards, prWorkflow: shown.at(-1), prWorkflows: shown };
      });
      const state: WorkspaceState = { ...derived, sessions: withWorkflows, workstreams: split.active, archivedWorkstreams: split.archived, waits: visibleWaits(allWaits, visibleWorkstreams(all, inWorkstreams)), pins: visiblePins(pins, shown), ...(this.diskNotice ? { disk: this.diskNotice } : {}) };
      if (version === this.version) this.cache = state;
      if (this.loading === load) this.loading = null;
      return state;
    });
    this.loading = load;
    return load;
  }

  /**
   * What a window draws: this computer's state with the sessions the account's other computers run
   * (shared/machines.ts, `runsOn`) and the projects they have that this computer does not. Computed once per change and shared, as `state()` is. Everything that
   * runs, files, counts or acts on sessions reads `state()`, which holds this computer's own and no other;
   * with no account, or no other computer, this is that same object.
   */
  view(): Promise<WorkspaceState> {
    if (this.viewCache) return Promise.resolve(this.viewCache);
    if (this.viewLoading) return this.viewLoading;
    const version = this.version;
    const load = Promise.all([this.state(), this.db.listAccountSessions(), this.db.listAccountRecords(MACHINE), this.db.listAccountRecords(PROJECT), this.arrangement.book(), this.elsewhere(), this.runs.list(), this.db.listWaits()]).then(async ([state, heads, machines, projectRecords, arranged, elsewhere, runs, waits]) => {
      const projects = heldProjects(projectRecords).map((h) => h.project);
      const keys = heads.length > 0 || projects.length > 0 ? new Map(await Promise.all(state.projects.map(async (p) => [p.id, await this.repos.ofProject(p)] as const))) : new Map<string, string[]>();
      // An archive the account asked for and a session's computer set back carries why, on every device (issue 123).
      // The two owners already confirmed this fold. A replica head may still show the preceding relationship.
      const ownIds = new Set([...state.sessions, ...state.archived.sessions].map((s) => s.id));
      const folds = new Map(elsewhere.children.filter((c) => c.foldId).map((c) => [c.childId, c]));
      const expired = new Map(elsewhere.children.filter(c => c.timedOutActivityAt !== undefined).map(c => [c.childId, c]));
      const currentHeads = heads.map((head) => {
        const timeout = expired.get(head.id);
        if (head.state === 'running' && timeout && timeout.timedOutActivityAt === head.lastActivityAt && timeout.machine.id === head.runsOn) {
          head = { ...head, state: 'interrupted', note: TIMEOUT_NOTE + lostWorkerNote(timeout.machine.name, timeout.timeoutMinutes) };
        }
        const fold = folds.get(head.id);
        if (fold && fold.machine.id === head.runsOn) return { ...head, link: { parentId: fold.parentId, kind: 'delegate' as const, foldId: fold.foldId } };
        if (head.link?.foldId && ownIds.has(head.link.parentId)) return { ...head, link: undefined };
        return head;
      });
      const remoteView = withRemote(state, currentHeads, machineCards(machines), keys, projects, arranged, [...waits, ...waitsElsewhere(elsewhere)]);
      // A part on another computer is drawn with where it stands, from this computer's record of it (shared/own-worktree.ts).
      const partsShown = withPartsElsewhere(remoteView.sessions, elsewhere);
      const withParts = partsShown === remoteView.sessions ? remoteView : { ...remoteView, sessions: [...partsShown] };
      const baseView = withElsewhereWorkflows(withArchiveRefusals(await this.withViewPins(withParts, state), arranged), runs);
      const view = arranged?.['review|autoApprove']?.[1] === true ? { ...baseView, reviewAutoApprove: true } : baseView;
      if (version === this.version) this.viewCache = view;
      if (this.viewLoading === load) this.viewLoading = null;
      return view;
    });
    this.viewLoading = load;
    return load;
  }

  /**
   * The pins in sight in the view: `state()` knows only this computer's sessions, so a pinned session
   * that runs on another computer is put back here once the view has it (issue 76). With nothing from
   * elsewhere the view is the state, pins and all.
   */
  private async withViewPins(view: WorkspaceState, state: WorkspaceState): Promise<WorkspaceState> {
    if (view === state) return view;
    const shown = { sessions: new Set(view.sessions.map((x) => x.id)), projects: new Set(view.projects.map((x) => x.id)), groups: new Set(view.groups.map((x) => x.id)) };
    const pins = visiblePins(await this.db.listPins(), shown);
    const same = pins.length === state.pins.length && pins.every((p, i) => pinKey(p) === pinKey(state.pins[i]!));
    return same ? view : { ...view, pins };
  }

  async detail(sessionId: string): Promise<SessionDetail | null> {
    const state = await this.state();
    const session = state.sessions.find((s) => s.id === sessionId);
    if (!session) return null;
    // The user's words a child was given are not view data: they stay with the server (shared/user-said.ts).
    const { userSaid: _words, wakeOwed: _owed, receipts: _receipts, ...stored } = (await this.db.getDetail(sessionId)) ?? EMPTY_DETAIL;
    return { session, ...EMPTY_DETAIL, ...stored, trail: trailFor(sessionId, state) };
  }

  /** The sessions whose stored news should start a turn in them (shared/wake-owed.ts). */
  wakesOwed(): Promise<string[]> {
    return this.db.listWakesOwed();
  }

  /** The stored detail as it is, without defaults; null for a session that never had one. */
  storedDetail(sessionId: string): Promise<StoredDetail | null> {
    return this.db.getDetail(sessionId);
  }

  /** The pull or merge requests linked to a session, in the order they were linked. */
  requestLinks(sessionId: string): Promise<RequestLink[]> {
    return this.db.listRequestLinks(sessionId);
  }

  /** Every session's linked requests, each with its session: one read for the Pull requests page. */
  allRequestLinks(): Promise<SessionRequestLink[]> {
    return this.db.listAllRequestLinks();
  }

  // ---- writes ---------------------------------------------------------------------

  private autopilotWrites: Promise<unknown> = Promise.resolve();
  private readonly mergedListeners = new Set<(sessionId: string, merged: readonly RequestLink[]) => void>();
  private readonly requestListeners = new Set<(sessionId: string, link: RequestLink) => void>();

  /** Told each time a request is first linked to a session (one its agent opened, or one the form did). Returns the undo. */
  onRequestLinked(listener: (sessionId: string, link: RequestLink) => void): () => void {
    this.requestListeners.add(listener);
    return () => void this.requestListeners.delete(listener);
  }

  /** Told each time a session's pull request is first seen merged. Returns the undo. */
  onMerged(listener: (sessionId: string, merged: readonly RequestLink[]) => void): () => void {
    this.mergedListeners.add(listener);
    return () => void this.mergedListeners.delete(listener);
  }

  /**
   * Records requests a lookup saw: each not linked to the session yet is linked, stamped with the
   * clock; each already linked takes the state it was seen in. Returns the links it added. Nothing
   * for a session that is gone. A session's newest request decides its status (status.ts), so the
   * state is invalidated and broadcast when anything was added or changed state, and only then.
   */
  async recordRequests(sessionId: string, requests: readonly Omit<RequestLink, 'linkedAt'>[]): Promise<RequestLink[]> {
    if (requests.length === 0) return [];
    const linkedAt = this.clock();
    const merged: RequestLink[] = [];
    const { added, updated } = await this.db.transaction(async (tx) => {
      if (!(await tx.getSession(sessionId))) return { added: [], updated: 0 };
      const added: RequestLink[] = [];
      let updated = 0;
      for (const request of requests) {
        const link = { ...request, linkedAt };
        if (await tx.insertRequestLink(sessionId, link)) {
          added.push(link);
          if (request.state === 'merged') merged.push(link);
        } else if (request.state && (await tx.setRequestState(sessionId, request.host, request.number, request.state))) {
          updated++;
          if (request.state === 'merged') merged.push(link);
        }
      }
      return { added, updated };
    });
    if (added.length + updated > 0) this.changed();
    for (const link of added) for (const listener of this.requestListeners) listener(sessionId, link);
    // A request seen merged for the first time: whoever cleans up after a merge is told (cleanup/on-merge.ts).
    if (merged.length) for (const listener of this.mergedListeners) listener(sessionId, merged);
    return added;
  }

  async updateReviewMark(id: string, change: (mark: ReviewMark) => ReviewMark): Promise<void> {
    const saved = await this.db.transaction(async (tx) => {
      const mark = (await tx.getSession(id))?.review;
      return mark ? tx.updateSession(id, { review: change(mark) }) : false;
    });
    if (saved) this.changed();
  }

  /** A poll finishing after a toggle may only advance the watch it actually read. */
  async updateReviewWatch(id: string, watchId: string | undefined, change: (mark: ReviewMark) => ReviewMark): Promise<boolean> {
    const saved = await this.db.transaction(async (tx) => {
      const mark = (await tx.getSession(id))?.review;
      if (!mark || mark.watch?.id !== watchId) return false;
      return tx.updateSession(id, { review: change(mark) });
    });
    if (saved) this.changed();
    return saved;
  }

  /**
   * Set or clear one session's Autopilot (shared/autopilot.ts). Writes run one after another, and the
   * state changes only when the record really did, so a look that changes nothing broadcasts nothing.
   */
  async setAutopilot(sessionId: string, record: AutopilotRecord | null): Promise<void> {
    await this.replaceAutopilot(sessionId, record);
  }

  /** `setAutopilot` for the workflow `workflowId`: false, and nothing written, once it was cancelled, read in the same transaction. */
  setAutopilotFor(sessionId: string, record: AutopilotRecord, workflowId: string): Promise<boolean> {
    const work = this.autopilotWrites.then(async () => {
      const saved = await this.runs.transact(async (tx, db) => {
        if ((await tx.get(workflowId))?.data.cancelled === true) return false;
        await settings.saveAutopilot(db, new Map(await settings.readAutopilot(db)).set(sessionId, record));
        return true;
      });
      if (saved) this.changed();
      return saved;
    });
    this.autopilotWrites = work.catch(() => undefined);
    return work;
  }

  replaceAutopilot(sessionId: string, record: AutopilotRecord | null, expected?: AutopilotRecord | null): Promise<boolean> {
    const work = this.autopilotWrites.then(async () => {
      const all = new Map(await settings.readAutopilot(this.db));
      const before = all.get(sessionId) ?? null;
      if (expected !== undefined && JSON.stringify(before) !== JSON.stringify(expected)) return false;
      if (JSON.stringify(before) === JSON.stringify(record)) return true;
      if (record) all.set(sessionId, record);
      else all.delete(sessionId);
      await settings.saveAutopilot(this.db, all);
      this.changed();
      return true;
    });
    this.autopilotWrites = work.catch(() => undefined);
    return work;
  }

  /**
   * Each session's one workflow as read before a session could hold several: its newest running one, else its newest
   * (pull-requests/workflow-records.ts). What acts on one workflow of several reads `prWorkflowLists`.
   */
  async prWorkflowRecords(): Promise<Record<string, PRWorkflowRecord>> {
    const lists = await this.prWorkflowLists();
    const records: Record<string, PRWorkflowRecord> = Object.create(null);
    for (const [sessionId, list] of Object.entries(lists)) {
      const primary = primaryWorkflow(list);
      if (primary) records[sessionId] = primary;
    }
    return records;
  }

  /** Every session's workflows, oldest first: the built-in workflow's workflows, read once per change of them. */
  async prWorkflowLists(): Promise<WorkflowLists> {
    await this.oldPRWorkflowsRead();
    const runs = await this.runs.list();
    if (this.prLists?.from !== runs) this.prLists = { from: runs, lists: prListsOf(runs) };
    return this.prLists.lists;
  }

  private prLists: { from: readonly Run[]; lists: WorkflowLists } | null = null;
  private oldPRWorkflows: Promise<void> | null = null;

  /**
   * The first reading of the setting pull request workflows were kept in before they were workflows of the built-in
   * workflow: each record becomes a workflow, in one transaction that then deletes the setting, so the setting is there,
   * untouched, until the workflows holding it are written. A second run finds nothing; a record whose workflow is there
   * already is left as it is. Each session keeps its running workflows and its newest finished ones, as before.
   */
  private oldPRWorkflowsRead(): Promise<void> {
    this.oldPRWorkflows ??= this.runs
      .transact(async (tx, db) => {
        const raw = await db.getSetting(OLD_PR_WORKFLOWS);
        if (raw === null) return;
        let lists: WorkflowLists;
        try {
          lists = readWorkflowLists(JSON.parse(raw));
        } catch {
          lists = Object.create(null);
        }
        const sessions = new Map((await db.listSessions()).map((x) => [x.id, x]));
        const now = this.clock();
        for (const [lead, list] of Object.entries(lists)) {
          const session = sessions.get(lead);
          const kept = prunedWorkflows(list);
          for (const [index, given] of kept.entries()) {
            const record = given.id ? (given as PRWorkflowRecord & { id: string }) : { ...given, id: randomUUID() };
            if (await tx.get(record.id)) continue;
            await tx.put(prRunOf(record, { lead, project: session?.landedIn ?? session?.startedIn ?? null, now, startedAt: now - kept.length + index }, null));
          }
        }
        await db.deleteSetting(OLD_PR_WORKFLOWS);
      })
      .catch((error: unknown) => {
        this.oldPRWorkflows = null;
        console.error('[kestrel] could not read the pull request workflows kept before they were factory workflows', error);
      });
    return this.oldPRWorkflows;
  }

  /** Acknowledge only the revision that was actually visible to the window. */
  async markWorkflowSeen(sessionId: string, ref: string, revision: number): Promise<void> {
    const session = (await this.view()).sessions.find(row => row.id === sessionId);
    const flow = session && sessionWorkflows(session).find(item => workflowRef(sessionId, item) === ref);
    if (flow && workflowViewRevision(flow) === revision) await this.seen.markWorkflow(ref, revision);
  }

  /** A finished workflow's card put away for the account, or shown again: only a workflow the session has. */
  async closeWorkflowCard(sessionId: string, ref: string, closed: boolean): Promise<void> {
    const session = (await this.view()).sessions.find(row => row.id === sessionId);
    const flow = session && sessionWorkflows(session).find(item => workflowRef(sessionId, item) === ref);
    if (!flow) throw new Refused('That workflow is not one of this session\'s.');
    await this.seen.markWorkflowClosed(ref, closed);
  }

  /** A Scope of Work looked at: only a change the book holds for it, never one ahead of it. */
  async markScopeSeen(sessionId: string, changedAt: number): Promise<void> {
    const at = (await this.scopes.scope(sessionId)).changedAt;
    if (at !== undefined && changedAt <= at) await this.seen.markScope(sessionId, changedAt);
  }

  /**
   * One write to one of a session's workflows, refused (false) when `expected` is not what is stored. `expected` null
   * adds a new workflow beside the others; see `putWorkflow` for the rest.
   */
  async setPRWorkflow(id: string, given: PRWorkflowRecord, expected?: PRWorkflowRecord | null): Promise<boolean> {
    await this.oldPRWorkflowsRead();
    // A record made new has no instance id yet and is given one here; a step's update carries its workflow's own.
    const record = (given.id ? given : { ...given, id: randomUUID() }) as PRWorkflowRecord & { id: string };
    const session = (await this.state()).sessions.find((x) => x.id === id);
    const project = session?.landedIn ?? session?.startedIn ?? null;
    const now = this.clock();
    return this.runs.transact(async (tx) => {
      const runs = (await tx.list()).filter((run) => isLocalPRRun(run) && run.lead === id).sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
      const before = runs.map(prRecordOf);
      const prior = before.find((flow) => flow.id === record.id);
      const viewRevision = prior && workflowSignature(prior) !== workflowSignature(record) ? workflowViewRevision(prior) + 1 : prior?.viewRevision;
      const versioned = viewRevision === undefined ? record : { ...record, viewRevision };
      const after = putWorkflow(before, versioned, expected, given.id);
      if (!after) return false;
      if (JSON.stringify(before) === JSON.stringify(after)) return true;
      const byId = new Map(runs.map((run) => [run.id, run]));
      const kept = new Set(after.map((flow) => flow.id));
      await tx.delete(runs.filter((run) => !kept.has(run.id)).map((run) => run.id));
      // A new workflow starts after the session's others, so the order they are listed in is the order they came.
      let latest = runs.reduce((max, run) => Math.max(max, run.startedAt), 0);
      for (const flow of after) {
        if (before.includes(flow)) continue;
        const prev = byId.get(flow.id!) ?? null;
        const startedAt = prev?.startedAt ?? Math.max(now, latest + 1);
        latest = Math.max(latest, startedAt);
        await tx.put(prRunOf(flow as PRWorkflowRecord & { id: string }, { lead: id, project, now, startedAt }, prev));
      }
      return true;
    });
  }

  /**
   * The Autopilot records, the pull request workflows and the runs as of one moment, for a decision nothing may change
   * between (a merge's last check before its host write): read in one transaction, which no write interleaves with, and
   * judged synchronously by `judge`.
   */
  mergeSnapshot<T>(judge: (now: { autopilot: ReadonlyMap<string, AutopilotRecord>; prLists: WorkflowLists; runs: readonly Run[] }) => T): Promise<T> {
    return this.runs.transact(async (tx, db) => {
      const runs = await tx.list();
      const autopilot = await settings.readAutopilot(db);
      return judge({ autopilot, prLists: prListsOf(runs), runs });
    });
  }

  /** One session's Autopilot as stored; null when it has none. */
  async autopilot(sessionId: string): Promise<AutopilotRecord | null> {
    return (await settings.readAutopilot(this.db)).get(sessionId) ?? null;
  }

  /** Store a project as given (project-record.ts); checking it is the caller's job (project-store.ts). */
  async addProject(p: NewProject): Promise<Project> {
    const project = projectRecord(p);
    await this.db.insertProject(project);
    this.changed();
    return project;
  }

  /** A setting's stored text, through the facade; for a record the derived state does not show. */
  readSetting(key: string): Promise<string | null> {
    return this.db.getSetting(key);
  }

  /**
   * Stores a setting's text, or deletes it with null. Nothing the state shows changes, so nothing is broadcast.
   * `session`: a session's record written in the same step, so both are stored or neither, read when that step runs.
   */
  writeSetting(key: string, value: string | null, session?: SessionWrite): Promise<void> {
    const write = (db: Pick<Persistence, 'putSetting' | 'deleteSetting'>) => (value === null ? db.deleteSetting(key) : db.putSetting(key, value));
    if (!session) return write(this.db);
    return this.db.transaction(async (tx) => {
      await write(tx);
      await this.mergeDetail(tx, session.id, session.detail);
    });
  }

  /** Several writes to projects as one; the state changes once, after they are all kept. */
  async changeProjects<T>(work: (tx: Persistence) => Promise<T>): Promise<T> {
    const result = await this.db.transaction(work);
    this.changed();
    return result;
  }

  /** A project can go only when no session was started in it or landed in it. */
  async removeProject(id: string): Promise<void> {
    const unpinned = await this.db.transaction(async (tx) => {
      const project = (await tx.listProjects()).find((p) => p.id === id);
      if (!project) throw new Refused('No such project.');
      const used = (await tx.listSessions()).filter((s) => s.startedIn === id || s.landedIn === id).length;
      if (used > 0) throw new Refused(`${project.name} still has ${used} session${used === 1 ? '' : 's'}. Remove or move them first.`);
      // Its groups hold nothing (it has no sessions) and belong nowhere else: they go with it.
      const groups = (await tx.listGroups()).filter((g) => g.projectId === id);
      for (const g of groups) await tx.deleteGroup(g.id);
      await tx.deleteProject(id);
      return this.takePinsOff(tx, [...groups.map((g) => ({ kind: 'group' as const, id: g.id })), { kind: 'project', id }]);
    });
    this.wrote(unpinned);
  }

  /** A session a job reuses (shared/account-jobs.ts, `reuseSession`) becomes the run of a later occurrence. */
  async setJobRun(id: string, mark: NonNullable<Session['jobRun']>): Promise<void> {
    if (!(await this.db.updateSession(id, { jobRun: mark }))) throw new Refused('No such session.');
    this.changed();
  }

  // ---- rename, archive, delete --------------------------------------------------------

  async renameSession(id: string, title: string): Promise<void> {
    const trimmed = title.trim().slice(0, 200);
    if (!trimmed) throw new Refused('A session needs a name.');
    if (!(await this.db.updateSession(id, { title: trimmed }))) throw new Refused('No such session.');
    this.changed();
  }

  /** Renames the session only if its title is still exactly `from` (no one renamed it meanwhile). False if not, or if it is gone. */
  async retitleSession(id: string, from: string, to: string): Promise<boolean> {
    const title = to.trim().slice(0, 200);
    if (!title) return false;
    const renamed = await this.db.transaction(async (tx) => {
      const session = await tx.getSession(id);
      if (!session || session.title !== from) return false;
      return tx.updateSession(id, { title });
    });
    if (renamed) this.changed();
    return renamed;
  }

  async renameProject(id: string, name: string): Promise<void> {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) throw new Refused('A project needs a name.');
    await this.db.transaction(async (tx) => {
      const taken = nameTakenBy(await tx.listProjects(), trimmed, id);
      if (taken) throw new Refused(`There is already a project called ${taken.name}.`);
      if (!(await tx.renameProject(id, trimmed))) throw new Refused('No such project.');
    });
    this.changed();
  }

  /** Removes the session's record, its conversation and its links. The caller has already stopped it and dealt with its worktree. */
  async deleteSession(id: string): Promise<void> {
    const unpinned = await this.db.transaction(async (tx) => {
      // Its sidebars go with it: they are about its conversation and drawn only beside it (shared/asides.ts).
      for (const aside of (await tx.listSessions()).filter((s) => s.aside && (s.aside.sessionId === id || aboutReplyOf(s.aside, id)))) await tx.deleteSession(aside.id);
      if (!(await tx.deleteSession(id))) throw new Refused('No such session.');
      await settings.unarchive(tx, 'session', id);
      return this.takePinsOff(tx, [{ kind: 'session', id }]);
    });
    await this.forgetFeedMarks([id]);
    this.wrote(unpinned);
  }

  /** The sessions are gone already: a mark that could not be dropped is only left over, and is said. */
  private async forgetFeedMarks(sessionIds: readonly string[]): Promise<void> {
    await this.feedHidden.forget(sessionIds).catch((error: unknown) => console.error('[kestrel] could not drop the Feed marks of a deleted session', error));
  }

  // ---- imported sessions (docs/designs/import.md, sections 5 and 9a) ---------------------------

  /**
   * One imported session and its stored conversation, in one transaction; archived when its source
   * was. Null when this agent's source session is already in: importing again is a no-op.
   */
  async addImported(s: ImportedSession): Promise<Session | null> {
    const session = await this.db.transaction(async (tx) => {
      if (await tx.importedSession(s.agent, s.importedFrom.id)) return null;
      if (s.startedIn !== null && !(await tx.listProjects()).some((p) => p.id === s.startedIn)) throw new Refused(`No such project: ${s.startedIn}`);
      const row = importedRecord(s);
      await tx.insertSession(row);
      await tx.putDetail(row.id, s.detail);
      if (s.archived) await settings.saveArchived(tx, setArchived(await settings.readArchived(tx), 'session', row.id, true));
      return row;
    });
    if (session) this.changed();
    return session;
  }

  /**
   * Undo of an import: removes exactly its sessions that were not continued since (filed or not), each with its
   * stored conversation, pin and archived mark, in one transaction. A continued one is an ordinary
   * session now and stays. Kestrel Connect deletes what it held of them on its next pass, as for any
   * deleted session.
   */
  async removeImport(importId: string): Promise<{ removed: string[]; kept: string[] }> {
    const result = await this.db.transaction(async (tx) => {
      const ofImport = (await tx.listSessions()).filter((s) => s.importedFrom?.importId === importId);
      const removed = ofImport.filter((s) => !wasContinued(s)).map((s) => s.id);
      for (const id of removed) {
        await tx.deleteSession(id);
        await settings.unarchive(tx, 'session', id);
      }
      const unpinned = await this.takePinsOff(tx, removed.map((id) => ({ kind: 'session' as const, id })));
      return { removed, kept: ofImport.filter(wasContinued).map((s) => s.id), unpinned };
    });
    if (result.removed.length > 0) {
      await this.forgetFeedMarks(result.removed);
      this.wrote(result.unpinned);
    }
    return { removed: result.removed, kept: result.kept };
  }

  /**
   * Files imported sessions (issue 96; Matt, 2026-11-28): into a project, in its default folder (or the
   * folder it was matched to there), or with the sessions of no project; out of IMPORTED, or out of the
   * project it was imported into (Matt, 2026-11-29: one with a project is listed there from the import).
   * One transaction for the set; a session that was not imported, or was continued, refuses the whole
   * set with the reason. Answers what each was before, which `unfileImported` puts back (the toast's Undo).
   */
  async fileImported(ids: readonly string[], projectId: string | null): Promise<FiledBefore[]> {
    const before = await this.db.transaction(async (tx) => {
      const project = projectId === null ? null : (await tx.listProjects()).find((p) => p.id === projectId);
      if (projectId !== null && !project) throw new Refused(`No such project: ${projectId}`);
      const sessions = await this.importedOrRefuse(tx, ids);
      const now = this.clock();
      for (const s of sessions) {
        const folderId = project ? (s.startedIn === project.id && s.startedFolderId ? s.startedFolderId : (defaultFolder(project)?.id ?? null)) : null;
        await tx.updateSession(s.id, { startedIn: projectId, startedFolderId: folderId, importFiledAt: now, updatedAt: now });
      }
      return sessions.map((s): FiledBefore => ({ id: s.id, projectId: s.startedIn, folderId: s.startedFolderId, filedAt: s.importedFrom!.filedAt ?? null }));
    });
    this.changed();
    return before;
  }

  /** Undo of `fileImported`: each session back where it was, filed or not as it was. Refused as filing is, and for a project that is gone. */
  async unfileImported(before: readonly FiledBefore[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      const projects = new Map((await tx.listProjects()).map((p) => [p.id, p]));
      for (const b of before) if (b.projectId !== null && !projects.has(b.projectId)) throw new Refused(`No such project: ${b.projectId}`);
      await this.importedOrRefuse(tx, before.map((b) => b.id));
      const now = this.clock();
      for (const b of before) {
        const folderId = b.projectId !== null && b.folderId && projects.get(b.projectId)!.folders.some((f) => f.id === b.folderId) ? b.folderId : null;
        await tx.updateSession(b.id, { startedIn: b.projectId, startedFolderId: folderId, importFiledAt: b.filedAt, updatedAt: now });
      }
    });
    this.changed();
  }

  /** These sessions, each imported and not continued; otherwise refused with the first one's reason (shared/imported-sessions.ts). */
  private async importedOrRefuse(tx: Persistence, ids: readonly string[]): Promise<Session[]> {
    if (ids.length === 0) throw new Refused('Choose at least one imported session.');
    const sessions: Session[] = [];
    for (const id of new Set(ids)) {
      const session = await tx.getSession(id);
      if (!session) throw new Refused(`No such session: ${id}`);
      const refusal = fileRefusal(session);
      if (refusal) throw new Refused(refusal);
      sessions.push(session);
    }
    return sessions;
  }

  /** Every stored conversation's `agentSessionId`: what the agents' own stores know as Kestrel's (shared/foreign-sessions.ts). */
  knownAgentSessionIds(): Promise<string[]> {
    return this.db.listAgentSessionIds();
  }

  /** An agent conversation Kestrel just made (a fork) is its own from now on, whatever happens to the session it was made for. */
  rememberAgentSessionId(id: string): Promise<void> {
    return this.db.rememberAgentSessionId(id);
  }

  /**
   * An imported session was carried on (step 6, runtime/continue-import.ts): the agent's copy of its
   * conversation, the mode it runs in, the worktree made for it, and `continuedAt`, in one write, so it is
   * never half-continued. It leaves IMPORTED for good. Refused for a session that was not imported or was
   * continued already, changing nothing.
   */
  async markImportContinued(id: string, carried: { agentSessionId: string; settings: SessionSettings; worktree: { path: string; branch: string } | null; startedIn?: string | null }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const session = await tx.getSession(id);
      if (!session) throw new Refused(`No such session: ${id}`);
      if (!session.importedFrom) throw new Refused(`"${session.title}" was not imported.`);
      if (session.importedFrom.continuedAt !== undefined) throw new Refused(`"${session.title}" was carried on in Kestrel already.`);
      // Filed into another project while its folder was being made ready: that folder is not its project's any more.
      if (carried.startedIn !== undefined && (session.startedIn ?? null) !== carried.startedIn) throw new Refused(`"${session.title}" was moved to another project while it was being carried on, so it was not. Send your message again to carry it on there.`);
      const detail = (await tx.getDetail(id)) ?? EMPTY_DETAIL;
      await tx.putDetail(id, { ...detail, agentSessionId: carried.agentSessionId, settings: carried.settings });
      const now = this.clock();
      await tx.updateSession(id, { importContinuedAt: now, updatedAt: now, ...(carried.worktree ? { worktreePath: carried.worktree.path, branch: carried.worktree.branch, worktreeDiscarded: false } : {}) });
    });
    this.changed();
  }

  /**
   * The sessions an import could not read, kept with the last few imports' (shared/import-failures.ts),
   * local and claude.ai alike. One write; an import with no failures keeps nothing new.
   */
  async keepImportFailures(importId: string, failures: readonly Omit<ImportFailure, 'importId'>[]): Promise<void> {
    if (failures.length === 0) return;
    await this.db.transaction(async (tx) => {
      await tx.putSetting(IMPORT_FAILURES, JSON.stringify(withFailures(readFailures(await tx.getSetting(IMPORT_FAILURES)), importId, failures)));
    });
  }

  /** The one list of sessions the last few imports could not read: the newest import's first. */
  async importFailures(): Promise<ImportFailure[]> {
    return readFailures(await this.db.getSetting(IMPORT_FAILURES));
  }

  /**
   * An imported claude.ai chat went on in a new session (design section 8, "Continuing one"): the
   * `handoff` link from the chat to it (siblings: lineage only), and the chat marked continued and done,
   * with the card that says where it went on at the end of its conversation, in one write. Refused for a
   * chat that was carried on already, changing nothing.
   */
  async markChatHandedOff(chatId: string, to: { sessionId: string; card: ChatMessage }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const chat = await tx.getSession(chatId);
      if (!chat?.importedFrom) throw new Refused(`No such imported chat: ${chatId}`);
      if (chat.importedFrom.continuedAt !== undefined) throw new Refused(`“${chat.title}” was carried on in Kestrel already.`);
      if (!(await tx.getSession(to.sessionId))) throw new Refused(`No such session: ${to.sessionId}`);
      await tx.insertLink({ id: randomUUID(), parentId: chatId, childId: to.sessionId, kind: 'handoff' });
      await copyTags(tx, chatId, [to.sessionId]);
      const detail = (await tx.getDetail(chatId)) ?? EMPTY_DETAIL;
      await tx.putDetail(chatId, { ...detail, messages: [...detail.messages, to.card] });
      const now = this.clock();
      await tx.updateSession(chatId, { importContinuedAt: now, state: 'done', note: 'Went on in a new session', updatedAt: now });
    });
    this.changed();
  }

  /**
   * An imported session's source was looked at for a compaction (import/compaction-summaries.ts): its markers
   * put at the top of the stored conversation, where the agent's interface begins it, and `compactionChecked`
   * set, in one write. Answers whether the markers were placed: not when it was looked at already (another
   * window got there first, and nothing changes), is gone, or its conversation has a marker already.
   */
  async addCompactionMarkers(id: string, markers: readonly ChatMessage[], at: number): Promise<boolean> {
    const done = await this.db.transaction(async (tx) => {
      const session = await tx.getSession(id);
      if (!session?.importedFrom || session.importedFrom.compactionChecked !== undefined) return { checked: false, placed: false };
      const detail = (await tx.getDetail(id)) ?? EMPTY_DETAIL;
      const placed = markers.length > 0 && !detail.messages.some((m) => m.compacted);
      if (placed) await tx.putDetail(id, { ...detail, messages: [...markers, ...detail.messages] });
      await tx.updateSession(id, { importCompactionChecked: at, updatedAt: at });
      return { checked: true, placed };
    });
    if (done.checked) this.changed();
    return done.placed;
  }

  /** A stored conversation put back exactly as it was (a continuing that failed part-way, runtime/continue-import.ts). */
  async restoreDetail(id: string, detail: StoredDetail): Promise<void> {
    await this.db.putDetail(id, detail);
  }

  /** The link that started a session, from the stored links: `state()` leaves out one whose parent is archived. */
  async storedStartLink(childId: string): Promise<Link | undefined> {
    return startLinkOf(childId, await this.db.listLinks());
  }

  /**
   * What archiving a session archives (Matt, 2026-11-28): the session and the sessions under it that are not archived
   * yet and are in sight, found through the stored links, so one under a delegate that is out of sight (its group archived) is not missed; that delegate itself is left as it is. The
   * one plan: the archive scripts that run first, who is asked, and the write all go by it. Refused while any of
   * them is still working (`refuse: false` only reads the plan: a session asking to archive itself is on a turn). `links` are the stored ones and `titles` every session's, for whoever must say whose sessions these are.
   */
  async archivePlan(id: string, opts: { refuse?: boolean; alone?: boolean } = {}): Promise<{ ids: string[]; links: Link[]; titles: Map<string, string> }> {
    const [sessions, links, state] = await Promise.all([this.db.listSessions(), this.db.listLinks(), this.state()]);
    // `alone`: the session and none under it, for an archive that was offered for that one session.
    const ids = opts.alone ? [id] : archivePlanOf(id, links, new Set(state.sessions.map((s) => s.id)));
    if (opts.refuse !== false) refuseWhileWorking('session', id, sessions, ids);
    return { ids, links, titles: new Map(sessions.map((s) => [s.id, s.title])) };
  }

  /**
   * What archiving each of `ids` would archive, itself first, for a window to ask about before it does: this computer's
   * by `archivePlan`'s rule, another computer's by the account's (`archiveAccountMember`). A window cannot work this out:
   * it is not sent the links that touch a session out of sight, and what is under one of those goes along too.
   */
  async archivePlans(ids: readonly string[]): Promise<Record<string, string[]>> {
    const [sessions, links, state, heads, book] = await Promise.all([this.db.listSessions(), this.db.listLinks(), this.state(), this.db.listAccountSessions(), this.arrangement.book()]);
    const own = new Set(sessions.map((s) => s.id));
    const inSight = new Set(state.sessions.map((s) => s.id));
    const at = Date.now();
    const planOf = (id: string) => (own.has(id) ? archivePlanOf(id, links, inSight) : takenOnAccount(id, heads, own, book ?? {}, at));
    return Object.fromEntries([...new Set(ids)].map((id) => [id, [...new Set([id, ...planOf(id)])]]));
  }

  /** Who took each archived session along: session id -> the top session whose archive took it (shared/archive.ts, `along`). */
  async archivedWith(): Promise<Map<string, string>> {
    return archivedWithOf((await settings.readArchived(this.db)).along);
  }

  /**
   * Archive or restore a session, a project or a group. Archiving is out of sight, not deleted.
   * Something with a session still working cannot be archived: stop it first. A session goes with the sessions
   * under it (`archivePlan`), and comes back with the ones that archive took. `only`: archive exactly these
   * sessions (the plan the caller already acted on, or the session alone), never more.
   */
  async setArchived(kind: ArchiveKind, id: string, on: boolean, opts: { only?: readonly string[]; changedIds?: string[]; exactRestore?: boolean; replacement?: string; onArchived?: () => void } = {}): Promise<void> {
    // What is in sight says which sessions under one go with it (`archivePlanOf`); read before the write, as the caller's own plan was.
    const inSight = kind === 'session' && on && !opts.only ? new Set((await this.state()).sessions.map((s) => s.id)) : null;
    // The three full lists are needed anyway: pruning forgets every id that no longer exists.
    const changed = await this.db.transaction(async (tx) => {
      const [sessions, projects, groups, current, links] = await Promise.all([tx.listSessions(), tx.listProjects(), tx.listGroups(), settings.readArchived(tx), inSight ? tx.listLinks() : []]);
      const exists = kind === 'session' ? sessions.some((s) => s.id === id) : kind === 'project' ? projects.some((p) => p.id === id) : groups.some((g) => g.id === id);
      if (!exists) throw new Refused(`No such ${kind}.`);
      const pruned = pruneArchived(current, { sessions: new Set(sessions.map((s) => s.id)), projects: new Set(projects.map((p) => p.id)), groups: new Set(groups.map((g) => g.id)) });
      // A session is archived with the sessions under it (Matt, 2026-11-28): nobody expects them left behind.
      const ids = opts.only ? [id, ...opts.only.filter((each) => each !== id && sessions.some((s) => s.id === each))] : inSight ? archivePlanOf(id, links, inSight) : [id];
      if (on) refuseWhileWorking(kind, id, sessions, ids);
      const next = kind === 'session' && !on && opts.exactRestore ? restoreArchivedIds(pruned, new Set([id])) : kind === 'session' && on ? archiveSessions(pruned, id, ids) : setArchived(pruned, kind, id, on);
      // Archiving something takes its pin off; restoring it does not pin it again.
      if (kind === 'session' && on && opts.replacement) {
        if (!sessions.some(s => s.id === opts.replacement) || next.sessions.includes(opts.replacement)) throw new Refused('The handoff session is no longer available.');
        const pins = await tx.listPins();
        if (isPinned(pins, 'session', id) && !isPinned(pins, 'session', opts.replacement)) await this.addPin(tx, kind, opts.replacement, this.clock());
      }
      const unpinned = on ? await this.takePinsOff(tx, ids.map((each) => ({ kind, id: each }))) : false;
      if (next === current && !unpinned) return { changed: false, unpinned };
      if (next !== current) await settings.saveArchived(tx, next);
      const added = opts.changedIds && on ? ids.filter(sid => next.sessions.includes(sid) && !pruned.sessions.includes(sid)) : [];
      return { changed: true, unpinned, ids: added };
    });
    if (changed.changed) {
      opts.onArchived?.();
      this.wrote(changed.unpinned);
    }
    if (changed.ids) opts.changedIds?.push(...changed.ids);
  }

  /** A bulk archive on the account. Snapshot its precise effect while holding the book writer.
   * Clearing this root field undoes its cascade, including before the owner has taken it.
   * `agreed`: the sessions whoever asked was told of; more under it is refused here, and by the owner when it takes it. */
  async archiveAccountMember(id: string, agreed?: readonly string[]) {
    if (agreed && new Set(agreed).size > ARCHIVE_AGREED_MAX) throw new Refused(tooManyAgreed(new Set(agreed).size));
    return this.arrangement.fieldTransaction(async (tx, book, fields, at) => {
      const heads = await tx.listAccountSessions();
      const own = new Set((await tx.listSessions()).map(s => s.id));
      const before = archivedOnAccountOf(heads, own, book);
      if (!heads.some(h => h.id === id) || before(id)) return { changed: [] };
      const key = archivedField(id);
      const changed = takenOnAccount(id, heads, own, book, at);
      if (agreed && changed.some(each => !agreed.includes(each))) throw new Refused(MORE_UNDER_IT);
      fields[key] = archivedValue(agreed);
      return { changed, accountRoot: id };
    });
  }

  /** Completing takes in the delegation tree. Reopening applies only to the selected conversation. */
  async setSessionComplete(selection: string | readonly string[], complete: boolean, options?: readonly string[] | { callerId: string }, requestId?: string): Promise<string[]> {
    const callerId = options && 'callerId' in options ? options.callerId : undefined;
    const only = options && !('callerId' in options) ? options : undefined;
    return (await this.completeSessions(selection, complete, { only, callerId, requestId })).changed;
  }

  /**
   * `setSessionComplete`, with what the window's Mark complete and a phone's also need, all in one transaction:
   * `unpin` takes the pins off the sessions it completed (Settings → Workflow), and a request id's receipt keeps both
   * `changed` and `unpinned`, so a retry answers what the first did, Undo included. `refusal`: what the asker may not
   * change (a phone: a sidebar, a session kept off Kestrel Connect), checked for every session it would touch, a
   * receipt's too, before anything else is checked, written or answered; its words are the refusal.
   */
  async completeSessions(selection: string | readonly string[], complete: boolean, opts: { only?: readonly string[]; callerId?: string; requestId?: string; unpin?: boolean; refusal?: (session: Session) => string | null } = {}): Promise<{ changed: string[]; unpinned: string[] }> {
    const { only, callerId, requestId, refusal } = opts;
    const roots = typeof selection === 'string' ? [selection] : [...new Set(selection)];
    if (!roots.length) throw new Refused('Choose at least one session.');
    const view = await this.view();
    const sessions = new Map([...view.archived.sessions, ...view.sessions].map((s) => [s.id, s]));
    // Undo uses the original changed IDs, even if the parent has since been removed or detached.
    // A session the view does not list (a sidebar is listed nowhere) is checked by its stored row.
    const refuse = async (tx: Persistence, ids: Iterable<string>): Promise<void> => {
      if (!refusal) return;
      for (const sid of ids) {
        const session = sessions.get(sid) ?? (await tx.getSession(sid)) ?? undefined;
        const reason = session ? refusal(session) : null;
        if (reason) throw new Refused(reason);
      }
    };
    const answer = await this.arrangement.fieldTransaction(async (tx, book, fields) => {
      const key = 'completion-receipts';
      type Receipt = { requestId: string; input: string; ids: string[]; unpinned?: string[]; at: number };
      const receipts: Receipt[] = requestId ? JSON.parse((await tx.getSetting(key)) ?? '[]') : [];
      const input = JSON.stringify([roots, complete, only, callerId]);
      const previous = receipts.find((r) => r.requestId === requestId);
      if (previous) {
        if (previous.input !== input) throw new Refused('This completion request was already used.');
        // Answered again only as far as the asker may still see it now.
        await refuse(tx, [...previous.ids, ...(previous.unpinned ?? [])]);
        return { changed: previous.ids, unpinned: previous.unpinned ?? [], replayed: true };
      }
      if (!only && roots.some((id) => !sessions.has(id))) throw new Refused('No such session.');
      const storedLinks = !only && (complete || callerId !== undefined) ? await tx.listLinks() : [];
      const links = [...view.links, ...storedLinks];
      const trees = roots.map((id) => complete && !only ? subtreeIds(id, links) : [id]);
      if (callerId !== undefined) {
        const elsewhere = await settings.readElsewhere(tx);
        const remoteParents = view.links.filter((link) => sessions.get(link.parentId)?.runsOn);
        const relations = [...storedLinks, ...childLinks(elsewhere), ...remoteParents];
        const streams = withChildrenElsewhere(await tx.listWorkstreams(), elsewhere);
        for (const tree of trees) {
          const root = tree[0]!;
          if (archiveScope(callerId, root, relations, streams, tree.slice(1)) === 'ask') {
            throw new Refused(`Cannot complete “${sessions.get(root)?.title ?? root}” with its descendants. You can complete this session, sessions you started, and sessions in a workstream you lead.`);
          }
        }
      }
      const ids = new Set(only ?? trees.flat());
      await refuse(tx, ids);
      const heads = [...ids].some(sid => sessions.get(sid)?.runsOn) ? await tx.listAccountSessions() : [];
      const remoteHeads = new Map(heads.map(head => [head.id, head]));
      const changed: string[] = [];
      for (const sid of ids) {
        const row = await tx.getSession(sid);
        const session = row ?? remoteHeads.get(sid) ?? sessions.get(sid);
        if (complete && session && isOpenWork(session)) {
          throw new Refused(`Wait for the turn in “${session.title}” to finish before marking it complete.`);
        }
        if (row && Boolean(row.markedComplete) !== complete) {
          await tx.updateSession(sid, { markedComplete: complete });
          changed.push(sid);
        } else if (!row) {
          const elsewhere = sessions.get(sid);
          const field = sessionField(sid, 'complete');
          const was = book[field] ? Boolean(book[field][1]) : Boolean(elsewhere?.markedComplete);
          if (elsewhere?.runsOn && was !== complete) {
            fields[field] = complete || null;
            changed.push(sid);
          }
        }
      }
      let unpinned: string[] = [];
      if (opts.unpin && complete && !only && changed.length) {
        const pinned = new Set((await tx.listPins()).filter((p) => p.kind === 'session').map((p) => p.id));
        unpinned = changed.filter((id) => pinned.has(id));
        await this.takePinsOff(tx, unpinned.map((id) => ({ kind: 'session' as const, id })));
      }
      if (requestId) {
        const at = this.clock();
        const recent = receipts.filter((r) => r.at >= at - 7 * 86400000);
        await tx.putSetting(key, JSON.stringify([...recent, { requestId, input, ids: changed, unpinned, at }]));
      }
      return { changed, unpinned, replayed: false };
    });
    if (!answer.replayed && answer.changed.length) this.changed();
    if (!answer.replayed && answer.unpinned.length) this.pinsChanged(true);
    return { changed: answer.changed, unpinned: answer.unpinned };
  }

  // ---- tags ---------------------------------------------------------------------------

  /** Add a tag to a session (@kestrel/session-tags). Returns its tags. */
  tagSession(id: string, raw: unknown): Promise<readonly string[]> {
    return this.retag(id, raw, addTag);
  }

  /** Take a tag off a session, in any case. Returns its tags. */
  untagSession(id: string, raw: unknown): Promise<readonly string[]> {
    return this.retag(id, raw, removeTag);
  }

  private async retag(id: string, raw: unknown, change: (tags: readonly string[], tag: string) => readonly string[]): Promise<readonly string[]> {
    const parsed = parseTag(raw);
    if ('reason' in parsed) throw new Refused(parsed.reason);
    const { tags, changed } = await this.db.transaction(async (tx) => {
      if (!(await tx.getSession(id))) throw new Refused('No such session.');
      const before = await tx.tagsOf(id);
      const after = change(before, parsed.tag);
      if (after !== before) await tx.setTags(id, after);
      return { tags: after, changed: after !== before };
    });
    if (changed) this.changed();
    return tags;
  }

  /**
   * Changes the tags of this computer's sessions in one write (a tag renamed or removed everywhere: tag-actions.ts),
   * archived ones too. `change` gets each session's tags (`ids` limits it to those) and returns them, the same array
   * when they stay. Returns the sessions whose tags changed.
   */
  async retagSessions(change: (sessionId: string, tags: readonly string[]) => readonly string[], ids?: readonly string[]): Promise<string[]> {
    const changed = await this.db.transaction(async (tx) => {
      const tagsOf = new Map<string, string[]>();
      for (const { sessionId, tag } of await tx.listTags()) tagsOf.set(sessionId, [...(tagsOf.get(sessionId) ?? []), tag]);
      const known = new Set((await tx.listSessions()).map((s) => s.id));
      const out: string[] = [];
      for (const id of ids ?? [...tagsOf.keys()]) {
        if (!known.has(id)) continue;
        const before = tagsOf.get(id) ?? [];
        const after = change(id, before);
        if (after === before) continue;
        await tx.setTags(id, after);
        out.push(id);
      }
      return out;
    });
    if (changed.length > 0) this.changed();
    return changed;
  }

  // ---- pins ---------------------------------------------------------------------------

  private async addPin(tx: Persistence, kind: PinKind, id: string, at: number): Promise<void> {
    const key = pinKey({ kind, id });
    let unpinnedAt = -1;
    await this.putPinTimes(tx, (t) => {
      unpinnedAt = t.unpinned[key] ?? -1;
      return key in t.unpinned ? { ...t, unpinned: Object.fromEntries(Object.entries(t.unpinned).filter(([k]) => k !== key)) } : t;
    });
    // Later than the unpin it undoes, whatever this computer's clock says, so the account's merge keeps it.
    await tx.putPin({ kind, id, pinnedAt: Math.max(at, unpinnedAt + 1) });
  }

  /**
   * Every delegation link and workstream known here, on any computer of the account. The view alone leaves out a link
   * that touches a session out of sight (archived, or with its project or group), and with it whatever is under that one.
   */
  private async delegationAcross(tx: Persistence, view: WorkspaceState): Promise<{ links: Link[]; workstreams: Pick<Workstream, 'sessionIds'>[] }> {
    const [sessions, stored, workstreams, heads, record] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listWorkstreams(), tx.listAccountSessions(), settings.readElsewhere(tx)]);
    const own = new Set(sessions.map((s) => s.id));
    const folded = new Set(record.children.filter((c) => c.foldId).map((c) => c.childId));
    // As `view()`: of a session folded under one here, this computer's record says where it is, not a head that may be older.
    const said = heads.filter((h) => !folded.has(h.id) && !(h.link?.foldId && own.has(h.link.parentId)));
    return {
      links: [...stored, ...parentLinks(record, own), ...childLinks(record), ...view.links, ...remoteLinks(said, own), ...hiddenParentLinks(said, own)],
      workstreams: [...withChildrenElsewhere(workstreams, record), ...view.workstreams, ...view.archivedWorkstreams, ...heads.flatMap((h) => h.workstream ?? [])],
    };
  }

  /**
   * Pin or unpin a session, a project or a group. Pinning one already pinned keeps its place. Unpinning a session
   * unpins the sessions under it too (Matt, 2026-11-28): one with a pin of its own was drawn under its parent's row,
   * and would otherwise stay behind under PINNED as a row by itself.
   */
  async setPinned(kind: PinKind, id: string, on: boolean, placement?: { target: PinRef | null; after: boolean }): Promise<void> {
    if (!on) {
      const view = kind === 'session' ? await this.view() : null;
      const removed = await this.db.transaction(async (tx) => {
        let ids = [id];
        if (view) {
          const { links, workstreams } = await this.delegationAcross(tx, view);
          // Grows as it is walked: a part on another computer may lead a workstream of its own there.
          const under = new Set([id]);
          for (const each of under) {
            for (const below of subtreeIds(each, links)) under.add(below);
            for (const w of workstreams) if (leadOf(w) === each) for (const member of w.sessionIds) under.add(member);
          }
          ids = [...under];
        }
        return this.takePinsOff(tx, ids.map((each) => ({ kind, id: each })));
      });
      if (removed) this.pinsChanged(true);
      return;
    }
    const at = this.clock();
    const view = placement ? await this.view() : null;
    const added = await this.db.transaction(async (tx) => {
      // One row for a session; there is no single-row read for a project or a group.
      // A review request is not the workspace's to check (review-requests/store.ts holds them): its key is taken as given.
      // A session another computer of the account runs (the replica's head) is pinned here like this computer's own.
      const exists = kind === 'review' || (kind === 'session' ? (await tx.getSession(id)) !== null || (await tx.getAccountSession(id)) !== null : (await (kind === 'project' ? tx.listProjects() : tx.listGroups())).some((x) => x.id === id));
      if (!exists) throw new Refused(`No such ${kind}.`);
      const pins = await tx.listPins();
      const existing = pins.find((p) => p.kind === kind && p.id === id);
      if (!existing) {
        await this.addPin(tx, kind, id, at);
      }
      if (placement && view) {
        const stored = await tx.listPins();
        const shown = visiblePins(stored, { sessions: new Set(view.sessions.map(s => s.id)), projects: new Set(view.projects.map(p => p.id)), groups: new Set(view.groups.map(g => g.id)) });
        const moving = shown.find(p => p.kind === kind && p.id === id);
        const target = placement.target;
        if (!moving || (target && !shown.some(p => pinKey(p) === pinKey(target)))) throw new Refused('The pinned items changed. Try again.');
        await tx.setPinOrder(storedPinOrder(stored, placePin(shown, moving, placement.target, placement.after)));
        await this.putPinTimes(tx, t => ({ ...t, orderAt: Math.max(at, t.orderAt + 1) }));
      }
      return !existing || Boolean(placement);
    });
    if (added) this.pinsChanged(true);
  }

  /**
   * Take the pins off exactly these sessions (not those under them), and answer which had one: sessions marked complete
   * when Settings → Workflow says completing unpins (shared/completion-prefs.ts). Undo pins those again.
   */
  async unpinSessions(ids: readonly string[]): Promise<string[]> {
    if (!ids.length) return [];
    const unpinned = await this.db.transaction(async (tx) => {
      const pinned = new Set((await tx.listPins()).filter((p) => p.kind === 'session').map((p) => p.id));
      const had = [...new Set(ids)].filter((id) => pinned.has(id));
      await this.takePinsOff(tx, had.map((id) => ({ kind: 'session' as const, id })));
      return had;
    });
    if (unpinned.length) this.pinsChanged(true);
    return unpinned;
  }

  /** Put the pins in sight in this order. Refused unless it lists exactly those pins, each once. In sight is what a window draws: the view. */
  async setPinOrder(order: readonly PinRef[]): Promise<void> {
    const shown = (await this.view()).pins;
    if (!isPermutation(shown, order)) throw new Refused('The pinned items changed. Try again.');
    const at = this.clock();
    await this.db.transaction(async (tx) => {
      await tx.setPinOrder(storedPinOrder(await tx.listPins(), order));
      // The latest order set by hand is the account's (shared/account-pins.ts).
      await this.putPinTimes(tx, (t) => ({ ...t, orderAt: Math.max(at, t.orderAt + 1) }));
    });
    this.pinsChanged(true);
  }

  /** This computer's pins as its account record is made from them (shared/account-pins.ts): every pin in order, the unpins remembered, and when the order was set by hand. */
  async pinsState(): Promise<PinsState> {
    const [pins, times] = await Promise.all([this.db.listPins(), this.db.getSetting(PIN_TIMES_KEY)]);
    return { pins, ...pinTimesOf(times, pins) };
  }

  /**
   * The pins after the account's other computers' were merged in (connect/link/pins-sync.ts): stored exactly so, and
   * every window and phone told. Not a change made here, so it is not sent on by itself.
   */
  async takePins(next: PinsState): Promise<void> {
    const changed = await this.db.transaction(async (tx) => {
      const pins = await tx.listPins();
      const before: PinsState = { pins, ...pinTimesOf(await tx.getSetting(PIN_TIMES_KEY), pins) };
      if (samePins(before, next)) return false;
      const wanted = new Map(next.pins.map((p) => [pinKey(p), p]));
      for (const p of before.pins) {
        const keep = wanted.get(pinKey(p));
        if (!keep || keep.pinnedAt !== p.pinnedAt) await tx.deletePin(p.kind, p.id);
      }
      const have = new Set((await tx.listPins()).map(pinKey));
      for (const p of next.pins) if (!have.has(pinKey(p))) await tx.putPin(p);
      await tx.setPinOrder(next.pins.map((p) => ({ kind: p.kind, id: p.id })));
      await tx.putSetting(PIN_TIMES_KEY, JSON.stringify({ unpinned: next.unpinned, orderAt: next.orderAt }));
      return true;
    });
    if (changed) this.pinsChanged(false);
  }

  private readonly pinListeners = new Set<(own: boolean) => void>();
  /** Told after the pins change: `own` when the change was made here (a window or a phone), not taken from the account. Returns the undo. */
  onPinsChange(listener: (own: boolean) => void): () => void {
    this.pinListeners.add(listener);
    return () => this.pinListeners.delete(listener);
  }

  private pinsChanged(own: boolean): void {
    this.changed();
    for (const listener of this.pinListeners) listener(own);
  }

  /** Changes the times inside a pin write; the first change stores them, so what they were before it is kept. */
  /**
   * Takes these pins off inside a write, remembering when, so the unpin travels to the account's other computers
   * (shared/account-pins.ts). True when any was pinned.
   */
  private async takePinsOff(tx: Persistence, refs: readonly PinRef[]): Promise<boolean> {
    if (refs.length === 0) return false;
    // Stored before anything goes, so the order's time from before is kept (pinTimesOf).
    await this.putPinTimes(tx, (t) => t);
    const pinned = new Map((await tx.listPins()).map((p) => [pinKey(p), p.pinnedAt]));
    const at = this.clock();
    const gone: [string, number][] = [];
    for (const ref of refs) {
      const key = pinKey(ref);
      // Later than the pin it takes off, whatever this computer's clock says, so the account's merge keeps it.
      if (await tx.deletePin(ref.kind, ref.id)) gone.push([key, Math.max(at, (pinned.get(key) ?? 0) + 1)]);
    }
    if (gone.length > 0) await this.putPinTimes(tx, (t) => ({ ...t, unpinned: { ...t.unpinned, ...Object.fromEntries(gone) } }));
    return gone.length > 0;
  }

  /** After a write: every window is told, and when it took a pin off, the account's pins too. */
  private wrote(unpinned: boolean): void {
    if (unpinned) this.pinsChanged(true);
    else this.changed();
  }

  private async putPinTimes(tx: Persistence, change: (times: PinTimes) => PinTimes): Promise<void> {
    const stored = await tx.getSetting(PIN_TIMES_KEY);
    const before = pinTimesOf(stored, await tx.listPins());
    const after = change(before);
    if (after !== before || stored === null) await tx.putSetting(PIN_TIMES_KEY, JSON.stringify(after));
  }

  // ---- what of the user's agent setup each project's sessions get -------------------------

  async sessionTimeoutMinutes(): Promise<number> {
    const minutes = Number(await this.settings.getSetting(SESSION_TIMEOUT_KEY));
    return validTimeoutMinutes(minutes) ? minutes : DEFAULT_TIMEOUT_MINUTES;
  }

  async setSessionTimeoutMinutes(minutes: unknown): Promise<number> {
    if (!validTimeoutMinutes(minutes)) throw new Refused(TIMEOUT_PROBLEM);
    await this.settings.putSetting(SESSION_TIMEOUT_KEY, String(minutes));
    return minutes;
  }

  /** This computer's projects by the names the account knows them by (`bookScopeOf`), for the account's settings. */
  async projectNames(): Promise<ProjectNames> {
    const state = await this.state();
    const projects = await Promise.all([...state.projects, ...state.archived.projects].filter((p) => !p.away).map(async (p) => ({ id: p.id, scope: bookScopeOf({ id: p.id, repos: await this.repos.ofProject(p) }) })));
    const byId = new Map(projects.map((p) => [p.id, p.scope]));
    return {
      scopeOf: (id) => byId.get(id) ?? null,
      idsOf: (scope) => projects.filter((p) => p.scope === scope).map((p) => p.id),
    };
  }

  /** What every project's sessions get unless the project says otherwise. Set once, in Settings. */
  defaultSetup(): Promise<ProjectSetup> {
    return settings.defaultSetup(this.db);
  }

  patchDefaultSetup(change: Record<string, unknown>): Promise<ProjectSetup> {
    return settings.patchDefaultSetup(this.db, change);
  }

  setDefaultSetup(setup: unknown): Promise<ProjectSetup> {
    return settings.setDefaultSetup(this.db, setup);
  }

  /**
   * The setup a project's sessions run with, and whether it is the project's own or the
   * defaults. A session with no project always uses the defaults.
   */
  projectSetup(projectId: string | null): Promise<{ setup: ProjectSetup; inherits: boolean }> {
    return settings.projectSetup(this.db, projectId);
  }

  /** Give a project its own setup, or pass null to put it back on the defaults. */
  setProjectSetup(projectId: string, setup: unknown | null): Promise<{ setup: ProjectSetup; inherits: boolean }> {
    return settings.setProjectSetup(this.db, projectId, setup);
  }

  /** UI state (open tabs, last composer choices) is kept here, not in the browser, so every shell agrees. */
  async getUiState(): Promise<string | null> {
    return this.db.getSetting('ui-state');
  }
  async setUiState(json: string): Promise<void> {
    await this.db.putSetting('ui-state', json);
    for (const listener of this.uiStateListeners) listener();
  }

  async saveWindowState(state: { tabs: unknown; remembered: unknown; sidebar: Parameters<ArrangementStore['sidebarToStore']>[0] }, ordersChanged: boolean): Promise<void> {
    await this.db.transaction(async (tx) => {
      const sidebar = await this.arrangement.sidebarToStore(state.sidebar, ordersChanged, tx);
      await tx.putSetting('ui-state', JSON.stringify({ ...state, sidebar }));
    });
    for (const listener of this.uiStateListeners) listener();
    this.arrangement.ordersStored(ordersChanged);
  }

  private readonly uiStateListeners = new Set<() => void>();
  /** Told after each write of the UI state (where the New session box's choices are remembered). Returns the undo. */
  onUiState(listener: () => void): () => void {
    this.uiStateListeners.add(listener);
    return () => void this.uiStateListeners.delete(listener);
  }

  /** A group in the Sessions list, or in a project when `projectId` is given (shared/project-groups.ts). */
  async addGroup(name: string, opts: { id?: string; projectId?: string | null } = {}): Promise<Group> {
    const trimmed = name.trim();
    if (!trimmed) throw new Refused('A group needs a name.');
    const projectId = opts.projectId ?? null;
    if (projectId !== null && !(await this.db.listProjects()).some((p) => p.id === projectId)) throw new Refused('No such project.');
    const group: Group = { id: opts.id ?? randomUUID(), name: trimmed, auto: false, createdAt: this.clock(), projectId };
    await this.db.insertGroup(group);
    this.changed();
    return group;
  }

  /**
   * Moves a Sessions-list group into a project, with its sessions. Refused, saying why, when any of
   * them belongs to another project, or when the group is already another project's.
   */
  async moveGroupToProject(id: string, projectId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [groups, projects, sessions] = await Promise.all([tx.listGroups(), tx.listProjects(), tx.listSessions()]);
      const group = groups.find((g) => g.id === id);
      if (!group) throw new Refused('No such group.');
      if (!projects.some((p) => p.id === projectId)) throw new Refused('No such project.');
      const reason = moveGroupRefusal(group, projectId, sessions.filter((s) => s.groupId === id), projectNamer(projects));
      if (reason) throw new Refused(reason);
      await tx.setGroupProject(id, projectId);
    });
    this.changed();
  }

  /** Automatic and manual groups rename the same way; `auto` stays as a record of how it was made. */
  async renameGroup(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) throw new Refused('A group needs a name.');
    if (!(await this.db.renameGroup(id, trimmed))) throw new Refused('No such group.');
    this.changed();
  }

  /**
   * Deleting a group never deletes sessions or links; its sessions become ungrouped (the provider
   * clears their group with the record). Its pin and its place in the archive go with it.
   */
  async deleteGroup(id: string, unpinSessions = false): Promise<void> {
    const unpinned = await this.db.transaction(async (tx) => {
      const refs: PinRef[] = [{ kind: 'group', id }];
      if (unpinSessions) {
        const groups = new Map((await tx.listSessions()).map(s => [s.id, s.groupId]));
        const book = await this.arrangement.book(tx);
        for (const pin of await tx.listPins()) {
          if (pin.kind !== 'session') continue;
          const group = groups.has(pin.id) ? groups.get(pin.id) : book && arrangedElsewhere(book, pin.id).groupId;
          if (group === id) refs.push(pin);
        }
      }
      await tx.deleteGroup(id);
      await settings.unarchive(tx, 'group', id);
      return this.takePinsOff(tx, refs);
    });
    this.wrote(unpinned);
  }

  /** Claim a sample once, retaining its actual stored transcript even after a content update. */
  async activateGuide(id: string, agent: Agent): Promise<void> {
    await this.db.transaction(async tx => {
      const session = await tx.getSession(id);
      const detail = await tx.getDetail(id);
      if (session?.purpose !== 'onboarding' || !detail || detail.agentSessionId !== undefined)
        throw new Refused('This example has already been continued. Open the conversation again.');
      await tx.updateSession(id, { agent, purpose: 'onboarding-live', note: 'Ready' });
      await tx.putDetail(id, { ...detail, agentSessionId: null });
    });
    this.changed();
  }

  async addSession(s: NewSession): Promise<Session> {
    const session = await this.db.transaction(async (tx) => {
      if (s.startedIn !== null && !(await tx.listProjects()).some((p) => p.id === s.startedIn)) throw new Refused(`No such project: ${s.startedIn}`);
      if (s.groupId) {
        const group = (await tx.listGroups()).find((g) => g.id === s.groupId);
        if (!group) throw new Refused('No such group.');
        if (!fitsGroup(group, { startedIn: s.startedIn, landedIn: null })) throw new Refused(`“${group.name}” is a group in another project. Start the session in that project, or in another group.`);
      }
      return this.insertSession(tx, s);
    });
    this.changed();
    return session;
  }

  private insertSession(tx: Persistence, s: NewSession): Promise<Session> {
    return insertSession(tx, s, this.clock());
  }

  /**
   * Change a session's state and status line. `activity` marks it as activity the user would call
   * so (a turn starting or ending, the agent stopping to ask): it moves the session up a list sorted
   * by most recent (shared/session-order.ts). A status-line update while working is not activity.
   * `stopped`: a `done` that the user's Stop caused (Session.stopped); every other change clears it.
   * `byUser`: a turn starts, and the user started it by writing here (Session.turnByUser); left as it
   * was when not given.
   */
  async setState(id: string, state: SessionState, note?: string, opts: { activity?: boolean; completed?: boolean; stopped?: boolean; byUser?: boolean } = {}): Promise<void> {
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const session = opts.completed && state === 'done' ? await tx.getSession(id) : null;
      const completion = session && session.completedAt === undefined ? { completedAt: now } : {};
      if (!(await tx.updateSession(id, { state, note, stopped: state === 'done' && opts.stopped === true, ...(opts.byUser === undefined ? {} : { turnByUser: opts.byUser }), updatedAt: now, ...(opts.activity ? { lastActivityAt: now } : {}), ...completion }))) throw new Refused(`No such session: ${id}`);
    });
    this.changed();
  }

  /** Store the result of `nextLandedIn`. Only ever called with git evidence behind it. */
  async setLandedIn(id: string, projectId: string | null): Promise<void> {
    if (!(await this.db.updateSession(id, { landedIn: projectId, updatedAt: this.clock() }))) throw new Refused(`No such session: ${id}`);
    this.changed();
  }

  /** This computer's low disk, or null when it is fine (worker-nodes.md 17.4): drawn into the state for the window and the push sender. */
  setDisk(notice: DiskNotice | null): void {
    if (JSON.stringify(notice) === JSON.stringify(this.diskNotice)) return;
    this.diskNotice = notice;
    this.changed();
  }

  /** Record the worktree the worktree manager created for a session. */
  async attachWorktree(id: string, worktree: { path: string; branch: string }): Promise<void> {
    if (!(await this.db.updateSession(id, { worktreePath: worktree.path, branch: worktree.branch, worktreeDiscarded: false, worktreeRemoved: null, updatedAt: this.clock() }))) throw new Refused(`No such session: ${id}`);
    this.changed();
  }

  /**
   * A session with no project moves into one (runtime/move-project.ts): its project, the folder of
   * it, and the worktree made for it there, in one write. `detail`: what of its stored conversation changes with the
   * move (the agent's own conversation as copied to the new folder, and its mode), written in the same transaction, so
   * a session is never stored in the project with the conversation of the folder it left: stopped part-way, it either
   * moved whole or did not move. Refused for a session already in a project.
   */
  /** A part's own-worktree record changed (its head at a turn's end, how a merge went; shared/own-worktree.ts). */
  async setOwnWorktree(id: string, ownWorktree: NonNullable<Session['ownWorktree']>): Promise<void> {
    if (!(await this.db.updateSession(id, { ownWorktree }))) throw new Refused(`No such session: ${id}`);
    this.changed();
  }

  async moveToProject(id: string, to: { projectId: string; folderId: string; ranBy?: Session['ranBy'] | null; worktree: { path: string; branch: string } | null }, detail?: Partial<StoredDetail>): Promise<void> {
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const session = await tx.getSession(id);
      if (!session) throw new Refused(`No such session: ${id}`);
      if (session.startedIn) throw new Refused('This session is already in a project.');
      await tx.updateSession(id, { startedIn: to.projectId, startedFolderId: to.folderId, ranBy: to.ranBy, ...(to.worktree ? { worktreePath: to.worktree.path, branch: to.worktree.branch, worktreeDiscarded: false } : {}), updatedAt: now });
      if (detail) await tx.putDetail(id, { ...((await tx.getDetail(id)) ?? EMPTY_DETAIL), ...detail });
    });
    this.changed();
  }

  /**
   * The branch the session's worktree is on now, when it is no longer the one it was made with (a
   * rename or a switch inside the worktree). Not activity: the session's last-active time stays.
   */
  async setBranch(id: string, branch: string): Promise<void> {
    if (!(await this.db.updateSession(id, { branch }))) throw new Refused(`No such session: ${id}`);
    this.changed();
  }

  /**
   * Its worktree is gone. `removedFrom`: Kestrel removed it because its work was safe elsewhere, and it was there; a
   * reply makes it again (worker-nodes.md 17.3). Without it, the user threw it away (Discard) and it is not brought back.
   */
  async discardWorktree(id: string, removedFrom?: string): Promise<void> {
    if (!(await this.db.updateSession(id, { worktreeDiscarded: true, worktreePath: null, worktreeRemoved: removedFrom ?? null, updatedAt: this.clock() }))) throw new Refused(`No such session: ${id}`);
    this.changed();
  }

  /** After a restart agent processes are gone: anything that was running is interrupted. */
  async markRunningInterrupted(): Promise<number> {
    const n = await this.db.markRunningInterrupted();
    if (n > 0) this.changed();
    return n;
  }

  /** `late`: what depends on what is stored by the time this write runs, over `detail`. */
  async setDetail(sessionId: string, detail: Partial<StoredDetail>, reviewPostedAt?: number, late?: (stored: StoredDetail) => Partial<StoredDetail>): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.mergeDetail(tx, sessionId, (stored) => ({ ...detail, ...late?.(stored) }));
      if (reviewPostedAt !== undefined) await tx.noteReviewPost(sessionId, reviewPostedAt);
    });
  }

  private async mergeDetail(tx: Pick<Persistence, 'getDetail' | 'putDetail'>, sessionId: string, detail: (stored: StoredDetail) => Partial<StoredDetail>): Promise<void> {
    const stored = (await tx.getDetail(sessionId)) ?? EMPTY_DETAIL;
    await tx.putDetail(sessionId, { ...stored, ...detail(stored) });
  }

  /**
   * Move a session to a group (or to no group). Links are never touched.
   * A session with children moves with the part of its subtree that sits in the same group;
   * a child moves alone and then shows at the top level of its new group with a "from" mark.
   */
  async moveSession(id: string, groupId: string | null): Promise<string[]> {
    const moved = await this.db.transaction((tx) => this.moveWithin(tx, id, groupId));
    this.changed();
    return moved;
  }

  private async moveWithin(tx: Persistence, id: string, groupId: string | null): Promise<string[]> {
    const [sessions, links, groups] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listGroups()]);
    const session = sessions.find((s) => s.id === id);
    if (!session) throw new Refused(`No such session: ${id}`);
    const target = groupId === null ? null : groups.find((g) => g.id === groupId);
    if (target === undefined) throw new Refused('No such group.');
    const groupOf = new Map(sessions.map((s) => [s.id, s.groupId]));
    const moving = subtreeIds(id, links).filter((sid) => sid === id || groupOf.get(sid) === session.groupId);
    if (target) {
      const projects = await tx.listProjects();
      const byId = new Map(sessions.map((s) => [s.id, s]));
      for (const sid of moving) {
        const reason = joinRefusal(target, byId.get(sid)!, projectNamer(projects));
        if (reason) throw new Refused(reason);
      }
    }
    await tx.setSessionsGroup(moving, groupId, this.clock());
    return moving;
  }

  /**
   * "This work belongs in another repo." Starts a linked child in the target project. The child
   * goes in `to.groupId` when given (a group in that project, or in the Sessions list), else joins
   * its parent's group when that group can hold it (not another project's). The parent is kept and
   * shown as done. The manual "move to project" action is this same operation.
   */
  async handoff(parentId: string, to: { projectId: string; folderId?: string | null; summary: string; agent?: Agent; ranBy?: Session['ranBy']; title?: string; markParentDone?: boolean; groupId?: string | null }): Promise<Session> {
    const limits = await this.limits.current();
    const child = await this.db.transaction(async (tx) => {
      const [sessions, links, projects, groups] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listProjects(), tx.listGroups()]);
      const parent = sessions.find((s) => s.id === parentId);
      if (!parent) throw new Refused(`No such session: ${parentId}`);
      if (!projects.some((p) => p.id === to.projectId)) throw new Refused(`No such project: ${to.projectId}. Call list_projects to see where you may work.`);
      // A handoff is not a delegation: the caller is finished and the new session is nobody's
      // child, so the delegation limits do not count it. A task may still not be passed on forever.
      if (handoffChain(parentId, links) + 1 > MAX_HANDOFFS_IN_A_ROW) throw new Refused(`This task has been handed off ${MAX_HANDOFFS_IN_A_ROW} times in a row. Do the work here, or tell the user where it belongs.`);
      const landing = { startedIn: to.projectId, landedIn: null };
      let groupId: string | null = null;
      if (to.groupId) {
        const group = groups.find((g) => g.id === to.groupId);
        if (!group) throw new Refused('No such group.');
        if (!fitsGroup(group, landing)) throw new Refused(`“${group.name}” is a group in another project than the one the session moves to.`);
        groupId = group.id;
      } else if (to.groupId === undefined && parent.groupId) {
        const group = groups.find((g) => g.id === parent.groupId);
        groupId = group && fitsGroup(group, landing) ? group.id : null;
      }
      const created = await this.insertSession(tx, { title: to.title ?? to.summary, agent: to.agent ?? parent.agent, ranBy: to.ranBy, startedIn: to.projectId, startedFolderId: to.folderId ?? null, groupId, state: 'running', note: 'Started by handoff' });
      await tx.insertLink({ id: randomUUID(), parentId, childId: created.id, kind: 'handoff' });
      await copyTags(tx, parentId, [created.id]);
      // A running caller is still finishing its turn: the runtime marks it done when that ends.
      if (to.markParentDone !== false) await tx.updateSession(parentId, { state: 'done', note: 'Handed off', updatedAt: this.clock() });
      return created;
    });
    this.changed();
    return child;
  }

  /**
   * Store a fork (fork.ts) in one write: its row, its copy of the conversation, the `fork` link to
   * the session it came from (lineage only) and that session's tags. The old session is only read.
   */
  /**
   * A sidebar about a finding (asides.ts): a session with its conversation, marked as one and linked
   * to nothing (the mark names where it comes from), so it is in no list and moves with nothing.
   */
  async addAside(fromId: string, aside: NewSession & { aside: NonNullable<NewSession['aside']> }, detail: StoredDetail): Promise<Session> {
    const created = await this.db.transaction(async (tx) => {
      if (!ownedByFollowup(aside.aside) && !(await tx.getSession(fromId))) throw new Refused(`No such session: ${fromId}`);
      // Its place in the order this computer makes sidebars (AsideOf.order), counted in the same write.
      const order = (Number(await tx.getSetting(ASIDE_ORDER_KEY)) || 0) + 1;
      await tx.putSetting(ASIDE_ORDER_KEY, String(order));
      const session = await this.insertSession(tx, { ...aside, aside: { ...aside.aside, order } });
      await tx.putDetail(session.id, detail);
      return session;
    });
    this.changed();
    return created;
  }

  async addFork(fromId: string, fork: NewSession, detail: StoredDetail): Promise<Session> {
    const created = await this.db.transaction(async (tx) => {
      if (!(await tx.getSession(fromId))) throw new Refused(`No such session: ${fromId}`);
      const session = await this.insertSession(tx, fork);
      await tx.putDetail(session.id, detail);
      await tx.insertLink({ id: randomUUID(), parentId: fromId, childId: session.id, kind: 'fork' });
      await copyTags(tx, fromId, [session.id]);
      return session;
    });
    this.changed();
    return created;
  }

  /**
   * "An unrelated new task." A session with no link, not in the caller's folder. It still counts
   * against the live-session limit of the caller's tree, so a runaway caller cannot flood the app.
   */
  async spawn(callerId: string, task: { projectId: string; folderId?: string | null; title: string; agent?: Agent; ranBy?: Session['ranBy'] }): Promise<Session> {
    const limits = await this.limits.current();
    const created = await this.db.transaction(async (tx) => {
      const [sessions, links, projects] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listProjects()]);
      const caller = sessions.find((s) => s.id === callerId);
      if (!caller) throw new Refused(`No such session: ${callerId}`);
      if (!projects.some((p) => p.id === task.projectId)) throw new Refused(`No such project: ${task.projectId}. Call list_projects to see where you may work.`);
      checkLive(limits, callerId, 1, sessions, links);
      const spawned = await this.insertSession(tx, { title: task.title, agent: task.agent ?? caller.agent, startedIn: task.projectId, startedFolderId: task.folderId ?? null, groupId: null, state: 'running', note: 'Started by spawn', ...(task.ranBy ? { ranBy: task.ranBy } : {}) });
      await copyTags(tx, callerId, [spawned.id]);
      return spawned;
    });
    this.changed();
    return created;
  }

  /** The limit checks of `delegate`/`handoff`/`spawn`, without writing: ask before showing a card for a call that would be refused. */
  async checkLimits(callerId: string, adding: number, opts: { depth: boolean }): Promise<void> {
    const [stored, storedLinks, limits] = await Promise.all([this.db.listSessions(), this.db.listLinks(), this.limits.current()]);
    if (!stored.some((s) => s.id === callerId)) throw new Refused(`No such session: ${callerId}`);
    const { sessions, links } = await this.acrossComputers(this.db, stored, storedLinks);
    if (opts.depth) return checkLimits(limits, callerId, adding, sessions, links);
    checkLive(limits, callerId, adding, sessions, links);
  }

  /** The sessions and links the delegation limits count, with the children and parents on other computers (`limitsOver`). */
  private async acrossComputers(db: Persistence, sessions: readonly Session[], links: readonly Link[]): Promise<{ sessions: Session[]; links: Link[] }> {
    const record = await settings.readElsewhere(db);
    if (record.children.length === 0 && record.parents.length === 0) return { sessions: [...sessions], links: [...links] };
    const heads = new Map((await db.listAccountSessions()).map((h) => [h.id, h.state]));
    const over = limitsOver(sessions, links, record, (id) => heads.get(id) ?? null);
    // A child elsewhere is counted by its id and state alone: nothing else of it is read.
    return { sessions: over.sessions as Session[], links: over.links };
  }

  /** A child that did not start on the other computer after all: off the record, and so out of the workstream it joined. */
  async dropChildElsewhere(childId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await settings.saveElsewhere(tx, withoutChild(await settings.readElsewhere(tx), childId));
    });
    this.changed();
  }

  /** Every link of this computer's sessions, also those touching a session out of sight, which `state()` leaves out; with those to parents on other computers. */
  async everyLink(): Promise<Link[]> {
    const [sessions, links, record] = await Promise.all([this.db.listSessions(), this.db.listLinks(), this.elsewhere()]);
    return [...links, ...parentLinks(record, new Set(sessions.map((s) => s.id)))];
  }

  /** Delegation across computers, as stored (shared/delegate-elsewhere.ts). */
  elsewhere(): Promise<ElsewhereRecord> {
    return settings.readElsewhere(this.db);
  }

  /** Takes off the record the waits declared here that a removal on another computer ended (`waitsTakenOut`); answers them. */
  async endWaitsTakenOut(): Promise<ExpectElsewhere[]> {
    if (!(await this.elsewhere()).expects.some((e) => e.as === 'waiter')) return [];
    const view = await this.view();
    let ended: ExpectElsewhere[] = [];
    await this.updateElsewhere((record) => {
      ended = waitsTakenOut(record.expects, [...view.workstreams, ...view.archivedWorkstreams], view.links);
      return ended.length > 0 ? { ...record, expects: record.expects.filter((e) => !ended.includes(e)) } : null;
    });
    return ended;
  }

  /** Changes the record in one write; `change` returns null to leave it as it is. Parents here change links, so the state is recomputed. */
  // `session`: a session's record written in the same step when there is a change, read when that step runs.
  async updateElsewhere(change: (record: ElsewhereRecord) => ElsewhereRecord | null, session?: SessionWrite | null): Promise<ElsewhereRecord | null> {
    const next = await this.db.transaction(async (tx) => {
      const updated = change(await settings.readElsewhere(tx));
      if (updated) await settings.saveElsewhere(tx, updated);
      if (updated && session) await this.mergeDetail(tx, session.id, session.detail);
      return updated;
    });
    if (next) this.changed();
    return next;
  }

  /**
   * Children started on other computers (delegate-elsewhere/): recorded here, under the orchestrator, and in the
   * workstream as `delegate` puts a local child: joined when the orchestrator is in one, made when the split reaches
   * another project. `projectId` is the project as this computer lists it (an away project's id when only other
   * computers have it). The limits are checked across computers first.
   */
  async delegateElsewhere(orchestratorId: string, children: readonly (Omit<ChildElsewhere, 'parentId' | 'workstreamId'> & { projectId: string })[], named: { name?: string; objective?: string } = {}, foldSize?: { live: number; height: number }): Promise<{ workstream: Workstream | null; created: boolean }> {
    const limits = await this.limits.current();
    const result = await this.db.transaction(async (tx) => {
      const [stored, storedLinks, workstreams] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listWorkstreams()]);
      const orchestrator = stored.find((s) => s.id === orchestratorId);
      if (!orchestrator) throw new Refused(`No such session: ${orchestratorId}`);
      const { sessions, links } = await this.acrossComputers(tx, stored, storedLinks);
      const folded = children.find((c) => c.foldId);
      if (folded) {
        const existing = (await settings.readElsewhere(tx)).children.find((c) => c.childId === folded.childId);
        if (existing) {
          if (existing.foldId === folded.foldId && existing.parentId === orchestratorId) return { workstream: workstreams.find((w) => w.id === existing.workstreamId) ?? null, created: false };
          throw new Refused('This session already has a parent.');
        }
      }
      checkLimits(limits, orchestratorId, foldSize?.live ?? children.length, sessions, links);
      if (folded && (subtreeIds(folded.childId, links).includes(orchestratorId) || depthOf(orchestratorId, links) + 1 + (foldSize?.height ?? 0) > limits.maxDepth)) throw new Refused('The fold would create a cycle or exceed the tree depth limit.');
      // The workstream tables hold this computer's sessions only (their rows point at sessions here): a child on another
      // computer joins it by its record, and `state()` draws it in.
      let record = await settings.readElsewhere(tx);
      const merged = withChildrenElsewhere(workstreams, record);
      const current = workstreamOf(merged, orchestratorId);
      const plan = delegateWorkstream(orchestrator, children.map((c) => c.projectId), current);
      const added = children.map((c) => c.childId);
      let workstream: Workstream | null = null;
      if (plan === 'create') {
        const own = [orchestratorId, ...earlierDelegates(orchestratorId, storedLinks, merged)].filter((id) => stored.some((s) => s.id === id));
        workstream = { id: randomUUID(), name: workstreamName(named.name ?? '') || workstreamName(orchestrator.title) || 'Workstream', objective: workstreamObjective(named.objective ?? ''), createdAt: this.clock(), sessionIds: own, status: 'active', archivedAt: null };
        await tx.insertWorkstream(workstream);
        // What it had delegated to other computers before joins too, as `earlierDelegates` brings in the local ones.
        const ws = workstream;
        record = { ...record, children: record.children.map((c) => (c.parentId === orchestratorId && !c.workstreamId ? { ...c, workstreamId: ws.id } : c)) };
      } else if (plan !== 'none') workstream = current!;
      for (const { projectId: _projectId, ...c } of children) record = withChild(record, { ...c, parentId: orchestratorId, ...(workstream ? { workstreamId: workstream.id } : {}) });
      // One taken out by hand and then folded in again is in it again.
      if (workstream && record.left) for (const childId of added) record = withPutBack(record, workstream.id, childId);
      await settings.saveElsewhere(tx, record);
      if (!workstream) return { workstream: null, created: false };
      return { workstream: { ...workstream, sessionIds: [...workstream.sessionIds, ...added.filter((id) => !workstream.sessionIds.includes(id))] }, created: plan === 'create' };
    });
    this.changed();
    return result;
  }

  /**
   * "This needs work in several repos." One child per task, each linked to the caller, which stays
   * as the orchestrator. Nothing is moved: every session stays filed where it is, and a child
   * begins in the orchestrator's group only when that group can hold it. A split that reaches
   * across projects makes a workstream pointing at the orchestrator and the children, or adds the
   * children to the one the orchestrator is already in (`delegateWorkstream`).
   * A new workstream also takes in what the orchestrator had delegated before (`earlierDelegates`).
   */
  async delegate(orchestratorId: string, tasks: readonly DelegateTask[], named: { name?: string; objective?: string } = {}, origin: 'delegate' | 'workflow' = 'delegate'): Promise<{ workstream: Workstream | null; created: boolean; children: Session[] }> {
    const limits = await this.limits.current();
    const result = await this.db.transaction(async (tx) => {
      const [sessions, links, projects, groups, workstreams] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listProjects(), tx.listGroups(), tx.listWorkstreams()]);
      const orchestrator = sessions.find((s) => s.id === orchestratorId);
      if (!orchestrator) throw new Refused(`No such session: ${orchestratorId}`);
      if (tasks.length === 0) throw new Refused(limitMessage.noTasks());
      if (tasks.length > limits.maxChildrenPerDelegate) throw new Refused(limitMessage.tooManyTasks(limits, tasks.length));
      const known = new Set(projects.map((p) => p.id));
      for (const t of tasks) if (t.projectId !== null && !known.has(t.projectId)) throw new Refused(`No such project: ${t.projectId}. Call list_projects to see where you may work.`);
      const across = await this.acrossComputers(tx, sessions, links);
      const check = origin === 'workflow' ? checkLive : checkLimits;
      check(limits, orchestratorId, tasks.length, across.sessions, across.links);

      const group = groups.find((g) => g.id === orchestrator.groupId) ?? null;
      const children: Session[] = [];
      for (const t of tasks) {
        const child = await this.insertSession(tx, { id: t.id, title: t.title ?? t.brief, agent: t.agent ?? orchestrator.agent, startedIn: t.projectId, startedFolderId: t.folderId ?? null, groupId: childGroupId(group, t.projectId), state: 'running', note: 'Started by delegate', ...(t.hostId ? { hostId: t.hostId } : {}), ...(t.ownWorktree ? { ownWorktree: t.ownWorktree } : {}), ...(t.ranBy ? { ranBy: t.ranBy } : {}) });
        const linkId = randomUUID();
        await tx.insertLink({ id: origin === 'workflow' ? workflowLinkId(linkId) : linkId, parentId: orchestratorId, childId: child.id, kind: 'delegate' });
        children.push(child);
      }
      await copyTags(tx, orchestratorId, children.map((c) => c.id));

      const current = workstreamOf(workstreams, orchestratorId);
      const plan = delegateWorkstream(orchestrator, tasks.map((t) => t.projectId), current);
      if (plan === 'none') return { workstream: null, created: false, children };
      const added = children.map((c) => c.id);
      if (plan === 'create') {
        const workstream: Workstream = { id: randomUUID(), name: workstreamName(named.name ?? '') || workstreamName(orchestrator.title) || 'Workstream', objective: workstreamObjective(named.objective ?? ''), createdAt: this.clock(), sessionIds: [orchestratorId, ...earlierDelegates(orchestratorId, links, workstreams), ...added], status: 'active', archivedAt: null };
        await tx.insertWorkstream(workstream);
        return { workstream, created: true, children };
      }
      const workstream = { ...current!, sessionIds: [...current!.sessionIds, ...added] };
      await tx.setWorkstreamSessions(workstream.id, workstream.sessionIds);
      return { workstream, created: false, children };
    });
    this.changed();
    return result;
  }

  /** When folding, count existing branches beyond the first remote child as well as the sessions here. */
  private async foldTree(tx: Persistence, stored: Session[], links: Link[]) {
    const [heads, across] = await Promise.all([tx.listAccountSessions(), this.acrossComputers(tx, stored, links)]);
    const own = new Set(stored.map((s) => s.id));
    const known = new Map(across.links.map((link) => [link.childId, link]));
    for (const link of remoteLinks(heads, own)) {
      const existing = known.get(link.childId);
      // A delegated start can carry an anonymous ancestor just for its depth. Prefer its published ancestry.
      if ((!existing && !own.has(link.parentId)) || existing?.parentId.startsWith('elsewhere|up|')) known.set(link.childId, link);
    }
    const sessions = new Map<string, Pick<Session, 'id' | 'state'>>(heads.map((s) => [s.id, s]));
    for (const session of across.sessions) sessions.set(session.id, session);
    return { links: [...known.values()], sessions: [...sessions.values()] };
  }

  async acceptRemoteFold(parent: ParentElsewhere & { foldId: string }): Promise<{ foldId: string; live: number; height: number }> {
    const limits = await this.limits.current();
    const result = await this.db.transaction(async (tx) => {
      const record = await settings.readElsewhere(tx);
      const existing = record.parents.find((p) => p.childId === parent.childId);
      const retry = existing?.foldId && existing.machine.id === parent.machine.id && existing.parentId === parent.parentId;
      const [stored, links, streams] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listWorkstreams()]);
      const target = stored.find((s) => s.id === parent.childId);
      if (!target || target.aside || (existing && !retry) || links.some((l) => l.childId === parent.childId)) throw new Refused('Choose an independent session.');
      if (sessionHidden({ ...target, projectId: target.landedIn ?? target.startedIn }, await settings.readArchived(tx))) throw new Refused('The session was archived before the fold completed.');
      if (workstreamOf(streams, parent.childId)) throw new Refused('This session belongs to another workstream.');
      const across = await this.foldTree(tx, stored, links);
      const subtree = subtreeIds(parent.childId, across.links);
      if (record.expects.some((e) => e.as === 'fold' && subtree.includes(e.whoId))) throw new Refused('A session in this tree is folding another session. Try again when that finishes.');
      if (subtree.includes(parent.parentId)) throw new Refused('Folding would create a cycle.');
      const height = Math.max(...subtree.map((id) => depthOf(id, across.links))) - depthOf(parent.childId, across.links);
      const live = across.sessions.filter((s) => subtree.includes(s.id) && isOpenWork(s)).length;
      if (parent.depth + 1 + height > limits.maxDepth) throw new Refused(limitMessage.tooDeep(limits));
      if (!retry) await settings.saveElsewhere(tx, withParent(record, parent));
      return { foldId: existing?.foldId ?? parent.foldId, live, height };
    });
    this.changed();
    return result;
  }

  private async recentDetaches(tx: Persistence): Promise<{ parentId: string; childId: string; foldId: string; at: number }[]> {
    const stored = await tx.getSetting('recent-session-detaches');
    return stored ? JSON.parse(stored).filter((r: { at: number }) => r.at >= this.clock() - 5 * 60_000) : [];
  }

  private async rememberDetach(tx: Persistence, parentId: string, childId: string, foldId: string): Promise<void> {
    const recent = (await this.recentDetaches(tx)).filter((r) => r.childId !== childId);
    await tx.putSetting('recent-session-detaches', JSON.stringify([...recent.slice(-127), { parentId, childId, foldId, at: this.clock() }]));
  }

  async checkDetached(parentId: string, childId: string, foldId: string): Promise<void> {
    if (!(await this.recentDetaches(this.db)).some((r) => r.parentId === parentId && r.childId === childId && r.foldId === foldId)) throw new Refused('This detach can no longer be undone.');
  }

  async releaseRemoteFold(childId: string, foldId: string, side: 'parent' | 'child', device?: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const record = await settings.readElsewhere(tx);
      const relation = (side === 'parent' ? record.children : record.parents).find((r) => r.childId === childId);
      if (!relation) {
        // A fold can be detached on the child after its acknowledgement was lost.
        if (side === 'parent' && device) {
          const expects = record.expects.filter((e) => !(e.as === 'fold' && e.targetId === childId && e.machine.id === device));
          if (expects.length !== record.expects.length) await settings.saveElsewhere(tx, { ...record, expects });
        }
        return;
      }
      if (relation.foldId !== foldId || (device && device !== relation.machine.id)) throw new Refused('This fold no longer matches.');
      const next = side === 'parent' ? withoutChild(record, childId) : withoutParent(record, childId);
      // An incoming acknowledgement ends here. A user's local detach also owes the other owner a release.
      await settings.saveElsewhere(tx, device ? next : holdFoldRelease(next, { machine: relation.machine.id, childId, foldId, side: side === 'parent' ? 'child' : 'parent' }));
      if (side === 'parent') {
        await this.rememberDetach(tx, relation.parentId, childId, foldId);
        await tx.deleteSetting('fold|' + foldId);
      }
    });
    this.changed();
  }

  async foldSession(parentId: string, childId: string): Promise<void> {
    const limits = await this.limits.current();
    await this.db.transaction(async (tx) => {
      const [stored, storedLinks, streams] = await Promise.all([tx.listSessions(), tx.listLinks(), tx.listWorkstreams()]);
      const parent = stored.find((s) => s.id === parentId);
      const child = stored.find((s) => s.id === childId);
      if (!parent || !child || parent.aside || child.aside) throw new Refused('Choose two existing sessions.');
      const archived = await settings.readArchived(tx);
      if ([parent, child].some((s) => sessionHidden({ ...s, projectId: s.landedIn ?? s.startedIn }, archived))) throw new Refused('A session was archived before the fold completed.');
      const { sessions, links } = await this.foldTree(tx, stored, storedLinks);
      if (links.some((l) => l.childId === childId)) throw new Refused('This session already has a parent.');
      const below = subtreeIds(childId, links);
      const record = await settings.readElsewhere(tx);
      if (record.expects.some((e) => e.as === 'fold' && below.includes(e.whoId))) throw new Refused('A session in this tree is folding another session. Try again when that finishes.');
      if (below.includes(parentId)) throw new Refused('Folding would create a cycle.');
      const current = workstreamOf(streams, parentId);
      const prior = workstreamOf(streams, childId);
      if (prior && prior.id !== current?.id) throw new Refused('This session belongs to another workstream.');
      const link: Link = { id: 'fold|' + randomUUID(), childId, parentId, kind: 'delegate' };
      const joined = [...links, link];
      if (below.some((id) => depthOf(id, joined) > limits.maxDepth)) throw new Refused(limitMessage.tooDeep(limits));
      checkLive(limits, parentId, 0, sessions, joined);
      const plan = delegateWorkstream(parent, [child.landedIn ?? child.startedIn ?? ''], current);
      if (plan === 'create') {
        const id = randomUUID();
        const earlier = earlierDelegates(parentId, storedLinks, streams);
        await tx.insertWorkstream({ id, name: workstreamName(parent.title) || 'Workstream', objective: '', createdAt: this.clock(), status: 'active', archivedAt: null, sessionIds: [parentId, ...earlier, childId] });
        await tx.putSetting(link.id, JSON.stringify({ id }));
      } else if (current && !prior) {
        await tx.setWorkstreamSessions(current.id, [...current.sessionIds, childId]);
        await tx.putSetting(link.id, JSON.stringify({ id: current.id }));
      }
      await tx.insertLink(link);
    });
    this.changed();
  }

  async detachFold(childId: string, linkId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const link = (await tx.listLinks()).find((l) => l.childId === childId && l.id === linkId && isFoldLink(l));
      if (!link) throw new Refused('This fold is no longer present.');
      const raw = await tx.getSetting(link.id);
      if (raw) {
        const membership = JSON.parse(raw) as { id: string };
        const stream = (await tx.listWorkstreams()).find((w) => w.id === membership.id);
        if (stream && stream.sessionIds.includes(childId)) {
          await tx.deleteWaitsOf(childId);
          const remaining = stream.sessionIds.filter((id) => id !== childId);
          await tx.setWorkstreamSessions(stream.id, remaining);
        }
        await tx.deleteSetting(link.id);
      }
      await this.rememberDetach(tx, link.parentId, childId, link.id.slice('fold|'.length));
      await tx.deleteLink(link.id);
    });
    this.changed();
  }

  // ---- workstreams -----------------------------------------------------------------------

  /**
   * Once, at start: a workstream made before a new one took in its lead's earlier delegates
   * (`earlierDelegates`) gets them now, after the members it has. Kept as done in the settings, so
   * a session the user removes afterwards stays removed.
   */
  async adoptEarlierDelegates(): Promise<void> {
    const changed = await this.db.transaction(async (tx) => {
      if ((await tx.getSetting(EARLIER_DELEGATES_ADOPTED)) !== null) return false;
      const links = await tx.listLinks();
      let workstreams = await tx.listWorkstreams();
      let any = false;
      for (const { id } of workstreams) {
        const current = workstreams.find((w) => w.id === id)!;
        const leadId = current.sessionIds[0];
        const missing = leadId === undefined ? [] : earlierDelegates(leadId, links, workstreams);
        if (missing.length === 0) continue;
        const sessionIds = [...current.sessionIds, ...missing];
        await tx.setWorkstreamSessions(id, sessionIds);
        workstreams = workstreams.map((w) => (w.id === id ? { ...w, sessionIds } : w));
        any = true;
      }
      await tx.putSetting(EARLIER_DELEGATES_ADOPTED, 'done');
      return any;
    });
    if (changed) this.changed();
  }

  /** Rename a workstream. An empty name is refused. */
  async renameWorkstream(id: string, name: string): Promise<void> {
    const cleaned = workstreamName(name);
    if (!cleaned) throw new Refused('A workstream needs a name.');
    if (!(await this.db.updateWorkstream(id, { name: cleaned }))) throw new Refused('No such workstream.');
    this.changed();
  }

  /** Say what a workstream is for. An empty objective clears it. */
  async setWorkstreamObjective(id: string, objective: string): Promise<void> {
    if (!(await this.db.updateWorkstream(id, { objective: workstreamObjective(objective) }))) throw new Refused('No such workstream.');
    this.changed();
  }

  /** Mark the work finished, or not finished after all. It stays in the sidebar until it is archived. */
  async setWorkstreamStatus(id: string, status: WorkstreamStatus) {
    const result = await this.db.transaction(async tx => {
      const workstream = (await tx.listWorkstreams()).find(w => w.id === id);
      if (!workstream) throw new Refused('No such workstream.');
      if ((workstream.status ?? 'active') === status) return { changed: false, unpinned: false };
      await tx.updateWorkstream(id, { status });
      const lead = leadOf(workstream);
      const pins = await tx.listPins();
      const unpinned = status === 'complete' && lead
        ? await this.takePinsOff(tx, [{ kind: 'session', id: lead }])
        : false;
      const receiptKey = 'workstream-completion-pin:' + id;
      let restored = false;
      if (unpinned && lead) await tx.putSetting(receiptKey, JSON.stringify({ lead, index: pins.findIndex(p => p.kind === 'session' && p.id === lead) }));
      if (status === 'active') {
        const receipt = JSON.parse(await tx.getSetting(receiptKey) ?? 'null');
        if (lead && receipt?.lead === lead && !pins.some(p => p.kind === 'session' && p.id === lead)) {
          await this.addPin(tx, 'session', lead, this.clock());
          pins.splice(receipt.index, 0, { kind: 'session', id: lead, pinnedAt: this.clock() });
          await tx.setPinOrder(pins);
          await this.putPinTimes(tx, t => ({ ...t, orderAt: Math.max(this.clock(), t.orderAt + 1) }));
          restored = true;
        }
        await tx.deleteSetting(receiptKey);
      }
      return { changed: true, unpinned, restored };
    });
    if (result.unpinned || result.restored) this.pinsChanged(true);
    else if (result.changed) this.changed();
    return { changed: result.changed, ...(result.unpinned ? { unpinned: true } : {}) };
  }

  /**
   * Archive a workstream: it leaves the sidebar and stays searchable. Only the grouping is
   * archived. Its sessions keep their history, their places and their links, and none is stopped:
   * it waits until none of them is still at work (`archiveRefusal`, Matt 2026-11-19).
   */
  async archiveWorkstream(id: string): Promise<boolean> {
    // The sessions in sight, as the sidebar has them: one archived by itself (or with its project or group) is put away.
    // Over the account: a part on another computer, or its reviewer, still working holds it back too.
    const { sessions, workstreams, archivedWorkstreams } = await this.view();
    const workstream = [...workstreams, ...archivedWorkstreams].find((w) => w.id === id);
    const refusal = workstream ? archiveRefusal(workstream, sessions) : null;
    if (refusal) throw new Refused(refusal);
    const changed = await this.db.transaction(async tx => {
      const current = (await tx.listWorkstreams()).find(w => w.id === id);
      if (!current) throw new Refused('No such workstream.');
      if (current.archivedAt != null) return false;
      await tx.updateWorkstream(id, { archivedAt: this.clock() });
      return true;
    });
    if (changed) this.changed();
    return changed;
  }

  /** Back to the sidebar, with the work status it had. */
  async restoreWorkstream(id: string, opts: { withSessions?: boolean } = {}): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (!(await tx.updateWorkstream(id, { archivedAt: null }))) throw new Refused('No such workstream.');
      if (!opts.withSessions) return;
      // Its archived sessions come back with it (Settings → Archived): restored alone it would have none in sight.
      const sessionIds = (await tx.listWorkstreams()).find((w) => w.id === id)?.sessionIds ?? [];
      const current = await settings.readArchived(tx);
      const next = sessionIds.reduce((archived, sessionId) => setArchived(archived, 'session', sessionId, false), current);
      if (next !== current) await settings.saveArchived(tx, next);
    });
    this.changed();
  }

  /**
   * The user sent a new message in a session: continuing the work brings its workstream back
   * (`afterUserMessage`). True when an archived one was restored, so the session can say so.
   */
  async resumeWorkstreamOf(sessionId: string): Promise<boolean> {
    const result = await this.db.transaction(async (tx) => {
      const workstream = workstreamOf(await tx.listWorkstreams(), sessionId);
      const change = workstream ? afterUserMessage(workstream) : null;
      if (!workstream || !change) return { updated: false, restored: false };
      const updated = await tx.updateWorkstream(workstream.id, change.patch);
      return { updated, restored: updated && change.restored };
    });
    if (result.updated) this.changed();
    // The workstream the account draws it in may be another: one held on another computer, or one a part elsewhere brought it into.
    const view = await this.view();
    const drawn = workstreamOf([...view.workstreams, ...view.archivedWorkstreams], sessionId);
    const change = drawn ? afterUserMessage(drawn) : null;
    if (!drawn || !change) return result.restored;
    if (drawn.heldOn) {
      // Its status is its holder's to change (`Delegation.resumeWorkstreamOf`).
      if (change.restored) await this.arrangement.setElsewhere({ [workstreamField(drawn.id, 'archived')]: null });
      return result.restored || change.restored;
    }
    // Deleted meanwhile: the message goes on, and nothing was restored.
    if (!(await this.db.transaction((tx) => tx.updateWorkstream(drawn.id, change.patch)))) return result.restored;
    this.changed();
    return result.restored || change.restored;
  }

  /**
   * Take a session out of a workstream. Only the reference goes: the session and its links stay, its
   * waits go. The lead stays (`removeRefusal`). Answers the place it had, for `addBackToWorkstream`.
   * A part on another computer, or what such a part started, is in no table here: that it was taken out is kept in this
   * computer's record of work elsewhere, which its heads carry to the others. The waits in it across computers that name
   * it, or a session that leaves with it (what a part elsewhere started), end in the same write and are answered as
   * `ended`, for the computers that listen for them to be told (`Delegation.removeFromWorkstream`).
   */
  async removeFromWorkstream(id: string, sessionId: string): Promise<{ index: number; ended: ExpectElsewhere[] }> {
    const view = await this.view();
    const drawn = [...view.workstreams, ...view.archivedWorkstreams].find((w) => w.id === id);
    let ended: ExpectElsewhere[] = [];
    const index = await this.db.transaction(async (tx) => {
      const workstream = (await tx.listWorkstreams()).find((w) => w.id === id);
      if (!workstream) throw new Refused('No such workstream.');
      const removed = async () => {
        const record = await settings.readElsewhere(tx);
        const stays = new Set(withChildrenElsewhere([workstream], record)[0]!.sessionIds);
        const own = new Set((await tx.listSessions()).map((s) => s.id));
        const leaves = (each: string) => ({ sessionId: each, away: !own.has(each) });
        const withIt = subtreeIds(sessionId, view.links).filter((each) => each !== sessionId && !stays.has(each) && drawn?.sessionIds.includes(each));
        const after = withRemoval(record, { id, sessionIds: [...stays, ...(drawn?.sessionIds ?? [])] }, [leaves(sessionId), ...withIt.map(leaves)]);
        await settings.saveElsewhere(tx, after.record);
        ended = after.ended;
      };
      const at = workstream.sessionIds.indexOf(sessionId);
      const elsewhereAt = at < 0 ? (drawn?.sessionIds.indexOf(sessionId) ?? -1) : -1;
      if (elsewhereAt >= 0) {
        await removed();
        return elsewhereAt;
      }
      if (at < 0) throw new Refused(`That session is not in “${workstream.name}”.`);
      const refusal = removeRefusal(workstream, sessionId);
      if (refusal) throw new Refused(`${refusal}.`);
      await tx.deleteWaitsOf(sessionId);
      await tx.setWorkstreamSessions(id, workstream.sessionIds.filter((s) => s !== sessionId));
      // Said to the other computers too: a session there may wait on it (`waitsTakenOut`).
      await removed();
      return at;
    });
    this.changed();
    return { index, ended };
  }

  /**
   * The sessions of runs another factory started for a request join the workstream of the session that asked, made with
   * it when it has none (section 15, "A request to another factory"): one piece of work. A session already in another
   * workstream, or not on this computer, stays where it is. Answers whether anything changed.
   */
  async joinRequestWorkstream(leadId: string, sessionIds: readonly string[], name: string): Promise<boolean> {
    const changed = await this.db.transaction(async (tx) => {
      const workstreams = await tx.listWorkstreams();
      if (!(await tx.getSession(leadId))) return false;
      const fresh: string[] = [];
      for (const id of new Set(sessionIds)) {
        if (id === leadId || workstreamOf(workstreams, id) || !(await tx.getSession(id))) continue;
        fresh.push(id);
      }
      if (fresh.length === 0) return false;
      const current = workstreamOf(workstreams, leadId);
      if (current) {
        await tx.setWorkstreamSessions(current.id, [...current.sessionIds, ...fresh]);
        return true;
      }
      await tx.insertWorkstream({ id: randomUUID(), name: workstreamName(name) || 'Workstream', objective: '', createdAt: this.clock(), status: 'active', archivedAt: null, sessionIds: [leadId, ...fresh] });
      return true;
    });
    if (changed) this.changed();
    return changed;
  }

  /** Undo of `removeFromWorkstream`: put the session back at the place it had, never ahead of the lead. */
  async addBackToWorkstream(id: string, sessionId: string, index: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      const workstreams = await tx.listWorkstreams();
      const workstream = workstreams.find((w) => w.id === id);
      if (!workstream) throw new Refused('No such workstream.');
      const record = await settings.readElsewhere(tx);
      const wasOut = record.left?.some((x) => x.workstreamId === id && x.sessionId === sessionId) === true;
      if (wasOut) await settings.saveElsewhere(tx, withPutBack(record, id, sessionId));
      const here = await tx.getSession(sessionId);
      // One of another computer is in no table here: no longer taken out, it is drawn in it again.
      if (wasOut && !here) return;
      if (!here) throw new Refused('That session no longer exists.');
      const other = workstreamOf(workstreams, sessionId);
      if (other) throw new Refused(other.id === id ? `That session is already in “${workstream.name}”.` : `That session is in “${other.name}” now.`);
      const at = Math.min(Math.max(1, Math.trunc(index)), workstream.sessionIds.length);
      await tx.setWorkstreamSessions(id, [...workstream.sessionIds.slice(0, at), sessionId, ...workstream.sessionIds.slice(at)]);
    });
    this.changed();
  }

  /** Record a wait between two sessions of a workstream, or replace its reason. Checked first by `checkWait` (shared/waits.ts). */
  async putWait(wait: Omit<SessionWait, 'createdAt'>): Promise<void> {
    await this.db.putWait({ ...wait, createdAt: this.clock() });
    this.changed();
  }

  /** End one wait. False when there was none. */
  async dropWait(waiterId: string, targetId: string): Promise<boolean> {
    const dropped = await this.db.deleteWait(waiterId, targetId);
    if (dropped) this.changed();
    return dropped;
  }

  /** Every declared wait as stored, archived sessions' included. */
  listWaits(): Promise<SessionWait[]> {
    return this.db.listWaits();
  }

  /** Deleting a workstream never deletes sessions or links; only the grouping goes. */
  async deleteWorkstream(id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (!(await tx.listWorkstreams()).some((w) => w.id === id)) throw new Refused('No such workstream.');
      await tx.deleteWorkstream(id);
      const record = await settings.readElsewhere(tx);
      if ([...(record.left ?? []), ...(record.removals ?? [])].some((x) => x.workstreamId === id)) await settings.saveElsewhere(tx, withoutWorkstream(record, id));
    });
    this.changed();
  }
}
