// The PR workflow scene (`pnpm demo --pr-workflow`, seed-pr-workflow.ts): workflows at each kind of step, read the way
// the card and the sidebar column read them.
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
