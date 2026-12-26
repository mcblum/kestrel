// A value of each computer made the same for all (mcp/sources.ts, draft.ts `afterRefusal`), and the warning of a path in
// one computer's user folder (mcp/homes.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ForeignPath, McpServerView, McpValuesThere, McpValueView, McpVersionView } from '@kestrel/agent-contract/connect';
import { afterRefusal, bodyOf, draftOf, savesOver, shapeOf, switched, type Edit, type ValueRow } from '../src/mcp/draft.ts';
import { homeWarning } from '../src/mcp/homes.ts';
import { testedText } from '../src/mcp/rules.ts';
import { awayText, offered, sourcePicked, sourceLabel, sourceProblem, sourcesOf, sourcesText } from '../src/mcp/sources.ts';

const laptop = { id: 'l', name: 'Laptop', here: true }, studio = { id: 's', name: 'Studio', here: false }, worker = { id: 'w', name: 'Build worker', here: false };
const hosts = [laptop, studio, worker];
const has = (set: boolean, text?: string): McpValuesThere => ({ state: 'ready', values: { TOKEN: { set, ...(text === undefined ? {} : { text }) } } });
const TOKEN: McpValueView = { key: 'TOKEN', secret: true, set: true }, PLAIN: McpValueView = { key: 'TOKEN', secret: true, plain: true, set: true };
const view = (env: McpValueView[], command = 'node'): McpServerView => ({ name: 'files', kind: 'stdio', command, args: [], env, headers: [], projectId: null, where: 'node' });
const rowOf = (v: McpValueView): ValueRow => draftOf(view([v])).values[0]!;
const answers = (l: McpValuesThere, s: McpValuesThere, w: McpValuesThere = has(false)) => new Map([['l', l], ['s', s], ['w', w]]);

test('the one value there is is offered at once, and sent as a source, never as a value', () => {
  const row = offered(switched(rowOf(TOKEN), true, true), hosts, answers(has(false), has(true)));
  assert.equal(row.take, 's');
  assert.deepEqual(sourcesOf(row, hosts, answers(has(false), has(true))).map(sourceLabel), ['Saved on Studio']);
  const body = bodyOf({ ...draftOf(view([TOKEN])), values: [row] }, 'l');
  assert.deepEqual(JSON.parse(JSON.stringify(body)).env, [{ key: 'TOKEN', secret: true, create: { name: 'TOKEN', from: { computer: 's', key: 'TOKEN' } } }]);
});

test('with several values, or one that nobody can ask for, none is chosen for the person, and Save waits', () => {
  for (const there of [answers(has(true), has(true)), answers(has(true), { state: 'offline' }), answers({ state: 'older' }, has(false))]) {
    const row = offered(switched(rowOf(TOKEN), true, true), hosts, there);
    assert.equal(sourcePicked(row), '');
    assert.equal(sourceProblem({ ...draftOf(view([TOKEN])), values: [row] }, hosts, there), 'Choose a value before saving');
  }
});

test('no two values are ever said to differ or to be the same', () => {
  const there = answers(has(true), has(true), { state: 'offline' });
  const row = switched(rowOf(TOKEN), true, true), sources = sourcesOf(row, hosts, there);
  assert.equal(sourcesText(row, sources), 'Laptop and Studio each have a saved value, and Build worker may have one. Choose the one every computer will use.');
  assert.equal(sourcesText({ ...row, take: 'l' }, sources), 'This replaces the separate values on Studio and Build worker.');
});

test('a source that is away blocks Save and says what to do', () => {
  const there = answers(has(true), { state: 'offline' });
  const row = { ...switched(rowOf(TOKEN), true, true), take: 's' }, draft = { ...draftOf(view([TOKEN])), values: [row] };
  assert.match(sourceProblem(draft, hosts, there)!, /^Studio is offline\. .*Saved values stay unchanged\.$/);
  assert.equal(sourceProblem(draft, hosts, answers(has(true), has(true))), null);
  assert.match(sourceProblem(draft, hosts, answers(has(true), has(false)))!, /no value for TOKEN now/);
  assert.match(awayText(sourcesOf(row, hosts, answers(has(true), { state: 'older' }))[1]!)!, /older Kestrel/);
});

