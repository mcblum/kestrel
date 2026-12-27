// The server's registry of background work (docs/designs/kestrel.md, "Background passes"). One per server
// instance, held by its Workspace (`workspace.background`), never a module global: two servers in one test process
// each have their own. Every `Runner` registers here; so does anything else whose work a test must wait out (the
// per-session step chains), and so will the serial queues, through the one `Settles` shape.

/** Something whose background work can be waited out. */
export interface Settles {
  readonly name: string;
  /** Whether it has work running, queued, or waiting on a debounce. */
  busy(): boolean;
  /** Resolves when it is not busy. */
  settled(): Promise<void>;
  /** Starts now what waits on a debounce, so a test need not wait for it. */
  flush?(): void;
  /** What it is doing, for a failure that names what never settled. */
  describe?(): string;
  /** Whether it has work running or queued, a debounce aside (absent: the same as `busy`). */
  working?(): boolean;
  /** Resolves when nothing runs or is queued, whatever waits on a debounce (absent: `settled`). */
  idle?(): Promise<void>;
}

export interface QuiesceOptions {
  /**
   * What waits on a debounce: run now (`flush`, the default), waited for in its own time (`wait`), or left waiting and
   * not counted (`leave`: for a test that runs those passes itself when it chooses).
   */
  debounces?: 'flush' | 'wait' | 'leave';
  /** How many rounds before it gives up and says what was still busy. */
  rounds?: number;
  /** How long before it gives up (something that never settles); only turns a hang into a failure. */
  timeoutMs?: number;
}

const ROUNDS = 100;
const TIMEOUT_MS = 15_000;

/** One macrotask: what a settled pass set going from an event listener gets to start. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Waits until none of `parts` is busy, round after round: work settling here may set work going there. Fails, naming
 * what was still busy, when a round never comes in which nothing is.
 */
export async function quiesceAll(parts: () => readonly Settles[], options: QuiesceOptions = {}): Promise<void> {
  const rounds = options.rounds ?? ROUNDS;
  const debounces = options.debounces ?? 'flush';
  const busy = (part: Settles): boolean => (debounces === 'leave' && part.working ? part.working() : part.busy());
  // Flushing or leaving debounces, a round waits only for what runs or is queued: a pass that arms a debounce again
  // (or an `againAfter` that turns a queued pass into one) is flushed by the next round, never waited out in its time.
  const settled = (part: Settles): Promise<void> => (debounces !== 'wait' && part.idle ? part.idle() : part.settled());
  const never = () => new Error(`background work never settled: ${parts().filter(busy).map((part) => part.describe?.() ?? part.name).join('; ')}`);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), options.timeoutMs ?? TIMEOUT_MS)));
  try {
    for (let round = 0; round < rounds; round++) {
      const now = parts();
      if (debounces === 'flush') for (const part of now) part.flush?.();
      if ((await Promise.race([Promise.all(now.map(settled)), late])) === 'late') throw never();
      await turn();
      if (!parts().some(busy)) return;
    }
    throw never();
  } finally {
    clearTimeout(timer);
  }
}

export class Background {
  private readonly members = new Set<Settles>();
  /** When each pass last ended, by name (`workingSince`). */
  private readonly endedAt = new Map<string, number>();

  /** Adds one; returns the undo. */
  register(member: Settles): () => void {
    this.members.add(member);
    return () => void this.members.delete(member);
  }

  /** A pass of this name ended now. */
  passEnded(name: string): void {
    this.endedAt.set(name, performance.now());
  }

  /** The names of what works now or ended since `at` (`performance.now()`): what may have held the thread meanwhile. */
  workingSince(at: number): string[] {
    const working = this.all().filter((m) => (m.working ? m.working() : m.busy())).map((m) => m.name);
    return [...new Set([...working, ...[...this.endedAt].filter(([, ended]) => ended >= at).map(([name]) => name)])];
  }

  /** Everything registered now. */
  all(): Settles[] {
    return [...this.members];
  }

  /** The names of what is busy now. */
  busy(): string[] {
    return this.all()
      .filter((m) => m.busy())
      .map((m) => m.describe?.() ?? m.name);
  }

  /** Resolves when nothing registered is busy (tests: `quiesce()` in test-agent.ts adds the agents' scripts). */
  quiesce(options: QuiesceOptions = {}): Promise<void> {
    return quiesceAll(() => this.all(), options);
  }
}
