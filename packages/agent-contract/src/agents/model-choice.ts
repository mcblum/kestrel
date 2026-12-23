// The model, effort and fast-mode choice under the message box, as data. Pure; shared by the UI's
// model menu and its tests. What a model supports comes from the agent (ModelOption: `efforts`,
// `fast`, `resolves`), never from a list of names kept here.
//
// Which models are "current" (listed first, numbered) and which go under "More models" is derived
// from the agent's own list: models are grouped into families by their name with the version
// number and any bracketed note taken out ("Opus 5.5" → opus, "GPT-6.1-Sol" → gpt sol, so Codex's
// Sol, Terra and Luna lines are families of their own), and the highest version in each family is
// current unless the family has a configured default. An adapter can also recommend a model to
// list first. Entries that stand for the same model (an alias and its full id) are listed once.
// The agent's "Default" entry (id '')
// is a row of its own, named for the model it stands for, unless another row is that same model.
//
// A saved id the list no longer has is shown through the list's `former` entries (former-models.ts):
// `rowStandingFor` is the one place that says which listed model an id means.
import type { ModelOption } from './types.ts';
import type { MenuItem } from '../core/menu.ts';

export interface ModelSettings {
  /** Empty means the agent's default. */
  model: string;
  /** Empty or absent means the model's own default effort. */
  effort?: string;
  fast?: boolean;
}

type Entry = Pick<ModelOption, 'id' | 'resolves' | 'former'>;

/** The canonical model an entry stands for. */
const standsFor = (m: Entry): string => m.resolves ?? m.id;

/** The entries that can be chosen: the agent's own list, without the ids kept only for their names. */
export const offeredModels = <M extends Entry>(models: readonly M[]): M[] => models.filter((m) => !m.former);

/** The canonical model an id outside the list means: what it stood for when it was listed, else the id itself. */
const modelMeant = (models: readonly Entry[], id: string): string => models.find((m) => m.former && m.id === id)?.resolves ?? id;

/**
 * The listed entry a saved id means: the entry with that id, else the one for the very same model (an alias the agent
 * dropped, a full id it now lists by an alias). Undefined when the list has no such model.
 */
function rowStandingFor<M extends Entry>(models: readonly M[], id: string): M | undefined {
  const listed = offeredModels(models);
  const exact = listed.find((m) => m.id === id);
  if (exact || id === '') return exact;
  const model = modelMeant(models, id);
  return listed.find((m) => m.id !== '' && standsFor(m) === model) ?? listed.find((m) => m.id === '' && m.resolves === model);
}

/**
 * Whether a saved model name is one the agent does not offer now: the agent answered for itself
 * (`fromSdk`), the name is not its default (''), and no entry has it as its id or stands for it.
 * A name saved under one sign-in can stop being offered under another, and a session started on it
 * can fail. False while the agent has not answered: nothing is known then.
 */
export function modelNotListed(models: readonly Entry[], fromSdk: boolean, model: string): boolean {
  return fromSdk && model !== '' && rowStandingFor(models, model) === undefined;
}

/** Shown for a saved model Kestrel has no name for, once its agent has answered without it. Never the id. */
export const UNNAMED_MODEL = 'Model no longer offered';
/** The same while the agent has not answered: nothing is known of the model yet. */
export const UNREAD_MODEL = 'Saved model';

/** What is said of a chosen model its agent does not offer now, in full; null for one it offers, or while that is not known. */
export function notOfferedText(models: readonly ModelOption[], fromSdk: boolean, model: string, agentName: string): string | null {
  if (!modelNotListed(models, fromSdk, model)) return null;
  return `${agentName} no longer offers ${knownName(models, model) ?? 'this model'}. Kestrel keeps your choice and still asks for it, so a session may fail to start. To change it, choose a model ${agentName} lists.`;
}

/**
 * The id to hand the agent for a saved one. A listed id goes as it is. One the list dropped goes as the id the same
 * model is listed under now, so what runs is what the menu ticks. With no such model it goes as saved: the agent runs
 * it or refuses it with its reason, and Kestrel never puts another model in its place.
 */
export function modelToSend(models: readonly ModelOption[], id: string): string {
  const listed = offeredModels(models).filter((m) => m.id !== '');
  if (id === '' || listed.some((m) => m.id === id)) return id;
  const model = modelMeant(models, id);
  return (listed.find((m) => m.id === model) ?? listed.find((m) => standsFor(m) === model))?.id ?? id;
}

const EFFORT_LABEL: Record<string, string> = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };

export const effortLabel = (effort: string): string => EFFORT_LABEL[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);

const VERSION = /(\d+(?:\.\d+)?)/;

