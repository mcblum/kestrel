// Release lines (docs/designs/release-lines-plan.md, B.3–B.6): every call the UI makes to the server about them, in one
// typed module shaped by the contract (`@kestrel/agent-contract/shared/release-lines`) and the server's routes
// (server/src/release-lines/api.ts). What the server answers is held once in the app store through the resource path
// (data/resources.ts), so every view of a project reads the same copy. A project held on another computer is asked the
// same way: the server carries each call to the computer that holds it.
//
// Actions are optimistic: what the user asked for shows at once (a starting backport on its change, an opening cut on
// its line), the server's work runs behind, and a refusal takes the pending entry back and is reported in words.
import { useEffect, useMemo } from 'react';
import type { HostKind } from '@kestrel/agent-contract/core';
import {
  readBackportStarted, readCutStarted, readReleaseActivity, readReleaseLineConfig, readReleaseLineViews, readReleaseSetup, readSourceCheck, readTagPushed, VERSION_FIELD,
  type ActivityState, type CutActivity, type ReleaseActivity as ServerActivity,
  type BackportRequest, type BackportState, type CutRequest, type LineStartRequest, type ReleaseLineConfig, type ReleaseLineView, type ReleaseRequestRef,
  type ReleaseSetup, type SourceCheck, type SourceCheckRequest, type TagPushRequest,
} from '@kestrel/agent-contract/projects';
import { ready, unavailable, type Sourced } from '@kestrel/agent-contract/core';
import { fetchResource, useResource } from '../data/resources.ts';
import { act, appStore, call, messageFor, putResource, reportRefusal, useApp } from '../store.ts';

const CONFIG_PATH = '/api/release-lines/config';
export const configPath = (projectId: string): string => `${CONFIG_PATH}?project=${encodeURIComponent(projectId)}`;
export const linesPath = (projectId: string): string => `/api/release-lines/views?project=${encodeURIComponent(projectId)}`;
export const BACKPORT_PATH = '/api/release-lines/backport';
export const CUT_PATH = '/api/release-lines/cut';
export const TAG_PATH = '/api/release-lines/tag';
export const CHECK_PATH = '/api/release-lines/check';
export const SETUP_PATH = '/api/release-lines/setup';
export const START_PATH = '/api/release-lines/start-line';

/** A request the holder opened for a backport or cut. */
export interface Opened {
  number: number;
  url: string;
}

/**
 * A backport of one merged change to one line, as its source row shows it. `starting` and `unknown` are this window's
 * own (asked, no answer yet; no answer in time); then the holder's word (`BackportStarted`, and after a reload its
 * record, `BackportActivity`): `opening` picked cleanly and its request is opening, `resolving` hit a conflict that a
 * Build session resolves first, `open` has its request, which is later `merged` or `closed`; `failed` says why.
 */
export type BackportShown = 'starting' | 'unknown' | BackportState | ActivityState;
export interface BackportOutcome {
  source: ReleaseRequestRef;
  line: string;
  state: BackportShown;
  opened: Opened | null;
  sessionId: string | null;
  /** With `unknown`: the holder did not answer in time, so it may have started; asking again finds the same one. With `failed`: why it stopped. */
  note?: string;
  /** The holder's record: when this attempt was asked for (its clock, ms since the epoch); with the pair, its identity. */
  at?: number;
  /**
   * This window's own entry: the identity (`at`) of the attempt the holder's record showed for this pair when this one
   * was sent, or null when it showed none. A record still showing that attempt is not this one's outcome.
   */
  before?: number | null;
}

/** A cut on one line: `starting` until the holder answers, then its session, `opening` and `open` with its request, later `merged` or `closed`. */
export interface CutOutcome {
  line: string;
  version: string;
  host: HostKind;
  state: 'starting' | 'unknown' | CutActivity['state'];
  /** With `unknown`: why it is not known whether the cut started. */
  note?: string;
  sessionId: string | null;
  opened?: Opened | null;
  /** This window's own entry: the session of the cut the holder's record showed for this line when this one was sent, or null for none. */
  before?: string | null;
}

