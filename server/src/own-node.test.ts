import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ownNodeEnv, takeElectronRunAsNode } from './own-node.ts';

describe('takeElectronRunAsNode', () => {
  test('takes the variable out and says it was there', () => {
    const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin' };
    expect(takeElectronRunAsNode(env)).toBe(true);
    expect(env).toEqual({ PATH: '/usr/bin' });
  });

  test('says it was not there when it was not', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    expect(takeElectronRunAsNode(env)).toBe(false);
    expect(env).toEqual({ PATH: '/usr/bin' });
  });
});

describe('ownNodeEnv', () => {
  test('gives the variable back, on a copy, when the server runs on Electron', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    expect(ownNodeEnv(env, true)).toEqual({ PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' });
    expect(env).toEqual({ PATH: '/usr/bin' });
  });

  test('leaves the environment as it is on plain Node', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
    expect(ownNodeEnv(env, false)).toBe(env);
  });
});

// The real path: a process started the way the desktop app starts the server (with the variable), loading this
// module first, then starting a program the ordinary way (a shell, as the terminal, agents and `open` are).
describe.skipIf(process.platform === 'win32')('a server started with ELECTRON_RUN_AS_NODE', () => {
  test('starts its programs without it, and its own Node with it', () => {
    const module = pathToFileURL(join(import.meta.dirname, 'own-node.ts')).href;
    const script = [
      `const { ownNodeEnv } = await import(${JSON.stringify(module)});`,
      `const { execFileSync } = await import('node:child_process');`,
      `const show = (env) => execFileSync('/bin/sh', ['-c', 'printf %s "\${ELECTRON_RUN_AS_NODE-unset}"'], { env, encoding: 'utf8' });`,
      `process.stdout.write(JSON.stringify({ inherited: show(process.env), own: show(ownNodeEnv(process.env)) }));`,
    ].join('\n');
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual({ inherited: 'unset', own: '1' });
  });
});
