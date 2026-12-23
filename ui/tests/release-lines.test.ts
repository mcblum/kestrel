// Release lines in the UI (docs/designs/release-lines-plan.md B.3–B.6): the pure wording and ordering, the settings
// form's validation in the library's words, the client's optimistic writes against a stand-in transport, and the
// Releases tab drawn from the store with the real target picker.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement } from 'react';
import type { ReleaseLineView } from '@kestrel/agent-contract/projects';
import { backportWords, commitRef, cutPlan, matchingChanges, notesDue, orderLines, startProposal, unreleasedCount, versionSource } from '../src/releases/model.ts';
import { LISTING_PAGE } from '../src/components/listingPages.ts';
import { configOf, draftOf, draftProblem, fieldProblems, previews, STARTING_CONFIG } from '../src/releases/settings-form.ts';
import { withDesktopDOM } from './desktop-dom.ts';

const view = (branch: string, version: string | null, extra: Partial<ReleaseLineView> = {}): ReleaseLineView => {
  const [major, minor] = (version ?? '0.0').split('.').map(Number);
  return { branch, major: major!, minor: minor!, version, versionProblem: null, head: 'abcdef1', unreleased: [], lacks: 0, develop: false, newest: false, ...extra };
};
const LINES = [
  view('release/0.3', '0.3.7', { lacks: 4 }),
  view('main', '0.5.0-beta.3', { develop: true, unreleased: [{ sha: 'dc910a2a', subject: 'Keep unsaved edits', request: { host: 'github', number: 482 } }, { sha: 'bbe78120', subject: 'Restore focus' }] }),
  view('release/0.4', '0.4.9', { newest: true, lacks: 2 }),
];
const CONFIG = { ...STARTING_CONFIG, developBranch: 'main', prerelease: 'beta', notes: { path: 'notes/{version}.md', newFileFor: 'every' as const } };

test('lines are ordered develop first, then newest first', () => {
  assert.deepEqual(orderLines(LINES).map(l => l.branch), ['main', 'release/0.4', 'release/0.3']);
});

test('Cut release proposes the next version with its files, and says why where it cannot', () => {
  assert.deepEqual(cutPlan(CONFIG, LINES[2]!, LINES), { ok: true, line: 'release/0.4', current: '0.4.9', next: '0.4.10', versionFile: 'package.json', notes: 'notes/0.4.10.md' });
  assert.equal((cutPlan(CONFIG, LINES[1]!, LINES) as { next: string }).next, '0.5.0-beta.4');
  const tag = cutPlan({ ...CONFIG, version: { from: 'tag', pattern: 'v{version}' } }, LINES[2]!, LINES);
  assert.equal(tag.ok, false);
  assert.match((tag as { reason: string }).reason, /Git tag/);
  const unreadable = cutPlan(CONFIG, view('release/0.2', null, { versionProblem: 'package.json has no "version" field.' }), LINES);
  assert.deepEqual(unreadable, { ok: false, line: 'release/0.2', reason: 'package.json has no "version" field.' });
  // Notes for each new minor only start on x.y.0.
  const minor = { ...CONFIG, notes: { path: 'whats-new/{major}.{minor}.0.md', newFileFor: 'minor' as const } };
  assert.equal(notesDue(minor, '0.4.10'), null);
  assert.equal(notesDue(minor, '0.6.0'), 'whats-new/0.6.0.md');
});

test('Start offers the next minor line from develop, and nothing once that line exists', () => {
  assert.deepEqual(startProposal(CONFIG, LINES), { branch: 'release/0.5', version: '0.5.0', label: '0.5' });
  assert.equal(startProposal(CONFIG, [...LINES, view('release/0.5', '0.5.0')]), null);
});

test('a backport says what happened on its change, linking the request or the Build session', () => {
  const source = { host: 'gitlab' as const, number: 7 };
  assert.deepEqual(backportWords({ source, line: 'release/0.4', state: 'open', opened: { number: 9, url: 'u' }, sessionId: 's1' }),
    { text: 'release/0.4 ·', link: { label: 'Merge request !9 open', url: 'u' } });
  assert.deepEqual(backportWords({ source, line: 'release/0.4', state: 'resolving', opened: null, sessionId: 's1' }),
    { text: 'release/0.4 · Conflict ·', link: { label: 'Build is resolving it before opening a merge request.', sessionId: 's1' } });
  assert.deepEqual(backportWords({ source, line: 'release/0.4', state: 'opening', opened: null, sessionId: 's1' }),
    { text: 'release/0.4 · Picked cleanly · Opening the merge request…', link: { label: 'Open session', sessionId: 's1' } });
  assert.equal(backportWords({ source, line: 'release/0.4', state: 'starting', opened: null, sessionId: null }).text, 'release/0.4 · Starting the backport…');
});

