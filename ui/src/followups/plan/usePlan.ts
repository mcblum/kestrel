// The plan of one followup as its page draws it: the plan in the store laid over the followup's items, with where each
// session of it stands and what it needs from the user, and one way to change it. The server decides and answers with the
// plan as it is then (POST /api/followups/plan). A checkbox, and work added to a run or taken out of it, show before the
// answer and go back when it is refused.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { FollowupPlan, PlanPick } from '@kestrel/agent-contract/core';
import { layoutOf, needsOf, planSessionOf, removalOf, undoOf, type FollowupRow, type CombineAsk, type PlanAsk, type PlanChange, type PlanFacts, type PlanLayout, type PlanSession, type PolicyChange, type RunNeeds } from '@kestrel/factories';
import { settleReplies, useRunReplies } from './run-replies.ts';
import { appStore, messageFor, reportRefusal, useApp } from '../../store.ts';
import { toasts } from '../../toasts.ts';
import { useMinuteNow } from '../../useNow.ts';
import { askPlan, checkItem } from '../actions.ts';
import { listArrived, trackChange } from './list-arrivals.ts';
import { listStatus, statusSessions, type ListStatus } from './list-status.ts';
import { addStep, addTrack, type NewStep, type NewTrackWork } from './run-changes.ts';
import { answeredStep, isSettled, withPending, type PendingChange, type Row, type Step } from './run-pending.ts';
import { runSessions, withoutPutAway, withReply } from './run-words.ts';

/** What puts a change back, and what the button says of it. */
interface Undo {
  changes: PlanChange[];
  move: boolean;
}

/** `started`: it was added and confirmed. `selected`: it is in the run and waits for the user's Start. `refused`: nothing was added. */
export type Added = 'started' | 'selected' | 'refused';

export interface PlanView {
  plan: FollowupPlan;
  /** The followup, with what was just added to it or deleted from it. */
  row: FollowupRow;
  layout: PlanLayout;
  facts: PlanFacts;
  needs: RunNeeds;
  /** A change waits for its answer. */
  busy: boolean;
  /** Asks the server; true when it was taken. A refusal is reported. */
  act: (change: PlanAsk) => Promise<boolean>;
  pick: (items: readonly string[], on: boolean) => void;
  undo: { run: () => void; move: boolean } | null;
  /** Changes what the orchestrator may do: shown at once, and back when it is refused. */
  setPolicy: (set: PolicyChange) => void;
  /** Has finished work brought together. True when it was taken; a refusal is reported. */
  combine: (ask: CombineAsk) => Promise<boolean>;
  /** The projects whose work was asked to be brought together and is not answered yet: their branches are being read. */
  combining: ReadonlySet<string>;
  addStep: (step: NewStep) => Promise<Added>;
  addTrack: (track: NewTrackWork) => Promise<Added>;
  /** Takes an item that has not started out of the run, or off the list too, and offers Undo. */
  remove: (item: { key: string; number: number }, deletes: boolean) => void;
  /** Marks an item done: shown at once, and back when it is refused. */
  markDone: (key: string) => Promise<void>;
  /**
   * An item in the list as it is stored, once what was just added or deleted is in it: until then its place on the page
   * is another item's place in the list. Null, and said, when it is no longer there.
   */
  storedItem: (key: string) => Promise<{ row: FollowupRow; index: number } | null>;
}

/** Each session a run names, as its plan reads it. Narrow: drawn again when one of them changes, not when any session does. */
export function usePlanSessions(row: FollowupRow | undefined): (id: string) => PlanSession | null {
  return useSessionsNamed(useMemo(() => runSessions(row), [row]));
}

function useSessionsNamed(ids: readonly string[]): (id: string) => PlanSession | null {
  const live = useApp(useShallow((s) => ids.map((id) => s.sessionsById.get(id))));
  const archived = useApp(useShallow((s) => ids.map((id) => (s.sessionsById.has(id) ? undefined : s.workspace?.archived.sessions.find((x) => x.id === id)))));
  const replies = useRunReplies();
  const putAway = useApp((s) => s.putAway);
  useEffect(() => settleReplies(live), [live, replies]);
  return useMemo(() => {
    const known = new Map(ids.map((id, i): [string, PlanSession | null] => {
      const [now, before] = [live[i], archived[i]];
      return [id, now ? withReply(planSessionOf(withoutPutAway(now, putAway), false), now, replies.get(id)) : before ? planSessionOf(before, true) : null];
    }));
    return (id) => known.get(id) ?? null;
  }, [ids, live, archived, replies, putAway]);
}

