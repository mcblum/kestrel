// The computers a plan's work may use, as its page names them: by their ids on the account, the one that runs the list
// among them. The server picks one for each step (server/src/followups/plan-computers.ts); the rule for which could ever
// take a project's work is the same here, so a step with nowhere to go is said before Start.
import { useMemo } from 'react';
import { cloneOn, projectOn } from '@kestrel/agent-contract/delegation';
import { computersFor, type CanTake, type FollowupRow, type LaidBox } from '@kestrel/factories';
import { thisComputerName } from '../../components/controls/ComputerControl.tsx';
import { useOtherComputers } from '../../startComputers.ts';
import { useApp } from '../../store.ts';

export interface PlanComputers {
  /** This computer first. Empty while it is in no account. */
  all: { id: string; name: string; here?: true }[];
  /** There is something to choose: another computer, or one a choice still names that is gone. */
  several: boolean;
  /** This window's own computer. */
  here: string | null;
  /** The one that runs the list, as a set: what a plan without a choice uses. */
  runner: string[];
  canTake: CanTake;
  /** Where a step's work is, or may go, for its icon; null where there is only one computer. */
  whereOf: (box: LaidBox) => string | null;
}

const NOTHING: readonly string[] = [];

/** A computer as this window asks for what it has: null for this one. */
export const machineOf = (computers: PlanComputers, id: string | undefined): string | null => (id === undefined || id === computers.here ? null : id);

/** `runsOn`: the computer the list runs on, null for this one. */
export function usePlanComputers(row: FollowupRow, runsOn: string | null): PlanComputers {
  const others = useOtherComputers();
  const here = useApp((s) => s.connect?.devices.find((d) => d.here)?.id ?? null);
  const offers = useApp((s) => s.machineOffers);
  const keptOff = useApp((s) => s.connect?.held.keptOff) ?? NOTHING;
  const projects = useApp((s) => s.workspace?.projects);
  const { plan } = row;
  return useMemo((): PlanComputers => {
    const all = here === null ? [] : [{ id: here, name: thisComputerName(), here: true as const }, ...[...(others ?? [])].sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name }) => ({ id, name }))];
    const runner = runsOn ?? here;
    const named = [...(plan?.computers ?? []), ...Object.values(plan?.boxes ?? {}).flatMap((b) => b.machines ?? [])];
    const several = all.length > 1 || named.some((id) => id !== here);
    const nameOf = (id: string) => all.find((c) => c.id === id)?.name ?? 'a computer that is gone';
    return {
      all, several, here, runner: runner === null ? [] : [runner],
      canTake: (id, computer) => {
        const at = computer ?? runner;
        if (id === null) return at === runner;
        const project = projects?.find((p) => p.id === id);
        // Not known in this window: the computer that runs the list judges it at Start.
        if (!project) return true;
        if (at !== runner && (keptOff.includes(id) || !all.some((c) => c.id === at))) return false;
        const machine = at === here ? null : at;
        return projectOn(project, machine) !== undefined || (machine !== null && cloneOn(project, offers[machine]?.offers ?? null) !== undefined);
      },
      whereOf: (box) => {
        if (!several) return null;
        const last = (box.open ?? box.work.at(-1));
        if (last && last.state !== 'refused') return `On ${nameOf(last.machine ?? runner ?? '')}`;
        const names = (computersFor(plan ?? {}, box) ?? (runner === null ? [] : [runner])).map(nameOf);
        return names.length > 1 ? `On ${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : `On ${names[0] ?? thisComputerName()}`;
      },
    };
  }, [others, here, offers, keptOff, projects, plan, runsOn]);
}
