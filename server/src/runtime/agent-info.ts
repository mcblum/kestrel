// What the agents can tell without running a turn: which can start now, the models each offers, the
// controls under the message box, what "/" offers (before a session exists, and for one opened
// without a list), and how full a session's context window is. Each answer that is slow to get is
// asked once and shared. Moved out of runtime.ts as it was (0.0.18).
import type { AgentSignIn } from '@kestrel/agent-contract/agent-sign-in';
import { asRememberedModels, modelLabel, modelToSend, rememberModels, withFormer } from '@kestrel/agent-contract';
import type { AgentCapabilities, AgentEvent, AvailabilityAnswer, ModelList, ModelOption } from '@kestrel/agent-contract';

export type { ModelList };
import { AGENT_LABEL, type Agent, type Session } from '@kestrel/agent-contract/core';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { contextNote, type ContextUsage } from '@kestrel/agent-contract';
import { DEFAULT_PERMISSION, PERMISSION_LEVELS } from '@kestrel/agent-contract/core';
import { defaultFolder, folderOf } from '@kestrel/agent-contract/projects';
import type { SlashCommand } from '@kestrel/agent-contract';
import { Refused } from '../workspace.ts';
import { availabilityHere, AgentTroubles, failedHere, type AgentsWhere } from './agent-trouble.ts';
import type { NodeAgentProblem } from '@kestrel/agent-contract/computers';
import { noteContext } from './events.ts';
import { opencodeDatabase } from '@kestrel/provider-opencode/adapter/one-at-a-time';
import { homedir } from 'node:os';
import type { RuntimeHost } from './host.ts';
import { isWorking, type Live } from './record.ts';
import { agentStartOptions } from './start-options.ts';

type FailedEvent = Extract<AgentEvent, { type: 'failed' }>;

/** Stands in for a session id where one is asked for before the session exists (the new-session box's slash commands). */
const DRAFT_SESSION = 'draft';

/** A session's context window as a device shows it: the measurement, or the words in its place. */
export type ContextShown = { context: ContextUsage; contextNote?: undefined } | { context: null; contextNote: string };

export class CliProbeDeferred extends Refused {
  constructor() { super('Kestrel is installing an update for this CLI. Try again when it finishes.'); }
}

/** Where the models an agent has listed are remembered, by id (agent-contract, former-models.ts). This computer's: its agents' lists are its own. */
const rememberedModelsKey = (agent: Agent): string => `models-listed:${agent}`;

/** GET /api/agents. */
export interface AgentAvailability {
  available: Agent[];
  notes: Partial<Record<Agent, string>>;
  signIn: Agent[];
  /** On a worker node only: why each agent that cannot run cannot, as a value, for the node's own terminal. */
  problems?: Partial<Record<Agent, NodeAgentProblem>>;
}

export type AgentInfoHost = Pick<RuntimeHost, 'workspace' | 'adapters' | 'emitLive' | 'onEvent' | 'scratch' | 'toolHost' | 'optionsFor' | 'sessionOrThrow' | 'recordFor' | 'now'>;

/**
 * How long a model list is kept before the agent is asked again. What an agent offers follows how
 * it is signed in and configured (Codex pointed at a cloud provider, then at a ChatGPT sign-in), and
 * that can change while Kestrel runs: kept for the whole run, the picker showed the old list until a restart.
 */
export const MODELS_TTL_MS = 5 * 60_000;

/** How long `recentAvailability` reuses an answer: asking starts each agent's program to see whether it is signed in. */
export const AVAILABILITY_TTL_MS = 60_000;

export class AgentInfo {
  /** The models an agent offers, and when it said so. Kept for `MODELS_TTL_MS` once it has answered from the SDK. */
  private readonly modelCache = new Map<Agent, { at: number; list: ModelList }>();
  /** Every model each agent has listed, as last listed (former-models.ts): read once from the store, then kept. */
  private readonly listedBefore = new Map<Agent, Promise<ModelOption[]>>();
  /** Each agent's last list with what is known of the ids it lacks, for what must not wait on the agent. */
  private readonly lastKnown = new Map<Agent, ModelOption[]>();
  /** What was remembered when Kestrel started, as names only: until the agent's first list. */
  private readonly namesBefore = new Map<Agent, ModelOption[]>();
  /** What each agent last answered (its availability; its model list), to tell when that changed. */
  private readonly lastSaid = new Map<string, string>();
  private readonly agentListeners = new Set<() => void>();

