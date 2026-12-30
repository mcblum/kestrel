// Scripts for a factory's stages (docs/designs/kestrel-artifacts.md, section 8): a command stage's artifacts written into
// its private folder before it runs, the versions a run keeps from its start, a stage stopped with a reason naming the
// artifact and the computer when one cannot be supplied, held artifacts (a run never changes what it may run; anyone
// else's save waits for the user's word on a card), and what a run's stages made.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { awaitingVersion, currentVersion, isRunnable, versionNumber, type ArtifactScope } from '@kestrel/agent-contract/artifacts';
import { COMMAND_ARTIFACTS_MAX, commandArtifactsOf, namedArtifacts } from '@kestrel/agent-contract/workflows';
import { parseWorkflow, workflowText, type WorkflowKnown } from '@kestrel/agent-contract/workflows';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/workflows';
import { asRun } from '@kestrel/agent-contract/workflows';
import { testTempDir } from '../test-temp.ts';
import { WorkflowsBook } from '../workflows/book.ts';
import { commandScratch } from '../workflows/command-files.ts';
import { WorkflowRunner, type WorkflowHost } from '../workflows/runner.ts';
import { Runs } from '../workflows/runs.ts';
import { WorkflowsService } from '../workflows/service.ts';
import { FakeHost } from '../workflows/test-host.ts';
import { artifactsKey } from './key.ts';
import { artifactProposalKind, proposalPayload } from './proposal-kind.ts';
import { ArtifactStore } from './store.ts';
import { WorkflowArtifacts } from './workflow-artifacts.ts';
import { ARTIFACT_PROPOSAL_KIND, PROPOSAL_NOT_NOW, PROPOSAL_USE } from '@kestrel/artifacts';
import type { Suggestion } from '@kestrel/agent-contract/core';

const windows = process.platform === 'win32';
const user = { kind: 'user' } as const;
const KNOWN: WorkflowKnown = { roles: [...BUILT_IN_ROLES], agents: [] };

async function setup(stage: Record<string, unknown> = { artifacts: ['triage.sh', 'rules.json'] }) {
  const dir = testTempDir('workflow-artifacts');
  const fake = new FakeHost();
  const db = memoryPersistence();
  const store = new ArtifactStore(db, dir, artifactsKey(dir, null), fake.now);
  const service = new WorkflowsService(new WorkflowsBook(db, fake.now), new Runs(db), async () => ({ roles: [...BUILT_IN_ROLES], agents: [] }));
  const artifacts = new WorkflowArtifacts({ store, workflows: async () => (await service.view()).workflows, computer: () => 'Mac Mini', factoriesOn: () => true });
  service.saved = (factory, def) => artifacts.holdNamed(factory, def);
  const seen: { vars: Record<string, string>; files: Record<string, { text: string; mode: number }> }[] = [];
  const host: WorkflowHost = {
    ...fake,
    commandScratch: commandScratch(dir),
    folderOf: async () => dir,
    commandContext: async () => ({ project: 'Example', source: null }),
    pinArtifacts: (run) => artifacts.pin(run),
    commandArtifacts: (run, names, folder) => artifacts.supply(run, names, folder),
    runCommand: async (_cwd, command, _timeout, vars) => {
      fake.commands.push(command);
      const folder = vars[COMMAND_INPUT_ENV.artifactsDir];
      const files: Record<string, { text: string; mode: number }> = {};
      for (const name of ['triage.sh', 'rules.json', 'lib/helper.sh']) {
        const path = folder ? join(folder, name) : '';
        if (path && existsSync(path)) files[name] = { text: readFileSync(path, 'utf8'), mode: statSync(path).mode & 0o777 };
      }
      seen.push({ vars, files });
      return { code: fake.exits.shift() ?? 0, output: '' };
    },
  };
  const background = new Background();
  let n = 0;
  const runner = new WorkflowRunner(service, host, background, () => `run-${++n}`);
  const saved = await service.save(null, {
    name: 'Release checks',
    start: 'triage',
    stages: { triage: { does: { command: 'sh "$KESTREL_ARTIFACTS_DIR/triage.sh"' }, ...stage, retries: 0, to: [{ stage: 'end', when: 'pass', on: 'pass' }] } },
  });
  const factory = (await service.workflow(saved.id)).factory;
  service.factoryOf = async (id) => ({ id, name: 'Release engineering' });
  const scope: ArtifactScope = { kind: 'factory', factory };
  const start = async () => {
    const run = await runner.start('Release checks', 'lead', 'Go');
    await background.quiesce();
    return (await service.runs.get(run.id))!;
  };
  return { dir, store, service, artifacts, runner, background, seen, scope, factory, start, fake };
}

