// A start that clones its project first (worker-nodes.md section 9), as the bring-up takes it: what the row says, the
// clone itself, and the plan it is made from, which is plain data, so a start a restart held is cloned by the next server.
import { cloningNote, type ClonePlan } from '@kestrel/agent-contract/projects';
import type { CloneStart } from '../runtime/workdir.ts';
import type { ProjectCloner } from './clone.ts';

export function cloneStart(cloner: Pick<ProjectCloner, 'projectFor'>, plan: ClonePlan, base?: string): CloneStart {
  return { note: cloningNote(plan.repos.map((r) => r.key)), project: (signal) => cloner.projectFor(plan, { ...(base ? { base } : {}), ...(signal ? { signal } : {}) }), again: { plan, ...(base ? { base } : {}) } };
}
