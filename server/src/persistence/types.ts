import type { StoredStoreItem } from '../shared/factory-store-replica.ts';
import type { StoreCollectedSummary, StoreCollection, StoreCountQuery, StoreQuery, StoreRecord, StoreUsage } from '@kestrel/agent-contract/factories';
import type { FollowupEntry } from '@kestrel/factories';
// The persistence facade. Everything above this file (workspace logic, HTTP, adapters) talks to
// `Persistence` and never to a database. A cloud version swaps the provider, not the callers.
//
// Rules for this interface:
//  - Async everywhere, even though the local provider is synchronous underneath: a hosted
//    database will not be.
//  - Storage-shaped only. No filing rules, limits or tree logic in a provider.
//  - Multi-step writes go through `transaction`, and use the `tx` handle they are given.
import type { InboxNews } from '@kestrel/agent-contract/delegation';
import type { Guest, Review } from '@kestrel/factories';
import type { RoleRun } from '@kestrel/agent-contract/core';
import type { UserSaid } from '@kestrel/agent-contract/sessions';
import type { StoredCommands } from '@kestrel/agent-contract';
import type { WaitingStep } from '@kestrel/settings';
import type { Agent, Group, Link, Pin, PinKind, Project, ProjectFolder, RequestLink, Session, SessionDetail, SessionRequestLink, SessionWait, TagRow, Workstream } from '@kestrel/agent-contract/core';
import type { PullRequestState } from '@kestrel/agent-contract/core';
import type { WakeOwed } from '../shared/wake-owed.ts';
import type { HostKind } from '@kestrel/agent-contract/core';
import type { PinRef } from '@kestrel/agent-contract/sidebar';
import type { AccountChunk, AccountHead } from '@kestrel/agent-contract/computers';
import type { ProjectInstructions } from '@kestrel/agent-contract/projects';
import type { ProjectFileRow } from '@kestrel/agent-contract/projects';
import type { MomentMark, SessionMoments } from '@kestrel/bearings';
import type { SpendRow } from '@kestrel/bearings';
import type { AgentPart } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { ArrivalRecord } from '@kestrel/agent-contract/sessions';
import type { ArtifactRecord } from '@kestrel/agent-contract/artifacts';

export type StoredDetail = Pick<SessionDetail, 'messages' | 'files' | 'agentOutput' | 'kestrelTools' | 'kestrelMissing' | 'projectMissing' | 'mcpServers' | 'agentSessionId' | 'settings' | 'queue' | 'usage' | 'slashCommands'> & {
  /** A prepared workflow lead can take its first turn even after a server restart. */
  workflowLead?: boolean;
  /** News from sessions this one started, waiting for its next turn. Never shown; absent when there is none. */
  inbox?: readonly InboxNews[];
  /** Some of `inbox` should start a turn, not only go along with the next one (shared/wake-owed.ts). */
  wakeOwed?: WakeOwed;
  /** Reports from other computers already given to this session, by id (runtime/record.ts `receipts`). */
  receipts?: readonly string[];
  /** Started by `spawn`: it has no link to say so, and it is held to its own worktree like any other child. */
  spawned?: boolean;
  /** For a spawned session: the session that spawned it (issue 74). */
  spawnedBy?: string;
  /** The user chose "Allow all outside the sandbox" in this session: it is not asked again, restarts included. */
  outsideAllowed?: boolean;
  /** Sessions that asked this one for work (`ask_session`) and have not yet heard how its turn ended. */
  askers?: readonly string[];
  recordAskers?: readonly string[];
  /** The requests (`MessageFrom.askId`) being done in its turn under way, by who asked: named when that turn reports, or is cut off by a restart. */
  asks?: readonly { who: string; id: string }[];
  parentCompletion?: import('@kestrel/agent-contract').CompletionMode;
  recordedReports?: readonly string[];
  /** It works in another session's worktree (shared/worktree-guests.ts): whose, for which role, and whether it writes. */
  guest?: Guest;
  /** A review of this session's work by another agent (shared/worktree-guests.ts): where it stands. */
  review?: Review;
  reviewCards?: import('@kestrel/agent-contract/sessions').ReviewCards;
  /** The role's part it was started for, and who has been tried (shared/who-does-what.ts). */
  roleRun?: RoleRun;
  /** A Design part: the last message of its last pass and its tokens then, where its next pass begins (design-reviews.ts). */
  designPass?: { through: string; tokens: number };
  /** The conversation each Design part it started last had its card raised in, by designer (design-reviews.ts). */
  designHomes?: Record<string, string>;
  /** What Design parts drew that waits to go up with this session's next report to the computer that shows it (design-reviews.ts). */
  designsUp?: readonly import('@kestrel/agent-contract/reviews').DesignResult[];
  /** A verify part: the session whose work it checks, when that is not its host or starter (verify-reports.ts). */
  verifies?: string;
  /** The verify part waiting for this session's turn to end, to try its failed claims again (verify-reports.ts). */
  verifyWaits?: string;
  /** A Build part's being tried before it is called done (shared/try-first.ts `TryFirstRecord`). Absent when it never was. */
  tryFirst?: import('../shared/try-first.ts').TryFirstRecord;
  /** The user's own words it was given at its start (shared/user-said.ts). Never sent to a window: `Workspace.detail` leaves it out. */
  userSaid?: UserSaid;
  /** When its agent last changed a file in the folder it works in (runtime/record.ts `wroteAt`). Absent when none was seen, and on records stored before 0.0.35. */
  wroteAt?: number;
  /** The user picked its model themselves: Kestrel does not move it to the Orchestrate preset. */
  modelChosen?: boolean;
  /** The Commands pane: what the session's agent ran, and the end of what each printed. Absent when it ran nothing. */
  commands?: StoredCommands;
  /** Kestrel's own steps waiting on a card in this conversation, taken up again after a restart (shared/waiting-steps.ts). Absent when there is none. */
  steps?: readonly WaitingStep[];
};

