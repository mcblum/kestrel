// Release lines for any project (docs/designs/release-lines-plan.md B.13): the settings form with its version check and
// the agent's setup, and Cut release for versions with no order, custom commands and Git tags. Drawn from the store with
// a stand-in server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import type { ReleaseLineConfig, ReleaseLineView } from '@kestrel/agent-contract/projects';
import { VERSION_PRESETS } from '@kestrel/release-lines';
import { cutDraft, cutPlan, startPlan, tagWords } from '../src/releases/model.ts';
import { checkConfig, checkKey, configOf, draftOf, draftProblem, fieldProblems, previews, setupConfig, STARTING_CONFIG, withSource } from '../src/releases/settings-form.ts';
import { withDesktopDOM } from './desktop-dom.ts';

const COMMAND_CONFIG: ReleaseLineConfig = { ...STARTING_CONFIG, branchPattern: 'stable', version: { from: 'commands', read: './tool read', set: './tool write', files: ['VERSION', 'cli/build.txt'] } };
const TAG_CONFIG: ReleaseLineConfig = { ...STARTING_CONFIG, branchPattern: 'stable', version: { from: 'tag', pattern: 'v{version}' } };
const SHA = (lead: string) => lead.padEnd(40, '0');
const stable = (version: string | null, extra: Partial<ReleaseLineView> = {}): ReleaseLineView =>
  ({ branch: 'stable', major: 0, minor: 0, version, versionProblem: null, head: SHA('dc910a2'), unreleased: [], lacks: 0, develop: false, newest: true, fixed: true, ...extra });

test('every preset makes settings that can be saved, and settings kept before still read as they were', () => {
  const saved = draftOf(STARTING_CONFIG);
  for (const preset of VERSION_PRESETS) {
    const draft = withSource(saved, preset.id, saved);
    // A pattern has no usual place: the person writes it.
    if (preset.path && (preset.field || preset.format === 'text')) assert.equal(draftProblem(draft), null, preset.label);
    const config = configOf(draft, true);
    assert.deepEqual(configOf(draftOf(config), true), config, preset.label);
  }
  // Settings from before there were formats: nothing is added to them.
  const old: ReleaseLineConfig = { ...STARTING_CONFIG, version: { from: 'file', path: 'build/meta.json', field: 'app.version' } };
  assert.deepEqual(configOf(draftOf(old), true), old);
  for (const config of [COMMAND_CONFIG, TAG_CONFIG]) assert.deepEqual(configOf(draftOf(config), true), config);
  // Back on the saved source, its own file and place return.
  const custom = draftOf(old);
  assert.equal(withSource(withSource(custom, 'commands', custom), custom.source, custom).versionPath, 'build/meta.json');
});

test('commands ask for what is missing, a fixed branch has no example, and one source has one check key', () => {
  const blank = withSource(draftOf(STARTING_CONFIG), 'commands', draftOf(STARTING_CONFIG));
  assert.deepEqual(Object.keys(fieldProblems(blank)), ['readCommand', 'setCommand', 'versionFiles']);
  assert.match(draftProblem(blank)!, /read/i);
  assert.equal(previews(draftOf(COMMAND_CONFIG)).branchPattern, undefined);
  assert.equal(previews(draftOf(TAG_CONFIG)).tagPattern, 'v1.4.2');
  assert.match(fieldProblems({ ...draftOf(TAG_CONFIG), developBranch: 'stable' }).developBranch!, /release branch too/);
  const file = { from: 'file' as const, path: 'a.json', field: 'version' };
  assert.equal(checkKey({ ...STARTING_CONFIG, version: file }), checkKey({ ...STARTING_CONFIG, notes: { path: 'n/{version}.md', newFileFor: 'every' }, version: { field: 'version', path: 'a.json', from: 'file' } }));
  assert.notEqual(checkKey({ ...STARTING_CONFIG, version: file }), checkKey({ ...STARTING_CONFIG, version: { ...file, path: 'b.json' } }));
  // The branch decides which tags are read, and nothing for a file.
  assert.notEqual(checkKey(TAG_CONFIG), checkKey({ ...TAG_CONFIG, branchPattern: 'live' }));
  assert.equal(checkKey(COMMAND_CONFIG), checkKey({ ...COMMAND_CONFIG, branchPattern: 'live' }));
  // A read command may look at the notes a release starts; tags and files say the same without them.
  const notes = { path: 'n/{version}.md', newFileFor: 'every' as const };
  assert.notEqual(checkKey(COMMAND_CONFIG), checkKey({ ...COMMAND_CONFIG, notes }));
  assert.deepEqual([checkConfig({ ...COMMAND_CONFIG, notes }).notes, checkConfig({ ...STARTING_CONFIG, notes }).notes], [notes, null]);
  // An agent starts from the branches as typed, without a half-written source.
  assert.deepEqual(setupConfig({ ...blank, branchPattern: 'stable' }), { ...STARTING_CONFIG, branchPattern: 'stable' });
});

