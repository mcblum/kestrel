// `agent_learn` (docs/designs/factories.md sections 4 and 8): one sentence an agent of the account's book is given from
// then on, recorded by the session it ran (`Session.ranBy`) or by the session that started that one. Never for an agent
// that is not the caller's own or its child's. What taught it is kept with it: the user's note when a design was sent
// back and the user's own words when they said so, both taken by Kestrel as they were written, never the agent's
// retelling; the finding or the claim, in the agent's words. In Ask first the `lesson` card asks; in Keep, and prune
// the lesson is kept at once and the card is a line with Undo. The same for Claude, Codex and OpenCode.
import type { ChatMessage, Link, Session } from '@kestrel/agent-contract/model';
import type { LessonPlaces } from '@kestrel/agent-host/shared/agent-brief';
import { lessonWhereText, type LessonWhere } from '@kestrel/agent-contract/shared/account-agents';
import { Refused } from '@kestrel/agent-contract/refused';
import { LESSON_NOTE_MAX, LESSON_SOURCES, type LessonSource } from '@kestrel/agent-contract/shared/account-agents';
import { typedByUser } from '@kestrel/agent-contract/shared/user-said';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import { isStartLink, startLinkOf } from '@kestrel/agent-contract/tree';
import { unknownSession } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import type { ToolResult } from '@kestrel/agent-contract';
import { LESSON_KIND } from './lesson-kind.ts';
import type { AgentsService } from './service.ts';

export interface AgentLearnArgs {
  lesson: string;
  taught_by: string;
  what?: string;
  session?: string;
  /** A user may correct a delegated part in the conversation that commissioned it. */
  user_in?: 'caller' | 'target';
  /** Where it went (design section 16): "agent" (the default), "notes" with the project and path, or "knowledge". */
  where?: string;
  project?: string;
  path?: string;
}

/** What only the computer that runs a session knows for agent_learn (runtime.ts `lessonFactsHere`). */
export interface LessonFacts {
  sentBackNote: string | null;
  typed: string | null;
  places: LessonPlaces;
}

const LESSON_TEXT_MAX = 20_000;
const textOrNull = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length <= LESSON_TEXT_MAX);

/** Another computer's answer to `session.lessonFacts`, read as `LessonFacts`; null when it is not one. Pure. */
export function lessonFactsOf(answer: unknown): LessonFacts | null {
  if (typeof answer !== 'object' || answer === null) return null;
  const a = answer as Record<string, unknown>;
  const p = a.places as Record<string, unknown> | null | undefined;
  if (!textOrNull(a.sentBackNote) || !textOrNull(a.typed) || typeof p !== 'object' || p === null) return null;
  if (!textOrNull(p.notesPath) || typeof p.mayWrite !== 'boolean' || typeof p.knowledge !== 'boolean') return null;
  return { sentBackNote: a.sentBackNote, typed: a.typed, places: { notesPath: p.notesPath, mayWrite: p.mayWrite, knowledge: p.knowledge } };
}

export interface AgentLearnDeps {
  /** Where the session's agent may put a lesson: its notes path, whether it may write, whether a knowledge base is in use (runtime.ts `lessonPlaces`). */
  places(session: Session): Promise<LessonPlaces>;
  /** The name of the project a session works in, or null. */
  projectName(session: Session): Promise<string | null>;
  /**
   * The account's sessions and the links between them (the view's, with the children this computer started on others),
   * never this computer's alone: a session started on another computer learns as one started here (Matt, 2026-12-20).
   */
  account(): Promise<{ sessions: readonly Session[]; links: readonly Link[] }>;
  book: Pick<AgentsService, 'learn' | 'view'>;
  /** The note the user last sent a designer's work back with, verbatim, or null. */
  sentBackNote(sessionId: string): Promise<string | null>;
  /** What the user last typed in a session, as they typed it, or null (`typedByUser`; read where the session runs). */
  lastTyped(sessionId: string): Promise<string | null>;
  /** The suggestions: the card in Ask first, the line with Undo in Keep, and prune. */
  suggest(sessionId: string, args: Record<string, unknown>): Promise<ToolResult>;
  act(sessionId: string, args: Record<string, unknown>): Promise<{ line?: string }>;
}

/** What the user last typed in a conversation, as they typed it, or null: one rule for here and the holder's side. */
export function lastTypedOf(messages: readonly ChatMessage[] | null): string | null {
  return messages?.findLast(typedByUser)?.text ?? null;
}

