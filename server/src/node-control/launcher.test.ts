import { describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const launcher = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'release', 'node-bundle', 'launcher.sh');

// The node bundle's launcher (`kestrel`): a script's `kestrel store` and `kestrel artifacts` must start the small store entry, never the whole
// server, which takes about a second and 160 MB before it reads its arguments.
describe.skipIf(process.platform === 'win32')("the node bundle's launcher", () => {
  function bundle() {
    const root = mkdtempSync(join(tmpdir(), 'kl-'));
    for (const folder of ['bin', 'node/bin', 'server']) mkdirSync(join(root, folder), { recursive: true });
    symlinkSync(process.execPath, join(root, 'node', 'bin', 'node'));
    writeFileSync(join(root, 'VERSION'), '0.0.0\n');
    const echo = (name: string) => `console.log(JSON.stringify({ entry: ${JSON.stringify(name)}, args: process.argv.slice(2), host: process.env.KESTREL_STORE_HOST ?? null }));\n`;
    writeFileSync(join(root, 'server', 'kestrel-node.mjs'), echo('server'));
    writeFileSync(join(root, 'server', 'store-command.mjs'), echo('store'));
    writeFileSync(join(root, 'bin', 'kestrel-node'), readFileSync(launcher, 'utf8').replaceAll('@ARCH@', 'x64'));
    chmodSync(join(root, 'bin', 'kestrel-node'), 0o755);
    symlinkSync('kestrel-node', join(root, 'bin', 'kestrel'));
    return root;
  }
  const run = (root: string, args: string[]) =>
    JSON.parse(execFileSync(join(root, 'bin', 'kestrel'), args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root } }));

  test('store goes to the small store entry, as the node, with every argument', () => {
    const root = bundle();
    try {
      expect(run(root, ['store', 'put', 'baseline', '--stdin', '--factory', 'Infrastructure Operations']))
        .toEqual({ entry: 'store', args: ['store', 'put', 'baseline', '--stdin', '--factory', 'Infrastructure Operations'], host: 'node' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('artifacts goes to the small store entry too, as the node', () => {
    const root = bundle();
    try {
      expect(run(root, ['artifacts', 'get', 'triage.sh', '--factory', 'Ops']))
        .toEqual({ entry: 'store', args: ['artifacts', 'get', 'triage.sh', '--factory', 'Ops'], host: 'node' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('every other command goes to the server entry', () => {
    const root = bundle();
    try {
      expect(run(root, ['node', 'status'])).toEqual({ entry: 'server', args: ['node', 'status'], host: null });
      expect(run(root, ['help', 'store'])).toEqual({ entry: 'server', args: ['help', 'store'], host: null });
      expect(run(root, ['help', 'artifacts'])).toEqual({ entry: 'server', args: ['help', 'artifacts'], host: null });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