/** A release tag this window pushed to a line: `starting` until the holder answers, `unknown` when it did not in time. */
export interface TagOutcome {
  line: string;
  version: string;
  tag: string;
  sha: string;
  state: 'starting' | 'pushed' | 'unknown';
  /** With `unknown`: why it is not known. */
  note?: string;
}

export interface ReleaseActivity {
  backports: readonly BackportOutcome[];
  cuts: readonly CutOutcome[];
  /** This window's own: the host's tags are the record, read with the lines. */
  tags?: readonly TagOutcome[];
  /** Why the holder's record could not be read just now (only this window's own outcomes are shown then). */
  unread?: string;
}

export const NO_ACTIVITY: ReleaseActivity = { backports: [], cuts: [] };

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {});

export const asLines = (raw: unknown): Sourced<ReleaseLineView[]> => {
  const read = readReleaseLineViews(fieldsOf(raw).lines);
  return read.ok ? ready(read.value) : unavailable(read.reason);
};

/** A project's settings as the account keeps them, or null for none (release lines off). */
export const asConfig = (raw: unknown): Sourced<ReleaseLineConfig | null> => {
  const { config, problem } = fieldsOf(raw);
  // Settings that are there and not readable here (a newer Kestrel's) are said, never shown as none.
  if (typeof problem === 'string' && problem) return unavailable(problem);
  if (config === null || config === undefined) return ready(null);
  const read = readReleaseLineConfig(config);
  return read.ok ? ready(read.value) : unavailable(read.reason);
};

export function useReleaseConfigSource(projectId: string | null | undefined) {
  return useResource(projectId ? configPath(projectId) : null, asConfig);
}

/** A project's settings, or null when it has none or they cannot be read (release lines off). */
export function useReleaseConfig(projectId: string | null | undefined): ReleaseLineConfig | null {
  const loaded = useReleaseConfigSource(projectId).value;
  return loaded.state === 'ready' ? loaded.value : null;
}

export const tracksReleaseLines = (config: ReleaseLineConfig | null): boolean => !!config?.enabled;

export function useReleaseLines(projectId: string | null, refreshKey = '') {
  return useResource(projectId ? linesPath(projectId) : null, asLines, refreshKey);
}

/** This window's own outcomes for a project, held in the store beside the holder's record (never asked for). */
export const localPath = (projectId: string): string => `release-lines/this-window/${projectId}`;
/** The holder's record of a project's backports and cuts (`release.activity.read`). */
export const activityPath = (projectId: string): string => `/api/release-lines/activity?project=${encodeURIComponent(projectId)}`;

/** The holder's record in this window's shapes; host words for a cut follow the project's requests. */
export function fromRecord(record: ServerActivity, host: HostKind = 'github'): ReleaseActivity {
  return {
    backports: record.backports.map(b => ({ source: b.source, line: b.line, state: b.state, opened: b.request, sessionId: b.sessionId, at: b.at, ...(b.reason ? { note: b.reason } : {}) })),
    cuts: record.cuts.map(c => ({ line: c.line, version: c.version, host, state: c.state, sessionId: c.sessionId, opened: c.request, ...(c.reason ? { note: c.reason } : {}) })),
  };
}

export const asActivity = (raw: unknown): Sourced<ReleaseActivity> => {
  const read = readReleaseActivity(raw);
  return read.ok ? ready(fromRecord(read.value)) : unavailable(read.reason);
};

/**
 * Whether the record's entry is the outcome of this window's attempt. For an attempt still unanswered (`unknown`), the
 * record answers only once it shows an attempt other than the one it showed when this was sent (`before`, by the
 * holder's own identity `at`; no clocks compared): the earlier attempt's closed or failed result is not this one's, and
 * this one keeps waiting. Any other own entry is answered by any record of the pair, which the holder keeps one of. Pure.
 */
const answersBackport = (record: BackportOutcome, own: BackportOutcome): boolean =>
  sameBackport(record, own) && (own.state !== 'unknown' || own.before === undefined || (record.at !== undefined && record.at !== own.before));

/**
 * A cut's record answers this window's unanswered cut only when it is another cut than the one the record showed for
 * the line when this was sent (a cut is its own session), for the version this one asked for. Pure.
 */
