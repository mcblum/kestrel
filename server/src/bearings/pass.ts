// One pass of Bearings' reading (docs/designs/bearings.md, section 6, "When it runs"): every session owed now, newest
// first, one ask at a time, within the day's limit and the plan's hold-back, stopping at the first failed ask (it is
// tried again only with the next pass). A plain async function of its dependencies, so it can move onto a shared
// runner for background passes with a small change; it keeps no state of its own and queues nothing.
import type { ChatMessage, Project, WorkspaceState } from '@kestrel/agent-contract/model';
import type { Persistence } from '../persistence/types.ts';
import type { SideAsk } from '@kestrel/agent-host/agents/side-ask';
import { projectOfSession } from '@kestrel/agent-contract/shared/project-groups';
import { activityAt } from '@kestrel/agent-contract/shared/session-order';
import type { BearingsSettings } from '@kestrel/agent-host/shared/bearings-settings';
import type { AskSpent } from '@kestrel/agent-host/shared/bearings-spend';
import type { MomentMark, SessionMoments } from '../shared/bearings.ts';
import { bearingsActivityAt, isWorking, owedSessions, readableSessions } from './owed.ts';
import { recordReview } from './review.ts';
import { classifyHistory } from './history.ts';
import { readSession, type SessionToRead } from './reader.ts';

export type ReadingPeriod = { start: number; end: number };

export interface PassDeps {
  period?: ReadingPeriod;
  db: Pick<Persistence, 'getSetting' | 'getMoments' | 'putMoments' | 'listMomentMarks' | 'listMoments' | 'listUnclassifiedSessionIds' | 'transaction'>;
  settings: BearingsSettings;
  /** The workspace as it is now: read again before each session, so one that started working meanwhile is left. */
  state(): Promise<WorkspaceState>;
  messages(sessionId: string): Promise<readonly ChatMessage[] | null>;
  ask: SideAsk;
  model: string;
  effort?: string;
  keptOff(): readonly string[];
  projectName(project: Project): Promise<string | null>;
  now(): number;
  /** Before each ask: null to go on, or why not now. */
  gate(): Promise<string | null>;
  spent(ask: AskSpent): Promise<void>;
  /** A session's moments record was written. */
  stored(sessionId: string, record: SessionMoments): void;
  /** Asked between sessions: the pass ends early (switched off, Stop). */
  stopped(): boolean;
  timeoutMs?: number;
  /** The bearings the user hid (the account's, bearings/book.ts). */
  hidden(): Promise<readonly string[]>;
}

export interface PassReport {
  sessions: number;
  moments: number;
  asks: number;
  /** Held back before an ask (the day's limit, the plan, Stop): why. */
  held: string | null;
  historyHeld?: boolean;
  failure: { sessionId: string; reason: string } | null;
}

const allSessions = (state: WorkspaceState) => [...state.sessions, ...state.archived.sessions];

/** What a session's reading is fenced with: its project's name, its title, tags and workstream. */
function sessionToRead(state: WorkspaceState, id: string, projectNames: ReadonlyMap<string, string | null>): SessionToRead | null {
  const session = allSessions(state).find((s) => s.id === id);
  if (!session) return null;
  const projectId = projectOfSession(session);
  const project = [...state.projects, ...state.archived.projects].find((p) => p.id === projectId);
  const workstream = [...state.workstreams, ...state.archivedWorkstreams].find((w) => w.sessionIds.includes(id));
  return {
    id,
    activity: activityAt(session),
    project: projectId === null ? null : (projectNames.get(projectId) ?? projectId),
    header: { project: project?.name ?? 'no project', session: session.title, tags: session.tags, workstream: workstream?.name ?? null },
  };
}

export function historySessionIds(state: WorkspaceState, settings: BearingsSettings, keptOff: readonly string[], now: number, ids: readonly string[]): string[] {
  const pending = new Set(ids);
  return readableSessions({
    sessions: allSessions(state), links: state.links, keptOff, includeImported: settings.includeImported,
  }).filter((session) => pending.has(session.id) && !isWorking(session) &&
    now - activityAt(session) >= settings.limits.quietMinutes * 60_000).map((session) => session.id);
}

