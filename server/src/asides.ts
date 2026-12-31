// Starting a sidebar (shared/asides.ts says what one is) from a point of a session's conversation.
// The agent's own SDK copies the conversation (`AgentAdapter.fork`, as Fork uses it: Claude's
// forkSession with the turn's last message, Codex's thread/fork with the turn's id) cut at the end of
// the turn the point is in, so the copy is the conversation as it was then; a point in the latest
// turn copies all of it. Kestrel stores the copy as a session marked as a sidebar, with no
// conversation of its own to show yet, working in the parent's worktree as a guest that never
// writes, in Read only. Nothing about the parent changes. One key in one parent has one sidebar:
// asking again gives back the one there is. Nothing here knows what the point is about; the caller
// says, in the subject.
import { noWorktreeTail } from '@kestrel/code-review';
import { existsSync } from 'node:fs';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { AGENT_LABEL, Refused, type Agent, type ChatMessage, type Session } from '@kestrel/agent-contract/core';
import type { StoredDetail } from './persistence/types.ts';
import { ASIDE_KEY_MAX, ASIDE_NAME, ASIDE_WORD, asideBrief, asideRefusal, asideTitle, followupOwner, ownedByFollowup, pointSummary, sameAside, type AsideOf, type AsideSubject } from '@kestrel/agent-contract/sessions';
import { forkPointOf, startersOf, turnSpans, turnUnderWay } from '@kestrel/agent-contract';
import type { NewSession, Workspace } from './workspace.ts';

/** What a caller asks for: the point, which sidebar it is, and what it is about. */
export interface AsideRequest {
  /** The message or card id of the parent's conversation. */
  at: string;
  /** Which sidebar: the same key opens the same one. Default: one per point. */
  key?: string;
  subject?: AsideSubject | null;
  /**
   * The agent to ask, chosen in the sidebar's box before anything was asked. Default: the session's own. Another agent
   * cannot take a copy of this agent's conversation, so it gets the conversation through the point as text. An
   * untouched sidebar with another agent is made again with this one; one already asked keeps its agent.
   */
  agent?: Agent;
}

export interface AsideDeps {
  workspace: Workspace;
  adapterFor(agent: Agent): AgentAdapter | undefined;
  /** The session's conversation as it stands: the live one when it is loaded, else what is stored. */
  conversation(sessionId: string): Promise<StoredDetail | null>;
  /** Delete a sidebar nothing was asked in, once the one made again with another agent is stored. */
  remove(sessionId: string): Promise<void>;
  /** Makes again a worktree Kestrel removed because its work was safe elsewhere (worker-nodes.md 17.3); throws `Refused` when it cannot. */
  restoreWorktree?(sessionId: string): Promise<unknown>;
}

/** A sidebar nothing was asked in yet: idle, with no conversation of its own. */
export const untouchedAside = (session: Session, detail: StoredDetail | null): boolean =>
  session.state !== 'running' && session.state !== 'attention' && (detail?.messages.length ?? 0) === 0;

/** The conversation through the point, as text: what a sidebar gets when it cannot take a copy of the agent's own. */
function excerptThrough(messages: readonly ChatMessage[], point: ChatMessage): string {
  return messages.slice(0, messages.indexOf(point) + 1)
    .filter((m) => m.text.trim()).map((m) => `${m.author === 'you' ? 'User' : 'Assistant'}: ${m.text}`).join('\n\n').slice(-32_000);
}

/**
 * Where in the agent's conversation the copy ends: at the end of the turn the point is in (`at`),
 * or at the end of the conversation when that is the latest turn (`at` undefined). When Kestrel has
 * no record of where an earlier turn ends, the whole conversation is copied and the sidebar is told
 * (`whole`). Throws the reason when it cannot be done.
 */
export function asideCut(messages: readonly ChatMessage[], pointId: string): { at?: string; whole?: true } {
  const index = messages.findIndex((m) => m.id === pointId);
  if (index < 0) throw new Refused('That point is no longer in this conversation.');
  const spans = turnSpans(messages);
  const n = spans.findIndex((span) => index >= span.start && index <= span.end);
  const latest = n < 0 || n === spans.length - 1;
  const point = n >= 0 && forkPointOf(startersOf(messages, spans[n]!));
  if (point) return { at: point };
  return latest ? {} : { whole: true };
}

