// The artifacts demo scene (artifacts/demo-seed.ts): every sample saves, in folders, with expiry dates in the future.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { artifactName, isRemoved } from '@kestrel/agent-contract/artifacts';
import { memoryPersistence } from '../persistence/memory.ts';
import { artifactsKey } from './key.ts';
import { ArtifactStore } from './store.ts';
import { seedDemoArtifacts } from './demo-seed.ts';

describe('the artifacts demo scene', () => {
  it('saves its samples in folders across the account and projects, some expiring', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-seed-artifacts-')));
    const now = Date.now();
    const store = new ArtifactStore(memoryPersistence(), dir, artifactsKey(dir, null), () => now);
    const saved = await seedDemoArtifacts(store, (id) => `local:${id}`, now);
    const records = await store.list();
    expect(records).toHaveLength(saved);
    // A few are removed, one inside a folder, so Removed shows the same folders.
    expect(records.filter(isRemoved).map(artifactName)).toContain('Findings/Provider compatibility - superseded draft.md');
    const names = records.map(artifactName);
    expect(names.filter((n) => n.startsWith('Findings/December/'))).toHaveLength(4);
    expect(new Set(records.map((r) => r.scope.kind))).toEqual(new Set(['project', 'account']));
    // A project's artifacts carry the id the caller resolved, so the library can name the project.
    expect(new Set(records.flatMap((r) => (r.scope.kind === 'project' ? [r.scope.project] : [])))).toEqual(new Set(['local:platform', 'local:bellbird']));
    const expiring = records.map((r) => r.fields.expires?.[1]).filter((e): e is number => typeof e === 'number');
    expect(expiring.length).toBeGreaterThan(0);
    for (const at of expiring) expect(at).toBeGreaterThan(now);
  });
});
