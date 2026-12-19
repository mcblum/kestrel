// Reading and changing the agents' book (shared/account-agents.ts): what the routes, the push, the delegation and the
// agent tools call. The view is worked out once per change of the book and kept until the next, so a read never
// recomputes it. Every refusal is `Refused` with the reason the book's problem functions word.
import { bookWithChannel, channelProblem, channelsOf, CHANNELS_MAX, type NotifyChannel } from '@kestrel/agent-contract/shared/notify-channels';
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/refused';
import {
  addedRolesOf, agentDefinitionProblem, agentOf, agentsOf, bookWithDefinition, bookWithInstructions, bookWithNewAgent, bookWithoutAgent, bookWithoutRole,
  bookWithRestored, bookWithRole, cleanDefinition, cleanRole, instructionsProblem, isAgentId, LOCAL_AGENT_MACHINE, MAX_AGENTS, restoreProblem, roleProblem,
  roleRemovalProblem, rolesOf, type AccountAgent,
  agentLearning, bookWithAgentLearning, bookWithLearning, bookWithLesson, bookWithLessonChanged, bookWithoutLessons, bookWithQuiet, isLearningMode, isLessonKey,
  learningOf, tryFirstOf, bookWithTryFirst, factoriesOn, bookWithFactories, lessonChangeProblem, lessonProblem, lessonsFullProblem, LESSONS_MAX, newLesson, isOwnLesson, type AgentLesson, type LearningMode, type LessonChange, type LessonSource, type LessonWhere,
} from '@kestrel/agent-contract/shared/account-agents';
import { BUILT_IN_ROLES, kindOf, type RoleDef } from '@kestrel/agent-contract/shared/roles';
import { scorecardsOf, type Scorecard } from '../shared/agent-parts.ts';
import type { AgentsBook } from './book.ts';
import { agentHomeProblem, soleFactory, type AccountFactory } from '@kestrel/agent-contract/shared/account-factories';
import type { AgentParts } from './parts.ts';
import { agentRepos, notesPathOf, notesRowsOf, type AgentNotesRow } from '@kestrel/agent-contract/shared/agent-notes';
import { roleNamed } from '@kestrel/agent-contract/shared/roles';
import { FactoriesSwitch } from '../factories-switch.ts';

/** What every window holds of the book (the store's `agents` slice) and what `agent_list` reads: the agents, newest first, and every role. */
export interface AgentsView {
  agents: AccountAgent[];
  roles: RoleDef[];
  /** The account's learning mode (Settings → Factories). */
  learning: LearningMode;
  /** "Try it before it is called done" (Settings → Factories): a Build part's work is tried by a verify part first. */
  tryFirst: boolean;
  /** The notify channels set up for the account (shared/notify-channels.ts): names only, never a secret. */
  channels: NotifyChannel[];
  /** "Enable factories" (Settings → Experimental; shared/factories-switch.ts): off unless switched on. */
  factories: boolean;
  /** Each agent's scorecard, by its id (shared/agent-parts.ts `scorecardOf`), from the parts held. */
  scorecards: Record<string, Scorecard>;
  /**
   * For each agent, by its id, the projects it serves and whether each has its notes file (shared/agent-notes.ts), as
   * this computer or another that has the project answered; `unknown` where no computer that answered has it.
   */
  notes: Record<string, AgentNotesRow[]>;
}

/** A lesson as `agent_learn` gives it, before it is checked. */
export interface LearnRequest {
  text: string;
  from: { kind: LessonSource; note?: string };
  /** The session it came from. */
  session: string;
  /** The version of the agent's instructions that session ran. */
  version: number;
  /** Where it went (design section 16): the agent's own lessons by default; a pointer when it went to notes or the knowledge base. */
  where?: LessonWhere;
}

/** What became of a lesson: proposed (Ask first; the card asks), kept (Keep, and prune), or not asked (Don't ask again). */
export type Learned = { outcome: 'proposed' | 'kept'; agent: AccountAgent; lesson: AgentLesson } | { outcome: 'quiet'; agent: AccountAgent };

/** No agents and the built-in roles: what a part is resolved against where there is no book (a test of the delegation alone). */
export const NO_AGENTS: AgentsView = { agents: [], roles: [...BUILT_IN_ROLES], learning: 'ask', tryFirst: false, channels: [], factories: false, scorecards: {}, notes: {} };

