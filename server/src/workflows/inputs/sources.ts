// The one interface the factories' inputs sit behind (Factories design, sections 7 and 16), as ticket sources sit behind
// tickets/source.ts: nothing outside a source knows which kind is in use or how it reads what it watches. A source turns
// what arrived into `Arrival`s (shared/workflow-input.ts) and nothing else; the intake decides whether this computer
// takes each (intake.ts). A kind that is switched off (Settings → Factories → Inputs), or that no input of a factory
// uses, is never asked for anything; nor is an input switched off by its own switch.
//
// Every pass goes through the one background runner (background/runner.ts): a source's change, a change of the
// factories or the switches, or the moment an arrival waits for (its place in `on`) asks for one.
import type { Background } from '../../background/registry.ts';
import { Runner } from '../../background/runner.ts';
import type { FactoryInput } from '@kestrel/agent-contract/shared/factory-inputs';
import type { Arrival, InputSwitches, SwitchedInputKind } from '@kestrel/agent-contract/shared/workflow-input';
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

export class InputSources {
  private readonly runner: Runner;
  private readonly unwatch: (() => void)[];
  private readonly notes: InputNote[] = [];

  constructor(private readonly deps: { reader: InputsReader; intake: Pick<Intake, 'take'>; sources: readonly InputSource[]; registry: Background | null; now: () => number }) {
    this.runner = new Runner({ name: 'workflow inputs', failure: 'could not look at what arrives at the factories', pass: () => this.pass(), registry: deps.registry });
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
    const [switches, all] = await Promise.all([this.deps.reader.switches(), this.deps.reader.inputs()]);
    let wake = Infinity;
    for (const source of this.deps.sources) {
      if (!switches[source.kind]) continue;
      const using = all.filter((r) => r.input.on && r.input.spec.kind === source.kind);
      if (using.length === 0) continue;
      for (const arrival of await source.look(using)) {
        const answer = await this.deps.intake.take(arrival);
        if (answer.taken === 'wait') {
          wake = Math.min(wake, answer.until);
          continue;
        }
        if (answer.taken === 'refused') this.note({ factory: arrival.factory, input: arrival.input, kind: source.kind, at: this.deps.now(), words: answer.why });
        await source.settled?.(arrival, answer);
      }
    }
    if (Number.isFinite(wake)) this.runner.later(Math.max(1_000, wake - this.deps.now()));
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