/** What of a workstream can change in place. Its sessions are set with `setWorkstreamSessions`. */
export type WorkstreamPatch = Partial<Pick<Workstream, 'name' | 'objective' | 'status' | 'archivedAt'>>;

export type SessionPatch = Partial<Pick<Session, 'agent' | 'title' | 'state' | 'note' | 'startedIn' | 'startedFolderId' | 'landedIn' | 'worktreePath' | 'branch' | 'worktreeDiscarded' | 'groupId' | 'updatedAt' | 'lastActivityAt' | 'completedAt' | 'markedComplete' | 'stopped' | 'turnByUser' | 'review' | 'jobRun'>> & {
  purpose?: 'onboarding-live';
  ranBy?: Session['ranBy'] | null;
  /** A part's own-worktree record (`Session.ownWorktree`), or null: it has none. */
  ownWorktree?: Session['ownWorktree'] | null;
  /** Where its worktree was before Kestrel removed it (`Session.worktreeRemoved`), or null: it is not removed (any more). */
  worktreeRemoved?: string | null;
  /** An imported session was continued (`ImportedFrom.continuedAt`); ignored on a session that was not imported. */
  importContinuedAt?: number;
  /** An imported session was filed (`ImportedFrom.filedAt`), or null: the filing was undone. Ignored on a session that was not imported. */
  importFiledAt?: number | null;
  /** Kestrel knew whether an imported session's source was compacted (`ImportedFrom.compactionChecked`); ignored on a session that was not imported. */
  importCompactionChecked?: number;
};

export interface DatabaseHeld {
  ms: number;
  longest: { what: string; ms: number } | null;
}

export interface Persistence {
  isEmpty(): Promise<boolean>;

  /** Each with its folders, in their order, and its default folder (always one of them, or null when it has none). */
  listProjects(): Promise<Project[]>;
  /** The project and its directories, in the order given. */
  insertProject(project: Project): Promise<void>;
  /** Adds a directory after the project's others. */
  insertFolder(projectId: string, folder: ProjectFolder): Promise<void>;
  /** Returns false when the project has no such directory. */
  deleteFolder(projectId: string, folderId: string): Promise<boolean>;
  /** Puts the project's directories in this order; `ids` lists each of them once. */
  setFolderOrder(projectId: string, ids: readonly string[]): Promise<void>;
  /** Points one of the project's directories at another path (it was moved); its id, place and default are kept. Returns false when the project has no such directory. */
  setFolderPath(projectId: string, folderId: string, path: string, isGit: boolean): Promise<boolean>;
  /** Makes one of the project's folders its default; a folder not in the project changes nothing. */
  setDefaultFolder(projectId: string, folderId: string): Promise<void>;
  /** Returns false when the project does not exist. Callers check it has no sessions first. */
  deleteProject(id: string): Promise<boolean>;
  /** Returns false when the project does not exist. */
  renameProject(id: string, name: string): Promise<boolean>;
  /** The project's instructions (shared/project-instructions.ts), or null when it has none. They go with the project. */
  projectInstructions(projectId: string): Promise<ProjectInstructions | null>;
  /** Stores the project's instructions, or clears them with null. A project that does not exist changes nothing. */
  setProjectInstructions(projectId: string, value: ProjectInstructions | null): Promise<void>;
  /** What is said about each of the project's files (shared/project-files.ts), removed ones included, oldest first. Never the bytes. They go with the project. */
  listProjectFiles(projectId: string): Promise<ProjectFileRow[]>;
  /** Stores a file's row, replacing the one with its id. A project that does not exist changes nothing. */
  putProjectFile(projectId: string, row: ProjectFileRow): Promise<void>;
  /** Returns false when the project had no such file. */
  deleteProjectFile(projectId: string, id: string): Promise<boolean>;

