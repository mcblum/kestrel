// A command stage's Vault secrets (shared/command-secrets.ts): read on this computer before the command runs, handed to
// its process only, blanked from what it prints, and a secret that cannot be read stops the stage with the reason.
import { describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { runScript } from '../project-scripts/run.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { blankSecrets, KEY_SHAPED_NAME, redactSecrets, resolveSecrets, streamBlanker, vaultKeyProblem, withheldOutput } from '@kestrel/agent-contract/shared/command-secrets';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { testTempDir } from '../test-temp.ts';
import { WorkflowsBook } from './book.ts';
import { commandScratch } from './command-files.ts';
import { WorkflowRunner, type WorkflowHost } from './runner.ts';
import { Runs } from './runs.ts';
import { WorkflowsService } from './service.ts';
import { FakeHost } from './test-host.ts';

// Built in pieces so the file itself holds nothing key-shaped.
const VALUE = ['value', 'of', 'the', 'secret', '42'].join('-');
const windows = process.platform === 'win32';
const long = Array.from({ length: 1206 }, (_, i) => 'abcdefghij'[i % 10]).join('');

async function setup(host: Partial<WorkflowHost>, secrets: Record<string, string> | null = { API_KEY: 'Groq API key' }) {
  const dir = testTempDir('workflow-secrets');
  const fake = new FakeHost();
  const full: WorkflowHost = { ...fake, commandScratch: commandScratch(dir), folderOf: async () => dir, commandContext: async () => ({ project: 'Example', source: null }), ...host };
  const db = memoryPersistence();
  const service = new WorkflowsService(new WorkflowsBook(db, fake.now), new Runs(db), async () => ({ roles: [...BUILT_IN_ROLES], agents: [] }));
  const background = new Background();
  const runner = new WorkflowRunner(service, full, background, () => 'run-1');
  await service.save(null, {
    name: 'Check',
    start: 'check',
    stages: {
      check: { does: { command: 'check' }, ...(secrets ? { secrets } : {}), retries: 0, to: [{ stage: 'end', when: 'pass', on: 'pass' }] },
    },
  });
  service.factoryOf = async () => ({ id: 'factory', name: 'Factory' });
  const run = async () => {
    await runner.start('Check', 'lead', 'Go');
    await background.quiesce();
    return (await service.runs.get('run-1'))!;
  };
  return { run };
}

describe('Vault secrets on a command stage', () => {
  it('hands the values to the command only, and blanks them from what it prints', async () => {
    const asked: Record<string, string>[] = [];
    let seen: Record<string, string> = {};
    const { run } = await setup({
      commandSecrets: async (_run, named) => {
        asked.push(named);
        return { API_KEY: VALUE };
      },
      runCommand: async (cwd, _command, timeoutMs, vars, signal) => {
        seen = vars;
        const script = windows ? 'echo key is %API_KEY%' : 'echo "key is $API_KEY"';
        const out = await runScript({ kind: 'setup', script, cwd, vars, timeoutMs, signal });
        return { code: 0, output: out.tail };
      },
    });
    const finished = await run();
    expect(asked).toEqual([{ API_KEY: 'Groq API key' }]);
    expect(seen.API_KEY).toBe(VALUE);
    expect(finished.state, JSON.stringify(finished.history)).toBe('ended');
    const record = JSON.stringify(finished);
    expect(record).not.toContain(VALUE);
    expect(record).toContain('[API_KEY hidden]');
  });

  it.skipIf(windows)('blanks a value from the report file too, even one that ends past what is kept of it', async () => {
    const { run } = await setup({
      commandSecrets: async () => ({ API_KEY: VALUE }),
      runCommand: async (cwd, _command, timeoutMs, vars, signal) => {
        // The value starts just before the read limit (16 KiB) and runs past it.
        const script = `{ head -c 16380 /dev/zero | tr '\\0' x; printf '%s' "$API_KEY"; } > "$KESTREL_REPORT_FILE"`;
        const out = await runScript({ kind: 'setup', script, cwd, vars, timeoutMs, signal });
        return { code: out.status === 'ok' ? 0 : 1, output: out.tail };
      },
    });
    const finished = await run();
    const record = JSON.stringify(finished);
    expect(record).not.toContain(VALUE.slice(0, 4));
    expect(finished.history.at(-1)?.report).toBeTruthy();
  });

  it('stops the stage with the reason when this computer cannot read a secret, and never runs the command', async () => {
    let ran = false;
    const { run } = await setup({
      commandSecrets: async () => { throw new Refused('The Vault secret "Groq API key" (for API_KEY) is not available to this run on Mac Mini.'); },
      runCommand: async () => { ran = true; return { code: 0, output: '' }; },
    });
    const finished = await run();
    expect(ran).toBe(false);
    expect(finished.state).toBe('stopped');
    expect(JSON.stringify(finished.history)).toContain('is not available to this run on Mac Mini');
  });

  it('is refused where there is no Vault to read from', async () => {
    let ran = false;
    const { run } = await setup({ commandSecrets: undefined, runCommand: async () => { ran = true; return { code: 0, output: '' }; } });
    const finished = await run();
    expect(ran).toBe(false);
    expect(JSON.stringify(finished.history)).toContain('Kestrel Vault is unavailable on this computer');
  });

  it('asks nothing of the Vault for a stage with no secrets', async () => {
    let asked = false;
    const { run } = await setup({ commandSecrets: async () => { asked = true; return {}; } }, null);
    expect((await run()).state).toBe('ended');
    expect(asked).toBe(false);
  });
});

describe('redactSecrets', () => {
  it('blanks every value, the longer first', () => {
    const out = redactSecrets(`a=${VALUE}; b=${VALUE}-more`, { A: VALUE, B: `${VALUE}-more` });
    expect(out).toBe('a=[A hidden]; b=[B hidden]');
  });

  it('withholds the whole output when a value too short to blank appears in it, and keeps it when it does not', () => {
    const out = redactSecrets('c=xyz and more', { C: 'xyz' });
    expect(out).not.toContain('xyz');
    expect(out).toContain('Output withheld');
    expect(redactSecrets('nothing here', { C: 'q7' })).toBe('nothing here');
  });

  it('says it withheld the output apart from the text, so printed text that looks the same is not taken for it', () => {
    expect(blankSecrets('c=xyz', { C: 'xyz' }).withheld).toBe(true);
    const lookalike = `${withheldOutput('C')} and more`;
    expect(blankSecrets(lookalike, { C: VALUE })).toEqual({ text: lookalike, withheld: false });
  });
});

/** Adjacent markers as one stretch's: "[A hidden][B hidden]" reads as "[A, B hidden]". */
const oneStretch = (text: string): string => text.replace(/\[([^\]]+) hidden\](?:\[([^\]]+) hidden\])+/g, (run) =>
  `[${[...run.matchAll(/\[([^\]]+) hidden\]/g)].map((m) => m[1]).join(', ')} hidden]`);

