// What a session stage's try ran on and what it spent (Factories design, section 15, "What a stage ran on"). The runner
// records the coding agent, model and effort of the stage's session when the try begins (`ran` on the stage's record,
// with the session's spend so far as the baseline), and each line that ends the try keeps a copy with the spend since
// then, so a run's page shows it on every computer the run syncs to, after the session is archived too. Tokens are
// recorded for every agent that reports them; cost only for an agent that reports cost (`REPORTS_COST`: not Codex).
// Gates, commands and actions run no model and record none; a run from before this records none and shows none. Pure.
import { isSelectableAgent, type Agent } from '../core/model.ts';
import { REPORTS_COST } from '../agents/plan-usage.ts';
import { tokenCount } from '../agents/context-usage.ts';
import { costText } from '../core/details.ts';
import { effortLabel } from '../agents/model-choice.ts';
import { attemptOf } from './workflow-attempt.ts';
import { closedLineOf } from './workflow-closing.ts';
import type { Run, RunStep } from './workflow-run.ts';

/** What a stage's session ran on: its coding agent, model id ('' for the agent's default) and effort when one was set. */
export interface StageRan {
  agent: Agent;
  model: string;
  effort?: string;
}

/** Tokens a try used (input with cached, output with reasoning) and its cost in dollars where the agent reports cost. */
export interface StageSpend {
  input: number;
  output: number;
  costUsd?: number;
}

/** On a stage's record, the try under way: what it runs on, the session's spend when it began, and once stopped, its spend. */
export interface StageRunning extends StageRan {
  from: StageSpend;
  spent?: StageSpend;
}

/** A session's spend as the runtime keeps it (shared/details.ts `SessionUsage`). */
export interface SessionSpend {
  costUsd: number;
  tokens?: { input: number; output: number };
}

const TEXT_MAX = 120;
const NONE: StageSpend = { input: 0, output: 0 };

/** The lines of a try that are part of it, not its end: what was asked and answered on the way, a stage left out. */
const PART_OF_TRY: ReadonlySet<RunStep['outcome']> = new Set(['asked', 'replied', 'declined', 'left out', 'answered']);

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const o = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const text = (v: unknown): string | null => (typeof v === 'string' ? v.trim().slice(0, TEXT_MAX) : null);

/** A session's spend so far as a baseline or a reading: zero where it has reported none. */
export function spendOf(usage: SessionSpend | null | undefined): StageSpend {
  if (!usage) return NONE;
  return { input: usage.tokens?.input ?? 0, output: usage.tokens?.output ?? 0, costUsd: usage.costUsd };
}

/** The spend between a baseline and a later reading for this agent: cost left out where it reports none; null when nothing was spent. */
export function spendSince(agent: Agent, from: StageSpend, now: StageSpend): StageSpend | null {
  const input = Math.max(0, now.input - from.input);
  const output = Math.max(0, now.output - from.output);
  const cost = REPORTS_COST[agent] && now.costUsd !== undefined ? Math.max(0, now.costUsd - (from.costUsd ?? 0)) : undefined;
  if (input + output === 0 && !cost) return null;
  return { input, output, ...(cost ? { costUsd: cost } : {}) };
}

/** A stored or synced `ran` read back, or null when it is none (an older run, another shape). */
export function stageRanOf(raw: unknown): StageRan | null {
  const r = o(raw);
  if (!r || !isSelectableAgent(r.agent)) return null;
  const model = text(r.model) ?? '';
  const effort = text(r.effort);
  return { agent: r.agent, model, ...(effort ? { effort } : {}) };
}

/** A stored or synced spend read back, or null. */
export function stageSpendOf(raw: unknown): StageSpend | null {
  const r = o(raw);
  const input = count(r?.input);
  const output = count(r?.output);
  if (!r || input === null || output === null) return null;
  const cost = count(r.costUsd);
  return { input, output, ...(cost !== null ? { costUsd: cost } : {}) };
}

/** A stage record's `ran` read back, or null. */
export function stageRunningOf(raw: unknown): StageRunning | null {
  const ran = stageRanOf(raw);
  if (!ran) return null;
  const r = o(raw)!;
  const spent = stageSpendOf(r.spent);
  return { ...ran, from: stageSpendOf(r.from) ?? NONE, ...(spent ? { spent } : {}) };
}

/** The `ran` and `usage` fields of a stored history line read back, none on an older one. */
export function stepRanOf(raw: Record<string, unknown>): Pick<RunStep, 'ran' | 'usage'> {
  const ran = stageRanOf(raw.ran);
  const usage = ran ? stageSpendOf(raw.usage) : null;
  return { ...(ran ? { ran } : {}), ...(usage ? { usage } : {}) };
}

/** What a try ran on, without its baseline. */
const ranOnly = (r: StageRunning): StageRan => ({ agent: r.agent, model: r.model, ...(r.effort ? { effort: r.effort } : {}) });

/**
 * The run after a step, with what each try it ended ran on and spent: every line the step wrote for a stage whose record
 * holds `ran` (one that ends a try, not one asked or answered on the way) keeps a copy, with the spend since the try began
 * when the session's reading is known; a step that stopped the run at such a stage keeps the spend on the record. `reading`
 * is the session's spend now, by stage. Lines and records the step did not write are left as they were.
 */
export function withTrySpend(before: Run, after: Run, reading: (stage: string) => StageSpend | null): Run {
  if (after === before) return after;
  const old = new Set(before.history);
  let changed = false;
  const history = after.history.map((line) => {
    if (old.has(line) || line.ran || PART_OF_TRY.has(line.outcome)) return line;
    const running = before.stages[line.stage]?.ran;
    if (!running) return line;
    const now = reading(line.stage);
    const usage = now ? spendSince(running.agent, running.from, now) : null;
    changed = true;
    return { ...line, ran: ranOnly(running), ...(usage ? { usage } : {}) };
  });
  let stages = after.stages;
  const at = after.at;
  const rec = at ? after.stages[at] : undefined;
  // A visit with steps has its own line already, which holds its spend: the record keeps none.
  if (at && rec?.ran && closedLineOf(after, attemptOf(after, at)) < 0 && after.state === 'stopped' && before.state !== 'stopped' && rec.ran === before.stages[at]?.ran) {
    const now = reading(at);
    const spent = now ? spendSince(rec.ran.agent, rec.ran.from, now) : null;
    if (spent) {
      stages = { ...stages, [at]: { ...rec, ran: { ...rec.ran, spent } } };
      changed = true;
    }
  }
  return changed ? { ...after, history, stages } : after;
}

/** What a try under way began running on, on its stage's record: a new baseline, any earlier try's spend cleared. */
export function runningFrom(ran: StageRan, usage: SessionSpend | null | undefined): StageRunning {
  return { ...ran, from: spendOf(usage) };
}

/** A model as a stage's facts say it: its name (`label`, from the agent's own list), with its effort when one was set. */
export const modelWords = (ran: Pick<StageRan, 'effort'>, label: string): string => (ran.effort ? `${label} · ${effortLabel(ran.effort)} effort` : label);

/** What a try spent in words: "12.4k in · 3.1k out", with its cost after where the agent reported one. */
export function spendWords(spend: StageSpend): string {
  const tokens = `${tokenCount(spend.input)} in · ${tokenCount(spend.output)} out`;
  return spend.costUsd !== undefined ? `${tokens} · ${costText({ costUsd: spend.costUsd })}` : tokens;
}
