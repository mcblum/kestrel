// The plan of one followup as its page draws it: the plan in the store laid over the followup's items, with where each
// session of it stands, and one way to change it. The server decides and answers with the plan as it is then
// (POST /api/followups/plan); only a checkbox shows before the answer, and goes back when it is refused.
import { useCallback, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { statusOf, type FollowupPlan, type PlanPick, type StatusKey } from '@kestrel/agent-contract/core';
import { layoutOf, undoOf, type FollowupRow, type PlanAsk, type PlanChange, type PlanFacts, type PlanLayout, type PlanSession } from '@kestrel/factories';
import { messageFor, reportRefusal, useApp } from '../../store.ts';
import { useMinuteNow } from '../../useNow.ts';
import { askPlan } from '../actions.ts';

/** What puts a change back, and what the button says of it. */
interface Undo {
  changes: PlanChange[];
  move: boolean;
}

export interface PlanView {
  plan: FollowupPlan;
  layout: PlanLayout;
  facts: PlanFacts;
  /** A change waits for its answer. */
  busy: boolean;
  /** Asks the server; true when it was taken. A refusal is reported. */
  act: (change: PlanAsk) => Promise<boolean>;
  pick: (items: readonly string[], on: boolean) => void;
  undo: { run: () => void; move: boolean } | null;
}

/** The sessions a plan's work and its items name. */
const sessionsOf = (row: FollowupRow | undefined): string[] => [...new Set([
  ...Object.values(row?.plan?.work ?? {}).flat().flatMap((w) => (w.kind === 'session' ? [w.id] : [])),
  ...(row?.items ?? []).flatMap((i) => i.launchedSessionId ?? []),
])];

/** Where each of those sessions stands. Narrow: the page is drawn again when one of them changes, not when any session does. */
export function usePlanSessions(row: FollowupRow | undefined): (id: string) => PlanSession | null {
  const ids = useMemo(() => sessionsOf(row), [row]);
  const stands = useApp(useShallow((s) => ids.map((id) => {
    const live = s.sessionsById.get(id);
    if (live) return statusOf(live);
    const archived = s.workspace?.archived.sessions.find((x) => x.id === id);
    return archived ? `archived ${statusOf(archived)}` : '';
  })));
  return useMemo(() => {
    const known = new Map(ids.map((id, i): [string, PlanSession | null] => {
      const [status, archived] = [stands[i]!.replace('archived ', ''), stands[i]!.startsWith('archived ')];
      return [id, status ? { status: status as StatusKey, archived } : null];
    }));
    return (id) => known.get(id) ?? null;
  }, [ids, stands]);
}

const MOVES: readonly string[] = ['move', 'fix'];

export function usePlan(row: FollowupRow): PlanView {
  const plan = row.plan!;
  const now = useMinuteNow();
  const sessionOf = usePlanSessions(row);
  // Checkboxes pressed and not answered yet, over the plan the server last said.
  const [pressed, setPressed] = useState<Readonly<Record<string, PlanPick>>>({});
  const [waiting, setWaiting] = useState(0);
  const [undos, setUndos] = useState<readonly Undo[]>([]);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef(plan);
  latest.current = plan;
  const picks = useRef(plan.picks);

  const facts = useMemo((): PlanFacts => ({ sessionOf, now: Math.max(now, Date.now()), project: row.projectId }), [sessionOf, now, row.projectId]);
  const shown = useMemo(() => (Object.keys(pressed).length ? { ...plan, picks: { ...plan.picks, ...pressed } } : plan), [plan, pressed]);
  picks.current = shown.picks;
  const layout = useMemo(() => layoutOf(shown, row, facts), [shown, row, facts]);

  /** One at a time, in the order they were made: a change is judged against the plan the one before it left. */
  const send = useCallback((change: PlanAsk): Promise<{ before: FollowupPlan; after: FollowupPlan | null } | null> => {
    const next = line.current.then(async () => {
      const before = latest.current;
      try {
        return { before, after: await askPlan(row.id, change) };
      } catch (error) {
        reportRefusal(messageFor(error));
        return null;
      }
    });
    line.current = next;
    setWaiting((n) => n + 1);
    void next.finally(() => setWaiting((n) => n - 1));
    return next;
  }, [row.id]);

  const act = useCallback(async (change: PlanAsk): Promise<boolean> => {
    const done = await send(change);
    if (done?.after && MOVES.includes(change.do)) {
      const back = undoOf(done.before, done.after);
      if (Object.keys(back.items).length || Object.keys(back.boxes).length) setUndos((u) => [...u, { changes: [back], move: true }]);
    }
    // What is confirmed is not taken back by Undo.
    if (done && change.do === 'start') setUndos([]);
    return done !== null;
  }, [send]);

  const pick = useCallback((items: readonly string[], on: boolean) => {
    const was = picks.current;
    const changed = items.filter((key) => ((was[key] ?? 'off') !== 'off') !== on);
    setPressed((p) => ({ ...p, ...Object.fromEntries(items.map((key) => [key, on ? (was[key] === 'go' ? 'go' : 'on') : 'off'] as const)) }));
    void send({ do: 'pick', items: [...items], on }).then((done) => {
      if (done && changed.length) setUndos((u) => [...u, { changes: [{ do: 'pick', items: changed, on: !on }], move: false }]);
      setPressed((p) => Object.fromEntries(Object.entries(p).filter(([key, value]) => !items.includes(key) || (value !== 'off') !== on)));
    });
  }, [send]);

  const last = undos.at(-1);
  const undo = useMemo(() => last ? {
    move: last.move,
    run: () => {
      setUndos((u) => u.filter((x) => x !== last));
      for (const change of last.changes) void send(change);
    },
  } : null, [last, send]);

  return { plan: shown, layout, facts, busy: waiting > 0, act, pick, undo };
}