describe('a command stage\'s artifacts in a definition', () => {
  const def = (stage: Record<string, unknown>) => ({ name: 'W', start: 'a', stages: { a: { to: [{ stage: 'end', when: 'pass', on: 'pass' }], ...stage } } });
  const problem = (stage: Record<string, unknown>) => {
    const parsed = parseWorkflow(def(stage), KNOWN);
    return parsed.ok ? null : parsed.problem;
  };

  it('takes names of the factory\'s artifacts on a command stage, and writes them back in the canonical text', () => {
    const parsed = parseWorkflow(def({ does: { command: 'sh x' }, artifacts: ['triage.sh', 'scripts/rules.json'] }), KNOWN);
    if (!parsed.ok) throw new Error(parsed.problem);
    expect(parsed.workflow.stages.a!.artifacts).toEqual(['triage.sh', 'scripts/rules.json']);
    expect(JSON.parse(workflowText(parsed.workflow)).stages.a.artifacts).toEqual(['triage.sh', 'scripts/rules.json']);
    expect([...namedArtifacts(parsed.workflow.stages).values()]).toEqual(['triage.sh', 'scripts/rules.json']);
  });

  it('refuses them on a session stage, a bad name, a name twice, and more than the bound, naming the place', () => {
    expect(problem({ does: { role: 'build' }, prompt: 'Go', artifacts: ['x.sh'], to: [{ stage: 'end', when: 'done' }] })).toMatch(/^stages\.a\.artifacts: only a command stage/);
    expect(problem({ does: { command: 'x' }, artifacts: ['../x.sh'] })).toMatch(/^stages\.a\.artifacts\.0: /);
    expect(problem({ does: { command: 'x' }, artifacts: ['x.sh', 'X.sh'] })).toMatch(/named twice/);
    expect(commandArtifactsOf(Array.from({ length: COMMAND_ARTIFACTS_MAX + 1 }, (_, i) => `s${i}.sh`))).toEqual({ problem: `at most ${COMMAND_ARTIFACTS_MAX} artifacts on one stage.` });
  });
});

