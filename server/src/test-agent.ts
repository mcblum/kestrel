// A scripted agent for tests: no model, no timers. Each turn runs `script`, which may call the
// session's Kestrel tools (options.tools) like a real agent would, then ends the turn.
import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises';
import { quiesceAll, type Background, type QuiesceOptions, type Settles } from './background/registry.ts';
import type { AgentAdapter, AgentAttachment, AgentEvent, AgentHandle, MidTurnMessage, ModelList, StartOptions } from '@kestrel/agent-contract';

export interface Turn {
  options: StartOptions;
  /** The message this turn answers (the first prompt, or a reply, or news from another session). */
  text: string;
  /** Files attached to this turn's message(s). */
  attachments: readonly AgentAttachment[];
  /** 1 for the first turn of a conversation. */
  n: number;
  emit: (event: AgentEvent) => void;
  /** Ends the turn normally. A script that returns without calling this finishes by itself. */
  done: () => void;
  /** Messages sent into this turn while it ran (`sendNow`), in order. */
  midTurn: MidTurnMessage[];
  /** The agent says it read these mid-turn messages (all of them when none are named). */
  pickUp: (...ids: string[]) => void;
}

/**
 * Whether the fake takes messages mid-turn: `absent` has no `sendNow` at all (an adapter written
 * before 0.0.18), `accept` takes each while a turn runs, `refuse` has it but always says not now.
 */
export type MidTurnMode = 'absent' | 'accept' | 'refuse';

/** The text of the turn a fake compaction runs, so a script can tell it from a message. */
export const COMPACTION = '(compaction)';

export class FakeAgents {
  starts: { options: StartOptions; prompt: string; handle: AgentHandle }[] = [];
  resumes: { id: string; options: StartOptions }[] = [];
  /** Conversations copied by `fork`, and where. */
  forks: { id: string; from: string; to: string; forkedId: string }[] = [];
  /** Set to make the next `fork` fail with this reason (the agent could not copy it). */
  forkFailure: string | null = null;
  /** Set to hold every fork until it settles: a continue that is under way. */
  forkGate: Promise<void> | null = null;
  /** The sessions of its own store that Kestrel did not start (`foreign`), by id: what `has` finds. */
  foreignIds = new Set<string>();
  /** Set to make `availability` say it cannot start, with this reason (not installed, not signed in). */
  unavailable: string | null = null;
  turns: Turn[] = [];
  /** What the agent does in a turn. Default: finish at once. */
  script: (turn: Turn) => void | Promise<void> = () => undefined;
  /** By default every turn ends when its script returns. Set to keep turns running. */
  hold = false;
  /** What the agent says it can run. */
  models: ModelList = { models: [{ id: '', label: 'Default' }], fromSdk: false };
  /** How handles made from now on take messages mid-turn. */
  midTurn: MidTurnMode = 'absent';
  /** Whether handles made from now on can compact (`AgentHandle.compact`); a compaction runs as a turn whose text is `COMPACTION`. */
  canCompact = true;
  /** The conversations compacted, by agent session id. */
  compactions: string[] = [];
  /** The background tasks stopped through a handle (`AgentHandle.stopBackgroundTask`), by task id. */
  stoppedTasks: string[] = [];
  /** What a stop waits for before the turn ends: an agent slow to stop. */
  onStop: (() => Promise<void> | void) | undefined;
  private running = new Set<Promise<void>>();
  private counter = 0;

  private handle(options: StartOptions, emit: (e: AgentEvent) => void, id: string, startTurns: number): AgentHandle {
    let busy = false;
    let n = startTurns;
    let current: Turn | null = null;
    /** Mid-turn messages of the running turn the agent has not read: like Claude, it lists them as unread when its run ends. */
    let unreadIds: string[] = [];
    const end = (event: AgentEvent) => {
      if (unreadIds.length > 0) emit({ type: 'unread', ids: unreadIds });
      unreadIds = [];
      busy = false;
      current = null;
      emit(event);
    };
    const handle: AgentHandle = {
      agentSessionId: () => id,
      busy: () => busy,
      send: (text, attachments = []) => {
        busy = true;
        const finish = (event: AgentEvent) => (event.type === 'done' || event.type === 'failed' ? end(event) : emit(event));
        const pickUp = (...ids: string[]) => {
          const read = ids.length > 0 ? ids : [...unreadIds];
          unreadIds = unreadIds.filter((u) => !read.includes(u));
          emit({ type: 'picked-up', ids: read });
        };
        const turn: Turn = { options, text, attachments, n: ++n, emit: finish, done: () => finish({ type: 'done', reason: 'complete' }), midTurn: [], pickUp };
        current = turn;
        this.turns.push(turn);
        const run = Promise.resolve()
          .then(() => this.script(turn))
          .then(() => (!this.hold && busy ? turn.done() : undefined))
          .catch((error) => finish({ type: 'failed', reason: String(error), kind: 'other' }))
          .finally(() => this.running.delete(run));
        this.running.add(run);
      },
      answer: () => undefined,
      stop: async () => {
        await this.onStop?.();
        if (busy) end({ type: 'done', reason: 'stopped' });
      },
    };
    handle.stopBackgroundTask = async (taskId) => void this.stoppedTasks.push(taskId);
    if (this.canCompact) {
      handle.compact = () => {
        if (busy) throw new Error('The agent is still working on the previous message.');
        this.compactions.push(id);
        handle.send(COMPACTION);
      };
    }
    if (this.midTurn === 'absent') return handle;
    const mode = this.midTurn;
    return {
      ...handle,
      sendNow: async (message) => {
        if (mode === 'refuse' || !busy || !current) return false;
        current.midTurn.push(message);
        unreadIds = [...unreadIds, message.id];
        return true;
      },
    };
  }

