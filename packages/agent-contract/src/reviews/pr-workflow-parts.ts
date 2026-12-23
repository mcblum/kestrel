// The pull request workflow's three parts, each saved or asked on its own (design/pr-workflow-remember/, signed off by
// Matt 2026-12-11): Opening the pull request (the route), Review findings, and After opening (CI, merge, the pipeline,
// completing the session). One rule, `workflowPlan`, says where a workflow's choices begin and which parts are still to
// be asked; the server starts a workflow by it and the card shows exactly the parts it names. Pure and browser-safe.

import { DEFAULT_PR_WORKFLOW, type PROrder, type PRWorkflowChoices, type PRWorkflowProgress } from './pr-workflow.ts';

export const PR_WORKFLOW_PARTS = ['route', 'findings', 'after'] as const;
export type PRWorkflowPart = typeof PR_WORKFLOW_PARTS[number];

/** The part names as the card and Settings show them. */
export const PR_WORKFLOW_PART_NAMES: Readonly<Record<PRWorkflowPart, string>> = {
  route: 'Opening the pull request',
  findings: 'Review findings',
  after: 'After opening',
};

export interface PRAfterSteps { ci: boolean; merge: boolean; pipeline: boolean; complete: boolean }

/** What is saved for each part; null is "Ask me every time". */
export interface SavedPRWorkflow {
  order: PROrder | null;
  askBeforeFixing: boolean | null;
  after: PRAfterSteps | null;
}

export const ASK_EVERY_TIME: SavedPRWorkflow = { order: null, askBeforeFixing: null, after: null };

/** Which parts a Start remembers (its "Next time"): a part left out, or false, stays asked. */
export type WorkflowRemember = Readonly<Partial<Record<PRWorkflowPart, boolean>>>;

const isOrder = (value: unknown): value is PROrder => value === 'review' || value === 'draft' || value === 'skip';

export function readAfterSteps(value: unknown): PRAfterSteps | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.ci !== 'boolean' || typeof v.merge !== 'boolean' || typeof v.pipeline !== 'boolean' || typeof v.complete !== 'boolean') return null;
  if (v.merge && !v.ci) return null; // merging is Autopilot's, so it needs Watch CI
  return { ci: v.ci, merge: v.merge, pipeline: v.pipeline, complete: v.complete };
}

/** Stored parts made safe: each part that cannot be read is asked. */
export function readSavedPRWorkflow(value: unknown): SavedPRWorkflow {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    order: isOrder(v.order) ? v.order : null,
    askBeforeFixing: typeof v.askBeforeFixing === 'boolean' ? v.askBeforeFixing : null,
    after: readAfterSteps(v.after),
  };
}

/** A change to the saved parts sent by the page: only the parts it names, each checked; null when one cannot be read. */
export function readSavedPRWorkflowChange(value: unknown): Partial<SavedPRWorkflow> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => key !== 'order' && key !== 'askBeforeFixing' && key !== 'after')) return null;
  const change: { -readonly [K in keyof SavedPRWorkflow]?: SavedPRWorkflow[K] } = {};
  if (v.order !== undefined) {
    if (v.order !== null && !isOrder(v.order)) return null;
    change.order = v.order;
  }
  if (v.askBeforeFixing !== undefined) {
    if (v.askBeforeFixing !== null && typeof v.askBeforeFixing !== 'boolean') return null;
    change.askBeforeFixing = v.askBeforeFixing;
  }
  if (v.after !== undefined) {
    const after = readAfterSteps(v.after);
    if (!after && v.after !== null) return null;
    change.after = after;
  }
  return Object.keys(change).length ? change : null;
}

/** A Start's "Next time" answers: absent is none remembered; anything else unreadable is null. */
export function readWorkflowRemember(value: unknown): WorkflowRemember | null {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.some(([key, answer]) => !(PR_WORKFLOW_PARTS as readonly string[]).includes(key) || typeof answer !== 'boolean')) return null;
  return Object.fromEntries(entries) as WorkflowRemember;
}

/**
 * The parts a Start saves: each one its Next time says to remember, alone. Review findings only when a review runs,
 * since with Skip review it was not answered.
 */
export function savedFromStart(choices: PRWorkflowChoices, remember: WorkflowRemember): Partial<SavedPRWorkflow> {
  return {
    ...(remember.route ? { order: choices.order } : {}),
    ...(remember.findings && choices.order !== 'skip' ? { askBeforeFixing: !!choices.askBeforeFixing } : {}),
    ...(remember.after ? { after: { ci: choices.ci, merge: choices.merge, pipeline: choices.pipeline, complete: choices.complete } } : {}),
  };
}

/**
 * A workflow saved whole, from before the parts: its route stays saved, and the other two are asked again, beginning
 * from what was saved. One "remember" used to send everything through; that is what the parts are for.
 */
export const migratedPRWorkflow = (old: PRWorkflowChoices): SavedPRWorkflow => ({ ...ASK_EVERY_TIME, order: old.order });

/** What the choices are worked out from: the saved parts, and where an asked part begins. */
export interface WorkflowPrefs {
  prWorkflowSaved?: SavedPRWorkflow;
  /** The choices last started with. */
  lastPRWorkflow?: PRWorkflowChoices | null;
  /** The last answer about findings, the review card's too. */
  askBeforeFixing?: boolean;
}

