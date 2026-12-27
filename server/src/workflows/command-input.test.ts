import { runNotice } from '@kestrel/agent-contract/workflows';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { runScript } from '../project-scripts/run.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { COMMAND_INPUT_ENV as env } from '@kestrel/agent-contract/workflows';
import { quiesce } from '../test-agent.ts';
import { testTempDir } from '../test-temp.ts';
import { WorkflowsBook } from './book.ts';
import { commandScratch } from './command-files.ts';
import { WorkflowRunner, type WorkflowHost } from './runner.ts';
import { Runs } from './runs.ts';
import { WorkflowsService } from './service.ts';
import { FakeHost } from './test-host.ts';

const text = 'outside </what_came_in> $(echo evaluated) & | "quoted" %PATH%';
const windows = process.platform === 'win32';
const print = windows
  ? `echo %${env.json}% & type "%${env.json}%" & type "%${env.text}%"`
  : `printf '%s\\n' "$${env.json}"; cat "$${env.json}" "$${env.text}"`;

async function setup(command: string, runCommand: WorkflowHost['runCommand'], gate = false, mode?: 'notes' | 'quiet', endSuccessfullyOn?: number[]) {
  const dir = testTempDir('workflow-command');
  const fake = new FakeHost();
  const delivered: { session: string; text: string }[] = [];
  const host: WorkflowHost = {
    ...fake,
    commandScratch: commandScratch(dir),
    folderOf: async () => dir,
    commandContext: async () => ({ project: 'Example', source: null }),
    runCommand,
    deliverRunNote: async (session, note) => void delivered.push({ session, text: note.text }),
  };
  const db = memoryPersistence();
  const service = new WorkflowsService(new WorkflowsBook(db, fake.now), new Runs(db), async () => ({ roles: [...BUILT_IN_ROLES], agents: [] }));
  const background = new Background();
  const runner = new WorkflowRunner(service, host, background, () => 'run-1');
  const saved = await service.save(null, {
    name: 'Process input',
    ...(mode === 'quiet' ? { quiet: true } : {}),
    options: [{ id: 'mode', label: 'Mode', kind: 'text' }],
    start: gate ? 'prepare' : 'command',
    stages: {
      ...(gate ? { prepare: { does: { role: 'build' }, prompt: 'Prepare.', to: [{ stage: 'check' }] }, check: { does: { gate: true }, prompt: 'Continue?', form: [{ id: 'okay', label: 'Okay', kind: 'toggle' }], to: [{ stage: 'command', when: 'Continue' }] } } : {}),
      command: { does: { command }, endSuccessfullyOn, to: [{ stage: mode === 'notes' ? 'next' : 'end' }] },
      ...(mode === 'notes' ? { next: { does: { role: 'build' }, prompt: 'Continue.', to: [{ stage: 'end' }] } } : {}),
    },
  });
  service.factoryOf = async () => ({ id: 'factory', name: 'Factory' });
  return { dir, host, fake, delivered, service, background, runner, saved };
}

describe('a command and a restart', () => {
  it('waits while a restart is about to happen, runs once when it did not, and is left to the next start when it did', async () => {
    const opens: ((yes: boolean) => void)[] = [];
    const wait = () => new Promise<boolean>((resolve) => void opens.push(resolve));
    let ran = 0;
    const world = () => setup('check', async () => (ran++, { code: 0, output: '' }));
    const state = async (w: Awaited<ReturnType<typeof world>>) => (await w.service.runs.list())[0]!.state;
    // The restart did not happen.
    const released = await world();
    released.host.mayStart = wait;
    await released.runner.start('Process input', 'lead', text, { mode: 'quick' });
    expect(ran).toBe(0);
    released.host.mayStart = () => true;
    opens[0]!(true);
    await quiesce(released);
    expect(ran).toBe(1);
    expect(await state(released)).toBe('ended');
    // It did: the command never began, its run stands at it, and the next start runs it.
    const restarted = await world();
    restarted.host.mayStart = wait;
    await restarted.runner.start('Process input', 'lead', text, { mode: 'quick' });
    opens[1]!(false);
    await quiesce(restarted);
    expect(ran).toBe(1);
    expect(await state(restarted)).toBe('running');
    restarted.host.mayStart = () => true;
    await restarted.runner.boot();
    await quiesce(restarted);
    expect(ran).toBe(2);
    expect(await state(restarted)).toBe('ended');
  });
});

