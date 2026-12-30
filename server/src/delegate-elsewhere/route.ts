// The computer a task that names none goes to while load-based routing is on (Settings → Workflow; worker-nodes.md
// section 19): the least busy one that has the project (or clones it), takes work, can do what the task needs and that
// the caller's branch can be pushed for. This computer is one of them. A task no other computer can take stays here,
// and the caller and the user are told why. With routing off nothing is chosen; what a task needs is still checked.
import type { Session } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import { abilityWords, lacking, type Ability, type Machine, type MachineOffersView } from '@kestrel/agent-contract/computers';
import { askedRun, cannotStartOn, cloneOn, offersRun, projectOn, type RemoteStartChoices } from '@kestrel/agent-contract/delegation';
import type { MachineStatus } from '@kestrel/agent-contract/connect';
import type { Project } from '@kestrel/agent-contract/core';
import { leastBusyFirst, routedLoad, type RoutedLoad } from '../load-routing/route.ts';
import type { LoadRouting } from '../load-routing/service.ts';
import { choseByPath, matchProject } from '../shared/projects.ts';
import type { ElsewhereBrief } from './delegate.ts';
import type { ElsewherePort } from './port.ts';

export interface RouteDeps {
  port: ElsewherePort | null;
  routing: Pick<LoadRouting, 'prefs' | 'status' | 'starting' | 'can'>;
  projects(): Promise<readonly Project[]>;
  offers(): Promise<MachineOffersView>;
  /** Resolves the task for that computer as a start there would, refused with the reason it cannot go. */
  check(caller: Session, task: ElsewhereBrief, machine: Machine): Promise<unknown>;
}

/** Where one task goes: a computer and its load, or this one; `stayed` says why a less busy computer was passed over. */
export interface Routed {
  machine: Machine | null;
  load?: RoutedLoad;
  stayed?: string;
}

const HERE: Routed = { machine: null };

const lacksText = (name: string, missing: readonly Ability[]): string => `${name} does not have ${abilityWords(missing)}, which this task needs.`;

/** Each task's computer. `fixed[i]`: a task that is not routed (it names a computer, a folder or this worktree, say). */
export async function routeTasks(deps: RouteDeps, caller: Session, tasks: readonly ElsewhereBrief[], fixed: readonly boolean[]): Promise<Routed[]> {
  const here = deps.port?.here() ?? null;
  if (!deps.port || !here || fixed.every(Boolean) || !(await deps.routing.prefs()).on) return tasks.map(() => HERE);
  const [projects, offers, can] = await Promise.all([deps.projects(), deps.offers(), deps.routing.can()]);
  const others = deps.port.computers();
  const out: Routed[] = [];
  // One after another: each placed task counts against its computer for the next. Only here: nothing has started yet.
  const placed = (id: string): number => out.filter((r, i) => !fixed[i] && (r.machine?.id ?? here.id) === id).length;
  for (const [i, task] of tasks.entries()) {
    out.push(fixed[i] ? HERE : await routeOne(deps, caller, task, { here, others, projects, offers, can, placed }));
  }
  return out;
}

interface Account {
  here: Machine;
  others: readonly Machine[];
  projects: readonly Project[];
  offers: MachineOffersView;
  can: readonly Ability[];
  /** How many tasks of this call were placed on a computer so far. */
  placed(id: string): number;
}

/**
 * Whether load may send a task to a computer that names what the user asked it to run on: only when that computer is known
 * to run it, since the caller's branch is pushed before the start there is checked. Which agent and model a role runs
 * on is decided there and not known here, so such a task is not sent by load.
 */
function offersAsked(offered: RemoteStartChoices, caller: Session, task: ElsewhereBrief): boolean {
  const asked = askedRun(task);
  if (!asked) return true;
  if (task.role) return false;
  const provider = offered.providers.find((p) => p.agent === (task.agent || caller.agent));
  return provider !== undefined && offersRun(provider, asked);
}

const notKnownToRun = (names: readonly string[]): string => `Kestrel cannot tell that ${names.join(' or ')} would run the model or effort named, so it sent nothing there. Name the computer with machine to ask it.`;

