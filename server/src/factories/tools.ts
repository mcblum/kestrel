// The factory tools, one implementation for Claude, Codex and OpenCode (the definitions are agents/claude/tools.ts):
// `factory_list`, `factory_read` and `factory_propose` (a card that never blocks; the `factory-change` kind below, whose
// answers are Save and Not now, with no "always"). Every refusal is a tool error with its reason, given before any card:
// The Nest, an unknown factory or project, a likely secret, or text over its bound.
import { Refused } from '@kestrel/agent-contract/core';
import { FACTORY_PROPOSAL_KIND, factoryProblem, NEST_ID, NEST_REFUSAL, type FactoryChange } from '@kestrel/agent-contract/factories';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';
import type { FactoryProposeArgs, ToolResult } from '@kestrel/agent-contract';
import { runLink } from '../workflows/run-link.ts';
import type { FactoriesService } from './service.ts';
import type { FactorySummary, FactoryWhole } from '@kestrel/factories';

export { FACTORY_PROPOSAL_KIND };

const WHY_MAX = 500;

const answer = async (work: () => Promise<string>): Promise<ToolResult> => {
  try {
    return { text: await work() };
  } catch (error) {
    return { isError: true, text: error instanceof Error ? error.message : String(error) };
  }
};

/** `factory_list`: one line per factory, The Nest last. */
export function factoryListText(factories: readonly FactorySummary[]): string {
  const lines = factories.map((f) => {
    if (f.builtIn) return `- ${f.name} (id ${f.id}): built into Kestrel; it holds the built-in workflows (the pull request workflow), which every session can use in any project. It cannot be changed.`;
    const defaults = f.defaultFor.length ? `; the default factory of ${f.defaultFor.join(', ')}` : '';
    const runs = f.runs.underWay ? `; ${f.runs.underWay} run${f.runs.underWay === 1 ? '' : 's'} under way${f.runs.waiting ? `, ${f.runs.waiting} waiting on the user` : ''}` : '';
    return `- ${f.name} (id ${f.id}, version ${f.version})${f.purpose ? `: ${f.purpose.replace(/\s+/g, ' ').slice(0, 200).replace(/[.\s]+$/, '')}` : ''}. Projects: ${f.projects.join(', ') || 'none yet'}${defaults}; ${f.agents} agent${f.agents === 1 ? '' : 's'}, ${f.workflows} workflow${f.workflows === 1 ? '' : 's'}${runs}.`;
  });
  return factories.some((f) => !f.builtIn) ? lines.join('\n') : [...lines, 'The account has no factories of its own yet. factory_propose proposes one.'].join('\n');
}

/** `factory_read`: one factory whole, as JSON. */
/** What the foreman is and did (factories/foreman.ts `said`): who runs it, first choice first, and its last decision. */
export interface ForemanSaid {
  runner: string;
  last: string | null;
}

export function factoryReadText(f: FactoryWhole, said: ForemanSaid | null = null): string {
  return JSON.stringify({
    id: f.id,
    name: f.name,
    ...(f.builtIn ? { builtIn: true } : {}),
    purpose: f.purpose,
    version: f.version,
    earlierVersions: f.versions.map((v) => v.version),
    context: f.context,
    files: f.files.map((file) => file.name),
    foreman: { instructions: f.foreman.instructions, asks: f.settings.foremanAsks === 'always' ? 'before every start' : 'only when it cannot tell', runner: said?.runner ?? (f.foreman.runner ? ('preset' in f.foreman.runner ? f.foreman.runner.preset : `${f.foreman.runner.agent} ${f.foreman.runner.model}`) : 'the Orchestrate role\'s preset'), ...(said ? { lastDecided: said.last ?? 'nothing yet' } : {}) },
    projects: f.projectRows.map((p) => ({ repository: p.key, name: p.name ?? '(not on this computer)', default: p.isDefault, roles: p.roles.map((r) => ({ role: r.name, by: r.agent ? `${r.agent.name} (${r.from === 'project' ? 'this project\'s' : 'the factory\'s'})` : 'its preset in Who does what' })) })),
    agents: f.agentList.map((a) => ({ id: a.id, name: a.name, role: a.role, scope: a.scope === 'all' ? 'the whole factory' : a.scope })),
    workflows: f.workflowList.map((w) => ({ id: w.id, name: w.name, version: w.version, project: w.project === 'all' ? 'every project of the factory' : w.project })),
    runsUnderWay: f.runList.map((r) => ({ id: r.id, workflow: r.workflow, state: r.state, at: r.at, waitingOnUser: r.waiting, link: runLink({ id: r.id, workflow: { id: r.workflowId, name: r.workflow }, input: { title: r.title } }) })),
    // What comes in, as words (shared/factory-inputs.ts `inputWords`): never an address, its id or a secret.
    inputs: f.inputs.map((i) => i.words),
    // Its card templates (docs/designs/factory-cards.md): a workflow names one by id, a stage reports its slots.
    cards: (f.cardList ?? []).map((c) => ({ id: c.id, title: c.template.title, slots: Object.entries(c.template.slots).map(([slot, def]) => `${slot} (${def.kind}${def.required ? ', required' : ''}): ${def.label}`), ...(c.template.plan ? { plan: c.template.plan } : {}), ...(c.template.expires ? { expires: c.template.expires } : {}), usedBy: c.usedBy.map((u) => `${u.name}${u.current ? '' : ' (an older copy: saving it again takes this one)'}`) })),
    // What came in lately: where from, its first line and what was decided, never the rest of what arrived.
    recentArrivals: f.arrivalList.map((a) => ({ from: `${a.source.name}: ${a.source.label}`, firstLine: a.firstLine, at: new Date(a.at).toISOString(), decision: a.decision, ...(a.by ? { by: a.by } : {}), ...(a.routes.length ? { to: a.routes.map((r) => `${r.workflowName} in ${r.project}`) } : {}), ...(a.reason ? { reason: a.reason } : {}) })),
  });
}

