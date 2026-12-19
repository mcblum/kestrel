// Opt-in diagnostics for a fresh session's first run. Keep prompts, tool arguments,
// paths, identifiers and arbitrary provider strings out of the local log.
import type { Agent } from '@kestrel/agent-contract/model';
import type { AgentEvent, StartOptions } from '@kestrel/agent-contract';

export function startupStats(
  agent: Agent, options: StartOptions, start: number,
  write: (line: string) => void = console.error, now = () => performance.now(),
) {
  const elapsed = () => Math.round(now() - start);
  const stats: Record<string, number> = { launchMs: elapsed(), instructionChars: options.instruction.length };
  let lookups = 0;
  const sections = options.instructionChars;
  let finished = false;
  options.observeInput = (input, cached) => {
    if (finished || stats.firstInput !== undefined || !Number.isFinite(input) || input <= 0) return;
    stats.firstInput = input;
    if (typeof cached === 'number' && Number.isFinite(cached) && cached >= 0 && cached <= input) stats.firstCached = cached;
  };
  return (event: AgentEvent) => {
    if (finished) return;
    if (event.type === 'started') stats.readyMs ??= elapsed();
    if (event.type === 'message' && event.text.trim()) stats.firstTextMs ??= elapsed();
    if (event.type === 'tool' && event.status === 'started') {
      if (event.name === 'ToolSearch' || event.name === 'tool_search') lookups++;
      else stats.firstToolMs ??= elapsed();
    }
    if (event.type === 'context') {
      for (const row of event.usage.rows) {
        if (!/^MCP tools\b/i.test(row.name)) continue;
        if (row.kind === 'used') stats.activeMcpTokens = row.tokens;
        if (row.kind === 'deferred') stats.deferredMcpTokens = row.tokens;
      }
    }
    if (event.type !== 'done' && event.type !== 'failed') return;
    finished = true;
    if (event.type === 'done' && event.tokens) {
      stats.runInput = event.tokens.input;
      stats.runOutput = event.tokens.output;
    }
    const outcome = event.type === 'done' ? event.reason : 'failed';
    write(`[kestrel-startup] ${JSON.stringify({ agent, outcome, ...stats, sections, lookups, runMs: elapsed() })}`);
  };
}
