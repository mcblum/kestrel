// What the Start a workflow form says about where a run goes first (design/workflow-start): the stage's kind as an
// icon, its name, and one line saying what happens there, read from the real definition. The stage itself is chosen by
// `nextStageOf` with the answers so far, so an option that leaves the start stage out moves this line with it.
import type { AccountAgent } from '@kestrel/agent-contract/factories';
import type { RoleDef } from '@kestrel/agent-contract/core';
import { computerWord } from '@kestrel/agent-contract/computers';
import { actionLabel } from '@kestrel/code-review';
import { stepOf } from '@kestrel/agent-contract/workflows';
import { stageKind, type Workflow } from '@kestrel/agent-contract/workflows';
import { stageIcon, type StageIcon } from './workflowPageData.ts';

export interface FirstStageContext {
  roles: readonly RoleDef[];
  agents: readonly AccountAgent[];
  workflows: readonly { id: string; def: { name: string } }[];
  factories: readonly { id: string; name: string }[];
  /** The account's computers by id, and this one's name, for where a command runs. */
  computers: readonly { id: string; name: string }[];
  here: string;
}

export interface FirstStage {
  icon: StageIcon;
  name: string;
  line: string;
}

const NEUTRAL_LINE = 'Kestrel carries out this stage.';
const TICKET_MOVE_WORDS: Record<string, string> = { 'in-progress': 'In progress', 'in-review': 'In review' };
const SOURCE_WORDS: Record<string, string> = { gitlab: 'GitLab', github: 'GitHub', jira: 'Jira', linear: 'Linear' };

const orJoin = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;

/** Where a command runs: the workflow's computers in order, or the one it is started on. */
function whereWords(def: Pick<Workflow, 'on'>, ctx: FirstStageContext): string {
  if (def.on.length) return orJoin(def.on.map((ref) => computerWord(ref, { state: 'read', here: ctx.here, computers: ctx.computers })));
  return ctx.computers.find((c) => c.id === ctx.here)?.name ?? 'this computer';
}

const ticketWords = (ticket: string | undefined): string => (ticket ? ticket : "the run's ticket");

/** A pre-made step (shared/workflow-steps.ts) in words; null for an action that is not one. */
function stepLine(does: unknown): string | null {
  const step = stepOf(does);
  if (!step) return null;
  switch (step.action) {
    case 'notify': return `Send a notification through ${step.channel && step.channel !== 'Kestrel' ? step.channel : 'Kestrel'}`;
    case 'propose-ticket-move': return `Propose moving ${ticketWords(step.ticket)} to ${TICKET_MOVE_WORDS[step.to ?? ''] ?? 'its next status'}`;
    case 'ticket-comment': return `Propose a comment on ${ticketWords(step.ticket)}`;
    case 'create-ticket': return `Propose a new ticket in ${SOURCE_WORDS[step.source ?? ''] ?? 'the tracker'}${step.in ? ` ${step.in}` : ''}`;
    case 'request-comment': return "Comment on the run's pull request";
    case 'request-label': return step.label ? `Label the run's pull request “${step.label}”` : "Label the run's pull request";
    case 'wait':
      if (step.until) return `Wait until ${step.until}${step.zone ? ` (${step.zone})` : ''}`;
      return step.minutes ? `Wait ${step.minutes} minute${step.minutes === 1 ? '' : 's'}` : 'Wait';
    case 'store': {
      const where = step.collection ? `the store's ${step.collection} collection` : "the factory's store";
      return step.write && Object.keys(step.write).length ? `Write to ${where}` : `Read from ${where}`;
    }
    case 'followup': return `Update the followup${step.title ? ` “${step.title}”` : ''}${step.collection ? ` from the store's ${step.collection} collection` : ''}`;
    default: return null;
  }
}

/** What the stage does, as the line under its name. */
function doesLine(def: Workflow, stageId: string, ctx: FirstStageContext): string {
  const does = def.stages[stageId]!.does;
  const kind = stageKind(does);
  if (kind === 'command') return `Run a shell command on ${whereWords(def, ctx)}`;
  if ('gate' in does) return 'Wait for your answer';
  if ('role' in does) return `Start a session with the ${ctx.roles.find((r) => r.id === does.role)?.name ?? does.role} agent`;
  if ('agent' in does) return `Start a session with ${ctx.agents.find((a) => a.id === does.agent)?.def.name ?? does.agent}`;
  if ('workflow' in does) {
    const name = ctx.workflows.find((w) => w.id === does.workflow)?.def.name ?? 'a workflow no longer here';
    return does.waits ? `Run ${name} and wait for it` : `Hand over to ${name}`;
  }
  if ('factory' in does) {
    const name = ctx.factories.find((f) => f.id === does.factory)?.name ?? 'a factory no longer here';
    return does.waits ? `Ask ${name} and wait for the outcome` : `Ask ${name}`;
  }
  if ('action' in does) return stepLine(does) ?? (typeof does.action === 'string' ? `Pull request step: ${actionLabel(does.action)}` : NEUTRAL_LINE);
  return NEUTRAL_LINE;
}

/** The first stage of a run as the strip draws it; a stage this copy does not know gets its name and a neutral line. */
export function firstStageOf(def: Workflow, stageId: string, ctx: FirstStageContext): FirstStage {
  const stage = def.stages[stageId];
  if (!stage) return { icon: 'action', name: stageId, line: NEUTRAL_LINE };
  const name = stage.name || stageId;
  try {
    return { icon: stageIcon(stage, ctx.roles), name, line: doesLine(def, stageId, ctx) };
  } catch {
    return { icon: 'action', name, line: NEUTRAL_LINE };
  }
}
