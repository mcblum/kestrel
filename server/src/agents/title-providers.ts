// Automatic session titles require a tool-free provider. Codex can still write an explicitly requested PR summary.
import type { Agent } from '@kestrel/agent-contract/core';
import { claudePullRequestText, claudeSchedule, claudeTitle } from '@kestrel/provider-claude/adapter/title';
import { codexPullRequestText } from '@kestrel/provider-codex/adapter/title';
import { scriptedTitle } from './scripted-title.ts';

export interface TitleProvider {
  /** For the log line when it fails. */
  readonly name: string;
  /** The agent it belongs with: asked first for that agent's sessions. */
  readonly agent: Agent;
  /** The raw reply (the runtime cleans it); null when it has none or is not installed; may throw. */
  /** `existingTags`: the tags in use, the most used first, for the reply's tag lines to reuse. */
  schedule?(instruction: string, data: string): Promise<string | null>;
  title?(prompt: string, existingTags?: readonly string[]): Promise<string | null>;
  /**
   * The raw reply to a pull request text request (pr-text-request.ts); null or a throw as for
   * `title`. `model` is the session's model when this provider is the session's agent; absent means
   * this agent's default. Absent from the scripted stand-in: sample data makes up its own pre-fill (fake.ts).
   */
  pullRequestText?(request: string, model?: string): Promise<string | null>;
}

export type TitleMode = 'real' | 'scripted' | 'none';

/** The providers for how the server was started: real CLIs, the scripted stand-in, or none. */
export function titleProviders(mode: TitleMode): TitleProvider[] {
  if (mode === 'scripted') return [{ name: 'scripted', agent: 'claude', title: scriptedTitle, schedule: async (_instruction, data) => {
    const { text, today } = JSON.parse(data) as { text: string; today: string };
    if (!/^every other tuesday at 2\s*am$/i.test(text)) return null;
    const start = new Date(`${today}T02:00Z`);
    start.setUTCDate(start.getUTCDate() + (2 - start.getUTCDay() + 7) % 7);
    return `FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;BYHOUR=2;BYMINUTE=0\n${start.toISOString().slice(0, 16)}`;
  } }];
  if (mode === 'none') return [];
  return [
    { name: 'claude', agent: 'claude', schedule: claudeSchedule, title: (prompt, tags) => claudeTitle(prompt, undefined, undefined, tags), pullRequestText: (request, model) => claudePullRequestText(request, model) },
    { name: 'codex', agent: 'codex', pullRequestText: (request, model) => codexPullRequestText(request, model) },
  ];
}

/** The providers in the order to ask them for a session of `agent`: its own first, then the others. */
export const providersFor = (providers: readonly TitleProvider[], agent: Agent): TitleProvider[] => [
  ...providers.filter((p) => p.agent === agent),
  ...providers.filter((p) => p.agent !== agent),
];
