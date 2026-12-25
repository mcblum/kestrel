import { describe, expect, it } from 'vitest';
import { mergeFields, stampSet, type Fields } from '../sidebar/arrangement.ts';
import { awayIdOfFolder, awayIdOfRepo } from './account-projects.ts';
import {
  definitionOf,
  asMcpStatus, computerChanges, destinationOf, differencesOf, goneChange, groupsOf, incomingServers, liveGroups, MCP_HERE, newRecord, newRecordId, offChanges, outgoingServers,
  projectChanges, recordField, recordsOf, runningOn, runsOn, staysHere, successorOf, withoutGone, type McpDefinition, type McpRecord,
} from './mcp-account.ts';
import { asServerDef, kestrelServersFor, NO_PROJECT, parseServerInput, plainSlotOf, serverView } from './mcp-servers.ts';

const http = (over: Partial<McpDefinition> = {}): McpDefinition => ({ name: 'search', kind: 'http', url: 'https://search.example.com/mcp', env: [], headers: [], ...over });
const command = (over: Partial<McpDefinition> = {}): McpDefinition => ({ name: 'files', kind: 'stdio', command: 'node', args: ['server.mjs'], env: [], headers: [], ...over });
const rec = (id: string, over: Partial<McpRecord> = {}) => ({ id, def: http(), everyProject: true, projects: [], everyComputer: false, computers: [MCP_HERE], except: [], local: false, ...over });
const bookOf = (...records: Omit<McpRecord, 'at' | 'except'>[]): Fields => records.reduce<Fields>((book, r) => stampSet(book, newRecord(r), 10), {});
const REPO = awayIdOfRepo('git.example.com/team/shop');
const NONE = new Set<string>();

describe('a server as fields', () => {
  it('reads back what was written, through JSON', () => {
    const def = http({ headers: [{ key: 'Authorization', secret: true, vaultTemplate: true, template: { account: 'a1', text: 'Bearer {{vault.API}}' } }, { key: 'X-Team', secret: false, value: 'core' }, { key: 'X-Key', secret: true, vaultId: 'v1' }] });
    const book = JSON.parse(JSON.stringify(bookOf(rec('1', { def, everyProject: false, projects: [REPO], computers: ['d2', MCP_HERE] })))) as Fields;
    expect(recordsOf(book)).toEqual([{ id: '1', def, everyProject: false, projects: [REPO], everyComputer: false, computers: ['d2', MCP_HERE], except: [], local: false, at: 10 }]);
  });

  it('keeps two computers’ added projects', () => {
    const start = bookOf(rec('1', { everyProject: false, projects: [REPO] }));
    const a = stampSet(start, projectChanges(start, '1', false, [REPO, 'account|a']), 20);
    const b = stampSet(start, projectChanges(start, '1', false, [REPO, 'account|b']), 30);
    expect(recordsOf(mergeFields([a, b]))[0]!.projects).toEqual(['account|a', 'account|b', REPO]);
  });

  it('never lets "All computers" chosen for an address run a command', () => {
    const start = bookOf(rec('1', { everyComputer: true, computers: [] }));
    const edited = stampSet(start, { [recordField('1', 'def')]: command({ name: 'search' }) as never }, 20);
    expect(runsOn(recordsOf(edited)[0]!, 'd2')).toBe(false);
    expect(runsOn(recordsOf(stampSet(edited, computerChanges(edited, '1', 'stdio', true, []), 30))[0]!, 'd2')).toBe(true);
  });

  it('takes a server for every computer off one, and choosing computers again puts it back', () => {
    const start = bookOf(rec('1', { everyComputer: true, computers: [] }));
    const off = stampSet(start, offChanges(recordsOf(start)[0]!, 'd2'), 20);
    expect(['d2', 'd3'].map((d) => runsOn(recordsOf(off)[0]!, d))).toEqual([false, true]);
    expect(runsOn(recordsOf(stampSet(off, computerChanges(off, '1', 'http', true, []), 30))[0]!, 'd2')).toBe(true);
  });

  it('sorts record ids by when they were made', () => {
    expect(newRecordId(5, 'z') < newRecordId(40, 'a')).toBe(true);
    expect(newRecordId(1_700_000_000_000, 'z') < newRecordId(4_000_000_000_000, 'a')).toBe(true);
  });
});

