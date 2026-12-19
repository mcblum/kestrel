import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeResults, publicResults, publish } from './provider-compatibility.mjs';

const scripted = { status: 'pass', counts: { pass: 18, fail: 0, skipped: 0, inconclusive: 0 } };
const suite = { passed: 1, total: 1 };
const pass = { provider: 'codex', version: '1.2.3', status: 'pass', probe: { status: 'pass' },
  sessions: { scripted }, suite: { server: suite, app: suite, ui: suite }, failures: { versionOnly: [] } };
const failed = { provider: 'opencode', version: '1.0.1', status: 'session failure',
  sessions: { scripted: { failed: [{ id: 'stop', error: 'private evidence' }] } } };
const report = (reports, started = '2026-12-18T00:00:00Z') => publicResults({
  release: '0.3.3', platform: 'darwin-arm64', commit: 'a'.repeat(40), started, reports,
}, 'test-run');

test('mixed runs publish per version and keep sensitive errors and incomplete results private', () => {
  const result = report([pass, failed, { ...pass, version: '1.4.0', sessions: {} },
    { ...pass, suite: { server: suite } }, { ...pass, sessions: { scripted: { ...scripted, counts: { ...scripted.counts, pass: 17, skipped: 1 } } } }]);
  assert.deepEqual(result.results.map(r => r.status), ['passed', 'issue']);
  assert.match(result.results[1].detail, /stop/);
  assert.doesNotMatch(JSON.stringify(result), /private evidence/);
});

test('a later failure replaces the pass even when an older job finishes last', () => {
  const earlier = report([pass]);
  const later = report([{ ...pass, status: 'suite failure' }], '2026-12-18T01:00:00Z');
  assert.deepEqual(mergeResults(mergeResults(earlier, later), earlier), later);
  assert.throws(() => mergeResults(earlier, { ...later, commit: 'b'.repeat(40) }));
});

test('publishing retries a concurrent create and preserves the other provider', async () => {
  const prior = report([failed]);
  let reads = 0, writes = 0;
  await publish(report([pass]), 'test', async (url, options) => {
    assert.ok(url.includes('compatibility%2F0.3.3%2Fdarwin-arm64.json'));
    if (!options.method) return ++reads === 1 ? new Response(null, { status: 404 })
      : Response.json({ last_commit_id: 'previous', content: Buffer.from(JSON.stringify(prior)).toString('base64') });
    if (++writes === 1) return new Response(null, { status: 400 });
    const body = JSON.parse(options.body);
    assert.equal(body.last_commit_id, 'previous');
    assert.deepEqual(JSON.parse(body.content).results.map(r => r.provider), ['opencode', 'codex']);
    return new Response();
  });
  assert.equal(writes, 2);
});
