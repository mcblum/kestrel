// Nobody took it (Factories design, sections 7, 15 and 16): what arrived at a factory and no computer of its list took within
// the expectation's time. The intake announces each arrival on first sight (`announceArrival`), so the service gives a
// verdict when nobody claimed it, or when the one that did failed or ran out of time; this reads those verdicts whenever
// the jobs' verdicts are read again (jobs/start.ts) and keeps the list in the workflows' view, where the window's notifier
// tells it once (shared/notifications.ts) and the workflow's page counts it. No timer of its own: the service's verdict
// is the clock, or, for one the service has no room for, the end of the time it could be taken in (intake.ts `late`). The desk's push sender does not pass it: the service's own notice reaches the phones.
import type { FactoryComputer, MissedArrival } from '@kestrel/factories';
import { MISSED_KEPT, NO_ROOM_FOR_ARRIVAL, nobodyTookWhy, type ArrivalVerdict } from '@kestrel/factories';
import type { ArrivalRecord } from '@kestrel/agent-contract/sessions';
import type { WatchedArrival } from './intake.ts';

export interface MissedDeps {
  watched(): readonly WatchedArrival[] | Promise<readonly WatchedArrival[]>;
  verdict(factory: string, key: string): ArrivalVerdict | undefined;
  factories(): Promise<readonly { id: string; name: string }[]>;
  arrivals(): Promise<readonly ArrivalRecord[]>;
  /** The account's computers with their "Takes factory work", as each published it. */
  computers(): Promise<readonly FactoryComputer[]>;
  nameOf(id: string): string;
  now(): number;
}

/** What nobody took, from the verdicts as last read. Pure but for what it asks. */
export async function missedArrivals(deps: MissedDeps): Promise<MissedArrival[]> {
  const watched = await deps.watched();
  if (watched.length === 0) return [];
  const [factories, arrivals, computers] = await Promise.all([deps.factories(), deps.arrivals(), deps.computers()]);
  const taken = new Set(arrivals.map((a) => `${a.factory}|${a.key}`));
  const now = deps.now();
  const missed: MissedArrival[] = [];
  for (const w of watched) {
    const f = factories.find((x) => x.id === w.factory);
    if (!f || taken.has(`${w.factory}|${w.key}`)) continue;
    const verdict = deps.verdict(w.factory, w.key);
    // The service has had no room for it, so it has no verdict yet. It still waits, and leaves the list once it has room.
    if (!verdict && w.noRoom && w.late) {
      missed.push({ key: `${w.factory}|${w.key}|no-room`, factory: w.factory, factoryName: f.name, label: w.label, at: w.at, why: NO_ROOM_FOR_ARRIVAL });
      continue;
    }
    const why = nobodyTookWhy(verdict, w.on, computers, deps.nameOf, now);
    if (!why || !verdict) continue;
    missed.push({ key: `${w.factory}|${w.key}|${verdict.state}|${verdict.holder ?? ''}`, factory: w.factory, factoryName: f.name, label: w.label, at: w.at, why });
  }
  return missed.slice(-MISSED_KEPT);
}
