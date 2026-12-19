// Continuing an imported session (runtime/continue-import.ts; docs/designs/import.md, section 6), with the
// scripted agent: the first message forks the agent's own conversation into a folder prepared as a new
// session's is, stores the copy with `continuedAt` in one write, and runs the turn in the copy. A source
// that is gone, an agent that cannot start, and a failure part-way leave the session imported as it was.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { importedMessages } from './import/imports.ts';
import type { ImportedFrom } from '@kestrel/agent-contract/model';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { forkRefusal, IMPORTED_TURN, NOT_CONTINUED } from '@kestrel/agent-contract/shared/fork';
import { awaitsContinuing, sourceGoneRefusal } from '@kestrel/agent-host/shared/imported-sessions';
import { userAction } from '@kestrel/agent-contract/shared/imported-conversation';
import { tildePath } from './shared/project-search.ts';
import { turnFooters } from '@kestrel/agent-contract/shared/turns';
import { FakeAgents, until } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const DAY = 86_400_000;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { cwd, encoding: 'utf8' }).trim();

/** What the import brought in: two turns made elsewhere, then the card. */
const conversation = (from: ImportedFrom) =>
  importedMessages(
    [userAction('u1', 'Please remember the word heron.')!, { type: 'message', id: 'a1', text: 'I will remember heron.', delta: '', done: true }, { type: 'settled' }, userAction('u2', 'Thanks.')!, { type: 'message', id: 'a2', text: 'You are welcome.', delta: '', done: true }, { type: 'settled' }],
    { origin: from.origin, importedAt: from.at, startedAt: 10 * DAY, ...(from.folder ? { folder: from.folder } : {}), ...(from.branch ? { branch: from.branch } : {}) },
  );

async function world(place: 'repo' | 'plain' | 'none' = 'repo') {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-continue-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter() }, dataDir);
  const repo = makeRepo();
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-plain-')));
  const project = place === 'none' ? null : await runtime.registerProject(place === 'repo' ? repo : plain, 'shop');
  /** An imported session whose source is `src-1` in `folder`, on `branch`. */
  const imported = async (opts: { folder?: string | null; branch?: string; id?: string } = {}) => {
    const id = opts.id ?? 'src-1';
    const importedFrom: ImportedFrom = { origin: 'Claude Code', id, at: 400 * DAY, importId: 'imp-1', folder: opts.folder === undefined ? (place === 'plain' ? plain : repo) : opts.folder, ...(opts.branch ? { branch: opts.branch } : {}) };
    claude.foreignIds.add(id);
    const session = await workspace.addImported({ agent: 'claude', title: 'Remember a word', startedIn: project?.id ?? null, startedFolderId: null, createdAt: 10 * DAY, lastActivityAt: 11 * DAY, importedFrom, archived: false, detail: { messages: conversation(importedFrom), files: [], agentOutput: '', kestrelTools: 'unknown' } });
    return session!;
  };
  const row = async (id: string) => (await workspace.state()).sessions.find((s) => s.id === id)!;
  const notices = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.notice).map((m) => m.text) ?? [];
  const worktrees = () => (existsSync(join(dataDir, 'worktrees')) ? readdirSync(join(dataDir, 'worktrees')) : []);
  return { workspace, claude, runtime, dataDir, repo, plain, project, imported, row, notices, worktrees };
}

