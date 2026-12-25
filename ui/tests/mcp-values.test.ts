// A server's variables and headers (mcp/draft.ts, mcp/values.ts): what a row says of the computers that have it, what a
// Save sends to which computer, what saving replaces, and a Save that could not finish on one computer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { McpSaved, McpServerView, McpValuesThere, McpValueView, VaultItem, McpVersionView } from '@kestrel/agent-contract/connect';
import type { VaultInventory } from '../src/data/vault-choices.ts';
import { bodyOf, draftOf, forHosts, leftOver, leftText, newRow, problemOf, rowChanged, savesOver, switched, withLeft, type Draft, type ValueRow } from '../src/mcp/draft.ts';
import { movesText, replacesText, secretNamed, valueKind, valueWords } from '../src/mcp/values.ts';

const laptop = { id: 'l', name: 'Laptop', here: true }, studio = { id: 's', name: 'Studio', here: false }, worker = { id: 'w', name: 'Build worker', here: false };
const hosts = [laptop, studio, worker];
const secret = (id: string, name: string, access: string[], projects: string[] = []): VaultItem => ({ id, name, access, projects, revision: 1, format: 'Text', agentAccess: 'never' }) as VaultItem;
const items = [secret('v', 'catalog-access', ['l', 's']), secret('p', 'scoped', ['l'], ['acct-web'])];
const inventory: VaultInventory = { local: 'l', computers: hosts, items, projects: [{ id: 'acct-web', name: 'Web', localId: 'web' }] };
const server = (env: McpValueView[], over: Partial<McpServerView> = {}): McpServerView => ({ name: 'catalog', kind: 'stdio', command: 'node', args: ['a.js'], env, headers: [], projectId: null, where: 'node', ...over });
const answered = (values: Record<string, { set: boolean; text?: string }>): McpValuesThere => ({ state: 'ready', values });
const row = (view: McpValueView): ValueRow => draftOf(server([view])).values[0]!;
const TOKEN: McpValueView = { key: 'API_TOKEN', secret: true, set: true };
const there = new Map([['l', answered({ API_TOKEN: { set: true } })], ['s', answered({ API_TOKEN: { set: true } })], ['w', answered({ API_TOKEN: { set: false } })]]);
const context = { me: 'l', nameTaken: (name: string) => secretNamed(inventory, name, 'all') !== undefined };
const draft = (...values: ValueRow[]): Draft => ({ ...draftOf(server([])), values });

test('a row says which computers lack its value, and never takes one that cannot be asked as set', () => {
  assert.deepEqual(valueWords(row(TOKEN), hosts, there, items), { tone: 'warn', text: 'Missing on Build worker' });
  assert.deepEqual(valueWords(row(TOKEN), [laptop, studio], there, items), { tone: 'ready', text: 'Set on all 2' });
  assert.deepEqual(valueWords(row(TOKEN), [laptop], there, items), { tone: 'ready', text: 'Set' });
  assert.deepEqual(valueWords({ ...row(TOKEN), own: { [laptop.id]: 'typed' } }, [laptop], there, items), { tone: 'ready', text: 'Will set' });
  assert.deepEqual(valueWords(row(TOKEN), [], there, items), { tone: 'quiet', text: 'Server off' });
  assert.deepEqual(valueWords(row(TOKEN), [laptop, studio], new Map([['l', there.get('l')!], ['s', { state: 'offline' }]]), items), { tone: 'quiet', text: 'Not known on Studio' });
  assert.deepEqual(valueWords(row(TOKEN), [laptop, studio], new Map([['l', there.get('l')!]]), items), { tone: 'quiet', text: 'Checking…' });
  assert.deepEqual(valueWords({ ...row(TOKEN), own: { w: 'typed' } }, hosts, there, items), { tone: 'ready', text: 'Will set on all 3' });
  assert.deepEqual(valueWords({ ...row(TOKEN), own: { l: null, s: null } }, hosts, there, items), { tone: 'warn', text: 'Not set' });
  // A Vault secret is where Vault says it is; one chosen now is shared on Save.
  const bound = row({ key: 'KEY', secret: true, set: true, vaultId: 'v' });
  assert.deepEqual(valueWords(bound, hosts, there, items), { tone: 'warn', text: 'Missing on Build worker' });
  assert.deepEqual(valueWords(bound, hosts, there, null), { tone: 'quiet', text: 'Checking…' });
  assert.deepEqual(valueWords({ ...switched(row(TOKEN), true, true), vaultId: 'v' }, hosts, there, items), { tone: 'ready', text: 'Will set on all 3' });
});

