import { expect, it } from 'vitest';
import { dockAttention, dockGroups, dockSelected, dockUnviewed, workflowRef, type DockWorkflow, type PRWorkflowProgress } from '@kestrel/agent-contract/shared/pr-workflow';
import { workflowSeenKey } from '@kestrel/agent-contract/shared/account-seen';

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

it('surfaces waiting child workflows as the selected workflow starts and as input becomes due', () => {
  const start = entry('parent', '1', { awaitingStart: true });
  const running = entry('parent', '1');
  const sibling = entry('child', '2', { awaitingStart: true });
  expect(dockAttention([start, sibling])).not.toBe(dockAttention([running, sibling]));
  expect(dockSelected([start, sibling], start.ref)).toBe(start);
  expect(dockSelected([running, sibling], start.ref)).toBe(sibling);
  const review = entry('child', '3', { status: 'needs your input' });
  const list = [running, sibling, review];
  expect(dockSelected(list, running.ref)).toBe(review);
  expect(dockSelected(list, null)).toBe(review);
  expect(dockSelected(list, sibling.ref)).toBe(review);
  expect(dockAttention([review, sibling, entry('parent', '1', { index: 1 })])).toBe(dockAttention(list));
  expect(dockSelected(list, running.ref, false)).toBe(running);
  expect(dockSelected([running, sibling], review.ref)).toBe(sibling);
});
