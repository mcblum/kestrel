// What a factory draft (shared/factory-draft.ts) is checked against, and what applying it makes: one pure function,
// `draftPlan`, which `factory_draft` calls to refuse a draft with the reason before it is accepted, and the approval
// calls again against the account as it is then (factories/drafts.ts), so a draft that no longer applies is said plainly.
// Every refusal is the existing check's own words: the factory book's (`factoryProblem`), the agents' book's
// (`roleProblem`, `agentDefinitionProblem`, `instructionsProblem`), the workflow format's (`parseWorkflow`) and the
// inputs' (`factoryInputProblem`), each prefixed with the part it is about. Pure and browser-safe.
import { artifactKeyProblem, artifactKind, artifactMediaType, artifactNameKey, artifactNameProblem } from '@kestrel/agent-contract/artifacts';
import { factoryProblem, MAX_FACTORIES, NO_FOREMAN, type AccountFactory, type FactoryChange } from '@kestrel/agent-contract/factories';
import { agentDefinitionProblem, instructionsProblem, roleProblem, startingRunner, type AccountAgent, type AgentDefinition } from '@kestrel/agent-contract/factories';
import { cleanInput, factoryInputProblem, type FactoryInput, type InputContext, type InputPin } from '@kestrel/agent-contract/factories';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { roleNamed, type RoleDef } from '@kestrel/agent-contract/core';
import type { AccountComputers } from '@kestrel/agent-contract/computers';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/workflows';
import type { Field } from '@kestrel/agent-contract/workflows';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import { draftIsEmpty, type FactoryDraft } from '@kestrel/agent-contract/factories';
import { CARD_TEMPLATES_MAX, parseTemplates, type CardTemplate } from '@kestrel/agent-contract/factories';

/** The account as a draft is checked against. */
export interface DraftWorld {
  /** The factories of the user's (The Nest not among them). */
  factories: readonly AccountFactory[];
  /** Every role, the built-in ones and those the user added. */
  roles: readonly RoleDef[];
  agents: readonly AccountAgent[];
  /** Every workflow of the account's book, with its factory, and the built-in workflows' names (never twinned). */
  workflows: readonly { id: string; name: string; factory: string; project: string; options?: readonly Field[]; on?: readonly string[] }[];
  /** The account's computers, which a workflow's `on` names. */
  computers?: AccountComputers;
  builtInNames: readonly string[];
  /** The inputs of the factory being changed. */
  inputs: readonly FactoryInput[];
  /** The card templates of the factory being changed, by id. */
  cards?: Readonly<Record<string, CardTemplate>>;
  /** The repository keys a factory may name: this computer's projects'. */
  known: readonly string[];
  who: Pick<WhoDoesWhat, 'presets' | 'roles'>;
  /** The account's channels, which a notify stage names. */
  channels?: readonly { name: string; kind: string }[];
}

/** Where a new part's id comes from: real ids when applying, stand-ins when checking. */
export interface DraftIds {
  factory(): string;
  role(): string;
  agent(): string;
  workflow(): string;
  input(): string;
}

/** Stand-in ids, for a check: never stored. */
export function standInIds(): DraftIds {
  let n = 0;
  const next = (what: string) => () => `draft-${what}-${++n}`;
  return { factory: next('factory'), role: next('role'), agent: next('agent'), workflow: next('workflow'), input: () => `draft${String(++n).padStart(4, '0')}` };
}

export interface DraftHook {
  name: string;
  pin: InputPin | null;
  collect?: string;
  signature: string | null;
  dedupe: string | null;
}

/** What applying a draft writes, every id decided: the factories', agents' and workflows' books in one transaction, then the addresses. */
export interface DraftPlan {
  factoryId: string;
  isNew: boolean;
  factory: FactoryChange;
  roles: { id: string; role: Pick<RoleDef, 'name' | 'kind' | 'about'> }[];
  agents: { id: string; isNew: boolean; def: AgentDefinition; text: string }[];
  removeAgents: string[];
  workflows: { id: string; isNew: boolean; def: Workflow }[];
  removeWorkflows: string[];
  inputs: FactoryInput[];
  removeInputs: string[];
  /** Card templates saved in its library (each checked), and the ids taken out. */
  cards: Record<string, CardTemplate>;
  removeCards: string[];
  /** Incoming addresses, made after the books are written, each answered once. */
  hooks: DraftHook[];
  /** Scripts saved as the factory's artifacts, held and current, in the same transaction (kestrel-artifacts.md, section 8). */
  artifacts: { name: string; content: string; description?: string }[];
}

