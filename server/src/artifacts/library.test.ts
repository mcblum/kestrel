// The Artifacts page's routes (artifacts/library.ts): the library, Add file, rename, remove and restore, a tab's view.
import { mkdtempSync, realpathSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { artifactName, artifactView, isRemoved, isRunnable, type ArtifactMaker } from '@kestrel/agent-contract/artifacts';
import type { ArtifactLibrary } from '@kestrel/artifacts';
import { artifactsKey } from './key.ts';
import { artifactLibraryRoute, artifactViewOf, type ArtifactLibraryDeps } from './library.ts';
import { ArtifactStore } from './store.ts';

const by: ArtifactMaker = { kind: 'session', session: 's1', agent: 'codex', title: 'Check the release' };

function setup(factoriesOn = true) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-library-')));
  let clock = 1_000;
  const store = new ArtifactStore(memoryPersistence(), dir, artifactsKey(dir, null), () => (clock += 10));
  const deps: ArtifactLibraryDeps = {
    store,
    scopes: async () => [
      { key: 'project:account|example.test/kestrel', kind: 'project', name: 'Kestrel', projectId: 'p1' },
      ...(factoriesOn ? [{ key: 'factory:f1', kind: 'factory' as const, name: 'Release engineering', factoryId: 'f1' }] : []),
      { key: 'account', kind: 'account', name: 'Account' },
    ],
    nameOf: async () => 'Elsewhere',
    heldView: async () => ({ held: false, awaiting: null, usedBy: [] }),
    factoriesOn: () => factoriesOn,
  };
  const view = (record: Parameters<typeof artifactView>[0]) => artifactViewOf(record, deps, 'Kestrel', artifactView);
  const ask = async (method: string, path: string, body: unknown = {}, bytes?: Buffer) => {
    const url = new URL(`http://127.0.0.1${path}`);
    const req = Object.assign(Readable.from(bytes ? [bytes] : []), { headers: { 'content-length': String(bytes?.length ?? 0) } }) as unknown as IncomingMessage;
    return artifactLibraryRoute(url.pathname.split('/').filter(Boolean), method, url, req, async () => body as Record<string, unknown>, deps, view);
  };
  return { store, ask };
}

