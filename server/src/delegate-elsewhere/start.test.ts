// A start on another computer carrying the user's own words (shared/user-said.ts): their pictures go ahead into a draft
// there, a picture that cannot go leaves the words saying where it is, and a computer from before that refuses the field
// starts the work without it.
import { describe, expect, it } from 'vitest';
import type { Project } from '@kestrel/agent-contract/core';
import type { Attachment } from '@kestrel/agent-contract/sessions';
import { unknownNestedField, type ConnectOp } from '@kestrel/agent-contract/connect';
import { userSaidOf } from '@kestrel/agent-contract/sessions';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { cannotName, cannotStartFromBase, NO_FROM_BASE, NO_NAMED, NO_USER_SAID, startThere, type StartThere } from './start.ts';
import { fakeFunnel } from '../held/test-funnel.ts';

const mini = { id: 'mini', name: 'Mac mini' };
const image: Attachment = { id: 'img-1', name: 'sketch.png', mediaType: 'image/png', size: 3, kind: 'image' };
const said = userSaidOf(null, [{ author: 'you', text: 'Make it calm.', attachments: [image] }]);
const startId = '6f1c2a5e-7d43-4b8e-9a10-3c2d1e0f9a8b';

function attempt(answer: (op: ConnectOp, args: Record<string, unknown>) => RemoteAnswer, bytes: Buffer | null = Buffer.from('png')) {
  const asked: { op: ConnectOp; args: Record<string, unknown> }[] = [];
  const s: StartThere = { timeoutMinutes: 72, machine: mini, project: { id: 'p', name: 'Shop' } as Project, projectThere: 'p-there', repos: [], startId, title: 'Look', text: 'Draw it.', agent: 'codex', role: 'design', mode: 'auto', from: null, said: { said, here: 'MacBook Pro', bytes: () => bytes } };
  const deps = {
    held: fakeFunnel(async (_m: string, op: ConnectOp, args: Record<string, unknown>) => (asked.push({ op, args }), answer(op, args))),
    started: async () => {},
    withdraw: async () => {},
    answered: () => {},
    now: () => 0,
  };
  return { asked, run: (link?: StartThere['link'], more: Partial<StartThere> = {}) => startThere({ ...s, link, ...more }, deps) };
}

describe('the user\'s words, started on another computer', () => {
  it('sends their pictures ahead, then the start names them with the words', async () => {
    const { asked, run } = attempt((op) => (op === 'session.attach' ? { ok: true, result: { id: 'there-1' } } : { ok: true, result: { sessionId: startId } }));
    expect(await run()).toEqual({ ok: true, agent: null });
    expect(asked.map((a) => a.op)).toEqual(['session.attach', 'session.start']);
    const start = asked[1]!.args;
    expect(start.timeoutMinutes).toBe(72);
    expect(start.userSaid).toEqual({ left: 0, messages: [{ text: 'Make it calm.', images: 1 }] });
    expect(start.attachments).toEqual(['there-1']);
    expect(start.draftId).toBe(asked[0]!.args.draftId);
  });

  it('says a picture is on this computer when it cannot go, and sends none', async () => {
    const { asked, run } = attempt(() => ({ ok: true, result: { sessionId: startId } }), null);
    expect(await run()).toEqual({ ok: true, agent: null });
    expect(asked.map((a) => a.op)).toEqual(['session.start']);
    expect(asked[0]!.args.userSaid).toEqual({ left: 0, messages: [{ text: 'Make it calm.', away: [{ machine: 'MacBook Pro', count: 1 }] }] });
    expect(asked[0]!.args.attachments).toBeUndefined();
  });

  it('keeps the parent link and the same start id when an older receiver refuses command inheritance', async () => {
    const { asked, run } = attempt((_, args) => (args.link as StartThere['link'])?.inheritsCommands
      ? { ok: false, reached: true, reason: unknownNestedField('link', 'inheritsCommands') }
      : { ok: true, result: { sessionId: startId } }, null);
    const link = { parentId: 'parent', parentTitle: 'Parent', computer: 'Laptop', kind: 'delegate' as const, depth: 0 };
    expect(await run({ ...link, inheritsCommands: true })).toEqual({ ok: true, agent: null });
    expect(asked).toHaveLength(2);
    expect(asked[1]!.args).toEqual({ ...asked[0]!.args, link });
  });

  it('starts without the words on a computer from before, which refuses the field', async () => {
    const { asked, run } = attempt((op, args) => (op === 'session.attach' ? { ok: true, result: { id: 'there-1' } } : args.userSaid ? { ok: false, reached: true, reason: NO_USER_SAID } : { ok: true, result: { sessionId: startId } }));
    expect(await run()).toEqual({ ok: true, agent: null });
    const starts = asked.filter((a) => a.op === 'session.start');
    expect(starts).toHaveLength(2);
    expect(starts[1]!.args).not.toHaveProperty('userSaid');
    expect(starts[1]!.args).not.toHaveProperty('attachments');
  });
});

it('never asks an older computer to start without the base it must start from', async () => {
  const { asked, run } = attempt((_op, args) => (args.fromBase ? { ok: false, reached: true, reason: NO_FROM_BASE } : { ok: true, result: { sessionId: startId } }));
  const link = { parentId: 'parent-1', parentTitle: 'Run', computer: 'MacBook Pro', kind: 'delegate' as const, depth: 1 };
  expect(await run(link, { said: null, fromBase: true })).toEqual({ ok: false, reason: cannotStartFromBase('Mac mini') });
  expect(asked.map((a) => [a.op, a.args.fromBase])).toEqual([['session.start', true]]);
});

describe('a model named for the part, on a computer from before it', () => {
  const older = () => attempt((_op, args) => (args.namedModel ? { ok: false, reached: true, reason: NO_NAMED[0] } : { ok: true, result: { sessionId: startId } }));
  const link = { parentId: 'parent-1', parentTitle: 'Run', computer: 'MacBook Pro', kind: 'delegate' as const, depth: 1 };

  it('is refused for a role, which that computer would run on its own preset’s model', async () => {
    const { asked, run } = older();
    expect(await run(link, { said: null, asked: { model: 'sonnet' } })).toEqual({ ok: false, reason: cannotName('Mac mini') });
    expect(asked).toHaveLength(1);
  });

  it('is refused with an effort, which a computer from before it may leave out without a word', async () => {
    const { asked, run } = attempt((_op, args) => (args.namedEffort ? { ok: false, reached: true, reason: NO_NAMED[1] } : { ok: true, result: { sessionId: startId } }));
    expect(await run(link, { said: null, role: null, asked: { model: 'sonnet', effort: 'high' } })).toEqual({ ok: false, reason: cannotName('Mac mini') });
    expect(asked).toHaveLength(1);
  });

  it('goes as the agent’s model without a role', async () => {
    const { asked, run } = older();
    expect(await run(link, { said: null, role: null, asked: { model: 'sonnet' } })).toEqual({ ok: true, agent: null });
    expect(asked[1]!.args).toMatchObject({ agent: 'codex', model: 'sonnet' });
    expect(asked[1]!.args).not.toHaveProperty('namedModel');
  });
});
