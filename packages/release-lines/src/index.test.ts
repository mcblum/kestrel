import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as lib from './index.ts';

describe('the public surface', () => {
  it('exports the rules by name', () => {
    const names = ['parseVersion', 'compareVersions', 'formatVersion', 'branchPatternProblem', 'matchBranch', 'lineBranch', 'listLines', 'tagPatternProblem', 'matchTag', 'tagFor', 'newestTagFor', 'releaseLineConfigProblem', 'readReleaseLineConfig', 'nextVersions', 'cutVersionProblem', 'backportCommits', 'backportBranch', 'cutBranch', 'readVersionField', 'writeVersionField'];
    for (const name of names) assert.equal(typeof (lib as Record<string, unknown>)[name], 'function', name);
  });
});
