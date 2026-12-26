// What the MCP server pages say (mcp/rules.ts, mcp/draft.ts): statuses, the list's Computers column, differing versions
// and what a typed draft sends.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { McpAccountList, McpAccountServer, McpStatus, McpVersionView } from '@kestrel/agent-contract/connect';
import { bodyOf, draftOf, shapeOf } from '../src/mcp/draft.ts';
import { aboutOf, accessText, computersCell, everywhere, filesNote, findServer, foundNotes, foundUse, matchesSearch, namesProblem, refOf, shareable, staysText, statusWords, toggledProjects, versionLines, versionsHelp, versionsQuestion, type FoundThere } from '../src/mcp/rules.ts';

const laptop = { id: 'l', name: 'Laptop', here: true }, worker = { id: 'w', name: 'Worker', here: false }, spare = { id: 's', name: 'Spare', here: false };
const computers = [laptop, worker, spare];
const nameOf = (id: string) => ({ web: 'Web', infra: 'Infra' })[id] ?? id;
const vault = (id: string) => (id === 'v' ? { name: 'Deploy key', access: ['l'] } : undefined);
const version = (id: string, over: Partial<McpVersionView> = {}, server: Partial<McpVersionView['server']> = {}): McpVersionView => ({
  id, everyProject: true, projects: [], everyComputer: true, computers: [], runsOn: ['l', 'w', 's'], revision: id, pin: 'p', ...over,
  server: { name: 'docs', kind: 'http', url: 'https://a.example.com/mcp', env: [], headers: [], projectId: null, where: 'a.example.com', ...server },
});
const server = (over: Partial<McpAccountServer> = {}): McpAccountServer => ({ id: 'r1', name: 'docs', stays: null, versions: [version('r1')], differs: [], ...over });
const listOf = (...servers: McpAccountServer[]): McpAccountList => ({ servers, computers, keptOff: [], shared: true, storage: 'keystore' });
const at = (l: McpStatus, w: McpStatus, s: McpStatus) => new Map([['l', { docs: l }], ['w', { docs: w }], ['s', { docs: s }]]);

test('a server is found by its name or the id of any version, and one sharing its name is addressed by id', () => {
  const account = server(), own = server({ id: 'r2', stays: 'project', versions: [version('r2')] });
  const list = listOf(own, account);
  assert.equal(findServer(list, 'docs'), account);
  assert.equal(findServer(list, 'r2'), own);
  assert.deepEqual([refOf(list, account), refOf(list, own)], ['docs', 'r2']);
  assert.equal(findServer(list, 'gone'), null);
});

test('the Computers column names what is wrong, never counts what is not known as ready', () => {
  assert.deepEqual(computersCell(server(), computers, at({ state: 'ready', tools: 1 }, { state: 'ready', tools: 1 }, { state: 'offline' })), { warn: false, title: 'All computers', detail: '2 ready · 1 offline' });
  assert.deepEqual(computersCell(server(), computers, new Map()), { warn: false, title: 'All computers', detail: '3 checking' });
  assert.deepEqual(computersCell(server(), computers, at({ state: 'ready', tools: 1 }, { state: 'needs-vault', values: [] }, { state: 'ready', tools: 2 })), { warn: true, title: 'Worker', detail: 'Needs Vault access · 2 ready' });
  assert.deepEqual(computersCell(server({ versions: [version('r1', { everyComputer: false, runsOn: [] })] }), computers, new Map()), { warn: false, title: 'Off', detail: '' });
  // For all computers, with one taken out: named, never "All computers".
  const but = version('r1', { runsOn: ['l', 's'] });
  assert.deepEqual(computersCell(server({ versions: [but] }), computers, new Map()), { warn: false, title: 'Laptop, Spare', detail: '2 checking' });
  assert.deepEqual([everywhere(but, computers), everywhere(version('r1'), computers)], [false, true]);
  const three = server({ versions: [version('a', { runsOn: ['l'] }), version('b', { runsOn: ['w'] }), version('c', { runsOn: ['s'] })] });
  assert.deepEqual(computersCell(three, computers, new Map()), { warn: true, title: 'Review three versions', detail: 'Laptop, Worker, Spare' });
});

