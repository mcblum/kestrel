// Where the always-allowed list is kept: one small named setting in the store, so every persistence
// provider keeps it (shaped like project-edits/prefs.ts). Writes run one after another. The list
// is also held in memory once read, because the Claude adapter asks for it synchronously each time
// a run starts and at each command outside the sandbox.
import { homedir } from 'node:os';
import type { InputAnswer, SandboxAllowAccess } from '@kestrel/agent-contract';
import type { InputCard } from '@kestrel/agent-contract/model';
import { Refused } from '@kestrel/agent-contract/refused';
import { entryId, type FolderAccess, type InactiveEntry, type SandboxAllowEntry, type SandboxAllowView, type SandboxOffer } from '@kestrel/agent-contract/shared/sandbox-allow';
import { memorySettings, type SettingStore } from '../suggestions/prefs.ts';
import { ALWAYS_CHILDREN, INHERIT_UNCONFIRMED } from '@kestrel/agent-host/shared/sandbox-inherit';
import { allowAnswer, chosenEntry, sandboxOffer } from '@kestrel/agent-host/sandbox-allow/offer';
import type { Bounds } from '@kestrel/agent-contract/sandbox-allow/match';
import { commandEntryFromText, folderEntry, staleReason, type FolderContext } from '@kestrel/agent-host/sandbox-allow/validate';

export const SANDBOX_ALLOW_KEY = 'sandbox-allow';

export interface SandboxAllowOptions {
  settings?: SettingStore;
  /** The folders a folder entry must stay clear of, as they stand now. */
  context?: () => Promise<FolderContext>;
}

/** A context with nothing registered, for a list started without one (tests). */
const bareContext = async (): Promise<FolderContext> => ({ home: homedir(), dataDir: '/nonexistent-kestrel-data', projectFolders: [], worktrees: [] });

const isEntry = (v: unknown): v is SandboxAllowEntry => {
  const e = v as Record<string, unknown> | null;
  if (typeof e !== 'object' || e === null) return false;
  if (e.kind === 'command') return Array.isArray(e.words) && e.words.length > 0 && e.words.every((w) => typeof w === 'string');
  return e.kind === 'folder' && typeof e.path === 'string' && (e.access === 'read' || e.access === 'read-write');
};

/** A stored list made safe: anything malformed is dropped. */
export function sanitizeEntries(raw: unknown): SandboxAllowEntry[] {
  const list = (raw as { entries?: unknown } | null)?.entries;
  return Array.isArray(list) ? list.filter(isEntry) : [];
}

/** The stored switch for sessions started by another session (issue 74): defaults on unless explicitly stored as false. */
const sanitizeInherit = (raw: unknown): boolean => (raw as { inherit?: unknown } | null)?.inherit !== false;

/** The stored switch that turns the sandbox off: on only when explicitly stored as true. */
const sanitizeOff = (raw: unknown): boolean => (raw as { sandboxOff?: unknown } | null)?.sandboxOff === true;

/** The list with `entry` in it: a folder already there takes the new access; a duplicate changes nothing. */
const withEntry = (list: readonly SandboxAllowEntry[], entry: SandboxAllowEntry): SandboxAllowEntry[] => [...list.filter((e) => entryId(e) !== entryId(entry)), entry];

/** The stored list split into what applies and what the rules now refuse (validate.ts `staleReason`). */
export function splitStored(stored: readonly SandboxAllowEntry[]): { applied: SandboxAllowEntry[]; inactive: InactiveEntry[] } {
  const judged = stored.map((entry) => ({ entry, reason: staleReason(entry) }));
  return {
    applied: judged.flatMap((j) => (j.reason === null ? [j.entry] : [])),
    inactive: judged.flatMap((j) => (j.reason === null ? [] : [{ entry: j.entry, reason: j.reason }])),
  };
}

interface Held {
  stored: readonly SandboxAllowEntry[];
  applied: readonly SandboxAllowEntry[];
  inactive: readonly InactiveEntry[];
  inherit: boolean;
  off: boolean;
}

const holding = (stored: readonly SandboxAllowEntry[], inherit: boolean, off: boolean): Held => ({ stored, ...splitStored(stored), inherit, off });

export class SandboxAllowList {
  private writes: Promise<unknown> = Promise.resolve();
  /** Everything stored, and the part of it in effect. */
  private held: Held | null = null;
  private readonly store: SettingStore;
  private readonly context: () => Promise<FolderContext>;

  constructor(opts: SandboxAllowOptions = {}) {
    this.store = opts.settings ?? memorySettings();
    this.context = opts.context ?? bareContext;
  }