/** A sidebar ready to be stored: everything checked and copied, nothing written yet. */
interface Prepared {
  session: NewSession & { aside: AsideOf };
  detail: StoredDetail;
}

export class Asides {
  /** Sidebars being made now, by finding, so a second click waits for the first instead of forking twice. */
  private readonly making = new Map<string, Promise<Session>>();
  /** Messages on their way into a session now, by session: a sidebar being asked is never swapped for another agent's. */
  private readonly replying = new Map<string, number>();
  /** Sidebars being swapped for another agent's now: a message to one waits for nothing and is refused. */
  private readonly swapping = new Set<string>();
  private readonly deleting = new Set<string>();

  /**
   * Use the same admission boundary as a reply, including one still preparing its first turn. `busy` when one of them
   * is being replied to, swapped or deleted now, so nothing ran and the caller tries again later; else what `remove` said.
   */
  async deleteIfIdle<T>(ids: string[], remove: () => Promise<T>): Promise<T | 'busy'> {
    if (ids.some(id => this.replying.has(id) || this.swapping.has(id) || this.deleting.has(id))) return 'busy';
    for (const id of ids) this.deleting.add(id);
    try { return await remove(); } finally { for (const id of ids) this.deleting.delete(id); }
  }

  constructor(private readonly deps: AsideDeps) {}

  /** The sidebar from one point of a session's conversation: the one there is with that key, or a new one. Throws `Refused` with the reason. */
  async open(sessionId: string, request: AsideRequest): Promise<Session> {
    const key = request.key || `point:${request.at}`;
    if (key.length > ASIDE_KEY_MAX) throw new Refused(`A ${ASIDE_WORD}'s key can be at most ${ASIDE_KEY_MAX} characters.`);
    const making = `${sessionId}\n${key}`;
    const pending = this.making.get(making);
    if (pending) return pending;
    const made = this.make(sessionId, { ...request, key }).finally(() => this.making.delete(making));
    this.making.set(making, made);
    return made;
  }

  /**
   * A message the user sends into a session, admitted against a swap (Runtime.reply): refused while that sidebar is
   * being made again with another agent, and while it is on its way no swap of it starts.
   */
  async admit<T>(sessionId: string, send: () => Promise<T>): Promise<T> {
    if (this.deleting.has(sessionId)) throw new Refused('This scheduled workspace is being deleted.');
    if (this.swapping.has(sessionId)) throw new Refused(`This ${ASIDE_WORD} is being started with another agent. Send it again in a moment.`);
    this.replying.set(sessionId, (this.replying.get(sessionId) ?? 0) + 1);
    try {
      return await send();
    } finally {
      const left = (this.replying.get(sessionId) ?? 1) - 1;
      if (left > 0) this.replying.set(sessionId, left);
      else this.replying.delete(sessionId);
    }
  }

  /** The sidebar a session is, or null. */
  async asideOf(sessionId: string): Promise<AsideOf | null> {
    return (await this.deps.workspace.state()).sessions.find((s) => s.id === sessionId)?.aside ?? null;
  }

  private async make(sessionId: string, request: AsideRequest & { key: string }): Promise<Session> {
    const state = await this.deps.workspace.state();
    const main = state.sessions.find((s) => s.id === sessionId);
    if (!main) throw new Refused('No such session.');
    // One about a saved followup is asked for again by its own id, on whichever computer runs it.
    if (main.aside && ownedByFollowup(main.aside)) return this.remade(main, request.agent);
    if (main.aside) throw new Refused(`A ${ASIDE_WORD} has no ${ASIDE_WORD}s of its own: ask about it here.`);
    const agent = request.agent ?? main.agent;
    const existing = state.sessions.find((s) => s.aside && sameAside(s.aside, { sessionId, key: request.key }));
    if (!existing) {
      const made = await this.prepare(main, { ...request, agent });
      return this.deps.workspace.addAside(sessionId, made.session, made.detail);
    }
    if (!request.agent || existing.agent === agent || !(await this.untouched(existing.id))) return existing;
    // Made again from the same point, about the same thing: what it was told then (its first news) is kept. The new
    // one is checked and built first, so a refusal leaves the old one as it was.
    const { name, summary } = existing.aside!;
    const made = await this.prepare(main, { ...request, agent, at: existing.aside!.at, subject: request.subject ?? (name ? { name, summary } : null) }, await this.briefOf(existing.id));
    return this.swap(existing, made);
  }

