// `kestrel artifacts` (artifacts/cli.ts over artifacts/command.ts): list, get, put and rm with their exits; inside a
// command stage, known by its token, the run's factory by default, the version the run kept, and a run's put to a held
// artifact refused outright. Also the tools' held rule for a name a workflow names, and a draft that carries scripts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { awaitingVersion, currentVersion, isRunnable, type ArtifactScope } from '@kestrel/agent-contract/shared/artifacts';
import { asArtifactCommand, COMMAND_ENDED, type ArtifactCommandRequest } from '../shared/artifact-command.ts';
import { draftOfArgs } from '@kestrel/agent-contract/shared/factory-draft';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/shared/workflow-command-input';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { testTempDir } from '../test-temp.ts';
import { artifactsCli, parseArtifactArgs } from './cli.ts';
import { ArtifactCommands } from './command.ts';
import { artifactsKey } from './key.ts';
import { ArtifactStore } from './store.ts';
import { ArtifactTools, type ArtifactSession } from './tools.ts';

const FACTORY = { id: 'f1', name: 'Release engineering' };
const factory: ArtifactScope = { kind: 'factory', factory: FACTORY.id };
const user = { kind: 'user' } as const;

function setup() {
  const dir = testTempDir('artifacts-cli');
  const work = join(dir, 'work');
  mkdirSync(work, { recursive: true });
  const store = new ArtifactStore(memoryPersistence(), dir, artifactsKey(dir, null));
  const named = new Set<string>(['triage.sh']);
  const run = { id: 'run-1', def: { name: 'Release checks', stages: {} }, inFactory: FACTORY, project: 'p1', artifacts: {} } as unknown as Run;
  const tokens = new Map<string, { run: Run; stage: string }>([['tok', { run, stage: 'triage' }]]);
  const commands = new ArtifactCommands({
    store,
    commandOf: async (token) => tokens.get(token) ?? null,
    projectScope: async (given) => (given.id === 'p1' || given.name?.toLowerCase() === 'app' ? { id: 'account|example.test/app', name: 'App' } : null),
    factories: async () => [FACTORY],
    factoriesOn: () => true,
    scopeName: async (scope) => (scope.kind === 'factory' ? FACTORY.name : scope.kind === 'project' ? 'App' : 'Account'),
    namedNow: async (scope, name) => scope.kind === 'factory' && named.has(name),
    computer: () => 'Mac Mini',
  });
  const out: string[] = [];
  const err: string[] = [];
  const written: Buffer[] = [];
  const cli = (args: string[], env: NodeJS.ProcessEnv = {}) => artifactsCli(args, {
    dataDir: dir, node: true, env, cwd: work,
    out: (t) => out.push(t), err: (t) => err.push(t), write: (b) => written.push(b),
    // Through the wire's shape, as the socket and the listener carry it.
    ask: async (request: ArtifactCommandRequest) => JSON.parse(JSON.stringify(await commands.handle(JSON.parse(JSON.stringify(request))))),
  });
  return { dir, work, store, run, cli, out, err, written, named };
}

