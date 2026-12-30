// Holds .gitlab-ci.yml's release rules (its header, rule 4; RELEASING.md, "Branches"): main publishes betas, a release
// line release/<x>.<y> stable versions of its minor, and nothing else starts a release. The configuration is parsed and
// every `if:` evaluated as GitLab would for a set of pipelines, so a rule is judged by what it matches, not its text.
//
// `changes:` is taken at its widest by default: true for a rule that adds a job, false for one that excludes it. GitLab
// treats `changes:` as true on every pipeline that is not a push or a merge request, so this is what a schedule or an
// API call would get. Where a test needs it, `changes:` is false instead: a merge request that changed no code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { PAGES } from '../../ui/tests/built-pages.ts';
import { all, RESERVATIONS, select, variablesOf } from './checks.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const reference = { tag: '!reference', collection: 'seq', resolve: seq => seq };
const load = file => parse(readFileSync(join(root, file), 'utf8'), { merge: true, customTags: [reference] });

// ---- GitLab's rule expressions (docs: "CI/CD job rules", `rules:if`) ----------------------------------------------

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const space = /^\s+/.exec(rest);
    if (space) { i += space[0].length; continue; }
    const previous = tokens.at(-1)?.op;
    if (previous === '=~' || previous === '!~') {
      const regex = /^\/((?:\\.|[^\\/])*)\/([a-z]*)/.exec(rest);
      if (!regex) throw new Error(`expected a regular expression at "${rest}"`);
      tokens.push({ regex: new RegExp(regex[1], regex[2]) });
      i += regex[0].length;
      continue;
    }
    const op = /^(\(|\)|&&|\|\||==|!=|=~|!~)/.exec(rest);
    if (op) { tokens.push({ op: op[1] }); i += op[1].length; continue; }
    const variable = /^\$(?:\{(\w+)\}|(\w+))/.exec(rest);
    if (variable) { tokens.push({ variable: variable[1] ?? variable[2] }); i += variable[0].length; continue; }
    const string = /^"([^"]*)"|^'([^']*)'/.exec(rest);
    if (string) { tokens.push({ string: string[1] ?? string[2] }); i += string[0].length; continue; }
    if (rest.startsWith('null')) { tokens.push({ string: null }); i += 4; continue; }
    throw new Error(`cannot read "${rest}"`);
  }
  return tokens;
}

/** Whether `expression` is true for `vars` (an unset variable is null). */
export function evaluate(expression, vars) {
  const tokens = tokenize(expression);
  let at = 0;
  const peek = () => tokens[at]?.op;
  const value = token => ('variable' in token ? vars[token.variable] ?? null : token.string);
  function primary() {
    if (peek() === '(') {
      at++;
      const inner = or();
      if (peek() !== ')') throw new Error(`unbalanced parentheses in ${expression}`);
      at++;
      return inner;
    }
    const left = tokens[at++];
    if (!left || 'op' in left) throw new Error(`expected a value in ${expression}`);
    const op = peek();
    if (op === '==' || op === '!=') {
      at++;
      const equal = value(left) === value(tokens[at++]);
      return op === '==' ? equal : !equal;
    }
    if (op === '=~' || op === '!~') {
      at++;
      const { regex } = tokens[at++];
      const text = value(left);
      const matches = text !== null && regex.test(text);
      return op === '=~' ? matches : !matches;
    }
    const alone = value(left);
    return alone !== null && alone !== '';
  }
  function and() {
    let result = primary();
    while (peek() === '&&') { at++; result = primary() && result; }
    return result;
  }
  function or() {
    let result = and();
    while (peek() === '||') { at++; result = and() || result; }
    return result;
  }
  const result = or();
  if (at !== tokens.length) throw new Error(`unexpected text in ${expression}`);
  return result;
}

/**
 * The first rule that matches, or null: what GitLab does with a job's or the workflow's `rules:`. `changed` is
 * 'widest' (a change is assumed for a rule that adds, none for a rule that excludes) or false (nothing matched).
 */
function firstMatch(rules, vars, changed = 'widest') {
  for (const rule of rules ?? []) {
    if (rule.if !== undefined && !evaluate(rule.if, vars)) continue;
    if (rule.changes !== undefined && (changed === false || rule.when === 'never')) continue;
    return rule;
  }
  return null;
}
const runs = (rules, vars, changed) => {
  const rule = firstMatch(rules, vars, changed);
  return rule !== null && rule.when !== 'never';
};

// ---- the configuration ---------------------------------------------------------------------------------------------

