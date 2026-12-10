import { expect, it } from 'vitest';
import { dockGroups, dockSelected, dockUnviewed, workflowRef, type DockWorkflow, type PRWorkflowProgress } from './pr-workflow.ts';
import { workflowSeenKey } from './account-seen.ts';

const progress = (id: string, extra: Partial<PRWorkflowProgress> = {}): PRWorkflowProgress =>
  ({ id, choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false }, index: 0, status: 'working', line: 'Open PR', ...extra });
const entry = (sessionId: string, id: string, extra: Partial<PRWorkflowProgress> = {}): DockWorkflow =>
  ({ ref: workflowRef(sessionId, { id }), sessionId, sessionTitle: `Session ${sessionId}`, progress: progress(id, extra) });

it('groups the dock by session, keeping the order the workflows came in', () => {
  const groups = dockGroups([entry('a', '1'), entry('b', '2'), entry('a', '3')]);
  expect(groups.map(g => [g.sessionId, g.workflows.map(w => w.progress.id)])).toEqual([['a', ['1', '3']], ['b', ['2']]]);
});

it('marks a workflow unviewed until seen, and again once it moves on', () => {
  const one = entry('a', '1');
  expect(dockUnviewed(one, {})).toBe(true);
  const viewed = { [workflowSeenKey(one.ref)]: 1 };
  expect(dockUnviewed(one, viewed)).toBe(false);
  expect(dockUnviewed({ ...one, progress: { ...one.progress, index: 1, viewRevision: 2 } }, viewed)).toBe(true);
  // A sibling in the same session is its own: seeing one never marks the other.
  expect(dockUnviewed(entry('a', '2'), viewed)).toBe(true);
});

it('keeps the chosen workflow in front while it is listed, else the first', () => {
  const list = [entry('a', '1'), entry('b', '2')];
  expect(dockSelected(list, list[1]!.ref)).toBe(list[1]);
  expect(dockSelected(list, 'gone')).toBe(list[0]);
  expect(dockSelected([], null)).toBeUndefined();
});
