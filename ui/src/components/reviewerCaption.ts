// Who reviewed a round, for its cards: in a few words above the findings ("Codex GPT-6.2"), and in full where a card is
// named for its reviewer. A round says it in parts (`reviewedBy`), with the model by the name it had, so any computer
// reads it the same. A round from before that holds only text, the preset's name followed by "(agent · model · effort ·
// Fast)" with the model's id: the id is never shown, so it is named from the agent's list, or left out.
import { knownName, type ModelList } from '@kestrel/agent-contract';
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/core';
import type { RoundFindings } from '@kestrel/agent-contract/reviews';

type Reviewed = Pick<RoundFindings, 'reviewer' | 'reviewedBy'>;
type ByAgent = Record<Agent, ModelList>;

const DEFAULT_MODEL = 'Default model';

/** The parts of an older round's text, its model by name; null for text in another form. */
function legacyParts(reviewer: string, byAgent: ByAgent): { preset: string; agent: Agent; model?: string; rest: string } | null {
  const found = reviewer.match(/^(.*)\(([^()·]+) · ([^()·]+?)((?: · [^()]*)?)\)$/s);
  const agent = found && (Object.keys(AGENT_LABEL) as Agent[]).find((a) => AGENT_LABEL[a] === found[2]);
  if (!agent) return null;
  const { models } = byAgent[agent];
  const saved = found[3]!;
  const model = saved === DEFAULT_MODEL || models.some((m) => m.label === saved) ? saved : knownName(models, saved);
  return { preset: found[1]!, agent, ...(model ? { model } : {}), rest: found[4]! };
}

/** "Codex GPT-6.2". */
export function reviewerCaption(round: Reviewed, byAgent: ByAgent): string {
  const by = round.reviewedBy ?? legacyParts(round.reviewer, byAgent);
  return by ? [AGENT_LABEL[by.agent], by.model].filter(Boolean).join(' ') : round.reviewer;
}

/** "Critic (Codex · GPT-6.2 · High)". */
export function reviewerName(round: Reviewed, byAgent: ByAgent): string {
  const old = round.reviewedBy ? null : legacyParts(round.reviewer, byAgent);
  return old ? `${old.preset}(${[AGENT_LABEL[old.agent], old.model].filter(Boolean).join(' · ')}${old.rest})` : round.reviewer;
}