describe('removals', () => {
  it('stay removed whatever was edited meanwhile', () => {
    const start = bookOf(rec('1'));
    const removed = stampSet(start, goneChange('1'), 20);
    const edited = stampSet(start, { [recordField('1', 'def')]: http({ url: 'https://later.example.com' }) as never }, 99);
    const merged = withoutGone(mergeFields([removed, edited]));
    expect(recordsOf(merged)).toEqual([]);
    expect(Object.keys(merged)).toEqual([recordField('1', 'gone')]);
  });

  it('keep the oldest when two computers combined two records the opposite way round', () => {
    const start = bookOf(rec('1'), rec('2', { def: http({ url: 'https://two.example.com' }) }));
    const merged = withoutGone(mergeFields([stampSet(start, goneChange('1', '2'), 20), stampSet(start, goneChange('2', '1'), 30)]));
    expect(recordsOf(merged).map((r) => r.id)).toEqual(['1']);
    expect(successorOf(merged, '2')).toBe('1');
    expect(successorOf(merged, '1')).toBe('1');
  });
});

describe('versions of one name', () => {
  it('combines matching copies, whatever order their variables are in', () => {
    const one = command({ env: [{ key: 'A', secret: true }, { key: 'B', secret: true }] });
    const two = command({ env: [{ key: 'B', secret: true }, { key: 'A', secret: true }] });
    const [group] = groupsOf(recordsOf(bookOf(rec('1', { def: one, computers: ['d1'] }), rec('2', { def: two, computers: ['d2'] }))));
    expect(group!.versions).toHaveLength(1);
    expect(group!.versions[0]).toMatchObject({ id: '1', ids: ['1', '2'], computers: ['d1', 'd2'] });
  });

  it('names every difference of three copies', () => {
    const versions = [rec('1', { def: command() }), rec('2', { def: command({ args: ['other.mjs'], env: [{ key: 'EXTRA', secret: true }] }) }), rec('3', { def: command(), everyProject: false, projects: [REPO] })];
    const [group] = groupsOf(recordsOf(bookOf(...versions)));
    expect(group!.versions).toHaveLength(3);
    expect(differencesOf(group!.versions)).toEqual(['arguments', 'variables', 'projects']);
    expect(differencesOf([rec('1'), rec('2', { def: http({ url: 'https://b.example.com' }) })] as McpRecord[])).toEqual(['address']);
    expect(differencesOf([rec('1'), rec('2', { def: command({ name: 'search' }) })] as McpRecord[])).toEqual(['kind', 'command']);
  });

  it('runs a computer’s own copy before one for every computer', () => {
    const records = recordsOf(bookOf(rec('1', { everyComputer: true, computers: [] }), rec('2', { def: http({ url: 'https://own.example.com' }), computers: [MCP_HERE] })));
    expect(runningOn(records, MCP_HERE).map((r) => r.id)).toEqual(['2']);
    expect(runningOn(records, 'd2').map((r) => r.id)).toEqual(['1']);
  });

  it('asks about no copy only a computer that left had', () => {
    const groups = groupsOf(recordsOf(bookOf(rec('1', { computers: ['left'] }), rec('2', { def: http({ url: 'https://b.example.com' }), computers: ['d2'] }))));
    expect(liveGroups(groups, new Set(['d2']))[0]!.versions.map((v) => v.id)).toEqual(['2']);
    expect(liveGroups(groups, new Set(['left', 'd2']))[0]!.versions).toHaveLength(2);
  });
});

describe('what leaves this computer', () => {
  it('names this computer and its plain folders by the account’s ids, and reads them back', () => {
    const book = bookOf(rec('1', { everyProject: false, projects: ['p-1', REPO], computers: [MCP_HERE, 'd2'] }));
    const sent = outgoingServers(book, 'd1', NONE);
    expect(Object.keys(sent).sort()).toEqual([recordField('1', 'c|d1'), recordField('1', 'c|d2'), recordField('1', 'def'), recordField('1', `p|${REPO}`), recordField('1', `p|${awayIdOfFolder('d1', 'p-1')}`)].sort());
    expect(incomingServers(sent, 'd1')).toEqual(book);
    expect(recordsOf(incomingServers(sent, 'd2'))[0]!.computers).toEqual(['d1', MCP_HERE]);
  });

  it('sends nothing of a record kept here, one with a key in it, or a folder kept off Connect', () => {
    expect(outgoingServers(bookOf(rec('1', { local: true })), 'd1', NONE)).toEqual({});
    expect(outgoingServers(bookOf(rec('1', { def: command({ args: ['--api-key', 'abc'] }) })), 'd1', NONE)).toEqual({});
    expect(JSON.stringify(outgoingServers(bookOf(rec('1', { everyProject: false, projects: ['p-1'] })), 'd1', new Set(['p-1'])))).not.toContain('p-1');
  });

  it('takes no word of its own state from another computer', () => {
    expect(incomingServers({ [recordField('1', 'local')]: [1, true], [recordField('1', `c|${MCP_HERE}`)]: [1, 'command'] }, 'd1')).toEqual({});
  });

  it('says why a server stays', () => {
    expect(staysHere(rec('1', { everyProject: false, projects: [REPO] }), new Set([REPO]))).toBe('project');
    expect(staysHere(rec('1', { def: http({ url: 'https://x.example.com/mcp?token=abc' }) }), NONE)).toBe('key');
    expect(staysHere(rec('1', { def: http({ url: 'https://x.example.com/mcp?team=core' }) }), NONE)).toBeNull();
    expect(staysHere(rec('1', { def: command({ args: ['x'.repeat(70_000)] }) }), NONE)).toBe('size');
    expect(staysHere(rec('1', { def: command({ args: ['run', '-e', 'MODE=fast'] }) }), NONE)).toBeNull();
  });
});

