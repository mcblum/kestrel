// The pinned followup's questions one at a time (docs/designs/followup-decisions.md, "In the pinned column";
// design/followup-options): Previous and Next above the question, and Show all for the whole list. Only questions still
// open to an answer are paged. Ordinary items, and questions whose answer is at work, stay in the list. Paging only looks.
import type { ReactNode } from 'react';
import type { FollowupRow } from '@kestrel/factories';
import { Pager } from '../components/Pager.tsx';
import { useRemembered } from '../factories/remembered.ts';
import { useApp } from '../store.ts';
import { isSettled } from './Decision.tsx';
import { pageOf, placeDecision, useDecisionPlace } from './decision-place.ts';

export function useDecisionPages(row: FollowupRow): { controls: ReactNode; visible: ReadonlySet<number> | undefined } {
  const archived = useApp((s) => s.workspace?.archived.sessions);
  const place = useDecisionPlace(row.id);
  const [all, setAll] = useRemembered(`followups.all.${row.id}`, 'no');
  const isWorking = (id: string | undefined) => !!id && !archived?.some((session) => session.id === id);
  const questions = row.items.flatMap((item, index) => (item.key && item.decision && !isSettled(row, item, isWorking(item.launchedSessionId)) ? [index] : []));
  if (questions.length < 2) return { controls: null, visible: undefined };
  const single = all !== 'yes';
  const at = pageOf(questions, row.items.findIndex((item) => item.key === place));
  const step = (by: -1 | 1) => placeDecision(row.id, row.items[questions[at + by]!]!.key!);
  const hidden = new Set(questions.filter((_, n) => n !== at));
  return {
    controls: <div className="fu-decision-pages">
      <button type="button" className="link-button" onClick={() => setAll(single ? 'yes' : 'no')}>{single ? 'Show all' : 'One at a time'}</button>
      {single && <Pager label="Decisions" status={<><span className="fu-decision-word">Decision </span>{at + 1} of {questions.length}</>}
        previous="Previous decision" next="Next decision" first={at === 0} last={at === questions.length - 1} onStep={step} />}
    </div>,
    visible: single ? new Set(row.items.flatMap((_, index) => (hidden.has(index) ? [] : [index]))) : undefined,
  };
}
