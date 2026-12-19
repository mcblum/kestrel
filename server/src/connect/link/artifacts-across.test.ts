// Kestrel Artifacts on two desks of one account, through the real Connect module and runtime (two-desks.ts): saved on
// the laptop, listed and opened on the Mac mini, with Storage's lines on both.
import { afterEach, describe, expect, it } from 'vitest';
import { artifactsStorageLines } from '../../shared/artifact-manifest.ts';
import { artifactName, currentVersion } from '@kestrel/agent-contract/shared/artifacts';
import { until } from '../../test-agent.ts';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

describe('artifacts on two desks', () => {
  it('a file saved on one computer is listed and opened on the other', async () => {
    const a = await account({}, { artifacts: true });
    const text = Buffer.from('# Release notes\n\nEverything shipped.\n');
    await a.laptop.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'notes/release.md', bytes: text, by: { kind: 'user' } });
    a.laptop.desk.artifacts!.kick();
    await until(async () => a.service.held.objects.size === 1 && (await a.laptop.runtime.artifacts.syncStates()).size === 1 && ![...(await a.laptop.runtime.artifacts.syncStates()).values()][0]!.pending, 'the laptop sends it');
    a.mini.desk.artifacts!.kick();
    await until(async () => (await a.mini.runtime.artifacts.list()).length === 1, 'the Mac mini lists it');
    const there = (await a.mini.runtime.artifacts.list())[0]!;
    expect(artifactName(there)).toBe('notes/release.md');
    expect((await a.mini.runtime.artifacts.read(there, currentVersion(there)!)).equals(text)).toBe(true);
    const storage = await a.mini.runtime.artifacts.storage();
    expect(storage.read).toBe(true);
    expect(artifactsStorageLines(storage)[1]).toMatch(/^On Kestrel Connect: \d+ B of 1 GB\.$/);
    await a.quiesce();
  });
});
