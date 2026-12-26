// Which computers take factory work (Settings → Factories → Computers; Factories design, sections 10 and 15). Each
// computer's own "Takes factory work" is read from what it published (its offers record: a node's `node.settings`, a
// desktop's `desktopUpdate`), never from a copy kept elsewhere; this computer's from its own settings. Pure and
// browser-safe: Settings → Factories → Computers, the workflow's page and the "nobody took it" words all read it here.
import type { RemoteStartChoices } from '@kestrel/agent-contract/computers';
import { workflowRunsOn } from '@kestrel/agent-contract/workflows';

/** One computer of the account as the rule reads it. `takes`: null when it published nothing to say. */
export interface FactoryComputer {
  id: string;
  name: string;
  takes: boolean | null;
}

/**
 * A computer's "Takes factory work" from the record it published: off only when it says off; on when it says on or is
 * from before the setting (its default); null when there is no record to read.
 */
export function factoryWorkOf(offers: Pick<RemoteStartChoices, 'node' | 'desktopUpdate'> | null | undefined): boolean | null {
  if (!offers) return null;
  return offers.node?.settings.factoryWork ?? offers.desktopUpdate?.factoryWork ?? true;
}

/** The computers a workflow may run on: those its `on` means (`workflowRunsOn`), or every one when it names none. */
export function factoryComputersOf(on: readonly string[], computers: readonly FactoryComputer[]): FactoryComputer[] {
  return computers.filter((c) => workflowRunsOn(on, c.id, [c.name]));
}

/** Where a computer's "Takes factory work" is switched on, as every sentence says it. */
export const FACTORY_COMPUTERS_PLACE = 'Settings → Factories → Computers';

/**
 * What the workflow's page says when no computer it runs on takes factory work, or null. Only when every one of them is
 * known to be off: a computer that published nothing may still take it.
 */
export function factoryComputersOff(workflow: string, on: readonly string[], computers: readonly FactoryComputer[]): string | null {
  const listed = factoryComputersOf(on, computers);
  if (listed.length === 0 || !listed.every((c) => c.takes === false)) return null;
  const which = listed.length === 1 ? `${listed[0]!.name}, the computer "${workflow}" runs on, does not` : `None of the computers "${workflow}" runs on (${listed.map((c) => c.name).join(', ')})`;
  return `${which} take${listed.length === 1 ? '' : 's'} factory work, so nothing that arrives for it starts. Switch one on in ${FACTORY_COMPUTERS_PLACE}.`;
}

// ---- nobody took it ----------------------------------------------------------------------------------------------

/** What the service's expectation says of an arrival, as the rule reads it (connect/link/job-expectations.ts `JobVerdict`). */
export interface ArrivalVerdict {
  holder: string | null;
  state: 'open' | 'held' | 'ok' | 'failed' | 'expired';
  claimBy: string | null;
}

/** Something that arrived for a workflow and that no computer of its list took in time: told once, counted on its page. */
export interface MissedArrival {
  /** Unique per arrival and verdict: what was told is never told again. */
  key: string;
  factory: string;
  factoryName: string;
  /** Where it came from, as the arrival names it ("Ticket APP-12"). */
  label: string;
  at: number;
  why: string;
}

/** Why an arrival was not taken in its time when Kestrel Connect had no room for it on the account; it goes on waiting. */
export const NO_ROOM_FOR_ARRIVAL = 'Kestrel Connect has no room for another run on your account. It is still waiting, and is taken when there is room.';

/** At most this many are held for the workflows' pages and the notices. */
export const MISSED_KEPT = 50;

/**
 * Why nobody took an arrival, from the service's verdict on its expectation, or null while one still may (it is held,
 * done, or the window to take it has not ended). Expired with no holder: no computer claimed it (each computer that has
 * it off is named; the rest did not answer); expired with a holder: that computer claimed it and did not start it in
 * time; failed once the window ended: the last computer that tried could not start it.
 */
export function nobodyTookWhy(verdict: ArrivalVerdict | undefined, on: readonly string[], computers: readonly FactoryComputer[], nameOf: (id: string) => string, now: number): string | null {
  if (!verdict) return null;
  const ended = verdict.state === 'expired' || (verdict.state === 'failed' && verdict.claimBy !== null && now > Date.parse(verdict.claimBy));
  if (!ended) return null;
  if (verdict.state === 'failed') return `${nameOf(verdict.holder ?? '')} could not start it, and no other computer took it over in time.`;
  if (verdict.holder) return `${nameOf(verdict.holder)} took it and did not start it in time.`;
  const listed = factoryComputersOf(on, computers);
  const off = listed.filter((c) => c.takes === false);
  if (listed.length > 0 && off.length === listed.length) return `Every computer it runs on has "Takes factory work" off (${FACTORY_COMPUTERS_PLACE}).`;
  if (off.length > 0) return `No computer took it in time: ${off.map((c) => c.name).join(', ')} ${off.length === 1 ? 'has' : 'have'} "Takes factory work" off, and the others did not answer.`;
  return 'No computer it runs on took it in time: none of them answered.';
}