const ci = load('.gitlab-ci.yml');
const included = ci.include.map(({ local }) => load(local));
const config = Object.assign({}, ...included, ci);
const reserved = new Set(['include', 'stages', 'workflow', 'variables', 'default', 'image', 'services', 'cache',
  'before_script', 'after_script']);

/** A key of a job, through `extends:` (the last template listed wins, and the job's own key over all). */
function resolved(name, key) {
  const job = config[name];
  if (!job) throw new Error(`no job or template ${name}`);
  if (job[key] !== undefined) return job[key];
  const parents = [job.extends ?? []].flat();
  for (const parent of parents.reverse()) {
    const found = resolved(parent, key);
    if (found !== undefined) return found;
  }
  return undefined;
}
const jobs = Object.keys(config).filter(name => !name.startsWith('.') && !reserved.has(name));
/** Every job of the test stage that a change's checks are made of, the parts of the suites each on its own. */
const VERIFICATION = Object.keys(RESERVATIONS);
const rulesOf = name => resolved(name, 'rules') ?? [];

// ---- the pipelines to try ------------------------------------------------------------------------------------------

const ZERO = '0'.repeat(40);
const SOURCES = ['push', 'web', 'api', 'schedule', 'trigger', 'pipeline', 'parent_pipeline', 'chat', 'external',
  'webide', 'external_pull_request_event', 'ondemand_dast_scan', 'security_orchestration_policy'];
const BRANCHES = ['main', 'release/0.4', 'release/0.5', 'release/10.12', 'release/0.4.9', 'release/0', 'feat/0.5.0',
  'backport/fix-release-0.4', 'xrelease/0.4'];
const isLine = branch => /^release\/[0-9]+\.[0-9]+$/.test(branch);
// Every optional variable a rule tests for is set, so no rule is skipped for want of one.
const base = { CI_DEFAULT_BRANCH: 'main', KESTREL_GITLAB_TOKEN: 'x', GITHUB_SYNC_REPO: 'x', GITHUB_SYNC_KEY: 'x' };

const branchPipelines = BRANCHES.flatMap(branch => SOURCES.flatMap(source => [ZERO, '1'.repeat(40)].map(before => ({
  ...base, CI_PIPELINE_SOURCE: source, CI_COMMIT_BRANCH: branch, CI_COMMIT_REF_NAME: branch, CI_COMMIT_BEFORE_SHA: before,
}))));
const mergeRequests = BRANCHES.flatMap(target => ['topic', 'github-pr/7'].map(source => ({
  ...base, CI_PIPELINE_SOURCE: 'merge_request_event', CI_MERGE_REQUEST_TARGET_BRANCH_NAME: target,
  CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: source, CI_MERGE_REQUEST_LABELS: `pr-bridge::ci-approved-${'a'.repeat(40)}`,
  CI_COMMIT_REF_NAME: source,
})));
const pipelines = [...branchPipelines, ...mergeRequests];
const push = (branch, before = '1'.repeat(40)) =>
  ({ ...base, CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: branch, CI_COMMIT_BEFORE_SHA: before });
const describe = vars => vars.CI_PIPELINE_SOURCE === 'merge_request_event'
  ? `MR ${vars.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME} → ${vars.CI_MERGE_REQUEST_TARGET_BRANCH_NAME}`
  : `${vars.CI_PIPELINE_SOURCE} on ${vars.CI_COMMIT_BRANCH}${vars.CI_COMMIT_BEFORE_SHA === ZERO ? ' (new branch)' : ''}`;

// The jobs that build for or take part in a release.
const RELEASING = jobs.filter(name => ['package', 'smoke', 'release'].includes(resolved(name, 'stage')));

// ---- the evaluator itself ------------------------------------------------------------------------------------------

test('expressions are evaluated the way GitLab does: precedence, parentheses, regexes and unset variables', () => {
  const vars = { A: 'main', B: 'main', E: '' };
  assert.equal(evaluate('$A == $B && $A == "main"', vars), true);
  assert.equal(evaluate('$A == "x" || $A == "main" && $B == "y"', vars), false);
  assert.equal(evaluate('($A == "x" || $A == "main") && $B == "main"', vars), true);
  assert.equal(evaluate('$A =~ /^ma/ && $A !~ /^x/', vars), true);
  assert.equal(evaluate('$UNSET =~ /.*/', vars), false);
  assert.equal(evaluate('$UNSET !~ /x/', vars), true);
  assert.equal(evaluate('$UNSET == null', vars), true);
  assert.equal(evaluate('$A && $E', vars), false);
  assert.equal(evaluate("$CI_COMMIT_BRANCH =~ /^release\\/[0-9]+\\.[0-9]+$/", { CI_COMMIT_BRANCH: 'release/0.4' }), true);
  assert.equal(evaluate("$CI_COMMIT_BRANCH =~ /^release\\/[0-9]+\\.[0-9]+$/", { CI_COMMIT_BRANCH: 'release/0.4.9' }), false);
  assert.throws(() => evaluate('$A == "main" &&', vars));
});

