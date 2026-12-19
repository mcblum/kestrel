// Every registered project, to select or deselect for a factory (design/new-factory, "manual" and "change-projects";
// Matt, 2026-12-12: "I should get to see all projects listed out and select / deselect"). A project is named by its
// repository key; one with no git remote stays in the list, its box disabled, with why and what makes it choosable
// (`factoryProjectChoice`, worded once). A project may be in several factories, which its line says. A project the
// factory already has that this computer does not is listed too, so saving never drops it unseen.
import { useMemo } from 'react';
import { factoryProjectChoice } from '@kestrel/agent-contract/shared/account-factories';
import { useScopes } from './agentsData.ts';
import { useFactories } from './factoryData.ts';

export interface ProjectRow {
  id: string;
  name: string;
  key: string | null;
  /** Why it cannot be chosen, or the other factories it is in. */
  line: string;
}

/** The rows, in the order the projects are registered, then the factory's projects this computer lacks. */
export function useProjectRows(factory: string | null, kept: readonly string[]): ProjectRow[] {
  const scopes = useScopes();
  const factories = useFactories();
  return useMemo(() => {
    const elsewhere = (key: string) => factories.filter((f) => !f.builtIn && f.id !== factory && f.projects.includes(key)).map((f) => f.name);
    const rows: ProjectRow[] = scopes.map((p) => {
      const choice = factoryProjectChoice(p.keys);
      if (choice.key === null) return { id: p.projectId, name: p.name, key: null, line: choice.reason };
      const others = elsewhere(choice.key);
      return { id: p.projectId, name: p.name, key: choice.key, line: others.length ? `${choice.key} · Also in ${others.join(', ')}` : choice.key };
    });
    const here = new Set(rows.flatMap((r) => (r.key ? [r.key] : [])));
    const away = kept.filter((k) => !here.has(k)).map((k) => ({ id: `away:${k}`, name: k, key: k, line: 'Not on this computer' }));
    return [...rows, ...away];
  }, [scopes, factories, factory, kept]);
}

export function ProjectChecklist({ factory, picked, pick, kept = [] }: { factory: string | null; picked: readonly string[]; pick: (next: string[]) => void; kept?: readonly string[] }) {
  const rows = useProjectRows(factory, kept);
  if (rows.length === 0) return <p className="note">No projects are registered yet. Add one from the sidebar first.</p>;
  return <div className="nf-projects">
    {rows.map((r) => <label key={r.id} className={r.key ? undefined : 'off'}>
      <input type="checkbox" disabled={!r.key} checked={r.key !== null && picked.includes(r.key)}
        onChange={(e) => r.key && pick(e.target.checked ? [...picked, r.key] : picked.filter((k) => k !== r.key))} />
      <span><b>{r.name}</b><small>{r.line}</small></span>
    </label>)}
  </div>;
}

/** A remembered list of keys, read safely. */
export const readKeys = (s: string): string[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
