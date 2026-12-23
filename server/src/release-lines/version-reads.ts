// The versions a project's read command gave, kept by commit and command (release-lines-plan.md, B.13), so the same
// commit is read once however many views ask, and a list of lines never waits for a slow command: it shows what is
// known, and the rest is read behind it. A command may look at the repository's tags and branches (git describe), so a
// version stands only while those are as they were. A failure is kept for a moment only, so a fixed command is tried again.
import type { CommandSource, Result } from '@kestrel/release-lines';

export const READS_MAX = 500;
export const FAILURE_KEPT_MS = 60_000;

/** What is known without waiting; `reading`: read before the tags or branches changed, and being read again. */
export type Known = Result<string> & { reading?: true };

interface Kept {
  result: Result<string>;
  /** The repository's tags and branches when it was read. */
  refs: string;
  /** Until when a failure stands; a version read at a commit does not change by itself. */
  until: number;
}

const keyOf = (repo: string, sha: string, source: CommandSource): string => `${repo}\0${sha}\0${source.read}`;

export class VersionReads {
  private readonly kept = new Map<string, Kept>();
  private readonly underWay = new Map<string, Promise<Result<string>>>();

  /**
   * `readAt` runs the command in a scratch copy of `sha`; it throws with the reason when it cannot. `refsOf` names the
   * tags and branches such a copy gets, as they are now.
   */
  constructor(private readonly readAt: (repo: string, sha: string, source: CommandSource) => Promise<string>, private readonly refsOf: (repo: string) => Promise<string>, private readonly now: () => number = Date.now) {}

  private keep(key: string, refs: string, result: Result<string>): void {
    this.kept.delete(key);
    this.kept.set(key, { result, refs, until: result.ok ? Infinity : this.now() + FAILURE_KEPT_MS });
    const oldest = this.kept.keys().next().value;
    if (this.kept.size > READS_MAX && oldest !== undefined) this.kept.delete(oldest);
  }

  private standing(key: string, refs: string): Result<string> | null {
    const kept = this.kept.get(key);
    return kept && kept.refs === refs && kept.until > this.now() ? kept.result : null;
  }

  /** The version at `sha`: the one kept, else read now. Asks of the same commit and command, with the same refs, share one run. */
  async read(repo: string, sha: string, source: CommandSource): Promise<Result<string>> {
    const refs = await this.refsOf(repo);
    return this.standing(keyOf(repo, sha, source), refs) ?? this.run(repo, sha, source, refs);
  }

  private run(repo: string, sha: string, source: CommandSource, refs: string): Promise<Result<string>> {
    const key = keyOf(repo, sha, source);
    const running = this.underWay.get(`${key}\0${refs}`);
    if (running) return running;
    const work = this.readAt(repo, sha, source)
      .then((value): Result<string> => ({ ok: true, value }), (error: unknown): Result<string> => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }))
      .then(async (result) => {
        // Refs that changed while it ran: which ones the command saw is not known, so it stands for neither.
        const after = await this.refsOf(repo).catch(() => null);
        // One read since, that does stand, is not replaced by it.
        if (after === refs || !this.standing(key, after ?? '')) this.keep(key, after === refs ? refs : '', result);
        return result;
      })
      .finally(() => this.underWay.delete(`${key}\0${refs}`));
    this.underWay.set(`${key}\0${refs}`, work);
    return work;
  }

  /** What is known for `sha` now, or null while it is first read. What is not known to stand any more is read again behind it. */
  async peek(repo: string, sha: string, source: CommandSource): Promise<Known | null> {
    const refs = await this.refsOf(repo);
    const key = keyOf(repo, sha, source);
    const standing = this.standing(key, refs);
    if (standing) return standing;
    void this.run(repo, sha, source, refs);
    const before = this.kept.get(key)?.result;
    return before?.ok ? { ...before, reading: true } : null;
  }

  /** Waits for every read under way (at close, and in tests). */
  async settled(): Promise<void> {
    while (this.underWay.size) await Promise.all(this.underWay.values());
  }
}
