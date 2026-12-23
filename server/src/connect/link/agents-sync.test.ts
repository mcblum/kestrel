// The agents' book between two real desks of one account (agents-sync.ts through the Connect module and the fake
// service): an agent and a role made on the laptop are on the Mac mini, edits made on both at once both stand, a new
// version of the instructions travels with the one before it, and a deletion reaches the other.
import { afterEach, describe, expect, it } from 'vitest';
import { bookWithNew as bookWithNewJob, jobOf } from '@kestrel/factories';
import { cleanWhoDoesWhat, NOBODY, type ModelPreset, type WhoDoesWhat } from '@kestrel/agent-contract';
import { OLD_WHO_DOES_WHAT_KEY } from '../../who-does-what/book.ts';
import { AgentsService } from '../../agent-book/service.ts';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

const DEF = { name: 'Shop Design', role: 'design', scope: 'example.org/team/shop', runner: { preset: 'Design and visual work' }, fallbacks: [], servers: [], done: 'Screenshots in light and dark.', run: null };

it('shares agents and roles, merges edits per field, carries versions, and propagates deletion', async () => {
  const { laptop, mini } = await account({}, { agents: true });
  const here = new AgentsService(laptop.workspace.agents);
  const there = new AgentsService(mini.workspace.agents);
  const exchange = async () => {
    await laptop.desk.agents!.run();
    await mini.desk.agents!.run();
    await laptop.desk.agents!.run();
  };
  const role = await here.addRole({ name: 'QA', kind: 'verify', about: 'Runs it and says what it saw' });
  const { id } = await here.create({ def: DEF, text: 'Draw first.' });
  await exchange();
  expect((await there.view()).roles.map((r) => r.name)).toEqual(['Design', 'Build', 'Review', 'Orchestrator', 'QA']);
  expect((await there.agent(id)).text).toMatchObject({ text: 'Draw first.', version: 1 });

  // Both change a different field before either hears of the other's.
  await Promise.all([here.changeInstructions(id, 'Draw first, then write it up.'), there.changeDefinition(id, { ...DEF, done: 'Looks right, light and dark.' })]);
  await exchange();
  for (const side of [here, there]) {
    const agent = await side.agent(id);
    expect(agent.text).toMatchObject({ text: 'Draw first, then write it up.', version: 2 });
    expect(agent.versions).toMatchObject([{ text: 'Draw first.', version: 1 }]);
    expect(agent.def.done).toBe('Looks right, light and dark.');
  }

  await there.changeDefinition(id, { ...DEF, role: role.id, name: 'Shop QA' });
  await exchange();
  expect((await here.agent(id)).def).toMatchObject({ role: role.id, name: 'Shop QA' });

  await there.delete(id);
  await exchange();
  expect((await here.view()).agents).toEqual([]);
});

it('carries a PagerDuty channel whole, and one of a kind neither knows as it is, without a key shape', async () => {
  const { laptop, mini } = await account({}, { agents: true });
  const pager = { name: 'On call', kind: 'pagerduty', secret: 'notify-channel-on-call', secretId: 'v1', region: 'eu' };
  const newer = { name: 'Future', kind: 'carrier-pigeon', secret: 'coop', loft: { row: 3 } };
  await new AgentsService(laptop.workspace.agents).setChannel('On call', pager, { owns: true });
  await laptop.workspace.agents.set({ 'ch|future': newer, 'ch|leak': { ...newer, name: 'Leak', note: `glpat-${'ABCDEFGHIJK'.repeat(2)}` } });
  await laptop.desk.agents!.run();
  await mini.desk.agents!.run();
  await laptop.desk.agents!.run();
  expect((await new AgentsService(mini.workspace.agents).view()).channels).toEqual([pager]);
  for (const side of [laptop, mini]) expect((await side.workspace.agents.book())['ch|future']![1]).toEqual(newer);
  expect((await mini.workspace.agents.book())['ch|leak']).toBeUndefined();
});

it('carries each computer’s own parts to the other, never a part of a project kept off Kestrel Connect', async () => {
  const { laptop, mini, quiesce } = await account({}, { agents: true });
  laptop.workspace.agentParts.machine = () => laptop.id();
  mini.workspace.agentParts.machine = () => mini.id();
  await laptop.workspace.addProject({ id: 'shop', name: 'Shop', path: '/repos/shop', isGit: false });
  await laptop.workspace.addProject({ id: 'private', name: 'Private', path: '/repos/private', isGit: false });
  await laptop.workspace.addSession({ id: 'drawn', title: 'Draw the cart', agent: 'claude', startedIn: 'shop', ranBy: { id: 'a1', version: 2 } });
  await laptop.workspace.addSession({ id: 'hidden', title: 'Draw the vault', agent: 'claude', startedIn: 'private', ranBy: { id: 'a1', version: 2 } });
  await laptop.desk.setHeld({ keptOff: ['private'] });
  await quiesce();
  await laptop.workspace.agentParts.sentBack('drawn');
  await laptop.workspace.agentParts.finished('drawn');
  await laptop.workspace.agentParts.finished('hidden');
  const exchange = async () => {
    await quiesce();
    await laptop.desk.agents!.parts.run();
    await mini.desk.agents!.parts.run();
    await laptop.desk.agents!.parts.run();
  };
  await exchange();
  const there = await mini.workspace.agentParts.list();
  expect(there.map((p) => [p.session, p.machine, p.done, p.sentBack])).toEqual([['drawn', laptop.id(), true, 1]]);

  // The mini never sends the laptop's part back as its own, and the laptop's own row stays its own.
  await exchange();
  expect((await laptop.workspace.agentParts.list()).map((p) => p.session).sort()).toEqual(['drawn', 'hidden']);
  expect((await mini.workspace.agentParts.list()).map((p) => p.session)).toEqual(['drawn']);
});