test('the configuration has the jobs these rules are about', () => {
  for (const name of ['release', 'release-notify', 'stable-release', 'plan-stable-release', 'release-worker',
    'release-beta-desktop', 'package-linux', 'package-windows', 'package-node-x64', 'package-node-arm64',
    'check-public-tree', 'check-backport-origin', 'sync-github']) {
    assert.ok(jobs.includes(name), name);
  }
  for (const name of ['release', 'stable-release', 'plan-stable-release', 'release-worker', 'release-beta-desktop']) {
    assert.ok(RELEASING.includes(name), name);
  }
});

// ---- the workflow --------------------------------------------------------------------------------------------------

test('only merge requests, pushes to main and a release line\'s pushes and retries start a pipeline', () => {
  const started = pipelines.filter(vars => runs(ci.workflow.rules, vars)).map(describe);
  const expected = [
    ...['release/0.4', 'release/0.5', 'release/10.12'].flatMap(b => [`push on ${b}`, `web on ${b}`, `web on ${b} (new branch)`,
      `api on ${b}`, `api on ${b} (new branch)`]),
    'push on main', 'push on main (new branch)',
    ...BRANCHES.map(target => `MR topic → ${target}`), ...BRANCHES.map(target => `MR github-pr/7 → ${target}`),
  ];
  assert.deepEqual(new Set(started), new Set(expected));
});

test('creating a release line starts nothing: cutting a branch is not a release', () => {
  assert.equal(runs(ci.workflow.rules, push('release/0.4', ZERO)), false);
  assert.equal(runs(ci.workflow.rules, push('release/0.4')), true);
});

test('no schedule, trigger or other source starts a pipeline on any branch', () => {
  for (const vars of branchPipelines.filter(v => !['push', 'web', 'api'].includes(v.CI_PIPELINE_SOURCE))) {
    assert.equal(runs(ci.workflow.rules, vars), false, describe(vars));
  }
});

// ---- job rules, judged without the workflow, so they hold even if it changes ---------------------------------------

test('every job rule with changes: outside a merge request is tied to a push (or a release line\'s retry)', () => {
  for (const name of jobs) {
    for (const rule of rulesOf(name)) {
      if (rule.changes === undefined || rule.when === 'never') continue;
      for (const vars of branchPipelines) {
        if (rule.if !== undefined && !evaluate(rule.if, vars)) continue;
        const source = vars.CI_PIPELINE_SOURCE;
        const allowed = source === 'push' || (isLine(vars.CI_COMMIT_BRANCH) && (source === 'web' || source === 'api'));
        assert.ok(allowed, `${name}: the rule "${rule.if ?? '(no if)'}" with changes: matches ${describe(vars)}`);
        if (vars.CI_COMMIT_BRANCH === vars.CI_DEFAULT_BRANCH) assert.equal(source, 'push', `${name} on main`);
      }
    }
  }
});

test('no release job runs for a schedule, a trigger or any source but push, web, api or a merge request', () => {
  for (const name of RELEASING) {
    for (const vars of branchPipelines.filter(v => !['push', 'web', 'api'].includes(v.CI_PIPELINE_SOURCE))) {
      assert.equal(runs(rulesOf(name), vars), false, `${name}: ${describe(vars)}`);
    }
  }
});

test('the stable release and its plan run only on a release line, never on main or a merge request', () => {
  for (const name of ['stable-release', 'plan-stable-release']) {
    for (const vars of pipelines) {
      const expected = isLine(vars.CI_COMMIT_BRANCH ?? '') && ['push', 'web', 'api'].includes(vars.CI_PIPELINE_SOURCE);
      assert.equal(runs(rulesOf(name), vars), expected, `${name}: ${describe(vars)}`);
    }
  }
});

test('the beta desktop companion runs only on a push to main, never on a release line', () => {
  for (const vars of pipelines) {
    const expected = vars.CI_COMMIT_BRANCH === 'main' && vars.CI_PIPELINE_SOURCE === 'push';
    assert.equal(runs(rulesOf('release-beta-desktop'), vars), expected, describe(vars));
  }
});