class Refusal extends Error {}
const refuse = (what: string): never => {
  throw new Refusal(what);
};
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const listed = (names: readonly string[]): string => names.slice(0, 20).join(', ') || 'none';

function factoryPart(draft: FactoryDraft, target: AccountFactory | null, world: DraftWorld, ids: DraftIds): { id: string; change: FactoryChange; projects: string[]; name: string } {
  const d = draft.factory;
  if (!target) {
    if (world.factories.length >= MAX_FACTORIES) refuse(`There can be at most ${MAX_FACTORIES} factories.`);
    const change: FactoryChange & { name: string } = {
      name: d.name ?? '',
      purpose: d.purpose ?? '',
      projects: [...new Set(d.projects ?? [])].sort(),
      context: d.context ?? '',
      foreman: { ...NO_FOREMAN, instructions: d.foremanInstructions ?? '' },
      ...(d.foremanAsks ? { settings: { foremanAsks: d.foremanAsks } } : {}),
    };
    const problem = factoryProblem(change, true, world.known);
    if (problem) refuse(`The factory: ${problem}`);
    const twin = world.factories.find((f) => same(f.name, change.name));
    if (twin) refuse(`The factory: there is already a factory called "${twin.name}". Name this one differently, or change that one.`);
    return { id: ids.factory(), change, projects: change.projects!, name: change.name };
  }
  const change: FactoryChange = {
    ...(d.name !== undefined ? { name: d.name } : {}),
    ...(d.purpose !== undefined ? { purpose: d.purpose } : {}),
    ...(d.projects !== undefined ? { projects: [...new Set(d.projects)].sort() } : {}),
    ...(d.context !== undefined ? { context: d.context } : {}),
    ...(d.foremanInstructions !== undefined ? { foreman: { ...target.foreman, instructions: d.foremanInstructions } } : {}),
    ...(d.foremanAsks !== undefined ? { settings: { foremanAsks: d.foremanAsks } } : {}),
  };
  // A project already in it stays allowed when this computer does not have it (another computer's project).
  const problem = factoryProblem(change, false, [...world.known, ...target.projects]);
  if (problem) refuse(`The factory: ${problem}`);
  const twin = change.name ? world.factories.find((f) => f.id !== target.id && same(f.name, change.name!)) : undefined;
  if (twin) refuse(`The factory: there is already a factory called "${twin.name}". Give it another name.`);
  return { id: target.id, change, projects: change.projects ?? target.projects, name: change.name ?? target.name };
}

function rolesPart(draft: FactoryDraft, world: DraftWorld, ids: DraftIds): { roles: RoleDef[]; added: DraftPlan['roles'] } {
  const roles = [...world.roles];
  const added: DraftPlan['roles'] = [];
  for (const r of draft.roles) {
    const problem = roleProblem(r, roles);
    if (problem) refuse(`Role "${r.name}": ${problem}`);
    if (holdsKey(r.about)) refuse(`Role "${r.name}": what it is for looks like it holds a secret. Say it without the value.`);
    const id = ids.role();
    roles.push({ id, name: r.name, kind: r.kind, about: r.about });
    added.push({ id, role: { name: r.name, kind: r.kind, about: r.about } });
  }
  return { roles, added };
}

/** The factory's own parts by name, refused when a name to remove is not one of them. */
function removals(given: readonly string[], have: readonly { id: string; name: string }[], what: string, factory: string): string[] {
  return given.map((name) => have.find((x) => same(x.name, name))?.id ?? refuse(`Remove ${what} "${name}": it is not ${what} of ${factory}. Its ${what}s are: ${listed(have.map((x) => x.name))}.`));
}