/** The model's line: its name without the version or a bracketed note, in lower-case words. */
export function family(label: string): string {
  const words = label.replace(/\([^)]*\)/g, ' ').replace(VERSION, ' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.join(' ') || label.trim().toLowerCase();
}
const version = (m: ModelOption) => {
  const found = VERSION.exec(m.label.replace(/\([^)]*\)/g, ' '));
  return found ? Number(found[1]) : Number.NEGATIVE_INFINITY;
};

const MODEL_ID = /claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?!\d)/i;
const NAMED = /^[A-Z][A-Za-z]+ \d+(?:\.\d+)?$/;

/**
 * What to call the agent's default when it is a row of its own: the model it stands for, read from
 * its description ("Opus 5.5 · Best for…") or from the id it resolves to (a provider's own id such
 * as a Bedrock one still carries "claude-opus-5-5"), else "Default".
 */
export function defaultName(option: ModelOption): string {
  const lead = (option.description ?? '').split('·')[0]!.trim();
  if (NAMED.test(lead)) return lead;
  // "Use the default model (currently Opus 5.5)"
  const currently = /\(currently ([A-Z][A-Za-z]+ \d+(?:\.\d+)?)\)/.exec(option.description ?? '');
  if (currently) return currently[1]!;
  const id = MODEL_ID.exec(option.resolves ?? '');
  if (!id) return option.label || 'Default';
  const name = id[1]!.charAt(0).toUpperCase() + id[1]!.slice(1).toLowerCase();
  return `${name} ${id[2]}${id[3] ? `.${id[3]}` : ''}`;
}

/**
 * The rows the menu can show, in the agent's order. The agent's default (id '') is left out only
 * when another row stands for the very same model (then that row is ticked for it). Otherwise it
 * is a row of its own, first, named for the model it stands for: on a provider where the aliases
 * point elsewhere (Bedrock: "opus" may be an older Opus the account has not enabled) the default
 * is the one model that is sure to work, and it must be possible to choose it and to go back to it.
 * Other entries that stand for one model (an alias and its full id) are listed once.
 */
