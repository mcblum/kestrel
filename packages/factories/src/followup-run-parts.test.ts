import { expect, it } from 'vitest';
import { EMPTY_PLAN, type FollowupPlan } from '@kestrel/agent-contract/core';
import type { FollowupRow } from './followups.ts';
import { runPartOf } from './followup-run-parts.ts';

const work = (id: string) => [{ id, kind: 'session' as const, items: ['a'], at: 1, state: 'started' as const }];
const plan = (more: Partial<FollowupPlan> = {}): FollowupPlan => ({
  ...EMPTY_PLAN, state: 'ready', boxes: { b: { id: 'b', track: 't', at: 0, name: 'B', by: 'session', project: null } }, work: { b: work('worker') }, ...more,
});
const row = (more: Partial<FollowupRow> = {}): FollowupRow => ({
  id: 'f', sessionId: null, title: 'List', sessionTitle: '', projectId: null, archived: false, runSessionId: 'run', plan: plan(),
  items: [{ text: 'A', checked: false, key: 'a', launchedSessionId: 'by-hand' }], ...more,
} as FollowupRow);
const under = (childId: string, parentId: string, id = childId) => ({ id, parentId, childId, kind: 'delegate' as const });
const leads = (rows: FollowupRow[], session: string, links: ReturnType<typeof under>[] = []) => runPartOf(rows, links, session)?.leads ?? null;

it('finds what the plan started, without a link too, and whatever is below the run', () => {
  expect(leads([row()], 'worker')).toEqual(['run']);
  expect(leads([row()], 'below', [under('below', 'worker')])).toEqual(['run']);
  expect(leads([row()], 'extra', [under('extra', 'run')])).toEqual(['run']);
  expect(leads([row({ plan: undefined })], 'old', [under('old', 'run')])).toEqual(['run']);
});

it('leaves the run’s own session, the user’s own and an archived list alone', () => {
  expect(leads([row()], 'run')).toBeNull();
  expect(leads([row()], 'by-hand')).toBeNull();
  expect(leads([row()], 'folded', [under('folded', 'run', 'fold|1')])).toBeNull();
  expect(leads([row({ followupArchived: true })], 'worker')).toBeNull();
  expect(leads([row()], 'a', [under('a', 'b'), under('b', 'a')])).toBeNull();
});

it('asks a track’s own orchestrator first, and the run’s session about that one', () => {
  const led = row({ plan: plan({ orchestrators: { t: { id: 'lead', at: 1, state: 'started' } } }) });
  expect(leads([led], 'worker')).toEqual(['lead', 'run']);
  expect(leads([led], 'extra', [under('extra', 'lead')])).toEqual(['lead', 'run']);
  expect(leads([led], 'lead')).toEqual(['run']);
  expect(leads([row({ plan: plan({ orchestrators: { t: { id: 'lead', at: 1, state: 'refused' } } }) })], 'worker')).toEqual(['run']);
});
