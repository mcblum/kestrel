// Delegating to another computer of the account, between two real desks (worker-nodes.md section 11.1; Matt,
// 2026-11-29): a session on the laptop delegates to the Mac mini. Kestrel commits the caller's changed files, pushes its
// branch to a real bare `origin`, and starts the child there through `session.start` at that commit; when the child's
// turn ends, its branch is pushed and its report crosses back and reaches the caller as a local child's would. Every
// refusal is said in words an agent can act on, and nothing runs on the laptop instead. Each desk runs one session in a
// test here, so its fake agent's turns are that session's.
import { bookWithRole } from '@kestrel/agent-contract/factories';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { type Desk } from '../connect/link/two-desks.ts';
import { makeRepo } from '../test-repo.ts';
import { until } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { NOBODY, type WhoDoesWhat } from '@kestrel/agent-contract';
import { suggestionsIn } from '@kestrel/agent-contract/core';
import { designerText, REDRAW_TEXT } from '@kestrel/factories';
import { KEY_LINE_LEFT_OUT, NOTHING_TYPED, USER_SAID_END, USER_SAID_HEADING } from '@kestrel/agent-contract/sessions';
import { acrossDesks, git, world, type World, caller, childThere, quiet } from './across-test-support.ts';

acrossDesks();