test('a version without an order is typed by the person; a tag says its name or why Git refuses it', () => {
  const named = cutPlan(COMMAND_CONFIG, stable('Cedar'), [stable('Cedar')]);
  assert.deepEqual(named, { ok: true, line: 'stable', target: { kind: 'fixed' }, current: 'Cedar', suggestion: null });
  assert.ok(named.ok);
  assert.equal(cutDraft(COMMAND_CONFIG, named, '').unordered, true);
  assert.deepEqual(cutDraft(COMMAND_CONFIG, named, 'Red Oak'), { problem: null, notes: null, tag: null, unordered: true });
  assert.ok(cutDraft(COMMAND_CONFIG, named, 'Cedar').problem);
  const first = cutPlan(TAG_CONFIG, stable(null), [stable(null)]);
  assert.ok(first.ok);
  assert.equal(cutDraft(TAG_CONFIG, first, '1.0.0').tag, 'v1.0.0');
  const spaced = cutDraft(TAG_CONFIG, first, 'Red Oak');
  assert.ok(spaced.problem);
  assert.equal(spaced.tag, null);
  assert.equal(startPlan(TAG_CONFIG, [stable('1.0.0'), { ...stable('1.0.0'), branch: 'main', develop: true }]), null, 'one named release branch starts no other');
  assert.match(tagWords({ line: 'stable', version: '1', tag: 'v1', sha: SHA('a'), state: 'unknown' }).text, /may have been pushed/);
});

type Answer = { status?: number; body: unknown };
type Draft = { changed: boolean; blocked?: boolean; action?: { label: string }; failure?: string | null; problem: string | null; save(): Promise<unknown> };
/** The Save bar's button would test the source first. */
const tests = (d: Draft) => d.action?.label === 'Test and save';
type Posted = { method: string; path: string; body: any };

/** What the app last reported. */
let appError: () => string | null = () => null;

/** A stand-in server: `answer` for what the test is about, the settings and the lines for the rest. */
async function withServer(component: 'ReleasesTab' | 'ReleaseLinesSetting', config: ReleaseLineConfig, lines: () => ReleaseLineView[], answer: (req: Posted) => Answer | Promise<Answer> | undefined, work: (posted: Posted[], drafts: () => Draft[], replace: (config: ReleaseLineConfig) => Promise<void>) => Promise<void>, configBody: object = {}, other?: { changed: boolean; save(): Promise<boolean> }) {
  const realFetch = globalThis.fetch;
  try {
    await withDesktopDOM(async (vite, root) => {
      Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
      Object.assign(globalThis, { WebSocket: class { onmessage = null; close() {} send() {} } });
      const w = window as unknown as Record<string, unknown>;
      Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {} });
      const posted: Posted[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname: path } = new URL(String(input));
        const req = { method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(String(init.body)) : null };
        if (req.method !== 'GET') posted.push(req);
        const own = await answer(req);
        if (own) return Response.json(own.body, { status: own.status ?? 200 });
        if (path === '/api/release-lines/config') return Response.json(req.method === 'PUT' ? { config: req.body.config } : { config, ...configBody });
        if (path === '/api/release-lines/views') return Response.json({ lines: lines() });
        return Response.json({}, { status: 404 });
      }) as typeof fetch;
      const module = await vite.ssrLoadModule(`/src/releases/${component}.tsx`);
      const { SaveBar } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
      const { useDraft, useDrafts } = await vite.ssrLoadModule('/src/unsaved.ts');
      const { appStore } = await vite.ssrLoadModule('/src/store.ts');
      appError = () => appStore.get().error;
      let held: Draft[] = [];
      const Probe = () => { held = useDrafts().drafts; return null; };
      // Another editor on the same screen, saved before this one.
      const Other = () => createElement('i', { ref: useDraft({ what: 'Other', changed: other!.changed, problem: null, save: other!.save, discard: () => undefined }) });
      const project = { id: `p-${Math.random()}`, name: 'Orchard', folders: [] };
      await act(async () => root.render(createElement('div', null, createElement(Probe), other ? createElement(Other) : null, createElement('section', null, createElement(module[component], { project })), createElement(SaveBar))));
      await settle();
      // Settings saved in another window arrive.
      const { saveReleaseConfig } = await vite.ssrLoadModule('/src/releases/client.ts');
      await work(posted, () => held, (next) => act(async () => { await saveReleaseConfig(project.id, next); }));
      await act(async () => root.render(null));
    });
  } finally { globalThis.fetch = realFetch; }
}
const settle = async (ms = 5) => { for (let n = 0; n < 8; n++) await act(() => new Promise((r) => setTimeout(r, ms))); };
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined;
/** The last enabled one: a branch's own button, not its selection bar's. */
const press = async (text: string) => {
  const found = [...document.querySelectorAll('button')].findLast((b) => b.textContent === text && !(b as HTMLButtonElement).disabled) as HTMLButtonElement | undefined;
  assert.ok(found, `a button reading ${text}`);
  await act(async () => found.click());
  await settle();
};
const labelled = (label: string) => {
  const found = [...document.querySelectorAll('label')].find((l) => l.textContent === label);
  return found && document.getElementById(found.getAttribute('for')!);
};
const type = (label: string, value: string) => act(async () => {
  const input = labelled(label);
  assert.ok(input, `a field called ${label}`);
  const props = (input as unknown as Record<string, { onChange(event: object): void }>)[Object.keys(input).find((k) => k.startsWith('__reactProps'))!]!;
  props.onChange({ target: { value } });
});
const said = () => document.body.textContent!;
const PASSED = { state: 'passed', branch: 'main', commit: SHA('a1'), current: '1.4.0', test: '1.4.1', files: ['Cargo.toml'] };

