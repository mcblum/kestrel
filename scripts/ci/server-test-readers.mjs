// Server tests that read the repository's files, or run one as a program, without importing them. Vitest follows
// imports only, so it cannot see these (checks.mjs adds them to what it relates). Run by itself, as `typecheck-server`
// does, this checks that every file in server/src that finds another by its own path is accounted for here.
import { readdirSync, readFileSync } from 'node:fs';

/** Each test, by its path in server/, and the paths whose change must run it. */
export const READERS = {
  // They hold the source itself to a rule.
  'src/background/commands-one-way.test.ts': /^(server|packages\/[^/]+)\/src\//,
  'src/held/one-way.test.ts': /^(server|ui|packages\/(held|agent-contract))\/src\//,
  'src/setup-values/copy.test.ts': /^server\/src\//,
  'src/connect/link/writer-rule.test.ts': /^server\/src\/connect\/link\/[^/]+$/,
  'src/connect/dispatcher.test.ts': /^server\/src\/connect\/[^/]+$/,
  // They read the interface's source, styles and sample pictures.
  'src/appearance.test.ts': /^ui\/src\//,
  'src/shared/brought-in-requests.test.ts': /^ui\/src\//,
  'src/artifacts/demo-seed.test.ts': /^ui\/src\/preview\//,
  'src/feed/seed-feed.test.ts': /^ui\/src\/preview\//,
  // They run a source file in a process of its own.
  'src/connect/crypto-check.test.ts': /^server\/src\/connect\/(crypto-check|keys)\.ts$/,
  'src/factories/foreman-flow.test.ts':
    /^server\/src\/(store-command|factories\/store-cli|artifacts\/cli|node-control\/(client|socket-path)|shared\/artifact-command)\.ts$/,
};

/** Other files that find one by their own path, and why no reader is needed. */
const ACCOUNTED = {
  'src/own-node.test.ts': 'runs own-node.ts, which it imports',
  'src/persistence/checkpoints.test.ts': 'runs sqlite.ts, which it imports',
  'src/node-control/launcher.test.ts': 'reads scripts/release, an input of the server\'s tests (server/package.json)',
  'src/pull-requests/host-writes-wait.test.ts': 'writes a program that logs beside itself, in a temp folder',
  'src/whats-new/whats-new.test.ts': 'reads whats-new/, an input of the server\'s tests',
  'src/start-server.ts': 'reads app/package.json and whats-new/, inputs of the server\'s tests',
  'src/sim-helper.ts': 'builds app/native, an input of the server\'s tests',
  'src/factories/store-launch.ts': 'starts store-command.ts: foreman-flow.test.ts',
  'src/feed/seed-feed.ts': 'copies sample pictures: seed-feed.test.ts',
  'src/feed/seed-feed-reviews.ts': 'copies sample pictures: seed-feed.test.ts',
  'src/artifacts/demo-seed.ts': 'copies sample pictures: demo-seed.test.ts',
  'src/seed-design-review.ts': 'copies sample pictures for a demo; no test asks for them',
};

/** The tests to run because `path` changed, was added or was removed. The readers leave tests out themselves. */
export const readersOf = path => /\.test\.tsx?$/.test(path) ? [] :
  Object.keys(READERS).filter(test => READERS[test].test(path));

const OWN_PATH = /\bimport\.meta\.(url|dirname|filename)\b|\b__(dirname|filename)\b/;
// Fixtures and package manifests run every server test when they change. A package's own files are not the repository's.
const COVERED = /fixtures\b|factory-card-examples\/|package\.json|createRequire\(import\.meta\.url\)/;

/** What is wrong with the lists above, given server/src as a map of path (`src/…`) to text. */
export function readerProblems(files) {
  const problems = [];
  for (const [path, text] of files) {
    if (path in READERS || path in ACCOUNTED) continue;
    const line = text.split('\n').find(l => OWN_PATH.test(l) && !COVERED.test(l) && !/^\s*(\/\/|\*)/.test(l));
    if (line) problems.push(`${path} finds a file by its own path, which no import shows: ${line.trim()}`);
  }
  for (const path of [...Object.keys(READERS), ...Object.keys(ACCOUNTED)]) {
    if (!files.has(path)) problems.push(`${path} is listed but is not there`);
  }
  return problems;
}

if (import.meta.main) {
  const files = new Map(readdirSync('server/src', { recursive: true, encoding: 'utf8' })
    .map(name => name.replaceAll('\\', '/')).filter(name => /\.tsx?$/.test(name))
    .map(name => ['src/' + name, readFileSync('server/src/' + name, 'utf8')]));
  const problems = readerProblems(files);
  if (problems.length) {
    console.error('Merge requests choose server tests by import. Name what these read in scripts/ci/server-test-readers.mjs:\n' +
      problems.map(p => '  ' + p).join('\n'));
    process.exitCode = 1;
  } else console.log(`Server tests that read files without importing them: ${Object.keys(READERS).length}, all listed.`);
}
