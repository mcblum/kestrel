// Work set going from an event listener that nobody awaits (a frame arriving, the link coming up), tracked so a test
// can wait it out and a failure is said, never left as an unhandled rejection. It neither orders nor merges anything:
// for one pass at a time use a `Runner` (runner.ts). Registered with the server's `Background` (registry.ts).
import type { Background } from './registry.ts';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class Inflight {
  private readonly under = new Set<Promise<void>>();
  private readonly unregister: () => void;

  constructor(
    readonly name: string,
    registry: Background | null,
  ) {
    this.unregister = registry?.register(this) ?? (() => undefined);
  }

  /** Tracks `work` until it ends; a failure is logged as `[kestrel] <failure>: <message>`. */
  track(work: Promise<unknown> | undefined | null | false, failure: string): void {
    if (!work) return;
    const tracked: Promise<void> = Promise.resolve(work)
      .then(
        () => undefined,
        (error: unknown) => console.error(`[kestrel] ${failure}: ${messageOf(error)}`),
      )
      .finally(() => this.under.delete(tracked));
    this.under.add(tracked);
  }

  busy(): boolean {
    return this.under.size > 0;
  }

  describe(): string {
    return `${this.name} (${this.under.size} under way)`;
  }

  /** Resolves when nothing tracked is under way, including what was set going meanwhile. */
  async settled(): Promise<void> {
    while (this.under.size > 0) await Promise.all([...this.under]);
  }

  close(): void {
    this.unregister();
  }
}
