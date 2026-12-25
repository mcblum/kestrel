import { DESIGN_CANCEL } from '../cardCancels.ts';
import { InteractionCard } from './InteractionCard.tsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useDockedCardRoom } from '../dockedCardRoom.ts';
import { ChevronDown, ChevronRight, ExternalLink, Image as ImageIcon, Pencil, Plus } from 'lucide-react';
import { previewWithTheme, variantShown } from '@kestrel/agent-contract/reviews';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { commentCount, commentScope, commentSummary, composeReturnNote, postedOn, readComments, readEditor, readMarks, readTyped, settledDrafts, type CommentEditor, type DesignComment, type PostedComment } from '../designComments.ts';
import { CommentForm, commentOpener, DecisionButtons, DesignLightbox, shownName, type ReviewDecisions, type ReviewScreen } from './DesignReviewFull.tsx';
import { cardShown, footerPlan, liveMarks, nextOpen, receiptText, screenCommentsTooLong, screenGroups, soloProgress, stampKept, versionKept } from '../designRounds.ts';
import { CommentBox, RoundsFooter, ScreenHistory, ScreenList, type RoundsDrawing, type RoundsModel } from './DesignRounds.tsx';
import { useStageRatio } from '../designStage.ts';
import '../styles/design-review.css';

/** `comments`: what the note was composed from, so a send-back can say which screens it is about. */
export type DesignAnswer = { kind: 'approved'; detail?: string } | { kind: 'discuss' } | { kind: 'returned'; note: string; comments?: readonly DesignComment[] };
interface Props {
  title: string;
  designer: string;
  model: string;
  tokens: number;
  screens: { name: string; variants: { label: string; url: string }[] }[];
  previewUrl?: string;
  unavailable?: string;
  /** Why the card is open again (an approval that did not reach the session to build on it). */
  notice?: string;
  paused?: boolean;
  answer?: DesignAnswer;
  submissionStatus?: string;
  onAnswer: (answer: DesignAnswer) => void;
  /** Opens the designer's session: on a review of several designs, `designId`, the designer of the screen on show. */
  openDesigner: (designId?: string) => void;
  /**
   * On a review of several designs (one review per conversation, Matt 2026-12-21), each design: the credit line follows
   * the screen on show (`CardDrawing.design`), and the screens are grouped by design.
   */
  designs?: readonly CardDesign[];
  /** The comments and open editor a card starts with when it has no `stateKey` (the preview page). */
  initialComments?: readonly DesignComment[];
  initialEditor?: CommentEditor | null;
  initialVariant?: number;
  /** The spend in words ("6,100 tokens this pass, 18,420 in all"); `tokens` when absent. */
  spend?: string;
  /** How many times it was sent back, on a paused card; twice when absent. */
  passes?: number;
  /** False on a card that could show nothing: no Looks right (shared/design-review.ts, `designButtons`). */
  canApprove?: boolean;
  /**
   * False while Looks right must wait (a design of the review has nothing to show here): each screen's decision, the
   * comments and Send back stay available.
   */
  canLooksRight?: boolean;
  finalPass?: boolean;
  /** The x at the top right of an open card: puts it away unanswered and does nothing else (Matt, 2026-12-06). */
  onClose?: () => void;
  /** Cancel design review: calls the review off, so the card is withdrawn and holds nothing back. */
  onCancel?: () => void;
  /** Names this card, so the screen and appearance picked on it are kept across navigation and reloads. */
  stateKey?: string;
  /**
   * The review the screen and version are picked in (an open card's draft id, which a renewal keeps and an answer ends):
   * a choice holds across renewals while the person works, and the pass after an answer opens on what changed
   * (designRounds.ts `cardShown`).
   */
  reviewId?: string;
  /** The screen picked and full screen open, as a card without `stateKey` starts (the preview page and tests). */
  initialScreen?: string;
  initialLarge?: boolean;
  /**
   * Only the full-screen review, over whatever page this is drawn on, with no docked card behind it (a post of the
   * feed). Everything done in it is the card's own state; only its being open is the page's, so opening it here never
   * opens it in the conversation too.
   */
  overlay?: { close: () => void };
  /** Says in the full-screen review why an answer given there was not taken: the page's own line is behind it. */
  refusal?: ReactNode;
  /** The appearance shown until one is picked on the card (Settings → Workflow → Design review). */
  first?: 'light' | 'dark';
  /**
   * Each screen as a drawing with its history (design/design-review-rounds): given, the card is reviewed screen by screen,
   * each approved on its own (`onScreen`) or given its own note before the batch is sent back.
   */
  drawings?: readonly CardDrawing[];
  /** A screen approved or reopened; `comments`, when given, are what it keeps from then on (design-review.ts `ScreenDecision`). */
  /** Resolves true once the server took the decision; false when it was refused or could not be sent. */
  onScreen?: (key: string, decision: 'approve' | 'reopen', comments?: readonly string[]) => Promise<boolean> | void;
}

