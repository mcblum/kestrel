// The parts of a design review across rounds (design/design-review-rounds, approved by Matt 2026-12-16; its comments as
// signed off in design/review-comments/revision, 2026-12-20), drawn the same docked and in full screen: the list of
// every screen (design/review-screens, Matt's "Looks right", 2026-12-21), the selected screen's history (each version, what was sent on it, the designer's reply, then the
// comments posted on it), the comment box under it, and the footer's decisions. Both hosts read one model
// (`RoundsModel`, built in DesignReviewCard.tsx), so they never disagree.
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronRight, Circle, MessageSquare, RotateCw, Trash2 } from 'lucide-react';
import { WHOLE_DESIGN, type DesignComment, type PostedComment } from '../designComments.ts';
import { byDesign, openIn, progressText, screenCount, screenStatus, statusLabel, type FooterPlan, type ScreenStatus } from '../designRounds.ts';
import { CancelReview, type ReviewScreen } from './DesignReviewFull.tsx';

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
  /** The comments the card holds for it (given with its approval, kept through Reopen). */
  comments?: string[];
  /** Its name as shown (`name` is its identity, the drawing's key). */
  label?: string;
  /** On a review of several designs, the title of the design it is of: the list heads its group with it. */
  design?: string;
  /** On a review of several designs, the design's id: the list groups by it, so two designs of one title stay apart. */
  designId?: string;
}

/** Everything both hosts draw from: one selected screen, version, comment box and decision. */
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
  /** The comments posted on the screen on show. */
  posted: PostedComment[];
  removePosted: (comment: PostedComment) => void;
  /** A comment on the whole design kept from before comments were posted screen by screen: sent with a send-back. */
  wholeDrafts: readonly DesignComment[];
  /** What is typed in the screen's box, not posted. */
  typed: string;
  setTyped: (text: string) => void;
  post: () => void;
  /** Another screen whose box holds text not posted, by name; null when none does. */
  typedElsewhere: string | null;
  /** The screens asked to be revised, by drawing key. */
  marked: readonly string[];
  plan: FooterPlan;
  /** Why the screen's comments cannot go as they are (too long for one note), or null. */
  tooLong: string | null;
  /** Comments can be written and decisions made (open, not paused, not the final pass). */
  deciding: boolean;
  busy: boolean;
  approveScreen: () => void;
  reopenScreen: () => void;
  askRevision: () => void;
  undoRevision: () => void;
  nextOpen: () => void;
  sendBack: () => void;
  looksRight: () => void;
  talk: () => void;
  talkLabel: string;
  /** Cancel design review (DesignReviewFull.tsx, `CancelReview`); absent where it cannot be. */
  cancel?: () => void;
  approvalLabel: string;
  canApprove: boolean;
  screens: readonly ReviewScreen[];
  /** Set when the card has been answered: shown in place of the decisions. */
  outcome?: ReactNode;
}

const STATUS_ICON: Record<ScreenStatus, typeof Check> = { Approved: Check, Waiting: Circle, Revised: RotateCw, 'Revision requested': RotateCw };

/** Whether the element's content runs beyond it, measured again whenever it or its rows change size (wrapped names, appended screens). */
function useOverflow(ref: RefObject<HTMLElement | null>, watch: boolean): boolean {
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!watch || !el) { setOver(false); return; }
    const check = () => setOver(el.scrollHeight > el.clientHeight + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(check);
    seen.observe(el);
    for (const child of el.children) seen.observe(child);
    return () => seen.disconnect();
  });
  return over;
}

/**
 * Every screen of the review, docked beside the screenshot and in the full-screen sidebar alike (design/review-screens,
 * Matt's "Looks right", 2026-12-21): how many and how many are open and approved, then each design's screens under its
 * title, in arrival order, approved ones in place. A row shows the screen's thumbnail, name and status; the one on show
 * is pressed, and clicking a row shows it. A name is kept to one line, the whole of it in the row's tooltip. When the designs run beyond the list, a jump to each heads it.
 */
