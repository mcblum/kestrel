// Settings → Workflow → Review rounds (Matt, 2026-11-28): how many rounds a review of a session's own work runs,
// with the default and range in shared/review-rounds.ts. One small named setting in the store, so every persistence
// provider keeps it (shaped like limits.ts); writes run one after another, and the value is held once read.
// `Delegation.startReview` reads it for each review it starts; a review under way keeps the rounds it began with.
//
//   GET    /api/review-rounds              200 view
//   PUT    /api/review-rounds  { rounds }  200 view | 400 { error }
//   DELETE /api/review-rounds  (the default) 200 view
//
// Behind the same token, Origin and Host checks as every route; no Kestrel tool reaches it.
import { Refused } from '@kestrel/agent-contract/refused';
import { DEFAULT_REVIEW_ROUNDS, reviewRoundsProblem, sanitizeReviewRounds, type ReviewRoundsView } from './shared/review-rounds.ts';
import { memorySettings, type SettingStore } from './suggestions/prefs.ts';

export const REVIEW_ROUNDS_KEY = 'review-rounds';

export class ReviewRoundsPrefs {
  private writes: Promise<unknown> = Promise.resolve();
  private held: number | null = null;
  private readonly store: SettingStore;

  constructor(opts: { settings?: SettingStore } = {}) {
    this.store = opts.settings ?? memorySettings();
  }

  /** The number in force: the stored one made safe, or the default. The one function a review start reads. */
  async current(): Promise<number> {
    if (this.held !== null) return this.held;
    const raw = await this.store.getSetting(REVIEW_ROUNDS_KEY);
    let parsed: unknown = null;
    try {
      parsed = raw ? (JSON.parse(raw) as { rounds?: unknown }).rounds : null;
    } catch {
      parsed = null; // unreadable: the default, and the next write replaces it
    }
    this.held = sanitizeReviewRounds(parsed);
    return this.held;
  }

  /** Changed on another computer of the account (settings/book.ts): read again on the next ask. */
  reread(): void {
    this.held = null;
  }

  async view(): Promise<ReviewRoundsView> {
    return { rounds: await this.current(), defaultRounds: DEFAULT_REVIEW_ROUNDS };
  }

  /** Save a new number; refused, with the reason, when it is not a whole number in its range. */
  set(rounds: unknown): Promise<ReviewRoundsView> {
    return this.write(async () => {
      const problem = reviewRoundsProblem(rounds);
      if (problem) throw new Refused(problem);
      await this.store.putSetting(REVIEW_ROUNDS_KEY, JSON.stringify({ rounds }));
      this.held = rounds as number;
    });
  }

  /** Back to the default: nothing is kept, so a later change of default reaches this user too. */
  reset(): Promise<ReviewRoundsView> {
    return this.write(async () => {
      await this.store.putSetting(REVIEW_ROUNDS_KEY, JSON.stringify({}));
      this.held = DEFAULT_REVIEW_ROUNDS;
    });
  }

  private write(work: () => Promise<void>): Promise<ReviewRoundsView> {
    const done = this.writes.then(work).then(() => this.view());
    this.writes = done.catch(() => undefined);
    return done;
  }
}

type ReadBody = () => Promise<Record<string, unknown>>;

/** The route, or null when the path is not its. */
export async function reviewRoundsRoute(parts: readonly string[], method: string, readBody: ReadBody, prefs: ReviewRoundsPrefs): Promise<{ status: number; body: unknown } | null> {
  if (parts[1] !== 'review-rounds' || parts.length !== 2) return null;
  try {
    if (method === 'GET') return { status: 200, body: await prefs.view() };
    if (method === 'PUT') return { status: 200, body: await prefs.set((await readBody()).rounds) };
    if (method === 'DELETE') return { status: 200, body: await prefs.reset() };
    return null;
  } catch (error) {
    if (error instanceof Refused) return { status: 400, body: { error: error.message } };
    throw error;
  }
}
