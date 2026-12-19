// The factory tools (factories/tools.ts) and the factories' routes: what an agent reads, what it proposes and the card
// that saves it (Save or Not now, no "always"), each refusal given before any card, and the HTTP routes the page calls.
import { beforeEach, describe, expect, it } from 'vitest';
import { AgentsBook } from '../agent-book/book.ts';
import { AgentsService } from '../agent-book/service.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { NEST_REFUSAL } from '@kestrel/agent-contract/shared/account-factories';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import { WorkflowsBook } from '../workflows/book.ts';
import { Runs } from '../workflows/runs.ts';
import { WorkflowsService } from '../workflows/service.ts';
import { FactoriesBook } from './book.ts';
import { factoriesRoute } from './routes.ts';
import { FactoriesService } from './service.ts';
import { factoryProposalKind, factoryTools, type FactoryProposal, type FactoryTools } from './tools.ts';

const SHOP = 'example.org/team/shop';
const NOTES = 'example.org/team/notes';

describe('the factory tools', () => {
  let service: FactoriesService;
  let suggested: Record<string, unknown>[];
  let tools: FactoryTools;

  beforeEach(() => {
    const db = memoryPersistence();
    const agents = new AgentsService(new AgentsBook(db));
    const workflows = new WorkflowsService(new WorkflowsBook(db), new Runs(db), async () => ({ roles: (await agents.view()).roles, agents: [] }));
    service = new FactoriesService(new FactoriesBook(db), agents, workflows, async () => [{ projectId: 'p1', name: 'Shop', keys: [SHOP] }, { projectId: 'p2', name: 'Notes', keys: [NOTES] }]);
    suggested = [];
    tools = factoryTools('lead', {
      service,
      known: async () => [SHOP, NOTES],
      suggest: async (_id, args): Promise<ToolResult> => (suggested.push(args), { text: SHOWN_TEXT }),
    });
  });

  it('lists The Nest alone at first, then the account\'s own, and reads one whole', async () => {
    const first = (await tools.factoryList()).text;
    expect(first).toContain('- The Nest (id nest): built into Kestrel');
    expect(first).toContain('The account has no factories of its own yet.');
    await service.create({ name: 'Shop', purpose: 'The shop.', projects: [SHOP] });
    const listed = (await tools.factoryList()).text;
    expect(listed.split('\n')[0]!.replace(/id [^,]+,/, 'id X,')).toBe('- Shop (id X, version 1): The shop. Projects: example.org/team/shop; the default factory of example.org/team/shop; 0 agents, 0 workflows.');
    const read = JSON.parse((await tools.factoryRead({ factory: 'shop' })).text);
    expect(read).toMatchObject({ name: 'Shop', projects: [{ repository: SHOP, name: 'Shop', default: true }] });
    expect(read.projects[0].roles[0]).toEqual({ role: 'Design', by: 'its preset in Who does what' });
    expect((await tools.factoryRead({ factory: 'nope' })).isError).toBe(true);
  });

  it('reads what comes into a factory as words, never an address, and what came in lately with what was decided', async () => {
    const { id } = await service.create({ name: 'Shop', projects: [SHOP] });
    await service.saveInput(id, null, { name: 'Errors', spec: { kind: 'hook', id: 'h_0123456789abcdef', signature: 'X-Signature', dedupe: null } });
    const { Arrivals } = await import('../workflows/arrivals.ts');
    const arrivals = new Arrivals(memoryPersistence());
    service.useArrivals(arrivals);
    await arrivals.change('a1', () => ({ write: { id: 'a1', factory: id, key: 'k1', source: { kind: 'hook', name: 'Errors', input: null, label: 'the address Errors' }, text: 'TypeError in checkout\nsecret stack', data: {}, repository: null, at: 1, updatedAt: 1, machine: 'local', decision: 'pending', by: null, reason: null, routes: [], runs: [] }, answer: undefined }));
    const read = JSON.parse((await tools.factoryRead({ factory: 'Shop' })).text);
    expect(read.inputs).toEqual(['Errors: An incoming address, signed by the sender; goes to the foreman.']);
    expect(read.recentArrivals).toEqual([{ from: 'Errors: the address Errors', firstLine: 'TypeError in checkout', at: new Date(1).toISOString(), decision: 'pending' }]);
    const text = JSON.stringify(read);
    for (const never of ['h_0123456789abcdef', 'secret stack']) expect(text).not.toContain(never);
  });

  it('proposes a factory on a card that shows it whole, with Save and Not now; the card saves it', async () => {
    const made = await tools.factoryPropose({ name: 'Shop', projects: [SHOP], purpose: 'The shop.', why: 'For the shop work.' });
    expect(made.text).toContain('Proposed the factory Shop');
    const proposal = suggested[0]!.proposal as FactoryProposal;
    const kind = factoryProposalKind(service);
    const shown = await kind.propose({} as never, suggested[0]!);
    if (shown.type !== 'show') throw new Error('not shown');
    expect(shown.draft.buttons?.map((b) => b.label)).toEqual(['Not now', 'Save']);
    expect(JSON.parse(shown.draft.detail!)).toEqual({ name: 'Shop', purpose: 'The shop.', projects: [SHOP] });
    await kind.press({} as never, { payload: { proposal } } as unknown as Suggestion, 'save');
    expect((await service.view()).factories.map((f) => f.name)).toEqual(['Shop', 'The Nest']);
    // A change shows only what changes, and saves the next version.
    await tools.factoryPropose({ factory: 'Shop', context: 'Prices are in cents.' });
    const change = suggested[1]!.proposal as FactoryProposal;
    expect(change.change).toEqual({ context: 'Prices are in cents.' });
    expect((await kind.press({} as never, { payload: { proposal: change } } as unknown as Suggestion, 'save')).line).toBe('Changed the factory Shop (version 2)');
  });

  it('refuses before any card: The Nest, an unknown project, a key shape, text over its bound, a twin, and saying nothing', async () => {
    await service.create({ name: 'Shop', projects: [SHOP] });
    const refused = async (args: Parameters<FactoryTools['factoryPropose']>[0]) => {
      const r = await tools.factoryPropose(args);
      expect(r.isError).toBe(true);
      return r.text;
    };
    expect(await refused({ factory: 'The Nest', purpose: 'x' })).toBe(NEST_REFUSAL);
    expect(await refused({ name: 'Other', projects: ['example.org/team/elsewhere'] })).toMatch(/no project of the account has the repository/);
    expect(await refused({ name: 'Other', context: ['ghp', '_', 'b'.repeat(36)].join('') })).toMatch(/holds a secret/);
    expect(await refused({ name: 'Other', purpose: 'x'.repeat(501) })).toMatch(/at most 500 characters/);
    expect(await refused({ name: 'shop' })).toMatch(/already a factory called "Shop"/);
    expect(await refused({ factory: 'Shop' })).toMatch(/Say what changes of Shop/);
    expect(suggested).toEqual([]);
  });
});

