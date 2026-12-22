// Starts the Claude Code binary the pinned SDK ships, named explicitly as the packaged app names it,
// and checks that the settings Kestrel hands over stdin are the ones it took at launch. No prompt is
// sent: the SDK's initialize answer reports `settings_applied`, which `'argv'` delivery leaves unset.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_EXECUTABLE_ENV } from './executable.ts';
import { idle, sideQueryOptions } from './side-query.ts';

function bundledBinary(): string | null {
  const sdk = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk');
  const require = createRequire(sdk);
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  try {
    const path = require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/${name}`);
    return existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

const binary = bundledBinary();

describe('the bundled Claude Code binary', () => {
  it.skipIf(!binary)('takes the settings handed over stdin when named explicitly', async () => {
    const options = sideQueryOptions({ ...process.env, [CLAUDE_EXECUTABLE_ENV]: binary! });
    expect(options.pathToClaudeCodeExecutable).toBe(binary);
    const q = query({ prompt: idle() as never, options: { ...options, settings: { disableAllHooks: true, cleanupPeriodDays: 30 } } });
    try {
      const init = await q.initializationResult();
      expect(init.settings_applied).toBe(true);
    } finally {
      q.close();
    }
  }, 60_000);
});
