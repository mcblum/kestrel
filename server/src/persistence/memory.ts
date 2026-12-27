import type { StoredStoreItem } from '../shared/factory-store-replica.ts';
import { canonicalStoreJson, storeRecordBytes, type StoreCollectedSummary, type StoreCollection, type StoreRecord, type StoreQuery, type StoreCountQuery, type StoreUsage } from '@kestrel/agent-contract/factories';
import { indexedFollowups } from '../followups/indexed.ts';
// In-memory provider. It exists to keep the facade honest: the same contract tests run against
// this and SQLite, so nothing above the facade can come to depend on SQL.
import type { WorkstreamPatch } from './types.ts';
import type { Agent, Group, Link, Pin, PinKind, Project, ProjectFolder, RequestLink, Session, SessionRequestLink, SessionWait, TagRow, Workstream } from '@kestrel/agent-contract/core';
import type { PullRequestState } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { withSettledDefault } from '@kestrel/agent-contract/projects';
import { pinKey, type PinRef } from '@kestrel/agent-contract/sidebar';
import type { AccountChunk, AccountHead } from '@kestrel/agent-contract/computers';
import type { ProjectInstructions } from '@kestrel/agent-contract/projects';
import type { ProjectFileRow } from '@kestrel/agent-contract/projects';
import type { AgentPart } from '@kestrel/factories';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { ArrivalRecord } from '@kestrel/agent-contract/sessions';
import type { ArtifactRecord } from '@kestrel/agent-contract/artifacts';
import { needsClassification, type MomentMark, type SessionMoments } from '@kestrel/bearings';
import type { SpendRow } from '@kestrel/bearings';
import { createLocalPersistence } from './local.ts';
import { owesWake } from '../shared/wake-owed.ts';
import type { LocalDriver, Persistence, SessionPatch, StoredDetail } from './types.ts';

interface Data {
  projects: Project[];
  groups: Group[];
  sessions: Session[];
  links: Link[];
  details: Map<string, StoredDetail>;
  /** Every agent conversation id a session held, or a fork was given (`rememberAgentSessionId`). */
  agentIds: Set<string>;
  settings: Map<string, string>;
  tags: Map<string, readonly string[]>;
  pins: Pin[];
  requests: Map<string, readonly RequestLink[]>;
  workstreams: Workstream[];
  waits: SessionWait[];
  accountSessions: Map<string, AccountHead>;
  accountDetails: Map<string, readonly AccountChunk[]>;
  accountRecords: Map<string, string>;
  instructions: Map<string, ProjectInstructions>;
  projectFiles: Map<string, readonly ProjectFileRow[]>;
  reviewPosts: Map<string, number>;
  moments: Map<string, SessionMoments>;
  spend: Map<string, SpendRow>;
  bearingsSettings: string | null;
  agentParts: Map<string, AgentPart>;
  runs: Map<string, Run>;
  storeItems: Map<string, StoredStoreItem>;
  store: Map<string, { factory: string; collection: string; record: StoreRecord }>;
  arrivals: Map<string, ArrivalRecord>;
  artifacts: Map<string, ArtifactRecord>;
  artifactKeys: Map<string, { artifactId: string; wrapped: string }>;
  artifactSync: Map<string, string>;
}

const empty = (): Data => ({ projects: [], groups: [], sessions: [], links: [], details: new Map(), agentIds: new Set(), settings: new Map(), tags: new Map(), pins: [], requests: new Map(), workstreams: [], waits: [], accountSessions: new Map(), accountDetails: new Map(), accountRecords: new Map(), instructions: new Map(), projectFiles: new Map(), reviewPosts: new Map(), moments: new Map(), spend: new Map(), bearingsSettings: null, agentParts: new Map(), runs: new Map(), storeItems: new Map(), store: new Map(), arrivals: new Map(), artifacts: new Map(), artifactKeys: new Map(), artifactSync: new Map() });
const copy = (d: Data): Data => ({ projects: [...d.projects], groups: [...d.groups], sessions: [...d.sessions], links: [...d.links], details: new Map(d.details), agentIds: new Set(d.agentIds), settings: new Map(d.settings), tags: new Map(d.tags), pins: [...d.pins], requests: new Map(d.requests), workstreams: [...d.workstreams], waits: [...d.waits], accountSessions: new Map(d.accountSessions), accountDetails: new Map(d.accountDetails), accountRecords: new Map(d.accountRecords), instructions: new Map(d.instructions), projectFiles: new Map(d.projectFiles), reviewPosts: new Map(d.reviewPosts), moments: new Map(d.moments), spend: new Map(d.spend), bearingsSettings: d.bearingsSettings, agentParts: new Map(d.agentParts), runs: new Map(d.runs), storeItems: new Map(d.storeItems), store: new Map(d.store), arrivals: new Map(d.arrivals), artifacts: new Map(d.artifacts), artifactKeys: new Map(d.artifactKeys), artifactSync: new Map(d.artifactSync) });