test('each status leads to the one thing that helps', () => {
  const say = (status: McpStatus, computer = worker) => { const { text, action } = statusWords(status, computer, vault); return [text, action]; };
  assert.deepEqual(say({ state: 'ready', tools: 1 }), ['Ready · 1 tool', 'test']);
  assert.deepEqual(say({ state: 'needs-vault', values: [{ key: 'KEY', vaultId: 'v' }] }), ['Deploy key isn’t shared with Worker.', 'share']);
  // Shared already, or gone from Vault: sharing would not help.
  assert.deepEqual(say({ state: 'needs-vault', values: [{ key: 'KEY', vaultId: 'v' }] }, laptop)[1], 'vault');
  assert.deepEqual(say({ state: 'needs-vault', values: [{ key: 'KEY', vaultId: 'gone' }] })[1], 'vault');
  assert.deepEqual(say({ state: 'needs-secret', values: ['KEY'] }), ['KEY is missing on Worker.', 'enter']);
  assert.deepEqual(say({ state: 'needs-secret', values: ['KEY'] }, laptop), ['KEY is missing here.', 'enter']);
  // Setup is offered only where a step provides it.
  assert.deepEqual(say({ state: 'no-command', command: 'uvx', tool: 'uv' })[1], 'setup');
  assert.deepEqual(say({ state: 'no-command', command: 'acme' }), ['Missing acme. Install it there.', 'test']);
  assert.deepEqual([say({ state: 'offline' })[1], say({ state: 'older' })[1], say({ state: 'syncing' })[1]], [null, null, null]);
  assert.deepEqual(shareable({ state: 'needs-vault', values: [{ key: 'A', vaultId: 'v' }, { key: 'B', vaultId: 'v' }] }, 'w', vault), [{ id: 'v', name: 'Deploy key' }]);
});

test('a missing script and a missing program each keep their own words, with the path where there could be several', () => {
  const file = '/opt/metrics/collect.py';
  const say = (status: McpStatus, args: string[] = [file]) => statusWords(status, worker, vault, aboutOf(version('a', {}, { args }), nameOf));
  assert.deepEqual(say({ state: 'no-file', file }), { tone: 'warn', text: 'Script not found at this path', action: 'test' });
  assert.equal(say({ state: 'no-file', file }, [file, '--config', '/etc/metrics.toml']).detail, file);
  assert.equal(say({ state: 'no-file', file: '/etc/metrics.toml' }).text, 'File not found at this path');
  assert.equal(say({ state: 'no-command', command: '/opt/run.sh' }).text, 'Missing /opt/run.sh. Install it there.');
  assert.match(filesNote([{ state: 'no-file', file }, undefined, { state: 'no-file', file }])!, /doesn’t copy the script\. Install it at the path in Arguments/);
  assert.match(filesNote([{ state: 'no-file', file: '/etc/metrics.toml' }])!, /doesn’t copy the file\./);
  assert.equal(filesNote([{ state: 'no-command', command: 'uvx' }, { state: 'ready', tools: 1 }, undefined]), null);
});

test('a computer without the server’s projects names them from this window, and keeps Test', () => {
  const named = (id: string) => ({ web: 'Web', infra: 'Infra' })[id] ?? null;
  const say = (projects: string[], starts = true, everyProject = false) => statusWords({ state: 'no-project', starts }, worker, vault, aboutOf(version('a', { everyProject, projects }), named));
  assert.deepEqual(say(['web']), { tone: 'warn', text: 'Web isn’t on this computer', detail: 'Server starts, but no sessions here can use it.', action: 'test' });
  assert.equal(say(['web'], false).detail, 'No sessions here can use it.');
  assert.equal(say(['web', 'infra']).text, 'Web and Infra aren’t on this computer');
  assert.equal(say(['web', 'infra', 'docs']).text, 'None of its three projects is on this computer');
  assert.equal(say(['gone']).text, 'Its project isn’t on this computer');
  assert.equal(say(['web', 'gone']).text, 'None of its two projects is on this computer');
  // Every project now, and the computer not asked again yet.
  assert.equal(say([], true, true).text, 'Checking…');
  assert.deepEqual(computersCell(server(), computers, at({ state: 'ready', tools: 1 }, { state: 'no-project', starts: true }, { state: 'ready', tools: 1 })), { warn: true, title: 'Worker', detail: 'Project missing · 2 ready' });
});

