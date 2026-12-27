// Cancelling a pull request workflow, and stopping a review: the card goes at the click (cardLeaving.ts).
import { sessionWorkflows, workflowRef, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import { leaveAtOnce, type Leaving } from './cardLeaving.ts';
import { act, appStore, bringBackCard, call } from '../store.ts';
import { toasts } from '../toasts.ts';

type Named = Pick<PRWorkflowProgress, 'id' | 'number'>;

/** Puts away one workflow this window asked to cancel, wherever it is listed: a closed card's mark is `workflowCardKey`. */
export const workflowCancelledMark = (sessionId: string, flow: Named): string => JSON.stringify(['pr-workflow', 'cancelled', workflowRef(sessionId, flow)]);

/** Puts away the review by `reviewerId` this window asked to stop, wherever it is shown as under way. */
export const reviewStoppedMark = (sessionId: string, reviewerId: string): string => JSON.stringify(['running-review', 'stopped', sessionId, reviewerId]);

const workflowLeaving = (sessionId: string, flow: Named): Leaving => ({
  mark: workflowCancelledMark(sessionId, flow),
  gone: () => {
    const session = appStore.get().sessionsById.get(sessionId);
    return !session || !sessionWorkflows(session).some((other) => workflowRef(sessionId, other) === workflowRef(sessionId, flow));
  },
});

const reviewLeaving = (sessionId: string, reviewerId: string): Leaving => ({
  mark: reviewStoppedMark(sessionId, reviewerId),
  gone: () => appStore.get().live.get(sessionId)?.activeReview?.reviewerId !== reviewerId,
});

const post = <T>(sessionId: string, route: string, body: Record<string, unknown>) =>
  call<T>(`/api/sessions/${encodeURIComponent(sessionId)}/${route}`, { method: 'POST', body: JSON.stringify(body) });

/** Its review goes with it, or it would show as a card of its own until the review has ended. */
export function cancelWorkflow(sessionId: string, flow: PRWorkflowProgress): Promise<boolean> {
  return leaveAtOnce([workflowLeaving(sessionId, flow), ...(flow.reviewerId ? [reviewLeaving(sessionId, flow.reviewerId)] : [])],
    () => post(sessionId, 'pr-workflow', { action: 'cancel', workflowId: flow.id }));
}

/** Before Start there is nothing to stop: the offer is put away, with Undo. */
export async function skipWorkflow(sessionId: string, flow: PRWorkflowProgress): Promise<boolean> {
  let workflowId = flow.id;
  const done = await leaveAtOnce([workflowLeaving(sessionId, flow)], async () => {
    workflowId = (await post<{ workflowId: string }>(sessionId, 'pr-workflow', { number: flow.number, workflowId: flow.id, skip: true })).workflowId;
  });
  if (done) toasts.show(flow.existing ? 'Skipped PR workflow' : 'Cancelled pull request creation', () => {
    bringBackCard(workflowCancelledMark(sessionId, flow));
    void act(() => post(sessionId, 'pr-workflow', { number: flow.number, workflowId, skip: false }));
  });
  return done;
}

export const stopReview = (sessionId: string, reviewerId: string): Promise<boolean> =>
  leaveAtOnce([reviewLeaving(sessionId, reviewerId)], () => post(sessionId, 'review/stop', { reviewerId }));