describe('streamBlanker', () => {
  it('blanks a value split across writes, and keeps nothing of it meanwhile', () => {
    const blanker = streamBlanker({ KEY: VALUE });
    const first = blanker.write(`before ${VALUE.slice(0, 9)}`);
    expect(first).toBe('before ');
    expect(blanker.write(`${VALUE.slice(9)} after`) + blanker.end()).toBe('[KEY hidden] after');
  });

  it('lets a held start go once it turns out not to be a value', () => {
    const blanker = streamBlanker({ KEY: VALUE });
    expect(blanker.write('ends with value-of')).toBe('ends with ');
    expect(blanker.write('-something else') + blanker.end()).toBe('value-of-something else');
    expect(streamBlanker({ KEY: VALUE }).write('value-of') === '' ).toBe(true);
  });

  it('gives back a start still held when the stream ends', () => {
    const blanker = streamBlanker({ KEY: VALUE });
    expect(blanker.write('tail value-of') + blanker.end()).toBe('tail value-of');
  });

  it('never lets a shorter value take the front of a longer one, at every split point', () => {
    const secrets = { BASE: 'demo-prefix', EXTENDED: 'demo-prefix-synthetic-tail' };
    const cases: [string, string][] = [
      ['a demo-prefix-synthetic-tail b', 'a [EXTENDED hidden] b'],
      ['a demo-prefix b', 'a [BASE hidden] b'],
      ['a demo-prefix-synth', 'a [BASE hidden]-synth'],
      ['demo-prefix', '[BASE hidden]'],
    ];
    for (const [input, expected] of cases) {
      for (let cut = 0; cut <= input.length; cut++) {
        for (let second = cut; second <= input.length; second++) {
          const blanker = streamBlanker(secrets);
          const got = blanker.write(input.slice(0, cut)) + blanker.write(input.slice(cut, second)) + blanker.write(input.slice(second)) + blanker.end();
          expect(got, `${JSON.stringify(input)} cut at ${cut} and ${second}`).toBe(expected);
        }
      }
    }
  });

  it('blanks overlapping values of different secrets as one stretch, in one write and at every split point', () => {
    const secrets = { LEFT: 'left-shared', RIGHT: 'shared-right' };
    const cases: [string, string][] = [
      ['x left-shared-right y', 'x [LEFT, RIGHT hidden] y'],
      ['left-shared-right', '[LEFT, RIGHT hidden]'],
      ['x left-shared-rig', 'x [LEFT hidden]-rig'],
      ['left-shared left-shared-right', '[LEFT hidden] [LEFT, RIGHT hidden]'],
    ];
    for (const [input, expected] of cases) {
      expect(redactSecrets(input, secrets), input).toBe(expected);
      for (let cut = 0; cut <= input.length; cut++) {
        for (let second = cut; second <= input.length; second++) {
          const blanker = streamBlanker(secrets);
          const got = blanker.write(input.slice(0, cut)) + blanker.write(input.slice(cut, second)) + blanker.write(input.slice(second)) + blanker.end();
          // A stretch marked while it was still growing may name a later secret in a marker of its own beside it.
          expect(oneStretch(got), `${JSON.stringify(input)} cut at ${cut} and ${second}`).toBe(expected);
        }
      }
    }
  });

  it('keeps only a value\'s length waiting while one stretch of matches goes on and on', () => {
    const blanker = streamBlanker({ A: 'abab' });
    const chunk = 'ab'.repeat(512);
    let out = '';
    for (let i = 0; i < 128; i++) out += blanker.write(chunk);
    expect(out).toBe('[A hidden]');
    // What it still held at the end is at most a value less a character, and it is covered already.
    expect(blanker.end()).toBe('');
    // And text after the stretch comes through.
    const after = streamBlanker({ A: 'abab' });
    expect(after.write(chunk) + after.write(' done') + after.end()).toBe('[A hidden] done');
  });

  it('names the variable whose short value appeared, so the output is withheld', () => {
    const blanker = streamBlanker({ PIN: 'k9', KEY: VALUE });
    blanker.write('pin k9');
    blanker.end();
    expect(blanker.withheldBy).toBe('PIN');
  });
});