const answersCut = (record: CutOutcome, own: CutOutcome): boolean =>
  record.line === own.line && (own.state !== 'unknown' || (record.version === own.version && (own.before === undefined || record.sessionId !== own.before)));

/**
 * The holder's record with this window's own entries laid over it. The record wins for every change and line it has,
 * except one this window is asking about right now (`starting`) and an unanswered one (`unknown`) the record has no
 * outcome of yet. Pure.
 */
export function mergeActivity(record: ReleaseActivity, own: ReleaseActivity): ReleaseActivity {
  const keepsOwnBackport = (o: BackportOutcome) => o.state === 'starting' || (o.state === 'unknown' && !record.backports.some(b => answersBackport(b, o)));
  const keepsOwnCut = (o: CutOutcome) => o.state === 'starting' || (o.state === 'unknown' && !record.cuts.some(c => answersCut(c, o)));
  const backports = [
    ...record.backports.filter(b => !own.backports.some(o => keepsOwnBackport(o) && sameBackport(o, b))),
    ...own.backports.filter(o => keepsOwnBackport(o) || !record.backports.some(b => sameBackport(o, b))),
  ];
  // A cut on its way or unanswered is shown beside the line's cut the record has, never in its place: an unanswered
  // duplicate the holder may have refused must not hide the existing cut or what becomes of it.
  const cuts = [
    ...record.cuts,
    ...own.cuts.filter(o => keepsOwnCut(o) || !record.cuts.some(c => c.line === o.line)),
  ];
  return { backports, cuts, ...(own.tags?.length ? { tags: own.tags } : {}), ...(record.unread ? { unread: record.unread } : {}) };
}

/**
 * What has happened on a project's lines: the holder's record (after a reload, from another window or computer) with
 * this window's own outcomes over it until the record has them.
 */
