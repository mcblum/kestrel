import { FactoryStoreSync } from './factory-store-sync.ts';
import { linkPageOrigin } from '@kestrel/agent-contract/artifacts';
import { ArtifactsSync, membershipName } from './artifacts-sync.ts';
import { HeldObjects, type BytesCall } from './held-objects.ts';
import { HeldLinks } from './held-links.ts';
import { keptOffWords } from '@kestrel/artifacts';
import type { ArtifactScope } from '@kestrel/agent-contract/artifacts';
import type { AccountFactory } from '@kestrel/agent-contract/factories';
import { factoryStoreSharing, factoryStays } from '@kestrel/agent-contract/factories';
import type { ClaimAnswer, ClaimRefused } from '../../shared/job-step.ts';
import { claimFollowupRun, followupRunHolder, JobExpectations } from './job-expectations.ts';
import { JobsSync, keptJobProjects } from './jobs-sync.ts';
import { AgentsSync } from './agents-sync.ts';
import { CleanupSync, type CleanupSource } from './cleanup-sync.ts';
import { SettingsSync, type SettingsSource } from './settings-sync.ts';
import { McpSync, type McpSource } from './mcp-sync.ts';
import { ArtifactFoldersSync } from './artifact-folders-sync.ts';
// Kestrel Connect on the desktop: the sign-in, this computer's device identity, the one switch, and
// the relay link. It owns `ConnectView` (shared/connect.ts), pushes it whole on every change, and
// dials nothing while the switch is off or nobody is signed in (design doc kestrel-connect.md, 8-9).
import { CONNECT_OFF, CONNECT_SIGN_IN, deviceKindFor, deviceNameOf, isComputerKind, recoveryWordsRefusal, type ConnectAccount, type ConnectDevice, type ConnectHeld, type ConnectLink, type ConnectView, type DeviceKind, NO_PUSH } from '@kestrel/agent-contract/connect';
import type { Envelope } from '@kestrel/agent-contract/connect';
import { newIdentity, publicIdentity } from '../keys.ts';
import { DeskChannel } from './channel.ts';
import { CALL_TIMEOUT_MS, routeFrame, type DeskCaller } from './caller.ts';
import { remoteCalls, type RemoteSessions } from './remote-sessions.ts';
import { AccountJoin } from './join.ts';
import { runnerField, runnerValue, type FollowupRunner } from '../../shared/account-followups.ts';
import { asJoinRequest, JoinApi, type ServiceDevice } from './join-api.ts';
import { MachineStatuses, sealStatus, StatusPushThrottle } from './machine-status.ts';
import { LoadSampler } from '../../machine-load/sampler.ts';
import { DEFAULT_STATUS_MS, isLive, LIVE_BEATS, type MachineLoad, type MachineStatus } from '@kestrel/agent-contract/connect';
import { takesWorkOf } from '@kestrel/agent-contract/delegation';
import { Refused, type ByHand } from '@kestrel/agent-contract/core';
import { byHandField, byHandValue } from '../../shared/followup-plan-fields.ts';
import type { SettingStore } from '../../suggestions/prefs.ts';
import { SignInEnded, type AuthorizationRequest, type DeviceAuthorization, type IdentityProvider } from './identity.ts';
import { pollDeviceGrant, promptOf, type DeviceSignInPrompt } from './device-sign-in.ts';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { listenForCallback, type LoopbackCallback } from './loopback.ts';
import { DIAL_FRESH_FOR_MS, RelayLink } from './relay-link.ts';
import { HookLink } from './hooks.ts';
import { ServiceRefusal, type ConnectService, type ServiceMethod } from './service.ts';
import { BusyGate } from './busy.ts';
import { RecordReads } from './record-reads.ts';
import { WrittenPlaintext } from './written-plaintext.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { HeldApi, type BatchWritesMemo, type ServiceCall } from './held-api.ts';
import { PushApi } from './push-api.ts';
import { PushNotices, type PushSource } from './push.ts';
import { DEFAULT_HELD_PREFS, NO_PROJECT, HeldConversations, type HeldPrefs, type HeldSource } from './held.ts';
import type { QueueStore } from './held-queue.ts';
import { accountId } from './desktop-accounts.ts';
import type { AccountSharing, StoredDevice, StoredTokens, Vault, VaultData } from './vault.ts';
import { RemoteStarts } from '../../remote-starts/prefs.ts';
import type { SetupPermissions } from '@kestrel/agent-contract/connect';
import { SetupRecords } from './setup-records.ts';
import { NO_ACCOUNT_COMPUTERS, type AccountComputers, type PublishedGit } from '@kestrel/agent-contract/computers';
import type { DeskOps } from '../dispatcher.ts';
import { copyValues, type CopyDeps, type CopyReport } from '../../setup-values/copy.ts';
import { readValues, sourceText, type ValueSources } from '../../setup-values/read.ts';
import { ValueRequests } from '../../setup-values/requests.ts';
import { VaultSync } from '../../kestrel-vault/sync.ts';
import type { DiscoveredServer } from '@kestrel/agent-contract/connect';
import { ReplicaSync } from './replica-sync.ts';
import { ResealRunner } from './reseal-runner.ts';
import type { AccountReplica } from '../../account-replica.ts';
import type { AccountProjects } from '../../account-projects.ts';
import { ProjectSync, ProjectUploader } from './project-sync.ts';
import { HeldProjectFiles } from './project-files-held.ts';
import { SeenSync, type SeenSource } from './seen-sync.ts';
import { FollowupsSync, type FollowupsSource } from './followups-sync.ts';
import { ScopesSync, type ScopesSource } from './scopes-sync.ts';
import { BearingsAcross, type BearingsAcrossSource } from './bearings-sync.ts';
import { HeldFeed, NOTICE_FEEDS, type NoticeFeed, type NoticePlan } from './held-feed.ts';
import { ArrangementSync, type ArrangementSource } from './arrangement-sync.ts';
import { OffersSync, type OffersSyncDeps } from './offers-sync.ts';
import type { AccountOffers } from '../../account-offers.ts';
import type { OffersSource } from '../../remote-starts/offers.ts';
import type { SetupRecord } from '@kestrel/agent-contract/connect';
import { setupListOf, type SetupChecks, type SetupList } from '@kestrel/setup';
import { SetupSteps, type Execute } from '../../setup-actions/steps.ts';
import type { SetupFileRecord } from '../../shared/setup-files.ts';
import { Runner } from '../../background/runner.ts';
import { Inflight } from '../../background/inflight.ts';
import { Background } from '../../background/registry.ts';

/** A failed withdrawal of the set-up records is tried again this long after, doubling to at most the second. */
export const WITHDRAW_RETRY_MS = 30_000;
export const WITHDRAW_RETRY_MAX_MS = 15 * 60_000;

/** The setting the lines of this computer's published set-up file records are kept under: a JSON array of line names. */
export const SETUP_PUBLISHED_KEY = 'connect-setup-published';
function linesOf(json: string | null): string[] {
  try {
    const raw: unknown = json === null ? [] : JSON.parse(json);
    return Array.isArray(raw) ? raw.filter((line): line is string => typeof line === 'string') : [];
  } catch {
    return [];
  }
}

export const CONNECT_PREFS_KEY = 'kestrel-connect';
/** The name the user gave this computer, kept here whether or not Connect is on: `{ name, unsent }`. */
export const COMPUTER_NAME_KEY = 'connect.computerName';
/** An access token this close to expiry is renewed before use. */
const FRESH_FOR_MS = 60_000;

export interface ConnectDeps {
  vault: Vault;
  secretSync?: Pick<ConstructorParameters<typeof VaultSync>[0], 'store' | 'projects'>;
  claimAccount?: (id: string) => void;
  setupRequired?: boolean;
  identity: IdentityProvider;
  service: ConnectService;
  settings: SettingStore;
  remoteStarts?: RemoteStarts;
  /** The host name, the name when the user gave none. */
  computerName: string;
  /** Why Connect cannot be used in this copy (sample data), or null. */
  unavailable?: string | null;
  /** Which kind of server this is (`hostKind`): how it signs in and what it registers as (`CONNECT_SIGN_IN`). Default: the app. */
  kind?: KestrelKind;
  listen?: typeof listenForCallback;
  /** Makes the dispatcher for this computer's device id (connect/dispatcher.ts); none in tests of the link alone. `desk`: the desk-only operations' part. */
  dispatch?: (deviceId: string, send: (frame: Envelope) => void, desk: DeskOps) => Dispatch;
  /** "your Mac", in what a phone is told. */
  here?: string;
  /** Held conversations: what they are read from, and where the upload queue is kept. None in tests of the link alone. */
  held?: { source: HeldSource; queue: QueueStore };
  /** Push notifications: what the rule reads. None in tests of the link alone. */
  push?: { source: PushSource };
  /** Set-up records (onboarding.md): how this machine is read, given the projects kept off. None in tests of the link alone. */
  setup?: {
    inventory(desk: { id: string; name: string }, keptOff: readonly string[]): Promise<SetupRecord>;
    checks: SetupChecks;
    sample?: () => SetupList;
    preview?: (name: string) => Promise<SetupList>;
    execute?: Execute;
    fileRecords?(): readonly SetupFileRecord[];
    /** Reads what the checks answer from Kestrel itself (its MCP servers) before the list is built. */
    refresh?(): Promise<void>;
    /** Where this computer's values are read for another computer, on its person's Allow (onboarding.md 19.5); none: it answers no copy. */
    values?: Omit<ValueSources, 'mcpServers'> & { mcpServers(keptOff: readonly string[]): DiscoveredServer[] | Promise<DiscoveredServer[]>; /** Tests make the two minutes short. */ requestTtlMs?: number };
    /** Kestrel's own MCP list, where copied values are written (setup-values/copy.ts). */
    mcp?: CopyDeps['mcp'];
  };
  /** Where the other computers' sessions are kept (account-replica.ts). None in tests of the link alone. */
  replica?: AccountReplica;
  /** Where the other computers' projects are kept (account-projects.ts); with it, this computer writes its own. */
  projects?: AccountProjects;
  /** Kestrel's data folder, where other computers' held project files are read into (project-files-held.ts); with `projects`. */
  dataDir?: string;
  /** What was seen (seen.ts); with it, this computer's marks are one record of the account's (seen-sync.ts). */
  seen?: SeenSource;
  /** The arrangement (arrangement-store.ts) and the pins; with them, this computer's arrangement is one record of the account's (arrangement-sync.ts). */
  arrangement?: ArrangementSource;
  /** The followups (followups/book.ts); with them, this computer's followups are one record of the account's (followups-sync.ts). */
  followups?: FollowupsSource;
  /** The Scopes of Work (scope-of-work/book.ts); with them, this computer's scopes are one record of the account's (scopes-sync.ts). */
  scopes?: ScopesSource;
  jobs?: import('../../workspace.ts').Workspace;
  /** The agents' book (agent-book/book.ts); with it, this computer's agents are one record of the account's (agents-sync.ts). */
  agents?: import('../../workspace.ts').Workspace;
  factoryStores?: {
    workspace: import('../../workspace.ts').Workspace;
    on(): boolean;
    factories(): Promise<readonly AccountFactory[]>;
    watch(listener: () => void): () => void;
  };
  /**
   * Kestrel Artifacts (artifacts/store.ts); with them, artifacts are the account's (artifacts-sync.ts). `projects`: the
   * account's projects as an artifact's scope names them, with their ids here (kestrel-vault/projects.ts).
   */
  artifacts?: {
    store: import('../../artifacts/store.ts').ArtifactStore;
    settings: { getSetting(key: string): Promise<string | null>; putSetting(key: string, value: string): Promise<void> };
    workspace: import('../../workspace.ts').Workspace;
    projects(): Promise<readonly { id: string; localId?: string }[]>;
    factories(): Promise<readonly AccountFactory[]>;
    /** What to fetch ahead whatever its size (artifacts-sync.ts `wanted`). */
    wanted?(): Promise<readonly { record: import('@kestrel/agent-contract/artifacts').ArtifactRecord; version: import('@kestrel/agent-contract/artifacts').ArtifactVersion }[]>;
  };
  /** What Kestrel cleans up by itself (cleanup/book.ts); with it, the clean-up settings are the account's (cleanup-sync.ts). */
  cleanup?: CleanupSource;
  /** How Kestrel behaves (settings/book.ts); with it, those settings are the account's (settings-sync.ts). */
  accountSettings?: SettingsSource;
  /** The account's MCP servers (mcp-servers/account-book.ts); with it, they are shared (mcp-sync.ts). */
  mcpServers?: McpSource;
  /** Bearings' book and moments (bearings/book.ts, moments-store.ts); with them, Bearings is the account's (bearings-sync.ts). */
  bearings?: BearingsAcrossSource;
  /** What this computer offers for a new session, where the other computers' records are kept, and what tells of a change (offers-sync.ts). */
  offers?: { source: OffersSource; store: AccountOffers; watch: OffersSyncDeps['watch'] };
  /** How long a call to another computer waits for its answer (caller.ts); tests make it short. */
  callTimeoutMs?: number;
  /**
   * How long record reads are gathered into one request (record-reads.ts): `RECORD_READS_WINDOW_MS` in the app; left
   * out, only what is asked in the same turn goes together.
   */
  recordReadWindowMs?: number;
  /**
   * How long marks of what was seen settle, and the least time between two writes of one session's mark
   * (seen-sync.ts): `SEEN_SETTLE_MS` in the app; left out, no wait, as tests drive the passes themselves.
   */
  seenSettleMs?: number;
  /**
   * How long another computer's session must go without its head changing before its conversation is read unasked
   * (replica-sync.ts): `SETTLED_MS` in the app; left out, at once.
   */
  replicaSettledMs?: number;
  /** At most how often the records only a phone reads are written (held.ts): `PHONE_RECORDS_MS` in the app; left out, whenever they change. */
  phoneRecordsMs?: number;
  /** How long after a failed withdrawal of the set-up records the first retry is made; tests make it short. */
  withdrawRetryMs?: number;
  /** How long a desk-only request waits for the account key to open before its asker is told why (`confirmKind`); tests make it short. */
  confirmKindMs?: number;
  now?(): number;
  random?(): number;
  /** Measures this computer's load for its status beat; the real system's when absent. */
  loadSampler?: { sample(): Promise<MachineLoad | null> };
  /** The server's background registry (workspace.background), which the syncs register with; one of its own when absent. */
  background?: Background;
  projectIds?(): Promise<readonly string[]>;
  onProjectsChange?(listener: () => void): () => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What of the dispatcher the module uses. */
export interface Dispatch {
  receive(frame: unknown): Promise<unknown>;
  forget(device: string): void;
  close(): void;
}

/** The switch and the held-conversation choices, as the settings store keeps them (read back by `prefsOf`). */
export const connectPrefsJson = (enabled: boolean, held: HeldPrefs = DEFAULT_HELD_PREFS): string => JSON.stringify({ enabled, keptOff: held.keptOff, attachments: held.attachments });

/** The switch and the held-conversation choices, as kept in the settings store. */
function prefsOf(raw: string | null): { enabled: boolean; held: HeldPrefs } {
  try {
    const value = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const keptOff = Array.isArray(value.keptOff) ? value.keptOff.filter((p): p is string => typeof p === 'string') : [];
    return { enabled: value.enabled === true, held: { keptOff, attachments: value.attachments === true } };
  } catch {
    return { enabled: false, held: DEFAULT_HELD_PREFS };
  }
}

/**
 * Why a device of the keyring this computer last accepted is refused a desk-only operation while the account key here
 * is not open: never a phone's words to a computer of the account.
 */
export const unconfirmedComputer = (here: string, why: string): string =>
  `${here} has not opened your account key${why}, so it cannot confirm the asking device is one of your computers. Try again in a moment; if it keeps happening, restart Kestrel on ${here}.`;

/** How long a desk-only request waits for the key to open: half the shortest wait an asker gives a request. */
const CONFIRM_KIND_MS = Math.floor(CALL_TIMEOUT_MS / 2);

/** Strictly one of the kinds (never a default): what the protected store kept of a keyring device's kind. */
const isDeviceKind = (value: unknown): value is DeviceKind => value === 'desktop' || value === 'phone' || value === 'node';

function trustOf(raw: unknown): KeysTrust | null {
  const t = (typeof raw === 'object' && raw !== null ? raw : null) as Partial<KeysTrust> | null;
  if (!t || typeof t.generation !== 'number' || !Array.isArray(t.devices)) return null;
  const devices = t.devices.filter((d) => typeof d?.id === 'string' && typeof d.signing === 'string').map((d) => ({
    id: d.id, signing: d.signing,
    ...(isDeviceKind(d.kind) ? { kind: d.kind } : {}),
    ...(typeof d.name === 'string' ? { name: d.name } : {}),
  }));
  return { generation: t.generation, devices, wordsPending: t.wordsPending === true, changedBecause: Array.isArray(t.changedBecause) ? t.changedBecause.filter((n): n is string => typeof n === 'string') : null };
}

/** The name the user gave this computer, and whether the service still has to be told it. */
interface GivenName {
  name: string | null;
  unsent: boolean;
}

function givenOf(raw: string | null): GivenName {
  try {
    const value = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    return { name: typeof value.name === 'string' && value.name ? value.name : null, unsent: value.unsent === true };
  } catch {
    return { name: null, unsent: false };
  }
}

/** The text of a name that cannot be one, as a refusal. */
function nameOrRefuse(text: string): string | null {
  try {
    return deviceNameOf(text);
  } catch (error) {
    throw new Refused(message(error));
  }
}

const NO_HELD: ConnectHeld = { ...DEFAULT_HELD_PREFS, problem: null, usage: null, lastUploadAt: null, toSend: 0 };

const ATTENTION_LEASE_REFRESH_MS = 30_000;





/** The readers of the held lists' change feeds, by the name each asks the feed under (held-feed.ts). */
type HeldReader = 'seen' | 'arrangement' | 'followups' | 'scopes' | 'jobs' | 'agents' | 'factoryStores' | 'artifacts' | 'artifactFolders' | 'cleanup' | 'settings' | 'mcp' | 'bearings' | 'offers' | 'replica' | 'projects';

export class KestrelConnect {
  /** What the `changed` notices on this connection carried, served to the readers in place of their feed reads. */
  private readonly feed = new HeldFeed();
  /** Whether the service has the batch write route, kept across passes (each makes its own `HeldApi`). */
  private readonly batchWrites: BatchWritesMemo = { unsupportedUntil: 0 };
  /** What this computer last wrote to each record, as a plaintext digest, so an unchanged write is skipped (written-plaintext.ts). */
  private readonly writtenPlaintext = new WrittenPlaintext();
  /** Every reader's record reads, batched and shared, for the life of this connection's account (record-reads.ts). */
  private readonly recordReads: RecordReads;

