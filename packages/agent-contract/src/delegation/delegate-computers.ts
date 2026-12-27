// What `list_projects` says of the account's other computers for each project (worker-nodes.md section 11, "As
// built"): which have it or would clone it, and which take work now, from what each last published (its offers
// record, shared/machine-offers.ts). Bounded. Pure; kept apart from shared/delegate-elsewhere.ts, which the closed list
// of operations imports.
import type { Project } from '../core/model.ts';
import type { Machine } from '../computers/machines.ts';
import type { MachineOffersView, RemoteStartChoices } from '../computers/machine-offers.ts';
import type { MachineStatus } from '../connect/machine-load.ts';
import { cannotStartOn, cloneOn, projectOn } from './start-computer.ts';

/** At most this many computers are listed per project, and this many projects only other computers have. */
export const COMPUTERS_LISTED_MAX = 10;
export const ELSEWHERE_PROJECTS_MAX = 50;

/** What `list_projects` says of one other computer for one project. */
export interface ComputerRow {
  computer: string;
  /** It has the project (`yes`), or would clone it when work starts there (`clones`, a worker node). */
  has: 'yes' | 'clones';
  /** Whether it takes work now, by what it last published; `unknown` when it published nothing (it is asked when work is sent). */
  takesWork: true | false | 'unknown';
  /** Why it does not take work now. */
  why?: string;
  /** Whether its status beat is recent (connect/machine-load.ts `isLive`); absent when it has sent none this computer can open. */
  live?: boolean;
  /** Its load by its last status beat, coarsely rounded; with `live`. */
  load?: RowLoad;
  /** How long ago the service took that status, in whole seconds; with `live`. */
  seenSecondsAgo?: number;
}

/**
 * Whether a computer takes work, by what it last published (its offers record): unknown while it has published
 * nothing, and why not when it does not. The one rule `list_projects` and Overview → Cluster both read.
 */
export function takesWorkOf(name: string, published: RemoteStartChoices | null | undefined): Pick<ComputerRow, 'takesWork' | 'why'> {
  if (!published) return { takesWork: 'unknown' };
  const why = cannotStartOn(name, { state: 'ready', choices: published });
  return why === null ? { takesWork: true } : { takesWork: false, why };
}

/** A computer's load as `list_projects` says it: whole percentages, and the 1-minute load average to one decimal. */
export interface RowLoad {
  /** CPU busy, 0..100. */
  cpu: number;
  /** Memory in use (not available), 0..100. */
  memUsed: number;
  cores: number;
  /** Null where the system has none (Windows) or it is not known. */
  load1: number | null;
}

/** From here on a computer counts as full: more work goes there only when every other one is full too. */
export const FULL_AT = 0.9;

/** How busy a computer is by a recent status beat, 0..1: its processor or its load, or full when its memory nearly is. Null when it is not known. */
export function busyOf(status: MachineStatus | null | undefined): number | null {
  if (!status?.live) return null;
  const { cpu, load1, cores, memAvailable, memTotal } = status.load;
  const busy = Math.max(cpu, load1 === null ? 0 : load1 / cores, 1 - memAvailable / memTotal >= FULL_AT ? 1 : 0);
  return Math.min(1, busy);
}

/** The fields a `list_projects` row gains from a computer's last status; none when it has none. */
export function statusFields(status: MachineStatus | null | undefined, now: number): Pick<ComputerRow, 'live' | 'load' | 'seenSecondsAgo'> {
  if (!status) return {};
  const { load } = status;
  return {
    live: status.live,
    load: {
      cpu: Math.round(load.cpu * 100),
      memUsed: Math.round((1 - load.memAvailable / load.memTotal) * 100),
      cores: load.cores,
      load1: load.load1 === null ? null : Math.round(load.load1 * 10) / 10,
    },
    seenSecondsAgo: Math.max(0, Math.round((now - status.at) / 1000)),
  };
}

/**
 * The account's other computers that have `project` or would clone it, each with whether it takes work now and, from
 * `statuses` (each computer's last status beat, held in memory), whether it is live and how loaded. Bounded.
 */
export function projectComputers(project: Pick<Project, 'id' | 'away' | 'alsoOn' | 'elsewhere'>, others: readonly Machine[], offers: MachineOffersView, statuses: ReadonlyMap<string, MachineStatus | null> = new Map(), now = 0): ComputerRow[] {
  const rows: ComputerRow[] = [];
  for (const m of others) {
    const held = offers[m.id]?.offers ?? null;
    const has = projectOn(project, m.id) !== undefined ? 'yes' : cloneOn(project, held) !== undefined ? 'clones' : null;
    if (!has) continue;
    rows.push({ computer: m.name, has, ...takesWorkOf(m.name, held), ...statusFields(statuses.get(m.id), now) });
    if (rows.length >= COMPUTERS_LISTED_MAX) break;
  }
  return rows;
}

