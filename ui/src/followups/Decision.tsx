// A question in a followup (docs/designs/followup-decisions.md; design/followup-decisions): its options as radio buttons,
// saved as they are chosen, with Clear choice, and on the Followups tab and in the pinned column a sidebar to talk it over in. Once its answer is
// at work, done or in the run's plan, it is an ordinary item that names the chosen action, with the question above it.
import { useId, useRef, useState, type ReactNode } from 'react';
import { OPEN_ASIDE } from '@kestrel/agent-contract/sessions';
import type { Followup } from '@kestrel/agent-contract/core';
import { actionText, chosenOf, itemsToPlan, lacksOptions, layoutOf, needsDecision, OPTIONS_MISSING, planItems, type FollowupItem, type FollowupRow, type PlanFacts } from '@kestrel/factories';
import { AsideLink } from '../components/AsideStart.tsx';
import { AskField, Signal } from '../components/WorkflowAskCard.tsx';
import { messageFor, reportRefusal, useApp } from '../store.ts';
import { askPlan } from './actions.ts';
import { chooseOption, useSavingChoice } from './choices.ts';
import { QuestionNotes, useOpenOptions, type ItemsHost } from './ItemDetails.tsx';
import { placeDecision } from './decision-place.ts';
import { usePlanFacts } from './plan/usePlan.ts';
import { asideOfQuestion, discussQuestion, useDiscussionHost } from './discussion.ts';

type Where = Pick<FollowupRow, 'id' | 'sessionId' | 'turn'>;

const NO_SESSIONS = () => null;

/** Whether the run's plan has this item. */
const isInPlan = (list: Followup & Pick<Partial<FollowupRow>, 'plan'>, item: FollowupItem): boolean =>
  !!list.plan && list.plan.state === 'ready' && planItems(layoutOf(list.plan, list, { sessionOf: NO_SESSIONS, now: Date.now() })).some((i) => i.key === item.key);

/** "2 decisions left" under the progress count, then "Choices saved"; nothing in a list that asks nothing. */
export function DecisionsLeft({ followup, row }: { followup: Followup; row?: FollowupRow | null }) {
  const saving = useSavingChoice(row?.id);
  if (row?.followupArchived || !followup.items.some((i) => i.decision)) return null;
  const left = followup.items.filter((i) => needsDecision(i, !!i.launchedSessionId)).length;
  const text = left ? `${left} ${left === 1 ? 'decision' : 'decisions'} left` : saving ? 'Saving choice…' : 'Choices saved';
  return <div aria-live="polite" className="fu-decisions"><Signal waiting={left > 0} text={text} /></div>;
}

/** What running the list would take, while it holds questions. */
export function DecisionScope({ row }: { row: FollowupRow }) {
  return row.followupArchived || !row.items.some((i) => i.decision) ? null : <Scope row={row} />;
}

function Scope({ row }: { row: FollowupRow }) {
  const facts = usePlanFacts(row);
  const line = scopeLine(row, row.items.some((i) => needsDecision(i, !!i.launchedSessionId)), facts);
  return line ? <small role="status" className="fu-count fu-decision-scope">{line}</small> : null;
}

function scopeLine(row: FollowupRow, left: boolean, facts: PlanFacts): string {
  if (row.plan) {
    const added = row.plan.state === 'ready' && row.items.some((i) => !i.checked && !i.launchedSessionId && chosenOf(i) && !isInPlan(row, i));
    return added ? 'Use Add to run on the plan to include a new choice.' : left ? 'Unanswered decisions stay outside this run.' : '';
  }
  const count = itemsToPlan(row, facts.sessionOf).length;
  if (!count) return left ? 'Choose an option to include it in the plan.' : '';
  return `You’ll confirm a plan for ${count} ${count === 1 ? 'item' : 'items'}.${left ? ' Unanswered decisions stay open.' : ''}`;
}

/** The question's own sidebar, where there is a place for it. */
function Discuss({ row, item }: { row: Where; item: FollowupItem }) {
  const host = useDiscussionHost();
  const existing = useApp((s) => asideOfQuestion(s.workspace?.sessions ?? [], row.id, item)?.id ?? null);
  const [opening, setOpening] = useState(false);
  if (!host) return null;
  const start = async (from: HTMLElement) => {
    setOpening(true);
    const made = await discussQuestion(row, item);
    setOpening(false);
    if (made?.aside) host.show({ asideId: made.id, asideKey: made.aside.key, list: row.id }, from);
  };
  return <AsideLink label={opening ? 'Starting…' : existing ? OPEN_ASIDE : 'Discuss in sidebar'} about={item.text} disabled={opening} shown={existing !== null && host.open?.asideId === existing} onClick={(from) => void start(from)} />;
}

