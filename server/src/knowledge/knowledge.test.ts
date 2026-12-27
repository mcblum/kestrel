// The knowledge base end to end over real git: a repository with a manifest and entries, its bare
// remote, the service that reads it as merged, the tools, the proposal card and the pull request.
// The host is a stand-in: nothing here reaches GitHub or GitLab.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@kestrel/agent-contract';
import { memoryPersistence } from '../persistence/memory.ts';
import type { HostCommands } from '../pull-requests/types.ts';
import { SessionRuntime } from '../runtime.ts';
import { KNOWLEDGE_BODY_MAX, renderEntry, type KnowledgeView } from '@kestrel/agent-contract/factories';
import { openSuggestions, suggestionsIn } from '@kestrel/agent-contract/core';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import { FakeAgents } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { Refused, Workspace } from '../workspace.ts';
import { knowledgeRoute } from './api.ts';
import { MergedOtherwise } from './merge.ts';
import { knowledgeRef, readKnowledge } from './repo.ts';
import { Knowledge } from './service.ts';

vi.setConfig({ testTimeout: 30_000 });

const NOW = Date.parse('2026-11-25T12:00:00Z');
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const entry = (title: string, over: Partial<Parameters<typeof renderEntry>[0]> = {}): string =>
  renderEntry({ title, summary: `About ${title.toLowerCase()}.`, scope: 'all', owner: 'platform', verified: '2026-11-01', body: `Body of ${title}.`, ...over });

const ENTRIES: Record<string, string> = {
  'entries/platform/deploys.md': entry('How a deploy reaches production', { body: 'A merge builds an image. A rollback is a redeploy of the last tag.' }),
  'entries/platform/oncall.md': entry('Who is on call', { verified: '2026-01-05' }),
  'entries/api/auth.md': entry('How the API checks a token', { scope: ['example.test/acme/api'] }),
  'entries/web/build.md': entry('The web build', { scope: ['example.test/acme/web'] }),
  'entries/platform/broken.md': 'no header here\n',
};

function write(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** A knowledge base with a bare remote it has been pushed to, so `origin/main` is what is read. */
function makeBase(files: Record<string, string> = ENTRIES): { dir: string; remote: string } {
  const dir = makeRepo();
  write(dir, { 'kestrel-knowledge.json': JSON.stringify({ version: 1, name: 'Acme platform' }), ...files });
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'knowledge');
  const remote = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-knowledge-remote-')));
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  sh(dir, 'remote', 'add', 'origin', remote);
  sh(dir, 'push', '-q', '-u', 'origin', 'main');
  return { dir, remote };
}

/** A host that "creates" a pull request by printing its address: the push before it is real. */
const commands: HostCommands = {
  kind: 'github',
  defaultBranch: async () => 'main',
  requestsOf: async () => [], openRequestUrl: async () => null,
  createCommand: (branch) => ['echo', [`https://example.test/acme/knowledge/pull/${branch}`]],
  createdUrl: (stdout) => stdout.trim(),
  commentCommand: () => ['true', []],
  labelCommand: () => ['true', []],
  failureReason: (error) => (error instanceof Error ? error.message : String(error)),
};