/** An imported session's mark with the patch's continued, filed and compaction-checked times applied, as SQLite's columns would read; nothing for any other session. */
function importPatch(s: Session, continuedAt: number | undefined, filedAt: number | null | undefined, compactionChecked: number | undefined): Pick<Session, 'importedFrom'> {
  if (!s.importedFrom || (continuedAt === undefined && filedAt === undefined && compactionChecked === undefined)) return {};
  const { filedAt: _was, ...rest } = s.importedFrom;
  const filed = filedAt === undefined ? s.importedFrom.filedAt : (filedAt ?? undefined);
  return { importedFrom: { ...rest, ...(continuedAt !== undefined ? { continuedAt } : {}), ...(filed !== undefined ? { filedAt: filed } : {}), ...(compactionChecked !== undefined ? { compactionChecked } : {}) } };
}

class MemoryDriver implements LocalDriver {
  private data = empty();
  private snapshot: Data | null = null;

  isEmpty() {
    return this.data.projects.length + this.data.sessions.length === 0;
  }
  listProjects() {
    return this.data.projects.map((p) => ({ ...p, folders: [...p.folders] }));
  }
  insertProject(p: Project) {
    this.data.projects = [...this.data.projects, withSettledDefault({ ...p, folders: [...p.folders] })];
  }
  private withFolders(projectId: string, change: (folders: readonly ProjectFolder[]) => ProjectFolder[]) {
    this.data.projects = this.data.projects.map((p) => (p.id === projectId ? withSettledDefault({ ...p, folders: change(p.folders) }) : p));
  }
  setDefaultFolder(projectId: string, folderId: string) {
    this.data.projects = this.data.projects.map((p) => (p.id === projectId && p.folders.some((f) => f.id === folderId) ? { ...p, defaultFolderId: folderId } : p));
  }
  insertFolder(projectId: string, folder: ProjectFolder) {
    this.withFolders(projectId, (folders) => [...folders, folder]);
  }
  deleteFolder(projectId: string, folderId: string) {
    const found = this.data.projects.some((p) => p.id === projectId && p.folders.some((f) => f.id === folderId));
    this.withFolders(projectId, (folders) => folders.filter((f) => f.id !== folderId));
    return found;
  }
  setFolderPath(projectId: string, folderId: string, path: string, isGit: boolean) {
    const found = this.data.projects.some((p) => p.id === projectId && p.folders.some((f) => f.id === folderId));
    this.withFolders(projectId, (folders) => folders.map((f) => (f.id === folderId ? { ...f, path, isGit } : f)));
    return found;
  }
  setFolderOrder(projectId: string, ids: readonly string[]) {
    this.withFolders(projectId, (folders) => [...folders].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)));
  }
  deleteProject(id: string) {
    const before = this.data.projects.length;
    this.data.projects = this.data.projects.filter((p) => p.id !== id);
    // Its instructions and files go with it, as SQLite's cascade has them.
    this.data.instructions = new Map([...this.data.instructions].filter(([k]) => k !== id));
    this.data.projectFiles = new Map([...this.data.projectFiles].filter(([k]) => k !== id));
    return this.data.projects.length < before;
  }
  private hasProject(id: string): boolean {
    return this.data.projects.some((p) => p.id === id);
  }
  projectInstructions(projectId: string) {
    const held = this.data.instructions.get(projectId);
    return held ? { ...held } : null;
  }
  setProjectInstructions(projectId: string, value: ProjectInstructions | null) {
    const next = new Map(this.data.instructions);
    if (!value) next.delete(projectId);
    else if (this.hasProject(projectId)) next.set(projectId, { text: value.text, updatedAt: value.updatedAt });
    this.data.instructions = next;
  }
  listProjectFiles(projectId: string) {
    return (this.data.projectFiles.get(projectId) ?? []).map((f) => ({ ...f }));
  }
  putProjectFile(projectId: string, row: ProjectFileRow) {
    if (!this.hasProject(projectId)) return;
    const was = this.data.projectFiles.get(projectId) ?? [];
    const kept = { ...row };
    const next = was.some((f) => f.id === row.id) ? was.map((f) => (f.id === row.id ? kept : f)) : [...was, kept];
    this.data.projectFiles = new Map(this.data.projectFiles).set(projectId, [...next].sort((a, b) => a.addedAt - b.addedAt));
  }
  deleteProjectFile(projectId: string, id: string) {
    const was = this.data.projectFiles.get(projectId) ?? [];
    if (!was.some((f) => f.id === id)) return false;
    this.data.projectFiles = new Map(this.data.projectFiles).set(projectId, was.filter((f) => f.id !== id));
    return true;
  }
  renameProject(id: string, name: string) {
    const found = this.data.projects.some((p) => p.id === id);
    this.data.projects = this.data.projects.map((p) => (p.id === id ? { ...p, name } : p));
    return found;
  }
  getSetting(key: string) {
    return this.data.settings.get(key) ?? null;
  }
  deleteSetting(key: string) {
    this.data.settings = new Map(this.data.settings);
    this.data.settings.delete(key);
  }
  putSetting(key: string, value: string) {
    this.data.settings = new Map(this.data.settings).set(key, value);
  }
  listGroups() {
    return [...this.data.groups].sort((a, b) => a.createdAt - b.createdAt);
  }
  insertGroup(g: Group) {
    this.data.groups = [...this.data.groups, g];
  }
  renameGroup(id: string, name: string) {
    const found = this.data.groups.some((g) => g.id === id);
    this.data.groups = this.data.groups.map((g) => (g.id === id ? { ...g, name } : g));
    return found;
  }
  setGroupProject(id: string, projectId: string | null) {
    const found = this.data.groups.some((g) => g.id === id);
    this.data.groups = this.data.groups.map((g) => (g.id === id ? { ...g, projectId } : g));
    return found;
  }
  deleteGroup(id: string) {
    this.data.groups = this.data.groups.filter((g) => g.id !== id);
    this.data.sessions = this.data.sessions.map((s) => (s.groupId === id ? { ...s, groupId: null } : s));
  }
  listSessions() {
    return [...this.data.sessions].sort((a, b) => a.createdAt - b.createdAt);
  }
  getSession(id: string) {
    return this.data.sessions.find((s) => s.id === id) ?? null;
  }
  deleteSession(id: string) {
    const found = this.data.sessions.some((s) => s.id === id);
    this.data.sessions = this.data.sessions.filter((s) => s.id !== id);
    this.data.links = this.data.links.filter((l) => l.parentId !== id && l.childId !== id);
    const details = new Map(this.data.details);
    details.delete(id);
    this.data.details = details;
    const tags = new Map(this.data.tags);
    tags.delete(id);
    this.data.tags = tags;
    const requests = new Map(this.data.requests);
    requests.delete(id);
    this.data.requests = requests;
    this.data.workstreams = this.data.workstreams.map((w) => (w.sessionIds.includes(id) ? { ...w, sessionIds: w.sessionIds.filter((s) => s !== id) } : w));
    this.deleteWaitsOf(id);
    const moments = new Map(this.data.moments);
    moments.delete(id);
    this.data.reviewPosts.delete(id);
    this.data.moments = moments;
    this.deleteAgentParts([id]);
    return found;
  }
  insertSession(s: Session) {
    if (this.getSession(s.id)) throw new Error(`duplicate session ${s.id}`);
    // As SQLite's unique index: one session per agent and source id.
    if (s.importedFrom && this.importedSession(s.agent, s.importedFrom.id)) throw new Error(`duplicate import ${s.agent} ${s.importedFrom.id}`);
    this.data.sessions = [...this.data.sessions, s];
  }
  updateSession(id: string, patch: SessionPatch) {
    const { importContinuedAt, importFiledAt, importCompactionChecked, ranBy, ownWorktree, ...rest } = patch;
    const defined = Object.fromEntries(Object.entries(rest).filter(([k, v]) => v !== undefined && !(k === 'worktreeRemoved' && v === null)));
    const found = this.getSession(id) !== null;
    // A removed worktree's path, cleared: as SQLite's NULL, the field is absent.
    const unremoved = (s: Session): Session => (rest.worktreeRemoved === null ? (({ worktreeRemoved: _gone, ...kept }) => kept)(s) : s);
    this.data.sessions = this.data.sessions.map((s) => (s.id === id ? { ...unremoved(s), ...defined, ...(ranBy !== undefined ? { ranBy: ranBy ?? undefined } : {}), ...(ownWorktree !== undefined ? { ownWorktree: ownWorktree ?? undefined } : {}), ...importPatch(s, importContinuedAt, importFiledAt, importCompactionChecked) } : s));
    return found;
  }
  importedSession(agent: Agent, sourceId: string) {
    return this.data.sessions.find((s) => s.agent === agent && s.importedFrom?.id === sourceId) ?? null;
  }
  listAgentSessionIds() {
    return [...this.data.agentIds];
  }
  rememberAgentSessionId(id: string) {
    if (!this.data.agentIds.has(id)) this.data.agentIds = new Set(this.data.agentIds).add(id);
  }
  setSessionsGroup(ids: readonly string[], groupId: string | null, updatedAt: number) {
    const set = new Set(ids);
    this.data.sessions = this.data.sessions.map((s) => (set.has(s.id) ? { ...s, groupId, updatedAt } : s));
  }
  markRunningInterrupted() {
    const n = this.data.sessions.filter((s) => s.state === 'running').length;
    this.data.sessions = this.data.sessions.map((s) => (s.state === 'running' ? { ...s, state: 'interrupted' as const } : s));
    return n;
  }
  listLinks() {
    return [...this.data.links];
  }
  deleteLink(id: string) {
    this.data.links = this.data.links.filter((link) => link.id !== id);
  }
  insertLink(l: Link) {
    if (this.data.links.some((x) => x.childId === l.childId)) throw new Error(`session ${l.childId} already has a parent`);
    this.data.links = [...this.data.links, l];
  }
  listTags(): TagRow[] {
    const order = [...this.data.tags.keys()].sort();
    return order.flatMap((sessionId) => this.data.tags.get(sessionId)!.map((tag) => ({ sessionId, tag })));
  }
  tagsOf(sessionId: string) {
    return [...(this.data.tags.get(sessionId) ?? [])];
  }
  setTags(sessionId: string, tags: readonly string[]) {
    const next = new Map(this.data.tags);
    if (tags.length) next.set(sessionId, [...tags]);
    else next.delete(sessionId);
    this.data.tags = next;
  }
  // The array is the order: a new pin goes on the end, a reorder rearranges it.
  listPins() {
    return [...this.data.pins];
  }
  putPin(p: Pin) {
    if (!this.data.pins.some((x) => x.kind === p.kind && x.id === p.id)) this.data.pins = [...this.data.pins, p];
  }
  setPinOrder(order: readonly PinRef[]) {
    const byKey = new Map(this.data.pins.map((p) => [pinKey(p), p]));
    const placed = order.flatMap((ref) => byKey.get(pinKey(ref)) ?? []);
    const placedKeys = new Set(placed.map(pinKey));
    this.data.pins = [...placed, ...this.data.pins.filter((p) => !placedKeys.has(pinKey(p)))];
  }
  deletePin(kind: PinKind, id: string) {
    const before = this.data.pins.length;
    this.data.pins = this.data.pins.filter((x) => !(x.kind === kind && x.id === id));
    return this.data.pins.length < before;
  }
  listFollowups() {
    return [...this.data.details].flatMap(([sessionId, detail]) => indexedFollowups(sessionId, detail.messages));
  }
  listWakesOwed() {
    return [...this.data.details].flatMap(([sessionId, detail]) => (owesWake(detail) ? [sessionId] : []));
  }
  getDetail(sessionId: string) {
    return this.data.details.get(sessionId) ?? null;
  }
  putDetail(sessionId: string, detail: StoredDetail) {
    this.data.details = new Map(this.data.details).set(sessionId, detail);
    if (typeof detail.agentSessionId === 'string') this.rememberAgentSessionId(detail.agentSessionId);
  }
  listRequestLinks(sessionId: string) {
    return [...(this.data.requests.get(sessionId) ?? [])];
  }
  listAllRequestLinks(): SessionRequestLink[] {
    return [...this.data.requests].flatMap(([sessionId, links]) => links.map((link) => ({ ...link, sessionId })));
  }
  insertRequestLink(sessionId: string, link: RequestLink) {
    if (!this.getSession(sessionId)) throw new Error(`no session ${sessionId}`); // as SQLite's foreign key would
    const linked = this.data.requests.get(sessionId) ?? [];
    if (linked.some((l) => l.host === link.host && l.number === link.number)) return false;
    this.data.requests = new Map(this.data.requests).set(sessionId, [...linked, { ...link }]);
    return true;
  }
  setRequestState(sessionId: string, host: HostKind, number: number, state: PullRequestState) {
    const linked = this.data.requests.get(sessionId) ?? [];
    const target = linked.find((l) => l.host === host && l.number === number);
    if (!target || target.state === state) return false;
    this.data.requests = new Map(this.data.requests).set(sessionId, linked.map((l) => (l === target ? { ...l, state } : l)));
    return true;
  }
  listWorkstreams() {
    return [...this.data.workstreams].sort((a, b) => a.createdAt - b.createdAt).map((w) => ({ ...w, sessionIds: [...w.sessionIds] }));
  }
  insertWorkstream(w: Workstream) {
    this.data.workstreams = [...this.data.workstreams, { ...w, sessionIds: [...w.sessionIds] }];
  }
  updateWorkstream(id: string, patch: WorkstreamPatch) {
    const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const found = this.data.workstreams.some((w) => w.id === id);
    this.data.workstreams = this.data.workstreams.map((w) => (w.id === id ? { ...w, ...defined } : w));
    return found;
  }
  setWorkstreamSessions(id: string, sessionIds: readonly string[]) {
    this.data.workstreams = this.data.workstreams.map((w) => (w.id === id ? { ...w, sessionIds: [...sessionIds] } : w));
  }
  deleteWorkstream(id: string) {
    this.data.workstreams = this.data.workstreams.filter((w) => w.id !== id);
    this.data.waits = this.data.waits.filter((w) => w.workstreamId !== id);
  }
  listWaits() {
    return this.data.waits.map((w) => ({ ...w }));
  }
  putWait(wait: SessionWait) {
    const same = (w: SessionWait) => w.waiterId === wait.waiterId && w.targetId === wait.targetId;
    this.data.waits = this.data.waits.some(same) ? this.data.waits.map((w) => (same(w) ? { ...wait } : w)) : [...this.data.waits, { ...wait }];
  }
  deleteWait(waiterId: string, targetId: string) {
    const before = this.data.waits.length;
    this.data.waits = this.data.waits.filter((w) => w.waiterId !== waiterId || w.targetId !== targetId);
    return this.data.waits.length < before;
  }
  deleteWaitsOf(sessionId: string) {
    this.data.waits = this.data.waits.filter((w) => w.waiterId !== sessionId && w.targetId !== sessionId);
  }
  listAccountSessions() {
    return [...this.data.accountSessions.values()].sort((a, b) => a.createdAt - b.createdAt);
  }
  getAccountSession(id: string) {
    return this.data.accountSessions.get(id) ?? null;
  }
  putAccountSessions(heads: readonly AccountHead[]) {
    const next = new Map(this.data.accountSessions);
    for (const head of heads) next.set(head.id, { ...head });
    this.data.accountSessions = next;
  }
  deleteAccountSessions(ids: readonly string[]) {
    const sessions = new Map(this.data.accountSessions);
    const details = new Map(this.data.accountDetails);
    for (const id of ids) {
      sessions.delete(id);
      details.delete(id);
    }
    this.data.accountSessions = sessions;
    this.data.accountDetails = details;
  }
  listAccountDetails(sessionId: string, from: number, to: number) {
    return (this.data.accountDetails.get(sessionId) ?? []).filter((c) => c.n >= from && c.n < to);
  }
  putAccountDetails(sessionId: string, chunks: readonly AccountChunk[]) {
    const places = new Set(chunks.map((c) => c.n));
    const kept = (this.data.accountDetails.get(sessionId) ?? []).filter((c) => !places.has(c.n));
    this.data.accountDetails = new Map(this.data.accountDetails).set(sessionId, [...kept, ...chunks].sort((a, b) => a.n - b.n));
  }
  deleteAccountDetails(sessionId: string, from: number) {
    const kept = (this.data.accountDetails.get(sessionId) ?? []).filter((c) => c.n < from);
    this.data.accountDetails = new Map(this.data.accountDetails).set(sessionId, kept);
  }
  listAccountRecords(prefix = '') {
    return [...this.data.accountRecords].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => ({ key, value }));
  }
  getAccountRecord(key: string) {
    return this.data.accountRecords.get(key) ?? null;
  }
  putAccountRecord(key: string, value: string) {
    this.data.accountRecords = new Map(this.data.accountRecords).set(key, value);
  }
  deleteAccountRecord(key: string) {
    const next = new Map(this.data.accountRecords);
    next.delete(key);
    this.data.accountRecords = next;
  }
  getMoments(sessionId: string) {
    return this.data.moments.get(sessionId) ?? null;
  }
  putMoments(sessionId: string, record: SessionMoments) {
    if (!this.getSession(sessionId)) return false;
    this.data.moments = new Map(this.data.moments).set(sessionId, record);
    return true;
  }
  listMoments(limit: number) {
    const newest = (r: SessionMoments) => r.moments.reduce((n, m) => Math.max(n, m.at), r.through);
    return [...this.data.moments]
      .sort(([a, ra], [b, rb]) => newest(rb) - newest(ra) || (a < b ? -1 : 1))
      .slice(0, limit)
      .map(([sessionId, record]) => ({ sessionId, record }));
  }
  listUnclassifiedSessionIds() {
    return [...this.data.moments].filter(([, record]) => record.moments.some(needsClassification)).map(([id]) => id);
  }
  noteReviewPost(sessionId: string, at: number): void {
    const record = this.getMoments(sessionId);
    if (!record && !this.putMoments(sessionId, { mark: null, through: 0, moments: [] })) return;
    this.data.reviewPosts.set(sessionId, Math.max(at, (record?.through ?? 0) + 1, (this.data.reviewPosts.get(sessionId) ?? 0) + 1));
  }
  listMomentMarks(): MomentMark[] {
    return [...this.data.moments].sort(([a], [b]) => (a < b ? -1 : 1)).map(([sessionId, r]) => ({ sessionId, mark: r.mark, through: r.through, ...(this.data.reviewPosts.has(sessionId) ? { reviewPostedAt: this.data.reviewPosts.get(sessionId) } : {}) }));
  }
  private static spendKey = (r: Pick<SpendRow, 'day' | 'kind' | 'agent' | 'model'>) => `${r.day}|${r.kind}|${r.agent}|${r.model}`;
  listSpend(fromDay: string) {
    return [...this.data.spend.values()].filter((r) => r.day >= fromDay).sort((a, b) => (MemoryDriver.spendKey(a) < MemoryDriver.spendKey(b) ? -1 : 1));
  }
  putSpend(row: SpendRow) {
    this.data.spend = new Map(this.data.spend).set(MemoryDriver.spendKey(row), { ...row });
  }
  deleteSpendBefore(day: string) {
    this.data.spend = new Map([...this.data.spend].filter(([, r]) => r.day >= day));
  }
  getBearingsSettings() {
    return this.data.bearingsSettings;
  }
  putBearingsSettings(value: string) {
    this.data.bearingsSettings = value;
  }
  listAgentParts() {
    return [...this.data.agentParts.values()].sort((a, b) => b.at - a.at || (a.session < b.session ? -1 : 1)).map((p) => ({ ...p }));
  }
  getAgentPart(sessionId: string) {
    const p = this.data.agentParts.get(sessionId);
    return p ? { ...p } : null;
  }
  putAgentPart(p: AgentPart) {
    this.data.agentParts = new Map(this.data.agentParts).set(p.session, { ...p });
  }
  listRuns() {
    return [...this.data.runs.values()].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1)).map((w) => structuredClone(w));
  }
  getRun(id: string) {
    const w = this.data.runs.get(id);
    return w ? structuredClone(w) : null;
  }
  putRun(w: Run) {
    this.data.runs = new Map(this.data.runs).set(w.id, structuredClone(w));
  }
  deleteRuns(ids: readonly string[]) {
    this.data.runs = new Map([...this.data.runs].filter(([id]) => !ids.includes(id)));
  }
  listArrivals() {
    return [...this.data.arrivals.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)).map((a) => structuredClone(a));
  }
  getArrival(id: string) {
    const a = this.data.arrivals.get(id);
    return a ? structuredClone(a) : null;
  }
  putArrival(a: ArrivalRecord) {
    this.data.arrivals = new Map(this.data.arrivals).set(a.id, structuredClone(a));
  }
  deleteArrivals(ids: readonly string[]) {
    this.data.arrivals = new Map([...this.data.arrivals].filter(([id]) => !ids.includes(id)));
  }
  listArtifacts() {
    return [...this.data.artifacts.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)).map((a) => structuredClone(a));
  }
  getArtifact(id: string) {
    const a = this.data.artifacts.get(id);
    return a ? structuredClone(a) : null;
  }
  putArtifact(a: ArtifactRecord) {
    this.data.artifacts = new Map(this.data.artifacts).set(a.id, structuredClone(a));
  }
  artifactKey(versionId: string) {
    return this.data.artifactKeys.get(versionId)?.wrapped ?? null;
  }
  putArtifactKey(artifactId: string, versionId: string, wrapped: string) {
    this.data.artifactKeys = new Map(this.data.artifactKeys).set(versionId, { artifactId, wrapped });
  }
  deleteArtifactKeys(versionIds: readonly string[]) {
    this.data.artifactKeys = new Map([...this.data.artifactKeys].filter(([id]) => !versionIds.includes(id)));
  }
  artifactSyncStates() {
    return [...this.data.artifactSync].map(([id, json]) => ({ id, json }));
  }
  putArtifactSyncState(id: string, json: string) {
    this.data.artifactSync = new Map(this.data.artifactSync).set(id, json);
  }
  deleteArtifact(id: string) {
    const artifacts = new Map(this.data.artifacts);
    artifacts.delete(id);
    this.data.artifacts = artifacts;
    this.data.artifactKeys = new Map([...this.data.artifactKeys].filter(([, k]) => k.artifactId !== id));
    const sync = new Map(this.data.artifactSync);
    sync.delete(id);
    this.data.artifactSync = sync;
  }

  deleteAgentParts(sessionIds: readonly string[]) {
    this.data.agentParts = new Map([...this.data.agentParts].filter(([id]) => !sessionIds.includes(id)));
  }
  storeCollections(factory: string): StoreCollection[] {
    const collections = new Map<string, StoreCollection>();
    for (const row of this.data.store.values()) {
      if (row.factory !== factory) continue;
      const summary = collections.get(row.collection) ?? { name: row.collection, count: 0, changedAt: 0 };
      summary.count++;
      summary.changedAt = Math.max(summary.changedAt, row.record.changedAt);
      collections.set(row.collection, summary);
    }
    return [...collections.values()].sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
  }

  storeCollected(factory: string): StoreCollectedSummary[] {
    const entries = new Map<string, StoreCollectedSummary>();
    for (const row of this.data.store.values()) {
      if (row.factory !== factory) continue;
      const { arrivalInput, arrivedAt } = row.record.fields;
      if (typeof arrivalInput !== 'string' || typeof arrivedAt !== 'number' || !Number.isInteger(arrivedAt)) continue;
      const key = JSON.stringify([row.collection, arrivalInput]);
      const summary = entries.get(key) ?? { collection: row.collection, input: arrivalInput, count: 0, lastAt: 0 };
      summary.count++;
      summary.lastAt = Math.max(summary.lastAt, arrivedAt);
      entries.set(key, summary);
    }
    return [...entries.values()];
  }

  private storeMatches(factory: string, collection: string, query: StoreCountQuery): StoreRecord[] {
    const filter = query.filter;
    const matches = (record: StoreRecord) => {
      if (query.changedSince !== undefined && record.changedAt <= query.changedSince) return false;
      if (!filter) return true;
      const value = Object.hasOwn(record.fields, filter.field) ? record.fields[filter.field] : undefined;
      return 'equals' in filter ? value !== undefined && canonicalStoreJson(value) === canonicalStoreJson(filter.equals) : (value !== undefined) === filter.set;
    };
    return [...this.data.store.values()].filter((row) => row.factory === factory && row.collection === collection && matches(row.record))
      .map((row) => row.record);
  }

  storeCount(factory: string, collection: string, query: StoreCountQuery): number {
    return this.storeMatches(factory, collection, query).length;
  }

  storeRecords(factory: string, collection: string, query: StoreQuery): StoreRecord[] {
    const sortValue = (record: StoreRecord) => {
      if (!query.sort) return record.changedAt;
      const value = Object.hasOwn(record.fields, query.sort) ? record.fields[query.sort] : undefined;
      if (typeof value === 'boolean') return Number(value);
      // As SQLite reads them out of a record's JSON: null sorts with the records without the field, a list or object as its text.
      if (value === null) return undefined;
      return typeof value === 'object' ? JSON.stringify(value) : value;
    };
    const compare = (a: StoreRecord, b: StoreRecord) => {
      const left = sortValue(a);
      const right = sortValue(b);
      let order = 0;
      if (left === undefined) order = right === undefined ? 0 : -1;
      else if (right === undefined) order = 1;
      else if (typeof left === 'number') order = typeof right === 'number' ? left - right : -1;
      else if (typeof right === 'number') order = 1;
      else order = Buffer.compare(Buffer.from(String(left)), Buffer.from(String(right)));
      return (order || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id))) * (query.descending ? -1 : 1);
    };
    return this.storeMatches(factory, collection, query).sort(compare).slice(query.offset, query.offset + query.limit).map((record) => structuredClone(record));
  }

  storeScan(factory: string, collection: string, after: string, limit: { records: number; bytes: number }): StoreRecord[] {
    const records: StoreRecord[] = [];
    let bytes = 0;
    for (const record of this.storeMatches(factory, collection, {}).filter(({ id }) => id > after).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, limit.records)) {
      bytes += storeRecordBytes(record);
      if (records.length && bytes > limit.bytes) break;
      records.push(structuredClone(record));
    }
    return records;
  }

  storeMade(factory: string, collection: string): Pick<StoreRecord, 'id' | 'madeAt'>[] {
    return this.storeMatches(factory, collection, {}).map(({ id, madeAt }) => ({ id, madeAt }));
  }

  storeRecord(factory: string, collection: string, id: string): StoreRecord | null {
    const row = this.data.store.get(JSON.stringify([factory, collection, id]));
    return row ? structuredClone(row.record) : null;
  }

  storeUsage(factory: string, collection: string): StoreUsage {
    const collections = new Set<string>();
    const usage: StoreUsage = { collections: 0, collectionRecords: 0, records: 0, bytes: 0 };
    for (const row of this.data.store.values()) {
      if (row.factory !== factory) continue;
      collections.add(row.collection);
      if (row.collection === collection) usage.collectionRecords++;
      usage.records++;
      usage.bytes += storeRecordBytes(row.record);
    }
    return { ...usage, collections: collections.size };
  }

  putStoreRecord(factory: string, collection: string, record: StoreRecord): void {
    this.data.store.set(JSON.stringify([factory, collection, record.id]), { factory, collection, record: structuredClone(record) });
  }

  deleteStoreRecords(factory: string, collection: string, id?: string): number {
    if (id !== undefined) return Number(this.data.store.delete(JSON.stringify([factory, collection, id])));
    let count = 0;
    for (const [key, row] of this.data.store) {
      if (row.factory === factory && row.collection === collection) {
        this.data.store.delete(key);
        count++;
      }
    }
    return count;
  }

  storeItem(factory: string, collection: string, id: string): StoredStoreItem | null {
    const item = this.data.storeItems.get(JSON.stringify([factory, collection, id]));
    return item ? structuredClone(item) : null;
  }

  storeItemByRemoteId(factory: string, remoteId: string): StoredStoreItem | null {
    for (const item of this.data.storeItems.values()) {
      if (item.factory === factory && item.remoteId === remoteId) return structuredClone(item);
    }
    return null;
  }

  deleteStoreItem(factory: string, collection: string, id: string): void {
    this.data.storeItems.delete(JSON.stringify([factory, collection, id]));
  }

  pruneStoreReplica(factory: string, scan: number): void {
    for (const [key, item] of this.data.storeItems) {
      if (item.factory !== factory || item.pending || !item.remoteId || item.seenAtScan === scan) continue;
      this.data.storeItems.delete(key);
      this.data.store.delete(key);
    }
  }

  queueLiveStoreItems(factory: string): void {
    for (const [key, item] of this.data.storeItems) {
      if (item.factory === factory && this.data.store.has(key)) this.data.storeItems.set(key, { ...item, pending: true, reason: null });
    }
  }

  storePendingStatus(factory: string, collection: string, ids: readonly string[]): { id: string; reason: string | null }[] {
    return ids.flatMap((id) => {
      const item = this.data.storeItems.get(JSON.stringify([factory, collection, id]));
      return item && (item.pending || item.reason !== null) ? [{ id, reason: item.reason }] : [];
    });
  }

  putStoreItem(item: StoredStoreItem): void {
    this.data.storeItems.set(JSON.stringify([item.factory, item.collection, item.id]), structuredClone(item));
  }

  pendingStoreItems(factory: string, limit: number, after?: { collection: string; id: string }): StoredStoreItem[] {
    return [...this.data.storeItems.values()].filter((item) => item.factory === factory && item.pending &&
      (!after || item.collection > after.collection || (item.collection === after.collection && item.id > after.id)))
      .sort((a, b) => a.collection === b.collection ? (a.id < b.id ? -1 : 1) : (a.collection < b.collection ? -1 : 1))
      .slice(0, limit).map((item) => structuredClone(item));
  }

  begin() {
    this.snapshot = copy(this.data);
  }
  commit() {
    this.snapshot = null;
  }
  rollback() {
    if (this.snapshot) this.data = this.snapshot;
    this.snapshot = null;
  }
  close() {
    this.data = empty();
  }
}

export function memoryPersistence(): Persistence {
  return createLocalPersistence(new MemoryDriver());
}
