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
  /** With `over`: the next try is an agent that first finds out why this one failed. */
  troubleshoot?: true;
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

/** The choices of a policy, without where they come from. */
export type RunSettings = Pick<RunPolicy, 'orchestrators' | 'combine' | 'review' | 'open' | 'autopilot' | 'merge'>;

/**
 * What the user lets the run's orchestrator do once its work is finished, as a small record the server goes by: never free
 * text, an item's words or what an agent read into either. Proposed at the review, changed by the user, and granted by Start.
 */
export interface RunPolicy {
  /** One orchestrator for the run, or one for each track. */
  orchestrators: 'run' | 'track';
  /** When finished work is combined, and so what one pull request holds: a repository's work across the run, or a track's. */
  combine: 'repository' | 'track';
  /** Reviewed before the pull request is opened. */
  review: boolean;
  /** Kestrel starts the pull request workflow itself; false: its card waits for the user. */
  open: boolean;
  /** Autopilot watches the checks. Only of use with `open`. */
  autopilot: boolean;
  /** Merged once it is green. Only with `autopilot`. */
  merge: boolean;
  /** The user's own words that ask for each authority, for the plan to show. */
  because?: Partial<Record<RunAuthority, string>>;
  /** Where the instructions were unclear and the narrower meaning was taken. */
  notes?: string[];
  /** What the review read the instructions as, whatever the user set: for the plan to show what differs. */
  read?: RunSettings;
  /** The user set these, by their saved settings or by hand. Absent: they are what the review read, and another review reads them again. */
  configured?: true;
  /** When Start granted it. Absent: nothing is confirmed yet, so nothing is granted. */
  granted?: number;
}
/** What reaches outside the user's computers: never taken without their own words. */
export type RunAuthority = 'open' | 'autopilot' | 'merge';
export const RUN_AUTHORITIES: readonly RunAuthority[] = ['open', 'autopilot', 'merge'];

/** One session's finished work, as it goes into a combination: the commit its branch was at. */
export interface CombinePart {
  session: string;
  /** The items it did, by key. */
  items: string[];
  branch: string;
  sha: string;
  /** The first lines of its commits, for an item whose worker said nothing of it. */
  did?: string[];
}
/** Work that stays out, or is in the way, and why. */
export interface CombineAside {
  session: string;
  items: string[];
  why: string;
  /** There is nothing of it to bring in, now or later: it changed no files, or is merged. */
  settled?: true;
}

/**
 * Finished work of one repository brought together on one branch, by a session Kestrel starts for it. `starting` is
 * written before anything is started, so a stop in between takes up the same session again. How the session itself goes on
 * is read from the session, and its pull request from its workflow.
 */
export interface PlanCombine {
  /** Its session's id. */
  id: string;
  project: string;
  /** The one track it is for; null: the whole run's work in the repository. */
  track: string | null;
  /** `kestrel`: by itself, for the orchestrator's turn was over without it. An older Kestrel reads that as `orchestrator`. */
  by: 'orchestrator' | 'user' | 'kestrel';
  at: number;
  /** `blocked`: it cannot go on, for `why` or what `blocked` names. `offered`: the branch is checked and its pull request workflow is there. `nothing`: none of the work changed anything, so no session was started. */
  state: 'starting' | 'combining' | 'blocked' | 'offered' | 'nothing';
  /** The computer its session runs on, by id; absent for the one that runs the list. */
  machine?: string;
  /** In the order to bring them in. Empty when it was blocked before it began. */
  parts: CombinePart[];
  /** Left out, and why: nothing changed, merged already, a pull request of its own, in an earlier combination. */
  left: CombineAside[];
  blocked?: CombineAside[];
  why?: string;
  /** Its pull request workflow was started by what the user granted the run, not by a click. */
  opened?: true;
}

/** The most characters of them. */
export const RUN_INSTRUCTIONS_MAX = 4000;

/** `run`: written for this run; `default`: the user's own default; `built-in`: Kestrel's. */
export interface RunInstructions {
  text: string;
  from: 'run' | 'default' | 'built-in';
}

/** The orchestrator one track has of its own. `starting` is written before it is started; `refused`: it could not be, and the run's own session has the track. */
export interface TrackOrchestrator {
  id: string;
  at: number;
  state: 'starting' | 'started' | 'refused';
  why?: string;
}

/**
 * How the orchestrator's check-ins on one session of the run go, while its work is open. `watched`: it works, or its turn
 * just ended. `asked`: its turn ended with work open and the orchestrator has it. `over`: that came to nothing, so the user is asked.
 */
export interface PlanCheck {
  /** Check-ins since the last item was done. */
  n: number;
  /** Items that were open then. */
  left: number;
  state: 'watched' | 'asked' | 'over';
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
  /** The names of the tracks that have one, by id. A track without one reads as its number. */
  names?: Record<string, string>;
  boxes: Record<string, PlanBox>;
  /** Each item's one place, by the item's key. */
  places: Record<string, { box: string; at: number }>;
  picks: Record<string, PlanPick>;
  needs: Record<string, PlanNeed[]>;
  /** For an item that is a decision, the choice the plan has it with (`choiceMark`): another choice made since is not in the run until the user adds it. */
  chose?: Record<string, string>;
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
  /** How the user wants the run to go, as it was when the plan was made: a later change of their default leaves it. Guidance; what may be done is `policy`. */
  instructions?: RunInstructions;
  /** What its orchestrator may do. Absent on a run from before there was one: nothing wakes it, and nothing is granted. */
  policy?: RunPolicy;
  /** Its finished work brought together, by the combining session's id. */
  combines?: Record<string, PlanCombine>;
  /** With one orchestrator for each track, theirs, by the track's id. */
  orchestrators?: Record<string, TrackOrchestrator>;
  /** The orchestrator's check-ins, by the id of the session they are about. Written by the computer that runs the list. */
  checks?: Record<string, PlanCheck>;
}

export const EMPTY_PLAN: FollowupPlan = { state: 'reviewing', at: 0, tracks: {}, boxes: {}, places: {}, picks: {}, needs: {}, dates: {}, work: {} };