  readonly secretSync: VaultSync | null;
  /** Where its background passes register (background/registry.ts): the server's, or one of its own. */
  readonly background: Background;
  /** What its listeners set going (a frame, the link coming up), tracked so a test can wait it out. */
  private readonly inflight: Inflight;
  private data: VaultData = { tokens: null, device: null };
  private switching = false;
  /** Ends every call to the service made for the account signed in now, when that account changes (`changeAccount`). */
  private accountCalls = new AbortController();
  /** While the service answers busy (429), every call to it waits here (busy.ts); one for the life of this connection. */
  private readonly busy: BusyGate;
  private blocked = false;
  private switchingView: ConnectView | null = null;
  private readonly accountRequests = new Set<Promise<unknown>>();
  private accountError: string | null = null;
  private signInStarting = false;
  private generation = 0;
  private viewRevision = 0;
  private vaultRevision = 0;
  private readonly attention: Runner<boolean>;
  /** Takes this computer's published set-up records down once configuration sync is off (`withdrawSetupRecord`). */
  private readonly withdrawal: Runner;
  /** Held records sealed under an older account key go under the current one. */
  private readonly resealing: ResealRunner;
  private withdrawFailures = 0;
  private attentionStarted = false;
  private attentionWriting: Promise<void> | undefined;
  private attentionPublished: { device: string; active: boolean; at: number } | null = null;
  private enabled = false;
  private sharing: AccountSharing = DEFAULT_HELD_PREFS;
  private projectIds: readonly string[] = [];
  private unwatchProjects: (() => void) | undefined;
  private sharingRevision = 0;
  private readonly serviceWrites = new Set<Promise<unknown>>();

  private get heldPrefs(): HeldPrefs {
    return { keptOff: this.keptOff(), attachments: this.sharing.attachments };
  }
  private given: GivenName = { name: null, unsent: false };
  /** Why the service has not taken this computer's name yet, or null. */
  private nameProblem: string | null = null;
  private account: ConnectAccount = { state: 'signed-out', reason: null };
  private signInUnderWay: { callback: LoopbackCallback; request: AuthorizationRequest } | null = null;
  /** A worker node's sign-in by a device authorization grant, while it is polled. */
  private deviceSignIn: { request: DeviceAuthorization; abort: AbortController } | null = null;
  /** This computer was removed from the account by another device: nothing is dialled until it joins again. */
  private removedFromAccount = false;
  private readonly kind: KestrelKind;
  /** Why the recovery words may not be shown or typed here (a worker node), or null. */
  private readonly wordsRefusal: string | null;
  private refreshing: Promise<StoredTokens> | null = null;
  private expiry: Promise<void> | null = null;
  private registering: Promise<string> | null = null;
  private readonly listeners = new Set<(view: ConnectView) => void>();
  private writes: Promise<unknown> = Promise.resolve();
  private dispatcher: { deviceId: string; dispatch: Dispatch } | null = null;
  /** The account's devices, read from the service while connected. */
  private accountDevices: ServiceDevice[] = [];
  /** Whether the account's device list was read since this start (or sign-in): until then an empty list says nothing. */
  private devicesRead = false;
  /** Devices removed here: refused at once, before the keyring is rotated without them. */
  private get removedHere(): ReadonlySet<string> {
    return new Set(this.data.removed);
  }
  /** The account's computers' latest status beats, held live from the service's pushes (machine-status.ts). */
  readonly statuses: MachineStatuses;
  /** Status changes reach the windows at most once per beat. */
  private readonly statusPush: StatusPushThrottle;
  private sampler: { sample(): Promise<MachineLoad | null> } | null = null;
  /** This computer's own last measured load and when, as it sent it: its row in the view, which the service does not push back. */
  private ownStatus: { load: MachineLoad; at: number } | null = null;
  readonly link: RelayLink;
  readonly channel: DeskChannel;
  /** This computer calling another of the account (caller.ts), and the conversations it reads and watches there. */
  readonly caller: DeskCaller;
  readonly remote: RemoteSessions;
  readonly keys: AccountKeys;
  readonly join: AccountJoin;
  readonly held: HeldConversations | null;
  readonly push: PushNotices | null;
  readonly setup: SetupRecords | null;
  /** Set up this computer's dismissals and runs (setup-actions/); only with set-up records. */
  readonly steps: SetupSteps | null;
  /** Other computers' requests for a set-up step's values, waiting on the person here (onboarding.md section 19). */
  readonly values: ValueRequests | null;
  private copyCount = 0;
  /** Reads the account's other computers into the replica. */
  readonly replica: ReplicaSync | null;
  /** Reads the account's other computers' projects into the replica (project-sync.ts). */
  readonly projects: ProjectSync | null;
  /** Reads the other computers' held project files on demand (project-files-held.ts). */
  readonly projectFiles: HeldProjectFiles | null;
  /** Shares what was seen with the account's other computers (seen-sync.ts). */
  readonly seen: SeenSync | null;
  /** Shares the arrangement, pins included, with the account's other computers (arrangement-sync.ts). */
  readonly arrangement: ArrangementSync | null;
  /** Shares the followups with the account's other computers (followups-sync.ts). */
  readonly followups: FollowupsSync | null;
  /** Shares the Scopes of Work with the account's other computers (scopes-sync.ts). */
  readonly scopes: ScopesSync | null;
  readonly jobs: JobsSync | null;
  /** Shares the agents and the roles the user added with the account's other computers (agents-sync.ts). */
  readonly agents: AgentsSync | null;
  private readonly factoryStores: FactoryStoreSync | null;
  /** Shares Kestrel Artifacts with the account's other computers (artifacts-sync.ts). */
  readonly artifacts: ArtifactsSync | null;
  /** Shares the Artifacts folders made by hand (artifact-folders-sync.ts). */
  readonly artifactFolders: ArtifactFoldersSync | null;
  private readonly stopFactoryStoresWatch?: () => void;
  readonly cleanup: CleanupSync | null;
  readonly settingsSync: SettingsSync | null;
  /** Shares the MCP servers with the account's other computers (mcp-sync.ts). */
  readonly mcpSync: McpSync | null;
  /** Goes up with every change of the MCP servers, so a window reads its list again. */
  private mcpRevision = 0;
  private readonly stopMcpWatch?: () => void;
  /** Shares Bearings with the account's other computers (bearings-sync.ts). */
  readonly bearings: BearingsAcross | null;
  /** Shares what this computer offers for a new session, and reads the other computers' (offers-sync.ts). */
  readonly offers: OffersSync | null;

