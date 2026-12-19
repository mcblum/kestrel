// The parts of a design review across rounds (design/design-review-rounds, approved by Matt 2026-12-16), drawn the same
// docked and in full screen: the grouped screen picker, the selected screen's history (each version, the comments sent
// on it, the designer's reply, then the unsent drafts), and the footer (unsent drafts across the review, then the one
// primary decision). Both hosts read one model (`RoundsModel`, built in DesignReviewCard.tsx), so they never disagree.
import type { ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, MessageSquare, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { commentScope, noteTooLongText, strayCommentsText, WHOLE_DESIGN, type CommentEditor, type DesignComment } from '../designComments.ts';
import { screenStatus, unsentScopes, type PrimaryAction } from '../designRounds.ts';
import { CancelReview, CommentForm, type ReviewScreen } from './DesignReviewFull.tsx';

export interface RoundsVersion {
  pass: number;
  /** "Version 2": its place in this screen's history. */
  label: string;
  /** The picture of it in the appearance on show; '' while it loads or when it could not be had. */
  url: string;
  unavailable?: string;
  sent?: string;
  whole?: string;
  reply?: string;
}

export interface RoundsDrawing {
  key: string;
  name: string;
  state: 'waiting' | 'approved' | 'revised';
  versions: RoundsVersion[];
  approved?: number;
  /** Its newest picture in the appearance on show, for its row. */
  thumb: string;
}

/** Everything both hosts draw from: one selected screen, version, editor and unsent list. */
export interface RoundsModel {
  drawings: RoundsDrawing[];
  current: RoundsDrawing | undefined;
  /** The version on show of the current screen. */
  version: RoundsVersion | undefined;
  latest: boolean;
  open: RoundsDrawing[];
  approved: RoundsDrawing[];
  select: (name: string) => void;
  showVersion: (pass: number | null) => void;
  approvedShown: boolean;
  showApproved: (shown: boolean) => void;
  comments: readonly DesignComment[];
  setComments: (comments: readonly DesignComment[]) => void;
  editor: CommentEditor | null;
  setEditor: (editor: CommentEditor | null) => void;
  openEditor: (editor: CommentEditor) => void;
  /** Comments can be written and decisions made (open, not paused, not the final pass). */
  deciding: boolean;
  busy: boolean;
  primary: PrimaryAction;
  approveScreen: () => void;
  reopenScreen: () => void;
  nextOpen: () => void;
  sendBack: () => void;
  looksRight: () => void;
  talk: () => void;
  talkLabel: string;
  /** Cancel design review (DesignReviewFull.tsx, `CancelReview`); absent where it cannot be. */
  cancel?: () => void;
  approvalLabel: string;
  canApprove: boolean;
  /** The screens a comment may be on, for the editor's scope. */
  screens: readonly ReviewScreen[];
  /** Set when the card has been answered: shown in place of the decisions. */
  outcome?: ReactNode;
}

const statusOf = (d: RoundsDrawing, comments: readonly DesignComment[]) => screenStatus(d, comments);

/** The docked card's picker: every screen, the open ones first, each with where it stands. */
export function ScreenPicker({ m }: { m: RoundsModel }) {
  if (m.drawings.length <= 1) return <>{m.current?.name}</>;
  return <select aria-label="Screen" value={m.current?.name ?? ''} onChange={(e) => m.select(e.target.value)}>
    {([['Open', m.open], ['Approved', m.approved]] as const).map(([label, group]) => group.length > 0 && <optgroup key={label} label={label}>
      {group.map((d) => <option key={d.key} value={d.name}>{d.name} · {statusOf(d, m.comments)}</option>)}
    </optgroup>)}
  </select>;
}

/** The full-screen list: Open · n, then Approved · n folded away. */
export function ScreenList({ m }: { m: RoundsModel }) {
  const row = (d: RoundsDrawing) => <button key={d.key} type="button" className="dr-screen" aria-pressed={m.current?.key === d.key} onClick={() => m.select(d.name)}>
    {d.thumb && <img src={d.thumb} alt="" />}<span>{d.name}</span><small>{statusOf(d, m.comments)}</small>
  </button>;
  return <>
    <h3>Open · {m.open.length}</h3>
    {m.open.map(row)}
    {m.approved.length > 0 && <>
      <button type="button" className="dr-fold" aria-expanded={m.approvedShown} onClick={() => m.showApproved(!m.approvedShown)}>
        {m.approvedShown ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}Approved · {m.approved.length}
      </button>
      {m.approvedShown && m.approved.map(row)}
    </>}
  </>;
}

/** The selected screen's history: each version, what was sent on it, the designer's reply, then the drafts not yet sent. */
export function ScreenHistory({ m }: { m: RoundsModel }) {
  const d = m.current;
  if (!d) return null;
  const locked = !!m.editor || m.busy || !m.deciding;
  const newest = d.versions.at(-1);
  const drafts = m.comments.map((c, i) => [c, i] as const).filter(([c]) => c.screen === d.name || c.screen === null);
  const anything = d.versions.some((v) => v.sent || v.whole || v.reply) || drafts.length > 0;
  const commentable = m.deciding && m.latest && d.state !== 'approved';
  return <section key={d.key} className="dr-history" aria-label="Screen history">
    <div className="dr-rail-head"><strong>{d.name}</strong>
      {commentable && <button type="button" className="secondary-button small" disabled={!!m.editor || m.busy}
        onClick={() => m.openEditor({ index: -1, screen: m.drawings.length > 1 ? d.name : null, body: '', ...(newest ? { version: newest.pass } : {}) })}><Plus aria-hidden />Add comment</button>}
    </div>
    <div className="dr-timeline">
      {d.versions.map((v, i) => {
        const last = i === d.versions.length - 1;
        return <div key={v.pass} className="dr-version-group">
          <button type="button" className="dr-version" aria-pressed={v === m.version} onClick={() => m.showVersion(last ? null : v.pass)}>
            {v.url ? <img src={v.url} alt="" /> : <span className="dr-version-blank" aria-hidden />}
            <strong>{v.label}</strong>
            <small>{last ? (d.state === 'approved' ? 'Approved' : 'Latest') : v.sent || v.whole ? 'Sent back' : 'Earlier'}</small>
            {v === m.version && <Check aria-hidden />}
          </button>
          {v.unavailable && <p className="dr-rail-muted dr-unavailable">{v.unavailable}</p>}
          {v.whole && <article className="dr-comment"><strong>You · {WHOLE_DESIGN}</strong><p>{v.whole}</p></article>}
          {v.sent && <article className="dr-comment"><strong>You</strong><p>{v.sent}</p></article>}
          {d.versions[i + 1]?.reply && <article className="dr-comment"><strong>Designer</strong><p>{d.versions[i + 1]!.reply}</p></article>}
        </div>;
      })}
      {!anything && d.state !== 'approved' && m.deciding && <p className="dr-rail-muted">No comments yet</p>}
      {drafts.map(([c, i]) => <article key={i} className={`dr-comment${m.editor?.index === i ? ' editing' : ''}`}>
        <div className="dr-rail-head"><strong>You · Draft{c.screen === null ? ` · ${WHOLE_DESIGN}` : ''}{c.version !== undefined && newest && c.version !== newest.pass ? ` · written on ${d.versions.find((v) => v.pass === c.version)?.label ?? 'an earlier version'}` : ''}</strong>
          {!locked && <div>
            <button type="button" className="icon-button dr-comment-edit" title="Edit draft" aria-label={`Edit draft on ${commentScope(c)}`} onClick={() => m.openEditor({ index: i, screen: c.screen, body: c.body, ...(c.version !== undefined ? { version: c.version } : {}) })}><Pencil aria-hidden /></button>
            <button type="button" className="icon-button dr-comment-edit" title="Delete draft" aria-label={`Delete draft on ${commentScope(c)}`} onClick={() => m.setComments(m.comments.filter((_, j) => j !== i))}><Trash2 aria-hidden /></button>
          </div>}
        </div>
        <p>{c.body}</p>
      </article>)}
    </div>
  </section>;
}

/** Below the history: the unsent drafts across the review, then the editor or the decisions. */
export function RoundsFooter({ m, actionsClass, scopeId, autoFocus }: { m: RoundsModel; actionsClass: string; scopeId: string; autoFocus?: boolean }) {
  if (m.outcome) return <>{m.outcome}</>;
  const scopes = unsentScopes(m.comments);
  const screenNames = m.screens.map((s) => s.name);
  const blocked = m.primary === 'send-back' ? strayCommentsText(m.comments, screenNames) ?? noteTooLongText(m.comments) : null;
  return <>
    {m.deciding && !m.editor && m.comments.length > 0 && <div className="dr-drafts">
      <strong>{m.comments.length} unsent {m.comments.length === 1 ? 'comment' : 'comments'}</strong>
      {scopes.map((scope) => <button key={scope} type="button" className="dr-fold" disabled={m.busy} onClick={() => {
        const i = m.comments.findIndex((c) => commentScope(c) === scope);
        const c = m.comments[i]!;
        m.openEditor({ index: i, screen: c.screen, body: c.body, ...(c.version !== undefined ? { version: c.version } : {}) });
      }}>{scope}<Pencil aria-hidden /></button>)}
    </div>}
    {m.editor && m.deciding
      ? <CommentForm screens={m.screens} comments={m.comments} setComments={m.setComments} editor={m.editor} setEditor={m.setEditor} openEditor={m.openEditor} scopeId={scopeId} autoFocus={autoFocus ?? true} disabled={m.busy} />
      : <>{blocked && <p className="dr-too-long" role="alert">{blocked}</p>}<div className={actionsClass}>
          {m.cancel && <CancelReview cancel={m.cancel} busy={m.busy} />}
          <button type="button" className="secondary-button" onClick={m.talk}><MessageSquare aria-hidden />{m.talkLabel}</button>
          {m.deciding && m.latest && m.current?.state === 'approved' && m.drawings.length > 1 && <button type="button" className="secondary-button" disabled={m.busy} onClick={m.reopenScreen}>Reopen screen</button>}
          {m.deciding && <Primary m={m} blocked={blocked !== null} />}
        </div></>}
  </>;
}

function Primary({ m, blocked }: { m: RoundsModel; blocked: boolean }) {
  switch (m.primary) {
    case 'view-latest': return <button type="button" className="primary-button" onClick={() => m.showVersion(null)}>View {m.current?.versions.at(-1)?.label.toLowerCase() ?? 'the latest version'}</button>;
    case 'approve-screen': return <button type="button" className="primary-button" disabled={m.busy} onClick={m.approveScreen}><Check aria-hidden />Approve screen</button>;
    case 'next-open': return <button type="button" className="primary-button" onClick={m.nextOpen}>Next open screen<ChevronRight aria-hidden /></button>;
    case 'send-back': return <button type="button" className="primary-button" disabled={m.busy || blocked} onClick={m.sendBack}><Send aria-hidden />Send back with comments ({m.comments.length})</button>;
    case 'looks-right': return <button type="button" className="primary-button" disabled={m.busy || !m.canApprove} onClick={m.looksRight}><Check aria-hidden />{m.approvalLabel}</button>;
  }
}