  listGroups(): Promise<Group[]>;
  insertGroup(group: Group): Promise<void>;
  /** Returns false when the group does not exist. */
  renameGroup(id: string, name: string): Promise<boolean>;
  /** Deletes the group record only; its sessions become ungrouped. */
  deleteGroup(id: string): Promise<void>;
  /** Puts the group in a project (null: the Sessions list). Returns false when the group does not exist. */
  setGroupProject(id: string, projectId: string | null): Promise<boolean>;

  listSessions(): Promise<Session[]>;
  getSession(id: string): Promise<Session | null>;
  insertSession(session: Session): Promise<void>;
  /** Removes the session with its stored conversation and its links. Returns false when it does not exist. */
  deleteSession(id: string): Promise<boolean>;
  /** Returns false when the session does not exist. */
  updateSession(id: string, patch: SessionPatch): Promise<boolean>;
  setSessionsGroup(ids: readonly string[], groupId: string | null, updatedAt: number): Promise<void>;
  /** Marks every running session interrupted; returns how many. */
  markRunningInterrupted(): Promise<number>;
  /** The session imported from this agent's source session `sourceId` (`Session.importedFrom`), or null. One at most: inserting a second throws. */
  importedSession(agent: Agent, sourceId: string): Promise<Session | null>;
  /** Every stored conversation's `agentSessionId`, archived sessions' included: what the agents' own stores know as Kestrel's. */
  listAgentSessionIds(): Promise<string[]>;
  /** Notes an agent conversation id as Kestrel's own, before any session holds it (a fork just made). Kept for good, as every id a session held is. */
  rememberAgentSessionId(id: string): Promise<void>;

  listLinks(): Promise<Link[]>;
  deleteLink(id: string): Promise<void>;
  insertLink(link: Link): Promise<void>;

  /** Every session's tags, each session's in the order they were added. A deleted session's go with it. */
  listTags(): Promise<TagRow[]>;
  tagsOf(sessionId: string): Promise<string[]>;
  /** Replaces the session's tags with `tags`, in that order. */
  setTags(sessionId: string, tags: readonly string[]): Promise<void>;

  /** Every workstream, oldest first, each with its sessions in the order they joined. A deleted session leaves them. */
  listWorkstreams(): Promise<Workstream[]>;
  /** The workstream and its sessions, in the order given. */
  insertWorkstream(workstream: Workstream): Promise<void>;
  /** Returns false when the workstream does not exist. */
  updateWorkstream(id: string, patch: WorkstreamPatch): Promise<boolean>;
  /** Replaces the workstream's sessions with `sessionIds`, in that order. */
  setWorkstreamSessions(id: string, sessionIds: readonly string[]): Promise<void>;
  /** Deletes the workstream record only; its sessions are untouched. Its waits go with it. */
  deleteWorkstream(id: string): Promise<void>;

  /** Every declared wait between sessions, oldest first. A deleted session's, or workstream's, go with it. */
  listWaits(): Promise<SessionWait[]>;
  /** Records a wait; one already there for the same waiter and target is replaced. */
  putWait(wait: SessionWait): Promise<void>;
  /** Returns false when there was no such wait. */
  deleteWait(waiterId: string, targetId: string): Promise<boolean>;
  /** Deletes every wait the session is in, on either side. */
  deleteWaitsOf(sessionId: string): Promise<void>;

