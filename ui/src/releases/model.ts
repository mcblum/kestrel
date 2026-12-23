// What the Releases tab and its dialogs show, worked out from the lines the holder read and the project's settings.
// The rules (versions, patterns) are `@kestrel/release-lines`'; this only orders and words them. Pure.
import { hostTerms, requestNumber } from '@kestrel/agent-contract/core';
import { tagLinesReadOnly, UNRELEASED_MAX, type ReleaseLineConfig, type ReleaseLineView, type ReleaseRequestRef, type UnreleasedChange } from '@kestrel/agent-contract/projects';
import { nextVersions, parseVersion, type Proposal } from '@kestrel/release-lines';
import type { BackportOutcome, CutOutcome } from './client.ts';

/** The develop line first, then the release lines newest first. */
export function orderLines(lines: readonly ReleaseLineView[]): ReleaseLineView[] {
  return [...lines].sort((a, b) => Number(b.develop) - Number(a.develop) || b.major - a.major || b.minor - a.minor);
}

/** The release lines a change can be shipped to (every line but develop), newest first. */
export const shipTargets = (lines: readonly ReleaseLineView[]): ReleaseLineView[] => orderLines(lines).filter(l => !l.develop);

export const changeKey = (sha: string): string => sha;
export const refKey = (ref: ReleaseRequestRef): string => `${ref.host}#${ref.number}`;
export const refText = (ref: ReleaseRequestRef): string => requestNumber(hostTerms(ref.host), ref.number);

/** "dc910a2 · #482": a commit, and the request it came from when known. */
export const commitRef = (c: UnreleasedChange): string => [c.sha.slice(0, 7), c.request && refText(c.request)].filter(Boolean).join(' · ');

/** The version a project's file holds before anybody sets one: a release line proposed from it may be a mistake. */
export const PLACEHOLDER_VERSION = '0.0.0';

/** Where the settings say a project's version is kept, as the Start dialog names it. */
export const versionSource = (config: ReleaseLineConfig): string => (config.version.from === 'file' ? config.version.path : `Git tags (${config.version.pattern})`);

/** The changes a search finds, by subject, commit or request number; all of them for an empty search. */
export function matchingChanges(changes: readonly UnreleasedChange[], query: string): readonly UnreleasedChange[] {
  const q = query.trim().toLowerCase();
  return q ? changes.filter(c => `${c.subject} ${c.sha} ${c.request ? refText(c.request) : ''}`.toLowerCase().includes(q)) : changes;
}

/** A line's unreleased count; "200+" at the most the holder reads, where there may be more. */
export const unreleasedCount = (line: ReleaseLineView): string =>
  line.unreleased.length >= UNRELEASED_MAX ? `${UNRELEASED_MAX}+` : String(line.unreleased.length);

/** The develop branch as the settings name it, else the develop line the holder resolved. */
export const developOf = (config: ReleaseLineConfig | null, lines: readonly ReleaseLineView[]): string =>
  config?.developBranch || lines.find(l => l.develop)?.branch || 'the develop branch';

/** A backport's outcome, as its change row says it: what happened, and what to open. */
export type OutcomeWords = { text: string; link?: { label: string; url?: string; sessionId?: string } };

export function backportWords(outcome: BackportOutcome): OutcomeWords {
  const terms = hostTerms(outcome.source.host);
  const session = outcome.sessionId;
  switch (outcome.state) {
    case 'starting':
      return { text: `${outcome.line} · Starting the backport…` };
    case 'failed':
      return { text: `${outcome.line} · Stopped: ${outcome.note ?? 'the backport did not finish'}. Ask again to start it over.`, ...(session ? { link: { label: 'Open session', sessionId: session } } : {}) };
    case 'unknown':
      return { text: `${outcome.line} · No answer yet from the computer that holds the project; it may have started. Ask again to find it.` };
    case 'opening':
      return { text: `${outcome.line} · Picked cleanly · Opening the ${terms.long}…`, ...(session ? { link: { label: 'Open session', sessionId: session } } : {}) };
    case 'resolving':
      return session
        ? { text: `${outcome.line} · Conflict ·`, link: { label: `Build is resolving it before opening a ${terms.long}.`, sessionId: session } }
        : { text: `${outcome.line} · Conflict · Build is resolving it before opening a ${terms.long}.` };
    case 'open': case 'merged': case 'closed':
      return outcome.opened
        ? { text: `${outcome.line} ·`, link: { label: `${terms.longTitle} ${requestNumber(terms, outcome.opened.number)} ${outcome.state}`, url: outcome.opened.url } }
        : { text: `${outcome.line} · ${terms.longTitle} ${outcome.state}`, ...(session ? { link: { label: 'Open session', sessionId: session } } : {}) };
  }
}

