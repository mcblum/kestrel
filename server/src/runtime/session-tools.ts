import { FINAL_ACTIONS, type KestrelToolName } from '@kestrel/agent-contract';
import type { Agent, Session } from '@kestrel/agent-contract/model';
import { toolsOffWhen } from '@kestrel/agent-host/shared/factories-switch';
import { partKind } from '@kestrel/agent-contract/shared/roles';
import { SETUP_RUN_TOOLS } from '../shared/setup-agent.ts';
import { isVerifyPart } from '../verify-reports.ts';
import type { Live } from './record.ts';

const SESSION_TOOLS: readonly KestrelToolName[] = [...FINAL_ACTIONS, 'factory_request', ...SETUP_RUN_TOOLS];

/** Use the same markers as the tool handlers, including a guest reviewing its host's work.
 *  A workflow's verify stage ends with verify_report. Other stage roles, including review,
 *  follow the stage opening's instructions and end with stage_report. */
export function sessionToolsFor(
  session: Pick<Session, 'purpose' | 'review' | 'jobRun'> | undefined,
  part: Pick<Live, 'guest' | 'roleRun'> | undefined,
  stage: boolean,
  noProject = false,
): KestrelToolName[] {
  // Routing priorities only. Keep both tools registered in project sessions too.
  const tools: KestrelToolName[] = noProject ? ['move_to_project', 'handoff'] : [];
  if (session?.jobRun) tools.push('job_report');
  if (session?.purpose === 'drafting') tools.push('factory_draft');
  if (session?.purpose === 'foreman') tools.push('foreman_route');
  if (session?.purpose === 'setup') tools.push(...SETUP_RUN_TOOLS);
  if (isVerifyPart(part)) tools.push('verify_report');
  else if (stage) tools.push('stage_report');
  else if (session?.review || (part?.guest && partKind(part.guest) === 'review')) tools.push('post_review');
  if (!session?.purpose) tools.push('factory_request');
  return tools;
}

/** Shared by the registration check at startup and the HTTP server. OpenCode must carry
 *  every registered schema, so omit tools reserved for other sessions there. */
export function sessionOmissions(agent: Agent | undefined, sessionTools: readonly KestrelToolName[] | undefined, factoriesOn: boolean): readonly string[] {
  const off = toolsOffWhen(factoriesOn);
  if (agent !== 'opencode' || !sessionTools) return off;
  return [...off, ...SESSION_TOOLS.filter((tool) => !sessionTools.includes(tool) && !off.includes(tool))];
}