describe('Vault secret keys', () => {
  it('takes any key the Vault takes, braces and all, and refuses what it refuses', () => {
    expect(vaultKeyProblem('Groq {prod} key')).toBeNull();
    expect(vaultKeyProblem(' padded')).not.toBeNull();
    expect(vaultKeyProblem('')).not.toBeNull();
    expect(vaultKeyProblem('x'.repeat(101))).not.toBeNull();
  });

  it('refuses a key that looks like a credential itself, with the reason the editor shows', () => {
    expect(vaultKeyProblem(['ghp', '_', 'a'.repeat(30)].join(''))).toBe(KEY_SHAPED_NAME);
  });
});

describe('secrets in what a script prints, through the real script runner', () => {
  const printing = async (script: string, secrets: Record<string, string>) => {
    const out = await runScript({ kind: 'setup', script, cwd: testTempDir('secrets-print'), vars: secrets, secrets, timeoutMs: 20_000 });
    return out.tail;
  };

  it.skipIf(windows)('leaves no part of a value longer than the kept tail', async () => {
    const tail = await printing('printf "%s" "$LONG"', { LONG: long });
    expect(tail).not.toContain(long.slice(-40));
    expect(tail).toContain('[LONG hidden]');
  });

  it.skipIf(windows)('blanks a value that ends in a space before the output is trimmed', async () => {
    const value = `${VALUE} `;
    const tail = await printing('printf "%s\\n\\n" "$SPACED"', { SPACED: value });
    expect(tail).not.toContain(VALUE);
  });

  it.skipIf(windows)('blanks a value longer than the output kept while it runs', async () => {
    // The Vault takes values up to 16,384 characters; the runner keeps 16,000 while a script runs, plus the overlap.
    const huge = long.repeat(14);
    const tail = await printing('printf "start %s end" "$HUGE"', { HUGE: huge });
    expect(tail).not.toContain(huge.slice(-40));
    expect(tail).toContain('[HUGE hidden] end');
  });

  it.skipIf(windows)('blanks a value whose multibyte character is split between two writes', async () => {
    const value = `${VALUE}-\u00e9t\u00e9`;
    const bytes = Buffer.from(value, 'utf8');
    const split = bytes.indexOf(0xc3) + 1;
    const hex = (b: Buffer) => [...b].map((x) => `\\x${x.toString(16).padStart(2, '0')}`).join('');
    const tail = await printing(`printf '${hex(bytes.subarray(0, split))}'; sleep 0.2; printf '${hex(bytes.subarray(split))}'`, { ACCENT: value });
    expect(tail).not.toContain(VALUE);
    expect(tail).toBe('[ACCENT hidden]');
  });

  it.skipIf(windows)('blanks a value printed on stdout in two pieces with a stderr line between them', async () => {
    const half = 11;
    const script = `printf "%s" "\${SPLIT%"\${SPLIT#???????????}"}"; sleep 0.2; echo "a warning" >&2; sleep 0.2; printf "%s\\n" "\${SPLIT#???????????}"`;
    const tail = await printing(script, { SPLIT: VALUE });
    expect(VALUE.length).toBeGreaterThan(half);
    expect(tail).not.toContain(VALUE.slice(0, half));
    expect(tail).not.toContain(VALUE.slice(half));
    expect(tail).toContain('[SPLIT hidden]');
    expect(tail).toContain('a warning');
  });

  it.skipIf(windows)('withholds the output when a short value is printed', async () => {
    const tail = await printing('echo "pin is $PIN"', { PIN: 'k9' });
    expect(tail).not.toContain('k9');
    expect(tail).toContain('Output withheld');
  });
});

describe('resolveSecrets', () => {
  const vault = { byName: (name: string) => (name === 'Groq API key' ? VALUE : undefined) };

  it('reads each secret by its Vault key into its variable', () => {
    expect(resolveSecrets({ API_KEY: 'Groq API key' }, vault, 'Mac Mini', 'Kestrel')).toEqual({ API_KEY: VALUE });
  });

  it('refuses, naming the secret, the computer and the project, when one cannot be read', () => {
    expect(() => resolveSecrets({ API_KEY: 'Groq API key', OTHER: 'Missing' }, vault, 'Mac Mini', 'Kestrel'))
      .toThrow('The Vault secret "Missing" (for OTHER) is not available to this run on Mac Mini. In Settings → Workspace → Vault, check that it exists, that it is app-wide or includes the project Kestrel, and that Mac Mini has access to it.');
  });

  it('reads nothing with no Vault scope on this computer', () => {
    expect(() => resolveSecrets({ API_KEY: 'Groq API key' }, null, 'Mac Mini', 'Kestrel')).toThrow('is not available');
  });
});
