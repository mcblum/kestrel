// Release lines in workflows (release-lines-plan.md, B.5): the `base` of open-request and open-draft, and the action
// stages backport and cut-release, as a definition says them; read by the one parser (workflow.ts), resolved at run
// against the project's lines and the run's answers. Which branches are lines is the project's (its release-line
// settings), so a literal base is checked for Git at save and against the lines at run. Pure.
import { refNameProblem } from '@kestrel/release-lines';

/** The actions that take release parameters. */
export const RELEASE_STAGE_ACTIONS = ['open-draft', 'open-request', 'backport', 'cut-release'] as const;
export type ReleaseStageAction = (typeof RELEASE_STAGE_ACTIONS)[number];
export const isReleaseStageAction = (value: unknown): value is ReleaseStageAction => (RELEASE_STAGE_ACTIONS as readonly unknown[]).includes(value);

export const CUT_BUMPS = ['patch', 'minor', 'prerelease'] as const;
export type CutBump = (typeof CUT_BUMPS)[number];

/** What a release stage carries beside `action`. */
export interface ReleaseStageParams {
  /** open-request / open-draft: "develop", "line:newest", "line:{{options.<id>}}" or a branch. */
  base?: string;
  /** backport: "newest", "all-supported" or a line's branch. */
  to?: string;
  /** backport: none or patch; cut-release: patch, minor or prerelease. */
  bump?: string;
  /** cut-release: "newest", "develop" or a line's branch. */
  line?: string;
}

const BASE_MAX = 300;
const OPTION_REF = /^line:\{\{options\.([A-Za-z0-9_-]{1,60})\}\}$/;

/** A parameter's problem, with the field it is about. */
export class ReleaseParamProblem extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

const branchProblem = (value: string): string | null => (value.length > BASE_MAX ? `at most ${BASE_MAX} characters.` : refNameProblem(value));

function readBase(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new ReleaseParamProblem('base', 'write "develop", "line:newest", "line:{{options.<id>}}" or a branch.');
  if (value === 'develop' || value === 'line:newest' || OPTION_REF.test(value)) return value;
  if (value.startsWith('line:')) throw new ReleaseParamProblem('base', `"${value.slice(0, 80)}" is not a line: write "line:newest" or "line:{{options.<id>}}" (a line only from the run's options).`);
  const problem = branchProblem(value);
  if (problem) throw new ReleaseParamProblem('base', problem);
  return value;
}

function readTarget(field: 'to' | 'line', value: unknown, named: readonly string[]): string {
  if (typeof value !== 'string' || !value) throw new ReleaseParamProblem(field, `write ${named.map((n) => `"${n}"`).join(', ')} or a line's branch.`);
  if (named.includes(value)) return value;
  const problem = branchProblem(value);
  if (problem) throw new ReleaseParamProblem(field, problem);
  return value;
}

function readBump(value: unknown, allowed: readonly string[], fallback: string | null): string {
  if (value === undefined && fallback !== null) return fallback;
  if (typeof value !== 'string' || !allowed.includes(value)) throw new ReleaseParamProblem('bump', `write ${allowed.map((b) => `"${b}"`).join(' or ')}.`);
  return value;
}

const ALLOWED: Record<ReleaseStageAction, readonly string[]> = { 'open-draft': ['base'], 'open-request': ['base'], backport: ['to', 'bump'], 'cut-release': ['line', 'bump'] };

/** The parameters of a release stage, as written (an absent backport bump stays absent); throws `ReleaseParamProblem`. */
export function readReleaseParams(action: ReleaseStageAction, raw: Record<string, unknown>): ReleaseStageParams {
  const extra = Object.keys(raw).find((k) => k !== 'action' && !ALLOWED[action].includes(k));
  if (extra) throw new ReleaseParamProblem(extra, `${action} takes no ${extra.slice(0, 40)}; it takes ${ALLOWED[action].length ? ALLOWED[action].join(' and ') : 'nothing'}.`);
  if (action === 'open-draft' || action === 'open-request') return raw.base === undefined ? {} : { base: readBase(raw.base) };
  if (action === 'backport') {
    const to = readTarget('to', raw.to, ['newest', 'all-supported']);
    return raw.bump === undefined ? { to } : { to, bump: readBump(raw.bump, ['none', 'patch'], null) };
  }
  return { line: readTarget('line', raw.line, ['newest', 'develop']), bump: readBump(raw.bump, CUT_BUMPS, null) };
}

/** The merge stages a backport needs before it. */
const MERGE_ACTIONS = new Set(['wait-for-merge', 'merge-when-green']);

type StageLike = { does: unknown; to: readonly { stage: string }[] };
const actionOf = (stage: StageLike | undefined): string | null => {
  const does = stage?.does as { action?: unknown } | undefined;
  return typeof does?.action === 'string' ? does.action : null;
};