describe('command stage input files', () => {
  it('checks the selected workflow’s computer before starting any arrival stage', async () => {
    const { runner, service, saved, fake } = await setup('check', async () => ({ code: 0, output: '' }), true);
    const workflow = await service.workflow(saved.id);
    await service.save(saved.id, { ...workflow.def, on: ['Worker'] });
    const start = () => runner.startArrival({ factory: workflow.factory, kind: 'you', text, key: 'request', data: {}, from: 'factory', id: 'request' },
      { workflow: saved.id, project: 'example.com/app' }, null);
    await expect(start()).rejects.toThrow(/runs on Worker.*Choose a workflow that runs on this computer for it/);
    expect(await service.runs.list()).toEqual([]);
    expect(fake.leads).toHaveLength(0);
    runner.computerNames = () => ['Worker'];
    await expect(start()).resolves.toMatchObject({ state: 'running', machine: 'm1' });
  });

  it.each(['hook', 'ticket', 'typed'] as const)('reads a %s start in a real command', async (kind) => {
    let file = '';
    const source = { name: 'Incoming work', at: 519 };
    const data = { count: 3 };
    const options = { mode: 'quick' };
    const { dir, runner, background, service, saved } = await setup(print, async (cwd, command, timeoutMs, vars, signal) => {
      file = vars[env.json]!;
      expect(command).toBe(print);
      expect(cwd).toBe(dir);
      expect(isAbsolute(file)).toBe(true);
      expect(relative(dir, file)).toMatch(/^\.\./);
      expect(vars).toEqual({
        [env.json]: file, [env.text]: expect.any(String), [env.report]: expect.any(String), [env.run]: 'run-1',
        [env.workflow]: 'Process input', [env.factory]: 'Factory', [env.factoryId]: 'factory', [env.project]: 'Example', [env.stage]: 'command',
        // Who `kestrel artifacts` speaks for: a token for this command alone (kestrel-artifacts.md, section 18).
        [env.commandToken]: expect.stringMatching(/^[\w-]{20,}$/),
      });
      const body = await readFile(file, 'utf8');

      expect(JSON.parse(body)).toEqual({
        text, data: kind === 'typed' ? {} : data, from: { kind: kind === 'typed' ? 'session' : kind, name: kind === 'typed' ? null : source.name },
        arrival: kind === 'typed' ? null : { id: 'watermark', at: source.at },
        options, answers: { prepare: { outcome: 'done', sentBack: 0, failures: 0 }, check: { okay: true } },
      });
      expect(await readFile(vars[env.text]!, 'utf8')).toBe(text);
      if (!windows) {
        expect((await stat(dirname(file))).mode & 0o777).toBe(0o700);
        for (const path of [file, vars[env.text]!, vars[env.report]!]) expect((await stat(path)).mode & 0o777).toBe(0o600);
        const actual = await runScript({ kind: 'setup', script: "env | grep -Fq 'outside </what_came_in>'", cwd, vars });
        expect(actual).toMatchObject({ status: 'failed', code: 1 });
      }
      const actual = await runScript({ kind: 'setup', script: command, cwd, vars, signal, timeoutMs });
      expect(actual.status).toBe('ok');
      expect(actual.tail).toContain(file);
      expect(actual.tail).toContain(body + text);
      return { code: 0, output: actual.tail };
    }, true);
    if (kind === 'typed') {
      await runner.start('Process input', 'lead', text, options);
    } else {
      const workflow = await service.workflow(saved.id);
      await runner.startFromInput({ factory: workflow.factory, input: 'internal-input-id', text, data, key: 'private-dedup-key',
        from: { kind, label: 'private source identifier', repository: null } },
        { workflow: saved.id, project: 'example.com/app', options }, 'watermark', source);
    }
    const session = kind === 'typed' ? 's1' : 'lead1';
    await runner.report(session, { outcome: 'done', to: 'check', headline: 'Stage reported', summary: 'Prepared.' });
    runner.turnEnded(session, null);
    await background.quiesce();
    await runner.control('run-1', { type: 'answer', stage: 'check', to: 'command', answers: { okay: true } });
    await background.quiesce();
    const finished = (await service.runs.get('run-1'))!;
    expect(finished.state, JSON.stringify(finished.history)).toBe('ended');
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.skipIf(windows)('keeps what a real command wrote to its report file as the run\'s report, apart from its output', async () => {
    const script = `printf '{"long":"json"}'; printf 'All 8 versions passed\\nDeferred: 9\\n' > "$${env.report}"`;
    const { runner, background, service } = await setup(script, async (cwd, command, timeoutMs, vars, signal) => {
      const actual = await runScript({ kind: 'setup', script: command, cwd, vars, signal, timeoutMs });
      return { code: actual.status === 'ok' ? 0 : 1, output: actual.tail };
    });
    await runner.start('Process input', 'lead', 'Start');
    await background.quiesce();
    const run = (await service.runs.get('run-1'))!;
    expect(run.state).toBe('ended');
    expect(run.history.at(-1)).toMatchObject({ outcome: 'passed', summary: 'Exit 0. {"long":"json"}', report: 'All 8 versions passed\nDeferred: 9' });
    expect(run.stages.command?.report?.summary).toBe('All 8 versions passed\nDeferred: 9');
  });

  it.skipIf(windows)('leaves the report out when the command wrote nothing to it', async () => {
    const { runner, background, service } = await setup('echo done', async (cwd, command, timeoutMs, vars, signal) => {
      const actual = await runScript({ kind: 'setup', script: command, cwd, vars, signal, timeoutMs });
      return { code: 0, output: actual.tail };
    });
    await runner.start('Process input', 'lead', 'Start');
    await background.quiesce();
    const step = (await service.runs.get('run-1'))!.history.at(-1)!;
    expect(step.summary.startsWith('Exit 0.')).toBe(true);
    expect(step).not.toHaveProperty('report');
  });

  it('records a run note during a command and delivers it only when the next session starts', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const { runner, background, service, delivered, fake } = await setup('wait', async () => {
      await pending;
      return { code: 0, output: '' };
    }, false, 'notes');
    await runner.start('Process input', 'lead', 'Start');
    const event = { type: 'run-note' as const, request: { run: 'run-1', factory: 'factory', id: 'note-1', fromId: 's-outside', fromTitle: 'Triage', note: 'Include this ticket.' } };
    try {
      await runner.control('run-1', event);
      expect((await service.runs.get('run-1'))?.notes).toMatchObject([{ text: 'Include this ticket.', session: null }]);
      expect(delivered).toEqual([]);
      expect(fake.started).toEqual([]);
    } finally {
      release();
    }
    await background.quiesce();
    expect(delivered).toEqual([{ session: 's1', text: 'Include this ticket.' }]);
    await runner.control('run-1', { ...event, request: { ...event.request, id: 'note-2', note: 'Another ticket.' } });
    // Answered once it is stored; the session is given it right after.
    await background.quiesce();
    expect(delivered).toEqual([{ session: 's1', text: 'Include this ticket.' }, { session: 's1', text: 'Another ticket.' }]);
    expect((await service.runs.get('run-1'))?.notes).toMatchObject([{ id: 'note-1', session: 's1' }, { id: 'note-2', session: 's1' }]);
    expect(fake.turns).toEqual([]);
  });

  it.each([false, true])('only accepts a matching exit from the command itself (synthetic %s)', async (synthetic) => {
    const { runner, background, service, fake } = await setup('probe', async () => ({ code: 124, synthetic, output: '' }), false, 'notes', [124]);
    await runner.start('Process input', 'lead', 'Start');
    await background.quiesce();
    const run = (await service.runs.get('run-1'))!;
    expect(run.state).toBe(synthetic ? 'stopped' : 'ended');
    expect(run.history.at(-1)?.outcome).toBe(synthetic ? 'exited' : 'passed');
    expect(fake.started).toEqual([]);
  });

  it.each([0, 7])('a quiet workflow exit %s still reports to its calling session', async (code) => {
    const { runner, background, service, fake } = await setup('check', async () => ({ code, output: '' }), false, 'quiet');
    await runner.start('Process input', 'lead', 'Start');
    await background.quiesce();
    const run = (await service.runs.get('run-1'))!;
    expect(run.def.quiet).toBe(true);
    expect(run.state).toBe(code === 0 ? 'ended' : 'stopped');
    if (code === 0) expect(runNotice(run)).toBeNull();
    else expect(runNotice(run)?.kind).toBe('failed');
    expect(fake.told).toHaveLength(1);
  });

  it.each(['failed', 'stopped'] as const)('removes files when a command is %s', async (outcome) => {
    let file = '';
    const { runner, background, service } = await setup('exit 1', async (_cwd, _command, _ms, vars, signal) => {
      file = vars[env.json]!;
      if (outcome === 'stopped') await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      return { code: 1, output: '' };
    });
    await runner.start('Process input', 'lead', text);
    if (outcome === 'stopped') {
      expect(await readFile(file, 'utf8')).toContain('outside');
      await runner.control('run-1', { type: 'stop', reason: 'Stopped by user' });
    }
    await background.quiesce();
    expect((await service.runs.get('run-1'))!.state).toBe('stopped');
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes scratch files left by a previous server', async () => {
    const { runner, host } = await setup('exit 1', async () => ({ code: 1, output: '' }));
    const folder = join(host.commandScratch!, 'run-old');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, 'arrival.txt');
    await writeFile(file, text, { mode: 0o600 });
    await runner.boot();
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
