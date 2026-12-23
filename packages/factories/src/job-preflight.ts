export interface JobPreflightLine {
  check: string;
  ok: boolean;
  detail: string;
}

export const preflightLine = (check: string, ok: boolean, detail: string): JobPreflightLine => ({ check, ok, detail });

export const preflightStarts = (ok: boolean) => preflightLine('Starts from other devices', ok, ok
  ? 'This job may start on this computer.' : 'This computer does not take starts from other devices.');

export const preflightAgent = (ok: boolean, reason?: string) => preflightLine('Agent or preset', ok, ok
  ? 'The agent can start on this computer.' : reason ?? 'The job’s agent cannot start on this computer.');

export const preflightProject = (ok: boolean, detail = 'The project is here.') => preflightLine('Project', ok, detail);

export const preflightDisk = (ok: boolean) => preflightLine('Disk room', ok, ok
  ? 'There is room on disk.' : 'Could not verify room on the project’s disk.');

export const preflightNeed = (command: string, ok: boolean) => preflightLine(command, ok, ok
  ? `${command} is on PATH.` : `The required command ${command} is unavailable on this computer.`);

export function preflightCommand(result: 'passed' | 'failed' | 'blocked' | 'clone' | 'missing', tail = '') {
  const detail = {
    passed: 'The pre-flight command passed.',
    failed: ['The pre-flight command failed.', tail].filter(Boolean).join('\n'),
    blocked: 'The computer must allow this start before the check can run.',
    clone: 'The check will run after the project is cloned.',
    missing: 'The pre-flight command needs a local project folder.',
  }[result];
  return preflightLine('Check command', result === 'passed' || result === 'clone', detail);
}
