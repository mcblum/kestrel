// A session another computer runs, watched in a window here (account-sessions.md, section 9.2): that computer is told
// while some window watches it, and asked once for what its page draws beside the conversation (`session.snapshot`).
// Lifted out of http.ts so the order of asking can be tested.
//
// A session this computer is starting there (remote-start.ts, delegate-elsewhere/start.ts) is listed and open here from
// Enter, before that computer has made it (Option A). Nothing is asked of that computer about it until it has (issue
// 126): asked earlier, it answers that the session does not exist, and that refusal stood under the message box. The
// one rule is `AccountReplica.isProvisional`; once the start is made (`AccountReplica.onMade`) what was held back is
// asked then, once.
import type { RemoteAnswer, RemoteSessions } from './connect/link/remote-sessions.ts';
import type { LivePatch, SessionView } from '@kestrel/agent-contract/model';
import { mayBeAhead } from './remote-conversation.ts';
import { notReachedRead, notReachedSettings, type Machine } from '@kestrel/agent-contract/shared/machines';

export interface FoundElsewhere {
  session: SessionView;
  machine: Machine;
}

export interface WatchElsewhereDeps {
  remote: Pick<RemoteSessions, 'showSnapshot' | 'watch' | 'unwatch' | 'watching' | 'readPullRequests'>;
  /** `session.snapshot` through the funnel (sessions/held-answers.ts). */
  snapshot: (sessionId: string) => Promise<RemoteAnswer>;
  /** `pullRequests.read` of a computer, through the funnel (sessions/held-answers.ts). */
  pullRequests: (machine: string) => Promise<RemoteAnswer>;
  /** The session as the window lists it and the computer that runs it; null for this computer's own, and for none. */
  find: (sessionId: string) => Promise<FoundElsewhere | null>;
  /** Some window here has it open. */
  isWatched: (sessionId: string) => boolean;
  publish: (sessionId: string, patch: LivePatch) => void;
  /** The one rule: still being made on its computer (`AccountReplica.isProvisional`). */
  beingMade: (sessionId: string) => boolean;
  /** Its conversation is asked of that computer, as opening it would have (`RemoteConversations.follow`). */
  readConversation: (found: FoundElsewhere) => Promise<void>;
}

export class WatchElsewhere {
  /** What the server's `Background` names while it is busy (background/registry.ts). */
  readonly name = 'watch-elsewhere';
  /** Sessions some window watches that run on another computer, whose snapshot was asked. */
  private readonly watched = new Set<string>();
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly deps: WatchElsewhereDeps) {}

  /**
   * The first window began watching a session, or the last stopped: when another computer runs it, it is told. That
   * computer is asked only while the session runs or waits on the person (the rule: it is asked only for what only it
   * has); a finished one is read from the account's copy, and asked again when a turn starts (`rewatch`).
   */
  async watch(sessionId: string, watched: boolean): Promise<void> {
    const { remote } = this.deps;
    if (!watched) {
      this.watched.delete(sessionId);
      return remote.unwatch(sessionId);
    }
    const found = await this.deps.find(sessionId);
    // The last window closed while it was looked up: nothing is asked, and it is not kept as watched.
    if (!found || !this.deps.isWatched(sessionId)) return;
    // Still being made there: nothing is asked yet, and `made` asks it once it is.
    if (this.deps.beingMade(sessionId)) return;
    const first = !this.watched.has(sessionId);
    this.watched.add(sessionId);
    // Opened in a window: what its page draws beside the conversation, and that computer's pull requests, asked once.
    if (first) {
      void remote.readPullRequests(found.machine.id, this.deps.pullRequests);
      this.track(
        this.deps.snapshot(sessionId).then((answer) => {
          remote.showSnapshot(sessionId, answer);
          // The model and mode row says why too, rather than vanishing (issue 79); null once that computer answered.
          if (answer.ok) this.deps.publish(sessionId, { unreached: null });
          else this.deps.publish(sessionId, { filesProblem: answer.reached ? answer.reason : notReachedRead('its changes', found.machine.name), unreached: answer.reached ? answer.reason : notReachedSettings(found.machine.name) });
        }),
      );
    }
    // Still watched once found: a window that closed meanwhile asks for nothing.
    if (this.deps.isWatched(sessionId) && !remote.watching(sessionId) && mayBeAhead(found.session)) remote.watch(found.machine.id, sessionId);
  }

  /** The account's sessions changed: a watched one whose turn started there is asked for its live output now. */
  async rewatch(): Promise<void> {
    for (const id of this.watched) await this.watch(id, true);
  }

  /** Whether any window watches a session on another computer. */
  get any(): boolean {
    return this.watched.size > 0;
  }

  /**
   * A start there was made (`AccountReplica.onMade`): what a window that has it open held back is asked now, once. A
   * start taken back asks nothing.
   */
  async made(sessionId: string, made: boolean): Promise<void> {
    if (!made || !this.deps.isWatched(sessionId)) return;
    await this.watch(sessionId, true);
    const found = await this.deps.find(sessionId);
    if (found && this.deps.isWatched(sessionId)) await this.track(this.deps.readConversation(found));
  }

  /** Whether a snapshot, a read or a listener's watch is under way. */
  busy(): boolean {
    return this.pending.size > 0;
  }

  /** Resolves when the snapshots, reads and listeners' watches under way are answered (quiesce() waits on it). */
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled(this.pending);
  }

  /**
   * Work set going by a listener (`made`, `rewatch`), which nobody awaits: tracked until it ends, so quiesce() waits
   * for it, and a failure is said in the log, never left unhandled.
   */
  background(work: Promise<unknown>): void {
    void this.track(work).catch((error: unknown) => console.error('[kestrel] could not watch a session on another computer', error));
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p)).catch(() => undefined);
    return p;
  }
}
