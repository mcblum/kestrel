// The Import page's rows (src/pages/importRows.ts): found sessions grouped by where they would go, and
// the filters both tabs share.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FoundSession } from '@kestrel/server/import-runs';
import type { SessionView } from '@kestrel/agent-contract/model';
import { canPick, chatRow, CLAUDE_PROJECTS_GROUP, claudeProjectRow, filterImportRows, foundListing, foundRow, groupFound, importedListRows, importedRow, importGroupPresentation, importSelectionOf, NO_FILTERS, updateImportSelection, WITHOUT_PROJECT } from '../src/pages/importRows.ts';

const DAY = 86_400_000;
const NOW = 100 * DAY;
const names = new Map([['shop', 'Shop'], ['cafe', 'Cafe']]);
const found = (id: string, place: FoundSession['place'], extra: Partial<FoundSession> = {}): FoundSession => ({
  agent: 'codex', id, title: `Session ${id}`, folder: '/code/x', createdAt: NOW - 3 * DAY, updatedAt: NOW - DAY, origin: 'Codex', importedAs: null, place, ...extra,
});
const inShop: FoundSession['place'] = { kind: 'project', projectId: 'shop', folderId: 'f1' };
const rows = [
  found('a', inShop, { title: 'Fix the cart' }),
  found('b', { kind: 'repository', path: '/code/tools' }, { folder: '/code/tools/cli', agent: 'claude', origin: 'Claude Desktop', starred: true }),
  found('c', { kind: 'none', why: 'not-a-repository' }, { folder: '/notes' }),
  found('d', { kind: 'none', why: 'no-folder' }, { folder: null, updatedAt: NOW - 20 * DAY }),
  found('e', { kind: 'project', projectId: 'cafe', folderId: 'f2' }, { importedAs: 'k1' }),
  found('f', { kind: 'repository', path: '/code/tools' }, { folder: '/code/tools' }),
].map(foundRow);

test('groups by where each would go: each project, then folders not in a project, then no folder', () => {
  const groups = groupFound(foundListing(rows).rows, names);
  assert.deepEqual(groups.map((g) => [g.title, g.tier, g.rows.map((r) => r.key)]), [
    ['Shop', 0, ['codex:a']],
    ['/code/tools', 1, ['claude:b', 'codex:f']],
    ['/notes', 1, ['codex:c']],
    ['No folder', 2, ['codex:d']],
  ]);
  // A repository that is no project offers Add project and import; a plain folder does not.
  assert.equal(groups[1]!.repository, '/code/tools');
  assert.equal(groups[2]!.repository, undefined);
});

test('the Found listing counts skipped imports and drops groups with no sessions left', () => {
  const importedInShop = foundRow(found('old-shop', inShop, { title: 'Previously imported', importedAs: 'archived-session' }));
  const listing = foundListing([...rows, importedInShop]);
  assert.equal(listing.alreadyImported, 2);
  const groups = groupFound(listing.rows, names);
  assert.deepEqual(groups.map(({ title, rows }) => [title, rows.length]), [
    ['Shop', 1], ['/code/tools', 2], ['/notes', 1], ['No folder', 1],
  ]);
  assert.deepEqual(importSelectionOf(groups[0]!.rows, new Set(['codex:a', importedInShop.key])), {
    keys: ['codex:a'], chosen: [rows[0]], state: 'all',
  });
  assert.deepEqual(filterImportRows(listing.rows, { ...NO_FILTERS, text: 'Previously imported' }, names, NOW), []);
  assert.deepEqual(filterImportRows(listing.rows, { ...NO_FILTERS, project: 'cafe' }, names, NOW), []);
});

test('relisting after import leaves an empty Found list and relisting after Undo brings the source back', () => {
  const source = found('a', inShop);
  assert.deepEqual(foundListing([foundRow({ ...source, importedAs: 'imported-a' })]), { rows: [], alreadyImported: 1 });
  assert.deepEqual(foundListing([foundRow(source)]), { rows: [foundRow(source)], alreadyImported: 0 });
});