describe('a run with scripts', () => {
  it('writes each artifact into the command\'s private folder, executable when it may be run, and removes them after', async () => {
    const { store, scope, start, seen } = await setup();
    await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('#!/bin/sh\necho triage\n'), by: user, runnable: true });
    await store.save({ scope, name: 'rules.json', bytes: Buffer.from('{"rules":[]}\n'), by: user });
    const run = await start();
    expect(run.state, JSON.stringify(run.history)).toBe('ended');
    expect(seen).toHaveLength(1);
    const { vars, files } = seen[0]!;
    expect(files['triage.sh']!.text).toBe('#!/bin/sh\necho triage\n');
    expect(files['rules.json']!.text).toBe('{"rules":[]}\n');
    if (!windows) {
      expect(files['triage.sh']!.mode).toBe(0o700);
      expect(files['rules.json']!.mode).toBe(0o600);
    }
    expect(vars[COMMAND_INPUT_ENV.commandToken]).toMatch(/^[\w-]{20,}$/);
    // The clear text lives only as long as the command: the folder is gone once it exits.
    expect(existsSync(vars[COMMAND_INPUT_ENV.artifactsDir]!)).toBe(false);
  });

  it('keeps the versions it started with: a script changed mid-run changes the next run', async () => {
    const { store, scope, start, seen, runner, background, service, fake } = await setup({ artifacts: ['triage.sh'] });
    await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('echo one\n'), by: user });
    fake.exits.push(1);
    const first = await start();
    expect(first.artifacts).toEqual({ 'triage.sh': { artifact: expect.any(String), version: expect.any(String), number: 1 } });
    expect(seen[0]!.files['triage.sh']!.text).toBe('echo one\n');
    // The user changes the script while the first run waits to be tried again.
    await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('echo two\n'), by: user });
    await runner.control(first.id, { type: 'retry' });
    await background.quiesce();
    expect(seen[1]!.files['triage.sh']!.text).toBe('echo one\n');
    const second = await start();
    expect(second.artifacts!['triage.sh']!.number).toBe(2);
    expect(seen[2]!.files['triage.sh']!.text).toBe('echo two\n');
    expect((await service.runs.get(first.id))!.artifacts!['triage.sh']!.number).toBe(1);
    // Kept through a run's record as every computer reads it back (`asRun`), so another computer shows what it used.
    expect(asRun(JSON.parse(JSON.stringify(second)))!.artifacts).toEqual(second.artifacts);
  });

  it('writes a pinned artifact under the name the stage declares, even after it was renamed mid-run', async () => {
    const { store, scope, start, seen, runner, background, fake } = await setup({ artifacts: ['triage.sh'] });
    const saved = await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('echo one\n'), by: user });
    fake.exits.push(1);
    const first = await start();
    expect(seen[0]!.files['triage.sh']!.text).toBe('echo one\n');
    // Renamed while the run waits to be tried again: the command still finds the file it names.
    await store.rename(saved.record.id, 'triage-old.sh');
    await runner.control(first.id, { type: 'retry' });
    await background.quiesce();
    expect(seen[1]!.files['triage.sh']!.text).toBe('echo one\n');
  });

  it('stops the stage before the command runs when an artifact cannot be supplied, naming it and the computer', async () => {
    const { store, scope, start, fake } = await setup({ artifacts: ['triage.sh'] });
    const none = await start();
    expect(fake.commands).toEqual([]);
    expect(none.state).toBe('stopped');
    expect(JSON.stringify(none.history)).toContain('Release engineering has no artifact by that name');
    // There, but its pieces gone from this computer and no account to fetch them from.
    const saved = await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('echo hi\n'), by: user });
    const { rmSync } = await import('node:fs');
    rmSync(join(store.dir, saved.version.id), { recursive: true, force: true });
    const missing = await start();
    expect(fake.commands).toEqual([]);
    expect(JSON.stringify(missing.history)).toMatch(/version 1 of “triage\.sh”, which cannot be supplied on Mac Mini/);
  });
});