  /** Pinned items, in the user's order. */
  listPins(): Promise<Pin[]>;
  /** Pins an item at the end of the list; one already pinned keeps its place. */
  putPin(pin: Pin): Promise<void>;
  /** Puts the pins in this order; `order` lists every stored pin once. */
  setPinOrder(order: readonly PinRef[]): Promise<void>;
  /** Returns false when it was not pinned. */
  deletePin(kind: PinKind, id: string): Promise<boolean>;

  /** Small named values (UI state). Stored as text; the caller owns the format. */
  getSetting(key: string): Promise<string | null>;
  deleteSetting(key: string): Promise<void>;
  putSetting(key: string, value: string): Promise<void>;

  listFollowups(): Promise<FollowupEntry[]>;
  /** The sessions whose stored news should start a turn (shared/wake-owed.ts `owesWake`), without reading their conversations. */
  listWakesOwed(): Promise<string[]>;
  getDetail(sessionId: string): Promise<StoredDetail | null>;
  putDetail(sessionId: string, detail: StoredDetail): Promise<void>;

  /** The requests linked to a session, in the order they were linked. A deleted session's go with it. */
  listRequestLinks(sessionId: string): Promise<RequestLink[]>;
  /** Every session's linked requests, each session's in the order they were linked. */
  listAllRequestLinks(): Promise<SessionRequestLink[]>;
  /** Links a request; false (nothing changed) when that host and number are already linked. Throws when there is no such session. */
  insertRequestLink(sessionId: string, link: RequestLink): Promise<boolean>;
  /** Records a linked request's last-seen state; false when it is not linked or already had that state. */
  setRequestState(sessionId: string, host: HostKind, number: number, state: PullRequestState): Promise<boolean>;

  // The replica: what this computer keeps of the account's other machines (shared/machines.ts). These
  // tables are apart from `sessions`: nothing that lists, runs or interrupts a session reads them.

  /** Every other machine's session heads, oldest first. The heads are shared between callers: never change one. */
  listAccountSessions(): Promise<AccountHead[]>;
  /** One of those heads, or null. */
  getAccountSession(id: string): Promise<AccountHead | null>;
  /** Stores each head, replacing the one already there for its session. */
  putAccountSessions(heads: readonly AccountHead[]): Promise<void>;
  /** Removes these heads, each with its stored chunks. */
  deleteAccountSessions(ids: readonly string[]): Promise<void>;
  /** The stored chunks of a session with `from <= n < to`, in order. */
  listAccountDetails(sessionId: string, from: number, to: number): Promise<AccountChunk[]>;
  /** Stores each chunk, replacing the one already there at its place. */
  putAccountDetails(sessionId: string, chunks: readonly AccountChunk[]): Promise<void>;
  /** Removes the session's chunks from `from` on. */
  deleteAccountDetails(sessionId: string, from: number): Promise<void>;
  /**
   * Small named values of the replica (a machine's card, what was fetched), by key: those whose key starts with
   * `prefix`, or all of them. The caller owns the format. Name the prefix: together the values are megabytes.
   */
  listAccountRecords(prefix?: string): Promise<{ key: string; value: string }[]>;
  /** One of those values, or null. */
  getAccountRecord(key: string): Promise<string | null>;
  putAccountRecord(key: string, value: string): Promise<void>;
  deleteAccountRecord(key: string): Promise<void>;

  // Bearings (docs/designs/bearings.md, section 3, "Stored through the facade"). What is owed is never stored.

  /** A session's moments and how far it was read, or null when it was never read. */
  getMoments(sessionId: string): Promise<SessionMoments | null>;
  /** Stores a session's moments as one row, replacing what it had; false (nothing stored) when there is no such session. A deleted session's go with it. */
  putMoments(sessionId: string, record: SessionMoments): Promise<boolean>;
  /** At most `limit` sessions' moments, the session with the newest moment first. */
  listMoments(limit: number): Promise<{ sessionId: string; record: SessionMoments }[]>;
  /** Every read session's mark, without its moments. */
  listUnclassifiedSessionIds(): Promise<string[]>;
  noteReviewPost(sessionId: string, at: number): Promise<void>;
  listMomentMarks(): Promise<MomentMark[]>;
  /** The tally of what Bearings spent, from `fromDay` (`YYYY-MM-DD`) on. */
  listSpend(fromDay: string): Promise<SpendRow[]>;
  /** Stores a tally row, replacing the one with its day, kind, agent and model. */
  putSpend(row: SpendRow): Promise<void>;
  /** Deletes the tally of every day before `day`. */
  deleteSpendBefore(day: string): Promise<void>;
  /** Bearings' settings, one small record; the caller owns the format. Null when never stored. */
  getBearingsSettings(): Promise<string | null>;
  putBearingsSettings(value: string): Promise<void>;

