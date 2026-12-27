// A card that leaves at the click while the computer holding what it is about is asked: gone here at once, back with the
// reason when that is refused. A late answer (504, server sessions/remote-actions.ts) is neither: what was asked may well
// be saved there. So the card stays away, the holder is asked again, and what the holder shares settles it.
import { openCardsOf, type OpenCards } from '@kestrel/agent-contract/sessions';
import { act, appStore, bringBackCard, putAwayCard } from '../store.ts';

/** How long each late answer waits for the holder's own state before asking again; the last one is the longest. */
export const LATE_WAITS_MS: readonly number[] = [2_000, 5_000, 10_000, 20_000];
/** How long a refusal that follows a late answer waits for it: the first asking may have worked, so the second had nothing to do. */
export const REFUSED_WAIT_MS = 5_000;

/** Resolves true once `settled` holds, false when `ms` pass first. */
function settledWithin(settled: () => boolean, ms: number): Promise<boolean> {
  if (settled()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (answer: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(answer);
    };
    const timer = setTimeout(() => done(false), ms);
    const stop = appStore.subscribe(() => { if (settled()) done(true); });
  });
}

/**
 * Asks, and asks again after a late answer: only for what answers the same when asked twice. `settled`: the holder's own
 * state, as this window has it, shows the thing done. Rejects with the refusal, or with the last late answer.
 */
export async function askUntilSettled(ask: () => Promise<unknown>, settled: () => boolean): Promise<void> {
  for (let late = 0; ; ) {
    try {
      await ask();
      return;
    } catch (error) {
      const status = (error as { status?: number }).status;
      // Not reached, or not even this computer's server, once one asking was late: as unknown as before.
      const unknown = status === 504 || (late > 0 && (status === 503 || status === undefined));
      if (!unknown && !late) throw error;
      const wait = unknown ? LATE_WAITS_MS[late++] : REFUSED_WAIT_MS;
      if (await settledWithin(settled, wait ?? 0)) return;
      if (!unknown || late >= LATE_WAITS_MS.length) throw error;
    }
  }
}

/** What each copy this window holds of a session lists as open: its row, its stored conversation and its live one. */
export function openCopies(sessionId: string): OpenCards[] {
  const { details, live, sessionsById } = appStore.get();
  return [sessionsById.get(sessionId)?.openCards, openCardsOf(details.get(sessionId)?.messages ?? []), openCardsOf(live.get(sessionId)?.messages ?? [])].filter((cards) => cards !== undefined);
}

/** A mark that puts something away (the store's `putAway`), and when no copy this window holds shows that thing any more. */
export interface Leaving { mark: string; gone: () => boolean }

/** The mark goes once what it hides is gone from this window's copies, however long another computer's takes. */
function releaseWhenGone({ mark, gone }: Leaving): void {
  const over = () => !appStore.get().putAway.has(mark) || gone();
  if (over()) return bringBackCard(mark);
  const stop = appStore.subscribe(() => {
    if (!over()) return;
    stop();
    bringBackCard(mark);
  });
}

/** Puts the cards away now and asks; the first one's `gone` says it was done. Refused, they come back, with the reason said. */
export async function leaveAtOnce(cards: readonly [Leaving, ...Leaving[]], ask: () => Promise<unknown>): Promise<boolean> {
  for (const { mark } of cards) putAwayCard(mark);
  const done = await act(() => askUntilSettled(ask, cards[0].gone).then(() => true));
  for (const card of cards) {
    if (done) releaseWhenGone(card);
    else bringBackCard(card.mark);
  }
  return done === true;
}
