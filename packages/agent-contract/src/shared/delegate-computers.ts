// What `list_projects` says of the account's other computers for each project (worker-nodes.md section 11, "As
// built"): which have it or would clone it, and which take work now, from what each last published (its offers
// record, shared/machine-offers.ts). Bounded. Pure; kept apart from shared/delegate-elsewhere.ts, which the closed list
// of operations imports.
import type { Project } from '../model.ts';
import type { Machine } from './machines.ts';
import type { MachineOffersView } from './machine-offers.ts';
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
}

/** The account's other computers that have `project` or would clone it, each with whether it takes work now. Bounded. */
export function projectComputers(project: Pick<Project, 'id' | 'away' | 'alsoOn' | 'elsewhere'>, others: readonly Machine[], offers: MachineOffersView): ComputerRow[] {
  const rows: ComputerRow[] = [];
  for (const m of others) {
    const held = offers[m.id]?.offers ?? null;
    const has = projectOn(project, m.id) !== undefined ? 'yes' : cloneOn(project, held) !== undefined ? 'clones' : null;
    if (!has) continue;
    const why = held ? cannotStartOn(m.name, { state: 'ready', choices: held }) : null;
    rows.push({ computer: m.name, has, takesWork: held ? why === null : 'unknown', ...(why ? { why } : {}) });
    if (rows.length >= COMPUTERS_LISTED_MAX) break;
  }
  return rows;
}