test('the settings form names the field at fault in the library\'s words, and previews the names', () => {
  const draft = { ...draftOf(CONFIG), branchPattern: 'release/{major}.{patch}' };
  const problems = fieldProblems(draft);
  assert.deepEqual(Object.keys(problems), ['branchPattern']);
  assert.match(problems.branchPattern!, /\{patch\}/);
  assert.equal(draftProblem(draft), 'Fix the highlighted field before saving.');
  assert.match(fieldProblems({ ...draftOf(CONFIG), developBranch: 'release/1.2' }).developBranch!, /matches the release branch pattern/);
  assert.ok(fieldProblems({ ...draftOf(CONFIG), versionPath: '../package.json' }).versionPath);
  assert.ok(fieldProblems({ ...draftOf(CONFIG), versionFrom: 'tag', tagPattern: 'nothing' }).tagPattern);
  assert.ok(fieldProblems({ ...draftOf(CONFIG), notesPath: '/abs/{version}.md' }).notesPath);
  assert.equal(draftProblem(draftOf(CONFIG)), null);
  assert.deepEqual(previews(draftOf(CONFIG), { major: 0, minor: 4, version: '0.4.10' }), { branchPattern: 'release/0.4', notesPath: 'notes/0.4.10.md' });
  // Round trip: what is kept is what was drafted, and "Never" keeps no notes.
  assert.deepEqual(configOf(draftOf(CONFIG), true), CONFIG);
  assert.equal(configOf({ ...draftOf(CONFIG), notesFor: 'none' }, true).notes, null);
});

type Deferred = { resolve: (value: unknown) => void; reject: (error: Error) => void; path: string; body: unknown };

test('a backport shows as starting at once, its answer replaces it, and a refusal takes it back and is reported', async () => {
  await withDesktopDOM(async (vite) => {
    const client = await vite.ssrLoadModule('/src/releases/client.ts');
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    const sent: Deferred[] = [];
    const transport = (path: string, init: RequestInit) => new Promise((resolve, reject) => sent.push({ resolve, reject, path, body: JSON.parse(String(init.body)) }));
    const activity = () => appStore.get().resources.get(client.localPath('p1'))?.value;
    const a = { host: 'github', number: 482 };
    const b = { host: 'github', number: 479 };
    const done = client.startBackports('p1', [{ source: a, line: 'release/0.4' }, { source: b, line: 'release/0.4' }], transport);
    assert.deepEqual(activity().backports.map((x: { state: string }) => x.state), ['starting', 'starting']);
    assert.deepEqual(sent.map(s => s.body), [{ projectId: 'p1', request: a, line: 'release/0.4', bump: 'none' }, { projectId: 'p1', request: b, line: 'release/0.4', bump: 'none' }]);
    // A second ask for a pair under way sends nothing.
    void client.startBackports('p1', [{ source: a, line: 'release/0.4' }], transport);
    assert.equal(sent.length, 2);
    sent[0]!.resolve({ key: 'backport|p1|github#482|release/0.4', sessionId: 's1', branch: 'backport/482-to-release-0.4', state: 'open', request: { number: 496, url: 'https://example.com/pull/496' }, existing: false });
    sent[1]!.reject(new Error('GitHub #479 is already on release/0.4, so there is nothing to backport.'));
    await done;
    assert.deepEqual(activity().backports, [{ source: a, line: 'release/0.4', state: 'open', opened: { number: 496, url: 'https://example.com/pull/496' }, sessionId: 's1' }]);
    assert.equal(appStore.get().error, 'GitHub #479 is already on release/0.4, so there is nothing to backport.');
  });
});

test('a backport the holder did not answer in time stays as unknown, not refused, and can be asked again', async () => {
  await withDesktopDOM(async (vite) => {
    const client = await vite.ssrLoadModule('/src/releases/client.ts');
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    let sends = 0;
    const late = Object.assign(new Error('The computer that holds the project did not answer in time.'), { status: 504 });
    const transport = async () => { sends += 1; throw late; };
    const pair = { source: { host: 'github', number: 482 }, line: 'release/0.4' };
    await client.startBackports('p2', [pair], transport);
    const shown = appStore.get().resources.get(client.localPath('p2'))?.value.backports;
    assert.deepEqual(shown.map((b: { state: string }) => b.state), ['unknown']);
    assert.notEqual(appStore.get().error, late.message, 'an unanswered call is not reported as a refusal');
    await client.startBackports('p2', [pair], transport);
    assert.equal(sends, 2, 'asking again sends again; the holder answers with the same backport');
  });
});

test('a cut shows as opening on its line at once and is taken back when refused', async () => {
  await withDesktopDOM(async (vite) => {
    const client = await vite.ssrLoadModule('/src/releases/client.ts');
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    let answer: Deferred | undefined;
    const transport = (path: string, init: RequestInit) => new Promise((resolve, reject) => { answer = { resolve, reject, path, body: JSON.parse(String(init.body)) }; });
    const cuts = () => appStore.get().resources.get(client.localPath('p1'))?.value.cuts;
    const done = client.cutRelease('p1', 'release/0.4', '0.4.10', 'gitlab', transport);
    assert.deepEqual(cuts().map((c: { state: string }) => c.state), ['starting']);
    assert.deepEqual(answer!.body, { projectId: 'p1', line: 'release/0.4', version: '0.4.10' });
    answer!.reject(new Error('release/0.4 already has an open release cut: https://example.com/mr/3. Merge or close it first.'));
    assert.equal(await done, false);
    assert.deepEqual(cuts(), []);
  });
});