function rowsOf(all: readonly ModelOption[]): ModelOption[] {
  const models = offeredModels(all);
  const base = models.find((m) => m.id === '');
  const others = models.filter((m) => m.id !== '');
  const stoodFor = base?.resolves !== undefined && others.some((m) => standsFor(m) === base.resolves);
  const seen = new Set<string>();
  const rows = others.filter((m) => {
    const key = standsFor(m);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return base && !stoodFor ? [{ ...base, label: defaultName(base) }, ...rows] : rows;
}

/** Split the list into first-level models and the rest, keeping the agent's order after its recommendation. */
export function splitModels(models: readonly ModelOption[]): { current: ModelOption[]; more: ModelOption[] } {
  const rows = rowsOf(models);
  // The default's row: its own, or the row that stands for the same model (a configured GPT-6-Astra
  // while GPT-6.2-Astra is listed). It is the current one of its line, never pushed under More
  // models by a row that only looks newer.
  const defaultId = rowFor(models, '')?.id;
  const isDefault = (m: ModelOption) => m.id === defaultId;
  const newest = new Map<string, ModelOption>();
  for (const m of rows) {
    const best = newest.get(family(m.label));
    if (!best || (!isDefault(best) && (isDefault(m) || version(m) > version(best)))) newest.set(family(m.label), m);
  }
  const recommended = rows.find((m) => m.recommended);
  const current = rows.filter((m) => m !== recommended && newest.get(family(m.label)) === m);
  if (recommended) current.unshift(recommended);
  return { current, more: rows.filter((m) => !current.includes(m)) };
}

/** The entry a model id means: the listed one, else what is kept of an id the agent no longer lists; undefined for one never known. */
export const optionFor = (models: readonly ModelOption[], id: string): ModelOption | undefined => rowStandingFor(models, id) ?? models.find((m) => m.former && m.id === id);

/** The row a model id is shown as: the default is the row that stands for the same model, or its own named row. */
function rowFor(models: readonly ModelOption[], id: string): ModelOption | undefined {
  const option = optionFor(models, id);
  if (!option || option.id !== '') return option;
  const same = option.resolves === undefined ? undefined : offeredModels(models).find((m) => m.id !== '' && standsFor(m) === option.resolves);
  return same ?? rowsOf(models).find((m) => m.id === '') ?? option;
}

/** The menu's rows in its order: the current models, then those under "More models" (`more`). For a list shown elsewhere (a phone's New session). */
export function menuRows(models: readonly ModelOption[]): { option: ModelOption; more: boolean }[] {
  const { current, more } = splitModels(models);
  return [...current.map((option) => ({ option, more: false })), ...more.map((option) => ({ option, more: true }))];
}

/** The id of the menu row a model id is ticked as; undefined when no row stands for it (not listed). */
export function rowIdFor(models: readonly ModelOption[], id: string): string | undefined {
  const row = rowFor(models, id);
  if (!row || row.former) return undefined;
  const rows = rowsOf(models);
  return (rows.find((r) => r.id === row.id) ?? rows.find((r) => standsFor(r) === standsFor(row)))?.id;
}

/** The name the provider gave a model, now or when it was last listed; undefined when Kestrel has none for this id. */
export function knownName(models: readonly ModelOption[], id: string): string | undefined {
  const row = rowFor(models, id);
  // An entry kept under its bare id was never named by its provider.
  return row && !(row.former && row.label === row.id) ? row.label : undefined;
}

/**
 * What a model is called wherever a choice is shown: the name the provider gave it. Never its id: with no name known
 * it says the model is no longer offered, or, while the agent has not answered (`fromSdk` false), a neutral word.
 */
export function modelLabel(models: readonly ModelOption[], id: string, fromSdk = false): string {
  return knownName(models, id) ?? (id === '' ? 'Default' : fromSdk ? UNNAMED_MODEL : UNREAD_MODEL);
}

/**
 * The settings with what the model cannot take left out: an effort it does not list, fast mode
 * when it has none. Used when the model changes and to show the row; an unknown model (the list
 * has not arrived, or never had it) keeps everything, since there is nothing to judge by.
 */
export function fitToModel(models: readonly ModelOption[], s: ModelSettings): ModelSettings {
  const option = optionFor(models, s.model);
  if (!option) return s;
  const effort = s.effort && option.efforts?.includes(s.effort) ? s.effort : '';
  return { model: s.model, effort, fast: option.fast ? s.fast === true : false };
}

/** The effort shown beside the model in the row; null when there is nothing to show. */
export function shownEffort(models: readonly ModelOption[], s: ModelSettings): string | null {
  const fitted = fitToModel(models, s);
  return fitted.effort ? effortLabel(fitted.effort) : null;
}

const MAX_SHORTCUTS = 9;

const modelRow = (row: ModelOption, ticked: string | undefined, shortcut?: number): MenuItem => ({
  id: `model:${row.id}`,
  label: row.label,
  checked: row.id === ticked,
  ...(shortcut !== undefined && shortcut <= MAX_SHORTCUTS ? { shortcut: String(shortcut) } : {}),
});

/** The model menu: current models (numbered), Effort and More models submenus, the fast-mode switch. */
export function modelMenu(models: readonly ModelOption[], s: ModelSettings): MenuItem[] {
  const { current, more } = splitModels(models);
  const option = optionFor(models, s.model);
  const ticked = rowIdFor(models, s.model);
  const fitted = fitToModel(models, s);
  const items: MenuItem[] = current.map((row, i) => modelRow(row, ticked, i + 1));
  const efforts = option?.efforts ?? [];
  const grouped: MenuItem[] = [];
  if (efforts.length > 0) {
    grouped.push({
      id: 'effort',
      label: 'Effort',
      value: fitted.effort ? effortLabel(fitted.effort) : 'Default',
      children: [{ id: 'effort:', label: 'Default', checked: !fitted.effort }, ...efforts.map((e) => ({ id: `effort:${e}`, label: effortLabel(e), checked: fitted.effort === e }))],
    });
  }
  if (more.length > 0) grouped.push({ id: 'more-models', label: 'More models', children: more.map((row) => modelRow(row, ticked)) });
  if (grouped[0] && items.length > 0) grouped[0] = { ...grouped[0], separatorBefore: true };
  items.push(...grouped);
  if (option?.fast) items.push({ id: 'fast', label: 'Enable fast mode', toggle: true, checked: fitted.fast === true, heading: 'Fast mode', separatorBefore: items.length > 0 });
  return items;
}

/** The settings after picking an item of `modelMenu`; unchanged for an id it does not know. */
export function pickFromMenu(models: readonly ModelOption[], s: ModelSettings, itemId: string): ModelSettings {
  if (itemId.startsWith('model:')) {
    const model = itemId.slice('model:'.length);
    // The row already ticked for an id the agent dropped is the same choice: kept as it was saved.
    if (s.model !== '' && model !== s.model && rowIdFor(models, s.model) === model) return s;
    return fitToModel(models, { ...s, model });
  }
  if (itemId.startsWith('effort:')) return { ...s, effort: itemId.slice('effort:'.length) };
  if (itemId === 'fast') return { ...s, fast: !s.fast };
  return s;
}
