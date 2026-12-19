import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gitDefaultsProblem, gitNameProblem, sanitizeGitDefaultsByProject, withGitDefaults } from './index.ts';

describe('the rules', () => {
  it('takes names git takes, and says why it refuses the others', () => {
    assert.equal(gitNameProblem('', 'branch'), null);
    assert.equal(gitNameProblem('release/2026.11', 'branch'), null);
    assert.equal(gitNameProblem('-x', 'branch'), 'A branch name cannot start with "-".');
    assert.equal(gitNameProblem('my branch', 'branch'), '"my branch" is not a name git accepts for a branch.');
    const invalidBranch = gitNameProblem('a..b', 'branch');
    assert.ok(invalidBranch);
    assert.match(invalidBranch, /not a name git accepts/);
    assert.equal(gitNameProblem('up/stream', 'remote'), 'A remote name cannot contain "/".');
    assert.equal(gitDefaultsProblem({ baseBranch: 'develop', remote: 'upstream' }), null);
    assert.equal(gitDefaultsProblem({ baseBranch: 'develop' }), 'Send baseBranch and remote as text; empty for automatic.');
  });

  it('keeps only projects with something chosen', () => {
    assert.deepEqual(sanitizeGitDefaultsByProject({ a: { baseBranch: ' develop ', remote: '' }, b: { baseBranch: '', remote: '' }, c: { baseBranch: 'bad name', remote: 'upstream' } }), { a: { baseBranch: 'develop', remote: '' }, c: { baseBranch: '', remote: 'upstream' } });
    assert.deepEqual(withGitDefaults({ a: { baseBranch: 'develop', remote: '' } }, 'a', { baseBranch: '', remote: '' }), {});
  });
});
