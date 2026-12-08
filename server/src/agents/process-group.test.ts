import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { killAgentProcess, ownProcessGroup } from './process-group.ts';

test.skipIf(!ownProcessGroup)('stopping the npm launcher also ends the native server it launched', async () => {
  const native = "process.on('SIGTERM', () => { process.stdout.write('stopped'); process.exit(0) }); process.stdout.write('ready'); setTimeout(() => process.exit(2), 3000)";
  const wrapper = "require('node:child_process').spawnSync(process.execPath, ['-e', process.argv[1]], { stdio: 'inherit' })";
  const child = spawn(process.execPath, ['-e', wrapper, native], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  const output: Buffer[] = [];
  child.stdout.on('data', chunk => output.push(chunk));
  try {
    await once(child.stdout, 'data');
    killAgentProcess(child);
    await closed;
    expect(Buffer.concat(output).toString()).toBe('readystopped');
  } finally {
    // A regression that ends just the wrapper would otherwise leave the fixture running.
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
  }
});
