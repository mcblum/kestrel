// Load-based routing on this computer (Settings → Workflow; worker-nodes.md section 19): the account's switch, the
// loads it chooses by, held in memory by Kestrel Connect and never fetched, and the starts just sent, which no load
// shows yet. The choice for delegated work is made in delegate-elsewhere/route.ts.
import { sanitizeLoadRouting, type LoadRoutingPrefs } from '@kestrel/settings';
import type { Ability } from '@kestrel/agent-contract/computers';
import type { MachineStatus } from '@kestrel/agent-contract/connect';
import type { ElsewherePort } from '../delegate-elsewhere/port.ts';
import { LOAD_ROUTING_KEY } from '../settings/book.ts';
import { memorySettings, type SettingStore } from '../suggestions/prefs.ts';
import { abilitiesHere } from './abilities.ts';
import { START_COUNTS_MS, turnByLoad } from './route.ts';

export interface LoadRoutingOptions {
  settings?: SettingStore;
  /** What this computer can do. */
  can?: () => Promise<Ability[]>;
  port: () => Pick<ElsewherePort, 'here' | 'loads' | 'loadHere'> | null;
  now?: () => number;
}

export class LoadRouting {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly store: SettingStore;
  private readonly port: LoadRoutingOptions['port'];
  private readonly now: () => number;
  private starts: readonly { id: string; at: number }[] = [];
  readonly can: () => Promise<Ability[]>;

  constructor(opts: LoadRoutingOptions) {
    this.store = opts.settings ?? memorySettings();
    this.port = opts.port;
    this.now = opts.now ?? Date.now;
    this.can = opts.can ?? abilitiesHere();
  }

  async prefs(): Promise<LoadRoutingPrefs> {
    const raw = await this.store.getSetting(LOAD_ROUTING_KEY);
    try {
      return sanitizeLoadRouting(raw ? JSON.parse(raw) : null);
    } catch {
      return sanitizeLoadRouting(null); // unreadable: off, and the next write replaces it
    }
  }

  set(on: boolean): Promise<LoadRoutingPrefs> {
    const work = this.writes.then(async () => {
      const updated: LoadRoutingPrefs = { on };
      await this.store.putSetting(LOAD_ROUTING_KEY, JSON.stringify(updated));
      return updated;
    });
    this.writes = work.catch(() => undefined);
    return work;
  }

  /** A computer's last status, this one's included; null when it has sent none. */
  status(id: string): MachineStatus | null {
    const port = this.port();
    if (!port) return null;
    return port.here()?.id === id ? port.loadHere() : (port.loads().get(id) ?? null);
  }

  /** Work was just sent to a computer: its load does not show it yet. */
  sent(id: string): void {
    this.starts = [...this.starts.filter((s) => this.now() - s.at < START_COUNTS_MS), { id, at: this.now() }];
  }

  starting(id: string): number {
    return this.starts.filter((s) => s.id === id && this.now() - s.at < START_COUNTS_MS).length;
  }

  /** The turn of `me` among the computers of a job or workflow, least busy first; null while routing is off. */
  async turn(on: readonly string[], me: string): Promise<number | null> {
    if (on.length < 2 || !on.includes(me) || !(await this.prefs()).on) return null;
    return turnByLoad(on, me, (id) => this.status(id));
  }
}
