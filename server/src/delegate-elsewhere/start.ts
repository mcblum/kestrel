// A child started on another computer of the account (worker-nodes.md section 11, "As built"): `session.start` asked of
// that computer with the start id, as the New session box's start is (remote-start.ts: the same wait, the same retry
// with the same id, the same words when it did not answer), carrying the link, the branch and commit and the role. The
// session is listed here at once under the start id, under its parent (its provisional head carries the link), and is
// taken back when the start is refused or not answered.
import type { Agent, Project } from '../model.ts';
import { askStart } from '../remote-start.ts';
import type { AccountHead, Machine } from '../shared/machines.ts';
import type { ElsewhereFrom, ElsewhereLink } from '../shared/delegate-elsewhere.ts';
import type { Role } from '../shared/who-does-what.ts';
import type { ElsewherePort } from './port.ts';

export interface StartThere {
  machine: Machine;
  /** The project as this computer lists it, and its id on that computer. */
  project: Project;
  projectThere: string;
  /** This computer's repository keys for the project, for the provisional head. */
  repos: string[];
  startId: string;
  title: string;
  text: string;
  agent: Agent;
  role: Role | null;
  mode: 'ask' | 'auto';
  /** The link (a delegate child); absent for a spawn, which is not linked. */
  link?: ElsewhereLink;
  from: ElsewhereFrom | null;
}

export interface StartThereDeps {
  port: ElsewherePort;
  started: (machine: Machine, head: AccountHead) => Promise<void>;
  withdraw: (sessionId: string) => Promise<void>;
  answered: (sessionId: string) => void;
  now: () => number;
  startTimeoutMs?: number;
}

/** Starts it there: null when it started, else the reason in that computer's words (or why it could not be asked). */
export async function startThere(s: StartThere, deps: StartThereDeps): Promise<string | null> {
  const now = deps.now();
  const head: AccountHead = {
    id: s.startId,
    runsOn: s.machine.id,
    title: s.title,
    agent: s.agent,
    state: 'running',
    note: `Starting on ${s.machine.name}…`,
    project: { id: s.projectThere, name: s.project.name },
    repos: s.repos,
    filing: 'pending',
    branch: null,
    request: null,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    messages: 0,
    chunks: 0,
    ...(s.link ? { link: { parentId: s.link.parentId, kind: 'delegate' as const } } : {}),
  };
  await deps.started(s.machine, head);
  const args = {
    text: s.text,
    projectId: s.projectThere,
    mode: s.mode,
    startId: s.startId,
    title: s.title,
    ...(s.role ? { role: s.role } : {}),
    // Without a role, or for a role with no preset there, it runs on the agent named here.
    agent: s.agent,
    ...(s.link ? { link: s.link } : {}),
    ...(s.from ? { from: s.from } : {}),
  };
  try {
    const went = await askStart(s.machine, args, { ask: deps.port.ask, ...(deps.startTimeoutMs ? { startTimeoutMs: deps.startTimeoutMs } : {}) });
    if (!went.ok) {
      await deps.withdraw(s.startId);
      return (went.answer.body as { error?: string } | undefined)?.error ?? `${s.machine.name} did not start it, and did not say why.`;
    }
    const made = (went.result as { sessionId?: unknown } | null)?.sessionId;
    if (made !== s.startId) {
      // A computer from before made an id of its own: it does not know a delegated start (it would have refused the link).
      await deps.withdraw(s.startId);
      return `${s.machine.name} runs a Kestrel too old to take delegated work. Update Kestrel there, or do this part here.`;
    }
    deps.answered(s.startId);
    return null;
  } catch (error) {
    await deps.withdraw(s.startId);
    throw error;
  }
}