export function useReleaseActivity(projectId: string | null): ReleaseActivity {
  const read = useResource(projectId ? activityPath(projectId) : null, asActivity).value;
  const held = useApp(s => (projectId ? s.resources.get(localPath(projectId)) : undefined)) as Sourced<ReleaseActivity> | undefined;
  const activity = useMemo(() => {
    const record = read.state === 'ready' ? read.value : read.state === 'unavailable' ? { ...NO_ACTIVITY, unread: read.reason } : NO_ACTIVITY;
    return mergeActivity(record, held?.state === 'ready' ? held.value : NO_ACTIVITY);
  }, [read, held]);
  // The record is read again while the view is up: often while something is still on its way (a request opening, open
  // until it merges or closes, an unanswered write, an unreadable record), less often otherwise, so work started in
  // another window or on another computer shows; and at once when the window comes back to the front.
  const waiting = unresolved(activity);
  // Each good read is remembered, so a later write knows which attempts the holder showed even if a read then fails.
  useEffect(() => { if (projectId && read.state === 'ready') void heldRecord(projectId); }, [projectId, read]);
  useEffect(() => {
    if (!projectId) return;
    const timer = setInterval(() => void reread(projectId), waiting ? ACTIVITY_REFRESH_MS : ACTIVITY_IDLE_REFRESH_MS);
    const back = () => { if (document.visibilityState !== 'hidden') void reread(projectId); };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [projectId, waiting]);
  return activity;
}

/** How often a mounted view reads the holder's record again while an outcome is still open, and otherwise. */
export const ACTIVITY_REFRESH_MS = 30_000;
export const ACTIVITY_IDLE_REFRESH_MS = 120_000;
const SETTLED = new Set(['merged', 'closed', 'failed']);

/** Whether anything in `activity` can still change on the holder (or could not be read). Pure. */
export const unresolved = (activity: ReleaseActivity): boolean =>
  !!activity.unread || activity.backports.some(b => !SETTLED.has(b.state)) || activity.cuts.some(c => !SETTLED.has(c.state));

/** Read the holder's record again (after an answer), so its word replaces this window's. */
const reread = (projectId: string): Promise<void> => {
  heldRecord(projectId);
  return fetchResource(activityPath(projectId), asActivity).then(() => void heldRecord(projectId));
};

// ---- writes -----------------------------------------------------------------------

export async function saveReleaseConfig(projectId: string, config: ReleaseLineConfig): Promise<boolean> {
  const answer = await act(() => call<unknown>(CONFIG_PATH, { method: 'PUT', body: JSON.stringify({ projectId, config }) }));
  if (answer === undefined) return false;
  putResource(configPath(projectId), asConfig(answer));
  return true;
}

export const sameBackport = (a: Pick<BackportOutcome, 'source' | 'line'>, b: Pick<BackportOutcome, 'source' | 'line'>): boolean =>
  a.line === b.line && a.source.host === b.source.host && a.source.number === b.source.number;

/** `activity` with `outcome` in place of the entry for the same change and line (added when there is none). Pure. */
export function withBackport(activity: ReleaseActivity, outcome: BackportOutcome): ReleaseActivity {
  return { ...activity, backports: [...activity.backports.filter(b => !sameBackport(b, outcome)), outcome] };
}

/** `activity` without the entry for that change and line. Pure. */
export function withoutBackport(activity: ReleaseActivity, pair: Pick<BackportOutcome, 'source' | 'line'>): ReleaseActivity {
  return { ...activity, backports: activity.backports.filter(b => !sameBackport(b, pair)) };
}

export function withCut(activity: ReleaseActivity, outcome: CutOutcome): ReleaseActivity {
  return { ...activity, cuts: [...activity.cuts.filter(c => c.line !== outcome.line), outcome] };
}

export function withoutCut(activity: ReleaseActivity, line: string): ReleaseActivity {
  return { ...activity, cuts: activity.cuts.filter(c => c.line !== line) };
}

/** A backport that has started or is starting: asking again for the same pair is skipped (the holder keys it too). */
export const backportStarted = (activity: ReleaseActivity, source: ReleaseRequestRef, line: string): BackportOutcome | undefined =>
  activity.backports.find(b => b.state !== 'unknown' && b.state !== 'failed' && b.state !== 'closed' && sameBackport(b, { source, line }));

/** The last record each project's read answered: a read that fails afterwards does not forget which attempts it showed. */
const lastRecord = new Map<string, ReleaseActivity>();

/** The holder's record as last read for a project (nothing when it has never been read). */
const heldRecord = (projectId: string): ReleaseActivity => {
  const held = appStore.get().resources.get(activityPath(projectId)) as Sourced<ReleaseActivity> | undefined;
  if (held?.state === 'ready') lastRecord.set(projectId, held.value);
  return lastRecord.get(projectId) ?? NO_ACTIVITY;
};

const ownActivity = (projectId: string): ReleaseActivity => {
  const held = appStore.get().resources.get(localPath(projectId)) as Sourced<ReleaseActivity> | undefined;
  return held?.state === 'ready' ? held.value : NO_ACTIVITY;
};
const put = (projectId: string, next: (activity: ReleaseActivity) => ReleaseActivity) => putResource(localPath(projectId), ready(next(ownActivity(projectId))));

/** Transport for the writes: `call` in the app, a stand-in in tests. */
export type Send = <T>(path: string, init: RequestInit) => Promise<T>;
const send: Send = (path, init) => call(path, init);

/** One backport to ask for: the merged change, the line, and the session the change was made in when known (B.10, 5). */
export interface BackportPair {
  source: ReleaseRequestRef;
  line: string;
  fromSession?: string;
  /** The develop commit shipped from, when started from a commit row: the holder refuses when it is not the request's own change. */
  fromCommit?: string;
}

/** What became of a cut or a tag push, for the dialog that asked for it. Refused for the `version`: the same one would be again. */
export type Answered = { kind: 'done' } | { kind: 'unknown' } | { kind: 'refused'; reason: string; version: boolean };
/** Told as soon as there is an answer. True says a refusal is shown where it was asked; else it is reported in the app. */
export type OnAnswer = (answer: Answered) => boolean;

/** How a write came back: its answer, refused (already said), or unknown (it may have been done all the same). */
type Asked<T> = { kind: 'answer'; value: T } | { kind: 'refused' } | { kind: 'unknown'; reason: string };

/** A refusal has a 4xx status and words. No answer in time (504), a failure half-way (5xx) or a lost connection does not say what was done. */
const leavesOpen = (error: unknown): boolean => ((error as { status?: number }).status ?? 0) >= 500 || error instanceof TypeError || error instanceof SyntaxError;

/**
 * Send one write and read its answer. A refusal is said in words (`refused`: reported in the app, or shown by the
 * dialog that asked). An answer that does not come, or cannot be read, is none: the work may have been done, so it is
 * returned as unknown.
 */
async function ask<T>(transport: Send, path: string, body: unknown, read: (raw: unknown) => { ok: true; value: T } | { ok: false; reason: string }, refused: (reason: string, field?: string) => void = reason => reportRefusal(reason)): Promise<Asked<T>> {
  try {
    const parsed = read(await transport<unknown>(path, { method: 'POST', body: JSON.stringify(body) }));
    if (parsed.ok) return { kind: 'answer', value: parsed.value };
    return { kind: 'unknown', reason: parsed.reason };
  } catch (error) {
    if (leavesOpen(error)) return { kind: 'unknown', reason: messageFor(error) };
    refused(messageFor(error), (error as { field?: string }).field);
    return { kind: 'refused' };
  }
}

const refusedTo = (onAnswer: OnAnswer | undefined) => (reason: string, field?: string): void => {
  if (!onAnswer?.({ kind: 'refused', reason, version: field === VERSION_FIELD })) reportRefusal(reason);
};
const tell = (onAnswer: OnAnswer | undefined, asked: Asked<unknown>): void => {
  if (asked.kind !== 'refused') onAnswer?.({ kind: asked.kind === 'answer' ? 'done' : 'unknown' });
};

/**
 * Start one backport per (change, line) pair not started already. Each pair shows as starting at once; the holder's
 * answer replaces it, and a refusal takes it back and is reported. Resolves when every pair has an answer.
 */
export async function startBackports(projectId: string, pairs: readonly BackportPair[], transport: Send = send): Promise<void> {
  // Which pairs may be asked for is decided by the caller from the reconciled record; here only a pair this window is
  // asking about right now is held back, so one click is never sent twice.
  const fresh = pairs.filter(p => !ownActivity(projectId).backports.some(b => b.state === 'starting' && sameBackport(b, p)));
  // Which attempt the holder's record shows for each pair now, so a later record can be told apart from it.
  const shownNow = heldRecord(projectId);
  const beforeOf = (p: BackportPair): number | null => shownNow.backports.find(b => sameBackport(b, p))?.at ?? null;
  for (const p of fresh) put(projectId, a => withBackport(a, { source: p.source, line: p.line, state: 'starting', opened: null, sessionId: null, before: beforeOf(p) }));
  await Promise.all(fresh.map(async p => {
    const body: BackportRequest = { projectId, request: p.source, line: p.line, bump: 'none', ...(p.fromSession ? { fromSession: p.fromSession } : {}), ...(p.fromCommit ? { fromCommit: p.fromCommit } : {}) };
    const asked = await ask(transport, BACKPORT_PATH, body, readBackportStarted);
    put(projectId, a => (asked.kind === 'answer'
      ? withBackport(a, { source: p.source, line: p.line, state: asked.value.state, opened: asked.value.request, sessionId: asked.value.sessionId, ...(asked.value.reason ? { note: asked.value.reason } : {}) })
      : asked.kind === 'unknown'
        ? withBackport(a, { source: p.source, line: p.line, state: 'unknown', opened: null, sessionId: null, note: asked.reason, before: beforeOf(p) })
        : withoutBackport(a, p)));
  }));
  if (fresh.length) await reread(projectId);
}

/** Open the cut request for `line` at `version`: shown as opening on the line at once, its session when the holder answers. */
export async function cutRelease(projectId: string, line: string, version: string, host: HostKind, transport: Send = send, onAnswer?: OnAnswer): Promise<boolean> {
  const before = heldRecord(projectId).cuts.find(c => c.line === line)?.sessionId ?? null;
  put(projectId, a => withCut(a, { line, version, host, state: 'starting', sessionId: null, before }));
  const body: CutRequest = { projectId, line, version };
  const asked = await ask(transport, CUT_PATH, body, readCutStarted, refusedTo(onAnswer));
  put(projectId, a => (asked.kind === 'answer'
    ? withCut(a, { line, version: asked.value.version, host, state: 'open', sessionId: asked.value.sessionId })
    : asked.kind === 'unknown' ? withCut(a, { line, version, host, state: 'unknown', sessionId: null, note: asked.reason, before }) : withoutCut(a, line)));
  tell(onAnswer, asked);
  await reread(projectId);
  return asked.kind === 'answer';
}

const withTag = (activity: ReleaseActivity, line: string, outcome: TagOutcome | null): ReleaseActivity =>
  ({ ...activity, tags: [...(activity.tags ?? []).filter(t => t.line !== line), ...(outcome ? [outcome] : [])] });

/**
 * Create a release's tag on the remote at `sha` (`release.tag.push`): exactly the tag and commit the dialog showed, which
 * the request carries as confirmed. Shown on the line at once; the lines are read again after, for the new version. One
 * with no answer in time may be there: asked again at the same commit, the holder finds it.
 */
export async function pushReleaseTag(projectId: string, line: string, version: string, tag: string, sha: string, transport: Send = send, onAnswer?: OnAnswer): Promise<boolean> {
  const shown = { line, version, tag, sha };
  put(projectId, a => withTag(a, line, { ...shown, state: 'starting' }));
  const body: TagPushRequest = { projectId, line, version, tag, sha, confirmed: { tag, sha } };
  const asked = await ask(transport, TAG_PATH, body, readTagPushed, refusedTo(onAnswer));
  put(projectId, a => withTag(a, line, asked.kind === 'answer' ? { ...shown, state: 'pushed' } : asked.kind === 'unknown' ? { ...shown, state: 'unknown', note: asked.reason } : null));
  tell(onAnswer, asked);
  await fetchResource(linesPath(projectId), asLines);
  return asked.kind === 'answer';
}

/** Tries an unsaved version source in a temporary copy (`release.source.check`). Throws with the reason, for the form to show. */
export async function checkSource(req: SourceCheckRequest, transport: Send = send): Promise<SourceCheck> {
  const read = readSourceCheck(await transport<unknown>(CHECK_PATH, { method: 'POST', body: JSON.stringify(req) }));
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

const setupAnswer = (raw: unknown): ReleaseSetup => {
  const read = readReleaseSetup(raw);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
};

/** Has an agent inspect the project and propose its version source, read as it goes, and cancelled (`release.setup.*`). */
export const startSetup = async (projectId: string, config: ReleaseLineConfig): Promise<ReleaseSetup> =>
  setupAnswer(await call<unknown>(SETUP_PATH, { method: 'POST', body: JSON.stringify({ projectId, config }) }));
export const readSetup = async (projectId: string, id: string): Promise<ReleaseSetup> =>
  setupAnswer(await call<unknown>(`${SETUP_PATH}?project=${encodeURIComponent(projectId)}&id=${encodeURIComponent(id)}`));
export const cancelSetup = async (projectId: string, id: string): Promise<ReleaseSetup> =>
  setupAnswer(await call<unknown>(`${SETUP_PATH}/cancel`, { method: 'POST', body: JSON.stringify({ projectId, id }) }));

/**
 * Create a new release line on the remote at `sha` (`release.line.start`). The person confirmed this branch at this
 * commit in the dialog, and the request carries that confirmation (decision B-3); the lines are read again after.
 */
export async function startReleaseLine(projectId: string, line: string, sha: string, transport: Send = send): Promise<boolean> {
  const body: LineStartRequest = { projectId, line, sha, confirmed: { line, sha } };
  const answer = await act(() => transport<unknown>(START_PATH, { method: 'POST', body: JSON.stringify(body) }));
  return answer !== undefined;
}

/** Where a pull request workflow keeps the release lines it ships to once merged (`{ sessionId, workflowId, lines }`). */
export const TARGETS_PATH = '/api/release-lines/targets';