test('the Mac release, its notice, the worker bundles and the desktop packages run for main and every release line', () => {
  for (const name of ['release', 'release-notify', 'release-worker', 'package-linux', 'package-windows',
    'package-node-x64', 'package-node-arm64']) {
    for (const branch of ['main', 'release/0.4', 'release/10.12']) assert.equal(runs(rulesOf(name), push(branch)), true, `${name} on ${branch}`);
    for (const branch of ['feat/0.5.0', 'release/0.4.9', 'backport/fix-release-0.4']) {
      assert.equal(runs(rulesOf(name), push(branch)), false, `${name} on ${branch}`);
    }
  }
  // A release build on a branch says so to its script.
  assert.equal(firstMatch(rulesOf('package-linux'), push('release/0.4')).variables?.DESKTOP_FOR_RELEASE, '1');
  assert.equal(firstMatch(rulesOf('package-node-x64'), push('release/0.4')).variables?.NODE_BUNDLE_FOR_RELEASE, '1');
});

test('a release line is verified like main, and its public tree is checked', () => {
  for (const name of [...VERIFICATION, 'check-public-tree']) {
    assert.equal(runs(rulesOf(name), push('release/0.4')), true, name);
    assert.equal(runs(rulesOf(name), push('main')), true, name);
  }
});

test('the GitHub copy follows main only', () => {
  for (const vars of branchPipelines) {
    assert.equal(runs(rulesOf('sync-github'), vars), vars.CI_COMMIT_BRANCH === 'main', describe(vars));
  }
});

test('the backport check runs on merge requests into a release line only, and only warns', () => {
  for (const vars of pipelines) {
    const expected = vars.CI_PIPELINE_SOURCE === 'merge_request_event' && isLine(vars.CI_MERGE_REQUEST_TARGET_BRANCH_NAME)
      && vars.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME !== 'github-pr/7';
    assert.equal(runs(rulesOf('check-backport-origin'), vars), expected, describe(vars));
  }
  assert.equal(config['check-backport-origin'].allow_failure, true);
});

test('nothing merges between branches by itself any more', () => {
  assert.equal(config['sync-version-branches'], undefined);
  assert.doesNotMatch(readFileSync(join(root, '.gitlab-ci.yml'), 'utf8'), /sync-version-branches|feat\//);
});

const mergeRequest = target => mergeRequests.find(v => v.CI_MERGE_REQUEST_TARGET_BRANCH_NAME === target &&
  v.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME === 'topic');

test('a merge request into a release line runs every check even when it changed no code', () => {
  for (const target of ['release/0.4', 'release/10.12']) {
    for (const name of VERIFICATION) assert.equal(runs(rulesOf(name), mergeRequest(target), false), true, `${name} → ${target}`);
    assert.equal(runs(rulesOf('no-code-changes'), mergeRequest(target), false), false, target);
  }
  // Into main, or a branch that only looks like a line, a docs-only request still runs just the marker.
  for (const target of ['main', 'release/0.4.9']) {
    for (const name of VERIFICATION) assert.equal(runs(rulesOf(name), mergeRequest(target), false), false, `${name} → ${target}`);
    assert.equal(runs(rulesOf('no-code-changes'), mergeRequest(target), false), true, target);
  }
});

test('a merge request into a release line must hold a version of that line before it can merge', () => {
  for (const vars of pipelines) {
    const expected = vars.CI_PIPELINE_SOURCE === 'merge_request_event' && isLine(vars.CI_MERGE_REQUEST_TARGET_BRANCH_NAME)
      && vars.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME !== 'github-pr/7';
    assert.equal(runs(rulesOf('check-release-version'), vars, false), expected, describe(vars));
  }
  const job = config['check-release-version'];
  assert.equal(job.allow_failure, undefined, 'it blocks the merge');
  assert.match(job.script.join('\n'), /release-branches\.mjs refuses "\$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"/);
});

// ---- old versions and build files ----------------------------------------------------------------------------------

const CLEANUP = 'clean-old-releases';
const child = load(config[CLEANUP].trigger.include[0].local);

test('old versions are cleaned up only in the pipelines that may publish a version, and `off` takes the job away', () => {
  for (const vars of pipelines) {
    const source = vars.CI_PIPELINE_SOURCE;
    const expected = (vars.CI_COMMIT_BRANCH === 'main' && source === 'push')
      || (isLine(vars.CI_COMMIT_BRANCH ?? '') && ['push', 'web', 'api'].includes(source));
    for (const value of [undefined, 'delete']) {
      assert.equal(runs(rulesOf(CLEANUP), { ...vars, KESTREL_RELEASE_CLEANUP: value }), expected, `${value}: ${describe(vars)}`);
    }
    assert.equal(runs(rulesOf(CLEANUP), { ...vars, KESTREL_RELEASE_CLEANUP: 'off' }), false, describe(vars));
  }
});

test('the cleanup waits for every publication of its pipeline and cannot fail the release', () => {
  const job = config[CLEANUP];
  assert.equal(job.allow_failure, true);
  assert.deepEqual(job.needs.filter(n => !n.optional).map(n => n.job), ['release']);
  assert.deepEqual(new Set(job.needs.map(n => n.job)), new Set(['release', 'release-beta-desktop', 'release-worker', 'stable-release']));
  for (const name of jobs) assert.ok(![resolved(name, 'needs') ?? []].flat().some(n => (n.job ?? n) === CLEANUP), name);
});

test('the cleanup holds the resource group of every job that publishes, for as long as it runs', () => {
  const stable = load('scripts/release/ci-stable.yml');
  const publishers = [...jobs.filter(name => /ci-release|ci-companion/.test(JSON.stringify(resolved(name, 'script') ?? ''))),
    ...Object.keys(stable).filter(name => /ci-companion/.test(JSON.stringify(stable[name].script ?? '')))];
  assert.deepEqual(new Set(publishers), new Set(['release', 'release-beta-desktop', 'release-worker', 'release-stable-desktop']));
  const groups = publishers.map(name => config[name] ? resolved(name, 'resource_group') : resolved(stable[name].extends, 'resource_group'));
  const held = [config[CLEANUP].resource_group, ...Object.values(child).map(job => job.resource_group)];
  assert.deepEqual(new Set(held), new Set(groups));
  // Without it the parent job ends at once and lets go of its group.
  assert.equal(config[CLEANUP].trigger.strategy, 'mirror');
});

test('the cleanup deletes only when the variable says exactly `delete`', () => {
  const script = child['clean-packages'].script.join('\n').replace('node scripts/release/clean-packages.mjs', 'echo ran');
  const said = value => execFileSync('sh', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, ...(value === undefined ? {} : { KESTREL_RELEASE_CLEANUP: value }) } }).trim();
  for (const value of [undefined, '', 'true', '1', 'DELETE', 'delete ', 'dry-run']) assert.equal(said(value), 'ran', String(value));
  assert.equal(said('delete'), 'ran --delete');
});