  // What the parts an agent of the book ran came to (shared/agent-parts.ts): one row per part's session, this
  // computer's and those the account's other computers ran. Another computer's has no session here, so no foreign key.

  /** Every part held, the most recently changed first. */
  listAgentParts(): Promise<AgentPart[]>;
  getAgentPart(sessionId: string): Promise<AgentPart | null>;
  /** Stores the part, replacing the one with its session. A deleted session's part goes with it. */
  putAgentPart(part: AgentPart): Promise<void>;
  deleteAgentParts(sessionIds: readonly string[]): Promise<void>;

  // Runs, one piece of work going through a workflow (shared/workflow-run.ts): this computer's, which it alone
  // writes, and those the account's other computers run, read from them. No foreign key: another computer's stage
  // sessions are not here.

  /** Every run held, the most recently changed first. */
  listRuns(): Promise<Run[]>;
  getRun(id: string): Promise<Run | null>;
  /** Stores the run, replacing the one with its id. */
  putRun(run: Run): Promise<void>;
  deleteRuns(ids: readonly string[]): Promise<void>;

  // Arrivals at a factory (shared/arrivals.ts): this computer's, which it alone writes, and those the account's other
  // computers took, read from them.

  /** Every arrival held, the newest first. */
  listArrivals(): Promise<ArrivalRecord[]>;
  getArrival(id: string): Promise<ArrivalRecord | null>;
  /** Stores the arrival, replacing the one with its id. */
  putArrival(arrival: ArrivalRecord): Promise<void>;
  deleteArrivals(ids: readonly string[]): Promise<void>;

  // Artifacts (shared/artifacts.ts): what is said about each, and each version's content key wrapped under this
  // computer's artifacts key. Never the bytes, which are sealed files beside the database (artifacts/store.ts).

  /** Every artifact held, removed ones included, the newest first. */
  listArtifacts(): Promise<ArtifactRecord[]>;
  getArtifact(id: string): Promise<ArtifactRecord | null>;
  /** Stores the record, replacing the one with its id. */
  putArtifact(record: ArtifactRecord): Promise<void>;
  /** A version's content key, wrapped (artifacts/seal.ts), or null when this computer has none. */
  artifactKey(versionId: string): Promise<string | null>;
  putArtifactKey(artifactId: string, versionId: string, wrapped: string): Promise<void>;
  deleteArtifactKeys(versionIds: readonly string[]): Promise<void>;
  /** Where each artifact stands with Kestrel Connect (connect/link/artifacts-sync.ts), as its JSON; never a key. */
  artifactSyncStates(): Promise<{ id: string; json: string }[]>;
  putArtifactSyncState(id: string, json: string): Promise<void>;
  /** Forgets an artifact here: its record, its wrapped keys and its sync state (one read from another computer and gone there). */
  deleteArtifact(id: string): Promise<void>;

  storeCollections(factory: string): Promise<StoreCollection[]>;
  storeCollected(factory: string): Promise<StoreCollectedSummary[]>;
  storeRecords(factory: string, collection: string, query: StoreQuery): Promise<StoreRecord[]>;
  storeCount(factory: string, collection: string, query: StoreCountQuery): Promise<number>;
  /** Records in id order after `after` ('' from the start), as many as fit in `limit`: at least one while any is left. */
  storeScan(factory: string, collection: string, after: string, limit: { records: number; bytes: number }): Promise<StoreRecord[]>;
  /** Every record a collection holds, read at one moment, by its id and when it was made: a record made again under an id is another. */
  storeMade(factory: string, collection: string): Promise<Pick<StoreRecord, 'id' | 'madeAt'>[]>;
  storeRecord(factory: string, collection: string, id: string): Promise<StoreRecord | null>;
  storeUsage(factory: string, collection: string): Promise<StoreUsage>;
  putStoreRecord(factory: string, collection: string, record: StoreRecord): Promise<void>;
  deleteStoreRecords(factory: string, collection: string, id?: string): Promise<number>;
  storeItem(factory: string, collection: string, id: string): Promise<StoredStoreItem | null>;
  storeItemByRemoteId(factory: string, remoteId: string): Promise<StoredStoreItem | null>;
  deleteStoreItem(factory: string, collection: string, id: string): Promise<void>;
  pruneStoreReplica(factory: string, scan: number): Promise<void>;
  queueLiveStoreItems(factory: string): Promise<void>;
  /** Of these records, the ones still owed to the account, or whose newer version there this computer cannot read (`reason`). */
  storePendingStatus(factory: string, collection: string, ids: readonly string[]): Promise<{ id: string; reason: string | null }[]>;
  putStoreItem(item: StoredStoreItem): Promise<void>;
  pendingStoreItems(factory: string, limit: number, after?: { collection: string; id: string }): Promise<StoredStoreItem[]>;