test('a new source is saved only once its own check passed, and any edit to it asks for another', async () => {
  let found: Answer = { body: PASSED };
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? found : undefined), async (posted, drafts) => {
    const cargo = VERSION_PRESETS.find((p) => p.path === 'Cargo.toml')!;
    assert.equal(drafts()[0]!.changed, false);
    await type('Version source', cargo.id);
    assert.deepEqual([drafts()[0]!.changed, tests(drafts()[0]!), drafts()[0]!.problem], [true, true, null]);
    await press('Test setup');
    assert.match(said(), /Current version 1\.4\.0 · Cargo\.toml.*wrote 1\.4\.1 to package\.version and read back 1\.4\.1/);
    assert.equal(tests(drafts()[0]!), false);
    assert.deepEqual(posted.map((p) => [p.path, p.body.config.version]), [['/api/release-lines/check', { from: 'file', path: 'Cargo.toml', field: 'package.version', format: 'toml' }]]);
    // The source again: what was found is about the one before.
    await type('Version file', 'core/Cargo.toml');
    assert.equal(tests(drafts()[0]!), true);
    assert.doesNotMatch(said(), /read back/);
    found = { status: 400, body: { error: 'core/Cargo.toml inherits its version from the workspace. Use Cargo.toml.' } };
    await press('Test setup');
    assert.match(said(), /inherits its version from the workspace/);
    assert.equal(tests(drafts()[0]!), true);
    found = { body: PASSED };
    await press('Test again');
    // A choice the source does not read leaves its result.
    await press('Development branch, prereleases and notes');
    await type('Start release notes', 'every');
    assert.equal(tests(drafts()[0]!), false);
  });
});

test('the Save bar tests a new source and saves it in one click; a failed or cancelled test saves nothing', async () => {
  let found: Answer | Promise<Answer> = { status: 400, body: { error: 'a.json has no version.' } };
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? found : undefined), async (posted) => {
    const status = () => document.querySelector('.save-bar-status')!.textContent;
    const puts = () => posted.filter((p) => p.method === 'PUT');
    assert.equal(button('Save changes')!.disabled, true);
    await type('Version file', 'a.json');
    await settle();
    await press('Test and save');
    assert.equal(status(), 'Not saved. a.json has no version.');
    assert.equal(button('Test and save')!.disabled, false, 'it can be tried again');
    assert.equal(puts().length, 0);

    // Cancelled: the button is back at once, and the late answer saves nothing.
    let answer!: (a: Answer) => void;
    found = new Promise((r) => { answer = r; });
    await press('Test and save');
    assert.equal(button('Testing…')!.disabled, true);
    await press('Cancel');
    assert.equal(button('Test and save')!.disabled, false);
    answer({ body: PASSED });
    await settle();
    assert.equal(puts().length, 0);

    // A field the source does not read, edited while the test runs, is saved with it.
    found = new Promise((r) => { answer = r; });
    await press('Test and save');
    await type('Release branch', 'ship/{major}.{minor}');
    answer({ body: PASSED });
    await settle();
    assert.equal(puts().length, 1);
    assert.deepEqual([puts()[0]!.body.config.version.path, puts()[0]!.body.config.branchPattern], ['a.json', 'ship/{major}.{minor}']);
    assert.equal(status(), 'No changes to save.');
  });
});

test('the Save bar saves only the sections in view: an untested command source in a hidden one is neither run nor saved', async () => {
  let saves = 0;
  await withServer('ReleaseLinesSetting', COMMAND_CONFIG, () => [], () => undefined, async (posted, drafts) => {
    document.querySelector('section')!.setAttribute('hidden', '');
    await type('Read command', './other read');
    await settle();
    await press('Save changes');
    assert.equal(saves, 1);
    assert.deepEqual(posted, []);
    await press('Discard');
    assert.equal(drafts()[1]!.changed, true, 'the hidden draft is kept');
  }, {}, { changed: true, save: async () => { saves++; return true; } });
});

