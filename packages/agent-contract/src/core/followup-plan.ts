// The plan a followup's list is worked through by (docs/designs/kestrel.md, "The plan of a followup's run"): tracks that
// run side by side, each a column of boxes in order, each box a group of items one doer takes. It belongs to the followup
// and is the account's, so every part is a record of its own that two computers merge field by field
// (server shared/followup-plan-fields.ts):
//
// - an item is named by its own key, never by its place or words, and has one place, so no merge can list it twice;
// - what an item waits for is kept beside its place, so moving a box never loses it;
// - what did a box's work, each try of it, is kept on the box.
//
// Shapes only. What they mean (which box may start, what is in the way) is @kestrel/factories `followup-plan.ts`.
import type { Agent } from './model.ts';

/** Who does a box: a session Kestrel starts, a factory that is asked, or the user. */
export type PlanDoer = 'session' | 'factory' | 'you';
export const PLAN_DOERS: readonly PlanDoer[] = ['session', 'factory', 'you'];

export interface PlanBox {
  id: string;
  track: string;
  /** Its place in the track, lowest first. */
  at: number;
  name: string;
  by: PlanDoer;
  /** A session's project (or the project a factory is asked about); null for none. */
  project: string | null;
  /** The computers a session of this box may run on, by id: its own choice. Absent: the plan's (`FollowupPlan.computers`). */
  machines?: string[];
  /** Absent: the user's default. */
  agent?: Agent;
  model?: string;
  /** The factory asked, by id. */
  factory?: string;
  /** Items above it the user said it need not wait for. */
  skip?: string[];
}

/** Something an item waits for: another item, and why. `waived`: the user said to go ahead without it. */
export interface PlanNeed {
  key: string;
  why: string;
  waived?: true;
}

/** `off`: left for later. `on`: chosen, not started. `go`: the user confirmed it, so Kestrel starts it when it can. */
export type PlanPick = 'off' | 'on' | 'go';

/**
 * One try at a box: the session started for it, or the request sent. `starting` is written before anything is started, so
 * a stop in between takes up the same id again. A session's own end is read from the session; a request's is kept here.
 */
export interface PlanWork {
  id: string;
  kind: 'session' | 'request';
  /** The items it was given, by key. */
  items: string[];
  at: number;
  state: 'starting' | 'started' | 'refused' | 'done' | 'failed';
  /** The computer a session was started on, by id; absent on an account of one, for the computer that runs the list. */
  machine?: string;
  why?: string;
  /** A request that waits on the user says so here, until it is answered. */
  asked?: string;
  /** The request's own page at the factory that took it (its arrival). */
  arrival?: string;
  /** The user asked for another try: what it did not finish is free to start again. */
  over?: true;
}

/**
 * An item held for a session the user starts of it, from before that session is made: which attempt holds it and since
 * when, then the session it made. Each attempt has a hold
 * of its own, so one made on a computer that had not heard of another never replaces it.
 */
export interface ByHand {
  id: string;
  at: number;
  session?: string;
}

export type PlanState = 'reviewing' | 'failed' | 'cancelled' | 'ready';

export interface FollowupPlan {
  state: PlanState;
  /** When it came to that state. */
  at: number;
  /** Why the review failed. */
  why?: string;
  /** Each track's place, by id. */
  tracks: Record<string, number>;
  boxes: Record<string, PlanBox>;
  /** Each item's one place, by the item's key. */
  places: Record<string, { box: string; at: number }>;
  picks: Record<string, PlanPick>;
  needs: Record<string, PlanNeed[]>;
  /** The day an item may start, `YYYY-MM-DD`. */
  dates: Record<string, string>;
  /** Each box's tries, oldest first. */
  work: Record<string, PlanWork[]>;
  /** The computers its sessions may run on, by id; absent: only the one that runs the list. Never another than these. */
  computers?: string[];
  /** Why a box that could start does not: none of its computers takes it now. Written by the computer that runs the list. */
  holds?: Record<string, string>;
  /** Items the user starts a session of their own for, by key. Read with the plan and never written with it: another review leaves them. */
  byHand?: Record<string, ByHand[]>;
}

export const EMPTY_PLAN: FollowupPlan = { state: 'reviewing', at: 0, tracks: {}, boxes: {}, places: {}, picks: {}, needs: {}, dates: {}, work: {} };
