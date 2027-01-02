// The workflow tools, one implementation for Claude, Codex and OpenCode (the definitions are agents/claude/tools.ts):
// `workflow_list`, `workflow_read`, `workflow_propose` (a card that never blocks; factory-proposal kind below),
// `workflow_start` (asks by the caller's mode, as `delegate` does) and `stage_report` (workflows/runner.ts `report`).
// Every refusal is a tool error with its reason; a definition that does not parse is refused before any card.
import { Refused } from '@kestrel/agent-contract/core';
import { instructionsDiff } from '../agent-book/propose.ts';
import { closingProgress, stepFacts, stepFactWords, WORKFLOW_PROPOSAL_KIND, type AccountWorkflow } from '@kestrel/factories';
import { computerWords, NO_ACCOUNT_COMPUTERS, type AccountComputers } from '@kestrel/agent-contract/computers';
import { draftOf, shownWorkflowText, isSessionStage, stageKind, type Workflow } from '@kestrel/agent-contract/workflows';
import { answerWords, checkAnswers, type Field } from '@kestrel/agent-contract/workflows';
import { failedSteps, isStopping, runGroup, type Run } from '@kestrel/agent-contract/workflows';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { WorkflowRunner } from './runner.ts';
import { BUILT_IN_REFUSAL, type WorkflowsService } from './service.ts';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/reviews';
import { runLink, runLinkLine } from './run-link.ts';
import { NEST_NAME } from '@kestrel/agent-contract/factories';

export { WORKFLOW_PROPOSAL_KIND };

/** Runs `workflow_read` lists of a workflow: the newest. */
export const RUNS_READ = 20;
const WHY_MAX = 500;

const answer = async (work: () => Promise<string>): Promise<ToolResult> => {
  try {
    return { text: await work() };
  } catch (error) {
    return { isError: true, text: error instanceof Error ? error.message : String(error) };
  }
};

const doesText = (f: Workflow, id: string): string => {
  const s = f.stages[id]!;
  const kind = stageKind(s.does);
  if ('workflow' in s.does) return `starts the workflow ${s.does.workflow}${s.does.project ? ` in ${s.does.project}` : ''}, ${s.does.waits ? 'waiting for its outcome' : 'handing over'}`;
  return kind === 'gate' ? 'gate' : `${kind} ${Object.values(s.does)[0]}`;
};

/** `workflow_list`: one line per workflow. */
export function workflowListText(workflows: readonly { id: string; def: Workflow; version: number; factory?: string; builtIn?: true }[], runs: readonly Run[], computers: AccountComputers = NO_ACCOUNT_COMPUTERS): string {
  const own = workflows.filter((f) => !f.builtIn);
  const lines = workflows
    .map((f) => {
      if (f.builtIn) return `- ${f.def.name} (id ${f.id}): built into Kestrel, in the factory ${NEST_NAME}; it cannot be changed, and it starts from a session's pull request card, not with workflow_start.`;
      const mine = runs.filter((w) => w.workflow.id === f.id);
      const open = mine.filter((w) => ['running', 'waiting'].includes(runGroup(w))).length;
      return `- ${f.def.name} (id ${f.id}, version ${f.version}${f.factory ? `, factory ${f.factory}` : ''}): ${Object.keys(f.def.stages).length} stages from "${f.def.start}"; for ${f.def.project === 'all' ? 'every project of its factory' : f.def.project}${f.def.on.length ? `; runs on ${computerWords(f.def.on, computers)}` : ''}; ${open} run${open === 1 ? '' : 's'} in progress.`;
    });
  return own.length === 0 ? [...lines, 'The account has no workflows of its own yet. workflow_propose proposes one.'].join('\n') : lines.join('\n');
}

/** The steps after a workflow's stages, one line each, so what a stage also tells or records is read without the definition. */
function stepLines(def: Workflow): string[] {
  const lines = Object.entries(def.stages).flatMap(([id]) => stepFacts(def, id).map((s) => `- after ${id}: ${s.name} · ${stepFactWords(s)}`));
  return lines.length ? ['Steps after its stages:', ...lines] : [];
}

/** Where a run is with the steps of a stage that is over, and which steps of it failed. */
function runSteps(w: Run): string {
  const at = closingProgress(w);
  return [
    ...(at ? [`${isStopping(w) ? 'stopping, ' : ''}finishing its steps (${at.done})`] : []),
    ...failedSteps(w).map((s) => `the step "${s.name}" after "${s.stage}" failed: ${s.line}`),
  ].map((line) => `; ${line}`).join('');
}