test('Discard goes back to what is stored now, not to what was stored when the bar was last drawn', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { SaveBar } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
    const { useDraft } = await vite.ssrLoadModule('/src/unsaved.ts');
    const restored: string[] = [];
    const Name = ({ stored }: { stored: string }) => createElement('i', { ref: useDraft({ what: 'Name', changed: true, problem: null, save: async () => true, discard: () => restored.push(stored) }) });
    const draw = (stored: string) => act(async () => root.render(createElement('div', null, createElement(Name, { stored }), createElement(SaveBar))));
    await draw('Orchard');
    await draw('Renamed elsewhere');
    await press('Discard');
    assert.deepEqual(restored, ['Renamed elsewhere']);
  });
});

test('Test and save writes only the source that passed: one edited while another section is saving is the one tested', async () => {
  let go!: (stored: boolean) => void;
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? { body: PASSED } : undefined), async (posted) => {
    await type('Version file', 'a.json');
    await settle();
    await press('Test and save');
    await type('Version file', 'b.json');
    await settle();
    go(true);
    await settle();
    assert.deepEqual(posted.map((p) => [p.path.split('/').at(-1), p.body.config.version.path]), [['check', 'b.json'], ['config', 'b.json']]);
  }, {}, { changed: true, save: () => new Promise((resolve) => { go = resolve; }) });
});

test('a draft whose editor is gone when its turn comes is neither tested nor saved', async () => {
  let go!: (stored: boolean) => void;
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? { body: PASSED } : undefined), async (posted, _drafts, replace) => {
    await type('Version file', 'a.json');
    await settle();
    await press('Test and save');
    await replace({ ...STARTING_CONFIG, enabled: false });
    assert.equal(labelled('Version file'), undefined);
    go(true);
    await settle();
    assert.deepEqual(posted.map((p) => [p.method, p.body.config.enabled]), [['PUT', false]], 'only tracking being turned off');
  }, {}, { changed: true, save: () => new Promise((resolve) => { go = resolve; }) });
});

test('a source replaced while its test runs is not saved on the old result', async () => {
  let answer!: (a: Answer) => void;
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? new Promise((r) => { answer = r; }) : undefined), async (posted, _drafts, replace) => {
    await type('Version file', 'a.json');
    await settle();
    await press('Test and save');
    // Settings another window saved replace the draft without an edit here.
    await replace({ ...STARTING_CONFIG, version: { from: 'file', path: 'theirs.json', field: 'version' } });
    answer({ body: PASSED });
    await settle();
    assert.deepEqual(posted.filter((p) => p.method === 'PUT').map((p) => p.body.config.version.path), ['theirs.json']);
  });
});

test('a command source is checked with the notes a release starts, and again when they change', async () => {
  await withServer('ReleaseLinesSetting', COMMAND_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? { body: PASSED } : undefined), async (posted, drafts) => {
    const blocked = () => tests(drafts()[0]!);
    await press('Development branch, prereleases and notes');
    await type('Start release notes', 'every');
    await type('Notes file', 'notes/{version}.md');
    assert.equal(blocked(), true);
    await press('Test setup');
    assert.deepEqual(posted.at(-1)!.body.config.notes, { path: 'notes/{version}.md', newFileFor: 'every' });
    assert.equal(blocked(), false);
    for (const [label, value] of [['Notes file', 'news/{version}.md'], ['Start release notes', 'minor']] as const) {
      await type(label, value);
      assert.equal(blocked(), true, label);
      assert.doesNotMatch(said(), /read back/);
      await press('Test setup');
      assert.equal(blocked(), false, label);
    }
    // A path that cannot be kept is fixed first.
    await type('Notes file', '/news/{version}.md');
    assert.equal(button('Test setup')!.disabled, true);
  });
});

test('the version check names the lock file a release changes too', async () => {
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? { body: { ...PASSED, files: ['app/package-lock.json', 'app/package.json'] } } : undefined), async () => {
    await type('Version file', 'app/package.json');
    await press('Test setup');
    assert.match(said(), /wrote 1\.4\.1 to app\/package\.json and app\/package-lock\.json, and read back 1\.4\.1/);
  });
});

test('an answer to a source that was edited meanwhile, or cancelled, is not used', async () => {
  const waiting: ((a: Answer) => void)[] = [];
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => (req.path.endsWith('/check') ? new Promise((r) => waiting.push(r)) : undefined), async (_posted, drafts) => {
    await type('Version file', 'a.json');
    await press('Test setup');
    assert.match(said(), /Testing in a scratch worktree/);
    assert.equal(drafts()[0]!.blocked, true);
    await type('Version file', 'b.json');
    waiting[0]!({ body: PASSED });
    await settle();
    assert.doesNotMatch(said(), /read back|Testing in/);
    assert.equal(tests(drafts()[0]!), true);
    await press('Test setup');
    await press('Cancel');
    waiting[1]!({ body: PASSED });
    await settle();
    assert.match(said(), /Cancelled\. Your draft is unchanged\./);
    assert.equal(tests(drafts()[0]!), true);
  });
});

