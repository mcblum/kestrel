// Which computer a box of a followup's plan runs on (docs/designs/kestrel.md, "The plan of a followup's run"). The user
// chooses a set for the plan, and a box may have one of its own; when a box may start, one computer of its set is picked
// here. Never one outside the set: when none of it takes the box now, the box waits and says why.
//
// Of those that take it now (asked live, for a short time): not a full one while another is not; not one whose refusal
// of a start still stands, which would look idle and be given every step; then the one the work
// it builds on is on, since a branch may be only there; then the one doing the least of this run; then the least busy by
// its last status beat. What goes on with work already begun stays on that work's computer.
import { AGENT_LABEL, type FollowupPlan, type PlanWork, type Project } from '@kestrel/agent-contract/core';
import type { Machine } from '@kestrel/agent-contract/computers';
import { busyOf, cloneOn, doesNotHave, FULL_AT, projectOn } from '@kestrel/agent-contract/delegation';
import { boxesOf, computersFor, workComputer, workStand, type LaidBox, type PlanFacts, type PlanLayout } from '@kestrel/factories';
import type { SessionRuntime } from '../runtime.ts';
import { askComputer, type AskedComputer } from './computers.ts';
import { FOLLOWUP_STAYS_HERE } from './plan-places.ts';

/** An answer is used again for this long, so a burst of changes to a list does not ask a computer each time. */
const ANSWER_MS = 5000;
export const NOT_ON_ACCOUNT = 'This computer is not connected to your Kestrel account, so the computers chosen for this cannot be reached.';
export const NO_PROJECT_ELSEWHERE = 'Work with no project runs only on the computer that runs the list.';

export interface Placing {
  plan: FollowupPlan;
  layout: PlanLayout;
  facts: PlanFacts;
  box: LaidBox;
  project: Project | null;
  /** The followup is on this computer only (plan-places.ts `staysHere`), so none of its words go to another. */
  stays: boolean;
  /** Why this computer has no room for the box now (a plain folder another session edits); null when it has. */
  roomHere: () => Promise<string | null>;
}

/** `machine` null: this computer. `id`: how the plan names it; absent with no account. */
export type Placed = { machine: Machine | null; id?: string } | { wait: string };

export class PlanComputers {
  private readonly answers = new Map<string, { at: number; asked: Promise<AskedComputer> }>();

  constructor(private readonly runtime: Pick<SessionRuntime, 'held' | 'elsewhere' | 'availableAgents'>) {}

  /** What a computer says it takes now. `fresh`: whatever it said a moment ago. */
  ask(machine: Machine, fresh = false): Promise<AskedComputer> {
    const held = this.answers.get(machine.id);
    if (!fresh && held && Date.now() - held.at < ANSWER_MS) return held.asked;
    const asked = askComputer(this.runtime.held, machine);
    this.answers.set(machine.id, { at: Date.now(), asked });
    asked.catch(() => this.answers.delete(machine.id));
    return asked;
  }

  /** The computer a box starts on now, out of its set, or why it waits. */
  async place(p: Placing): Promise<Placed> {
    const port = this.runtime.elsewhere;
    const me = port?.here()?.id ?? null;
    const set = computersFor(p.plan, p.box);
    if (!set) return this.only(p, me);
    if (me === null) return { wait: NOT_ON_ACCOUNT };
    const known = new Map(port!.computers().map((m) => [m.id, m]));
    const on = set.filter((id) => id === me || known.has(id));
    if (!on.length) return { wait: 'None of the computers chosen for this is on your account any more.' };
    const at = workComputer(p.box);
    const home = at === null ? me : at;
    const answers = await Promise.all((home !== undefined && on.includes(home) ? [home] : on).map(async (id) => ({ id, why: await this.why(p, id === me ? null : known.get(id)!) })));
    const free = answers.filter((a) => a.why === null).map((a) => a.id);
    if (!free.length) return { wait: [...new Set(answers.map((a) => a.why!))].join(' ') };
    const id = this.best(p, free, me);
    return { machine: id === me ? null : known.get(id)!, id };
  }

