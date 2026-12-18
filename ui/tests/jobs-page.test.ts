import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, selectsRow, viewPath } from '@kestrel/server/routes';

test('scheduled job routes survive tab and history round trips', () => {
  for (const path of ['#/jobs', '#/jobs/new', '#/jobs/a%20b', '#/jobs/a%20b/edit', '#/jobs/a%20b/runs/29123', '#/jobs/a%20b/runs/29123/chat']) {
    const view = parseViewPath(path);
    assert.equal(view.kind, 'jobs');
    assert.equal(viewPath(view), path);
    assert.equal(selectsRow(view, { kind: 'jobs' }), true);
  }
  assert.deepEqual(parseViewPath('#/jobs/j/runs/t-1/chat'), { kind: 'jobs', id: 'j', run: 't-1', chat: true });
  const chat = parseViewPath('#/factories/w/wf/runs/r1/chat');
  assert.deepEqual(chat, { kind: 'factories', workflow: 'wf', run: 'r1', chat: true });
  assert.equal(viewPath(chat), '#/factories/w/wf/runs/r1/chat');
  assert.equal(viewPath(parseViewPath('#/factories/w/wf/runs/r1')), '#/factories/w/wf/runs/r1');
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

test('a schedule read from its description is the draft, and unread text counts as a change', () => {
  const source = (file: string) => readFileSync(new URL(`../src/pages/${file}`, import.meta.url), 'utf8');
  const schedule = source('JobScheduleFields.tsx');
  assert.match(schedule, /if \(result\) change\(result\.schedule\)/);
  assert.doesNotMatch(schedule, /Use this schedule/);
  assert.match(schedule, /pending\(unread\)/);
  const editor = source('JobEditor.tsx');
  assert.match(editor, /added === null && \(unread !== null \|\|/);
  // Changing mode keeps the typed description and zone, and a times-of-day error counts only while its field shows.
  assert.doesNotMatch(schedule, /setText\(value\.said \?\? ''\);\s*setZone\(value\.zone\);\s*localStorage/);
  assert.match(schedule, /mode === 'Set by hand' && !subdaily && \(editingTimes \|\| Boolean\(timeProblem\)\)/);
  // A pending description can be discarded by itself, and the times field is drawn afresh when the unit changes.
  assert.match(schedule, /Discard description changes/);
  assert.match(schedule, /setTimesDrawn\(count => count \+ 1\)/);
  assert.match(schedule, /key=\{`\$\{timesDrawn\}\|\$\{times\}`\}/);
  // Ticking a computer never moves its row: the order is kept apart from which are ticked.
  assert.match(editor, /setPlaced\(order\)/);
});

test('a job is disabled and enabled in the words the user reads', () => {
  const source = (file: string) => readFileSync(new URL(`../src/pages/${file}`, import.meta.url), 'utf8');
  assert.doesNotMatch(source('JobsPage.tsx') + source('jobActions.ts'), /'Pause'|'Resume'|'Paused'|'Resumed'|Pause selected|Resume selected/);
});

