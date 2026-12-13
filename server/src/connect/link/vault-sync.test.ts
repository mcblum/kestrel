import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileShareStore } from '../../kestrel-vault/store.ts';
import { until } from '../../test-agent.ts';
import { createProject } from '../../project-store.ts';
import { account, closeDesks, laptopWindow } from './two-desks.ts';

const PATH = '/api/connect/vault';
const VALUE = '  vault-private-sentinel:\r\n    - café\n\n';

afterEach(async () => {
  await closeDesks();
  vi.restoreAllMocks();
});

describe('account Vault', () => {
  it('exchanges inventory and values through the ordinary window and authenticated peer routes', async () => {
    const errors = vi.spyOn(console, 'error');
    const { laptop, mini, relay, quiesce } = await account({}, { accountVault: true });
    const source = await laptopWindow(laptop);
    const peer = await laptopWindow(mini);
    const copy = fileShareStore(mini.sharePath!, Buffer.alloc(32, 1));
    const poll = async () => {
      mini.desk.secretSync!.kick();
      await quiesce();
    };

    expect((await source.call('POST', PATH, { local: mini.id(), name: 'Wrong account', project: null, format: 'Text', value: VALUE })).status).toBe(409);
    expect((await source.call('POST', PATH, { local: laptop.id(), name: 'Build credentials', project: 'absent', format: 'YAML', value: VALUE })).status).toBeGreaterThanOrEqual(400);
    expect((await source.call('POST', PATH, { local: laptop.id(), name: 'Build credentials', project: null, format: 'YAML', value: VALUE })).status).toBe(201);
    const { items: [item] } = await source.get(PATH);
    expect(item).toMatchObject({ name: 'Build credentials', project: null, format: 'YAML', revision: 1, access: [laptop.id()] });
    await poll();
    expect((await peer.get(PATH)).items).toMatchObject([item]);
    expect(copy.read()[0]?.value).toBeNull();

    const change = (revision: number, access: string[]) => peer.call('PUT', PATH + '/' + item.id, { local: mini.id(), revision, access });
    expect((await change(1, [mini.id()])).status).toBe(204);
    await poll();
    expect(copy.read()[0]).toMatchObject({ item: { revision: 2, access: [mini.id()] }, value: VALUE });
    expect(readFileSync(mini.sharePath!).includes(Buffer.from(VALUE))).toBe(false);
    expect((await change(1, [laptop.id()])).status).toBeGreaterThanOrEqual(400);
    expect((await change(2, ['untrusted'])).status).toBeGreaterThanOrEqual(400);
    expect(() => laptop.desk.secretSync!.answer('untrusted', { inventory: true })).toThrow('no longer in your Kestrel account');

    let partitioned = true;
    relay.lose((text) => partitioned && JSON.parse(text).to === laptop.id());
    expect((await source.call('PUT', PATH + '/' + item.id, { local: laptop.id(), revision: 2, access: [] })).status).toBe(204);
    expect(laptop.desk.secretSync!.answer(mini.id(), { inventory: true })).toMatchObject([{ revision: 3, access: [] }]);
    expect(laptop.desk.secretSync!.answer(mini.id(), { id: item.id, revision: 3 })).toMatchObject({ value: null });
    await poll();
    expect(copy.read()[0]?.value).toBe(VALUE);
    partitioned = false;
    await poll();
    expect(copy.read()[0]).toMatchObject({ item: { revision: 3, access: [] }, value: null });

    const project = await createProject(laptop.workspace, { name: 'Build' });
    expect((await source.call('POST', PATH, { local: laptop.id(), name: 'Build credentials', project: project.id, format: 'JSON', value: '{"fake":true}' })).status).toBe(201);
    await poll();
    expect((await peer.get(PATH)).items).toEqual(expect.arrayContaining([expect.objectContaining({ project: project.id, format: 'JSON' })]));

    const visible = JSON.stringify([relay.carried, await source.get(PATH), await peer.get(PATH), await mini.workspace.state(), errors.mock.calls]);
    for (const sentinel of ['vault-private-sentinel', Buffer.from(VALUE).toString('base64')]) expect(visible).not.toContain(sentinel);

    expect((await change(3, [mini.id()])).status).toBe(204);
    await poll();
    expect(copy.read().some((record) => record.value === VALUE)).toBe(true);
    expect((await peer.call('POST', '/api/connect/sign-out')).status).toBe(200);
    expect(copy.read()).toEqual([]);
    expect(await peer.get(PATH)).toMatchObject({ local: null, items: [] });
  });

  it('compares one inventory per peer and clears missing or removed replicas', async () => {
    const { laptop, mini, service, quiesce } = await account({}, { accountVault: true });
    const source = laptop.desk.secretSync!;
    const recipient = mini.desk.secretSync!;
    const from = fileShareStore(laptop.sharePath!, Buffer.alloc(32, 1));
    const to = fileShareStore(mini.sharePath!, Buffer.alloc(32, 1));
    const item = await source.create({ name: 'Fixture', project: null, format: 'Text', value: VALUE });
    await source.change(item.id, { revision: 1, access: [mini.id()] });
    const poll = async () => { recipient.kick(); await quiesce(); };
    await poll();
    expect(to.read()[0]?.value).toBe(VALUE);
    const answer = vi.spyOn(source, 'answer');
    await poll();
    expect(answer.mock.calls).toEqual([[mini.id(), { inventory: true }]]);
    from.write([]);
    await poll();
    expect(to.read()).toEqual([]);

    const second = await source.create({ name: 'Fixture two', project: null, format: 'Text', value: VALUE });
    await source.change(second.id, { revision: 1, access: [mini.id()] });
    await poll();
    expect(to.read()[0]?.value).toBe(VALUE);
    service.sockets.find((socket) => socket.deviceId === mini.id() && socket.closedWith === null)!.events.closed(4001, 'removed');
    await until(() => mini.desk.wasRemoved(), 'the recipient was removed');
    await quiesce();
    expect(to.read()).toEqual([]);
  });

  it.each(['sign-out', 'leave', 'removal'] as const)('keeps a damaged protected store intact during %s', async (action) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { laptop, service, quiesce } = await account({}, { accountVault: true });
    const window = await laptopWindow(laptop);
    const path = laptop.sharePath!;
    writeFileSync(path, 'broken protected file');
    expect((await window.call('GET', PATH)).status).toBeGreaterThanOrEqual(400);
    if (action === 'sign-out') {
      expect((await window.call('POST', '/api/connect/sign-out')).status).toBe(200);
      expect(laptop.desk.view().account.state).toBe('signed-out');
    } else if (action === 'leave') {
      expect(await laptop.desk.leaveAccount()).toBe('left');
      expect(laptop.desk.view().account.state).toBe('signed-out');
      expect(laptop.desk.device()).toBeNull();
    } else {
      service.sockets.find((socket) => socket.deviceId === laptop.id() && socket.closedWith === null)!.events.closed(4001, 'removed');
      await quiesce();
      expect(laptop.desk.wasRemoved()).toBe(true);
      expect(laptop.desk.device()).toBeNull();
    }
    expect(errors).toHaveBeenCalledWith('[kestrel] Vault could not clear received copies.');
    expect(readFileSync(path, 'utf8')).toBe('broken protected file');
  });
});