export function ScreenList({ m }: { m: RoundsModel }) {
  const rows = useRef<HTMLDivElement>(null);
  const groups = byDesign(m.drawings);
  const jumps = useOverflow(rows, groups.length > 1);
  // Keep the screen on show in sight inside the list, without scrolling the card or the sidebar around it.
  useLayoutEffect(() => {
    const box = rows.current;
    const row = box?.querySelector<HTMLElement>('.dr-screen[aria-pressed="true"]');
    if (!box || !row) return;
    const at = row.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    const heading = row.closest('section')?.querySelector('h3')?.getBoundingClientRect().height ?? 0;
    if (at.top < view.top + heading || at.bottom > view.bottom) box.scrollTop += at.top - view.top - view.height / 2 + at.height / 2;
  }, [m.current?.key]);
  const jump = (i: number) => {
    const box = rows.current;
    const group = box?.children[i];
    if (!box || !group) return;
    box.scrollTop += group.getBoundingClientRect().top - box.getBoundingClientRect().top;
    group.querySelector<HTMLElement>('.dr-screen')?.focus({ preventScroll: true });
  };
  return <div className="dr-screen-list">
    <div className="dr-screen-total"><strong>{screenCount(m.drawings.length)}</strong><span>{progressText(m.drawings)}</span></div>
    {jumps && <div className="dr-screen-jumps">{groups.map((g, i) => <button key={g.id ?? ''} type="button" className="dr-fold" onClick={() => jump(i)}>
      <ArrowDown aria-hidden /><span>{g.design}</span><span>{openIn(g.drawings)} open</span>
    </button>)}</div>}
    <div className="dr-screen-rows" ref={rows}>{groups.map((g) => <section key={g.id ?? ''} aria-label={g.design}>
      {g.design && <h3>{g.design}<span>{g.drawings.length}</span></h3>}
      {g.drawings.map((d) => {
        const status = screenStatus(d, m.marked);
        const Icon = STATUS_ICON[status];
        return <button key={d.key} type="button" className="dr-screen" aria-pressed={m.current?.key === d.key} title={d.label ?? d.name} onClick={() => m.select(d.name)}>
          {d.thumb ? <img src={d.thumb} alt="" /> : <span className="dr-version-blank" aria-hidden />}
          <span>{d.label ?? d.name}</span>
          <small data-status={status}><Icon aria-hidden />{statusLabel(status)}</small>
        </button>;
      })}
    </section>)}</div>
  </div>;
}

/** The selected screen's history: each version, what was sent on it, the designer's reply, then the comments posted on it. */
export function ScreenHistory({ m }: { m: RoundsModel }) {
  const d = m.current;
  if (!d) return null;
  const marked = m.marked.includes(d.key);
  const anything = d.versions.some((v) => v.sent || v.whole || v.reply) || m.posted.length > 0 || m.wholeDrafts.length > 0;
  // A screen asked to be revised keeps at least one comment: it is what the designer is asked to change.
  const removable = m.deciding && m.latest && !m.busy && !(marked && m.posted.length === 1);
  return <section key={d.key} className="dr-history" aria-label="Screen history">
    <div className="dr-rail-head"><strong>{d.label ?? d.name}</strong></div>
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
      {m.wholeDrafts.map((c, i) => <article key={`whole-${i}`} className="dr-comment"><strong>You · {WHOLE_DESIGN}</strong><p>{c.body}</p></article>)}
      {m.posted.map((c) => <article key={`${c.on}-${c.index}`} className="dr-comment">
        <div className="dr-rail-head"><strong>You{marked ? ' · Revision requested' : ''}</strong>
          {removable && <button type="button" className="icon-button dr-comment-edit" title="Remove comment" aria-label="Remove comment" onClick={() => m.removePosted(c)}><Trash2 aria-hidden /></button>}
        </div>
        <p>{c.body}</p>
      </article>)}
    </div>
  </section>;
}

/**
 * Under the history, on the newest version while the review is open: the comment box. Enter posts the comment to the
 * screen (it decides nothing); Shift+Enter adds a line; an empty box and a character being composed post nothing.
 */