function agentsPart(draft: FactoryDraft, target: AccountFactory | null, world: DraftWorld, ids: DraftIds, home: { id: string; name: string; projects: string[] }, roles: readonly RoleDef[]): { agents: DraftPlan['agents']; removed: string[] } {
  const mine = target ? world.agents.filter((a) => a.def.factory === target.id) : [];
  const removed = removals(draft.remove.agents, mine.map((a) => ({ id: a.id, name: a.def.name })), 'agent', home.name);
  const out: DraftPlan['agents'] = [];
  for (const a of draft.agents) {
    const at = `Agent "${a.name}"`;
    const role = roleNamed(a.role, roles) ?? refuse(`${at}: there is no role "${a.role}". The roles are ${listed(roles.map((r) => r.name))}; add one in roles to use a new one.`);
    if (a.scope !== 'all' && !home.projects.includes(a.scope)) refuse(`${at}: ${a.scope} is not a project of the factory. Scope it to the whole factory ("all") or to one of ${listed(home.projects)}.`);
    if (out.some((o) => same(o.def.name, a.name))) refuse(`${at}: the draft names it twice.`);
    const existing = mine.find((m) => same(m.def.name, a.name) && !removed.includes(m.id));
    if (!existing) {
      const twin = world.agents.find((x) => same(x.def.name, a.name) && !removed.includes(x.id));
      if (twin) refuse(`${at}: there is already an agent called "${twin.def.name}" in another factory. Give this one another name.`);
    }
    const runner = existing?.def.runner ?? startingRunner(world.who, role) ?? refuse(`${at}: a new agent runs on a model preset, and there is none. The person adds one in Settings → Model presets first; say so.`);
    const def: AgentDefinition = existing
      ? { ...existing.def, name: a.name, role: role.id, scope: a.scope }
      : { name: a.name, role: role.id, factory: home.id, scope: a.scope, runner, fallbacks: [], servers: [], done: '', run: role.kind === 'verify' ? { command: '', ready: '', url: '' } : null };
    const problem = agentDefinitionProblem(def, roles) ?? instructionsProblem(a.instructions);
    if (problem) refuse(`${at}: ${problem}`);
    if (holdsKey(a.instructions)) refuse(`${at}: its instructions look like they hold a secret (a key or a token). Say where the secret is kept instead.`);
    out.push({ id: existing?.id ?? ids.agent(), isNew: !existing, def, text: a.instructions });
  }
  return { agents: out, removed };
}

/** The library after the draft: its own templates checked, the removed ones gone, within the bound. */
function cardsPart(draft: FactoryDraft, target: AccountFactory | null, world: DraftWorld): { cards: Record<string, CardTemplate>; removed: string[]; library: Record<string, CardTemplate> } {
  const have = target ? { ...(world.cards ?? {}) } : {};
  const removed = draft.remove.cards ?? [];
  if (!target && removed.length) refuse('A new factory has no card templates to remove: leave remove_cards out.');
  for (const id of removed) if (!have[id]) refuse(`Remove card "${id}": the factory has no card template "${id}". Its templates are: ${listed(Object.keys(have))}.`);
  const read = parseTemplates(draft.cards ?? {}, 'cards');
  if (!read.ok) return refuse(`Card templates: ${read.problem}`);
  for (const [id, template] of Object.entries(read.value)) {
    if (removed.includes(id)) refuse(`Card "${id}": the draft both saves and removes it.`);
    if (holdsKey(JSON.stringify(template))) refuse(`Card "${id}": it looks like it holds a secret (a key or a token). Templates are shared with every computer of the account.`);
  }
  const library = { ...Object.fromEntries(Object.entries(have).filter(([id]) => !removed.includes(id))), ...read.value };
  if (Object.keys(library).length > CARD_TEMPLATES_MAX) refuse(`Card templates: a factory holds at most ${CARD_TEMPLATES_MAX}; this draft leaves it with ${Object.keys(library).length}.`);
  return { cards: read.value, removed, library };
}

