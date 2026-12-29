import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { READERS, readerProblems, readersOf } from './server-test-readers.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('each reader runs for what it reads, and a test file concerns none', () => {
  assert.deepEqual(readersOf('server/src/connect/link/held.ts'),
    ['src/background/commands-one-way.test.ts', 'src/held/one-way.test.ts', 'src/setup-values/copy.test.ts', 'src/connect/link/writer-rule.test.ts']);
  assert.ok(readersOf('server/src/connect/card-files.ts').includes('src/connect/dispatcher.test.ts'));
  assert.ok(readersOf('server/src/store-command.ts').includes('src/factories/foreman-flow.test.ts'));
  assert.ok(readersOf('ui/src/preview/tides/0-Light.png').includes('src/artifacts/demo-seed.test.ts'));
  assert.deepEqual(readersOf('packages/provider-codex/src/adapter/process.ts'), ['src/background/commands-one-way.test.ts']);
  assert.deepEqual(readersOf('server/src/connect/link/held.test.ts'), []);
  assert.deepEqual(readersOf('ui/tests/layout.test.ts'), []);
});

test('every listed test is there, and the repository has none that is not listed', () => {
  for (const file of Object.keys(READERS)) assert.ok(existsSync(root + 'server/' + file), file);
  execFileSync(process.execPath, ['scripts/ci/server-test-readers.mjs'], { cwd: root, stdio: 'pipe' });
});

test('a file that finds another by its own path has to be listed; fixtures and manifests do not', () => {
  const listed = new Map(Object.keys(READERS).map(path => [path, '']));
  const about = (path, text) => readerProblems(new Map([...listed, [path, text]])).filter(p => p.startsWith(path));
  assert.equal(about('src/new.test.ts', "readdirSync(join(import.meta.dirname, '..'))").length, 1);
  assert.equal(about('src/new.ts', "new URL('./other.ts', import.meta.url)").length, 1);
  assert.deepEqual(about('src/new.test.ts', "readFileSync(new URL('./fixtures/a.jsonl', import.meta.url))"), []);
  assert.deepEqual(about('src/new.test.ts', "readFileSync(new URL('../package.json', import.meta.url))"), []);
  assert.ok(readerProblems(new Map()).some(p => p.includes('is not there')));
});
