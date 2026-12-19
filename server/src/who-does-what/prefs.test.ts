// Who does what's one way in (prefs.ts) over the account's book (book.ts): the old per-computer setting read into the
// book once and deleted with that write, a save that stamps only what changed, and a job and an agent still finding
// their preset after this computer's ids were folded into the account's.
import { expect, it } from 'vitest';
import { AgentsBook } from '../agent-book/book.ts';
import { JobsBook } from '../jobs/book.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { agentOf, agentRunners, bookWithNewAgent, type AgentDefinition } from '@kestrel/agent-contract/shared/account-agents';
import { bookWithNew, jobOf, LOCAL_JOB_MACHINE, type JobFields } from '../shared/account-jobs.ts';
import { bookWithWho, keptWho } from '../shared/account-who.ts';
import { cleanWhoDoesWhat, NOBODY, type ModelPreset, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { OLD_WHO_DOES_WHAT_KEY, WhoBook } from './book.ts';
import { WhoDoesWhatPrefs } from './prefs.ts';

const preset = (id: string, name: string, model: string): ModelPreset => ({ id, name, agent: 'claude', model, effort: '', fast: false });
const who = (value: Partial<WhoDoesWhat>): WhoDoesWhat => cleanWhoDoesWhat({ ...NOBODY, ...value }, () => 'x');
const old = who({ presets: [preset('old-everyday', 'Everyday', 'sonnet'), preset('old-deep', 'Deep', 'opus')], roles: { design: 'old-deep', build: 'old-everyday', review: null } });

const job: JobFields = {
  def: { name: 'Nightly', project: 'example.org/team/repo', prompt: 'Check the build.', preset: 'old-everyday', timeoutMinutes: 20, needs: [], check: null },
  schedule: { from: '2026-01-01T00:00', zone: 'UTC', rule: 'FREQ=DAILY' },
  on: [LOCAL_JOB_MACHINE], paused: false,
};
// Written before ids were the account's: the preset by its name alone.
const agentDef: AgentDefinition = { name: 'Shop Build', role: 'build', factory: 'my-factory', scope: 'all', runner: { preset: 'deep' }, fallbacks: [{ preset: 'Everyday' }], servers: [], done: '', run: null };

it('reads the old setting into the book once, deleting it in the same write, and serves it as before', async () => {
  const db = memoryPersistence();
  await db.putSetting(OLD_WHO_DOES_WHAT_KEY, JSON.stringify(old));
  const prefs = new WhoDoesWhatPrefs({ book: new WhoBook(db) });
  expect(await prefs.current()).toEqual(old);
  expect(await db.getSetting(OLD_WHO_DOES_WHAT_KEY)).toBeNull();
  const book = await prefs.book.book();
  await prefs.book.takeOld();
  expect(await prefs.book.book()).toEqual(book);
});

it('stamps only what a save changed', async () => {
  const prefs = new WhoDoesWhatPrefs();
  await prefs.set(old);
  const before = await prefs.book.book();
  await prefs.set({ ...old, presets: [old.presets[0]!, { ...old.presets[1]!, effort: 'high' }] });
  const after = await prefs.book.book();
  expect(Object.keys(after).filter((key) => after[key]![0] !== before[key]![0])).toEqual(['p|old-deep']);
});

it('points a job and an agent at the account’s preset once this computer’s is folded into it', async () => {
  const db = memoryPersistence();
  await db.putSetting(OLD_WHO_DOES_WHAT_KEY, JSON.stringify(old));
  const book = new WhoBook(db);
  // The account's book arrived before the first reading: the same Everyday under its own id, and Build set.
  const account = who({ presets: [preset('acct-everyday', 'Everyday', 'sonnet')], roles: { design: null, build: 'acct-everyday', review: null } });
  await book.change((b, now) => ({ book: bookWithWho(b, account, now), answer: undefined }));
  const jobs = new JobsBook(db);
  const agents = new AgentsBook(db);
  await jobs.change((b, now) => ({ book: bookWithNew(b, 'nightly', { at: now, by: LOCAL_JOB_MACHINE }, job, now), answer: undefined }));
  await agents.change((b, now) => ({ book: bookWithNewAgent(b, 'builder', { at: now, by: 'local' }, agentDef, 'Build it.', now), answer: undefined }));
  const prefs = new WhoDoesWhatPrefs({ book, refs: { jobs, agents } });
  await prefs.settled();
  // The sync's pass settles the merged book (agents-sync.ts `whoPart`).
  await book.change((b, now) => ({ book: keptWho(b, now), answer: undefined }));
  await prefs.settled();

  const table = await prefs.current();
  expect(table.presets.map((p) => p.id)).toEqual(['acct-everyday', 'old-deep']);
  expect(table.roles).toEqual({ design: 'old-deep', build: 'acct-everyday', review: null });
  const nightly = jobOf(await jobs.book(), 'nightly')!;
  expect(nightly.def.preset).toBe('acct-everyday');
  expect(table.presets.find((p) => p.id === nightly.def.preset)?.name).toBe('Everyday');
  const builder = agentOf(await agents.book(), 'builder')!;
  expect(builder.def.runner).toEqual({ preset: 'Deep', id: 'old-deep' });
  expect(builder.def.fallbacks).toEqual([{ preset: 'Everyday', id: 'acct-everyday' }]);
  expect(agentRunners(builder, table.presets).map((p) => p.id)).toEqual(['old-deep', 'acct-everyday']);

  // Renamed later, the agent still finds it by id, and its words follow the name.
  await prefs.set({ ...table, presets: table.presets.map((p) => (p.id === 'old-deep' ? { ...p, name: 'Deep work' } : p)) });
  await prefs.settled();
  const renamed = agentOf(await agents.book(), 'builder')!;
  expect(renamed.def.runner).toEqual({ preset: 'Deep work', id: 'old-deep' });
});