  /**
   * Run `fn` atomically. Everything inside must use `tx`. If `fn` throws, nothing it wrote is
   * kept. Transactions and single calls on the same provider never interleave.
   */
  transaction<T>(fn: (tx: Persistence) => Promise<T>): Promise<T>;

  close(): Promise<void>;

  /** How long the server's thread was in the database since this was last asked, and its longest call by name. Asked by the stall watch only. */
  heldThread?(): DatabaseHeld;
}

/**
 * What a local, synchronous storage engine implements. `createLocalPersistence` turns one of
 * these into a `Persistence` with serialized access and transactions. A remote provider
 * implements `Persistence` directly instead.
 */
export interface LocalDriver {
  isEmpty(): boolean;
  listProjects(): Project[];
  insertProject(project: Project): void;
  insertFolder(projectId: string, folder: ProjectFolder): void;
  deleteFolder(projectId: string, folderId: string): boolean;
  setFolderOrder(projectId: string, ids: readonly string[]): void;
  setFolderPath(projectId: string, folderId: string, path: string, isGit: boolean): boolean;
  setDefaultFolder(projectId: string, folderId: string): void;
  deleteProject(id: string): boolean;
  renameProject(id: string, name: string): boolean;
  projectInstructions(projectId: string): ProjectInstructions | null;
  setProjectInstructions(projectId: string, value: ProjectInstructions | null): void;
  listProjectFiles(projectId: string): ProjectFileRow[];
  putProjectFile(projectId: string, row: ProjectFileRow): void;
  deleteProjectFile(projectId: string, id: string): boolean;
  listGroups(): Group[];
  insertGroup(group: Group): void;
  renameGroup(id: string, name: string): boolean;
  deleteGroup(id: string): void;
  setGroupProject(id: string, projectId: string | null): boolean;
  listSessions(): Session[];
  getSession(id: string): Session | null;
  insertSession(session: Session): void;
  deleteSession(id: string): boolean;
  updateSession(id: string, patch: SessionPatch): boolean;
  setSessionsGroup(ids: readonly string[], groupId: string | null, updatedAt: number): void;
  markRunningInterrupted(): number;
  importedSession(agent: Agent, sourceId: string): Session | null;
  listAgentSessionIds(): string[];
  rememberAgentSessionId(id: string): void;
  listLinks(): Link[];
  deleteLink(id: string): void;
  insertLink(link: Link): void;
  listTags(): TagRow[];
  tagsOf(sessionId: string): string[];
  setTags(sessionId: string, tags: readonly string[]): void;
  listWorkstreams(): Workstream[];
  insertWorkstream(workstream: Workstream): void;
  updateWorkstream(id: string, patch: WorkstreamPatch): boolean;
  setWorkstreamSessions(id: string, sessionIds: readonly string[]): void;
  deleteWorkstream(id: string): void;
  listWaits(): SessionWait[];
  putWait(wait: SessionWait): void;
  deleteWait(waiterId: string, targetId: string): boolean;
  deleteWaitsOf(sessionId: string): void;
  listPins(): Pin[];
  putPin(pin: Pin): void;
  setPinOrder(order: readonly PinRef[]): void;
  deletePin(kind: PinKind, id: string): boolean;
  getSetting(key: string): string | null;
  deleteSetting(key: string): void;
  putSetting(key: string, value: string): void;
  listFollowups(): FollowupEntry[];
  listWakesOwed(): string[];
  getDetail(sessionId: string): StoredDetail | null;
  putDetail(sessionId: string, detail: StoredDetail): void;
  listRequestLinks(sessionId: string): RequestLink[];
  listAllRequestLinks(): SessionRequestLink[];
  insertRequestLink(sessionId: string, link: RequestLink): boolean;
  setRequestState(sessionId: string, host: HostKind, number: number, state: PullRequestState): boolean;
  listAccountSessions(): AccountHead[];
  getAccountSession(id: string): AccountHead | null;
  putAccountSessions(heads: readonly AccountHead[]): void;
  deleteAccountSessions(ids: readonly string[]): void;
  listAccountDetails(sessionId: string, from: number, to: number): AccountChunk[];
  putAccountDetails(sessionId: string, chunks: readonly AccountChunk[]): void;
  deleteAccountDetails(sessionId: string, from: number): void;
  listAccountRecords(prefix?: string): { key: string; value: string }[];
  getAccountRecord(key: string): string | null;
  putAccountRecord(key: string, value: string): void;
  deleteAccountRecord(key: string): void;
  getMoments(sessionId: string): SessionMoments | null;
  putMoments(sessionId: string, record: SessionMoments): boolean;
  listMoments(limit: number): { sessionId: string; record: SessionMoments }[];
  listUnclassifiedSessionIds(): string[];
  noteReviewPost(sessionId: string, at: number): void;
  listMomentMarks(): MomentMark[];
  listSpend(fromDay: string): SpendRow[];
  putSpend(row: SpendRow): void;
  deleteSpendBefore(day: string): void;
  getBearingsSettings(): string | null;
  putBearingsSettings(value: string): void;
  listAgentParts(): AgentPart[];
  getAgentPart(sessionId: string): AgentPart | null;
  putAgentPart(part: AgentPart): void;
  deleteAgentParts(sessionIds: readonly string[]): void;
  listRuns(): Run[];
  getRun(id: string): Run | null;
  putRun(run: Run): void;
  deleteRuns(ids: readonly string[]): void;
  listArrivals(): ArrivalRecord[];
  getArrival(id: string): ArrivalRecord | null;
  putArrival(arrival: ArrivalRecord): void;
  deleteArrivals(ids: readonly string[]): void;