  /**
   * Told when an agent's answer differs from the one it gave before: it became available or not (signed in,
   * signed out, installed), or listed other models. Only on an answer something asked for: nothing is polled.
   */
  onAgentsChange(listener: () => void): () => void {
    this.agentListeners.add(listener);
    return () => void this.agentListeners.delete(listener);
  }

  private said(key: string, answer: unknown): void {
    const json = JSON.stringify(answer);
    const before = this.lastSaid.get(key);
    this.lastSaid.set(key, json);
    if (before !== undefined && before !== json) for (const listener of this.agentListeners) listener();
  }
  /** What "/" offers before a session exists, by agent and folder: asked once per server run, and again only after it could not say. */
  private readonly draftSlash = new Map<string, Promise<SlashCommand[] | null>>();
  /** A context measurement being asked of a session's agent, so a second click waits for the first answer. */
  private readonly contextAsks = new Map<string, Promise<ContextUsage | null>>();

  /** What each agent's last failed turn said, while it lasts (agent-trouble.ts); counted only on a worker node. */
  private readonly troubles = new AgentTroubles();

  /** What other devices call this computer, read when an agent is worded: the name can be changed while it runs. */
  private nameOf: () => string;

  /** `kind` and `name`: which kind of server this is and its name, so a worker node words its agents for itself (agent-trouble.ts). */
  constructor(
    private readonly host: AgentInfoHost,
    private readonly kind: KestrelKind = 'app',
    name = '',
    private readonly useExecutable: <T>(agent: Agent, run: () => Promise<T>) => Promise<T> = (_agent, run) => run(),
  ) {
    this.nameOf = () => name;
  }

  /** Reads the name from where it is kept once that is known (Kestrel Connect's computer name). */
  nameBy(read: () => string): void {
    this.nameOf = read;
  }

  private get where(): AgentsWhere {
    return { kind: this.kind, name: this.nameOf(), ...(this.kind === 'node' ? { opencodeDatabase: shownHere(opencodeDatabase(process.env)) } : {}) };
  }

  /** What each agent last said when it could not run, raw: written to the node's log once per change (agent-trouble.ts). */
  private readonly rawSaid = new Map<Agent, string>();

  /**
   * On a node, an agent's own words for why it cannot run go to the log, whole, while the sentence other devices and the
   * terminal read is one plain sentence (`nodeAgentReason`). Once per change, so a status asked again logs nothing.
   */
  private logRaw(agent: Agent, raw: string | undefined): void {
    if (this.kind !== 'node') return;
    if (!raw) return void this.rawSaid.delete(agent);
    if (this.rawSaid.get(agent) === raw) return;
    this.rawSaid.set(agent, raw);
    console.warn(`[kestrel] ${AGENT_LABEL[agent]} cannot run. What it said: ${raw}`);
  }

  /**
   * A turn of `agent` failed: the failure as the session shows it (on a node, a lasting reason in the node's words),
   * remembered while it lasts so the node says the agent cannot run (status, the offers other devices read).
   */
  turnFailed(agent: Agent, event: FailedEvent): FailedEvent {
    if (this.kind === 'node' && this.troubles.failed(agent, event)) {
      this.logRaw(agent, event.reason);
      void this.availability().catch(() => undefined);
    }
    return failedHere(agent, event, this.where);
  }

  /** A turn of `agent` completed: whatever was remembered against it is over. */
  turnSucceeded(agent: Agent): void {
    if (this.troubles.forget(agent)) void this.availability().catch(() => undefined);
  }

  /**
   * `kestrel node agents` installed or signed in these agents, or a check turn of theirs answered: forget what was
   * remembered and what each adapter kept, and ask them again. The answer is what the node now says about every agent.
   */
  async recheck(agents: readonly Agent[]): Promise<AgentAvailability> {
    for (const agent of agents) {
      this.troubles.forget(agent);
      this.host.adapters[agent]?.recheck?.();
    }
    return this.availability();
  }

  /** Which agents Kestrel has an adapter for. Whether one can start right now is `availability`. */
  agents(): Agent[] {
    return Object.keys(this.host.adapters) as Agent[];
  }