/** `workflow_read`: the definition as its canonical text, and its newest runs. */
export function workflowReadText(f: AccountWorkflow, runs: readonly Run[], computers: AccountComputers = NO_ACCOUNT_COMPUTERS): string {
  const mine = runs.filter((w) => w.workflow.id === f.id).slice(0, RUNS_READ);
  const lines = mine.map((w) => `- ${runLink(w)}, id ${w.id} (version ${w.workflow.version}): ${w.state}${w.at ? ` at "${w.at}"` : ''}${w.reason ? ` — ${w.reason}` : ''}${runSteps(w)}`);
  return [
    `${f.def.name} (id ${f.id}), version ${f.version}, in the factory ${f.factory}${f.versions.length ? `; earlier versions kept: ${f.versions.map((v) => v.version).join(', ')}` : ''}.`,
    'Stages: ' + Object.keys(f.def.stages).map((id) => `${id} (${doesText(f.def, id)})`).join(', ') + '.',
    ...stepLines(f.def),
    ...optionsText(f.def.options),
    '',
    'The definition (what you would change with workflow_propose):',
    shownWorkflowText(f.def, computers),
    '',
    mine.length ? `Its runs, newest first (name one to the user by its link, never by its id):\n${lines.join('\n')}` : 'It has no runs yet.',
  ].join('\n');
}

/** A workflow's options as an agent is told them, to answer with workflow_start's `options`. */
export function optionsText(fields: readonly Field[] | undefined): string[] {
  if (!fields?.length) return ['It has no options.'];
  return ['Its options (answer them by id in workflow_start\'s "options"; defaults fill the rest, and a required one left out is asked of the user):', ...fields.map((f) => {
    const values = f.values ? ` one${f.kind === 'choices' ? ' or more' : ''} of ${f.values.map((v) => `"${v.id}" (${v.label})`).join(', ')}` : f.kind === 'number' ? ` a number from ${f.min} to ${f.max}` : f.kind === 'toggle' ? ' true or false' : ` text${f.multiline ? ' of several lines' : ''}, at most ${f.max} characters`;
    return `- ${f.id}: ${f.label} —${values}${f.default !== undefined ? `; default ${answerWords(f, f.default)}` : ''}${f.required ? '; required' : ''}${f.help ? `. ${f.help}` : ''}`;
  })];
}

// ---- workflow_propose ------------------------------------------------------------------------------------------------

/** A checked proposal: what "Save as version N" saves. */
export interface WorkflowProposal {
  workflowId: string | null;
  /** The factory it goes in, by id; absent: the one it is in, else the only factory of the user's. */
  factory?: string;
  name: string;
  /** The definition as the card shows it, its computers by name. */
  text: string;
  /** The computers it names, by id, as they were read when it was proposed: a rename since then changes nothing. Absent from one proposed before. */
  on?: string[];
  base: number | null;
  version: number;
  why: string;
}

/**
 * The scripts a definition will run (kestrel-artifacts.md, section 8): saving it holds them, so its card names them.
 * '' when it names none or cannot be read.
 */
export function scriptsLine(text: string): string {
  try {
    const stages = (JSON.parse(text) as { stages?: Record<string, { artifacts?: unknown }> }).stages ?? {};
    const names = [...new Set(Object.values(stages).flatMap((s) => (Array.isArray(s.artifacts) ? s.artifacts.filter((n): n is string => typeof n === 'string') : [])))];
    return names.length ? `It runs ${names.length === 1 ? 'the script' : 'the scripts'} ${names.join(', ')}, which no run can change.` : '';
  } catch {
    return '';
  }
}

/** The steps after its stages a definition has Kestrel carry out: saving it sends and writes them, so its card says so. '' for none. */
export function stepsLine(text: string): string {
  try {
    const def = draftOf(JSON.parse(text));
    const names = Object.keys(def.stages ?? {}).flatMap((id) => stepFacts(def, id).map((s) => `${s.name} after ${def.stages[id]!.name ?? id} (${s.when.toLowerCase()})`));
    if (names.length === 0) return '';
    const shown = names.slice(0, STEPS_NAMED);
    return `Steps: ${shown.join(', ')}${names.length > shown.length ? ` and ${names.length - shown.length} more` : ''}.`;
  } catch {
    return '';
  }
}
/** Steps a proposal's card names before it counts the rest; its details list them all. */
const STEPS_NAMED = 6;

