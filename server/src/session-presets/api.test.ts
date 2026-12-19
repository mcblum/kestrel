import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { accountSettingStore, ACCOUNT_SETTINGS, SettingsBook } from '../settings/book.ts';
import { travellingSettings, type ProjectNames } from '../shared/account-settings.ts';
import type { Project } from '@kestrel/agent-contract/model';
import { SessionPresets, sessionPresetsRoute } from './api.ts';

const SCOPE = 'account|github.com/acme/app';
const project = (id: string, folders = [{ id: `${id}-f`, path: `/code/${id}`, isGit: true }]): Project => ({ id, name: id, folders } as unknown as Project);

function world(projects: Project[], scopes: Record<string, string>) {
  const db = memoryPersistence();
  const book = new SettingsBook(db);
  const names = async (): Promise<ProjectNames> => ({ scopeOf: (id) => scopes[id] ?? null, idsOf: (s) => Object.keys(scopes).filter((id) => scopes[id] === s) });
  const settings = accountSettingStore(db, book, names);
  return { db, book, presets: new SessionPresets({ settings, names, projects: async () => projects }) };
}

const preset = (over: Record<string, unknown> = {}) => ({ id: 'a', name: 'Kestrel 0.4.0', projectId: 'p1', folderId: null, projectAgent: null, agent: 'claude', model: 'opus', effort: '', fast: false, startBranch: 'feat/0.4.0', pinned: true, tags: ['0.4.0', 'Factories'], ...over });

describe('session presets', () => {
  it('saves a preset into the account book by the project’s scope and reads it back by its id here', async () => {
    const { presets, book } = world([project('p1')], { p1: SCOPE });
    const saved = await presets.put(preset());
    expect(saved).toEqual([preset()]);
    const fields = await book.book();
    expect((fields['session-presets|a']?.[1] as { project: string }).project).toBe(SCOPE);
  });

  it('shows a preset made on another computer under this computer’s project, and keeps those it cannot show', async () => {
    const one = world([project('p1')], { p1: SCOPE });
    await one.presets.put(preset());
    // The same book on a computer whose project has another id and no copy of the other project.
    const other = new SessionPresets({ settings: accountSettingStore(one.db, one.book, async () => ({ scopeOf: (id) => (id === 'q9' ? SCOPE : null), idsOf: (s) => (s === SCOPE ? ['q9'] : []) })), names: async () => ({ scopeOf: (id) => (id === 'q9' ? SCOPE : null), idsOf: (s) => (s === SCOPE ? ['q9'] : []) }), projects: async () => [project('q9')] });
    expect((await other.list()).map((p) => [p.id, p.projectId])).toEqual([['a', 'q9']]);
    const away = new SessionPresets({ settings: accountSettingStore(one.db, one.book, async () => ({ scopeOf: () => null, idsOf: () => [] })), names: async () => ({ scopeOf: (id) => (id === 'z' ? 'account|other' : null), idsOf: (s) => (s === 'account|other' ? ['z'] : []) }), projects: async () => [project('z')] });
    expect(await away.list()).toEqual([]);
    await away.put(preset({ id: 'b', projectId: 'z', name: 'Other' }));
    expect((await one.presets.list()).map((p) => p.id)).toEqual(['a']);
    expect(Object.keys(await one.book.book()).sort()).toEqual(['session-presets|a', 'session-presets|b']);
  });

  it('refuses a preset with a bad branch, no name or an unknown project, and deletes one', async () => {
    const { presets } = world([project('p1')], { p1: SCOPE });
    for (const bad of [preset({ startBranch: 'HEAD' }), preset({ startBranch: 'main~1' }), preset({ name: '  ' }), preset({ projectId: 'nope' }), preset({ tags: ['x'.repeat(41)] })]) {
      expect(await presets.put(bad)).toHaveProperty('error');
    }
    await presets.put(preset());
    expect(await presets.remove('a')).toEqual([]);
  });

  it('never sends a plain folder’s preset or one of a project kept off to the account', async () => {
    const { presets, book } = world([project('p1'), project('plain')], { p1: SCOPE, plain: 'plain' });
    await presets.put(preset());
    await presets.put(preset({ id: 'b', projectId: 'plain' }));
    expect(Object.keys(travellingSettings(ACCOUNT_SETTINGS, await book.book(), new Set()))).toEqual(['session-presets|a']);
    expect(Object.keys(travellingSettings(ACCOUNT_SETTINGS, await book.book(), new Set([SCOPE])))).toEqual([]);
  });

  it('saves an Unscoped preset with no branch, sends it to the account, and shows it on a computer without the project', async () => {
    const one = world([project('p1')], { p1: SCOPE });
    const saved = await one.presets.put(preset({ id: 'u', name: 'Quick question', projectId: null, folderId: 'ignored', startBranch: 'main' }));
    expect(saved).toEqual([preset({ id: 'u', name: 'Quick question', projectId: null, folderId: null, startBranch: '' })]);
    const fields = await one.book.book();
    expect((fields['session-presets|u']?.[1] as { project: unknown }).project).toBeNull();
    expect(Object.keys(travellingSettings(ACCOUNT_SETTINGS, fields, new Set([SCOPE])))).toEqual(['session-presets|u']);
    const bare = new SessionPresets({ settings: accountSettingStore(one.db, one.book, async () => ({ scopeOf: () => null, idsOf: () => [] })), names: async () => ({ scopeOf: () => null, idsOf: () => [] }), projects: async () => [] });
    expect((await bare.list()).map((p) => [p.id, p.projectId])).toEqual([['u', null]]);
  });

  it('refuses an Unscoped preset with a named agent, and a project given as empty text', async () => {
    const { presets } = world([project('p1')], { p1: SCOPE });
    expect(await presets.put(preset({ projectId: null, projectAgent: 'orchestrator' }))).toHaveProperty('error');
    expect(await presets.put(preset({ projectId: '' }))).toHaveProperty('error');
  });

  it('refuses an eleventh preset and still saves changes to one already there', async () => {
    const { presets } = world([project('p1')], { p1: SCOPE });
    for (let i = 0; i < 10; i++) expect(await presets.put(preset({ id: `p${i}`, name: `Preset ${i}` }))).toHaveLength(i + 1);
    expect(await presets.put(preset({ id: 'p10', name: 'One too many' }))).toEqual({ error: 'There are at most 10 session presets. Delete one first.' });
    expect(await presets.put(preset({ id: 'p3', name: 'Renamed' }))).toHaveLength(10);
  });

  it('answers the routes', async () => {
    const { presets } = world([project('p1')], { p1: SCOPE });
    const put = await sessionPresetsRoute(['api', 'session-presets'], 'PUT', async () => ({ preset: preset() }), presets);
    expect(put?.status).toBe(200);
    expect((await sessionPresetsRoute(['api', 'session-presets'], 'PUT', async () => ({ preset: preset({ startBranch: '' }) }), presets))?.status).toBe(400);
    expect(((await sessionPresetsRoute(['api', 'session-presets'], 'GET', async () => ({}), presets))?.body as { presets: unknown[] }).presets).toHaveLength(1);
    expect(((await sessionPresetsRoute(['api', 'session-presets', 'a'], 'DELETE', async () => ({}), presets))?.body as { presets: unknown[] }).presets).toHaveLength(0);
  });
});
