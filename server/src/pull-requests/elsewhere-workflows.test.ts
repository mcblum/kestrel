// A pull request workflow offered on one computer shows on every desktop of the account (Matt, 2026-12-17: a session run
// on the Mac mini offered its workflow and the laptop drew no card). The run travels as the runs do
// (shared/account-runs.ts); the laptop draws the card on that computer's session from it, and acts on it there.
import { describe, expect, it } from 'vitest';
import { Workspace, withElsewhereWorkflows } from '../workspace.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { arrivingRuns, runsAsFields, runsOfFields, travellingRuns } from '../shared/account-runs.ts';
import type { PRWorkflowChoices } from '@kestrel/agent-contract/shared/pr-workflow';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/model';

const choices: PRWorkflowChoices = { order: 'draft', ci: false, merge: false, pipeline: false, complete: true };

/** The runs the laptop holds after the mini sent its own. */
async function offeredOnMini(session: string) {
  const mini = new Workspace(memoryPersistence());
  await mini.setPRWorkflow(session, { choices, index: 0, status: 'working', line: 'Waiting for you', awaitingStart: true, branch: 'change', form: { title: 'Change', base: 'main', body: 'What it does.', draft: false } });
  const sent = travellingRuns(runsAsFields(await mini.runs.list()), { me: 'mini', keptOff: [] });
  return runsOfFields(arrivingRuns(sent));
}

const session = (over: Partial<SessionView>): SessionView => ({ id: 's1', title: 'Change', ...over } as SessionView);
const viewOf = (...sessions: SessionView[]): WorkspaceState => ({ sessions } as unknown as WorkspaceState);

describe('another computer\'s session\'s pull request workflow', () => {
  it('is drawn on that session here, waiting for Start', async () => {
    const runs = await offeredOnMini('s1');
    expect(runs).toHaveLength(1);
    const view = withElsewhereWorkflows(viewOf(session({ runsOn: 'mini' })), runs);
    const shown = view.sessions[0]!;
    expect(shown.prWorkflows).toHaveLength(1);
    expect(shown.prWorkflow).toMatchObject({ awaitingStart: true });
    expect(shown.prWorkflow?.id).toBe(runs[0]!.id);
  });

  it('is never drawn on this computer\'s own session or one on another computer', async () => {
    const runs = await offeredOnMini('s1');
    const own = session({});
    const other = session({ runsOn: 'studio' });
    const before = viewOf(own, other);
    const view = withElsewhereWorkflows(before, runs);
    expect(view).toBe(before);
    expect(view.sessions[0]).toBe(own);
    expect(view.sessions[1]).toBe(other);
  });

  it('leaves the view as it was when no other computer sent one', () => {
    const before = viewOf(session({ runsOn: 'mini' }));
    expect(withElsewhereWorkflows(before, [])).toBe(before);
  });

  it('stays on that computer: this computer never acts on it as one of its own', async () => {
    const laptop = new Workspace(memoryPersistence());
    for (const run of await offeredOnMini('s1')) await laptop.runs.put(run);
    expect((await laptop.prWorkflowLists()).s1).toBeUndefined();
  });
});
