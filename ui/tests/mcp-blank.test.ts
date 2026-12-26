// A Save never puts nothing in the place of a value that works on some computer (mcp/blank.ts, agent-contract's mcp-blank.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { McpServerView, McpValuesThere, McpValueView } from '@kestrel/agent-contract/connect';
import { blankProblem, withKnownBlank } from '../src/mcp/blank.ts';
import { bodyOf, draftOf, switched, type Draft, type ValueRow } from '../src/mcp/draft.ts';

const laptop = { id: 'l', name: 'Laptop', here: true }, studio = { id: 's', name: 'Studio', here: false }, worker = { id: 'w', name: 'Build worker', here: false };
const hosts = [laptop, studio, worker];
const server = (view: McpValueView): McpServerView => ({ name: 'catalog', kind: 'stdio', command: 'node', args: [], env: [view], headers: [], projectId: null, where: 'node' });
const TOKEN: McpValueView = { key: 'TOKEN', secret: true, set: true }, TEXT: McpValueView = { key: 'TOKEN', secret: false, set: true, value: 'eu' };
const has = (set: boolean): McpValuesThere => ({ state: 'ready', values: { TOKEN: { set } } });
const there = new Map([['l', has(true)], ['s', has(true)], ['w', has(false)]]);
const edit = (view: McpValueView, change: (row: ValueRow) => ValueRow): { view: McpServerView; draft: Draft } => {
  const saved = server(view), draft = draftOf(saved);
  return { view: saved, draft: { ...draft, values: draft.values.map(change) } };
};
const problem = (view: McpValueView, change: (row: ValueRow) => ValueRow, answers: ReadonlyMap<string, McpValuesThere> = there) => { const e = edit(view, change); return blankProblem(e.view, e.draft, hosts, answers); };

test('a value of each computer made shared text needs the text', () => {
  assert.match(problem(TOKEN, (r) => switched(r, true, false))!, /^Saving would leave TOKEN with no value on Laptop and Studio\. Enter one/);
  assert.equal(problem(TOKEN, (r) => ({ ...switched(r, true, false), text: 'eu' })), null);
  // One that cannot be asked may have a value: it is never taken for none.
  assert.match(problem(TOKEN, (r) => switched(r, true, false), new Map([['l', has(false)], ['s', { state: 'offline' }], ['w', has(false)]]))!, /on Studio\./);
  assert.equal(problem(TOKEN, (r) => switched(r, true, false), new Map([['l', has(false)], ['s', has(false)], ['w', has(false)]])), null);
});

test('a shared value made each computer’s own needs one for every computer that runs the server, or a word that it has none', () => {
  for (const view of [TEXT, { key: 'TOKEN', secret: true, set: true, vaultId: 'v' } as McpValueView]) {
    assert.match(problem(view, (r) => ({ ...switched(r, false, true), own: { l: 'x' } }))!, /on Studio and Build worker\./);
    assert.equal(problem(view, (r) => ({ ...switched(r, false, true), own: { l: 'x', s: 'y', w: null } })), null);
  }
  assert.match(problem(TOKEN, (r) => switched(r, false, false))!, /on Laptop and Studio\./);
});

test('one renamed is kept by its name, so the new name needs it again', () => {
  assert.match(problem(TOKEN, (r) => ({ ...r, key: 'API_KEY' }))!, /leave API_KEY with no value on Laptop and Studio/);
  assert.equal(problem(TOKEN, (r) => ({ ...r, key: 'API_KEY', own: { l: 'x', s: 'y' } })), null);
  assert.equal(problem(TEXT, (r) => ({ ...r, key: 'REGION' })), null);
});

test('text cleared in place, a value cleared on its computer and one taken out are saved', () => {
  assert.equal(problem(TEXT, (r) => ({ ...r, text: '' })), null);
  assert.equal(problem(TOKEN, (r) => ({ ...r, own: { l: null, s: null } })), null);
  const { view, draft } = edit(TOKEN, (r) => r);
  assert.equal(blankProblem(view, { ...draft, values: [] }, hosts, there), null);
  assert.equal(problem(TOKEN, (r) => r), null);
});

test('a computer known to have none is said to have none, so the save is not refused for what it cannot see', () => {
  const body = (view: McpValueView, change: (row: ValueRow) => ValueRow, answers = there) => { const e = edit(view, change); return (bodyOf(withKnownBlank(e.view, e.draft, hosts, answers), 'l').env as object[])[0]; };
  assert.deepEqual(body(TOKEN, (r) => ({ ...switched(r, false, false), own: { l: 'a', s: 'b' } })), { key: 'TOKEN', secret: true, plain: true, value: 'a', others: { s: 'b', w: null } });
  assert.deepEqual(body(TOKEN, (r) => switched(r, true, false), new Map(hosts.map((h) => [h.id, has(false)]))), { key: 'TOKEN', secret: false, value: '', clear: true });
  // Nothing is added to a value that stays the kind it is.
  assert.deepEqual(body(TOKEN, (r) => r), { key: 'TOKEN', secret: true });
  assert.deepEqual(body(TEXT, (r) => ({ ...r, text: '' })), { key: 'TOKEN', secret: false, value: '' });
});
