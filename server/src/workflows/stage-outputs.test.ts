// What a stage hands over, through the runner (runner.ts), the pre-made steps and a real command: an agent's values
// checked in the turn that gives them and routing the run, a command's output file, its `env`, a try cut off by a restart
// or retried by hand while its turn goes on, and the run as another computer of the account reads it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { stat } from 'node:fs/promises';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { runScript } from '../project-scripts/run.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { COMMAND_INPUT_ENV as env } from '@kestrel/agent-contract/workflows';
import { arrivingRuns, runsAsFields, runsOfFields, travellingRuns } from '../shared/account-runs.ts';
import { testTempDir } from '../test-temp.ts';
import { WorkflowsBook } from './book.ts';
import { commandScratch } from './command-files.ts';
import { WorkflowRunner, type WorkflowHost } from './runner.ts';
import { Runs } from './runs.ts';
import { WorkflowsService } from './service.ts';
import { StepActions } from './step-actions.ts';
import { stepDeps } from './step-host.ts';
import { FakeHost } from './test-host.ts';

const windows = process.platform === 'win32';
const TOKEN = ['glpat', 'ABCDEFGHIJK'.repeat(2)].join('-');
type Stages = Record<string, Record<string, unknown>>;
const end = [{ stage: 'end' }];

/** Releasing an app: an agent reads the changes, the team is told when they matter, a command ships the version. */
const RELEASE: Stages = {
  read: {
    does: { role: 'build' }, prompt: 'Read what changed.', retries: 1,
    outputs: [{ id: 'version', label: 'Version', kind: 'text', required: true }, { id: 'announce', label: 'Worth announcing', kind: 'toggle' }],
    to: [{ stage: 'announce', when: 'Users will notice', if: { field: 'read.announce', on: true } }, { stage: 'ship', when: 'Nothing to say' }],
  },
  announce: { does: { action: 'notify', channel: 'Team' }, prompt: '<https://app.example.com/releases/{{read.version}}|Version {{read.version}}> is on its way.', to: [{ stage: 'ship' }] },
  ship: { does: { command: './ship.sh' }, env: { VERSION: '{{read.version}}', LABEL: 'v{{read.version}}' }, retries: 0, to: [{ stage: 'end', on: 'pass', when: 'Shipped' }, { stage: 'read', on: 'fail', when: 'Not shipped' }] },
};

