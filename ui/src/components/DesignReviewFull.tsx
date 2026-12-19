// The design review over the whole window (design/design-review-fullscreen, approved 2026-12-12): the screenshot on the
// left, and a sidebar inside the dialog with the appearance and Close, the design, its screens, the comments being
// written and the card's own decisions. Writing a comment takes the bottom pane in place of the decisions (Matt,
// 2026-12-12). The line between screenshot and sidebar and the line above Comments are dragged
// to size them, kept for the account. Escape or Close puts it away; the decisions are the docked card's, not a copy.
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ExternalLink, MessageSquare, Minus, Pencil, Plus, Send } from 'lucide-react';
import { noteTooLongText, strayCommentsText, commentScope, saveComment, WHOLE_DESIGN, type CommentEditor, type DesignComment } from '../designComments.ts';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { CardCancel } from './InteractionCard.tsx';
import { clampSize, DragDivider } from './DragDivider.tsx';
import { RoundsFooter, ScreenHistory, ScreenList, type RoundsModel } from './DesignRounds.tsx';

export interface ReviewScreen { name: string; variants: { label: string; url: string }[] }
type Shot = { label: string; url: string };

export interface ReviewDecisions {
  approvalLabel: string;
  talkLabel: string;
  /** Set when the card has been answered: the sidebar shows it instead of the decisions. */
  outcome?: ReactNode;
  status: { text: string; waiting: boolean };
  /** Sending back is paused until the person talks it through: the words to say so. */
  paused?: string;
  canApprove: boolean;
  /** The card's screens by name: a comment on one it no longer has holds the send-back (`strayCommentsText`). */
  screenNames?: readonly string[];
  /** A screenshot is on show. Without one, Talk to the designer is the primary: nobody signs off on what they have not seen (`designButtons`). */
  seen: boolean;
  finalPass: boolean;
  busy: boolean;
  approve: () => void;
  talk: () => void;
  sendBack: (comments: readonly DesignComment[]) => void;
  /** Cancel design review: the review is called off and the card withdrawn. Absent where it cannot be (the preview page). */
  cancel?: () => void;
}

export interface DesignReviewSidebarProps {
  title: string;
  screens: readonly ReviewScreen[];
  index: number;
  select: (index: number) => void;
  /** The shot of a screen in the appearance on show. */
  shotOf: (screen: ReviewScreen) => Shot | undefined;
  choose: (label: string) => void;
  previewHref?: string | undefined;
  comments: readonly DesignComment[];
  setComments: (comments: readonly DesignComment[]) => void;
  editor: CommentEditor | null;
  setEditor: (editor: CommentEditor | null) => void;
  decisions: ReviewDecisions;
  close: () => void;
  /** The screens list's height once its line has been dragged; null until then. */
  screensHeight?: number | null;
  onScreensHeight?: (px: number | null) => void;
  /** Reviewed screen by screen (design/design-review-rounds): the screens grouped, the history, and its decisions. */
  rounds?: RoundsModel;
}

const WIDTH_KEY = 'design-review.sidebarWidth';
const SCREENS_KEY = 'design-review.screensHeight';
const WIDTH_DEFAULT_PX = 316;
const WIDTH_MIN_PX = 260;
/** What the screenshot keeps while the sidebar is widened. */
const SHOT_MIN_PX = 320;
const SCREENS_MIN_PX = 56;
const COMMENTS_MIN_PX = 96;
const NUDGE_PX = 24;
const WIDTH_ZOOM = 100;
const MAX_ZOOM = 300;
const ZOOM_STEP = 25;

const kept = (raw: string): number | null => {
  const px = Number(raw);
  return raw !== '' && Number.isFinite(px) && px > 0 ? px : null;
};

/** The sidebar's width as drawn: the saved one (or the default) within what this window leaves the screenshot. The
 *  saved preference is kept as it is, so a wider window gives it back. */
export function sidebarWidth(saved: number | null, windowWidth: number): number {
  return clampSize(saved ?? WIDTH_DEFAULT_PX, WIDTH_MIN_PX, windowWidth - SHOT_MIN_PX);
}

