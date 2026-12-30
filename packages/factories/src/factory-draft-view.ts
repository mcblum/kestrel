// What the review page shows of a factory draft (shared/factory-draft.ts; design/new-factory, "review" and
// "change-review"): each workflow's stages in order with who does each, and for a change, what it adds, changes and
// removes, section by section. One rule for the page and its tests. Pure and browser-safe.
import { roleNamed, type RoleDef } from '@kestrel/agent-contract/core';
import { fieldScopeOf, parseWorkflow, type StageDoes } from '@kestrel/agent-contract/workflows';
import type { FactoryDraft } from '@kestrel/agent-contract/factories';
import { factLines, stageFacts } from './workflow-stage-facts.ts';

export interface DraftStageRow {
  id: string;
  name: string;
  /** Who or what does it, in words: a role's or agent's name, "Command", or "You decide". */
  who: string;
  gate: boolean;
  /** What the stage is told, or for a command, the command. */
  text: string;
  /** What it hands over and a command's environment, a line each. */
  facts: string[];
  ways: { to: string; when: string }[];
}

export interface DraftWorkflowView {
  name: string;
  /** "Every project", or the project's repository key. */
  project: string;
  stages: DraftStageRow[];
  /** Why it could not be read (it was checked when handed over, so only against roles that are gone since). */
  problem: string | null;
}

const whoOf = (does: StageDoes, roles: readonly RoleDef[], agents: readonly { id: string; name: string }[]): string => {
  if ('role' in does) return roleNamed(does.role, roles)?.name ?? does.role;
  if ('agent' in does) return agents.find((a) => a.id === does.agent || a.name === does.agent)?.name ?? does.agent;
  if ('command' in does) return 'Command';
  if ('gate' in does) return 'You decide';
  if ('workflow' in does) return `Workflow: ${does.workflow}`;
  if ('factory' in does) return `Factory: ${does.factory}`;
  return 'Action';
};

/** A workflow of a draft, its stages in their written order, roles and agents named as the draft and the account name them. */
export function draftWorkflowView(text: string, roles: readonly RoleDef[], draft: Pick<FactoryDraft, 'roles' | 'agents'>, agents: readonly { id: string; name: string }[] = []): DraftWorkflowView {
  const every = [...roles, ...draft.roles.map((r) => ({ id: r.name, name: r.name, kind: r.kind, about: r.about }))];
  const named = [...agents, ...draft.agents.map((a) => ({ id: a.name, name: a.name }))];
  const parsed = parseWorkflow(text, { roles: every, agents: named, lenient: true });
  if (!parsed.ok) {
    let name = 'Workflow';
    try {
      name = String((JSON.parse(text) as { name?: unknown }).name ?? name);
    } catch { /* the name stays */ }
    return { name, project: 'Every project', stages: [], problem: parsed.problem };
  }
  const w = parsed.workflow;
  const scope = fieldScopeOf(w);
  return {
    name: w.name,
    project: w.project === 'all' ? 'Every project' : w.project,
    stages: Object.entries(w.stages).map(([id, s]) => [id, s, stageFacts(w, id, scope)] as const).map(([id, s, facts]) => ({
      id, name: s.name, who: whoOf(s.does, every, named), gate: 'gate' in s.does, text: 'command' in s.does ? s.does.command : s.prompt,
      facts: factLines(facts),
      ways: s.to.map((way, i) => ({
        to: way.stage === 'end' ? 'Finish' : w.stages[way.stage]?.name ?? way.stage,
        when: [way.when || way.on || '', facts.ways[i] && `(${facts.ways[i]!.replace(/^O/, 'o')})`].filter(Boolean).join(' '),
      })),
    })),
    problem: null,
  };
}

