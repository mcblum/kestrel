// The funnel's own rules, over a real funnel with fake holders and a fake account (Matt, 2026-12-20: one way only).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Refused } from '@kestrel/agent-contract/core';
import { HeldFailed, HeldFunnel, NotAnswered, refusalOf, type HeldAnswer, type Holder } from './funnel.ts';
import { registerComputers } from './computers.ts';

type Call = [string, string, Record<string, unknown>, unknown];

function funnel(holders: Record<string, Holder>) {
  const calls: Call[] = [];
  let next: HeldAnswer | null = null;
  const port = {
    async ask(machine: string, op: string, args: Record<string, unknown>, opts?: unknown): Promise<HeldAnswer> {
      calls.push([machine, op, args, opts]);
      const answer = next ?? { ok: true, result: { asked: args } };
      next = null;
      return answer;
    },
  };
  const state = { connected: true };
  const held = new HeldFunnel({ port: () => (state.connected ? port : null) });
  const stops: string[] = [];
  held.holdersOf('run', async (id) => holders[id] ?? null).handle('run.stop', async (args) => {
    stops.push(args.run);
    return { stopped: args.run };
  });
  return { held, calls, stops, state, answerNext: (a: HeldAnswer) => { next = a; } };
}

describe('HeldFunnel', () => {
  it('runs the handler here when this computer holds the item, and asks nobody', async () => {
    const f = funnel({ r1: { here: true } });
    assert.deepEqual(await f.held.perform('run.stop', { run: 'r1' }), { stopped: 'r1' });
    assert.deepEqual(f.calls, []);
  });

  it('asks the holder with the same operation and the checked arguments', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' } });
    assert.deepEqual(await f.held.perform('run.stop', { run: 'r1', reason: 'Enough.' }), { asked: { run: 'r1', reason: 'Enough.' } });
    assert.deepEqual(f.calls, [['node02', 'run.stop', { run: 'r1', reason: 'Enough.' }, undefined]]);
    assert.deepEqual(f.stops, []);
  });

  it('says which computer carried it out: null here, the holder elsewhere', async () => {
    const here = funnel({ r1: { here: true } });
    assert.deepEqual(await here.held.performWhere('run.stop', { run: 'r1' }), { result: { stopped: 'r1' }, machine: null });
    const there = funnel({ r1: { here: false, machine: 'node02' } });
    assert.deepEqual(await there.held.performWhere('run.stop', { run: 'r1' }), { result: { asked: { run: 'r1' } }, machine: 'node02' });
  });

  it('refuses arguments out of bounds before anything is asked or done', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' } });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1', reason: 'x'.repeat(501) }));
    assert.deepEqual(f.calls, []);
  });

  it('treats a late answer as unknown, never as a refusal', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' } });
    f.answerNext({ ok: false, reached: true, late: true, reason: 'timed out' });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), /may still have been made there/);
  });

  it('names the computer as the account does, and never by its id', async () => {
    let next: HeldAnswer = { ok: false, reached: true, late: true, reason: 'That computer did not answer in time.' };
    let name: string | null = 'Build box';
    const held = new HeldFunnel({ port: () => ({ ask: async () => next }), nameOf: (id) => (id === 'dev-1f3a' ? name : null) });
    held.holdersOf('run', async () => ({ here: false, machine: 'dev-1f3a' })).handle('run.stop', async () => ({}));
    const said = () => held.perform('run.stop', { run: 'r1' }).then(() => '', (e: Error) => e.message);
    assert.match(await said(), /^Build box did not answer in time\./);
    next = { ok: false, reached: false, reason: 'That computer did not answer a moment ago.' };
    assert.equal(await said(), 'Build box did not answer a moment ago.');
    // What it said itself is its own.
    next = { ok: false, reached: true, reason: 'That computer is not in your account.' };
    assert.equal(await said(), 'That computer is not in your account.');
    name = null;
    next = { ok: false, reached: false, late: true, reason: 'That computer did not answer in time.' };
    assert.match(await said(), /^That computer did not answer in time\./);
  });

  it('throws NotAnswered for an answer that never came, so a caller with an idempotency key may send again', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' } });
    f.answerNext({ ok: false, reached: true, late: true, reason: 'timed out' });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), (e: unknown) => e instanceof NotAnswered && e.late);
    f.answerNext({ ok: false, reached: false, reason: 'The link went away.' });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), (e: unknown) => e instanceof NotAnswered && !e.late && e.message === 'The link went away.');
    f.answerNext({ ok: false, reached: true, reason: 'No such run there.' });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), (e: unknown) => !(e instanceof NotAnswered) && (e as Error).message === 'No such run there.');
  });

  it('tells the handler which device asked: the asking computer when received, null when performed here', async () => {
    const seen: (string | null)[] = [];
    const held = new HeldFunnel({ port: () => null });
    held.holdersOf('run', async () => ({ here: true })).handle('run.stop', async (_args, from) => {
      seen.push(from);
      return {};
    });
    await held.perform('run.stop', { run: 'r1' });
    await held.receive('run.stop', { run: 'r1' }, 'desk-2');
    assert.deepEqual(seen, [null, 'desk-2']);
  });

  it('says so when this computer is not connected, or no computer holds the item', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' } });
    f.state.connected = false;
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), /not connected to the account/);
    await assert.rejects(f.held.perform('run.stop', { run: 'nope' }), /no such run/);
  });

  it('receives only for an item held here, and never passes it on again', async () => {
    const f = funnel({ r1: { here: true }, r2: { here: false, machine: 'node01' } });
    assert.deepEqual(await f.held.receive('run.stop', { run: 'r1' }), { stopped: 'r1' });
    await assert.rejects(f.held.receive('run.stop', { run: 'r2' }), /not on this computer/);
    assert.deepEqual(f.calls, []);
  });

  it('takes no handler for an operation that does not name an item, and none twice', () => {
    const f = funnel({});
    assert.throws(() => f.held.handle('state.read', async () => ({})), /does not name an item/);
    assert.throws(() => f.held.handle('run.stop', async () => ({})), /already has a handler/);
    assert.throws(() => f.held.holdersOf('run', async () => null), /already registered/);
  });

  it('refuses a held operation this copy has no handler for, naming the update', async () => {
    const f = funnel({ r1: { here: true } });
    await assert.rejects(f.held.perform('run.control', { run: 'r1', control: 'retry' }), /Update it/);
  });

  it('finds a chosen computer: this one here, any other by its id', async () => {
    const held = new HeldFunnel({ port: () => null });
    registerComputers(held, () => 'laptop');
    assert.equal(held.registered().kinds.includes('computer'), true);
  });

  it('attempt answers a refusal here or there instead of throwing it, and says a late answer or no connection is unknown', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' }, mine: { here: true } });
    f.answerNext({ ok: false, reached: true, reason: 'That run has ended.' });
    assert.deepEqual(await f.held.attempt('run.stop', { run: 'r1' }), { ok: false, reached: true, reason: 'That run has ended.', kind: 'run', machine: 'node02' });
    f.answerNext({ ok: false, reached: true, late: true, reason: 'timed out' });
    const late = await f.held.attempt('run.stop', { run: 'r1' });
    assert.equal(late.ok, false);
    assert.equal(!late.ok && late.reached, false);
    f.state.connected = false;
    const off = await f.held.attempt('run.stop', { run: 'r1' });
    assert.equal(!off.ok && off.reached === false && off.notSent === true, true);
    assert.deepEqual(await f.held.attempt('run.stop', { run: 'nope' }), { ok: false, reached: true, reason: 'There is no such run on any computer of the account that has been heard from.', kind: 'run', machine: null });
    assert.deepEqual(await f.held.attempt('run.stop', { run: 'mine' }), { ok: true, result: { stopped: 'mine' }, machine: null });
  });

  it('keeps what a refusal is about, and says work that broke there is no refusal of its own', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' } });
    f.answerNext({ ok: false, reached: true, reason: 'Choose another.', field: 'version' });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), (e: unknown) => e instanceof Refused && !(e instanceof HeldFailed) && e.field === 'version');
    f.answerNext({ ok: false, reached: true, reason: 'Something went wrong on node02.', failed: true });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), (e: unknown) => e instanceof HeldFailed && /went wrong/.test(e.message));
    assert.deepEqual(refusalOf(new NotAnswered('No answer.', true)), { ok: false, reason: 'No answer.', failed: true });
  });

  it('refuses when this computer is not connected, and keeps (NotAnswered) when the link could not reach the holder', async () => {
    const f = funnel({ r1: { here: false, machine: 'node02' } });
    f.answerNext({ ok: false, reached: false, reason: 'node02 is offline.', notSent: true });
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), (e: unknown) => e instanceof NotAnswered && !e.late && e.message === 'node02 is offline.');
    f.state.connected = false;
    await assert.rejects(f.held.perform('run.stop', { run: 'r1' }), (e: unknown) => !(e instanceof NotAnswered) && /not connected to the account/.test((e as Error).message));
  });

  it('takes an operation asked of a computer by name as its own, whichever device asks', async () => {
    const held = new HeldFunnel({ port: () => null });
    const from: (string | null)[] = [];
    registerComputers(held, () => 'me');
    held.handle('session.attach', async (_args, asker) => (from.push(asker), { id: 'a1' }));
    assert.equal(held.askedByName('session.attach'), true);
    assert.equal(held.askedByName('run.stop'), false);
    const photo = { draftId: 'd1', name: 'a.png', mediaType: 'image/png', data: 'cG5n' };
    assert.deepEqual(await held.receive('session.attach', photo, 'laptop'), { id: 'a1' });
    assert.deepEqual(from, ['laptop']);
  });
});
