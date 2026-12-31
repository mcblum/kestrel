// The followups, between two real desks of one account (followups-sync.ts through the Connect module, the fake service
// and its relay; Matt, 2026-12-06: "There's just always one set of things."): a checklist a Mac mini session offered
// is listed on the laptop, a check made on the laptop reaches the Mac mini, two checks made on both at once both stand,
// and a followup written by hand and the pin travel too.
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKestrelServer } from '../../http.ts';
import { MAX_FIELDS, MAX_VALUE, mergeFields, stampSet } from '@kestrel/agent-contract/sidebar';
import { bookWithNew, keptFollowupId, MAX_FOLLOWUPS, placeKey, runnerField, withKeys } from '../../shared/account-followups.ts';
import { HOLD_NOT_RECORDED, RUN_CLAIM_UNREACHABLE, RUN_CLAIMED_ELSEWHERE, RUN_NOT_RECORDED, runClaimRefused } from '../../followups/claim.ts';
import { runList, runListOn } from '../../followups/held-ops.ts';
import { FOLLOWUP_STAYS_HERE } from '../../followups/plan-places.ts';
import { FollowupRuns, RUN_GONE } from '../../followups/runs.ts';
import { FollowupsService, PLAN_HAS_ITEM } from '../../followups/service.ts';
import { HELD_BY_HAND } from '../../followups/words.ts';
import { byHandsOf } from '../../shared/followup-plan-fields.ts';
import { ConnectDispatcher } from '../dispatcher.ts';
import { createProject } from '../../project-store.ts';
import { decisionRev, followupId } from '@kestrel/factories';
import { FOLLOWUP_STAYS } from '../../followups/over-connect.ts';
import type { FakeService } from './connect-fakes.ts';
import { ServiceRefusal } from './service.ts';
import { account, closeDesks, joinDesk, type Desk } from './two-desks.ts';
import { until } from '../../test-agent.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { newRun, parseWorkflow, workflowStep } from '@kestrel/agent-contract/workflows';
import { StepActions } from '../../workflows/step-actions.ts';
import { stepDeps } from '../../workflows/step-host.ts';
import { bookWithNewFactory } from '@kestrel/agent-contract/factories';
import { bookWithKept } from '../../followups/from-run.ts';
import { followupsPart, followupsSource } from './followups-sync.ts';

afterEach(closeDesks);

const lists = (desk: Desk) => new FollowupsService({ book: desk.workspace.followups, workspace: desk.workspace, runtime: desk.runtime });

/** Each desk's followups sent and read, the laptop's first. */
async function exchange(...desks: Desk[]) {
  for (const desk of desks) await desk.desk.followups!.run();
  for (const desk of desks) await desk.desk.followups!.run();
}