describe('the factories routes', () => {
  it('make, read, change, mark a default, refuse The Nest, and delete', async () => {
    const db = memoryPersistence();
    const agents = new AgentsService(new AgentsBook(db));
    const workflows = new WorkflowsService(new WorkflowsBook(db), new Runs(db), async () => ({ roles: (await agents.view()).roles, agents: [] }));
    const service = new FactoriesService(new FactoriesBook(db), agents, workflows, async () => [{ projectId: 'p1', name: 'Shop', keys: [SHOP] }]);
    const call = (parts: string[], method: string, body: Record<string, unknown> = {}) => factoriesRoute(['api', ...parts], method, async () => body, service);
    const made = await call(['factories'], 'POST', { name: 'Shop', projects: [SHOP] });
    const id = (made!.body as { id: string }).id;
    expect(made!.status).toBe(201);
    expect(((await call(['factories', id], 'GET'))!.body as { projectRows: unknown[] }).projectRows).toHaveLength(1);
    expect(((await call(['factories', id], 'PATCH', { purpose: 'The shop.' }))!.body as { version: number }).version).toBe(2);
    expect((await call(['factory-defaults'], 'PUT', { project: SHOP, factory: id }))!.body).toEqual({ project: SHOP, factory: id });
    await expect(call(['factories', 'nest'], 'PATCH', { purpose: 'x' })).rejects.toThrow(NEST_REFUSAL);
    expect(((await call(['factories', id, 'deletion'], 'GET'))!.body as { text: string }).text).toContain('deletes nothing else');
    expect((await call(['factories', id], 'DELETE'))!.body).toEqual({ deleted: id, agents: 0, workflows: 0 });
    expect(((await call(['factories'], 'GET'))!.body as { factories: { id: string }[] }).factories.map((f) => f.id)).toEqual(['nest']);
  });
});
