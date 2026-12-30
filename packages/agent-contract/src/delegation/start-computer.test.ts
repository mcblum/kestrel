import { describe, expect, it } from 'vitest';
import type { Project } from '../core/model.ts';
import { BYPASS_FROM_ELSEWHERE } from '../connect/connect-ops.ts';
import { modelLabel, modelNotListed, rowIdFor, UNREAD_MODEL } from '../agents/model-choice.ts';
import type { ModelOption } from '../agents/types.ts';
import { asOffersRecord } from '../computers/machine-offers.ts';
import { modelNamed, remoteStartChoices, remoteStartRun } from './session-start.ts';
import { ASKING, asStartChoices, cannotStartOn, cloneOn, computerOptions, computersOf, defaultComputer, doesNotHave, draftModelPicked, draftThere, modelOptionsOf, modelsThere, notThereYet, offersRun, projectAfterSwitch, projectOn, projectsOn, remoteMode, remoteBypass, remoteRunningModes, remoteRunningNote, startMayHaveHappened, startsOn, statusOf, type ComputerStatus, startKeyOf } from './start-computer.ts';
import type { RemoteStartChoices } from './session-start.ts';

const MINI = { id: 'mini', name: 'Mac mini' };
const STUDIO = { id: 'studio', name: 'Studio' };
const choices = (over: Partial<RemoteStartChoices> = {}): RemoteStartChoices => ({
  here: 'Mac mini',
  allowed: true,
  agents: ['claude'],
  presets: [],
  start: { agent: 'claude', model: '', effort: '', fast: false, permission: 'ask' },
  projects: [],
  providers: [{ agent: 'claude', name: 'Claude', models: [{ id: '', name: 'Default' }], default: '' }],
  missing: [],
  ...over,
});
const ready = (over: Partial<RemoteStartChoices> = {}): ComputerStatus => ({ state: 'ready', choices: choices(over) });

const both: Project = { id: 'shop', name: 'Shop', folders: [], alsoOn: [{ ...MINI, projectId: 'shop-there' }] };
const mineOnly: Project = { id: 'docs', name: 'Docs', folders: [] };
const away: Project = { id: 'account|x/billing', name: 'Billing', folders: [], away: true, elsewhere: { machines: [{ ...STUDIO, projectId: 'b-studio' }, { ...MINI, projectId: 'b-mini' }], repos: ['x/billing'], folders: [] } };
const PROJECTS = [both, mineOnly, away];

describe('the computer menu', () => {
  it('lists this computer first, then the others by name, each disabled with its reason', () => {
    const status = (id: string): ComputerStatus => (id === 'mini' ? ready({ allowed: false, refusal: 'Starting sessions on Mac mini from other devices is off in its Settings.' }) : { state: 'unreachable', reason: 'Studio cannot be reached now.' });
    expect(computerOptions('This Mac', [STUDIO, MINI], status)).toEqual([
      { id: null, name: 'This Mac', disabled: null },
      { id: 'mini', name: 'Mac mini', disabled: 'Starting sessions on Mac mini from other devices is off in its Settings.' },
      { id: 'studio', name: 'Studio', disabled: 'Studio cannot be reached now.' },
    ]);
  });

  it('lets no computer be chosen while it has not answered', () => {
    expect(computerOptions('This Mac', [MINI], () => ({ state: 'asking' }))).toEqual([
      { id: null, name: 'This Mac', disabled: null },
      { id: 'mini', name: 'Mac mini', disabled: ASKING },
    ]);
  });

  it('takes a computer that answered and allows starts, and one still being asked', () => {
    expect(cannotStartOn('Mac mini', ready())).toBeNull();
    expect(cannotStartOn('Mac mini', { state: 'asking' })).toBeNull();
    expect(cannotStartOn('Mac mini', statusOf(null))).toBeNull();
  });

  it('refuses one where no agent can start, with that computer’s reason', () => {
    expect(cannotStartOn('Mac mini', ready({ providers: [], missing: [{ agent: 'claude', name: 'Claude', reason: 'Claude is not signed in on Mac mini.' }] }))).toBe('Claude is not signed in on Mac mini.');
    // An older computer lists no agents at all: it starts what its own box would.
    expect(cannotStartOn('Mac mini', ready({ providers: [], missing: [] }))).toBeNull();
  });
});