test('the line under the name says where sessions can use the server, and what is not known', () => {
  const ready: McpStatus = { state: 'ready', tools: 2 }, offline: McpStatus = { state: 'offline' }, checking: McpStatus = { state: 'checking' }, script: McpStatus = { state: 'no-file', file: '/a.py' }, older: McpStatus = { state: 'older' };
  const say = (statuses: Record<string, McpStatus>, runsOn = ['l', 'w', 's'], of = computers) => accessText(of, runsOn, (id) => statuses[id]);
  assert.equal(say({ l: ready, w: ready, s: ready }), 'Available to sessions on all 3 computers');
  assert.equal(say({ l: ready, w: ready }, ['l', 'w'], [laptop, worker]), 'Available to sessions on both computers');
  assert.equal(say({ l: script, w: ready, s: older }), 'Available to sessions on Worker only');
  assert.equal(say({ l: { state: 'no-project', starts: true }, w: ready, s: ready }), '2 of 3 selected computers have session access');
  assert.equal(say({ w: ready }, ['w']), 'Available to sessions on Worker only');
  // Never "only", or none, while a computer has not answered.
  assert.equal(say({ l: script, w: ready, s: offline }), 'Available to sessions on Worker · 1 offline');
  assert.equal(say({ l: ready, w: ready, s: offline }), '2 of 3 selected computers have session access · 1 offline');
  assert.equal(say({ l: ready }), 'Available to sessions on Laptop · 2 checking');
  assert.equal(say({}), 'Checking where sessions can use it…');
  assert.equal(say({ l: script, w: checking, s: offline }), 'No computer found yet where sessions can use it · 1 checking · 1 offline');
  assert.equal(say({ w: offline }, ['w']), 'Worker is offline, so availability isn’t known');
  assert.equal(say({ l: offline, w: offline }, ['l', 'w']), 'Its computers are offline, so availability isn’t known');
  assert.equal(say({ l: script, w: older, s: script }), 'Not available to sessions on any of its 3 computers');
  assert.equal(say({ w: script }, ['w']), 'Not available to sessions on Worker');
  // One whose Kestrel cannot tell whether it has the project is no claim either way.
  const unsure: McpStatus = { state: 'ready', tools: 9, unsure: true };
  assert.equal(say({ l: ready, w: unsure, s: script }), 'Available to sessions on Laptop · 1 not known');
  assert.equal(say({ w: unsure }, ['w']), 'No computer found yet where sessions can use it · 1 not known');
  assert.deepEqual(statusWords(unsure, worker, vault), { tone: 'quiet', text: 'Starts · 9 tools', action: 'test', detail: 'Update Kestrel there to see whether sessions can use it.' });
  assert.equal(computersCell(server(), computers, at({ state: 'ready', tools: 1 }, unsure, { state: 'ready', tools: 1 })).detail, '2 ready · 1 not known');
  assert.equal(say({}, []), 'Off on all computers');
  assert.deepEqual([say({ l: ready }, ['l'], [laptop]), say({ l: script }, ['l'], [laptop]), say({}, [], [laptop])], ['Available to sessions on this computer', 'Not available to sessions on this computer', 'Off']);
});

test('projects are picked one by one, All projects stands alone, and the last one stays', () => {
  assert.deepEqual(toggledProjects('all', 'web'), ['web']);
  assert.deepEqual(toggledProjects(['web'], 'infra'), ['web', 'infra']);
  assert.deepEqual(toggledProjects(['web', 'infra'], 'web'), ['infra']);
  assert.deepEqual(toggledProjects(['infra'], 'infra'), ['infra']);
  assert.equal(toggledProjects(['infra'], ''), 'all');
});