/** The first backport stage some way from the start reaches without a merge stage before it; null when there is none. */
export function backportBeforeMerge(def: { start: string; stages: Readonly<Record<string, StageLike>> }): string | null {
  const seen = new Set<string>();
  const queue = [def.start];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id) || !def.stages[id]) continue;
    seen.add(id);
    const action = actionOf(def.stages[id]);
    if (action === 'backport') return id;
    if (action && MERGE_ACTIONS.has(action)) continue;
    for (const way of def.stages[id]!.to) queue.push(way.stage);
  }
  return null;
}

export const backportNeedsMerge = 'a backport ships the run\'s merged request, so a wait-for-merge or merge-when-green stage must come before it on every way.';

/** A project's lines as a run resolves a base against them. */
export interface LinesNow {
  develop: string;
  /** The release lines' branches, newest first. */
  lines: readonly string[];
  isLine(branch: string): boolean;
}

type Resolved = { ok: true; value: string } | { ok: false; reason: string };

/** The branch a request's `base` names now, or why it cannot be used. */
export function resolveRequestBase(base: string, now: LinesNow, options: Readonly<Record<string, unknown>>): Resolved {
  if (base === 'develop') return { ok: true, value: now.develop };
  if (base === 'line:newest') return now.lines[0] ? { ok: true, value: now.lines[0] } : { ok: false, reason: 'The project has no release line yet, so there is no newest one to open the request against.' };
  const option = OPTION_REF.exec(base);
  const branch = option ? options[option[1]!] : base;
  if (typeof branch !== 'string' || !branch) return { ok: false, reason: `The run's option ${option?.[1] ?? ''} names no line.` };
  if (branch === now.develop) return { ok: true, value: branch };
  if (!now.isLine(branch)) return { ok: false, reason: `${branch} is not a release line of the project or its develop branch, so a request is not opened against it.` };
  if (!now.lines.includes(branch)) return { ok: false, reason: `There is no line ${branch} on the project's host.` };
  return { ok: true, value: branch };
}

/** The new forms as an agent is told them (part of the definition format). */
export const RELEASE_ACTION_WORDS = 'For a project with release lines: open-request and open-draft take "base": "develop", "line:newest", "line:{{options.<id>}}" (a line from the run\'s options) or a line\'s branch, and the run\'s request opens against it. {"action": "backport", "to": "newest" | "all-supported" | "<line branch>", "bump": "none" | "patch"} ships the run\'s merged request to release lines through the normal backport (it needs a wait-for-merge or merge-when-green stage before it) and passes once each backport\'s request is open. {"action": "cut-release", "line": "newest" | "develop" | "<line branch>", "bump": "patch" | "minor" | "prerelease"} opens the request that sets that line\'s next version and passes once it is open. Kestrel never tags, builds or publishes: the project\'s CI does when a person merges.';

/**
 * The base a run's lead starts from (B.5): the `base` of the first open-request or open-draft stage the run can reach,
 * in the order its ways go from the start, so the request is opened from a branch cut from that base. Null when no
 * open stage names one (the lead starts as it always has).
 */
export function leadBaseOf(def: { start: string; stages: Readonly<Record<string, StageLike>> }): string | null {
  const seen = new Set<string>();
  const queue = [def.start];
  while (queue.length) {
    const id = queue.shift()!;
    const stage = def.stages[id];
    if (seen.has(id) || !stage) continue;
    seen.add(id);
    const does = stage.does as { action?: unknown; base?: unknown };
    if ((does.action === 'open-request' || does.action === 'open-draft') && typeof does.base === 'string') return does.base;
    for (const way of stage.to) queue.push(way.stage);
  }
  return null;
}

/**
 * Why the open stages a run can reach do not agree on a base (review round 1, finding 6): every reachable open-request
 * and open-draft names the same base, or none does, so the base a run's lead is cut from never depends on which way a
 * condition later goes. The id of the first stage that differs and why; null when they agree.
 */
export function openBasesProblem(def: { start: string; stages: Readonly<Record<string, StageLike>> }): { stage: string; problem: string } | null {
  const seen = new Set<string>();
  const queue = [def.start];
  let first: { stage: string; base: string | null } | null = null;
  while (queue.length) {
    const id = queue.shift()!;
    const stage = def.stages[id];
    if (seen.has(id) || !stage) continue;
    seen.add(id);
    const does = stage.does as { action?: unknown; base?: unknown };
    if (does.action === 'open-request' || does.action === 'open-draft') {
      const base = typeof does.base === 'string' ? does.base : null;
      if (!first) first = { stage: id, base };
      else if (first.base !== base) return { stage: id, problem: `every open-request and open-draft stage must name the same base (${first.stage} names ${first.base ? `"${first.base}"` : 'none'}), so the run's lead is cut from the branch its request opens against.` };
    }
    for (const way of stage.to) queue.push(way.stage);
  }
  return null;
}