/** What Kestrel takes as having taught the lesson, or why it cannot. */
async function taughtBy(kind: LessonSource, target: string, what: string, deps: AgentLearnDeps): Promise<string> {
  if (kind === 'design') {
    const note = await deps.sentBackNote(target);
    if (note === null) throw new Refused('No design of that session was sent back with a note, so a design did not teach this. Say what did: a review finding that was fixed, a check that failed, or the user saying so.');
    return note.slice(0, LESSON_NOTE_MAX);
  }
  if (kind === 'user') {
    const typed = (await deps.lastTyped(target))?.trim();
    if (!typed) throw new Refused('The user has typed nothing in that session, so they did not teach this. Say what did.');
    return typed.slice(0, LESSON_NOTE_MAX);
  }
  if (!what) throw new Refused(`Say in \`what\` the ${kind === 'finding' ? 'review finding that was fixed' : 'claim that failed and was then made to work'}.`);
  return what.slice(0, LESSON_NOTE_MAX);
}

/** Where the lesson went, as recorded, or why it cannot be recorded so. */
async function whereOf(args: AgentLearnArgs, session: Session, deps: AgentLearnDeps): Promise<LessonWhere | undefined> {
  const kind = (args.where ?? 'agent').trim() || 'agent';
  if (kind === 'agent') return undefined;
  if (kind !== 'notes' && kind !== 'knowledge') throw new Refused('Say where the lesson went in `where`: agent (the default), notes or knowledge.');
  const places = await deps.places(session);
  if (kind === 'knowledge') {
    if (!places.knowledge) throw new Refused('No knowledge base is in use, so the lesson cannot have gone there. Record it for the agent (where "agent"), or write it into the project\'s notes file.');
    return { kind: 'knowledge' };
  }
  if (!places.notesPath) throw new Refused('This session has no repository, so there is no notes file the lesson could have gone into. Record it for the agent (where "agent").');
  if (!places.mayWrite) throw new Refused(`This part never writes, so it did not write ${places.notesPath}. Propose the line for that file to the session you report to, in your report.`);
  const project = (args.project ?? '').trim() || (await deps.projectName(session)) || '';
  return { kind: 'notes', project, path: (args.path ?? '').trim() || places.notesPath };
}

/** The `agent_learn` tool for one session. Never throws: a refusal is a tool error with its reason. */
export function agentLearnTool(sessionId: string, deps: AgentLearnDeps): (args: AgentLearnArgs) => Promise<ToolResult> {
  return async (args) => {
    try {
      const account = await deps.account();
      const requested = args.session?.trim();
      // A report and its correction often arrive in the lead's conversation. Never infer ownership from that.
      if (!requested && account.links.some((l) => l.parentId === sessionId && isStartLink(l))) {
        throw new Refused('Which session did the work being corrected? Pass its ID in `session` (see session_status), or "self" only for your own work. If the responsible part has no agent, do not file its lesson under yours.');
      }
      const target = !requested || requested === 'self' ? sessionId : requested;
      const session = account.sessions.find((s) => s.id === target);
      if (!session) throw new Refused(unknownSession(target, 'name a session you started, or use "self" for your own work'));
      if (target !== sessionId && startLinkOf(target, account.links)?.parentId !== sessionId) throw new Refused('A session learns only for its own agent or for the agent of a session it started; that session is neither.');
      const whose = target === sessionId ? 'This session' : `“${session.title}”`;
      if (!session.ranBy) throw new Refused(`${whose} was not run by an agent of the account's book, so there is no agent to learn this. Lessons are for the agents agent_list names.`);
      const agent = (await deps.book.view()).agents.find((a) => a.id === session.ranBy!.id);
      if (!agent) throw new Refused(`The agent that ran ${target === sessionId ? 'this session' : `“${session.title}”`} is no longer in the account's book.`);
      if (!(LESSON_SOURCES as readonly string[]).includes(args.taught_by)) throw new Refused('Say what taught the lesson in taught_by: design, finding, verify or user.');
      const kind = args.taught_by as LessonSource;
      const source = kind === 'user' && args.user_in === 'caller' ? sessionId : target;
      const note = await taughtBy(kind, source, (args.what ?? '').trim(), deps);
      const where = await whereOf(args, session, deps);
      const learned = await deps.book.learn(agent.id, { text: args.lesson, from: { kind, note }, session: target, version: session.ranBy.version, ...(where ? { where } : {}) });
      if (learned.outcome === 'quiet') return { text: `The user asked not to be asked about lessons for ${agent.def.name}. Nothing was recorded. Carry on.` };
      const payload = { kind: LESSON_KIND, agentId: agent.id, key: learned.lesson.key };
      if (learned.outcome === 'proposed') {
        const shown = await deps.suggest(sessionId, payload);
        return shown.isError ? shown : { text: shown.text === SHOWN_TEXT ? `The lesson is proposed for ${agent.def.name}: the user keeps it or not on a card. ${SHOWN_TEXT}` : shown.text };
      }
      await deps.act(sessionId, payload);
      if (where) return { text: `Recorded where it went for ${agent.def.name}: ${lessonWhereText(where, agent.def.name)} It is not given to the agent. Carry on.` };
      return { text: `Kept for ${agent.def.name}: it is given this lesson from its next session on. The user can remove it from the agent's page. Carry on.` };
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
  };
}