  /**
   * Which agents can start a session now (installed, signed in), and for the others why not.
   * `signIn`: the ones that are not signed in and that Kestrel can sign in from here.
   */
  private readonly previousAvailability = new Map<Agent, AvailabilityAnswer>();

  availability(): Promise<AgentAvailability> {
    const asked = { at: this.host.now(), answer: this.askAvailability() };
    this.lastAvailability = asked;
    // A failed ask is not kept: the next one asks again.
    asked.answer.catch(() => this.lastAvailability === asked && (this.lastAvailability = null));
    return asked.answer;
  }
  private lastAvailability: { at: number; answer: Promise<AgentAvailability> } | null = null;

  /**
   * The last answer while it is under a minute old, whoever asked for it, else a new one. For a view worked out again on
   * every change; what is about to start an agent, or shows its sign-in, asks `availability`.
   */
  recentAvailability(): Promise<AgentAvailability> {
    const last = this.lastAvailability;
    return last && this.host.now() - last.at < AVAILABILITY_TTL_MS ? last.answer : this.availability();
  }

  private async askAvailability(): Promise<AgentAvailability> {
    const checked = await Promise.all(
      this.agents().map(async (agent) => {
        const adapter = this.host.adapters[agent]!;
        void this.remembered(agent); // Its models' names, for what is worded before it lists them.
        const asked: AvailabilityAnswer = adapter.availability ? await this.useExecutable(agent, async () => {
          const answer = await adapter.availability!();
          this.previousAvailability.set(agent, answer);
          return answer;
        }).catch((error: unknown) => error instanceof CliProbeDeferred
          ? this.previousAvailability.get(agent) ?? { available: true }
          : { available: false, reason: error instanceof Error ? error.message : String(error) }) : { available: true };
        const answer = availabilityHere(agent, asked, this.troubles.of(agent), this.where);
        if (!asked.available) this.logRaw(agent, asked.reason);
        return { agent, available: answer.available, ...(answer.reason !== undefined ? { reason: answer.reason } : {}), ...(answer.nodeProblem ? { nodeProblem: answer.nodeProblem } : {}), signIn: Boolean(answer.signIn && adapter.signIn) };
      }),
    );
    this.said('availability', checked);
    return {
      available: checked.filter((c) => c.available).map((c) => c.agent),
      notes: Object.fromEntries(checked.filter((c) => !c.available && c.reason).map((c) => [c.agent, c.reason])) as Partial<Record<Agent, string>>,
      signIn: checked.filter((c) => !c.available && c.signIn).map((c) => c.agent),
      ...(this.kind === 'node' ? { problems: Object.fromEntries(checked.flatMap((c) => (c.nodeProblem ? [[c.agent, c.nodeProblem]] : []))) as Partial<Record<Agent, NodeAgentProblem>> } : {}),
    };
  }

  /** The agent's sign-in, for the routes that start, follow and cancel one. Refused where Kestrel cannot do it. */
  signIn(agent: Agent): AgentSignIn {
    const adapter = this.host.adapters[agent];
    if (!adapter) throw new Refused(`${AGENT_LABEL[agent]} is not available in Kestrel.`);
    if (!adapter.signIn) throw new Refused(`Kestrel cannot sign ${AGENT_LABEL[agent]} in: it signs in to a model provider chosen in its own prompt. Run its sign-in command in a terminal.`);
    return adapter.signIn;
  }

  async models(agent: Agent, fresh = false): Promise<ModelList> {
    const adapter = this.host.adapters[agent];
    if (!adapter) throw new Refused(`${AGENT_LABEL[agent]} is not available in Kestrel.`);
    if (fresh) adapter.recheck?.();
    const cached = fresh ? undefined : this.modelCache.get(agent);
    if (cached && this.host.now() - cached.at < MODELS_TTL_MS) return cached.list;
    const found = await adapter.models();
    // An agent that answered with nothing but its Default entry did not list its models (the
    // listing failed or came back empty while the agent itself was reachable): that is not an
    // answer to keep, and the page is told the agent has not listed them, so it asks again
    // instead of the picker holding one option until Kestrel restarts. One whose adapter says it answered in full and
    // offers none (`noneOffered`) did list them.
    const listed = found.fromSdk && (found.noneOffered === true || found.models.some((m) => m.id !== ''));
    if (listed) {
      this.modelCache.set(agent, { at: this.host.now(), list: found });
      await this.remember(agent, found);
      this.said(`models|${agent}`, found.models);
      return found;
    }
    // It could not say this time: the last list it gave still stands; with none, what it has, as unknown.
    return cached?.list ?? { ...found, fromSdk: false };
  }