test('text stays text and a secret a secret: neither is offered as the other', () => {
  const there = answers(has(true, 'eu'), has(false));
  assert.equal(offered(switched(rowOf(PLAIN), true, false), hosts, there).text, 'eu');
  assert.deepEqual(sourcesOf(switched(rowOf(PLAIN), true, true), hosts, there), []);
  assert.deepEqual(sourcesOf(switched(rowOf(TOKEN), true, false), hosts, there), []);
  // A shared one is Vault's already.
  assert.deepEqual(sourcesOf(rowOf({ ...TOKEN, vaultId: 'v' }), hosts, there), []);
});

const version = (server: McpServerView, revision: string): McpVersionView => ({ id: 'k', revision, pin: 'p', everyProject: true, projects: [], everyComputer: false, computers: ['l'], runsOn: ['l'], server });
const before = version(view([TOKEN]), 'r1');
const edited = (): Edit => {
  const draft = { ...draftOf(before.server), command: 'deno', values: [{ ...switched(rowOf(TOKEN), true, true), take: 'l' }] };
  return { id: 'k', draft, over: JSON.stringify(before.server), revision: 'r1' };
};

test('after a refused Save the secret already shared is as saved, and the rest is still to save', () => {
  const now = version(view([{ ...TOKEN, vaultId: 'v' }]), 'r2');
  const next = afterRefusal(edited(), before, now);
  assert.equal(next.revision, 'r2');
  assert.equal(next.draft.command, 'deno');
  assert.deepEqual([next.draft.values[0]!.take, next.draft.values[0]!.vaultId], ['', 'v']);
  assert.deepEqual(savesOver(next, now), { id: 'k', revision: 'r2' });
  assert.notEqual(shapeOf(next.draft), shapeOf(draftOf(now.server)));
});

test('a refused Save that changed nothing, or a server someone else changed too, leaves the edit as it is', () => {
  const edit = edited();
  assert.equal(afterRefusal(edit, before, before), edit);
  assert.equal(afterRefusal(edit, before, version(view([{ ...TOKEN, vaultId: 'v' }], 'bun'), 'r2')), edit, 'its next Save is refused, not written over theirs');
  assert.equal(afterRefusal(edit, before, version(view([TOKEN], 'bun'), 'r2')), edit);
});

const path = (over: Partial<ForeignPath> = {}): ForeignPath => ({ where: 'command', path: '/Users/you/bin/uvx', computer: 'l', owners: ['s'], ...over }) as ForeignPath;

test('a path in one computer’s user folder names whose it is, who may lack it and what to do', () => {
  assert.deepEqual(homeWarning([path()], 'command', hosts), { title: 'This path is in Studio’s user folder', text: 'Laptop may not find it. Use uvx if it’s on each computer’s PATH, or run only on Studio.' });
  assert.equal(homeWarning([path()], 'argument', hosts), null);
  const both = homeWarning([path({ where: 'argument' }), path({ where: 'argument', path: '/Users/you/data', computer: 'w' })], 'argument', hosts)!;
  assert.equal(both.title, 'These paths are in Studio’s user folder');
  assert.equal(both.text, 'Laptop and Build worker may not find them. Use a folder every computer has, or run only on Studio.');
  assert.equal(homeWarning([path({ owners: [] })], 'command', hosts)!.title, 'This path is in one person’s user folder');
});

test('a test of the servers picked says where each works and why it does not', () => {
  assert.equal(testedText('files', []), 'files is off, so there was nothing to test.');
  assert.equal(testedText('files', [{ computer: laptop, error: null }, { computer: studio, error: null }]), 'files works on Laptop and Studio.');
  assert.equal(testedText('files', [{ computer: laptop, error: null }, { computer: studio, error: 'Not found.' }]), 'files: Studio: Not found. It works on Laptop.');
});
