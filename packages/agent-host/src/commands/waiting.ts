// Who waits for a command: a person, or a background pass. Work a pass sets going carries the mark with it across
// awaits (AsyncLocalStorage), so a function that runs git need not be told. What is not marked is a person's.
import { AsyncLocalStorage } from 'node:async_hooks';

export type WaitedFor = 'person' | 'background';

const waiting = new AsyncLocalStorage<WaitedFor>();

export const waitedFor = (): WaitedFor => waiting.getStore() ?? 'person';

/** Runs `work`, and everything it sets going, as background work: its commands go after a person's. */
export const inBackground = <T>(work: () => T): T => waiting.run('background', work);

/** Runs `work` as what a person waits for, whatever it is called from. */
export const forPerson = <T>(work: () => T): T => waiting.run('person', work);
