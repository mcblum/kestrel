// The ids an agent used to list. A provider's list changes whenever its CLI does (Claude Code dropped the alias `fable`
// and listed `claude-fable-5-2` instead), while a session, a preset or a job keeps the id it was saved with. What each
// id was last listed as (its name, the model it stood for, its effort levels and fast mode) is remembered per agent,
// and what the list lacks is added to it as `former` entries, which model-choice.ts reads. Pure; the server keeps it.
//
// Three sources, in this order: what the id was last listed as; where that is not known (an install from before this
// was remembered), what the agent's own adapter says it stands for (`ModelList.former`), which is then remembered too,
// so the choice keeps meaning that model when a newer one of its line appears.
import type { ModelOption } from './types.ts';

/** The most ids remembered for one agent: OpenCode alone can list several hundred. */
export const MAX_REMEMBERED_MODELS = 1000;
const MAX_TEXT = 300;
const MAX_EFFORTS = 12;

/** What is kept of an entry: not its description or recommendation, which speak of the list it was in. */
const kept = (m: ModelOption): ModelOption => ({
  id: m.id,
  label: m.label,
  ...(m.resolves ? { resolves: m.resolves } : {}),
  ...(m.efforts?.length ? { efforts: [...m.efforts] } : {}),
  ...(m.fast ? { fast: true } : {}),
});

/** The first entry of each id, the default left out. */
function firstOfEach(entries: readonly ModelOption[]): ModelOption[] {
  const seen = new Set(['']);
  return entries.filter((m) => !seen.has(m.id) && Boolean(seen.add(m.id)));
}

/** What is remembered after an agent listed `listed`: the list itself, then what was known of other ids, the newest kept. */
export function rememberModels(before: readonly ModelOption[], listed: readonly ModelOption[], fromAdapter: readonly ModelOption[] = []): ModelOption[] {
  return firstOfEach([...listed.filter((m) => !m.former), ...before, ...fromAdapter]).slice(0, MAX_REMEMBERED_MODELS).map(kept);
}

/** A list with what is known of the ids it lacks, marked `former`. `known` in order of trust: the first entry of an id wins. */
export function withFormer(listed: readonly ModelOption[], known: readonly ModelOption[]): ModelOption[] {
  const ids = new Set(listed.map((m) => m.id));
  const former = firstOfEach(known).filter((m) => !ids.has(m.id));
  return former.length === 0 ? [...listed] : [...listed, ...former.map((m): ModelOption => ({ ...kept(m), former: true }))];
}

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;

/** Remembered models as stored or received: each entry checked, the malformed ones dropped. */
export function asRememberedModels(raw: unknown): ModelOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_REMEMBERED_MODELS).flatMap((value: unknown): ModelOption[] => {
    if (typeof value !== 'object' || value === null) return [];
    const m = value as Record<string, unknown>;
    if (!text(m.id) || !text(m.label)) return [];
    const efforts = Array.isArray(m.efforts) ? m.efforts.filter(text).slice(0, MAX_EFFORTS) : [];
    return [kept({ id: m.id, label: m.label, ...(text(m.resolves) ? { resolves: m.resolves } : {}), efforts, fast: m.fast === true })];
  });
}
