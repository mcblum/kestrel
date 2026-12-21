// What a workflow's Last run card and Run history rows say a run came to (src/factories/runSummary.ts), and the Runs
// table's one line and one action per row (src/factories/Queue.tsx).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Run, RunStep } from '@kestrel/agent-contract/shared/workflow-run';
import { clipSentences, plainOfMarkdown, RUN_SUMMARY_MAX, runSummaryOf } from '../src/factories/runSummary.ts';

const source = (file: string) => readFileSync(new URL(`../src/factories/${file}`, import.meta.url), 'utf8');
const step = (over: Partial<RunStep>): RunStep => ({ stage: 'verify', at: 1, outcome: 'done', to: null, summary: '', ...over });
const run = (history: RunStep[], reason?: string) => ({ history, reason, def: { stages: { verify: { name: 'Verify', does: { role: 'build' } } } } }) as unknown as Run;

test('markdown is read as plain words: headings, tables, rules and code blocks dropped', () => {
  const text = '## Summary\n\n**Done.** See [the log](https://example.com/log) and `config.toml`.\n\n| A | B |\n| - | - |\n\n---\n\n```\nconcurrent = 2\n```\n- one\n- two';
  assert.equal(plainOfMarkdown(text), 'Done. See the log and config.toml. one two');
});

test('a long summary is cut at a sentence that fits, else at a word', () => {
  const sentences = 'The runner restarted cleanly. '.repeat(20).trim();
  const cut = clipSentences(sentences);
  assert.ok(cut.length <= RUN_SUMMARY_MAX && cut.endsWith('.'));
  const words = 'word '.repeat(100).trim();
  assert.ok(clipSentences(words).endsWith('…') && clipSentences(words).length <= RUN_SUMMARY_MAX);
  assert.equal(clipSentences('Short.'), 'Short.');
});

test('a run says its last stage\'s headline and a short plain summary, never repeating the headline', () => {
  const report = '## Summary\n\n**Runner concurrency raised to 2.** The service restarted cleanly.\n\n' + 'More detail. '.repeat(60);
  const out = runSummaryOf(run([step({ summary: 'earlier' }), step({ summary: report, headline: 'Runner concurrency raised to 2' })]));
  assert.equal(out.headline, 'Runner concurrency raised to 2');
  assert.ok(out.summary.startsWith('The service restarted cleanly.'), out.summary);
  assert.ok(out.summary.length <= RUN_SUMMARY_MAX);
  // A first sentence that starts with the headline and explains it is kept whole.
  const explains = runSummaryOf(run([step({ summary: 'Deployment failed because the migration timed out. Rolled back.', headline: 'Deployment failed' })]));
  assert.equal(explains.summary, 'Deployment failed because the migration timed out. Rolled back.');
  assert.equal(runSummaryOf(run([step({ summary: 'Deployment failed! Rolled back.', headline: 'deployment failed' })])).summary, 'Rolled back.');
  // A clipped headline, given or cut from a long first sentence, keeps that sentence in the summary.
  assert.equal(runSummaryOf(run([step({ summary: 'Deployment failed because the migration timed out.', headline: 'Deployment failed…' })])).summary,
    'Deployment failed because the migration timed out.');
  const long = 'The deployment of the payments service failed because the schema migration on the primary database timed out after ten minutes. Rolled back.';
  const legacy = runSummaryOf(run([step({ summary: long })]));
  assert.ok(legacy.headline.endsWith('…'), legacy.headline);
  assert.ok(legacy.summary.startsWith('The deployment of the payments service failed because'), legacy.summary);
  // An older run with no headline: its report's first sentence is the headline.
  assert.deepEqual(runSummaryOf(run([step({ summary: 'Checks failed. Two tests timed out.' })])), { headline: 'Checks failed', summary: 'Two tests timed out.' });
  // Nothing reported: why it ended.
  assert.deepEqual(runSummaryOf(run([], 'Stage **build** timed out')), { headline: 'Stage build timed out', summary: '' });
});

test('the Runs table keeps each row to one line and one action, with Move to another workflow in the selection menu', () => {
  const queue = source('Queue.tsx');
  assert.match(queue, /<td><RowAction run=\{run\} \/><\/td>/);
  assert.doesNotMatch(queue, />Move run</, 'no bare Move run link in a row');
  assert.doesNotMatch(queue, /View run →/);
  assert.match(queue, /id: 'move', label: 'Move to another workflow'/);
  const css = source('floor.css');
  assert.doesNotMatch(css, /\.runs-table[^{]*\{[^}]*white-space: normal/, 'no cell of a runs table wraps');
  assert.doesNotMatch(css, /\.runs-table[^{]*\{[^}]*-webkit-line-clamp/);
  assert.match(css, /\.page-section\.workflow-runs \{ margin-top:/);
  // The Last run card shows the short summary, not the report's paragraphs.
  assert.match(source('runReview.tsx'), /runSummaryOf\(shown\)/);
});