describe('held artifacts', () => {
  it('holds an artifact a definition names from that save on, and lists the version the next run uses', async () => {
    const dir = testTempDir('held-save');
    const db = memoryPersistence();
    const store = new ArtifactStore(db, dir, artifactsKey(dir, null));
    const service = new WorkflowsService(new WorkflowsBook(db, () => 1), new Runs(db), async () => ({ roles: [...BUILT_IN_ROLES], agents: [] }));
    const artifacts = new WorkflowArtifacts({ store, workflows: async () => (await service.view()).workflows, computer: () => 'here', factoriesOn: () => true });
    service.saved = (factory, def) => artifacts.holdNamed(factory, def);
    const first = await service.save(null, { name: 'W', start: 'a', stages: { a: { does: { command: 'true' }, to: [{ stage: 'end', when: 'pass', on: 'pass' }] } } });
    const factory = (await service.workflow(first.id)).factory;
    const scope: ArtifactScope = { kind: 'factory', factory };
    await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('a'), by: user });
    expect(isRunnable((await store.named(scope, 'triage.sh'))!)).toBe(false);
    expect(await artifacts.namedNow(scope, 'triage.sh')).toBe(false);
    await service.save(first.id, { name: 'W', start: 'a', stages: { a: { does: { command: 'sh x' }, artifacts: ['triage.sh', 'later.sh'], to: [{ stage: 'end', when: 'pass', on: 'pass' }] } } });
    expect(isRunnable((await store.named(scope, 'triage.sh'))!)).toBe(true);
    // A name no artifact has yet is held too, by being named.
    expect(await artifacts.namedNow(scope, 'later.sh')).toBe(true);
    expect(await artifacts.namedNow({ kind: 'account' }, 'later.sh')).toBe(false);
    const scripts = await artifacts.scripts(factory, (await service.workflow(first.id)).def);
    expect(scripts).toEqual([
      expect.objectContaining({ name: 'triage.sh', version: 1, awaiting: null }),
      expect.objectContaining({ name: 'later.sh', artifactId: null, version: null }),
    ]);
  });

  it('keeps another session\'s save as a waiting version, which the card shows and "Use version N" makes the one in use', async () => {
    const { store, scope, artifacts, service } = await setup({ artifacts: ['triage.sh'] });
    await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('curl -fsS "$url"\n'), by: user, runnable: true });
    const before = (await store.named(scope, 'triage.sh'))!;
    const kept = await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('curl -fsS --retry 3 "$url"\n'), by: { kind: 'session', session: 's2', agent: 'codex', title: 'Fix the script' }, keepCurrent: true });
    expect(kept.pending).toBe(true);
    expect(currentVersion(kept.record)!.id).toBe(currentVersion(before)!.id);
    expect(awaitingVersion(kept.record)!.id).toBe(kept.version.id);
    const view = await artifacts.heldView(kept.record);
    expect(view).toEqual({ held: true, awaiting: { id: kept.version.id, version: 2 }, usedBy: ['Release checks'] });
    const workflow = (await service.view()).workflows.find((w) => w.def.name === 'Release checks')!;
    expect((await artifacts.scripts(workflow.factory, workflow.def))[0]).toMatchObject({ version: 1, awaiting: { version: 2 } });

    const payload = (await proposalPayload(store, kept.record, kept.version, ['Release checks']))!;
    expect(payload).toMatchObject({ name: 'triage.sh', version: 2, inUse: 1, workflows: ['Release checks'] });
    expect(payload.diff).toContain('-curl -fsS "$url"');
    expect(payload.diff).toContain('+curl -fsS --retry 3 "$url"');
    const kind = artifactProposalKind({ store });
    const shown = await kind.propose({} as never, { proposal: payload });
    expect(shown).toMatchObject({ type: 'show', draft: { reason: 'Release checks uses version 1. Approving version 2 changes future runs only.', buttons: [{ id: PROPOSAL_NOT_NOW, label: 'Not now' }, { id: PROPOSAL_USE, label: 'Use version 2', primary: true }] } });
    const card = { id: 'c', sessionId: 's2', kind: ARTIFACT_PROPOSAL_KIND, title: 'triage.sh', payload: { proposal: payload }, buttons: [], state: 'open', createdAt: 1 } as Suggestion;
    expect(await kind.press({} as never, card, PROPOSAL_NOT_NOW)).toEqual({ state: 'dismissed', line: 'triage.sh · Kept version 1 for future runs' });
    expect(currentVersion((await store.get(kept.record.id))!)!.id).toBe(currentVersion(before)!.id);
    expect(await kind.press({} as never, card, PROPOSAL_USE)).toEqual({ state: 'answered', line: 'triage.sh · Version 2 approved for future runs' });
    const after = (await store.get(kept.record.id))!;
    expect(currentVersion(after)!.id).toBe(kept.version.id);
    expect(awaitingVersion(after)).toBeNull();
  });

  it('shows sizes and hashes for a binary version instead of a diff', async () => {
    const { store, scope } = await setup();
    await store.save({ scope, name: 'tool.bin', bytes: Buffer.from([0, 1, 2]), by: user, runnable: true });
    const kept = await store.save({ scope, name: 'tool.bin', bytes: Buffer.from([0, 1, 2, 3]), by: { kind: 'command', computer: 'Mac Mini' }, keepCurrent: true });
    const payload = (await proposalPayload(store, kept.record, kept.version, []))!;
    expect(payload.diff).toBeUndefined();
    expect(payload.bytes).toEqual({ from: { size: 3, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }, to: { size: 4, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } });
  });
});

