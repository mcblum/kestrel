// The factories book (Factories design, section 16): its records, refusals, versions, default marks, what travels, and
// the one rule that says who does a stage.
import { describe, expect, it } from 'vitest';
import { NO_FIELDS, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import type { AccountAgent } from '@kestrel/agent-contract/shared/account-agents';
import {
  adoptionOf, bookWithDefault, bookWithFactoryChange, bookWithNewFactory, bookWithoutFactory, defaultFactoryOf, defaultProblem, defaultsOf, factoriesOf,
  factoryForPart, factoryIdProblem, factoryLines, factoryOf, factoryProblem, factoryStays, factoryStoreSharing, FACTORY_CONTEXT_MAX, FACTORY_VERSIONS_KEPT, keptFactories,
  MY_FACTORY_ID, NEST_ID, NEST_REFUSAL, soleFactory, travellingFactories, projectRoleAssignments, roleAssignment, whoDoes, withNest,
} from '@kestrel/agent-contract/shared/account-factories';

const SHOP = 'example.org/team/shop';
const NOTES = 'example.org/team/notes';
const OTHER = 'example.org/team/other';
const head = { at: 1, by: 'laptop' };

const make = (book: Fields, id: string, name: string, projects: string[], at = 1): Fields => bookWithNewFactory(book, id, head, { name, projects }, at);

const agent = (id: string, role: string, factory: string | null, scope: string): AccountAgent => ({
  id, head, text: { text: '', version: 1 }, versions: [], files: [], learn: null, lessons: [], quiet: false,
  def: { name: id, role, factory, scope, runner: { preset: 'Quick' }, fallbacks: [], servers: [], done: '', run: null },
});

describe('the factories book', () => {
  it('reads a factory back with its projects sorted, version 1, the default foreman and settings', () => {
    const book = make(NO_FIELDS, 'fa', 'Shop', [SHOP, NOTES]);
    expect(factoryOf(book, 'fa')).toMatchObject({ id: 'fa', name: 'Shop', projects: [NOTES, SHOP], version: 1, versions: [], foreman: { runner: null, instructions: '' }, settings: { foremanAsks: 'unsure', foremanReuses: true } });
    expect(withNest(factoriesOf(book)).map((f) => f.id)).toEqual(['fa', NEST_ID]);
  });

  it('preserves the store withdrawal after another computer loses the private factory', () => {
    const book = make(NO_FIELDS, 'fa', 'Shop', [SHOP]);
    const privateBook = keptFactories(book, { keptOff: [SHOP], me: 'laptop' }, 2);
    const peer = { me: 'worker', keptOff: [] };
    const first = keptFactories(privateBook, peer, 3);
    expect(factoryOf(first, 'fa')).toBeNull();
    expect(factoryStoreSharing(keptFactories(first, peer, 4)).get('fa')).toEqual({ at: 2, withdrawn: true, owner: 'laptop' });
    const restored = keptFactories(privateBook, { keptOff: [], me: 'laptop' }, 5);
    expect(factoryStoreSharing(restored).get('fa')).toEqual({ at: 5, withdrawn: false });
    expect(factoryStoreSharing(bookWithoutFactory(restored, 'fa', 6)).get('fa')).toEqual({ at: 6, withdrawn: true });
  });

  it('words every refusal', () => {
    expect(factoryProblem({ name: ' ' }, true)).toBe('Give the factory a name.');
    expect(factoryProblem({ name: 'the nest' }, true)).toMatch(/built into Kestrel/);
    expect(factoryProblem({ name: 'Shop', projects: ['not a repo'] }, true)).toMatch(/is not a project's repository/);
    expect(factoryProblem({ name: 'Shop', projects: [OTHER] }, true, [SHOP])).toMatch(/no project of the account has the repository/);
    expect(factoryProblem({ name: 'Shop', context: 'x'.repeat(FACTORY_CONTEXT_MAX + 1) }, true)).toMatch(/its context can be at most/);
    expect(factoryProblem({ name: 'Shop', settings: { foremanAsks: 'sometimes' } }, true)).toMatch(/before every start/);
    expect(factoryProblem({ name: 'Shop', settings: { foremanReuses: 'yes' } } as never, true)).not.toBeNull();
    expect(factoryProblem({ settings: { foremanReuses: false } }, false)).toBeNull();
    expect(factoryProblem({ name: 'Shop', purpose: ['ghp', '_', 'a'.repeat(36)].join('') }, true)).toMatch(/holds a secret/);
    expect(factoryProblem({ purpose: 'Only this' }, false)).toBeNull();
    expect(factoryIdProblem(NO_FIELDS, NEST_ID)).toBe(NEST_REFUSAL);
    expect(factoryIdProblem(NO_FIELDS, 'gone')).toBe('There is no such factory.');
  });

  it('makes the next version when its text changes, keeping the one before, and only the last ten', () => {
    let book = make(NO_FIELDS, 'fa', 'Shop', [SHOP]);
    expect(bookWithFactoryChange(book, 'fa', { name: 'Shop' }, 2)).toBe(book);
    for (let n = 2; n <= 13; n++) book = bookWithFactoryChange(book, 'fa', { purpose: `p${n}` }, n);
    const f = factoryOf(book, 'fa')!;
    expect(f.version).toBe(13);
    expect(f.versions).toHaveLength(FACTORY_VERSIONS_KEPT);
    expect(f.versions[0]!.text.purpose).toBe('p12');
    // Projects are not text: changing them makes no version.
    expect(factoryOf(bookWithFactoryChange(book, 'fa', { projects: [SHOP, NOTES] }, 20), 'fa')!.version).toBe(13);
  });

  it('marks a default only among the factories covering the project, and drops it with the project or the factory', () => {
    let book = make(make(NO_FIELDS, 'fa', 'Shop', [SHOP]), 'fb', 'Ops', [SHOP, NOTES]);
    expect(defaultProblem(book, NOTES, 'fa')).toBe('Shop does not cover that project. Add the project to it first.');
    expect(defaultProblem(book, SHOP, NEST_ID)).toMatch(/no project's default/);
    book = bookWithDefault(book, SHOP, 'fb', 2);
    expect(defaultsOf(book)).toEqual({ [SHOP]: 'fb' });
    expect(defaultsOf(bookWithFactoryChange(book, 'fb', { projects: [NOTES] }, 3))).toEqual({});
    expect(defaultsOf(bookWithoutFactory(book, 'fb', 3))).toEqual({});
    expect(factoriesOf(bookWithoutFactory(book, 'fb', 3)).map((f) => f.id)).toEqual(['fa']);
  });

  it('takes a project\'s marked default, else its only factory, else none', () => {
    const factories = [{ id: 'fa', projects: [SHOP] }, { id: 'fb', projects: [SHOP, NOTES] }];
    expect(defaultFactoryOf([SHOP], factories, { [SHOP]: 'fb' })).toBe('fb');
    expect(defaultFactoryOf([SHOP], factories, {})).toBeNull(); // two cover it and neither is marked
    expect(defaultFactoryOf([NOTES], factories, {})).toBe('fb');
    expect(defaultFactoryOf([OTHER], factories, {})).toBeNull();
    expect(defaultFactoryOf([], factories, {})).toBeNull();
  });

  it('names the only factory something goes to, else refuses with the reason', () => {
    const book = make(NO_FIELDS, 'fa', 'Shop', [SHOP]);
    expect(soleFactory(factoriesOf(book), 'Tester')).toEqual({ id: 'fa' });
    expect(soleFactory([], 'Tester')).toEqual({ refusal: expect.stringMatching(/Make a factory first/) });
    expect(soleFactory(factoriesOf(make(book, 'fb', 'Ops', [])), 'Tester')).toEqual({ refusal: expect.stringMatching(/say which, one of Shop \(id fa\), Ops \(id fb\)/) });
  });
});

describe('who does a stage', () => {
  const agents = [
    agent('shop-design', 'design', 'fa', SHOP),
    agent('fa-design', 'design', 'fa', 'all'),
    agent('fb-design', 'design', 'fb', 'all'),
    agent('fb-review', 'review', 'fb', NOTES),
  ];

  it('resolves a project in two factories differently in each', () => {
    expect(whoDoes('design', [SHOP], 'fa', agents)?.id).toBe('shop-design');
    expect(whoDoes('design', [SHOP], 'fb', agents)?.id).toBe('fb-design');
  });

  it('outside a run, uses the project\'s default factory', () => {
    const factories = [{ id: 'fa', projects: [SHOP] }, { id: 'fb', projects: [SHOP, NOTES] }];
    const outside = factoryForPart(null, defaultFactoryOf([SHOP], factories, { [SHOP]: 'fb' }));
    expect(outside).toBe('fb');
    expect(whoDoes('design', [SHOP], outside, agents)?.id).toBe('fb-design');
    // A pull request workflow's run (The Nest) goes by the project's default too.
    expect(factoryForPart(NEST_ID, 'fb')).toBe('fb');
    expect(factoryForPart('fa', 'fb')).toBe('fa');
  });

  it('reports the same project override and fallback used by runtime resolution', () => {
    const owned = agent('owned', 'design', null, SHOP);
    const local = agent('local', 'design', null, 'local:folder');
    const all = [...agents, owned, local];
    for (const [factory, source, fallback] of [
      ['fa', 'factory-project', 'shop-design'],
      ['fb', 'factory', 'fb-design'],
      [null, 'preset', undefined],
    ] as const) {
      const row = roleAssignment('design', [SHOP], factory, all);
      expect(row.current).toEqual({ source: 'project', agent: owned });
      expect(row.otherwise?.source).toBe(source);
      expect(row.otherwise?.agent?.id).toBe(fallback);
      expect(whoDoes('design', [SHOP], factory, all)).toBe(owned);
    }
    expect(whoDoes('design', [], null, all, 'local:folder')).toBe(local);
    expect(whoDoes('design', [], null, all, 'local:other')).toBeNull();
  });

  it('reads out every role even without agents or factory membership', () => {
    const roles = [...BUILT_IN_ROLES, { id: 'research', name: 'Research', kind: 'build', about: '' } as const];
    const preset = { id: 'quick', name: 'Quick', agent: 'codex', model: '', effort: '', fast: false } as const;
    const rows = projectRoleAssignments(roles, [], null, [], 'local:p', { presets: [preset], roles: { design: null, build: 'quick', review: null }, instruction: '' });
    expect(rows.map((row) => [row.role.id, row.current.source, row.preset?.name])).toEqual([
      ['design', 'preset', undefined], ['build', 'preset', 'Quick'], ['review', 'preset', undefined], ['orchestrator', 'preset', undefined], ['research', 'preset', 'Quick'],
    ]);
  });

  it('never gives an agent scoped to one project a part in another', () => {
    expect(whoDoes('review', [SHOP], 'fb', agents)).toBeNull();
    expect(whoDoes('review', [NOTES], 'fb', agents)?.id).toBe('fb-review');
  });

  it('with no factory at all, leaves every role to its preset', () => {
    expect(whoDoes('design', [SHOP], null, agents)).toBeNull();
    expect(whoDoes('design', [OTHER], factoryForPart(null, defaultFactoryOf([OTHER], [], {})), agents)).toBeNull();
  });
});

describe('My factory', () => {
  it('is made once, for what was made before factories, covering every project then; never on a fresh account', () => {
    expect(adoptionOf(NO_FIELDS, false, [SHOP], head, 1)).toBe(NO_FIELDS);
    const once = adoptionOf(NO_FIELDS, true, [SHOP, NOTES, 'not a key'], head, 1);
    expect(factoryOf(once, MY_FACTORY_ID)).toMatchObject({ name: 'My factory', projects: [NOTES, SHOP] });
    expect(adoptionOf(once, true, [SHOP, OTHER], head, 2)).toBe(once);
    // Deleted by the user: not made again.
    const gone = bookWithoutFactory(once, MY_FACTORY_ID, 3);
    expect(adoptionOf(gone, true, [SHOP], head, 4)).toBe(gone);
  });
});

describe('what travels', () => {
  const privacy = (keptOff: string[]) => ({ keptOff, me: 'laptop' });

  it('keeps a factory whose every project is kept off at home, and one holding a key shape', () => {
    const book = make(make(NO_FIELDS, 'fa', 'Shop', [SHOP]), 'fb', 'Ops', [SHOP, NOTES]);
    expect(factoryStays(factoryOf(book, 'fa')!, privacy([SHOP]))).toBe(true);
    expect(factoryStays(factoryOf(book, 'fb')!, privacy([SHOP]))).toBe(false);
    const out = travellingFactories(bookWithDefault(book, SHOP, 'fb', 2), privacy([SHOP]));
    expect(factoriesOf(out).map((f) => [f.id, f.projects])).toEqual([['fb', [NOTES]]]);
    expect(JSON.stringify(out)).not.toContain(SHOP);
    const keyed = bookWithFactoryChange(book, 'fb', { context: ['xoxb', '-', '1'.repeat(30)].join('') }, 3);
    expect(factoriesOf(travellingFactories(keyed, privacy([]))).map((f) => f.id)).toEqual(['fa']);
  });

  it('keeps a deleted factory\'s tombstone, so every computer drops it', () => {
    const gone = bookWithoutFactory(make(NO_FIELDS, 'fa', 'Shop', [SHOP]), 'fa', 2);
    expect(Object.keys(keptFactories(gone))).toEqual(['fh|fa']);
  });
});

describe('what a session is told', () => {
  it('one line per factory its project is in, saying which is the default, and none when it is in none', () => {
    const book = bookWithDefault(make(make(NO_FIELDS, 'fa', 'Shop', [SHOP]), 'fb', 'Ops', [SHOP]), SHOP, 'fb', 2);
    expect(factoryLines([SHOP], factoriesOf(book), defaultsOf(book))).toEqual(['- Shop (id fa)', '- Ops (id fb), this project\'s default']);
    expect(factoryLines([OTHER], factoriesOf(book), defaultsOf(book))).toEqual([]);
  });
});

describe('which projects a factory may cover', () => {
  it('takes a project by its repository key, and says once why one without a remote cannot be chosen', async () => {
    const { factoryProjectChoice, NO_REPOSITORY_WORDS } = await import('@kestrel/agent-contract/shared/account-factories');
    expect(factoryProjectChoice(['example.org/team/shop'])).toEqual({ key: 'example.org/team/shop', reason: null });
    expect(factoryProjectChoice([])).toEqual({ key: null, reason: NO_REPOSITORY_WORDS });
    expect(NO_REPOSITORY_WORDS).toMatch(/Add a remote/);
  });
});