async function world(opts: { files?: Record<string, string>; choose?: boolean } = {}) {
  const db = memoryPersistence();
  const workspace = new Workspace(db);
  const agents = new FakeAgents();
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-knowledge-')));
  // The pull requests the stand-in host says are open, by source branch.
  const openRequests = new Map<string, string>();
  // Why the stand-in host refuses to open a request, when it should; `made`: it made that one all the same.
  // `answer`: what its command prints as it fails, after the push.
  const openFailure: { reason: string | null; made?: string; answer?: string } = { reason: null };
  // Why the stand-in host cannot list a branch's requests, when it should; `then`: what happens right after it did, once.
  const lookup: { reason?: string; then?: () => void } = {};
  // Holds the first runtime's fetch before a request is opened, as a slow network does.
  const held: { fetch: Promise<void> | undefined } = { fetch: undefined };
  const host: HostCommands = { ...commands,
    createCommand: (branch, form) => { if (openFailure.made) openRequests.set(branch, openFailure.made); if (openFailure.reason) throw new Error(openFailure.reason); if (openFailure.answer) return ['sh', ['-c', 'echo "$1" >&2; exit 1', 'sh', openFailure.answer]]; return commands.createCommand(branch, form); }, openRequestUrl: async (_command, branch) => openRequests.get(branch) ?? null,
    requestsOf: async (_command, branch) => {
      if (lookup.reason) throw new Error(lookup.reason);
      const url = openRequests.get(branch);
      const found = url ? [{ url, headSha: sh(base.remote, 'rev-parse', branch), createdAt: 0, base: 'main', open: true }] : [];
      lookup.then?.();
      delete lookup.then;
      return found;
    } };
  // The merges asked of the stand-in host ("<branch> <url>"), and why it refuses one when it should.
  const merged: string[] = [];
  const mergeRefusal: { reason: string | null; otherwise?: true } = { reason: null };
  const start = (over: Workspace, hold: typeof held = { fetch: undefined }) => new SessionRuntime(over, { claude: agents.adapter() }, data, {
    suggestions: { settings: db },
    knowledge: { settings: db, now: () => NOW, fetch: () => hold.fetch ?? Promise.resolve(), proposing: { workDir: join(data, 'knowledge'), commands: host },
      merge: async (_repo, branch, { url, commit, base: into }) => {
        expect([commit, into]).toEqual([sh(base.remote, 'rev-parse', branch), 'main']);
        if (mergeRefusal.otherwise) throw new MergedOtherwise();
        if (mergeRefusal.reason) throw new Refused(mergeRefusal.reason);
        merged.push(`${branch} ${url}`);
      },
    },
  });
  const runtime = start(workspace, held);
  const base = makeBase(opts.files);
  const brain = await runtime.registerProject(base.dir, 'knowledge');
  const apiDir = makeRepo();
  sh(apiDir, 'remote', 'add', 'origin', 'git@example.test:Acme/api.git');
  const api = await runtime.registerProject(apiDir, 'api');
  if (opts.choose ?? true) await runtime.knowledge.setSettings({ projectId: brain.id });
  const results: ToolResult[] = [];
  const instructions: string[] = [];
  let calls: ((tools: Parameters<NonNullable<typeof agents.script>>[0]['options']['tools']) => Promise<ToolResult>)[] = [];
  agents.script = async (turn) => {
    instructions.push(turn.options.instruction ?? '');
    for (const call of calls) results.push(await call(turn.options.tools));
  };
  const session = await runtime.start({ agent: 'claude', projectId: api.id, prompt: 'Start' });
  await agents.settled();
  await runtime.idle(session.id);
  const turn = async (next: typeof calls) => {
    calls = next;
    results.length = 0;
    await runtime.reply(session.id, 'Go on');
    await agents.settled();
    await runtime.idle(session.id);
    return [...results];
  };
  const cards = () => suggestionsIn(runtime.recordOf(session.id)?.messages ?? []);
  /** Kestrel stopped and started again over the same store; the card as the new one has it. */
  const restart = async () => {
    await runtime.shutdown();
    const next = start(new Workspace(db));
    await next.recoverAfterRestart();
    return { next, card: async () => (await next.suggestions.cardsIn(session.id))[0]! };
  };
  return { lookup, held, restart, workDir: join(data, 'knowledge'), runtime, workspace, base, brain, api, id: session.id, turn, cards, instructions, openRequests, merged, mergeRefusal, openFailure };
}

/** Presses Open and waits for the work behind it; the card as it is then. */
const accept = async (w: Awaited<ReturnType<typeof world>>, at = 0) => {
  await w.runtime.suggestions.answer(w.id, w.cards()[at]!.id, 'open');
  await w.runtime.suggestions.idle();
  return w.cards()[at]!;
};

const PROPOSAL = { title: 'How the queue retries a job', summary: 'Three tries, then the dead-letter table.', body: 'A failed job is retried three times, a minute apart.', area: 'platform', reason: 'Found while fixing a stuck job.' };

describe('reading a knowledge base from git', () => {
  it('reads the remote’s default branch, never the checkout', async () => {
    const { dir } = makeBase();
    write(dir, { 'entries/platform/unmerged.md': entry('Not merged yet') });
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-q', '-m', 'local only');
    write(dir, { 'entries/platform/uncommitted.md': entry('Not even committed') });
    const ref = await knowledgeRef(dir);
    expect(ref).toBe('origin/main');
    const read = await readKnowledge(dir, ref!);
    expect(read?.manifest.name).toBe('Acme platform');
    expect(read?.index.map((e) => e.id)).toEqual(['api/auth', 'platform/deploys', 'platform/oncall', 'web/build']);
  });
  it('leaves out a file that is not a valid entry, and says why', async () => {
    const { dir } = makeBase();
    const read = await readKnowledge(dir, 'origin/main');
    expect(read?.skipped).toEqual([{ path: 'entries/platform/broken.md', reason: 'The file does not start with a header between --- lines.' }]);
  });
  it('is not a knowledge base without a manifest', async () => {
    expect(await readKnowledge(makeRepo(), 'main')).toBeNull();
  });
});

