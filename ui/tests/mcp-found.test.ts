// "Found in other apps" (mcp/found-groups.ts): one row for each server, what still has to be chosen, what a bar's action
// does to the rows picked, and what is said of it afterwards.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foundGroups, MCP_COPIES_MAX, type McpAccountServer, type McpFoundKestrel, type McpFoundServer } from '@kestrel/agent-contract/connect';
import { actionLabel, chooseText, copyId, copyWords, couldRun, existingVariants, existingWords, foundCell, foundRows, matchesFound, planOf, receiptOf, reviewWords, runWords, valueLetters, type FoundRow } from '../src/mcp/found-groups.ts';

const laptop = { id: 'l', name: 'Laptop', here: true }, studio = { id: 's', name: 'Studio', here: false };
const computers = [laptop, studio];
interface Given { on?: string; scope?: McpFoundServer['scope']; folder?: string; name?: string; args?: string; value?: string; blocked?: string; kestrel?: Partial<McpFoundKestrel>; older?: true }
let made = 0;
const found = ({ scope = 'user', folder, name = 'files', args = 'x:0', value, blocked, kestrel, older }: Given): McpFoundServer => ({
  key: `k${made++}`, name, nameInKestrel: name, scope, kind: 'stdio', where: 'files-mcp', folder: folder ?? null, used: false,
  ...(older ? {} : { seen: `seen${made}`, same: { target: 'x:files', args, names: value ? ['TOKEN'] : [], variant: `${args}|${value ?? ''}`, values: value ? { TOKEN: value } : {} } }),
  ...(blocked ? { blocked } : {}), ...(kestrel ? { kestrel: { id: 'k', pin: 'p', name: 'files', differs: [], values: 'same' as const, ...kestrel } } : {}),
});
const server = (over: Partial<McpAccountServer['versions'][number]> = {}, stays: McpAccountServer['stays'] = null): McpAccountServer => ({
  id: 'k', name: 'files', stays, differs: [], versions: [{ id: 'k', revision: 'r', pin: 'p', everyProject: true, projects: [], everyComputer: false, computers: ['s'], runsOn: ['s'],
    server: { name: 'files', kind: 'stdio', command: 'files-mcp', args: [], env: [{ key: 'TOKEN', secret: true, set: true, vaultId: 'v' }], headers: [], projectId: null, where: 'files-mcp' }, ...over }],
});
const rowsOf = (copies: Given[], servers: McpAccountServer[] = [], choices: ReadonlyMap<string, string> = new Map()): FoundRow[] =>
  foundRows(foundGroups(computers.map((c) => ({ computer: c.id, servers: copies.filter((g) => (g.on ?? 'l') === c.id).map(found) }))), choices, { servers });
const none = new Map<string, readonly string[]>();

test('copies that say the same are one row, ready to come in', () => {
  const [row, ...more] = rowsOf([{}, { scope: 'codex' }, { scope: 'opencode' }]);
  assert.equal(more.length, 0);
  assert.equal(row!.state, 'ready');
  assert.deepEqual(foundCell(row!, computers), { title: '3 copies', detail: '3 apps' });
  assert.equal(reviewWords(row!).title, 'These copies match');
});

test('copies that differ wait for a choice, which brings its own settings and access alone', () => {
  const copies: Given[] = [{ value: 'a' }, { scope: 'codex', value: 'b' }, { scope: 'project', folder: '/work/atlas', value: 'b' }];
  const groups = foundGroups([{ computer: 'l', servers: copies.map(found) }]);
  const [row] = foundRows(groups, new Map(), { servers: [] });
  assert.equal(row!.state, 'choose');
  // The same settings in one folder are a choice of their own: it gives no other project the server.
  assert.equal(row!.options.length, 3);
  assert.equal(reviewWords(row!).title, 'Saved value differs');
  assert.equal(planOf(row!, none, computers), null);
  const folder = row!.options[2]!;
  const [chosen] = foundRows(groups, new Map([[row!.key, folder.id]]), { servers: [] });
  assert.equal(chosen!.state, 'ready');
  const plan = planOf(chosen!, none, computers)!;
  assert.equal(plan.bring!.key, folder.from!.found.key);
  // The others are settled with it, and nothing more is run because of that.
  assert.deepEqual(plan.parts.map((p) => [p.copies.length, p.run]), [[2, []]]);
  // A choice of a copy that has gone is none.
  assert.equal(foundRows(groups, new Map([[row!.key, 'gone']]), { servers: [] })[0]!.state, 'choose');
});

test('values on two computers are never called the same, nor lettered', () => {
  const [row] = rowsOf([{ value: 'a' }, { on: 's', value: 'a' }]);
  assert.equal(row!.state, 'choose');
  assert.equal(reviewWords(row!).title, 'Saved values can’t be compared between computers');
  const letter = valueLetters(row!.copies);
  assert.deepEqual(row!.copies.map(letter), [null, null]);
  assert.equal(copyWords(row!.copies[1]!, computers, null).detail, 'files-mcp · Saved value · equality unknown · All projects');
});

