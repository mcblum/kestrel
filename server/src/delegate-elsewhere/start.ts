// A child started on another computer of the account (worker-nodes.md section 11, "As built"): `session.start` asked of
// that computer with the start id, as the New session box's start is (remote-start.ts: the same wait, the same retry
// with the same id, the same words when it did not answer), carrying the link, the branch and commit and the role. The
// session is listed here at once under the start id, under its parent (its provisional head carries the link), and is
// taken back when the start is refused or not answered.
import { randomUUID } from 'node:crypto';
import { isSelectableAgent, type Agent, type Project } from '@kestrel/agent-contract/core';
import { unknownNestedField, type ConnectOpArgs } from '@kestrel/agent-contract/connect';
import { askStart } from '../remote-starts/start-elsewhere.ts';
import type { AccountHead, Machine } from '@kestrel/agent-contract/computers';
import type { AskedRun, ElsewhereFrom, ElsewhereLink } from '@kestrel/agent-contract/delegation';
import type { Attachment } from '@kestrel/agent-contract/sessions';
import { imagesLeftOn, saidImages, toWire, withoutKeyLines, type UserSaid, type WireUserSaid } from '@kestrel/agent-contract/sessions';
import type { HeldFunnel } from '@kestrel/held';

export interface StartThere {
  timeoutMinutes?: number;
  machine: Machine;
  /** The project as this computer lists it, and its id on that computer. */
  project: Project;
  projectThere: string;
  /** The project's folder there, by its id there; that computer's default when absent. */
  folderId?: string;
  /** This computer's repository keys for the project, for the provisional head. */
  repos: string[];
  startId: string;
  title: string;
  text: string;
  agent: Agent;
  /** The user's choice for this part; that computer's own default for the agent when absent, and on a Kestrel from before it. */
  model?: string;
  presetId?: string;
  /** The effort and fast mode chosen with `model` (an empty model is then the agent's Default, chosen too). */
  settings?: { effort: string; fast: boolean };
  /** The model and effort the user asked for this session, as they were named: checked there. Never with `model` or `presetId`. */
  asked?: AskedRun;
  /** The role by id: a built-in role or one the user added, which the other computer holds too. */
  role: string | null;
  mode: 'ask' | 'auto';
  /** The link (a delegate child); absent for a spawn, which is not linked. */
  link?: ElsewhereLink;
  from: ElsewhereFrom | null;
  /** From the base branch of the folder it starts in, which that computer looks up, whatever its checkout is on; without `from` only. */
  fromBase?: true;
  /** The user's own words the caller had (shared/user-said.ts), and this computer's name, where their pictures stay when they cannot go. */
  said?: { said: UserSaid; here: string; bytes: (image: Attachment) => Buffer | null } | null;
}

/** What an older computer, which does not know the user's words, answers a start that carries them. */
export const NO_USER_SAID = 'session.start takes no userSaid.';

/** What an older computer answers a start that must be from the base. It is never asked without: it would start from its checkout. */
export const NO_FROM_BASE = 'session.start takes no fromBase.';
export const cannotStartFromBase = (machine: string): string => `${machine} has an older Kestrel, which cannot start work from the project’s base branch, so nothing was started there. Update Kestrel there, or choose another computer.`;

/** What an older computer answers a start that names what the user asked for. It is never asked without: something else would run. */
export const NO_NAMED = ['session.start takes no namedModel.', 'session.start takes no namedEffort.'] as const;
export const cannotName = (machine: string): string => `${machine} has an older Kestrel, which cannot start a session on the model or effort you name, so nothing was started there. Update Kestrel there, or choose another computer.`;

/**
 * The user's words as they leave this computer: each line with a key shape left out, and their pictures sent ahead into
 * a draft there, in order, as a start's pictures are (`session.attach`). When one cannot go, none do, and the words say
 * they are on this computer.
 */
async function wordsOut(machine: Machine, c: NonNullable<StartThere['said']>, held: StartThereDeps['held']): Promise<{ userSaid: WireUserSaid; draftId?: string; attachments?: string[] }> {
  const said = withoutKeyLines(c.said);
  const images = saidImages(said);
  if (images.length === 0) return { userSaid: toWire(said) };
  const away = { userSaid: toWire(imagesLeftOn(said, c.here)) };
  const draftId = randomUUID();
  const ids: string[] = [];
  for (const image of images) {
    const bytes = c.bytes(image);
    if (!bytes) return away;
    const sent = await held.attempt('session.attach', { draftId, name: image.name, mediaType: image.mediaType, data: bytes.toString('base64') }, { at: machine.id });
    const id = sent.ok ? (sent.result as { id?: unknown } | null)?.id : undefined;
    if (typeof id !== 'string') return away;
    ids.push(id);
  }
  return { userSaid: toWire(said), draftId, attachments: ids };
}

