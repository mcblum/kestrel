import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, selectsRow, viewPath } from '@kestrel/server/routes';

test('scheduled job routes survive tab and history round trips', () => {
  for (const path of ['#/jobs', '#/jobs/new', '#/jobs/a%20b', '#/jobs/a%20b/edit']) {
    const view = parseViewPath(path);
    assert.equal(view.kind, 'jobs');
    assert.equal(viewPath(view), path);
    assert.equal(selectsRow(view, { kind: 'jobs' }), true);
  }
});

test('jobs reuse listing selection and the editor registers one save bar', () => {
  const source = (file: string) => readFileSync(new URL(`../src/pages/${file}`, import.meta.url), 'utf8');
  const list = source('JobsPage.tsx');
  for (const control of ['ListingCheckbox', 'ListingControls', 'useListingSelection', 'rangeClick']) assert.match(list, new RegExp(control));
  const editor = source('JobEditor.tsx');
  assert.match(editor, /useDraft\(/);
  assert.equal(editor.match(/<SaveBar\b/g)?.length, 1);
  assert.match(editor, /jobModeWords\(def\)/);
  assert.doesNotMatch(editor, /View job|>Scheduled jobs</);
});
