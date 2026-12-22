// Which Claude Code binary the SDK runs, and how the SDK hands it the session's settings. From a
// checkout the SDK finds its own (the `@anthropic-ai/claude-agent-sdk-<platform>` package beside
// it). The packaged app ships that same binary outside the app archive, where it can be executed,
// and names it in KESTREL_CLAUDE_EXECUTABLE; the SDK's own lookup would point inside the archive.
//
// Settings go over stdin (`settingsDelivery: 'initialize'`), not on the command line where other
// users of the computer could read them. That needs Claude Code 2.1.327 or newer; both binaries
// above are the one the pinned SDK ships, so they always are. Kestrel passes no `--settings`,
// `--bg` or `--sdk-url` launch arguments, the cases where the SDK says to keep `'argv'`.
import type { Options } from '@anthropic-ai/claude-agent-sdk';

type Env = Record<string, string | undefined>;

export const CLAUDE_EXECUTABLE_ENV = 'KESTREL_CLAUDE_EXECUTABLE';

/** The option naming the binary (nothing when the SDK should find its own), and settings over stdin. */
export function claudeExecutable(env: Env = process.env): Pick<Options, 'pathToClaudeCodeExecutable' | 'settingsDelivery'> {
  const path = env[CLAUDE_EXECUTABLE_ENV];
  return { ...(path ? { pathToClaudeCodeExecutable: path } : {}), settingsDelivery: 'initialize' };
}