  listArtifacts(): ArtifactRecord[];
  getArtifact(id: string): ArtifactRecord | null;
  putArtifact(record: ArtifactRecord): void;
  artifactKey(versionId: string): string | null;
  putArtifactKey(artifactId: string, versionId: string, wrapped: string): void;
  deleteArtifactKeys(versionIds: readonly string[]): void;
  artifactSyncStates(): { id: string; json: string }[];
  putArtifactSyncState(id: string, json: string): void;
  deleteArtifact(id: string): void;
  storeCollections(factory: string): StoreCollection[];
  storeCollected(factory: string): StoreCollectedSummary[];
  storeRecords(factory: string, collection: string, query: StoreQuery): StoreRecord[];
  storeCount(factory: string, collection: string, query: StoreCountQuery): number;
  storeScan(factory: string, collection: string, after: string, limit: { records: number; bytes: number }): StoreRecord[];
  storeMade(factory: string, collection: string): Pick<StoreRecord, 'id' | 'madeAt'>[];
  storeRecord(factory: string, collection: string, id: string): StoreRecord | null;
  storeUsage(factory: string, collection: string): StoreUsage;
  putStoreRecord(factory: string, collection: string, record: StoreRecord): void;
  deleteStoreRecords(factory: string, collection: string, id?: string): number;
  storeItem(factory: string, collection: string, id: string): StoredStoreItem | null;
  storeItemByRemoteId(factory: string, remoteId: string): StoredStoreItem | null;
  deleteStoreItem(factory: string, collection: string, id: string): void;
  pruneStoreReplica(factory: string, scan: number): void;
  queueLiveStoreItems(factory: string): void;
  storePendingStatus(factory: string, collection: string, ids: readonly string[]): { id: string; reason: string | null }[];
  putStoreItem(item: StoredStoreItem): void;
  pendingStoreItems(factory: string, limit: number, after?: { collection: string; id: string }): StoredStoreItem[];
  begin(): void;
  commit(): void;
  rollback(): void;
  close(): void | Promise<void>;
  /** Runs one call outside a transaction so that it leaves nothing behind when it throws. Absent: a call never throws halfway. */
  whole?<T>(call: () => T): T;
  /** Whether a call or `begin` was refused only because someone else is writing: it did nothing, and may be made again. */
  refusedForNow?(error: unknown): boolean;
  /** Called once, before anything else: how the driver has a moment in which no call or transaction runs, and the next ones wait. */
  useQueue?(alone: <T>(work: () => Promise<T>) => Promise<T>): void;
}