  adapter(): AgentAdapter {
    return {
      agent: 'claude',
      models: async () => this.models,
      start: (options, prompt, emit, attachments) => {
        const id = `agent-${++this.counter}`;
        emit({ type: 'started', agentSessionId: id, model: 'fake', kestrelTools: 'connected', missing: [] });
        const handle = this.handle(options, emit, id, 0);
        this.starts.push({ options, prompt, handle });
        handle.send(prompt, attachments);
        return handle;
      },
      resume: (id, options, emit) => {
        this.resumes.push({ id, options });
        return this.handle(options, emit, id, 1);
      },
      // Like Codex and OpenCode: nothing to say of an idle conversation; a script reports it with a `context` event.
      contextUsage: async () => null,
      availability: async () => (this.unavailable ? { available: false, reason: this.unavailable } : { available: true }),
      foreign: {
        list: async () => [],
        read: async () => [],
        readMany: async () => undefined,
        has: async (id) => this.foreignIds.has(id),
      },
      fork: async (id, where) => {
        if (this.forkGate) await this.forkGate;
        if (this.forkFailure) throw new Error(this.forkFailure);
        const forkedId = `${id}-fork-${++this.counter}`;
        this.forks.push({ id, ...where, forkedId });
        return forkedId;
      },
    };
  }

  readonly name = 'fake agents';

  /** Whether a script is running (background/registry.ts `Settles`, for `quiesce`). */
  busy(): boolean {
    return this.running.size > 0;
  }

  /** Waits (in event-loop turns, not time) until every running script has finished. */
  async settled(): Promise<void> {
    for (let i = 0; i < 200; i++) {
      await tick();
      if (this.running.size === 0) return;
      await Promise.all([...this.running]);
    }
    throw new Error('scripts did not settle');
  }
}

/** What `quiesce` waits out: a server's `Workspace` or `KestrelConnect` (its background registry), or the fake agents. */
export type Quiescent = { background: Background } | FakeAgents;

/**
 * Resolves when the servers under test have no background work left: every registered runner settled (debounces
 * flushed), the session chains and step chains idle, the fake agents' scripts finished, and so round after round until
 * none has work, for one computer or several. Fails, naming what was still busy, when that never comes. Use it instead
 * of polling with `until` wherever what is awaited is background work Kestrel tracks.
 */
export function quiesce(...parts: Quiescent[]): Promise<void> {
  return quiesceWith({}, ...parts);
}

/** `quiesce` with its options: `debounces: 'leave'` for a test that runs the debounced passes itself. */
export function quiesceWith(options: QuiesceOptions, ...parts: Quiescent[]): Promise<void> {
  const members = (): Settles[] => {
    const registries = new Set<Background>();
    const out: Settles[] = [];
    for (const part of parts) {
      if (part instanceof FakeAgents) out.push(part);
      else registries.add(part.background);
    }
    return [...out, ...[...registries].flatMap((r) => r.all())];
  };
  return quiesceAll(members, options);
}

/**
 * What `until` polled for, now awaited: the background work of `parts` is waited out (`quiesce`), and then `check` must
 * hold. Fails with `what` when it does not, so a missing step is a failure and never a longer wait.
 */
export async function whenQuiet(check: () => boolean | Promise<boolean>, what: string, ...parts: Quiescent[]): Promise<void> {
  await quiesce(...parts);
  if (!(await check())) throw new Error(`not true once the background work settled: ${what}`);
}

/** Wait until `check` is true (git subprocesses need real time, so this polls). The generous cap
 *  only turns a hang into a failure; nothing asserts how long it took. */
export async function until(check: () => boolean | Promise<boolean>, what = 'condition'): Promise<void> {
  for (let i = 0; i < 3000; i++) {
    if (await check()) return;
    await sleep(5);
  }
  throw new Error(`never became true: ${what}`);
}