export type ObjectiveHints = Map<string, readonly (string | undefined)[]>;

export async function bearingsPass(deps: PassDeps, regroupOnly = false): Promise<PassReport> {
  const report: PassReport = { sessions: 0, moments: 0, asks: 0, held: null, failure: null };
  const { settings } = deps;
  if (!settings.on || settings.since === null) return report;
  const since = settings.since;
  const marks = new Map<string, MomentMark>((await deps.db.listMomentMarks()).map((m) => [m.sessionId, m]));
  const first = await deps.state();
  const owed = owedSessions({ sessions: allSessions(first), links: first.links, marks, since, includeImported: settings.includeImported, keptOff: deps.keptOff(), now: deps.now(), quietMs: settings.limits.quietMinutes * 60_000 });
  const legacy = await deps.db.listUnclassifiedSessionIds();
  const historyIds = historySessionIds(first, settings, deps.keptOff(), deps.now(), legacy);
  if (!owed.due.length && !historyIds.length) return report;
  const hints: ObjectiveHints = new Map((await deps.db.listMoments(40)).map(({ sessionId, record }) =>
    [sessionId, record.moments.filter((moment) => moment.activityGrouped).map((moment) => moment.objective)]));
  const stored = (sessionId: string, record: SessionMoments) => {
    hints.set(sessionId, record.moments.filter((moment) => moment.activityGrouped).map((moment) => moment.objective));
    deps.stored(sessionId, record);
  };
  if (regroupOnly) {
    const hidden = new Set(await deps.hidden());
    await classifyHistory({ ...deps, stored }, report, historyIds, hints, hidden);
    return report;
  }
  const projectNames = new Map<string, string | null>();
  for (const id of owed.due) {
    if (deps.stopped()) break;
    // Still owed now: not working, still here. A session whose turn started meanwhile waits for its next end.
    const state = await deps.state();
    const session = allSessions(state).find((s) => s.id === id);
    if (!session || isWorking(session) || deps.now() - activityAt(session) < settings.limits.quietMinutes * 60_000) continue;
    const projectId = projectOfSession(session);
    if (projectId !== null && !projectNames.has(projectId)) {
      const project = [...state.projects, ...state.archived.projects].find((p) => p.id === projectId);
      projectNames.set(projectId, project ? await deps.projectName(project) : null);
    }
    const toRead = sessionToRead(state, id, projectNames);
    if (!toRead) continue;
    const readable = new Set(readableSessions({
      sessions: allSessions(state), links: state.links, keptOff: deps.keptOff(), includeImported: settings.includeImported,
    }).map((candidate) => candidate.id));
    if (!readable.has(id)) continue;
    if (session.review) {
      report.moments += await recordReview(toRead, session.review, { ...deps, stored }, since, bearingsActivityAt(session, marks));
      report.sessions += 1;
      continue;
    }
    const objectives = [...hints].flatMap(([sessionId, names]) => readable.has(sessionId) ? names : []);
    const outcome = await readSession(toRead, { objectives, stored: (record) => stored(id, record), db: deps.db, messages: deps.messages, ask: deps.ask, model: deps.model, effort: deps.effort, limits: settings.limits, since, now: deps.now, gate: deps.gate, spent: deps.spent, ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}) });
    report.asks += outcome.asks;
    report.moments += outcome.moments;
    if (outcome.kind === 'read') report.sessions += 1;
    // An answer that could not be read ends this session's reading for the pass (asked again by the next); the rest go on.
    if (outcome.kind === 'unreadable') continue;
    if (outcome.kind === 'held') {
      report.held = outcome.reason;
      break;
    }
    if (outcome.kind === 'failed') {
      report.failure = { sessionId: id, reason: outcome.reason };
      break;
    }
  }
  if (report.held === null && report.failure === null) await classifyHistory({ ...deps, stored }, report, historyIds, hints);
  return report;
}
