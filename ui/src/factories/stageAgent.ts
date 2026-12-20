// Who does a stage, as its card, the run's status and the stage's split say it.
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { useAgent, useRoles } from './agentsData.ts';

/** An agent's name, or a role's agent; none for a gate, a command or an action. */
export function useStageAgent(run: Run, stage: string | null | undefined): string | null {
  const does = stage ? run.def.stages[stage]?.does : undefined;
  const agentId = does && 'agent' in does ? does.agent : '';
  const agent = useAgent(agentId);
  const roles = useRoles();
  if (!does) return null;
  if ('agent' in does) return agent?.def.name ?? 'Unknown agent';
  if ('role' in does) return `${roles.find((r) => r.id === does.role)?.name ?? does.role} agent`;
  return null;
}