describe('the Artifacts page routes', () => {
  it('adds the user’s file to a scope, current at once and may be run when asked', async () => {
    const { store, ask } = setup();
    const added = await ask('POST', '/api/artifacts?scope=factory%3Af1&name=publish.sh&runnable=1', {}, Buffer.from('echo publish\n'));
    expect(added).toMatchObject({ status: 201, body: { created: true } });
    const record = (await store.get((added!.body as { id: string }).id))!;
    expect(record.scope).toEqual({ kind: 'factory', factory: 'f1' });
    expect(isRunnable(record)).toBe(true);
    expect(record.versions[0]!.by).toEqual({ kind: 'user' });
    // The next version the user adds under that name is current at once.
    await ask('POST', '/api/artifacts?scope=factory%3Af1&name=publish.sh', {}, Buffer.from('echo two\n'));
    const library = (await ask('GET', '/api/artifacts'))!.body as ArtifactLibrary;
    expect(library.artifacts).toMatchObject([{ name: 'publish.sh', version: 2, by: 'You', runnable: true, scope: { name: 'Release engineering', factoryId: 'f1' } }]);
    expect((await ask('POST', '/api/artifacts?scope=project%3Anowhere&name=a.md', {}, Buffer.from('a')))).toMatchObject({ status: 409 });
    expect((await ask('POST', '/api/artifacts?scope=account&name=bad%5Cname', {}, Buffer.from('a')))).toMatchObject({ status: 409 });
  });

  it('removes and restores several at once, answering which changed, so Undo calls the other with them', async () => {
    const { store, ask } = setup();
    const a = await store.save({ scope: { kind: 'account' }, name: 'a.md', bytes: Buffer.from('a'), by });
    const b = await store.save({ scope: { kind: 'account' }, name: 'b.md', bytes: Buffer.from('b'), by });
    expect(await ask('POST', '/api/artifacts/remove', { ids: [a.record.id, b.record.id, 'nope'] })).toEqual({ status: 200, body: { changed: [a.record.id, b.record.id] } });
    expect(isRemoved((await store.get(a.record.id))!)).toBe(true);
    const library = (await ask('GET', '/api/artifacts'))!.body as ArtifactLibrary;
    expect(library.artifacts.every((r) => r.removedAt !== null)).toBe(true);
    expect(await ask('POST', '/api/artifacts/remove', { ids: [a.record.id] })).toEqual({ status: 200, body: { changed: [] } });
    expect(await ask('POST', '/api/artifacts/restore', { ids: [a.record.id, b.record.id] })).toEqual({ status: 200, body: { changed: [a.record.id, b.record.id] } });
    expect(isRemoved((await store.get(b.record.id))!)).toBe(false);
  });

  it('sets and clears the expiry of several at once (the selection bar), answering which changed and why not', async () => {
    const { store, ask } = setup();
    const a = await store.save({ scope: { kind: 'account' }, name: 'a.md', bytes: Buffer.from('a'), by });
    const b = await store.save({ scope: { kind: 'account' }, name: 'b.md', bytes: Buffer.from('b'), by });
    const c = await store.save({ scope: { kind: 'account' }, name: 'c.md', bytes: Buffer.from('c'), by });
    await store.remove(c.record.id);
    const at = 5_000_000;
    const set = await ask('POST', '/api/artifacts/expire', { ids: [a.record.id, b.record.id, c.record.id], expires: at });
    expect(set).toEqual({ status: 200, body: { changed: [a.record.id, b.record.id], refused: [expect.stringMatching(/Restore it before changing when it expires/)] } });
    const library = (await ask('GET', '/api/artifacts'))!.body as ArtifactLibrary;
    expect(library.artifacts.filter((r) => r.removedAt === null).map((r) => r.expires)).toEqual([at, at]);
    expect((await ask('GET', `/api/artifacts/${a.record.id}/view`))!.body).toMatchObject({ expires: at });
    // Setting what is already set changes nothing; clearing both clears both.
    expect(await ask('POST', '/api/artifacts/expire', { ids: [a.record.id], expires: at })).toEqual({ status: 200, body: { changed: [] } });
    expect(await ask('POST', '/api/artifacts/expire', { ids: [a.record.id, b.record.id], expires: null })).toEqual({ status: 200, body: { changed: [a.record.id, b.record.id] } });
    expect(await ask('POST', '/api/artifacts/expire', { ids: [a.record.id], expires: 'soon' })).toMatchObject({ status: 400 });
    expect(await ask('POST', '/api/artifacts/expire', { ids: [a.record.id], expires: 1 })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/already passed/) } });
  });

  it('previews a version from the copy here only, bounded, with HTML as text and an archive as its icon', async () => {
    const { store, ask } = setup();
    const md = await store.save({ scope: { kind: 'account' }, name: 'notes/week.md', bytes: Buffer.from('# Week 51\n\nAll passed.\n\n' + 'more '.repeat(2000)), by });
    const html = await store.save({ scope: { kind: 'account' }, name: 'page.html', bytes: Buffer.from('<script>alert(1)</script><h1>Hi</h1>'), by });
    const png = await store.save({ scope: { kind: 'account' }, name: 'ridge.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]), by });
    const zip = await store.save({ scope: { kind: 'account' }, name: 'tools.zip', bytes: Buffer.from([0x50, 0x4b, 3, 4, 0]), by });
    const text = (await ask('GET', `/api/artifacts/${md.record.id}/preview/${md.version.id}`))!;
    expect(text.body).toMatchObject({ preview: 'text', markdown: true, text: expect.stringMatching(/^# Week 51/) });
    expect((text.body as { text: string }).text.length).toBeLessThanOrEqual(600);
    expect((await ask('GET', `/api/artifacts/${html.record.id}/preview/${html.version.id}`))!.body).toMatchObject({ preview: 'text', markdown: false, text: expect.stringContaining('<script>') });
    const image = (await ask('GET', `/api/artifacts/${png.record.id}/preview/${png.version.id}`))!;
    expect(image).toMatchObject({ status: 200, type: 'image/png' });
    expect((await ask('GET', `/api/artifacts/${zip.record.id}/preview/${zip.version.id}`))!.body).toEqual({ preview: null });
    const library = (await ask('GET', '/api/artifacts'))!.body as ArtifactLibrary;
    expect(Object.fromEntries(library.artifacts.map((r) => [r.name, r.preview]))).toEqual({ 'notes/week.md': 'text', 'page.html': 'text', 'ridge.png': 'image', 'tools.zip': null });
    // Not on this computer: no thumbnail, and the preview route never fetches it.
    store.dropLocal(md.version);
    expect((await ask('GET', `/api/artifacts/${md.record.id}/preview/${md.version.id}`))!.body).toEqual({ preview: null });
    const after = (await ask('GET', '/api/artifacts'))!.body as ArtifactLibrary;
    expect(after.artifacts.find((r) => r.name === 'notes/week.md')!.preview).toBeNull();
  });

  it('renames, marks may be run, and opens a version for the top strip’s tab', async () => {
    const { store, ask } = setup();
    const a = await store.save({ scope: { kind: 'account' }, name: 'a.md', bytes: Buffer.from('# A\n'), by });
    expect(await ask('POST', `/api/artifacts/${a.record.id}/rename`, { name: 'reports/a.md' })).toEqual({ status: 200, body: { name: 'reports/a.md' } });
    expect(artifactName((await store.get(a.record.id))!)).toBe('reports/a.md');
    expect(await ask('POST', `/api/artifacts/${a.record.id}/rename`, { name: '' })).toMatchObject({ status: 409 });
    await ask('POST', `/api/artifacts/${a.record.id}/runnable`, { runnable: true });
    expect(isRunnable((await store.get(a.record.id))!)).toBe(true);
    expect((await ask('GET', `/api/artifacts/${a.record.id}/view`))!.body).toMatchObject({ name: 'reports/a.md', runnable: true, versions: [{ version: 1 }] });
    const bytes = await ask('GET', `/api/artifacts/${a.record.id}/versions/${a.version.id}`);
    expect(bytes).toMatchObject({ status: 200, type: 'text/markdown' });
    expect(bytes!.bytes!.toString()).toBe('# A\n');
    expect(await ask('GET', '/api/artifacts/missing/view')).toMatchObject({ status: 404 });
  });

  it('refuses a public link with no account, says why on the view, and ends a link kept here', async () => {
    const { store, ask } = setup();
    const added = (await ask('POST', '/api/artifacts?scope=account&name=notes.md', {}, Buffer.from('hello')))!.body as { id: string };
    expect(await ask('POST', `/api/artifacts/${added.id}/link`, { days: 7 })).toEqual({ status: 409, body: { error: 'Sign in to share this file.' } });
    const view = (await ask('GET', `/api/artifacts/${added.id}/view`))!.body as { share: unknown };
    expect(view.share).toEqual({ link: null, blocked: 'Sign in to share this file.' });
    await store.setLink(added.id, { id: 'L'.repeat(22), key: 'k'.repeat(43), until: null });
    expect((await ask('DELETE', `/api/artifacts/${added.id}/link`))!.status).toBe(200);
    expect((await store.get(added.id))!.fields.link?.[1]).toBeNull();
  });

  it('leaves a factory’s artifacts out, and refuses them, while Factories is off', async () => {
    const { store, ask } = setup(false);
    const f = await store.save({ scope: { kind: 'factory', factory: 'f1' }, name: 'smoke.sh', bytes: Buffer.from('echo'), by });
    await store.save({ scope: { kind: 'account' }, name: 'a.md', bytes: Buffer.from('a'), by });
    const library = (await ask('GET', '/api/artifacts'))!.body as ArtifactLibrary;
    expect(library.artifacts.map((r) => r.name)).toEqual(['a.md']);
    expect(library.scopes.map((s) => s.kind)).toEqual(['project', 'account']);
    expect(await ask('GET', `/api/artifacts/${f.record.id}/view`)).toMatchObject({ status: 404 });
    expect(await ask('POST', '/api/artifacts/remove', { ids: [f.record.id] })).toEqual({ status: 200, body: { changed: [] } });
  });
});