describe('delegate naming another computer', () => {
  it('wakes the caller for the child\'s report when its agent process went with a restart', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', machine: 'mac mini' }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    w.laptop.runtime.recordOf(parent.id)!.handle = null;
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    await w.laptop.settle();
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'))).toHaveLength(1);
    expect(w.laptop.fake.resumes).toHaveLength(1);
  });

  it.each(['wake', 'record'] as const)('a "%s" report is stored with its session before it counts as delivered, and once however often it is sent', async (completion) => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', machine: 'mac mini', completion }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    const id = (await w.laptop.workspace.elsewhere()).children[0]!.childId;
    const desk = w.laptop.workspace;
    const told = async () => {
      const kept = (await desk.storedDetail(parent.id))!;
      return [...(kept.inbox ?? []), ...(kept.recordedReports ?? [])].filter((n) => JSON.stringify(n).includes('Your delegated session')).length;
    };
    const held = async () => (await w.mini.workspace.elsewhere()).outbox;
    // Starting: nothing wakes, so what is stored is what a stop here would leave.
    w.laptop.runtime.delegation.holdWakes();

    const update = desk.updateElsewhere.bind(desk);
    let refused = 0;
    desk.updateElsewhere = (change, session) => update(change, session && { ...session, detail: () => {
      refused += 1;
      throw new Error('disk full');
    } });
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.emit({ type: 'message', id: 'said', text: 'Built.', delta: 'Built.', done: true });
    w.mini.fake.turns[0]!.done();
    await until(() => refused > 0, 'the laptop could not store it');
    await w.mini.runtime.elsewhereReports.settled();
    const report = (await held())[0]!;
    expect(report).toMatchObject({ fromId: id });
    expect((await desk.elsewhere()).delivered).toEqual([]);

    // Kept with its session but not marked delivered (as an earlier version could leave it): sent again, once there.
    await w.laptop.settle();
    expect(await told()).toBe(0);
    desk.updateElsewhere = async (_change, session) => {
      if (session) await desk.setDetail(session.id, {}, undefined, session.detail);
      throw new Error('disk full');
    };
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toHaveLength(1);

    desk.updateElsewhere = update;
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toEqual([]);
    expect(await told()).toBe(1);
    await w.laptop.runtime.delegation.releaseWakes();
    if (completion === 'record') await w.laptop.runtime.reply(parent.id, 'What came back?');
    await w.laptop.settle();
    expect(w.laptop.fake.turns.map((t) => t.text).join('\n').split('Your delegated session')).toHaveLength(2);
    expect(w.laptop.runtime.recordOf(parent.id)!.messages.filter((m) => m.delegationReport)).toHaveLength(1);
  });

  it('a report wakes nobody before the branch and commit it names are stored', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', role: 'build', machine: 'mac mini', worktree: 'own' }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    const child = w.mini.fake.turns[0]!;
    writeFileSync(join(child.options.directory, 'part.txt'), 'built\n');
    git(child.options.directory, 'add', '.');
    git(child.options.directory, 'commit', '-q', '-m', 'feat: the part');
    const head = git(child.options.directory, 'rev-parse', 'HEAD');
    const desk = w.laptop.workspace;
    const part = async () => (await desk.elsewhere()).children[0]!.part as { head?: string } | undefined;
    const partAtWake: string[] = [];
    w.laptop.fake.script = async () => void partAtWake.push(JSON.stringify(await part()));
    const update = desk.updateElsewhere.bind(desk);
    let writing = false;
    let write = () => undefined as void;
    const held = new Promise<void>((resolve) => { write = resolve; });
    desk.updateElsewhere = async (change, session) => {
      if (session) {
        writing = true;
        await held;
      }
      return update(change, session);
    };
    w.mini.fake.hold = false;
    child.done();
    await until(() => writing, 'the report is being written');
    // Whatever else looks at it meanwhile finds nothing to wake it for.
    const turns = w.laptop.fake.turns.length;
    await w.laptop.runtime.delegation.wakeIfIdle(parent.id);
    await w.laptop.runtime.keepFeedback(parent.id, 'other', 'Known for later.', false);
    expect(JSON.stringify(await part())).not.toContain(head);
    expect(w.laptop.fake.turns).toHaveLength(turns);
    // That stored the session's record without it: Kestrel starting now would wake nobody for a branch it does not know.
    const stored = (await desk.storedDetail(parent.id))!;
    expect(stored.recordedReports).toEqual(['Known for later.']);
    expect(stored.inbox).toEqual([]);
    expect(await desk.wakesOwed()).toEqual([]);
    write();
    await until(() => partAtWake.length > 0, 'the caller is woken');
    expect(partAtWake[0]).toContain(head);
  });

  it('commits and pushes the caller\'s work, starts the child there at that commit, and its report comes back with its branch', async () => {
    const w = await world();
    // The child's turn there: it commits its results and says how it went.
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'results.txt'), 'all green\n');
      git(turn.options.directory, 'add', '.');
      git(turn.options.directory, 'commit', '-q', '-m', 'test: record the results');
      turn.emit({ type: 'message', id: 'r1', text: 'All 412 tests pass.', delta: 'All 412 tests pass.', done: true });
    };
    let answer = '';
    const session = await caller(w, async (turn) => {
      // Work the caller has not committed: Kestrel commits it before the push.
      writeFileSync(join(turn.options.directory, 'feature.txt'), 'half done\n');
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the full test suite.', title: 'Run the suite', machine: 'mac mini' }] })).text;
    });
    expect(answer).toMatch(/^Started 1 session; you are their orchestrator\./);
    expect(answer).toMatch(/One runs on another computer \(Mac mini\)/);
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; on: string; from: string; started: boolean }[];
    expect(result).toMatchObject({ on: 'Mac mini', started: true, title: 'Run the suite' });

    // The caller's branch is on origin with its changed file, at the commit the child was given.
    const here = (await w.laptop.workspace.state()).sessions.find((s) => s.id === session.id)!;
    const pushed = git(w.r.origin, 'rev-parse', `refs/heads/${here.branch}`);
    expect(result!.from).toBe(`${here.branch} @ ${pushed.slice(0, 7)}`);
    expect(git(w.r.origin, 'show', `${pushed}:feature.txt`)).toBe('half done');
    expect(git(w.r.origin, 'log', '-1', '--format=%s', pushed)).toBe(`chore: work so far, before "Run the suite" runs on Mac mini`);
    // Pushed, never forced, never the base: main is where it was.
    expect(git(w.r.origin, 'rev-parse', 'refs/heads/main')).not.toBe(pushed);

    // There: a session under that id, a child of the caller, its worktree cut from that commit.
    await quiet(async () => (await childThere(w.mini, result!.id)) !== undefined, 'the child starts on the Mac mini');
    await w.mini.settle();
    const child = (await childThere(w.mini, result!.id))!;
    const first = w.mini.fake.turns[0]!;
    expect(first.text).toMatch(new RegExp(`^\\[Kestrel\\] You start from \`${here.branch}\` at ${pushed.slice(0, 7)}, which "${session.title}" on MacBook Pro pushed`));
    expect(first.text).toMatch(/Run the full test suite\.$/);
    expect(readFileSync(join(first.options.directory, 'feature.txt'), 'utf8')).toBe('half done\n');
    const links = (await w.mini.workspace.state()).links;
    expect(links.find((l) => l.childId === child.id)).toMatchObject({ parentId: session.id, kind: 'delegate' });
    expect(first.options.permission).toBe('auto');
    expect(first.options.outsideInherit?.allows()).toBe(true);
    await w.mini.runtime.sandboxAllow.setInherit(false);
    expect(first.options.outsideInherit?.allows()).toBe(false);
    expect(first.options.outsideInherit?.offerable()).toBe(true);

    // Its turn ended: its branch is on origin, and the caller hears it as a local child's report, once.
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    const report = w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text;
    const childHead = git(w.r.origin, 'rev-parse', `refs/heads/${child.branch}`);
    expect(git(w.r.origin, 'show', `${childHead}:results.txt`)).toBe('all green');
    expect(report).toContain(`[Kestrel] Your delegated session "${child.title}" (${child.id}) in Shop finished. Its last message: All 412 tests pass.`);
    expect(report).toContain(`Its commits are on \`${child.branch}\` at ${childHead.slice(0, 7)} on \`origin\``);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    const cards = w.laptop.runtime.recordOf(session.id)!.messages.filter((m) => m.delegationReport);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.delegationReport).toEqual({ sessionId: child.id, title: 'Run the suite', markdown: 'All 412 tests pass.' });
    expect(cards[0]?.text).toContain(`Its commits are on \`${child.branch}\` at ${childHead.slice(0, 7)} on \`origin\``);

    // session_status reads it from its head here.
    const status = await w.laptop.runtime.delegation.hostFor(session.id).sessionStatus({});
    expect(JSON.parse(status.text)).toContainEqual(expect.objectContaining({ id: child.id, runsOn: 'Mac mini' }));
  });

  it('a child there starts with the caller\'s tags, and that computer takes them', async () => {
    const w = await world();
    let id = '';
    await caller(w, async (turn) => {
      const [top] = (await w.laptop.workspace.state()).sessions;
      await w.laptop.workspace.tagSession(top!.id, 'PROJ-482');
      const { text } = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'mac mini' }] });
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await quiet(async () => (await childThere(w.mini, id)) !== undefined, 'the child starts on the Mac mini');
    expect((await w.laptop.workspace.view()).sessions.find((s) => s.id === id)?.tags).toEqual(['PROJ-482']);
    for (const desk of [w.laptop.desk, w.mini.desk]) {
      await desk.arrangement!.run();
      await desk.arrangement!.settled();
    }
    expect((await childThere(w.mini, id))?.tags).toEqual(['PROJ-482']);
  });

  it.each([
    { reason: 'the sender disables inheritance', permission: 'auto', inherit: false },
    { reason: 'the caller is in Manual', permission: 'ask', inherit: true },
  ] as const)('omits command inheritance when $reason', async ({ permission, inherit }) => {
    const w = await world();
    const sent = vi.spyOn(w.laptop.runtime.elsewhere!, 'ask');
    await w.laptop.runtime.sandboxAllow.setInherit(inherit);
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'Mac mini' }] });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission });
    if (permission === 'ask') {
      const card = () => w.laptop.runtime.overlay(parent.id)?.messages.find((m) => m.input?.tool === 'delegate')?.input;
      await until(() => !!card(), 'the Manual caller asks to delegate');
      await w.laptop.runtime.answer(parent.id, card()!.id, { optionId: 'allow' });
    }
    await until(() => w.mini.fake.starts.length === 1, 'the child starts on the Mac mini');
    const link = sent.mock.calls.find(([, op]) => op === 'session.start')?.[2].link;
    expect(link).toMatchObject({ parentId: parent.id });
    expect(link).not.toHaveProperty('inheritsCommands');
    const options = w.mini.fake.starts[0]!.options;
    expect(options.permission).toBe(permission);
    expect(options.outsideInherit?.allows()).toBe(false);
  });

  it('honors the preset picked on an Ask me first card on the destination', async () => {
    const w = await world();
    const who: WhoDoesWhat = {
      ...NOBODY,
      presets: [
        { id: 'configured', name: 'Configured', agent: 'claude', model: 'sonnet', effort: '', fast: false },
        { id: 'chosen', name: 'Chosen', agent: 'claude', model: 'haiku', effort: '', fast: false },
      ],
      roles: { ...NOBODY.roles, build: 'configured' },
      modes: { design: 'auto', build: 'ask', review: 'auto' },
    };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    let result: ToolResult | undefined;
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) result = await turn.options.tools.delegate({
        tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'Mac mini', role: 'build' }],
      });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    const card = () => w.laptop.runtime.overlay(parent.id)?.messages.find((message) => message.input?.tool === 'delegate')?.input;
    await until(() => card() !== undefined, 'the delegation choice');
    expect(w.mini.fake.starts).toHaveLength(0);
    await w.laptop.runtime.answer(parent.id, card()!.id, { optionId: 'model-chosen' });
    await until(() => result !== undefined, 'the delegation result');
    expect(result?.text).toMatch(/^Started 1 session/);
    await until(() => w.mini.fake.starts.length === 1, 'the child uses the selected preset');
    expect(w.mini.fake.starts[0]!.options.model).toBe('haiku');
  });

  it('a role the user added goes there by id and runs on its kind\'s presets; a computer without the role yet refuses with the reason', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'building', name: 'Building', agent: 'claude', model: 'sonnet', effort: '', fast: false }], roles: { ...NOBODY.roles, build: 'building' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    // Added roles apply only with Factories on (Settings → Experimental); each desk is switched on here without the sync.
    await turnFactoriesOn(w.laptop.runtime);
    await turnFactoriesOn(w.mini.runtime);
    // The roles are the account's (agents-sync.ts); both computers hold the same one here without the sync.
    const addRole = (desk: Desk) => desk.workspace.agents.change((b, now) => ({ book: bookWithRole(b, 'r-checkout', { name: 'Checkout fixes', kind: 'build', about: '' }, now), answer: undefined }));
    await addRole(w.laptop);
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix the total.', title: 'Total', role: 'Checkout fixes', machine: 'mac mini' }] })).text;
    });
    expect(answer).toContain('Mac mini may not have the account\'s roles yet');
    expect(w.mini.fake.starts).toHaveLength(0);

    await addRole(w.mini);
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix the total.', title: 'Total', role: 'Checkout fixes', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(() => w.mini.fake.starts.length === 1, 'the part starts on the Mac mini');
    expect(w.mini.fake.starts[0]!.options.model).toBe('sonnet');
  });

  it('a Design part there is run by the agent of the account\'s book that fills Design, and records it as ranBy', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'drawing', name: 'Drawing', agent: 'claude', model: 'opus', effort: '', fast: false }], roles: { ...NOBODY.roles, design: 'drawing' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    await turnFactoriesOn(w.laptop.runtime);
    await turnFactoriesOn(w.mini.runtime);
    const { id: factory } = await w.mini.runtime.factories.create({ name: 'Shop', projects: ['example.test/acme/shop'] });
    const { id: agentId } = await w.mini.runtime.agentBook.create({ def: { name: 'Shop Design', role: 'design', scope: 'all', runner: { preset: 'Drawing' }, fallbacks: [], servers: [], done: '', run: null }, text: 'Draw first.' });
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(async () => (await childThere(w.mini, result!.id))?.ranBy?.id === agentId, 'the Mac mini records the agent that ran the part');
    expect((await childThere(w.mini, result!.id))!.ranBy).toEqual({ id: agentId, version: 1, factory });
    expect(w.mini.fake.starts.at(-1)!.options.model).toBe('opus');
  });

  it('a role part that runs on another agent there is reported and listed as that agent, not the caller\'s', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'drawing', name: 'Drawing', agent: 'codex', model: 'x', effort: '', fast: false }], roles: { ...NOBODY.roles, design: 'drawing' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean; agent?: string }[];
    expect(result).toMatchObject({ started: true, agent: 'codex' });
    expect((await childThere(w.mini, result!.id))!.agent).toBe('codex');
    expect((await w.laptop.workspace.view()).sessions.find((s) => s.id === result!.id)).toMatchObject({ agent: 'codex' });
  });

  it('a Design part there is told how to do Design work, after where it starts and before its brief', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(() => w.mini.fake.turns.length === 1, 'the design part starts on the Mac mini');
    const first = w.mini.fake.turns[0]!.text;
    expect(first).toMatch(/^\[Kestrel\] You start from /);
    expect(first.split(designerText()).length - 1).toBe(1);
    // The caller's first message was not typed by the user ('go', started by the test as Kestrel would): it says so.
    expect(first.endsWith(`\n\n${designerText()}\n\n${USER_SAID_HEADING}\n${NOTHING_TYPED}\n\nRedraw the checkout page.`)).toBe(true);
  });

  it('a large Design pass there (24 screenshots, past one message’s file limit) comes back with every picture on its card', async () => {
    const w = await world();
    const names = Array.from({ length: 12 }, (_, i) => [`screen-${i}-light.png`, `screen-${i}-dark.png`]).flat();
    w.mini.fake.script = async (turn) => {
      for (const name of names) {
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, name.length]));
        await turn.options.tools.sendFile({ path: name });
      }
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw every screen.', title: 'All screens', role: 'design', machine: 'mac mini' }] });
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the caller hears back');
    const card = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).find((c) => c.kind === 'design')!;
    const shots = card.payload.shots as { name: string; kind: string; ref: string }[];
    expect(shots.map((x) => x.name)).toEqual(names);
    expect(shots.every((x) => x.kind === 'attachment' && w.laptop.runtime.attachments.file(session.id, x.ref) !== null)).toBe(true);
    expect(card.payload.shotsLeft).toBeUndefined();
  });

  it('a design card that could not be kept here leaves its report with the sender, which sends it again; the card is raised once', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout.', title: 'Checkout', role: 'design', machine: 'mac mini' }] });
    };
    const designs = w.laptop.runtime.designs;
    const real = designs.received.bind(designs);
    let diskFull = true;
    let refused = false;
    designs.received = async (...args) => {
      if (diskFull) {
        refused = true;
        throw new Error('the disk was full');
      }
      return real(...args);
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => refused, 'a delivery attempt is refused');
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.length === 1, 'the report is still held there');
    expect(texts.some((t) => t.includes('Your delegated session'))).toBe(false);
    diskFull = false;
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the report arrives on the next try');
    expect(suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(0);
  });

  it('a design whose report could not be stored after its card was raised is told whole on the next try, pictures and all', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
      await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const desk = w.laptop.workspace;
    const update = desk.updateElsewhere.bind(desk);
    let refused = 0;
    const raised = vi.spyOn(w.laptop.runtime.designs, 'received');
    desk.updateElsewhere = async (change, session) => {
      if (refused === 0 && session) {
        refused += 1;
        throw new Error('disk full');
      }
      return update(change, session);
    };
    const session = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout.', title: 'Checkout', role: 'design', machine: 'mac mini' }] });
    });
    await until(() => refused > 0, 'the report is refused once');
    await w.mini.runtime.elsewhereReports.settled();
    await w.mini.runtime.elsewhereReports.flush();
    await w.laptop.settle();
    const told = w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'));
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain('The user is being shown them on a card');
    // Its design was taken once: nothing is raised, or passed further up, a second time.
    expect(raised).toHaveBeenCalledTimes(1);
    expect(suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(1);
  });

  it('a Design part there: its screenshots come back with its report, its card is raised here about it, and the caller looks at its copies', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      for (const name of ['checkout-light.png', 'checkout-dark.png']) {
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, name.length]));
        await turn.options.tools.sendFile({ path: name });
      }
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const texts: string[] = [];
    let answer = '';
    w.laptop.fake.script = async (turn) => {
      texts.push(turn.text);
      if (turn.n === 1) answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    await until(() => texts.some((t) => t.includes('Your delegated session')), 'the caller hears back');
    const [started] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string }[];
    const cards = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design');
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card).toMatchObject({ about: started!.id, state: 'open', payload: expect.objectContaining({ machine: 'Mac mini', starterId: session.id, designerId: started!.id }) });
    // The screenshots were carried here as pictures, into the caller's own attachments: the card shows them by reference.
    const shots = card.payload.shots as { name: string; kind: string; sessionId: string; ref: string }[];
    expect(shots.map((x) => [x.name, x.kind, x.sessionId])).toEqual([['checkout-light.png', 'attachment', session.id], ['checkout-dark.png', 'attachment', session.id]]);
    const light = w.laptop.runtime.attachments.file(session.id, shots[0]!.ref)!;
    expect(readFileSync(light.path)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 'checkout-light.png'.length]));
    // The caller is told to look at those copies, and where the card is.
    const report = texts.find((t) => t.includes('Your delegated session'))!;
    expect(report).toContain(`Look at what it drew before you go on: ${light.path}, `);
    expect(report).toContain(`The user is being shown them on a card in “${(await w.laptop.workspace.state()).sessions.find((x) => x.id === session.id)!.title}”.`);
    // The Mac mini raised none of its own.
    expect(suggestionsIn(w.mini.runtime.overlay(started!.id)?.messages ?? []).filter((c) => c.kind === 'design')).toHaveLength(0);
    // Its Build part waits for the user here.
    expect(await w.laptop.runtime.designs.refusal(session.id, 'build')).toContain('A design is waiting for the user');

    // Sent back here: the note reaches the designer there verbatim, after Kestrel's sentence, and its new pass comes back as a new card.
    await w.laptop.runtime.suggestions.answer(session.id, card.id, 'return', undefined, undefined, 'Calmer, like a receipt.');
    await until(() => w.mini.fake.turns.length === 2, 'the designer there redraws');
    expect(w.mini.fake.turns[1]!.text).toBe(`${REDRAW_TEXT}\n\nCalmer, like a receipt.`);
    await until(() => suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).filter((c) => c.kind === 'design').length === 2, 'the second pass’s card');

    const revised = suggestionsIn(w.laptop.runtime.overlay(session.id)?.messages ?? []).find((c) => c.kind === 'design' && c.state === 'open')!;
    await w.laptop.runtime.suggestions.answer(session.id, revised.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    expect(await w.laptop.runtime.designs.refusal(session.id, 'build')).toBeNull();
    await until(() => texts.some((text) => text.includes('answered “Looks right”: build on it.')), 'the starter hears the approval');
    expect(w.mini.fake.turns).toHaveLength(2);
    expect(w.mini.runtime.recordOf(started!.id)!.queue.items).toEqual([]);
  });

  it('wakes the remote orchestrator for Build when its design is approved on the laptop', async () => {
    const w = await world();
    const builds: ToolResult[] = [];
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      } else if (turn.text.endsWith('Draw the checkout')) {
        const name = 'checkout-light.png';
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: name });
      } else if (turn.text.includes('answered “Looks right”: build on it.')) {
        builds.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the checkout', role: 'build' }] }));
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    expect(card()!.payload.starterId).not.toBe(root.id);
    const refused = await w.laptop.runtime.elsewhere!.ask(w.mini.id(), 'design.approved', {
      sessionId: card()!.payload.starterId, designerId: root.id, title: 'Unrelated design', finalPass: false,
    });
    expect(refused).toMatchObject({ ok: false, reason: 'That session did not delegate this design.' });
    expect(w.mini.fake.turns.some((turn) => turn.text.includes('Unrelated design'))).toBe(false);
    // Approved with a comment: it goes with the approval to the orchestrator over there, never to the designer, beside its
    // screen's name (a designer on another computer may be a workflow stage, whose next stage reads it that way).
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'screen', undefined, undefined, JSON.stringify({ approve: 'checkout', comments: ['A bigger total.'] }));
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    await until(() => builds.length === 1, 'the remote orchestrator starts Build');
    expect(w.mini.fake.turns.find((turn) => turn.text.includes('answered “Looks right”: build on it.'))!.text).toContain('They approved it with these comments, in their own words, for the build (the designer was not asked to redraw for them):\n- “checkout”: A bigger total.');
    expect(w.mini.fake.turns.filter((turn) => turn.text.includes('A bigger total.'))).toHaveLength(1);
    expect(builds[0]!.text).toMatch(/^Started 1 session/);
    expect(w.mini.runtime.recordOf(card()!.about!)!.queue.items).toEqual([]);
  });

  it('tells an orchestrator on another computer what the user sent its design back with, and only the session that started it', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      else if (turn.text.endsWith('Draw the checkout')) {
        writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    expect(await w.laptop.runtime.elsewhere!.ask(w.mini.id(), 'session.report', { reportId: 'stranger', fromId: root.id, toId: card()!.payload.starterId as string, as: 'feedback', text: 'Unrelated.' }))
      .toMatchObject({ ok: false, reason: 'That session did not start the session this feedback is about.' });
    const known = async () => (await w.laptop.workspace.view()).sessions.map((x) => x.id);
    await quiet(async () => (await known()).includes(card()!.about!) && (await known()).includes(card()!.payload.starterId as string), 'the laptop reads their heads');
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'return', undefined, undefined, 'Calmer, like a receipt.');
    await until(() => w.mini.fake.turns.some((t) => t.text.includes('It is, as it was sent:\nCalmer, like a receipt.')), 'the orchestrator there hears the note');
    expect(card()!.line).toBe('Sent back with your note: the designer is redrawing it');
  });

  describe('a design sent back to a designer on another computer', () => {
    /** The laptop's design card, drawn on the Mac mini; `ask` stands between the two for the send-back alone. */
    async function drawnThere(ask: (n: number, args: Record<string, unknown>, opts: { timeoutMs?: number } | undefined, real: () => Promise<RemoteAnswer>) => Promise<RemoteAnswer>) {
      const w = await world();
      w.mini.fake.script = async (turn) => {
        if (!turn.text.endsWith('Draw the checkout')) return;
        writeFileSync(join(turn.options.directory, 'checkout-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: 'checkout-light.png' });
      };
      const root = await caller(w, async (turn) => {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design', machine: 'Mac mini' }] });
      });
      const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design')!;
      await until(() => !!card(), 'the laptop gets the design review');
      const port = w.laptop.runtime.elsewhere!;
      let n = 0;
      w.laptop.runtime.useElsewhere({ ...port, ask: (machine, op, args, opts) => (op === 'session.reply' ? ask(++n, args, opts, () => port.ask(machine, op, args, opts)) : port.ask(machine, op, args, opts)) });
      const sendBack = () => w.laptop.runtime.suggestions.answer(root.id, card().id, 'return', undefined, undefined, 'Calmer, like a receipt.');
      const redraws = () => w.mini.fake.turns.filter((t) => t.text.includes('Calmer, like a receipt.')).length;
      return { card, sendBack, redraws, asked: () => n };
    }
    const LATE: RemoteAnswer = { ok: false, reached: false, late: true, reason: 'That computer did not answer in time.' };

    it('is given longer than a call\'s own wait, and a late answer is asked again without the designer getting it twice', async () => {
      const waits: (number | undefined)[] = [];
      const d = await drawnThere(async (n, _args, opts, real) => {
        waits.push(opts?.timeoutMs);
        const answer = await real();
        return n === 1 ? LATE : answer;
      });
      await d.sendBack();
      expect(d.card()).toMatchObject({ state: 'answered', line: 'Sent back with your note: the designer is redrawing it' });
      expect(waits).toEqual([30_000, 30_000]);
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('never answered: the card stays open and says so, and sending it again reaches the designer once', async () => {
      const d = await drawnThere(async (n, _args, _opts, real) => {
        const answer = await real();
        return n <= 2 ? LATE : answer;
      });
      await expect(d.sendBack()).rejects.toThrow('Mac mini did not answer in time, so the note may or may not have arrived. Send the same note again: if it did arrive, the designer does not get it twice.');
      expect(d.card().state).toBe('open');
      await d.sendBack();
      expect(d.card().state).toBe('answered');
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('a computer that goes away before the second ask is not said to have been sent nothing', async () => {
      const d = await drawnThere(async (n, _args, _opts, real) => {
        if (n === 2) return { ok: false, reached: false, notSent: true, reason: 'That computer is not connected.' };
        const answer = await real();
        return n === 1 ? LATE : answer;
      });
      await expect(d.sendBack()).rejects.toThrow('the note may or may not have arrived. Send the same note again');
      await d.sendBack();
      await until(() => d.redraws() > 0, 'the designer redraws');
      expect(d.redraws()).toBe(1);
    });

    it('a computer that is away is not asked twice, and an older one is asked once without the id', async () => {
      const gone = await drawnThere(async () => ({ ok: false, reached: false, notSent: true, reason: 'That computer is not connected.' }));
      await expect(gone.sendBack()).rejects.toThrow('so nothing was sent.');
      expect(gone.asked()).toBe(1);
      const older = await drawnThere(async (_n, args, _opts, real) => {
        if (args.relayId) return { ok: false, reached: true, reason: 'session.reply takes no relayId.' };
        await real();
        return LATE;
      });
      await expect(older.sendBack()).rejects.toThrow('Look at the designer’s session before you send it again.');
      expect(older.asked()).toBe(2);
    });
  });

  it('an older computer that refuses the approval\'s comments still gets the approval, and the card\'s line says the comments did not go', async () => {
    const w = await world();
    const builds: ToolResult[] = [];
    w.mini.fake.script = async (turn) => {
      if (turn.text.endsWith('Lead the checkout')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw the checkout', role: 'design' }] });
      } else if (turn.text.endsWith('Draw the checkout')) {
        const name = 'checkout-light.png';
        writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        await turn.options.tools.sendFile({ path: name });
      } else if (turn.text.includes('answered “Looks right”: build on it.')) {
        builds.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the checkout', role: 'build' }] }));
      }
    };
    const root = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Lead the checkout', machine: 'Mac mini' }] });
    });
    const card = () => suggestionsIn(w.laptop.runtime.overlay(root.id)?.messages ?? []).find((c) => c.kind === 'design');
    await until(() => !!card(), 'the laptop gets the design review');
    // The Mac mini runs a Kestrel from before approval comments: its operation list refuses the field, as an older one does.
    const port = w.laptop.runtime.elsewhere!;
    const ask = port.ask.bind(port);
    const sent: Record<string, unknown>[] = [];
    port.ask = (async (machine: string, op: string, args: Record<string, unknown>, opts?: { timeoutMs?: number }) => {
      if (op === 'design.approved') {
        sent.push(args);
        if ('comments' in args) return { ok: false, reached: true, reason: 'design.approved takes no comments.' };
      }
      return ask(machine, op as never, args as never, opts);
    }) as typeof port.ask;
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'screen', undefined, undefined, JSON.stringify({ approve: 'checkout', comments: ['A bigger total.'] }));
    await w.laptop.runtime.suggestions.answer(root.id, card()!.id, 'approve');
    await w.laptop.runtime.suggestions.idle();
    await until(() => builds.length === 1, 'the remote orchestrator starts Build');
    // Sent once with the comments, refused, then again without them: the approval is not lost for its comments.
    expect(sent.map((a) => 'comments' in a)).toEqual([true, false]);
    expect(w.mini.fake.turns.some((turn) => turn.text.includes('A bigger total.'))).toBe(false);
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve' });
    expect(card()!.line).toContain('Your comments did not go with it: Mac mini runs an older Kestrel.');
  });

  it('a Design part there gets the user\'s own words and their picture, a line that looks like a key left out before it went', async () => {
    const w = await world();
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'd1', text: 'Drawn.', delta: 'Drawn.', done: true });
    };
    const key = 'ghp_' + 'a1B2'.repeat(9);
    const typed = `Make checkout feel like a receipt.\ntoken ${key}\nNothing loud.`;
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] });
    };
    const draft = { draftId: 'said-draft', ids: [w.laptop.runtime.attachments.saveDraft('said-draft', { name: 'receipt.png' }, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])).id] };
    const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: typed, permission: 'auto', byUser: true, draft });
    await w.laptop.settle();
    await until(() => w.mini.fake.turns.length === 1, 'the design part starts on the Mac mini');
    const first = w.mini.fake.turns[0]!;
    expect(first.text).toContain(`${USER_SAID_HEADING}\n`);
    expect(first.text).toContain(`Make checkout feel like a receipt.\n${KEY_LINE_LEFT_OUT}\nNothing loud.`);
    expect(first.text).not.toContain(key);
    expect(first.text.endsWith(`${USER_SAID_END}\n\nRedraw the checkout page.`)).toBe(true);
    // Its picture went along in the sealed frames and is attached to its first message there.
    expect(first.attachments.map((a) => [a.name, a.kind])).toEqual([['receipt.png', 'image']]);
    const childId = (await w.mini.workspace.state()).sessions.find((s) => s.id !== session.id)!.id;
    expect(first.attachments[0]!.file.startsWith(w.mini.runtime.attachments.sessionDir(childId))).toBe(true);
    // Recorded there for a part it starts in turn; on the computer it was typed on, nothing was left out.
    expect(w.mini.runtime.recordOf(childId)!.userSaid!.messages[0]!.images).toHaveLength(1);
    expect(w.laptop.runtime.recordOf(session.id)!.messages[0]!.text).toContain(key);
  });

  it('a child there whose computer has something archived is still its parent\'s child: its head says so and its report comes back', async () => {
    const w = await world();
    // Anything archived on the Mac mini: its state then keeps only the links between sessions it shows.
    const old = await w.mini.runtime.registerProject(makeRepo(), 'Old');
    await w.mini.workspace.setArchived('project', old.id, true);
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'r1', text: 'The simulator would not start.', delta: 'The simulator would not start.', done: true });
    };
    let id = '';
    const session = await caller(w, async (turn) => {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the simulator tests.', title: 'Simulator tests', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(async () => (await childThere(w.mini, id)) !== undefined, 'the child starts on the Mac mini');
    await w.mini.settle();
    expect((await w.mini.workspace.state()).links.find((l) => l.childId === id)).toMatchObject({ parentId: session.id, kind: 'delegate' });
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    expect(w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text).toContain('Its last message: The simulator would not start.');
    // Its published head carries the link, so the laptop draws it under its caller.
    await w.mini.desk.held!.run();
    await until(async () => (await w.laptop.workspace.view()).links.some((l) => l.childId === id && l.parentId === session.id), 'the laptop reads the child\'s link from its head');
  });

  it('lists which computers have each project, and whether they take work', async () => {
    const w = await world();
    let listed: unknown[] = [];
    await caller(w, async (turn) => {
      listed = await turn.options.tools.listProjects();
    });
    expect(listed).toContainEqual(expect.objectContaining({ name: 'Shop', computers: [expect.objectContaining({ computer: 'Mac mini', has: 'yes' })] }));
  });

  it('feedback on a child\'s findings waits for its parent\'s computer, is asked for again until stored there, and is kept once, for an archived parent too', async () => {
    const w = await world();
    w.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `m${turn.n}`, text: 'Checked.', delta: '', done: true });
    let id = '';
    const parent = await caller(w, async (turn) => {
      if (turn.n > 1) return;
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Check it.', title: 'Check', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the parent hears the child finished');
    await w.laptop.settle();
    const finding = { id: 'f1', brief: 'Divides by zero.', priority: 'high' as const, blocking: true, refs: [], question: 'Can it be empty?' };
    w.mini.runtime.showCard(id, { type: 'card', id: 'round', roundFindings: { round: 1, rounds: 2, reviewer: 'Codex', verdict: 'findings', findings: [finding] } as never });
    const held = async () => (await w.mini.workspace.elsewhere()).outbox.filter((r) => r.as === 'feedback');
    const kept = async () => ((await w.laptop.workspace.storedDetail(parent.id))?.recordedReports ?? []).filter((t) => t.includes('Only on a first visit.'));

    // The parent's computer is asleep: written down here before the answer is done.
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    await w.mini.runtime.findingActions.act(id, 'round', 'f1', 'answer', 'Only on a first visit.');
    expect(await held()).toHaveLength(1);
    const report = (await held())[0]!;
    await w.mini.runtime.elsewhereReports.settled();
    expect(await held()).toHaveLength(1);

    // Awake, but it could not store it: not counted as delivered, so it stays held.
    await w.laptop.workspace.setArchived('session', parent.id, true);
    const update = w.laptop.workspace.updateElsewhere.bind(w.laptop.workspace);
    w.laptop.workspace.updateElsewhere = (change, session) => update(change, session && { ...session, detail: () => { throw new Error('disk full'); } });
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toHaveLength(1);
    expect(await kept()).toEqual([]);

    // Stored: taken off, there for the archived parent, and the same report sent again changes nothing.
    w.laptop.workspace.updateElsewhere = update;
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toEqual([]);
    expect(await kept()).toHaveLength(1);
    const again = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: report.id, fromId: id, toId: parent.id, as: 'feedback', text: report.text, completion: 'record' });
    expect(again).toMatchObject({ ok: true, result: { delivered: false } });
    expect(await kept()).toHaveLength(1);
  });

  it('a report held while the caller\'s computer cannot be reached is delivered once it can, and only once', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    w.mini.fake.script = () => undefined;
    let id = '';
    const session = await caller(w, async (turn) => {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Check it.', title: 'Check', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(async () => (await childThere(w.mini, id))?.state === 'running', 'the child runs there');
    await until(() => w.mini.fake.turns.length === 1, 'the remote agent starts its turn');
    // The laptop cannot be reached: every ask of it comes back unanswered, as Kestrel Connect says when it is asleep.
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    w.mini.fake.turns[0]!.emit({ type: 'message', id: 'held-report', text: '**Checked.**', delta: '**Checked.**', done: true });
    w.mini.fake.turns[0]!.done();
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.length === 1, 'the report is held there');
    expect(w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session'))).toBe(false);
    // Asked again while it is still away: the report stays.
    await w.mini.runtime.elsewhereReports.flush();
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(1);
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'))).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    expect((await w.laptop.workspace.elsewhere()).delivered).toHaveLength(1);
    expect(w.laptop.runtime.recordOf(session.id)?.messages.flatMap((m) => m.delegationReport ? [m.delegationReport] : [])).toEqual([
      { sessionId: id, title: 'Check', markdown: '**Checked.**' },
    ]);
  });
});

