// Kestrel Artifacts' QA pass on two desks of one account (step 6), through the real Connect module and runtime
// (two-desks.ts): a version opened again after a device is removed and the account key rotated, what is kept off never
// leaving, a removal reaching the other computer, and a version saved on one computer dropped on the other for room and
// downloaded again when opened.
import { afterEach, describe, expect, it } from 'vitest';
import { artifactName, currentVersion, isRemoved, keptVersions } from '@kestrel/agent-contract/artifacts';
import { ARTIFACT_LABELS } from '@kestrel/artifacts';
import { until } from '../../test-agent.ts';
import { tagOf } from '../account-key.ts';
import { account, closeDesks, type Desk } from './two-desks.ts';

afterEach(closeDesks);

/** The service's artifact records: those in the artifacts list. */
const artifactRecords = (a: Awaited<ReturnType<typeof account>>) => {
  const list = tagOf(a.laptop.desk.keys.ready()!.idKey, ARTIFACT_LABELS.list);
  return [...a.service.held.records.values()].filter((r) => r.list === list);
};

/** Runs a desk's artifacts sync now and waits until its upload is done. */
async function sent(desk: Desk, ids: number) {
  desk.desk.artifacts!.kick();
  await until(async () => {
    const states = [...(await desk.runtime.artifacts.syncStates()).values()];
    return states.length === ids && states.every((s) => !s.pending);
  }, 'the artifacts are sent');
}

describe('Kestrel Artifacts on two desks (QA)', () => {
  it('opens a version again after a device is removed: the record is re-sealed, the pieces are not touched', async () => {
    const a = await account({}, { artifacts: true });
    const text = Buffer.from('# Before the rotation\n');
    const saved = await a.laptop.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'notes/rotation.md', bytes: text, by: { kind: 'user' } });
    await sent(a.laptop, 1);
    const pieces = new Map([...a.service.held.objects].map(([id, o]) => [id, Buffer.from(o.bytes)]));
    expect(pieces.size).toBe(1);
    const generation = a.service.held.generation!;

    await a.laptop.desk.removeDevice(a.mini.id());
    await until(() => a.service.held.generation === generation + 1, 'the account key is rotated');
    await until(() => artifactRecords(a).length === 1 && artifactRecords(a).every((r) => r.generation === generation + 1), 'the artifact record is re-sealed');
    // Still in its list (a re-seal that dropped `list` would read as a deletion everywhere), and every piece as it was.
    expect(new Map([...a.service.held.objects].map(([id, o]) => [id, Buffer.from(o.bytes)]))).toEqual(pieces);

    // The laptop forgets everything it had and reads the account from the start, under the new key only: it opens it.
    await a.laptop.runtime.artifacts.forget(saved.record.id);
    await a.laptop.settings.putSetting(`artifacts-feed|${tagOf(a.laptop.desk.keys.ready()!.idKey, ARTIFACT_LABELS.list)}`, 'null');
    a.laptop.desk.artifacts!.kick();
    await until(async () => (await a.laptop.runtime.artifacts.list()).length === 1, 'the laptop reads it back');
    const back = (await a.laptop.runtime.artifacts.list())[0]!;
    expect(a.laptop.runtime.artifacts.hasBytes(currentVersion(back)!)).toBe(true);
    expect((await a.laptop.runtime.artifacts.read(back, currentVersion(back)!)).equals(text)).toBe(true);
    await a.quiesce();
  });

  it('leaves the record as it is after a device is removed while the service may use a version twice, and re-seals it once the service has changed', async () => {
    const a = await account({}, { artifacts: true });
    a.service.held.versionsNeverReused = false;
    await a.laptop.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'waits.md', bytes: Buffer.from('# Waits\n'), by: { kind: 'user' } });
    await sent(a.laptop, 1);
    const before = artifactRecords(a);
    const generation = a.service.held.generation!;
    await a.laptop.desk.removeDevice(a.mini.id());
    await until(() => a.service.held.generation === generation + 1, 'the account key is rotated');
    expect((await a.laptop.desk.keys.reseal()).left).toBe('some');
    expect(artifactRecords(a)).toEqual(before);
    expect(a.service.held.previous).toHaveLength(1);

    // This app has read the service's config long ago: it asks again.
    a.service.held.versionsNeverReused = true;
    expect((await a.laptop.desk.keys.reseal()).left).toBe('none');
    expect(artifactRecords(a).every((r) => r.generation === generation + 1)).toBe(true);
    expect(a.service.held.previous).toEqual([]);
  });

  it('never sends what is kept off, and a removal reaches the other computer', async () => {
    const a = await account({}, { artifacts: true });
    await a.laptop.desk.setHeld({ keptOff: ['none'] });
    await a.laptop.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'private.md', bytes: Buffer.from('# Private\n'), by: { kind: 'user' } });
    a.laptop.desk.artifacts!.kick();
    await a.quiesce();
    a.laptop.desk.artifacts!.kick();
    await a.quiesce();
    expect(a.service.held.objects.size).toBe(0);
    expect(artifactRecords(a)).toHaveLength(0);
    const view = (await a.laptop.runtime.artifacts.list())[0]!;
    expect(await a.laptop.runtime.artifacts.place(view)).toMatchObject({ keptOff: 'Sessions with no project are kept off Kestrel Connect' });

    await a.laptop.desk.setHeld({ keptOff: [] });
    await sent(a.laptop, 1);
    a.mini.desk.artifacts!.kick();
    await until(async () => (await a.mini.runtime.artifacts.list()).length === 1, 'the Mac mini lists it once it is no longer kept off');
    await a.laptop.runtime.artifacts.remove(view.id);
    await sent(a.laptop, 1);
    a.mini.desk.artifacts!.kick();
    await until(async () => isRemoved((await a.mini.runtime.artifacts.get(view.id))!), 'the Mac mini sees it removed');
    await a.quiesce();
  });

  it('drops for room on the other computer only what it can fetch again, and downloads it when opened', async () => {
    const a = await account({}, { artifacts: true });
    const big = Buffer.alloc(2 * 1024 * 1024, 7);
    await a.laptop.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'export.bin', bytes: big, by: { kind: 'user' } });
    await sent(a.laptop, 1);
    a.mini.desk.artifacts!.kick();
    await until(async () => (await a.mini.runtime.artifacts.list()).length === 1, 'the Mac mini lists it');
    const there = (await a.mini.runtime.artifacts.list())[0]!;
    expect(artifactName(there)).toBe('export.bin');
    // Opened once on the Mac mini, so its pieces are there.
    expect((await a.mini.runtime.artifacts.read(there, currentVersion(there)!)).equals(big)).toBe(true);
    // The laptop saved it and only it: the laptop's dry run lists it, the Mac mini drops it.
    expect(await a.mini.runtime.artifacts.dropFetchable({ enough: () => false, dryRun: true })).toMatchObject({ versions: 1 });
    expect(await a.mini.runtime.artifacts.dropFetchable({ enough: () => false })).toMatchObject({ versions: 1 });
    expect(a.mini.runtime.artifacts.hasBytes(currentVersion(there)!)).toBe(false);
    expect((await a.mini.runtime.artifacts.read(there, currentVersion(there)!)).equals(big)).toBe(true);
    expect(keptVersions(there)).toHaveLength(1);
    await a.quiesce();
  });
});
