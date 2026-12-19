// One request to an agent that is not a session (docs/designs/bearings.md, section 6, "How it is asked"): an
// instruction, an input, a model and a time limit in; the answer's text and the tokens it took out. No tools, no MCP
// servers, no hooks, no project folder, one turn: Kestrel sends one request and reads one answer, and loops over
// nothing. Provider-neutral, one implementation per agent (claude/side-ask.ts, opencode/side-ask.ts,
// codex/side-ask.ts). Codex answers none (Matt, 2026-11-30): `codex exec` keeps a shell that reads files, and an ask
// reads text that may carry hostile instructions; its SideAsk refuses with that reason, so it can be added the day
// Codex offers a tool-free ask with no other change.
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/model';
import { CODEX_LEFT_OUT } from '../shared/bearings-settings.ts';
import type { AskTokens } from '../shared/bearings-spend.ts';
import type { ModelPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { TITLE_MODEL } from './claude-default-model.ts';

export interface SideAskRequest {
  instruction: string;
  input: string;
  /** The agent's model id; '' for the agent's own default. */
  model: string;
  effort?: string;
  timeoutMs: number;
}

export interface SideAskAnswer {
  text: string;
  /** As the agent reported them; null when it reported none. */
  tokens: AskTokens | null;
}

/** An ask that gave no answer, with the agent's reason, and any tokens it still reported. */
export class SideAskFailed extends Error {
  constructor(
    message: string,
    readonly tokens: AskTokens | null = null,
    /** Nothing was asked: this agent answers no side ask. Not counted as an ask. */
    readonly refused = false,
  ) {
    super(message);
  }
}

export interface SideAsk {
  readonly agent: Agent;
  /** One request, one answer. Throws `SideAskFailed` with the reason when there is none. */
  ask(request: SideAskRequest): Promise<SideAskAnswer>;
}

/** Why Codex answers no side ask: the same words on the page, in Settings and in its refusal (one copy, in shared/bearings-settings.ts). */
export { CODEX_LEFT_OUT };

/** The agents that may answer a side ask, in Automatic's order. Never Codex. */
export const SIDE_ASK_AGENTS: readonly Agent[] = ['claude', 'opencode'];

/** What each kind of ask runs on under Automatic: reading on the small model, the rest on the everyday one. '' is the agent's own default. */
const AUTOMATIC_MODEL: Record<Agent, { read: string; decide: string }> = {
  claude: { read: TITLE_MODEL, decide: 'sonnet' },
  // OpenCode: the model the user's OpenCode is set to, for all three.
  opencode: { read: '', decide: '' },
  codex: { read: '', decide: '' },
};

export type SideAskPurpose = 'read' | 'decide';

/** Who answers an ask, and why a chosen preset was not used. */
export type SideAskChoice = { agent: Agent; model: string; effort?: string; preset: string | null; note: string | null } | { agent: null; reason: string };

/**
 * Who answers Bearings' asks of one kind: the preset the setting names when its agent can answer here, else Automatic
 * (the first of Claude and OpenCode that can answer, on its model for that kind). A preset on Codex, on an agent this
 * computer does not have, or no longer there falls back to Automatic and says why. Never Codex.
 */
export function chooseSideAsk(presetId: string | null, presets: readonly ModelPreset[], available: readonly Agent[], purpose: SideAskPurpose): SideAskChoice {
  const usable = SIDE_ASK_AGENTS.filter((a) => available.includes(a));
  let note: string | null = null;
  if (presetId !== null) {
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) note = 'The chosen preset is gone, so Automatic is used.';
    else if (preset.agent === 'codex') note = CODEX_LEFT_OUT;
    else if (!usable.includes(preset.agent)) note = `${AGENT_LABEL[preset.agent]} cannot run on this computer, so Automatic is used.`;
    else return { agent: preset.agent, model: preset.model, ...(preset.effort ? { effort: preset.effort } : {}), preset: preset.id, note: null };
  }
  const agent = usable[0];
  if (!agent) {
    if (available.includes('codex')) return { agent: null, reason: `Bearings reads with Claude or OpenCode, and this computer has only Codex. ${CODEX_LEFT_OUT}` };
    return { agent: null, reason: 'Bearings reads with Claude or OpenCode, and neither can run on this computer.' };
  }
  return { agent, model: AUTOMATIC_MODEL[agent][purpose], preset: null, note };
}

/** A scripted side ask for tests: answers in order, or throws what it is given; records every request. */
export function scriptedSideAsk(agent: Agent, answers: readonly (SideAskAnswer | SideAskFailed | ((request: SideAskRequest) => SideAskAnswer))[]): SideAsk & { requests: SideAskRequest[] } {
  const requests: SideAskRequest[] = [];
  let next = 0;
  return {
    agent,
    requests,
    async ask(request) {
      requests.push(request);
      const answer = answers[Math.min(next, answers.length - 1)];
      next += 1;
      if (answer === undefined) throw new SideAskFailed('The scripted agent has no answer.');
      if (answer instanceof SideAskFailed) throw answer;
      return typeof answer === 'function' ? answer(request) : answer;
    },
  };
}
