// A project's own commands for its version (release-lines-plan.md, B.13): one prints it, one sets it. They run as the
// project's scripts do (project-scripts/run.ts: the user's shell on macOS and Linux, cmd.exe on Windows, everything
// they started ended with them), in a scratch copy of the exact commit, with a time limit and a cap on their output. The
// new version reaches the set command only in the environment variable KESTREL_VERSION, never in the command's text.
import { Refused } from '@kestrel/agent-contract/core';
import type { Platform } from '@kestrel/agent-contract/core';
import { hostPlatform } from '@kestrel/agent-host/host';
import { VERSION_VARIABLE, versionTextProblem, type CommandSource } from '@kestrel/release-lines';
import type { ScriptOutcome } from '@kestrel/setup';
import { versionRefused } from './version-refusal.ts';
import { runScript, type RunScript } from '../project-scripts/run.ts';

export interface CommandLimits {
  readMs: number;
  setMs: number;
  /** The most text a command may print before it is ended. */
  outputChars: number;
}

export const COMMAND_LIMITS: CommandLimits = { readMs: 60_000, setMs: 180_000, outputChars: 256 * 1024 };
const SHOWN_CHARS = 600;

/** What cmd.exe acts on when a command names %KESTREL_VERSION%: a version holding these could run as part of the command. */
const WINDOWS_ACTS_ON = /["%!&|<>^()]/;

/** What a command last printed, on one line: a reason travels and is kept as one line of text. */
const shown = (tail: string): string => {
  const said = tail.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
  return said ? ` It printed: ${said.slice(-SHOWN_CHARS)}` : '';
};

export class VersionCommands {
  constructor(
    private readonly limits: CommandLimits = COMMAND_LIMITS,
    private readonly run: RunScript = runScript,
    private readonly platform: Platform = hostPlatform(),
  ) {}

  private async output(what: 'read' | 'set', command: string, cwd: string, vars: Record<string, string>, timeoutMs: number): Promise<string> {
    const stop = new AbortController();
    let printed = 0;
    let stdout = '';
    const outcome = await this.run({
      kind: 'setup',
      script: command,
      cwd,
      vars,
      timeoutMs,
      signal: stop.signal,
      onOutput: (delta) => {
        printed += delta.length;
        if (printed > this.limits.outputChars) stop.abort();
      },
      onStdout: (delta) => {
        if (stdout.length <= this.limits.outputChars) stdout += delta;
      },
    });
    const problem = this.failure(what, outcome, timeoutMs, stop.signal.aborted);
    if (problem) throw new Refused(problem);
    return stdout;
  }

  private failure(what: 'read' | 'set', outcome: ScriptOutcome, timeoutMs: number, flooded: boolean): string | null {
    const name = `The ${what} command`;
    if (flooded) return `${name} printed more than ${Math.round(this.limits.outputChars / 1024)} KB, so Kestrel ended it.`;
    if (outcome.status === 'ok') return null;
    if (outcome.status === 'not-run') return `${name} could not be run: ${outcome.reason}`;
    if (outcome.status === 'timed-out') return `${name} was still running after ${Math.round(timeoutMs / 1000)} seconds, so Kestrel ended it.${shown(outcome.tail)}`;
    if (outcome.status === 'stopped') return `${name} was stopped.`;
    return `${name} failed${outcome.code === null ? '' : ` (exit ${outcome.code})`}.${shown(outcome.tail)}`;
  }

  /** The version the project says in the copy at `cwd`: the one line the read command prints. */
  async read(source: CommandSource, cwd: string): Promise<string> {
    const lines = (await this.output('read', source.read, cwd, {}, this.limits.readMs)).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) throw new Refused('The read command printed nothing. It must print the current version on one line.');
    if (lines.length > 1) throw new Refused(`The read command printed ${lines.length} lines. It must print the current version on one line, and nothing else to standard output.${shown(lines.join('\n'))}`);
    const problem = versionTextProblem(lines[0]!);
    if (problem) throw new Refused(`The read command printed ${JSON.stringify(lines[0]!.slice(0, 80))}, which is not a version. ${problem}`);
    return lines[0]!;
  }

  /** Runs the set command in the copy at `cwd`, with `version` in its environment. */
  async set(source: CommandSource, cwd: string, version: string): Promise<void> {
    if (this.platform === 'windows' && WINDOWS_ACTS_ON.test(version)) throw versionRefused(`${JSON.stringify(version)} has a character Windows' command shell would act on (one of " % ! & | < > ^ ( )), so Kestrel does not pass it to a command there. Choose another version.`);
    await this.output('set', source.set, cwd, { [VERSION_VARIABLE]: version }, this.limits.setMs);
  }
}
