// Enforce the workspace's module boundaries. Each workspace project declares one layer as an Nx tag
// (`"nx": { "tags": ["type:…"] }` in its package.json) and may depend only on lower layers. Every workspace dependency
// is checked twice: as declared in package.json, and as imported in source (parsed, so comments never count and an
// import the manifest forgot is still caught). Another project is reached through its package name and a path its
// `exports` lists, never by a relative path or a path into its files. An app never depends on another app, and no
// package exports a wildcard.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import ts from 'typescript';

// Lower layers never import higher ones. `type:util` may use other utilities; every other layer only strictly lower
// ones, so two providers can never import each other. Tooling may use anything and nothing may use it.
export const LAYERS = ['type:util', 'type:contract', 'type:domain', 'type:host', 'type:provider', 'type:app', 'type:tooling'];

const SOURCE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'release', 'coverage', '.nx', '.vite', 'build']);
// Calls whose first argument names a module: `require`, `require.resolve` and the test runners' module mocks.
const MODULE_CALLS = new Set(['require', 'require.resolve', 'vi.mock', 'vi.doMock', 'vi.importActual', 'vi.importMock',
  'jest.mock', 'jest.requireActual']);

export function readProjects(root) {
  const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
  const globs = [];
  let inPackages = false;
  for (const line of workspace.split('\n')) {
    if (/^packages:\s*$/.test(line)) { inPackages = true; continue; }
    if (inPackages && /^\S/.test(line)) break;
    const entry = inPackages && line.match(/^\s+-\s+['"]?([^'"#\s]+)['"]?/);
    if (entry) globs.push(entry[1]);
  }
  const dirs = globs.flatMap(glob => {
    if (!glob.endsWith('/*')) return [glob];
    const parent = glob.slice(0, -2);
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter(entry => entry.isDirectory()).map(entry => `${parent}/${entry.name}`);
  });
  return dirs.filter(dir => existsSync(join(root, dir, 'package.json'))).map(dir => {
    const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    // Every field pnpm can link a workspace package through.
    const deps = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies,
      ...manifest.peerDependencies };
    return {
      name: manifest.name,
      dir,
      tags: manifest.nx?.tags ?? [],
      deps: new Set(Object.keys(deps)),
      exports: exportKeys(manifest.exports),
    };
  });
}

function exportKeys(exports) {
  if (exports === undefined) return [];
  if (typeof exports === 'string' || Array.isArray(exports)) return ['.'];
  const keys = Object.keys(exports);
  return keys.some(key => key.startsWith('.')) ? keys : ['.'];
}

function layerOf(project) {
  const layers = project.tags.filter(tag => LAYERS.includes(tag));
  return layers.length === 1 ? layers[0] : undefined;
}

function matchesExport(subpath, keys) {
  return keys.some(key => {
    const star = key.indexOf('*');
    if (star < 0) return key === subpath;
    return subpath.startsWith(key.slice(0, star)) && subpath.endsWith(key.slice(star + 1)) &&
      subpath.length >= key.length - 1;
  });
}

function* sourceFiles(root, dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) yield* sourceFiles(root, `${dir}/${entry.name}`);
    } else if (SOURCE.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      yield `${dir}/${entry.name}`;
    }
  }
}

function scriptKind(fileName) {
  if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (fileName.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return /\.[cm]?ts$/.test(fileName) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
}

function calleeName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
    return `${expression.expression.text}.${expression.name.text}`;
  }
  return undefined;
}

// Every module a file names in code: static and type imports, re-exports, `import =`, dynamic `import()` and the
// calls in MODULE_CALLS, with a string or a template literal without substitutions. Comments are not code.
export function moduleSpecifiers(fileName, text) {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, scriptKind(fileName));
  const found = [];
  const add = node => {
    if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) found.push(node.text);
  };
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        MODULE_CALLS.has(calleeName(node.expression)))) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

export function packageName(specifier) {
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const rest = parts.slice(specifier.startsWith('@') ? 2 : 1).join('/');
  return { name, subpath: rest ? `./${rest}` : '.' };
}

