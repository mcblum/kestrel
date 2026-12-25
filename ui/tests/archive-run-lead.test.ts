// Archiving a session that leads a workflow run still under way asks first (Matt, 2026-12-19): such a lead reads as
// done between stages, and archiving it stops the run at its next stage. The pure rule (runLinks.ts), then the store's
// archive end to end: the real push path, the real dialog, the real request.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const run = (id: string, lead: string, state: string, name = 'Kestrel provider compatibility') =>
  ({ id, lead, state, def: { name }, input: { kind: 'input' }, workflow: { id: 'wf', version: 1 }, startedAt: 1, history: [] });

/** Waits for what a dialog shows. Its code is compiled when it is first asked for, which takes seconds on a busy machine. */
const DIALOG_WITHIN_MS = 30_000;
async function shown(there: () => unknown): Promise<void> {
  for (const until = Date.now() + DIALOG_WITHIN_MS; !there() && Date.now() < until;) await act(() => new Promise((r) => setTimeout(r, 5)));
}

test('only runs still under way count, by their lead, and the question names the session and the workflow', async () => {
  await withDesktopDOM(async (vite) => {
    const { runsLedBy, archiveOverRunsQuestion } = await vite.ssrLoadModule('/src/runLinks.ts');
    const runs = [run('r1', 'lead-1', 'running'), run('r2', 'lead-2', 'ended'), run('r3', 'lead-3', 'paused'), run('r4', 'lead-4', 'waiting'), run('r5', 'lead-5', 'stopped')];
    assert.deepEqual(runsLedBy(['lead-1', 'lead-2', 'lead-3', 'lead-4', 'lead-5', 'other'], runs).map((l: { run: { id: string } }) => l.run.id), ['r1', 'r3', 'r4']);
    // A run started from a session (no lead of its own) is led by that session.
    assert.equal(runsLedBy(['s9'], [{ ...run('r6', '', 'running'), lead: null, input: { kind: 'session', session: 's9' } }]).length, 1);
    assert.equal(archiveOverRunsQuestion([], () => undefined), null);
    const one = archiveOverRunsQuestion(runsLedBy(['lead-1'], runs), () => 'Kestrel provider compatibility');
    assert.match(one, /^“Kestrel provider compatibility” is the workspace of a run of “Kestrel provider compatibility” that is still under way\. Archiving stops that run at its next stage/);
    assert.match(archiveOverRunsQuestion(runsLedBy(['lead-1', 'lead-3'], runs), () => 'x'), /^2 of these sessions .* stops those runs/);
  });
});

test('archiving a run’s lead asks first: Cancel sends nothing, Archive anyway archives; a finished run’s lead is not asked about', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    let socket: { onmessage: ((event: { data: unknown }) => void) | null } | null = null;
    Object.assign(globalThis, { WebSocket: class { onmessage = null; constructor() { socket = this; } close() {} send() {} } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {} });
    const archived: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/archive')) { archived.push(JSON.parse(String(init?.body))); return Response.json({ changed: [] }); }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const { actions } = await vite.ssrLoadModule('/src/store.ts');
    const session = (id: string, title: string) => ({ id, title, runsOn: 'mini-1', state: 'done', filing: { projectId: null }, tags: [], updatedAt: 1, groupId: null, startedIn: null });
    const state = { projects: [], groups: [], sessions: [session('lead', 'Kestrel provider compatibility'), session('old', 'Kestrel provider compatibility')], links: [], trees: {},
      archived: { sessions: [], projects: [], groups: [] }, pins: [], workstreams: [], archivedWorkstreams: [], waits: [] };
    await act(async () => {
      socket!.onmessage!({ data: JSON.stringify({ type: 'state', state }) });
      socket!.onmessage!({ data: JSON.stringify({ type: 'workflows', view: { workflows: [], runs: [run('r1', 'lead', 'running'), run('r0', 'old', 'ended')], inputs: {}, missed: [] } }) });
    });
    const press = async (label: string) => {
      const button = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
      await shown(button);
      assert.ok(button(), `the dialog offers ${label}`);
      assert.match(document.body.textContent!, /is the workspace of a run of “Kestrel provider compatibility” that is still under way/);
      await act(async () => button()!.click());
    };

    const cancelled = actions.archive('session', 'lead');
    await press('Cancel');
    assert.equal(await cancelled, false);
    assert.deepEqual(archived, []);

    const confirmed = actions.archive('session', 'lead');
    await press('Archive anyway');
    await confirmed;
    assert.deepEqual(archived.map((b) => (b as { id: string }).id), ['lead']);

    // Its run ended: archived at once, nothing asked.
    await act(async () => { await actions.archive('session', 'old'); });
    assert.deepEqual(archived.map((b) => (b as { id: string }).id), ['lead', 'old']);
  });
});

test('a session that joins while the run question is open is asked about too, and the request names every session agreed to', async () => {
  const realFetch = globalThis.fetch;
  after(() => { globalThis.fetch = realFetch; });
  await withDesktopDOM(async (vite) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    let socket: { onmessage: ((event: { data: unknown }) => void) | null } | null = null;
    Object.assign(globalThis, { WebSocket: class { onmessage = null; constructor() { socket = this; } close() {} send() {} } });
    const w = window as unknown as Record<string, unknown>;
    Object.assign(globalThis, { MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement, KeyboardEvent: w.KeyboardEvent ?? class {} });
    const archived: { id: string; agreed?: string[] }[] = [];
    let plan = ['lead', 'a'];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/archive')) { archived.push(JSON.parse(String(init?.body))); return Response.json({ changed: ['lead', 'a', 'late'] }); }
      if (String(input).endsWith('/api/archive/plan')) return Response.json({ plans: { lead: plan } });
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const { actions } = await vite.ssrLoadModule('/src/store.ts');
    const push = (...children: string[]) => socket!.onmessage!({ data: JSON.stringify({ type: 'state', state: {
      projects: [], groups: [], trees: {}, archived: { sessions: [], projects: [], groups: [] }, pins: [], workstreams: [], archivedWorkstreams: [], waits: [],
      sessions: ['lead', ...children].map((id) => ({ id, title: id, state: 'done', filing: { projectId: null }, tags: [], updatedAt: 1, groupId: null, startedIn: null })),
      links: children.map((childId) => ({ id: childId, parentId: 'lead', childId, kind: 'delegate' })),
    } }) });
    await act(async () => {
      push('a');
      socket!.onmessage!({ data: JSON.stringify({ type: 'workflows', view: { workflows: [], runs: [run('r1', 'lead', 'running')], inputs: {}, missed: [] } }) });
    });
    const press = async (label: string) => {
      const button = () => [...document.querySelectorAll('dialog button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
      await shown(button);
      assert.ok(button(), `the dialog offers ${label}`);
      await act(async () => button()!.click());
    };
    const done = actions.archiveSelectedSessions(['lead']);
    await press('Archive all 2');
    await shown(() => /still under way/.test(document.body.textContent!));
    await act(async () => { plan = ['lead', 'a', 'late']; push('a', 'late'); });
    await press('Archive anyway');
    assert.deepEqual(archived, [], 'the late session was not agreed to yet');
    await press('Archive all 3');
    await press('Archive anyway');
    await done;
    assert.deepEqual(archived.map((b) => [b.id, [...b.agreed!].sort()]), [['lead', ['a', 'late', 'lead']]]);
  });
});