describe('Who does what between two desks (shared/account-who.ts)', () => {
  const preset = (id: string, name: string, model: string): ModelPreset => ({ id, name, agent: 'claude', model, effort: '', fast: false });
  const table = (value: Partial<WhoDoesWhat>): WhoDoesWhat => cleanWhoDoesWhat({ ...NOBODY, ...value }, () => 'x');

  it('keeps both desks’ edits to different presets made at once, under ids that are the same on both', async () => {
    const { laptop, mini } = await account({}, { agents: true });
    const exchange = async () => {
      await laptop.desk.agents!.who.run();
      await mini.desk.agents!.who.run();
      await laptop.desk.agents!.who.run();
    };
    await laptop.runtime.whoDoesWhat.set(table({ presets: [preset('everyday', 'Everyday', 'sonnet'), preset('deep', 'Deep', 'opus')], roles: { design: 'deep', build: 'everyday', review: null } }));
    await exchange();
    const shared = await mini.runtime.whoDoesWhat.current();
    expect(shared.presets.map((p) => p.id)).toEqual(['everyday', 'deep']);

    await Promise.all([
      laptop.runtime.whoDoesWhat.set({ ...shared, presets: [{ ...shared.presets[0]!, effort: 'high' }, shared.presets[1]!] }),
      mini.runtime.whoDoesWhat.set({ ...shared, presets: [shared.presets[0]!, { ...shared.presets[1]!, model: 'fable' }] }),
    ]);
    await exchange();
    for (const side of [laptop, mini]) {
      const now = await side.runtime.whoDoesWhat.current();
      expect(now.presets.map((p) => [p.id, p.model, p.effort])).toEqual([['everyday', 'sonnet', 'high'], ['deep', 'fable', '']]);
      expect(now.roles).toEqual({ design: 'deep', build: 'everyday', review: null });
    }
  });

  it('reads a desk’s old setting in once it joins an account that has a book, replacing nothing, and its job finds its preset', async () => {
    const { laptop, mini } = await account({}, { agents: true, jobs: true });
    const exchange = async () => {
      await laptop.desk.agents!.who.run();
      await mini.desk.agents!.who.run();
      await laptop.desk.agents!.who.run();
      await mini.desk.agents!.who.run();
    };
    await laptop.runtime.whoDoesWhat.set(table({ presets: [preset('acct-everyday', 'Everyday', 'sonnet')], roles: { design: null, build: 'acct-everyday', review: null } }));
    await exchange();
    // The Mac mini still has the setting an older copy kept, and a job naming one of its presets by its old id.
    const old = table({ presets: [preset('old-everyday', 'Everyday', 'sonnet'), preset('old-review', 'Review', 'opus')], roles: { design: 'old-everyday', build: null, review: 'old-review' }, reviewers: ['old-review'], instruction: 'Opus reviews.' });
    await mini.persistence.putSetting(OLD_WHO_DOES_WHAT_KEY, JSON.stringify(old));
    await mini.workspace.jobs.change((b, now) => ({ book: bookWithNewJob(b, 'nightly', { at: now, by: mini.id() }, { def: { name: 'Nightly', project: 'example.org/team/repo', prompt: 'Check.', preset: 'old-everyday', timeoutMinutes: 20, needs: [], check: null }, schedule: { from: '2026-01-01T00:00', zone: 'UTC', rule: 'FREQ=DAILY' }, on: [mini.id()], paused: false }, now), answer: undefined }));
    await mini.workspace.whoDoesWhat.takeOld();
    await exchange();
    await mini.runtime.whoDoesWhat.settled();

    for (const side of [laptop, mini]) {
      const now = await side.runtime.whoDoesWhat.current();
      expect(now.presets.map((p) => `${p.name}:${p.id}`)).toEqual(['Everyday:acct-everyday', 'Review:old-review']);
      expect(now.roles).toEqual({ design: 'acct-everyday', build: 'acct-everyday', review: 'old-review' });
      expect(now.instruction).toBe('Opus reviews.');
    }
    expect(await mini.persistence.getSetting(OLD_WHO_DOES_WHAT_KEY)).toBeNull();
    expect(jobOf(await mini.workspace.jobs.book(), 'nightly')!.def.preset).toBe('acct-everyday');
  });
});