const BUTTON_SAVE = 'save';
const BUTTON_NOT_NOW = 'deny';

export function workflowProposalKind(deps: { save(id: string | null, raw: unknown, factory?: string): Promise<{ id: string; version: number }> }): SuggestionKind {
  return {
    kind: WORKFLOW_PROPOSAL_KIND,
    kestrelOnly: true,
    dismiss: BUTTON_NOT_NOW,
    async propose(_ctx, payload): Promise<Proposal> {
      const p = payload.proposal as WorkflowProposal;
      return {
        type: 'show',
        draft: {
          title: p.workflowId ? `Change the workflow ${p.name}?` : `Make the workflow ${p.name}?`,
          reason: [p.workflowId ? `Version ${p.version}, from version ${p.base}.` : 'Version 1.', scriptsLine(p.text), stepsLine(p.text), p.why].filter(Boolean).join(' '),
          detail: p.text,
          payload: { proposal: p, ...(typeof payload.diff === 'string' && payload.diff ? { diff: payload.diff } : {}) },
          buttons: [{ id: BUTTON_NOT_NOW, label: 'Not now' }, { id: BUTTON_SAVE, label: `Save as version ${p.version}`, primary: true }],
        },
      };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      const p = suggestion.payload.proposal as WorkflowProposal;
      if (button === BUTTON_NOT_NOW) return { state: 'dismissed', line: p.workflowId ? `Did not change the workflow ${p.name}` : `Did not make the workflow ${p.name}` };
      if (button !== BUTTON_SAVE) throw new Error(`A workflow proposal has no button "${button}".`);
      const saved = await deps.save(p.workflowId, p.on ? { ...(JSON.parse(p.text) as object), on: p.on } : p.text, p.factory);
      return { state: 'answered', line: `Saved the workflow ${p.name} as version ${saved.version}`, payload: { workflowId: saved.id } };
    },
  };
}

// ---- the tools for one session ----------------------------------------------------------------------------------------

