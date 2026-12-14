import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAtomically } from '../connect/link/vault.ts';
import { STORE_LAUNCH_FILE } from './store-cli.ts';

const sh = (text: string) => "'" + text.replaceAll("'", "'\"'\"'") + "'";
const cmd = (text: string) => '"' + text.replaceAll('%', '%%') + '"';

/** Checkout-only launcher. Releases carry the command in their bin folder. */
export function storeBin(dataDir: string, env: NodeJS.ProcessEnv): string | null {
  if (env.KESTREL_STORE_BIN) return env.KESTREL_STORE_BIN;
  const here = dirname(fileURLToPath(import.meta.url));
  const entry = join(here, '..', 'store-command.ts');
  const bin = join(dataDir, 'bin');
  if (env.KESTREL_PACKAGED === '1') return null;
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'kestrel.cmd'), `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n${cmd(process.execPath)} ${cmd(entry)} %*\r\n`);
  } else {
    writeFileSync(join(bin, 'kestrel'), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${sh(process.execPath)} ${sh(entry)} "$@"\n`, { mode: 0o700 });
  }
  return bin;
}

export function publishStoreLaunch(dataDir: string, port: number, token: string): () => void {
  const file = join(dataDir, STORE_LAUNCH_FILE);
  const value = JSON.stringify({ port, token });
  writeAtomically(file, Buffer.from(value));
  return () => {
    try {
      if (readFileSync(file, 'utf8') === value) unlinkSync(file);
    } catch { /* Already gone. */ }
  };
}