test('filters by agent, origin, project, how recent, star and forgiving text, together', () => {
  const listed = foundListing(rows).rows;
  const keys = (filters: Partial<typeof NO_FILTERS>) => filterImportRows(listed, { ...NO_FILTERS, ...filters }, names, NOW).map((r) => r.key);
  assert.equal(keys({}).length, listed.length);
  assert.deepEqual(keys({ agent: 'claude' }), ['claude:b']);
  assert.deepEqual(keys({ origin: 'Claude Desktop' }), ['claude:b']);
  assert.deepEqual(keys({ project: 'shop' }), ['codex:a']);
  assert.deepEqual(keys({ project: 'none' }), ['claude:b', 'codex:c', 'codex:d', 'codex:f']);
  assert.deepEqual(keys({ within: 'week' }).includes('codex:d'), false);
  assert.deepEqual(keys({ starred: 'starred' }), ['claude:b']);
  assert.deepEqual(keys({ text: 'CART' }), ['codex:a']);
  assert.deepEqual(keys({ text: 'shop' }), ['codex:a']);
  assert.deepEqual(keys({ agent: 'codex', project: 'none', text: 'notes' }), ['codex:c']);
});

test('an imported row carries the source’s folder, branch and star, and its project', () => {
  const session = { id: 's1', title: 'Imported', agent: 'codex', startedIn: 'shop', createdAt: NOW - 3 * DAY, updatedAt: NOW - DAY, lastActivityAt: NOW - DAY, importedFrom: { origin: 'Codex', id: 'src', at: NOW, importId: 'i', folder: '/code/shop', branch: 'fix', starred: true } } as unknown as SessionView;
  assert.deepEqual(importedRow(session).map((r) => [r.kind, r.key, r.folder, r.branch, r.starred, r.projectId]), [['imported', 's1', '/code/shop', 'fix', true, 'shop']]);
  assert.deepEqual(importedRow({ ...session, importedFrom: undefined }), []);
  const visible = importedListRows([session], [{ ...session, id: 'archived' }]);
  assert.deepEqual(visible.map((row) => [row.key, canPick(row)]).sort(), [['archived', false], ['s1', true]]);
  assert.deepEqual(importSelectionOf(visible, new Set(['s1', 'archived'])).keys, ['s1']);
});

test('the Imported tab lists every imported session not carried on, in a project or not, and filters to No project (Matt, 2026-11-29)', () => {
  const base = { agent: 'codex', createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY } as const;
  const imported = (id: string, startedIn: string | null, at: number, extra: object = {}) =>
    ({ ...base, id, title: id, startedIn, lastActivityAt: at, importedFrom: { origin: 'Codex', id: `src-${id}`, at: NOW, importId: 'i', ...extra } }) as unknown as SessionView;
  const sessions = [
    imported('matched', 'shop', NOW - DAY),
    imported('loose', null, NOW - 2 * DAY),
    imported('filed-none', null, NOW - 3 * DAY, { filedAt: 1 }),
    imported('carried', 'shop', NOW, { continuedAt: 1 }),
    { ...base, id: 'live', title: 'live', startedIn: 'shop', lastActivityAt: NOW } as unknown as SessionView,
  ];
  const listed = importedListRows(sessions, []);
  assert.deepEqual(listed.map((r) => [r.key, r.projectId]), [['matched', 'shop'], ['loose', null], ['filed-none', null]]);
  // What "Show more" under the sidebar's IMPORTED opens: the tab on No project.
  assert.deepEqual(filterImportRows(listed, { ...NO_FILTERS, project: WITHOUT_PROJECT }, names, NOW).map((r) => r.key), ['loose', 'filed-none']);
  assert.deepEqual(filterImportRows(listed, { ...NO_FILTERS, project: 'shop' }, names, NOW).map((r) => r.key), ['matched']);
  // Each can be moved to a project: one already in a project as well.
  assert.deepEqual(importSelectionOf(listed, new Set(['matched', 'loose'])).chosen.map((r) => r.key), ['matched', 'loose']);
});

test('a claude.ai export: its chats under No folder with the sessions there, its Projects in a group of their own, last', () => {
  const chat = (id: string, at: number, importedAs: string | null = null) => chatRow({ id, title: `Chat ${id}`, summary: '', createdAt: at, updatedAt: at, messages: 4, importedAs });
  const project = claudeProjectRow({ id: 'p1', name: 'Cafe', description: '', instructions: 'Be brief.', docs: [], createdAt: 1, updatedAt: NOW });
  const all = [...rows, chat('x', NOW), chat('y', NOW - 30 * DAY, 'k9'), project];
  const listing = foundListing(all);
  assert.equal(listing.alreadyImported, 2);
  const groups = groupFound(listing.rows, names);
  assert.deepEqual(groups.slice(-2).map((g) => [g.title, g.tier, g.rows.map((r) => r.key)]), [
    ['No folder', 2, ['claude-chat:x', 'codex:d']],
    [CLAUDE_PROJECTS_GROUP, 3, ['claude-project:p1']],
  ]);
  // The filters treat them as sessions with no project, of agent Claude Code and origin Claude.
  assert.deepEqual(filterImportRows(listing.rows, { ...NO_FILTERS, origin: 'Claude' }, names, NOW).map((r) => r.key), ['claude-chat:x', 'claude-project:p1']);
});

