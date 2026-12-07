// The PR workflow scene (`pnpm demo --pr-workflow`, seed-pr-workflow.ts): workflows at each kind of step, read the way
// the card and the sidebar column read them.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionRuntime } from './runtime.ts';
import { expect, it } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { PR_WORKFLOW_FOLLOWUPS, seedPRWorkflow, seedPRWorkflowFollowups } from './seed-pr-workflow.ts';
import { FollowupsService } from './followups/service.ts';
import { childWorkflows, workflowStepStates } from './shared/pr-workflow.ts';
import { sanitize } from './shared/tabs.ts';
import { Workspace } from './workspace.ts';

it('has one workflow asking, three under way at different steps, and one session with no request yet; the window opens on the one asking', async () => {
  const ws = new Workspace(memoryPersistence());
  await seedPRWorkflow(ws);
  const state = await ws.state();
  const of = (id: string) => state.sessions.find((s) => s.id === id)!.prWorkflow;
  expect(of('asking')?.awaitingStart).toBe(true);
  const current = (id: string) => workflowStepStates(of(id)!).find((step) => step.state !== 'done')!;
  expect(current('working')).toMatchObject({ id: 'ci', state: 'working' });
  expect(current('needs-you')).toMatchObject({ id: 'ci', state: 'needs your input' });
  expect(current('pipeline')).toMatchObject({ id: 'pipeline', state: 'working' });
  expect(of('ready')).toBeUndefined();
  const childrenOf = (id: string) => childWorkflows(id, state.sessions, state.links, state.workstreams).map(child => child.id);
  expect(childrenOf('working')).toEqual(expect.arrayContaining(['needs-you', 'pipeline', 'previews']));
  expect(childrenOf('working').at(-1)).toBe('previews');
  expect(childrenOf('ready')).toEqual(expect.arrayContaining(['release', 'invoices']));
  expect(childrenOf('needs-you')).toEqual([]);
  const tabs = sanitize((JSON.parse((await ws.getUiState())!) as { tabs: unknown }).tabs);
  expect(tabs.tabs.find((t) => t.id === tabs.activeId)).toMatchObject({ kind: 'session', sessionId: 'asking' });
});

it('saves its followups as Bearings would, each in a project of the scene, with none left in the sidebar', async () => {
  const db = memoryPersistence();
  const ws = new Workspace(db);
  await seedPRWorkflow(ws);
  const followups = new FollowupsService({ book: ws.followups, workspace: ws, runtime: { onFollowup: () => () => undefined } });
  await seedPRWorkflowFollowups(followups);
  const view = await followups.view();
  // Saved within the same moment, so their order is not the point: each is there.
  expect(view.rows.map((row) => row.title).sort()).toEqual(PR_WORKFLOW_FOLLOWUPS.map((f) => f.title).sort());
  expect(view.rows.every((row) => ['app', 'api'].includes(row.projectId ?? ''))).toBe(true);
  expect(view.pinned).toBeNull();
});

it('remembers a skipped offer after reopening and can still start an offered workflow', async () => {
  const db = memoryPersistence();
  const ws = new Workspace(db);
  await seedPRWorkflow(ws);
  const runtime = new SessionRuntime(ws, {}, mkdtempSync(join(tmpdir(), 'kestrel-workflow-')));
  try {
    const offered = (await ws.prWorkflowRecords()).asking!;
    await expect(runtime.skipLinkedPRWorkflow('asking', -1)).rejects.toThrow('no longer available');

    await runtime.startLinkedPRWorkflow('asking', offered.number, offered.choices, false);
    expect((await ws.prWorkflowRecords()).asking).toMatchObject({ awaitingStart: false, choices: offered.choices });

    await ws.setPRWorkflow('asking', offered);
    const prefs = await runtime.completionPrefs.prefs();
    await runtime.skipLinkedPRWorkflow('asking', offered.number);
    const reopened = new Workspace(db);
    expect((await reopened.state()).sessions.find(session => session.id === 'asking')?.prWorkflow).toBeUndefined();
    expect((await reopened.prWorkflowRecords()).asking).toMatchObject({ number: offered.number, host: offered.host, skipped: true, terminal: true });
    expect(await runtime.completionPrefs.prefs()).toEqual(prefs);
    await expect(runtime.startLinkedPRWorkflow('asking', offered.number, offered.choices, false)).rejects.toThrow('no longer available');
    await expect(runtime.restoreLinkedPROffer('asking', -1, offered.id)).rejects.toThrow('no longer available');
    await runtime.restoreLinkedPROffer('asking', offered.number, offered.id);
    expect((await ws.prWorkflowRecords()).asking).toEqual(offered);
    await runtime.startLinkedPRWorkflow('asking', offered.number, offered.choices, false);
  } finally {
    await runtime.shutdown();
  }
});
