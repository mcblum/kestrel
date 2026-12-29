// A part or a designer on another computer that is asked for more, and merge_part bringing its branch back, between two
// real desks.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { type Desk } from '../connect/link/two-desks.ts';
import { until, type Turn } from '../test-agent.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import { suggestionsIn } from '@kestrel/agent-contract/core';
import { partElsewhereReportLine } from '@kestrel/agent-contract/delegation';
import { scopeText, scopeView } from '@kestrel/agent-contract/delegation';
import { acrossDesks, git, world, type World, caller, childThere, conversation, newsFor, quiet } from './across-test-support.ts';

acrossDesks();

describe('a part on another computer comes back by merge_part (shared/own-worktree.ts)', () => {
  it('worktree "own" with a machine is refused, with the reason, for a task that is no part', async () => {
    const w = await world();
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Read it.', title: 'Read it', role: 'review', machine: 'Mac mini', worktree: 'own' }] as never });
    });
    expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/review or verify part reads your work where it is/) });
    expect(w.mini.fake.starts).toHaveLength(0);
  });

  it('records where it branched from, is listed in its Scope of Work with its branch and computer, and merges after its branch is fetched', async () => {
    const w = await world();
    // The part's turn there: it commits its work on its own branch.
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'parser.txt'), 'parsed\n');
      git(turn.options.directory, 'add', '.');
      git(turn.options.directory, 'commit', '-q', '-m', 'feat: the parser');
      turn.emit({ type: 'message', id: 'p1', text: 'Parser built.', delta: 'Parser built.', done: true });
    };
    let answer = '';
    const session = await caller(w, async (turn) => {
      writeFileSync(join(turn.options.directory, 'lead.txt'), 'lead work\n');
      // `worktree: "own"` with a machine is accepted: a part there always has a worktree of its own.
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the parser.', title: 'Parser', role: 'build', machine: 'mac mini', worktree: 'own' }] })).text;
    });
    expect(answer).toMatch(/^Started 1 session/);
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    const lead = (await w.laptop.workspace.state()).sessions.find((s) => s.id === session.id)!;
    const pushed = git(w.r.origin, 'rev-parse', `refs/heads/${lead.branch}`);
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === result!.id)?.part).toEqual({ intoId: session.id, from: { branch: lead.branch, sha: pushed } });

    // Its report names its branch and head as data, and tells the caller how it comes back.
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    const report = w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text;
    expect(report).toContain(partElsewhereReportLine('merge_part'));
    const child = (await childThere(w.mini, result!.id))!;
    const childHead = git(w.r.origin, 'rev-parse', `refs/heads/${child.branch}`);
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === result!.id)?.part).toMatchObject({ branch: child.branch, head: childHead, pushed: true });

    // Drawn as a part, by the one state rule, with its computer's name; and so listed by the Scope of Work.
    await quiet(async () => (await w.laptop.workspace.view()).sessions.find((s) => s.id === result!.id)?.part?.state === 'awaiting-merge', 'the part is awaiting merge');
    const view = await w.laptop.workspace.view();
    expect(view.sessions.find((s) => s.id === result!.id)?.part).toMatchObject({ state: 'awaiting-merge', on: 'Mac mini', branch: child.branch, from: { branch: lead.branch, sha: pushed } });
    const scope = scopeView(session.id, undefined, { sessions: view.sessions, links: view.links });
    expect(scope.rows).toEqual([expect.objectContaining({ id: result!.id, role: null, state: 'awaiting-merge', on: 'Mac mini', branch: child.branch, status: 'Awaiting merge', worktree: 'own' })]);
    expect(scopeText(scope)).toContain(`• Parser (${result!.id}) · Awaiting merge · own worktree ${child.branch} · on Mac mini`);

    // merge_part fetches its branch from origin and merges it into the caller's branch, in the caller's worktree.
    const merged = await w.laptop.runtime.delegation.hostFor(session.id).mergePart({ session: result!.id });
    expect(merged.isError, merged.text).not.toBe(true);
    expect(merged.text).toMatch(new RegExp(`^Merged "Parser" \\(\`${child.branch}\` at ${childHead.slice(0, 7)}\\) into \`${lead.branch}\``));
    expect(readFileSync(join(lead.worktreePath!, 'parser.txt'), 'utf8')).toBe('parsed\n');
    expect(git(lead.worktreePath!, 'log', '-1', '--format=%P')).toContain(childHead);
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === result!.id)?.part?.merge).toMatchObject({ status: 'merged', head: childHead });
    await quiet(async () => (await w.laptop.workspace.view()).sessions.find((s) => s.id === result!.id)?.part?.state === 'merged', 'the part is merged');
  });
});