export type DraftChangeArea = 'Factory' | 'Projects' | 'Roles' | 'Agents' | 'Workflows' | 'Inputs' | 'Foreman';
export interface DraftChange {
  area: DraftChangeArea;
  op: 'Add' | 'Change' | 'Remove';
  item: string;
  /** What it is, in a line; for a changed text field, null with `current` and `proposed`. */
  detail: string | null;
  current?: string;
  proposed?: string;
}

/** What the factory is now, as far as a change's review needs it. */
export interface DraftTarget {
  name: string;
  purpose: string;
  projects: readonly string[];
  context: string;
  foremanInstructions: string;
  agents: readonly string[];
  workflows: readonly string[];
  inputs: readonly string[];
}

const has = (names: readonly string[], name: string): boolean => names.some((n) => n.trim().toLowerCase() === name.trim().toLowerCase());

/** A change's review, section by section: what it adds, changes and removes. `projectName` names a repository key. */
export function draftChanges(draft: FactoryDraft, target: DraftTarget, projectName: (key: string) => string = (k) => k): DraftChange[] {
  const out: DraftChange[] = [];
  const f = draft.factory;
  const text = (area: DraftChangeArea, item: string, current: string, proposed: string | undefined) => {
    if (proposed !== undefined && proposed.trim() !== current.trim()) out.push({ area, op: current.trim() ? 'Change' : 'Add', item, detail: null, current, proposed });
  };
  text('Factory', 'Name', target.name, f.name);
  text('Factory', 'What it covers', target.purpose, f.purpose);
  if (f.projects) {
    for (const key of f.projects.filter((k) => !target.projects.includes(k))) out.push({ area: 'Projects', op: 'Add', item: projectName(key), detail: key });
    for (const key of target.projects.filter((k) => !f.projects!.includes(k))) out.push({ area: 'Projects', op: 'Remove', item: projectName(key), detail: key });
  }
  text('Factory', 'Context', target.context, f.context);
  text('Foreman', 'Routing instructions', target.foremanInstructions, f.foremanInstructions);
  for (const r of draft.roles) out.push({ area: 'Roles', op: 'Add', item: r.name, detail: `${r.kind}${r.about ? ` · ${r.about}` : ''}` });
  for (const a of draft.agents) out.push({ area: 'Agents', op: has(target.agents, a.name) ? 'Change' : 'Add', item: a.name, detail: `${a.role} · ${a.scope === 'all' ? 'every project' : projectName(a.scope)}${a.instructions ? ` · ${a.instructions}` : ''}` });
  for (const name of draft.remove.agents) out.push({ area: 'Agents', op: 'Remove', item: name, detail: null });
  for (const w of draft.workflows) out.push({ area: 'Workflows', op: has(target.workflows, w.name) ? 'Change' : 'Add', item: w.name, detail: null });
  for (const name of draft.remove.workflows) out.push({ area: 'Workflows', op: 'Remove', item: name, detail: null });
  for (const i of draft.inputs) out.push({ area: 'Inputs', op: has(target.inputs, i.name) ? 'Change' : 'Add', item: i.name, detail: inputLine(i.spec, i.pin, i.collect) });
  for (const name of draft.remove.inputs) out.push({ area: 'Inputs', op: 'Remove', item: name, detail: null });
  return out;
}

/** An input of a draft in a line. */
export function inputLine(spec: FactoryDraft['inputs'][number]['spec'], pin: FactoryDraft['inputs'][number]['pin'], collect?: string): string {
  const what = spec.kind === 'schedule' ? `On a schedule (${String((spec.schedule as { rule?: unknown } | undefined)?.rule ?? '')})`
    : spec.kind === 'ticket' ? `Tickets${spec.label ? ` labelled ${String(spec.label)}` : ''}${spec.assigned ? ' assigned to you' : ''}`
      : spec.kind === 'pull-request' ? 'Reviews you are asked for'
        : 'An incoming address, made when you approve and shown once';
  return `${what}${collect ? ` → collects into ${collect}` : pin ? ` → ${pin.workflow}` : ' → the foreman routes it'}`;
}
