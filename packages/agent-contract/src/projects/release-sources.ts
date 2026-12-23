// Version sources of release lines beyond a JSON file (docs/designs/release-lines-plan.md, B.13): cutting by pushing a
// tag, checking a version source in a scratch copy before it is saved, and the agent that proposes one. The shapes that
// travel, their argument checks and their readers. Pure.

import { cutVersionTextProblem, readReleaseLineConfig, refNameProblem, type ReleaseLineConfig } from '@kestrel/release-lines';

type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
type Args = Record<string, unknown>;
const argsOf = (raw: unknown): Args => (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Args) : {});

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const ID = /^[A-Za-z0-9._:-]{1,200}$/;
const PROJECT_REF_MAX = 600;
const REASON_MAX = 4_000;
const FILES_MAX = 60;
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/.test(value);
/** Text that may carry a command's last lines. */
const isWords = (value: unknown): value is string => typeof value === 'string' && value.length <= REASON_MAX && !/[\u0000-\u0008\u000b-\u001f]/.test(value);
const isVersion = (value: unknown): value is string => typeof value === 'string' && cutVersionTextProblem(value) === null;
const isRef = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && refNameProblem(value) === null;
const unreadable = 'The computer that holds the project answered in a way Kestrel cannot read. Update Kestrel there and try again.';

const projectOf = (a: Args): string | null => (isText(a.projectId, PROJECT_REF_MAX) && a.projectId ? a.projectId : null);
const noProject = 'projectId must be a project\'s id.';

// ---- release.tag.push -------------------------------------------------------------------------------------------

/**
 * `release.tag.push`: create a release's tag on the project's Git host at a commit of the line. Pushing it may publish
 * at once, so the request carries what the person confirmed, the same tag at the same full commit id; without it
 * nothing is pushed.
 */
export interface TagPushRequest {
  projectId: string;
  /** The release branch, or the develop branch. */
  line: string;
  version: string;
  tag: string;
  sha: string;
  confirmed: { tag: string; sha: string };
}

/** The reply. `existed`: the tag was on the host at that commit already (an earlier ask made it), so nothing was pushed. */
export interface TagPushed {
  tag: string;
  sha: string;
  version: string;
  existed: boolean;
}

export const tagUnconfirmed = 'Pushing a tag may publish a release at once. Confirm the tag and the full commit id first.';

export function checkTagPush(raw: unknown): Checked<TagPushRequest> {
  const a = argsOf(raw);
  const projectId = projectOf(a);
  if (projectId === null) return fail(noProject);
  if (typeof a.line !== 'string' || !a.line) return fail('line must be the branch the release is cut from.');
  const lineProblem = refNameProblem(a.line);
  if (lineProblem) return fail(lineProblem);
  if (typeof a.version !== 'string') return fail('version must be the version to release, such as 1.4.1.');
  const versionProblem = cutVersionTextProblem(a.version);
  if (versionProblem) return fail(versionProblem);
  if (typeof a.tag !== 'string') return fail('tag must be the tag to create, such as v1.4.1.');
  const tagProblem = refNameProblem(a.tag);
  if (tagProblem) return fail(tagProblem);
  if (typeof a.sha !== 'string' || !FULL_SHA.test(a.sha)) return fail('sha must be the full id of the commit to tag.');
  const confirmed = argsOf(a.confirmed);
  if (confirmed.tag !== a.tag || confirmed.sha !== a.sha) return fail(tagUnconfirmed);
  return { ok: true, value: { projectId, line: a.line, version: a.version, tag: a.tag, sha: a.sha, confirmed: { tag: a.tag, sha: a.sha } } };
}

export function readTagPushed(raw: unknown): Checked<TagPushed> {
  const v = argsOf(raw);
  if (!isRef(v.tag) || typeof v.sha !== 'string' || !FULL_SHA.test(v.sha) || !isVersion(v.version) || typeof v.existed !== 'boolean') return fail(unreadable);
  return { ok: true, value: { tag: v.tag, sha: v.sha, version: v.version, existed: v.existed } };
}

// ---- release.source.check ---------------------------------------------------------------------------------------

/** `release.source.check`: try unsaved settings' version source in a scratch copy of the develop branch. Saves nothing. */
export interface SourceCheckRequest {
  projectId: string;
  config: ReleaseLineConfig;
  /** The version the test writes, only when Kestrel said it cannot choose one. */
  testValue?: string;
}

/**
 * What a check found. A source that does not work is a refusal with its reason, never one of these. `needs-value`:
 * the version was read, and Kestrel cannot tell which one comes next, so a person gives the test's; with `taken`, that
 * the tag a release would create is on the host already, and with `local`, that only the holder's checkout has it: the
 * test needs a version whose tag is free.
 */