test('a test value is asked for only when Kestrel cannot pick one, and is not kept', async () => {
  await withServer('ReleaseLinesSetting', { ...COMMAND_CONFIG, version: STARTING_CONFIG.version }, () => [], (req) => {
    if (!req.path.endsWith('/check')) return undefined;
    return { body: req.body.testValue ? { ...PASSED, current: 'Cedar', test: req.body.testValue, files: ['VERSION'] } : { state: 'needs-value', branch: 'main', commit: SHA('a1'), current: 'Cedar' } };
  }, async (posted, drafts) => {
    await type('Version source', 'commands');
    assert.equal(document.querySelectorAll('.delegation-limit-problem').length, 0, 'empty fields just asked for are not marked wrong');
    assert.equal(button('Test setup')!.disabled, true);
    await type('Read command', './tool read');
    await type('Set command', './tool write');
    await type('Version files', 'VERSION');
    assert.equal(labelled('Test value'), undefined);
    await press('Test setup');
    assert.match(said(), /current version is Cedar.*enter a test value/);
    assert.equal(tests(drafts()[0]!), true);
    assert.equal(button('Test again')!.disabled, true);
    await type('Test value', ' Red Oak ');
    await press('Test again');
    assert.equal(posted.at(-1)!.body.testValue, 'Red Oak');
    assert.match(said(), /Current version Cedar · Custom commands.*wrote Red Oak to VERSION/);
    assert.equal(tests(drafts()[0]!), false);
    await act(async () => { await drafts()[0]!.save(); });
    const kept = posted.find((p) => p.method === 'PUT')!;
    assert.doesNotMatch(JSON.stringify(kept.body), /Red Oak/);
  });
});

test('a tag already on the host is said, and another test value can be given', async () => {
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => {
    if (!req.path.endsWith('/check')) return undefined;
    return { body: req.body.testValue ? { ...PASSED, current: null, test: '1.1.0', tag: 'v1.1.0', files: [] } : { state: 'needs-value', branch: 'main', commit: SHA('a1'), current: null, taken: 'v1.0.0' } };
  }, async (_posted, drafts) => {
    await type('Version source', 'tag');
    await press('Test setup');
    assert.match(document.querySelector('.save-bar-status')!.textContent!, /^Not saved\. The tag v1\.0\.0 is on the host already/);
    assert.equal(tests(drafts()[0]!), true);
    await type('Test value', '1.1.0');
    await press('Test again');
    assert.match(said(), /A release of 1\.1\.0 would push v1\.1\.0/);
    assert.equal(tests(drafts()[0]!), false);
  });
});

test('an agent proposes a source that was tested; one with commands is not run; a failure or cancel keeps the draft', async () => {
  let state: object = {};
  const cancelled: string[] = [];
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => {
    if (req.path.endsWith('/setup/cancel')) { cancelled.push(req.body.id); return { body: { id: req.body.id, state: 'cancelled', sessionId: null } }; }
    return req.path.endsWith('/setup') ? { body: { id: 's1', sessionId: null, ...state } } : undefined;
  }, async (posted, drafts) => {
    state = { state: 'failed', reason: 'The agent found no version file.' };
    await press('Ask agent to set up');
    assert.match(said(), /found no version file/);
    assert.equal(drafts()[0]!.changed, false);

    state = { state: 'inspecting' };
    await press('Ask agent to set up');
    assert.match(said(), /Inspecting Orchard…/);
    assert.equal(drafts()[0]!.blocked, true);
    await press('Cancel');
    assert.deepEqual(cancelled, ['s1']);
    assert.match(said(), /Cancelled\. Your draft is unchanged\./);
    assert.equal(drafts()[0]!.changed, false);

    const version = { from: 'file', path: 'Cargo.toml', field: 'package.version', format: 'toml' };
    state = { state: 'proposed', config: { ...STARTING_CONFIG, version }, check: PASSED };
    await press('Ask agent to set up');
    assert.match(said(), /Agent proposal · .*read back 1\.4\.1/);
    assert.deepEqual([drafts()[0]!.changed, tests(drafts()[0]!)], [true, false]);
    assert.equal(posted.some((p) => p.method === 'PUT'), false, 'only the person saves');

    state = { state: 'proposed', config: { ...COMMAND_CONFIG, branchPattern: STARTING_CONFIG.branchPattern }, untested: true };
    await press('Ask agent to set up');
    assert.match(said(), /Read them, then choose Test setup/);
    assert.equal(tests(drafts()[0]!), true);
    assert.equal(posted.some((p) => p.path.endsWith('/check')), false);
  });
});

