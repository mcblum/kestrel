// Stopping a turn can take the agent its whole grace (runtime/turn-watch.ts), longer than another device of the account
// waits for an answer (connect/link/caller.ts): a stop that worked read as one that was not answered. For a device, what
// is under way after a moment is answered as begun and goes on here, what comes of it said in the session.

/** How long a device's request waits for work that has begun before it is answered: well inside the caller's deadline. */
export const BEGUN_ANSWER_MS = 2_000;

/** Resolves when `work` has, or once it has been under way for a moment; a failure after that goes to `failed`. */
export async function begun(work: Promise<unknown>, failed: (reason: string) => void, ms = BEGUN_ANSWER_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let answered = false;
  const moment = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      answered = true;
      resolve();
    }, ms);
  });
  const watched = work.then(() => undefined, (error: unknown) => {
    if (!answered) throw error;
    failed(error instanceof Error ? error.message : String(error));
  });
  try {
    await Promise.race([watched, moment]);
  } finally {
    clearTimeout(timer);
  }
}
