// What a window, or another computer for it, may ask of a followup's plan, and the strict reading of it: each change is
// rebuilt from the fields it may have, so nothing else of a request reaches the plan. Pure.
import { Refused, type Agent, type FollowupItemSource, type PlanDoer, type RunPolicy } from '@kestrel/agent-contract/core';
import { runInstructionsText } from './followup-run-instructions.ts';
import type { BoxSettings, PlanPair, PolicyChange } from './followup-plan-changes.ts';
import { policyProblem } from './followup-run-policy.ts';
import { storedChoice, storedDecision } from './followup-decisions.ts';
import type { AddedWork, DeletedItem, NewItem, RunChange } from './followup-run-changes.ts';

/** Everything a window may ask of a plan: a change to it, another review, stopping the review, or taking the run up again. */
export type PlanAsk = RunChange | { do: 'review'; /** How the run is to go; null: the user's default again. Absent: as before. */ instructions?: string | null } | { do: 'cancel' } | { do: 'resume' } | CombineAsk | HoldAsk;

/** Brings what is finished in a project together for a pull request now: of a track, of these items, or everything. */
export type CombineAsk = { do: 'combine'; project: string; track?: string; items?: string[] };

/** The user's own start of an item, by its attempt: held before its session is made, let go when that did not start. */
export type HoldAsk = { do: 'hold'; item: string; attempt: string } | { do: 'release'; item: string; attempt: string };

/** What a Kestrel answers to a change it does not know: an older one says it of a change made since. */
export const NOT_A_PLAN_CHANGE = 'That is not a change to a plan.';
/** More computers than an account has: past it, a list is not one. */
const COMPUTERS_MAX = 200;
/** Longer than any words an item or a reason may have; the rules of each say their own limit. */
const WORDS_MAX = 4000;
const ID_MAX = 300;
const object = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refused(NOT_A_PLAN_CHANGE);
  return value as Record<string, unknown>;
};
const name = (value: unknown): string => {
  if (typeof value !== 'string' || !value || value.length > ID_MAX) throw new Refused(NOT_A_PLAN_CHANGE);
  return value;
};
const names = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length > 1000) throw new Refused(NOT_A_PLAN_CHANGE);
  return value.map(name);
};
const place = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Refused(NOT_A_PLAN_CHANGE);
  return value;
};
const pairsOf = (value: unknown): PlanPair[] => {
  if (!Array.isArray(value) || !value.length || value.length > 1000) throw new Refused(NOT_A_PLAN_CHANGE);
  return value.map((p) => {
    const [before, after] = names(p);
    return [name(before), name(after)];
  });
};
/** A set of computers, each once; null where the choice is left to the plan, or to the computer that runs the list. */
const computersOf = (value: unknown): string[] | null => {
  if (value === null) return null;
  const ids = [...new Set(names(value))];
  if (ids.length > COMPUTERS_MAX) throw new Refused(NOT_A_PLAN_CHANGE);
  return ids;
};
const textOrNull = (value: unknown): string | null => (value === null ? null : name(value));
const entries = (value: unknown): [string, Record<string, unknown>][] => Object.entries(object(value)).slice(0, 1000).map(([k, v]) => [name(k), object(v)]);

const words = (value: unknown): string => {
  if (typeof value !== 'string' || value.length > WORDS_MAX) throw new Refused(NOT_A_PLAN_CHANGE);
  return value;
};
/** An item's key, made by whoever adds it so that asking twice adds it once. */
const newKey = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[\w-]{8,100}$/.test(value)) throw new Refused(NOT_A_PLAN_CHANGE);
  return value;
};
const several = <T>(value: unknown, read: (raw: Record<string, unknown>) => T): T[] => {
  if (!Array.isArray(value) || value.length > 1000) throw new Refused(NOT_A_PLAN_CHANGE);
  return value.map((each) => read(object(each)));
};
const waived = (raw: Record<string, unknown>): { waived?: true } => (raw.waived === true ? { waived: true } : {});
const newItem = (raw: Record<string, unknown>): NewItem => ({ key: newKey(raw.key), text: words(raw.text), ...(raw.context !== undefined ? { context: words(raw.context) } : {}) });

const addedWork = (raw: Record<string, unknown>): AddedWork => ({
  ...(raw.project !== undefined ? { project: textOrNull(raw.project) } : {}), ...(raw.step !== undefined ? { step: name(raw.step) } : {}), ...(raw.start === true ? { start: true } : {}),
});