test('large build files go after days, and what a retry needs beside them stays at least as long', () => {
  const days = name => { const [n, unit] = resolved(name, 'artifacts').expire_in.split(' '); return Number(n) * (unit.startsWith('week') ? 7 : 1); };
  for (const name of ['package-linux', 'package-windows', 'package-node-x64', 'package-node-arm64']) {
    assert.equal(days(name), 3, name);
    assert.ok(days('build-ui') >= days(name), name);
  }
  assert.ok(days('plan-stable-release') >= days('package-linux'));
  // A failed Mac job's signed build is what `publish.sh --mac-only` finishes a half-uploaded version with, without build-ui.
  assert.equal(resolved('release', 'artifacts').when, 'on_failure');
  assert.equal(days('release'), 14);
});

// ---- the shared Nx cache --------------------------------------------------------------------------------------------

const NX_JOBS = VERIFICATION.filter(name => /^(typecheck-|test-server|build-ui)/.test(name));

test('only the jobs that run Nx are given the shared cache, and never the one that runs imported code', () => {
  const given = jobs.filter(name => resolved(name, 'environment')?.name === 'ci/nx-cache');
  assert.deepEqual(new Set(given), new Set(NX_JOBS));
  for (const name of given) assert.equal(resolved(name, 'environment').action, 'access', `${name} must not count as a deployment`);
  assert.equal(resolved('pr-bridge-import-checks', 'environment'), undefined);
  const imported = mergeRequests.find(vars => vars.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME === 'github-pr/7');
  for (const name of given) assert.equal(runs(rulesOf(name), imported), false, name);
});

test('the jobs that share results run one image, or runners with different ones never reuse each other\'s', () => {
  const images = new Set(NX_JOBS.map(name => resolved(name, 'image')));
  assert.equal(images.size, 1);
  assert.match([...images][0], /\/ci-node:[0-9a-f]{16}@sha256:[0-9a-f]{64}$/);
});

test('a job uses the write token, the read token or no cache, as scripts/ci/nx-cache.mjs decides', () => {
  const step = config['.pnpm'].before_script.find(line => line.includes('nx-cache.mjs'));
  const left = says => execFileSync('sh', ['-c', `node() { echo ${says}; }\n${step}\n` +
    'echo "${NX_SELF_HOSTED_REMOTE_CACHE_SERVER-none} ${NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN-none} ${NX_CACHE_READ_TOKEN-none}"'], {
    encoding: 'utf8', env: { PATH: process.env.PATH, NX_SELF_HOSTED_REMOTE_CACHE_SERVER: 'url',
      NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'write', NX_CACHE_READ_TOKEN: 'read' },
  }).trim();
  assert.equal(left('write'), 'url write none');
  assert.equal(left('read'), 'url read none');
  for (const says of ['off', '']) assert.equal(left(says), 'none none none');
});

