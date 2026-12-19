// The model presets and the "Who does what" table (shared/who-does-what.ts), as the account's: read from and written to
// the book (who-does-what/book.ts, shared/account-who.ts), which connect/link/agents-sync.ts merges with every other
// computer's. The one way in for every reader (the window's route, `runnerFor`, the standing instruction, jobs, smart
// routing): `current()`, worked out once per change of the book, and `onChange`.
//
// A save stamps only the fields that changed (`bookWithWho`). With the jobs and the agents given (the runtime), a job
// or an agent's runner naming a preset that was folded into another, or an agent's runner written before ids were the
// account's (a name alone), is pointed at the preset it now is, by id, whenever the book, the jobs or the agents change.
import { randomUUID } from 'node:crypto';
import { agentsOf, bookWithDefinition, pointedRunner } from '@kestrel/agent-contract/shared/account-agents';
import { bookWithChange, jobsOf } from '../shared/account-jobs.ts';
import { bookWithWho, movedOf, whoOf } from '../shared/account-who.ts';
import { cleanWhoDoesWhat, type ModelPreset, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import type { Fields } from '@kestrel/agent-contract/shared/arrangement';
import { memoryPersistence } from '../persistence/memory.ts';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import type { FieldBook } from '../field-book.ts';
import { WhoBook } from './book.ts';

/** The books that name presets by id: a job's `def.preset`, an agent's runners. */
export interface PresetRefs {
  jobs: FieldBook;
  agents: FieldBook;
}

export interface WhoDoesWhatOptions {
  /** The book (workspace.whoDoesWhat); a book of its own in memory when none is given (a test of this alone). */
  book?: WhoBook;
  refs?: PresetRefs;
  registry?: Background | null;
}

export class WhoDoesWhatPrefs {
  readonly book: WhoBook;
  private cached: Promise<WhoDoesWhat> | null = null;
  private readonly ready: Promise<void>;
  private readonly listeners = new Set<() => void>();
  private readonly pointing: Runner | null;

  constructor(opts: WhoDoesWhatOptions = {}) {
    this.book = opts.book ?? new WhoBook(memoryPersistence());
    this.ready = this.book.takeOld().catch((error: unknown) => console.error('[kestrel] could not read the model presets kept before they were the account’s', error));
    this.book.onChange(() => {
      this.cached = null;
      for (const listener of this.listeners) listener();
    });
    const refs = opts.refs;
    this.pointing = refs
      ? new Runner({ name: 'preset-refs', failure: 'could not point jobs and agents at their presets', pass: () => this.pointRefs(refs), registry: opts.registry ?? null })
      : null;
    if (this.pointing) {
      const again = () => void this.pointing!.run();
      this.book.onChange(again);
      refs!.jobs.onChange(again);
      refs!.agents.onChange(again);
      void this.ready.then(again);
    }
  }

  /** Told after each change (a preset added, changed or removed, a role given another), here or from the account. Returns the undo. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** The table as every view reads it, worked out once per change of the book. */
  current(): Promise<WhoDoesWhat> {
    this.cached ??= this.ready.then(() => this.book.book()).then(whoOf);
    return this.cached;
  }

  /** Stores a record that passed `whoDoesWhatProblem`: new presets get an id, and only what changed is stamped. */
  async set(value: unknown): Promise<WhoDoesWhat> {
    await this.ready;
    return this.book.change((book, now) => {
      const next = bookWithWho(book, cleanWhoDoesWhat(value, () => randomUUID()), now);
      return { book: next, answer: whoOf(next) };
    });
  }

  /** Resolves once the first reading is done and no pointing of jobs and agents is under way or queued. */
  async settled(): Promise<void> {
    await this.ready;
    await this.pointing?.settled();
  }

  /** Points every job and agent at the preset it now is (`movedOf`, `pointedRunner`); writes only where one changes. */
  private async pointRefs(refs: PresetRefs): Promise<void> {
    const book = await this.book.book();
    const moved = movedOf(book);
    const { presets } = whoOf(book);
    await refs.jobs.change((jobs, now) => ({ book: pointedJobs(jobs, moved, now), answer: undefined }));
    await refs.agents.change((agents, now) => ({ book: pointedAgents(agents, moved, presets, now), answer: undefined }));
  }
}

/** The jobs book with every job naming a folded preset pointed at the one kept. The same book when none does. */
export function pointedJobs(book: Fields, moved: ReadonlyMap<string, string>, now: number): Fields {
  if (moved.size === 0) return book;
  return jobsOf(book).reduce((out, job) => {
    const to = job.def.preset !== undefined ? moved.get(job.def.preset) : undefined;
    return to ? bookWithChange(out, job.id, { def: { ...job.def, preset: to } }, now) : out;
  }, book);
}

/** The agents' book with every runner pointed at the preset it now is (`pointedRunner`). The same book when none changes. */
export function pointedAgents(book: Fields, moved: ReadonlyMap<string, string>, presets: readonly ModelPreset[], now: number): Fields {
  return agentsOf(book).reduce((out, agent) => {
    const runner = pointedRunner(agent.def.runner, moved, presets);
    const fallbacks = agent.def.fallbacks.map((r) => pointedRunner(r, moved, presets));
    if (runner === agent.def.runner && fallbacks.every((r, i) => r === agent.def.fallbacks[i])) return out;
    return bookWithDefinition(out, agent.id, { ...agent.def, runner, fallbacks }, now);
  }, book);
}
