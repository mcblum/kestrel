// The npm launchers can run the actual agent as a child. Stop the POSIX group
// Kestrel created for the launcher so the native process receives the signal too.
import type { ChildProcess } from 'node:child_process';

export const ownProcessGroup = process.platform !== 'win32';

export function killAgentProcess(child: ChildProcess, force = false): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const signal = force ? 'SIGKILL' : 'SIGTERM';
  if (!ownProcessGroup) return void child.kill(signal);
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}
