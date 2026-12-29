// Two real desks of one account with a clone of one repository each, and a caller on the laptop: what the tests of
// delegating to another computer share (across*.test.ts). They are several files because Vitest runs a file's tests one
// after another: as one file they took longer than the rest of the suite together. Not imported by the app.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { account, closeDesks, type Desk } from '../connect/link/two-desks.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { makeRepo } from '../test-repo.ts';
import { type Quiescent, whenQuiet, type Turn } from '../test-agent.ts';

/** Every server and agent of the test: what `quiet` waits out. */
let quiets: Quiescent[] = [];
/** The background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
export const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

/** Called once at the top of each test file: the time a test with real git may take, and its desks closed after it. */
export function acrossDesks() {
  vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
  beforeEach(() => {
    quiets = [];
  });
  afterEach(closeDesks);
}

/** What the account names the repository: a hosted address, which git sends to the bare `origin` on disk. */
export const REMOTE = 'https://example.test/acme/shop.git';

export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A bare `origin` with one commit on `main`, and a clone of it for each desk that the account reads as one repository. */
export function repos() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-across-')));
  const origin = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = (name: string) => {
    const dir = join(root, name);
    git(root, 'clone', '-q', origin, dir);
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    git(dir, 'config', 'commit.gpgsign', 'false');
    git(dir, 'remote', 'set-url', 'origin', REMOTE);
    git(dir, 'config', `url.${origin}.insteadOf`, REMOTE);
    return dir;
  };
  const laptop = clone('laptop');
  writeFileSync(join(laptop, 'a.txt'), 'one\n');
  git(laptop, 'add', '.');
  git(laptop, 'commit', '-q', '-m', 'first');
  git(laptop, 'push', '-q', 'origin', 'main');
  git(laptop, 'remote', 'set-head', 'origin', 'main');
  const mini = clone('mini');
  return { origin, laptop, mini };
}

/** Two desks of one account, each with its clone of Shop registered, the laptop reading the Mac mini's as the same project. */
export async function world() {
  const a = await account({}, { projects: true });
  quiets.push(a.laptop.workspace, a.laptop.fake, a.mini.workspace, a.mini.fake);
  const r = repos();
  const shopHere = await a.laptop.runtime.registerProject(r.laptop, 'Shop');
  const shopThere = await a.mini.runtime.registerProject(r.mini, 'Shop');
  await a.mini.desk.held!.run();
  await a.laptop.desk.projects!.run();
  await quiet(async () => (await a.laptop.workspace.view()).projects.find((p) => p.id === shopHere.id)?.alsoOn?.some((m) => m.id === a.mini.id()) === true, 'the laptop reads the Mac mini\'s Shop as its own');
  return { ...a, r, shopHere, shopThere };
}

export type World = Awaited<ReturnType<typeof world>>;

/** A session in the laptop's Shop, in Auto (no card), whose first turn runs `first`; it is started and settled. */
export async function caller(w: World, first: (turn: Turn) => Promise<void>) {
  w.laptop.fake.script = async (turn) => {
    if (turn.n === 1) await first(turn);
  };
  const session = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
  await w.laptop.settle();
  return session;
}

export const childThere = async (mini: Desk, id: string) => (await mini.workspace.state()).sessions.find((s) => s.id === id);

/**
 * A lead on the laptop in Shop that split the work: a local child in Docs (so the split makes a workstream) and one on
 * the Mac mini, held running there. Its laptop turns after the first are news; the Mac mini's child's turns run `there`.
 */
export async function split(w: World, there: (turn: Turn) => Promise<void> = async () => undefined, completion?: 'record') {
  const docs = await w.laptop.runtime.registerProject(makeRepo(), 'Docs');
  let away = '';
  w.mini.fake.hold = true;
  w.mini.fake.midTurn = 'accept';
  w.mini.fake.script = there;
  w.laptop.fake.script = async (turn) => {
    if (turn.text !== 'split') return;
    const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Docs', brief: 'Write the page.', title: 'Docs page' }, { project: 'Shop', brief: 'Take the screenshots.', title: 'Screenshots', machine: 'Mac mini', completion }], name: 'Release', objective: 'Ship it' })).text;
    away = (JSON.parse(text.slice(text.indexOf('['))) as { id: string; on?: string }[]).find((r) => r.on === 'Mac mini')!.id;
  };
  const lead = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'split', permission: 'auto' });
  await w.laptop.settle();
  await quiet(async () => (await childThere(w.mini, away))?.state === 'running', 'the screenshots run on the Mac mini');
  await w.mini.desk.held!.run();
  await w.laptop.desk.replica!.run();
  await quiet(async () => (await w.laptop.workspace.view()).sessions.find((s) => s.id === away)?.state === 'running', 'the laptop reads its head');
  return { lead, away, docs, tools: () => w.laptop.runtime.delegation.hostFor(lead.id) };
}

export const conversation = (desk: Desk, id: string) => desk.runtime.recordOf(id)?.messages ?? [];
export const newsFor = (desk: Desk, words: string) => desk.fake.turns.filter((t) => t.text.includes(words));

/** Both desks' heads sent and read. */
export const syncBoth = async (w: World) => {
  for (const desk of [w.mini, w.laptop]) await desk.desk.held!.run();
  for (const desk of [w.mini, w.laptop]) await desk.desk.replica!.run();
};
