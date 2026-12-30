// `delegate`, `spawn` and `handoff` naming the model or the effort the user asked for: the session runs on exactly that,
// whatever its role or its caller would have given it, or not at all.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cleanWhoDoesWhat, type ToolResult } from '@kestrel/agent-contract';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, until, whenQuiet, type Turn } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const presets = [
  { id: 'deep', name: 'Deep', agent: 'claude', model: 'opus', effort: 'high', fast: false },
  { id: 'everyday', name: 'Everyday', agent: 'claude', model: 'sonnet', effort: '', fast: false },
  { id: 'astra', name: 'Astra', agent: 'codex', model: 'astra', effort: 'high', fast: false },
];
const TOOLS = ['delegate', 'spawn', 'handoff'] as const;
type Tool = (typeof TOOLS)[number];
type Task = Parameters<Turn['options']['tools']['delegate']>[0]['tasks'][number];

async function world(who: Record<string, unknown> = {}) {
  const workspace = new Workspace(memoryPersistence());
  const [claude, codex] = [new FakeAgents(), new FakeAgents()];
  claude.models = { fromSdk: true, models: [{ id: '', label: 'Default' }, { id: 'opus', label: 'Opus 5', efforts: ['low', 'high'] }, { id: 'sonnet', label: 'Sonnet 5', efforts: ['low', 'high', 'xhigh'] }, { id: 'haiku', label: 'Haiku 5' }] };
  codex.models = { fromSdk: true, models: [{ id: 'astra', label: 'Astra' }] };
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-named-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter() }, data);
  const app = await runtime.registerProject(makeRepo(), 'app');
  await runtime.registerProject(makeRepo(), 'docs');
  await runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets, roles: { build: 'deep' }, instruction: '', whenUnavailable: 'auto', ...who }, () => 'x'));
  const lead = await runtime.start({ agent: 'claude', projectId: app.id, prompt: 'go', permission: 'auto', model: 'opus', effort: 'low' });
  const settled = (check: () => boolean, what: string) => whenQuiet(check, what, workspace, claude, codex);
  await settled(() => claude.starts.length === 1, 'the lead');
  const host = runtime.delegation.hostFor(lead.id);
  const delegate = (task: Task): Promise<ToolResult> => host.delegate({ tasks: [{ project: 'docs', brief: 'Fix it.', title: 'Fix', ...task }] });
  /** The same words through each tool, for a session in docs. */
  const start = (tool: Tool, task: Task): Promise<ToolResult> =>
    tool === 'delegate' ? delegate(task) : tool === 'spawn' ? host.spawn({ project: 'docs', brief: 'Fix it.', title: 'Fix', ...task }) : host.handoff({ project: 'docs', summary: 'Fix it.', title: 'Fix', ...task });
  return { workspace, claude, codex, runtime, lead, settled, delegate, start, data, host };
}

it.each([['its id', 'sonnet'], ['its name, in any case', 'sonnet 5']])('starts the part on the model named by %s', async (_how, model) => {
  const w = await world();
  const answer = await w.delegate({ model });
  expect(answer.isError, answer.text).toBeFalsy();
  await w.settled(() => w.claude.starts.length === 2, 'the part');
  expect(w.claude.starts[1]!.options.model).toBe('sonnet');
});

it('keeps the role’s agent and effort, and only what the model can take of it', async () => {
  const w = await world();
  expect((await w.delegate({ role: 'build', model: 'sonnet' })).isError).toBeFalsy();
  await w.settled(() => w.claude.starts.length === 2, 'the part');
  expect(w.claude.starts[1]!.options).toMatchObject({ model: 'sonnet', effort: 'high' });
  await w.delegate({ role: 'build', model: 'haiku' });
  await w.settled(() => w.claude.starts.length === 3, 'the second part');
  expect(w.claude.starts[2]!.options.model).toBe('haiku');
  expect(w.claude.starts[2]!.options.effort).toBeFalsy();
});

