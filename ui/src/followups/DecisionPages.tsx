// The pinned followup's items (docs/designs/followup-decisions.md, "In the pinned column"): the questions still open to an
// answer first, in a box of their own whose bar names them and holds Previous and Next, and everything else under it.
// One question at a time, or all of them with Show all. Paging only looks.
import type { ComponentProps, ReactNode } from 'react';
import type { FollowupRow } from '@kestrel/factories';
import { Pager } from '../components/Pager.tsx';
import { useRemembered } from '../factories/remembered.ts';
import { useApp } from '../store.ts';
import { isSettled } from './Decision.tsx';
import { pageOf, placeDecision, useDecisionPlace } from './decision-place.ts';
import { FollowupItems } from './FollowupCard.tsx';

interface PinnedItemsProps extends Pick<ComponentProps<typeof FollowupItems>, 'menu' | 'trailing'> {
  row: FollowupRow;
}

export function PinnedItems({ row, ...controls }: PinnedItemsProps) {
  const archived = useApp((s) => s.workspace?.archived.sessions);
  const isWorking = (id: string | undefined) => !!id && !archived?.some((session) => session.id === id);
  const questions = row.items.flatMap((item, index) => (item.key && item.decision && !isSettled(row, item, isWorking(item.launchedSessionId)) ? [index] : []));
  const asked = new Set(questions);
  const others = row.items.flatMap((_, index) => (asked.has(index) ? [] : [index]));
  const items = { followup: row, where: row, host: 'column' as const, ...controls };
  return <>
    {questions.length > 0 && <DecisionBox row={row} questions={questions}>
      {(visible) => <FollowupItems {...items} visible={visible} lead={(index) => <PartOf row={row} index={index} />} />}
    </DecisionBox>}
    {(others.length > 0 || !questions.length) && <FollowupItems {...items} visible={new Set(others)} className="fu-items fu-pin-items" />}
  </>;
}

/** The open questions under one bar: which one is on show, the way to the next, and all of them at once. */
function DecisionBox({ row, questions, children }: { row: FollowupRow; questions: readonly number[]; children: (visible: ReadonlySet<number>) => ReactNode }) {
  const place = useDecisionPlace(row.id);
  const [all, setAll] = useRemembered(`followups.all.${row.id}`, 'no');
  const count = questions.length;
  const isPaged = count > 1 && all !== 'yes';
  const at = pageOf(questions, row.items.findIndex((item) => item.key === place));
  const step = (by: -1 | 1) => placeDecision(row.id, row.items[questions[at + by]!]!.key!);
  return <section className="fu-decision-box" aria-label="Open decisions">
    <header className="fu-decision-bar">
      {isPaged ? <Pager label="Decisions" status={`Decision ${at + 1} of ${count}`} previous="Previous decision" next="Next decision" first={at === 0} last={at === count - 1} onStep={step} />
        : <span>{count === 1 ? 'Decision' : `${count} decisions`}</span>}
      {count > 1 && <button type="button" className="link-button" onClick={() => setAll(isPaged ? 'yes' : 'no')}>{isPaged ? 'Show all' : 'One at a time'}</button>}
    </header>
    {children(new Set(isPaged ? [questions[at]!] : questions))}
  </section>;
}

/** The step a nested question belongs to, which stays in the list below. */
function PartOf({ row, index }: { row: FollowupRow; index: number }) {
  const depth = row.items[index]!.depth ?? 0;
  const parent = depth > 0 ? row.items.slice(0, index).findLast((item) => (item.depth ?? 0) < depth) : undefined;
  return parent ? <small className="fu-count fu-decision-parent">Part of: {parent.text}</small> : null;
}