const ITEM_STATES: readonly unknown[] = ['open', 'back', 'done', 'gone'] satisfies FollowupItemSource['state'][];
function itemSourceOf(value: unknown): FollowupItemSource {
  const s = object(value);
  if (!ITEM_STATES.includes(s.state)) throw new Refused(NOT_A_PLAN_CHANGE);
  return { id: name(s.id), state: s.state as FollowupItemSource['state'], at: place(s.at), ...(s.edited === true ? { edited: true } : {}), ...(s.again !== undefined ? { again: words(s.again) } : {}) };
}

/** What a deleted decision was, by the rules every decision has; a refusal rather than an error, for a window sends it. */
function decisionOf(raw: Record<string, unknown>): Pick<DeletedItem, 'decision' | 'choice'> {
  if (raw.decision === undefined) return {};
  const [decision, choice] = [storedDecision(raw.decision), raw.choice === undefined ? null : storedChoice(raw.choice)];
  if (!decision || (raw.choice !== undefined && !choice)) throw new Refused(NOT_A_PLAN_CHANGE);
  return { decision, ...(choice ? { choice } : {}) };
}

function deletedOf(value: unknown): NonNullable<Extract<RunChange, { do: 'restore' }>['deleted']> {
  const d = object(value);
  const rows = several(d.rows, (i) => ({
    key: name(i.key), text: words(i.text), ...(i.depth !== undefined ? { depth: place(i.depth) } : {}), ...(i.context !== undefined ? { context: words(i.context) } : {}), ...(i.notes !== undefined ? { notes: words(i.notes) } : {}),
    ...(i.source !== undefined ? { source: itemSourceOf(i.source) } : {}), ...decisionOf(i), after: textOrNull(i.after),
  }));
  if (!rows.length) throw new Refused(NOT_A_PLAN_CHANGE);
  return { rows, needs: several(d.needs, (x) => ({ key: name(x.key), why: words(x.why), ...waived(x) })), ...(d.date !== undefined ? { date: name(d.date) } : {}) };
}

function restoreOf(c: Record<string, unknown>): Extract<RunChange, { do: 'restore' }> {
  if (c.pick !== 'off' && c.pick !== 'on' && c.pick !== 'go') throw new Refused(NOT_A_PLAN_CHANGE);
  const to = c.place === undefined ? null : object(c.place);
  return {
    do: 'restore', item: name(c.item), pick: c.pick, ...(to ? { place: { box: name(to.box), at: place(to.at) } } : {}),
    waited: several(c.waited, (x) => ({ item: name(x.item), why: words(x.why), ...waived(x) })), skipped: names(c.skipped),
    ...(c.later === true ? { later: true } : {}), ...(c.deleted !== undefined ? { deleted: deletedOf(c.deleted) } : {}),
  };
}

/** A policy as a window sends it: every part of it said, so nothing is ever granted by leaving it out. */
export function policyOf(value: unknown): RunPolicy {
  const p = object(value);
  const flags = [p.review, p.open, p.autopilot, p.merge];
  if ((p.orchestrators !== 'run' && p.orchestrators !== 'track') || (p.combine !== 'repository' && p.combine !== 'track') || flags.some((f) => typeof f !== 'boolean')) throw new Refused(NOT_A_PLAN_CHANGE);
  const policy: RunPolicy = { orchestrators: p.orchestrators, combine: p.combine, review: p.review === true, open: p.open === true, autopilot: p.autopilot === true, merge: p.merge === true };
  const problem = policyProblem(policy);
  if (problem) throw new Refused(problem);
  return policy;
}

/** A change of some of a policy: only the parts it may name, each of the kind it is. */
function policyPartOf(value: unknown): PolicyChange {
  const p = object(value);
  const flags = ['review', 'open', 'autopilot', 'merge'] as const;
  const known = Object.keys(p).every((k) => k === 'orchestrators' || k === 'combine' || (flags as readonly string[]).includes(k));
  const isRight = (p.orchestrators === undefined || p.orchestrators === 'run' || p.orchestrators === 'track') && (p.combine === undefined || p.combine === 'repository' || p.combine === 'track') && flags.every((f) => p[f] === undefined || typeof p[f] === 'boolean');
  if (!known || !isRight || !Object.keys(p).length) throw new Refused(NOT_A_PLAN_CHANGE);
  return { ...p } as PolicyChange;
}