export interface WorkflowToolDeps {
  service: WorkflowsService;
  runner: WorkflowRunner;
  suggest(sessionId: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** The factory a proposal names, by id or name: its id, or refused naming the factories there are. */
  factoryNamed?(given: string): Promise<string>;
  /** Whether the caller may start it: asked on a card by the caller's mode, as `delegate` asks. */
  approve(sessionId: string, title: string, lines: string[]): Promise<boolean>;
  /** A run started here is recorded as an arrival of this session's making in its factory (factories/foreman.ts `fromSession`). */
  started?(sessionId: string, run: Run): Promise<void>;
  /**
   * A workflow that runs only on other computers of the account, started on one of them (Matt, 2026-12-20: no operation
   * is only for the computer that holds it): the run started there, led by this session (workflows/run-lead.ts), and that
   * computer's name.
   */
  startElsewhere?(sessionId: string, workflow: { id: string; factory: string; project: string; name: string }, text: string, options?: Record<string, unknown>): Promise<{ run: string; computer: string }>;
}

export interface WorkflowTools {
  workflowList(): Promise<ToolResult>;
  workflowRead(args: { workflow: string }): Promise<ToolResult>;
  workflowPropose(args: { workflow?: string; definition: string; why?: string; factory?: string }): Promise<ToolResult>;
  workflowStart(args: { workflow: string; text?: string; options?: Record<string, unknown> }): Promise<ToolResult>;
  stageReport(args: { outcome: string; to?: string; headline: string; summary: string; evidence?: string[]; values?: Record<string, unknown>; card?: Record<string, unknown> }): Promise<ToolResult>;
}

export function workflowTools(sessionId: string, deps: WorkflowToolDeps): WorkflowTools {
  return {
    workflowList: () => answer(async () => {
      const view = await deps.service.view();
      return workflowListText(view.workflows, view.runs, deps.service.computers());
    }),
    workflowRead: (args) => answer(async () => workflowReadText(await deps.service.named(args.workflow), (await deps.service.view()).runs, deps.service.computers())),
    workflowPropose: (args) => answer(async () => {
      const current = args.workflow?.trim() ? await deps.service.named(args.workflow) : null;
      if (current?.id === PR_WORKFLOW_ID) throw new Refused(BUILT_IN_REFUSAL);
      // Checked before any card: a definition that does not parse is refused with the place and the reason.
      const def = await deps.service.parse(args.definition, undefined, current?.id ?? null, true);
      const text = shownWorkflowText(def, deps.service.computers());
      if (current && deps.service.unchanged(current.def, def)) throw new Refused(`That is version ${current.version} of ${current.def.name} as it is: nothing changed.`);
      const taken = (await deps.service.view()).workflows.find((f) => f.id !== current?.id && f.def.name.toLowerCase() === def.name.toLowerCase());
      if (taken) throw new Refused(`There is already a workflow called "${taken.def.name}". Name this one differently, or name that workflow to change it.`);
      const factory = args.factory?.trim() && deps.factoryNamed ? await deps.factoryNamed(args.factory) : undefined;
      const proposal: WorkflowProposal = { workflowId: current?.id ?? null, ...(factory ? { factory } : {}), name: def.name, text, on: def.on, base: current?.version ?? null, version: (current?.version ?? 0) + 1, why: (args.why ?? '').trim().slice(0, WHY_MAX) };
      const diff = current ? await instructionsDiff(shownWorkflowText(current.def, deps.service.computers()), text, current.version, proposal.version) : '';
      const shown = await deps.suggest(sessionId, { kind: WORKFLOW_PROPOSAL_KIND, proposal, ...(diff ? { diff } : {}) });
      if (shown.isError) throw new Refused(shown.text);
      return shown.text === SHOWN_TEXT ? `Proposed ${current ? `version ${proposal.version} of ${proposal.name}` : `the workflow ${proposal.name}`}: the user saves it or not on a card. ${SHOWN_TEXT}` : shown.text;
    }),
    workflowStart: (args) => answer(async () => {
      const f = await deps.service.named(args.workflow);
      if (f.id === PR_WORKFLOW_ID) throw new Refused('The pull request workflow starts from a session\'s pull request, on its card above the message box, not with workflow_start.');
      const sessions = Object.values(f.def.stages).filter(isSessionStage).length;
      // The answers are checked before the user is asked: a wrong one is refused naming the option.
      const given = checkAnswers(f.def.options ?? [], args.options ?? {}, 'The options', true);
      if (!given.ok) throw new Refused(`${given.problem} No run was started and nothing was sent: correct it and call workflow_start again.`);
      const answered = (f.def.options ?? []).filter((o) => o.id in (args.options ?? {})).map((o) => `  ${o.label}: ${answerWords(o, given.answers[o.id])}`);
      const lines = [`• ${f.def.name}, version ${f.version}: ${Object.keys(f.def.stages).length} stages, ${sessions} of them sessions at this session's delegation depth`, ...(args.text ? [`  ${args.text.slice(0, 500)}`] : []), ...answered];
      if (!(await deps.approve(sessionId, `Start a run of ${f.def.name}`, lines))) return 'The user did not start it. Do not start it again unless they ask.';
      if (deps.startElsewhere && !deps.runner.canRunHere(f.def.on)) {
        const away = await deps.startElsewhere(sessionId, { id: f.id, factory: f.factory, project: f.def.project, name: f.def.name }, args.text ?? '', args.options);
        return `Started run ${away.run} of "${f.def.name}" (version ${f.version}) on ${away.computer}, a computer it runs on. You lead it as a run started here: its cards come to this conversation, and you are told when the run finishes or stops. Do not do its stages' work yourself.${runLinkLine({ id: away.run, workflow: { id: f.id, name: f.def.name } })}`;
      }
      const run = await deps.runner.start(f.id, sessionId, args.text ?? '', args.options);
      await deps.started?.(sessionId, run).catch((error: unknown) => console.error('[kestrel] could not record the run as an arrival', run.id, error));
      const waits = run.startWait ? ' It waits for the user to answer its options on a card before its first stage.' : '';
      return `Started run ${run.id} of "${f.def.name}" (version ${f.version}).${waits} Its stage sessions share your delegation depth. You are told when the run finishes or stops. Do not do its stages' work yourself.${runLinkLine(run)}`;
    }),
    stageReport: (args) => answer(() => deps.runner.report(sessionId, args)),
  };
}