function workflowsPart(draft: FactoryDraft, target: AccountFactory | null, world: DraftWorld, ids: DraftIds, home: { id: string; name: string; projects: string[] }, roles: readonly RoleDef[], agents: DraftPlan['agents'], removedAgents: readonly string[], library: Readonly<Record<string, CardTemplate>>): { workflows: DraftPlan['workflows']; removed: string[] } {
  const mine = target ? world.workflows.filter((w) => w.factory === target.id) : [];
  const removed = removals(draft.remove.workflows, mine, 'workflow', home.name);
  const known = {
    roles,
    agents: [...world.agents.filter((a) => !removedAgents.includes(a.id) && !agents.some((d) => d.id === a.id)).map((a) => ({ id: a.id, name: a.def.name, role: a.def.role })), ...agents.map((a) => ({ id: a.id, name: a.def.name, role: a.def.role }))],
    // A request stage names another factory of the user's (section 15, "A request to another factory").
    factories: world.factories.filter((f) => f.id !== home.id).map((f) => ({ id: f.id, name: f.name, projects: f.projects })),
    home: { id: home.id, name: home.name },
    ...(Object.keys(library).length > 0 ? { cards: library } : {}),
    // A stage's "Runs on" names one of Who does what's presets.
    presets: world.who.presets.map((p) => ({ id: p.id, name: p.name })),
    ...(world.channels ? { channels: world.channels } : {}),
    ...(world.computers ? { computers: world.computers } : {}),
  };
  const out: DraftPlan['workflows'] = [];
  for (const w of draft.workflows) {
    const at = `Workflow "${w.name}"`;
    const parsed = parseWorkflow(w.text, { ...known, proposed: true, keptComputers: mine.find((m) => same(m.name, w.name))?.on ?? [] });
    if (!parsed.ok) return refuse(`${at}: ${parsed.problem}`);
    const def = parsed.workflow;
    if (def.project !== 'all' && !home.projects.includes(def.project)) refuse(`${at}: ${def.project} is not a project of the factory. Leave "project" out to work in every project of it, or name one of ${listed(home.projects)}.`);
    if (out.some((o) => same(o.def.name, def.name))) refuse(`${at}: the draft names it twice.`);
    const existing = mine.find((m) => same(m.name, def.name) && !removed.includes(m.id));
    if (!existing) {
      const twin = [...world.workflows.filter((x) => !removed.includes(x.id)).map((x) => x.name), ...world.builtInNames].find((n) => same(n, def.name));
      if (twin) refuse(`${at}: there is already a workflow called "${twin}". Give this one another name.`);
    }
    out.push({ id: existing?.id ?? ids.workflow(), isNew: !existing, def });
  }
  return { workflows: out, removed };
}

/** An agent or workflow staying in the factory that works in a project the draft takes out. */
function strandedProblem(target: AccountFactory | null, world: DraftWorld, projects: readonly string[], agents: DraftPlan['agents'], removedAgents: readonly string[], workflows: DraftPlan['workflows'], removedWorkflows: readonly string[]): void {
  if (!target) return;
  const out = [
    ...world.agents.filter((a) => a.def.factory === target.id && !removedAgents.includes(a.id) && !agents.some((d) => d.id === a.id) && a.def.scope !== 'all' && !projects.includes(a.def.scope)).map((a) => `the agent "${a.def.name}" (${a.def.scope})`),
    ...world.workflows.filter((w) => w.factory === target.id && !removedWorkflows.includes(w.id) && !workflows.some((d) => d.id === w.id) && w.project !== 'all' && !projects.includes(w.project)).map((w) => `the workflow "${w.name}" (${w.project})`),
  ];
  if (out.length) refuse(`The factory: that takes a project out that ${out.join(', ')} ${out.length === 1 ? 'works' : 'work'} in. Change or remove ${out.length === 1 ? 'it' : 'them'} in the draft too.`);
}

function inputsPart(draft: FactoryDraft, target: AccountFactory | null, world: DraftWorld, ids: DraftIds, home: { id: string; name: string; projects: string[] }, workflows: DraftPlan['workflows'], removedWorkflows: readonly string[], now: number): { inputs: FactoryInput[]; removed: string[]; hooks: DraftHook[] } {
  const mine = target ? world.inputs : [];
  const removed = removals(draft.remove.inputs, mine, 'input', home.name);
  for (const id of removed) if (mine.find((i) => i.id === id)?.spec.kind === 'hook') refuse(`Remove input "${mine.find((i) => i.id === id)!.name}": it is an incoming address, which is removed on the factory's Context & inputs page, where Kestrel Connect is told too.`);
  const every = [
    ...world.workflows.filter((w) => !removedWorkflows.includes(w.id) && !workflows.some((d) => d.id === w.id)).map((w) => ({ id: w.id, name: w.name, factory: w.factory, project: w.project, ...(w.options ? { options: w.options } : {}) })),
    ...workflows.map((w) => ({ id: w.id, name: w.def.name, factory: home.id, project: w.def.project, ...(w.def.options ? { options: w.def.options } : {}) })),
  ];
  const inputs: FactoryInput[] = [];
  const hooks: DraftHook[] = [];
  let others: { id: string; name: string }[] = mine.filter((i) => !removed.includes(i.id)).map((i) => ({ id: i.id, name: i.name }));
  for (const d of draft.inputs) {
    const at = `Input "${d.name}"`;
    const existing = mine.find((i) => same(i.name, d.name) && !removed.includes(i.id));
    if (existing?.spec.kind === 'hook' || (existing && d.spec.kind === 'hook')) refuse(`${at}: an incoming address is changed on the factory's Context & inputs page. Give this input another name.`);
    if (inputs.some((i) => same(i.name, d.name)) || hooks.some((h) => same(h.name, d.name))) refuse(`${at}: the draft names it twice.`);
    const ctx: InputContext = { factory: { id: home.id, name: home.name, projects: home.projects }, others, workflows: every };
    const raw = { name: d.name, on: true, pin: d.pin, collect: d.collect, spec: d.spec };
    const problem = factoryInputProblem(raw, ctx, existing?.id ?? null);
    if (problem) refuse(`${at}: ${problem}`);
    if (d.spec.kind === 'hook') {
      const w = d.pin ? every.find((x) => same(x.name, d.pin!.workflow) || x.id === d.pin!.workflow) : undefined;
      hooks.push({ name: d.name, pin: w ? { workflow: w.id, project: d.pin!.project } : null, ...(d.collect ? { collect: d.collect } : {}), signature: (d.spec.signature as string | null) ?? null, dedupe: (d.spec.dedupe as string | null) ?? null });
    } else {
      const input = cleanInput(raw, { id: existing?.id ?? ids.input(), factory: home.id, at: existing?.at ?? now }, every);
      inputs.push(input);
      others = [...others.filter((o) => o.id !== input.id), { id: input.id, name: input.name }];
    }
  }
  return { inputs, removed, hooks };
}