test('the Releases tab draws develop first with its changes under it, and Also ship to… starts the backport at once', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { onmessage = null; close() {} send() {} } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {} });
    const posted: unknown[] = [];
    let answer: (() => void) | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/release-lines/config') return Response.json({ config: CONFIG });
      if (path === '/api/release-lines/views') return Response.json({ lines: LINES });
      if (path === '/api/release-lines/backport') {
        posted.push(JSON.parse(String(init?.body)));
        const previous = answer;
        return new Promise<Response>((resolve) => { answer = () => { previous?.(); resolve(Response.json({ key: 'k', sessionId: 's9', branch: 'backport/482-to-release-0.4', state: 'resolving', request: null, existing: false })); }; });
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const { ReleasesTab } = await vite.ssrLoadModule('/src/releases/ReleasesTab.tsx');
    const project = { id: 'p1', name: 'Northstar', folders: [] };
    const settle = async () => { for (let n = 0; n < 10; n++) await act(() => new Promise((r) => setTimeout(r, 5))); };
    await act(async () => root.render(createElement(ReleasesTab, { project })));
    await settle();
    const order = [...document.querySelectorAll('.release-lines-table > .trow, .release-lines-table > .release-changes-bar')]
      .map((el) => (el.classList.contains('release-changes-bar') ? 'bar' : el.classList.contains('release-change') ? 'change' : el.querySelector('.release-fold')!.textContent));
    assert.deepEqual(order, ['main', 'bar', 'change', 'change', 'release/0.4', 'release/0.3']);
    // A commit with no merged request has nothing to ship from.
    const ships = [...document.querySelectorAll('.release-change button')].filter((b) => b.textContent === 'Also ship to…') as HTMLButtonElement[];
    assert.deepEqual(ships.map((b) => b.disabled), [false, true]);
    assert.match(document.body.textContent!, /Start 0\.5…/);

    await act(async () => ships[0]!.click());
    const dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, /MERGED INTO main/);
    assert.deepEqual([...dialog.querySelectorAll('.pr-merge-option')].map((l) => l.textContent), ['release/0.4', 'release/0.3']);
    // Every line starts checked, as drawn: one backport per line.
    const start = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Start 2 backports') as HTMLButtonElement;
    assert.ok(start, 'the picker offers Start 2 backports');
    await act(async () => start.click());
    assert.equal(document.querySelector('dialog'), null);
    assert.match(document.querySelector('.release-change')!.textContent!, /release\/0\.4 · Starting the backport…/);
    assert.deepEqual(posted, ['release/0.4', 'release/0.3'].map((line) => ({ projectId: 'p1', request: { host: 'github', number: 482 }, line, bump: 'none', fromCommit: 'dc910a2a' })));
    await act(async () => answer!());
    await settle();
    assert.match(document.querySelector('.release-change')!.textContent!, /release\/0\.4 · Conflict · Build is resolving it before opening a pull request\./);
  });
});