test('each kind of value is said in words, with a Vault secret by its name and never a value', () => {
  assert.equal(valueKind(row({ key: 'K', secret: true, set: true, vaultId: 'v' }), false, items), 'Shared secret · Vault · catalog-access');
  assert.equal(valueKind(row({ key: 'K', secret: true, set: true, vaultTemplate: true, vaultRef: { name: 'catalog-access' } }), false, items), 'Shared secret · Vault · catalog-access');
  assert.equal(valueKind({ ...newRow(true), fresh: 'typed-secret' }, false, items), 'Shared secret · Vault');
  assert.equal(valueKind(row({ key: 'K', secret: false, set: true, value: 'eu' }), false, items), 'Shared text · eu');
  assert.equal(valueKind(row(TOKEN), false, items), 'Secret per computer');
  assert.equal(valueKind(row({ ...TOKEN, plain: true }), false, items), 'Text per computer');
  assert.deepEqual([valueKind(row(TOKEN), true, null), valueKind(row({ key: 'K', secret: false, set: true, value: 'eu' }), true, null)], ['Local secret', 'Plain text · eu']);
});

test('a Save sends this computer’s value with the server, each other’s to it alone, and a new secret for Vault', () => {
  const body = bodyOf(draft(
    { ...row(TOKEN), own: { l: 'mine', s: 'theirs', w: null } },
    { ...newRow(true), key: 'NEW', fresh: 'shared-secret' },
    { ...newRow(false), key: 'DIR', secret: false, own: { s: '/srv' } },
    row({ key: 'KEPT', secret: true, set: true }),
  ), 'l');
  assert.deepEqual(body.env, [
    { key: 'API_TOKEN', secret: true, value: 'mine', others: { s: 'theirs', w: null } },
    { key: 'NEW', secret: true, create: { name: 'NEW', value: 'shared-secret' } },
    { key: 'DIR', secret: true, plain: true, others: { s: '/srv' } },
    { key: 'KEPT', secret: true },
  ]);
  // One entered for a computer that no longer runs it is not sent.
  assert.deepEqual((bodyOf(forHosts(draft({ ...row(TOKEN), own: { s: 'theirs' } }), ['l']), 'l').env as object[])[0], { key: 'API_TOKEN', secret: true });
});

test('a header’s scheme and a template naming one secret come back as they were', () => {
  const headers: McpValueView[] = [{ key: 'Authorization', secret: true, set: true, vaultId: 'v', scheme: 'Bearer' }, { key: 'X-Key', secret: true, set: true, vaultTemplate: true, vaultRef: { name: 'catalog-access', scheme: 'Token' } }];
  const saved = draftOf(server([], { kind: 'http', url: 'https://a.example.com', headers }));
  assert.deepEqual(bodyOf(saved, 'l').headers, [{ key: 'Authorization', secret: true, scheme: 'Bearer', vaultId: 'v' }, { key: 'X-Key', secret: true, vaultTemplate: true }]);
  assert.equal(saved.values.some(rowChanged), false);
});

test('a new secret never takes a name Vault has where it would go', () => {
  const fresh = (over: Partial<ValueRow>) => problemOf(draft({ ...newRow(true), key: 'catalog-access', fresh: 'x', ...over }), context);
  assert.match(fresh({})!, /^Vault already has a secret named catalog-access\. Use it/);
  assert.equal(fresh({ freshName: 'another' }), null);
  assert.equal(fresh({ vaultId: 'v', fresh: '' }), null);
  assert.match(fresh({ freshName: 'another', fresh: '' })!, /^Enter the secret/);
  // Vault keeps names apart by project, as it does when it makes one.
  assert.equal(secretNamed(inventory, 'scoped', 'all'), undefined);
  assert.equal(secretNamed(inventory, 'scoped', ['web'])?.id, 'p');
  assert.equal(secretNamed(inventory, 'catalog-access', ['web']), undefined);
});

test('names are needed and given once: a header’s whatever its case', () => {
  const two = (kind: 'stdio' | 'http') => problemOf({ ...draft({ ...newRow(false), key: 'Key' }, { ...newRow(false), key: 'KEY' }), kind, url: 'https://a.example.com' }, context);
  assert.equal(two('stdio'), null);
  assert.match(two('http')!, /twice/);
  assert.match(problemOf(draft(newRow(false)), context)!, /name for each variable/);
  assert.match(problemOf(draft({ ...newRow(false), key: 'K', own: { s: '{{vault.X}}' } }), context)!, /Same on all computers/);
});

test('says which computers’ values a Save replaces, by name, and nothing when none is', () => {
  const shared = switched(row(TOKEN), true, true);
  assert.equal(replacesText(shared, hosts, there, false), 'Saving replaces the values on Laptop and Studio.');
  assert.equal(replacesText(shared, hosts, new Map([['l', there.get('l')!], ['s', { state: 'offline' }], ['w', there.get('w')!]]), false), 'Saving replaces the value on Laptop, and any value on Studio, which cannot be asked now.');
  assert.match(replacesText({ ...row(TOKEN), key: 'API_KEY' }, hosts, there, false)!, /^Saving replaces the values on Laptop and Studio\. A value is kept by its name/);
  assert.equal(replacesText({ ...row(TOKEN), own: { w: 'x' } }, hosts, there, false), null);
  assert.equal(replacesText(switched(row({ key: 'K', secret: true, set: true, vaultId: 'v' }), false, true), hosts, there, false), 'Saving replaces the shared value. The secret stays in Vault.');
  // Back to what it was: nothing changed.
  assert.equal(rowChanged(switched(shared, false, true)), false);
});

