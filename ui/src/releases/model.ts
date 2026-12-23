// What the Releases tab and its dialogs show, worked out from the lines the holder read and the project's settings.
// The rules (versions, patterns) are `@kestrel/release-lines`'; this only orders and words them. Pure.
import { hostTerms, requestNumber } from '@kestrel/agent-contract/core';
import { tagLinesReadOnly, UNRELEASED_MAX, type ReleaseLineConfig, type ReleaseLineView, type ReleaseRequestRef, type UnreleasedChange } from '@kestrel/agent-contract/projects';
import { cutVersionProblem, nextVersions, notesFileFor, startLineBranch, startVersionProblem, type CutLine } from '@kestrel/release-lines';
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

/** Where the settings say a project's version is kept: "build/metadata.json · app.version". */
export const versionSource = (config: ReleaseLineConfig): string => (config.version.from === 'file' ? `${config.version.path} · ${config.version.field}` : `Git tags (${config.version.pattern})`);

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

const lineNumbers = (lines: readonly ReleaseLineView[]) => lines.filter(l => !l.develop).map(l => ({ major: l.major, minor: l.minor }));
const cutLineOf = (view: ReleaseLineView): CutLine => (view.develop ? { kind: 'develop' } : { kind: 'release', major: view.major, minor: view.minor });

/**
 * What Cut release can do on a line: its version now and the one the rules suggest (null when they have none, so the
 * person writes it), or why no version can be cut on it at all.
 */
export type CutPlan =
  | { ok: true; line: string; target: CutLine; current: string; suggestion: string | null }
  | { ok: false; line: string; current: string | null; reason: string };

export function cutPlan(config: ReleaseLineConfig, view: ReleaseLineView, lines: readonly ReleaseLineView[]): CutPlan {
  const line = view.branch;
  const current = view.version;
  if (config.version.from === 'tag') return { ok: false, line, current, reason: tagLinesReadOnly };
  if (current === null) return { ok: false, line, current, reason: view.versionProblem ?? `${line} has no version Kestrel can read.` };
  const target = cutLineOf(view);
  const proposals = nextVersions(current, target, config, lineNumbers(lines));
  if (!proposals.ok) return { ok: false, line, current, reason: proposals.reason };
  return { ok: true, line, target, current, suggestion: proposals.value.find(p => p.kind !== 'start-line')?.version ?? null };
}

/** What cutting `version` on a plan's line would do: why it cannot be cut, or the notes file it starts when one is due. */
export interface CutDraft {
  problem: string | null;
  notes: string | null;
}

export function cutDraft(config: ReleaseLineConfig, plan: Extract<CutPlan, { ok: true }>, version: string): CutDraft {
  const problem = cutVersionProblem(version, plan.current, plan.target, config);
  return { problem, notes: problem ? null : notesFileFor(config.notes, version) };
}

/** What Start release line begins from: the develop line's version and the line suggested. Null while it has no version. */
export interface StartPlan {
  current: string;
  suggestion: string | null;
}

export function startPlan(config: ReleaseLineConfig, lines: readonly ReleaseLineView[]): StartPlan | null {
  const current = lines.find(l => l.develop)?.version;
  if (!current) return null;
  const proposals = nextVersions(current, { kind: 'develop' }, config, lineNumbers(lines));
  return proposals.ok ? { current, suggestion: proposals.value.find(p => p.kind === 'start-line')?.version ?? null } : null;
}

/** The branch a line starting at `version` gets (null while it names none), and why it cannot start there. */
export interface StartDraft {
  branch: string | null;
  problem: string | null;
}

export function startDraft(config: ReleaseLineConfig, lines: readonly ReleaseLineView[], current: string, version: string): StartDraft {
  const branch = startLineBranch(version, config.branchPattern);
  return { branch: branch.ok ? branch.value : null, problem: startVersionProblem(version, current, config.branchPattern, lineNumbers(lines)) };
}