test('the holder\'s record replaces this window\'s outcomes, except one still asked about or unanswered', async () => {
  await withDesktopDOM(async (vite) => {
    const client = await vite.ssrLoadModule('/src/releases/client.ts');
    const { mergeActivity } = client;
    const source = { host: 'github', number: 482 };
    const b = (line: string, state: string) => ({ source, line, state, opened: null, sessionId: null });
    const record = { backports: [b('release/0.4', 'merged'), b('release/0.3', 'open')], cuts: [{ line: 'release/0.4', version: '0.4.10', host: 'github', state: 'open', sessionId: 's', opened: null }] };
    const own = { backports: [b('release/0.4', 'opening'), b('release/0.3', 'starting'), b('release/0.2', 'unknown')], cuts: [{ line: 'release/0.4', version: '0.4.10', host: 'github', state: 'starting', sessionId: null }] };
    const merged = mergeActivity(record, own);
    assert.deepEqual(merged.backports.map((x: { line: string; state: string }) => `${x.line} ${x.state}`).sort(), ['release/0.2 unknown', 'release/0.3 starting', 'release/0.4 merged']);
    // A cut on its way is shown beside the line's cut in the record, not in its place.
    assert.deepEqual(merged.cuts.map((c: { state: string }) => c.state), ['open', 'starting']);
    // An unanswered write gives way once the record names the same change and line.
    const late = mergeActivity({ backports: [b('release/0.2', 'closed')], cuts: [] }, { backports: [b('release/0.2', 'unknown')], cuts: [] });
    assert.deepEqual(late.backports.map((x: { state: string }) => x.state), ['closed']);
    // A retry that timed out is answered only by a record of another attempt than the one shown when it was sent (by
    // the holder's own identity, no clocks): the earlier attempt's failure, 30 seconds older, neither hides it nor stops
    // the checking.
    const retry = { backports: [{ ...b('release/0.2', 'unknown'), before: 9_970_000 }], cuts: [] };
    const older = mergeActivity({ backports: [{ ...b('release/0.2', 'failed'), at: 9_970_000 }], cuts: [] }, retry);
    assert.deepEqual(older.backports.map((x: { state: string }) => x.state), ['unknown']);
    assert.equal(client.unresolved(older), true);
    const newer = mergeActivity({ backports: [{ ...b('release/0.2', 'opening'), at: 10_000_000 }], cuts: [] }, retry);
    assert.deepEqual(newer.backports.map((x: { state: string }) => x.state), ['opening']);
    // With nothing shown before, the first record of the pair is the outcome.
    assert.deepEqual(mergeActivity({ backports: [{ ...b('release/0.2', 'resolving'), at: 5 }], cuts: [] }, { backports: [{ ...b('release/0.2', 'unknown'), before: null }], cuts: [] }).backports.map((x: { state: string }) => x.state), ['resolving']);
    // A timed-out cut is answered only by another cut than the one shown when it was sent, for the version it asked for:
    // an earlier closed cut of the same version (closing it left the line's version as it was) is not its outcome.
    const cut = (version: string, state: string, sessionId: string | null) => ({ line: 'release/0.4', version, host: 'github', state, sessionId });
    const waiting = { backports: [], cuts: [{ ...cut('0.4.10', 'unknown', null), before: 's1' }] };
    const states = (record: { cuts: object[] }) => mergeActivity({ backports: [], ...record }, waiting).cuts.map((c: { state: string; sessionId: string | null }) => `${c.state}:${c.sessionId}`);
    assert.deepEqual(states({ cuts: [cut('0.4.10', 'closed', 's1')] }), ['closed:s1', 'unknown:null']);
    assert.deepEqual(states({ cuts: [cut('0.4.9', 'merged', 's2')] }), ['merged:s2', 'unknown:null']);
    assert.deepEqual(states({ cuts: [cut('0.4.10', 'open', 's2')] }), ['open:s2']);
    // A timed-out duplicate sent while s1 was open: s1 stays in sight beside it, and when s1 merges that shows too,
    // while the duplicate keeps waiting (and the tab keeps checking) until the holder names another cut or refuses it.
    assert.deepEqual(states({ cuts: [cut('0.4.10', 'open', 's1')] }), ['open:s1', 'unknown:null']);
    const merged1 = mergeActivity({ backports: [], cuts: [cut('0.4.10', 'merged', 's1')] }, waiting);
    assert.deepEqual(merged1.cuts.map((c: { state: string }) => c.state), ['merged', 'unknown']);
    assert.equal(client.unresolved(merged1), true);
  });
});