test('a server that stays here says why, naming the project that is off', () => {
  const own = server({ stays: 'project', versions: [version('r', { everyProject: false, projects: ['web', 'infra'] })] });
  assert.equal(staysText(own, new Set(['infra']), 'Laptop', nameOf), 'Infra is off Kestrel Connect. This server stays on Laptop.');
  assert.match(staysText({ ...own, stays: 'key' }, new Set(), 'Laptop', nameOf)!, /looks like a key/);
  assert.equal(staysText(server(), new Set(), 'Laptop', nameOf), null);
});

test('versions show whatever differs, and a secret only as typed or in Vault', () => {
  assert.equal(versionsQuestion('docs', ['address']), 'Which address should docs use?');
  assert.equal(versionsQuestion('docs', ['arguments', 'headers']), 'Which version of docs should your computers use?');
  assert.equal(versionsHelp(['command', 'variables'], 3), 'These computers use different commands and variables. Everything else matches. All keep working as before until you choose.');
  const headers = [{ key: 'Authorization', secret: true, set: true }, { key: 'Key', secret: true, set: true, vaultId: 'v' }, { key: 'X-Team', secret: false, set: true, value: 'blue' }];
  assert.deepEqual(versionLines(version('a', { everyProject: false, projects: ['web', 'infra'] }, { headers }), ['headers', 'projects'], nameOf, vault), [
    { label: 'Headers', text: 'Authorization (secret per computer), Key (Vault: Deploy key), X-Team = blue' }, { label: 'Projects', text: 'Web, Infra' },
  ]);
  assert.equal(versionLines(version('b'), ['headers'], nameOf, vault)[0]!.text, 'No headers');
});

test('names given to versions kept are free and different', () => {
  assert.equal(namesProblem(['docs', 'docs-2'], new Set(['search'])), null);
  assert.match(namesProblem(['docs', 'docs'], new Set())!, /own name/);
  assert.match(namesProblem(['docs', 'search'], new Set(['search']))!, /already a server named search/);
  assert.match(namesProblem(['docs', ''], new Set())!, /1 to 64/);
});

test('search reads names, projects and computers', () => {
  const s = server({ versions: [version('r', { everyComputer: false, runsOn: ['w'], everyProject: false, projects: ['web'] })] });
  assert.deepEqual(['DOCS', 'web', 'worker', 'laptop', ''].map((q) => matchesSearch(s, q, computers, nameOf)), [true, true, true, false, true]);
});

test('a saved server read into a draft sends back what it was, and a secret only when typed', () => {
  const view = version('r', {}, { headers: [{ key: 'Authorization', secret: true, set: true }, { key: 'X-Team', secret: false, set: true, value: 'blue' }, { key: 'Key', secret: true, set: true, vaultId: 'v' }] }).server;
  const draft = draftOf(view);
  assert.equal(shapeOf(draft), shapeOf(draftOf(view)));
  assert.deepEqual(bodyOf(draft, 'l').headers, [{ key: 'Authorization', secret: true }, { key: 'X-Team', secret: false, value: 'blue' }, { key: 'Key', secret: true, vaultId: 'v' }]);
  assert.equal('projectId' in bodyOf(draft, 'l'), false, 'its projects are not part of what is typed');
});

test('says why a computer’s found servers are not listed, and nothing when they all are', () => {
  const computers = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id.toUpperCase(), here: id === 'a' }));
  const answers = new Map<string, FoundThere>([
    ['a', { state: 'ready', servers: [], withheld: false }], ['b', { state: 'offline' }], ['c', { state: 'older' }], ['d', { state: 'ready', servers: [], withheld: true }],
  ]);
  assert.deepEqual(foundNotes(computers, answers), [
    'B is offline, so what its other apps have is not listed.',
    'C runs an older Kestrel. Update it to list what its other apps have.',
    'D has more, in projects kept off Kestrel Connect.',
  ]);
  assert.deepEqual([foundUse({ used: true }), foundUse({ used: false }), foundUse({ used: null })], ['Used in sessions as it is', null, null]);
});
