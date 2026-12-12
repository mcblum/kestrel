// Which requests have a review session, kept current for the store (`setReviewed`): a request
// somebody else approved is set aside only while nobody here started on it (`isSetAside`). A review
// session counts wherever it is: listed or archived on this computer, or on another computer of
// the account. All of them are in the workspace's view, which is computed once per change and
// shared with the windows, so nothing more is read here; a session that goes (deleted, or its
// computer taken out of the account) is gone from the next view and from this.
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';
import type { ReviewRequestStore } from './store.ts';

interface Reviewing {
  review?: { key: string };
}

export interface ReviewedSources {
  view(): Promise<{ sessions: readonly Reviewing[]; archived: { sessions: readonly Reviewing[] } }>;
  onChange(listener: () => void): () => void;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  background?: Background | null;
}

/** Tells the store now and after every change. Resolves once the store has the first answer; returns the undo. */
export async function trackReviewed(sources: ReviewedSources, store: Pick<ReviewRequestStore, 'setReviewed'>): Promise<() => void> {
  // One read at a time, and one more after it for a change meanwhile: an older read never lands after a newer one.
  const runner = new Runner<void>({
    name: 'reviewed-requests',
    failure: 'could not read which reviews were started',
    pass: async () => {
      const view = await sources.view();
      store.setReviewed(new Set([...view.sessions, ...view.archived.sessions].flatMap((s) => (s.review ? [s.review.key] : []))));
    },
    registry: sources.background ?? null,
  });
  const off = sources.onChange(() => void runner.run());
  await runner.run();
  return off;
}
