// A save never puts nothing in the place of a value that works (docs/designs/mcp-servers.md, section 18.8): refused where
// it is made, and kept safe where one arrives that an older Kestrel made.
import { describe, expect, it } from 'vitest';
import type { McpServerDef } from '@kestrel/agent-contract/connect';
import { memoryPersistence } from '../persistence/memory.ts';
import { memorySecrets } from './secrets.ts';
import { McpServerStore } from './store.ts';

const files = { name: 'files', kind: 'stdio', command: 'node', args: ['files.mjs'], projectId: null };
const env = (row: object) => ({ ...files, env: [{ key: 'TOKEN', ...row }] });
const VALUE = 'fixture-value-one';
const make = () => { const secrets = memorySecrets(); return { secrets, store: new McpServerStore(memoryPersistence(), secrets) }; };
const envOf = async (store: McpServerStore) => ((await store.forSession({ loadSettings: true, mcpServers: ['files'] }, null, [], null)).mcpServers.files as { env?: Record<string, string> }).env;

/** The definition another computer saved, arriving through the account. */
async function arrive(store: McpServerStore, change: (def: McpServerDef) => McpServerDef): Promise<void> {
  const { book } = store.synced();
  const read = await book.book();
  const field = Object.keys(read).find((key) => key.endsWith('|def'))!;
  const [at, def] = read[field]!;
  await book.saveBook({ ...read, [field]: [at + 1000, change(def as unknown as McpServerDef)] } as never, read);
}
const row = (value: object) => (def: McpServerDef): McpServerDef => ({ ...def, env: [{ key: 'TOKEN', ...value }] as McpServerDef['env'] });

describe('a save that would replace a value with nothing', () => {
  it('is refused both ways and changes nothing; a value given, cleared or taken out on purpose is saved', async () => {
    const { store, secrets } = make();
    await store.save(null, env({ secret: true, value: VALUE }));
    await expect(store.save('files', env({ secret: false, value: '' }))).rejects.toThrow(/leave TOKEN with no value on This computer/);
    await expect(store.save('files', env({ secret: true, plain: true }))).rejects.toThrow(/leave TOKEN with no value/);
    expect(await envOf(store)).toEqual({ TOKEN: VALUE });
    expect(await secrets.read()).toEqual({ files: { 'env:TOKEN': VALUE } });
    await store.save('files', env({ secret: false, value: 'eu' }));
    await expect(store.save('files', env({ secret: true }))).rejects.toThrow(/leave TOKEN with no value/);
    expect(await envOf(store)).toEqual({ TOKEN: 'eu' });
    // Cleared in place, and so with nothing left to lose.
    await store.save('files', env({ secret: false, value: '' }));
    await store.save('files', env({ secret: true, value: VALUE }));
    await store.save('files', env({ secret: false, value: '', clear: true }));
    expect(await secrets.read()).toEqual({ files: {} });
    await store.save('files', { ...files, env: [] });
  });

  it('is refused when an older Kestrel elsewhere sends it, and not for a value this computer does not have', async () => {
    const { store } = make();
    await store.save(null, env({ secret: false, value: 'eu' }));
    await expect(store.saveHere('files', env({ secret: true }))).rejects.toThrow(/leave TOKEN with no value/);
    expect(await envOf(store)).toEqual({ TOKEN: 'eu' });
    await store.saveHere('files', env({ secret: true, value: VALUE }));
    await expect(store.saveHere('files', env({ secret: false, value: '' }))).rejects.toThrow(/leave TOKEN with no value/);
    await store.saveHere('files', env({ secret: true, clear: true }));
    await store.saveHere('files', env({ secret: false, value: '' }));
  });
});

describe('a definition an older Kestrel saved that blanks a value', () => {
  it.each([['shared text', { secret: false, value: '' }], ['each computer’s own text', { secret: true, plain: true }]])('to %s, keeps this computer’s own and uses it again once it is changed back', async (_what, blank) => {
    const { store, secrets } = make();
    await store.save(null, env({ secret: true, value: VALUE }));
    await arrive(store, row(blank));
    await store.sweep();
    expect(await envOf(store)).toBeUndefined();
    expect(await secrets.read()).toEqual({ files: { 'env:TOKEN': VALUE } });
    await arrive(store, row({ secret: true }));
    await store.sweep();
    expect(await envOf(store)).toEqual({ TOKEN: VALUE });
  });

  it('goes for good when it is cleared, replaced or taken out there', async () => {
    const ends: ((store: McpServerStore) => Promise<unknown>)[] = [
      async (store) => { const { id, key } = (await store.askable(store.me()))[0]!; return store.setOwnValue(id, key, 'TOKEN', null); },
      async (store) => { const { id, key } = (await store.askable(store.me()))[0]!; return store.setOwnValue(id, key, 'TOKEN', 'words'); },
      (store) => arrive(store, (def) => ({ ...def, env: [] })),
      (store) => arrive(store, row({ secret: false, value: 'eu' })),
    ];
    for (const end of ends) {
      const { store, secrets } = make();
      await store.save(null, env({ secret: true, value: VALUE }));
      await arrive(store, row({ secret: true, plain: true }));
      await end(store);
      await store.sweep();
      expect(JSON.stringify(await secrets.read())).not.toContain(VALUE);
    }
  });

  it('from shared text to each computer’s own, keeps the text as this computer’s own', async () => {
    const { store } = make();
    await store.save(null, env({ secret: false, value: 'eu' }));
    await arrive(store, row({ secret: true }));
    expect(await envOf(store)).toEqual({ TOKEN: 'eu' });
    // Still so when it is read again, and it can be cleared.
    await store.sweep();
    expect(await envOf(store)).toEqual({ TOKEN: 'eu' });
    const { id, key } = (await store.askable(store.me()))[0]!;
    await store.setOwnValue(id, key, 'TOKEN', null);
    await store.sweep();
    expect(await envOf(store)).toBeUndefined();
  });

  it('gives the text to no other program or address than it was for, and never over a value kept here', async () => {
    const moved = make();
    await moved.store.save(null, env({ secret: false, value: 'eu' }));
    await arrive(moved.store, (def) => ({ ...row({ secret: true })(def), command: 'deno' }));
    expect(await envOf(moved.store)).toBeUndefined();
    const { store, secrets } = make();
    await store.save(null, { ...files, env: [{ key: 'REGION', secret: false, value: 'eu' }, { key: 'TOKEN', secret: true, value: VALUE }] });
    await arrive(store, (def) => ({ ...def, env: [{ key: 'REGION', secret: true }, { key: 'TOKEN', secret: true }] }));
    expect(await secrets.read()).toEqual({ files: { 'env:TOKEN': VALUE } });
  });
});
