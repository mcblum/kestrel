import { expect, it } from 'vitest';
import { NO_TOOLS } from '../agents/test-support.ts';
import type { StartOptions } from '@kestrel/agent-contract';
import { startupStats } from './startup-stats.ts';

const options = (): StartOptions => ({
  directory: '/private', permission: 'readonly', tools: NO_TOOLS,
  instruction: 'private', instructionChars: { routing: 7 },
});

it('counts a first launch once without logging content, paths, tool arguments or identifiers', () => {
  const opts = options();
  const lines: string[] = [];
  let now = 100;
  const see = startupStats('claude', opts, 90, line => lines.push(line), () => now++);
  see({ type: 'started', agentSessionId: 'private', model: 'private', kestrelTools: 'connected' });
  opts.observeInput!(0, 0);
  opts.observeInput!(200, 120);
  opts.observeInput!(240, 180);
  see({ type: 'message', id: 'private', text: 'private', delta: 'private', done: false });
  see({ type: 'tool', status: 'started', id: 'private', name: 'ToolSearch', summary: 'private' });
  see({ type: 'tool', status: 'started', id: 'private', name: 'private', summary: 'private', command: 'private' });
  see({ type: 'context', usage: { at: 1, model: 'private', usedTokens: 300, windowTokens: 500, rows: [
    { name: 'MCP tools', tokens: 30, kind: 'used' }, { name: 'MCP tools (deferred)', tokens: 400, kind: 'deferred' },
  ] } });
  see({ type: 'done', reason: 'complete', tokens: { input: 440, output: 12 } });
  see({ type: 'done', reason: 'complete' });
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain('private');
  expect(JSON.parse(lines[0]!.split(' ')[1]!)).toEqual({
    agent: 'claude', outcome: 'complete', launchMs: 10, readyMs: 11, firstTextMs: 12, firstToolMs: 13, runMs: 14,
    firstInput: 200, firstCached: 120, lookups: 1, runInput: 440, runOutput: 12,
    instructionChars: 7, sections: { routing: 7 }, activeMcpTokens: 30, deferredMcpTokens: 400,
  });
});

it('omits unavailable numbers and failure details', () => {
  const opts = options();
  const lines: string[] = [];
  const see = startupStats('codex', opts, 0, line => lines.push(line));
  opts.observeInput!(20, 30);
  see({ type: 'failed', reason: 'private', kind: 'other' });
  expect(lines[0]).toContain('"outcome":"failed"');
  expect(lines[0]).not.toMatch(/private|firstCached|readyMs|runInput/);
});
