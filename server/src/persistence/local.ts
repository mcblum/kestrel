// Wraps a synchronous LocalDriver as a Persistence: one operation or transaction at a time,
// in arrival order, so an awaited transaction can never be interleaved with another write.
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DatabaseHeld, LocalDriver, Persistence } from './types.ts';

const DATA_METHODS = [
  'isEmpty',
  'listProjects',
  'insertProject',
  'insertFolder',
  'deleteFolder',
  'setFolderOrder',
  'setFolderPath',
  'setDefaultFolder',
  'deleteProject',
  'renameProject',
  'projectInstructions',
  'setProjectInstructions',
  'listProjectFiles',
  'putProjectFile',
  'deleteProjectFile',
  'getSetting',
  'deleteSetting',
  'putSetting',
  'listGroups',
  'insertGroup',
  'renameGroup',
  'deleteGroup',
  'setGroupProject',
  'listSessions',
  'getSession',
  'insertSession',
  'deleteSession',
  'updateSession',
  'setSessionsGroup',
  'markRunningInterrupted',
  'listLinks',
  'deleteLink',
  'insertLink',
  'listTags',
  'tagsOf',
  'setTags',
  'listWorkstreams',
  'insertWorkstream',
  'updateWorkstream',
  'setWorkstreamSessions',
  'deleteWorkstream',
  'listWaits',
  'putWait',
  'deleteWait',
  'deleteWaitsOf',
  'listPins',
  'putPin',
  'setPinOrder',
  'deletePin',
  'listFollowups',
  'listWakesOwed',
  'getDetail',
  'putDetail',
  'listRequestLinks',
  'listAllRequestLinks',
  'importedSession',
  'listAgentSessionIds',
  'rememberAgentSessionId',
  'insertRequestLink',
  'setRequestState',
  'listAccountSessions',
  'getAccountSession',
  'putAccountSessions',
  'deleteAccountSessions',
  'listAccountDetails',
  'putAccountDetails',
  'deleteAccountDetails',
  'listAccountRecords',
  'getAccountRecord',
  'putAccountRecord',
  'deleteAccountRecord',
  'getMoments',
  'putMoments',
  'listMoments',
  'listUnclassifiedSessionIds',
  'noteReviewPost',
  'listMomentMarks',
  'listSpend',
  'putSpend',
  'deleteSpendBefore',
  'getBearingsSettings',
  'putBearingsSettings',
  'listAgentParts',
  'getAgentPart',
  'putAgentPart',
  'deleteAgentParts',
  'listRuns',
  'getRun',
  'putRun',
  'deleteRuns',
  'listArrivals',
  'getArrival',
  'putArrival',
  'deleteArrivals',
  'listArtifacts',
  'getArtifact',
  'putArtifact',
  'artifactKey',
  'putArtifactKey',
  'deleteArtifactKeys',
  'artifactSyncStates',
  'putArtifactSyncState',
  'deleteArtifact',
  'storeCollections',
  'storeCollected',
  'storeRecords',
  'storeCount',
  'storeScan',
  'storeMade',
  'storeRecord',
  'storeUsage',
  'putStoreRecord',
  'deleteStoreRecords',
  'storeItem',
  'storeItemByRemoteId',
  'deleteStoreItem',
  'pruneStoreReplica',
  'queueLiveStoreItems',
  'storePendingStatus',
  'putStoreItem',
  'pendingStoreItems',
] as const satisfies readonly (keyof LocalDriver & keyof Persistence)[];

/** How long a call waits for another process, or another store of the same database, to end its write. */
const WAIT_FOR_WRITER_MS = 5_000;
const LONGEST_NAP_MS = 50;

export function createLocalPersistence(driver: LocalDriver): Persistence {
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => T | Promise<T>): Promise<T> => {
    const run = tail.then(work);
    tail = run.catch(() => undefined);
    return run;
  };

  // The driver is synchronous: while it works, or waits for the disk, the server's thread does nothing else.
  let held: DatabaseHeld = { ms: 0, longest: null };
  const timed = <T>(what: string, work: () => T): T => {
    const from = performance.now();
    try {
      return work();
    } finally {
      const ms = performance.now() - from;
      held.ms += ms;
      if (ms > (held.longest?.ms ?? 0)) held.longest = { what, ms };
    }
  };

  // The server's thread goes on meanwhile: whoever is writing may need it to come to an end.
  const onceFree = async <T>(work: () => T): Promise<T> => {
    const until = performance.now() + WAIT_FOR_WRITER_MS;
    for (let nap = 1; ; nap = Math.min(nap * 2, LONGEST_NAP_MS)) {
      try {
        return work();
      } catch (error) {
        if (!driver.refusedForNow?.(error) || performance.now() >= until) throw error;
      }
      await sleep(nap);
    }
  };

  // Inside a transaction: straight to the driver, no queueing (the transaction holds the queue).
  const direct = {} as Record<string, unknown>;
  // Outside: every call takes its turn in the queue.
  const queued = {} as Record<string, unknown>;
  for (const name of DATA_METHODS) {
    const plain = (...args: unknown[]) => (driver[name] as (...a: unknown[]) => unknown)(...args);
    const call = (...args: unknown[]) => timed(name, () => plain(...args));
    const alone = (...args: unknown[]) => timed(name, () => (driver.whole ? driver.whole(() => plain(...args)) : plain(...args)));
    direct[name] = async (...args: unknown[]) => call(...args);
    queued[name] = (...args: unknown[]) => enqueue(() => onceFree(() => alone(...args)));
  }

  const tx = direct as unknown as Persistence;
  tx.transaction = (fn) => fn(tx); // nested: already atomic with the outer one
  tx.close = async () => {
    throw new Error('close() is not available inside a transaction');
  };

  const root = queued as unknown as Persistence;
  root.transaction = (fn) =>
    enqueue(async () => {
      await onceFree(() => timed('begin', () => driver.begin()));
      try {
        const result = await fn(tx);
        timed('commit', () => driver.commit());
        return result;
      } catch (error) {
        timed('rollback', () => driver.rollback());
        throw error;
      }
    });
  root.close = () => enqueue(() => driver.close());
  root.heldThread = () => {
    const was = held;
    held = { ms: 0, longest: null };
    return was;
  };
  driver.useQueue?.(enqueue);
  return root;
}
