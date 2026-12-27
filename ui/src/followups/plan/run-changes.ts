// What the run's page asks when work is added to a run: one request, or a few in order, each made from the run as it is
// after the one before (run-pending.ts draws the same ones ahead of their answers). The only place that says how a step or a
// track is added. Pure.
import type { PlanDoer } from '@kestrel/agent-contract/core';
import { layoutOf } from '@kestrel/factories';
import { chosenItems } from './moves.ts';
import type { Context, Row, Step } from './run-pending.ts';

/** The most words the form takes: what fits in an item and the context under it. */
export const WORK_MAX = 1000;
const TITLE_MAX = 500;

/** Words typed as one piece of work: the first line names the item, the rest is its context. */
export function workOf(typed: string): { text: string; context?: string } {
  const all = typed.trim();
  const [first = ''] = all.split('\n');
  const text = first.trim();
  if (text.length > TITLE_MAX) return { text: `${text.slice(0, TITLE_MAX - 1).trimEnd()}…`, context: all };
  const context = all.slice(first.length).trim();
  return { text, ...(context ? { context } : {}) };
}

export interface NewStep {
  key: string;
  /** As it was typed (`workOf`). */
  text: string;
  track: string;
  /** The step it comes before; absent: the end of the track. */
  before?: string;
  by: Extract<PlanDoer, 'session' | 'you'>;
  project: string | null;
}

export interface NewTrackWork {
  name: string;
  project: string | null;
  items: readonly { key: string; text: string }[];
}

const boxOf = (row: Row, key: string) => row.plan.boxes[row.plan.places[key]?.box ?? ''];

const yours = (key: string): Step => (row) => {
  const box = boxOf(row, key);
  return !box || box.by === 'you' ? null : { do: 'box', box: box.id, set: { by: 'you' } };
};

/** Whether what is selected is only what was just added: anything else the user selected waits for their own Start. */
const isAlone = (row: Row, keys: readonly string[], ctx: Context): boolean => chosenItems(layoutOf(row.plan, row, ctx)).every((i) => keys.includes(i.key));

const started = (keys: readonly string[]): Step => (row, ctx) => (isAlone(row, keys, ctx) ? { do: 'start', items: [...keys] } : null);

/** A session's step is added, set up and started in one write, or not at all. The user's own is set up after it is there: no session may start on it before. */
export const addStep = ({ key, text, track, before, by, project }: NewStep): Step[] => {
  const to = { track, ...(before ? { before } : {}) };
  if (by === 'session') return [() => ({ do: 'add', key, ...workOf(text), project, start: true, to })];
  return [() => ({ do: 'add', key, ...workOf(text), to }), yours(key), started([key])];
};

/** A track of one step, for one session, in one write: all of it is added and started, or nothing is. */
export const addTrack = ({ name, project, items }: NewTrackWork): Step[] => [
  () => ({ do: 'add-track', name, items: items.map((i) => ({ ...i })), project, start: true }),
];