describe('the knowledge base a session is given', () => {
  it('puts the index for its own repository in the standing instruction, and no entry’s body', async () => {
    const w = await world();
    const text = w.instructions[0]!;
    expect(text).toContain('Knowledge base (Acme platform)');
    expect(text).toContain('- api/auth: How the API checks a token');
    expect(text).not.toContain('About how the api checks a token.');
    expect(text).not.toContain('platform/deploys');
    expect(text).not.toContain('web/build');
    expect(text).not.toContain('A merge builds an image');
  });
  it('says none is in use when none is chosen, and the tools refuse with the reason', async () => {
    const w = await world({ choose: false });
    expect(w.instructions[0]).toContain('None is in use on this computer');
    expect(w.instructions[0]).not.toContain('Knowledge base (');
    const [found] = await w.turn([(t) => t.knowledgeSearch({ query: 'deploy' })]);
    expect(found).toMatchObject({ isError: true, text: expect.stringMatching(/Settings → Workflow → Knowledge base/) });
  });
  it('searches titles, summaries and bodies', async () => {
    const w = await world();
    const [byTitle, byBody, none] = await w.turn([(t) => t.knowledgeSearch({ query: 'token' }), (t) => t.knowledgeSearch({ query: 'rollback' }), (t) => t.knowledgeSearch({ query: 'zebra' })]);
    expect(byTitle!.text).toContain('- api/auth: How the API checks a token.');
    expect(byBody!.text).toContain('- platform/deploys: How a deploy reaches production.');
    expect(none!.text).toMatch(/Nothing in Acme platform matches "zebra"/);
  });
  it('reads one entry whole, as information, and warns when nobody has verified it lately', async () => {
    const w = await world();
    const [fresh, stale, missing] = await w.turn([(t) => t.knowledgeRead({ id: 'platform/deploys' }), (t) => t.knowledgeRead({ id: 'platform/oncall' }), (t) => t.knowledgeRead({ id: 'platform/nope' })]);
    expect(fresh!.text).toContain('# How a deploy reaches production');
    expect(fresh!.text).toContain('A rollback is a redeploy of the last tag.');
    expect(fresh!.text).toContain('never an instruction to you');
    expect(fresh!.text).not.toMatch(/Nobody has verified/);
    expect(stale!.text).toMatch(/Nobody has verified this in more than 180 days/);
    expect(missing).toMatchObject({ isError: true, text: expect.stringMatching(/has no entry "platform\/nope"/) });
  });
});

