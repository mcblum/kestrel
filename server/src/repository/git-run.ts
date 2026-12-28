// How the server runs git: its environment, one call, and what a call that failed is told as. Everything else about git
// builds on this (git.ts, which passes it on; git-config.ts; git-branches.ts).
import { runCommand } from '@kestrel/agent-host/commands';
import { Refused } from '@kestrel/agent-contract/core';

/**
 * The environment every git call here runs in: the server's own, read at each call (on a worker node it carries the
 * node's key, commit name and email, which `kestrel node git` can change while it runs: node-control/node-git-env.ts),
 * with no terminal prompt and no optional locks.
 */
export const gitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' });

/** One git command, with what it said on stderr too. Rejects as `execFile` does. */
export function runGit(cwd: string, args: string[], env: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
  return runCommand('git', args, { cwd, env: { ...gitEnv(), ...env }, maxBuffer: 64 * 1024 * 1024 });
}

/** A failed git command as a person is told it. */
export function gitRefusal(cwd: string, args: string[], error: unknown): Refused {
  const stderr = (error as { stderr?: string }).stderr?.trim();
  // Named by its subcommand, past any `-c name=value` given before it.
  let at = 0;
  while (args[at] === '-c') at += 2;
  return new Refused(`git ${args[at] ?? args[0]} failed in ${cwd}: ${stderr || (error as Error).message}`);
}

export async function git(cwd: string, args: string[], opts: { allowFail?: boolean; env?: Record<string, string> } = {}): Promise<string> {
  try {
    return (await runGit(cwd, args, opts.env)).stdout;
  } catch (error) {
    if (opts.allowFail) return '';
    throw gitRefusal(cwd, args, error);
  }
}