// ---- factory_propose ------------------------------------------------------------------------------------------------

/** A checked proposal: what Save saves. */
export interface FactoryProposal {
  factoryId: string | null;
  name: string;
  change: FactoryChange;
  why: string;
}

/** The change as the card shows it: the exact definition, each part as it will be saved. */
const definitionText = (p: FactoryProposal): string => JSON.stringify(p.change, null, 2);

const BUTTON_SAVE = 'save';
const BUTTON_NOT_NOW = 'deny';

export function factoryProposalKind(deps: Pick<FactoriesService, 'create' | 'change'>): SuggestionKind {
  return {
    kind: FACTORY_PROPOSAL_KIND,
    kestrelOnly: true,
    dismiss: BUTTON_NOT_NOW,
    async propose(_ctx, payload): Promise<Proposal> {
      const p = payload.proposal as FactoryProposal;
      return {
        type: 'show',
        draft: {
          title: p.factoryId ? `Change the factory ${p.name}?` : `Make the factory ${p.name}?`,
          reason: [p.factoryId ? 'Only the parts shown change.' : 'A new factory.', p.why].filter(Boolean).join(' '),
          detail: definitionText(p),
          payload: { proposal: p },
          buttons: [{ id: BUTTON_NOT_NOW, label: 'Not now' }, { id: BUTTON_SAVE, label: 'Save', primary: true }],
        },
      };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      const p = suggestion.payload.proposal as FactoryProposal;
      if (button === BUTTON_NOT_NOW) return { state: 'dismissed', line: p.factoryId ? `Did not change the factory ${p.name}` : `Did not make the factory ${p.name}` };
      if (button !== BUTTON_SAVE) throw new Error(`A factory proposal has no button "${button}".`);
      if (p.factoryId) {
        const saved = await deps.change(p.factoryId, p.change);
        return { state: 'answered', line: `Changed the factory ${saved.name} (version ${saved.version})` };
      }
      const { id } = await deps.create(p.change);
      return { state: 'answered', line: `Made the factory ${p.name}`, payload: { factoryId: id } };
    },
  };
}

/** The tool's arguments as the book's change: only what was given. */
function changeOf(args: FactoryProposeArgs, current: FactorySummary | null): FactoryChange {
  const foreman = args.foreman_instructions !== undefined ? { foreman: { ...(current?.foreman ?? { runner: null, fallbacks: [] }), instructions: args.foreman_instructions } } : {};
  return {
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.purpose !== undefined ? { purpose: args.purpose } : {}),
    ...(args.projects !== undefined ? { projects: args.projects } : {}),
    ...(args.context !== undefined ? { context: args.context } : {}),
    ...foreman,
    ...(args.foreman_asks !== undefined ? { settings: { foremanAsks: args.foreman_asks } } : {}),
  };
}

export interface FactoryToolDeps {
  service: FactoriesService;
  /** The repository keys of the projects a factory may name: this computer's. */
  known(): Promise<string[]>;
  suggest(sessionId: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** Who the factory's foreman is and what it last decided (factories/foreman.ts `said`). */
  foremanSaid?(factory: string): Promise<ForemanSaid>;
}

export interface FactoryTools {
  factoryList(): Promise<ToolResult>;
  factoryRead(args: { factory: string }): Promise<ToolResult>;
  factoryPropose(args: FactoryProposeArgs): Promise<ToolResult>;
}

export function factoryTools(sessionId: string, deps: FactoryToolDeps): FactoryTools {
  return {
    factoryList: () => answer(async () => factoryListText((await deps.service.view()).factories)),
    factoryRead: (args) => answer(async () => {
      const { id } = await deps.service.named(args.factory);
      const said = id === NEST_ID || !deps.foremanSaid ? null : await deps.foremanSaid(id).catch(() => null);
      return factoryReadText(await deps.service.factory(id), said);
    }),
    factoryPropose: (args) => answer(async () => {
      const current = args.factory?.trim() ? await deps.service.named(args.factory) : null;
      if (current?.id === NEST_ID) throw new Refused(NEST_REFUSAL);
      const change = changeOf(args, current);
      if (current && Object.keys(change).length === 0) throw new Refused(`Say what changes of ${current.name}: its name, purpose, projects, context or foreman.`);
      // Checked before any card, as the save will check it: a project already in the factory stays allowed.
      const problem = factoryProblem(change, current === null, [...(await deps.known()), ...(current?.projects ?? [])]);
      if (problem) throw new Refused(problem);
      const name = (change.name ?? current?.name ?? '').trim();
      const view = await deps.service.view();
      const twin = change.name ? view.factories.find((f) => f.id !== current?.id && f.name.toLowerCase() === name.toLowerCase()) : undefined;
      if (twin) throw new Refused(`There is already a factory called "${twin.name}". Name this one differently, or name that factory to change it.`);
      const why = (args.why ?? '').trim();
      if (why.length > WHY_MAX) throw new Refused(`Say why in at most ${WHY_MAX} characters.`);
      if (holdsKey(why)) throw new Refused('What you said changed looks like it holds a secret (a key or a token). Say it without the value.');
      const proposal: FactoryProposal = { factoryId: current?.id ?? null, name, change, why };
      const shown = await deps.suggest(sessionId, { kind: FACTORY_PROPOSAL_KIND, proposal });
      if (shown.isError) throw new Refused(shown.text);
      return shown.text === SHOWN_TEXT ? `Proposed ${current ? `a change to the factory ${name}` : `the factory ${name}`}: the user saves it or not on a card. ${SHOWN_TEXT}` : shown.text;
    }),
  };
}