describe('what delegating to another computer refuses', () => {
  const delegateTo = async (w: World, task: Record<string, unknown>) => {
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run it.', title: 'Run it', ...task }] as never });
    });
    return result;
  };

  it('a name no computer of the account has, listing the computers', async () => {
    const w = await world();
    const r = await delegateTo(w, { machine: 'Linux box' });
    expect(r).toMatchObject({ isError: true, text: 'No computer of your account is called "Linux box". Its other computers: Mac mini.' });
  });

  it('a computer whose starts from other devices are off, in its own words, and nothing is left behind', async () => {
    const w = await world();
    await w.mini.runtime.remoteStarts.setAllowed(false);
    const r = await delegateTo(w, { machine: 'Mac mini' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Starting sessions on Mac mini from other devices is off in its Settings.');
    expect((await w.laptop.workspace.elsewhere()).children).toEqual([]);
    expect((await w.mini.workspace.state()).sessions).toEqual([]);
  });

  it('a computer that cannot be reached is named, and nothing runs here instead', async () => {
    const w = await world();
    await w.mini.desk.setEnabled(false);
    const r = await delegateTo(w, { machine: 'Mac mini' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Mac mini cannot be reached/);
    expect((await w.laptop.workspace.state()).sessions).toHaveLength(1);
  });

  it('a project that computer does not have', async () => {
    const w = await world();
    await w.laptop.runtime.registerProject(makeRepo(), 'Notes');
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Notes', brief: 'Tidy.', title: 'Tidy', machine: 'Mac mini' }] });
    });
    expect(result).toMatchObject({ isError: true, text: 'Mac mini does not have Notes. Clone it there first, or pick a project it has.' });
  });

  it('a start whose commit is not on that branch on origin, before anything is made there', async () => {
    const w = await world();
    const asked = await w.laptop.desk.remote.ask(w.mini.id(), 'session.start', {
      text: 'go',
      projectId: w.shopThere.id,
      startId: '3f2b8c1e-7d4a-4c9e-9a1b-2c3d4e5f6a7b',
      link: { parentId: 'p1', parentTitle: 'Caller', computer: 'MacBook Pro', kind: 'delegate', depth: 0 },
      from: { branch: 'main', sha: 'b'.repeat(40) },
    });
    expect(asked).toMatchObject({ ok: false, reached: true, reason: 'bbbbbbb is not on `main` on `origin` as Mac mini fetched it, so nothing was started. Push it there and delegate again.' });
    expect((await w.mini.workspace.state()).sessions).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).parents).toEqual([]);
  });

  it('a report about a child this computer did not start there', async () => {
    const w = await world();
    const asked = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: 'r1', fromId: 'c1', toId: 'p1', as: 'parent', text: 'done' });
    expect(asked).toMatchObject({ ok: false, reached: true, reason: 'No session here started, asked or waits on that session, so there is nobody here to tell.' });
    const waiter = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: 'r2', fromId: 'c1', toId: 'p1', as: 'waiter', text: 'done' });
    expect(waiter).toMatchObject({ ok: false, reached: true, reason: 'No session here started, asked or waits on that session, so there is nobody here to tell.' });
  });
});
