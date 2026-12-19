// Claude's side ask (agents/side-ask.ts): the one-shot `query()` titles use (`titleOptions`: `tools: []`, one turn,
// nothing saved, no MCP servers, hooks off, the shared temporary folder). Stage 0 found no tool is listed to the model.
// Its tokens come from the result's `modelUsage`, summed over every model listed there (an ask on one model may list
// another beside it), in the four numbers kept apart.
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { AskTokens } from '@kestrel/agent-host/shared/bearings-spend';
import { sleep } from '@kestrel/agent-host/agents/title-request';
import { SideAskFailed, type SideAsk } from '@kestrel/agent-host/agents/side-ask';
import { speedOptions } from './options.ts';
import { titleOptions } from './title.ts';

type Wait = (ms: number) => Promise<void>;

interface ResultMessage {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  modelUsage?: Record<string, Record<string, unknown>>;
}

/** Every model's usage in the result, summed field by field; null when none was listed. */
export function claudeTokens(modelUsage: ResultMessage['modelUsage']): AskTokens | null {
  const models = Object.values(modelUsage ?? {});
  if (models.length === 0) return null;
  const sum = (field: string): number => models.reduce((n, u) => n + (typeof u[field] === 'number' ? (u[field] as number) : 0), 0);
  return { input: sum('inputTokens'), cacheRead: sum('cacheReadInputTokens'), cacheWrite: sum('cacheCreationInputTokens'), output: sum('outputTokens') };
}

export function claudeSideAsk(runQuery: typeof query = query, wait: Wait = sleep): SideAsk {
  return {
    agent: 'claude',
    async ask({ instruction, input, model, effort, timeoutMs }) {
      const q = runQuery({ prompt: input, options: { ...titleOptions(instruction, model || null), ...speedOptions({ effort }) } });
      const answer = (async () => {
        for await (const m of q as AsyncIterable<ResultMessage>) {
          if (m.type !== 'result') continue;
          const tokens = claudeTokens(m.modelUsage);
          if (m.subtype !== 'success' || m.is_error) throw new SideAskFailed(`Claude ended the ask with ${m.subtype ?? 'an error'}${m.result ? `: ${String(m.result).slice(0, 200)}` : ''}`, tokens);
          return { text: m.result ?? '', tokens };
        }
        throw new SideAskFailed('Claude ended the ask without an answer.');
      })();
      try {
        const out = await Promise.race([answer, wait(timeoutMs).then(() => 'timeout' as const)]);
        if (out === 'timeout') {
          answer.catch(() => undefined);
          throw new SideAskFailed(`Claude did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
        }
        return out;
      } catch (error) {
        if (error instanceof SideAskFailed) throw error;
        throw new SideAskFailed(`Claude could not answer: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        q.close();
      }
    },
  };
}