export class AgentsService {
  private cached: Promise<AgentsView> | null = null;
  private readonly listeners = new Set<() => void>();
  /** This computer's id on the account, or `local` before it has one: who an agent made here is by. Set where Kestrel Connect starts. */
  machine: () => string = () => LOCAL_AGENT_MACHINE;
  /**
   * The account's factories, which an agent's factory and scope are checked against (set where the factories' book is
   * made, runtime.ts); null in a test of this book alone, where an agent goes to My factory unchecked.
   */
  homes: (() => Promise<AccountFactory[]>) | null = null;
  /** "Enable factories" as last read from this book (factories-switch.ts): what every gate asks. */
  readonly switch: FactoriesSwitch;

  constructor(
    readonly book: AgentsBook,
    private readonly newId: () => string = () => randomUUID(),
    /** The parts the agents ran, for their scorecards; none where there is no store of them (a test of the book alone). */
    readonly parts: AgentParts | null = null,
  ) {
    this.switch = new FactoriesSwitch(book);
    book.onChange(() => this.refresh());
    parts?.onChange(() => this.refresh());
  }

  /** Worked out again at the next read, and every listener told: the book, the parts or the factories changed. */
  refresh(): void {
    this.cached = null;
    for (const listener of this.listeners) listener();
  }

  /** The book, the scorecards and the notes rows as every view shows them, worked out once per change of any. */
  view(): Promise<AgentsView> {
    this.cached ??= Promise.all([this.book.book(), this.parts?.list() ?? [], this.parts?.notes() ?? {}, this.homes?.() ?? []]).then(([book, parts, answers, factories]) => {
      const agents = agentsOf(book);
      const roles = rolesOf(book);
      const scorecards = scorecardsOf(agents.map((a) => ({ id: a.id, version: a.text.version, kind: kindOf(a.def.role, roles) ?? 'build' })), parts);
      const me = this.machine();
      const notes = Object.fromEntries(agents.map((a) => [a.id, notesRowsOf(a.id, agentRepos(a, factories), notesPathOf(a.def, roleNamed(a.def.role, roles)?.name ?? a.def.role), answers, me, LOCAL_AGENT_MACHINE)]));
      return { agents, roles, learning: learningOf(book), tryFirst: tryFirstOf(book), channels: channelsOf(book), factories: factoriesOn(book), scorecards, notes };
    });
    return this.cached;
  }

  /** The roles and agents available to work. Factory assignments and checks require the switch. */
  async inUse(): Promise<AgentsView> {
    const view = await this.view();
    return this.switch.on ? view : { ...view, agents: view.agents.filter((a) => a.def.factory === null) };
  }

  /** Told after every change of the book, here or from the account. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async agent(id: string): Promise<AccountAgent> {
    const found = (await this.view()).agents.find((a) => a.id === id);
    if (!found) throw new Refused('There is no such agent.');
    return found;
  }

  /** A new agent from its definition and instructions; its id. */
  async create(raw: Record<string, unknown>): Promise<{ id: string }> {
    const id = this.newId();
    const homed = await this.homed(raw.def, null);
    const roleId = raw.newRole === undefined ? null : this.newId();
    return this.book.change((book, now) => {
      let next = book;
      let definition = homed;
      if (roleId) {
        const draft = homed as Record<string, unknown> | null;
        if (draft?.factory !== null) throw new Refused('Only a project agent can create its role during setup.');
        const problem = roleProblem(raw.newRole, rolesOf(book));
        if (problem) throw new Refused(problem);
        next = bookWithRole(book, roleId, cleanRole(raw.newRole), now);
        definition = { ...draft, role: roleId };
      }
      const roles = rolesOf(next);
      const problem = agentDefinitionProblem(definition, roles) ?? instructionsProblem(raw.text ?? '');
      if (problem) throw new Refused(problem);
      if (agentsOf(book).length >= MAX_AGENTS) throw new Refused(`There can be at most ${MAX_AGENTS} agents.`);
      const def = cleanDefinition(definition, roles);
      const twin = agentsOf(book).find((a) => a.def.name.toLowerCase() === def.name.toLowerCase());
      if (twin) throw new Refused(`There is already an agent called "${twin.def.name}". Give this one another name.`);
      return { book: bookWithNewAgent(next, id, { at: now, by: this.machine() }, def, (raw.text as string | undefined) ?? '', now), answer: { id } };
    });
  }

