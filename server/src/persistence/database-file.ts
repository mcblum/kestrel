// The one descriptor of a database file that this process opens itself, for the checkpoint thread to sync.
//
// On Linux and macOS closing any descriptor of a file drops every lock the process has on it, those of SQLite's
// connections too, which go on believing they hold them. So all stores of one file share a descriptor, and it is closed
// when the last of them has closed its connections.
import { closeSync, openSync, statSync } from 'node:fs';

interface Shared { fd: number | null; stores: number }
const files = new Map<string, Shared>();

export class DatabaseFile {
  private readonly key: string;
  private readonly shared: Shared;
  private released = false;

  /** Taken while the store's connection is open, so another store of the file cannot close the descriptor under it. */
  constructor(private readonly path: string) {
    // By what the file is, not its name; and by asking for it, since opening it to find out would mean closing it again.
    const { dev, ino } = statSync(path, { bigint: true });
    this.key = `${dev}:${ino}`;
    this.shared = files.get(this.key) ?? { fd: null, stores: 0 };
    this.shared.stores++;
    files.set(this.key, this.shared);
  }

  get fd(): number {
    return (this.shared.fd ??= openSync(this.path, 'r+'));
  }

  /** Called once every connection of the store is closed. */
  release(): void {
    if (this.released) return;
    this.released = true;
    if (--this.shared.stores > 0) return;
    files.delete(this.key);
    if (this.shared.fd !== null) closeSync(this.shared.fd);
  }
}
