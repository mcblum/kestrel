// One pass of Bearings' reading (docs/designs/bearings.md, section 6, "When it runs"): every session owed now, newest
// first, one ask at a time, within the day's limit and the plan's hold-back, stopping at the first failed ask (it is
// tried again only with the next pass). A plain async function of its dependencies, so it can move onto a shared
// runner for background passes with a small change; it keeps no state of its own and queues nothing.
import type { ChatMessage, Project, WorkspaceState } from '../model.ts';
import type { Persistence } from '../persistence/types.ts';
import type { SideAsk } from '../agents/side-ask.ts';
import { projectOfSession } from '../shared/project-groups.ts';
import { activityAt } from '../shared/session-order.ts';
import type { BearingsSettings } from '../shared/bearings-settings.ts';
import type { AskSpent } from '../shared/bearings-spend.ts';
import type { MomentMark } from '../shared/bearings.ts';
import { isWorking, owedSessions } from './owed.ts';
import { readSession, type SessionToRead } from './reader.ts';

export interface PassDeps {
  db: Pick<Persistence, 'getMoments' | 'putMoments' | 'listMomentMarks'>;
  settings: BearingsSettings;
  /** The workspace as it is now: read again before each session, so one that started working meanwhile is left. */
  state(): Promise<WorkspaceState>;
  messages(sessionId: string): Promise<readonly ChatMessage[] | null>;
  ask: SideAsk;
  model: string;
  keptOff: readonly string[];
  projectName(project: Project): Promise<string | null>;
  now(): number;
  /** Before each ask: null to go on, or why not now. */
  gate(): Promise<string | null>;
  spent(ask: AskSpent): Promise<void>;
  /** A session's moments record was written. */
  stored(): void;
  /** Asked between sessions: the pass ends early (switched off, Stop). */
  stopped(): boolean;
  timeoutMs?: number;
}

export interface PassReport {
  sessions: number;
  moments: number;
  asks: number;
  /** Held back before an ask (the day's limit, the plan, Stop): why. */
  held: string | null;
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

export async function bearingsPass(deps: PassDeps): Promise<PassReport> {
  const report: PassReport = { sessions: 0, moments: 0, asks: 0, held: null, failure: null };
  const { settings } = deps;
  if (!settings.on || settings.since === null) return report;
  const since = settings.since;
  const marks = new Map<string, MomentMark>((await deps.db.listMomentMarks()).map((m) => [m.sessionId, m]));
  const first = await deps.state();
  const owed = owedSessions({ sessions: allSessions(first), links: first.links, marks, since, includeImported: settings.includeImported, keptOff: deps.keptOff, now: deps.now(), quietMs: settings.limits.quietMinutes * 60_000 });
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
    const outcome = await readSession(toRead, { db: deps.db, messages: deps.messages, ask: deps.ask, model: deps.model, limits: settings.limits, since, now: deps.now, gate: deps.gate, spent: deps.spent, ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}) });
    deps.stored();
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
  return report;
}