  /** Its definition changed; the instructions stay as they are. */
  async changeDefinition(id: string, def: unknown): Promise<AccountAgent> {
    const existing = (await this.view()).agents.find((a) => a.id === id);
    const homed = await this.homed(def, existing?.def.factory ?? null);
    return this.change(id, (book, now) => {
      const roles = rolesOf(book);
      const problem = agentDefinitionProblem(homed, roles);
      if (problem) throw new Refused(problem);
      const clean = cleanDefinition(homed, roles);
      const twin = agentsOf(book).find((a) => a.id !== id && a.def.name.toLowerCase() === clean.name.toLowerCase());
      if (twin) throw new Refused(`There is already an agent called "${twin.def.name}". Give this one another name.`);
      return bookWithDefinition(book, id, clean, now);
    });
  }

  /**
   * A definition with its factory, checked (shared/account-factories.ts `agentHomeProblem`): the one it names, else the
   * one it is in (`current`), else the only factory of the user's. Refused with the reason. Unchanged with no factories
   * to check against (a test of the book alone).
   */
  private async homed(def: unknown, current: string | null): Promise<unknown> {
    if (!this.homes || typeof def !== 'object' || def === null || Array.isArray(def)) return def;
    const v = def as Record<string, unknown>;
    if (v.factory === null) return def;
    const factories = await this.homes();
    const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : 'The agent';
    const sole = soleFactory(factories, name);
    const factory = typeof v.factory === 'string' ? v.factory : current ?? ('id' in sole ? sole.id : null);
    if (factory === null) throw new Refused((sole as { refusal: string }).refusal);
    const problem = agentHomeProblem({ name, factory, scope: typeof v.scope === 'string' ? v.scope : 'all' }, factories);
    if (problem) throw new Refused(problem);
    return { ...v, factory };
  }

  /** New instructions: the next version, the previous text kept. Unchanged text makes no version. */
  changeInstructions(id: string, text: unknown): Promise<AccountAgent> {
    return this.change(id, (book, now) => {
      const problem = instructionsProblem(text);
      if (problem) throw new Refused(problem);
      return bookWithInstructions(book, id, text as string, now);
    });
  }

  /**
   * A proposed version saved (agent_propose's card): the instructions as the next version and the lessons folded into
   * them removed, in one write, so no computer ever holds the new text with the old lessons beside it.
   */
  adopt(id: string, text: unknown, folded: readonly string[]): Promise<AccountAgent> {
    return this.change(id, (book, now) => {
      const problem = instructionsProblem(text);
      if (problem) throw new Refused(problem);
      const written = bookWithInstructions(book, id, text as string, now);
      return folded.length > 0 ? bookWithoutLessons(written, id, folded, now).book : written;
    });
  }

  /** An earlier version's text made the next version. */
  restore(id: string, version: unknown): Promise<AccountAgent> {
    return this.change(id, (book, now) => {
      if (!Number.isInteger(version)) throw new Refused('Say which version to restore, by its number.');
      const problem = restoreProblem(book, id, version as number);
      if (problem) throw new Refused(problem);
      return bookWithRestored(book, id, version as number, now);
    });
  }

  delete(id: string): Promise<{ deleted: string }> {
    return this.book.change((book, now) => {
      if (!agentOf(book, id)) throw new Refused('There is no such agent.');
      return { book: bookWithoutAgent(book, id, now), answer: { deleted: id } };
    });
  }

  /** A role of the user's own; its id. */
  addRole(raw: Record<string, unknown>): Promise<RoleDef> {
    const id = `r-${this.newId()}`;
    return this.book.change((book, now) => {
      const problem = roleProblem(raw, rolesOf(book));
      if (problem) throw new Refused(problem);
      const role = cleanRole(raw);
      return { book: bookWithRole(book, id, role, now), answer: { id, ...role } };
    });
  }

  removeRole(id: string): Promise<{ removed: string }> {
    return this.book.change((book, now) => {
      const problem = roleRemovalProblem(id, book);
      if (problem) throw new Refused(problem);
      return { book: bookWithoutRole(book, id, now), answer: { removed: id } };
    });
  }

  // ---- learning (design section 4) ----------------------------------------------------------------------------------