describe('kestrel artifacts from a terminal', () => {
  it('parses its words, and refuses what is not one of them', () => {
    expect(parseArtifactArgs(['get', 'triage.sh', '-o', 'x.sh', '--version', '2'])).toEqual({ input: { op: 'get', name: 'triage.sh', version: '2' }, file: 'x.sh', json: false });
    expect(parseArtifactArgs(['list', 'weekly', 'report', '--json'])).toEqual({ input: { op: 'list', words: 'weekly report' }, json: true });
    expect(() => parseArtifactArgs(['put', 'x.md'])).toThrow(/kestrel artifacts/);
    expect(() => parseArtifactArgs(['copy'])).toThrow(/kestrel artifacts/);
    expect(asArtifactCommand({ input: { op: 'put', name: 'x' } })).toBeNull();
  });

  it('puts, lists, gets and removes, with 0, 1 for missing and 2 for a refusal', async () => {
    const { cli, work, out, err, written } = setup();
    writeFileSync(join(work, 'report.md'), '# Week 51\n');
    expect(await cli(['put', 'reports/week-51.md', 'report.md'])).toBe(0);
    expect(out.pop()).toBe('Kept reports/week-51.md as a new artifact in Account.');
    expect(await cli(['list', '--json'])).toBe(0);
    expect(JSON.parse(out.pop()!)).toEqual({ artifacts: [{ name: 'reports/week-51.md', scope: 'Account', kind: 'Markdown', current: 1, versions: 1 }] });
    expect(await cli(['get', 'reports/week-51.md'])).toBe(0);
    expect(written.pop()!.toString()).toBe('# Week 51\n');
    expect(await cli(['get', 'reports/week-51.md', '-o', 'copy.md'])).toBe(0);
    expect(readFileSync(join(work, 'copy.md'), 'utf8')).toBe('# Week 51\n');
    expect(await cli(['get', 'nothing.md'])).toBe(1);
    expect(err.pop()).toMatch(/no artifact named “nothing\.md”/);
    expect(await cli(['put', 'bad/../x.md', 'report.md'])).toBe(2);
    expect(await cli(['put', 'x.md', 'missing.md'])).toBe(2);
    expect(await cli(['rm', 'reports/week-51.md'])).toBe(0);
    expect(await cli(['get', 'reports/week-51.md'])).toBe(1);
  });

  it('keeps a terminal\'s save to a held artifact as a version that waits for the user, never the one in use', async () => {
    const { cli, work, store, out } = setup();
    await store.save({ scope: factory, name: 'triage.sh', bytes: Buffer.from('echo one\n'), by: user, runnable: true });
    writeFileSync(join(work, 'triage.sh'), 'echo two\n');
    expect(await cli(['put', 'triage.sh', 'triage.sh', '--factory', 'Release engineering'])).toBe(0);
    expect(out.pop()).toBe('Kept as version 2 of triage.sh, but it may be run, so the version in use stays version 1 until the user chooses yours.');
    const record = (await store.named(factory, 'triage.sh'))!;
    expect(awaitingVersion(record)!.by).toEqual({ kind: 'command', computer: 'Mac Mini' });
    // Removing is the user's, since the user made a version.
    expect(await cli(['rm', 'triage.sh', '--factory', 'Release engineering'])).toBe(2);
  });
});

describe('kestrel artifacts in a command stage', () => {
  it('uses the run\'s factory, saves as the run and stage, and refuses a put to a held artifact outright', async () => {
    const { cli, work, store, out, err, named } = setup();
    const env = { [COMMAND_INPUT_ENV.commandToken]: 'tok' };
    await store.save({ scope: factory, name: 'triage.sh', bytes: Buffer.from('echo one\n'), by: user });
    writeFileSync(join(work, 'out.csv'), 'a,b\n');
    expect(await cli(['put', 'results/browser-tests.csv', 'out.csv'], env)).toBe(0);
    const made = (await store.named(factory, 'results/browser-tests.csv'))!;
    expect(currentVersion(made)!.by).toEqual({ kind: 'run', run: 'run-1', stage: 'triage', session: null, title: 'Release checks' });
    // Named by a workflow (held), and a name a workflow names that no artifact has yet: both refused, no card.
    writeFileSync(join(work, 'triage.sh'), 'echo changed\n');
    expect(await cli(['put', 'triage.sh', 'triage.sh'], env)).toBe(2);
    expect(err.pop()).toBe('“triage.sh” may be run by a workflow, and a run never changes what it may run. Save your work under another name.');
    named.add('later.sh');
    expect(await cli(['put', 'later.sh', 'triage.sh'], env)).toBe(2);
    expect(currentVersion((await store.named(factory, 'triage.sh'))!)!.size).toBe('echo one\n'.length);
    // It may not reach another factory, and a token whose command ended is refused.
    expect(await cli(['list', '--factory', 'Other'], env)).toBe(2);
    expect(await cli(['list'], { [COMMAND_INPUT_ENV.commandToken]: 'gone' })).toBe(2);
    expect(err.pop()).toBe(COMMAND_ENDED);
    // A run's own output it may remove; what the user made it may not.
    expect(await cli(['rm', 'results/browser-tests.csv'], env)).toBe(0);
    expect(await cli(['rm', 'triage.sh'], env)).toBe(2);
    expect(out.length).toBeGreaterThan(0);
  });

  it('reads an artifact its run kept at the kept version', async () => {
    const { cli, store, run, written } = setup();
    const one = await store.save({ scope: factory, name: 'rules.json', bytes: Buffer.from('{"v":1}'), by: user });
    await store.save({ scope: factory, name: 'rules.json', bytes: Buffer.from('{"v":2}'), by: user });
    (run as { artifacts: Run['artifacts'] }).artifacts = { 'rules.json': { artifact: one.record.id, version: one.version.id, number: 1 } };
    const env = { [COMMAND_INPUT_ENV.commandToken]: 'tok' };
    expect(await cli(['get', 'rules.json'], env)).toBe(0);
    expect(written.pop()!.toString()).toBe('{"v":1}');
    expect(await cli(['get', 'rules.json', '--version', '2'], env)).toBe(0);
    expect(written.pop()!.toString()).toBe('{"v":2}');
  });
});