  private readonly remoteStarts: RemoteStarts;
  private stopRemoteStartsWatch?: () => void;
  private allowJobs = true;
  private finishingSetup = false;
  private permissionWrites: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ConnectDeps) {
    this.recordReads = new RecordReads(deps.recordReadWindowMs ?? 0);
    this.busy = new BusyGate({ now: () => deps.now?.() ?? Date.now(), random: () => deps.random?.() ?? Math.random() });
    this.remoteStarts = deps.remoteStarts ?? new RemoteStarts({ settings: deps.settings });
    this.background = deps.background ?? new Background();
    this.inflight = new Inflight('connect', this.background);
    this.attention = new Runner<boolean>({
      name: 'connect-attention',
      failure: 'could not check account attention',
      registry: this.background,
      merge: (earlier, later) => earlier || later,
      pass: (read) => this.checkAttention(read),
    });
    this.withdrawal = new Runner({
      name: 'connect-setup-withdraw',
      failure: 'could not withdraw this computer’s set-up record',
      registry: this.background,
      pass: () => this.withdrawPass(),
      onError: (error) => this.withdrawFailed(error),
    });
    this.resealing = new ResealRunner({
      up: () => this.link.link.state === 'connected' && this.isSetupFinished(),
      sync: () => this.keys.sync(),
      reseal: (goOn) => this.keys.reseal(goOn),
      registry: this.background,
    });
    this.kind = deps.kind ?? 'app';
    this.wordsRefusal = recoveryWordsRefusal(this.kind);
    const kind = deviceKindFor(this.kind);
    this.keys = new AccountKeys({
      api: () => this.api(),
      maintain: () => this.isSetupFinished(),
      me: () => {
        const device = this.data.device;
        return device && device.subject === this.data.tokens?.subject ? { id: device.id, name: this.name(), kind, identity: device } : null;
      },
      wordsRefusal: this.wordsRefusal,
      trust: () => trustOf(this.data.keys),
      // A removal is done with once the trusted keyring no longer lists the device: that alone keeps it out.
      saveTrust: (next) => this.save({ ...this.data, keys: next, removed: this.data.removed?.filter((id) => next.devices.some((d) => d.id === id)) }),
      changed: () => this.changed(),
      now: deps.now,
      // Asked anew each time: the service may have changed since this app started.
      versionsNeverReused: async () => (await deps.service.config(true)).versionsNeverReused === true,
    });
    this.held = deps.held
      ? new HeldConversations({
          registry: this.background,
          source: deps.held.source,
          queue: deps.held.queue,
          api: () => (this.link.link.state === 'connected' ? this.api() : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          resync: () => this.keys.sync(),
          desk: () => {
            const device = this.data.device;
            return device && device.subject === this.data.tokens?.subject ? { id: device.id, name: this.name() } : null;
          },
          prefs: (projectIds) => ({ ...this.heldPrefs, keptOff: this.keptOff(projectIds) }),
          changed: () => this.changed(),
          here: deps.here ?? 'this computer',
          now: deps.now,
          ...(deps.phoneRecordsMs !== undefined ? { phoneMs: deps.phoneRecordsMs } : {}),
          ...(deps.projects ? { projects: new ProjectUploader() } : {}),
        })
      : null;
    this.push = deps.push
      ? new PushNotices({
          registry: this.background,
          source: deps.push.source,
          api: () => (this.link.link.state === 'connected' ? new PushApi(this.call()) : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => {
            const device = this.data.device;
            return device && device.subject === this.data.tokens?.subject ? { id: device.id, name: this.name() } : null;
          },
          changed: () => this.changed(),
          now: deps.now,
        })
      : null;
    const setup = deps.setup;
    this.setup = setup
      ? new SetupRecords({
          api: () => (this.link.link.state === 'connected' ? this.api() : null),
          key: () => this.isSetupFinished() && this.data.syncSettings !== false ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => {
            const device = this.data.device;
            // The name the user gave this computer, as every other screen calls it.
            return device && device.subject === this.data.tokens?.subject ? { id: device.id, name: this.name() } : null;
          },
          notify: () => this.data.syncSettings === true,
          published: {
            // A store that cannot be read is an error, never "nothing published": the withdrawal waits for it.
            read: async () => linesOf(await this.deps.settings.getSetting(SETUP_PUBLISHED_KEY)),
            write: (lines) => this.deps.settings.putSetting(SETUP_PUBLISHED_KEY, JSON.stringify(lines)),
          },
          inventory: (desk) => this.currentKeptOff().then((off) => setup.inventory(desk, off)),
          ...(setup.fileRecords ? { fileRecords: setup.fileRecords } : {}),
        })
      : null;
    this.steps = setup ? new SetupSteps({ list: () => this.setupList(), settings: deps.settings, execute: setup.execute, files: (line, from) => this.setup!.files(line, from), now: deps.now }) : null;
    const sources = setup?.values;
    this.values = sources
      ? new ValueRequests({
          ownRecord: () => (this.setup ? this.setup.write() : Promise.reject(new Error('no set-up records'))),
          device: (id) => (this.removedHere.has(id) ? null : this.keys.device(id)),
          read: (line, names, own) => readValues({ ...sources, mcpServers: async () => sources.mcpServers(await this.currentKeptOff()) }, line, names, own),
          source: sourceText,
          settings: deps.settings,
          here: () => this.name(),
          now: deps.now,
          ...(sources.requestTtlMs ? { ttlMs: sources.requestTtlMs } : {}),
        })
      : null;
    // The account's computers, desktops and worker nodes alike (W2): whose sessions, projects, offers and seen marks are read.
    const machines = () => this.trustedComputers();
    this.seen = deps.seen
      ? new SeenSync({
          registry: this.background,
          source: deps.seen,
          api: () => (this.link.link.state === 'connected' ? this.api('seen') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          settleMs: deps.seenSettleMs ?? 0,
          now: deps.now,
        })
      : null;
    this.arrangement = deps.arrangement
      ? new ArrangementSync({
          registry: this.background,
          source: deps.arrangement,
          api: () => (this.link.link.state === 'connected' ? this.api('arrangement') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.followups = deps.followups
      ? new FollowupsSync({
          registry: this.background,
          source: deps.followups,
          api: () => (this.link.link.state === 'connected' ? this.api('followups') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.scopes = deps.scopes
      ? new ScopesSync({
          registry: this.background,
          source: deps.scopes,
          api: () => (this.link.link.state === 'connected' ? this.api('scopes') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.jobs = deps.jobs
      ? new JobsSync({
          registry: this.background,
          source: deps.jobs,
          api: () => (this.link.link.state === 'connected' ? this.api('jobs') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.agents = deps.agents
      ? new AgentsSync({
          registry: this.background,
          source: deps.agents,
          api: () => (this.link.link.state === 'connected' ? this.api('agents') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.cleanup = deps.cleanup
      ? new CleanupSync({
          registry: this.background,
          source: deps.cleanup,
          api: () => (this.link.link.state === 'connected' ? this.api('cleanup') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.settingsSync = deps.accountSettings
      ? new SettingsSync({
          registry: this.background,
          source: deps.accountSettings,
          api: () => (this.link.link.state === 'connected' ? this.api('settings') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.mcpSync = deps.mcpServers
      ? new McpSync({
          registry: this.background,
          source: deps.mcpServers,
          api: () => (this.link.link.state === 'connected' ? this.api('mcp') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.stopMcpWatch = deps.mcpServers?.onChange(() => { this.mcpRevision++; this.changed(); });
    this.factoryStores = deps.factoryStores ? new FactoryStoreSync({
      registry: this.background,
      store: deps.factoryStores.workspace.factoryStore,
      factories: () => this.travellingFactoryStores(),
      sharing: async () => factoryStoreSharing(await deps.factoryStores!.workspace.factories.book()),
      device: () => this.deviceIdHere(),
      pagedChanges: async () => (await this.deps.service.config()).pagedChanges === true,
      link: () => {
        const key = this.keys.ready();
        return this.link.link.state === 'connected' && this.isSetupFinished() && key ? { api: this.api('factoryStores'), key } : null;
      },
      keyFor: (generation) => this.keys.keyFor(generation),
    }) : null;
    this.artifacts = deps.artifacts ? new ArtifactsSync({
      registry: this.background,
      store: deps.artifacts.store,
      settings: deps.artifacts.settings,
      account: () => !!this.data.tokens && this.isSetupFinished(),
      device: () => this.deviceIdHere(),
      computers: () => this.accountComputers(),
      placement: (scope) => this.artifactPlacement(scope),
      pagedChanges: async () => (await this.deps.service.config()).pagedChanges === true,
      objectStore: async () => (this.deps.service.callBytes ? (await this.deps.service.config()).objects ?? null : null),
      link: () => {
        const key = this.keys.ready();
        return this.link.link.state === 'connected' && this.isSetupFinished() && key ? { api: this.api('artifacts'), objects: new HeldObjects(this.callBytes(), this.call()), links: new HeldLinks(this.call()), key } : null;
      },
      keyFor: (generation) => this.keys.keyFor(generation),
      publicOrigin: async () => linkPageOrigin(await this.deps.service.config()),
      ...(deps.artifacts.wanted ? { wanted: deps.artifacts.wanted } : {}),
    }) : null;
    if (this.artifacts) this.onKeptOff(() => {
      this.placed = null;
      this.artifacts?.kick();
      this.artifactFolders?.kick();
    });
    this.artifactFolders = deps.artifacts
      ? new ArtifactFoldersSync({
          registry: this.background,
          source: { book: deps.artifacts.store.folders, account: () => (this.data.tokens ? accountId(this.data.tokens) : null), keptOff: async (scope) => (await this.artifactPlacement(scope)).keptOff !== null },
          api: () => (this.link.link.state === 'connected' ? this.api('artifactFolders') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    this.stopFactoryStoresWatch = deps.factoryStores?.watch(() => this.factoryStores?.kick());
    if (this.factoryStores) this.onKeptOff(() => this.factoryStores?.kick());
    this.bearings = deps.bearings
      ? new BearingsAcross({
          registry: this.background,
          source: deps.bearings,
          api: () => (this.link.link.state === 'connected' ? this.api('bearings') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          headsRead: () => this.replica?.headsRead() ?? true,
          now: deps.now,
        })
      : null;
    // A project kept off, or put back on: what travels changes, and a group of it is cleared on the account or comes back.
    if (this.arrangement) this.onKeptOff(() => this.arrangement?.kick());
    if (this.followups) this.onKeptOff(() => this.followups?.kick());
    if (this.scopes) this.onKeptOff(() => this.scopes?.kick());
    if (this.jobs) this.onKeptOff(() => this.jobs?.kick());
    if (this.agents) this.onKeptOff(() => this.agents?.kick());
    if (this.cleanup) this.onKeptOff(() => this.cleanup?.kick());
    if (this.settingsSync) this.onKeptOff(() => this.settingsSync?.kick());
    if (this.mcpSync) this.onKeptOff(() => this.mcpSync?.kick());
    if (this.bearings) this.onKeptOff(() => this.bearings?.kick());
    const offers = deps.offers;
    this.offers = offers
      ? new OffersSync({
          registry: this.background,
          source: {
            ...offers.source,
            settings: async () => {
              const settings = await offers.source.settings();
              return this.data.syncSettings === false ? { ...settings, presets: [] } : settings;
            },
          },
          store: offers.store,
          // The projects kept off are this module's: a change of them is a change of the record too.
          watch: (changed) => {
            const offs = [offers.watch(changed), this.onKeptOff(() => changed(false))];
            return () => offs.forEach((off) => off());
          },
          api: () => (this.link.link.state === 'connected' ? this.api('offers') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => ((device) => device && { id: device.id, name: this.name() })(this.myDevice()),
          machines,
          keptOff: () => this.currentKeptOff(),
          // This computer's "Takes work" in the view follows what it published.
          published: () => this.changed(),
          now: deps.now,
        })
      : null;
    this.replica = deps.replica
      ? new ReplicaSync({
          registry: this.background,
          replica: deps.replica,
          api: () => (this.link.link.state === 'connected' ? this.api('replica') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => this.myDevice(),
          now: deps.now,
          machines,
          settledMs: deps.replicaSettledMs ?? 0,
          ...(this.seen ? { before: () => this.seen!.run() } : {}),
        })
      : null;
    this.projects = deps.projects
      ? new ProjectSync({
          registry: this.background,
          store: deps.projects,
          api: () => (this.link.link.state === 'connected' ? this.api('projects') : null),
          key: () => this.isSetupFinished() ? this.keys.ready() : null,
          keyFor: (generation) => this.keys.keyFor(generation),
          desk: () => this.myDevice(),
          now: deps.now,
          machines,
        })
      : null;
    this.projectFiles =
      deps.projects && deps.dataDir
        ? new HeldProjectFiles({
            api: () => (this.link.link.state === 'connected' ? this.api() : null),
            key: () => this.isSetupFinished() ? this.keys.ready() : null,
            keyFor: (generation) => this.keys.keyFor(generation),
            dataDir: deps.dataDir,
          })
        : null;
    this.statuses = new MachineStatuses({
      keyFor: (generation) => this.keys.keyFor(generation),
      computers: () => this.otherComputers(),
      statusMs: () => this.link.statusMs,
      changed: () => this.statusPush.changed(),
      now: deps.now,
    });
    this.statusPush = new StatusPushThrottle({
      push: () => this.changed(),
      beat: () => this.link.statusMs ?? DEFAULT_STATUS_MS,
      nextAgeing: (now) => this.nextAgeing(now),
      now: deps.now,
    });
    this.link = new RelayLink({
      service: deps.service,
      status: () => this.statusBody(),
      token: (fresh) => this.accessToken(fresh, DIAL_FRESH_FOR_MS),
      deviceId: () => this.deviceId(),
      state: (link) => {
        if (link.state !== 'connected') {
          this.feed.reset();
          // Notices missed while away could have said another device changed a record: the next write of each goes.
          this.writtenPlaintext.clear();
          this.channel.dropAll();
          this.caller.dropAll();
        } else {
          // The CPU baseline is taken when the link comes up, so the first beat (one beat later) measures a whole beat.
          this.loadSampler();
          this.channel.linkBack();
          this.inflight.track(this.linkUp(), 'could not take up the link');
        }
        this.changed();
        this.kickAttention(link.state === 'connected');
      },
      notice: (kind, notice) => {
        if (!this.isSetupFinished() && kind !== 'key-changed' && kind !== 'join-ended') return;
        if (kind === 'held-messages') this.inflight.track(this.held?.deliverWaiting(), 'could not deliver the held messages');
        if (kind === 'push-devices') this.inflight.track(this.push?.refreshPhones(), 'could not read the phones');
        // A device of the account was renamed (or added or removed): read the list again.
        if (kind === 'devices-changed') this.inflight.track(this.refreshDevices(), "could not read the account's devices");
        // Something in the account changed: apply what the notice carries, and read only the feeds it says to (held-feed.ts).
        if (kind === 'changed') {
          const plan = this.feed.noticed(notice);
          // Bodies that rode the notice answer the reads of their writes; one sealed under a generation this computer
          // does not hold yet (a rotation still arriving) is left for the reader to fetch.
          for (const body of plan.pushed) if (this.holdsGeneration(body.generation)) this.recordReads.pushed(body);
          // A record another device wrote or deleted is written again next time, whatever this computer last put there;
          // a notice that does not say all that changed (every list is read) forgets every write.
          this.writtenPlaintext.noticed(notice, this.deviceIdHere(), plan.held !== 'all');
          this.heldNoticed(plan);
        }
        // Another device rotated the key or this one was given a copy: open it now, not at the next reconnect.
        if (kind === 'key-changed') {
          this.feed.reset();
          this.inflight.track(this.linkUp(), 'could not take up the link');
        }
        if (kind === 'join') {
          const request = asJoinRequest(notice.join);
          if (request) this.join.noticed(request);
          this.inflight.track(this.refreshDevices(), "could not read the account's devices");
        }
        if (kind === 'join-ended' && typeof notice.id === 'string') this.join.ended(notice.id);
        // Another computer's status beat, and the snapshot of all of them after `welcome` (machine-status.ts).
        if (kind === 'status') this.statuses.pushed(notice);
        if (kind === 'statuses') this.statuses.snapshot(notice);
        // The relay could not carry a frame of this computer's (its device is not connected).
        if (kind === 'refused' && typeof notice.id === 'string') this.caller.refused(notice.id, typeof notice.reason === 'string' ? notice.reason : 'That computer cannot be reached.');
      },
      // Answers to this computer's own calls go to the caller, the rest to the channel (caller.ts).
      frame: (text) => this.inflight.track(routeFrame(text, this.myDevice()?.id ?? null, this.caller) && this.channel.receive(text), 'could not take a frame'),
      signedOut: (reason) => {
        this.expiry ??= this.endSignIn(`the sign-in expired or was ended (${reason}). Sign in again.`)
          .catch((error: unknown) => console.error(`[kestrel] could not end the sign-in: ${message(error)}`))
          .finally(() => (this.expiry = null));
      },
      deviceGone: () => this.inflight.track(this.dropRemoved(), 'could not drop this removed device'),
      now: deps.now,
      random: deps.random,
    });
    this.channel = new DeskChannel({
      me: () => {
        const device = this.data.device;
        return device && device.subject === this.data.tokens?.subject ? { id: device.id, identity: device } : null;
      },
      member: (id) => (!this.isSetupFinished() || this.removedHere.has(id) ? null : this.keys.member(id)),
      holdsKey: () => {
        const device = this.data.device;
        return this.isSetupFinished() && device !== null && this.keys.member(device.id) !== null;
      },
      join: (from, body) => this.join.receive(from, body),
      send: (text) => this.link.send(text),
      deliver: (frame) => this.inflight.track(this.dispatchFor(frame.to)?.receive(frame), 'could not carry out a request'),
      forget: (id) => this.dispatcher?.dispatch.forget(id),
      changed: () => this.changed(),
      here: deps.here ?? 'this computer',
      now: deps.now,
    });
    ({ caller: this.caller, remote: this.remote } = remoteCalls({
      me: () => ((device) => device && { id: device.id, identity: device })(this.myDevice()),
      member: (id) => (!this.isSetupFinished() || this.removedHere.has(id) ? null : this.keys.member(id)),
      send: (text) => this.link.send(text),
      now: deps.now,
      timeoutMs: deps.callTimeoutMs,
    }));
    this.secretSync = deps.secretSync ? new VaultSync({
      ...deps.secretSync,
      changed: () => { this.vaultRevision++; this.changed(); },
      background: this.background,
      scope: () => {
        const local = this.myDevice()?.id;
        const tokens = this.data.tokens;
        return tokens && this.enabled && !this.switching && !this.removedFromAccount && this.isSetupFinished() && local && this.keys.member(local)
          ? { local, account: accountId(tokens), generation: this.generation } : null;
      },
      computers: () => {
        const local = this.myDevice();
        return local ? [{ id: local.id, name: this.name(), worker: kind === 'node' }, ...this.otherComputers().map((computer) => ({ ...computer, worker: this.keys.device(computer.id)?.kind === 'node' }))] : [];
      },
      signingKey: (id) => this.removedHere.has(id) ? null : this.keys.member(id),
      connected: () => this.link.link.state === 'connected',
      poll: (device, args) => this.remote.ask(device, 'vault.poll', args),
    }) : null;
    this.join = new AccountJoin({
      api: () => (this.link.link.state === 'connected' ? new JoinApi(this.call()) : null),
      me: () => {
        const device = this.data.device;
        return device && device.subject === this.data.tokens?.subject ? { id: device.id, name: this.name(), kind, identity: device } : null;
      },
      keys: this.keys,
      hello: (to, body) => this.channel.sendHello(to, body),
      changed: () => { this.changed(); this.kickAttention(); },
      joined: () => this.inflight.track(this.linkUp(), 'could not take up the link'),
      letIn: () => this.inflight.track(this.refreshDevices(), "could not read the account's devices"),
      now: deps.now,
    });
  }

  private readonly jobListeners = new Set<{ feed: NoticeFeed; listener: () => void }>();

  /** The readers of the expectations' and hooks' feeds: those of `feeds` read theirs (every one when not said). */
  private jobNoticed(feeds: ReadonlySet<NoticeFeed> = NOTICE_FEEDS): void {
    for (const { feed, listener } of [...this.jobListeners]) if (feeds.has(feed)) listener();
  }

  /** `feed`: which feed the listener reads, so a notice that names only the other does not wake it. */
  onJobNotice(listener: () => void, feed: NoticeFeed = 'expectations'): () => void {
    const entry = { feed, listener };
    this.jobListeners.add(entry);
    return () => { this.jobListeners.delete(entry); };
  }

  /** The `changed` notice's plan carried out: the held readers it names run, and the other feeds it names are read. */
  /** Whether a record sealed under `generation` can be opened here now. */
  private holdsGeneration(generation: number): boolean {
    const current = this.keys.ready();
    // A newer generation than the open key is a rotation not taken in yet (keyFor would answer with the current key).
    if (!current || !Number.isInteger(generation) || generation > current.generation || generation < 1) return false;
    try {
      this.keys.keyFor(generation);
      return true;
    } catch {
      return false;
    }
  }

  private heldNoticed(plan: NoticePlan): void {
    this.jobNoticed(plan.feeds);
    const readers: Record<HeldReader, { kick(): void } | null> = {
      seen: this.seen,
      arrangement: this.arrangement,
      followups: this.followups,
      scopes: this.scopes,
      jobs: this.jobs,
      agents: this.agents,
      factoryStores: this.factoryStores,
      artifacts: this.artifacts,
      artifactFolders: this.artifactFolders,
      cleanup: this.cleanup,
      settings: this.settingsSync,
      mcp: this.mcpSync,
      bearings: this.bearings,
      offers: this.offers,
      replica: this.replica,
      projects: this.projects,
    };
    for (const [name, reader] of Object.entries(readers)) if (plan.held === 'all' || plan.held(name)) reader?.kick();
  }

  jobExpectations(now: () => number): JobExpectations {
    return new JobExpectations(() => {
      const key = this.keys.ready();
      const device = this.deviceIdHere();
      return this.link.link.state === 'connected' && this.isSetupFinished() && key && device
        ? { call: this.call(), key, device, name: this.name() } : null;
    }, now);
  }

  /**
   * A followup's first run, claimed once in the account (followups/claim.ts). With no account, or Kestrel Connect
   * switched off, nothing of a followup is shared and it is this computer's to run; so it is while the service cannot be
   * asked, or refuses the claim, and the keyring has no other computer.
   */
  async claimRun(followup: string): Promise<ClaimAnswer | ClaimRefused> {
    const me = this.deviceIdHere();
    if (!this.enabled || !me) return 'yours';
    const answer = await claimFollowupRun(this.jobExpectations(Date.now), followup);
    const isUndecided = answer === 'unreachable' || typeof answer !== 'string';
    return isUndecided && !this.keys.hasOtherComputer(me, this.removedHere) ? 'yours' : answer;
  }

  /**
   * The other computers' sessions and followups read from the service now, and this computer's followups sent, for a
   * decision on a run (followups/claim.ts): the devices then on the account. None while there is no other computer to
   * hear from; null when some of it did not go through.
   */
  async syncRuns(): Promise<readonly string[] | null> {
    const me = this.deviceIdHere();
    if (!this.enabled || !me) return [];
    return (await this.readRuns(me)) ?? (this.keys.hasOtherComputer(me, this.removedHere) ? null : []);
  }

  runSent(followup: string, runner: FollowupRunner | null): boolean {
    return this.followupsSent((sent) => runner !== null && sent.hasSent(runnerField(followup), runnerValue(runner)));
  }

  holdSent(followup: string, item: string, hold: ByHand): boolean {
    return this.followupsSent((sent) => sent.hasSent(byHandField(followup, item, hold.id), byHandValue(hold)));
  }

  /** What the followups last sent hold; true while there is no other computer to tell. */
  private followupsSent(holds: (sent: FollowupsSync) => boolean): boolean {
    const me = this.deviceIdHere();
    if (!this.enabled || !me || !this.followups || !this.keys.hasOtherComputer(me, this.removedHere)) return true;
    return holds(this.followups);
  }

  private async readRuns(me: string): Promise<readonly string[] | null> {
    const link = this.jobExpectations(Date.now).link();
    if (!link) return null;
    // The sessions first: a followup of a session that is nowhere is dropped as the book is read.
    if (this.replica && !(await this.replica.fresh())) return null;
    if (this.followups && !(await this.followups.fresh())) return null;
    try {
      const devices = (await new JoinApi(link.call).devices()).map((d) => d.id);
      return devices.includes(me) ? devices : null;
    } catch (error) {
      console.error('[kestrel] could not read the devices of the account', error instanceof Error ? error.message : error);
      return null;
    }
  }

  runClaimedBy(followup: string): Promise<string | null | undefined> {
    return followupRunHolder(this.jobExpectations(Date.now), followup);
  }

  private hooksHere: HookLink | null = null;

  /** The workflows' incoming hooks on the service, as this computer reaches them (hooks.ts). */
  hookLink(): HookLink {
    this.hooksHere ??= new HookLink({
      link: () => {
        const key = this.keys.ready();
        return this.link.link.state === 'connected' && this.isSetupFinished() && key && this.deviceIdHere() ? { call: this.call(), key } : null;
      },
      keyFor: (generation) => this.keys.keyFor(generation),
    });
    return this.hooksHere;
  }

  /** How many incoming hooks the service keeps for one account, as its config says; null when it does not say. */
  async hooksPerAccount(): Promise<number | null> {
    return (await this.deps.service.config()).hooksPerAccount ?? null;
  }

  /**
   * The service's page that opens Kestrel from an https address (kestrel-artifacts.md, section 22), or null when it has
   * none. Asked anew for each link, never taken from what the service said before: a page it withdrew, or that cannot be
   * reached now, must not be sent to anybody. Refused while signed out: the link would open an account nobody else is in.
   */
  async openPage(): Promise<string | null> {
    if (!this.data.tokens || !this.isSetupFinished()) throw new Refused('Sign in to Kestrel Connect on this computer to make a link that opens an artifact in Kestrel.');
    try {
      return (await this.deps.service.config(true)).openPage ?? null;
    } catch {
      throw new Refused('Kestrel Connect cannot be reached now, so the link to the artifact could not be made. Try again when it can.');
    }
  }

  /** The address a sender posts to: shown once, when a hook is made or its secret replaced. */
  async hookAddress(id: string, secret: string): Promise<string | null> {
    const origin = this.deps.service.origin?.();
    if (!origin) return null;
    const path = (await this.deps.service.config()).hooksPath ?? '/h';
    return `${origin}${path}/${encodeURIComponent(id)}/${encodeURIComponent(secret)}`;
  }

  jobComputerName(id: string): string {
    return id === (this.deviceIdHere() ?? 'local') ? this.name() : this.accountDevices.find((device) => device.id === id)?.name ?? 'another computer';
  }

  /** The service's API as this computer's device, the token renewed once when it is refused as expired. */
  private api(reader?: HeldReader): HeldApi {
    return new HeldApi(this.call(), reader ? this.feed.reader(reader) : undefined, this.feed, this.batchWrites, undefined, this.recordReads, this.writtenPlaintext);
  }

  /** A call whose body or answer is raw bytes (the object store's pieces), with the same checks as `call`. */
  private callBytes(): BytesCall {
    const generation = this.generation;
    const sharing = this.sharingRevision;
    const given = this.accountCalls;
    const check = () => {
      if (this.blocked || generation !== this.generation || sharing !== this.sharingRevision) throw new SignInEnded('The Connect account changed.');
    };
    return async (method, path, body, headers) => {
      check();
      if (!this.isSetupFinished()) throw new Refused('Finish setting up this account to use Connect sync.');
      const service = this.deps.service;
      if (!service.callBytes) throw new Refused('This Kestrel Connect service does not hold artifacts.');
      const deviceId = await this.deviceId();
      const result = await this.signedIn((token) => {
        check();
        return service.callBytes!(token, deviceId, method, path, body, headers, given.signal);
      }, given.signal);
      check();
      return result;
    };
  }

  /** What the placement of artifacts' scopes was worked out from, for a moment (a pass asks once per artifact). */
  private placed: { at: number; keptOff: string[]; repoKeptOff: string[]; projects: readonly { id: string; localId?: string }[]; factories: readonly AccountFactory[] } | null = null;

  /** Where an artifact of `scope` stands here: kept off (and why), and its project here, for the project's tag. */
  private async artifactPlacement(scope: ArtifactScope): Promise<{ keptOff: string | null; project: string | null }> {
    const source = this.deps.artifacts;
    if (!source) return { keptOff: null, project: null };
    const now = Date.now();
    if (!this.placed || now - this.placed.at > 2_000) {
      const keptOff = await this.currentKeptOff();
      const [repoKeptOff, projects, factories] = await Promise.all([keptJobProjects(source.workspace, keptOff), source.projects(), source.factories()]);
      this.placed = { at: now, keptOff, repoKeptOff, projects, factories };
    }
    const { keptOff, repoKeptOff, projects, factories } = this.placed;
    if (scope.kind === 'account') return { keptOff: keptOff.includes(NO_PROJECT) ? keptOffWords(scope) : null, project: NO_PROJECT };
    if (scope.kind === 'project') {
      const local = projects.find((p) => p.id === scope.project)?.localId ?? null;
      return { keptOff: local && keptOff.includes(local) ? keptOffWords(scope) : null, project: local };
    }
    const factory = factories.find((f) => f.id === scope.factory);
    return { keptOff: factory && factoryStays(factory, { keptOff: repoKeptOff, me: this.deviceIdHere() ?? '' }) ? keptOffWords(scope) : null, project: null };
  }

  /** One call to the service as this computer's device (signedIn). */
  private call(): ServiceCall {
    const generation = this.generation;
    const sharing = this.sharingRevision;
    // Given up when the account changes, so a sign-out or a switch never waits out a call's time limit.
    const given = this.accountCalls;
    const check = () => {
      if (this.blocked || generation !== this.generation || sharing !== this.sharingRevision) throw new SignInEnded('The Connect account changed.');
    };
    return async (method: ServiceMethod, path: string, body?: unknown) => {
      check();
      if (!this.isSetupFinished() && !(
        path === '/keys' || path === '/keys/copy' ||
        (method === 'POST' && path === '/devices') || path === '/devices/keys' || (method === 'PATCH' && path.startsWith('/devices/')) ||
        path === '/join' || path.startsWith('/join/')
      )) throw new Refused('Finish setting up this account to use Connect sync.');
      const deviceId = await this.deviceId();
      const result = await this.signedIn(async (token) => {
        check();
        const request = this.deps.service.call(token, deviceId, method, path, body, given.signal);
        if (method === 'GET') return request;
        this.serviceWrites.add(request);
        try {
          return await request;
        } finally {
          this.serviceWrites.delete(request);
        }
      }, given.signal);
      check();
      return result;
    };
  }

  /**
   * Every HTTP call to the service goes through here: with a token renewed when it is close to expiry
   * (accessToken), and, when the service still refuses it as expired or revoked (401), once more with a
   * token renewed now. A second 401 is the caller's to say.
   */
  private async signedIn<T>(request: (token: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    // A busy service (429) holds every call off together and is tried again, never said as an error (busy.ts).
    return this.busy.run(async () => {
      try {
        return await request(await this.accessToken());
      } catch (error) {
        if (!(error instanceof ServiceRefusal && error.status === 401)) throw error;
        return request(await this.accessToken(true));
      }
    }, signal);
  }

  /**
   * Connected: this computer's public keys are put, the account key is read, the account's devices and
   * open requests are read; then, holding the key, held conversations catch up and waiting messages are
   * taken, or, not holding it, this computer asks to be let in (once on its own).
   */
  private async linkUp(): Promise<void> {
    const up = () => this.link.link.state === 'connected';
    await this.putKeys();
    if (!up()) return;
    await this.keys.sync();
    // The link may have ended meanwhile (this computer was removed: its device is forgotten, and nothing
    // here may register it again).
    if (!up()) return;
    await this.sendName();
    if (this.isSetupFinished()) this.inflight.track(this.refreshDevices(), "could not read the account's devices");
    this.channel.endStrangers();
    this.caller.endStrangers();
    if (!this.keys.ready()) {
      // Step 8b: a copy it cannot open, with no join under way (it was closed part-way through one), is deleted, so
      // this computer comes back out of the account, not half in, and asks again.
      if (this.keys.stranded() && !this.join.busy()) await this.keys.discardCopy().catch((error: unknown) => console.error(`[kestrel] could not delete a key copy this computer cannot open: ${message(error)}`));
      if (this.keys.keysState() === 'locked') await this.join.askOnce();
      return;
    }
    if (!this.isSetupFinished()) return;
    this.jobNoticed();
    await this.join.refresh().catch((error: unknown) => console.error(`[kestrel] could not read requests to join the account: ${message(error)}`));
    this.kickAttention();
    this.held?.kick();
    this.seen?.kick();
    this.arrangement?.kick();
    this.followups?.kick();
    this.scopes?.kick();
    this.jobs?.kick();
    this.agents?.kick();
    // A new connection: the factories' withdrawal markers are read again once, then followed through their list.
    this.factoryStores?.relinked();
    this.artifacts?.kick();
    this.cleanup?.kick();
    this.settingsSync?.kick();
    this.mcpSync?.kick();
    this.artifactFolders?.kick();
    this.bearings?.kick();
    this.offers?.connected();
    this.replica?.kick();
    this.projects?.kick();
    this.withdrawSetupRecord();
    this.inflight.track(this.setup?.refreshOnce(), "could not write this computer's set-up record");
    this.inflight.track(this.push?.refreshPhones(), 'could not read the phones');
    // What a window watches on another computer is asked for again over a new channel.
    this.caller.linkBack();
    this.remote.linkBack();
    this.secretSync?.kick();
    await this.held?.deliverWaiting();
    void this.resealing.run();
  }

  /** Puts this computer's public keys at the service when it has none (a device registered before protocol 3). */
  private async putKeys(): Promise<void> {
    const device = this.data.device;
    if (!device || this.data.keysPut === device.id) return;
    try {
      await new JoinApi(this.call()).putKeys(publicIdentity(device));
      await this.save({ ...this.data, keysPut: device.id });
    } catch (error) {
      console.error(`[kestrel] could not give Kestrel Connect this computer's public keys: ${message(error)}`);
    }
  }

  /** Reads the account's devices again, for the device list. */
  private async refreshDevices(): Promise<void> {
    if (!this.isSetupFinished() || this.link.link.state !== 'connected') return;
    try {
      this.accountDevices = await new JoinApi(this.call()).devices();
      this.devicesRead = true;
      this.statuses.took(this.accountDevices);
      await this.adoptName();
      // A computer joined or left: its sessions arrive, or go.
      if (this.keys.ready()) {
        this.seen?.kick();
        this.arrangement?.kick();
        this.followups?.kick();
        this.scopes?.kick();
        this.jobs?.kick();
        this.agents?.kick();
        this.cleanup?.kick();
        this.settingsSync?.kick();
        this.mcpSync?.kick();
        this.artifactFolders?.kick();
        this.bearings?.kick();
        this.offers?.kick();
        this.replica?.kick();
        this.projects?.kick();
      }
      this.changed();
    } catch (error) {
      console.error(`[kestrel] could not read the account's devices: ${message(error)}`);
    }
  }

  /**
   * What a device asking for a desk-only operation is, when the keyring here said nothing of it: only a member of the
   * keyring last accepted (whom the channel let in) has the account key opened again for it, once, and the keyring
   * read again; never a removed device or one in no keyring, and never the account's device list or the request.
   */
  private async confirmKind(id: string): Promise<{ kind: DeviceKind | null; unconfirmed?: string }> {
    if (this.removedHere.has(id) || this.keys.member(id) === null) return { kind: null };
    // Within the asker's own wait (a request's is CALL_TIMEOUT_MS unless it asks for longer): a key read that takes longer
    // goes on in the background, and this request is refused now, so nothing runs here after the asker gave up on it.
    if (!this.keys.ready() && !(await this.within(this.deps.confirmKindMs ?? CONFIRM_KIND_MS, this.keys.sync()))) {
      return { kind: null, unconfirmed: unconfirmedComputer(this.deps.here ?? 'This computer', ' in time') };
    }
    if (this.removedHere.has(id) || this.keys.member(id) === null) return { kind: null };
    const kind = this.keys.device(id)?.kind ?? null;
    if (kind) return { kind };
    const view = this.keys.view();
    const why = 'reason' in view && typeof view.reason === 'string' && view.reason ? ` (${view.reason})` : '';
    return { kind: null, unconfirmed: unconfirmedComputer(this.deps.here ?? 'This computer', why) };
  }

  /** Whether `work` settles within `ms`; it goes on either way, its failure logged. */
  private within(ms: number, work: Promise<unknown>): Promise<boolean> {
    const settled = work.then(() => true, (error: unknown) => {
      console.error(`[kestrel] Kestrel Connect could not open the account key for a request: ${message(error)}`);
      return true;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
    return Promise.race([settled, late]).finally(() => clearTimeout(timer));
  }

  /** The dispatcher for this computer's id, made when first needed and remade if the id changes. */
  private dispatchFor(deviceId: string): Dispatch | null {
    if (!this.isSetupFinished() || !this.deps.dispatch || this.blocked) return null;
    if (this.dispatcher?.deviceId !== deviceId) {
      this.dispatcher?.dispatch.close();
      const desk: DeskOps = { kindOf: (id) => (this.removedHere.has(id) ? null : (this.keys.device(id)?.kind ?? null)), confirmKind: (id) => this.confirmKind(id), values: this.values, vault: this.secretSync, sharePresets: () => this.data.syncSettings !== false };
      const generation = this.generation;
      this.dispatcher = { deviceId, dispatch: this.deps.dispatch(deviceId, (frame) => {
        if (!this.blocked && this.generation === generation) this.channel.sendSealed(frame);
      }, desk) };
    }
    return this.dispatcher.dispatch;
  }

  /** Reads the stored sign-in and switch, and starts the link when both say so. */
  async start(): Promise<void> {
    this.allowJobs = (await this.remoteStarts.prefs()).allowed;
    this.stopRemoteStartsWatch = this.remoteStarts.onChange(() => {
      this.inflight.track(this.remoteStarts.prefs().then(({ allowed }) => {
        this.allowJobs = allowed;
        if (this.isSetupFinished()) this.changed();
      }), 'could not read remote jobs permission');
    });
    this.data = await this.deps.vault.read();
    if (!this.data.tokens || !this.data.device) this.clearVaultReplicas();
    if (this.deps.setupRequired && this.data.setupFinished === undefined) {
      await this.save({ ...this.data, setupFinished: false });
    }
    // Protocol 3: nothing is paired any more; the list kept for part B is gone (kestrel-connect.md, "Account stage 1 as built").
    if (this.data.paired !== undefined) {
      const { paired: _gone, ...rest } = this.data;
      void _gone;
      await this.save(rest);
    }
    this.given = givenOf(await this.deps.settings.getSetting(COMPUTER_NAME_KEY).catch(() => null));
    const prefs = prefsOf(await this.deps.settings.getSetting(CONNECT_PREFS_KEY).catch(() => null));
    this.enabled = this.data.enabled ?? prefs.enabled;
    this.sharing = this.data.sharing ?? (this.deps.setupRequired ? { ...DEFAULT_HELD_PREFS, shared: [] } : prefs.held);
    // The active pre-multi-account sign-in owns the old machine preferences.
    if (this.kind === 'app' && this.data.tokens && (this.data.sharing === undefined || this.data.enabled === undefined)) {
      await this.save({ ...this.data, enabled: this.enabled, sharing: this.sharing });
    }
    await this.refreshProjectIds();
    this.unwatchProjects = this.deps.onProjectsChange?.(() => {
      if (this.sharing.shared) this.inflight.track(this.refreshProjectIds(), 'could not read Connect projects');
    });
    const tokens = this.data.tokens;
    if (this.kind === 'app' && tokens && (!this.data.deviceAccount || !this.data.accountEmail)) {
      await this.save({ ...this.data, deviceAccount: accountId(tokens), accountEmail: tokens.email });
    }
    this.account = tokens ? { state: 'signed-in', email: tokens.email } : { state: 'signed-out', reason: null };
    this.follow();
    this.attentionStarted = !this.deps.unavailable && Boolean(this.deps.service.readAttention);
    this.kickAttention(true);
    this.changed();
  }

  private kickAttention(read = false): void {
    if (this.attentionStarted && !this.switching) void this.attention.run(read);
  }

  private async checkAttention(_read: boolean): Promise<void> {
    if (!this.attentionStarted || this.switching || !this.isSetupFinished()) return;
    const writing = this.publishAttention().catch(() => undefined);
    this.attentionWriting = writing;
    await writing;
    this.attentionWriting = undefined;
    if (this.attentionPublished?.active) this.attention.later(ATTENTION_LEASE_REFRESH_MS, true, { retry: true });
  }

  private attentionCall(): ServiceCall {
    const device = this.myDevice()?.id;
    const generation = this.generation;
    const given = this.accountCalls;
    const check = () => {
      if (!device || this.myDevice()?.id !== device || this.blocked || generation !== this.generation) {
        throw new SignInEnded('The Connect account or device changed.');
      }
      return device;
    };
    return async (method, path, body) => {
      check();
      const result = await this.signedIn((token) => this.deps.service.call(token, check(), method, path, body, given.signal), given.signal);
      check();
      return result;
    };
  }

  private async publishAttention(): Promise<void> {
    const device = this.myDevice()?.id;
    if (!device) return;
    const connected = this.enabled && this.link.link.state === 'connected';
    const now = this.deps.now?.() ?? Date.now();
    // Only requests from this account's authenticated join feed can contribute.
    const needsAttention = connected && Boolean(this.keys.ready()) && this.join.requests().some(
      (request) => request.expiresAt > now && ['waiting', 'typing', 'showing'].includes(request.state),
    );
    const previous = this.attentionPublished?.device === device ? this.attentionPublished : null;
    const call = this.attentionCall();
    await Promise.allSettled([
      (needsAttention !== (previous?.active ?? false) || (needsAttention && previous?.active && now - previous.at >= ATTENTION_LEASE_REFRESH_MS))
        ? call('PUT', '/attention', { needsAttention }).then(() => { this.attentionPublished = { device, active: needsAttention, at: now }; })
        : undefined,
      connected && this.kind === 'app' && !this.data.attentionToken ? (async () => {
        const response = await call('POST', '/attention/subscription') as { token?: unknown };
        if (typeof response.token === 'string' && response.token && this.myDevice()?.id === device) {
          await this.save({ ...this.data, attentionToken: response.token });
        }
      })() : undefined,
    ]);
  }

  view(): ConnectView {
    if (this.switchingView) return this.switchingView;
    const link: ConnectLink = this.link.link;
    const connected = link.state === 'connected';
    const members = new Set(this.keys.memberIds());
    const here = this.data.device?.id ?? null;
    const now = this.deps.now?.() ?? Date.now();
    const devices: ConnectDevice[] = connected ? this.accountDevices.map((d) => d.id === here ? this.hereDevice(d, members.has(d.id), now) : ({ id: d.id, name: d.name, kind: d.kind, inAccount: members.has(d.id), connected: this.channel.connected(d.id), here: false, beat: this.statuses.of(d.id, now) })) : [];
    return {
      enabled: this.enabled,
      account: this.account,
      ...(this.secretSync ? { vaultRevision: this.vaultRevision } : {}),
      ...(this.mcpSync ? { mcpRevision: this.mcpRevision } : {}),
      ...(this.kind === 'app' ? {
        accountRevision: this.viewRevision,
        accounts: this.accountChoices(),
        setupFinished: this.isSetupFinished(),
        accountSetupRequired: this.deps.setupRequired,
        setupPermissions: {
          syncSettings: this.data.syncSettings !== false,
          allowJobs: this.allowJobs,
          adoptProjects: this.data.adoptProjects !== false,
        },
        accountSwitching: this.switching,
        accountError: this.accountError,
        ...(this.signInUnderWay ? { accountSignIn: { url: this.signInUnderWay.request.url } } : {}),
      } : {}),
      link: this.deps.unavailable ? CONNECT_OFF : link,
      storage: this.deps.vault.storage,
      computerName: this.name(),
      hostName: this.deps.computerName,
      givenName: this.given.name,
      nameProblem: this.nameProblem,
      unavailable: this.deps.unavailable ?? null,
      devices,
      ...(connected && this.link.statusMs ? { statusMs: this.link.statusMs } : {}),
      joining: connected ? this.join.joining() : null,
      requests: connected && this.keys.ready() ? this.join.requests() : [],
      keys: this.keys.view(),
      held: { ...(this.held?.view() ?? { ...NO_HELD, ...this.heldPrefs }), ...(this.sharing.shared ? { sharedProjects: this.sharing.shared } : {}) },
      push: this.push?.view() ?? NO_PUSH,
    };
  }

  onChange(listener: (view: ConnectView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    if (this.blocked) return;
    this.viewRevision++;
    const view = this.view();
    for (const listener of this.listeners) listener(view);
  }

  /** Starts or stops the link to match the switch and the sign-in. */
  private follow(): void {
    const should = !this.blocked && !this.deps.unavailable && this.enabled && this.account.state === 'signed-in';
    if (should) this.link.start();
    else if (this.link.link.state !== 'off') this.link.stop();
  }

  private save(data: VaultData): Promise<void> {
    this.data = data;
    const work = this.writes.then(() => this.deps.vault.write(data));
    this.writes = work.catch((error: unknown) => console.error(`[kestrel] could not store Kestrel Connect's sign-in: ${message(error)}`));
    return work;
  }

  async setEnabled(enabled: boolean): Promise<ConnectView> {
    if (this.deps.unavailable) throw new Refused(this.deps.unavailable);
    if (this.kind === 'app' && this.data.tokens) await this.save({ ...this.data, enabled });
    else if (this.kind === 'app' && this.data.deviceAccount) await this.save({ ...this.data, enabled });
    else await this.savePrefs(enabled, this.sharing);
    this.enabled = enabled;
    // Off and on again registers this computer afresh: removed no longer applies.
    if (enabled) this.removedFromAccount = false;
    if (!enabled) {
      this.keys.reset();
      this.join.reset();
      this.setup?.reset();
    }
    this.follow();
    this.changed();
    return this.view();
  }

  private savePrefs(enabled: boolean, held: HeldPrefs): Promise<void> {
    return this.deps.settings.putSetting(CONNECT_PREFS_KEY, connectPrefsJson(enabled, held));
  }

  /** Which projects are kept off, and whether attachments are held. Saved as changed; what is no longer held is deleted from the service. */
  async setHeld(change: { keptOff?: string[]; attachments?: boolean; projectSharing?: Record<string, boolean> }): Promise<ConnectView> {
    if (this.deps.unavailable) throw new Refused(this.deps.unavailable);
    if (this.kind === 'app' && this.data.tokens && this.sharing.shared && change.keptOff && !change.projectSharing) {
      // A complete list from an older window can only remove sharing. Opt-ins name their projects explicitly.
      change = { ...change, projectSharing: Object.fromEntries(change.keptOff.map((id) => [id, false])) };
    }
    const before = this.heldPrefs;
    const keptOff = new Set(this.sharing.shared ? this.sharing.keptOff : change.keptOff ?? this.sharing.keptOff);
    const shared = this.sharing.shared ? new Set(this.sharing.shared) : undefined;
    for (const [id, on] of Object.entries(change.projectSharing ?? {})) {
      if (on) { keptOff.delete(id); shared?.add(id); }
      else { keptOff.add(id); shared?.delete(id); }
    }
    if ([...keptOff, ...(shared ?? [])].some((p) => typeof p !== 'string' || p.length === 0 || p.length > 200)) throw new Refused('Invalid project id.');
    const sharing = { keptOff: [...keptOff], attachments: change.attachments ?? before.attachments, ...(shared ? { shared: [...shared] } : {}) };
    const previous = this.sharing;
    this.sharing = sharing;
    this.sharingRevision++;
    try {
      if (this.kind === 'app' && (this.data.tokens || this.data.deviceAccount)) await this.save({ ...this.data, sharing });
      else await this.savePrefs(this.enabled, sharing);
    } catch (error) {
      if (this.sharing === sharing) {
        this.sharing = previous;
        if (this.data.sharing === sharing) this.data = { ...this.data, sharing: previous };
      }
      throw error;
    }
    await Promise.allSettled(this.serviceWrites);
    const after = this.heldPrefs;
    await this.held?.prefsChanged(before, after);
    if (after.keptOff.join('|') !== before.keptOff.join('|')) for (const listener of this.keptOffListeners) listener();
    this.changed();
    return this.view();
  }

  private readonly keptOffListeners = new Set<() => void>();
  private onKeptOff(listener: () => void): () => void {
    this.keptOffListeners.add(listener);
    return () => void this.keptOffListeners.delete(listener);
  }

  /** The projects kept off Kestrel Connect now (what this computer offers leaves them out, live and held alike). */
  projectKeptOff(project: string | null): boolean {
    const id = project ?? NO_PROJECT;
    return this.sharing.shared ? !this.sharing.shared.includes(id) : this.sharing.keptOff.includes(id);
  }

  keptOff(projectIds = this.projectIds): string[] {
    return this.sharing.shared ? [...new Set([...projectIds, NO_PROJECT, ...this.sharing.keptOff])].filter((id) => this.projectKeptOff(id)) : this.sharing.keptOff;
  }

  async currentKeptOff(): Promise<string[]> {
    return this.keptOff(this.sharing.shared ? await this.deps.projectIds?.() ?? this.projectIds : this.projectIds);
  }

  private async refreshProjectIds(): Promise<void> {
    const head = this.deps.projectIds?.() ?? this.deps.held?.source.state().then((state) =>
      [...state.projects, ...(state.archived.projects ?? [])].map(({ id }) => id));
    if (!head) return;
    const ids = await head;
    const before = this.keptOff();
    this.projectIds = ids;
    const after = this.keptOff();
    if (before.length !== after.length || before.some((id) => !after.includes(id))) this.changed();
  }

  /** Settings → Connections was opened: this computer's set-up record is written again if it changed. */
  setupRefresh(): void {
    this.inflight.track(this.setup?.refresh(), "could not write this computer's set-up record");
  }

  /**
   * What the account's other computers publish about their git (their set-up records: name, email, whether they sign),
   * newest first, for a worker node's `kestrel node git`. Refused, with the reason, when this computer cannot read them.
   */
  async publishedGit(): Promise<PublishedGit[]> {
    if (!this.setup) throw new Refused('This copy of Kestrel does not read set-up records.');
    if (!this.isSetupFinished() || this.data.syncSettings === false) throw new Refused('Configuration sync is off.');
    if (this.link.link.state !== 'connected' || !this.keys.ready()) throw new Refused('Not connected to your Kestrel Connect account, so what your other computers use could not be read.');
    const others = await this.setup.others(await this.api().devices());
    return [...others].sort((a, b) => b.readAt - a.readAt).map((r) => ({ computer: r.machine.name, name: r.git.name, email: r.git.email, signs: r.git.signs }));
  }

  /** The set-up list for this computer, from every other computer's record and this one read now (onboarding.md, section 7). */
  async setupList(): Promise<SetupList> {
    if (!this.setup || !this.deps.setup) throw new Refused('Set up this computer is not available in this copy of Kestrel.');
    // Sample data: a sample list, and nothing read from this machine.
    if (this.deps.unavailable && this.deps.setup.sample) return this.deps.setup.sample();
    // A checkout looking at the page with this computer's real record, as a new Mac would be shown it.
    if (this.deps.setup.preview) return this.deps.setup.preview(this.name());
    if (this.link.link.state !== 'connected' || !this.keys.ready()) throw new Refused('Set up this computer needs Kestrel Connect on, signed in, connected, and this computer let into your account.');
    if (!this.isSetupFinished() || this.data.syncSettings === false) throw new Refused('Configuration sync is off.');
    const { here, others } = await this.setup.read(await this.api().devices());
    await this.deps.setup.refresh?.();
    return setupListOf(here, others, this.deps.setup.checks);
  }

  /**
   * Copy values from another computer, on the button of a line that names them (onboarding.md 19.4): asked
   * there over the sealed channel and written here where a typed value would go. Answers names only.
   */
  async copyValues(lineId: string, machineId: string, perform: CopyDeps['perform']): Promise<CopyReport> {
    const steps = this.steps;
    if (!steps || !this.setup) throw new Refused('Set up this computer is not available in this copy of Kestrel.');
    return copyValues(
      {
        list: () => steps.list(),
        perform,
        runLine: (id, input) => steps.runLine(id, input),
        mcp: this.deps.setup?.mcp ?? null,
        keepUndo: (undo) => steps.keepUndo(undo),
        newId: () => `v${Date.now().toString(36)}${++this.copyCount}`,
      },
      lineId,
      machineId,
    );
  }

  /** The recovery words, shown from this computer because it holds the account key. Never on a worker node. */
  recoveryWords(): { words: string[] } {
    return { words: this.keys.words() };
  }

  async recoveryPutAway(): Promise<ConnectView> {
    await this.keys.wordsPutAway();
    return this.view();
  }

  /** Lets this computer in with the recovery words. Never a worker node: it joins by the two codes only. */
  async recover(words: string): Promise<ConnectView> {
    if (this.wordsRefusal) throw new Refused(this.wordsRefusal);
    if (this.link.link.state !== 'connected') throw new Refused('Turn Kestrel Connect on, sign in, and wait until it says Connected, then enter the recovery key.');
    await this.keys.recover(words);
    this.inflight.track(this.linkUp(), 'could not take up the link');
    return this.view();
  }

  /** Begins a sign-in: the browser is sent to the returned address and comes back to a loopback listener. */
  async signIn(addAccount = false, email?: string): Promise<{ url: string }> {
    if (this.deps.unavailable) throw new Refused(this.deps.unavailable);
    if (CONNECT_SIGN_IN[this.kind].grant !== 'loopback') throw new Refused('A worker node has no browser. Sign it in from its terminal with "kestrel node join".');
    if (this.account.state === 'signed-in') throw new Refused(`Already signed in as ${this.account.email}. Sign out first to use another account.`);
    if (this.signInUnderWay) return { url: this.signInUnderWay.request.url };
    if (this.switching || this.signInStarting) throw new Refused('A Connect account change is already under way.');
    this.signInStarting = true;
    this.accountError = null;
    let callback: LoopbackCallback | null = null;
    let request: AuthorizationRequest;
    try {
      let state: string | null = null;
      callback = await (this.deps.listen ?? listenForCallback)(() => state);
      request = await this.deps.identity.authorize(callback.redirectUri, addAccount, email);
      state = request.state;
    } catch (error) {
      callback?.close();
      throw new Refused(`Kestrel Connect could not be reached to sign in: ${message(error)}`);
    }
    finally {
      this.signInStarting = false;
    }
    const underWay = { callback, request };
    this.signInUnderWay = underWay;
    if (!this.data.tokens) this.account = { state: 'signing-in', url: request.url };
    this.changed();
    void callback.result.then((result) => this.finishSignIn(underWay, result));
    return { url: request.url };
  }

  private async finishSignIn(underWay: NonNullable<KestrelConnect['signInUnderWay']>, result: { code: string } | { error: string }): Promise<void> {
    if (this.signInUnderWay !== underWay) return;
    try {
      if ('error' in result) throw new Error(result.error);
      const tokens = await this.deps.identity.exchange(result.code, underWay.request);
      if (this.signInUnderWay !== underWay) return;
      await this.adopt(tokens);
    } catch (error) {
      if (this.signInUnderWay !== underWay) return;
      this.accountError = message(error);
      if (!this.data.tokens) this.account = { state: 'signed-out', reason: this.accountError };
    } finally {
      if (this.signInUnderWay === underWay) this.signInUnderWay = null;
    }
    this.follow();
    this.changed();
  }

  /** The sign-in's tokens are this computer's: kept in the protected store, with its device when the account is the same. */
  private async adopt(tokens: StoredTokens): Promise<void> {
    if (this.kind === 'app') {
      const id = accountId(tokens);
      if (this.data.deviceAccount && this.data.deviceAccount !== id) {
        throw new Refused('This store belongs to another account. Add or switch accounts in the desktop app.');
      }
      this.deps.claimAccount?.(id);
      const { accounts: _accounts, ...local } = this.data;
      const returning = local.deviceAccount === id || local.device?.subject === tokens.subject;
      const next = {
        ...local, device: returning ? local.device : null,
        deviceAccount: id, accountEmail: tokens.email, tokens,
        enabled: returning ? this.enabled : true,
        sharing: this.sharing,
      };
      await this.changeAccount(next);
      return;
    }
    const device = this.data.device?.subject === tokens.subject ? this.data.device : null;
    await this.save({ ...this.data, tokens, device });
    this.account = { state: 'signed-in', email: tokens.email };
  }

  /**
   * Begins a worker node's sign-in (worker-nodes.md, section 5): a device authorization grant, whose address and
   * short code the person opens on any device. Polled in the background until it ends; the account's state says how.
   */
  async signInWithCode(): Promise<DeviceSignInPrompt> {
    if (this.deps.unavailable) throw new Refused(this.deps.unavailable);
    if (CONNECT_SIGN_IN[this.kind].grant !== 'device') throw new Refused('This computer signs in to Kestrel Connect through the browser.');
    if (this.account.state === 'signed-in') throw new Refused(`Already signed in as ${this.account.email}. Sign out first to use another account.`);
    if (this.deviceSignIn) return promptOf(this.deviceSignIn.request);
    let request: DeviceAuthorization;
    try {
      request = await this.deps.identity.deviceAuthorize();
    } catch (error) {
      throw new Refused(`Kestrel Connect could not be reached to sign in: ${message(error)}`);
    }
    const underWay = { request, abort: new AbortController() };
    this.deviceSignIn = underWay;
    this.account = { state: 'signing-in', url: request.verificationUriComplete ?? request.verificationUri };
    this.changed();
    void pollDeviceGrant({ identity: this.deps.identity, ...(this.deps.now ? { now: this.deps.now } : {}) }, request, underWay.abort.signal)
      .then(
        async (tokens) => {
          if (this.deviceSignIn === underWay) await this.adopt(tokens);
        },
        (error: unknown) => {
          if (this.deviceSignIn === underWay) this.account = { state: 'signed-out', reason: message(error) };
        },
      )
      .finally(() => {
        if (this.deviceSignIn !== underWay) return;
        this.deviceSignIn = null;
        this.follow();
        this.changed();
      });
    return promptOf(request);
  }

  cancelSignIn(): void {
    if (this.switching) return;
    const device = this.deviceSignIn;
    const underWay = this.signInUnderWay;
    if (!underWay && !device) return;
    this.deviceSignIn = null;
    device?.abort.abort();
    this.signInUnderWay = null;
    underWay?.callback.close();
    if (!this.data.tokens) this.account = { state: 'signed-out', reason: null };
    this.changed();
  }

  /** Removed from the account by another device (the relay says so): the device and the key are dropped, and nothing is dialled. */
  private async dropRemoved(): Promise<void> {
    this.removedFromAccount = true;
    this.keys.reset();
    this.join.reset();
    this.clearVaultReplicas();
    await this.save({ ...this.data, device: null, attentionToken: undefined });
  }

  /** Whether another device removed this computer from the account, and it has not joined again since. */
  wasRemoved(): boolean {
    return this.removedFromAccount;
  }

  /** Whether this computer is in the account now: let in, by the keyring it holds or last accepted, and not removed since. */
  inAccount(): boolean {
    const device = this.myDevice();
    return !this.removedFromAccount && device !== null && (this.keys.ready() !== null || this.keys.member(device.id) !== null);
  }

  /** Starts afresh after a removal: the link dials again and this computer is registered as a new device, to ask to join. */
  rejoin(): void {
    this.removedFromAccount = false;
    this.link.stop();
    this.follow();
    this.changed();
  }

  private accountChoices(): NonNullable<ConnectView['accounts']> {
    const { tokens, deviceAccount, accountEmail, accountNickname } = this.data;
    const id = tokens ? accountId(tokens) : deviceAccount;
    const email = tokens?.email ?? accountEmail;
    if (!id || !email) return [];
    const nickname = accountNickname ?? tokens?.nickname;
    return [{ id, email, ...(nickname ? { nickname } : {}), active: Boolean(tokens), expired: !tokens,
      needsAttention: this.isSetupFinished() && this.join.requests().some(
        (request) => request.expiresAt > (this.deps.now?.() ?? Date.now()) && ['waiting', 'typing', 'showing'].includes(request.state),
      ) }];
  }

  private async travellingFactoryStores(): Promise<string[]> {
    const source = this.deps.factoryStores;
    if (!source?.on()) return [];
    const [factories, keptOff, book] = await Promise.all([
      source.factories(), keptJobProjects(source.workspace, await this.currentKeptOff()), source.workspace.factories.book(),
    ]);
    const sharing = factoryStoreSharing(book);
    return factories.filter((factory) => !sharing.get(factory.id)?.withdrawn && !factoryStays(factory, { keptOff, me: this.deviceIdHere() ?? '' })).map(({ id }) => id);
  }

  async factoryStoreLocation(factory: string): Promise<'local' | 'waiting' | 'account'> {
    if (!this.factoryStores || !this.data.tokens || !(await this.travellingFactoryStores()).includes(factory)) return 'local';
    const key = this.keys.ready();
    return key && await this.factoryStores.ready(factory, key) ? 'account' : 'waiting';
  }

  isSetupFinished(): boolean {
    return !this.finishingSetup && (this.data.setupFinished ?? !this.deps.setupRequired);
  }

  mayAdoptProjects(): boolean {
    return this.isSetupFinished() && this.data.adoptProjects !== false;
  }

  finishSetup(choices: Partial<SetupPermissions> = {}): Promise<ConnectView> {
    return this.writeSetupPermissions(choices, true);
  }

  setSetupPermissions(choices: Partial<SetupPermissions>): Promise<ConnectView> {
    return this.writeSetupPermissions(choices, false);
  }

  private writeSetupPermissions(choices: Partial<SetupPermissions>, finish: boolean): Promise<ConnectView> {
    const work = this.permissionWrites.then(() => this.accountRequest(async () => {
      if (finish && this.isSetupFinished()) return this.view();
      if (finish && !this.inAccount()) throw new Refused('Let this computer into your account before finishing setup.');
      if (!finish && (!this.isSetupFinished() || !this.data.tokens)) throw new Refused('Finish setting up this account before changing setup permissions.');
      const { allowJobs, syncSettings = this.data.syncSettings, adoptProjects = this.data.adoptProjects } = choices;
      const previous = {
        setupFinished: this.data.setupFinished,
        syncSettings: this.data.syncSettings,
        adoptProjects: this.data.adoptProjects,
        withdrawSetupRecord: this.data.withdrawSetupRecord,
      };
      const previousJobs = this.allowJobs;
      const withdrawSetupRecord = syncSettings === false && (previous.withdrawSetupRecord || (!finish && previous.syncSettings !== false));
      this.finishingSetup = finish;
      try {
        if (allowJobs !== undefined) this.allowJobs = (await this.remoteStarts.setAllowed(allowJobs)).allowed;
        await this.save({ ...this.data, setupFinished: true, syncSettings, adoptProjects, withdrawSetupRecord });
      } catch (error) {
        await this.save({ ...this.data, ...previous }).catch(() => undefined);
        if (this.allowJobs !== previousJobs) await this.remoteStarts.setAllowed(previousJobs);
        throw error;
      } finally {
        this.finishingSetup = false;
      }
      this.changed();
      if (choices.syncSettings !== undefined) {
        if (syncSettings === true) this.setup?.reset();
        if (!finish) this.offers?.kick();
      }
      if (finish) this.inflight.track(this.linkUp(), 'could not start Connect after setup');
      else if (choices.syncSettings === true) {
        this.setupRefresh();
      } else if (withdrawSetupRecord) this.withdrawSetupRecord();
      return this.view();
    }));
    this.permissionWrites = work.catch(() => undefined);
    return work;
  }

  /** A withdrawal is owed and the link is up: it is made now (one at a time, through the one runner). */
  private withdrawSetupRecord(): void {
    if (!this.data.withdrawSetupRecord || this.link.link.state !== 'connected') return;
    void this.withdrawal.run();
  }

  private async withdrawPass(): Promise<void> {
    // No longer owed (sync switched back on, another account) or not connected (the link coming up asks again).
    if (!this.data.withdrawSetupRecord || this.link.link.state !== 'connected') {
      this.withdrawFailures = 0;
      return;
    }
    const work = this.permissionWrites.then(() => this.accountRequest(async () => {
      const key = this.keys.ready();
      if (!this.data.withdrawSetupRecord || !key || !this.setup) return;
      await this.setup.withdraw(key);
      await this.save({ ...this.data, withdrawSetupRecord: false });
    }));
    this.permissionWrites = work.catch(() => undefined);
    await work;
    this.withdrawFailures = 0;
  }

  /**
   * A withdrawal failed (the service, this computer's own files or settings could not be read): what was published
   * is still online with sync off, and nothing else would ask again while the link stays up. So it is tried again
   * by itself, `withdrawRetryMs` later and twice as long after each failure up to `WITHDRAW_RETRY_MAX_MS`, for as
   * long as it is owed and the link is up. The pass itself does nothing once it is no longer owed.
   */
  private withdrawFailed(error: unknown): void {
    console.error(`[kestrel] could not withdraw this computer’s set-up record: ${message(error)}`);
    if (!this.data.withdrawSetupRecord || this.link.link.state !== 'connected') return;
    const delay = Math.min((this.deps.withdrawRetryMs ?? WITHDRAW_RETRY_MS) * 2 ** this.withdrawFailures, WITHDRAW_RETRY_MAX_MS);
    this.withdrawFailures += 1;
    this.withdrawal.later(delay, undefined, { retry: true });
  }

  assertAccountStable(): void {
    if (this.switching) throw new Refused('A Connect account change is already under way.');
  }

  async accountRequest<T>(run: () => Promise<T>): Promise<T> {
    this.assertAccountStable();
    const request = run();
    this.accountRequests.add(request);
    try {
      return await request;
    } finally {
      this.accountRequests.delete(request);
    }
  }

  async setAccountNickname(id: string, nickname: string): Promise<ConnectView> {
    if (this.kind !== 'app') throw new Refused('Account nicknames are available on desktop.');
    this.assertAccountStable();
    if (!this.data.tokens || accountId(this.data.tokens) !== id) throw new Refused('The Connect account changed. Edit its nickname again.');
    await this.save({ ...this.data, accountNickname: nickname.trim() });
    this.changed();
    return this.view();
  }

  private async changeAccount(next: Omit<VaultData, 'accounts'>, options: { forget?: boolean; expired?: string } = {}): Promise<void> {
    this.assertAccountStable();
    this.switching = true;
    this.accountError = null;
    this.changed();
    try {
      await this.attentionWriting;
      if (this.isSetupFinished() && this.attentionStarted && this.myDevice() && !options.expired) {
        if (next.tokens && this.data.tokens && accountId(next.tokens) === accountId(this.data.tokens)) {
          next = { ...next, attentionToken: this.data.attentionToken };
        }
        const call = this.attentionCall();
        if (this.attentionPublished?.active) await call('PUT', '/attention', { needsAttention: false }).catch(() => undefined);
        if (options.forget && this.kind === 'app') {
          await call('DELETE', '/attention/subscription').catch(() => undefined);
        }
      }
      this.switchingView = this.view();
      this.blocked = true;
      this.generation++;
      // What is still being asked of the service for the outgoing account is given up, not waited for: a call may
      // take two minutes to time out, and a sign-out that waited that long was lost when the person quit meanwhile.
      this.accountCalls.abort(new SignInEnded('The Connect account changed.'));
      this.accountCalls = new AbortController();
      this.attentionPublished = null;
      this.link.stop();
      this.dispatcher?.dispatch.close();
      this.dispatcher = null;
      await Promise.allSettled([this.refreshing, this.registering, ...this.accountRequests, ...this.serviceWrites]);
      // Drain running readers before clearing the remote database rows.
      await this.inflight.settled();
      await this.clearAccountView();
      await this.writes;
      // The old account's calls have ended (and a late answer is refused by the call): its numbers go with it.
      this.feed.forgetAccount();
      this.recordReads.forget();
      this.writtenPlaintext.clear();
      if (next.tokens && this.kind === 'app') next = {
        ...next, enabled: next.enabled ?? true, sharing: next.sharing ?? { ...DEFAULT_HELD_PREFS, shared: [] },
      };
      const data = next;
      await this.deps.vault.write(data);
      this.data = data;
      if (this.kind === 'app') {
        this.sharing = next.sharing ?? DEFAULT_HELD_PREFS;
        if (next.tokens && next.device) this.held?.reconcileSharing();
      }
      if (next.tokens && next.enabled !== undefined) this.enabled = next.enabled;
      this.account = next.tokens ? { state: 'signed-in', email: next.tokens.email } : { state: 'signed-out', reason: options.expired ?? null };
    } catch (error) {
      this.accountError = message(error);
      throw error;
    } finally {
      this.switchingView = null;
      this.blocked = false;
      this.switching = false;
      this.follow();
      this.kickAttention(true);
      this.inflight.track(this.refreshProjectIds(), 'could not read Connect projects');
      this.changed();
    }
  }

  private clearVaultReplicas(): void {
    try {
      this.secretSync?.purgeReplicas();
    } catch {
      console.error('[kestrel] Vault could not clear received copies.');
    }
  }

  private async clearAccountView(): Promise<void> {
    this.clearVaultReplicas();
    await this.keys.settled();
    this.keys.reset();
    this.join.reset();
    this.setup?.reset();
    this.remote.reset();
    await this.seen?.forget();
    await this.arrangement?.forget();
    await this.followups?.forget();
    await this.scopes?.forget();
    await this.jobs?.forget();
    await this.agents?.forget();
    await this.cleanup?.forget();
    await this.settingsSync?.forget();
    await this.mcpSync?.forget();
    await this.artifactFolders?.forget();
    await this.bearings?.forget();
    await this.offers?.forget();
    await this.replica?.forget();
    await this.projects?.forget();
    // Signed out: nothing of the account stays, other computers' files included.
    this.projectFiles?.forget();
    await this.held?.forget();
    await this.push?.forget();
    for (const device of this.accountDevices) this.values?.dropDevice(device.id);
    this.accountDevices = [];
    this.devicesRead = false;
    this.statuses.forget();
    this.ownStatus = null;
    this.removedFromAccount = false;
    this.nameProblem = null;
  }

  async signOut(): Promise<ConnectView> {
    if (this.signInStarting) throw new Refused('A browser sign-in is starting.');
    this.assertAccountStable();
    this.cancelSignIn();
    const tokens = this.data.tokens;
    const { accounts: _accounts, attentionToken: _attentionToken, ...current } = this.data;
    await this.changeAccount({ ...current, ...(tokens ? { deviceAccount: accountId(tokens) } : {}), enabled: this.enabled, tokens: null }, { forget: true });
    if (tokens) void this.deps.identity.revoke(tokens).catch(() => undefined);
    return this.view();
  }

  /**
   * This computer leaves the account for good (`kestrel node uninstall`): the service removes it as Remove does from
   * another device, which leaves the key's rotation due for the next device that may rotate it; then it signs out
   * and forgets its device keys. Nothing is dropped when the service refuses: the caller deletes nothing then.
   */
  async leaveAccount(): Promise<'left' | 'not-signed-in'> {
    const device = this.data.device;
    if (!this.data.tokens) {
      this.clearVaultReplicas();
      return 'not-signed-in';
    }
    if (device) {
      try {
        await this.signedIn((token) => this.deps.service.removeDevice(token, device.id));
      } catch (error) {
        throw new Refused(`Kestrel Connect could not remove this computer from your account: ${message(error)} Try again when it is connected, or remove it from another device.`);
      }
    }
    await this.signOut();
    await this.save({ ...this.data, device: null, attentionToken: undefined });
    return 'left';
  }

  private async endSignIn(reason: string): Promise<void> {
    if (this.switching) return;
    const { accounts: _accounts, attentionToken: _attentionToken, ...current } = this.data;
    await this.changeAccount({ ...current, ...(current.tokens ? { deviceAccount: accountId(current.tokens) } : {}), enabled: this.enabled, tokens: null }, { expired: reason });
  }

  /** A current access token, renewed when it is about to expire or when `fresh`. */
  async accessToken(fresh = false, goodFor = FRESH_FOR_MS): Promise<string> {
    if (this.blocked) throw new SignInEnded('The Connect account changed.');
    const generation = this.generation;
    const tokens = this.data.tokens;
    if (!tokens) throw new SignInEnded('Nobody is signed in.');
    const now = this.deps.now?.() ?? Date.now();
    if (!fresh && tokens.accessExpiresAt - now > goodFor) return tokens.accessToken;
    this.refreshing ??= (async () => {
      try {
        const renewed = await this.deps.identity.refresh(tokens);
        if (accountId(renewed) !== accountId(tokens)) throw new SignInEnded('The sign-in identity changed.');
        if (this.data.tokens === tokens) await this.save({ ...this.data, tokens: renewed });
        if (generation !== this.generation) throw new SignInEnded('The Connect account changed.');
        return renewed;
      } finally {
        this.refreshing = null;
      }
    })();
    return (await this.refreshing).accessToken;
  }

  /** This computer's id on the signed-in account, registering it (with new keys) the first time. */
  async deviceId(): Promise<string> {
    if (this.blocked) throw new SignInEnded('The Connect account changed.');
    const generation = this.generation;
    const tokens = this.data.tokens;
    if (!tokens) throw new SignInEnded('Nobody is signed in.');
    const device = this.data.device;
    if (device && device.subject === tokens.subject) return device.id;
    this.registering ??= (async () => {
      try {
        const keys = device?.subject === tokens.subject ? device : newIdentity();
        // Another account than the one this computer was in: nothing of the old one stays.
        if (device) {
          await this.seen?.forget();
          await this.arrangement?.forget();
          await this.followups?.forget();
          await this.scopes?.forget();
          await this.jobs?.forget();
          await this.agents?.forget();
          await this.cleanup?.forget();
          await this.settingsSync?.forget();
          await this.mcpSync?.forget();
          await this.artifactFolders?.forget();
          await this.bearings?.forget();
          await this.offers?.forget();
          await this.replica?.forget();
          await this.projects?.forget();
          this.projectFiles?.forget();
        }
        const identity = { signing: keys.signing, agreement: keys.agreement };
        const registered = await this.signedIn((token) => this.deps.service.registerDevice(token, this.name(), deviceKindFor(this.kind), publicIdentity(identity)));
        if (generation !== this.generation) throw new SignInEnded('The Connect account changed.');
        const stored: StoredDevice = { subject: tokens.subject, id: registered.id, name: registered.name, signing: keys.signing, agreement: keys.agreement };
        await this.save({ ...this.data, device: stored, keysPut: stored.id });
        // The service has the name now: it was given at registration.
        if (this.given.unsent && registered.name === this.name()) await this.saveGiven({ ...this.given, unsent: false });
        return stored.id;
      } finally {
        this.registering = null;
      }
    })();
    return this.registering;
  }

  /** This computer's stored device, for part B's keys. */
  device(): StoredDevice | null {
    return this.data.device;
  }

  /** Asks again to be let into the account, with a new nonce. */
  async askToJoin(): Promise<ConnectView> {
    if (this.keys.ready()) throw new Refused('This computer is in your account already.');
    await this.join.ask();
    return this.view();
  }

  /** Step 8a: the second code, shown on the device that let this computer in, typed here. */
  async confirmJoin(code: string): Promise<ConnectView> {
    await this.join.confirm(code);
    return this.view();
  }

  /** Step 8a, cancelled: the key offered is not kept. */
  async cancelJoin(): Promise<ConnectView> {
    await this.join.cancel();
    return this.view();
  }

  /** The second code was typed on the new device: it stops being shown here. */
  dismissRequest(id: string): ConnectView {
    this.join.dismiss(id);
    return this.view();
  }

  /** Opens another device's request here, so the code it shows can be typed. */
  openRequest(id: string): ConnectView {
    this.join.open(id);
    return this.view();
  }

  /** The code typed for a request: the device is let in when it is right. */
  async typeCode(id: string, code: string): Promise<ConnectView> {
    await this.join.type(id, code);
    return this.view();
  }

  /** Not me: the request is refused. */
  async refuseRequest(id: string): Promise<ConnectView> {
    await this.join.refuse(id);
    return this.view();
  }

  /** This computer's name: the one the user gave, or the host name. A label only, never identity. */
  name(): string {
    return this.given.name ?? this.deps.computerName;
  }

  private async saveGiven(given: GivenName): Promise<void> {
    this.given = given;
    await this.deps.settings.putSetting(COMPUTER_NAME_KEY, JSON.stringify(given));
  }

  /**
   * The account's other computers a session may be started on from here (issue 52): every desktop and worker node of
   * the keyring this computer accepted but itself, by name. Empty while not connected or with no account.
   */
  otherComputers(): { id: string; name: string }[] {
    const me = this.myDevice()?.id;
    return this.trustedComputers().filter((d) => d.id !== me);
  }

  /**
   * The account's computers as something saved names them (agent-contract computers/account-computers.ts): `read` only
   * once the service's list was, for the names in the keyring are from when each computer joined, and one renamed since
   * is still called by its old name there.
   */
  namedComputers(): AccountComputers {
    const me = this.myDevice()?.id;
    // The account is being switched or signed out of: whose computers these are is not known now.
    if (this.blocked) return { state: 'unread', here: null, computers: [] };
    if (!me) return NO_ACCOUNT_COMPUTERS;
    const trusted = this.trustedComputers();
    const others = trusted.filter((c) => c.id !== me);
    return { state: this.devicesRead && others.length < trusted.length ? 'read' : 'unread', here: me, computers: [{ id: me, name: this.name() }, ...others] };
  }

  /**
   * The account's computers this one trusts, itself included. After a restart the device list is empty until Kestrel
   * Connect answers; until then the keyring last accepted says who they are, as it does for `AccountKeys.member`. Read
   * as "no other computers", that gap withheld granted Vault secrets and dropped the other computers' projects.
   */
  private trustedComputers(): { id: string; name: string }[] {
    const listed = this.devicesRead ? this.accountDevices : this.keys.trustedDevices();
    return listed
      .filter((d) => (d.kind === undefined || isComputerKind(d.kind)) && !this.removedHere.has(d.id) && this.keys.member(d.id) !== null)
      .map((d) => ({ id: d.id, name: d.name || 'another computer' }));
  }

  /**
   * The memberships of the keyring this computer holds now (each device with when it was added), its own, and where the
   * keyring stands, or null while it holds none: the signed list artifacts' clean-up proves a membership has ended by (in
   * a keyring it saw before, not in a newer one). Never the account's device list, which may lag a computer that joined.
   */
  accountComputers(): { devices: string[]; self: string | null; generation: number; version: number } | null {
    const me = this.myDevice()?.id;
    const at = this.isSetupFinished() ? this.keys.keyringAt() : null;
    const entries = at ? this.keys.memberEntries() : [];
    if (!me || !at || entries.length === 0) return null;
    const own = entries.find((e) => e.id === me);
    return { devices: entries.map((e) => membershipName(e.id, e.addedAt)), self: own ? membershipName(own.id, own.addedAt) : null, ...at };
  }

  /** This computer's registered device on the signed-in account, or null. */
  /** This computer's id in the account, or null while it is in none (Bearings' lead, bearings/start.ts). */
  /**
   * This computer's status beat, sealed under the current key and bound to its device id; null (nothing sent) with no
   * ready key or nothing measured. The body is never logged.
   */
  private async statusBody(): Promise<string | null> {
    const id = this.deviceIdHere();
    const key = this.isSetupFinished() ? this.keys.ready() : null;
    if (!id || !key) return null;
    const load = await this.loadSampler().sample();
    // The key may have rotated while measuring: seal under the one current now.
    const now = this.keys.ready();
    const body = load && now ? sealStatus(now, id, load) : null;
    if (load && body) {
      this.ownStatus = { load, at: this.deps.now?.() ?? Date.now() };
      this.statusPush.changed();
    }
    return body;
  }

  private loadSampler(): { sample(): Promise<MachineLoad | null> } {
    this.sampler ??= this.deps.loadSampler ?? new LoadSampler();
    return this.sampler;
  }

  /**
   * When the next live status shown stops counting as live: another computer's, or this computer's own, which the
   * service never sends back, so a silent beat here turns this computer not live in the windows too (review, finding 2).
   */
  private nextAgeing(now = this.deps.now?.() ?? Date.now()): number | null {
    const others = this.statuses.nextAgeing(now);
    const own = this.ownStatus ? this.ownStatus.at + LIVE_BEATS * (this.link.statusMs ?? DEFAULT_STATUS_MS) : null;
    const ownNext = own !== null && own >= now ? own : null;
    if (others === null) return ownNext;
    return ownNext === null ? others : Math.min(others, ownNext);
  }

  /**
   * This computer in the view: its own last status (what it measured and sent, or the service's copy when that is newer)
   * and whether it takes work by what it last published, read by the one rule other computers' rows use.
   */
  private hereDevice(d: ServiceDevice, inAccount: boolean, now: number): ConnectDevice {
    const listed = this.statuses.of(d.id, now);
    const own = this.loadHere(now);
    const beat = own && (!listed || own.at >= listed.at) ? own : listed;
    const published = this.offers?.published();
    return { id: d.id, name: d.name, kind: d.kind, inAccount, connected: this.channel.connected(d.id), here: true, beat, ...(published ? { takesWork: takesWorkOf(d.name, published).takesWork === true } : {}) };
  }

  /** This computer's own last status, as it was measured and sent; null before the first one. */
  loadHere(now = this.deps.now?.() ?? Date.now()): MachineStatus | null {
    const own = this.ownStatus;
    return own ? { ...own, live: isLive(own.at, now, this.link.statusMs ?? DEFAULT_STATUS_MS) } : null;
  }

  /** The account's other computers' latest status by id (`{ load, at, live }`, or null), from what is held: no fetch. */
  loads(): Map<string, MachineStatus | null> {
    return this.statuses.loads();
  }

  deviceIdHere(): string | null {
    return this.myDevice()?.id ?? null;
  }

  private myDevice(): StoredDevice | null {
    if (this.blocked) return null;
    const device = this.data.device;
    return device && device.subject === this.data.tokens?.subject ? device : null;
  }

  /**
   * Names this computer (empty: its host name). Kept here at once, Connect on or off; told to the service now
   * when the link is up, else when it is next up. A name the service did not take is kept, with why.
   */
  async setComputerName(text: string): Promise<ConnectView> {
    const name = nameOrRefuse(text);
    await this.saveGiven({ name, unsent: true });
    this.nameProblem = null;
    await this.sendName();
    this.changed();
    return this.view();
  }

  /** Tells the service this computer's name when it has not been told it yet. */
  private async sendName(): Promise<void> {
    const device = this.myDevice();
    if (!this.given.unsent || !device || this.link.link.state !== 'connected') return;
    const name = this.name();
    try {
      await new JoinApi(this.call()).rename(device.id, name);
      // Typed again while it went: the newer one is sent next time.
      if (this.name() === name) await this.saveGiven({ ...this.given, unsent: false });
      this.nameProblem = null;
      this.inflight.track(this.refreshDevices(), "could not read the account's devices");
    } catch (error) {
      this.nameProblem = `Kestrel Connect could not take the new name yet: ${message(error)} It is used here, and sent again when Connect reconnects.`;
    }
  }

  /** Renamed from another device: the service's name for this computer is taken as its own, unless one typed here waits. */
  private async adoptName(): Promise<void> {
    const device = this.myDevice();
    const listed = device ? this.accountDevices.find((d) => d.id === device.id) : undefined;
    if (!listed || this.given.unsent || listed.name === this.name()) return;
    await this.saveGiven({ name: listed.name === this.deps.computerName ? null : listed.name, unsent: false });
  }

  /** Renames a device of the account (this computer's own row is its name field). A label only: nothing about trust changes. */
  async renameDevice(deviceId: string, text: string): Promise<ConnectView> {
    if (deviceId === this.myDevice()?.id) return this.setComputerName(text);
    if (this.link.link.state !== 'connected') throw new Refused('Connect this computer to rename the devices of your account.');
    if (!this.accountDevices.some((d) => d.id === deviceId)) throw new Refused('That device is not on your account.');
    const name = nameOrRefuse(text);
    if (!name) throw new Refused('A device needs a name.');
    try {
      await new JoinApi(this.call()).rename(deviceId, name);
    } catch (error) {
      throw new Refused(`Kestrel Connect could not rename it: ${message(error)}`);
    }
    this.accountDevices = this.accountDevices.map((d) => (d.id === deviceId ? { ...d, name } : d));
    this.changed();
    this.inflight.track(this.refreshDevices(), "could not read the account's devices");
    return this.view();
  }

  /**
   * Removes a device: its access to this computer ends at once, it is removed from the account, and
   * the account key is rotated so it cannot read what is held from now on. No Undo: it asks first.
   */
  async removeDevice(deviceId: string): Promise<ConnectView> {
    if (deviceId === this.data.device?.id) throw new Refused('This computer cannot remove itself. Sign out, or remove it from another device.');
    if (this.link.link.state === 'connected' && !this.accountDevices.some((d) => d.id === deviceId)) throw new Refused('That device is not on your account.');
    // Denied at once, then stored, and only then is the service asked: whatever it answers, the removal holds here after
    // a restart. A write that failed stops it while the device is still listed, so removing it again stores it again.
    const stored = this.save({ ...this.data, removed: [...new Set([...this.removedHere, deviceId])] }).then(() => true, () => false);
    this.values?.dropDevice(deviceId);
    this.channel.remove(deviceId);
    this.caller.remove(deviceId);
    if (!(await stored)) throw new Refused('The device is still on your account, and can reach this computer again after a restart: Kestrel could not save the removal here. Check that the disk is not full and remove it again, or remove it from another of your computers.');
    if (this.data.tokens) {
      try {
        await this.signedIn((token) => this.deps.service.removeDevice(token, deviceId));
      } catch (error) {
        throw new Refused(`The device can no longer reach this computer, but Kestrel Connect could not remove it from your account: ${message(error)} Remove it again when Connect is back.`);
      }
      this.accountDevices = this.accountDevices.filter((d) => d.id !== deviceId);
      this.seen?.kick();
      this.arrangement?.kick();
      this.followups?.kick();
      this.scopes?.kick();
      this.jobs?.kick();
      this.agents?.kick();
      this.cleanup?.kick();
      this.settingsSync?.kick();
      this.mcpSync?.kick();
      this.artifactFolders?.kick();
      this.bearings?.kick();
      this.offers?.kick();
      this.replica?.kick();
      this.projects?.kick();
      if (this.link.link.state === 'connected') {
        // The key changes at once, whatever a re-seal under way is doing: that one goes on under the new key.
        this.inflight.track(this.keys.sync().then(() => void this.resealing.run()), 'could not rotate the account key');
      }
    }
    return this.view();
  }

  async close(): Promise<void> {
    // Quitting: what the phone reads while this computer is away is written first, while the link is still up, waited
    // for at most `PHONE_FLUSH_MS` (inside the server's shutdown deadline).
    await this.held?.flushPhone().catch((error: unknown) => console.error(`[kestrel] could not write the phone's records before quitting: ${message(error)}`));
    this.attentionStarted = false;
    this.unwatchProjects?.();
    this.cancelSignIn();
    await this.attention.close();
    await this.withdrawal.close();
    await this.resealing.close();
    if (this.attentionPublished?.active && this.myDevice()) {
      await this.attentionCall()('PUT', '/attention', { needsAttention: false }).catch(() => undefined);
    }
    await this.expiry;
    await this.permissionWrites;
    this.link.stop();
    this.statusPush.stop();
    this.caller.close();
    await this.secretSync?.close();
    this.dispatcher?.dispatch.close();
    this.dispatcher = null;
    await this.held?.close();
    await this.seen?.close();
    await this.arrangement?.close();
    await this.followups?.close();
    await this.scopes?.close();
    await this.jobs?.close();
    await this.agents?.close();
    this.stopFactoryStoresWatch?.();
    await this.factoryStores?.close();
    await this.artifacts?.close();
    await this.cleanup?.close();
    await this.settingsSync?.close();
    this.stopMcpWatch?.();
    await this.mcpSync?.close();
    await this.artifactFolders?.close();
    await this.bearings?.close();
    await this.offers?.close();
    await this.replica?.close();
    await this.projects?.close();
    this.push?.close();
    this.stopRemoteStartsWatch?.();
    this.listeners.clear();
    await this.writes;
  }
}