/** Whether a question is drawn as an ordinary item: done, or its answer is at work, in the run's plan, or only read here. */
export function isSettled(list: Followup & Pick<Partial<FollowupRow>, 'plan'>, item: FollowupItem, working: boolean, readOnly = false): boolean {
  return item.checked || (!!chosenOf(item, working) && !lacksOptions(item) && (working || readOnly || isInPlan(list, item)));
}

/** Drawn in an item's place. `settled` draws the ordinary item once the answer is taken up. */
export function DecisionItem({ list, where, listId, host, item, settled }: { list: Followup & Pick<Partial<FollowupRow>, 'plan'>; where: Where | null; /** The saved list's id, also where it is only read. */ listId: string | null; host: ItemsHost; item: FollowupItem; settled: () => ReactNode }) {
  const id = useId();
  const field = useRef<HTMLDivElement>(null);
  const [removing, setRemoving] = useState(false);
  const working = useApp((s) => !!item.launchedSessionId && !s.workspace?.archived.sessions.some((x) => x.id === item.launchedSessionId));
  const chosen = chosenOf(item, working);
  const planned = where !== null && isInPlan(list, item);
  const readOnly = !where || !item.key;
  const folds = useOpenOptions(listId, host, item);
  if (isSettled(list, item, working, readOnly)) {
    const pick = list.plan?.picks[item.key ?? ''];
    const change = async () => {
      setRemoving(true);
      try {
        await askPlan(where!.id, { do: 'remove', item: item.key! });
        // The pinned column may show another question: this one takes its page, to be answered again.
        if (host === 'column') focusDecision(where!.id, item.key!);
        else requestAnimationFrame(() => field.current?.querySelector<HTMLInputElement>('input:checked')?.focus());
      } catch (error) {
        reportRefusal(messageFor(error));
      } finally {
        setRemoving(false);
      }
    };
    return <div className="fu-decision-settled" ref={field}>
      {chosen && <small className="fu-count">{item.text}</small>}
      {settled()}
      {planned && !item.checked && !working && pick !== 'go' && <button type="button" className="link-button" disabled={removing} aria-label={`Remove “${actionText(item)}” from the plan to change it`} onClick={() => void change()}>Remove from plan to change</button>}
    </div>;
  }
  if (lacksOptions(item)) {
    return <div className="fu-decision" ref={field} data-decision={item.key}>
      <fieldset className="wa-field">
        <legend>{item.text}</legend>
        {item.context && <small className="wa-hint">{item.context}</small>}
        <small className="wa-hint">{OPTIONS_MISSING}</small>
      </fieldset>
      {item.notes && <QuestionNotes notes={item.notes} />}
    </div>;
  }
  const clear = () => {
    void chooseOption(where!, item, null);
    field.current?.querySelector<HTMLInputElement>('input')?.focus();
  };
  return <div className="fu-decision" ref={field} data-decision={item.key}>
    <AskField field={{ id, kind: 'choice', label: item.text, ...(item.context ? { help: item.context } : {}), values: item.decision!.options.map((o) => ({ id: o.id, label: o.label, ...(o.detail ? { help: o.detail } : {}) })) }}
      value={chosen?.option} busy={readOnly} folds={folds} onChange={(option) => { if (typeof option === 'string') void chooseOption(where!, item, option); }} />
    {item.notes && <QuestionNotes notes={item.notes} />}
    {!readOnly && <div className="fu-decision-actions">
      {host !== 'reply' && <Discuss row={where} item={item} />}
      {chosen && <button type="button" className="link-button fu-decision-clear" aria-label={`Clear choice for ${item.text}`} onClick={clear}>Clear choice</button>}
    </div>}
  </div>;
}

/** Shows a question in the pinned list, on its page where they are paged, and puts the focus on it. */
export function focusDecision(list: string, key: string): void {
  placeDecision(list, key);
  focusWhenDrawn(key);
}

function focusWhenDrawn(key: string, frames = 30): void {
  requestAnimationFrame(() => {
    const at = document.querySelector<HTMLElement>(`.fu-pinned [data-decision="${CSS.escape(key)}"]`);
    if (!at) return void (frames > 0 && focusWhenDrawn(key, frames - 1));
    at.scrollIntoView({ block: 'center' });
    (at.querySelector<HTMLInputElement>('input:checked') ?? at.querySelector('input'))?.focus({ preventScroll: true });
  });
}