it.each([['no role', {}], ['a role', { role: 'build' }]])('refuses a model the agent does not offer, with those it does, and starts nothing: %s', async (_what, task) => {
  const w = await world();
  const answer = await w.delegate({ ...task, model: 'astra' });
  expect(answer.isError).toBe(true);
  expect(answer.text).toMatch(/“astra” is not a model Claude.*offers.*Opus 5 \(opus\), Sonnet 5 \(sonnet\), Haiku 5 \(haiku\)/);
  expect((await w.workspace.state()).sessions).toHaveLength(1);
});

it.each([undefined, ' '])('left out (%j), a part runs as it always did', async (model) => {
  const w = await world();
  await w.delegate({ model });
  await w.delegate({ role: 'build', model });
  await w.settled(() => w.claude.starts.length === 3, 'both parts');
  expect(w.claude.starts[1]!.options.model).toBe('opus');
  expect(w.claude.starts[2]!.options).toMatchObject({ model: 'opus', effort: 'high' });
});

it('never gives the part to the role’s next preset when the named model cannot run', async () => {
  const w = await world({ fallbacks: { build: ['astra'] } });
  w.claude.script = (turn) => { if (turn.text.includes('Fix it.')) turn.emit({ type: 'failed', reason: 'You have hit your usage limit', kind: 'other' }); };
  await w.delegate({ role: 'build', model: 'sonnet' });
  await w.settled(() => w.claude.turns.some((t) => t.text.includes('usage limit')), 'the lead is told');
  expect(w.codex.starts).toHaveLength(0);
});

it('refuses a model for a review, which runs on the user’s reviewers', async () => {
  const w = await world();
  const child = await w.delegate({});
  const { id } = (JSON.parse(child.text.slice(child.text.indexOf('['))) as { id: string }[])[0]!;
  const host = w.runtime.delegation.hostFor(w.lead.id);
  for (const task of [{ role: 'review', session: id, effort: 'low' }, { role: 'review', project: 'app', brief: 'Read it.', model: 'sonnet' }]) {
    const answer = await host.delegate({ tasks: [task] });
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/leave model and effort out/i);
  }
});

describe.each(TOOLS)('%s', (tool) => {
  it.each([
    ['the model alone', { model: 'sonnet' }, { model: 'sonnet', effort: undefined }],
    ['the effort alone, on the usual model', { effort: 'high' }, { model: 'opus', effort: 'high' }],
    ['both, by the names the user sees', { model: 'Sonnet 5', effort: 'Extra High' }, { model: 'sonnet', effort: 'xhigh' }],
    ['neither', {}, { model: 'opus', effort: undefined }],
  ])('starts the session on %s', async (_what, task, runs) => {
    const w = await world();
    const answer = await w.start(tool, task);
    expect(answer.isError, answer.text).toBeFalsy();
    await w.settled(() => w.claude.starts.length === 2, 'the session');
    expect(w.claude.starts[1]!.options.model).toBe(runs.model);
    expect(w.claude.starts[1]!.options.effort).toBe(runs.effort);
  });

  it.each([
    ['a model it does not have', { model: 'gemini' }, /“gemini” is not a model Claude.*Opus 5 \(opus\)/],
    ['a model another agent has, saying which', { model: 'astra' }, /“astra” is not a model Claude.*Codex offers it: name agent "codex"/],
    ['an effort its model does not have', { effort: 'xhigh' }, /“xhigh” is not an effort level Opus 5 takes.*Low \(low\), High \(high\)/],
    ['any effort for a model without one', { model: 'haiku', effort: 'low' }, /Haiku 5 takes no effort level/],
  ])('refuses %s, and starts nothing', async (_what, task, says) => {
    const w = await world();
    const answer = await w.start(tool, task);
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(says);
    expect((await w.workspace.state()).sessions).toHaveLength(1);
  });

  it('keeps it when it leads others, and when Kestrel starts again', async () => {
    const w = await world({ orchestrators: ['deep'] });
    await w.start(tool, { model: 'sonnet', effort: 'xhigh' });
    await w.settled(() => w.claude.starts.length === 2, 'the session');
    const { id } = (await w.workspace.state()).sessions.find((s) => s.title === 'Fix')!;
    await w.runtime.delegation.hostFor(id).delegate({ tasks: [{ project: 'app', brief: 'Look.', title: 'Look' }] });
    await w.settled(() => w.claude.starts.length === 3, 'its own child');
    await w.runtime.reply(id, 'and then?');
    await w.settled(() => w.claude.turns.at(-1)!.text.includes('and then?'), 'its next turn');
    expect(w.claude.turns.at(-1)!.options).toMatchObject({ model: 'sonnet', effort: 'xhigh' });
    await w.runtime.shutdown();
    const next = new SessionRuntime(w.workspace, { claude: w.claude.adapter(), codex: w.codex.adapter() }, w.data);
    await next.recoverAfterRestart();
    await next.reply(id, 'go on');
    await w.settled(() => w.claude.turns.at(-1)!.text.includes('go on'), 'its turn after the restart');
    expect(w.claude.turns.at(-1)!.options).toMatchObject({ model: 'sonnet', effort: 'xhigh' });
  });
});