  private remembered(agent: Agent): Promise<ModelOption[]> {
    const held = this.listedBefore.get(agent);
    if (held) return held;
    const read = this.host.workspace.readSetting(rememberedModelsKey(agent)).then((raw) => {
      const models = asRememberedModels(raw ? JSON.parse(raw) : null);
      this.namesBefore.set(agent, withFormer([], models));
      return models;
    }).catch((error: unknown) => {
      console.warn(`[kestrel] could not read the models ${AGENT_LABEL[agent]} listed before: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    });
    this.listedBefore.set(agent, read);
    return read;
  }

  /**
   * Keep what an agent listed, so an id it drops later still has its name. One write at a time per agent. A failed
   * write costs only that: what is stored stays the record, so the next list tries again.
   */
  private async remember(agent: Agent, list: ModelList): Promise<void> {
    const kept = this.remembered(agent).then(async (before) => {
      const next = rememberModels(before, list.models, list.former);
      this.lastKnown.set(agent, withFormer(list.models, next));
      if (JSON.stringify(next) === JSON.stringify(before)) return before;
      try {
        await this.host.workspace.writeSetting(rememberedModelsKey(agent), JSON.stringify(next));
        return next;
      } catch (error) {
        console.warn(`[kestrel] could not keep the models ${AGENT_LABEL[agent]} lists: ${error instanceof Error ? error.message : String(error)}`);
        return before;
      }
    });
    this.listedBefore.set(agent, kept);
    await kept;
  }

  /** The agent's list with what is known of the ids it lacks (`former`): for whatever names, ticks or fits a saved choice. */
  async knownModels(agent: Agent): Promise<ModelList> {
    const { models, fromSdk } = await this.models(agent);
    // Its own list was joined with what is known as it was remembered; a stand-in list is joined here.
    return { models: fromSdk ? (this.lastKnown.get(agent) ?? models) : withFormer(models, await this.remembered(agent)), fromSdk };
  }

  /**
   * The id to start `agent` on for a saved one (agent-contract, `modelToSend`), from the list it gave since Kestrel
   * started. Nothing is asked for it: before the first list the saved id goes as it is, as the agent may well take it.
   */
  modelToSend(agent: Agent, id: string): string {
    const known = this.lastKnown.get(agent);
    return known ? modelToSend(known, id) : id;
  }

  /** What a saved model is called, from what is known without asking the agent. Never the id. */
  modelName(agent: Agent, id: string): string {
    const known = this.lastKnown.get(agent);
    return modelLabel(known ?? this.namesBefore.get(agent) ?? [], id, known !== undefined);
  }

  /**
   * The slash commands a new session in this project would offer, for the new-session box: the
   * agent is asked without running a turn, with the project's own setup (its skills and commands),
   * in the project's folder. Nothing is made for it: no session, worktree or attachment folder.
   * Empty when the agent lists none or cannot say.
   */
  async draftSlashCommands(agent: Agent, projectId: string | null, folderId: string | null): Promise<SlashCommand[]> {
    const { workspace } = this.host;
    const adapter = this.host.adapters[agent];
    if (!adapter) throw new Refused(`${AGENT_LABEL[agent]} is not available in Kestrel.`);
    if (!adapter.slashCommands) return [];
    const project = projectId ? ((await workspace.state()).projects.find((p) => p.id === projectId) ?? null) : null;
    if (projectId && !project) throw new Refused(`No such project: ${projectId}`);
    // The folder chosen in the box, or the project's default: where a session started there would work.
    const folder = project ? (folderOf(project, folderId) ?? defaultFolder(project)) : null;
    const directory = folder?.path ?? this.host.scratch();
    const key = `${agent}\n${directory}`;
    const held = this.draftSlash.get(key);
    if (held) return (await held) ?? [];
    const asked = agentStartOptions(workspace, { sessionId: DRAFT_SESSION, directory, branch: null, project, folder, settings: { model: '', permission: project ? DEFAULT_PERMISSION : 'readonly' }, tools: this.host.toolHost(DRAFT_SESSION), browserElement: () => null })
      .then((options) => adapter.slashCommands!(options))
      .catch(() => null);
    this.draftSlash.set(key, asked);
    const commands = await asked;
    // It could not say (not installed, not signed in): ask again next time, not never.
    if (!commands) this.draftSlash.delete(key);
    return commands ?? [];
  }

  /** What an agent offers for the controls under the message box (agents/types.ts, AgentCapabilities). */
  async capabilities(agent: Agent): Promise<AgentCapabilities> {
    const adapter = this.host.adapters[agent];
    if (!adapter) throw new Refused(`${agent} is not connected yet.`);
    const { models, fromSdk } = await this.knownModels(agent);
    return { models, fromSdk, permissions: adapter.permissions ?? PERMISSION_LEVELS.map((l) => l.id), contextUsage: typeof adapter.contextUsage === 'function' };
  }

  /**
   * How full a session's context window is: the measurement taken as its last turn ended, or, for
   * a session that has not run a turn since the server started, the agent asked once without
   * running a turn. Null while it cannot be known: no agent conversation yet, a turn running with
   * nothing measured, or an agent that cannot say.
   */
  async contextUsage(sessionId: string): Promise<ContextUsage | null> {
    const session = await this.host.sessionOrThrow(sessionId);
    const rec = await this.host.recordFor(session);
    if (!rec) return null;
    if (rec.context || isWorking(rec) || !rec.agentSessionId) return rec.context;
    const adapter = this.host.adapters[session.agent];
    if (!adapter?.contextUsage) return null;
    // One question at a time per session: a second click waits for the first answer.
    let asking = this.contextAsks.get(sessionId);
    if (!asking) {
      const agentSessionId = rec.agentSessionId;
      asking = this.host.optionsFor(session, rec, false).then((options) => adapter.contextUsage!(agentSessionId, options)).catch(() => null);
      this.contextAsks.set(sessionId, asking);
      void asking.finally(() => this.contextAsks.delete(sessionId));
    }
    const usage = await asking;
    // A turn that ended meanwhile measured it more recently.
    if (usage && !rec.context) noteContext(this.host, session.id, rec, usage);
    return rec.context;
  }

  /**
   * How full the window is, as every device shows it (kestrel-connect.md, "The context window, and
   * Compact"): the measurement `contextUsage` gives, or, when there is none, the words shown in its place.
   */
  async contextShown(sessionId: string): Promise<ContextShown> {
    const context = await this.contextUsage(sessionId);
    if (context) return { context };
    const session = await this.host.sessionOrThrow(sessionId);
    return this.noteFor(session, (await this.host.recordFor(session)) ?? null);
  }

  /** The same, from what is known now, asking no agent (the held index, which must not start one). */
  contextKnown(session: Session, rec: Live | null): ContextShown {
    return rec?.context ? { context: rec.context } : this.noteFor(session, rec);
  }

  private noteFor(session: Session, rec: Live | null): ContextShown {
    const reports = typeof this.host.adapters[session.agent]?.contextUsage === 'function';
    return { context: null, contextNote: contextNote({ reports, agentLabel: AGENT_LABEL[session.agent], started: !!rec?.agentSessionId, working: isWorking(rec) }) };
  }

  /** Ask the session's agent what "/" offers, once per server run, in the background; the answer arrives like any other list. */
  askSlashCommands(session: Session, rec: Live): void {
    const adapter = this.host.adapters[session.agent];
    if (rec.slashAsked || rec.slashCommands.length > 0 || !adapter?.slashCommands) return;
    rec.slashAsked = true;
    void this.host
      .optionsFor(session, rec, false)
      .then((options) => adapter.slashCommands!(options))
      .then((commands) => commands && this.host.onEvent(session.id, rec, { type: 'slash-commands', commands }))
      .catch(() => undefined); // it cannot say (not installed, not signed in): the menu just stays shut
  }
}

/** A path under the home folder as the node's terminal would type it: `~/…`. */
function shownHere(path: string, home: string = process.env.HOME || homedir()): string {
  return home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