test('says when a change makes other computers stop using their values, and not for this one', () => {
  const view = server([TOKEN, { key: 'REGION', secret: false, set: true, value: 'eu' }]);
  const edit = (over: Partial<Draft>) => movesText(view, { ...draftOf(view), ...over }, hosts, there);
  assert.equal(edit({}), null);
  assert.match(edit({ command: 'deno' })!, /^Studio will need API_TOKEN entered again/);
  assert.match(edit({ values: draftOf(view).values.map((v) => (v.key === 'REGION' ? { ...v, text: 'us' } : v)) })!, /^Studio will need/);
  assert.equal(edit({ command: 'deno', values: [{ ...draftOf(view).values[0]!, own: { s: 'again' } }] }), null);
});

test('after a Save that could not finish, only what is left is still typed', () => {
  const typed = draft({ ...row(TOKEN), own: { l: 'mine', s: 'theirs', w: 'worker-value' } }, { ...newRow(true), key: 'NEW', fresh: 'shared-secret' });
  const after = withLeft(server([TOKEN, { key: 'NEW', secret: true, set: true, vaultId: 'made' }]), typed, [{ key: 'API_TOKEN', computer: 'w', reason: 'offline' }]);
  assert.deepEqual(after.values.map((v) => [v.key, v.own, v.vaultId, v.fresh, rowChanged(v)]), [['API_TOKEN', { w: 'worker-value' }, '', '', true], ['NEW', {}, 'made', '', false]]);
  assert.deepEqual((bodyOf(after, 'l').env as object[])[0], { key: 'API_TOKEN', secret: true, others: { w: 'worker-value' } });
});

test('what a save left is for the server as it was saved, never for one changed since', () => {
  const saved: McpSaved = { id: 's1', server: server([TOKEN]), revision: 'r1', left: [{ key: 'API_TOKEN', computer: 's', reason: 'Studio is offline.' }] };
  const typed = withLeft(saved.server, draft({ ...row(TOKEN), own: { s: 'typed' } }), saved.left);
  const now = (revision: string, view = saved.server, id = 's1') => ({ id, revision, server: view }) as McpVersionView;
  const same = leftOver(saved, typed, now('r1'));
  assert.equal(same.over, JSON.stringify(saved.server));
  assert.match(leftText(same, now('r1'), hosts)!, /API_TOKEN on Studio.*save again to finish/);
  // Its computers or projects changed since: the same server, so the next Save is over it as it is.
  assert.deepEqual(savesOver(same, now('r1b')), { id: 's1', revision: 'r1b' });
  // Over nothing the page has, with the old revision: the next Save is refused as one of an older version.
  const changed = leftOver(saved, typed, now('r2', server([TOKEN], { args: ['b.js'] })));
  assert.deepEqual([changed.over, changed.revision], ['', 'r1']);
  const other = now('r2', server([TOKEN], { args: ['b.js'] }));
  assert.match(leftText(changed, other, hosts)!, /has changed since\. Discard, check it/);
  assert.deepEqual(savesOver(changed, other), { id: 's1', revision: 'r1' });
  assert.deepEqual(savesOver(same, other), { id: 's1', revision: 'r1' });
});

test('a Save stays with the server it was typed for when another of its name and settings takes its place', () => {
  const view = server([TOKEN]);
  const saved: McpSaved = { id: 's1', server: view, revision: 'r1', left: [{ key: 'API_TOKEN', computer: 's', reason: 'Studio is offline.' }] };
  const first = { id: 's1', revision: 'r1', server: view } as McpVersionView;
  const replacement = { id: 's2', revision: 'r9', server: structuredClone(view) } as McpVersionView;
  const typed = withLeft(view, draft({ ...row(TOKEN), own: { s: 'typed' } }), saved.left);
  // The retry of a save that could not finish, and one never saved yet.
  for (const edit of [leftOver(saved, typed, first), { id: 's1', draft: typed, over: JSON.stringify(view), revision: 'r1' }]) assert.deepEqual(savesOver(edit, replacement), { id: 's1', revision: 'r1' });
  assert.match(leftText(leftOver(saved, typed, first), replacement, hosts)!, /has changed since/);
  // Replaced before the page read it again.
  assert.deepEqual(savesOver(leftOver(saved, typed, replacement), replacement), { id: 's1', revision: 'r1' });
  assert.deepEqual(savesOver(null, replacement), { id: 's2', revision: 'r9' });
});
