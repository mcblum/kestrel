import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, selectsRow, viewPath } from '@kestrel/navigation';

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


test('a job’s recent runs are one Listing whose results are named from the recorded outcome alone', () => {
  const source = (file: string) => readFileSync(new URL(`../src/pages/${file}`, import.meta.url), 'utf8');
  const runs = source('JobRecentRuns.tsx');
  const list = runs.slice(runs.indexOf('export function JobRecentRuns'), runs.indexOf('/** Several selected runs'));
  for (const control of ['ListingCheckbox', 'ListingControls', 'useListingSelection', 'rangeClick', 'rowClick', 'ListingActionButton', "search={{ label: 'Search runs'"]) assert.ok(list.includes(control), control);
  // Skipped checks are hidden by the one rule, behind a switch kept per account and job.
  assert.match(list, /jobRunsShown\(runs, showSkipped\)/);
  assert.match(runs, /accountStorageKey\(`kestrel\.jobs\.\$\{job\}\.skipped`\)/);
  // The label is the outcome's words; the agent's summary is searched and shown only behind View report.
  assert.match(list, /<ResultMark run=\{row\} \/>/);
  assert.match(runs, /jobOutcomeWords\(run\.outcome\)/);
  assert.doesNotMatch(list, /reportParts|reportHeading|useOccurrenceWords/);
  assert.doesNotMatch(runs, /Blocked before launch|Setup failed|Work failed/);
  // The time zone is said once, in the page's subtitle.
  assert.doesNotMatch(list, /job\.zone\}<\/span>|Started · \{job\.zone\}/);
  assert.match(source('JobsPage.tsx'), /line=\{`\$\{job\.projectName\} · All times in \$\{job\.zone\}`\}/);
  // What went wrong is said once, above the list, whether or not the failed run is a row: a row carries only its outcome.
  assert.match(source('JobsPage.tsx'), /\{job\.failure && <div className="job-alert">/);
  // Session links: only where a session can be opened from here, and several selected ones open once each.
  assert.match(list, /\{reachable\(reach\) && <button/);
  assert.match(list, /new Map\(reaches\.filter/);
});

test('the job editor pairs name and project, keeps the prompt compact, and no longer lists runs', () => {
  const editor = readFileSync(new URL('../src/pages/JobEditor.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(editor, /JobRecentRuns/);
  assert.match(editor, /className="job-identity"/);
  assert.match(editor, /aria-expanded=\{expanded\}/);
  assert.match(editor, /\$\{tabKey\}\.prompt-expanded/);
  // Try job from here says the run started and opens its session, since the editor no longer lists runs.
  assert.match(editor, /const tried = trial\.rows\(\[\]\)\[0\]/);
  assert.match(editor, /openSession\(tried\.sessionId!\)/);
});

test('several selected runs’ reports are one report route', () => {
  const view = parseViewPath('#/jobs/j/runs/29123%2C29122');
  assert.deepEqual(view, { kind: 'jobs', id: 'j', run: '29123,29122' });
  assert.equal(viewPath(view), '#/jobs/j/runs/29123%2C29122');
});

test('Run now counts and Try job is a test, from the page, a row and a selection', () => {
  const source = (file: string) => readFileSync(new URL(`../src/pages/${file}`, import.meta.url), 'utf8');
  const page = source('JobsPage.tsx');
  assert.match(page, /label="Run now"[\s\S]{0,320}job\.id, 'now'\)/);
  assert.match(page, /\{ id: 'now', label: 'Run now', disabled: !canRun\(job\)/);
  assert.match(page, /label: 'Run selected now'/);
  assert.match(source('jobActions.ts'), /kind === 'now' \? nowRunId\(crypto\.randomUUID\(\)\)/);
  assert.match(source('JobTrial.tsx'), /kind: StartKind = 'test'/);
});

test('a job’s error is cleared from its page, a row and a selection, with Undo by the same action', () => {
  const source = (file: string) => readFileSync(new URL(`../src/pages/${file}`, import.meta.url), 'utf8');
  const page = source('JobsPage.tsx');
  assert.match(page, />Clear error<\/button>/);
  assert.match(page, /failed \? \[\{ id: 'clear', label: 'Clear error' \}\]/);
  assert.match(page, /label: 'Clear errors', disabled: !selected\.some\(job => job\.failedRun !== null\)/);
  assert.match(source('jobActions.ts'), /\(\) => clearFailures\(done, false\)/);
});