const shopCandidates = Array.from({ length: 8 }, (_, index) => foundRow(found(`shop-${index}`, inShop, {
  title: index === 7 ? 'Cart: hidden match' : `Cart: task ${index}`,
  updatedAt: NOW - index,
  starred: index === 7,
  importedAs: index === 6 ? 'already-imported' : null,
})));
const shopRows = foundListing(shopCandidates).rows;
const hiddenMatchRow = shopCandidates[7]!;
const alreadyImportedRow = shopCandidates[6]!;

test('a group previews five rows and can show all or fold independently', () => {
  const preview = importGroupPresentation(shopRows, undefined, false);
  assert.equal(preview.open, true);
  assert.deepEqual(preview.rows, shopRows.slice(0, 5));
  assert.equal(preview.moreLabel, 'Show 2 more');
  const expanded = importGroupPresentation(shopRows, { expanded: true }, false);
  assert.equal(expanded.rows, shopRows);
  assert.equal(expanded.moreLabel, 'Show fewer');
  assert.equal(importGroupPresentation(shopRows.slice(0, 5), undefined, false).moreLabel, null);
  assert.deepEqual(importGroupPresentation(shopRows, { folded: true }, false).rows, []);
});

test('search finds hidden matches, opens folded groups, and keeps their saved view for when it clears', () => {
  const matchingGroup = (filters: Partial<typeof NO_FILTERS>) =>
    groupFound(filterImportRows(shopRows, { ...NO_FILTERS, ...filters }, names, NOW), names)[0]!.rows;
  const folded = { folded: true };
  const hiddenMatch = importGroupPresentation(matchingGroup({ text: 'hidden match' }), folded, true);
  assert.equal(hiddenMatch.open, true);
  assert.deepEqual(hiddenMatch.rows, [hiddenMatchRow]);
  const manyMatches = importGroupPresentation(matchingGroup({ text: 'cart' }), folded, true);
  assert.deepEqual(manyMatches.rows, shopRows);
  assert.equal(manyMatches.moreLabel, null);
  assert.equal(importGroupPresentation(matchingGroup({}), folded, false).open, false);
  assert.deepEqual(importGroupPresentation(matchingGroup({ starred: 'starred' }), undefined, false).rows, [hiddenMatchRow]);
});

test('select all uses every filtered selectable row, including rows behind show more or a fold', () => {
  const other = rows[1]!;
  const filtered = filterImportRows([...shopRows, other], { ...NO_FILTERS, project: 'shop' }, names, NOW);
  const group = groupFound(filtered, names)[0]!;
  assert.deepEqual(importGroupPresentation(group.rows, { folded: true }, false).rows, []);
  const before = new Set([other.key]);
  const { keys, state } = importSelectionOf(group.rows, before);
  assert.equal(state, 'none');
  assert.equal(keys.length, 7);
  assert.ok(keys.includes(hiddenMatchRow.key));
  assert.ok(!keys.includes(alreadyImportedRow.key));
  const checked = updateImportSelection(before, keys, true);
  const global = importSelectionOf(filtered, checked);
  assert.equal(global.state, 'all');
  assert.equal(global.chosen.length, 7);
  assert.deepEqual(updateImportSelection(checked, keys, false), before);
});

test('group and page selection agree on none, some, and all without counting imported rows', () => {
  const pick = new Set([shopRows[0]!.key, alreadyImportedRow.key]);
  const group = importSelectionOf(shopCandidates, pick);
  assert.equal(group.state, 'some');
  assert.deepEqual(group.chosen, [shopRows[0]]);
  assert.deepEqual(importSelectionOf([alreadyImportedRow], pick), { keys: [], chosen: [], state: 'none' });
  assert.equal(importSelectionOf(shopRows, updateImportSelection(pick, group.keys, true)).state, 'all');
  assert.equal(importSelectionOf(shopRows, updateImportSelection(pick, group.keys, false)).state, 'none');
  assert.equal(importSelectionOf([shopRows[0]!, alreadyImportedRow], pick).state, 'all');
});