  /** Everything stored, applied or not, read once. */
  private async load(): Promise<Held> {
    if (this.held) return this.held;
    const raw = await this.store.getSetting(SANDBOX_ALLOW_KEY);
    let parsed: unknown = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null; // unreadable: empty, and the next write replaces it
    }
    this.held = this.held ?? holding(sanitizeEntries(parsed), sanitizeInherit(parsed), sanitizeOff(parsed));
    return this.held;
  }

  /** The entries in effect. */
  async entries(): Promise<SandboxAllowEntry[]> {
    return [...(await this.load()).applied];
  }

  /** What Settings shows: the entries in effect, and stored ones the rules now refuse, with the reason. */
  async view(): Promise<SandboxAllowView> {
    const held = await this.load();
    return { entries: [...held.applied], ...(held.inactive.length ? { inactive: [...held.inactive] } : {}), inherit: held.inherit, sandboxOff: held.off };
  }

  /** The entries in effect as last read or written; empty before the first read. */
  current(): readonly SandboxAllowEntry[] {
    return this.held?.applied ?? [];
  }

  /** Whether sessions started by another session inherit their starter's freedom to leave the sandbox, as last read or written; defaults on before the first read. */
  inherits(): boolean {
    return this.held?.inherit ?? true;
  }

  /** Whether the user turned Kestrel's sandbox off for sessions started by another session, as last read or written; off before the first read. */
  sandboxOff(): boolean {
    return this.held?.off ?? false;
  }

  private write(change: (list: readonly SandboxAllowEntry[]) => SandboxAllowEntry[], switches: { inherit?: boolean; off?: boolean } = {}): Promise<SandboxAllowView> {
    const work = this.writes.then(async () => {
      const held = await this.load();
      const next = change(held.stored);
      const on = switches.inherit ?? held.inherit;
      const off = switches.off ?? held.off;
      await this.store.putSetting(SANDBOX_ALLOW_KEY, JSON.stringify({ entries: next, inherit: on, sandboxOff: off }));
      this.held = holding(next, on, off);
      return this.view();
    });
    this.writes = work.catch(() => undefined);
    return work;
  }

  /** The switch for sessions started by another session (issue 74): from Settings, or the sandbox card's choice. */
  setInherit(on: boolean): Promise<SandboxAllowView> {
    return this.write((list) => [...list], { inherit: on });
  }

  /** The switch that turns the sandbox off for sessions started by another session: only from Settings, never a card or a tool. */
  setSandboxOff(off: boolean): Promise<SandboxAllowView> {
    return this.write((list) => [...list], { off });
  }

  add(entry: SandboxAllowEntry): Promise<SandboxAllowView> {
    return this.write((list) => withEntry(list, entry));
  }

  /** From Settings: a command as typed, checked. */
  addCommand(text: string): Promise<SandboxAllowView> {
    return this.add(commandEntryFromText(text));
  }

  /** From Settings: a folder as typed, resolved and checked. */
  async addFolder(path: string, access: FolderAccess | unknown): Promise<SandboxAllowView> {
    return this.add(folderEntry(path, access, await this.context()));
  }

  /** Removes an entry, in effect or not. */
  async remove(id: string): Promise<SandboxAllowView> {
    if (!(await this.load()).stored.some((e) => entryId(e) === id)) throw new Refused('That entry is not on the always-allowed list any more.');
    return this.write((list) => list.filter((e) => entryId(e) !== id));
  }

  /**
   * The answer to pass to the agent for a card the user answered. An "Always allow" choice adds the
   * card's own offer to the list first (refused, with the reason, if it no longer passes), then allows.
   */
  async answerCard(card: InputCard | undefined, answer: InputAnswer): Promise<InputAnswer> {
    // "Always allow for sessions started by another session": only from a card that offered it (the adapter put it
    // there for a child whose starter would not be asked), and only when the answer says the person confirmed it where
    // they answered: a fact the server requires, so no client turns the switch on unasked.
    if (answer.optionId === ALWAYS_CHILDREN) {
      if (!card?.options.some((o) => o.id === ALWAYS_CHILDREN)) throw new Refused('This card does not offer to allow commands outside the sandbox for sessions started by another session.');
      if (answer.confirmed !== true) throw new Refused(INHERIT_UNCONFIRMED);
      await this.setInherit(true);
      return allowAnswer(answer);
    }
    const entry = chosenEntry(card?.sandboxOffer, answer.optionId, await this.context());
    if (!entry) return answer;
    await this.add(entry);
    return allowAnswer(answer);
  }

  /** What a session's agent is handed: the list as it stands at each use, and the card's offer. */
  access(): SandboxAllowAccess {
    return {
      entries: () => this.current(),
      offer: async (command: string, bounds: Bounds): Promise<SandboxOffer> => sandboxOffer(command, bounds, await this.context()),
    };
  }
}
