// What a pass of book-sync.ts tells its part: whether the account was read in it. A part that replaces what another
// computer may have changed (the Artifacts folders' removals, folder-book.ts) does so only then.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Machine } from '@kestrel/agent-contract/computers';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import { withFolder, type ArtifactFolderBook, type FolderExchange } from '../../artifacts/folder-book.ts';
import type { ReadyKey } from './account-keys.ts';
import { artifactFoldersPart } from './artifact-folders-sync.ts';
import { BookSync, type BookPart } from './book-sync.ts';
import type { HeldApi } from './held-api.ts';

const HOUR = 60 * 60 * 1000;

describe('a pass of a book', () => {
  it('tells its part whether the account was read: a change made here only sends', async () => {
    const book: Fields = { note: [1, 'kept'] };
    const seen: boolean[] = [];
    const part: BookPart<null> = {
      name: 'test-book-sync', what: 'the test book', list: 'test', label: (id) => `test|${id}`, kind: 'test',
      book: { book: async () => book, saveBook: async () => {}, onOwnChange: () => () => {} },
      context: async () => null,
      outgoing: (fields) => fields,
      incoming: (fields) => fields,
      kept: (fields, _known, _context, _now, read) => {
        seen.push(read);
        return fields;
      },
      sessions: async () => new Set(),
    };
    const api = { changes: async () => ({ changes: [], next: 1 }), readRecords: async () => [], putValue: async () => {} } as unknown as HeldApi;
    const key: ReadyKey = { generation: 1, adk: Buffer.alloc(32, 1), idKey: Buffer.alloc(32, 2) };
    const sync = new BookSync(part, {
      api: () => api, key: () => key, keyFor: () => key.adk,
      desk: () => ({ id: 'desk-1', name: 'Laptop' }) as Machine,
      machines: () => [], keptOff: () => [], headsRead: () => false,
    });
    await sync.run(true);
    await sync.run(false);
    await sync.close();
    expect(seen).toEqual([true, false]);
  });

  it('the Artifacts folders fold their removals only in a pass that read the account', () => {
    const made = withFolder({}, { scope: { kind: 'account' }, path: 'Plans' }, 10);
    const line = Object.keys(made).find((field) => field.startsWith('w|'))!;
    const book: Fields = {
      ...Object.fromEntries(Object.entries(made).map(([field, [at, value]]) => [field, [at, field === line ? value : { ...(value as object), sent: true }]] as const)),
      ...Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`f|${line.slice(2)}.0.${randomUUID()}`, [20 + i / 1_000, { scope: 'account', path: `Later ${i}`, kept: false, own: true, sent: true }]] as const)),
    };
    const part = artifactFoldersPart({ book: {} as ArtifactFolderBook, account: () => null, keptOff: async () => false });
    const context: FolderExchange = { book, shared: new Set(['account']), keptOff: new Set() };
    const below = (fields: Fields) => (fields[line]![1] as { below: number }).below;
    expect(below(part.kept(book, null, context, 2 * HOUR, false))).toBe(0);
    expect(below(part.kept(book, null, context, 2 * HOUR, true))).toBe(1);
  });
});