  /** What a sidebar was told when it started. */
  private async briefOf(id: string): Promise<string | undefined> {
    const first = (await this.deps.conversation(id))?.inbox?.[0];
    return typeof first === 'string' ? first : undefined;
  }

  /** Puts `made` in the place of a sidebar nothing was asked in, and removes that one. */
  private async swap(existing: Session, made: Prepared): Promise<Session> {
    // The swap itself: only while nothing is being asked in the old one, and only if it is still untouched.
    if (this.replying.has(existing.id) || this.swapping.has(existing.id)) return existing;
    this.swapping.add(existing.id);
    try {
      if (!(await this.untouched(existing.id))) return existing;
      const replacement = await this.deps.workspace.addAside(existing.aside!.sessionId, made.session, made.detail);
      try {
        await this.deps.remove(existing.id);
      } catch (error) {
        await this.deps.remove(replacement.id).catch(() => {});
        throw error;
      }
      return replacement;
    } finally {
      this.swapping.delete(existing.id);
    }
  }

  /**
   * The sidebar about a question in a saved followup that has no conversation to start from: the one there is with that
   * key, or a new one. It starts a conversation of its own, read only, in the followup's project when this computer has
   * it, and is told only `subject`. `stays`: nothing of it may leave this computer.
   */
  async openAbout(followup: string, request: { key: string; subject: AsideSubject; projectId: string | null; agent: Agent; stays: boolean }): Promise<Session> {
    const sessionId = followupOwner(followup);
    const making = `${sessionId}\n${request.key}`;
    const pending = this.making.get(making);
    if (pending) return pending;
    const made = (async () => {
      const state = await this.deps.workspace.state();
      const existing = state.sessions.find((s) => s.aside && sameAside(s.aside, { sessionId, key: request.key }));
      if (existing) return existing;
      const project = state.projects.find((p) => p.id === request.projectId && !p.away);
      const { name, summary, context } = request.subject;
      const of: AsideOf = { sessionId, at: request.key, key: request.key, name, summary, ...(request.stays ? { stays: true as const } : {}) };
      const ready = this.prepareAbout(of, project?.id ?? null, request.agent, asideBrief(of, context ?? summary));
      return this.deps.workspace.addAside(sessionId, ready.session, ready.detail);
    })().finally(() => this.making.delete(making));
    this.making.set(making, made);
    return made;
  }

  private prepareAbout(of: AsideOf, projectId: string | null, agent: Agent, brief: string): Prepared {
    if (!this.deps.adapterFor(agent)) throw new Refused(`${AGENT_LABEL[agent]} is unavailable.`);
    return {
      session: { title: asideTitle(of), agent, startedIn: projectId, startedFolderId: null, groupId: null, state: 'done', note: ASIDE_NAME, aside: of },
      detail: { messages: [], files: [], agentOutput: '', kestrelTools: 'unknown', agentSessionId: null, settings: { model: '', permission: 'readonly' }, inbox: [brief] },
    };
  }

  /** A followup's sidebar with the agent asked for: made again, told the same, while nothing was asked in it. */
  private async remade(existing: Session, agent: Agent | undefined): Promise<Session> {
    if (!agent || existing.agent === agent || !(await this.untouched(existing.id))) return existing;
    const { order: _order, ...of } = existing.aside!;
    return this.swap(existing, this.prepareAbout(of, existing.startedIn, agent, (await this.briefOf(existing.id)) ?? asideBrief(of, of.summary)));
  }

  /** Whether a sidebar is still there and nothing was asked in it. */
  private async untouched(id: string): Promise<boolean> {
    const session = (await this.deps.workspace.state()).sessions.find((s) => s.id === id);
    return !!session && untouchedAside(session, await this.deps.conversation(id));
  }