test('one computer’s letters stand for its values, A first', () => {
  const [row] = rowsOf([{ value: 'x' }, { scope: 'codex', value: 'y' }, { scope: 'desktop', value: 'x', args: 'x:1' }, { scope: 'opencode' }]);
  const letter = valueLetters(row!.copies);
  assert.deepEqual(row!.copies.map(letter), ['A', 'B', 'A', null]);
});

test('a copy that cannot come in says why, alone or among others, and is never the one chosen', () => {
  const why = 'TOKEN uses a substitution only the other app can fill in. Add it in Kestrel.';
  const [alone] = rowsOf([{ blocked: why }]);
  assert.equal(alone!.state, 'blocked');
  assert.equal(alone!.options[0]!.blocked, why);
  assert.equal(planOf(alone!, none, computers), null);
  const [mixed] = rowsOf([{ blocked: why, args: 'x:1' }, { scope: 'codex' }]);
  assert.equal(mixed!.state, 'choose');
  const [picked] = foundRows([mixed!.group], new Map([[mixed!.key, mixed!.options[0]!.id]]), { servers: [] });
  assert.equal(picked!.state, 'choose', 'one that cannot come in is no choice');
});

test('an older Kestrel’s copies stay apart, and are brought in without what it cannot say', () => {
  const rows = rowsOf([{ older: true }, { older: true, scope: 'codex' }]);
  assert.equal(rows.length, 2);
  assert.deepEqual(planOf(rows[0]!, none, computers), { bring: { computer: 'l', key: rows[0]!.copies[0]!.found.key }, server: null, parts: [] });
});

test('only what is ready is counted and named by the action', () => {
  const ready = rowsOf([{}])[0]!, choose = rowsOf([{ value: 'a', name: 'desk' }, { value: 'b', name: 'desk', scope: 'codex' }])[0]!;
  assert.equal(actionLabel([], none, computers), 'Bring into Kestrel');
  assert.equal(actionLabel([choose], none, computers), 'Bring into Kestrel');
  assert.equal(actionLabel([ready, choose], none, computers), 'Bring 1 into Kestrel');
  assert.equal(chooseText([ready, choose]), 'Choose a copy of desk to include it in this import.');
  assert.equal(chooseText([ready]), null);
});

test('matching copies on another computer go on running there; a folder’s copy brings none along', () => {
  const [row] = rowsOf([{}, { on: 's' }]);
  assert.deepEqual(planOf(row!, none, computers)!.parts[0]!.run, ['s']);
  const [local] = rowsOf([{ folder: '/work/atlas', scope: 'project' }]);
  assert.deepEqual(planOf(local!, none, computers)!.parts, []);
});

const twelve: Given[] = [
  ...['a', 'b', 'c'].map((f): Given => ({ scope: 'project', folder: `/work/${f}`, value: 'k', kestrel: {} })),
  { value: 'o', kestrel: { differs: ['values'], values: 'differ' } },
  { scope: 'codex', value: 'p', args: 'x:1', kestrel: { differs: ['arguments', 'values'], values: 'differ' } },
];

test('copies of a server Kestrel has are settled against it, by what differs, without its values', () => {
  const [row] = rowsOf(twelve, [server()]);
  assert.equal(row!.state, 'existing');
  assert.deepEqual(foundCell(row!, computers), { title: 'Laptop', detail: '5 copies · 3 variants' });
  assert.deepEqual(existingVariants(row!).map((v) => [v.title, v.detail, v.copies.length]), [['Matches Kestrel', '3 folders', 3], ['Different saved value B', 'Claude Code', 1], ['Different arguments and saved value C', 'Codex', 1]]);
  assert.deepEqual(existingWords(row!), { title: 'Keep Kestrel’s command and shared secret', command: 'files-mcp', after: ' and saved value A. Matching letters indicate the same value.' });
  assert.equal(actionLabel([row!], none, computers), 'Resolve 5 copies');
});

test('nothing known to be Kestrel’s value is A, and an unknown one is not said to match', () => {
  const [row] = rowsOf([{ value: 'o', kestrel: { differs: ['values'], values: 'differ' } }], [server()]);
  assert.equal(existingVariants(row!)[0]!.title, 'Different saved value B');
  assert.equal(existingWords(row!).after, '.');
  const [unknown] = rowsOf([{ value: 'o', kestrel: { values: 'unknown' } }], [server()]);
  assert.equal(existingVariants(unknown!)[0]!.title, 'Same settings · saved value not compared');
});

test('variables Kestrel’s server has none of are named, and no letter says it has their value', () => {
  const none = { ...server(), versions: [{ ...server().versions[0]!, server: { ...server().versions[0]!.server, env: [] } }] };
  const [row] = rowsOf([{ value: 'o', kestrel: { differs: ['variables'], values: 'unknown' } }], [none]);
  assert.deepEqual(existingVariants(row!).map((v) => [v.title, v.detail]), [['Different variables', 'Claude Code · Kestrel has no TOKEN']]);
  assert.equal(existingWords(row!).after, '.');
});

