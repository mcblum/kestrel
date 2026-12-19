// The repository's own notes for an agent, end to end (Factories design section 16, "The repo's own notes";
// agent-book/notes.ts): the agent's block names the notes file of its role when it is there at the commit the session
// starts from, the same for Claude, Codex and OpenCode, and nothing when it is not; the agent's page learns which
// projects have one, from this computer and from another; and a write to a notes file is an ordinary edit.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { notesKey } from '@kestrel/agent-contract/shared/agent-notes';
import { FakeAgents, quiesce, until } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { notesAt } from './notes.ts';
import { turnFactoriesOn } from '../test-factories.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const REPO = 'example.org/team/app';
const commit = (dir: string, path: string, text: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', `add ${path}`], { cwd: dir, stdio: 'ignore' });
};
const def = (agent: Agent, over: Record<string, unknown> = {}) => ({ name: `Design on ${agent}`, role: 'design', scope: 'all', runner: { agent, model: '', effort: '' }, fallbacks: [], servers: [], done: '', run: null, ...over });

async function world(notes: string | null) {
  const workspace = new Workspace(memoryPersistence());
  const fakes = { claude: new FakeAgents(), codex: new FakeAgents(), opencode: new FakeAgents() };
  const runtime = new SessionRuntime(workspace, { claude: fakes.claude.adapter(), codex: fakes.codex.adapter(), opencode: fakes.opencode.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-notes-'))));
  await turnFactoriesOn(runtime);
  const repo = makeRepoWithOrigin('app');
  if (notes) commit(repo, notes, 'Use the app grid.\n');
  const project = await runtime.registerProject(repo, 'app');
  // A second project of the factory that this computer no longer has: only another computer can answer for it.
  const tv = await runtime.registerProject(makeRepoWithOrigin('tv'), 'tv');
  const factory = (await runtime.factories.create({ name: 'App', projects: [REPO, 'example.org/team/tv'] })).id;
  await workspace.removeProject(tv.id);
  const results: { text: string; isError?: boolean }[] = [];
  /** A design part delegated from a Claude session; the fake of the agent that runs it, and its start's options. */
  const designPart = async (agent: Agent) => {
    fakes.claude.script = async (turn) => {
      if (turn.text === 'go') results.push(await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Restyle the inputs', role: 'design' }] }));
    };
    const starts = () => fakes[agent].starts.length;
    const before = starts();
    await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go', permission: 'auto' });
    await until(() => starts() > before + (agent === 'claude' ? 1 : 0), 'the design part');
    return fakes[agent].starts.at(-1)!.options;
  };
  return { workspace, runtime, repo, project, factory, designPart, results };
}

describe('the notes file in the agent\'s block', () => {
  for (const agent of ['claude', 'codex', 'opencode'] as const) {
    it(`names agents/design.md, by path, for a ${agent} part when it is there`, async () => {
      const { runtime, designPart } = await world('agents/design.md');
      await runtime.agentBook.create({ def: def(agent), text: 'Draw first.' });
      const instruction = (await designPart(agent)).instruction;
      expect(instruction).toContain('Before you start, read agents/design.md in this repository: it holds what is particular to this project for this role');
      expect(instruction).not.toContain('Use the app grid.');
    });
  }

  it('says nothing when the file is not there', async () => {
    const { runtime, designPart } = await world(null);
    await runtime.agentBook.create({ def: def('claude'), text: 'Draw first.' });
    expect((await designPart('claude')).instruction).not.toContain('Before you start, read');
  });

  it('names the path the agent\'s definition gives instead of the default', async () => {
    const { runtime, designPart } = await world('docs/agents/ios-design.md');
    await runtime.agentBook.create({ def: def('claude', { notes: 'docs/agents/ios-design.md' }), text: '' });
    expect((await designPart('claude')).instruction).toContain('Before you start, read docs/agents/ios-design.md in this repository');
  });

  it('refuses a definition whose notes path leaves the repository, and never looks outside it', async () => {
    const { runtime, repo } = await world('agents/design.md');
    await expect(runtime.agentBook.create({ def: def('claude', { notes: '../outside.md' }), text: '' })).rejects.toThrow(/leaves the repository/);
    expect(await notesAt(repo, '../a.txt')).toBe(false);
    expect(await notesAt(repo, 'agents/design.md')).toBe(true);
    expect(await notesAt(repo, 'agents/build.md')).toBe(false);
  });
});

describe('which projects have notes, for the agent\'s page', () => {
  it('answers yes or no for a project here, another computer\'s answer for one only it has, unknown for the rest', async () => {
    const { workspace, runtime } = await world('agents/design.md');
    const { id } = await runtime.agentBook.create({ def: def('claude'), text: '' });
    const { id: build } = await runtime.agentBook.create({ def: def('claude', { name: 'Builder', role: 'build' }), text: '' });
    await quiesce();
    await runtime.agentNotes.run();
    let view = await runtime.agentBook.view();
    expect(view.notes[id]).toEqual([
      { repo: REPO, state: 'yes', machine: null, path: 'agents/design.md' },
      { repo: 'example.org/team/tv', state: 'unknown', machine: null, path: 'agents/design.md' },
    ]);
    expect(view.notes[build]![0]).toMatchObject({ repo: REPO, state: 'no', path: 'agents/build.md' });
    // Another computer, which has the tv project, answered: it arrives with the parts' record and is shown as its answer.
    const read = await workspace.agentParts.book();
    await workspace.agentParts.saveBook({ ...read, [notesKey('mini', id)]: [5, { 'example.org/team/tv': { p: 'q1', h: true } }] }, read);
    view = await runtime.agentBook.view();
    expect(view.notes[id]![1]).toEqual({ repo: 'example.org/team/tv', state: 'yes', machine: 'mini', path: 'agents/design.md' });
  });
});

describe('a change to a notes file is an ordinary file change', () => {
  it('lets a session write agents/design.md in its own worktree, and refuses one into another project\'s by the edit rule', async () => {
    const { runtime, designPart } = await world(null);
    const other = makeRepoWithOrigin('shop');
    await runtime.registerProject(other, 'shop');
    await runtime.agentBook.create({ def: def('claude'), text: '' });
    const options = await designPart('claude');
    expect(await options.intercept!({ tool: 'Write', input: { file_path: join(options.directory, 'agents', 'design.md') } })).toEqual({ allow: true });
    const refused = await options.intercept!({ tool: 'Write', input: { file_path: join(other, 'agents', 'design.md') } });
    expect(refused).toMatchObject({ allow: false, message: expect.stringContaining('shop') });
  });
});
