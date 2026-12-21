// A request to another factory through the real runtime and the scripted test agent (Factories design, section 15, "A
// request to another factory"): factory_request is refused outside a stage; a Build stage asks the Infrastructure
// factory and waits; with no foreman that can run, the arrival waits on the user and the stage's session is told so;
// the user declines; the session's next turn starts with the outcome and the run takes up again. A stage session that
// delegates into the other factory's project is told once that a request exists, and the delegate is not refused.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { carriedText, sessionSentKey, stageNotRunningRefusal, sessionOriginRun, type CarriedOutcome } from '@kestrel/agent-contract/shared/factory-requests';
import { withExpect } from '@kestrel/agent-contract/shared/delegate-elsewhere';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const who: WhoDoesWhat = {
  presets: [{ id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false }],
  roles: { design: null, build: 'astra', review: null },
  instruction: '',
};

type ToolText = { text: string; isError?: boolean };

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  quiets.push(workspace, claude, codex);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-request-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter() }, dataDir, {});
  await turnFactoriesOn(runtime);
  const app = await runtime.registerProject(makeRepoWithOrigin('app'), 'app');
  await runtime.registerProject(makeRepoWithOrigin('config'), 'config');
  const products = await runtime.factories.create({ name: 'Products', projects: ['example.org/team/app'] });
  const infrastructure = await runtime.factories.create({ name: 'Infrastructure', projects: ['example.org/team/config'] });
  await runtime.whoDoesWhat.set(who);
  await runtime.workflows.save(null, { name: 'Ship it', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build what the input says.', to: [{ stage: 'end' }] } } }, products.id);
  const run = async () => (await runtime.workflows.view()).runs[0];
  return { workspace, claude, codex, runtime, app, run, infrastructure };
}

describe('a request to another factory through the runtime', () => {
  it('routes an ordinary session’s request through a read-only Codex foreman and returns the selected operation', async () => {
    const w = await world();
    const project = 'example.org/team/config';
    await w.runtime.whoDoesWhat.set({ ...who, orchestrate: 'astra', orchestrators: ['astra'] });
    await w.runtime.workflows.save(null, {
      name: 'Diagnostics', project, start: 'check',
      options: [{ id: 'operation', label: 'Operation', kind: 'choice', values: ['standard', 'inventory'], default: 'standard' }],
      stages: { check: { does: { role: 'build' }, prompt: 'Check inventory.', to: [{ stage: 'end' }] } },
    }, w.infrastructure.id);
    w.claude.script = async turn => {
      if (turn.n === 1) await turn.options.tools.factoryRequest({ factory: 'Infrastructure', project, request: 'Inspect inventory.', wait: true });
    };
    w.codex.script = async turn => {
      if (turn.options.sessionTools?.includes('foreman_route')) {
        await turn.options.tools.foremanRoute({ action: 'start', starts: [{ project, workflow: 'Diagnostics', options: { operation: 'inventory' } }] });
      } else {
        await turn.options.tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Inventory verified.' });
      }
    };
    await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Inspect', permission: 'auto', byUser: true });
    await quiet(async () => (await w.run())?.state === 'ended', 'the inventory check finished');
    expect(w.codex.starts[0]!.options.permission).toBe('readonly');
    expect((await w.run())!.options).toEqual({ operation: 'inventory' });
    expect(w.claude.turns.filter(t => t.text.includes('Inventory verified.'))).toHaveLength(1);
  });

  it('from a stage: waits on the user when nobody can route it, refuses a second ask while the run waits, and comes back once as the next turn', async () => {
    const w = await world();
    w.claude.script = async (turn) => {
      if (turn.n !== 1) return;
      await turn.options.tools.workflowStart({ workflow: 'Ship it', text: 'Ship the new service.' });
    };
    const asked: ToolText[] = [];
    w.codex.script = async (turn) => {
      if (turn.n === 1) asked.push((await turn.options.tools.factoryRequest({ factory: 'Infrastructure', request: 'A DNS entry for the new service.', wait: true })) as ToolText);
      turn.emit({ type: 'message', id: `b${turn.n}`, text: turn.n === 1 ? 'Asked.' : 'Taken up again.', delta: '', done: true });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Ship it', permission: 'auto', byUser: true });
    await quiet(async () => (await w.run())?.state === 'waiting', 'the run waiting on the request');
    expect(asked[0]!.isError).toBeFalsy();
    // The stage's session, while its run waits on the request, does not ask again for itself (past the run's bound).
    const stageSession = (await w.run())!.wait!.session!;
    const again = await w.runtime.workflowRunner.requestFrom(stageSession, { factory: 'Infrastructure', words: 'Another.', waits: true }).then(() => 'sent', (e: Error) => e.message);
    expect(again).toBe(stageNotRunningRefusal);
    expect(asked[0]!.text).toContain('End your turn');
    const run = (await w.run())!;
    expect(run.wait?.session).toBeTruthy();
    expect(run.ask).toBeFalsy();
    // Nobody can run Infrastructure's foreman here: the arrival waits on the user.
    const arrival = (await w.workspace.arrivals.list()).find((a) => a.source.kind === 'factory')!;
    await quiet(async () => (await w.workspace.arrivals.get(arrival.id))?.decision === 'asked', 'the arrival waiting on the user');
    expect(arrival.data).toMatchObject({ fromRun: run.id, waits: true, depth: 1 });
    // The user declines; the stage's session hears it once, as a turn, and the run is running again.
    await w.runtime.foreman.answerFor(arrival.id, { decline: 'We do not do DNS this week.' });
    await quiet(() => w.codex.turns.length >= 2, 'the stage told');
    expect(w.codex.turns[1]!.text).toContain('declined your request');
    expect(w.codex.turns[1]!.text).toContain('We do not do DNS this week.');
    await quiet(async () => (await w.run())?.state !== 'waiting', 'the run taken up');
    expect(w.codex.turns.filter((t) => t.text.includes('declined your request'))).toHaveLength(1);
  });

  it('tells a stage session that delegates into another factory\'s project, once, without refusing it', async () => {
    const w = await world();
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Ship it', text: 'Ship the new service.' });
    };
    const answers: ToolText[] = [];
    w.codex.script = async (turn) => {
      if (turn.n === 1 && turn.text.includes('You are the stage')) {
        answers.push((await turn.options.tools.spawn({ project: 'config', brief: 'Add a DNS entry.', title: 'DNS entry' })) as ToolText);
        answers.push((await turn.options.tools.spawn({ project: 'config', brief: 'Add another DNS entry.', title: 'Another DNS entry' })) as ToolText);
      }
      turn.emit({ type: 'message', id: `b${turn.n}`, text: 'Done.', delta: '', done: true });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Ship it', permission: 'auto', byUser: true });
    await quiet(() => answers.length === 2, 'both spawns answered');
    expect(answers.every((a) => !a.isError)).toBe(true);
    expect(answers[0]!.text).toContain('looked after by the factory "Infrastructure"');
    expect(answers[1]!.text).not.toContain('looked after by the factory');
    // The stage's opening carries the one sentence about asking another factory.
    expect(w.codex.turns.find((t) => t.text.includes('You are the stage'))!.text).toContain('ask that factory with factory_request');
  });

  it('preserves independent requests from a workflow lead and its delegates while bounding stage descendants', async () => {
    const w = await world();
    const ask = { factory: 'Infrastructure', words: 'Check capacity on a separate project.', waits: false };
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Ship it', text: 'Ship the new service.' });
    };
    w.codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.factoryRequest({ factory: 'Infrastructure', request: 'A DNS entry for the new service.', wait: true });
    };
    const lead = await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Ship it', permission: 'auto', byUser: true });
    await quiet(async () => (await w.run())?.state === 'waiting', 'the run waiting on its stage request');
    const stage = (await w.run())!.wait!.session!;
    const task = { projectId: w.app.id, brief: 'Check capacity.' };
    const { children: [leadChild] } = await w.workspace.delegate(lead.id, [task]);
    const { children: [stageChild] } = await w.workspace.delegate(stage, [task]);

    await expect(w.runtime.workflowRunner.requestFrom(lead.id, ask)).resolves.toMatchObject({ run: null });
    await expect(w.runtime.workflowRunner.requestFrom(leadChild!.id, ask)).resolves.toMatchObject({ run: null });
    await expect(w.runtime.workflowRunner.requestFrom(stageChild!.id, ask)).rejects.toThrow('Ask from its current stage');
    expect((await w.run())?.state).toBe('waiting');
  });

  it('from an ordinary session: the request is taken, the user declines it, and the session hears once, as its next turn', async () => {
    const w = await world();
    const answers: ToolText[] = [];
    w.claude.script = async (turn) => {
      if (turn.n === 1) answers.push((await turn.options.tools.factoryRequest({ factory: 'Infrastructure', request: 'One more CI runner for a week.', wait: true })) as ToolText);
      turn.emit({ type: 'message', id: `a${turn.n}`, text: turn.n === 1 ? 'Asked.' : 'Heard back.', delta: '', done: true });
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Plan the capacity change', permission: 'auto', byUser: true });
    await quiet(() => answers.length === 1, 'the tool answered');
    expect(answers[0]!.isError).toBeFalsy();
    expect(answers[0]!.text).toContain('End your turn now: the outcome comes back to you');
    const arrival = (await w.workspace.arrivals.list()).find((a) => a.source.kind === 'factory')!;
    expect(arrival.data).toMatchObject({ fromRun: sessionOriginRun(session.id), fromSession: session.id, waits: true, depth: 1 });
    await quiet(async () => (await w.workspace.arrivals.get(arrival.id))?.decision === 'asked', 'the arrival waiting on the user');
    await w.runtime.foreman.answerFor(arrival.id, { decline: 'Capacity is frozen.' });
    await quiet(() => w.claude.turns.length >= 2, 'the session told');
    expect(w.claude.turns[1]!.text).toContain('declined your request');
    expect(w.claude.turns[1]!.text).toContain('Capacity is frozen.');
    await w.runtime.factoryRequests.received({ arrival: arrival.id, factoryName: 'Infrastructure', run: sessionOriginRun(session.id), stage: null, outcome: { result: 'declined', summary: 'Again.', runs: [] } }, true);
    await quiet(() => true, 'nothing more');
    expect(w.claude.turns).toHaveLength(2);
    // Its own project's factory is not "another" factory.
    const own = await w.runtime.workflowRunner.requestFrom(session.id, { factory: 'Products', words: 'Something.', waits: false }).then(() => 'sent', (e: Error) => e.message);
    expect(own).toContain('workflow_start');
  });

  it('sends no title from a session moved into a project kept off Kestrel Connect after it started in a shared one', async () => {
    const w = await world();
    const config = (await w.workspace.state()).projects.find((p) => p.name === 'config')!;
    w.claude.script = async (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Noted.', delta: '', done: true });
    const session = await w.runtime.start({ agent: 'claude', projectId: config.id, prompt: 'Plan the move', permission: 'auto', byUser: true });
    await w.workspace.setLandedIn(session.id, w.app.id);
    w.runtime.connectKeptOff = (id) => id === w.app.id;
    // A third factory, so neither project's own factory is asked whichever one the session is read as in.
    await w.runtime.registerProject(makeRepoWithOrigin('ops'), 'ops');
    await w.runtime.factories.create({ name: 'Operations', projects: ['example.org/team/ops'] });
    await w.runtime.factoryRequests.sendFromSession({ session: session.id, words: 'One more CI runner.', title: 'Runner for config', factory: 'Operations', waits: false });
    const arrival = (await w.workspace.arrivals.list()).find((a) => a.source.kind === 'factory')!;
    expect(arrival.title).toBeUndefined();
    expect(arrival.text).not.toContain('Plan the move');
  });

  it('takes a later outcome from the computer that took the request through the real receive path, once, after the first was told', async () => {
    const w = await world();
    w.claude.script = async (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Noted.', delta: '', done: true });
    const session = await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Plan the capacity change', permission: 'auto', byUser: true });
    await quiet(() => w.claude.turns.length === 1, 'the first turn');
    // As sendFromSession leaves it when another computer took the request and the session waits for it.
    const worker = { id: 'node-1', name: 'Worker' };
    await w.workspace.writeSetting(sessionSentKey(session.id), JSON.stringify([{ arrival: 'a-r', factory: w.infrastructure.id, factoryName: 'Infrastructure', waits: true, machine: worker.id, at: Date.now() }]));
    await w.workspace.updateElsewhere((r) => withExpect(r, { whoId: session.id, targetId: 'a-r', targetTitle: 'Infrastructure', machine: worker, as: 'factory', at: Date.now() }));
    const report = (id: string, c: Partial<CarriedOutcome>, device = worker.id) => w.runtime.delegation.reportFromElsewhere(device, {
      reportId: id, fromId: 'a-r', toId: session.id, as: 'factory',
      text: carriedText({ arrival: 'a-r', factoryName: 'Infrastructure', run: sessionOriginRun(session.id), stage: null, ...c }),
    });
    expect(await report('r1', { outcome: { result: 'failed', summary: 'Puppet is missing.', runs: ['r9'] } })).toMatchObject({ delivered: true });
    await quiet(() => w.claude.turns.length === 2, 'told the first outcome');
    expect(w.claude.turns[1]!.text).toContain('Puppet is missing.');
    // Its run reopened by Retry stage and ended again: generation 1, from the same computer.
    expect(await report('r2', { outcome: { result: 'done', summary: 'Concurrency is 2.', runs: ['r9'] }, gen: 1 })).toMatchObject({ delivered: true });
    await quiet(() => w.claude.turns.length === 3, 'told the second outcome');
    expect(w.claude.turns[2]!.text).toContain('Concurrency is 2.');
    // The same generation again, an older one, or one from another computer: nothing more.
    await report('r3', { outcome: { result: 'done', summary: 'Concurrency is 2.', runs: ['r9'] }, gen: 1 });
    await report('r4', { outcome: { result: 'failed', summary: 'Puppet is missing.', runs: ['r9'] } });
    await expect(report('r5', { outcome: { result: 'done', summary: 'Forged.', runs: [] }, gen: 2 }, 'node-2')).rejects.toThrow('nobody here to tell');
    await quiet(() => true, 'nothing more');
    expect(w.claude.turns).toHaveLength(3);
  });

  it('keeps the outcome for a requester archived meanwhile, without a turn, and gives it to it after it is restored', async () => {
    const w = await world();
    const answers: ToolText[] = [];
    w.claude.script = async (turn) => {
      if (turn.n === 1) answers.push((await turn.options.tools.factoryRequest({ factory: 'Infrastructure', request: 'One more CI runner.', wait: true })) as ToolText);
      turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Done.', delta: '', done: true });
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Plan capacity', permission: 'auto', byUser: true });
    await quiet(() => answers.length === 1, 'the tool answered');
    const arrival = (await w.workspace.arrivals.list()).find((a) => a.source.kind === 'factory')!;
    await quiet(async () => (await w.workspace.arrivals.get(arrival.id))?.decision === 'asked', 'the arrival waiting on the user');
    expect(await w.runtime.archiveSession(session.id)).toBeNull();
    await w.runtime.foreman.answerFor(arrival.id, { decline: 'Capacity is frozen.' });
    await quiet(async () => (await w.runtime.factoryRequests.sentBySession(session.id))[0]?.told === true, 'the outcome delivered');
    // No turn while archived; the outcome is kept in its conversation's record.
    expect(w.claude.turns).toHaveLength(1);
    expect((await w.workspace.storedDetail(session.id))?.recordedReports?.join('\n') ?? '').toContain('Capacity is frozen.');
    // Restored and spoken to: its next turn carries the outcome.
    await w.workspace.setArchived('session', session.id, false);
    await w.runtime.reply(session.id, 'Where are we?', {});
    await quiet(() => w.claude.turns.length >= 2, 'the next turn');
    expect(w.claude.turns[1]!.text).toContain('Capacity is frozen.');
  });

  it('records one arrival for overlapping copies of one request, and never writes over one already decided', async () => {
    const w = await world();
    const infra = (await w.runtime.factories.own()).find((f) => f.name === 'Infrastructure')!;
    const source = { kind: 'factory' as const, name: 'a session', input: null, label: 'the session "x"' };
    const data = { fromRun: 'session:s-x', fromSession: 's-x', fromMachine: 'local', waits: true, depth: 1 };
    const [a, b] = await Promise.all([
      w.runtime.foreman.fromFactory(infra.id, source, 'request:same', 'Grow.', null, data),
      w.runtime.foreman.fromFactory(infra.id, source, 'request:same', 'Grow.', null, data),
    ]);
    expect(a.id).toBe(b.id);
    expect((await w.workspace.arrivals.list()).filter((x) => x.key === 'request:same')).toHaveLength(1);
    // The foreman takes it up (no runner here: it waits on the user); then it is decided.
    await quiet(async () => (await w.workspace.arrivals.get(a.id))?.decision === 'asked', 'the foreman took it');
    await w.workspace.arrivals.change(a.id, (held) => ({ write: { ...held!, decision: 'declined', reason: 'No.', updatedAt: held!.updatedAt + 1 }, answer: null }));
    const later = await w.runtime.foreman.fromFactory(infra.id, source, 'request:same', 'Grow.', null, data);
    expect(later.decision).toBe('declined');
    expect((await w.workspace.arrivals.get(a.id))?.decision).toBe('declined');
  });

  it('keeps an outcome for a requester archived while it is being delivered, and gives it after restore', async () => {
    const w = await world();
    const answers: ToolText[] = [];
    w.claude.script = async (turn) => {
      if (turn.n === 1) answers.push((await turn.options.tools.factoryRequest({ factory: 'Infrastructure', request: 'One more CI runner.', wait: true })) as ToolText);
      turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Done.', delta: '', done: true });
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.app.id, prompt: 'Plan capacity', permission: 'auto', byUser: true });
    await quiet(() => answers.length === 1, 'the tool answered');
    const arrival = (await w.workspace.arrivals.list()).find((a) => a.source.kind === 'factory')!;
    await quiet(async () => (await w.workspace.arrivals.get(arrival.id))?.decision === 'asked', 'the arrival waiting on the user');
    // Archived between the look that found it live and the news being queued.
    const queueNews = w.runtime.queueNews.bind(w.runtime);
    let archived = false;
    w.runtime.queueNews = async (s, text, from, card) => {
      if (!archived && s.id === session.id) {
        archived = true;
        expect(await w.runtime.archiveSession(session.id)).toBeNull();
      }
      return queueNews(s, text, from, card);
    };
    await w.runtime.foreman.answerFor(arrival.id, { decline: 'Capacity is frozen.' });
    await quiet(async () => (await w.runtime.factoryRequests.sentBySession(session.id))[0]?.told === true, 'the outcome delivered');
    expect(archived).toBe(true);
    const stored = await w.workspace.storedDetail(session.id);
    expect(JSON.stringify(stored?.inbox ?? [])).toContain('Capacity is frozen.');
    await w.workspace.setArchived('session', session.id, false);
    await w.runtime.reply(session.id, 'Where are we?', {});
    await quiet(() => w.claude.turns.length >= 2, 'the next turn');
    expect(w.claude.turns.slice(1).map((t) => t.text).join('\n')).toContain('Capacity is frozen.');
  });
});