test('a change to any root file the cached checks depend on is a code change', () => {
  // GitLab's regular expressions are Ruby's: \A and \z are the ends of the text, and (?m) lets a dot match a newline.
  const { regexp } = config['.when-code-changed'].rules.find(rule => rule.changes).changes;
  const code = new RegExp(regexp.replace('(?m)\\A', '^').replace(/\\z/g, '$'), 's');
  const files = ['package.json', 'nx.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'tsconfig.base.json',
    '.npmrc', '.pnpmfile.cjs', '.pnpmfile.mjs', '.postcssrc', '.postcssrc.json', 'postcss.config.js', 'postcss.config.mjs'];
  for (const file of [...files, '.gitlab-ci.yml', 'ui/src/main.tsx']) assert.ok(code.test(file), file);
  for (const file of ['README.md', 'docs/tsconfig.json', 'docs/.npmrc', 'server/README.md', 'LICENSE', 'tsconfig.json.md']) {
    assert.ok(!code.test(file), file);
  }
  // A root file added to nx.json needs an example above, and so a place in the expression.
  const inputs = JSON.parse(readFileSync(join(root, 'nx.json'), 'utf8')).namedInputs.workspaceConfig
    .map(input => input.json ?? input).filter(input => typeof input === 'string');
  for (const input of inputs) {
    const glob = input.replace('{workspaceRoot}/', '');
    assert.ok(files.some(file => matchesGlob(file, glob)), input);
  }
});

test('every design page the browser tests build starts a pipeline and selects the browser tests by itself, a picture neither', () => {
  const { regexp } = config['.when-code-changed'].rules.find(rule => rule.changes).changes;
  const code = new RegExp(regexp.replace('(?m)\\A', '^').replace(/\\z/g, '$'), 's');
  const pages = PAGES.filter(page => page.startsWith('design/'));
  assert.ok(pages.includes('design/scope-of-work/pane-built.html') && pages.includes('design/nested-prs/built.html'));
  for (const page of pages) {
    assert.ok(code.test(page), page);
    assert.ok(select([page]).jobs.includes('test-browser'), page);
  }
  // The rule and the UI's inputs (ui/package.json) each list the kinds of file a page can load. Each is asked about by itself.
  for (const kind of ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'css', 'html', 'json', 'svg']) {
    const file = `design/scope-of-work/helper.${kind}`;
    assert.ok(code.test(file), file);
    assert.ok(select([file]).jobs.includes('test-browser'), file);
  }
  for (const file of ['design/cluster/cores-in-use-dark.png', 'design/a/b.pdf', 'design/a/notes.md']) assert.ok(!code.test(file), file);
  assert.ok(code.test('.githooks/pre-commit'));
});

test('no changes: expression is longer than GitLab accepts, which would refuse every pipeline', () => {
  for (const name of Object.keys(config).filter(name => !reserved.has(name))) {
    for (const { changes } of config[name].rules ?? []) {
      if (changes?.regexp) assert.ok(changes.regexp.length <= 255, `${name}: ${changes.regexp.length} characters`);
    }
  }
});

// ---- the images CI jobs run in ---------------------------------------------------------------------------------------

test('the CI images are built by hand only, and pushed by a job on main only', () => {
  for (const name of ['ci-image-node', 'ci-image-browser']) {
    for (const vars of pipelines) {
      const rule = firstMatch(rulesOf(name), vars);
      const main = vars.CI_COMMIT_BRANCH === 'main' && vars.CI_PIPELINE_SOURCE === 'push';
      const ours = vars.CI_PIPELINE_SOURCE === 'merge_request_event' && vars.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME === 'topic';
      assert.equal(rule !== null && rule.when !== 'never', main || ours, `${name}: ${describe(vars)}`);
      if (main || ours) assert.deepEqual([rule.when, rule.allow_failure], ['manual', true], `${name}: ${describe(vars)}`);
    }
    // The script itself decides whether to push.
    const [choose] = resolved(name, 'script');
    const push = env => execFileSync('sh', ['-c', `${choose}; echo "$push"`], { encoding: 'utf8', env: { PATH: process.env.PATH, CI_DEFAULT_BRANCH: 'main', ...env } }).trim();
    assert.equal(push({ CI_COMMIT_BRANCH: 'main' }), '--push');
    assert.equal(push({}), '', 'a merge request');
  }
});