describe('a part on another computer that is asked for more', () => {
  const commitThere = (cwd: string, file: string) => {
    writeFileSync(join(cwd, file), `${file}\n`);
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-q', '-m', `feat: ${file}`);
  };
  const said = (turn: Turn, id: string, text: string) => turn.emit({ type: 'message', id, text, delta: text, done: true });
  /** A Build part there whose first round is merged here; each `ask` is a round that commits the file it names. */
  async function merged(w: World) {
    w.mini.fake.script = async (turn) => {
      const file = /commit (\S+\.txt)/.exec(turn.text)?.[1];
      if (file) commitThere(turn.options.directory, file);
      said(turn, `m-${file ?? turn.n}`, file ? `Made ${file}.` : 'Read it.');
    };
    let answer = '';
    const lead = await caller(w, async (turn) => {
      // The part that runs here has a first turn too.
      if (turn.text !== 'go') return;
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'commit one.txt', title: 'Parser', role: 'build', machine: 'Mac mini' }, { project: 'Shop', brief: 'Read the page.', title: 'Reader', worktree: 'own', role: 'build' }], name: 'Release', objective: 'Ship it' })).text;
    });
    const ids = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; on?: string }[];
    const part = ids.find((r) => r.on === 'Mac mini')!.id;
    const other = ids.find((r) => r.on !== 'Mac mini')!.id;
    const kept = async () => (await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === part)!.part!;
    await quiet(async () => (await kept()).head !== undefined, 'the first round is reported');
    const tools = w.laptop.runtime.delegation.hostFor(lead.id);
    expect((await tools.mergePart({ session: part })).text).toMatch(/^Merged "Parser"/);
    const child = (await childThere(w.mini, part))!;
    const headThere = () => git(child.worktreePath!, 'rev-parse', 'HEAD');
    const onOrigin = () => git(w.r.origin, 'rev-parse', `refs/heads/${child.branch}`);
    const heard = () => newsFor(w.laptop, 'finished the turn you asked it for');
    const ask = async (message: string, by = lead.id, completion?: 'record') => {
      const asked = await w.laptop.runtime.delegation.hostFor(by).askSession({ session: part, message, ...(completion ? { completion } : {}) });
      expect(asked.isError, asked.text).not.toBe(true);
    };
    const leadPath = (await w.laptop.workspace.state()).sessions.find((s) => s.id === lead.id)!.worktreePath!;
    return { lead, leadPath, part, other, kept, tools, child, headThere, onOrigin, heard, ask };
  }

  it.each(['wake', 'record'] as const)('pushes the new commit, and merge_part brings it, after a merge (%s)', async (completion) => {
    const w = await world();
    const p = await merged(w);
    const first = p.headThere();
    await p.ask('commit two.txt', p.lead.id, completion === 'record' ? completion : undefined);
    await quiet(async () => (await p.kept()).head !== first, 'the second round is reported');
    expect(p.headThere()).not.toBe(first);
    expect(p.onOrigin()).toBe(p.headThere());
    expect(await p.kept()).toMatchObject({ head: p.headThere(), pushed: true, merge: { status: 'merged', head: first } });
    if (completion === 'wake') expect(p.heard()[0]!.text).toContain(partElsewhereReportLine('merge_part'));
    const again = await p.tools.mergePart({ session: p.part });
    expect(again.text).toMatch(new RegExp(`^Merged "Parser" \\(\`${p.child.branch}\` at ${p.headThere().slice(0, 7)}\\)`));
    expect(readFileSync(join(p.leadPath, 'two.txt'), 'utf8')).toBe('two.txt\n');
  });

  it('says a refused push in the report, and merge_part says the commit is not there instead of that nothing is new', async () => {
    const w = await world();
    const p = await merged(w);
    const first = p.onOrigin();
    const hook = join(w.r.origin, 'hooks', 'pre-receive');
    mkdirSync(join(w.r.origin, 'hooks'), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // Asked only to record it: a push that failed is said at once all the same.
    await p.ask('commit two.txt', p.lead.id, 'record');
    await quiet(() => p.heard().length > 0, 'the asker hears of the failed push');
    expect(p.heard()[0]!.text).toMatch(/not on `origin`: Could not push/);
    expect(p.onOrigin()).toBe(first);
    expect(await p.kept()).toMatchObject({ head: p.headThere(), pushed: false });
    const refused = await p.tools.mergePart({ session: p.part });
    expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(new RegExp(`^${p.headThere().slice(0, 7)} of "Parser" is not on`)) });
    // Pushed after all with the next round, which made no commit of its own.
    rmSync(hook);
    await p.ask('Try again.');
    await quiet(async () => (await p.kept()).pushed === true, 'the next round pushes it');
    expect((await p.tools.mergePart({ session: p.part })).text).toMatch(/^Merged "Parser"/);
  });

  it('pushes nothing of a session folded under one here', async () => {
    const w = await world();
    const p = await merged(w);
    const first = p.onOrigin();
    await w.mini.workspace.updateElsewhere((r) => ({ ...r, parents: r.parents.map((x) => ({ ...x, foldId: 'fold-1' })) }));
    await p.ask('commit two.txt');
    await quiet(() => p.heard().length > 0, 'the asker hears');
    expect(p.headThere()).not.toBe(first);
    expect(p.onOrigin()).toBe(first);
    expect(p.heard()[0]!.text).not.toMatch(/origin/);
  });

  it('keeps the head for the session that started it when another one asked, which gains nothing by it', async () => {
    const w = await world();
    const p = await merged(w);
    await p.ask('commit two.txt', p.other);
    await quiet(() => p.heard().length > 0, 'the other session hears');
    expect(p.heard()[0]!.text).not.toMatch(/merge_part|Its commits are on/);
    expect(await p.kept()).toMatchObject({ intoId: p.lead.id, head: p.headThere(), pushed: true });
    expect((await w.laptop.workspace.elsewhere()).children.find((c) => c.childId === p.part)!.parentId).toBe(p.lead.id);
    expect(await w.laptop.runtime.delegation.hostFor(p.other).mergePart({ session: p.part })).toMatchObject({ isError: true });
    expect((await p.tools.mergePart({ session: p.part })).text).toMatch(/^Merged "Parser"/);
  });
});

