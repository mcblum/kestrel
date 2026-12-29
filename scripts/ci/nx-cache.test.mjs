import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { decide, problem, rights } from './nx-cache.mjs';

const both = {
  NX_SELF_HOSTED_REMOTE_CACHE_SERVER: 'http://cache.invalid',
  NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'write-token', NX_CACHE_READ_TOKEN: 'read-token',
};
const mergeRequest = { ...both, NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: undefined, CI_PIPELINE_SOURCE: 'merge_request_event' };
const main = { ...both, CI_COMMIT_REF_PROTECTED: 'true', CI_PIPELINE_SOURCE: 'push' };

async function serving(answer, use) {
  const seen = [];
  const server = createServer((req, res) => { seen.push([req.method, req.url, req.headers.authorization]); answer(res, req); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try {
    await use(`http://127.0.0.1:${server.address().port}`, seen);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
/** A cache with no entries: 404 to a token, 401 without one. */
const cache = (res, req) => status(req.headers.authorization ? 404 : 401)(res);
const status = (code, headers) => res => { res.writeHead(code, headers); res.end(); };

test('only a protected branch pipeline writes', () => {
  assert.equal(rights(main), 'write');
  assert.equal(rights({ ...main, CI_PIPELINE_SOURCE: 'api' }), 'write');
  assert.equal(rights(mergeRequest), 'read');
  assert.equal(rights({ ...mergeRequest, CI_COMMIT_REF_PROTECTED: 'true' }), 'read');
  assert.equal(rights({ ...main, CI_COMMIT_REF_PROTECTED: 'false' }), 'read');
  assert.equal(rights({ ...main, CI_COMMIT_REF_PROTECTED: undefined }), 'read');
});

test('a merge request that was given the write token uses no cache and says which setting to change', async () => {
  const { chosen, reason } = await decide({ ...main, CI_PIPELINE_SOURCE: 'merge_request_event' });
  assert.equal(chosen, 'off');
  assert.match(reason, /WARNING.*Allow merge request pipelines to access protected variables and runners.*replace the token/);
  assert.doesNotMatch(reason, /write-token/);
});

test('without a server or a token of its own a job has no cache, and never borrows the write token', () => {
  assert.equal(rights({ ...main, NX_SELF_HOSTED_REMOTE_CACHE_SERVER: '' }), 'off');
  assert.equal(rights({ ...mergeRequest, NX_CACHE_READ_TOKEN: '' }), 'off');
  assert.equal(rights({ ...main, NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: '' }), 'read');
  assert.equal(rights({}), 'off');
});

test('an imported GitHub request has none, even if it is given the read token', () => {
  assert.equal(rights({ ...mergeRequest, CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'github-pr/7' }), 'off');
});

test('the token a job will use is tried once before Nx starts', async () => {
  await serving(cache, async (url, seen) => {
    assert.equal((await decide({ ...main, NX_SELF_HOSTED_REMOTE_CACHE_SERVER: url + '/' })).chosen, 'write');
    assert.equal((await decide({ ...mergeRequest, NX_SELF_HOSTED_REMOTE_CACHE_SERVER: url })).chosen, 'read');
    assert.deepEqual(seen.filter(([, , token]) => token), [['GET', '/v1/cache/1', 'Bearer write-token'], ['GET', '/v1/cache/1', 'Bearer read-token']]);
  });
});

test('a server that refuses, fails, redirects, hangs or is gone turns the cache off', async () => {
  for (const code of [400, 401, 403, 500, 503]) {
    await serving(status(code), async url => {
      const { chosen, reason } = await decide({ ...main, NX_SELF_HOSTED_REMOTE_CACHE_SERVER: url });
      assert.deepEqual([chosen, reason], ['off', `it answered ${code}`]);
    });
  }
  // Whatever answers when the cache behind a proxy was taken away, or one that lets anybody in.
  for (const code of [404, 200]) {
    await serving(status(code), async url => assert.match(await problem(url, 't'), new RegExp(`^it answered ${code} without a token`)));
  }
  await serving(status(302, { location: 'http://127.0.0.1:1/' }), async url => assert.equal(await problem(url, 't'), 'it answered 302'));
  await serving(() => {}, async url => assert.equal(await problem(url, 't', 100), 'it did not answer in time'));
  assert.equal(await problem('http://127.0.0.1:1', 't'), 'it cannot be reached');
  assert.equal(await problem('not a url', 't'), 'it cannot be reached');
});
