import { describe, expect, it } from 'vitest';
import { chooseProvider } from './choose.ts';
import { CheckRefused, DETAIL_MAX, failureOf, withoutSecrets } from './step-failure.ts';

/** A failed command as execFile rejects with it. */
const failed = (cmd: string, stderr: string, more: object = {}) => Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), { cmd, code: 1, killed: false, stdout: '', stderr, ...more });

describe('failureOf', () => {
  it.each([
    ['a command that ran out of time', failed('glab mr create', '', { killed: true, code: null })],
    ['a reason that says so', new Error('glab did not answer within 10 seconds')],
    ['no network', failed('git push', "fatal: unable to access 'https://h/': Could not resolve host: h", { code: 128 })],
    ['a host that is down', failed('gh pr create', 'HTTP 502: Bad Gateway (https://api.github.com/graphql)')],
    ['GitLab down', failed('glab mr create', 'POST https://h/api: 503 {message: 503 Service Unavailable}')],
    ['a rate limit', failed('gh pr list', 'API rate limit exceeded for user ID 1.')],
    ['a lock', failed('git push', "fatal: Unable to create '/r/.git/index.lock': File exists.")],
    ['a request that is there already', failed('gh pr create', 'a pull request for branch "x" into branch "main" already exists:')],
    ['the target moving', new Error('Base branch was modified. Review and try the merge again.')],
  ])('takes %s as temporary', (_, error) => expect(failureOf(error).kind).toBe('temporary'));

  it('leaves a missing sign-in to the user, and anything it does not know to the agent', () => {
    expect(failureOf(new Error('gh is not signed in to GitHub (run gh auth login)')).kind).toBe('sign-in');
    expect(failureOf(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT', path: 'gh' }))).toMatchObject({ kind: 'sign-in', line: expect.stringContaining('gh command is not installed') });
    expect(failureOf(failed('gh pr create', 'GraphQL: Head sha can\'t be blank')).kind).toBe('other');
    expect(failureOf(failed('git push', '! [rejected] x -> x (non-fast-forward)')).kind).toBe('other');
  });

  it('leaves where a repository is published to the user, never to the agent', () => {
    for (const origin of [null, '/srv/repos/shop.git']) {
      const choice = chooseProvider(origin);
      expect(choice.kind).toBe('none');
      expect(failureOf(new Error((choice as { reason: string }).reason))).toMatchObject({ kind: 'user', line: expect.stringContaining('Add a remote') });
    }
  });

  it('never reads a check’s output as a temporary problem', () => {
    expect(failureOf(new CheckRefused('The pre-push hook refused the push: timed out', { by: 'hook', commit: 'a' }, 'connection reset'))).toMatchObject({ kind: 'check' });
  });

  it('gives the same failure the same key when only its numbers and ids differ', () => {
    const a = failureOf(new Error('Scan of 68 MB at 1a2b3c4d5 took 12.4s: too large'));
    const b = failureOf(new Error('Scan of 71 MB at 9f8e7d6c5 took 9.1s: too large'));
    expect(a.key).toBe(b.key);
    expect(failureOf(new Error('The title is missing')).key).not.toBe(a.key);
  });

  it('never shows the command, which carries the whole description', () => {
    const shown = failureOf(failed('gh pr create --body=private words', ''));
    expect(shown.line + shown.detail).not.toContain('private words');
  });
});

describe('withoutSecrets', () => {
  const token = `ghp_${'a1B2'.repeat(9)}`;
  it('blanks tokens, a URL’s user, private keys, a scanner’s finding and this process’s own secrets', () => {
    const body = 'MIIEvQIBADANBg';
    const text = [`token ${token}`, 'https://user:hunter2pass@host/x.git', `-----${'BEGIN'} PRIVATE KEY-----\n${body}\n-----${'END'} PRIVATE KEY-----`, 'Secret:      plain-words-42', '\u001b[31mred\u001b[0m own-value-123'].join('\n');
    const out = withoutSecrets(text, { DEPLOY_TOKEN: 'own-value-123', PATH: 'red' });
    for (const secret of [token, 'hunter2pass', body, 'plain-words-42', 'own-value-123', '\u001b']) expect(out).not.toContain(secret);
    expect(out).toContain('red');
  });

  it('blanks before it cuts, so no part of a token survives at the cut', () => {
    for (let pad = DETAIL_MAX - 60; pad < DETAIL_MAX + 5; pad += 7) {
      const { detail } = failureOf(new Error(`${token}${'x '.repeat(pad)}${token}${' y'.repeat(DETAIL_MAX / 3)}`), {});
      expect(detail).not.toMatch(/ghp_|a1B2a1B2/);
      expect(detail.length).toBeLessThan(DETAIL_MAX + 20);
    }
  });
});