describe('followups, on two desks of one account', () => {
  it('a Mac mini session’s checklist is listed on the laptop, and checks made on both stand on both', async () => {
    const { laptop, mini } = await account();
    mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: '1. Merge the schema\n2. Merge the server', delta: '', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Plan the release' });
    await mini.settle();
    const turn = mini.runtime.recordOf(session.id)!.messages.find((m) => m.author === 'you')!.id!;
    await mini.runtime.updateFollowup(session, turn, () => ({ title: 'Release', items: [{ text: 'Merge the schema', checked: false }, { text: 'Merge the server', checked: false }] }));
    const there = lists(mini);
    const here = lists(laptop);
    const id = followupId(session.id, turn);
    expect((await there.view()).rows.map((r) => r.id)).toEqual([id]);

    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    await exchange(mini, laptop);
    const row = (await here.view()).rows.find((r) => r.id === id)!;
    expect(row).toMatchObject({ title: 'Release', sessionTitle: session.title, items: [{ checked: false }, { checked: false }] });

    // Both check a different item before either hears of the other's.
    await here.patch(row, { item: 0, checked: true });
    await there.patch({ id }, { item: 1, checked: true });
    await exchange(laptop, mini);
    for (const desk of [here, there]) expect((await desk.view()).rows.find((r) => r.id === id)!.items.map((i) => i.checked)).toEqual([true, true]);

    // An uncheck on the laptop travels too.
    await here.patch({ id }, { item: 1, checked: false });
    await exchange(laptop, mini);
    expect((await there.view()).rows.find((r) => r.id === id)!.items.map((i) => i.checked)).toEqual([true, false]);
  });

  it('a followup written by hand on the laptop, and the pin, are on the Mac mini; an edit there comes back', async () => {
    const { laptop, mini } = await account();
    const here = lists(laptop);
    const there = lists(mini);
    const made = await here.saveManual(null, { title: 'Before release', items: [{ text: 'Write the notes', checked: false }] });
    const id = made.pinned!;
    await exchange(laptop, mini);
    expect(await there.view()).toMatchObject({ pinned: id, rows: [{ id, title: 'Before release', sessionId: null }] });

    const original = { title: 'Before release', items: [{ text: 'Write the notes', checked: false }] };
    await there.saveManual(id, { original, edit: { title: 'Before the release', items: [{ text: 'Write the notes', checked: false }, { text: 'Post them', checked: false }] }, itemOrigins: [0, null] });
    await there.setPinned(null);
    await exchange(mini, laptop);
    expect(await here.view()).toMatchObject({ pinned: null, rows: [{ id, title: 'Before the release', items: [{ text: 'Write the notes' }, { text: 'Post them' }] }] });
  });

  it('notes written on one computer and details on the other both stand on both, and stay after a run’s refresh', async () => {
    const { laptop, mini } = await account();
    const [here, there] = [lists(laptop), lists(mini)];
    const id = (await here.saveManual(null, { title: 'Morning', items: [{ text: 'Media', checked: false, context: 'By hand' }, { text: 'Dump', checked: false }] })).pinned!;
    await exchange(laptop, mini);
    const opened = (await there.view()).rows[0]!;
    const edit = (n: number, more: object) => ({
      original: { title: 'Morning', items: opened.items.map((i, at) => ({ key: i.key, text: i.text, checked: false, ...(at === n ? { context: i.context ?? '', notes: '' } : {}) })) },
      edit: { title: 'Morning', items: opened.items.map((i, at) => ({ text: i.text, checked: false, ...(at === n ? more : {}) })) }, itemOrigins: [0, 1],
    });
    await there.saveManual(id, edit(0, { notes: 'Leave the files' }));
    await here.saveManual(id, edit(1, { context: 'Both sides' }));
    await exchange(mini, laptop, mini);
    for (const desk of [here, there]) expect((await desk.view()).rows[0]!.items).toMatchObject([{ text: 'Media', context: 'By hand', notes: 'Leave the files' }, { text: 'Dump', context: 'Both sides' }]);
  });

  it('an edit of long details through the HTTP route is taken whole', async () => {
    const { laptop } = await account();
    laptop.runtime.followups = lists(laptop);
    const items = Array.from({ length: 60 }, (_, n) => ({ text: `Item ${n}`, checked: false }));
    const id = (await lists(laptop).saveManual(null, { title: 'Long', items })).pinned!;
    const policy = { token: 'test-token', allowedOrigins: ['http://localhost:5173'], port: 0 };
    const server = createKestrelServer(laptop.workspace, policy, laptop.runtime, { followups: lists(laptop) });
    await server.listen();
    policy.port = (server.server.address() as AddressInfo).port;
    try {
      const body = JSON.stringify({ original: { title: 'Long', items }, edit: { title: 'Long', items: items.map((i) => ({ ...i, context: 'é'.repeat(700) })) }, itemOrigins: items.map((_, n) => n) });
      expect(Buffer.byteLength(body)).toBeGreaterThan(64 * 1024);
      const saved = await fetch(`http://127.0.0.1:${policy.port}/api/followups/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json', Origin: 'http://localhost:5173' }, body });
      expect([saved.status, saved.ok ? '' : await saved.text()]).toEqual([200, '']);
    } finally {
      await server.close();
    }
    expect((await lists(laptop).view()).rows[0]!.items[59]!.context).toBe('é'.repeat(700));
  });

  it('a check and an edit of a Mac mini session’s checklist, made through the laptop’s own HTTP route, reach the Mac mini', async () => {
    const { laptop, mini } = await account();
    mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: '1. Merge the schema', delta: '', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Plan the release' });
    await mini.settle();
    const turn = mini.runtime.recordOf(session.id)!.messages.find((m) => m.author === 'you')!.id!;
    const original = { title: 'Release', items: [{ text: 'Merge the schema', checked: false }] };
    await mini.runtime.updateFollowup(session, turn, () => original);
    const there = lists(mini);
    laptop.runtime.followups = lists(laptop);
    await there.view();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    await exchange(mini, laptop);

    // The laptop's window, as the page asks it: not forwarded to the Mac mini (which has no operation for it).
    const policy = { token: 'test-token', allowedOrigins: ['http://localhost:5173'], port: 0 };
    const server = createKestrelServer(laptop.workspace, policy, laptop.runtime);
    await server.listen();
    policy.port = (server.server.address() as AddressInfo).port;
    const patch = (body: unknown) => fetch(`http://127.0.0.1:${policy.port}/api/sessions/${encodeURIComponent(session.id)}/followup/${encodeURIComponent(turn)}`, {
      method: 'PATCH', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json', Origin: 'http://localhost:5173' }, body: JSON.stringify(body),
    });
    try {
      const checked = await patch({ item: 0, checked: true, outline: [['Merge the schema', 0]] });
      expect(checked.status).toBe(200);
      expect((await checked.json()).followup.items[0].checked).toBe(true);
      const edited = await patch({ original: { title: 'Release', items: [{ text: 'Merge the schema', checked: true }] }, edit: { title: 'Release', items: [{ text: 'Merge the schema', checked: true }, { text: 'Tag', checked: false }] }, itemOrigins: [0, null] });
      expect(edited.status).toBe(200);
    } finally {
      await server.close();
    }
    await exchange(laptop, mini);
    expect((await there.view()).rows.find((r) => r.id === followupId(session.id, turn))!.items.map((i) => [i.text, i.checked])).toEqual([['Merge the schema', true], ['Tag', false]]);
  });

  it('workflow runs on both computers at once keep one followup, from the store through the step, worked on from either', async () => {
    const { laptop, mini } = await account();
    const does = { action: 'followup', key: 'daily', title: 'Daily report', collection: 'items' };
    const parsed = parseWorkflow({ name: 'Daily', start: 'list', stages: { list: { does, retries: 0, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const report = async (desk: Desk) => {
      let run = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Daily' }, def: parsed.workflow, machine: desk.id(), lead: null, project: null, input: { kind: 'session', text: 'Go.' } as never, inFactory: { id: 'f1', name: 'Mine' } }, Date.now()), { type: 'started' }, Date.now()).run;
      await new StepActions({ ...stepDeps({ ws: desk.workspace } as unknown as Parameters<typeof stepDeps>[0]), current: async () => run }).pass([run], async (_id, event) => (run = workflowStep(run, event, Date.now()).run));
      expect(run).toMatchObject({ state: 'ended' });
    };
    for (const desk of [laptop, mini]) for (const id of ['a', 'b']) await desk.workspace.factoryStore.put('f1', 'items', id, { text: `Look at ${id}` }, 'test');
    await Promise.all([report(laptop), report(mini)]);
    await exchange(laptop, mini);
    const [here, there] = [lists(laptop), lists(mini)];
    for (const desk of [here, there]) expect((await desk.view()).rows).toMatchObject([{ title: 'Daily report', items: [{ text: 'Look at a' }, { text: 'Look at b' }] }]);

    // Checked on the laptop; the Mac mini's next run leaves it so, and checks off the one that is gone.
    await here.saveManual((await here.view()).rows[0]!.turn, { item: 0, checked: true });
    await exchange(laptop, mini);
    await mini.workspace.factoryStore.delete('f1', 'items', 'b');
    await report(mini);
    await exchange(mini, laptop);
    expect((await here.view()).rows).toMatchObject([{ items: [{ checked: true, source: { state: 'open' } }, { checked: true, source: { state: 'done' } }] }]);
  });

  it('a workflow lists the replacement for a chosen action whose session was archived on another computer, and not before', async () => {
    const { laptop, mini } = await account();
    const decision = { options: [{ id: 'more', label: 'Add memory' }, { id: 'less', label: 'Run fewer jobs' }] };
    const parsed = parseWorkflow({ name: 'Daily', start: 'list', stages: { list: { does: { action: 'followup', key: 'daily', title: 'Daily', collection: 'items' }, retries: 0, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const report = async (fields: Record<string, unknown>) => {
      await laptop.workspace.factoryStore.put('f1', 'items', 'a', fields as never, 'test');
      let run = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Daily' }, def: parsed.workflow, machine: laptop.id(), lead: null, project: null, input: { kind: 'session', text: 'Go.' } as never, inFactory: { id: 'f1', name: 'Mine' } }, Date.now()), { type: 'started' }, Date.now()).run;
      await new StepActions({ ...stepDeps({ ws: laptop.workspace } as unknown as Parameters<typeof stepDeps>[0]), current: async () => run }).pass([run], async (_id, event) => (run = workflowStep(run, event, Date.now()).run));
      expect(run).toMatchObject({ state: 'ended' });
    };
    await report({ text: 'What now?', decision });
    const here = lists(laptop);
    const row = async () => (await here.view()).rows[0]!;
    const { id, turn, items: [asked] } = await row();
    await here.saveManual(turn, { choose: { key: asked!.key, option: 'more', rev: decisionRev(asked!) } });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const worker = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add memory' });
    await mini.settle();
    const heard = async () => { await mini.desk.held!.run(); await laptop.desk.replica!.run(); };
    await heard();
    await here.patch({ id }, { runSessionId: 'lead' });
    await here.saveManual(turn, { launchKey: (await row()).items[0]!.launchKey, launchedSessionId: worker.id });

    await report({ text: 'Replace the worker', decision: null });
    expect((await row()).items[0]).toMatchObject({ text: 'What now?', choice: { label: 'Add memory' } });
    await mini.runtime.archiveSession(worker.id);
    await heard();
    await until(async () => (await laptop.workspace.view()).archived.sessions.some((s) => s.id === worker.id));
    expect((await laptop.workspace.state()).archived.sessions).toEqual([]);
    await report({ text: 'Replace the worker', decision: null });
    const now = (await row()).items[0]!;
    expect(now).toMatchObject({ text: 'Replace the worker', checked: false });
    expect(now).not.toHaveProperty('choice');
  });

  it('an older Kestrel’s check of an unanswered question reaches the others and counts on none of them', async () => {
    const { laptop, mini } = await account();
    const decision = { options: [{ id: 'more', label: 'Add memory' }, { id: 'less', label: 'Run fewer jobs' }] };
    await laptop.workspace.followups.change((book, now) => bookWithKept(book, { factory: 'f1', key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items: [{ id: 'a', text: 'What now?', decision }] }, now));
    await exchange(laptop, mini);
    const [here, there] = [lists(laptop), lists(mini)];
    const item = async (desk: FollowupsService) => (await desk.view()).rows[0]!.items[0]!;
    const { key } = await item(there);
    const { id, turn } = (await there.view()).rows[0]!;
    // The write itself, as a Kestrel that knows no questions makes it, on a computer whose clock is ahead.
    await mini.workspace.followups.change((book, now) => ({ book: stampSet(book, { [`f|${id}|i|${key}|checked`]: true }, now + 60_000), answer: null }));
    await exchange(mini, laptop);
    expect((await laptop.workspace.followups.book())[`f|${id}|i|${key}|checked`]![1]).toBe(true);
    for (const desk of [here, there]) expect((await item(desk)).checked).toBe(false);
    await here.saveManual(turn, { choose: { key, option: 'less', rev: decisionRev(await item(here)) } });
    await exchange(laptop, mini);
    for (const desk of [here, there]) expect(await item(desk)).toMatchObject({ checked: false, choice: { option: 'less' } });
    await there.saveManual(turn, { item: 0, checked: true });
    await exchange(mini, laptop);
    for (const desk of [here, there]) expect((await item(desk)).checked).toBe(true);
  });

  it('a followup kept by a factory whose every project is kept off never leaves the computer', async () => {
    const { laptop } = await account();
    const factory = (id: string, repo: string) => laptop.workspace.agents.change((book, now) => ({ book: bookWithNewFactory(book, id, { at: now, by: laptop.id() }, { name: id, projects: [repo] }, now), answer: undefined }));
    await factory('private', 'example.com/team/secret');
    await factory('shared', 'example.com/team/open');
    for (const id of ['private', 'shared']) await laptop.workspace.followups.change((book, now) => bookWithKept(book, { factory: id, key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items: [{ id: 'a', text: 'Look' }] }, now));
    const part = followupsPart(followupsSource(laptop.workspace));
    const names = await part.context({ id: laptop.id(), name: 'MacBook Pro' }, ['example.com/team/secret']);
    const sent = Object.keys(part.outgoing(await laptop.workspace.followups.book(), names));
    expect(sent.some((key) => key.includes(keptFollowupId('shared', 'daily')))).toBe(true);
    expect(sent.some((key) => key.includes(keptFollowupId('private', 'daily')))).toBe(false);
  });

  /** The desk's followups and their runs, as start-server.ts has them; again for a restart. */
  const running = (desk: Desk) => {
    desk.runtime.followups?.close();
    const own = (desk.runtime.followups = lists(desk));
    own.runs = desk.runtime.followupRuns = new FollowupRuns(desk.persistence, desk.workspace, desk.runtime, own);
  };
  /** The desk no longer reads the account when the service says something changed: only when it asks. */
  const deaf = (...desks: Desk[]) => {
    for (const { desk } of desks) for (const sync of [desk.followups!, desk.replica!]) vi.spyOn(sync, 'kick').mockImplementation(() => undefined);
  };
  /** A start on this desk that wins its claim and then fails before the book says it runs. */
  const failsAfterClaim = async (desk: Desk, id: string) => {
    const patch = vi.spyOn(desk.runtime.followups!, 'patch').mockRejectedValueOnce(new Error('disk full'));
    await expect(desk.runtime.held.perform('followups.run', { id })).rejects.toThrow('disk full');
    patch.mockRestore();
  };
  /** A checklist both desks have, neither running it, each desk able to run one. */
  const shared = async (whileAlone?: (laptop: Desk, id: string, service: FakeService) => Promise<void>) => {
    let id = '';
    const a = await account({}, {}, async (laptop, service) => {
      running(laptop);
      id = (await laptop.runtime.followups!.saveManual(null, { title: 'Release', items: [{ text: 'Merge the schema', checked: false }] })).pinned!;
      await whileAlone?.(laptop, id, service);
    });
    running(a.mini);
    await exchange(a.laptop, a.mini);
    const run = (desk: Desk) => desk.runtime.held.perform('followups.run', { id });
    const runOn = async (desk: Desk) => (await desk.runtime.followups!.view()).rows.find((r) => r.id === id)!.runSessionId;
    return { ...a, id, run, runOn };
  };

  it('two computers asked to run one list before either hears of the other: one starts it, and the other finds that run once their books meet', async () => {
    const { laptop, mini, run, runOn } = await shared();
    deaf(laptop, mini);
    const asked = await Promise.allSettled([run(laptop), run(mini)]);
    expect(asked.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = asked.find((a) => a.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason.message).toBe(RUN_CLAIMED_ELSEWHERE);
    expect(laptop.fake.starts.length + mini.fake.starts.length).toBe(1);
    const loser = asked[0]!.status === 'rejected' ? laptop : mini;
    expect(await runOn(loser)).toBeUndefined();
    const { value } = asked.find((a) => a.status === 'fulfilled') as PromiseFulfilledResult<unknown>;
    // The books meet, but the loser has not read the winner's sessions: the claim says who runs it.
    await exchange(laptop, mini);
    expect(await runOn(loser)).toBe((value as { sessionId: string }).sessionId);
    expect(await run(loser)).toEqual(value);
    expect(laptop.fake.starts.length + mini.fake.starts.length).toBe(1);
  });

  it('a list is run by the computer chosen for its orchestrator, as it is on the one that asked, which has the run at once', async () => {
    const { laptop, mini, id, runOn } = await shared();
    deaf(laptop, mini);
    const items = (await laptop.runtime.followups!.view()).rows.find((r) => r.id === id)!.items;
    await laptop.runtime.followups!.saveManual(id, { original: { title: 'Release', items }, edit: { title: 'Release', items: [{ text: 'Merge the schema', checked: false }, { text: 'Write the notes', checked: false }] }, itemOrigins: [0, null] });
    const ask = () => runListOn({ held: laptop.runtime.held, elsewhere: laptop.runtime.elsewhere, stays: async () => false }, id, mini.id(), 'One orchestrator.');
    const { sessionId } = (await ask()) as { sessionId: string };
    await mini.settle();
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([0, 1]);
    expect(mini.fake.turns[0]!.text + JSON.stringify(mini.fake.starts[0])).toContain('Write the notes');
    expect(await runOn(laptop)).toBe(sessionId);
    expect((await laptop.runtime.followups!.view()).rows.find((r) => r.id === id)!.plan?.instructions).toEqual({ text: 'One orchestrator.', from: 'run' });
    // Asked again, it is that run; and another computer does not start one of its own.
    expect(await ask()).toEqual({ sessionId });
    expect(mini.fake.starts).toHaveLength(1);
  });

  it('instructions that hold a key never leave this computer, whichever way the run is asked for', async () => {
    const perform = vi.fn(async () => ({}));
    const syncRuns = vi.fn(async () => []);
    const words = `Use ghp_${'a1B2'.repeat(9)}`;
    await expect(runListOn({ held: { perform } as never, elsewhere: { syncRuns }, stays: async () => false }, 'list', 'mini', words)).rejects.toThrow(/key/);
    await expect(runList({ perform } as never, { id: 'list', instructions: words })).rejects.toThrow(/key/);
    expect(perform).not.toHaveBeenCalled();
    expect(syncRuns).not.toHaveBeenCalled();
  });

  it('a list goes to no other computer that takes no starts, that would run it twice, or when it stays on this one', async () => {
    const { laptop, mini, id, run } = await shared();
    const ask = (stays = false) => runListOn({ held: laptop.runtime.held, elsewhere: laptop.runtime.elsewhere, stays: async () => stays }, id, mini.id());
    await expect(ask(true)).rejects.toThrow(FOLLOWUP_STAYS_HERE);
    await mini.runtime.remoteStarts.setAllowed(false);
    await expect(ask()).rejects.toThrow(/start/i);
    await mini.runtime.remoteStarts.setAllowed(true);
    deaf(laptop, mini);
    await run(laptop);
    await expect(ask()).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(mini.fake.starts).toHaveLength(0);
  });

  it('a plan is changed and confirmed from either computer, two changes at once both stand, and only the one that runs the list starts its work', async () => {
    const { laptop, mini, id, runOn } = await shared();
    const row = async (desk: Desk) => (await desk.runtime.followups!.view()).rows.find((r) => r.id === id)!;
    await laptop.runtime.followups!.saveManual(id, { original: { title: 'Release', items: (await row(laptop)).items }, edit: { title: 'Release', items: [{ text: 'Merge the schema', checked: false }, { text: 'Write the notes', checked: false }] }, itemOrigins: [0, null] });
    const keys = (await row(laptop)).items.map((i) => i.key!);
    laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.followupPlan({ tracks: keys.map((key, i) => ({ steps: [{ name: ['Merge it', 'Write it up'][i], by: 'session', items: [key] }] })) });
    };
    await laptop.runtime.held.perform('followups.run', { id });
    await laptop.settle();
    laptop.fake.script = () => undefined;
    await exchange(laptop, mini);
    await laptop.desk.held!.run();
    await mini.desk.replica!.run();
    expect((await row(mini)).plan).toEqual((await row(laptop)).plan);
    const boxOf = async (name: string) => Object.values((await row(laptop)).plan!.boxes).find((b) => b.name === name)!;
    // The laptop leaves one item out while the Mac mini, which has not heard, names the other's box.
    deaf(laptop, mini);
    const second = await boxOf('Write it up');
    await laptop.runtime.held.perform('followups.plan', { id, change: { do: 'pick', items: [keys[0]!], on: false } });
    await mini.runtime.held.perform('followups.plan', { id, change: { do: 'box', box: second.id, set: { name: 'Notes' } } });
    await exchange(laptop, mini);
    for (const desk of [laptop, mini]) expect((await row(desk)).plan).toMatchObject({ picks: { [keys[0]!]: 'off', [keys[1]!]: 'on' }, boxes: { [second.id]: { name: 'Notes' } } });
    // Confirmed on the Mac mini: the laptop, which runs the list, starts it, and only what was chosen.
    await mini.runtime.held.perform('followups.plan', { id, change: { do: 'start', items: [keys[1]!] } });
    await exchange(mini, laptop);
    await laptop.settle();
    await laptop.runtime.followupRuns!.engine.run();
    await mini.runtime.followupRuns!.engine.run();
    expect((await row(laptop)).plan!.work).toMatchObject({ [second.id]: [{ state: 'started', items: [keys[1]] }] });
    expect((await laptop.workspace.state()).links).toMatchObject([{ parentId: await runOn(laptop), kind: 'delegate' }]);
    expect(mini.fake.starts).toHaveLength(0);
  });

  /** An item started by hand on a desk, as its window asks for it first; and who holds the item in that desk's book. */
  const byHand = async (desk: Desk, id: string, attempt = 'mine') => {
    const item = (await desk.runtime.followups!.view()).rows.find((r) => r.id === id)!.items[0]!.key!;
    return desk.runtime.held.perform('followups.plan', { id, change: { do: 'hold', item, attempt } });
  };
  const holdOn = async (desk: Desk, id: string) => {
    const item = (await desk.runtime.followups!.view()).rows.find((r) => r.id === id)!.items[0]!.key!;
    return byHandsOf(await desk.workspace.followups.book(), id, item)[0] ?? null;
  };
  /** The laptop reviews the one-item list, and starts its item when told to. */
  const planned = async (laptop: Desk, id: string, start: boolean) => {
    const key = (await laptop.runtime.followups!.view()).rows.find((r) => r.id === id)!.items[0]!.key!;
    laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.followupPlan({ tracks: [{ steps: [{ name: 'Merge it', by: 'session', items: [key] }] }] });
    };
    await laptop.runtime.held.perform('followups.run', { id });
    await laptop.settle();
    laptop.fake.script = () => undefined;
    if (start) await laptop.runtime.held.perform('followups.plan', { id, change: { do: 'start', items: [key] } });
    await laptop.runtime.followupRuns!.engine.run();
    await laptop.settle();
    return Object.values((await laptop.runtime.followups!.view()).rows.find((r) => r.id === id)!.plan!.work).flat();
  };

  it.each(['claimed', 'forgotten'] as const)('an item the run has started is not started by hand on a computer that never heard of the run (its claim %s)', async (claim) => {
    const { service, laptop, mini, id, runOn } = await shared();
    deaf(mini);
    expect(await planned(laptop, id, true)).toMatchObject([{ state: 'started' }]);
    if (claim === 'forgotten') service.held.forgetEndedExpectations();
    expect(await runOn(mini)).toBeUndefined();
    await expect(byHand(mini, id)).rejects.toThrow(PLAN_HAS_ITEM);
    expect(await holdOn(mini, id)).toBeNull();
    // It knows whom to ask from then on.
    expect(await runOn(mini)).toBe(await runOn(laptop));
  });

  it('an item the run has not started is held where the list runs, for a computer that had not heard of the run', async () => {
    const { laptop, mini, id } = await shared();
    deaf(laptop, mini);
    expect(await planned(laptop, id, false)).toEqual([]);
    await byHand(mini, id);
    expect(await holdOn(laptop, id)).toMatchObject({ id: 'mine' });
  });

  it('an item held by hand before the list is run elsewhere is left out of what that run starts', async () => {
    const { laptop, mini, id } = await shared();
    deaf(laptop, mini);
    await byHand(mini, id);
    expect(await holdOn(laptop, id)).toBeNull();
    const work = await planned(laptop, id, true).catch((error: Error) => error);
    expect(await holdOn(laptop, id)).toMatchObject({ id: 'mine' });
    expect(work instanceof Error ? [] : work).toEqual([]);
    expect((await laptop.workspace.state()).links).toEqual([]);
  });

  it('an item held by hand on one computer and not linked yet is refused on one with an older copy, which leaves that hold as it is', async () => {
    const { laptop, mini, id } = await shared();
    deaf(laptop, mini);
    await byHand(laptop, id, 'first');
    const held = await holdOn(laptop, id);
    expect(await holdOn(mini, id)).toBeNull();
    await expect(byHand(mini, id, 'second')).rejects.toThrow(HELD_BY_HAND);
    await exchange(mini, laptop, mini);
    for (const desk of [laptop, mini]) expect(await holdOn(desk, id)).toEqual(held);
    // Its window goes on: the refused one is in its way no more than before.
    const { items } = (await laptop.runtime.followups!.view()).rows.find((r) => r.id === id)!;
    await laptop.runtime.followups!.saveManual(id, { item: 0, launchKey: 'k', expectSession: null, outline: items.map((i) => [i.text, i.depth ?? 0]) });
    await laptop.runtime.followups!.saveManual(id, { launchKey: 'k', launchedSessionId: 's1', expectSession: null, launchAttempt: 'first' });
  });

  it('of two computers that hold one item by hand at the same moment, at most one goes on', async () => {
    const { laptop, mini, id } = await shared();
    deaf(laptop, mini);
    const asked = await Promise.allSettled([byHand(laptop, id, 'first'), byHand(mini, id, 'second')]);
    const refused = asked.flatMap((a) => (a.status === 'rejected' ? [(a.reason as Error).message] : []));
    expect(refused.length).toBeGreaterThan(0);
    expect(new Set(refused)).toEqual(new Set([HELD_BY_HAND]));
    // Whoever was refused holds nothing, so it can be started again once the other is through.
    await exchange(laptop, mini);
    const left = (await holdOn(laptop, id))?.id ?? null;
    expect(left).toBe(asked[0]!.status === 'fulfilled' ? 'first' : asked[1]!.status === 'fulfilled' ? 'second' : null);
  });

  /** Filling a record is some 20,000 fields, slow on a busy computer. */
  const FULL_RECORD_MS = 30_000;
  /** Newer followups on this desk that leave an older one no room in what it sends. */
  const fillRecord = async (desk: Desk) => {
    // Each checked item is a field of its own, so these fill the record to its last field.
    const newer = (checked: number) => withKeys({ title: 'Newer', items: Array.from({ length: Math.max(1, checked) }, (_, n) => ({ text: `Item ${n}`, checked: n < checked })) }, placeKey);
    const lists = [...Array.from({ length: Math.floor(MAX_FIELDS / 402) }, () => newer(400)), ...Array.from({ length: 201 }, () => newer(0))];
    await desk.workspace.followups.change((book, now) => ({
      book: mergeFields([book, ...lists.map((list, n) => bookWithNew({}, `n${n}`, { session: null, turn: `n${n}`, project: null, replyId: null, at: now + 1_000 - n }, list, now))]), answer: undefined,
    }));
  };

  it.each(['too large itself', 'with no room beside newer ones'] as const)('holds nothing by hand when the followup is left out of what this computer sends (%s), though the other has it from before', async (why) => {
    const { laptop, mini, id } = await shared();
    deaf(laptop, mini);
    if (why === 'too large itself') await laptop.workspace.followups.set({ [`f|${id}|description`]: 'x'.repeat(MAX_VALUE + 10) });
    else await fillRecord(laptop);
    await expect(byHand(laptop, id)).rejects.toThrow(HOLD_NOT_RECORDED);
    expect(await holdOn(laptop, id)).toBeNull();
    await exchange(laptop, mini);
    expect((await mini.runtime.followups!.view()).rows.map((r) => r.id)).toContain(id);
  }, FULL_RECORD_MS);

  it('holds nothing by hand when the hold was sent and newer followups then took its room, before the start is let through', async () => {
    const { laptop, mini, id } = await shared();
    deaf(laptop, mini);
    const sync = laptop.desk.syncRuns.bind(laptop.desk);
    const sent: (boolean | undefined)[] = [];
    const syncs = vi.spyOn(laptop.desk, 'syncRuns').mockImplementation(async () => {
      const devices = await sync();
      const { items } = (await laptop.runtime.followups!.view()).rows.find((r) => r.id === id)!;
      const held = await holdOn(laptop, id);
      sent.push(held ? laptop.desk.holdSent(id, items[0]!.key!, held) : undefined);
      if (sent.length === 1) await fillRecord(laptop);
      return devices;
    });
    await expect(byHand(laptop, id)).rejects.toThrow(HOLD_NOT_RECORDED);
    syncs.mockRestore();
    expect(sent).toEqual([true, false]);
    expect(await holdOn(laptop, id)).toBeNull();
    await exchange(laptop, mini);
    expect(await holdOn(mini, id)).toBeNull();
  }, FULL_RECORD_MS);

  it('holds nothing by hand while another computer has claimed the run, or while the account cannot say', async () => {
    const { service, laptop, mini, id } = await shared();
    service.held.down = true;
    await expect(byHand(mini, id)).rejects.toThrow(RUN_CLAIM_UNREACHABLE);
    expect(await holdOn(mini, id)).toBeNull();
    service.held.down = false;
    // The books can be read, and the claims cannot.
    const claims = vi.spyOn(mini.desk, 'runClaimedBy').mockResolvedValueOnce(undefined);
    await expect(byHand(mini, id)).rejects.toThrow(RUN_CLAIM_UNREACHABLE);
    claims.mockRestore();
    await failsAfterClaim(laptop, id);
    await expect(byHand(mini, id)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(await holdOn(mini, id)).toBeNull();
    await byHand(laptop, id);
    expect(await holdOn(laptop, id)).toMatchObject({ id: 'mine' });
  });

  it('a computer whose start failed right after the claim starts it on a retry, after a restart too, and no other does', async () => {
    const { laptop, mini, id, run } = await shared();
    await failsAfterClaim(laptop, id);
    running(laptop);
    await expect(run(mini)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(await run(laptop)).toEqual({ sessionId: expect.any(String) });
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([1, 0]);
  });

  it('a start that failed while this was the account\'s only computer is still its own once another joins', async () => {
    const { laptop, mini, run } = await shared((alone, id) => failsAfterClaim(alone, id));
    const asked = await Promise.allSettled([run(mini), run(laptop)]);
    expect(asked.map((a) => a.status)).toEqual(['rejected', 'fulfilled']);
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([1, 0]);
  });

  it('a start that failed alone with the service away gives way to the computer that joined and claimed it since', async () => {
    const { laptop, mini, run } = await shared(async (alone, id, service) => {
      service.held.down = true;
      await failsAfterClaim(alone, id);
      service.held.down = false;
    });
    const started = await run(mini);
    // Refused, or answered with the Mac mini's run when the book has it by now; never one of its own.
    const again = await run(laptop).catch((error: Error) => error.message);
    expect([started, RUN_CLAIMED_ELSEWHERE]).toContainEqual(again);
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([0, 1]);
  });

  it('a list whose computer was removed from the account can be run again on one that stayed, and is then that one\'s', async () => {
    const { laptop, mini, id, run, runOn } = await shared();
    expect(await run(mini)).toEqual({ sessionId: await runOn(mini) });
    await exchange(mini, laptop);
    // Still on the account: its run is asked of it, never started again here.
    expect(await run(laptop)).toEqual({ sessionId: await runOn(mini) });
    expect(laptop.fake.starts).toHaveLength(0);
    await laptop.desk.removeDevice(mini.id());
    expect(await run(laptop)).toEqual({ sessionId: await runOn(laptop) });
    expect(laptop.fake.starts).toHaveLength(1);
    expect(await laptop.desk.runClaimedBy(id)).toBe(laptop.id());
  });

  it('starts no list while the account cannot say whether another computer runs it, and writes nothing', async () => {
    const { service, laptop, run, runOn } = await shared();
    service.held.down = true;
    await expect(run(laptop)).rejects.toThrow(RUN_CLAIM_UNREACHABLE);
    expect(laptop.fake.starts).toHaveLength(0);
    expect(await runOn(laptop)).toBeUndefined();
    service.held.down = false;
    expect(await run(laptop)).toEqual({ sessionId: await runOn(laptop) });
  });

  it('says that the service refused the claim, and why, starts nothing and writes nothing; the list runs once it is taken', async () => {
    const { service, laptop, id, run, runOn } = await shared();
    service.held.legacyNotices = true;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(run(laptop)).rejects.toThrow(runClaimRefused('notices.expired is required.'));
      expect(logged.mock.calls).toEqual([['[kestrel] Kestrel Connect refused the claim of a followup (400 bad-request): notices.expired is required.']]);
    } finally {
      logged.mockRestore();
    }
    expect(laptop.fake.starts).toHaveLength(0);
    expect(await runOn(laptop)).toBeUndefined();
    expect(await laptop.runtime.followups!.runnerOf(id)).toBeNull();
    expect(await laptop.desk.runClaimedBy(id)).toBeNull();
    service.held.legacyNotices = false;
    expect(await run(laptop)).toEqual({ sessionId: await runOn(laptop) });
    expect(laptop.fake.starts).toHaveLength(1);
  });

  it('says that the account has no room for another claim, never that another computer is starting the list', async () => {
    const { service, laptop, mini, run, runOn } = await shared();
    const claim = { limit: 60, retry: false, generation: service.held.generation };
    for (let n = 0; n < 100; n++) await service.held.call(mini.id(), 'PUT', `/expectations/other-${n}`, claim);
    await expect(run(laptop)).rejects.toThrow(runClaimRefused('The account has too many active expectations.'));
    expect(laptop.fake.starts).toHaveLength(0);
    expect(await runOn(laptop)).toBeUndefined();
  });

  it('says that the service refused when it will not even say who runs the list', async () => {
    const { service, laptop, run, runOn } = await shared();
    const call = service.held.call.bind(service.held);
    vi.spyOn(service.held, 'call').mockImplementation(async (device, method, path, body) => {
      if (path.startsWith('/expectations?')) throw new ServiceRefusal(403, 'not-allowed', 'This device may not read that.');
      return call(device, method, path, body);
    });
    await expect(run(laptop)).rejects.toThrow(runClaimRefused('This device may not read that.'));
    expect(laptop.fake.starts).toHaveLength(0);
    expect(await runOn(laptop)).toBeUndefined();
  });

  it('the account\'s only computer runs its list though the service refuses the claim', async () => {
    let started: unknown;
    await shared(async (alone, id, service) => {
      service.held.legacyNotices = true;
      started = await alone.runtime.held.perform('followups.run', { id });
      expect(alone.fake.starts).toHaveLength(1);
      service.held.legacyNotices = false;
    });
    expect(started).toEqual({ sessionId: expect.any(String) });
  });

  it('starts no list after Kestrel is opened again offline, when the account had another computer, and writes nothing', async () => {
    const { service, laptop, run, runOn } = await shared();
    service.held.down = true;
    const again = await laptop.restartOffline();
    // Nothing of the keyring is open: only the list kept from before says there is another computer.
    expect(again.keys.memberIds()).toEqual([]);
    await expect(run(laptop)).rejects.toThrow(RUN_CLAIM_UNREACHABLE);
    expect(laptop.fake.starts).toHaveLength(0);
    expect(await runOn(laptop)).toBeUndefined();
  });

  it('a computer that never heard of a run does not start a second one once the service has forgotten the claim', async () => {
    const { service, laptop, mini, run, runOn } = await shared();
    deaf(mini);
    const started = await run(laptop);
    expect(service.held.forgetEndedExpectations()).toBe(1);
    expect(await runOn(mini)).toBeUndefined();
    // Neither the run nor its session is known here: the account's book is read before anything starts.
    await expect(run(mini)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    // And from then on the computer that runs it is asked.
    expect(await run(mini)).toEqual(started);
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([1, 0]);
  });

  it('a run passed on from a removed computer stays with the one that took it once the first claim is forgotten', async () => {
    const a = await shared();
    const { service, relay, laptop, mini, run, runOn } = a;
    const studio = await joinDesk(service, relay, laptop, 'Studio');
    running(studio);
    await run(mini);
    await exchange(mini, laptop, studio);
    const first = await runOn(studio);
    await laptop.desk.removeDevice(mini.id());
    await until(() => studio.desk.keys.member(mini.id()) === null, 'the studio hears the Mac mini was removed');
    deaf(studio);
    const taken = await run(laptop);
    expect(await runOn(studio)).toBe(first);
    // The first claim goes; the one it passed to stays, where nothing leads to it any more.
    expect(service.held.forgetEndedExpectations(1)).toBe(1);
    await expect(run(studio)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(await run(studio)).toEqual(taken);
    expect([laptop.fake.starts.length, studio.fake.starts.length]).toEqual([1, 0]);
  });

  it('starts no session before the account has the run, and gives way to a computer that ran the list meanwhile', async () => {
    const { service, laptop, mini, run, runOn } = await shared();
    deaf(laptop);
    const lists = laptop.runtime.followups!;
    const patch = lists.patch.bind(lists);
    // The service goes away between the claim and the send.
    vi.spyOn(lists, 'patch').mockImplementationOnce(async (...args) => {
      const saved = await patch(...args);
      service.held.down = true;
      return saved;
    });
    await expect(run(laptop)).rejects.toThrow(RUN_CLAIM_UNREACHABLE);
    expect(laptop.fake.starts).toHaveLength(0);
    // Still not: what is written down here has not left.
    await expect(run(laptop)).rejects.toThrow(RUN_CLAIM_UNREACHABLE);
    service.held.down = false;
    // Away for 30 days: the claim is forgotten, and nothing the account holds says the laptop meant to run it.
    service.held.forgetEndedExpectations();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await run(mini);
    await expect(run(laptop)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(await run(laptop)).toEqual(started);
    expect(await runOn(laptop)).toBe((started as { sessionId: string }).sessionId);
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([0, 1]);
  });

  it('who runs a list reaches the account when its checklist does not fit the record, so an older copy elsewhere starts no second one', async () => {
    const { service, laptop, mini, id, run, runOn } = await shared();
    deaf(mini);
    // Too large for a record since the Mac mini read it: the checklist is left out of what the laptop sends, whole.
    await laptop.workspace.followups.set({ [`f|${id}|description`]: 'x'.repeat(MAX_VALUE + 10) });
    const started = await run(laptop);
    service.held.forgetEndedExpectations();
    await expect(run(mini)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(await runOn(mini)).toBeUndefined();
    expect(await run(mini)).toEqual(started);
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([1, 0]);
  });

  /** Enough newer followups on this desk only that a pass lets go of every older one. */
  const crowd = async (desk: Desk) => {
    const items = withKeys({ title: 'Newer', items: [{ text: 'x', checked: false }] }, placeKey);
    await desk.workspace.followups.change((book, now) => {
      let out = book;
      for (let n = 0; n < MAX_FOLLOWUPS; n++) out = bookWithNew(out, `x${n}`, { session: null, turn: `x${n}`, project: null, replyId: null, at: now + 1_000 + n }, items, now);
      return { book: out, answer: undefined };
    });
    await desk.desk.followups!.run();
  };

  it('a list only the computer that runs it let go of still answers its run to another, until it is archived or its session is deleted', async () => {
    const { laptop, mini, id, run } = await shared();
    deaf(laptop, mini);
    const started = (await run(laptop)) as { sessionId: string };
    // The Mac mini hears who runs it and keeps its checklist; the laptop lets go of its own.
    await mini.desk.followups!.run();
    await crowd(laptop);
    expect((await laptop.runtime.followups!.view()).rows.some((r) => r.id === id)).toBe(false);
    expect((await mini.runtime.followups!.view()).rows.some((r) => r.id === id)).toBe(true);
    expect(await run(mini)).toEqual(started);
    expect(await run(laptop)).toEqual(started);
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([1, 0]);

    // The same refusals as for a list still here: archived, or kept off Connect.
    const letGo = vi.spyOn(laptop.runtime.followups!, 'letGoOf');
    const source = { session: null, project: null, key: false, archived: false };
    letGo.mockResolvedValue({ ...source, archived: true });
    await expect(run(mini)).rejects.toThrow('Restore this followup before running it.');
    letGo.mockResolvedValue({ ...source, key: true });
    await expect(run(mini)).rejects.toThrow(FOLLOWUP_STAYS);
    letGo.mockRestore();

    await laptop.settle();
    await laptop.runtime.deleteSession(started.sessionId);
    await expect(run(mini)).rejects.toThrow(RUN_GONE);
    expect([laptop.fake.starts.length, mini.fake.starts.length]).toEqual([1, 0]);
  });

  it('starts no session when the record the account took does not hold this run', async () => {
    const { laptop, id, run } = await shared();
    const sync = laptop.desk.followups!;
    const hasSent = vi.spyOn(sync, 'hasSent').mockReturnValueOnce(false);
    await expect(run(laptop)).rejects.toThrow(RUN_NOT_RECORDED);
    expect(laptop.fake.starts).toHaveLength(0);
    const { sessionId } = (await run(laptop)) as { sessionId: string };
    hasSent.mockRestore();
    expect(sync.hasSent(runnerField(id), { session: sessionId, machine: laptop.id() })).toBe(true);
    expect(sync.hasSent(runnerField(id), { session: 'another', machine: laptop.id() })).toBe(false);
  });

  it('a run read from the account but not saved is read again before a claim is trusted', async () => {
    const { service, laptop, mini, run } = await shared();
    deaf(mini);
    const started = await run(laptop);
    service.held.forgetEndedExpectations();
    const save = vi.spyOn(mini.workspace.followups, 'saveBook').mockRejectedValueOnce(new Error('disk full'));
    await expect(run(mini)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(save.mock.calls.length).toBeGreaterThan(1);
    expect(await run(mini)).toEqual(started);
    expect(mini.fake.starts).toHaveLength(0);
  });

  it('a record that cannot be opened yet stops a start, and is read again once it can', async () => {
    const { service, laptop, mini, run } = await shared();
    deaf(mini);
    const started = await run(laptop);
    service.held.forgetEndedExpectations();
    const keyFor = vi.spyOn(mini.desk.keys, 'keyFor').mockImplementation(() => { throw new Error('no such key'); });
    await expect(run(mini)).rejects.toThrow(RUN_CLAIM_UNREACHABLE);
    keyFor.mockRestore();
    // The claim is the Mac mini's own by now, and still no proof.
    await expect(run(mini)).rejects.toThrow(RUN_CLAIMED_ELSEWHERE);
    expect(await run(mini)).toEqual(started);
    expect(mini.fake.starts).toHaveLength(0);
  });

  it('a phone that asks the laptop changes and runs a Mac mini session’s checklist: one book, and one orchestrator however it is asked', async () => {
    const { laptop, mini } = await account();
    const run = (desk: Desk) => {
      const own = (desk.runtime.followups = lists(desk));
      own.runs = desk.runtime.followupRuns = new FollowupRuns(desk.persistence, desk.workspace, desk.runtime, own);
      return own;
    };
    const [here, there] = [run(laptop), run(mini)];
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Plan the release' });
    await mini.settle();
    const turn = mini.runtime.recordOf(session.id)!.messages.find((m) => m.author === 'you')!.id!;
    await mini.runtime.updateFollowup(session, turn, () => ({ title: 'Release', items: [{ text: 'Merge the schema', checked: false }] }));
    const id = followupId(session.id, turn);
    await there.view();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    await exchange(mini, laptop);
    const phone = new ConnectDispatcher({ workspace: laptop.workspace, runtime: laptop.runtime, deviceId: laptop.id(), here: 'MacBook Pro', send: () => undefined, keptOff: () => [], sessionRoute: laptop.page.route, desk: { kindOf: () => 'phone' } });
    const ask = (op: string, args: Record<string, unknown>) => phone.answer('iphone', { op, args });
    try {
      // The laptop does not hold the session; the followup is the account's, so the write is made here and travels.
      expect(await ask('session.followupItem', { sessionId: session.id, turn, item: 0, checked: true, outline: [['Merge the schema', 0]] })).toMatchObject({ ok: true, result: { followup: { id, items: [{ checked: true }] } } });
      await exchange(laptop, mini);
      // The page comes from the computer that holds the session, with its copy of the book.
      expect(await ask('session.read', { sessionId: session.id })).toMatchObject({ ok: true, result: { followups: [{ id, items: [{ checked: true }] }] } });
      await ask('session.followupItem', { sessionId: session.id, turn, item: 0, checked: false, outline: [['Merge the schema', 0]] });
      await exchange(laptop, mini);

      const started = (await there.runs!.start(id, undefined, async () => [{ id: null, name: 'This computer' }])) as { sessionId: string };
      await mini.settle();
      await mini.desk.held!.run();
      await laptop.desk.replica!.run();
      await exchange(mini, laptop);
      expect((await here.view()).rows.find((r) => r.id === id)!.runSessionId).toBe(started.sessionId);
      // Asked on the laptop, by a phone and by its own window: the Mac mini's run, and nothing started here.
      expect(await ask('followups.run', { id })).toEqual({ ok: true, result: { sessionId: started.sessionId } });
      expect(await laptop.runtime.held.perform('followups.run', { id })).toEqual({ sessionId: started.sessionId });
      expect(laptop.fake.starts).toHaveLength(0);
      expect(mini.fake.starts).toHaveLength(2);
    } finally {
      phone.close();
    }
  });
});
