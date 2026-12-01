import { requestNumberLabel, type ReviewMark } from '../shared/review-requests.ts';
import { VERDICT_POSTED } from '../shared/review-reply.ts';
import { messageKey } from '../shared/transcript-page.ts';
import { exchangeOpening, material, mergeMoments, messageTime, MOMENT_QUOTE_MAX, momentId, type Moment } from '../shared/bearings.ts';
import type { PassDeps } from './pass.ts';
import type { SessionToRead } from './reader.ts';

/** Review cards already identify both the activity and the source exchange. Cards can be posted in place later. */
export async function recordReview(session: SessionToRead, review: ReviewMark, deps: PassDeps, since: number, through: number): Promise<number> {
  const messages = await deps.messages(session.id);
  if (!messages) return 0;
  const before = await deps.db.getMoments(session.id);
  const savedIds = new Set(before?.moments.map((moment) => moment.id));
  const repository = review.key.split('/').slice(1, -1).join('/');
  const target = material(repository) + requestNumberLabel(review);
  const fresh: Moment[] = [];
  for (const [place, message] of messages.entries()) {
    const card = message.review;
    if (!card) continue;
    const key = messageKey(message, place);
    const id = momentId(session.id, key, 0);
    const at = card.posted?.at ?? messageTime(messages, place) ?? session.activity;
    if (at < since && !savedIds.has(id)) continue;
    const outcome = card.posted ? 'Posted ' + VERDICT_POSTED[card.posted.verdict] : 'Prepared a review';
    fresh.push({
      id, session: session.id, project: session.project, at, ref: { from: exchangeOpening(messages, place), at: key, place },
      objective: 'Code reviews', activityGrouped: true, completed: !!card.posted, kind: card.posted ? 'change' : 'decision',
      text: outcome + ' for ' + target + '.', quote: material(card.summary).slice(0, MOMENT_QUOTE_MAX),
    });
  }
  const record = {
    mark: messages.length ? messageKey(messages[messages.length - 1]!, messages.length - 1) : null,
    through, moments: mergeMoments(before?.moments ?? [], fresh, deps.settings.limits.momentsASession),
  };
  if (!await deps.db.putMoments(session.id, record)) return 0;
  deps.stored(session.id, record);
  return fresh.filter((moment) => !savedIds.has(moment.id)).length;
}