export interface StartThereDeps {
  /** The funnel the start and its pictures are asked through (@kestrel/held, by the computer's name). */
  held: Pick<HeldFunnel, 'attempt'>;
  started: (machine: Machine, head: AccountHead) => Promise<void>;
  withdraw: (sessionId: string) => Promise<void>;
  answered: (sessionId: string) => void;
  now: () => number;
  startTimeoutMs?: number;
}

/**
 * How a start there went. `agent`: the one that computer says runs it. A role is resolved there, by its own Who does
 * what, so the agent named here says nothing about it; null when that computer did not say.
 */
export type StartedThere = { ok: true; agent: Agent | null } | { ok: false; reason: string };

/** Starts it there: refused with the reason in that computer's words (or why it could not be asked). */
export async function startThere(s: StartThere, deps: StartThereDeps): Promise<StartedThere> {
  const no = (reason: string): StartedThere => ({ ok: false, reason });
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
  const args: Omit<ConnectOpArgs['session.start'], 'startId'> & { startId: string } = {
    text: s.text,
    ...(s.timeoutMinutes !== undefined ? { timeoutMinutes: s.timeoutMinutes } : {}),
    projectId: s.projectThere,
    ...(s.folderId ? { folderId: s.folderId } : {}),
    mode: s.mode,
    startId: s.startId,
    title: s.title,
    ...(s.role ? { role: s.role } : {}),
    // Without a role, or for a role with no preset there, it runs on the agent named here.
    ...(s.presetId ? { presetId: s.presetId } : { agent: s.agent, ...(s.settings ? { model: s.model ?? '', modelPicked: true, ...s.settings } : s.model ? { model: s.model } : {}) }),
    ...(s.asked?.model ? { namedModel: s.asked.model } : {}),
    ...(s.asked?.effort ? { namedEffort: s.asked.effort } : {}),
    ...(s.link ? { link: s.link } : {}),
    ...(s.from ? { from: s.from } : {}),
    ...(s.fromBase ? { fromBase: true } : {}),
  };
  try {
    const startDeps = { held: deps.held, ...(deps.startTimeoutMs ? { startTimeoutMs: deps.startTimeoutMs } : {}) };
    let said = s.said ? await wordsOut(s.machine, s.said, deps.held) : null;
    // Older receivers explicitly reject unknown fields before starting. Retry the same id
    // with just that field removed, preserving their conservative command approval behavior.
    let went;
    for (;;) {
      went = await askStart(s.machine, { ...args, ...said }, startDeps);
      if (went.ok) break;
      const reason = (went.answer.body as { error?: string } | undefined)?.error;
      if (said && reason?.includes(NO_USER_SAID)) said = null;
      // A model alone, without a role, it knows as the agent's `model`, which it checks itself. An effort it may leave out unsaid.
      else if (args.namedModel && !args.namedEffort && !s.role && reason?.includes(NO_NAMED[0])) {
        args.model = args.namedModel;
        delete args.namedModel;
      }
      else if (args.link?.inheritsCommands && reason?.includes(unknownNestedField('link', 'inheritsCommands'))) {
        const { inheritsCommands, ...olderLink } = args.link;
        args.link = olderLink;
      } else break;
    }
    if (!went.ok) {
      await deps.withdraw(s.startId);
      const reason = (went.answer.body as { error?: string } | undefined)?.error;
      if (s.fromBase && reason?.includes(NO_FROM_BASE)) return no(cannotStartFromBase(s.machine.name));
      if (s.asked && NO_NAMED.some((unknown) => reason?.includes(unknown))) return no(cannotName(s.machine.name));
      return no(reason ?? `${s.machine.name} did not start it, and did not say why.`);
    }
    const answered = went.result as { sessionId?: unknown; agent?: unknown } | null;
    const made = answered?.sessionId;
    if (made !== s.startId) {
      // A computer from before made an id of its own: it does not know a delegated start (it would have refused the link).
      await deps.withdraw(s.startId);
      return no(`${s.machine.name} runs a Kestrel too old to take delegated work. Update Kestrel there, or do this part here.`);
    }
    const agent = typeof answered?.agent === 'string' && isSelectableAgent(answered.agent) ? answered.agent : null;
    // Its row says the agent that runs it at once, not the one named here, until its own head arrives.
    if (agent && agent !== s.agent) await deps.started(s.machine, { ...head, agent });
    deps.answered(s.startId);
    return { ok: true, agent };
  } catch (error) {
    await deps.withdraw(s.startId);
    throw error;
  }
}