describe('projects on each computer', () => {
  it('knows a project’s id on each computer that has it', () => {
    expect(projectOn(both, null)).toBe('shop');
    expect(projectOn(both, 'mini')).toBe('shop-there');
    expect(projectOn(mineOnly, 'mini')).toBeUndefined();
    expect(projectOn(away, null)).toBeUndefined();
    expect(projectOn(away, 'mini')).toBe('b-mini');
    expect(computersOf(away)).toEqual(['studio', 'mini']);
  });

  it('offers a computer’s projects only', () => {
    expect(projectsOn(PROJECTS, null).map((p) => p.id)).toEqual(['shop', 'docs']);
    expect(projectsOn(PROJECTS, 'mini').map((p) => p.id)).toEqual(['shop', 'account|x/billing']);
  });

  it('keeps the project when switching to a computer that has it too, and drops it otherwise', () => {
    expect(projectAfterSwitch(PROJECTS, 'shop', 'mini')).toBe('shop');
    expect(projectAfterSwitch(PROJECTS, 'docs', 'mini')).toBeNull();
    expect(projectAfterSwitch(PROJECTS, 'account|x/billing', null)).toBeNull();
    expect(projectAfterSwitch(PROJECTS, null, 'mini')).toBeNull();
  });

  it('opens on this computer when it has the project, else the first other computer that has it and can take it', () => {
    expect(defaultComputer(both)).toBeNull();
    expect(defaultComputer(null)).toBeNull();
    expect(defaultComputer(away)).toBe('studio');
    expect(defaultComputer(away, (id) => (id === 'studio' ? { state: 'unreachable', reason: 'away' } : ready()))).toBe('mini');
  });
});

describe('the mode a session on another computer starts in', () => {
  it('is Manual or Auto, and Bypass becomes Auto with the reason', () => {
    expect(remoteMode('ask', 'Mac mini')).toEqual({ mode: 'ask', note: null });
    expect(remoteMode('auto', 'Mac mini')).toEqual({ mode: 'auto', note: null });
    expect(remoteMode('bypass', 'Mac mini')).toEqual({ mode: 'auto', note: `${BYPASS_FROM_ELSEWHERE} This session starts in Auto on Mac mini.` });
    expect(remoteMode('plan', 'Mac mini').mode).toBe('ask');
  });
});

