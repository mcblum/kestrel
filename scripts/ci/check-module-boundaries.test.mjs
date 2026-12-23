import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { check, moduleSpecifiers, packageName } from './check-module-boundaries.mjs';

const folders = [];
after(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }); });

// A small workspace with one project per layer; `files` adds or replaces source files.
function workspace({ files = {}, manifests = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'module-boundaries-'));
  folders.push(root);
  const projects = {
    'packages/util': { name: '@w/util', nx: { tags: ['type:util'] }, exports: './src/index.ts' },
    'packages/contract': {
      name: '@w/contract', nx: { tags: ['type:contract'] }, dependencies: { '@w/util': 'workspace:*' },
      exports: { '.': './src/index.ts', './model': './src/model.ts' },
    },
    'packages/provider-a': {
      name: '@w/provider-a', nx: { tags: ['type:provider'] }, dependencies: { '@w/contract': 'workspace:*' },
      exports: { '.': './src/index.ts' },
    },
    'packages/provider-b': {
      name: '@w/provider-b', nx: { tags: ['type:provider'] }, dependencies: { '@w/contract': 'workspace:*' },
      exports: { '.': './src/index.ts' },
    },
    server: {
      name: '@w/server', nx: { tags: ['type:app'] },
      dependencies: { '@w/contract': 'workspace:*', '@w/provider-a': 'workspace:*' },
      exports: { './shared': './src/shared.ts' },
    },
    ui: { name: '@w/ui', nx: { tags: ['type:app'] }, dependencies: { '@w/contract': 'workspace:*' } },
    spike: { name: '@w/spike', nx: { tags: ['type:tooling'] } },
  };
  writeFileSync(join(root, 'pnpm-workspace.yaml'),
    'packages:\n  - server\n  - ui\n  - spike\n  - packages/*\nallowBuilds:\n  esbuild: true\n');
  for (const [dir, manifest] of Object.entries(projects)) {
    mkdirSync(join(root, dir, 'src'), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify(manifests[dir] ?? manifest));
    writeFileSync(join(root, dir, 'src/index.ts'), 'export {};\n');
  }
  const base = {
    'packages/contract/src/index.ts': "import { x } from '@w/util';\n",
    'packages/provider-a/src/index.ts': "import { y } from '@w/contract/model';\nimport './local.ts';\n",
    'server/src/main.ts': "import a from '@w/provider-a';\nimport { y } from '@w/contract';\n",
    'ui/src/main.tsx': "import { z } from '@w/contract/model';\n",
  };
  for (const [file, text] of Object.entries({ ...base, ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const problemsFor = options => check(workspace(options));
// The UI declaring the server app.
const uiOnServer = {
  ui: { name: '@w/ui', nx: { tags: ['type:app'] }, dependencies: { '@w/contract': 'workspace:*', '@w/server': 'workspace:*' } },
};

test('a workspace that follows the layers and export maps passes', () => {
  assert.deepEqual(problemsFor(), []);
});

test('the real workspace passes, with no exceptions listed anywhere', () => {
  assert.deepEqual(check(resolve(import.meta.dirname, '../..')), []);
});

test('a relative path into another project is refused, and named', () => {
  const problems = problemsFor({ files: { 'ui/src/deep.ts': "import { d } from '../../server/src/data-dir.ts';\n" } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^ui\/src\/deep\.ts: .* reaches into @w\/server by a relative path/);
});

test('throwaway tooling may reach into other projects by relative path', () => {
  assert.deepEqual(problemsFor({ files: { 'spike/try.ts': "import '../server/src/main.ts';\n" } }), []);
});

test('a path the target does not export, or into its src, is a deep import', () => {
  for (const specifier of ['@w/contract/src/model.ts', '@w/contract/internal', '@w/provider-a/adapter/x']) {
    const problems = problemsFor({ files: { 'server/src/x.ts': `import '${specifier}';\n` } });
    assert.equal(problems.length, 1, specifier);
    assert.match(problems[0], /is a deep import\. .* exports "\."/);
  }
});

test('an export a package lists by name is not a deep import', () => {
  assert.deepEqual(problemsFor({ files: { 'server/src/x.ts': "import { y } from '@w/contract/model';\n" } }), []);
});

test('a dependency missing from package.json is refused', () => {
  const problems = problemsFor({ files: { 'packages/provider-a/src/x.ts': "import '@w/util';\n" } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /does not declare\. Add "@w\/util": "workspace:\*"/);
});

test('layers depend downward only, and providers never on each other', () => {
  const manifests = {
    'packages/contract': {
      name: '@w/contract', nx: { tags: ['type:contract'] }, exports: { '.': './src/index.ts', './model': './src/model.ts' },
      dependencies: { '@w/util': 'workspace:*', '@w/provider-a': 'workspace:*' },
    },
    'packages/provider-b': {
      name: '@w/provider-b', nx: { tags: ['type:provider'] }, exports: { '.': './src/index.ts' },
      dependencies: { '@w/contract': 'workspace:*', '@w/provider-a': 'workspace:*' },
    },
  };
  const problems = problemsFor({
    manifests,
    files: {
      'packages/contract/src/index.ts': "import '@w/provider-a';\n",
      'packages/provider-b/src/index.ts': "import '@w/provider-a';\n",
    },
  });
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0], /@w\/contract \(type:contract\) may not depend on @w\/provider-a \(type:provider\)/);
  assert.match(problems[1], /@w\/provider-b \(type:provider\) may not depend on @w\/provider-a \(type:provider\)/);
});

test('an app-to-app import is refused, in the manifest and in source', () => {
  const files = { 'ui/src/x.ts': "import { s } from '@w/server/shared';\n" };
  const refused = problemsFor({ files, manifests: uiOnServer });
  assert.equal(refused.length, 2, refused.join('\n'));
  assert.match(refused[0], /^ui\/package\.json: the app @w\/ui may not depend on the app @w\/server/);
  refused.shift();
  assert.match(refused[0], /makes the app @w\/ui depend on the app @w\/server\. Move the shared code into a library/);
});

test('a declared app-to-app dependency is refused even before any source imports it', () => {
  const refused = problemsFor({ manifests: uiOnServer });
  assert.equal(refused.length, 1, refused.join('\n'));
  assert.match(refused[0], /^ui\/package\.json: the app @w\/ui may not depend on the app @w\/server/);
});

test('a project imports itself by relative path, never by its own package name', () => {
  const problems = problemsFor({ files: { 'packages/contract/src/a.ts': "import '@w/contract/model';\n" } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /imports its own package by name/);
});

test('every project needs exactly one layer tag', () => {
  const problems = problemsFor({ manifests: { spike: { name: '@w/spike' } } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^spike\/package\.json: give @w\/spike exactly one layer tag/);
});

test('a wildcard export is refused, a named subpath passes', () => {
  const manifests = {
    'packages/util': { name: '@w/util', nx: { tags: ['type:util'] }, exports: { '.': './src/index.ts', './*': './src/*.ts' } },
  };
  const problems = problemsFor({ manifests });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the wildcard export "\.\/\*" exposes every file/);
  const named = { 'packages/util': { ...manifests['packages/util'], exports: { '.': './src/index.ts', './x': './src/x.ts' } } };
  assert.deepEqual(problemsFor({ manifests: named }), []);
});

test('a forbidden dependency declared only in package.json is refused before any source uses it', () => {
  const manifests = {
    'packages/provider-b': {
      name: '@w/provider-b', nx: { tags: ['type:provider'] }, exports: { '.': './src/index.ts' },
      dependencies: { '@w/contract': 'workspace:*' }, optionalDependencies: { '@w/provider-a': 'workspace:*' },
    },
    ui: {
      name: '@w/ui', nx: { tags: ['type:app'] },
      dependencies: { '@w/contract': 'workspace:*', '@w/server': 'workspace:*' },
      peerDependencies: { '@w/spike': 'workspace:*' },
    },
  };
  const problems = problemsFor({ manifests });
  assert.equal(problems.length, 3, problems.join('\n'));
  assert.match(problems[0], /^ui\/package\.json: the app @w\/ui may not depend on the app @w\/server/);
  assert.match(problems[1], /^ui\/package\.json: @w\/ui may not depend on the tooling project @w\/spike/);
  assert.match(problems[2], /^packages\/provider-b\/package\.json: @w\/provider-b \(type:provider\) may not depend on @w\/provider-a/);
});

test('every dependency field pnpm links through is checked: dependencies, dev, optional and peer', () => {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const manifests = {
      'packages/provider-b': {
        name: '@w/provider-b', nx: { tags: ['type:provider'] }, exports: { '.': './src/index.ts' },
        dependencies: { '@w/contract': 'workspace:*' },
        [field]: { ...(field === 'dependencies' ? { '@w/contract': 'workspace:*' } : {}), '@w/provider-a': 'workspace:*' },
      },
    };
    const problems = problemsFor({ manifests });
    assert.equal(problems.length, 1, field);
    assert.match(problems[0], /@w\/provider-b \(type:provider\) may not depend on @w\/provider-a/, field);
  }
});

test('imports are read from parsed code: comments never count, comments between tokens do not hide one', () => {
  const forbidden = '../../server/src/x.ts';
  const hidden = [
    `import { a } from /* why */ '${forbidden}';`,
    `import {\n  a, // first\n} from\n  '${forbidden}';`,
    `const m = await import(\`${forbidden}\`);`,
    `type T = import('${forbidden}').T;`,
    `import x = require('${forbidden}');`,
  ];
  for (const line of hidden) {
    assert.equal(problemsFor({ files: { 'ui/src/x.ts': line + '\n' } }).length, 1, line);
  }
  const commented = [
    `// import { a } from '${forbidden}';`,
    `/* import { a } from '${forbidden}'; */`,
    `const text = "import { a } from '${forbidden}'";`,
    `const m = await import(\`../../server/\${name}.ts\`);`,
  ];
  for (const line of commented) {
    assert.deepEqual(problemsFor({ files: { 'ui/src/x.ts': line + '\n' } }), [], line);
  }
});

test('module specifiers come from every import form, in TS, TSX and JS', () => {
  assert.deepEqual(moduleSpecifiers('a.tsx', "import A from 'a';\nexport * from 'b';\nconst C = () => <div>{require('c')}</div>;\n"),
    ['a', 'b', 'c']);
  assert.deepEqual(moduleSpecifiers('a.mjs', "vi.mock('d'); require.resolve('e'); import('f');\n"), ['d', 'e', 'f']);
});

test('dynamic imports, re-exports, require and vi.mock are all checked', () => {
  for (const line of [
    "const m = await import('../../server/src/x.ts');",
    "export { a } from '../../server/src/x.ts';",
    "const m = require('../../server/src/x.ts');",
    "vi.mock('../../server/src/x.ts');",
  ]) {
    assert.equal(problemsFor({ files: { 'ui/src/x.ts': line + '\n' } }).length, 1, line);
  }
});

test('package names split into name and export subpath', () => {
  assert.deepEqual(packageName('@w/contract'), { name: '@w/contract', subpath: '.' });
  assert.deepEqual(packageName('@w/contract/shared/x'), { name: '@w/contract', subpath: './shared/x' });
  assert.deepEqual(packageName('zod'), { name: 'zod', subpath: '.' });
});
