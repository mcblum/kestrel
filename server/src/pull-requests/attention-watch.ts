// Raises and withdraws the cards about a pull request that needs the user (suggestions/request-kind.ts)
// from what the PR store holds (pull-requests/store.ts), the sessions' state and the user's choices in
// Settings → Git, by the one rule (shared/request-attention.ts). It runs a short while after any of them
// changes, one look at a time, and reads only the store's held answers: it never asks a host itself.
// - Raised once per session, request, reason and occurrence (the failing commit, the commit that
//   conflicts, the review that asks for changes), only while the session is idle and that reason's card
//   is offered, so a session that is working is looked at again when its turn ends. A guest never gets
//   one: its host does.
// - None while Autopilot is on for the session: it sends the fix itself. Once it stops, a reason that
//   still holds gets its card.
// - Withdrawn when that occurrence no longer holds (checks passed or run again, the conflicts were
//   resolved, the review no longer asks, a newer occurrence took its place, the request was merged or
//   closed, or the reason was turned off). Seen moving within this run only: a card left open across a
//   restart whose reason then went is caught when its button is pressed (it says it no longer applies).
// - Every card about the request (this one, the Autopilot offer, the review offer; shared/request-cards.ts)
//   is withdrawn, wherever it is shown, when the request is seen going from open to merged or closed.
// - Findings still waiting on the user when the session's work was merged are closed (merged-findings.ts). Read from
//   what holds now, not from a change seen here, so a merge made on another device or while Kestrel was closed counts.
//   When it could not be told (the merged commit could not be fetched), a look of its own follows, though nothing changed.
import type { PullRequestLookup, SessionView } from '@kestrel/agent-contract/core';
import { occurrenceKey, requestAttention, sessionAttention, settledLine, type AttentionPrefs, type AttentionSession, type ReasonDetail, type RequestAttention } from '@kestrel/agent-contract/sessions';
import type { Sourced } from '@kestrel/agent-contract/core';
import type { Background } from '../background/registry.ts';
import { Runner, type Timers } from '../background/runner.ts';
import { mergedRequests, type MergedRequest } from './merged-findings.ts';

/** A look runs this long after the change that asked for it, so a burst of writes is one look. */
export const ATTENTION_LOOK_MS = 300;

export interface AttentionWatchDeps {
  sessions(): Promise<readonly (AttentionSession & Partial<Pick<SessionView, 'openCards'>>)[]>;
  lookup(sessionId: string): Sourced<PullRequestLookup> | undefined;
  prefs(): Promise<AttentionPrefs>;
  /** Calls the listener on every change of the sessions, the store or the choices; returns how to stop. */
  onChange(listener: () => void): () => void;
  raise(sessionId: string, card: Omit<RequestAttention, 'reasons'> & ReasonDetail): Promise<unknown>;
  /** Settle the session's open cards for which `line` says why they no longer apply (null keeps one open). */
  withdraw(sessionId: string, line: (payload: Record<string, unknown>) => string | null): Promise<unknown>;
  /** Withdraw the session's cards about a request that was merged or closed (`Suggestions.withdrawGone`). */
  withdrawGone?(sessionId: string): Promise<unknown>;
  /** The session has open findings and merged requests: close the findings about work that `merged` contains. Resolves with the ms to wait before asking again when that could not be told yet. */
  workMerged?(sessionId: string, merged: readonly MergedRequest[]): Promise<number | undefined>;
  /** Whether Autopilot looks after the session's request (pull-requests/autopilot.ts): it raises no card then, it acts. */
  autopilotOn?(sessionId: string): boolean;
  lookMs?: number;
  log?: (line: string) => void;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
}