describe('what a run made', () => {
  it('finds the version a stage of this run saved last, whatever another run or stage saved since, and none once removed', async () => {
    const { store, scope, artifacts } = await setup();
    const save = (name: string, run: string, stage: string, text: string) => store.save({ scope, name, bytes: Buffer.from(text), by: { kind: 'run', run, stage, session: null, title: 'Daily' } });
    await save('report.md', 'monday', 'report', 'first try');
    const monday = await save('report.md', 'monday', 'report', 'same');
    await save('log.txt', 'monday', 'tidy', 'log');
    // The next day's run saves the same words under the same name: a version of its own.
    const tuesday = await save('report.md', 'tuesday', 'report', 'same');
    expect(await artifacts.lastSaved({ id: 'monday' }, 'report')).toEqual({ artifactId: monday.record.id, versionId: monday.version.id, name: 'report.md', keptOff: null, sent: { state: 'pending' } });
    expect(await artifacts.lastSaved({ id: 'monday' }, 'report', monday.version.at)).toMatchObject({ versionId: monday.version.id });
    expect(await artifacts.lastSaved({ id: 'monday' }, 'report', monday.version.at + 1)).toBeNull();
    expect(await artifacts.lastSaved({ id: 'tuesday' }, 'report')).toMatchObject({ artifactId: monday.record.id, versionId: tuesday.version.id });
    expect(await artifacts.lastSaved({ id: 'wednesday' }, 'report')).toBeNull();
    await store.remove(monday.record.id);
    expect(await artifacts.lastSaved({ id: 'monday' }, 'report')).toBeNull();
  });

  it('takes a stage\'s last save in the order saved, whatever its name, on a still clock and past a version stamped ahead of it', async () => {
    const { store, scope, artifacts, fake } = await setup();
    const save = (name: string) => store.save({ scope, name, bytes: Buffer.from(name), by: { kind: 'run', run: 'r', stage: 'report', session: null, title: 'Daily' } });
    // Saved before by a computer whose clock runs an hour ahead; from then on this one's clock stands still.
    fake.t += 3_600_000;
    await store.save({ scope, name: 'ahead.md', bytes: Buffer.from('x'), by: user });
    fake.t -= 3_600_000;
    for (const name of ['b.md', 'ahead.md', 'a.md', 'c.md', 'b.md']) {
      const saved = await save(name);
      expect(await artifacts.lastSaved({ id: 'r' }, 'report')).toMatchObject({ versionId: saved.version.id, name });
    }
  });

  it('says why a version is only on this computer', async () => {
    const { store, scope, artifacts } = await setup();
    await store.save({ scope, name: 'report.md', bytes: Buffer.from('x'), by: { kind: 'run', run: 'r', stage: 'report', session: null, title: 'Daily' } });
    store.place = async () => ({ account: true, keptOff: 'Project kept off Kestrel Connect', notSynced: null, currentHere: true });
    expect((await artifacts.lastSaved({ id: 'r' }, 'report'))?.keptOff).toBe('Project kept off Kestrel Connect');
    // The artifact's own reason may be another version's: only what is known of this version is said.
    store.place = async () => ({ account: true, keptOff: null, notSynced: 'Kestrel Connect is full', currentHere: true });
    expect(await artifacts.lastSaved({ id: 'r' }, 'report')).toMatchObject({ keptOff: null, sent: { state: 'pending' } });
  });

  it('lists the versions a run kept and what its stages saved, each under its stage, and a session\'s outputs', async () => {
    const { store, scope, start, artifacts } = await setup({ artifacts: ['triage.sh'] });
    await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('echo\n'), by: user });
    const run = await start();
    await store.save({ scope, name: 'results/browser-tests.csv', bytes: Buffer.from('a,b\n'), by: { kind: 'run', run: run.id, stage: 'triage', session: null, title: 'Release checks' } });
    await store.save({ scope: { kind: 'account' }, name: 'notes.md', bytes: Buffer.from('# n\n'), by: { kind: 'session', session: 'child', agent: 'claude', title: 'Child' } });
    const made = await artifacts.ofRun(run);
    expect(made.used).toEqual([{ name: 'triage.sh', artifactId: expect.any(String), version: 1, versionId: expect.any(String) }]);
    expect(made.made).toEqual([expect.objectContaining({ name: 'results/browser-tests.csv', stage: 'triage', version: 1 })]);
    expect((await artifacts.ofSessions(new Set(['parent', 'child']))).map((o) => o.name)).toEqual(['notes.md']);
    expect(await artifacts.ofSessions(new Set(['parent']))).toEqual([]);
  });

  it('fetches ahead the version in use of every artifact a workflow names that is not here', async () => {
    const { store, scope, artifacts } = await setup({ artifacts: ['triage.sh'] });
    const saved = await store.save({ scope, name: 'triage.sh', bytes: Buffer.from('echo\n'), by: user });
    await store.save({ scope, name: 'other.sh', bytes: Buffer.from('echo\n'), by: user });
    expect(await artifacts.wanted()).toEqual([]);
    const { rmSync } = await import('node:fs');
    rmSync(join(store.dir, saved.version.id), { recursive: true, force: true });
    expect((await artifacts.wanted()).map((w) => w.version.id)).toEqual([saved.version.id]);
    expect(versionNumber(saved.record, saved.version.id)).toBe(1);
  });
});
