// Asking a route again when what it is asked for changed while a question was already on its way.
// `fetchResource` shares a question on its way, which is right for views asking at the same moment and
// wrong for a change that arrived after the server began answering: the old answer would be held and
// nothing would ask again. Here every question for a path goes through one line: one is on its way at a
// time, so an older answer can never be written over a newer one. Each carries the key it was asked for;
// the same key shares the question on its way, and another key waits for it and then asks once more (one
// follow-up, however many keys arrived meanwhile). A `strong` question (Refresh, which asks the hosts
// again) never shares a weaker one on its way: it is the follow-up, and a follow-up already waiting
// becomes it. No store and no network: `ask` is the route's own fetch.

type Ask = () => Promise<void>;

interface Waiting {
  key: string;
  ask: Ask;
  strong: boolean;
  done: Promise<void>;
}

interface Flight {
  key: string;
  strong: boolean;
  done: Promise<void>;
  /** The one follow-up asked for meanwhile: the latest key, and the strongest way to ask. */
  next?: Waiting;
}

export type AskLatest = (path: string, key: string, ask: Ask, strong?: boolean) => Promise<void>;

export function latestAsker(): AskLatest {
  const flights = new Map<string, Flight>();
  const start = (path: string, key: string, ask: Ask, strong: boolean): Promise<void> => {
    const flight: Flight = { key, strong, done: Promise.resolve() };
    flight.done = ask().finally(() => {
      if (flights.get(path) === flight && !flight.next) flights.delete(path);
    });
    flights.set(path, flight);
    return flight.done;
  };
  return (path, key, ask, strong = false) => {
    const flight = flights.get(path);
    if (!flight) return start(path, key, ask, strong);
    const waiting = flight.next;
    if (waiting) {
      waiting.key = key;
      if (strong || !waiting.strong) waiting.ask = ask;
      waiting.strong = waiting.strong || strong;
      return waiting.done;
    }
    if (flight.key === key && (flight.strong || !strong)) return flight.done;
    const next: Waiting = { key, ask, strong, done: Promise.resolve() };
    flight.next = next;
    // Whether the first answer came or failed, the follow-up asks: it is what holds the newer state.
    next.done = flight.done.then(() => undefined, () => undefined).then(() => start(path, next.key, next.ask, next.strong));
    return next.done;
  };
}