describe('a designer on another computer that is asked for more', () => {
  const shots = (n: number) => [`screen-${n}-light.png`, `screen-${n}-dark.png`];
  const draw = async (turn: Turn, n: number) => {
    for (const name of shots(n)) {
      writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, n]));
      await turn.options.tools.sendFile({ path: name });
    }
    turn.emit({ type: 'message', id: `drawn-${n}`, text: `Drew screen ${n}.`, delta: '', done: true });
  };
  const designCards = (desk: Desk, id: string) => suggestionsIn(desk.runtime.overlay(id)?.messages ?? []).filter((c) => c.kind === 'design');
  const openCard = (desk: Desk, id: string) => designCards(desk, id).filter((c) => c.state === 'open');
  const names = (card: { payload: Record<string, unknown> }) => (card.payload.shots as { name: string }[]).map((s) => s.name);
  const look = 'Look at what it drew before you go on';

  /** A designer there whose first pass is on a card here. Told "screen n", it draws that screen. */
  async function drawn(w: World) {
    w.mini.fake.script = async (turn) => {
      const n = /screen (\d)/.exec(turn.text)?.[1];
      if (n) await draw(turn, Number(n));
    };
    let answer = '';
    const lead = await caller(w, async (turn) => {
      if (turn.text !== 'go') return;
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Draw screen 1', title: 'Checkout look', role: 'design', machine: 'Mac mini' }, { project: 'Shop', brief: 'Read the page.', title: 'Reader', worktree: 'own', role: 'build' }], name: 'Release', objective: 'Ship it' })).text;
    });
    await quiet(() => openCard(w.laptop, lead.id).length === 1, 'the first pass is on a card');
    const ids = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; on?: string }[];
    const designer = ids.find((r) => r.on === 'Mac mini')!.id;
    const other = ids.find((r) => r.on !== 'Mac mini')!.id;
    const ask = async (message: string, by = lead.id, completion?: 'record') => {
      const asked = await w.laptop.runtime.delegation.hostFor(by).askSession({ session: designer, message, ...(completion ? { completion } : {}) });
      expect(asked.isError, asked.text).not.toBe(true);
    };
    const waiting = async () => (await w.mini.workspace.storedDetail(designer))?.designsUp ?? [];
    const warned = () => conversation(w.mini, designer).filter((m) => m.text.includes('not on a design review yet'));
    return { lead, designer, other, ask, waiting, warned };
  }

  it.each(['wake', 'record'] as const)('the pass it was asked for is on the review, and the session that started it is told to look, once (%s)', async (completion) => {
    const w = await world();
    const d = await drawn(w);
    await d.ask('Draw screen 2', d.lead.id, completion === 'record' ? completion : undefined);
    await quiet(() => newsFor(w.laptop, 'finished the turn you asked it for').length > 0, 'the asker hears');
    expect(openCard(w.laptop, d.lead.id)).toHaveLength(1);
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual([...shots(1), ...shots(2)]);
    const told = newsFor(w.laptop, 'finished the turn you asked it for');
    expect(told).toHaveLength(1);
    expect(told[0]!.text.split(look)).toHaveLength(2);
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(2);
    // Nothing is left to carry: a turn that draws nothing brings neither pass back as new.
    expect(await d.waiting()).toEqual([]);
    expect(d.warned()).toEqual([]);
  });

  it('asked by a third session: the card goes to the session that started it, once, and only that one is told to look', async () => {
    const w = await world();
    const d = await drawn(w);
    await d.ask('Draw screen 2', d.other);
    await quiet(() => newsFor(w.laptop, 'finished the turn you asked it for').length > 0 && names(openCard(w.laptop, d.lead.id)[0]!).length === 4, 'both hear');
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(2);
    expect(designCards(w.laptop, d.other)).toHaveLength(0);
    expect(newsFor(w.laptop, 'finished the turn you asked it for').map((t) => t.text.includes(look))).toEqual([false]);
    expect(newsFor(w.laptop, 'Your delegated session').filter((t) => t.text.includes(look))).toHaveLength(2);
  });

  it('a report that could not be held leaves the pass to the next turn, and says so', async () => {
    const w = await world();
    const d = await drawn(w);
    const reports = w.mini.runtime.elsewhereReports;
    const keep = vi.spyOn(reports, 'keep').mockRejectedValueOnce(new Error('disk full'));
    await d.ask('Draw screen 2');
    await quiet(() => d.warned().length === 1, 'the designer’s session says its screenshots wait');
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual(shots(1));
    expect(await d.waiting()).toHaveLength(1);
    keep.mockRestore();
    await d.ask('Draw screen 3');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 6, 'the next turn carries both');
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual([...shots(1), ...shots(2), ...shots(3)]);
    expect(await d.waiting()).toEqual([]);
  });

  it('a pass the user asked for there, which nobody here is told of, waits for the next report and says so', async () => {
    const w = await world();
    const d = await drawn(w);
    await w.mini.runtime.reply(d.designer, 'Draw screen 2');
    await quiet(() => d.warned().length === 1, 'the designer’s session says its screenshots wait');
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(1);
    // The designer's folder moves on while the pass waits: one picture deleted, the other drawn over.
    const folder = (await childThere(w.mini, d.designer))!.worktreePath!;
    rmSync(join(folder, 'screen-2-light.png'));
    writeFileSync(join(folder, 'screen-2-dark.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 99]));
    await d.ask('Anything else?');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 4, 'the next report carries it');
    expect(designCards(w.laptop, d.lead.id)).toHaveLength(2);
    const carried = (openCard(w.laptop, d.lead.id)[0]!.payload.shots as { sessionId: string; ref: string }[]).slice(2);
    for (const s of carried) expect(readFileSync(w.laptop.runtime.attachments.file(s.sessionId, s.ref)!.path)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]));
    expect(await d.waiting()).toEqual([]);
  });

  it('a picture deleted before its turn ended is missing alone: the rest are on the card, which says so', async () => {
    const w = await world();
    const d = await drawn(w);
    const script = w.mini.fake.script!;
    w.mini.fake.script = async (turn) => {
      await script(turn);
      rmSync(join(turn.options.directory, 'screen-2-light.png'));
    };
    await d.ask('Draw screen 2');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 3, 'the rest arrives');
    expect(names(openCard(w.laptop, d.lead.id)[0]!)).toEqual([...shots(1), 'screen-2-dark.png']);
    expect(openCard(w.laptop, d.lead.id)[0]!.reason).toContain('1 more could not be brought here.');
  });

  it('a report this computer no longer expects gives its pass back, to go with the next one', async () => {
    const w = await world();
    const d = await drawn(w);
    w.mini.fake.hold = true;
    await d.ask('Draw screen 2');
    await quiet(() => w.mini.fake.turns.some((t) => t.text.includes('screen 2')), 'the designer is at work');
    await w.laptop.workspace.updateElsewhere((r) => ({ ...r, expects: [] }));
    w.mini.fake.hold = false;
    w.mini.fake.turns.at(-1)!.done();
    await quiet(() => d.warned().length === 1, 'the designer’s session says its screenshots wait');
    expect(await d.waiting()).toHaveLength(1);
    await d.ask('Anything else?');
    await quiet(() => names(openCard(w.laptop, d.lead.id)[0]!).length === 4, 'the next report carries it');
    expect(await d.waiting()).toEqual([]);
  });
});
