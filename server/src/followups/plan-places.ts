// What a followup's plan may name on this account, and the checks of what it names: the user's projects, computers and
// factories. A followup that travels to the account's other computers never names a project kept off Kestrel Connect,
// and one that stays here is worked on here only.
import { Refused, isSelectableAgent, type FollowupPlan, type PlanBox, type Project } from '@kestrel/agent-contract/core';
import type { Machine } from '@kestrel/agent-contract/computers';
import { cloneOn, doesNotHave, projectOn } from '@kestrel/agent-contract/delegation';
import { holdsKey } from '@kestrel/agent-contract/projects';
import type { BoxSettings, CanTake, FollowupRow, PlanAsk, PlanPlaces } from '@kestrel/factories';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import { askComputer } from './computers.ts';
import { FOLLOWUP_EDIT_HOLDS_KEY, followupStays } from './over-connect.ts';

export const PLAN_NAME_HOLDS_KEY = 'That name looks like it holds a key. Take the key out and save again.';
export const planProjectKeptOff = (name: string): string => `${name} is kept off Kestrel Connect, and this followup is on your other computers too. Choose another project.`;

export const FOLLOWUP_STAYS_HERE = 'This followup stays on this computer: it looks like it holds a key, or it is kept off Kestrel Connect. Its work does not go to another computer until that changes.';

/** Whether a followup is on this computer only as it is now, so no work of it is sent to another one. */
export const staysHere = (rt: SessionRuntime, ws: Workspace, row: FollowupRow): Promise<boolean> =>
  followupStays({ workspace: ws, followups: rt.followups!, keptOff: rt.connectKeptOff ?? null }, row);

/** Everything a plan of this followup may name, read once. */
export interface PlanWorld {
  places: PlanPlaces;
  projects: readonly Project[];
  machines: readonly Machine[];
  /** Whether a computer (null: this one) has a project, or clones it when work starts there. */
  has(project: Project, machine: string | null): boolean;
  keptOff(project: string): boolean;
  /** This computer, which runs the list; null while it is in no account. */
  me: Machine | null;
  /** Whether a computer could ever do work of a project (@kestrel/factories `CanTake`). */
  canTake: CanTake;
}

export async function planWorld(rt: SessionRuntime, ws: Workspace, row: FollowupRow): Promise<PlanWorld> {
  const [view, offers, stays, homes] = await Promise.all([
    ws.view(), ws.accountOffers.view(),
    staysHere(rt, ws, row),
    rt.agentBook.switch.on ? rt.factories.homes() : null,
  ]);
  const off = new Set(rt.elsewhere?.keptOff() ?? []);
  const keptOff = (project: string): boolean => !stays && (off.has(project) || rt.connectKeptOff?.(project) === true);
  const machines = stays ? [] : (rt.elsewhere?.computers() ?? []);
  const has = (project: Project, machine: string | null): boolean =>
    projectOn(project, machine) !== undefined || (machine !== null && cloneOn(project, offers[machine]?.offers ?? null) !== undefined);
  const me = rt.elsewhere?.here() ?? null;
  const canTake: CanTake = (id, computer) => {
    const project = view.projects.find((p) => p.id === id);
    if (computer === null || computer === me?.id) return id === null || (project !== undefined && has(project, null));
    return project !== undefined && machines.some((m) => m.id === computer) && !off.has(project.id) && has(project, computer);
  };
  const projects = view.projects.filter((p) => !keptOff(p.id) && [null, ...machines.map((m) => m.id)].some((m) => has(p, m)));
  return {
    places: { projects, computers: me && machines.length ? [me, ...machines] : machines, factories: (homes?.factories ?? []).filter((f) => !f.builtIn), project: projects.some((p) => p.id === row.projectId) ? row.projectId : null },
    projects: view.projects, machines, has, keptOff, me, canTake,
  };
}

/**
 * The computers a new plan may use, until the user chooses: every one that takes work now and has a project of the plan
 * or clones it (computers.ts), and this one for what it can do itself. Undefined on an account of one computer.
 */
