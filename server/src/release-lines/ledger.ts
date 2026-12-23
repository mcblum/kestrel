// The backports this computer has started (release-lines-plan.md, B.2 "Idempotency"): one entry per key
// (`backport|<projectId>|<host>#<number>|<lineBranch>`), written through the settings table of the Persistence facade
// before anything else happens, so a repeated click, tool call or retried remote call finds it and answers with the
// same session or request, and a restart carries on where it stopped. Kept on the computer that holds the project:
// the work it points at (a worktree, a session) is here.
import type { BackportState } from '@kestrel/agent-contract/projects';
import type { SettingStore } from '../suggestions/prefs.ts';

export const BACKPORT_LEDGER_KEY = 'release-lines.backports';

/** Where a backport stands. `starting`: the key is taken, nothing made yet. `picking`: its session exists, the pick runs. */
export type LedgerState = 'starting' | 'picking' | BackportState;

export interface LedgerEntry {
  key: string;
  projectId: string;
  line: string;
  /** The source request, for the title and the brief. */
  request: { host: 'github' | 'gitlab'; number: number; title: string; url: string };
  /** The commits picked, oldest first, and `-m 1` for a merge commit. */
  commits: string[];
  mainline: 1 | null;
  state: LedgerState;
  sessionId: string | null;
  branch: string | null;
  requestUrl: string | null;
  requestNumber: number | null;
  /** The PR workflow was started: never started again, so a workflow the person cancelled stays cancelled. */
  workflowStarted?: boolean;
  /** The line's commit the session was cut from and the checks read. */
  lineHead?: string;
  /** Why a `failed` backport stopped. */
  reason?: string;
  /** What the host last said of its request, kept so a restart or an empty PR store still knows (activity). */
  requestState?: 'open' | 'merged' | 'closed';
  /** A second commit with the line's next patch version (B.10, 6). */
  bump: 'none' | 'patch';
  /** The device of the account that asked, null for this computer. */
  askedBy: string | null;
  at: number;
}

type Entries = Readonly<Record<string, LedgerEntry>>;

const isEntry = (value: unknown): value is LedgerEntry => typeof value === 'object' && value !== null && typeof (value as LedgerEntry).key === 'string' && typeof (value as LedgerEntry).state === 'string';

export class BackportLedger {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: SettingStore) {}

  async all(): Promise<Entries> {
    const raw = await this.store.getSetting(BACKPORT_LEDGER_KEY);
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) return {};
      return Object.fromEntries(Object.entries(parsed).filter(([key, entry]) => isEntry(entry) && entry.key === key)) as Entries;
    } catch {
      return {};
    }
  }

  async get(key: string): Promise<LedgerEntry | null> {
    return (await this.all())[key] ?? null;
  }

  /** Takes the key when it is free and answers the new entry; answers the entry that holds it otherwise. */
  claim(entry: LedgerEntry): Promise<{ entry: LedgerEntry; taken: boolean }> {
    return this.write<{ entry: LedgerEntry; taken: boolean }>(async (all) => {
      const held = all[entry.key];
      if (held) return { all, answer: { entry: held, taken: false } };
      return { all: { ...all, [entry.key]: entry }, answer: { entry, taken: true } };
    });
  }

  /**
   * Changes an entry (absent: nothing) and answers it as changed. `onlyFor`: only while the entry is still that
   * attempt (its session), so an observation made of an earlier attempt never lands on a retry under the same key.
   */
  update(key: string, change: Partial<Omit<LedgerEntry, 'key'>>, onlyFor?: { sessionId: string | null }): Promise<LedgerEntry | null> {
    return this.write(async (all) => {
      const held = all[key];
      if (!held || (onlyFor && held.sessionId !== onlyFor.sessionId)) return { all, answer: null };
      const next = { ...held, ...change };
      return { all: { ...all, [key]: next }, answer: next };
    });
  }

  /** Lets the key go: a refused backport may be asked again. */
  release(key: string): Promise<void> {
    return this.write(async (all) => {
      const { [key]: _gone, ...rest } = all;
      return { all: rest, answer: undefined };
    });
  }

  private write<T>(work: (all: Entries) => Promise<{ all: Entries; answer: T }>): Promise<T> {
    const next = this.writes.then(async () => {
      const before = await this.all();
      const { all, answer } = await work(before);
      if (all !== before) await this.store.putSetting(BACKPORT_LEDGER_KEY, JSON.stringify(all));
      return answer;
    });
    this.writes = next.catch(() => undefined);
    return next;
  }
}