test('a choice is for what was shown, and gone once the server, its projects or a copy changed', () => {
  const copies = twelve.map(found);
  const rowOf = (servers: McpAccountServer[], of = copies) => foundRows(foundGroups([{ computer: 'l', servers: of }]), new Map(), { servers })[0]!;
  const row = rowOf([server()]), runs = new Map([[row.key, ['l']]]);
  assert.deepEqual(planOf(rowOf([server()]), runs, computers)!.parts[0]!.run, ['l']);
  for (const changed of [rowOf([server({ pin: 'q' })]), rowOf([server()], copies.map((c, i) => (i ? c : { ...c, seen: 'again' })))]) {
    assert.equal(changed.group.id, row.group.id);
    assert.notEqual(changed.key, row.key);
    assert.deepEqual(planOf(changed, runs, computers)!.parts[0]!.run, []);
    assert.equal(actionLabel([changed], runs, computers), 'Resolve 5 copies');
  }
  // Compared with another version of the server than the one shown, a copy is not said to match it.
  assert.deepEqual([...new Set(existingVariants(rowOf([server({ pin: 'q' })])).map((v) => v.title))], ['Not compared with Kestrel']);
});

test('the computer with the copies runs the server too only when that is asked for', () => {
  const [row] = rowsOf(twelve, [server()]);
  assert.deepEqual(couldRun(row!, computers), [laptop]);
  assert.deepEqual(planOf(row!, none, computers)!.parts[0]!.run, []);
  assert.equal(planOf(row!, none, computers)!.bring, null);
  const runs = new Map([[row!.key, ['l']]]);
  assert.deepEqual(planOf(row!, runs, computers)!.parts[0]!.run, ['l']);
  assert.equal(actionLabel([row!], runs, computers), 'Resolve 5 copies and enable on Laptop');
  assert.deepEqual(runWords(row!, laptop, false, computers, () => 'x'), { label: 'Also run files on Laptop for all projects', help: 'Only Studio will continue to run files in Kestrel.' });
  assert.equal(runWords(row!, laptop, true, computers, () => 'x').help, 'Sessions on Laptop will use Kestrel’s command and shared secret. Studio keeps access.');
  // Where it runs already, or in several versions, or kept to one computer, there is nothing to offer.
  assert.deepEqual(couldRun(rowsOf(twelve, [server({ runsOn: ['l', 's'] })])[0]!, computers), []);
  assert.deepEqual(couldRun(rowsOf(twelve, [{ ...server(), versions: [server().versions[0]!, { ...server().versions[0]!, id: 'k2' }] }])[0]!, computers), []);
  assert.deepEqual(couldRun(rowsOf(twelve, [server({}, 'project')])[0]!, computers), []);
});

test('more copies than one call may carry go in several, and a computer hears once that it runs the server', () => {
  const [row] = rowsOf(Array.from({ length: MCP_COPIES_MAX * 2 + 3 }, (_, i): Given => ({ scope: 'project', folder: `/work/${i}`, kestrel: {} })), [server()]);
  const { parts } = planOf(row!, new Map([[row!.key, ['l']]]), computers)!;
  assert.deepEqual(parts.map((p) => [p.copies.length, p.run.length]), [[MCP_COPIES_MAX, 1], [MCP_COPIES_MAX, 0], [3, 0]]);
  assert.equal(new Set(parts.flatMap((p) => p.copies.map((c) => c.key))).size, MCP_COPIES_MAX * 2 + 3);
});

test('what is said afterwards tells what stayed as it was, and why', () => {
  const [row] = rowsOf(twelve, [server()]);
  const runs = new Map([[row!.key, ['l']]]), plan = planOf(row!, runs, computers)!;
  assert.deepEqual(receiptOf(row!, plan, { name: 'files', covered: 5, left: [], missing: [] }, computers), { title: 'Kept files in Kestrel · 5 copies resolved', detail: 'Now running on Studio and Laptop. Other apps’ files are unchanged.', warn: false });
  const partly = receiptOf(row!, plan, { name: 'files', covered: 4, left: [{ computer: 'l', key: row!.copies[0]!.found.key, reason: 'It changed.' }], missing: [] }, computers);
  assert.equal(partly.warn, true);
  assert.match(partly.detail, /^Still running only on Studio\..*a\/\.mcp\.json on Laptop: It changed\.$/);
  const [fresh] = rowsOf([{}, { on: 's' }]);
  const brought = receiptOf(fresh!, planOf(fresh!, none, computers)!, { name: 'files', covered: 1, left: [], missing: [{ computer: 's', key: 'TOKEN' }] }, computers);
  assert.equal(brought.title, 'Brought files into Kestrel · 1 more copy settled');
  assert.match(brought.detail, /files needs TOKEN on Studio\. Open it to enter the value\./);
});

test('a search finds a row by its alias, app, folder and computer', () => {
  const [row] = rowsOf([{ name: 'file-s' }, { name: 'files', scope: 'codex' }, { on: 's', scope: 'project', folder: '/work/atlas' }]);
  for (const query of ['FILE-S', 'codex', 'atlas', 'studio', ' files ']) assert.equal(matchesFound(row!, query, computers), true, query);
  assert.equal(matchesFound(row!, 'weather', computers), false);
  assert.equal(new Set(row!.copies.map(copyId)).size, 3);
});