test('after a reload the tab shows the holder\'s record, a change says the lines it is on, and Cut release shows the open cut', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { onmessage = null; close() {} send() {} } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {} });
    const lines = [
      view('release/0.3', '0.3.7', { lacks: 4 }),
      view('main', '0.5.0-beta.3', { develop: true, unreleased: [
        { sha: 'dc910a2a', subject: 'Keep unsaved edits', request: { host: 'github', number: 482 } },
        { sha: 'aef142a0', subject: 'Keep the list position', request: { host: 'github', number: 471 }, onLines: ['release/0.4'] },
      ] }),
      view('release/0.4', '0.4.9', { newest: true, lacks: 2 }),
    ];
    const record = {
      backports: [{ source: { host: 'github', number: 482 }, line: 'release/0.3', state: 'merged', sessionId: 's1', request: { url: 'https://example.com/pull/77', number: 77 }, at: 1 }],
      cuts: [{ line: 'release/0.4', version: '0.4.10', state: 'open', sessionId: 's2', request: { url: 'https://example.com/pull/502', number: 502 } }],
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/release-lines/config') return Response.json({ config: CONFIG });
      if (path === '/api/release-lines/views') return Response.json({ lines });
      if (path === '/api/release-lines/activity') return Response.json(record);
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const { ReleasesTab } = await vite.ssrLoadModule('/src/releases/ReleasesTab.tsx');
    const settle = async () => { for (let n = 0; n < 10; n++) await act(() => new Promise((r) => setTimeout(r, 5))); };
    await act(async () => root.render(createElement(ReleasesTab, { project: { id: 'p3', name: 'Northstar', folders: [] } })));
    await settle();
    const changes = [...document.querySelectorAll('.release-change')];
    assert.match(changes[0]!.textContent!, /release\/0\.3 · Pull request #77 merged/);
    assert.match(changes[1]!.textContent!, /#471 · aef142a · On release\/0\.4/);
    // The line a change is already on is not offered for it; a line missing from its list still is.
    const ship = [...changes[1]!.querySelectorAll('button')].find((b) => b.textContent === 'Also ship to…') as HTMLButtonElement;
    await act(async () => ship.click());
    let dialog = document.querySelector('dialog')!;
    const options = [...dialog.querySelectorAll('.pr-merge-option')];
    assert.deepEqual(options.map((o) => [o.textContent, (o.querySelector('input') as HTMLInputElement).disabled]), [['release/0.4Already on it', true], ['release/0.3', false]]);
    assert.ok([...dialog.querySelectorAll('button')].some((b) => b.textContent === 'Start 1 backport'));
    await act(async () => ([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLButtonElement).click());
    // Cut release on a line with an open cut shows it, with its request, and offers no second one.
    const branch = [...document.querySelectorAll('.release-branch')].find((r) => r.querySelector('.release-fold')!.textContent === 'release/0.4')!;
    assert.match(branch.textContent!, /Cut 0\.4\.10 · Pull request #502 open/);
    await act(async () => ([...branch.querySelectorAll('button')].find((b) => b.textContent === 'Cut release…') as HTMLButtonElement).click());
    dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, /This line already has an open cut\. Cut 0\.4\.10 · Pull request #502 open/);
    // The holder reports a cut open only while it is (one let go is left out), so no second one is offered.
    assert.equal([...dialog.querySelectorAll('button')].some((b) => /^Open (pull|merge) request/.test(b.textContent ?? '')), false);
  });
});

test('a cut that ended before its request opened says so, with why, and does not hold the line', async () => {
  await withDesktopDOM(async (vite) => {
    const client = await vite.ssrLoadModule('/src/releases/client.ts');
    const { cutWords } = await vite.ssrLoadModule('/src/releases/model.ts');
    const record = client.fromRecord({ backports: [], cuts: [{ line: 'release/0.4', version: '0.4.10', state: 'failed', sessionId: 's1', request: null, reason: 'Its session was deleted before the request opened, so the line may be cut again.' }] });
    assert.equal(cutWords(record.cuts[0]).text, 'Cut 0.4.10 ended without a pull request: Its session was deleted before the request opened, so the line may be cut again.');
    assert.equal(client.unresolved(record), false);
  });
});

test('the workflow card shows saved ticks while they can change, and each line\'s result once they cannot', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { ReleaseShipChoices } = await vite.ssrLoadModule('/src/releases/ReleaseShipChoices.tsx');
    const targets = { develop: 'main', lines: ['release/0.4', 'release/0.3'] };
    await act(async () => root.render(createElement(ReleaseShipChoices, { targets, saved: { lines: ['release/0.4'], state: 'pending' }, value: ['release/0.4'], change: () => {} })));
    assert.deepEqual([...document.querySelectorAll('.pr-wf-choice input')].map((i) => (i as HTMLInputElement).checked), [true, false]);
    const done = { lines: ['release/0.4', 'release/0.3'], state: 'done', results: {
      'release/0.4': { state: 'started', text: 'backport/482-to-release-0.4', sessionId: 's1' },
      'release/0.3': { state: 'skipped', text: 'GitHub #482 is already on release/0.3, so there is nothing to backport.' },
    } };
    await act(async () => root.render(createElement(ReleaseShipChoices, { targets, saved: done, value: [], change: () => {} })));
    assert.equal(document.querySelectorAll('.pr-wf-choice input').length, 0, 'no tick once the targets have shipped');
    assert.deepEqual([...document.querySelectorAll('[role="listitem"]')].map((p) => p.textContent), [
      'release/0.4 · Backport started: backport/482-to-release-0.4 Open session',
      'release/0.3 · Skipped: GitHub #482 is already on release/0.3, so there is nothing to backport.',
    ]);
    // Cancelled before merging: said with the reason, even where the project no longer offers lines.
    await act(async () => root.render(createElement(ReleaseShipChoices, { targets: null, saved: { lines: ['release/0.4'], state: 'cancelled', reason: 'The request was closed without merging.' }, value: [], change: () => {} })));
    assert.match(document.body.textContent!, /release\/0\.4 · Not shipped: The request was closed without merging\./);
  });
});