/** A request's words and link: "Pull request #12 open", to the request; else its session. */
const requestWords = (terms: ReturnType<typeof hostTerms>, lead: string, opened: { number: number; url: string } | null | undefined, state: string, sessionId: string | null): OutcomeWords =>
  opened
    ? { text: `${lead} ·`, link: { label: `${terms.longTitle} ${requestNumber(terms, opened.number)} ${state}`, url: opened.url } }
    : sessionId
      ? { text: `${lead} · Opening the ${terms.long} from`, link: { label: 'its session', sessionId } }
      : { text: `${lead} · Opening the ${terms.long}…` };

/** A cut, as its line's row says it: opening, then the session that committed it and opens its request. */
export function cutWords(outcome: CutOutcome): OutcomeWords {
  const terms = hostTerms(outcome.host);
  if (outcome.state === 'starting') return { text: `Opening the ${terms.long} for ${outcome.version}…` };
  if (outcome.state === 'unknown') return { text: `${outcome.version}: no answer yet from the computer that holds the project; the cut may have started.` };
  // Ended before its request opened (its workflow cancelled, its session deleted): the line may be cut again.
  if (outcome.state === 'failed') return { text: `Cut ${outcome.version} ended without a ${terms.long}: ${outcome.note ?? 'its workflow stopped'}`, ...(outcome.sessionId ? { link: { label: 'Open session', sessionId: outcome.sessionId } } : {}) };
  return requestWords(terms, `Cut ${outcome.version}`, outcome.opened, outcome.state === 'opening' ? 'open' : outcome.state, outcome.sessionId);
}

/** A notes path with its placeholders filled for `version`. */
export function notesPathFor(path: string, version: string): string {
  const parsed = parseVersion(version);
  const major = parsed.ok ? String(parsed.value.major) : '';
  const minor = parsed.ok ? String(parsed.value.minor) : '';
  return path.replaceAll('{version}', version).replaceAll('{major}', major).replaceAll('{minor}', minor);
}

/** Whether a cut to `version` starts a notes file under the settings. */
export function notesDue(config: ReleaseLineConfig, version: string): string | null {
  if (!config.notes || config.notes.newFileFor === 'none') return null;
  if (config.notes.newFileFor === 'minor') {
    const parsed = parseVersion(version);
    if (!parsed.ok || parsed.value.patch !== 0 || parsed.value.prerelease.length > 0) return null;
  }
  return notesPathFor(config.notes.path, version);
}

/** What Cut release on `line` would do, or why it cannot. */
export type CutPlan =
  | { ok: true; line: string; current: string; next: string; versionFile: string; notes: string | null }
  | { ok: false; line: string; reason: string };

const lineNumbers = (lines: readonly ReleaseLineView[]) => lines.filter(l => !l.develop).map(l => ({ major: l.major, minor: l.minor }));

export function cutPlan(config: ReleaseLineConfig, view: ReleaseLineView, lines: readonly ReleaseLineView[]): CutPlan {
  const line = view.branch;
  if (config.version.from === 'tag') return { ok: false, line, reason: tagLinesReadOnly };
  if (view.version === null) return { ok: false, line, reason: view.versionProblem ?? `${line} has no version Kestrel can read.` };
  const where = view.develop ? { kind: 'develop' as const } : { kind: 'release' as const, major: view.major, minor: view.minor };
  const proposals = nextVersions(view.version, where, { branchPattern: config.branchPattern, prerelease: config.prerelease }, lineNumbers(lines));
  if (!proposals.ok) return { ok: false, line, reason: proposals.reason };
  const next = proposals.value.find((p: Proposal) => p.kind !== 'start-line');
  if (!next) return { ok: false, line, reason: `${line} is the develop branch. Set a prerelease label in the project's settings to cut prereleases on it, or start a release line.` };
  return { ok: true, line, current: view.version, next: next.version, versionFile: config.version.path, notes: notesDue(config, next.version) };
}

/** The release line Start would create from the develop line, and the version it starts at; null when there is none to start. */
export function startProposal(config: ReleaseLineConfig, lines: readonly ReleaseLineView[]): { branch: string; version: string; label: string } | null {
  const develop = lines.find(l => l.develop);
  if (!develop?.version) return null;
  const proposals = nextVersions(develop.version, { kind: 'develop' }, { branchPattern: config.branchPattern, prerelease: config.prerelease }, lineNumbers(lines));
  if (!proposals.ok) return null;
  const start = proposals.value.find(p => p.kind === 'start-line');
  return start && start.kind === 'start-line' ? { branch: start.line.branch, version: start.version, label: `${start.line.major}.${start.line.minor}` } : null;
}