// Why `project` may not depend on `target`, or undefined when it may. App-to-app edges are decided by the caller.
function layerProblem(project, target) {
  const layer = layerOf(project);
  const targetLayer = layerOf(target);
  if (!layer || !targetLayer || layer === 'type:tooling') return undefined;
  if (targetLayer === 'type:tooling') return `${project.name} may not depend on the tooling project ${target.name}.`;
  const from = LAYERS.indexOf(layer);
  const to = LAYERS.indexOf(targetLayer);
  if (to < from || (to === from && layer === 'type:util')) return undefined;
  return `${project.name} (${layer}) may not depend on ${target.name} (${targetLayer}). ` +
    `Layers depend downward only: ${LAYERS.join(' < ')}.`;
}

const isAppEdge = (project, target) => layerOf(project) === 'type:app' && layerOf(target) === 'type:app';

// Returns every violation as a sentence naming the file, so the agent or person who wrote it can act on it.
export function check(root) {
  const projects = readProjects(root);
  const byName = new Map(projects.map(project => [project.name, project]));
  const absolute = projects.map(project => ({ project, path: resolve(root, project.dir) + sep }));
  const owner = path => absolute
    .filter(({ path: prefix }) => (path + sep).startsWith(prefix))
    .sort((a, b) => b.path.length - a.path.length)[0]?.project;
  const problems = [];

  for (const project of projects) {
    const manifest = `${project.dir}/package.json`;
    if (!layerOf(project)) {
      problems.push(`${manifest}: give ${project.name} exactly one layer tag in "nx": { "tags" } ` +
        `(one of ${LAYERS.join(', ')}).`);
    }
    for (const key of project.exports.filter(key => key.includes('*'))) {
      problems.push(`${manifest}: the wildcard export "${key}" exposes every file. ` +
        'List each public entry point by name instead.');
    }
    // Declared edges count even before any source uses them: Nx and pnpm already link them.
    for (const name of project.deps) {
      const target = byName.get(name);
      if (!target || target === project) continue;
      if (isAppEdge(project, target)) {
        problems.push(`${manifest}: the app ${project.name} may not depend on the app ${name}. ` +
          'Move the shared code into a library under packages/ that both import.');
        continue;
      }
      const problem = layerProblem(project, target);
      if (problem) problems.push(`${manifest}: ${problem}`);
    }
  }

  for (const project of projects) {
    for (const file of sourceFiles(root, project.dir)) {
      for (const specifier of moduleSpecifiers(file, readFileSync(join(root, file), 'utf8'))) {
        if (specifier.startsWith('.')) {
          const target = owner(resolve(root, dirname(file), specifier));
          if (target && target !== project && layerOf(project) !== 'type:tooling') {
            problems.push(`${file}: "${specifier}" reaches into ${target.name} by a relative path. ` +
              `Import it by package name ("${target.name}" or a path its exports list).`);
          }
          continue;
        }
        const { name, subpath } = packageName(specifier);
        const target = byName.get(name);
        if (!target) continue;
        if (target === project) {
          problems.push(`${file}: "${specifier}" imports its own package by name. Use a relative path inside a project.`);
          continue;
        }
        const declared = project.deps.has(name);
        if (!declared) {
          problems.push(`${file}: "${specifier}" uses ${name}, which ${project.dir}/package.json does not declare. ` +
            `Add "${name}": "workspace:*" if the dependency is allowed.`);
        }
        if (/(^|\/)(src|dist|lib|internal)(\/|$)/.test(subpath.slice(2)) || !matchesExport(subpath, target.exports)) {
          problems.push(`${file}: "${specifier}" is a deep import. ${name} exports ` +
            `${target.exports.map(key => `"${key}"`).join(', ') || 'nothing'}; import one of those, or add a named ` +
            'entry point to its exports if this belongs to its public API.');
        }
        if (isAppEdge(project, target)) {
          problems.push(`${file}: "${specifier}" makes the app ${project.name} depend on the app ${name}. ` +
            'Move the shared code into a library under packages/ that both import.');
          continue;
        }
        // A declared edge was judged with the manifest above; judge an undeclared one here.
        const problem = !declared && layerProblem(project, target);
        if (problem) problems.push(`${file}: ${problem}`);
      }
    }
  }

  return problems;
}

if (import.meta.main) {
  const problems = check(resolve(import.meta.dirname, '../..'));
  if (problems.length) {
    console.error(`Module boundaries: ${problems.length} problem(s). See DEVELOPMENT.md, "Module boundaries".`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log('Module boundaries: ok');
}