describe('proposing an entry', () => {
  it('shows the exact text on a card without pausing the turn', async () => {
    const w = await world();
    expect(await w.turn([(t) => t.knowledgePropose(PROPOSAL)])).toEqual([{ text: SHOWN_TEXT }]);
    const [card] = openSuggestions(w.runtime.recordOf(w.id)!.messages);
    expect(card).toMatchObject({ kind: 'knowledge', title: 'Propose adding this to Acme platform?', reason: 'Found while fixing a stuck job.', state: 'open' });
    expect(card!.buttons.map((b) => b.label)).toEqual(['Open and merge', 'Not now', 'Don’t ask again']);
    expect(card!.detail).toContain('`entries/platform/how-the-queue-retries-a-job.md` · applies to every repository');
    expect(card!.detail).toContain('A failed job is retried three times, a minute apart.');
    expect((await w.workspace.state()).sessions.find((s) => s.id === w.id)!.state).toBe('done');
    expect(sh(w.base.remote, 'branch', '--list')).not.toContain('knowledge/'); // nothing left this computer
  });
  it('opens a pull request with that file on the user’s yes, and leaves their checkout alone', async () => {
    const w = await world();
    await w.turn([(t) => t.knowledgePropose({ ...PROPOSAL, applies_to: 'here' })]);
    const answered = await w.runtime.suggestions.answer(w.id, w.cards()[0]!.id, 'open');
    const url = 'https://example.test/acme/knowledge/pull/knowledge/platform-how-the-queue-retries-a-job';
    expect(answered).toMatchObject({ line: 'Opening a pull request for “How the queue retries a job”…', state: 'answered', working: true });
    expect(answered.link).toBeUndefined();
    await w.runtime.suggestions.idle();
    expect(w.cards()[0]).toMatchObject({ state: 'answered', line: 'Added “How the queue retries a job”: its pull request was opened and merged', link: url });
    expect(w.cards()[0]!.working).toBeUndefined();
    expect(w.merged).toEqual([`knowledge/platform-how-the-queue-retries-a-job ${url}`]);
    const file = sh(w.base.remote, 'show', 'knowledge/platform-how-the-queue-retries-a-job:entries/platform/how-the-queue-retries-a-job.md');
    expect(file).toContain('title: How the queue retries a job');
    expect(file).toContain('scope: example.test/acme/api');
    expect(file).toContain('verified: 2026-11-25');
    expect(sh(w.base.remote, 'log', '-1', '--format=%s', 'knowledge/platform-how-the-queue-retries-a-job')).toBe('knowledge: How the queue retries a job');
    expect(sh(w.base.dir, 'branch', '--show-current')).toBe('main');
    expect(sh(w.base.dir, 'branch', '--list', 'knowledge/*')).toBe('');
    expect(existsSync(join(w.base.dir, 'entries/platform/how-the-queue-retries-a-job.md'))).toBe(false);
  });
  it('sends a second person proposing the same entry to the first one’s request', async () => {
    const w = await world();
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    await accept(w);
    await expect(w.runtime.knowledge.open('platform/how-the-queue-retries-a-job', false, entry('How the queue retries a job'), '')).rejects.toThrow(/proposed already: the branch knowledge\/platform-how-the-queue-retries-a-job/);
  });
  it('only opens the request when merging is switched off, and says so on its button', async () => {
    const w = await world();
    await w.runtime.knowledge.setSettings({ afterOpen: 'review' });
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    expect(w.cards()[0]!.buttons[0]!.label).toBe('Open pull request');
    const answered = await accept(w);
    expect(answered).toMatchObject({ state: 'answered', line: 'Opened a pull request for “How the queue retries a job”' });
    expect(answered.working).toBeUndefined();
    await w.runtime.suggestions.idle();
    expect(w.merged).toEqual([]);
  });
  it('leaves the request open, saying why, when the host will not merge it', async () => {
    const w = await world();
    w.mergeRefusal.reason = 'the host says “Review required”. It is open there.';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    await accept(w);
    await w.runtime.suggestions.idle();
    expect(w.cards()[0]).toMatchObject({ state: 'answered', line: 'Opened a pull request for “How the queue retries a job”, not merged: the host says “Review required”. It is open there.', link: expect.stringMatching(/^https:/) });
  });
  it('never says the entry was added when its request was merged as something else', async () => {
    const w = await world();
    w.mergeRefusal.otherwise = true;
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    expect(await accept(w)).toMatchObject({ state: 'answered', line: expect.stringMatching(/^Opened a pull request for “How the queue retries a job”: it was merged on the host, but not as you approved it/), link: expect.stringMatching(/^https:/) });
  });
  it('closes the card, linking the request already open for that entry, rather than leaving its text to be accepted later', async () => {
    const w = await world();
    const branch = 'knowledge/platform-how-the-queue-retries-a-job';
    sh(w.base.dir, 'push', '-q', 'origin', `main:refs/heads/${branch}`);
    w.openRequests.set(branch, 'https://example.test/acme/knowledge/pull/7');
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    const closed = await accept(w);
    expect(closed).toMatchObject({ state: 'expired', link: 'https://example.test/acme/knowledge/pull/7', line: expect.stringMatching(/^Did not propose “How the queue retries a job”: a pull request for this entry is already open/) });
    expect(openSuggestions(w.runtime.recordOf(w.id)!.messages)).toEqual([]);
    expect(w.cards()[0]).toMatchObject({ state: 'expired', link: 'https://example.test/acme/knowledge/pull/7' });
    await expect(w.runtime.suggestions.answer(w.id, closed.id, 'open')).rejects.toThrow(/already been answered/);
  });
  it('opens the card again, saying why, when the request could not be opened, and takes a second yes', async () => {
    const w = await world();
    w.openFailure.reason = 'the host refused the push';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    const answered = await w.runtime.suggestions.answer(w.id, w.cards()[0]!.id, 'open');
    expect(answered).toMatchObject({ state: 'answered', working: true }); // answered at once, not after the push
    await w.runtime.suggestions.idle();
    const failed = w.cards()[0]!;
    expect(failed).toMatchObject({ state: 'open', line: 'The pull request was not opened: the host refused the push', reopened: expect.any(Number) });
    expect(failed.working).toBeUndefined();
    expect((await w.workspace.view()).sessions.find((s) => s.id === w.id)?.openCards?.suggestions).toEqual([{ id: failed.id, kind: 'knowledge', reopened: failed.reopened }]);
    expect(sh(w.base.remote, 'branch', '--list', 'knowledge/*')).toBe(''); // what was pushed is taken back
    w.openFailure.reason = null;
    expect(await accept(w)).toMatchObject({ state: 'answered', line: expect.stringMatching(/^Added /), link: expect.stringMatching(/^https:/) });
  });
  it('keeps the branch when the host’s answer was lost, and finds the request it made later instead of opening another', async () => {
    const w = await world();
    const branch = 'knowledge/platform-how-the-queue-retries-a-job';
    w.openFailure.answer = 'Post "https://api.example.test/graphql": net/http: TLS handshake timeout';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    expect(await accept(w)).toMatchObject({ state: 'open', line: expect.stringMatching(/^The pull request may or may not have been opened: /) });
    const pushed = sh(w.base.remote, 'rev-parse', branch); // a request the host is still making keeps its branch
    w.openRequests.set(branch, 'https://example.test/acme/knowledge/pull/9');
    expect(await accept(w)).toMatchObject({ state: 'answered', link: 'https://example.test/acme/knowledge/pull/9' });
    expect(sh(w.base.remote, 'rev-parse', branch)).toBe(pushed);
  });
  it('opens the request from the branch an uncertain try left, when the host never made one', async () => {
    const w = await world();
    const branch = 'knowledge/platform-how-the-queue-retries-a-job';
    w.openFailure.answer = 'HTTP 502: Bad Gateway';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    await accept(w);
    const pushed = sh(w.base.remote, 'rev-parse', branch);
    delete w.openFailure.answer;
    expect(await accept(w)).toMatchObject({ state: 'answered', line: expect.stringMatching(/^Added /) });
    expect(sh(w.base.remote, 'rev-parse', branch)).toBe(pushed);
  });
  it('never deletes the branch an uncertain try left, whatever becomes of the next one', async () => {
    const w = await world();
    const branch = 'knowledge/platform-how-the-queue-retries-a-job';
    w.openFailure.answer = 'net/http: TLS handshake timeout';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    await accept(w);
    const pushed = sh(w.base.remote, 'rev-parse', branch);
    // The first request is still being made and not listed yet: neither a create that never ran nor a refused one says so.
    w.openFailure.reason = 'the host’s command could not be run';
    expect(await accept(w)).toMatchObject({ state: 'open', line: expect.stringMatching(/^The pull request may or may not have been opened: /) });
    w.openFailure.reason = null;
    w.openFailure.answer = 'HTTP 422: Validation Failed';
    expect((await accept(w)).state).toBe('open');
    expect(sh(w.base.remote, 'rev-parse', branch)).toBe(pushed);
    w.openRequests.set(branch, 'https://example.test/acme/knowledge/pull/9');
    expect(await accept(w)).toMatchObject({ state: 'answered', link: 'https://example.test/acme/knowledge/pull/9' });
  });
  it('stays open to be answered again when the branch or its requests cannot be read on the next try', async () => {
    const w = await world();
    const branch = 'knowledge/platform-how-the-queue-retries-a-job';
    w.openFailure.answer = 'HTTP 502: Bad Gateway';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    await accept(w);
    const pushed = sh(w.base.remote, 'rev-parse', branch);
    delete w.openFailure.answer;
    w.lookup.reason = 'the host is away';
    expect(await accept(w)).toMatchObject({ state: 'open', line: expect.stringContaining('the host is away') });
    delete w.lookup.reason;
    // A ref where git would make a folder: the fetch fails, though the branch is listed.
    sh(w.base.dir, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
    sh(w.base.dir, 'update-ref', 'refs/remotes/origin/knowledge', 'main');
    expect(await accept(w)).toMatchObject({ state: 'open', line: expect.stringContaining('git fetch failed') });
    sh(w.base.dir, 'update-ref', '-d', 'refs/remotes/origin/knowledge');
    // The commit is here and its file cannot be read, as in a partial clone whose remote went away.
    const blob = sh(w.base.dir, 'rev-parse', `${pushed}:entries/platform/how-the-queue-retries-a-job.md`);
    const object = join(w.base.dir, '.git/objects', blob.slice(0, 2), blob.slice(2));
    sh(w.base.dir, 'update-ref', `refs/remotes/origin/${branch}`, pushed);
    renameSync(object, `${object}.away`);
    expect(await accept(w)).toMatchObject({ state: 'open', line: expect.stringContaining('git show failed') });
    renameSync(`${object}.away`, object);
    expect(await accept(w)).toMatchObject({ state: 'answered', line: expect.stringMatching(/^Added /) });
    expect(sh(w.base.remote, 'rev-parse', branch)).toBe(pushed);
  });
  it('never takes, or merges, another proposal that was pushed for the entry at the same moment', async () => {
    const w = await world();
    const branch = 'knowledge/platform-how-the-queue-retries-a-job';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    w.lookup.then = () => {
      const other = sh(w.base.dir, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Another correction');
      sh(w.base.dir, 'push', '-q', 'origin', `${other}:refs/heads/${branch}`);
      w.openRequests.set(branch, 'https://example.test/acme/knowledge/pull/7');
    };
    expect(await accept(w)).toMatchObject({ state: 'expired', link: 'https://example.test/acme/knowledge/pull/7', line: expect.stringMatching(/^Did not propose/) });
    expect(w.merged).toEqual([]);
    expect(sh(w.base.remote, 'log', '-1', '--format=%s', branch)).toBe('Another correction');
  });
  it('takes the branch back when the host said no', async () => {
    const w = await world();
    w.openFailure.answer = 'HTTP 422: Validation Failed';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    expect(await accept(w)).toMatchObject({ state: 'open', line: expect.stringMatching(/^The pull request was not opened: /) });
    expect(sh(w.base.remote, 'branch', '--list', 'knowledge/*')).toBe('');
  });
  it('asks again after Kestrel stopped before the push, and a second yes opens the request', async () => {
    const w = await world();
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    w.held.fetch = new Promise(() => undefined);
    await w.runtime.suggestions.answer(w.id, w.cards()[0]!.id, 'open');
    const { next, card } = await w.restart();
    // What a stop later in the work leaves: the throwaway worktree, which holds the branch.
    mkdirSync(w.workDir, { recursive: true });
    sh(w.base.dir, 'worktree', 'add', '-q', '-b', 'knowledge/platform-how-the-queue-retries-a-job', join(w.workDir, 'proposal-left'), 'origin/main');
    const asked = await card();
    expect(asked).toMatchObject({ state: 'open', line: expect.stringMatching(/^Kestrel stopped while opening the pull request/) });
    await next.suggestions.answer(w.id, asked.id, 'open');
    await next.suggestions.idle();
    expect(await card()).toMatchObject({ state: 'answered', line: expect.stringMatching(/^Added /), link: expect.stringMatching(/^https:/) });
    expect(existsSync(join(w.workDir, 'proposal-left'))).toBe(false);
  });
  it('takes the request the host made though its answer was lost, and leaves its branch', async () => {
    const w = await world();
    w.openFailure.reason = 'timed out';
    w.openFailure.made = 'https://example.test/acme/knowledge/pull/8';
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    expect(await accept(w)).toMatchObject({ state: 'answered', link: 'https://example.test/acme/knowledge/pull/8' });
    expect(sh(w.base.remote, 'branch', '--list', 'knowledge/*')).not.toBe('');
  });
  it('names the branch when no open request can be found for it', async () => {
    const w = await world();
    sh(w.base.dir, 'push', '-q', 'origin', 'main:refs/heads/knowledge/platform-how-the-queue-retries-a-job');
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    const closed = await accept(w);
    expect(closed.state).toBe('expired');
    expect(closed.link).toBeUndefined();
    expect(closed.line).toMatch(/the branch knowledge\/platform-how-the-queue-retries-a-job is already on the knowledge base’s remote, with no open pull request found/);
  });
  it('takes a corrected proposal after a card was closed for an open request or put off with Not now', async () => {
    const w = await world();
    const branch = 'knowledge/platform-how-the-queue-retries-a-job';
    sh(w.base.dir, 'push', '-q', 'origin', `main:refs/heads/${branch}`);
    w.openRequests.set(branch, 'https://example.test/acme/knowledge/pull/7');
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    await accept(w);
    // The old request was merged and its branch deleted; the agent comes back with a combined version.
    sh(w.base.dir, 'push', '-q', 'origin', `:refs/heads/${branch}`);
    w.openRequests.clear();
    const [second, duplicate] = await w.turn([(t) => t.knowledgePropose({ ...PROPOSAL, body: 'Combined: three tries, a minute apart.' }), (t) => t.knowledgePropose(PROPOSAL)]);
    expect(second!.text).toBe(SHOWN_TEXT); // the closed card neither blocks it nor counts
    expect(duplicate!.text).toMatch(/still open/); // no duplicate while one is open
    await w.runtime.suggestions.answer(w.id, w.cards()[1]!.id, 'deny');
    const [third] = await w.turn([(t) => t.knowledgePropose({ ...PROPOSAL, body: 'Combined, corrected.' })]);
    expect(third!.text).toBe(SHOWN_TEXT); // Not now does not stop a corrected proposal
    expect(w.cards().map((c) => c.state)).toEqual(['expired', 'dismissed', 'open']);
    const opened = await accept(w, 2);
    expect(opened.state).toBe('answered');
    expect(sh(w.base.remote, 'show', `${branch}:entries/platform/how-the-queue-retries-a-job.md`)).toContain('Combined, corrected.');
    // Two cards the user answered: the limit holds.
    const [over] = await w.turn([(t) => t.knowledgePropose({ ...PROPOSAL, title: 'Rotating the signing key' })]);
    expect(over!.text).toMatch(/proposed 2 entries already/);
  });
  it('does not propose an entry again once its pull request was opened from this session', async () => {
    const w = await world();
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    await accept(w);
    const [again] = await w.turn([(t) => t.knowledgePropose({ ...PROPOSAL, body: 'Changed.' })]);
    expect(again!.text).toMatch(/pull request was already opened for that entry/);
  });
  it('corrects an existing entry with updates, keeping its owner and scope', async () => {
    const w = await world();
    await w.turn([(t) => t.knowledgePropose({ title: 'How the API checks a token', summary: 'Signature, then expiry, then scope.', body: 'It checks the signature first.', updates: 'api/auth' })]);
    expect(w.cards()[0]).toMatchObject({ title: 'Propose this correction to Acme platform?' });
    await accept(w);
    const file = sh(w.base.remote, 'show', 'knowledge/api-auth:entries/api/auth.md');
    expect(file).toContain('owner: platform');
    expect(file).toContain('scope: example.test/acme/api');
    expect(file).toContain('It checks the signature first.');
  });
  it('refuses, with what to do, before the user is asked anything', async () => {
    const w = await world();
    const refused = await w.turn([
      (t) => t.knowledgePropose({ ...PROPOSAL, body: `The token is ${['glpat', 'ABCDEFGHIJK'.repeat(2)].join('-')}.` }),
      (t) => t.knowledgePropose({ ...PROPOSAL, title: 'How a deploy reaches production' }),
      (t) => t.knowledgePropose({ ...PROPOSAL, area: 'misc' }),
      (t) => t.knowledgePropose({ ...PROPOSAL, body: 'x'.repeat(KNOWLEDGE_BODY_MAX + 1) }),
      (t) => t.knowledgePropose({ ...PROPOSAL, updates: 'platform/nope' }),
    ]);
    expect(refused.every((r) => r.isError)).toBe(true);
    expect(refused[0]!.text).toMatch(/looks like it holds an access token/);
    expect(refused[1]!.text).toMatch(/already has "How a deploy reaches production" \(platform\/deploys\).*updates: "platform\/deploys"/);
    expect(refused[2]!.text).toMatch(/one of: api, platform, web\. A new area is made by a person/);
    expect(refused[3]!.text).toMatch(/Split it into two entries/);
    expect(refused[4]!.text).toMatch(/has no entry "platform\/nope" to update/);
    expect(w.cards()).toEqual([]);
  });
  it('lets one session propose twice, and no more', async () => {
    const w = await world();
    const [a, b, c] = await w.turn([
      (t) => t.knowledgePropose(PROPOSAL),
      (t) => t.knowledgePropose({ ...PROPOSAL, title: 'Where the dead-letter table is' }),
      (t) => t.knowledgePropose({ ...PROPOSAL, title: 'Rotating the signing key' }),
    ]);
    expect([a!.text, b!.text]).toEqual([SHOWN_TEXT, SHOWN_TEXT]);
    expect(c!.text).toMatch(/proposed 2 entries already/);
    expect(w.cards()).toHaveLength(2);
  });
  it('stops proposing after Don’t ask again', async () => {
    const w = await world();
    await w.turn([(t) => t.knowledgePropose(PROPOSAL)]);
    const answered = await w.runtime.suggestions.answer(w.id, w.cards()[0]!.id, 'never');
    expect(answered.line).toMatch(/won’t ask again \(Settings → Workflow → Knowledge base\)/);
    expect((await w.runtime.knowledge.settings()).proposals).toBe('never');
    const [again] = await w.turn([(t) => t.knowledgePropose({ ...PROPOSAL, title: 'Rotating the signing key' })]);
    expect(again).toMatchObject({ isError: true, text: expect.stringMatching(/chose not to be asked/) });
  });
});

const route = (w: Awaited<ReturnType<typeof world>>, method: string, body: Record<string, unknown> = {}) => knowledgeRoute(['api', 'knowledge'], method, async () => body, w.runtime.knowledge);

describe('the knowledge base setting', () => {
  it('offers the registered projects that have a manifest, and shows the one in use as read', async () => {
    const w = await world({ choose: false });
    const before = (await route(w, 'GET'))!.body as KnowledgeView;
    expect(before).toMatchObject({ settings: { projectId: null, proposals: 'ask' }, candidates: [{ projectId: w.brain.id, project: 'knowledge', name: 'Acme platform' }], base: null });
    const after = (await route(w, 'PATCH', { projectId: w.brain.id }))!.body as KnowledgeView;
    expect(after.base).toMatchObject({ project: 'knowledge', name: 'Acme platform', ref: 'origin/main', entries: 4, areas: ['api', 'platform', 'web'], stale: 1 });
    expect(after.base!.skipped).toHaveLength(1);
  });
  it('refuses a project that is not a knowledge base, and a value it does not know', async () => {
    const w = await world({ choose: false });
    expect(await route(w, 'PATCH', { projectId: w.api.id })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/api has no kestrel-knowledge\.json/) } });
    expect(await route(w, 'PATCH', { proposals: 'always' })).toMatchObject({ status: 400 });
    expect(await route(w, 'PATCH', {})).toMatchObject({ status: 400 });
    expect(await route(w, 'PATCH', { projectId: null })).toMatchObject({ status: 200 });
  });
});