test('settings made by a newer Kestrel are said, with nothing to save over them', async () => {
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], () => undefined, async (posted, drafts) => {
    assert.match(said(), /Update Kestrel on this computer/);
    assert.equal(document.querySelector('input'), null);
    assert.equal(drafts().length, 0);
    assert.deepEqual(posted, []);
  }, { config: null, problem: 'These settings were made by a newer Kestrel. Update Kestrel on this computer.' });
});

test('Cut release from commands: blank until typed, the files it changes, and the text exactly as typed', async () => {
  await withServer('ReleasesTab', COMMAND_CONFIG, () => [stable('Cedar')], () => undefined, async (posted) => {
    await press('Cut release…');
    const dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, /Enter any version\. Kestrel can’t tell which one is newer\./);
    assert.equal(dialog.querySelector('.worktree-warning'), null, 'an untouched field is not wrong yet');
    assert.equal(button('Open pull request')!.disabled, true);
    assert.match(dialog.textContent!, /Custom commandsChanged filesVERSION\ncli\/build\.txt/);
    assert.match(dialog.textContent!, /A mismatch stops the request\. Merging may publish/);
    for (const text of ['R', 'Red', 'Red ', 'Red O', 'Red Oak ']) await type('Release version', text);
    await press('Open pull request');
    assert.equal(posted[0]!.body.version, 'Red Oak');
  });
});

test('Cut release by tag: the person sees the tag, commit and consequence, and exactly those are sent', async () => {
  const older = { sha: SHA('bbe7812'), subject: 'Restore keyboard focus' };
  const line = stable('1.4.0', { unreleased: [{ sha: SHA('dc910a2'), subject: 'Keep edits' }, older] });
  await withServer('ReleasesTab', TAG_CONFIG, () => [line], (req) => (req.path.endsWith('/tag') ? { body: { tag: req.body.tag, sha: req.body.sha, version: req.body.version, existed: false } } : undefined), async (posted) => {
    await press('Cut release…');
    const dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, /Git tagv1\.4\.1Commitdc910a2 · Keep editsRemoteorigin/);
    assert.match(dialog.textContent!, /Pushing this tag may publish immediately\. There’s no pull request\./);
    await press('Choose another commit');
    assert.equal(button('Create and push tag')!.disabled, true, 'not while a commit is being picked');
    const row = [...dialog.querySelectorAll('.start-commit button')].find((b) => b.textContent!.startsWith(older.subject)) as HTMLButtonElement;
    await act(async () => row.click());
    assert.match(dialog.textContent!, /Commitbbe7812 · Restore keyboard focus/);
    await type('Release version', '1.5.0');
    await press('Create and push tag');
    assert.deepEqual(posted.map((p) => [p.path, p.body.line, p.body.version, p.body.tag, p.body.sha, p.body.confirmed]),
      [['/api/release-lines/tag', 'stable', '1.5.0', 'v1.5.0', older.sha, { tag: 'v1.5.0', sha: older.sha }]]);
    assert.match(document.querySelector('.release-outcome')!.textContent!, /Pushed v1\.5\.0 at bbe7812/);
  });
});

test('a tag with no answer in time may be there; a refused one is not said to be', async () => {
  let answer: Answer = { status: 504, body: { error: 'Studio did not answer in time.', unknown: true } };
  await withServer('ReleasesTab', TAG_CONFIG, () => [stable('1.4.0')], (req) => (req.path.endsWith('/tag') ? answer : undefined), async () => {
    await press('Cut release…');
    await press('Create and push tag');
    assert.match(document.querySelector('.release-outcome')!.textContent!, /No answer about v1\.4\.1, so it may have been pushed\. Check the project’s tags/);
    answer = { status: 400, body: { error: 'v1.4.1 is on the host already.' } };
    // Not sent again from the dialog it was sent from.
    assert.match(document.querySelector('dialog')!.textContent!, /it may have been pushed/);
    assert.equal(button('Create and push tag'), undefined);
    await press('Close');
    await press('Cut release…');
    await press('Create and push tag');
    assert.equal(document.querySelector('.release-outcome'), null);
    assert.match(document.querySelector('dialog .worktree-warning')!.textContent!, /on the host already/);
  });
});

