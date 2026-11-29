// A second window's copy of a project's instructions and files (src/projectMaterialPaths.ts, issue 92): a push
// naming a project asks again only that project's entries; one naming none asks every project's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { materialPathsOf } from '../src/projectMaterialPaths.ts';

const held = ['/api/projects/p1/instructions', '/api/projects/p1/files', '/api/projects/p2/files', `/api/projects/${encodeURIComponent('account|example.test/acme/shop')}/instructions`, '/api/projects/p1/settings', '/api/sessions/s1/git'];

test('a push about one project asks again that project’s instructions and files, and nothing else', () => {
  assert.deepEqual(materialPathsOf(held, 'p1'), [
    { path: '/api/projects/p1/instructions', kind: 'instructions' },
    { path: '/api/projects/p1/files', kind: 'files' },
  ]);
  assert.deepEqual(materialPathsOf(held, 'account|example.test/acme/shop').map((e) => e.kind), ['instructions']);
  assert.deepEqual(materialPathsOf(held, 'p9'), []);
});

test('a push about another computer’s copies asks again every project’s', () => {
  assert.deepEqual(materialPathsOf(held, null).map((e) => e.path), held.slice(0, 4));
});