export function usePlanFacts(row: FollowupRow | undefined): PlanFacts {
  const now = useMinuteNow();
  const sessionOf = usePlanSessions(row);
  const project = row?.projectId ?? null;
  return useMemo((): PlanFacts => ({ sessionOf, now: Math.max(now, Date.now()), project }), [sessionOf, now, project]);
}

/** What goes on in each followup now, by its id; null for one that is not running. */
export function useListStatuses(rows: readonly FollowupRow[]): ReadonlyMap<string, ListStatus | null> {
  const now = useMinuteNow();
  const sessionOf = useSessionsNamed(useMemo(() => [...new Set(rows.flatMap(statusSessions))], [rows]));
  return useMemo(() => {
    const at = Math.max(now, Date.now());
    return new Map(rows.map((row) => [row.id, listStatus(row, { sessionOf, now: at, project: row.projectId })]));
  }, [rows, sessionOf, now]);
}

const MOVES: readonly string[] = ['move', 'fix'];

export function usePlan(stored: FollowupRow): PlanView {
  const facts = usePlanFacts(stored);
  // Checkboxes pressed and not answered yet, over the plan the server last said.
  const [pressed, setPressed] = useState<Readonly<Record<string, PlanPick>>>({});
  const [pending, setPending] = useState<readonly PendingChange[]>([]);
  /** Items marked done whose check is not answered yet. */
  const [finishing, setFinishing] = useState<ReadonlySet<string>>(new Set());
  const [waiting, setWaiting] = useState(0);
  const [undos, setUndos] = useState<readonly Undo[]>([]);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const saved = stored as Row;
  const rowNow = useCallback((): Row => {
    const row = appStore.get().followups?.rows.find((r) => r.id === stored.id);
    return row?.plan ? (row as Row) : saved;
  }, [stored.id, saved]);

  useEffect(() => {
    setPending((all) => (all.some((p) => isSettled(p, saved)) ? all.filter((p) => !isSettled(p, saved)) : all));
  }, [saved, pending]);

  const row = useMemo((): Row => {
    const laid = withPending(saved, pending, facts);
    const now = finishing.size ? { ...laid, items: laid.items.map((i) => (i.key && finishing.has(i.key) ? { ...i, checked: true } : i)) } : laid;
    return Object.keys(pressed).length ? { ...now, plan: { ...now.plan, picks: { ...now.plan.picks, ...pressed } } } : now;
  }, [saved, pending, pressed, finishing, facts]);
  const { plan } = row;
  const latest = useRef({ row, facts, rowNow });
  latest.current = { row, facts, rowNow };
  const layout = useMemo(() => layoutOf(plan, row, facts), [plan, row, facts]);
  const needs = useMemo(() => needsOf(plan, row, facts), [plan, row, facts]);

  /** One at a time, in the order they were made: a change is judged against the plan the one before it left. */
  const queued = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = line.current.then(work);
    line.current = next.catch(() => undefined);
    setWaiting((n) => n + 1);
    void next.catch(() => undefined).finally(() => setWaiting((n) => n - 1));
    return next;
  }, []);

  const send = useCallback((change: PlanAsk): Promise<{ before: FollowupPlan; after: FollowupPlan | null } | null> => queued(async () => {
    const before = latest.current.rowNow().plan;
    try {
      return { before, after: await askPlan(stored.id, change) };
    } catch (error) {
      reportRefusal(messageFor(error));
      return null;
    }
  }), [stored.id, queued]);

  /** Shows a change of the list at once and asks for it, a request at a time. False when nothing was taken; the reason of a refusal is reported. */
  const change = useCallback((steps: readonly Step[]): Promise<boolean> => {
    let left: PendingChange = { id: crypto.randomUUID(), steps };
    const show = (next: PendingChange | null) => setPending((all) => all.flatMap((p) => (p.id !== left.id ? [p] : next ? [next] : [])));
    setPending((all) => [...all, left]);
    const answered = queued(async () => {
      while (left.steps.length) {
        const { facts: known, rowNow: held } = latest.current;
        const asked = left.steps[0]!(withPending(held(), [{ ...left, steps: [] }], known), known);
        try {
          if (asked) await askPlan(stored.id, asked);
          left = asked ? answeredStep(left, asked, latest.current.rowNow(), latest.current.facts) : { ...left, steps: left.steps.slice(1) };
        } catch (error) {
          reportRefusal(messageFor(error));
          left = { ...left, steps: [] };
        }
        show(left.steps.length || left.answered ? left : null);
      }
      return left.answered !== undefined;
    });
    trackChange(stored.id, answered.then((taken) => (taken ? left : null)));
    return answered;
  }, [stored.id, queued]);

  const act = useCallback(async (asked: PlanAsk): Promise<boolean> => {
    const done = await send(asked);
    if (done?.after && MOVES.includes(asked.do)) {
      const back = undoOf(done.before, done.after);
      if (Object.keys(back.items).length || Object.keys(back.boxes).length) setUndos((u) => [...u, { changes: [back], move: true }]);
    }
    // What is confirmed is not taken back by Undo.
    if (done && asked.do === 'start') setUndos([]);
    return done !== null;
  }, [send]);

  const pick = useCallback((items: readonly string[], on: boolean) => {
    const was = latest.current.row.plan.picks;
    const changed = items.filter((key) => ((was[key] ?? 'off') !== 'off') !== on);
    setPressed((p) => ({ ...p, ...Object.fromEntries(items.map((key) => [key, on ? (was[key] === 'go' ? 'go' : 'on') : 'off'] as const)) }));
    void send({ do: 'pick', items: [...items], on }).then((done) => {
      if (done && changed.length) setUndos((u) => [...u, { changes: [{ do: 'pick', items: changed, on: !on }], move: false }]);
      setPressed((p) => Object.fromEntries(Object.entries(p).filter(([key, value]) => !items.includes(key) || (value !== 'off') !== on)));
    });
  }, [send]);

  const added = useCallback(async (steps: readonly Step[], key: string): Promise<Added> => {
    if (!(await change(steps))) return 'refused';
    return latest.current.rowNow().plan.picks[key] === 'go' ? 'started' : 'selected';
  }, [change]);

  const remove = useCallback(({ key, number }: { key: string; number: number }, deletes: boolean) => {
    const { row: now } = latest.current;
    const back = removalOf(now.plan, now, key, deletes);
    const said = toasts.show(deletes ? `Removed #${number} from this run and deleted it from Followups.` : `Removed #${number} from this run. It’s still in Followups.`, back ? async () => { await change([() => back]); } : undefined);
    void change([() => ({ do: 'remove', item: key, ...(deletes ? { delete: true as const } : {}) })]).then((taken) => { if (!taken) toasts.dismiss(said); });
  }, [change]);

  const storedItem = useCallback(async (key: string) => {
    await listArrived(stored.id);
    const held = latest.current.rowNow();
    const index = held.items.findIndex((i) => i.key === key);
    if (index >= 0) return { row: held, index };
    reportRefusal('That item is no longer on this list.');
    return null;
  }, [stored.id]);
  const markDone = useCallback(async (key: string) => {
    setFinishing((all) => new Set([...all, key]));
    const at = await storedItem(key);
    if (at) await checkItem(at.row, at.index, true, at.row.items);
    setFinishing((all) => new Set([...all].filter((k) => k !== key)));
  }, [storedItem]);

  const setPolicy = useCallback((set: PolicyChange) => void change([() => ({ do: 'policy', set })]), [change]);

  const [combining, setCombining] = useState<ReadonlySet<string>>(new Set());
  // Not in line with the other changes: it asks every computer that has some of the work, which can take minutes.
  const combine = useCallback(async (asked: CombineAsk): Promise<boolean> => {
    setCombining((all) => new Set([...all, asked.project]));
    try {
      await askPlan(stored.id, asked);
      return true;
    } catch (error) {
      reportRefusal(messageFor(error));
      return false;
    } finally {
      setCombining((all) => new Set([...all].filter((p) => p !== asked.project)));
    }
  }, [stored.id]);

  const last = undos.at(-1);
  const undo = useMemo(() => last ? {
    move: last.move,
    run: () => {
      setUndos((u) => u.filter((x) => x !== last));
      for (const back of last.changes) void send(back);
    },
  } : null, [last, send]);

  return {
    plan, row, layout, facts, needs, busy: waiting > 0, act, pick, undo, remove, markDone, storedItem, setPolicy, combine, combining,
    addStep: useCallback((step) => added(addStep(step), step.key), [added]),
    addTrack: useCallback((track) => added(addTrack(track), track.items[0]!.key), [added]),
  };
}
