import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandHelper, CommandQueue, Commands, commandLabel, inBackground, waitedFor } from './index.ts';
import { HELPER_PROGRAM } from './helper-program.ts';

// Only for a test that hangs. Nothing below depends on how fast a process starts or answers: what must have happened
// is waited for, and a helper is given up on only when the test says it hangs (`impatient`).
vi.setConfig({ testTimeout: 60_000 });
const SOON = { timeout: 30_000, interval: 20 };

const NODE = process.execPath;
const js = (source: string, ...rest: string[]) => ['-e', source, '--', ...rest];
/** Not one that ended and waits for the system to reap it. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return process.platform !== 'linux' || !/\) [ZX] [^)]*$/.test(readFileSync(`/proc/${pid}/stat`, 'latin1'));
  } catch {
    return false;
  }
};
const gone = (pid: number) => vi.waitFor(() => expect(alive(pid)).toBe(false), SOON);

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kestrel-commands-'));
  dirs.push(dir);
  return dir;
};
const helpers: CommandHelper[] = [];
/** The helper has said which process each of its commands is: the server knows what to end. */
const marked = (helper: CommandHelper) => vi.waitFor(() => {
  const running = [...helper['running'].values()];
  expect(running.length > 0 && running.every((command) => command.mark !== null)).toBe(true);
}, SOON);
const withHelper = (queue?: CommandQueue) => {
  const helper = new CommandHelper();
  helpers.push(helper);
  const commands = new Commands(queue);
  commands.useHelper(helper);
  return { helper, commands };
};
afterEach(() => {
  for (const helper of helpers.splice(0)) if (helper.pid) process.kill(helper.pid, 'SIGKILL');
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// The same answers whichever process starts the command: `execFile`'s.
for (const way of ['helper', 'here'] as const) {
  describe(`a command started by ${way === 'helper' ? 'the helper' : 'this process'}`, () => {
    const make = () => (way === 'helper' ? withHelper().commands : new Commands());

    it('gets its arguments, folder, environment and input, and answers both streams', async () => {
      const dir = temp();
      const { stdout, stderr } = await make().run(NODE, js(`let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{console.log(JSON.stringify([process.argv.slice(1),require('fs').realpathSync(process.cwd()),process.env.ONLY,process.env.KESTREL_NOT_GIVEN??null,i]));console.error('é said')})`, 'a b', '$X'), { cwd: dir, env: { ONLY: 'this' }, input: 'typed ü' });
      const [args, cwd, only, notGiven, input] = JSON.parse(stdout);
      expect(args).toEqual(['a b', '$X']);
      expect(cwd.endsWith(dir.split('/').at(-1)!)).toBe(true);
      expect([only, notGiven, input]).toEqual(['this', null, 'typed ü']);
      expect(stderr).toBe('é said\n');
    });

    it('runs in the environment this process has at that moment', async () => {
      const commands = make();
      await commands.run(NODE, ['--version']);
      process.env.KESTREL_COMMANDS_TEST = 'later';
      try {
        expect((await commands.run(NODE, js('process.stdout.write(process.env.KESTREL_COMMANDS_TEST)'))).stdout).toBe('later');
      } finally {
        delete process.env.KESTREL_COMMANDS_TEST;
      }
    });

    it('fails as execFile does: exit code, what was printed, a missing program, a missing folder, a bad argument', async () => {
      const commands = make();
      await expect(commands.run(NODE, js(`console.log('out');console.error('why');process.exit(3)`))).rejects.toMatchObject({ code: 3, killed: false, stdout: 'out\n', stderr: 'why\n', message: expect.stringContaining('Command failed: ') });
      expect((await commands.answer('kestrel-no-such-program', [])).error).toMatchObject({ code: 'ENOENT', syscall: 'spawn kestrel-no-such-program' });
      expect((await commands.answer(NODE, ['--version'], { cwd: join(temp(), 'none') })).error).toMatchObject({ code: 'ENOENT' });
      expect((await commands.answer(NODE, ['a\0b'])).error).toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
      const quiet = await commands.answer(NODE, js('process.exit(1)'));
      expect(quiet.error!.message.endsWith('\n')).toBe(false);
    });

    it('stops at its output limit, and carries a large output whole', async () => {
      const commands = make();
      expect((await commands.answer(NODE, js(`process.stdout.write('x'.repeat(5000))`), { maxBuffer: 1000 })).error).toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
      const { stdout } = await commands.bytes(NODE, js(`process.stdout.write(Buffer.alloc(3e6, 'abc'))`), { maxBuffer: 4e6 });
      expect(stdout.equals(Buffer.alloc(3e6, 'abc'))).toBe(true);
    });

    it('is ended at its time limit, and at once when aborted', async () => {
      const commands = make();
      const file = join(temp(), 'pid');
      const stay = `require('fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)`;
      expect((await commands.answer(NODE, js(stay, file), { timeout: 700 })).error).toMatchObject({ killed: true, signal: 'SIGTERM' });
      // On a busy computer it may be ended before it wrote anything.
      const ended = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
      if (ended) await gone(ended);
      rmSync(file, { force: true });
      const stop = new AbortController();
      const answer = commands.answer(NODE, js(stay, file), { signal: stop.signal });
      await vi.waitFor(() => expect(readFileSync(file, 'utf8')).not.toBe(''), SOON);
      stop.abort();
      expect((await answer).error).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
      await gone(Number(readFileSync(file, 'utf8')));
      expect(commands.underWay()).toEqual([]);
      expect((await commands.answer(NODE, ['--version'], { signal: stop.signal })).error?.name).toBe('AbortError');
    });
  });
}

describe('the helper process', () => {
  const STAY = `require('fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)`;

  it('starts every command itself, one helper for all of them', async () => {
    const { helper, commands } = withHelper();
    const parents = await Promise.all([1, 2, 3].map(async () => Number((await commands.run(NODE, js('process.stdout.write(String(process.ppid))'))).stdout)));
    expect(new Set(parents)).toEqual(new Set([helper.pid]));
  });

  // Only Linux says for certain which process is the command (orphan.ts).
  it.runIf(process.platform === 'linux')('when it dies, ends what it ran with a reason, leaves nothing running and is replaced', async () => {
    const { helper, commands } = withHelper();
    const file = join(temp(), 'pid');
    const answer = commands.answer(NODE, js(STAY, file));
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).not.toBe(''), SOON);
    await marked(helper);
    const first = helper.pid!;
    process.kill(first, 'SIGKILL');
    const { error } = await answer;
    expect(error).toMatchObject({ code: 'EHELPERSTOPPED' });
    expect(error!.message).not.toContain(file);
    await gone(Number(readFileSync(file, 'utf8')));
    expect((await commands.run(NODE, js(`process.stdout.write('again')`))).stdout).toBe('again');
    expect(helper.pid).not.toBe(first);
  });

  it.runIf(process.platform === 'linux')('when it dies, a command that ignores being asked to stop is ended all the same before its caller hears of it', async () => {
    const { helper, commands } = withHelper();
    const file = join(temp(), 'pid');
    const answer = commands.answer(NODE, js(`process.on('SIGTERM',()=>{});${STAY}`, file));
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).not.toBe(''), SOON);
    await marked(helper);
    process.kill(helper.pid!, 'SIGKILL');
    expect((await answer).error).toMatchObject({ code: 'EHELPERSTOPPED', killed: true });
    expect(alive(Number(readFileSync(file, 'utf8')))).toBe(false);
  });

  it('a command cancelled before a helper took it is cancelled, not done: while the first starts, and while another does', async () => {
    const file = join(temp(), 'ran');
    const write = js(`require('fs').writeFileSync(process.argv[1],'x')`, file);
    const { helper, commands } = withHelper();
    const cancelled = async () => {
      const stop = new AbortController();
      const answer = commands.answer(NODE, write, { signal: stop.signal });
      stop.abort();
      expect((await answer).error).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
    };
    await cancelled();
    await commands.run(NODE, ['--version']);
    const first = helper.pid!;
    process.kill(first, 'SIGKILL');
    await vi.waitFor(() => expect(helper.pid).not.toBe(first), SOON);
    await cancelled();
    await commands.run(NODE, ['--version']);
    expect(() => readFileSync(file)).toThrow();
    expect(commands.underWay()).toEqual([]);
  });

  it('one that dies before it took a command hands it to the next, which runs it once', async () => {
    const file = join(temp(), 'runs');
    let started = 0;
    const helper = new CommandHelper(() => spawn(NODE, ['-e', started++ === 0 ? 'process.exit(1)' : HELPER_PROGRAM], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' }));
    helpers.push(helper);
    const commands = new Commands();
    commands.useHelper(helper);
    expect((await commands.run(NODE, js(`require('fs').appendFileSync(process.argv[1],'x');process.stdout.write('ran')`, file))).stdout).toBe('ran');
    expect([started, readFileSync(file, 'utf8')]).toEqual([2, 'x']);
  });

  /** A helper that is given up on only from `hangs()` until the next one is started, however slow the computer is. */
  const impatient = (start: (nth: number) => string = () => HELPER_PROGRAM) => {
    const patience = { askMs: 20, asks: Infinity, lateMs: 300 };
    const hangs = () => { patience.asks = 3; };
    let started = 0;
    const helper = new CommandHelper(() => {
      patience.asks = Infinity;
      return spawn(NODE, ['-e', start(++started)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' });
    }, patience);
    helpers.push(helper);
    const commands = new Commands();
    commands.useHelper(helper);
    return { helper, commands, hangs, started: () => started };
  };

  it.runIf(process.platform === 'linux')('one that hangs is replaced: what it ran is ended, fails with a reason and is not run again', async () => {
    const { helper, commands, hangs } = impatient();
    const dir = temp();
    const [runs, file] = [join(dir, 'runs'), join(dir, 'pid')];
    // Without a limit, and with one the hung helper cannot enforce.
    const ran = [undefined, 100_000].map((timeout, i) => commands.answer(NODE, js(`require('fs').appendFileSync(process.argv[2],'x');${STAY}`, file + i, runs), { timeout }));
    await vi.waitFor(() => expect([0, 1].map((i) => readFileSync(file + i, 'utf8'))).not.toContain(''), SOON);
    await marked(helper);
    const first = helper.pid!;
    process.kill(first, 'SIGSTOP');
    hangs();
    for (const { error } of await Promise.all(ran)) expect(error).toMatchObject({ code: 'EHELPERSTOPPED', killed: true });
    expect([0, 1].map((i) => alive(Number(readFileSync(file + i, 'utf8'))))).toEqual([false, false]);
    expect((await commands.run(NODE, js(`process.stdout.write('again')`))).stdout).toBe('again');
    expect(helper.pid).not.toBe(first);
    expect(readFileSync(runs, 'utf8')).toBe('xx');
  });

  it.runIf(process.platform === 'linux')('one that hangs while its server is held up past a command’s limit is still replaced, and the command ended', async () => {
    const { helper, commands, hangs } = impatient();
    const file = join(temp(), 'pid');
    const answer = commands.answer('sh', ['-c', 'echo $$ > "$0"; exec sleep 600', file], { timeout: 100_000 });
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).not.toBe(''), SOON);
    await marked(helper);
    process.kill(helper.pid!, 'SIGSTOP');
    // Held up until long past the limit: the next thing the server does is ask.
    const now = performance.now.bind(performance);
    const later = vi.spyOn(performance, 'now').mockImplementation(() => now() + 200_000);
    hangs();
    const { error } = await answer.finally(() => later.mockRestore());
    expect(error).toMatchObject({ code: 'EHELPERSTOPPED', killed: true });
    expect(alive(Number(readFileSync(file, 'utf8')))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('when it dies, a command that had ended but whose output something else still holds is not said to be over', async () => {
    const { helper, commands } = withHelper();
    const file = join(temp(), 'pid');
    helper.warm();
    let exited = false;
    helper['child']!.on('message', (message: { exited?: true }) => { exited ||= message.exited === true; });
    const answer = commands.answer('sh', ['-c', 'sleep 600 & echo $! > "$0"', file]);
    await vi.waitFor(() => expect(exited).toBe(true), SOON);
    process.kill(helper.pid!, 'SIGKILL');
    const { error } = await answer;
    process.kill(Number(readFileSync(file, 'utf8')), 'SIGKILL');
    expect(error).toMatchObject({ code: 'EHELPERSTOPPED', killed: false });
    expect(error!.message).toContain('may still be running');
  });

  it('when it dies, a command is not run again, and its caller hears whether it is known to have ended', async () => {
    const { helper, commands } = withHelper();
    const [runs, file] = [join(temp(), 'runs'), join(temp(), 'pid')];
    const answer = commands.answer(NODE, js(`require('fs').appendFileSync(process.argv[2],'x');${STAY}`, file, runs));
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).not.toBe(''), SOON);
    process.kill(helper.pid!, 'SIGKILL');
    const { error } = await answer;
    const pid = Number(readFileSync(file, 'utf8'));
    const left = alive(pid);
    if (left) process.kill(pid, 'SIGKILL');
    expect(error).toMatchObject({ code: 'EHELPERSTOPPED', killed: !left });
    expect(error!.message).toContain(left ? 'may still be running' : 'was stopped');
    expect((await commands.run(NODE, js(`process.stdout.write('again')`))).stdout).toBe('again');
    expect(readFileSync(runs, 'utf8')).toBe('x');
  });

  it('one that hangs before it is ready hands its commands to the next', async () => {
    const { commands, hangs, started } = impatient((nth) => (nth === 1 ? `process.on('message',()=>{});setInterval(()=>{},1000)` : HELPER_PROGRAM));
    const ran = commands.run(NODE, js(`process.stdout.write('ran')`));
    hangs();
    expect((await ran).stdout).toBe('ran');
    expect(started()).toBe(2);
  });

  it('a command long past its limit fails alone while the helper answers', async () => {
    // Takes commands, says it started them and answers, but ends only the ones without a limit, and those late.
    const deaf = `process.on('message',(m)=>{if(m.ping)return process.send({pong:m.ping});if(m.id&&!m.options.timeout)setTimeout(()=>process.send({id:m.id,done:true}),1500)});process.send({ready:true})`;
    const { helper, commands } = impatient(() => deaf);
    const other = commands.answer('other', []);
    const { error } = await commands.answer('stuck', ['a-value'], { timeout: 100 });
    expect(error).toMatchObject({ code: 'ECOMMANDLATE', killed: false });
    expect(error!.message).toMatch(/^stuck did not end within its time limit/);
    const first = helper.pid;
    expect((await other).error).toBeNull();
    expect(helper.pid).toBe(first);
  });

  it('when none can be started, commands still run', async () => {
    const commands = new Commands();
    commands.useHelper(new CommandHelper(() => spawn(NODE, ['-e', 'process.exit(1)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })));
    expect((await commands.run(NODE, js(`process.stdout.write('here')`))).stdout).toBe('here');
    const broken = new Commands();
    broken.useHelper(new CommandHelper(() => { throw new Error('no'); }));
    expect((await broken.run(NODE, js(`process.stdout.write('here')`))).stdout).toBe('here');
  });

  it.skipIf(process.platform === 'win32')('leaves a stop of the whole group to the server, and ends its commands when the server is killed', async () => {
    const dir = temp();
    const file = join(dir, 'pid');
    const program = join(dir, 'server.mjs');
    writeFileSync(program, `import { Commands, CommandHelper } from ${JSON.stringify(new URL('./index.ts', import.meta.url).href)};
const commands = new Commands(); const helper = new CommandHelper(); commands.useHelper(helper);
void commands.answer(process.execPath, ['-e', ${JSON.stringify(STAY)}, '--', ${JSON.stringify(file)}]);
console.log(String(helper.pid)); setInterval(() => {}, 1000);`);
    const server = spawn(NODE, [program], { stdio: ['ignore', 'pipe', 'inherit'] });
    const helperPid = Number(await new Promise((resolve) => server.stdout.once('data', (d) => resolve(String(d)))));
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).not.toBe(''), SOON);
    const command = Number(readFileSync(file, 'utf8'));
    process.kill(helperPid, 'SIGTERM');
    process.kill(helperPid, 'SIGINT');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([alive(helperPid), alive(command)]).toEqual([true, true]);
    server.kill('SIGKILL');
    await gone(command);
    await gone(helperPid);
  });

  it('does not hold its server open once nothing runs, and shows no command on its own line', async () => {
    const dir = temp();
    const program = join(dir, 'short.mjs');
    writeFileSync(program, `import { Commands, CommandHelper } from ${JSON.stringify(new URL('./index.ts', import.meta.url).href)};
const commands = new Commands(); const helper = new CommandHelper(); commands.useHelper(helper);
const run = commands.run(process.execPath, ['-e', 'setTimeout(()=>{},200)', '--', 'a-value'], { env: { ...process.env, TOKEN_HERE: 'secret-value' } });
if (process.platform === 'linux') { const fs = await import('node:fs'); console.log(fs.readFileSync('/proc/' + helper.pid + '/cmdline', 'utf8')); }
await run; console.log('done');`);
    const child = spawn(NODE, [program], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    expect(await new Promise((resolve) => child.once('exit', resolve))).toBe(0);
    expect(out).toContain('done');
    expect(out).not.toMatch(/a-value|secret-value/);
  });
});

describe('who goes first', () => {
  it('a person goes before background work, which never takes every place', async () => {
    const queue = new CommandQueue({ total: 3, background: 2, placeMs: 60_000 });
    const began: string[] = [];
    const leaves = new Map<string, () => void>();
    const enter = (who: 'person' | 'background', name: string) => queue.enter(who, (leave) => { began.push(name); leaves.set(name, leave); });
    for (const name of ['b1', 'b2', 'b3', 'b4']) enter('background', name);
    expect(began).toEqual(['b1', 'b2']);
    enter('person', 'p1');
    enter('person', 'p2');
    expect(began).toEqual(['b1', 'b2', 'p1']);
    leaves.get('b1')!();
    leaves.get('b1')!();
    expect(began).toEqual(['b1', 'b2', 'p1', 'p2']);
    leaves.get('p1')!();
    expect(began.at(-1)).toBe('b3');
  });

  it('one that is taken back never begins, and one that runs long gives its place up', () => {
    vi.useFakeTimers();
    try {
      const queue = new CommandQueue({ total: 1, background: 1, placeMs: 1000 });
      const began: string[] = [];
      const first = queue.enter('person', () => began.push('hung'));
      const second = queue.enter('person', () => began.push('taken back'));
      queue.enter('person', () => began.push('next'));
      expect([first(), second()]).toEqual([false, true]);
      vi.advanceTimersByTime(1001);
      expect(began).toEqual(['hung', 'next']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('what stops something waits for no place', async () => {
    const queue = new CommandQueue({ total: 1, background: 1, placeMs: 60_000 });
    const { commands } = withHelper(queue);
    const hang = new AbortController();
    const slow = commands.answer(NODE, js('setInterval(()=>{},1000)'), { signal: hang.signal });
    let waited = false;
    const next = commands.answer(NODE, ['--version']).then(() => (waited = true));
    expect((await commands.run(NODE, js(`process.stdout.write('stopped')`), { atOnce: true })).stdout).toBe('stopped');
    expect(waited).toBe(false);
    hang.abort();
    await Promise.all([slow, next]);
  });

  it('what it is asked as its turn comes decides: not wanted any more, or ended meanwhile, it never starts, and its place is free', async () => {
    const { commands } = withHelper(new CommandQueue({ total: 1, background: 1, placeMs: 60_000 }));
    const file = join(temp(), 'ran');
    const touch = js(`require('fs').writeFileSync(${JSON.stringify(file)}, 'x')`);
    const hang = new AbortController();
    const first = commands.answer(NODE, js('setInterval(()=>{},1000)'), { signal: hang.signal });
    let wanted = true;
    const no = new Error('No.');
    const waits = commands.answer(NODE, touch, { before: async () => { if (!wanted) throw no; } });
    const quit = new AbortController();
    const asks = commands.answer(NODE, touch, { signal: quit.signal, before: async () => quit.abort() });
    wanted = false;
    hang.abort();
    await first;
    expect((await waits).error).toBe(no);
    expect((await asks).error).toMatchObject({ name: 'AbortError' });
    expect((await commands.run(NODE, js(`process.stdout.write(String(require('fs').existsSync(${JSON.stringify(file)})))`), { before: async () => undefined })).stdout).toBe('false');
  });

  it('is asked only once a helper can start it, and starts without one when none can', async () => {
    const opened: ChildProcess[] = [];
    // The first never says that it is ready, and is replaced; the second is given all the time it needs.
    const patience = { askMs: 20, asks: 3, lateMs: 1000 };
    const helper = new CommandHelper(() => {
      const child = spawn(NODE, opened.length === 0 ? ['-e', 'setInterval(()=>{},1000)'] : ['-e', HELPER_PROGRAM], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' });
      if (opened.push(child) === 2) patience.asks = Infinity;
      return child;
    }, patience);
    helpers.push(helper);
    const commands = new Commands();
    commands.useHelper(helper);
    const seen: boolean[] = [];
    expect((await commands.run(NODE, js(`process.stdout.write('ran')`), { before: async () => void seen.push(helper.starting) })).stdout).toBe('ran');
    expect(seen).toEqual([false]);
    expect(opened).toHaveLength(2);
    const none = new Commands();
    none.useHelper(new CommandHelper(() => { throw new Error('no'); }));
    expect((await none.run(NODE, js(`process.stdout.write('ran')`), { before: async () => undefined })).stdout).toBe('ran');
  });

  it('what background work sets going is background work, across awaits', async () => {
    expect(waitedFor()).toBe('person');
    expect(await inBackground(async () => { await new Promise((r) => setTimeout(r, 1)); return waitedFor(); })).toBe('background');
  });
});

it('a command is named by its program and subcommand only', () => {
  expect(commandLabel('git', ['-c', 'user.name=Someone', 'push', 'origin', 'secret'])).toBe('git push');
  expect(commandLabel('/usr/bin/du', ['-sk', '/home/someone'])).toBe('du');
  expect(commandLabel('C:\\bin\\git.exe', ['-C', 'C:\\x', 'status'])).toBe('git status');
  expect(commandLabel('gh', ['https://example.test/x'])).toBe('gh');
});

// The reason for all of this: from a process of a server's size, starting commands directly holds its thread.
it.runIf(process.platform === 'linux')('a large process that runs many commands goes on answering', async () => {
  const dir = temp();
  const program = join(dir, 'large.mjs');
  writeFileSync(program, `import { Commands, CommandHelper } from ${JSON.stringify(new URL('./index.ts', import.meta.url).href)};
const hold = []; for (let i = 0; i < 6; i++) hold.push(Buffer.alloc(100e6, i + 1));
const thread = async (commands) => { await commands.run('/bin/true', []); const before = performance.eventLoopUtilization(); await Promise.all(Array.from({ length: 60 }, () => commands.run('/bin/true', []))); return performance.eventLoopUtilization(before).active; };
const direct = await thread(new Commands());
const commands = new Commands(); commands.useHelper(new CommandHelper());
const helped = await thread(commands);
console.log(JSON.stringify({ direct, helped, held: hold.length }));`);
  const child = spawn(NODE, [program], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  await new Promise((resolve) => child.once('exit', resolve));
  const { direct, helped } = JSON.parse(out);
  console.log(`60 commands from a 600 MB process: ${direct.toFixed(0)} ms of its thread directly, ${helped.toFixed(0)} ms through the helper`);
  // Compared with itself on the same computer, so a slow or busy one does not decide.
  expect(helped).toBeLessThan(direct / 3);
}, 30_000);