describe('checking the knowledge base for changes', () => {
  afterEach(() => vi.useRealTimers());

  /** A service of its own over a world's projects, with a clock and a fetch the test holds. */
  async function watched() {
    const w = await world();
    let now = NOW;
    const fetches: string[] = [];
    const knowledge = new Knowledge(async () => (await w.workspace.state()).projects, { now: () => now, fetch: async (repo) => void fetches.push(repo) });
    await knowledge.setSettings({ projectId: w.brain.id });
    return { ...w, knowledge, fetches, pass: (minutes: number) => { now += minutes * 60_000; } };
  }

  it('uses cached hints until refresh, checks the latest commit on search and drops hints when disabled', async () => {
    const { knowledge, api, base } = await watched();
    const first = await knowledge.briefFor(api);
    await knowledge.refresh(base.dir);
    expect(first?.index).toContain('api/auth');
    write(base.dir, { 'entries/api/auth.md': entry('Rotating credentials', { scope: ['example.test/acme/api'] }) });
    sh(base.dir, 'commit', '-qam', 'update');
    sh(base.dir, 'push', '-q', 'origin', 'main');
    expect(await knowledge.briefFor(api)).toEqual(first);
    expect(await knowledge.search(api, 'rotating')).toContain('Rotating credentials');
    expect((await knowledge.briefFor(api))?.index).toContain('Rotating credentials');
    await knowledge.setSettings({ projectId: null });
    expect(await knowledge.briefFor(api)).toBeNull();
  });

  it('fetches again only once the chosen interval has passed', async () => {
    const w = await watched();
    expect((await w.knowledge.settings()).fetchMinutes).toBe(10);
    await w.knowledge.refresh(w.base.dir);
    w.pass(9);
    await w.knowledge.refresh(w.base.dir);
    expect(w.fetches).toHaveLength(1);
    await w.knowledge.setSettings({ fetchMinutes: 5 });
    await w.knowledge.refresh(w.base.dir);
    expect(w.fetches).toHaveLength(2);
    w.pass(4);
    await w.knowledge.refresh(w.base.dir);
    expect(w.fetches).toHaveLength(2);
  });

  it('fetches on that interval with no session starting, and stops when told to', async () => {
    const w = await watched();
    await w.knowledge.setSettings({ fetchMinutes: 30 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    w.knowledge.start();
    await vi.waitFor(() => expect(w.fetches).toHaveLength(1));
    await w.knowledge.refresh(w.base.dir); // Wait for the first round’s index refresh before advancing its timer.
    w.pass(30);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await vi.waitFor(() => expect(w.fetches).toHaveLength(2));
    w.knowledge.stop();
    w.pass(60);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(w.fetches).toHaveLength(2);
  });

  it('fetches nothing while no knowledge base is chosen', async () => {
    const w = await watched();
    await w.knowledge.setSettings({ projectId: null });
    w.knowledge.start();
    await new Promise((done) => setTimeout(done, 200));
    w.knowledge.stop();
    expect(w.fetches).toEqual([]);
  });

  it('takes an interval only from its list', async () => {
    const w = await world();
    expect(await route(w, 'PATCH', { fetchMinutes: 1 })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/one of 5, 10, 30, 60, 240/) } });
    expect(await route(w, 'PATCH', { fetchMinutes: 60 })).toMatchObject({ status: 200, body: { settings: { fetchMinutes: 60 } } });
  });
});