function settingsOf(raw: Record<string, unknown>): BoxSettings {
  const known = ['name', 'by', 'project', 'machines', 'agent', 'model', 'factory'];
  if (!Object.keys(raw).length || Object.keys(raw).some((k) => !known.includes(k))) throw new Refused('That is not a setting of a box.');
  return {
    ...(raw.name !== undefined ? { name: name(raw.name) } : {}), ...(raw.by !== undefined ? { by: name(raw.by) as PlanDoer } : {}),
    ...(raw.project !== undefined ? { project: textOrNull(raw.project) } : {}), ...(raw.machines !== undefined ? { machines: computersOf(raw.machines) } : {}),
    ...(raw.agent !== undefined ? { agent: textOrNull(raw.agent) as Agent | null } : {}), ...(raw.model !== undefined ? { model: textOrNull(raw.model) } : {}),
    ...(raw.factory !== undefined ? { factory: textOrNull(raw.factory) } : {}),
  };
}

/** A change as a window or another computer sent it, rebuilt from the fields it may have. */
export function asPlanChange(raw: unknown): RunChange {
  const c = object(raw);
  switch (c.do) {
    case 'move': {
      const to = object(c.to);
      const before = to.before === undefined ? {} : { before: name(to.before) };
      if ((c.item === undefined) === (c.box === undefined) || (to.track === undefined) === (to.box === undefined)) throw new Refused('Move one box or one item, to one place.');
      return { do: 'move', ...(c.item !== undefined ? { item: name(c.item) } : { box: name(c.box) }), to: to.box !== undefined ? { box: name(to.box), ...before } : { track: name(to.track), ...before } };
    }
    case 'pick': return { do: 'pick', items: names(c.items), on: c.on === true };
    case 'box': return { do: 'box', box: name(c.box), set: settingsOf(object(c.set)) };
    case 'computers': return { do: 'computers', computers: computersOf(c.computers) };
    case 'forget': return { do: 'forget', item: name(c.item), key: name(c.key) };
    case 'fix': return { do: 'fix', pairs: pairsOf(c.pairs) };
    case 'anyway': return { do: 'anyway', pairs: pairsOf(c.pairs) };
    case 'place': return {
      do: 'place', items: Object.fromEntries(entries(c.items).map(([k, v]) => [k, { box: name(v.box), at: place(v.at) }])),
      boxes: Object.fromEntries(entries(c.boxes).map(([k, v]) => [k, { track: name(v.track), at: place(v.at) }])),
    };
    case 'start': return { do: 'start', items: names(c.items), ...(c.policy !== undefined ? { policy: policyOf(c.policy) } : {}) };
    case 'policy': return { do: 'policy', set: policyPartOf(c.set) };
    case 'retry': case 'troubleshoot': return { do: c.do, box: name(c.box) };
    case 'track': return { do: 'track', track: name(c.track), name: textOrNull(c.name) };
    case 'remove': return { do: 'remove', item: name(c.item), ...(c.delete === true ? { delete: true } : {}) };
    case 'add-track': return { do: 'add-track', name: name(c.name), items: several(c.items, newItem), ...addedWork(c), ...(c.each === true ? { each: true } : {}) };
    case 'add': {
      const to = object(c.to);
      return { do: 'add', ...newItem(c), ...addedWork(c), to: { track: name(to.track), ...(to.before === undefined ? {} : { before: name(to.before) }) } };
    }
    case 'restore': return restoreOf(c);
    default: throw new Refused(NOT_A_PLAN_CHANGE);
  }
}

/** Whatever a window may ask, rebuilt from the fields it may have. */
export function asPlanAsk(raw: unknown): PlanAsk {
  const { do: asked, item, attempt } = object(raw);
  if (asked === 'hold' || asked === 'release') return { do: asked, item: name(item), attempt: name(attempt) };
  if (asked === 'combine') {
    const { project, track, items } = object(raw);
    return { do: 'combine', project: name(project), ...(track !== undefined ? { track: name(track) } : {}), ...(items !== undefined ? { items: names(items) } : {}) };
  }
  if (asked === 'review') {
    const { instructions } = object(raw);
    return { do: 'review', ...(instructions !== undefined ? { instructions: instructions === null ? null : runInstructionsText(instructions) } : {}) };
  }
  return asked === 'cancel' || asked === 'resume' ? { do: asked } : asPlanChange(raw);
}