describe('what a stage hands over', () => {
  let host: FakeHost & WorkflowHost;
  let background: Background;
  let service: WorkflowsService;
  let runner: WorkflowRunner;
  let posted: unknown[];
  let secrets: Record<string, string>;
  let given: Record<string, string>[];

  const db = { current: memoryPersistence() };
  const runWith = (run: WorkflowHost['runCommand']) => void (host.runCommand = run as typeof host.runCommand);
  /** The runner as a start of Kestrel makes it, over what is stored. */
  const wake = () => {
    background = new Background();
    service = new WorkflowsService(new WorkflowsBook(db.current, () => host.t), new Runs(db.current), async () => ({ roles: [...BUILT_IN_ROLES], agents: [] }));
    runner = new WorkflowRunner(service, host, background, () => 'r1');
    const channels = async () => [{ name: 'Team', kind: 'slack', secret: 'hook' }];
    const deps = { channels, secret: async () => 'https://hooks.example.com/a', transport: { post: async (_url: string, body: unknown) => void posted.push(body) } };
    runner.useActions(new StepActions({ ...stepDeps(deps as unknown as Parameters<typeof stepDeps>[0]), now: () => host.t, current: (id) => service.runs.get(id) }));
  };
  beforeEach(() => {
    db.current = memoryPersistence();
    posted = [];
    given = [];
    secrets = {};
    const dir = testTempDir('stage-outputs');
    host = Object.assign(new FakeHost(), { commandScratch: commandScratch(dir), folderOf: async () => dir, commandSecrets: async () => secrets }) as FakeHost & WorkflowHost;
    const fake = host.runCommand;
    runWith(async (cwd, command, ms, vars, signal, held) => (given.push(vars), fake.call(host, cwd, command, ms, vars, signal, held)));
    wake();
  });

  const start = async (stages: Stages, over: Record<string, unknown> = {}) => {
    await service.save(null, { name: 'Release the app', stages, ...over });
    await runner.start('Release the app', 'lead', 'Ship it.');
    await background.quiesce();
  };
  const current = async () => (await service.runs.get('r1'))!;
  const report = (values: unknown, over: Record<string, unknown> = {}) => runner.report('s1', { outcome: 'done', headline: 'Read', summary: 'Read it.', values, ...over });
  const endTurn = async (session = 's1') => (runner.turnEnded(session, null), background.quiesce());
  /** A command run for real, as the app runs one. */
  const forReal = () => {
    runWith(async (cwd, command, timeoutMs, vars, signal, held) => {
      given.push(vars);
      const actual = await runScript({ kind: 'setup', script: command, cwd, vars, signal, timeoutMs, ...(held ? { secrets: held } : {}) });
      return { code: actual.status === 'ok' ? 0 : actual.status === 'failed' ? (actual.code ?? 1) : 1, output: 'tail' in actual ? actual.tail : '' };
    });
  };

  it('routes the run by the agent\'s toggle, fills the message\'s link, and gives the command the version', async () => {
    await start(RELEASE);
    expect(host.briefs.get('s1')).toContain('- "version" (Version): text');
    expect(await report({ version: '4.2.0', announce: true })).toContain('Recorded: done, on to "announce", which your values picked.');
    await endTurn();
    expect(posted).toEqual([{ text: '<https://app.example.com/releases/4.2.0|Version 4.2.0> is on its way.' }]);
    expect(given[0]).toMatchObject({ VERSION: '4.2.0', LABEL: 'v4.2.0' });
    expect(given[0]).not.toHaveProperty(env.output);
    const run = await current();
    expect(run.state).toBe('ended');
    expect(run.history.map((h) => h.stage)).toEqual(['read', 'announce', 'ship']);
    expect(Object.keys(run.def.stages)).toHaveLength(3);
  });

  it('with the toggle off tells nobody', async () => {
    await start(RELEASE);
    await report({ version: '4.2.0' });
    await endTurn();
    expect(posted).toEqual([]);
    expect((await current()).history.map((h) => h.stage)).toEqual(['read', 'ship']);
  });

  it('refuses values that do not fit in the same turn, saying which, and takes them once they do', async () => {
    await start(RELEASE);
    await expect(report({})).rejects.toThrow('"Version" (version) is required. Report again with "values" that fit.');
    await expect(report(undefined)).rejects.toThrow('is required');
    await expect(report({ version: '1', announce: 'yes' })).rejects.toThrow('"Worth announcing" (announce): answer true or false.');
    await expect(report({ version: '1', other: 1 })).rejects.toThrow('there is no field "other"');
    await expect(report({ version: TOKEN })).rejects.toThrow('looks like it holds a secret');
    await expect(report({ version: '1' }, { to: 'ship' })).rejects.toThrow('Kestrel picks where the work goes');
    expect(runner.holdsReport('s1')).toBe(false);
    await expect(report({ version: '1' })).resolves.toContain('on to "ship"');
  });

  it('keeps no values of a failed report and says so, and refuses values where none are asked for', async () => {
    await start(RELEASE);
    expect(await report({ version: '1' }, { outcome: 'failed' })).toContain('Its values were not kept');
    await endTurn();
    expect((await current()).answers.read).toEqual({ outcome: 'failed', sentBack: 0, failures: 0 });
    db.current = memoryPersistence();
    host.started = [];
    wake();
    await start({ only: { does: { role: 'build' }, prompt: 'Do it.', to: end } });
    await expect(report({ version: '1' }, { to: 'end' })).rejects.toThrow('This stage hands over no values');
    await expect(report({}, { to: 'end' })).resolves.toContain('Recorded: done');
  });

  it('gives a stage come round to again none of what it handed over before', async () => {
    host.exits = [1, 0];
    await start(RELEASE);
    await report({ version: '4.2.0', announce: true });
    await endTurn();
    const back = await current();
    expect(back).toMatchObject({ at: 'read', state: 'running' });
    expect(back.answers.read).not.toHaveProperty('version');
    expect(host.turns.at(-1)!.text).not.toContain('4.2.0');
    await report({ version: '4.2.1' });
    await endTurn();
    expect(given.map((v) => v.VERSION)).toEqual(['4.2.0', '4.2.1']);
  });

  it('retried by hand while its turn goes on, does not take the report of the try before', async () => {
    await start(RELEASE);
    await report({ version: '1.0' });
    await runner.control('r1', { type: 'retry' });
    await endTurn();
    expect(await current()).toMatchObject({ at: 'read', state: 'running' });
    expect((await current()).answers.read ?? {}).not.toHaveProperty('version');
    await report({ version: '2.0' });
    await endTurn();
    expect((await current()).answers.read).toMatchObject({ version: '2.0' });
  });

  it('cut off by a restart, a command\'s stage starts again with nothing handed over', async () => {
    let cut = true;
    runWith((_cwd, _command, _ms, vars) => (given.push(vars), cut ? new Promise(() => {}) : Promise.resolve({ code: 0, output: '' })));
    const url = { id: 'url', label: 'Address', kind: 'text' };
    await service.save(null, { name: 'Release the app', stages: { ship: { does: { command: './ship.sh' }, retries: 0, outputs: [url], to: [{ stage: 'end', when: 'Kept', if: { field: 'ship.url', answered: true } }, { stage: 'again', when: 'No address' }] }, again: { does: { gate: true }, prompt: 'Again?', to: [{ stage: 'ship', when: 'Yes' }, { stage: 'end', when: 'No' }] } } });
    await runner.start('Release the app', 'lead', 'Ship it.');
    // As a run stopped mid-command by an older visit's values would be stored.
    await service.runs.change('r1', (run) => ({ write: { ...run!, answers: { ship: { url: 'https://old.example.com' } } }, answer: undefined }));
    cut = false;
    wake();
    await runner.boot();
    await background.quiesce();
    const run = await current();
    expect(given).toHaveLength(2);
    expect(run).toMatchObject({ at: 'again', state: 'waiting' });
    expect(run.answers.ship ?? {}).not.toHaveProperty('url');
  });

  const build = (command: string, over: Record<string, unknown> = {}): Stages => ({
    build: { does: { command }, retries: 0, outputs: [{ id: 'size', label: 'Size in MB', kind: 'number', min: 0, max: 500, required: true }, { id: 'note', label: 'Note', kind: 'text' }], to: [{ stage: 'look', on: 'pass', when: 'Built' }, { stage: 'broken', on: 'fail', when: 'Not built' }], ...over },
    look: { does: { command: 'true' }, env: { SIZE: '{{build.size}}' }, to: end },
    broken: { does: { gate: true }, prompt: 'What now?', to: [{ stage: 'end', when: 'Leave it' }] },
  });

  it.skipIf(windows)('takes a real command\'s file, for later conditions, texts and commands, and removes it after', async () => {
    forReal();
    await start(build(`test -f "$${env.output}" && printf '{"size": 42, "note": "small"}' > "$${env.output}"`));
    const run = await current();
    expect(run.state, JSON.stringify(run.history)).toBe('ended');
    expect(run.answers.build).toEqual({ size: 42, note: 'small' });
    expect(given[1]!.SIZE).toBe('42');
    await expect(stat(given[0]![env.output]!)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.skipIf(windows).each([
    ['nothing written', 'true', '"Size in MB" (size) is required'],
    ['no JSON', `echo "size=4" > "$${env.output}"`, 'is not JSON'],
    ['too large a file', `head -c 17000 /dev/zero | tr '\\0' ' ' > "$${env.output}"`, 'more than 16 KB'],
    ['a number out of bounds', `echo '{"size": 900}' > "$${env.output}"`, 'a number from 0 to 500'],
  ])('fails the stage with the reason for %s, though the command exits 0', async (_name, command, why) => {
    forReal();
    await start(build(command));
    const run = await current();
    expect(run).toMatchObject({ at: 'broken', state: 'waiting' });
    expect(run.history.at(-1)).toMatchObject({ stage: 'build', outcome: 'failed', to: 'broken', summary: expect.stringContaining(why) });
    expect(run.answers.build).toBeUndefined();
  });

  it.skipIf(windows)('never keeps a Vault secret a command writes into its file', async () => {
    secrets = { API_TOKEN: 'correct-horse-battery' };
    forReal();
    await start(build(`printf '{"size": 1, "note": "using %s"}' "$API_TOKEN" > "$${env.output}"`, { secrets: { API_TOKEN: 'Release key' } }));
    const run = await current();
    expect(run.at).toBe('broken');
    expect(run.history.at(-1)!.summary).toContain('holds the value of the secret API_TOKEN');
    expect(JSON.stringify(run)).not.toContain('correct-horse-battery');
  });

  it.skipIf(windows)('never keeps a key a command writes as a name in its file', async () => {
    secrets = {};
    forReal();
    // The command puts the key together itself, so the definition holds none and it stands only in the file.
    await start(build(`printf '{"size": 1, "%s%s": 1}' ${TOKEN.slice(0, 6)} ${TOKEN.slice(6)} > "$${env.output}"`));
    const run = await current();
    expect(run.at).toBe('broken');
    expect(run.history.at(-1)!.summary).toContain('names a value this stage does not hand over');
    expect(JSON.stringify(run)).not.toContain(TOKEN);
  });

  it('does not run a command whose variable came out with a key shape', async () => {
    await start({ read: { does: { role: 'build' }, prompt: 'Read.', to: [{ stage: 'ship' }] }, ship: { does: { command: './ship.sh' }, env: { NOTE: '{{read.summary}}' }, retries: 0, to: end } });
    await report(undefined, { to: 'ship', summary: TOKEN });
    await endTurn();
    expect(given).toEqual([]);
    expect(await current()).toMatchObject({ state: 'stopped' });
    expect((await current()).history.at(-1)!.summary).toContain('NOTE came out looking like it holds a secret');
  });

  it.skipIf(windows)('hands a value to the shell as data, never as code', async () => {
    forReal();
    const evil = '$(touch pwned); `touch pwned` "; touch pwned; "';
    await start({
      read: { does: { role: 'build' }, prompt: 'Read.', outputs: [{ id: 'title', label: 'Title', kind: 'text' }], to: [{ stage: 'say' }] },
      say: { does: { command: 'printf "%s" "$TITLE"; ls pwned 2>/dev/null || true' }, env: { TITLE: '{{read.title}}' }, to: end },
    });
    await report({ title: evil }, { to: 'say' });
    await endTurn();
    expect((await current()).history.at(-1)!.summary).toBe(`Exit 0. ${evil}`);
  });

  it('reads the same on another computer of the account', async () => {
    host.exits = [0];
    await start(RELEASE);
    await report({ version: '4.2.0', announce: false });
    await endTurn();
    const here = await current();
    const there = runsOfFields(arrivingRuns(JSON.parse(JSON.stringify(travellingRuns(runsAsFields([here]), { me: 'm1', keptOff: [] })))));
    expect(there).toHaveLength(1);
    expect(there[0]!.answers).toEqual(here.answers);
    expect(there[0]!.def).toEqual(here.def);
    expect(there[0]!.def.start).toBe('read');
  });

  it('a verify stage\'s failed claim goes by the first failure way that is open', async () => {
    const showClaims = vi.spyOn(host, 'showClaims');
    host.isVerify = async () => true;
    await start({
      check: { does: { role: 'review' }, prompt: 'Try it.', to: [{ stage: 'end', on: 'pass', when: 'Works' }, { stage: 'hotfix', on: 'fail', when: 'Live', if: { field: 'live', on: true } }, { stage: 'fix', on: 'fail', when: 'Not live' }] },
      hotfix: { does: { command: 'a' }, to: end }, fix: { does: { gate: true }, prompt: 'Fix?', to: [{ stage: 'end', when: 'Later' }] },
    }, { options: [{ id: 'live', label: 'Live', kind: 'toggle' }] });
    host.claims.set('s1', { claims: [{ claim: 'It opens', result: 'fails', how: 'Opened it' }], summary: 'No.' } as never);
    await endTurn();
    expect(await current()).toMatchObject({ at: 'fix' });
    expect(showClaims.mock.calls[0]![3]).toContain('"fix"');
  });
});