const OURS = image => new RegExp(`/ci-${image}:[0-9a-f]{16}@sha256:[0-9a-f]{64}$`);
const GET_PNPM = `npm install --global "$(node -p 'require("./package.json").packageManager')"`;

/** Fails unless a job runs in our image and installs from the store inside it. */
function inOurImage(name, image, before) {
  assert.match(image, OURS(name.startsWith('test-browser') ? 'browser' : 'node'), name);
  assert.ok(before.some(line => line.startsWith('pnpm install --frozen-lockfile')), name);
  assert.doesNotMatch(before.join('\n'), /store-dir|corepack|npm install --global/, name);
}

/** test-browser may also run in Playwright's own image, for a playwright-core whose Chromium needs a library that our
 *  image does not have yet (DEVELOPMENT.md, "CI images"): of exactly that version, and with the pinned pnpm. */
function browserJob(image, before) {
  if (OURS('browser').test(image)) return inOurImage('test-browser 1/4', image, before);
  const version = JSON.parse(readFileSync(join(root, 'server/package.json'), 'utf8')).dependencies['playwright-core'];
  assert.equal(image, `mcr.microsoft.com/playwright:v${version}-noble`);
  const install = before.findIndex(line => line.startsWith('pnpm install --frozen-lockfile'));
  const pnpm = before.indexOf(GET_PNPM);
  assert.ok(pnpm >= 0 && install > pnpm, 'the pinned pnpm is installed before it is used');
}

test('the test stage is the jobs that have a reservation, and each asks the runner for its own', () => {
  assert.deepEqual(new Set(jobs.filter(name => resolved(name, 'stage') === 'test' && !name.startsWith('pr-bridge-'))), new Set(VERIFICATION));
  assert.deepEqual(new Set(VERIFICATION.map(name => name.replace(/ \d+\/\d+$/, ''))), new Set(all));
  for (const name of VERIFICATION) {
    const { cpu, memory } = variablesOf(name);
    assert.equal(config[name].variables.KUBERNETES_CPU_REQUEST, `$${cpu}`, name);
    assert.equal(config[name].variables.KUBERNETES_MEMORY_REQUEST, `$${memory}`, name);
    // A part is a job of its own here. GitLab would number the parts of a `parallel:` a second time.
    assert.equal(resolved(name, 'parallel'), undefined, name);
    // With `needs` or `dependencies` it would not be given what choose-checks reported.
    for (const key of ['needs', 'dependencies']) assert.equal(resolved(name, key), undefined, `${name} ${key}`);
  }
  // A suite's parts are 1 to n of n, or a file would belong to a part that does not exist.
  for (const [suite, parts] of Map.groupBy(VERIFICATION.filter(name => name.includes('/')), name => name.split(' ')[0])) {
    assert.deepEqual(parts, parts.map((_, i) => `${suite} ${i + 1}/${parts.length}`));
  }
  assert.equal(config['choose-checks'].artifacts.reports.dotenv, 'reservations.env');
  assert.deepEqual(config['choose-checks'].needs, ['load-test-times']);
});

test('a release waits for every part of every check, and the recorded times come from every part of the suites', () => {
  const needed = name => config[name].needs.map(need => need.job ?? need);
  for (const name of ['release', 'release-notify']) assert.deepEqual(new Set(needed(name)), new Set(VERIFICATION), name);
  assert.deepEqual(new Set(needed('stable-release')), new Set([...VERIFICATION, 'plan-stable-release']));
  assert.deepEqual(new Set(needed('record-test-times')), new Set(['choose-checks', ...VERIFICATION.filter(name => name.includes('/'))]));
});

test('every check runs in one of our images, named by content tag and digest, and installs from the store inside it', () => {
  for (const name of [...VERIFICATION, 'package-linux', 'package-windows', 'package-node-x64', 'package-node-arm64']) {
    const [image, before] = [resolved(name, 'image'), resolved(name, 'before_script')];
    if (name.startsWith('test-browser')) browserJob(image, before);
    else inOurImage(name, image, before);
    assert.equal(resolved(name, 'cache'), undefined, name);
  }
});