export async function planComputers(rt: Pick<SessionRuntime, 'held'>, world: PlanWorld, plan: FollowupPlan): Promise<string[] | undefined> {
  const { me } = world;
  if (!me || !world.machines.length) return undefined;
  const projects = [...new Set(Object.values(plan.boxes).filter((b) => b.by === 'session').map((b) => b.project))];
  const asked = projects.length ? projects : [world.places.project];
  const able = (computer: string) => asked.some((project) => world.canTake(project, computer));
  const takes = await Promise.all(world.machines.filter((m) => able(m.id)).map(async (m) => ('choices' in (await askComputer(rt.held, m)) ? m.id : null)));
  const now = [...(able(me.id) ? [me.id] : []), ...takes.flatMap((id) => id ?? [])];
  // Work only a computer that is away now can do waits for it: it is not left with nowhere to go.
  const left = asked.filter((project) => !now.some((id) => world.canTake(project, id)));
  const all = [...now, ...world.machines.filter((m) => !now.includes(m.id) && left.some((project) => world.canTake(project, m.id))).map((m) => m.id)];
  return all.length ? all : [me.id];
}

/** Refuses a computer the agent named for work it could never do. */
export function checkPlaces(plan: FollowupPlan, world: PlanWorld): void {
  const problems = Object.values(plan.boxes).flatMap((box) => {
    if (box.by !== 'session' || !box.machines || box.machines.some((id) => world.canTake(box.project, id))) return [];
    const project = world.projects.find((p) => p.id === box.project);
    const name = [world.me, ...world.machines].find((m) => m && m.id === box.machines![0])?.name ?? 'That computer';
    return [`“${box.name}”: ${project ? doesNotHave(name, project.name) : `Work with no project cannot run on ${name}.`}`];
  });
  if (problems.length) throw new Refused(problems.join(' '));
}

/** Refuses a computer that is not on the account; one chosen before and gone since may stay until it is taken out. */
export function checkComputers(ids: readonly string[] | null | undefined, before: readonly string[] | undefined, world: PlanWorld): void {
  if (ids?.some((id) => id !== world.me?.id && !world.machines.some((m) => m.id === id) && !before?.includes(id))) throw new Refused('That computer cannot take work for this followup.');
}

/** Settings with their project named as this computer has it: a window on another computer names its own copy of it. */
export function settingsHere(set: BoxSettings, projects: readonly Project[]): BoxSettings {
  if (set.project == null || projects.some((p) => p.id === set.project)) return set;
  const same = projects.find((p) => [...(p.alsoOn ?? []), ...(p.elsewhere?.machines ?? [])].some((m) => m.projectId === set.project));
  return same ? { ...set, project: same.id } : set;
}

/** Refuses words with a key shape in what is added or named: with them, the followup would leave the account mid-run. */
export function checkWords(asked: PlanAsk): void {
  if (asked.do === 'track' && asked.name !== null && holdsKey(asked.name)) throw new Refused(PLAN_NAME_HOLDS_KEY);
  if ((asked.do === 'add' || asked.do === 'add-track') && holdsKey(asked.step ?? '')) throw new Refused(PLAN_NAME_HOLDS_KEY);
  if (asked.do === 'add-track' && holdsKey(asked.name)) throw new Refused(PLAN_NAME_HOLDS_KEY);
  if (asked.do === 'add-track' && asked.items.some((i) => [i.text, i.context ?? ''].some(holdsKey))) throw new Refused(FOLLOWUP_EDIT_HOLDS_KEY);
  if (asked.do === 'restore' && [...asked.waited, ...(asked.deleted?.needs ?? [])].some((w) => holdsKey(w.why))) throw new Refused(FOLLOWUP_EDIT_HOLDS_KEY);
  if (asked.do === 'add' && [asked.text, asked.context ?? ''].some(holdsKey)) throw new Refused(FOLLOWUP_EDIT_HOLDS_KEY);
}

/** Refuses settings of a box that name something this account does not have, or that may not travel with the followup. */
export function checkSettings(set: BoxSettings, box: PlanBox | undefined, world: PlanWorld): void {
  if (set.name !== undefined && holdsKey(set.name)) throw new Refused(PLAN_NAME_HOLDS_KEY);
  if (set.agent != null && !isSelectableAgent(set.agent)) throw new Refused('That agent is not available.');
  if (set.model != null && (set.model.length > 200 || holdsKey(set.model))) throw new Refused('That is not a model.');
  if (set.factory != null && !world.places.factories.some((f) => f.id === set.factory)) throw new Refused('That factory is not on this account any more.');
  checkComputers(set.machines, box?.machines, world);
  if (set.project != null) {
    const project = world.projects.find((p) => p.id === set.project);
    if (!project) throw new Refused('This project is no longer available.');
    if (world.keptOff(project.id)) throw new Refused(planProjectKeptOff(project.name));
  }
}