const TWO: ReleaseLineConfig = { ...STARTING_CONFIG, branchPattern: 'release/{major}.{minor}' };
const lineAt = (minor: number, patch = 0): ReleaseLineView => ({ ...stable(`1.${minor}.${patch}`), branch: `release/1.${minor}`, major: 1, minor, fixed: undefined, head: SHA(`a${minor}`), files: ['package.json', 'package-lock.json'] }) as ReleaseLineView;
const sectionOf = (branch: string) => [...document.querySelectorAll('dialog section')].find((s) => s.getAttribute('aria-label') === branch)!;
/** Types in one branch's version field. */
const typeOn = (branch: string, value: string) => act(async () => {
  const input = sectionOf(branch).querySelector('input')!;
  (input as unknown as Record<string, { onChange(event: object): void }>)[Object.keys(input).find((k) => k.startsWith('__reactProps'))!]!.onChange({ target: { value } });
});
const pickAll = async () => {
  for (const box of document.querySelectorAll('.release-lines-table > .trow input[type=checkbox]')) {
    const props = (box as unknown as Record<string, { onChange(event: object): void }>)[Object.keys(box).find((k) => k.startsWith('__reactProps'))!]!;
    await act(async () => props.onChange({ target: { checked: true }, nativeEvent: {} }));
  }
  await act(async () => ([...document.querySelectorAll('button')].find((b) => b.textContent === 'Cut release…' && !b.disabled) as HTMLButtonElement).click());
  await settle();
};

test('a refused cut stays in the dialog on its own branch, the opened one is not sent again, and a corrected one closes it', async () => {
  const refuse = new Set(['release/1.3']);
  const answer = (req: Posted): Answer | undefined => !req.path.endsWith('/cut') ? undefined : refuse.has(req.body.line)
    ? { status: 400, body: { error: 'Choose a version newer than 1.3.9.', field: 'version' } }
    : { body: { sessionId: `s-${req.body.line.replaceAll(/\W/g, '-')}`, branch: 'release-cut/x', version: req.body.version, files: ['package.json'] } };
  await withServer('ReleasesTab', TWO, () => [{ ...lineAt(4), branch: 'main', develop: true }, lineAt(3), lineAt(2)], answer, async (posted) => {
    await pickAll();
    assert.match(sectionOf('release/1.3').textContent!, /Changed filespackage\.json\npackage-lock\.json/);
    await typeOn('main', '1.5.0');
    await typeOn('release/1.3', '1.3.7');
    // The stand-in DOM has no focus of its own.
    const focused: (string | null | undefined)[] = [];
    const proto = Object.getPrototypeOf(document.querySelector('dialog input')!) as { focus(): void };
    proto.focus = function (this: Element) { focused.push(this.closest('section')?.getAttribute('aria-label')); };
    await press('Open 3 pull requests');
    assert.deepEqual(posted.map((p) => p.body.line).sort(), ['main', 'release/1.2', 'release/1.3']);
    assert.match(sectionOf('release/1.3').querySelector('.worktree-warning')!.textContent!, /^Choose a version newer than 1\.3\.9/);
    assert.equal(sectionOf('release/1.3').querySelector('input')!.value, '1.3.7');
    assert.equal(focused.at(-1), 'release/1.3', 'the keyboard is on the version to correct');
    for (const branch of ['main', 'release/1.2']) {
      assert.equal(sectionOf(branch).querySelector('input'), null);
      assert.match(sectionOf(branch).textContent!, /Opening the pull request/);
    }
    assert.equal(button('Open pull request')!.disabled, true, 'not the same version again');
    await typeOn('release/1.3', '1.3.8');
    assert.equal(document.querySelector('dialog .worktree-warning'), null);
    refuse.clear();
    await press('Open pull request');
    assert.deepEqual(posted.slice(3).map((p) => [p.body.line, p.body.version]), [['release/1.3', '1.3.8']]);
    assert.equal(document.querySelector('dialog'), null);
  });
});

for (const [what, config, line, path, press1, reason] of [
  ['cut', TWO, () => lineAt(3), '/cut', 'Open pull request', 'package-lock.json has no entry for this project. No request opened.'],
  ['tag', TAG_CONFIG, () => stable('1.4.0'), '/tag', 'Create and push tag', 'The tag was not pushed, and v1.4.1 is not on the host.'],
] as const) test(`a ${what} refused for something other than its version may be sent again as it is`, async () => {
  let refused = true;
  const answer = (req: Posted): Answer | undefined => !req.path.endsWith(path) ? undefined : refused ? { status: 400, body: { error: reason } }
    : { body: { ...req.body, sessionId: 's-1', branch: 'release-cut/x', files: ['package.json'], existed: false } };
  await withServer('ReleasesTab', config, () => [line()], answer, async (posted) => {
    await press('Cut release…');
    await press(press1);
    assert.equal(document.querySelector('dialog .worktree-warning')!.textContent, reason);
    assert.equal(document.querySelector('dialog input')!.getAttribute('aria-invalid'), 'false', 'the version is not at fault');
    refused = false;
    await press(press1);
    assert.equal(document.querySelector('dialog'), null);
    const [first, second] = posted.filter((p) => p.path.endsWith(path));
    assert.deepEqual(second!.body, first!.body);
  });
});