const onWindowResize = (listener: () => void) => {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
};
const windowWidth = () => window.innerWidth;

/** The whole-window review: the dialog, the screenshot and the line beside the sidebar. */
export function DesignLightbox(p: Omit<DesignReviewSidebarProps, 'screensHeight' | 'onScreensHeight'> & { zoomKey?: string; caption?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const width = sidebarWidth(kept(useCardSetting(WIDTH_KEY, '')), useSyncExternalStore(onWindowResize, windowWidth, windowWidth));
  const screensHeight = kept(useCardSetting(SCREENS_KEY, ''));
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const screen = p.screens[p.index];
  const shot = screen && p.shotOf(screen);
  const resize = (px: number) => saveCardSetting(WIDTH_KEY, String(sidebarWidth(px, window.innerWidth)));
  return createPortal(
    <dialog ref={dialog} className="kestrel dr-lightbox" style={{ gridTemplateColumns: `minmax(0,1fr) auto ${width}px` }}
      aria-label={`${p.title}, full screen`} onCancel={(event) => { event.preventDefault(); p.close(); }}>
      <FullScreenShot shot={shot} name={screen?.name} zoomKey={p.zoomKey} {...(p.caption ? { caption: p.caption } : {})} />
      <DragDivider orientation="vertical" label="Resize the screenshot and the review sidebar" value={width} nudge={NUDGE_PX}
        onDragStart={() => (moved) => resize(width - moved)} onNudge={(by) => resize(width - by)}
        onReset={() => saveCardSetting(WIDTH_KEY, '')} />
      <DesignReviewSidebar {...p} screensHeight={screensHeight} onScreensHeight={(px) => saveCardSetting(SCREENS_KEY, px === null ? '' : String(px))} />
    </dialog>, document.body,
  );
}

function FullScreenShot({ shot, name, zoomKey, caption }: { shot: Shot | undefined; name: string | undefined; zoomKey: string | undefined; caption?: string }) {
  const picture = useRef<HTMLImageElement>(null);
  const [localZoom, setLocalZoom] = useState(0);
  const savedZoom = Number(useCardSetting(zoomKey ?? 'design-review.unnamed.zoom', '0'));
  const zoom = zoomKey && savedZoom >= WIDTH_ZOOM && savedZoom <= MAX_ZOOM ? savedZoom : localZoom;
  const setZoom = (value: number) => zoomKey ? saveCardSetting(zoomKey, String(value)) : setLocalZoom(value);
  const zoomIn = () => {
    const img = picture.current;
    // Tall screenshots jump straight to a readable fit-to-width view.
    const alreadyFitsWidth = img && img.clientHeight * img.naturalWidth >= img.clientWidth * img.naturalHeight;
    setZoom(zoom ? Math.min(zoom + ZOOM_STEP, MAX_ZOOM) : WIDTH_ZOOM + (alreadyFitsWidth ? ZOOM_STEP : 0));
  };
  return (
    <div className="dr-full-preview">
      <div className="dr-zoom" role="group" aria-label="Screenshot zoom">
        <button type="button" className="copy-button" title="Zoom out" aria-label="Zoom out"
          disabled={zoom === 0} onClick={() => setZoom(zoom > WIDTH_ZOOM ? zoom - ZOOM_STEP : 0)}><Minus aria-hidden /></button>
        <button type="button" className="dr-zoom-level" title="Fit screenshot" aria-label={zoom ? `Fit screenshot (currently ${zoom}% of pane width)` : 'Fit screenshot'}
          onClick={() => setZoom(0)}>{zoom ? `${zoom}%` : 'Fit'}</button>
        <button type="button" className="copy-button" title="Zoom in" aria-label="Zoom in"
          disabled={zoom >= MAX_ZOOM} onClick={zoomIn}><Plus aria-hidden /></button>
      </div>
      <figure key={name} className={`dr-full-shot${zoom ? ' zoomed' : ''}`} tabIndex={0} aria-label="Screenshot preview">
        {shot?.url && <img ref={picture} src={shot.url} alt={`${name} in ${shot.label}`} style={zoom ? { width: `${zoom}%` } : undefined} />}
      </figure>
      {caption && <div className="dr-full-caption">{caption}</div>}
    </div>
  );
}

/** The sidebar: drawn on its own so it can be read without a dialog (tests). */
export function DesignReviewSidebar(p: DesignReviewSidebarProps) {
  if (p.rounds) return <RoundsSidebar {...p} rounds={p.rounds} />;
  return <PlainSidebar {...p} />;
}

/** The sidebar reviewed screen by screen: Open and Approved screens, the line to size them, the history, the decisions. */
function RoundsSidebar(p: DesignReviewSidebarProps & { rounds: RoundsModel }) {
  const m = p.rounds;
  const screensBox = useRef<HTMLElement>(null);
  const historyBox = useRef<HTMLDivElement>(null);
  const screen = p.screens[p.index];
  const shot = screen && p.shotOf(screen);
  const measure = () => {
    const top = screensBox.current?.getBoundingClientRect();
    const bottom = historyBox.current?.getBoundingClientRect();
    return top && bottom ? { now: top.height, room: bottom.bottom - top.top - COMMENTS_MIN_PX } : null;
  };
  const sizeScreens = (px: number, room: number) => p.onScreensHeight?.(clampSize(px, SCREENS_MIN_PX, room));
  return (
    <aside className="dr-rail" aria-label="Design review">
      <header className="dr-rail-top">
        {shot && screen && <div className="dr-segments" role="group" aria-label="Screenshot appearance">
          {screen.variants.map((v) => <button key={v.label} type="button" aria-pressed={v.label === shot.label} onClick={() => p.choose(v.label)}>{v.label}</button>)}
        </div>}
        <button type="button" className="secondary-button small" onClick={p.close}>Close</button>
      </header>
      <div className="dr-rail-details">
        <span className="dr-rail-muted">Design review</span>
        <h2>{p.title}</h2>
        {p.previewHref && <a href={p.previewHref} target="_blank" rel="noreferrer">Live preview <ExternalLink /></a>}
      </div>
      <section ref={screensBox} className="dr-rail-screens" style={p.screensHeight ? { flex: `0 1 ${p.screensHeight}px`, maxHeight: 'none' } : undefined} aria-label="Screens">
        <ScreenList m={m} />
      </section>
      <DragDivider orientation="horizontal" label="Resize the screens and the history" value={p.screensHeight ?? undefined} nudge={NUDGE_PX}
        onDragStart={() => { const at = measure(); return at ? (moved) => sizeScreens(at.now + moved, at.room) : null; }}
        onNudge={(by) => { const at = measure(); if (at) sizeScreens(at.now + by, at.room); }}
        onReset={() => p.onScreensHeight?.(null)} />
      <div ref={historyBox} className="dr-rail-history"><ScreenHistory m={m} /></div>
      <footer className="dr-rail-foot"><div className="dr-footer"><RoundsFooter m={m} actionsClass="dr-rail-actions" scopeId="dr-comment-scope" /></div></footer>
    </aside>
  );
}

function PlainSidebar(p: DesignReviewSidebarProps) {
  const screensBox = useRef<HTMLElement>(null);
  const commentsBox = useRef<HTMLElement>(null);
  const d = p.decisions;
  const screen = p.screens[p.index];
  const shot = screen && p.shotOf(screen);
  const many = p.screens.length > 1;
  const editing = p.editor !== null;
  const commenting = !d.outcome && !d.finalPass && !d.paused;
  const sendable = commenting && p.comments.length > 0;
  const openEditor = commentOpener(p.screens, p.select, p.setEditor);
  const measure = () => {
    const top = screensBox.current?.getBoundingClientRect();
    const bottom = commentsBox.current?.getBoundingClientRect();
    return top && bottom ? { now: top.height, room: bottom.bottom - top.top - COMMENTS_MIN_PX } : null;
  };
  const sizeScreens = (px: number, room: number) => p.onScreensHeight?.(clampSize(px, SCREENS_MIN_PX, room));
  const screensStyle = commenting && p.screensHeight ? { flex: `0 1 ${p.screensHeight}px`, maxHeight: 'none' } : undefined;

  return (
    <aside className="dr-rail" aria-label="Design review">
      <header className="dr-rail-top">
        {shot && screen && <div className="dr-segments" role="group" aria-label="Screenshot appearance">
          {screen.variants.map((v) => <button key={v.label} type="button" aria-pressed={v.label === shot.label} onClick={() => p.choose(v.label)}>{v.label}</button>)}
        </div>}
        <button type="button" className="secondary-button small" onClick={p.close}>Close</button>
      </header>
      <div className="dr-rail-details">
        <span className="dr-rail-muted">Design review</span>
        <h2>{p.title}</h2>
        {p.previewHref && <a href={p.previewHref} target="_blank" rel="noreferrer">Live preview <ExternalLink /></a>}
      </div>
      <section ref={screensBox} className={`dr-rail-screens${commenting ? '' : ' alone'}`} style={screensStyle} aria-label={many ? 'Screens' : 'Screen'}>
        <h3>{many ? 'Screens' : 'Screen'}</h3>
        {p.screens.map((s, i) => {
          const thumb = p.shotOf(s);
          const inner = <>{thumb && <img src={thumb.url} alt="" />}<span>{s.name}</span>{many && i === p.index && <Check aria-hidden />}</>;
          return many
            ? <button key={s.name} type="button" className="dr-screen" aria-pressed={i === p.index} onClick={() => p.select(i)}>{inner}</button>
            : <div key={s.name} className="dr-screen">{inner}</div>;
        })}
      </section>
      {commenting && <>
        <DragDivider orientation="horizontal" label="Resize the screens and the comments" value={p.screensHeight ?? undefined} nudge={NUDGE_PX}
          onDragStart={() => { const at = measure(); return at ? (moved) => sizeScreens(at.now + moved, at.room) : null; }}
          onNudge={(by) => { const at = measure(); if (at) sizeScreens(at.now + by, at.room); }}
          onReset={() => p.onScreensHeight?.(null)} />
        <section ref={commentsBox} className="dr-rail-comments" aria-label="Comments">
          <div className="dr-rail-head">
            <h3>Comments{p.comments.length ? ` · ${p.comments.length}` : ''}</h3>
            <button type="button" className="secondary-button small" disabled={editing || d.busy}
              onClick={() => openEditor({ index: -1, screen: many && screen ? screen.name : null, body: '' })}>Add comment</button>
          </div>
          {p.comments.map((c, i) => <article key={i} className={`dr-comment${p.editor?.index === i ? ' editing' : ''}`}>
            <div className="dr-rail-head"><strong>{commentScope(c)}</strong>
              <button type="button" className="icon-button dr-comment-edit" title="Edit comment" aria-label={`Edit comment on ${commentScope(c)}`} disabled={editing || d.busy}
                onClick={() => openEditor({ index: i, screen: c.screen, body: c.body })}><Pencil aria-hidden /></button></div>
            <p>{c.body}</p>
          </article>)}
          {!p.comments.length && !editing && <p className="dr-rail-muted">No saved comments.</p>}
        </section>
      </>}
      <footer className="dr-rail-foot">
        {d.outcome ?? (p.editor && commenting ? <CommentForm screens={p.screens} comments={p.comments} setComments={p.setComments} editor={p.editor} setEditor={p.setEditor} openEditor={openEditor} scopeId="dr-comment-scope" /> : <>
          <div className="dr-rail-status" role="status">{d.status.waiting && <span className="status-dot amber" aria-hidden />}{d.status.text}</div>
          {d.paused && <p>{d.paused}</p>}
          <DecisionButtons decisions={d} comments={sendable ? p.comments : []} className="dr-rail-actions" />
        </>)}
      </footer>
    </aside>
  );
}

/** Opens the editor on a comment, showing the screen it is about: the same step from a pencil or Add, docked or full screen. */
export function commentOpener(screens: readonly ReviewScreen[], select: (index: number) => void, setEditor: (editor: CommentEditor | null) => void) {
  return (editor: CommentEditor) => {
    const at = editor.screen === null ? -1 : screens.findIndex((s) => s.name === editor.screen);
    if (at >= 0) select(at);
    setEditor(editor);
  };
}

/** The card's decisions, secondary first and the primary last: Send back with comments once there is one to send,
 *  else Looks right when a screenshot is on show, else Talk to the designer. Docked and full screen alike. */
export function DecisionButtons({ decisions: d, comments, className }: { decisions: ReviewDecisions; comments: readonly DesignComment[]; className: string }) {
  const approving = d.canApprove && !d.paused;
  const sendable = !d.finalPass && !d.paused && comments.length > 0;
  const talkFirst = sendable || (approving && d.seen);
  const talk = <button type="button" className={talkFirst ? 'secondary-button' : 'primary-button'} onClick={d.talk}><MessageSquare />{d.talkLabel}</button>;
  const tooLong = sendable ? (d.screenNames ? strayCommentsText(comments, d.screenNames) : null) ?? noteTooLongText(comments) : null;
  return (
    <>{tooLong && <p className="dr-too-long" role="alert">{tooLong}</p>}<div className={className}>
      {d.cancel && <CancelReview cancel={d.cancel} busy={d.busy} />}
      {talkFirst && talk}
      {approving && <button type="button" className={talkFirst && !sendable ? 'primary-button' : 'secondary-button'} disabled={d.busy} onClick={d.approve}><Check />{d.approvalLabel}</button>}
      {!talkFirst && talk}
      {sendable && <button type="button" className="primary-button" disabled={d.busy || tooLong !== null} onClick={() => d.sendBack(comments)}><Send />Send back with comments</button>}
    </div></>
  );
}

/**
 * Cancel design review in full screen, where there is no card shell: the same quiet underlined text button as every
 * card's Cancel (`CardCancel`), at the left of the action row. Docked, the card's shell draws it instead.
 */
export function CancelReview({ cancel, busy }: { cancel: () => void; busy: boolean }) {
  return <CardCancel label="Cancel design review" effect="Withdraws the review and tells the requesting session. A workflow waiting for design approval pauses. Nothing is approved." busy={busy} onClick={cancel} />;
}

export interface CommentFormProps {
  screens: readonly ReviewScreen[];
  comments: readonly DesignComment[];
  setComments: (comments: readonly DesignComment[]) => void;
  editor: CommentEditor;
  setEditor: (editor: CommentEditor | null) => void;
  openEditor: (editor: CommentEditor) => void;
  /** The scope select's id, different docked and full screen since both may be drawn at once. */
  scopeId: string;
  autoFocus?: boolean;
  disabled?: boolean;
}

/** The comment being written, where the decisions were: the scope (left out for one screen), the text, Cancel and Save. */
export function CommentForm(p: CommentFormProps) {
  const many = p.screens.length > 1;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!p.editor.body.trim()) return;
    p.setComments(saveComment(p.comments, p.editor));
    p.setEditor(null);
  };
  return (
    <form className="dr-comment-form" onSubmit={save}>
      <h3>{p.editor.index < 0 ? 'New comment' : 'Edit comment'}</h3>
      {many && <><label htmlFor={p.scopeId}>Comment on</label>
        <select id={p.scopeId} value={p.editor.screen ?? ''} disabled={p.disabled} onChange={(e) => p.openEditor({ ...p.editor, screen: e.target.value || null })}>
          <option value="">{WHOLE_DESIGN}</option>
          {p.screens.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
        </select></>}
      <textarea aria-label="Comment" placeholder="What should change?" autoFocus={p.autoFocus ?? true} value={p.editor.body} disabled={p.disabled}
        onChange={(e) => p.setEditor({ ...p.editor, body: e.target.value })} />
      <div className="interaction-card-actions">
        <button type="button" className="secondary-button" disabled={p.disabled} onClick={() => p.setEditor(null)}>Cancel</button>
        <button type="submit" className="primary-button" disabled={p.disabled || !p.editor.body.trim()}>Save comment</button>
      </div>
    </form>
  );
}