it.each(['delegate', 'spawn'] as const)('%s with a role: each replaces only its own part of what the role runs on', async (tool) => {
  const w = await world();
  await w.start(tool, { role: 'build', model: 'sonnet' });
  await w.settled(() => w.claude.starts.length === 2, 'the first');
  expect(w.claude.starts[1]!.options).toMatchObject({ model: 'sonnet', effort: 'high' });
  await w.start(tool, { role: 'build', effort: 'low' });
  await w.settled(() => w.claude.starts.length === 3, 'the second');
  expect(w.claude.starts[2]!.options).toMatchObject({ model: 'opus', effort: 'low' });
  expect(w.claude.starts[2]!.prompt).toBe(w.claude.starts[1]!.prompt);
});

it('refuses rather than ask for another preset when the role’s agent cannot run at all', async () => {
  const w = await world({ presets: [...presets, { id: 'far', name: 'Far', agent: 'opencode', model: 'big', effort: '', fast: false }], roles: { build: 'far' }, modes: { design: 'auto', build: 'ask', review: 'auto' } });
  const answer = await w.delegate({ role: 'build', effort: 'high' });
  expect(answer.isError).toBe(true);
  expect(answer.text).toMatch(/OpenCode.*not connected/);
});

it('keeps the model on a part that waits in the Scope of Work', async () => {
  const w = await world();
  w.claude.hold = true;
  await w.delegate({ project: 'app', role: 'build', title: 'One' });
  const answer = await w.delegate({ project: 'app', role: 'build', title: 'Two', model: 'Sonnet 5', effort: 'low' });
  expect(answer.text).toMatch(/queued/i);
  expect((await w.workspace.scopes.scope(w.lead.id)).queued).toMatchObject([{ title: 'Two', model: 'sonnet', effort: 'low' }]);
});

it('says the model on the card, and a preset picked there wins over it', async () => {
  const w = await world({ modes: { design: 'auto', build: 'ask', review: 'auto' } });
  const answer = w.delegate({ role: 'build', model: 'sonnet' });
  const card = () => w.runtime.overlay(w.lead.id)?.messages.find((m) => m.input?.tool === 'delegate')?.input;
  await until(() => card() !== undefined, 'the card');
  expect(card()!.delegationTasks![0]!.routes!.allow).toMatchObject({ model: 'Sonnet 5', effort: 'High' });
  await w.runtime.answer(w.lead.id, card()!.id, { optionId: 'model-astra' });
  await answer;
  await w.settled(() => w.codex.starts.length === 1, 'the part');
  expect(w.codex.starts[0]!.options.model).toBe('astra');
});