export type SourceCheck =
  | {
      state: 'passed';
      branch: string;
      commit: string;
      /** The version now; null for tags when there is none yet. */
      current: string | null;
      /** The version the test wrote and read back, or would tag. */
      test: string;
      /** The files the test changed; empty for tags. */
      files: string[];
      /** The tag a release of `test` would create. */
      tag?: string;
    }
  | { state: 'needs-value'; branch: string; commit: string; current: string | null; taken?: string; local?: string };

export function checkSourceCheck(raw: unknown): Checked<SourceCheckRequest> {
  const a = argsOf(raw);
  const projectId = projectOf(a);
  if (projectId === null) return fail(noProject);
  const config = readReleaseLineConfig(a.config);
  if (!config.ok) return config;
  if (a.testValue === undefined) return { ok: true, value: { projectId, config: config.value } };
  if (typeof a.testValue !== 'string') return fail('testValue must be a version, as text.');
  const problem = cutVersionTextProblem(a.testValue);
  return problem ? fail(problem) : { ok: true, value: { projectId, config: config.value, testValue: a.testValue } };
}

export function readSourceCheck(raw: unknown): Checked<SourceCheck> {
  const v = argsOf(raw);
  const { branch, commit, current } = v;
  if (!isRef(branch) || typeof commit !== 'string' || !FULL_SHA.test(commit) || !(current === null || isVersion(current))) return fail(unreadable);
  if ((v.taken !== undefined && !isRef(v.taken)) || (v.local !== undefined && !isRef(v.local))) return fail(unreadable);
  if (v.state === 'needs-value') return { ok: true, value: { state: 'needs-value', branch, commit, current, ...(v.taken === undefined ? {} : { taken: v.taken }), ...(v.local === undefined ? {} : { local: v.local }) } };
  if (v.state !== 'passed' || !isVersion(v.test) || !Array.isArray(v.files) || v.files.length > FILES_MAX || !v.files.every((f) => isText(f, 1_000))) return fail(unreadable);
  if (v.tag !== undefined && !isRef(v.tag)) return fail(unreadable);
  return { ok: true, value: { state: 'passed', branch, commit, current, test: v.test, files: [...(v.files as string[])], ...(v.tag === undefined ? {} : { tag: v.tag }) } };
}

// ---- release.setup.* --------------------------------------------------------------------------------------------

/**
 * Where an agent's proposal of a version source stands. It reads the repository and proposes; Kestrel tests the
 * proposal; nothing is saved. A proposal of commands is not run by itself: the person sees the commands first and
 * tests them (`untested`).
 */
export const SETUP_STATES = ['inspecting', 'testing', 'proposed', 'failed', 'cancelled'] as const;
export type SetupState = (typeof SETUP_STATES)[number];

export interface ReleaseSetup {
  id: string;
  state: SetupState;
  /** The session the agent inspects in, while it has one. */
  sessionId: string | null;
  /** What was proposed: whole settings, with the project's other choices kept. */
  config?: ReleaseLineConfig;
  check?: SourceCheck;
  /** Proposed commands Kestrel has not run. */
  untested?: true;
  /** Why it failed. */
  reason?: string;
}

/** `release.setup.start`: the draft the agent starts from, so what is typed already is kept. */
export interface SetupStartRequest {
  projectId: string;
  config: ReleaseLineConfig;
}

export interface SetupRef {
  projectId: string;
  id: string;
}

export function checkSetupStart(raw: unknown): Checked<SetupStartRequest> {
  const a = argsOf(raw);
  const projectId = projectOf(a);
  if (projectId === null) return fail(noProject);
  const config = readReleaseLineConfig(a.config);
  return config.ok ? { ok: true, value: { projectId, config: config.value } } : config;
}

export function checkSetupRef(raw: unknown): Checked<SetupRef> {
  const a = argsOf(raw);
  const projectId = projectOf(a);
  if (projectId === null) return fail(noProject);
  return typeof a.id === 'string' && ID.test(a.id) ? { ok: true, value: { projectId, id: a.id } } : fail('id must be the setup\'s id.');
}

export function readReleaseSetup(raw: unknown): Checked<ReleaseSetup> {
  const v = argsOf(raw);
  const state = SETUP_STATES.find((s) => s === v.state);
  if (typeof v.id !== 'string' || !ID.test(v.id) || !state || !(v.sessionId === null || (typeof v.sessionId === 'string' && ID.test(v.sessionId)))) return fail(unreadable);
  const config = v.config === undefined ? null : readReleaseLineConfig(v.config);
  if (config && !config.ok) return fail(unreadable);
  const check = v.check === undefined ? null : readSourceCheck(v.check);
  if (check && !check.ok) return check;
  if (state === 'proposed' && !config) return fail(unreadable);
  return {
    ok: true,
    value: { id: v.id, state, sessionId: v.sessionId, ...(config ? { config: config.value } : {}), ...(check ? { check: check.value } : {}), ...(v.untested === true ? { untested: true as const } : {}), ...(isWords(v.reason) ? { reason: v.reason } : {}) },
  };
}