test('Start sends saved targets only when the person changed them, never because the lines are still loading', async () => {
  await withDesktopDOM(async (vite) => {
    const { planShip, pendingFor } = await vite.ssrLoadModule('/src/releases/ReleaseShipChoices.tsx');
    const saved = { lines: ['release/0.4'], state: 'pending' };
    const lines = { lines: ['release/0.4', 'release/0.3'] };
    // Untouched: the saved ticks show and nothing is sent, whether the lines are loading (null) or read.
    assert.deepEqual(planShip(undefined, saved, null), { shown: ['release/0.4'], send: null });
    assert.deepEqual(planShip(undefined, saved, lines), { shown: ['release/0.4'], send: null });
    // Edited: sent once the lines are known, only lines the project has, and only when different from what is saved.
    assert.deepEqual(planShip(['release/0.3'], saved, lines), { shown: ['release/0.3'], send: ['release/0.3'] });
    assert.deepEqual(planShip([], saved, lines), { shown: [], send: [] });
    assert.deepEqual(planShip(['release/0.4'], saved, lines), { shown: ['release/0.4'], send: null });
    // Edited while the lines cannot be read: still sent, for the server to check, so Start never ignores the edit.
    assert.deepEqual(planShip(['release/0.3'], saved, null), { shown: ['release/0.3'], send: ['release/0.3'] });
    assert.deepEqual(planShip([], saved, null), { shown: [], send: [] });
    assert.equal(planShip(['release/0.4'], saved, null).send, null);
    // A tick on its way belongs to its own workflow only.
    const asked = { identity: 's1\nw1', lines: ['release/0.3'], write: 1 };
    assert.deepEqual(pendingFor(asked, 's1\nw1'), ['release/0.3']);
    assert.equal(pendingFor(asked, 's2\nw2'), null);
  });
});

test('a pair whose earlier attempt this window saw open is sent again when the dialog offers it; one still sending is not', async () => {
  await withDesktopDOM(async (vite) => {
    const client = await vite.ssrLoadModule('/src/releases/client.ts');
    const { putResource } = await vite.ssrLoadModule('/src/store.ts');
    const { ready } = await vite.ssrLoadModule('@kestrel/agent-contract/core');
    const source = { host: 'github', number: 482 };
    putResource(client.localPath('p4'), ready({ cuts: [], backports: [
      { source, line: 'release/0.4', state: 'open', opened: null, sessionId: 's1' },
      { source, line: 'release/0.3', state: 'starting', opened: null, sessionId: null },
    ] }));
    const sent: string[] = [];
    const transport = (_path: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body)).line); return new Promise(() => {}); };
    void client.startBackports('p4', [{ source, line: 'release/0.4' }, { source, line: 'release/0.3' }], transport);
    assert.deepEqual(sent, ['release/0.4']);
    // Something still open on the holder keeps the record read again; settled outcomes do not.
    assert.equal(client.unresolved({ backports: [], cuts: [{ line: 'release/0.4', version: '0.4.10', host: 'github', state: 'open', sessionId: 's' }] }), true);
    assert.equal(client.unresolved({ backports: [{ source, line: 'release/0.4', state: 'merged', opened: null, sessionId: null }], cuts: [] }), false);
  });
});

test('a timed-out retry remembers which attempt the holder showed, so that attempt\'s failure is not taken as its outcome', async () => {
  await withDesktopDOM(async (vite) => {
    const client = await vite.ssrLoadModule('/src/releases/client.ts');
    const { appStore, putResource } = await vite.ssrLoadModule('/src/store.ts');
    const { ready } = await vite.ssrLoadModule('@kestrel/agent-contract/core');
    const source = { host: 'github', number: 482 };
    const failed = { source, line: 'release/0.4', state: 'failed', opened: null, sessionId: 's1', at: 4_000 };
    putResource(client.activityPath('p5'), ready({ backports: [failed], cuts: [{ line: 'release/0.4', version: '0.4.10', host: 'github', state: 'closed', sessionId: 'c1' }] }));
    const late = async () => { throw Object.assign(new Error('No answer in time.'), { status: 504 }); };
    await client.startBackports('p5', [{ source, line: 'release/0.4' }], late);
    await client.cutRelease('p5', 'release/0.4', '0.4.10', 'github', late);
    const own = appStore.get().resources.get(client.localPath('p5')).value;
    assert.deepEqual([own.backports[0].state, own.backports[0].before], ['unknown', 4_000]);
    assert.deepEqual([own.cuts[0].state, own.cuts[0].before], ['unknown', 'c1']);
    const shown = client.mergeActivity({ backports: [failed], cuts: [{ line: 'release/0.4', version: '0.4.10', host: 'github', state: 'closed', sessionId: 'c1' }] }, own);
    assert.deepEqual([shown.backports[0].state, shown.cuts.map((c: { state: string }) => c.state)], ['unknown', ['closed', 'unknown']]);
  });
});