test('closed while it runs, a refusal is the app\'s to say; an outcome nobody knows is said, not asked for again', async () => {
  let release: (a: Answer) => void = () => undefined;
  await withServer('ReleasesTab', TWO, () => [lineAt(3)], (req) => (req.path.endsWith('/cut') ? new Promise<Answer>((r) => { release = r; }) : undefined), async (posted) => {
    await press('Cut release…');
    await press('Open pull request');
    assert.match(document.querySelector('dialog')!.textContent!, /being opened now.*You can close this while it runs/);
    await press('Close');
    await act(async () => release({ status: 400, body: { error: 'Read back 1.3.0 instead of 1.3.1.' } }));
    await settle();
    assert.equal(document.querySelector('dialog'), null);
    assert.equal(appError(), 'Read back 1.3.0 instead of 1.3.1.');
    for (const unclear of [{ status: 504, body: { error: 'Studio did not answer in time.', unknown: true } }, { status: 500, body: { error: 'broke' } }, { body: { odd: true } }]) {
      await press('Cut release…');
      await press('Open pull request');
      await act(async () => release(unclear));
      await settle();
      assert.match(document.querySelector('dialog')!.textContent!, /the cut may have started\. Check the project’s pull requests before you cut it again/);
      assert.equal(button('Open pull request'), undefined);
      await press('Close');
    }
    assert.equal(posted.length, 4);
  });
});

test('a version still being read is said, asked for again, and then ready to cut in the open dialog', async () => {
  let line = stable(null, { reading: true, versionProblem: 'Reading the version.' });
  await withServer('ReleasesTab', COMMAND_CONFIG, () => [line], () => undefined, async () => {
    assert.match(said(), /Reading the version…/);
    await press('Cut release…');
    assert.equal(button('Open pull request'), undefined);
    line = stable('Cedar');
    await settle(450);
    assert.ok(button('Open pull request'));
    assert.match(document.querySelector('dialog')!.textContent!, /Current version Cedar/);
  });
});

test('a version read again is shown, and nothing is cut from it until the new one is there, which then stays', async () => {
  assert.deepEqual(cutPlan(COMMAND_CONFIG, stable('1.4.2', { reading: true }), []), { ok: false, line: 'stable', current: null, reason: 'Kestrel is reading stable’s version again.', reading: true });
  const series = { ...COMMAND_CONFIG, branchPattern: 'release/{major}.{minor}' };
  const main = { ...stable('1.4.2'), branch: 'main', develop: true };
  assert.ok(startPlan(series, [main]));
  assert.equal(startPlan(series, [{ ...main, reading: true }]), null);

  // Two lines: the second is read for longer, so the list goes on being asked for.
  let lines = [stable('1.4.2', { reading: true }), { ...stable('7', { reading: true }), branch: 'main', develop: true }];
  await withServer('ReleasesTab', COMMAND_CONFIG, () => lines, () => undefined, async () => {
    assert.match(said(), /1\.4\.2/);
    await press('Cut release…');
    const dialog = () => document.querySelector('dialog')!;
    assert.equal(button('Open pull request'), undefined);
    assert.doesNotMatch(dialog().textContent!, /1\.4\.2/);
    lines = [stable('1.4.3'), lines[1]!];
    await settle(450);
    assert.match(dialog().textContent!, /Current version 1\.4\.3/);
    assert.equal(dialog().querySelector('input')!.value, '1.4.4');
    lines = [stable('1.4.3', { reading: true }), lines[1]!];
    await settle(450);
    assert.equal(dialog().querySelector('input')!.value, '1.4.4');
  });
});

test('a tag only the checkout has is said, and another test value can be given, or none once the tag is gone', async () => {
  let checks = 0;
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => {
    if (!req.path.endsWith('/check')) return undefined;
    return { body: checks++ ? { ...PASSED, current: null, test: '1.0.0', tag: 'v1.0.0', files: [] } : { state: 'needs-value', branch: 'main', commit: SHA('a1'), current: null, local: 'v1.0.0' } };
  }, async (posted, drafts) => {
    await type('Version source', 'tag');
    await press('Test setup');
    await press('Test again');
    assert.equal('testValue' in posted.at(-1)!.body, false);
    assert.equal(drafts()[0]!.blocked, false);
  });
  await withServer('ReleaseLinesSetting', STARTING_CONFIG, () => [], (req) => {
    if (!req.path.endsWith('/check')) return undefined;
    return { body: req.body.testValue ? { ...PASSED, current: null, test: '1.1.0', tag: 'v1.1.0', files: [] } : { state: 'needs-value', branch: 'main', commit: SHA('a1'), current: null, local: 'v1.0.0' } };
  }, async (_posted, drafts) => {
    await type('Version source', 'tag');
    await press('Test setup');
    assert.match(said(), /checkout has a tag v1\.0\.0 that is not on the host/);
    await type('Test value', '1.1.0');
    await press('Test again');
    assert.equal(drafts()[0]!.blocked, false);
  });
});