/** Where the workflow's choices begin: the saved parts over the choices last started with (else only Watch CI checked). */
export function workflowChoicesFrom(prefs: WorkflowPrefs | null): PRWorkflowChoices {
  const last = prefs?.lastPRWorkflow ?? DEFAULT_PR_WORKFLOW;
  const begun = prefs?.askBeforeFixing === undefined ? last : { ...last, askBeforeFixing: prefs.askBeforeFixing };
  const saved = prefs?.prWorkflowSaved ?? ASK_EVERY_TIME;
  return {
    ...begun,
    ...(saved.order ? { order: saved.order } : {}),
    ...(saved.askBeforeFixing !== null ? { askBeforeFixing: saved.askBeforeFixing } : {}),
    ...(saved.after ?? {}),
  };
}

export interface WorkflowSituation {
  /** A reviewer can run for the session: without one the route is Skip review and is not asked. */
  canReview: boolean;
  /**
   * When the route is asked, whether it begins at a review: Settings → Code reviews offers one or starts one alone,
   * and the session has none yet. Otherwise it begins at Skip review.
   */
  reviewOffered: boolean;
  /** The request is already open, as a draft or ready. */
  existing?: PRWorkflowProgress['existing'];
  /**
   * Settings elsewhere already answer for a request opened outside the workflow (no review offered or one starting
   * alone, and Autopilot not offered or always on): nothing is asked, as before the parts.
   */
  settled?: boolean;
}

export interface WorkflowPlan {
  /** What the workflow starts with, or what an asked part's choices begin at. */
  choices: PRWorkflowChoices;
  /**
   * The parts set to ask that can apply to this request; which of them are shown is `partsShown`'s, by the reviewer
   * and the route chosen. Kept on the waiting workflow, so a reviewer free again by the time it is answered is offered.
   */
  asked: readonly PRWorkflowPart[];
  /**
   * The workflow starts with nothing asked: no part is shown, and a saved review is not being dropped because no
   * reviewer can run (then the card says so, and Start is the user's, as before the parts).
   */
  startsAlone: boolean;
  /**
   * The route these choices would have with a reviewer, when none can run now and the route is Skip review for that
   * reason alone. Kept on the waiting workflow: a reviewer free again by the time it is answered gets this route back.
   */
  route?: PROrder;
}

/** The one rule: the starting choices, and which parts are asked. A part that does not apply is never asked. */
export function workflowPlan(prefs: WorkflowPrefs | null, situation: WorkflowSituation): WorkflowPlan {
  const saved = prefs?.prWorkflowSaved ?? ASK_EVERY_TIME;
  const begun = workflowChoicesFrom(prefs);
  const orderWhen = (canReview: boolean): PROrder => {
    const reviews = canReview && (saved.order !== null || situation.reviewOffered);
    return !reviews || begun.order === 'skip' ? 'skip'
      : situation.existing === 'draft' ? 'draft' : situation.existing === 'open' ? 'review' : begun.order;
  };
  const order = orderWhen(situation.canReview);
  const wanted = orderWhen(true);
  const choices: PRWorkflowChoices = { ...begun, order };
  // A saved review that cannot run is never dropped unasked, whatever else is settled: Start is the user's.
  const reviewDropped = !situation.canReview && saved.order !== null && saved.order !== 'skip';
  if (situation.settled && !reviewDropped) return { choices, asked: [], startsAlone: true };
  const asked: PRWorkflowPart[] = [
    ...(saved.order === null ? ['route' as const] : []),
    ...(saved.askBeforeFixing === null && saved.order !== 'skip' ? ['findings' as const] : []),
    ...(saved.after === null ? ['after' as const] : []),
  ];
  return { choices, asked, startsAlone: partsShown(asked, choices, situation.canReview).length === 0 && !reviewDropped, ...(wanted !== order ? { route: wanted } : {}) };
}

/**
 * What the user has changed on a card or form that asks, before Start: a route only when they picked one themselves,
 * and the other choices as they left them. The route is never copied from what is shown: shown, it may be Skip review
 * only because no reviewer can run just now, and that must not become the user's choice.
 */
export interface WorkflowDraft {
  /** The route the user picked; absent until they pick one. */
  order?: PROrder;
  /** The choices besides the route, as edited; absent until one is. */
  rest?: Omit<PRWorkflowChoices, 'order'>;
}

export const NO_WORKFLOW_DRAFT: WorkflowDraft = {};

/**
 * The choices shown and sent: `base` (the plan's, or the waiting workflow's) with the user's edits over it. The route
 * is Skip review while no reviewer can run; with one, the route they picked, else the route the plan meant (`route`),
 * else the base's.
 */
export function draftedWorkflow(base: PRWorkflowChoices, draft: WorkflowDraft, opts: { canReview: boolean; route?: PROrder }): PRWorkflowChoices {
  const order: PROrder = !opts.canReview ? 'skip' : draft.order ?? opts.route ?? base.order;
  return { ...base, ...(draft.rest ?? {}), order };
}

/** The draft after a change made to the choices as `shown`: the route is taken only when the change picked another one. */
export function draftAfterChange(draft: WorkflowDraft, shown: PRWorkflowChoices, next: PRWorkflowChoices): WorkflowDraft {
  const { order, ...rest } = next;
  const picked = order !== shown.order ? order : draft.order;
  return { ...(picked ? { order: picked } : {}), rest };
}

/**
 * The asked parts shown for the choices being made: without a reviewer only After opening (the route is Skip review),
 * and Review findings only while a review is chosen.
 */
export const partsShown = (asked: readonly PRWorkflowPart[], choices: Pick<PRWorkflowChoices, 'order'>, canReview: boolean): PRWorkflowPart[] =>
  asked.filter(part => part === 'after' || (canReview && (part === 'route' || choices.order !== 'skip')));