test('the browser tests may fall back to Playwright\'s own image, of the checked-out version and with the pinned pnpm', () => {
  const version = JSON.parse(readFileSync(join(root, 'server/package.json'), 'utf8')).dependencies['playwright-core'];
  const image = `mcr.microsoft.com/playwright:v${version}-noble`;
  const install = 'pnpm install --frozen-lockfile --ignore-scripts';
  browserJob(image, [GET_PNPM, install]);
  for (const [other, before] of [
    ['mcr.microsoft.com/playwright:v1.0.0-noble', [GET_PNPM, install]], ['mcr.microsoft.com/playwright:latest', [GET_PNPM, install]],
    [image, [install]], [image, [install, GET_PNPM]], [image, ['npm install --global pnpm', install]],
  ]) assert.throws(() => browserJob(other, before), assert.AssertionError, `${other} ${before}`);
});

test('the browser tests get the Chromium of the checked-out playwright-core, even from an older image', () => {
  const before = resolved('.test-browser', 'before_script');
  const install = before.findIndex(line => line.startsWith('pnpm install'));
  assert.ok(before.indexOf('pnpm --filter @kestrel/server exec playwright-core install chromium') > install);
});

test('imported code runs in a public image with no cache and nothing from the private registry', () => {
  const name = 'pr-bridge-import-checks';
  // The isolated runner allows only the images on its own list.
  assert.equal(resolved(name, 'image'), 'node:24-bookworm');
  assert.deepEqual(resolved(name, 'cache'), []);
  assert.deepEqual(resolved(name, 'tags'), ['pr-bridge-isolated']);
  assert.deepEqual(resolved(name, 'before_script'),
    ['corepack enable', 'pnpm config set store-dir "$CI_PROJECT_DIR/.pnpm-store"', 'pnpm install --frozen-lockfile']);
});

test('a job that starts with an empty folder leaves design/ pictures on the server, and any other fetches everything', () => {
  const hook = config.default.hooks.pre_get_sources_script.join('\n');
  // A job's own hooks would replace these, and a job cannot be seen to have lost them.
  for (const name of Object.keys(config)) assert.equal(name === 'default' ? undefined : config[name]?.hooks, undefined, name);
  const work = mkdtempSync(join(tmpdir(), 'kestrel-checkout-'));
  try {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|KUBERNETES_|CI_)/.test(key)));
    const git = (cwd, env, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
    const source = join(work, 'source');
    const files = { 'design/a/page.tsx': 100, 'design/a/large.html': 40_000, 'design/a/b/light.png': 40_000, 'design/notes.pdf': 40_000,
      'server/large.ts': 40_000, 'ui/logo.png': 40_000 };
    for (const [file, size] of Object.entries(files)) {
      mkdirSync(dirname(join(source, file)), { recursive: true });
      writeFileSync(join(source, file), file.padEnd(size, file));
    }
    const plain = { ...clean, HOME: work, GIT_CONFIG_NOSYSTEM: '1' };
    git(source, plain, 'init', '-q');
    git(source, plain, 'config', 'uploadpack.allowFilter', 'true');
    git(source, plain, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    git(source, plain, 'add', '-A');
    git(source, plain, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'files');
    const sha = git(source, plain, 'rev-parse', 'HEAD');

    /** The files a job has after the runner's commands (shells/abstract.go in GitLab Runner), and what stayed behind. */
    const checkout = (name, extra) => {
      const [home, project] = [join(work, name, 'home'), join(work, name, 'project')];
      mkdirSync(home, { recursive: true });
      const env = { ...plain, HOME: home, CI_PROJECT_DIR: project, ...extra };
      execFileSync('sh', ['-ec', hook], { env, stdio: 'pipe' });
      git(work, env, 'init', '-q', project);
      git(project, env, 'remote', 'add', 'origin', `file://${source}`);
      git(project, env, 'fetch', 'origin', '--no-recurse-submodules', `+${sha}:refs/pipelines/1`, '--depth', '20', '--prune', '--quiet');
      git(project, env, 'checkout', '-f', '-q', sha);
      // The script runs in another container, without the hook's settings.
      assert.equal(git(project, plain, 'status', '--porcelain'), '', name);
      const missing = git(project, plain, 'rev-list', '--objects', '--missing=print', sha).split('\n').filter(line => line.startsWith('?'));
      return { files: Object.keys(files).filter(file => existsSync(join(project, file))), missing: missing.length };
    };
    const everything = { files: Object.keys(files), missing: 0 };
    const pod = { KUBERNETES_SERVICE_HOST: '192.0.2.1' };
    assert.deepEqual(checkout('pod', { ...pod, GIT_DEPTH: '20' }),
      { files: ['design/a/page.tsx', 'design/a/large.html', 'server/large.ts', 'ui/logo.png'], missing: 2 });
    assert.deepEqual(checkout('vm', {}), everything);
    assert.deepEqual(checkout('history', { ...pod, GIT_DEPTH: '0' }), everything);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