/** One design of a review of several: who drew it. */
export interface CardDesign {
  id: string;
  title: string;
  designer: string;
  model: string;
  tokens: number;
  spend?: string;
  /** Its own live preview, when it has one: the card links the one of the design on show. */
  previewUrl?: string;
  /** The widget it drew in its conversation, when that is its live preview: the card opens its designer's session for it. */
  widget?: string;
}

/** A drawing as the card is given it: its versions' pictures by appearance. */
export interface CardDrawing {
  key: string;
  name: string;
  state: RoundsDrawing['state'];
  approved?: number;
  versions: { pass: number; variants: { label: string; url: string }[]; unavailable?: string; sent?: string; whole?: string; reply?: string }[];
  /** The comments the card holds for it: given with its approval, kept through Reopen. */
  comments?: readonly string[];
  /** Asked to be revised in the send-back that answered the card. */
  sentBack?: boolean;
  /** Its name as shown; `name` is its identity (the drawing's key). */
  label?: string;
  /** On a review of several designs, the designer whose drawing it is (`CardDesign.id`). */
  design?: string;
}

/** A choice made on the card: kept for the account when the card is named, the card's own otherwise (the preview page). */
function useKept(key: string | undefined, initial: string) {
  const [local, setLocal] = useState(initial);
  const stored = useCardSetting(key ?? 'design-review.unnamed', initial);
  return [key ? stored : local, (value: string) => (key ? saveCardSetting(key, value) : setLocal(value))] as const;
}