describe('reading what another computer offers', () => {
  it('keeps what it can read and drops the rest', () => {
    const read = asStartChoices({ here: 'Mac mini', allowed: true, agents: ['claude', 'nope'], start: { agent: 'claude', model: 'opus', permission: 'bypass' }, providers: [{ agent: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT' }, { name: 'no id' }], default: 'gone' }, { agent: 'other' }], missing: [{ agent: 'opencode', name: 'OpenCode', reason: 'Not installed.' }] });
    expect(read).toMatchObject({ allowed: true, agents: ['claude'], start: { agent: 'claude', model: 'opus', permission: 'ask' }, providers: [{ agent: 'codex', models: [{ id: 'gpt', name: 'GPT' }], default: 'gpt' }], missing: [{ agent: 'opencode', reason: 'Not installed.' }] });
    expect(asStartChoices({ allowed: 'yes' })).toBeNull();
    expect(asStartChoices(null)).toBeNull();
  });

  it('offers a running session there every mode its agent has, as here, and keeps its own mode shown (issue 79)', () => {
    const levels = ['readonly', 'ask', 'auto', 'edits', 'plan', 'bypass'] as const;
    expect(remoteRunningModes(levels, 'ask')).toEqual(levels);
    expect(remoteRunningModes(levels, 'bypass')).toEqual(levels);
    // An agent with fewer modes still shows the one the session is in.
    expect(remoteRunningModes(['ask', 'auto'], 'plan')).toEqual(['ask', 'auto', 'plan']);
    expect(remoteBypass('Mac mini')).toBe('Bypass is chosen on Mac mini, the computer the session runs on.');
    expect(remoteRunningNote('bypass', 'Mac mini')).toContain('Bypass on Mac mini. Bypass is chosen on the computer the session runs on.');
    expect(remoteRunningNote('auto', 'Mac mini')).toContain('on Mac mini');
  });

  it('reads a published model menu as the model picker does, effort and fast mode included', () => {
    expect(modelOptionsOf([{ id: '', name: 'Default', efforts: ['low', 'high'], fast: true }, { id: 'haiku', name: 'Haiku', more: true }])).toEqual([
      { id: '', label: 'Default', efforts: ['low', 'high'], fast: true },
      { id: 'haiku', label: 'Haiku' },
    ]);
  });
});

describe('a project the computer chosen would clone (item 64)', () => {
  const nodeOffers = { projects: [{ id: 'b-studio', name: 'Billing', folders: [], defaultFolderId: null, clone: { of: ['b-studio', 'b-mini'] } }] };

  it('finds the clone offer by any of the project’s ids elsewhere, and none without offers', () => {
    expect(cloneOn(away, nodeOffers)?.id).toBe('b-studio');
    expect(cloneOn(mineOnly, nodeOffers)).toBeUndefined();
    expect(cloneOn(away, null)).toBeUndefined();
    expect(cloneOn(away, { projects: [{ id: 'b-studio', name: 'Billing', folders: [], defaultFolderId: null }] })).toBeUndefined();
  });

  it('lists what the node has and what it would clone, and keeps a clonable project when switching to it', () => {
    const node = 'node-1';
    expect(projectsOn(PROJECTS, node).map((p) => p.id)).toEqual([]);
    expect(projectsOn(PROJECTS, node, nodeOffers).map((p) => p.id)).toEqual([away.id]);
    expect(projectAfterSwitch(PROJECTS, away.id, node, nodeOffers)).toBe(away.id);
    expect(projectAfterSwitch(PROJECTS, away.id, node, null)).toBeNull();
  });

  it('says each of its words once', () => {
    expect(doesNotHave('Mac mini', 'Docs')).toBe('Mac mini does not have Docs. Clone it there first, or pick a project it has.');
    expect(notThereYet('Worker node 1')).toBe('Not on Worker node 1 yet; it is cloned when the session starts.');
    expect(startMayHaveHappened('Worker node 1')).toBe('Worker node 1 did not answer in time. If the session started there it will show in the sidebar.');
  });

  it('reads the clone mark of a live answer, and never an empty reason for an agent that cannot start', () => {
    const read = asStartChoices({ here: 'Worker node 1', allowed: true, agents: ['claude'], start: { agent: 'claude' }, missing: [{ agent: 'codex', name: 'Codex', reason: '  ' }], projects: [{ id: 'b', name: 'Billing', folders: [], clone: { of: ['b', 7] } }] });
    expect(read!.projects).toEqual([{ id: 'b', name: 'Billing', folders: [], defaultFolderId: null, clone: { of: ['b'] } }]);
    expect(read!.missing).toEqual([{ agent: 'codex', name: 'Codex', reason: 'Codex cannot start a session on Worker node 1 now.' }]);
  });
});

describe('a worker node behind its desktops (worker-nodes.md 4.2)', () => {
  it('refuses starts while it updates, and says its update line beside it otherwise', () => {
    const updating = ready({ version: '0.0.34', update: { to: '0.0.35', state: 'updating' } });
    expect(cannotStartOn('Worker node 1', updating)).toBe('Worker node 1 is updating to 0.0.35. Try again in a minute.');
    const waiting = ready({ version: '0.0.34', update: { to: '0.0.35', state: 'waiting', busy: { sessions: ['Fix login'], clones: 0, pushes: 0 } } });
    expect(computerOptions('This Mac', [{ id: 'node', name: 'Worker node 1' }], () => waiting)[1]).toEqual({
      id: 'node',
      name: 'Worker node 1',
      disabled: null,
      note: 'Worker node 1 is on 0.0.34; it updates to 0.0.35 when its sessions finish.',
    });
    // A computer on its desktops' version has no line.
    expect(computerOptions('This Mac', [MINI], () => ready({ version: '0.0.35' }))[1]).toEqual({ id: 'mini', name: 'Mac mini', disabled: null });
  });

  it('reads the version and the update note from a live answer, and drops ones that are not', () => {
    const raw = { ...choices(), version: '0.0.34', update: { to: '0.0.35', state: 'updating' } };
    expect(asStartChoices(raw)).toMatchObject({ version: '0.0.34', update: { to: '0.0.35', state: 'updating' } });
    const bad = asStartChoices({ ...choices(), version: 'latest', update: { to: 'x', state: 'nonsense' } })!;
    expect('version' in bad).toBe(false);
    expect('update' in bad).toBe(false);
  });
});

describe('whether a second Enter is the same start', () => {
  const sent = { machine: 'mini-1', prompt: 'Fix the build', agent: 'claude', projectId: 'p1', model: 'opus', mode: 'auto', refs: null };

  it('is the same only when nothing of the submission changed', () => {
    expect(startKeyOf({ ...sent })).toBe(startKeyOf(sent));
    expect(startKeyOf({ ...sent, refs: undefined })).toBe(startKeyOf(sent));
    for (const changed of [{ prompt: 'Fix the build and the tests' }, { machine: 'node-2' }, { projectId: null }, { agent: 'codex' }, { model: 'sonnet' }, { mode: 'ask' }, { refs: { draftId: 'd1', attachments: ['a1'] } }]) {
      expect(startKeyOf({ ...sent, ...changed })).not.toBe(startKeyOf(sent));
    }
  });

  it('tells a start that sent no model from one that sent Default, and says which drafts send one', () => {
    expect(startKeyOf({ ...sent, model: null })).toBe(startKeyOf({ ...sent, model: null }));
    expect(startKeyOf({ ...sent, model: null })).not.toBe(startKeyOf({ ...sent, model: '' }));
    // Only a model the user chose is sent: picked by hand, a session preset's, or a preset of that computer's.
    expect([{}, { modelChosen: false }, { modelChosen: true }, { sessionPreset: 'sp1' }, { presetThere: 'p1' }].map(draftModelPicked)).toEqual([false, false, true, true, true]);
  });
});

describe('a choice held on another computer whose agent dropped its id', () => {
  const HERE: ModelOption[] = [{ id: '', label: 'Default' }, { id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2' }];
  const rows: ModelOption[] = [{ id: 'opus', label: 'Opus 5.6', resolves: 'claude-opus-5-6' }, { id: 'claude-fable-5-2', label: 'Fable 5.2', resolves: 'claude-fable-5-2', efforts: ['low', 'high'] }];
  const former: ModelOption[] = [{ id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2', former: true }, { id: 'old', label: 'Fable 4', former: true }];
  const ui = JSON.stringify({ remembered: { byAgent: { claude: { model: 'fable', effort: 'high' } }, agent: 'claude', projectId: null } });
  const offered = (models: ModelOption[]) => remoteStartChoices('Mac mini', true, '', [], ui, [{ agent: 'claude', available: true, models, fromSdk: true }]);

  it('reads there as it does on that computer, through both readers of what it published', () => {
    const wire = JSON.parse(JSON.stringify(offered([...rows, ...former]))) as unknown;
    const record = asOffersRecord({ v: 1, kind: 'offers', machine: { id: 'm', name: 'Mac mini' }, made: 1, offers: wire })!.offers;
    for (const read of [record, asStartChoices(wire)!]) {
      const provider = read.providers[0]!;
      expect(provider.models.map((m) => m.id)).toEqual(['opus', 'claude-fable-5-2']);
      const { models, fromSdk } = modelsThere(provider, []);
      expect([modelLabel(models, 'fable', fromSdk), rowIdFor(models, 'fable')]).toEqual(['Fable 5.2', 'claude-fable-5-2']);
      expect([modelLabel(models, 'old', fromSdk), modelNotListed(models, fromSdk, 'old')]).toEqual(['Fable 4', true]);
    }
  });

  it('is named from here when that computer runs an older Kestrel or has published nothing, and nothing is claimed of its list', () => {
    const older = modelsThere({ agent: 'claude', name: 'Claude', default: 'opus', models: [{ id: 'opus', name: 'Opus 5.6' }, { id: 'claude-fable-5-2', name: 'Fable 5.2' }] }, HERE);
    expect([modelLabel(older.models, 'fable', older.fromSdk), rowIdFor(older.models, 'fable')]).toEqual(['Fable 5.2', 'claude-fable-5-2']);
    const none = modelsThere(undefined, HERE);
    expect(modelLabel(none.models, 'fable', none.fromSdk)).toBe('Fable 5.2');
    expect(modelLabel(none.models, 'gone-1', none.fromSdk)).toBe(UNREAD_MODEL);
    expect(modelNotListed(older.models, older.fromSdk, 'gone-1')).toBe(false);
  });

  it('is offered to a phone as a row of the menu, and a pick from an old menu starts that model', () => {
    const models = [...rows, ...former];
    const { start, providers } = offered(models);
    expect(providers[0]!.default).toBe('claude-fable-5-2');
    expect([start.model, providers[0]!.saved]).toEqual(['fable', 'fable']);
    const agents = [{ agent: 'claude' as const, available: true, models, fromSdk: true }];
    expect(remoteStartRun({ agent: 'claude', model: 'fable' }, [], ui, 'Mac mini', agents)).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' });
    expect(() => remoteStartRun({ agent: 'claude', model: 'gone-1' }, [], ui, 'Mac mini', agents)).toThrow('That model is not one of the models Claude offers on Mac mini. Pick another.');
  });
});

describe('a model chosen for another computer', () => {
  const ui = JSON.stringify({ remembered: { byAgent: {}, agent: 'claude', projectId: null } });
  const start = (models: ModelOption[], model: string) => remoteStartRun({ agent: 'claude', model }, [], ui, 'Mac mini', [{ agent: 'claude', available: true, models, fromSdk: true }]).model;
  const published = (models: ModelOption[]) => asOffersRecord(JSON.parse(JSON.stringify({ v: 1, kind: 'offers', machine: { id: 'm', name: 'Mac mini' }, made: 1, offers: remoteStartChoices('Mac mini', true, '', [], ui, [{ agent: 'claude', available: true, models, fromSdk: true }]) })))!.offers;
  const alias: ModelOption = { id: 'opus', label: 'Opus 5.6', resolves: 'claude-opus-5-6', efforts: ['low'] };
  const full: ModelOption = { id: 'claude-opus-5-6', label: 'Opus 5.6', resolves: 'claude-opus-5-6', efforts: ['low'] };
  const base: ModelOption = { id: '', label: 'Default', resolves: 'claude-opus-5-6' };

  it('starts as the id chosen when it is listed, whichever row the menu shows it as', () => {
    expect(start([base, alias, full], 'claude-opus-5-6')).toBe('claude-opus-5-6');
    expect(start([base, full, alias], 'opus')).toBe('opus');
  });

  it('never becomes Default, though Default alone stands for that model there', () => {
    expect(start([base, { ...full, former: true }], 'claude-opus-5-6')).toBe('claude-opus-5-6');
    expect(start([base, { ...alias, former: true }], 'opus')).toBe('opus');
    // Default itself is still a choice.
    expect(start([base, alias], '')).toBeUndefined();
  });

  it('is offered to a computer that knows nothing of it, also when the menu hides it behind another row', () => {
    for (const [models, hidden] of [[[base, full, alias], 'opus'], [[base, alias, full], 'claude-opus-5-6']] as const) {
      const { providers } = published([...models]);
      expect(providers[0]!.models.map((m) => m.id)).toEqual([models[1].id]);
      const { models: there, fromSdk } = modelsThere(providers[0], []);
      expect([modelNotListed(there, fromSdk, hidden), modelLabel(there, hidden, fromSdk), rowIdFor(there, hidden)]).toEqual([false, 'Opus 5.6', models[1].id]);
      expect(rowIdFor(there, '')).toBe(models[1].id);
      expect(there.find((m) => m.id === hidden)?.efforts).toEqual(['low']);
    }
  });

  it('is sent as it is saved there until the user picks a row, though Default is the row shown', () => {
    const saved = (model: string) => JSON.stringify({ remembered: { byAgent: { claude: { model } }, agent: 'claude', projectId: null } });
    const fable: ModelOption[] = [{ id: '', label: 'Default', resolves: 'claude-fable-5-2' }, alias, { id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2', former: true }];
    for (const [models, model, row] of [[fable, 'fable', ''], [[base, alias, full], 'claude-opus-5-6', 'opus'], [[base, alias], 'gone-1', 'opus'], [[base, alias], '', 'opus']] as const) {
      const agents = [{ agent: 'claude' as const, available: true, models: [...models], fromSdk: true }];
      const wire = JSON.parse(JSON.stringify(remoteStartChoices('Mac mini', true, '', [], saved(model), agents))) as unknown;
      for (const read of [asStartChoices(wire)!, asOffersRecord({ v: 1, kind: 'offers', machine: { id: 'm', name: 'Mac mini' }, made: 1, offers: wire })!.offers]) {
        expect([read.start.model, read.providers[0]!.default, startsOn(read.providers[0]!)]).toEqual([model, row, model]);
        expect(draftThere(read, 'codex', 'gpt-6.2', [])).toEqual({ agent: 'claude', model });
        const sent = () => remoteStartRun({ agent: 'claude', model: startsOn(read.providers[0]!) }, [], saved(model), 'Mac mini', agents).model;
        if (model === 'gone-1') expect(sent).toThrow('is not one of the models');
        else expect(sent()).toBe(model || undefined);
      }
    }
    // Nothing is claimed of a saved model while the agent there has not said what it lists.
    expect(remoteStartRun({ agent: 'claude', model: 'fable' }, [], saved('fable'), 'Mac mini', [{ agent: 'claude', available: true, models: [base], fromSdk: false }]).model).toBe('fable');
  });

  it('is kept when a client that knows only the menu sends back the Default row it was told to preselect', () => {
    const saved = JSON.stringify({ remembered: { byAgent: { claude: { model: 'fable' } }, agent: 'claude', projectId: null } });
    const run = (models: ModelOption[], model: string) => remoteStartRun({ agent: 'claude', model }, [], saved, 'Mac mini', [{ agent: 'claude', available: true, models, fromSdk: true }]).model;
    const fable: ModelOption = { id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2', former: true };
    expect(run([{ id: '', label: 'Default', resolves: 'claude-fable-5-2' }, alias, fable], '')).toBe('fable');
    // Default that stands for another model is Default, and a row picked is that row.
    expect(run([{ id: '', label: 'Default' }, alias, fable], '')).toBeUndefined();
    expect(run([{ id: '', label: 'Default', resolves: 'claude-fable-5-2' }, alias, fable], 'opus')).toBe('opus');
  });

  it('gives way to Default when the user picks Default, though Default is the row it is shown as', () => {
    const saved = JSON.stringify({ remembered: { byAgent: { claude: { model: 'fable' } }, agent: 'claude', projectId: null } });
    const fable: ModelOption = { id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2', former: true };
    const agents = (resolves: string) => [{ agent: 'claude' as const, available: true, models: [{ id: '', label: 'Default', resolves }, alias, fable], fromSdk: true }];
    const provider = asStartChoices(JSON.parse(JSON.stringify(remoteStartChoices('Mac mini', true, '', [], saved, agents('claude-fable-5-2')))))!.providers[0]!;
    const run = (pick: { model: string; modelPicked?: boolean }, resolves = 'claude-fable-5-2') => () => remoteStartRun({ agent: 'claude', ...pick }, [], saved, 'Mac mini', agents(resolves)).model;
    expect(provider.default).toBe('');
    // Accepted as preselected: the saved model. Picked: Default.
    expect(run({ model: startsOn(provider) })()).toBe('fable');
    expect(run({ model: provider.default, modelPicked: true })()).toBeUndefined();
    // Default moved on before the start arrived: the saved id is never the new Default.
    expect(run({ model: startsOn(provider) }, 'claude-opus-5-6')).toThrow('is not one of the models');
    expect(run({ model: provider.default, modelPicked: true }, 'claude-opus-5-6')()).toBeUndefined();
  });

  it('is published with what it stands for, however many other ids are', () => {
    const many = (former: boolean) => Array.from({ length: 80 }, (_, i): ModelOption => ({ id: `alias-${i}`, label: 'Opus 5.6', resolves: 'claude-opus-5-6', ...(former ? { former: true } : {}) }));
    const saved = JSON.stringify({ remembered: { byAgent: { claude: { model: 'alias-79' } }, agent: 'claude', projectId: null } });
    for (const [models, starts] of [[[base, alias, ...many(true)], 'opus'], [[base, alias, ...many(false)], 'alias-79']] as const) {
      const agents = [{ agent: 'claude' as const, available: true, models: [...models], fromSdk: true }];
      const provider = asStartChoices(JSON.parse(JSON.stringify(remoteStartChoices('Mac mini', true, '', [], saved, agents))))!.providers[0]!;
      const { models: there, fromSdk } = modelsThere(provider, []);
      expect([startsOn(provider), rowIdFor(there, 'alias-79'), modelNotListed(there, fromSdk, 'alias-79')]).toEqual(['alias-79', 'opus', false]);
      expect(rowIdFor(there, '')).toBe('opus');
      expect(remoteStartRun({ agent: 'claude', model: startsOn(provider) }, [], saved, 'Mac mini', agents).model).toBe(starts);
    }
  });

  it('is judged by that computer\'s own list: what is known here only names it', () => {
    const models: ModelOption[] = [base, alias, { id: 'claude-fable-5-2', label: 'Fable 5.2', resolves: 'claude-fable-5-2' }];
    const here: ModelOption[] = [{ id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2' }];
    const { models: there, fromSdk } = modelsThere(published(models).providers[0], here);
    expect([rowIdFor(there, 'fable'), modelNotListed(there, fromSdk, 'fable'), modelLabel(there, 'fable', fromSdk)]).toEqual([undefined, true, 'Fable 5.2']);
    expect(() => start(models, 'fable')).toThrow('is not one of the models');
  });

  it('is never cut from what is published while it stands for a model still offered', () => {
    const gone = Array.from({ length: 80 }, (_, i): ModelOption => ({ id: `gone-${i}`, label: `Gone ${i}`, former: true }));
    const { models, fromSdk } = modelsThere(published([base, alias, { id: 'claude-fable-5-2', label: 'Fable 5.2' }, ...gone, { id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2', former: true }]).providers[0], []);
    expect([rowIdFor(models, 'fable'), modelNotListed(models, fromSdk, 'fable')]).toEqual(['claude-fable-5-2', false]);
  });

  it('stays the draft\'s when that computer stops offering it, until the user picks another', () => {
    const gone = published([base, alias, { id: 'claude-fable-5-1', label: 'Fable 5.1', former: true }]);
    expect(draftThere(gone, 'claude', 'claude-fable-5-1', [])).toBeNull();
    expect(draftThere(gone, 'claude', 'claude-opus-5-6', [])).toBeNull();
    expect(draftThere(gone, 'claude', '', [])).toBeNull();
    const { models, fromSdk } = modelsThere(gone.providers[0], []);
    expect([modelLabel(models, 'claude-fable-5-1', fromSdk), modelNotListed(models, fromSdk, 'claude-fable-5-1')]).toEqual(['Fable 5.1', true]);
  });

  it('gives way only for an agent that cannot start there; an older computer is sent the row that is the same model', () => {
    const now = published([base, alias]);
    expect(draftThere(now, 'codex', 'gpt-6.2', [])).toEqual({ agent: 'claude', model: '' });
    const older = { ...now, providers: [{ agent: 'claude' as const, name: 'Claude', default: 'opus', models: [{ id: 'opus', name: 'Opus 5.6' }, { id: 'claude-fable-5-2', name: 'Fable 5.2' }] }] };
    const here: ModelOption[] = [{ id: 'fable', label: 'Fable 5.2', resolves: 'claude-fable-5-2' }];
    expect(draftThere(older, 'claude', 'fable', here)).toEqual({ agent: 'claude', model: 'claude-fable-5-2' });
    expect(draftThere(older, 'claude', 'gone-1', here)).toBeNull();
    expect(draftThere(older, 'claude', '', here)).toEqual({ agent: 'claude', model: 'opus' });
  });

  it('takes the model that computer would start itself until the user picks one, and keeps a picked one', () => {
    const sonnet: ModelOption = { id: 'sonnet', label: 'Sonnet 5.6', resolves: 'claude-sonnet-5-6' };
    const desk = published([base, alias, sonnet]);
    const provider = desk.providers[0]!;
    const remembers = { ...desk, providers: [{ ...provider, saved: 'opus' }] };
    // A fresh draft from a computer that remembers Sonnet: nobody's pick, so the desk's own choice.
    expect(draftThere(remembers, 'claude', 'sonnet', [], false)).toEqual({ agent: 'claude', model: 'opus' });
    expect(draftThere(remembers, 'claude', 'opus', [], false)).toBeNull();
    // Picked by hand, it stands.
    expect(draftThere(remembers, 'claude', 'sonnet', [], true)).toBeNull();
    expect(draftThere(remembers, 'claude', 'sonnet', [])).toBeNull();
    // Nothing saved there: what its box starts with.
    const { saved: _saved, ...plain } = provider;
    expect(draftThere({ ...desk, providers: [plain] }, 'claude', 'sonnet', [], false)).toEqual({ agent: 'claude', model: plain.default });
    // An id saved there that its agent dropped is sent as it is saved, and the draft settles on it.
    const dropped = { ...desk, providers: [{ ...provider, saved: 'fable' }] };
    expect(draftThere(dropped, 'claude', 'sonnet', [], false)).toEqual({ agent: 'claude', model: 'fable' });
    expect(draftThere(dropped, 'claude', 'fable', [], false)).toBeNull();
  });
});

describe('the model a user names', () => {
  const models: ModelOption[] = [{ id: '', label: 'Default' }, { id: 'gpt-example', label: 'GPT Example' }, { id: 'Mini', label: 'Small' }, { id: 'mini', label: 'Tiny' }];
  it.each([['gpt-example', 'gpt-example'], ['GPT-EXAMPLE', 'gpt-example'], ['gpt example', 'gpt-example'], ['mini', 'mini'], ['Mini', 'Mini'], ['MINI', undefined], ['default', undefined]])('%s is %s', (given, id) => {
    expect(modelNamed(models, given)).toBe(id);
  });
});

describe('whether a computer offers what the user asked for', () => {
  const provider = { agent: 'claude' as const, name: 'Claude', default: 'a', listed: true as const,
    models: [{ id: 'a', name: 'Model A', efforts: ['low'] }, { id: 'b', name: 'Model B', efforts: ['low', 'xhigh'] }] };
  it('holds an effort alone against the model saved there, not against any it lists', () => {
    expect(offersRun(provider, { effort: 'xhigh' })).toBe(false);
    expect(offersRun(provider, { effort: 'Low' })).toBe(true);
    expect(offersRun({ ...provider, saved: 'b' }, { effort: 'Extra high' })).toBe(true);
    expect(offersRun({ ...provider, saved: 'gone' }, { effort: 'low' })).toBe(false);
  });
  it('takes a model as the start there does', () => {
    expect(offersRun(provider, { model: 'B', effort: 'xhigh' })).toBe(true);
    expect(offersRun(provider, { model: 'model a', effort: 'xhigh' })).toBe(false);
    expect(offersRun(provider, { model: 'c' })).toBe(false);
  });
});
