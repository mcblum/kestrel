// Where code goes (DEVELOPMENT.md): code lives in the folder of its domain or feature, so the layout says what a module
// does. No new file may be added at the top of server/src or ui/src; the files there when the rule was written are in
// layout-legacy.json, which only shrinks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const TOP = /^(server|ui)\/src\/[^/]+\.(ts|tsx)$/;
const legacy = new Set(JSON.parse(readFileSync(new URL('./layout-legacy.json', import.meta.url), 'utf8')).files);
const now = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'server/src', 'ui/src'], { encoding: 'utf8' })
  .split('\n').filter((f) => TOP.test(f));

test('no new file at the top of server/src or ui/src', () => {
  const added = now.filter((f) => !legacy.has(f));
  assert.deepEqual(added, [], `Put these in their domain or feature folder (server/src/<domain>/, ui/src/<feature>/):\n${added.join('\n')}`);
});

test('the legacy list names only files still there', () => {
  const present = new Set(now);
  const gone = [...legacy].filter((f) => !present.has(f));
  assert.deepEqual(gone, [], `These moved into a folder. Remove them from scripts/ci/layout-legacy.json:\n${gone.join('\n')}`);
});