  private async only(p: Placing, me: string | null): Promise<Placed> {
    const why = await this.why(p, null);
    return why === null ? { machine: null, ...(me === null ? {} : { id: me }) } : { wait: why };
  }

  /** Why a computer (null: this one) does not take the box now, or null. */
  private async why({ box, project, roomHere, stays }: Placing, machine: Machine | null): Promise<string | null> {
    if (!machine) {
      if (project && projectOn(project, null) === undefined) return doesNotHave(this.runtime.elsewhere?.here()?.name ?? 'This computer', project.name);
      return roomHere();
    }
    if (stays) return FOLLOWUP_STAYS_HERE;
    if (!project) return NO_PROJECT_ELSEWHERE;
    if (this.runtime.elsewhere?.keptOff().includes(project.id)) return `${project.name} is kept off Kestrel Connect, so its work stays on this computer.`;
    const asked = await this.ask(machine);
    if (!('choices' in asked)) return asked.why;
    const { choices } = asked;
    if (projectOn(project, machine.id) === undefined && !cloneOn(project, choices)) return doesNotHave(machine.name, project.name);
    const ready = [...choices.agents, ...choices.providers.map((x) => x.agent)];
    return box.agent && ready.length && !ready.includes(box.agent) ? `${AGENT_LABEL[box.agent]} is not ready on ${machine.name}.` : null;
  }

  private best(p: Placing, ids: readonly string[], me: string): string {
    const loads = this.runtime.elsewhere!.loads();
    const running = boxesOf(p.layout).flatMap((b) => (b.open?.kind === 'session' && ['working', 'needs'].includes(workStand(b.open, p.facts)) ? [b.open.machine ?? me] : []));
    const builtOn = this.builtOn(p, me);
    const refused = this.refusedLast(p, me);
    const ranked = ids.map((id, order) => {
      const busy = busyOf(id === me ? this.runtime.elsewhere!.loadHere?.() : loads.get(id));
      return { id, key: [busy !== null && busy >= FULL_AT ? 1 : 0, refused.has(id) ? 1 : 0, builtOn.has(id) ? 0 : 1, running.filter((x) => x === id).length, busy ?? 0.5, order] };
    });
    return ranked.reduce((a, b) => {
      const differs = a.key.findIndex((x, i) => x !== b.key[i]);
      return differs >= 0 && b.key[differs]! < a.key[differs]! ? b : a;
    }).id;
  }

  /**
   * The computers a refused start still speaks against: one nobody has tried again, or this box's own last try. A start
   * the computer took since clears it.
   */
  private refusedLast({ plan, box }: Placing, me: string): Set<string> {
    const at = (work: PlanWork) => work.machine ?? me;
    const sessions = Object.values(plan.work).flat().filter((w) => w.kind === 'session');
    const standing = Object.entries(plan.work).flatMap(([id, tries]) => {
      const last = tries.at(-1);
      return last?.kind === 'session' && last.state === 'refused' && (!last.over || id === box.id) ? [last] : [];
    });
    return new Set(standing.filter((r) => !sessions.some((w) => at(w) === at(r) && w.at > r.at && w.state !== 'refused')).map(at));
  }

  /** Where the work this box builds on in the same project was done: the box above it, and what its items waited for. */
  private builtOn({ layout, box }: Placing, me: string): Set<string> {
    const track = layout.tracks.find((t) => t.boxes.some((b) => b.id === box.id));
    const above = track?.boxes[track.boxes.findIndex((b) => b.id === box.id) - 1];
    const needs = new Set(box.items.flatMap((i) => i.needs.map((n) => n.key)));
    const earlier = boxesOf(layout).filter((b) => b.id !== box.id && box.project !== null && b.project === box.project && (b === above || b.items.some((i) => needs.has(i.key))));
    return new Set(earlier.flatMap((b) => {
      const at = workComputer(b);
      return at === undefined ? [] : [at ?? me];
    }));
  }
}
