import assert from 'node:assert/strict';
import { test } from 'node:test';
import { headsAt, passedInMergeRequest, subjectOf } from './passed.mjs';

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const env = { CI_API_V4_URL: 'https://gitlab.invalid/api/v4', CI_PROJECT_ID: '1', CI_JOB_TOKEN: 'x', CI_COMMIT_SHA: sha,
  CI_REPOSITORY_URL: 'https://gitlab-ci-token:x@gitlab.invalid/a/b.git' };
const before = 'c'.repeat(40);
Object.assign(env, { CI_COMMIT_BEFORE_SHA: before, CI_DEFAULT_BRANCH: 'main' });
const subject = subjectOf({ CI_COMMIT_SHA: sha, CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main', CI_MERGE_REQUEST_DIFF_BASE_SHA: before });
const refs = async () => `${other}\trefs/merge-requests/1/head\n${sha}\trefs/merge-requests/2/head\n`;
const answer = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });

test('a merge request is found by the commit at its head only', () => {
  assert.deepEqual(headsAt(`${sha}\trefs/merge-requests/2/head\n${sha}\trefs/merge-requests/3/merge\n${sha}\trefs/heads/main`, sha), ['2']);
  assert.deepEqual(headsAt('', sha), []);
});

test('a commit passed when the last pipeline that passed for its merge request was of that commit', async () => {
  const urls = [];
  const get = async (url, init) => (urls.push(url), assert.equal(init.headers['JOB-TOKEN'], 'x'), new Response(JSON.stringify({ subject })));
  assert.equal((await passedInMergeRequest(env, { refs, get })).iid, '2');
  assert.deepEqual(urls, ['https://gitlab.invalid/api/v4/projects/1/jobs/artifacts/refs/merge-requests/2/head/raw/chosen-checks.json?job=choose-checks']);
});

test('a merge request with the same head that tested other changes does not count', async () => {
  // Stacked on a feature branch, or with a base main has moved on from: it may have left out what the push also brings.
  for (const differs of [{ target: 'feature' }, { base: other }, { target: undefined }, { base: undefined }]) {
    assert.equal((await passedInMergeRequest(env, { refs, get: answer({ subject: { ...subject, ...differs } }) })).iid, null, JSON.stringify(differs));
  }
  const nowhere = { ...env, CI_COMMIT_BEFORE_SHA: undefined };
  assert.equal((await passedInMergeRequest(nowhere, { refs, get: answer({ subject: { ...subject, base: undefined } }) })).iid, null);
  // Of two with this head, the one into main counts.
  const both = async () => `${sha}\trefs/merge-requests/1/head\n${sha}\trefs/merge-requests/2/head`;
  const get = async url => new Response(JSON.stringify({ subject: url.includes('/merge-requests/1/') ? { ...subject, target: 'feature' } : subject }));
  assert.equal((await passedInMergeRequest(env, { refs: both, get })).iid, '2');
});

test('any doubt is a no, with a reason that holds no token', async () => {
  const failing = async () => { throw new Error(`Command failed: git ls-remote ${env.CI_REPOSITORY_URL}`); };
  const cases = [
    { refs, get: answer({ subject: { ...subject, sha: other } }) }, { refs, get: answer({ jobs: [] }) }, { refs, get: answer({}, 404) }, { refs, get: answer({}, 403) },
    { refs, get: async () => new Response('not JSON') }, { refs, get: failing }, { refs: failing, get: failing },
    { refs: async () => `${other}\trefs/merge-requests/1/head`, get: failing },
  ];
  for (const given of cases) {
    const { iid, reason } = await passedInMergeRequest(env, given);
    assert.equal(iid, null);
    assert.ok(reason && !reason.includes('gitlab-ci-token'));
  }
});