describe('the tools and a name a workflow names', () => {
  it('refuses a stage session\'s save outright, and raises the card for anyone else\'s', async () => {
    const dir = testTempDir('artifact-tools-held');
    const work = join(dir, 'work');
    mkdirSync(work, { recursive: true });
    const store = new ArtifactStore(memoryPersistence(), dir, artifactsKey(dir, null));
    const proposed: string[] = [];
    let session: ArtifactSession = { sessionId: 's1', title: 'Fix the script', agent: 'codex', othersReview: false, readsOnly: false, project: null, factories: [FACTORY], stage: null, factoriesOn: true };
    const tools = new ArtifactTools({
      store,
      session: async () => session,
      fileFor: async (_id, path) => ({ path: join(work, path), size: readFileSync(join(work, path)).length }),
      attachmentsDir: () => join(dir, 'attachments'),
      hasCard: () => false,
      showCard: () => undefined,
      scopeName: async () => FACTORY.name,
      namedNow: async (scope, name) => scope.kind === 'factory' && name === 'triage.sh',
      proposeHeld: async (_id, record, version) => void proposed.push(`${record.id}:${version.id}`),
    });
    await store.save({ scope: factory, name: 'triage.sh', bytes: Buffer.from('echo one\n'), by: user });
    writeFileSync(join(work, 'triage.sh'), 'echo two\n');
    const saved = await tools.hostFor('s1').artifactSave({ path: 'triage.sh', scope: 'factory' });
    expect(saved.text).toMatch(/the version in use stays version 1/);
    expect(proposed).toHaveLength(1);
    session = { ...session, stage: { run: 'run-1', stage: 'fix', factory: FACTORY.id } };
    expect(await tools.hostFor('s1').artifactSave({ path: 'triage.sh' })).toEqual({ isError: true, text: '“triage.sh” may be run by a workflow, and a run never changes what it may run. Save your work under another name.' });
    expect(proposed).toHaveLength(1);
  });
});

describe('a draft that carries scripts', () => {
  it('takes scripts as text, bounded and named as artifacts are', () => {
    const read = draftOfArgs({ title: 'Release engineering', artifacts: [{ name: 'triage.sh', content: '#!/bin/sh\necho hi\n', description: 'Triage' }] });
    expect(read).toMatchObject({ ok: true, draft: { artifacts: [{ name: 'triage.sh', content: '#!/bin/sh\necho hi\n', description: 'Triage' }] } });
    expect(draftOfArgs({ title: 'x', artifacts: [{ name: '../x', content: 'a' }] })).toMatchObject({ ok: false, problem: expect.stringMatching(/^artifacts\[0\]: /) });
    expect(draftOfArgs({ title: 'x', artifacts: [{ name: 'x.sh' }] })).toMatchObject({ ok: false, problem: expect.stringMatching(/give its whole text/) });
  });

  it('marks what a draft saves as may be run', async () => {
    const dir = testTempDir('draft-save');
    const db = memoryPersistence();
    const store = new ArtifactStore(db, dir, artifactsKey(dir, null));
    let tellLater: (() => void) | null = null;
    await db.transaction(async (tx) => {
      const { told } = await store.saveIn(tx, { scope: factory, name: 'triage.sh', bytes: Buffer.from('echo\n'), by: user, runnable: true });
      tellLater = told;
    });
    tellLater!();
    expect(isRunnable((await store.named(factory, 'triage.sh'))!)).toBe(true);
    // A transaction that does not commit leaves no record, and its pieces are discarded.
    await expect(db.transaction(async (tx) => {
      const { discard } = await store.saveIn(tx, { scope: factory, name: 'rules.json', bytes: Buffer.from('{}'), by: user, runnable: true });
      discard();
      throw new Error('no');
    })).rejects.toThrow('no');
    expect(await store.named(factory, 'rules.json')).toBeNull();
  });
});