export function CommentBox({ m }: { m: RoundsModel }) {
  const box = useRef<HTMLTextAreaElement>(null);
  if (!m.deciding || !m.latest || !m.current) return null;
  const post = () => {
    if (!m.typed.trim()) return;
    m.post();
    box.current?.focus();
  };
  return <div className="dr-comment-box">
    <textarea ref={box} rows={2} placeholder="Add a comment…" aria-label={`Comment on ${m.current.label ?? m.current.name}`} value={m.typed} disabled={m.busy}
      onChange={(e) => m.setTyped(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); post(); } }} />
    <button type="button" className="icon-button" title="Post comment" aria-label="Post comment" disabled={m.busy || !m.typed.trim()} onClick={post}><ArrowUp aria-hidden /></button>
  </div>;
}

/**
 * The decisions, secondary first and the primary last (full screen also draws the comment box above them, `withBox`;
 * docked, the card's shell draws it above its Cancel row). Nothing is decided with text typed in the box and not posted.
 */
export function RoundsFooter({ m, actionsClass, withBox }: { m: RoundsModel; actionsClass: string; withBox?: boolean }) {
  if (m.outcome) return <>{m.outcome}</>;
  const p = m.plan;
  const typed = !!m.typed.trim();
  const settled = typed || m.typedElsewhere !== null;
  const nextDrawing = p.next ? m.drawings.find((d) => d.key === p.next!.key) : undefined;
  const nextName = nextDrawing ? nextDrawing.label ?? nextDrawing.name : undefined;
  const next = (primary: boolean, disabled = false) => <button type="button" className={primary ? 'primary-button' : 'secondary-button'} disabled={disabled} onClick={m.nextOpen}>Next open screen<ChevronRight aria-hidden /></button>;
  return <>
    {withBox && <CommentBox m={m} />}
    {m.deciding && m.typedElsewhere && m.typedElsewhere !== m.current?.name && <button type="button" className="link-button dr-unposted" onClick={() => m.select(m.typedElsewhere!)}>Unposted comment on {m.drawings.find((d) => d.name === m.typedElsewhere)?.label ?? m.typedElsewhere}</button>}
    {m.deciding && m.tooLong && <p className="dr-too-long" role="alert">{m.tooLong}</p>}
    <div className={actionsClass}>
      {m.cancel && <CancelReview cancel={m.cancel} busy={m.busy} />}
      <button type="button" className="secondary-button" onClick={m.talk}><MessageSquare aria-hidden />{m.talkLabel}</button>
      {m.deciding && <>
        {p.next && nextName && next(false, p.next.disabled)}
        {p.undo === 'reopen' && <button type="button" className="secondary-button" disabled={m.busy} onClick={m.reopenScreen}>Reopen screen</button>}
        {p.undo === 'undo-revision' && <button type="button" className="secondary-button" disabled={m.busy} onClick={m.undoRevision}>Undo revision request</button>}
        {p.approveWithComments && <button type="button" className="secondary-button" disabled={m.busy || typed || !!m.tooLong} onClick={m.approveScreen}><Check aria-hidden />Approve with comments</button>}
        <Primary m={m} typed={typed} settled={settled} next={next} />
      </>}
    </div>
  </>;
}

function Primary({ m, typed, settled, next }: { m: RoundsModel; typed: boolean; settled: boolean; next: (primary: boolean) => ReactNode }) {
  switch (m.plan.primary) {
    case 'view-latest': return <button type="button" className="primary-button" onClick={() => m.showVersion(null)}>View latest version</button>;
    case 'approve-screen': return <button type="button" className="primary-button" disabled={m.busy || typed} onClick={m.approveScreen}><Check aria-hidden />Approve screen</button>;
    case 'ask-revision': return <button type="button" className="primary-button" disabled={m.busy || typed || !!m.tooLong} onClick={m.askRevision}>Ask for revision</button>;
    case 'next-open': return next(true);
    case 'send-back': return <button type="button" className="primary-button" disabled={m.busy || settled} onClick={m.sendBack}>Send back ({m.plan.revisions})</button>;
    case 'looks-right': return <button type="button" className="primary-button" disabled={m.busy || settled || !m.canApprove} onClick={m.looksRight}><Check aria-hidden />{m.approvalLabel}</button>;
  }
}
