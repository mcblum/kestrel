import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { killAgentProcess, ownProcessGroup } from '@kestrel/agent-host/agents/process-group';

test.skipIf(!ownProcessGroup)('stopping an agent whose processes have all exited but are not reaped yet does not throw', async () => {
  const child = spawn(process.execPath, ['-e', ''], { detached: true, stdio: 'ignore' });
  const closed = once(child, 'close');
  // Block the event loop: the child exits meanwhile, but Node has not reaped it, so exitCode is still null.
  // macOS answers a signal to such a group with EPERM rather than ESRCH.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  expect(child.exitCode).toBeNull();
  expect(() => killAgentProcess(child)).not.toThrow();
  expect(() => killAgentProcess(child, true)).not.toThrow();
  await closed;
});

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
      // ESRCH: the group is gone. EPERM: on macOS a group whose members have exited but not been reaped yet refuses
      // the signal, which under a loaded full suite happens often enough to fail the run; either way nothing is left.
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH' && code !== 'EPERM') throw error;
      }
    }
  }
});