  /** Check and copy everything a new sidebar needs, writing nothing. Throws `Refused` with the reason. */
  private async prepare(asked: Session, request: AsideRequest & { key: string; agent: Agent }, brief?: string): Promise<Prepared> {
    const sessionId = asked.id;
    // A worktree Kestrel removed because its work is safe elsewhere is checked out again first, as a reply would.
    // Asked every time: a restore under way has already cleared `worktreeRemoved` while its setup runs.
    const main = this.deps.restoreWorktree
      ? (await this.deps.restoreWorktree(sessionId), (await this.deps.workspace.state()).sessions.find((s) => s.id === sessionId) ?? asked)
      : asked;
    const agent = request.agent;
    // Another agent cannot take a copy of this one's conversation: it starts its own, with the conversation as text.
    const sameAgent = agent === main.agent;
    const refusal = sameAgent ? asideRefusal(agent) : null;
    if (refusal) throw new Refused(refusal);
    if (!this.deps.adapterFor(agent)) throw new Refused(`${AGENT_LABEL[agent]} is unavailable.`);
    const fork = sameAgent ? this.deps.adapterFor(main.agent)?.fork : undefined;
    if (sameAgent && !fork) throw new Refused(`${AGENT_LABEL[main.agent]} in Kestrel cannot fork a conversation, so a ${ASIDE_WORD} cannot start from this session.`);
    const conversation = await this.deps.conversation(sessionId);
    if (!conversation) throw new Refused(`"${main.title}" never got far enough to have a conversation to copy.`);
    const point = conversation.messages.find((m) => m.id === request.at);
    if (!point) throw new Refused('That point is no longer in this conversation.');
    const directory = main.worktreePath;
    if (!directory || main.worktreeDiscarded || !existsSync(directory)) throw new Refused(`A ${ASIDE_WORD} reads the session's worktree, and "${main.title}" has none now.${noWorktreeTail(main)}`);
    const cut = asideCut(conversation.messages, request.at);
    // A live native transcript can end between a tool call and its result. Carry the visible
    // conversation as text into an independent thread instead of copying that protocol state.
    const snapshot = !sameAgent || main.state === 'running' || turnUnderWay(conversation.messages);
    let agentSessionId: string | null = null;
    if (!snapshot && fork) {
      if (!conversation.agentSessionId) throw new Refused(`"${main.title}" has no agent conversation to copy.`);
      try {
        agentSessionId = await fork(conversation.agentSessionId, { from: directory, to: directory, ...(cut.at ? { at: cut.at } : {}) });
      } catch (error) {
        throw new Refused(`The agent could not copy the conversation: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const subject = request.subject ?? null;
    const of: AsideOf = { sessionId, at: request.at, key: request.key, ...(subject ? { name: subject.name } : {}), summary: subject?.summary || pointSummary(point.text), ...(!snapshot && cut.whole ? { whole: true as const } : {}) };
    const about = subject?.context ?? `The point the user started from is this ${point.author === 'you' ? 'message of theirs' : 'part of the conversation'}:\n\n${point.text.trim().slice(0, 4_000) || '(a card with no text)'}`;
    const excerpt = snapshot ? excerptThrough(conversation.messages, point) : '';
    const detail: StoredDetail = {
      messages: [],
      files: [],
      agentOutput: '',
      kestrelTools: conversation.kestrelTools,
      kestrelMissing: conversation.kestrelMissing ?? [],
      agentSessionId,
      // Read only, whatever the parent's own mode: it talks, and reads the worktree to check what it says.
      // Another agent starts on its own default model: the parent's is that agent's name for one.
      settings: { ...(sameAgent ? (conversation.settings ?? { model: '' }) : { model: '' }), permission: 'readonly' },
      inbox: [brief ?? asideBrief(of, about), ...(excerpt ? [`Recent conversation through the selected point:\n\n${excerpt}`] : [])],
      guest: { hostId: sessionId, role: 'review', writes: false },
    };
    return { session: { title: asideTitle(of), agent, startedIn: main.startedIn, startedFolderId: main.startedFolderId, groupId: null, state: 'done', note: ASIDE_NAME, aside: of, hostId: sessionId }, detail };
  }
}
