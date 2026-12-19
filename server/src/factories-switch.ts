// "Enable factories" as this server reads it (shared/factories-switch.ts; Factories design, section 15, "Factories behind a
// switch"): the agents' book's field, read through the one rule `factoriesOn`, kept here so the places that must answer at
// once (the tool list a session starts with, a route, the intake's claim) need not wait for the book. Off until the book
// has been read, and off for a book that never had the field.
import type { FieldBook } from './field-book.ts';
import { factoriesOn } from '@kestrel/agent-contract/shared/account-agents';
import { FACTORIES_OFF } from '@kestrel/agent-host/shared/factories-switch';
import { Refused } from '@kestrel/agent-contract/refused';

export class FactoriesSwitch {
  private value = false;
  private readonly listeners = new Set<(on: boolean) => void>();
  private readonly read: Promise<void>;

  constructor(private readonly book: Pick<FieldBook, 'book' | 'onChange'>) {
    book.onChange(() => void this.refresh());
    this.read = this.refresh();
  }

  /** Whether Factories is on for the account, as last read. */
  get on(): boolean {
    return this.value;
  }

  /** Once the book has been read the first time (a test's set-up, the start of a pass that must not miss it). */
  whenRead(): Promise<void> {
    return this.read;
  }

  /** Told when the switch changes, with its new value. */
  onChange(listener: (on: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Refused with where to turn it on, while it is off. */
  require(): void {
    if (!this.value) throw new Refused(FACTORIES_OFF);
  }

  /** Read the book again now (after a change made here, so the next line sees it). */
  async refresh(): Promise<void> {
    const next = factoriesOn(await this.book.book());
    if (next === this.value) return;
    this.value = next;
    for (const listener of this.listeners) listener(next);
  }
}

/** A switch fixed on or off, where there is no book (a test of one part alone). */
export const fixedSwitch = (on: boolean): Pick<FactoriesSwitch, 'on' | 'require' | 'onChange' | 'whenRead'> => ({
  on,
  require: () => {
    if (!on) throw new Refused(FACTORIES_OFF);
  },
  onChange: () => () => undefined,
  whenRead: async () => undefined,
});