  /** The account's learning mode. */
  setLearning(mode: unknown): Promise<{ learning: LearningMode }> {
    if (!isLearningMode(mode)) return Promise.reject(new Refused('Choose Ask first or Keep, and prune.'));
    return this.book.change((book, now) => ({ book: bookWithLearning(book, mode, now), answer: { learning: mode } }));
  }

  /** "Try it before it is called done", for the account. */
  setTryFirst(on: unknown): Promise<{ tryFirst: boolean }> {
    if (typeof on !== 'boolean') return Promise.reject(new Refused('Say on (true) or off (false).'));
    return this.book.change((book, now) => ({ book: bookWithTryFirst(book, on, now), answer: { tryFirst: on } }));
  }

  /** A notify channel saved for the account (replacing one of its name), or, with `channel` null, `name`'s removed. */
  /**
   * `owns` is only for Settings → Notifications' own service (notify-channels/service.ts), which made the channel's Vault
   * secret and knows its id. Any other writer (the older /api/agent-book/channels route) never says which secret a channel
   * owns: a channel keeps the id stored for it while it still names that secret, and one sent is dropped.
   */
  setChannel(name: unknown, channel: unknown, { owns = false }: { owns?: boolean } = {}): Promise<{ channels: NotifyChannel[] }> {
    if (typeof name !== 'string' || !name.trim()) return Promise.reject(new Refused('Name the channel.'));
    if (channel !== null) {
      const problem = channelProblem(channel);
      if (problem) return Promise.reject(new Refused(problem));
      if ((channel as NotifyChannel).name.trim().toLowerCase() !== name.trim().toLowerCase()) return Promise.reject(new Refused('A channel keeps its name: remove it and add one with the new name.'));
    }
    return this.book.change((book, now) => {
      if (channel !== null && channelsOf(book).length >= CHANNELS_MAX && !channelsOf(book).some((c) => c.name.toLowerCase() === name.trim().toLowerCase())) throw new Refused(`An account has at most ${CHANNELS_MAX} channels. Remove one first.`);
      const next = bookWithChannel(book, name, channel === null || owns ? (channel as NotifyChannel | null) : withStoredOwner(channelsOf(book), channel as NotifyChannel), now);
      return { book: next, answer: { channels: channelsOf(next) } };
    });
  }

  /**
   * "Enable factories", for the account. Switching it off is refused while `running` names runs of the account's
   * workflows under way (shared/factories-switch.ts `switchOffRefusal`); nothing is deleted either way.
   */
  async setFactories(on: unknown, running: () => Promise<string | null> = async () => null): Promise<{ factories: boolean }> {
    if (typeof on !== 'boolean') throw new Refused('Say on (true) or off (false).');
    if (!on) {
      const refusal = await running();
      if (refusal) throw new Refused(refusal);
    }
    const answer = await this.book.change((book, now) => ({ book: bookWithFactories(book, on, now), answer: { factories: on } }));
    await this.switch.refresh();
    return answer;
  }

  /** An agent's own learning mode; null follows the account's. */
  setAgentLearning(id: string, mode: unknown): Promise<AccountAgent> {
    if (mode !== null && !isLearningMode(mode)) return Promise.reject(new Refused('Choose Ask first, Keep, and prune, or the account’s setting.'));
    return this.change(id, (book, now) => bookWithAgentLearning(book, id, mode as LearningMode | null, now));
  }

  /** "Don't ask again for this agent": in Ask first, nothing it learns is proposed until its mode is chosen again. */
  quiet(id: string): Promise<AccountAgent> {
    return this.change(id, (book, now) => bookWithQuiet(book, id, now));
  }

  /**
   * A lesson for an agent, in its mode: proposed in Ask first (unless the user said not to ask), kept at once in Keep,
   * and prune. Refused, with the reason, when it is not one sentence, too long, a likely secret, or the list is full.
   */
  learn(id: string, raw: LearnRequest): Promise<Learned> {
    if (!isAgentId(id)) return Promise.reject(new Refused('There is no such agent.'));
    const problem = lessonProblem(raw);
    if (problem) return Promise.reject(new Refused(problem));
    const key = this.newId();
    return this.book.change<Learned>((book, now) => {
      const agent = agentOf(book, id);
      if (!agent) throw new Refused('There is no such agent.');
      const mode = agentLearning(agent, learningOf(book));
      if (mode === 'ask' && agent.quiet) return { book, answer: { outcome: 'quiet' as const, agent } };
      const full = lessonsFullProblem(agent, raw.where);
      if (full) throw new Refused(full);
      const next = bookWithLesson(book, id, key, newLesson(raw, mode, raw.session, raw.version, now), now);
      const lesson = agentOf(next, id)!.lessons.find((l) => l.key === key)!;
      return { book: next, answer: { outcome: mode === 'ask' ? ('proposed' as const) : ('kept' as const), agent: agentOf(next, id)!, lesson } };
    });
  }