describe('the first message in an imported session', () => {
  it('forks the agent’s own conversation into a new worktree cut from the source’s branch, stores the copy with continuedAt, and runs the turn in the copy', async () => {
    const w = await world();
    git(w.repo, 'checkout', '-q', '-b', 'apple-sign-in');
    writeFileSync(join(w.repo, 'b.txt'), 'two\n');
    git(w.repo, 'add', '.');
    git(w.repo, 'commit', '-q', '-m', 'on the branch');
    const tip = git(w.repo, 'rev-parse', 'HEAD');
    git(w.repo, 'checkout', '-q', 'main');
    const session = await w.imported({ branch: 'apple-sign-in' });
    expect(awaitsContinuing(await w.row(session.id))).toBe(true);

    expect(await w.runtime.reply(session.id, 'Which word did I ask you to remember?')).toBe('sent');
    await w.claude.settled();
    await w.runtime.idle(session.id);

    const after = await w.row(session.id);
    expect(after.worktreePath && existsSync(after.worktreePath)).toBe(true);
    expect(git(after.worktreePath!, 'rev-parse', 'HEAD')).toBe(tip);
    // The agent copied its own conversation from where it was had to where it works now; the source is only read.
    expect(w.claude.forks).toEqual([{ id: 'src-1', from: w.repo, to: after.worktreePath, forkedId: expect.any(String) }]);
    const copy = w.claude.forks[0]!.forkedId;
    const stored = (await w.workspace.storedDetail(session.id))!;
    expect(stored.agentSessionId).toBe(copy);
    expect(after.importedFrom!.continuedAt).toBeDefined();
    // It leaves IMPORTED for good and is an ordinary session of its project from here.
    expect(awaitsContinuing(after)).toBe(false);
    expect(awaitsContinuing(after)).toBe(false);
    expect(after.startedIn).toBe(w.project!.id);
    // The turn ran in the copy, from the worktree, and the agent was told where it works now.
    expect(w.claude.resumes.at(-1)).toMatchObject({ id: copy, options: { directory: after.worktreePath } });
    const turn = w.claude.turns.at(-1)!;
    expect(turn.text).toContain('Which word did I ask you to remember?');
    expect(turn.text).toContain(`It now works in a new worktree, ${after.worktreePath}: read and change files there, not in ${w.repo}`);
    // The line under the card, and only the true one: nothing was left uncommitted.
    expect(w.notices(session.id)).toContain(`It now works in a new worktree. The conversation still names ${tildePath(w.repo)}.`);
    expect(w.notices(session.id).join('\n')).not.toContain('not committed');
    const messages = w.runtime.overlay(session.id)!.messages;
    const card = messages.findIndex((m) => m.imported);
    expect(messages[card + 1]!.text).toContain('It now works in a new worktree');
    expect(messages.findIndex((m) => m.author === 'you' && m.text.includes('Which word'))).toBeGreaterThan(card);
    // The mode is a new session's here, and the stored conversation keeps everything that was imported.
    expect(w.runtime.recordOf(session.id)!.settings.permission).toBe('ask');
    expect(stored.messages.slice(0, card + 1).map((m) => m.text)).toEqual(messages.slice(0, card + 1).map((m) => m.text));
  });

  it('cuts the worktree from the project’s start base when the source’s branch is gone, and says what was left uncommitted', async () => {
    const w = await world();
    const main = git(w.repo, 'rev-parse', 'main');
    writeFileSync(join(w.repo, 'left.txt'), 'not committed\n');
    const session = await w.imported({ branch: 'deleted-since' });
    await w.runtime.reply(session.id, 'Go on.');
    await w.claude.settled();
    const after = await w.row(session.id);
    expect(git(after.worktreePath!, 'rev-parse', 'HEAD')).toBe(main);
    expect(w.notices(session.id)).toEqual(expect.arrayContaining([`It now works in a new worktree. The conversation still names ${tildePath(w.repo)}.`, 'Changes that were not committed in the old folder are still there, not here.']));
    expect(existsSync(join(after.worktreePath!, 'left.txt'))).toBe(false);
  });

  it('works in the plain folder itself, with no worktree and no line to say', async () => {
    const w = await world('plain');
    const session = await w.imported();
    await w.runtime.reply(session.id, 'Go on.');
    await w.claude.settled();
    const after = await w.row(session.id);
    expect(after.worktreePath).toBeNull();
    expect(w.claude.forks[0]).toMatchObject({ from: w.plain, to: w.plain });
    expect(w.claude.resumes.at(-1)!.options.directory).toBe(w.plain);
    expect(w.notices(session.id)).toEqual([]);
    expect(awaitsContinuing(after)).toBe(false);
  });

  it('with no project works in the scratch folder, read-only, even when new sessions start in Bypass', async () => {
    const w = await world('none');
    await w.workspace.setUiState(JSON.stringify({ remembered: { agent: 'claude', projectId: null, byAgent: { claude: { model: '', effort: '', fast: false, permission: 'bypass' } } } }));
    const session = await w.imported({ folder: '/work/somewhere-gone' });
    await w.runtime.reply(session.id, 'Go on.');
    await w.claude.settled();
    expect(w.claude.forks[0]).toMatchObject({ from: '/work/somewhere-gone', to: join(w.dataDir, 'scratch') });
    expect(w.runtime.recordOf(session.id)!.settings.permission).toBe('readonly');
    expect((await w.workspace.storedDetail(session.id))!.settings!.permission).toBe('readonly');
    expect(w.worktrees()).toEqual([]);
  });

  it('in a project never starts in Bypass: the mode new sessions start with, as Kestrel leaves Bypass', async () => {
    const w = await world();
    await w.workspace.setUiState(JSON.stringify({ remembered: { agent: 'claude', projectId: null, byAgent: { claude: { model: 'm-1', effort: '', fast: false, permission: 'bypass' } } } }));
    const session = await w.imported();
    await w.runtime.reply(session.id, 'Go on.');
    await w.claude.settled();
    expect(w.runtime.recordOf(session.id)!.settings).toMatchObject({ model: 'm-1', permission: 'auto' });
  });

  it('takes the mode the message box sent, but never Bypass, and with no project stays read-only', async () => {
    const inProject = await world('plain');
    const a = await inProject.imported();
    await inProject.runtime.reply(a.id, 'Go on.', { permission: 'bypass' });
    await inProject.claude.settled();
    expect(inProject.runtime.recordOf(a.id)!.settings.permission).toBe('auto');
    const none = await world('none');
    const b = await none.imported({ folder: null });
    await none.runtime.reply(b.id, 'Go on.', { permission: 'ask', model: 'm-2' });
    await none.claude.settled();
    expect(none.runtime.recordOf(b.id)!.settings).toMatchObject({ permission: 'readonly', model: 'm-2' });
  });

  it('is refused, with the reason, when the source has gone since the import, and leaves the session as it was', async () => {
    const w = await world();
    const session = await w.imported();
    w.claude.foreignIds.clear();
    const before = await w.workspace.storedDetail(session.id);
    await expect(w.runtime.reply(session.id, 'Go on.')).rejects.toThrow(sourceGoneRefusal('Remember a word', 'Claude Code'));
    expect(await w.workspace.storedDetail(session.id)).toEqual(before);
    const row = await w.row(session.id);
    expect(awaitsContinuing(row)).toBe(true);
    expect(row.worktreePath).toBeNull();
    expect(w.claude.forks).toEqual([]);
    expect(w.worktrees()).toEqual([]);
  });

  it('is refused with the agent’s own reason when it cannot start, making nothing', async () => {
    const w = await world();
    const session = await w.imported();
    w.claude.unavailable = 'Claude Code is not signed in. Sign in, then try again.';
    await expect(w.runtime.reply(session.id, 'Go on.')).rejects.toThrow('Claude Code is not signed in. Sign in, then try again.');
    expect(awaitsContinuing(await w.row(session.id))).toBe(true);
    expect(w.worktrees()).toEqual([]);
  });

  it('leaves nothing behind when the fork fails after the worktree was made: no worktree, no branch, no agent id, the conversation as it was', async () => {
    const w = await world();
    const session = await w.imported();
    const before = await w.workspace.storedDetail(session.id);
    const rowBefore = await w.row(session.id);
    const branches = git(w.repo, 'branch', '--list');
    w.claude.forkFailure = 'no such conversation';
    await expect(w.runtime.reply(session.id, 'Go on.')).rejects.toThrow('Claude could not carry the conversation on: no such conversation');
    expect(await w.workspace.storedDetail(session.id)).toEqual(before);
    const row = await w.row(session.id);
    expect(row).toMatchObject({ worktreePath: null, branch: null, state: rowBefore.state, note: rowBefore.note });
    expect(awaitsContinuing(row)).toBe(true);
    expect(git(w.repo, 'branch', '--list')).toBe(branches);
    expect(git(w.repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(w.runtime.recordOf(session.id)).toBeUndefined();
    // Trying again once the agent can fork carries it on, as the first time would have.
    w.claude.forkFailure = null;
    await w.runtime.reply(session.id, 'Go on.');
    await w.claude.settled();
    expect(awaitsContinuing(await w.row(session.id))).toBe(false);
  });

  it('keeps the one write once it is made: a later step that fails is said, and the copy, its worktree and continuedAt stay', async () => {
    const w = await world();
    const session = await w.imported();
    // Every save fails from the one write on, and none before: when git is slow the debounced save a notice
    // schedules can come before the continue's own, and would take a one-time failure instead (issue 143).
    let written = false;
    const markContinued = w.workspace.markImportContinued.bind(w.workspace);
    vi.spyOn(w.workspace, 'markImportContinued').mockImplementation(async (...args) => {
      await markContinued(...args);
      written = true;
    });
    const setDetail = w.workspace.setDetail.bind(w.workspace);
    vi.spyOn(w.workspace, 'setDetail').mockImplementation((...args) => (written ? Promise.reject(new Error('disk full')) : setDetail(...args)));
    expect(await w.runtime.reply(session.id, 'Go on.')).toBe('sent');
    await w.claude.settled();
    await w.runtime.idle(session.id);
    const after = await w.row(session.id);
    expect(after.importedFrom!.continuedAt).toBeDefined();
    expect(after.worktreePath && existsSync(after.worktreePath)).toBe(true);
    const copy = w.claude.forks[0]!.forkedId;
    expect((await w.workspace.storedDetail(session.id))!.agentSessionId).toBe(copy);
    expect(w.runtime.recordOf(session.id)!.agentSessionId).toBe(copy);
    expect(w.notices(session.id).join('\n')).toContain('disk full');
  });

  it('carries every message that waited on the continue by the same rule: never Bypass, and read-only with no project', async () => {
    const inProject = await world('plain');
    const a = await inProject.imported();
    let openA!: () => void;
    inProject.claude.forkGate = new Promise((resolve) => (openA = resolve));
    const firstA = inProject.runtime.reply(a.id, 'One.');
    await until(() => inProject.runtime.recordOf(a.id) !== undefined, 'the continue is under way');
    const secondA = inProject.runtime.reply(a.id, 'Two.', { permission: 'bypass' });
    openA();
    await Promise.all([firstA, secondA]);
    await until(() => inProject.claude.turns.length === 2, 'both messages are sent');
    await inProject.claude.settled();
    expect(inProject.runtime.recordOf(a.id)!.settings.permission).not.toBe('bypass');
    const none = await world('none');
    const b = await none.imported({ folder: null });
    let openB!: () => void;
    none.claude.forkGate = new Promise((resolve) => (openB = resolve));
    const firstB = none.runtime.reply(b.id, 'One.');
    await until(() => none.runtime.recordOf(b.id) !== undefined, 'the continue is under way');
    const secondB = none.runtime.reply(b.id, 'Two.', { permission: 'auto' });
    openB();
    await Promise.all([firstB, secondB]);
    await until(() => none.claude.turns.length === 2, 'both messages are sent');
    await none.claude.settled();
    expect(none.runtime.recordOf(b.id)!.settings.permission).toBe('readonly');
  });

  it('counts the agent’s copy as Kestrel’s own even when the one write after it fails, so the Import page never offers it', async () => {
    const w = await world('plain');
    const session = await w.imported();
    vi.spyOn(w.workspace, 'markImportContinued').mockRejectedValueOnce(new Error('disk full'));
    await expect(w.runtime.reply(session.id, 'Go on.')).rejects.toThrow('disk full');
    const copy = w.claude.forks[0]!.forkedId;
    expect(awaitsContinuing(await w.row(session.id))).toBe(true);
    expect(await w.workspace.knownAgentSessionIds()).toContain(copy);
  });

  it('is refused when the session is filed elsewhere while it is being carried on, leaving it filed there and imported', async () => {
    const w = await world();
    const other = await w.runtime.registerProject(makeRepo(), 'cafe');
    const session = await w.imported();
    let open!: () => void;
    w.claude.forkGate = new Promise((resolve) => (open = resolve));
    const reply = w.runtime.reply(session.id, 'Go on.');
    await until(() => w.runtime.recordOf(session.id) !== undefined && w.worktrees().length > 0, 'the continue is under way');
    await w.workspace.fileImported([session.id], other.id);
    open();
    await expect(reply).rejects.toThrow(/moved to another project while it was being carried on/);
    const row = await w.row(session.id);
    expect(row.startedIn).toBe(other.id);
    expect(awaitsContinuing(row) || row.importedFrom!.continuedAt === undefined).toBe(true);
    expect(row.worktreePath).toBeNull();
    expect(w.worktrees()).toEqual([]);
  });

  it('forks once when two messages arrive together', async () => {
    const w = await world('plain');
    const session = await w.imported();
    w.claude.hold = true;
    await Promise.all([w.runtime.reply(session.id, 'One.'), w.runtime.reply(session.id, 'Two.')]);
    expect(w.claude.forks).toHaveLength(1);
  });

  it('offers Fork from the first turn made in Kestrel, and not from imported turns or before it is carried on', async () => {
    const w = await world('plain');
    const session = await w.imported();
    const importedFooters = turnFooters((await w.workspace.storedDetail(session.id))!.messages, false);
    expect(importedFooters.map((f) => forkRefusal({ agent: 'claude', working: false, turn: f.fork, notContinued: true }))).toEqual([NOT_CONTINUED, NOT_CONTINUED]);
    expect(importedFooters.map((f) => forkRefusal({ agent: 'claude', working: false, turn: f.fork }))).toEqual([IMPORTED_TURN, IMPORTED_TURN]);
    w.claude.script = (turn) => turn.emit({ type: 'message', id: 'k1', text: 'Heron.', delta: 'Heron.', done: true });
    await w.runtime.reply(session.id, 'Which word?');
    await w.claude.settled();
    await until(() => turnFooters(w.runtime.overlay(session.id)!.messages, false).length === 3, 'the Kestrel turn ends');
    const footers = turnFooters(w.runtime.overlay(session.id)!.messages, false);
    const notContinued = awaitsContinuing(await w.row(session.id));
    expect(footers.map((f) => forkRefusal({ agent: 'claude', working: false, turn: f.fork, notContinued }))).toEqual([IMPORTED_TURN, IMPORTED_TURN, null]);
  });

  it('is refused for a message from another session: only the user carries an imported session on', async () => {
    const w = await world();
    const session = await w.imported();
    await expect(w.runtime.reply(session.id, 'Do this.', {}, { fromAgent: true })).rejects.toThrow(/has not been carried on in Kestrel yet/);
    expect(w.claude.forks).toEqual([]);
  });
});

describe('Undo of an import after one was continued', () => {
  it('keeps the continued session', async () => {
    const w = await world('plain');
    const a = await w.imported({ id: 'src-1' });
    const b = await w.imported({ id: 'src-2' });
    await w.runtime.reply(b.id, 'Go on.');
    await w.claude.settled();
    expect(await w.workspace.removeImport('imp-1')).toEqual({ removed: [a.id], kept: [b.id] });
  });
});
