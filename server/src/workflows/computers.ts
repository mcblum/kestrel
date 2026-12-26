// Keeps the workflows naming the account's computers by id (agent-contract computers/account-computers.ts): one saved
// with a display name, by an older Kestrel or with no account, is moved to the id once the account's list was really
// read, whenever the list or the workflows change (`bookWithComputersById` says how, and why several computers may do it).
import type { AccountComputers } from '@kestrel/agent-contract/computers';
import { bookWithComputersById } from '@kestrel/factories';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';
import type { FieldBook } from '../field-book.ts';

/** Tells `listener` only when what is known of the account's computers changed, from a source that tells of much more. */
export function onComputersChange(computers: () => AccountComputers, onChange: (listener: () => void) => () => void, listener: () => void): () => void {
  const asText = () => JSON.stringify(computers());
  let before = asText();
  return onChange(() => {
    const now = asText();
    if (now === before) return;
    before = now;
    listener();
  });
}

export class WorkflowComputers {
  private readonly runner: Runner<void>;
  private readonly unwatch: (() => void)[];

  constructor(private readonly deps: { workflows: FieldBook; computers(): AccountComputers; onComputers(listener: () => void): () => void; registry: Background | null }) {
    this.runner = new Runner<void>({ name: 'workflow computers', failure: "could not move the workflows' computers to their ids", registry: deps.registry, pass: () => this.pass() });
    this.unwatch = [deps.workflows.onChange(() => this.kick()), deps.onComputers(() => this.kick())];
    this.kick();
  }

  private kick(): void {
    void this.runner.run();
  }

  private async pass(): Promise<void> {
    const account = this.deps.computers();
    if (account.state !== 'read') return;
    await this.deps.workflows.change((book) => ({ book: bookWithComputersById(book, account), answer: undefined }));
  }

  async close(): Promise<void> {
    this.unwatch.forEach((off) => off());
    await this.runner.close();
  }
}