/** One occurrence of one reason on one request. */
const keyOf = (a: Pick<RequestAttention, 'number'>, d: ReasonDetail): string => `${a.number}\n${occurrenceKey(d)}`;
const keysOf = (a: RequestAttention | null): ReadonlySet<string> => new Set(a ? a.reasons.map((d) => keyOf(a, d)) : []);
/** The session's requests that are open or drafts. */
const openOf = (lookup: Sourced<PullRequestLookup>): ReadonlySet<number> => new Set(lookup.state === 'ready' ? lookup.value.pullRequests.filter((p) => p.state === 'open' || p.state === 'draft').map((p) => p.number) : []);
/** Whether a request open at the last look is now merged or closed. */
const ended = (before: ReadonlySet<number> | undefined, lookup: Sourced<PullRequestLookup>): boolean =>
  !!before && lookup.state === 'ready' && lookup.value.pullRequests.some((p) => (p.state === 'merged' || p.state === 'closed') && before.has(p.number));

export class AttentionWatch {
  private readonly raised = new Set<string>();
  /** Per session, what its request needed at the last look (whatever the session was doing). */
  private held = new Map<string, ReadonlySet<string>>();
  /** Per session, its requests that were open at the last look: one seen ending withdraws its cards. */
  private opened = new Map<string, ReadonlySet<number>>();
  /** One look at a time; one asked for during one runs after it. */
  private readonly runner: Runner;
  private readonly off: () => void;

  constructor(private readonly deps: AttentionWatchDeps) {
    this.runner = new Runner({
      name: 'attention-watch',
      failure: 'the pull-request look failed',
      pass: () => this.lookOnce(),
      ...(deps.log ? { onError: (error: unknown) => deps.log!(`[kestrel] the pull-request look failed: ${error instanceof Error ? error.message : String(error)}`) } : {}),
      registry: deps.registry ?? null,
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
    this.off = deps.onChange(() => this.soon());
  }

  /** Look now (tests), and wait for it. */
  look(): Promise<void> {
    return this.runner.run();
  }

  /** Resolves when no look is running, queued or waiting to settle. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  stop(): void {
    this.off();
    void this.runner.close();
  }

  private soon(): void {
    this.runner.later(this.deps.lookMs ?? ATTENTION_LOOK_MS);
  }

  /** One session's cards that could not be closed never keep the others from being looked at; the next look tries again. */
  private async closeMerged(sessionId: string, lookup: Sourced<PullRequestLookup>): Promise<number | undefined> {
    const merged = mergedRequests(lookup);
    if (!merged.length) return undefined;
    try {
      return await this.deps.workMerged?.(sessionId, merged);
    } catch (error) {
      this.deps.log?.(`[kestrel] the findings of merged work could not be closed: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  private async lookOnce(): Promise<void> {
    const [sessions, prefs] = await Promise.all([this.deps.sessions(), this.deps.prefs()]);
    const next = new Map<string, ReadonlySet<string>>();
    const opened = new Map<string, ReadonlySet<number>>();
    for (const session of sessions) {
      if (session.hostId) continue;
      const lookup = this.deps.lookup(session.id);
      if (!lookup || lookup.state !== 'ready') {
        const kept = this.held.get(session.id);
        if (kept) next.set(session.id, kept);
        const open = this.opened.get(session.id);
        if (open) opened.set(session.id, open);
        continue;
      }
      if (ended(this.opened.get(session.id), lookup)) await this.deps.withdrawGone?.(session.id);
      opened.set(session.id, openOf(lookup));
      if (session.openCards?.reviews?.length) {
        const wait = await this.closeMerged(session.id, lookup);
        if (wait !== undefined) this.runner.later(wait, undefined, { retry: true });
      }
      const now = keysOf(requestAttention(lookup, prefs));
      next.set(session.id, now);
      const before = this.held.get(session.id);
      if (before && [...before].some((k) => !now.has(k))) await this.deps.withdraw(session.id, (payload) => settledLine(payload as unknown as Parameters<typeof settledLine>[0], lookup, prefs));
      const fact = this.deps.autopilotOn?.(session.id) ? null : sessionAttention(session, lookup, prefs);
      for (const detail of fact?.reasons ?? []) {
        const key = `${session.id}\n${keyOf(fact!, detail)}`;
        if (prefs[detail.reason].card !== 'ask' || this.raised.has(key)) continue;
        this.raised.add(key);
        const { reasons: _all, ...request } = fact!;
        await this.deps.raise(session.id, { ...request, ...detail });
      }
    }
    this.held = next;
    this.opened = opened;
  }
}
