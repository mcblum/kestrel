// The one interface the factories' inputs sit behind (Factories design, sections 7 and 16), as ticket sources sit behind
// tickets/source.ts: nothing outside a source knows which kind is in use or how it reads what it watches. A source turns
// what arrived into `Arrival`s (shared/workflow-input.ts) and nothing else; the intake decides whether this computer
// takes each (intake.ts). A kind that is switched off (Settings → Factories → Inputs), or that no input of a factory
// uses, is never asked for anything; nor is an input switched off by its own switch.
//
// Every pass goes through the one background runner (background/runner.ts): a source's change, a change of the
// factories or the switches, or the moment an arrival waits for (its place in `on`) asks for one.
import type { Background } from '../../background/registry.ts';
import { Runner, type Timers } from '../../background/runner.ts';
import type { FactoryInput } from '@kestrel/agent-contract/factories';
import type { Arrival, InputSwitches, SwitchedInputKind } from '@kestrel/agent-contract/workflows';
import type { Intake, TakeAnswer } from './intake.ts';

/** An input of a factory as a source reads it: the input now, and its factory's id, name and projects. */
export interface InputRef {
  factory: { id: string; name: string; projects: readonly string[] };
  input: FactoryInput;
}

/** What the sources read the factories' inputs from (factories/service.ts). */
export interface InputsReader {
  /** Every factory's inputs that are switched on, with their factory. */
  inputs(): Promise<InputRef[]>;
  switches(): Promise<InputSwitches>;
  onChange(listener: () => void): () => void;
}

export interface InputSource {
  readonly kind: SwitchedInputKind;
  /** What arrived through these inputs, each of this kind and switched on. Asked only while the kind is on. */
  look(inputs: readonly InputRef[]): Promise<Arrival[]>;
  /** What became of an arrival that is not waiting (the hook deletes its frame then). */
  settled?(arrival: Arrival, answer: TakeAnswer): Promise<void>;
  /** Asks for a pass when what it watches changed. */
  onChange(kick: () => void): () => void;
  close?(): Promise<void>;
}

/** The last word on each input, for its factory's page: what was refused and why, newest last, bounded. */
export interface InputNote {
  factory: string;
  input: string;
  kind: SwitchedInputKind;
  at: number;
  words: string;
}
const NOTES_KEPT = 20;
/** How long after a look that failed it is tried again: something may wait there that no change will tell of. */
const RETRY_MS = 5 * 60_000;

export class InputSources {
  private readonly runner: Runner;
  private readonly unwatch: (() => void)[];
  private readonly notes: InputNote[] = [];
  /** The factories something waits at for room, by the kind of source it came from, as each was last read. */
  private readonly noRoom = new Map<SwitchedInputKind, ReadonlySet<string>>();

  constructor(private readonly deps: { reader: InputsReader; intake: Pick<Intake, 'take'>; sources: readonly InputSource[]; registry: Background | null; now: () => number; /** After a pass: the factories something waits at for room at the service. */ looked?(noRoom: readonly string[]): void; timers?: Timers }) {
    this.runner = new Runner({ name: 'workflow inputs', failure: 'could not look at what arrives at the factories', pass: () => this.pass(), registry: deps.registry, ...(deps.timers ? { timers: deps.timers } : {}) });
    this.unwatch = [deps.reader.onChange(() => this.kick()), ...deps.sources.map((s) => s.onChange(() => this.kick()))];
    this.kick();
  }

  kick(): void {
    void this.runner.run();
  }

  /** What was refused lately, for a factory's page (never what came in). */
  notesOf(factory: string): InputNote[] {
    return this.notes.filter((n) => n.factory === factory);
  }

  private async pass(): Promise<void> {
    try {
      await this.look();
    } catch (error) {
      this.runner.later(RETRY_MS, undefined, { retry: true });
      throw error;
    }
  }

  private async look(): Promise<void> {
    const [switches, all] = await Promise.all([this.deps.reader.switches(), this.deps.reader.inputs()]);
    let wake = Infinity;
    const failed: unknown[] = [];
    for (const source of this.deps.sources) {
      const using = switches[source.kind] ? all.filter((r) => r.input.on && r.input.spec.kind === source.kind) : [];
      if (using.length === 0) {
        this.noRoom.delete(source.kind);
        continue;
      }
      const noRoom = new Set<string>();
      // One source that cannot be read holds up none of the others, and what waits is still looked at again.
      try {
        for (const arrival of await source.look(using)) wake = Math.min(wake, await this.offer(source, arrival, noRoom));
        this.noRoom.set(source.kind, noRoom);
      } catch (error) {
        failed.push(error);
        // What was not read stays as it was last known.
        this.noRoom.set(source.kind, new Set([...this.noRoom.get(source.kind) ?? [], ...noRoom]));
      }
    }
    if (Number.isFinite(wake)) this.runner.later(Math.max(1_000, wake - this.deps.now()));
    this.deps.looked?.([...new Set([...this.noRoom.values()].flatMap((factories) => [...factories]))].sort());
    if (failed.length > 0) throw failed[0];
  }

  /** One arrival handed to the intake, and to its source what became of it; resolves with when to look again, if it waits. */
  private async offer(source: InputSource, arrival: Arrival, noRoom: Set<string>): Promise<number> {
    const answer = await this.deps.intake.take(arrival);
    if ('room' in answer && answer.room) noRoom.add(arrival.factory);
    if (answer.taken === 'wait') return answer.until;
    if (answer.taken === 'elsewhere' && answer.until !== undefined) return answer.until;
    if (answer.taken === 'refused') this.note({ factory: arrival.factory, input: arrival.input, kind: source.kind, at: this.deps.now(), words: answer.why });
    await source.settled?.(arrival, answer);
    return Infinity;
  }

  private note(n: InputNote): void {
    const same = this.notes.findIndex((x) => x.factory === n.factory && x.input === n.input && x.words === n.words);
    if (same >= 0) this.notes.splice(same, 1);
    this.notes.push(n);
    if (this.notes.length > NOTES_KEPT) this.notes.shift();
  }

  async close(): Promise<void> {
    this.unwatch.forEach((off) => off());
    await Promise.all(this.deps.sources.map((s) => s.close?.()));
    await this.runner.close();
  }
}