async function routeOne(deps: RouteDeps, caller: Session, task: ElsewhereBrief, a: Account): Promise<Routed> {
  const found = matchProject(task.project ?? '', a.projects);
  // A project nobody knows is refused where every task's is.
  if ('error' in found) return HERE;
  // A directory of this computer: another would start in its own default one, which may be a different repository.
  if (choseByPath(found.project, task.project)) return HERE;
  const needs = task.needs ?? [];
  const candidate = (machine: Machine): { id: string; machine: Machine; status: MachineStatus | null; starting: number } => ({ id: machine.id, machine, status: deps.routing.status(machine.id), starting: deps.routing.starting(machine.id) + a.placed(machine.id) });
  const hereCan = projectOn(found.project, null) !== undefined && lacking(needs, a.can).length === 0;
  const own = candidate(a.here);
  // Before this computer has measured its own load there is nothing to compare with.
  if (hereCan && !own.status?.live) return HERE;
  const able = a.others.filter((m) => {
    const offered = a.offers[m.id]?.offers;
    return offered && (projectOn(found.project, m.id) !== undefined || cloneOn(found.project, offered) !== undefined)
      && cannotStartOn(m.name, { state: 'ready', choices: offered }) === null && lacking(needs, offered.can ?? []).length === 0;
  });
  const eligible = able.filter((m) => offersAsked(a.offers[m.id]!.offers, caller, task));
  let stayed: string | undefined;
  // This computer first: equally busy, work stays where it is.
  for (const c of leastBusyFirst([...(hereCan ? [own] : []), ...eligible.map(candidate)])) {
    if (c.id === a.here.id) break;
    try {
      await deps.check(caller, task, c.machine);
      return { machine: c.machine, load: routedLoad(c.status!.load) };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      stayed ??= error.message;
    }
  }
  if (!hereCan && needs.length > 0) throw new Refused(stayed ?? (able.length > 0 && eligible.length === 0 ? notKnownToRun(able.map((m) => m.name)) : undefined) ?? `No computer that is online, has ${found.project.name} and takes work now has ${abilityWords(needs)}.`);
  return { ...HERE, ...(stayed ? { stayed } : {}) };
}

/** Refuses a task whose computer, named or this one, is known to lack what the task needs, naming those that have it. */
export async function checkNeeds(deps: Pick<RouteDeps, 'port' | 'routing' | 'offers'>, tasks: readonly ElsewhereBrief[], placed: readonly (Machine | null)[]): Promise<void> {
  if (!tasks.some((t) => t.needs?.length)) return;
  const [offers, can] = await Promise.all([deps.offers(), deps.routing.can()]);
  for (const [i, task] of tasks.entries()) {
    const needs = task.needs ?? [];
    const machine = placed[i] ?? null;
    const has = machine ? offers[machine.id]?.offers.can : can;
    // A computer that does not say (an older Kestrel) was named on purpose: its own start decides.
    const missing = has ? lacking(needs, has) : [];
    if (missing.length === 0) continue;
    const able = (deps.port?.computers() ?? []).filter((m) => lacking(needs, offers[m.id]?.offers.can ?? []).length === 0).map((m) => m.name);
    throw new Refused(`${lacksText(machine?.name ?? 'This computer', missing)}${able.length > 0 ? ` Computers that do: ${able.join(', ')}. Name one with machine.` : ''}`);
  }
}

/** What the conversation says as soon as a branch was pushed for work sent by load, whether or not that work then starts. */
export const pushedNotice = (branch: string, committed: boolean): string =>
  `Kestrel ${committed ? 'committed the changed files and ' : ''}pushed ${branch} to origin, to send work to the least busy computer.`;

/** What it says of work sent by load once it started: where and why. */
export const sentNotice = (title: string, routed: { name: string; load: RoutedLoad }): string =>
  `“${title}” runs on ${routed.name}, the least busy computer that can take it (${routed.load.cpu}% CPU, ${routed.load.memoryFree}% of memory free).`;

/** What it says of work sent by load that did not start. */
export const notStartedNotice = (title: string, name: string, why: string): string =>
  `“${title}” was sent to ${name}, the least busy computer that can take it, but did not start: ${why}`;

export const stayedNotice = (title: string, why: string): string => `“${title}” runs on this computer although another is less busy: ${why}`;