export function DesignReviewCard(p: Props) {
  const docked = useRef<HTMLDivElement>(null);
  // The screen picked, by its name and stamped with the card it was picked on (designRounds.ts `stampKept`), so a renewed
  // card that adds or drops drawings keeps the same one on show, and a newer pass's card opens on what changed.
  const [keptRaw, keepRaw] = useKept(p.stateKey && `${p.stateKey}.screen`, stampKept(p.reviewId, p.initialScreen ?? ''));
  const keepScreen = (name: string) => keepRaw(stampKept(p.reviewId, name));
  const [chosen, choose] = useKept(p.stateKey && `${p.stateKey}.appearance`, p.screens[0]?.variants[p.initialVariant ?? -1]?.label ?? '');
  // Full screen is kept with the card's other choices, so a newer pass of the design arriving while it is open keeps it open.
  const [largeKept, keepLarge] = useKept(p.stateKey && `${p.stateKey}.large`, p.initialLarge ? '1' : '');
  const large = p.overlay ? true : largeKept === '1';
  const enlarge = (open: boolean) => (p.overlay ? !open && p.overlay.close() : keepLarge(open ? '1' : ''));
  // The comments and the one being written: a typed draft of this card's, one copy read and written docked and in full
  // screen alike, kept across switching between them, navigation and reloads.
  const [savedComments, keepComments] = useKept(p.stateKey && `${p.stateKey}.comments`, JSON.stringify(p.initialComments ?? []));
  const [savedEditor, keepEditor] = useKept(p.stateKey && `${p.stateKey}.commentEditor`, p.initialEditor ? JSON.stringify(p.initialEditor) : '');
  const [listOpen, openList] = useKept(p.stateKey && `${p.stateKey}.commentsOpen`, '');
  // Screen by screen: the text in each screen's box not posted yet, and the screens asked to be revised (designComments.ts).
  const [savedTyped, keepTyped] = useKept(p.stateKey && `${p.stateKey}.typed`, '');
  const [savedMarks, keepMarks] = useKept(p.stateKey && `${p.stateKey}.revise`, '');
  // The box as it is now, for an answer that comes back later (`clearTyped`).
  const typedNow = useRef(savedTyped);
  typedNow.current = savedTyped;
  const comments = readComments(savedComments);
  const editor = readEditor(savedEditor);
  // Once the card is answered its draft has gone with the answer (or is no longer wanted).
  const answered = !!p.answer;
  useEffect(() => {
    if (answered && (savedComments !== '[]' || savedEditor || savedTyped || savedMarks)) { keepComments('[]'); keepEditor(''); keepTyped(''); keepMarks(''); }
  }, [answered, savedComments, savedEditor, savedTyped, savedMarks]); // eslint-disable-line react-hooks/exhaustive-deps
  // A comment the card now holds on its screen (approved with it, in this window, another or on a phone) is no longer the
  // draft's: let go from the card as every window sees it, never from the reply to the request that put it there.
  const settled = answered || !p.drawings ? null : settledDrafts(comments, p.drawings);
  useEffect(() => {
    if (settled && settled.length !== comments.length) keepComments(JSON.stringify(settled));
  }, [settled?.length, comments.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [versionRaw, keepVersionRaw] = useKept(p.stateKey && `${p.stateKey}.version`, '');
  // The screen and version on show, docked and in full screen alike (designRounds.ts `cardShown`).
  const names = p.screens.map((s) => s.name);
  const shown = cardShown({ names, drawings: p.drawings ?? [], keptScreen: keptRaw, keptVersion: versionRaw, ...(p.reviewId ? { card: p.reviewId } : {}) });
  const index = shown.index;
  const select = (i: string) => keepScreen(p.screens[Number(i)]?.name ?? '');
  const screen = p.screens[index];
  const image = screen && variantShown(screen.variants, chosen || null, p.first ?? 'light');
  const ratio = useStageRatio(p.screens.flatMap((s) => s.variants.map((v) => v.url)));
  const previewUrl = previewOf(p, screen?.name);
  const preview = previewUrl && <a href={previewWithTheme(previewUrl, image?.label)} target="_blank" rel="noreferrer">Live preview <ExternalLink/></a>;
  const controls = screen && image && <>
    {p.screens.length > 1 ? <div className="dr-segments" role="group" aria-label="Screenshot">
      {p.screens.map((s,i)=><button key={s.name} type="button" aria-pressed={index===i} onClick={()=>select(String(i))}>{shownName(s)}</button>)}
    </div> : shownName(screen)}
    <div className="dr-segments" role="group" aria-label="Screenshot appearance">
      {screen.variants.map(v=><button key={v.label} type="button" aria-pressed={v===image} onClick={()=>choose(v.label)}>{v.label}</button>)}
    </div>
  </>;
  const approvalLabel = p.finalPass ? 'Looks good' : 'Looks right';
  const keepVersion = (v: number | null) => keepVersionRaw(versionKept(p.reviewId, names[index] ?? '', v));
  const roundsOn = !!p.drawings?.length && !p.finalPass && !p.paused;
  // Drawn screen by screen, the card is RoundsCard's, which keeps its own room.
  useDockedCardRoom(docked, roundsOn);
  // On a review of several designs, the screen on show says whose design it is: the credit and Talk follow it.
  const design = designOf(p, screen?.name);
  const talk = () => { if (!p.answer && !p.finalPass) p.onAnswer({kind:'discuss'}); p.openDesigner(design?.id); };
  const cancel = !p.answer && p.onCancel ? p.onCancel : undefined;
  const outcome = p.answer && <Outcome answer={p.answer} approvalLabel={approvalLabel} />;
  const decisions: ReviewDecisions = {
    approvalLabel,
    talkLabel: p.finalPass ? 'Chat with designer' : 'Talk to the designer',
    ...(outcome ? { outcome } : {}),
    status: { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus },
    ...(p.paused ? { paused: pausedText(p.passes) } : {}),
    canApprove: p.canApprove !== false && p.canLooksRight !== false,
    screenNames: p.screens.map((s) => s.name),
    seen: !!image,
    finalPass: !!p.finalPass,
    busy: !!p.submissionStatus,
    approve: () => p.onAnswer({ kind: 'approved' }),
    talk,
    sendBack: (list: readonly DesignComment[]) => p.onAnswer({ kind: 'returned', note: composeReturnNote(list), comments: list }),
    ...(cancel ? { cancel } : {}),
  };
  const setComments = (list: readonly DesignComment[]) => keepComments(JSON.stringify(list));
  const setEditor = (e: CommentEditor | null) => keepEditor(e ? JSON.stringify(e) : '');
  const openEditor = commentOpener(p.screens, (i) => select(String(i)), setEditor);
  const commenting = !p.answer && !p.finalPass && !p.paused;
  const busy = !!p.submissionStatus;
  const roundsOutcome = p.answer && <RoundsOutcome answer={p.answer} approvalLabel={approvalLabel} drawings={p.drawings ?? []} />;
  const m: RoundsModel | null = roundsOn ? roundsModel({
    p, screen, chosen, comments: settled ?? comments, setComments, busy, approvalLabel, talk, cancel, outcome: roundsOutcome,
    typed: readTyped(savedTyped), setTyped: (t) => keepTyped(Object.keys(t).length ? JSON.stringify(t) : ''),
    clearTyped: (name, was) => {
      const { [name]: now, ...rest } = readTyped(typedNow.current);
      if (now === was) keepTyped(Object.keys(rest).length ? JSON.stringify(rest) : '');
    },
    marks: readMarks(savedMarks), setMarks: (k) => keepMarks(k.length ? JSON.stringify(k) : ''),
    shownPass: shown.pass, keepVersion,
    selectName: (name) => { keepScreen(name); keepVersion(null); },
  }) : null;
  if (m && screen) return <RoundsCard p={p} m={m} index={index} select={(i) => { keepScreen(p.screens[i]?.name ?? ''); keepVersion(null); }} chosen={chosen} choose={choose}
    large={large} enlarge={enlarge} ratio={ratio} decisions={decisions} />;
  // With no picture there is nothing to enlarge on a docked card; drawn alone, the review says why and is still answered.
  const lightbox = large && ((screen && image) || p.overlay) && <DesignLightbox title={p.title} screens={p.screens} index={index} select={(i)=>select(String(i))}
      shotOf={(s)=>variantShown(s.variants, image?.label ?? null, p.first ?? 'light')} choose={choose}
      previewHref={previewUrl && previewWithTheme(previewUrl, image?.label ?? p.first)}
      {...(p.stateKey ? { zoomKey: `${p.stateKey}.zoom` } : {})}
      {...(image ? {} : { missing: p.unavailable ?? '' })}
      {...lightboxNotes(p, image?.label)}
      comments={comments} setComments={setComments} editor={editor} setEditor={setEditor}
      decisions={decisions} close={()=>enlarge(false)}/>;
  if (p.overlay) return lightbox;
  // Docked, Cancel design review is the shell's one Cancel at the footer's bottom left, and the red × the same.
  const { cancel: _inShell, ...dockedDecisions } = decisions;
  return <InteractionCard cardRef={docked} compact="wrap" title={p.title} icon={<ImageIcon />} className="design-review" label={<span className="dr-kicker"><ImageIcon/>Design review</span>} busy={busy} foldKey="design-review"
    status={p.answer ? { text: p.answer.kind === 'approved' ? approvalLabel : p.answer.kind === 'returned' ? 'Sent back' : 'Talking it through' } : { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus }}
    acknowledge={!!p.answer} {...cancelShell(cancel, p.answer ? undefined : p.onClose)}
      footer={<div className="dr-footer">
        {outcome ? outcome : <>
          {p.paused && <p>{pausedText(p.passes)}</p>}
          {p.notice && <p className="dr-too-long" role="alert">{p.notice}</p>}
          {editor && commenting
            ? <CommentForm screens={p.screens} comments={comments} setComments={setComments} editor={editor} setEditor={setEditor} openEditor={openEditor}
                scopeId="dr-docked-comment-scope" autoFocus={!large} disabled={busy} />
            : <DecisionButtons decisions={dockedDecisions} comments={commenting ? comments : []} className="dr-actions interaction-card-actions" />}
        </>}{p.submissionStatus && <span role="status">{p.submissionStatus}</span>}
      </div>}>
    <Credit {...credit(p, design)} />
    {screen && image && <figure><button type="button" className="dr-shot" title="View full screen" style={ratio ? { aspectRatio: `1 / ${ratio}` } : undefined} onClick={()=>enlarge(true)}><img src={image.url} alt={shownName(screen) + ' in ' + image.label}/></button>
      <figcaption>{controls}{preview}</figcaption></figure>}
    {lightbox}
    {commenting && <CommentsRow screens={p.screens} screen={screen} comments={comments} editor={editor} busy={busy}
      open={listOpen === '1'} setOpen={(open) => openList(open ? '1' : '')} openEditor={openEditor} />}
    {!image && <div className="dr-missing"><strong className="interaction-outcome">No screenshot available</strong><p>{p.unavailable}</p>
      {/* A review of several designs links each design's own preview, never only the first's. */}
      {(p.designs?.length ?? 0) > 1
        ? <PreviewsWithoutScreens p={p} label={p.first} />
        : p.previewUrl && <a href={previewWithTheme(p.previewUrl, p.first)}>Open live preview</a>}</div>}
    {image && <PreviewsWithoutScreens p={p} label={image.label} />}

  </InteractionCard>;
}

/** The design of a screen on a review of several designs; undefined on a card of one design. */
export function designOf(p: Pick<Props, 'designs' | 'drawings'>, screenName: string | undefined): CardDesign | undefined {
  if (!p.designs || p.designs.length < 2) return undefined;
  const id = p.drawings?.find((d) => d.name === screenName)?.design;
  return p.designs.find((d) => d.id === id);
}

/**
 * The live preview to link for the screen on show: on a review of several designs, its design's own (never another
 * design's), else the card's.
 */
export function previewOf(p: Pick<Props, 'designs' | 'drawings' | 'previewUrl'>, screenName: string | undefined): string | undefined {
  return p.designs && p.designs.length > 1 ? designOf(p, screenName)?.previewUrl : p.previewUrl;
}

/** On a review of several designs, those with a live preview and no screen on the card: each linked on its own. */
function PreviewsWithoutScreens({ p, label }: { p: Pick<Props, 'designs' | 'drawings' | 'openDesigner'>; label: string | undefined }) {
  // The one visibility rule (`shows`): a design is seen by a screenshot or a live preview, a browser address or a widget
  // drawn in its conversation. One with no screen on the card gets its own way to it: the address, or Open, which opens
  // its designer's session where the widget is drawn (as Talk to the designer does for that design).
  const only = (p.designs ?? []).filter((d) => (d.previewUrl || d.widget) && !p.drawings?.some((x) => x.design === d.id));
  if ((p.designs?.length ?? 0) < 2 || only.length === 0) return null;
  return <p className="dr-rail-muted">{only.map((d, i) => <span key={d.id}>{i > 0 ? ' · ' : ''}{d.previewUrl
    ? <a href={previewWithTheme(d.previewUrl, label)} target="_blank" rel="noreferrer">Live preview of {d.title} <ExternalLink/></a>
    : <button type="button" className="link-button" title={`Open the designer’s conversation, where it drew “${d.widget}”`} onClick={() => p.openDesigner(d.id)}>Open {d.title}</button>}</span>)}</p>;
}

/** What the full-screen review says besides the drawing: why it is open again, why an answer was not taken, and the designs with no screen. */
const lightboxNotes = (p: Props, label: string | undefined) => ({
  ...(!p.answer && p.notice ? { notice: p.notice } : {}),
  ...(p.refusal ? { refusal: p.refusal } : {}),
  otherPreviews: <PreviewsWithoutScreens p={p} label={label} />,
});

/** The credit line: who drew the screen on show, its model and spend. */
function credit(p: Pick<Props, 'designer' | 'model' | 'spend' | 'tokens'>, design: CardDesign | undefined) {
  const who = design ?? p;
  return { designer: who.designer, model: who.model, spend: who.spend ?? `${who.tokens.toLocaleString()} tokens` };
}

/** Under the screenshot: how many comments and the screens they are on, the list when unfolded, and Add a comment. */
function CommentsRow(p: { screens: readonly ReviewScreen[]; screen: ReviewScreen | undefined; comments: readonly DesignComment[]; editor: CommentEditor | null;
  busy: boolean; open: boolean; setOpen: (open: boolean) => void; openEditor: (editor: CommentEditor) => void }) {
  const locked = !!p.editor || p.busy;
  const shown = p.open && p.comments.length > 0;
  return <section className="dr-notes" aria-label="Comments">
    <div className="dr-notes-row">
      {p.comments.length
        ? <button type="button" className="dr-notes-toggle" aria-expanded={shown} onClick={() => p.setOpen(!shown)}>
            {shown ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}<strong>{commentCount(p.comments)}</strong><span>{commentSummary(p.comments)}</span>
          </button>
        : <span className="dr-notes-empty">No comments yet</span>}
      <button type="button" className="secondary-button" disabled={locked}
        onClick={() => p.openEditor({ index: -1, screen: p.screens.length > 1 && p.screen ? p.screen.name : null, ...(p.screens.length > 1 && p.screen ? { label: shownName(p.screen) } : {}), body: '' })}><Plus />Add a comment</button>
    </div>
    {shown && <div className="dr-notes-list">{p.comments.map((c, i) => <article key={i} className={`dr-comment${p.editor?.index === i ? ' editing' : ''}`}>
      <div><strong>{commentScope(c)}</strong><p>{c.body}</p></div>
      <button type="button" className="icon-button dr-comment-edit" title="Edit comment" aria-label={`Edit comment on ${commentScope(c)}`} disabled={locked}
        onClick={() => { p.openEditor({ index: i, screen: c.screen, body: c.body }); p.setOpen(false); }}><Pencil aria-hidden /></button>
    </article>)}</div>}
  </section>;
}

function Credit({ designer, model, spend, progress }: { designer: string; model: string; spend: string; progress?: string }) {
  return <div className="dr-credit interaction-context">Drawn by {designer} <span>· {model}</span><span className="dr-cost">{spend}{progress ? ` · ${progress}` : ''}</span></div>;
}

function pausedText(passes: number | undefined): string {
  return `You’ve sent this back ${passes === undefined || passes === 2 ? 'twice' : passes === 1 ? 'once' : `${passes} times`}. Further passes are paused until you talk it through.`;
}

/**
 * What a card reviewed screen by screen was answered with (design/review-comments/revision, the receipt): every screen
 * approved, how many and the comments that went with them; or the screens sent back for revision.
 */
function RoundsOutcome({ answer, approvalLabel, drawings }: { answer: DesignAnswer; approvalLabel: string; drawings: readonly CardDrawing[] }) {
  if (answer.kind === 'approved') {
    const count = drawings.reduce((n, d) => n + (d.comments?.length ?? 0), 0);
    return <div className="dr-outcome" role="status">
      <b>{drawings.length > 1 ? 'All screens approved' : approvalLabel}</b>
      <p>{receiptText(drawings.length, count)}</p>
      {answer.detail && answer.detail !== approvalLabel && <p>{answer.detail}</p>}
    </div>;
  }
  if (answer.kind === 'returned') {
    const names = drawings.filter((d) => d.sentBack).map((d) => d.label ?? d.name);
    return <div className="dr-outcome" role="status"><b>Sent back for revision</b>{names.length > 0 && <p>{names.join(', ')}</p>}</div>;
  }
  return <div className="dr-outcome"><b>Opened the designer’s conversation</b></div>;
}

/** What the card was answered with: the same words docked and in full screen. */
function Outcome({ answer, approvalLabel }: { answer: DesignAnswer; approvalLabel: string }) {
  return <div className="dr-outcome">
    <b>{answer.kind === 'approved' ? answer.detail ?? approvalLabel : answer.kind === 'returned' ? 'Sent back with your note' : 'Opened the designer’s conversation'}</b>
    {answer.kind === 'returned' && <blockquote>{answer.note}</blockquote>}
  </div>;
}

/**
 * The docked card's red × and its one Cancel (design/card-cancel/): while the review can be called off, both cancel it
 * at its owner (`DESIGN_ANSWER.cancel`: withdrawn, holds no Build, the starter told, a workflow stage paused), so the
 * card is not raised again for this work. Where it cannot be (answered, or the preview page) the × only closes it.
 */
function cancelShell(cancel: (() => void) | undefined, close: (() => void) | undefined) {
  return cancel
    ? { cancel: DESIGN_CANCEL, onExit: cancel }
    : { exitLabel: 'Close design review', onExit: close };
}

export interface RoundsInput {
  p: Props;
  screen: ReviewScreen | undefined;
  chosen: string;
  /** The person's draft comments, those the card now holds let go. */
  comments: readonly DesignComment[];
  setComments: (list: readonly DesignComment[]) => void;
  typed: Record<string, string>;
  setTyped: (typed: Record<string, string>) => void;
  /** Empties a screen's box once what was posted from it is saved, unless the person has typed on since. */
  clearTyped: (name: string, was: string) => void;
  marks: readonly string[];
  setMarks: (keys: readonly string[]) => void;
  busy: boolean;
  approvalLabel: string;
  talk: () => void;
  cancel: (() => void) | undefined;
  outcome: ReactNode;
  /** The version on show (`cardShown`). */
  shownPass: number | undefined;
  keepVersion: (v: number | null) => void;
  selectName: (name: string) => void;
}

/** One model for the docked card and the full-screen review: the screen, the version, its comments and the decisions on offer. */
export function roundsModel(r: RoundsInput): RoundsModel {
  const { p } = r;
  const first = p.first ?? 'light';
  const drawings: RoundsDrawing[] = (p.drawings ?? []).map((d) => ({
    key: d.key, name: d.name, ...(d.label ? { label: d.label } : {}), state: d.state, ...(d.approved ? { approved: d.approved } : {}), ...(d.comments?.length ? { comments: [...d.comments] } : {}),
    versions: d.versions.map((v, i) => ({
      pass: v.pass, label: `Version ${i + 1}`, url: variantShown(v.variants, r.chosen || null, first)?.url ?? '',
      ...(v.unavailable ? { unavailable: v.unavailable } : {}), ...(v.sent ? { sent: v.sent } : {}), ...(v.whole ? { whole: v.whole } : {}), ...(v.reply ? { reply: v.reply } : {}),
    })),
    thumb: variantShown(d.versions.at(-1)?.variants ?? [], r.chosen || null, first)?.url ?? '',
    ...((p.designs?.length ?? 0) > 1 && d.design ? { design: p.designs!.find((x) => x.id === d.design)?.title ?? '', designId: d.design } : {}),
  }));
  const current = drawings.find((d) => d.name === r.screen?.name) ?? drawings[0];
  const version = current?.versions.find((v) => v.pass === r.shownPass) ?? current?.versions.at(-1);
  const latest = !current || version === current.versions.at(-1);
  const { open, approved } = screenGroups(drawings);
  const deciding = !p.answer && p.canApprove !== false;
  const marked = liveMarks(drawings, r.marks);
  const posted = current ? postedOn(current.name, current.comments, r.comments) : [];
  const bodies = posted.map((c) => c.body);
  const typed = current ? r.typed[current.name] ?? '' : '';
  const names = new Set(drawings.map((d) => d.name));
  const typedElsewhere = Object.keys(r.typed).find((name) => name !== current?.name && names.has(name) && r.typed[name]!.trim()) ?? null;
  const plan = footerPlan({ drawings, current, earlier: !latest, commented: posted.length > 0, marked });
  const setTyped = (text: string) => {
    if (!current) return;
    const { [current.name]: _was, ...rest } = r.typed;
    r.setTyped(text ? { ...rest, [current.name]: text } : rest);
  };
  const go = (key: string | undefined) => {
    const d = drawings.find((x) => x.key === key);
    if (!d) return;
    if (d.key === current?.key) r.keepVersion(null);
    else r.selectName(d.name);
  };
  return {
    drawings, current, version, latest, open, approved,
    select: r.selectName,
    showVersion: (v) => r.keepVersion(v),
    posted,
    removePosted: (c: PostedComment) => {
      if (c.on === 'draft') { r.setComments(r.comments.filter((_, i) => i !== c.index)); return; }
      if (!current) return;
      // A comment the card holds is removed on the card: what an approved screen goes with, or what a reopened one kept.
      p.onScreen?.(current.key, current.state === 'approved' ? 'approve' : 'reopen', (current.comments ?? []).filter((_, i) => i !== c.index));
    },
    wholeDrafts: r.comments.filter((c) => c.screen === null),
    typed, setTyped,
    post: () => {
      const body = typed.trim();
      if (!current || !body) return;
      // On an approved screen the comment goes with its approval at once, and the box keeps the text until the server
      // takes it (a refusal, a 21st comment say, leaves it to be fixed); on an open one it is the person's draft.
      if (current.state === 'approved') {
        const name = current.name;
        const was = typed;
        void Promise.resolve(p.onScreen?.(current.key, 'approve', [...bodies, body])).then((saved) => { if (saved) r.clearTyped(name, was); });
        return;
      }
      r.setComments([...r.comments, { screen: current.name, ...(current.label ? { label: current.label } : {}), body, ...(current.versions.at(-1) ? { version: current.versions.at(-1)!.pass } : {}) }]);
      setTyped('');
    },
    typedElsewhere,
    marked,
    plan,
    tooLong: current ? screenCommentsTooLong(current.label ?? current.name, bodies) : null,
    deciding, busy: r.busy,
    approveScreen: () => {
      if (!current) return;
      p.onScreen?.(current.key, 'approve', bodies.length ? bodies : undefined);
      if (r.marks.includes(current.key)) r.setMarks(r.marks.filter((k) => k !== current.key));
    },
    reopenScreen: () => { if (current) p.onScreen?.(current.key, 'reopen'); },
    askRevision: () => { if (current && !r.marks.includes(current.key)) r.setMarks([...r.marks, current.key]); },
    undoRevision: () => { if (current) r.setMarks(r.marks.filter((k) => k !== current.key)); },
    nextOpen: () => go(plan.next?.key ?? (current ? nextOpen(drawings, current.key, marked)?.key : undefined)),
    sendBack: () => {
      // The screens asked to be revised, each with its comments as its note; the rest are approved (decisionsText).
      const list: DesignComment[] = [
        ...r.comments.filter((c) => c.screen === null),
        ...drawings.filter((d) => marked.includes(d.key)).flatMap((d) => postedOn(d.name, d.comments, r.comments).map((c) => ({ screen: d.name, ...(d.label ? { label: d.label } : {}), body: c.body }))),
      ];
      p.onAnswer({ kind: 'returned', note: composeReturnNote(list), comments: list });
    },
    looksRight: () => p.onAnswer({ kind: 'approved' }),
    talk: r.talk,
    talkLabel: 'Talk to the designer',
    ...(r.cancel ? { cancel: r.cancel } : {}),
    approvalLabel: r.approvalLabel,
    canApprove: p.canApprove !== false && p.canLooksRight !== false,
    screens: p.screens,
    ...(r.outcome ? { outcome: r.outcome } : {}),
  };
}

/**
 * The docked card reviewed screen by screen: the screenshot with the list of every screen beside it (above it on a narrow
 * card; none on a card of one screen, whose credit line says where it stands), its name, version and appearance under
 * it, then its history and the decisions (design/review-screens, Matt's "Looks right", 2026-12-21).
 */
function RoundsCard({ p, m, index, select, chosen, choose, large, enlarge, ratio, decisions }: { p: Props; m: RoundsModel; index: number; select: (i: number) => void; chosen: string; choose: (label: string) => void;
  large: boolean; enlarge: (open: boolean) => void; ratio: number | null; decisions: ReviewDecisions }) {
  const docked = useRef<HTMLDivElement>(null);
  useDockedCardRoom(docked);
  const screen = p.screens[index]!;
  const first = p.first ?? 'light';
  const versionVariants = p.drawings?.find((d) => d.key === m.current?.key)?.versions.find((v) => v.pass === m.version?.pass)?.variants ?? screen.variants;
  const image = variantShown(versionVariants, chosen || null, first);
  const appearance = <div className="dr-segments" role="group" aria-label="Screenshot appearance">
    {(versionVariants.length ? versionVariants : screen.variants).map((v) => <button key={v.label} type="button" aria-pressed={v.label === image?.label} onClick={() => choose(v.label)}>{v.label}</button>)}
  </div>;
  const busy = !!p.submissionStatus;
  const approvalLabel = decisions.approvalLabel;
  const { cancel, ...dockedRounds } = m;
  const single = m.drawings.length <= 1;
  const lightbox = large && <DesignLightbox title={p.title} screens={p.screens} index={index} select={select}
      shotOf={(s) => (s.name === screen.name ? image : variantShown(s.variants, image?.label ?? null, first))} choose={choose}
      previewHref={previewOf(p, screen.name) && previewWithTheme(previewOf(p, screen.name)!, image?.label)}
      {...(p.stateKey ? { zoomKey: `${p.stateKey}.zoom` } : {})}
      {...(!image && m.version?.unavailable ? { missing: m.version.unavailable } : {})}
      {...lightboxNotes(p, image?.label)}
      caption={`${shownName(screen)} · ${m.version?.label ?? ''}`} rounds={m}
      // Screen by screen, the sidebar reads the comments from `rounds`; the plain sidebar's list and editor are not drawn.
      comments={[]} setComments={() => {}} editor={null} setEditor={() => {}}
      decisions={decisions} close={() => enlarge(false)} />;
  if (p.overlay) return lightbox;
  return <InteractionCard cardRef={docked} compact="wrap" title={p.title} icon={<ImageIcon />} className="design-review dr-rounds" label={<span className="dr-kicker"><ImageIcon/>Design review</span>} busy={busy} foldKey="design-review"
    status={p.answer ? { text: p.answer.kind === 'approved' ? approvalLabel : p.answer.kind === 'returned' ? 'Sent back' : 'Talking it through' } : { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus }}
    acknowledge={!!p.answer} {...cancelShell(p.answer ? undefined : cancel, p.answer ? undefined : p.onClose)}
    footerLead={!p.answer && m.deciding && m.latest ? <CommentBox m={m} /> : undefined}
    footer={<div className="dr-footer">
      {!p.answer && p.notice && <p className="dr-too-long" role="alert">{p.notice}</p>}
      <RoundsFooter m={dockedRounds} actionsClass="dr-actions interaction-card-actions" />
      {p.submissionStatus && <span role="status">{p.submissionStatus}</span>}
    </div>}>
    <Credit {...credit(p, designOf(p, screen.name))} progress={single ? soloProgress(m.current, m.marked) : undefined} />
    <div className={single ? 'dr-pair alone' : 'dr-pair'}>
    <figure>
      {image?.url
        ? <button type="button" className="dr-shot" title="View full screen" style={ratio ? { aspectRatio: `1 / ${ratio}` } : undefined} onClick={() => enlarge(true)}><img src={image.url} alt={`${shownName(screen)} in ${image.label}`} /></button>
        : <div className="dr-missing">{m.version?.unavailable ?? ''}</div>}
      <figcaption>{m.current && <strong>{m.current.label ?? m.current.name}</strong>}{m.version?.label && <span>{m.version.label}</span>}{appearance}
        {previewOf(p, screen.name) && <a href={previewWithTheme(previewOf(p, screen.name)!, image?.label)} target="_blank" rel="noreferrer">Live preview <ExternalLink/></a>}</figcaption>
    </figure>
    <PreviewsWithoutScreens p={p} label={image?.label} />
    {!single && <section className="dr-pair-list" aria-label="Screens"><ScreenList m={m} /></section>}
    </div>
    <ScreenHistory m={m} />
    {lightbox}
  </InteractionCard>;
}