test('a long list of changes is drawn a page at a time, and the search looks through all of it', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  const many = Array.from({ length: 200 }, (_, n) => ({ sha: (0xc0000000 + n).toString(16), subject: `Change number ${n + 1}.` }));
  const lines = [view('main', '0.5.0-beta.3', { develop: true, unreleased: many }), view('release/0.4', '0.4.9', { newest: true })];
  assert.equal(unreleasedCount(lines[0]!), '200+');
  assert.equal(unreleasedCount({ ...lines[0]!, unreleased: many.slice(0, 199) }), '199');
  assert.deepEqual(matchingChanges(many, 'number 150.').map((c) => c.subject), ['Change number 150.']);
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, { WebSocket: class { onmessage = null; close() {} send() {} } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {} });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/release-lines/config') return Response.json({ config: CONFIG });
      if (path === '/api/release-lines/views') return Response.json({ lines });
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const { ReleasesTab } = await vite.ssrLoadModule('/src/releases/ReleasesTab.tsx');
    await act(async () => root.render(createElement(ReleasesTab, { project: { id: 'many', name: 'Northstar', folders: [] } })));
    for (let n = 0; n < 10; n++) await act(() => new Promise((r) => setTimeout(r, 5)));
    const drawn = () => document.querySelectorAll('.release-change .release-text').length;
    const more = () => document.querySelector('.listing-more')!;
    assert.equal(drawn(), LISTING_PAGE);
    assert.match(more().textContent!, /^Show 20 more20 of 200 shown$/);
    await act(async () => more().querySelector('button')!.click());
    assert.equal(drawn(), LISTING_PAGE * 2);
    for (let n = 0; n < 8; n++) await act(async () => more().querySelector('button')!.click());
    assert.equal(drawn(), 200);
    assert.equal(more(), null, 'all of it is drawn, so nothing is said under it');
    assert.equal(document.querySelector('.release-scope')!.textContent, 'Search covers the newest 200 changes on main.');
    assert.ok(document.querySelector('input[aria-label="Search 200 changes"]'));
  });
});

test('picks on a branch reach only drawn changes, say so, and stay when more are shown', async () => {
  const many = Array.from({ length: 45 }, (_, n) => ({ sha: (0xc0000000 + n * 7919).toString(16), subject: `Change number ${n + 1}.`, request: { host: 'github' as const, number: 500 - n } }));
  await withReleases('picks', [view('main', '0.5.0-beta.3', { develop: true, unreleased: many }), view('release/0.4', '0.4.9', { newest: true })], async () => {
    const bar = document.querySelector('.release-changes-bar')!;
    const count = () => bar.querySelector('.listing-count')!.textContent;
    const checked = () => [...document.querySelectorAll('.release-change .listing-check')].filter((c) => (c as HTMLInputElement).checked).length;
    assert.equal(count(), 'Select all 20 shown');
    await act(async () => tick(bar.querySelector('.listing-check')!));
    assert.equal(count(), '20 selected · 20 shown');
    await act(async () => (document.querySelector('.listing-more button') as HTMLButtonElement).click());
    assert.equal(count(), '20 selected · 40 shown', 'the picks stay and the new rows are not picked');
    assert.equal(checked(), 20);
    await act(async () => ([...bar.querySelectorAll('button')].find((b) => b.textContent === 'Also ship to…') as HTMLButtonElement).click());
    assert.match(document.querySelector('dialog')!.textContent!, /20 merged changes/, 'the action takes the picks, not every change');
  });
});

/** The Releases tab of a project with these lines, drawn; what it posts is kept. */
async function withReleases(id: string, lines: ReleaseLineView[], work: (posted: { path: string; body: unknown }[], load: (path: string) => Promise<Record<string, any>>) => Promise<void>) {
  const realFetch = globalThis.fetch;
  try {
    await withDesktopDOM(async (vite, root) => {
      Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
      Object.assign(globalThis, { WebSocket: class { onmessage = null; close() {} send() {} } });
      const w = window as unknown as Record<string, unknown>;
      Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {} });
      const posted: { path: string; body: unknown }[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        if (init?.method === 'POST') { posted.push({ path, body: JSON.parse(String(init.body)) }); return Response.json({}); }
        if (path === '/api/release-lines/config') return Response.json({ config: CONFIG });
        if (path === '/api/release-lines/views') return Response.json({ lines });
        return Response.json({}, { status: 404 });
      }) as typeof fetch;
      const { ReleasesTab } = await vite.ssrLoadModule('/src/releases/ReleasesTab.tsx');
      await act(async () => root.render(createElement(ReleasesTab, { project: { id, name: 'Northstar', folders: [] } })));
      for (let n = 0; n < 10; n++) await act(() => new Promise((r) => setTimeout(r, 5)));
      await work(posted, (path) => vite.ssrLoadModule(path));
    });
  } finally { globalThis.fetch = realFetch; }
}

/** Tick a box: linkedom's own click does not change one. */
const tick = (box: Element) => {
  const props = (box as unknown as Record<string, { onChange(event: object): void }>)[Object.keys(box).find((k) => k.startsWith('__reactProps'))!]!;
  props.onChange({ target: { checked: true }, nativeEvent: {} });
};
const press = (scope: ParentNode, text: string | RegExp) => act(async () => {
  const found = [...scope.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent ?? '')));
  assert.ok(found, `a button reading ${text}`);
  (found as HTMLButtonElement).click();
});

