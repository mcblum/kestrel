// One finding of a review, as both reviews draw it (2026-11-24: one component for the review of
// somebody else's pull request and the rounds review of a session's own work; the shape is
// shared/findings.ts). Its brief and fix stay in sight, with the explanation and the code it is
// about folded underneath. Under them, what the user can do with it: answer the reviewer's question
// about it, the card's own actions (edit and dismiss before posting a pull-request review; ask for a
// fix or dismiss in a rounds review), and talk it over in a sidebar beside the conversation. None of
// these waits on another, and none blocks the conversation.
import { memo, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { ANSWER_MAX, BRIEF_MAX, findingAsideKey, findingSubject, FINDING_PRIORITIES, PRIORITY_LABEL, priorityMark, START_FINDING_ASIDE, type Finding } from '@kestrel/server/findings';
import { refText } from '@kestrel/server/diff-anchors';
import { actOnFinding, useAsideHost } from '../asides.ts';
import { useApp } from '../store.ts';
import { AsideStart } from './AsideStart.tsx';
import { openReview } from '../reviewLinks.ts';
import { opener } from '../route.ts';
import { Markdown } from './Markdown.tsx';
import { TwoLineMenu } from './controls/TwoLineMenu.tsx';
import { ReviewCommentCode } from './ReviewCommentCode.tsx';

/** Which card the finding is on: its actions follow. */
export type FindingCardKind = 'review' | 'rounds';

interface Props {
  finding: Finding;
  /** Its place among the findings shown, from 1; absent for a dismissed one. */
  number?: number;
  sessionId: string;
  /** The card's message id: actions and sidebars name the finding by card and id. */
  cardId: string;
  kind: FindingCardKind;
  /** Where the finding goes on the host, in words ("On the code at a.ts:4."); a pull-request review only. */
  place?: string;
  /** What became of it since the round before, in words; a rounds review only. */
  note?: string;
  /** The reviewer's session and the message the finding came from: a link opens it there. A rounds review only. */
  review?: { reviewerId: string; at?: string; onExpand?: () => void };
  /** Shown for the record only (a round of a rounds review the reviewer and the author passed between them): no actions, no answer box, no sidebar. */
  readOnly?: boolean;
  titleInHeader?: boolean;
  actionsInFooter?: boolean;
  editor?: 'edit' | 'comment' | null;
  editDraft?: Finding;
  updateEditDraft?: (draft: Finding) => void;
  closeEditor?: () => void;
  /** A rounds card with several findings to choose from: whether this one is chosen to be fixed, in one message with the others. */
  draftAnswer?: { value: string; change: (text: string) => void };
  /** A pull-request review's draft: change the finding before posting. Absent once posted, and on a rounds card. */
  onChange?: (next: Finding) => void;
  disabled?: boolean;
}

/**
 * A part that starts folded: its name is the button that opens it. The paged card (design/review-finding/paged.html)
 * marks it with a solid triangle that turns when open; the list of findings keeps its chevrons.
 */
function Fold({ label, children, startOpen = false, triangle = false }: { label: React.ReactNode; children: React.ReactNode; startOpen?: boolean; triangle?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <div className="finding-fold">
      <button type="button" className="finding-fold-head" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        {triangle ? <span className="finding-fold-triangle" aria-hidden /> : open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {label}
      </button>
      {open && <div className="finding-fold-body">{children}</div>}
    </div>
  );
}

function Editor({ finding, draft, setDraft, onDone, disabled }: { finding: Finding; draft: Finding; setDraft: (next: Finding) => void; onDone: (next: Finding) => void; disabled: boolean }) {
  const set = (change: Partial<Finding>) => setDraft({ ...draft, ...change });
  const brief = draft.brief.trim();
  const problem = !brief ? 'Say what is wrong in a sentence or two.' : brief.length > BRIEF_MAX ? `The brief can be at most ${BRIEF_MAX} characters; the rest goes in the explanation.` : null;
  // Empty optional parts are left out, as the agent leaves them out.
  const done = () => {
    const { detail: _d, fix: _f, ...rest } = draft;
    onDone({ ...rest, brief, ...(draft.detail?.trim() ? { detail: draft.detail.trim() } : {}), ...(draft.fix?.trim() ? { fix: draft.fix.trim() } : {}) });
  };
  return (
    <div className="finding-edit">
      <div className="finding-edit-marks">
        <div className="finding-priority-picker">
          <span>Priority</span>
          <TwoLineMenu label="Priority" name={PRIORITY_LABEL[draft.priority]} disabled={disabled}
            choices={FINDING_PRIORITIES.map(priority => ({
              key: priority, name: PRIORITY_LABEL[priority], checked: priority === draft.priority,
              run: () => set({ priority }),
            }))} />
        </div>
        <label className="tag-rule-switch">
          <input type="checkbox" checked={draft.blocking} disabled={disabled} onChange={(e) => set({ blocking: e.target.checked })} />
          Blocks
        </label>
      </div>
      <label className="finding-edit-field">
        What is wrong
        <textarea className="form-control" rows={2} value={draft.brief} disabled={disabled} aria-invalid={problem !== null} onChange={(e) => set({ brief: e.target.value })} />
      </label>
      <label className="finding-edit-field">
        Technical explanation
        <textarea className="form-control" rows={4} value={draft.detail ?? ''} disabled={disabled} onChange={(e) => set({ detail: e.target.value })} />
      </label>
      <label className="finding-edit-field">
        Suggested fix
        <textarea className="form-control" rows={2} value={draft.fix ?? ''} disabled={disabled} onChange={(e) => set({ fix: e.target.value })} />
      </label>
      {problem && <p className="field-error" role="alert">{problem}</p>}
      <div className="finding-actions">
        <button type="button" className="secondary-button small" disabled={disabled || problem !== null} onClick={done}>
          Done
        </button>
        <button type="button" className="link-button" disabled={disabled} onClick={() => onDone(finding)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * The reviewer's question about the finding, and the user's answer: a box until it is answered,
 * the answer after. The answer goes to the session the card is in as the user's message. What is
 * typed here is this box's own until it is sent.
 */
function Question({ finding, sessionId, cardId, disabled, draft }: { finding: Finding; sessionId: string; cardId: string; disabled: boolean; draft?: Props['draftAnswer'] }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  if (!finding.question) return null;
  const answer = async () => {
    setSending(true);
    if (await actOnFinding(sessionId, cardId, finding.id, 'answer', text.trim())) setText('');
    setSending(false);
  };
  return (
    <div className="finding-question">
      <div className="finding-fix-label">Question for you</div>
      <div className="prose"><Markdown text={finding.question} sessionId={sessionId} /></div>
      {finding.answer ? (
        <div className="finding-answer">
          <span className="finding-fix-label">Your answer</span>
          <div className="prose"><Markdown text={finding.answer} sessionId={sessionId} /></div>
        </div>
      ) : (
        <div className="finding-answer-box">
          <textarea className="form-control" rows={2} aria-label="Your answer" placeholder="Your answer" value={draft ? draft.value : text} maxLength={ANSWER_MAX} disabled={disabled || sending} onChange={(e) => (draft ? draft.change : setText)(e.target.value)} />
          {!draft && <button type="button" className="secondary-button small" disabled={disabled || sending || !text.trim()} onClick={() => void answer()}>
            {sending ? 'Sending…' : 'Answer'}
          </button>}
        </div>
      )}
    </div>
  );
}

/** The card's own actions on the finding. */
function Actions({ finding, sessionId, cardId, kind, onChange, onEdit, disabled, draftAnswer, actionsInFooter }: Props & { onEdit?: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (action: 'fix' | 'dismiss') => {
    setBusy(true);
    await actOnFinding(sessionId, cardId, finding.id, action);
    setBusy(false);
  };
  if (kind === 'review') {
    if (!onChange) return null;
    return (
      <>
        <button type="button" className="link-button" disabled={disabled} onClick={onEdit}>Edit</button>
        <button type="button" className="link-button" disabled={disabled} onClick={() => onChange({ ...finding, dismissed: true })}>Dismiss</button>
      </>
    );
  }
  return (
    <>
      {!actionsInFooter && !draftAnswer && (finding.fixAsked ? <span className="finding-done-note">Fix asked for</span> : <button type="button" className="link-button" disabled={disabled || busy} onClick={() => void run('fix')}>Ask to fix</button>)}
      <button type="button" className="link-button" disabled={disabled || busy} onClick={() => void run('dismiss')}>Dismiss</button>
    </>
  );
}

export function FindingActionRow(props: Props & { onEdit?: () => void; commentAction?: React.ReactNode }) {
  const { finding, number, sessionId, cardId } = props;
  const asideHere = useAsideHost()?.sessionId === sessionId;
  if (finding.dismissed) {
    if (props.kind === 'review' && !props.onChange) return null;
    return <button type="button" className="link-button" disabled={props.disabled} onClick={() => props.onChange ? props.onChange({ ...finding, dismissed: false }) : void actOnFinding(sessionId, cardId, finding.id, 'restore')}>Undo dismissal</button>;
  }
  return (
    <div className="finding-foot">
      {props.commentAction}
      {asideHere && !props.readOnly && <AsideStart sessionId={sessionId} at={cardId} asideKey={findingAsideKey(cardId, finding.id)} subject={findingSubject(finding, number)} {...(props.titleInHeader || props.actionsInFooter ? { label: 'Start sidebar', button: true } : { label: START_FINDING_ASIDE })} />}
      {props.review && (
        <button type="button" className="link-button finding-open-review" {...opener(newTab => props.review!.onExpand && !newTab ? props.review!.onExpand() : openReview(props.review!.reviewerId, props.review!.at, newTab), () => openReview(props.review!.reviewerId, props.review!.at))}>
          {props.actionsInFooter ? <>Open review <ExternalLink aria-hidden /></> : (
            <><ExternalLink aria-hidden /> {props.review.onExpand ? 'Open the review' : 'Open in the review'}</>
          )}
        </button>
      )}
      {!props.actionsInFooter && !props.readOnly && <span className="finding-actions"><Actions {...props} onEdit={props.onEdit} /></span>}
    </div>
  );
}

export const FindingCard = memo(function FindingCard(props: Props) {
  const { finding, number, sessionId, cardId, kind, onChange, disabled = false } = props;

  // Just scrolled to by Show in thread (issue 138): marked for a moment. A boolean per card, so only this one draws again.
  const arrived = useApp((s) => s.findingArrival?.card === cardId && s.findingArrival.finding === finding.id);
  if (finding.dismissed) {
    const restore = kind === 'review' ? (onChange ? () => onChange({ ...finding, dismissed: false }) : null) : () => void actOnFinding(sessionId, cardId, finding.id, 'restore');
    return (
      <li className="finding dismissed">
        <span className="finding-brief">{finding.brief}</span>
        <span className="finding-dismissed-note">{kind === 'review' ? 'Excluded from review.' : 'Dismissed.'}</span>
        {!props.actionsInFooter && restore && (
          <button type="button" className="link-button" disabled={disabled} onClick={restore}>
            Undo dismissal
          </button>
        )}
      </li>
    );
  }
  if (props.editor === 'edit' && props.updateEditDraft && onChange) {
    return (
      <li className="finding">
        <Editor finding={finding} draft={props.editDraft ?? finding} setDraft={props.updateEditDraft} disabled={disabled} onDone={next => next === finding ? props.closeEditor?.() : onChange(next)} />
      </li>
    );
  }
  const priority = priorityMark(finding.priority);
  const question = <Question draft={props.draftAnswer} finding={finding} sessionId={sessionId} cardId={cardId} disabled={disabled || props.readOnly === true} />;
  return (
    <li className={`finding${arrived ? ' review-finding-arrival' : ''}`} data-finding={finding.id}>
      {!props.titleInHeader && <div className="finding-title">
        <span className={`finding-priority ${priority.kind}`} title={`${priority.label} priority`}>
          {priority.label}
        </span>
        <div className="prose finding-brief">
          <Markdown text={finding.brief} sessionId={sessionId} />
        </div>
      </div>}
      {!props.titleInHeader && <div className="finding-head">
        <span className="finding-mark">
          {finding.blocking && <span className="finding-blocks">Blocks</span>}
          {number !== undefined && <span className="finding-number">Finding {number}</span>}
          {finding.since !== undefined && <span className="finding-since">Open since round {finding.since}</span>}
          {finding.unstructured && <span className="finding-since" title={finding.unstructured}>Unstructured</span>}
        </span>
      </div>}
      {kind === 'rounds' && !props.titleInHeader && finding.detail && (
        <div className="prose finding-problem"><Markdown text={finding.detail} sessionId={sessionId} /></div>
      )}
      {finding.fix && (
        <div className="finding-fix">
          <div className="finding-fix-label">Suggested fix</div>
          <div className="prose"><Markdown text={finding.fix} sessionId={sessionId} /></div>
        </div>
      )}
      {!props.titleInHeader && question}
      {(kind === 'review' || props.titleInHeader) && finding.detail && (
        <Fold triangle={props.titleInHeader} label={props.titleInHeader ? "Technical explanation" : "Why this happens"} startOpen={!props.titleInHeader && finding.blocking}>
          <div className="prose">
            <Markdown text={finding.detail} sessionId={sessionId} />
          </div>
        </Fold>
      )}
      {finding.refs.map((ref) => (
        <Fold key={refText(ref)} triangle={props.titleInHeader} label={
          props.titleInHeader ? <span className="finding-reference">{refText(ref)}</span> : <span className="finding-reference" title={refText(ref)}>
            <span className="finding-reference-file">{refText({ ...ref, path: ref.path.split('/').at(-1)! })}</span>
            {ref.path.includes('/') && <span className="finding-reference-directory">{ref.path.slice(0, ref.path.lastIndexOf('/'))}</span>}
          </span>
        }>
          <ReviewCommentCode sessionId={sessionId} path={ref.path} line={ref.line} />
        </Fold>
      ))}
      {props.titleInHeader && question}
      {props.place && <p className="finding-place">{props.place}</p>}
      {props.note && <p className="finding-place">{props.note}</p>}
      {finding.unstructured && <p className="finding-place">{finding.unstructured}</p>}
      {!props.actionsInFooter && (!props.readOnly || props.review) && (
        <FindingActionRow {...props} />
      )}
    </li>
  );
});
