// How a background pass that has much to go through lets everything else have a turn (docs/designs/kestrel.md, "A server
// that answers while it works"). A pass over the account's records resolves only microtasks between its steps, so
// without this the whole of it is one stretch in which no request is answered. By how much there is to do, never by the
// clock: a small pass goes on as one step, on a slow computer too.
import { setImmediate } from 'node:timers';

/** How many characters a pass reads before it lets others have a turn: a few milliseconds of opening and parsing. */
export const SLICE_CHARS = 256 * 1024;
/** A book of at least this many fields is gone through in turns. */
export const MANY_FIELDS = 100;

/** One turn of the event loop: what came in meanwhile is taken first. */
export const breathe = (): Promise<void> => new Promise((resolve) => void setImmediate(resolve));

/** Told how much each item of a long pass held: gives others a turn once that comes to a slice. */
export function slices(size = SLICE_CHARS): (chars: number) => Promise<void> | undefined {
  let read = 0;
  return (chars) => {
    read += chars;
    if (read < size) return undefined;
    read = 0;
    return breathe();
  };
}