test('Start takes the latest commit, or an earlier one from beyond the first page, and sends its exact SHA', async () => {
  const many = Array.from({ length: 45 }, (_, n) => ({ sha: `${(0xc0000000 + n * 7919).toString(16)}${'0'.repeat(32)}`, subject: `Change number ${n + 1}.` }));
  await withReleases('start', [view('main', '0.5.0-beta.3', { develop: true, unreleased: many })], async (posted) => {
    await press(document, 'Start 0.5…');
    const dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, /main version 0\.5\.0-beta\.3 from package\.json/);
    assert.ok(dialog.textContent!.includes(`Latest on main · ${commitRef(many[0]!)}Change number 1.`));
    assert.match(dialog.textContent!, /This doesn’t release 0\.5\.0\. Do that next with Cut release\./);
    assert.doesNotMatch(dialog.textContent!, /placeholder/);
    assert.equal(dialog.querySelector('.start-commit'), null, 'the list opens on request');
    await press(dialog, 'Choose another commit');
    assert.equal(dialog.querySelectorAll('.start-commit').length, LISTING_PAGE);
    await press(dialog, 'Show 20 more');
    assert.equal(dialog.querySelectorAll('.start-commit').length, 40);
    await press(dialog, /^Change number 33\./);
    assert.equal(dialog.querySelector('.start-commit'), null, 'choosing closes the list');
    assert.ok(dialog.textContent!.includes(`Earlier commit on main · ${commitRef(many[32]!)}Change number 33.`));
    await press(dialog, 'Create branch');
    assert.equal(document.querySelector('dialog'), null);
    assert.deepEqual(posted.map((p) => p.body), [{ projectId: 'start', line: 'release/0.5', sha: many[32]!.sha, confirmed: { line: 'release/0.5', sha: many[32]!.sha } }]);
    // Use latest goes back to the newest.
    await press(document, 'Start 0.5…');
    const again = document.querySelector('dialog')!;
    await press(again, 'Choose another commit');
    await press(again, /^Change number 2\./);
    await press(again, 'Use latest');
    assert.match(again.textContent!, /Latest on main/);
  });
});

test('Start warns about version 0.0.0, links the release-line settings, and still allows the branch; with no commit it cannot', async () => {
  const one = [{ sha: 'dc910a2a', subject: 'Keep unsaved edits' }];
  await withReleases('placeholder', [view('main', '0.0.0', { develop: true, unreleased: one })], async (_posted, load) => {
    await press(document, 'Start 0.1…');
    const dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, /0\.0\.0 may be a placeholder\. Check the version source in project settings before creating release\/0\.1\./);
    const create = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Create branch') as HTMLButtonElement;
    assert.equal(create.disabled, false, 'the warning is advice');
    assert.equal(dialog.querySelector('[data-autofocus]')!.textContent, 'Cancel');
    await press(dialog, 'project settings');
    assert.equal(document.querySelector('dialog'), null);
    const { tabsView } = await load('/src/tabsStore.ts');
    assert.match(JSON.stringify(tabsView()), /placeholder\/settings\/release-lines/);
  });
  await withReleases('none', [view('main', '0.5.0-beta.3', { develop: true })], async () => {
    await press(document, 'Start 0.5…');
    const dialog = document.querySelector('dialog')!;
    assert.match(dialog.textContent!, /No commits on main since the last version change\./);
    assert.equal(([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Create branch') as HTMLButtonElement).disabled, true);
  });
  assert.equal(versionSource({ ...CONFIG, version: { from: 'tag', pattern: 'v{version}' } }), 'Git tags (v{version})');
});

test('many release branches are drawn a page at a time, and the search reaches the ones not drawn', async () => {
  const lines = [view('main', '9.0.0', { develop: true }), ...Array.from({ length: 30 }, (_, n) => view(`release/1.${n}`, `1.${n}.0`))];
  await withReleases('branches', lines, async () => {
    const drawn = () => [...document.querySelectorAll('.release-branch .release-fold')].map((b) => b.textContent);
    const footer = () => document.querySelector('.release-lines-table + .listing-more');
    const count = () => document.querySelector('.listing-count')!.textContent;
    assert.equal(drawn().length, LISTING_PAGE);
    assert.equal(footer()!.textContent, 'Show 11 more20 of 31 shown');
    await act(async () => tick(document.querySelector('.listing-bar > .listing-check')!));
    assert.equal(count(), '20 selected · 20 shown');
    await act(async () => footer()!.querySelector('button')!.click());
    assert.equal(drawn().length, 31);
    assert.equal(count(), '20 selected · 31 shown', 'the new branches come unpicked');
    const search = document.querySelector('input[aria-label="Search branches"]')!;
    const props = (search as unknown as Record<string, { onChange(e: object): void }>)[Object.keys(search).find((k) => k.startsWith('__reactProps'))!]!;
    await act(async () => props.onChange({ target: { value: 'release/1.3' } }));
    assert.deepEqual(drawn(), ['release/1.3'], 'found though the first page does not hold it');
    assert.equal(count(), 'Select all 1 shown');
  });
});