/**
 * What applying the draft to `target` (null: a new factory) writes, or why it cannot: the first problem, with the part it
 * is about. `ids` are stand-ins for a check (`standInIds`) and real ones when applying.
 */
export function draftPlan(draft: FactoryDraft, target: AccountFactory | null, world: DraftWorld, ids: DraftIds, now: number): { ok: true; plan: DraftPlan } | { ok: false; problem: string } {
  try {
    if (draftIsEmpty(draft)) refuse('The draft changes nothing. Give what the factory has, or what changes.');
    if (holdsKey(draft.title) || holdsKey(draft.leftOut)) refuse('The title or left_out looks like it holds a secret (a key or a token). Say it without the value.');
    if (!target && (draft.remove.agents.length || draft.remove.workflows.length || draft.remove.inputs.length)) refuse('A new factory has nothing to remove: leave remove_agents, remove_workflows and remove_inputs out.');
    const f = factoryPart(draft, target, world, ids);
    const home = { id: f.id, name: f.name, projects: f.projects };
    const { roles, added } = rolesPart(draft, world, ids);
    const agents = agentsPart(draft, target, world, ids, home, roles);
    const cards = cardsPart(draft, target, world);
    const workflows = workflowsPart(draft, target, world, ids, home, roles, agents.agents, agents.removed, cards.library);
    strandedProblem(target, world, f.projects, agents.agents, agents.removed, workflows.workflows, workflows.removed);
    const inputs = inputsPart(draft, target, world, ids, home, workflows.workflows, workflows.removed, now);
    const artifacts = artifactsPart(draft);
    return {
      ok: true,
      plan: { factoryId: f.id, isNew: !target, factory: f.change, roles: added, agents: agents.agents, removeAgents: agents.removed, workflows: workflows.workflows, removeWorkflows: workflows.removed, inputs: inputs.inputs, removeInputs: inputs.removed, cards: cards.cards, removeCards: cards.removed, hooks: inputs.hooks, artifacts },
    };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, problem: error.message };
    throw error;
  }
}

/** The draft's scripts, each checked as a save is: its name, and no key in its text (Secrets go in Kestrel Vault). */
function artifactsPart(draft: FactoryDraft): DraftPlan['artifacts'] {
  const seen = new Set<string>();
  return (draft.artifacts ?? []).map((a) => {
    const problem = artifactNameProblem(a.name);
    if (problem) refuse(`The artifact "${a.name}": ${problem}`);
    const key = artifactNameKey(a.name);
    if (seen.has(key)) refuse(`The artifact "${a.name}" is in the draft twice.`);
    seen.add(key);
    const bytes = new TextEncoder().encode(a.content);
    const keyProblem = artifactKeyProblem(artifactKind(a.name, artifactMediaType(a.name, bytes)), bytes);
    if (keyProblem) refuse(`The artifact "${a.name}": ${keyProblem}`);
    return { name: a.name.trim(), content: a.content, ...(a.description ? { description: a.description } : {}) };
  });
}

/** Why the draft cannot be accepted or applied now, or null. */
export const draftProblem = (draft: FactoryDraft, target: AccountFactory | null, world: DraftWorld, now: number): string | null => {
  const p = draftPlan(draft, target, world, standInIds(), now);
  return p.ok ? null : p.problem;
};