  /** Keep a proposed lesson, mark a kept one seen, or reword one. */
  changeLesson(id: string, key: string, raw: Record<string, unknown>): Promise<AccountAgent> {
    const change: LessonChange = { ...(raw.keep === true ? { keep: true as const } : {}), ...(raw.seen === true ? { seen: true as const } : {}), ...(typeof raw.text === 'string' ? { text: raw.text } : {}) };
    if (!isLessonKey(key) || Object.keys(change).length === 0) return Promise.reject(new Refused('Say what to change of the lesson: keep it, mark it seen, or its words.'));
    return this.change(id, (book, now) => {
      const problem = lessonChangeProblem(book, id, key, change);
      if (problem) throw new Refused(problem);
      return bookWithLessonChanged(book, id, key, change, now);
    });
  }

  /** Lessons removed (Remove, Not now); the lessons as they were, for Undo. */
  removeLessons(id: string, keys: unknown): Promise<{ removed: AgentLesson[] }> {
    if (!Array.isArray(keys) || keys.length === 0 || !keys.every(isLessonKey)) return Promise.reject(new Refused('Say which lessons to remove.'));
    if (!isAgentId(id)) return Promise.reject(new Refused('There is no such agent.'));
    return this.book.change((book, now) => {
      if (!agentOf(book, id)) throw new Refused('There is no such agent.');
      const { book: next, removed } = bookWithoutLessons(book, id, keys as string[], now);
      if (removed.length === 0) throw new Refused('Those lessons are not there any more.');
      return { book: next, answer: { removed } };
    });
  }

  /** Undo of a removal: the lessons put back as they were, the same action the other way. */
  restoreLessons(id: string, lessons: unknown): Promise<AccountAgent> {
    const list = Array.isArray(lessons) ? (lessons as Record<string, unknown>[]) : [];
    const bad = list.length === 0 || list.some((l) => !isLessonKey(l?.key) || lessonProblem(l) !== null || (l.state !== 'kept' && l.state !== 'proposed') || typeof l.at !== 'number' || !Number.isInteger(l.version));
    if (bad) return Promise.reject(new Refused('Those lessons cannot be put back.'));
    return this.change(id, (book, now) => {
      const agent = agentOf(book, id)!;
      const back = list.filter((l) => !agent.lessons.some((x) => x.key === l.key));
      const own = agent.lessons.filter(isOwnLesson).length;
      if (own + back.filter((l) => isOwnLesson(l as { where?: LessonWhere })).length > LESSONS_MAX) throw new Refused(`${agent.def.name} has room for ${LESSONS_MAX - own} more lessons, so these cannot all be put back.`);
      return back.reduce<typeof book>((b, l) => bookWithLesson(b, id, l.key as string, l as unknown as AgentLesson, now), book);
    });
  }

  /** The roles the user added, as the book holds them now. */
  async addedRoles(): Promise<RoleDef[]> {
    return addedRolesOf(await this.book.book());
  }

  private change(id: string, work: (book: Parameters<Parameters<AgentsBook['change']>[0]>[0], now: number) => ReturnType<typeof bookWithDefinition>): Promise<AccountAgent> {
    if (!isAgentId(id)) return Promise.reject(new Refused('There is no such agent.'));
    return this.book.change((book, now) => {
      if (!agentOf(book, id)) throw new Refused('There is no such agent.');
      const next = work(book, now);
      return { book: next, answer: agentOf(next, id)! };
    });
  }
}

/** A channel from a writer that may not say which Vault secret it owns: the stored id while it names the same secret. */
function withStoredOwner(channels: readonly NotifyChannel[], channel: NotifyChannel): NotifyChannel {
  const { secretId: _sent, ...fields } = channel;
  const stored = channels.find((c) => c.name.toLowerCase() === channel.name.trim().toLowerCase());
  return stored?.secretId !== undefined && stored.secret === fields.secret.trim() ? { ...fields, secretId: stored.secretId } : fields;
}