it('sends typed values nowhere new: any change of program, address or plain value is another destination', () => {
  const base = destinationOf(http());
  expect(destinationOf(http({ headers: [{ key: 'T', secret: true }] }))).toBe(base);
  for (const other of [http({ url: 'https://x.example.com' }), http({ kind: 'sse' }), http({ headers: [{ key: 'Host', secret: false, value: 'x' }] })]) expect(destinationOf(other)).not.toBe(base);
});

it('applies a server to each of its projects, and never reads one with none here as every project', () => {
  const def = asServerDef({ ...http(), projectId: 'p1', projectIds: ['p1', 'p2'], recordId: 'r' })!;
  expect(serverView(def).projectIds).toEqual(['p1', 'p2']);
  expect(kestrelServersFor([def], [], 'p2')).toEqual([def]);
  expect(kestrelServersFor([def], ['search'], 'p3')).toEqual([]);
  const elsewhere = asServerDef({ ...http(), projectId: NO_PROJECT, projectIds: [] })!;
  expect(kestrelServersFor([elsewhere], ['search'], null)).toEqual([]);
  expect(kestrelServersFor([elsewhere], ['search'], NO_PROJECT)).toEqual([]);
});

it('takes only known words of another computer’s status', () => {
  expect(asMcpStatus({ state: 'ready', tools: 3, error: 'secret text' })).toEqual({ state: 'ready', tools: 3 });
  expect(asMcpStatus({ state: 'needs-vault', values: [{ key: 'K', vaultId: 'v', name: 'x' }, 3] })).toEqual({ state: 'needs-vault', values: [{ key: 'K', vaultId: 'v' }] });
  // Only that none of its projects is there, and whether it starts: never which projects.
  expect(asMcpStatus({ state: 'no-project', starts: true, projects: ['Shop'] })).toEqual({ state: 'no-project', starts: true });
  expect(asMcpStatus({ state: 'no-project', starts: 'yes' })).toEqual({ state: 'no-project', starts: false });
  // One a newer Kestrel has and this one does not: never ready.
  expect(asMcpStatus({ state: 'from-a-newer-kestrel', tools: 4 })).toEqual({ state: 'failed' });
  expect(asMcpStatus('boom')).toEqual({ state: 'failed' });
});

it('keeps the mark of a value that is each computer’s own and no secret, and never such a value in the definition', () => {
  const { def, typed } = parseServerInput({ ...http(), headers: [{ key: 'X-Region', secret: true, plain: true, value: 'west' }] }, []);
  expect(typed).toEqual({ 'header:X-Region': 'west' });
  const read = asServerDef(JSON.parse(JSON.stringify(definitionOf(def))))!;
  expect(read.headers).toEqual([{ key: 'X-Region', secret: true, plain: true }]);
  // Kept in a slot of its own: what was typed as a secret under the name is never taken for it.
  expect(serverView(read, { [plainSlotOf('header:X-Region')]: 'west' }).headers).toEqual([{ key: 'X-Region', secret: true, set: true, plain: true }]);
  expect(serverView(read, { 'header:X-Region': 'was a secret' }).headers).toEqual([{ key: 'X-Region', secret: true, set: false, plain: true }]);
  // A Vault reference is the same everywhere: the mark goes.
  expect(definitionOf({ ...def, headers: [{ key: 'T', secret: true, vaultId: 'v-1', plain: true }] }).headers).toEqual([{ key: 'T', secret: true, vaultId: 'v-1' }]);
});
