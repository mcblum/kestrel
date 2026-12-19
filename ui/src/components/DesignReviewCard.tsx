import { InteractionCard } from './InteractionCard.tsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useDockedCardRoom } from '../dockedCardRoom.ts';
import { ChevronDown, ChevronRight, ExternalLink, Image as ImageIcon, Pencil, Plus } from 'lucide-react';
import { previewWithTheme, variantShown } from '@kestrel/agent-contract/shared/design-review';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { commentCount, commentScope, commentSummary, composeReturnNote, readComments, readEditor, type CommentEditor, type DesignComment } from '../designComments.ts';
import { CommentForm, commentOpener, DecisionButtons, DesignLightbox, type ReviewDecisions, type ReviewScreen } from './DesignReviewFull.tsx';
import { nextOpen, primaryAction, progressText, screenGroups, versionShown } from '../designRounds.ts';
import { RoundsFooter, ScreenHistory, ScreenPicker, type RoundsDrawing, type RoundsModel } from './DesignRounds.tsx';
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
  openDesigner: () => void;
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
  finalPass?: boolean;
  /** The x at the top right of an open card: puts it away unanswered and does nothing else (Matt, 2026-12-06). */
  onClose?: () => void;
  /** Cancel design review: calls the review off, so the card is withdrawn and holds nothing back. */
  onCancel?: () => void;
  /** Names this card, so the screen and appearance picked on it are kept across navigation and reloads. */
  stateKey?: string;
  /** The appearance shown until one is picked on the card (Settings → Workflow → Design review). */
  first?: 'light' | 'dark';
  /**
   * Each screen as a drawing with its history (design/design-review-rounds): given, the card is reviewed screen by screen,
   * each approved on its own (`onScreen`) or given its own note before the batch is sent back.
   */
  drawings?: readonly CardDrawing[];
  onScreen?: (key: string, decision: 'approve' | 'reopen') => void;
}

/** A drawing as the card is given it: its versions' pictures by appearance. */
export interface CardDrawing {
  key: string;
  name: string;
  state: RoundsDrawing['state'];
  approved?: number;
  versions: { pass: number; variants: { label: string; url: string }[]; unavailable?: string; sent?: string; whole?: string; reply?: string }[];
}

/** A choice made on the card: kept for the account when the card is named, the card's own otherwise (the preview page). */
function useKept(key: string | undefined, initial: string) {
  const [local, setLocal] = useState(initial);
  const stored = useCardSetting(key ?? 'design-review.unnamed', initial);
  return [key ? stored : local, (value: string) => (key ? saveCardSetting(key, value) : setLocal(value))] as const;
}

export function DesignReviewCard(p: Props) {
  const docked = useRef<HTMLDivElement>(null);
  // The screen picked, by its name, so a renewed card that adds or drops drawings keeps the same one on show (a number is a
  // choice kept before, by place).
  const [kept, keepScreen] = useKept(p.stateKey && `${p.stateKey}.screen`, '');
  const [chosen, choose] = useKept(p.stateKey && `${p.stateKey}.appearance`, p.screens[0]?.variants[p.initialVariant ?? -1]?.label ?? '');
  // Full screen is kept with the card's other choices, so a newer pass of the design arriving while it is open keeps it open.
  const [largeKept, keepLarge] = useKept(p.stateKey && `${p.stateKey}.large`, '');
  const large = largeKept === '1';
  const enlarge = (open: boolean) => keepLarge(open ? '1' : '');
  // The comments and the one being written: a typed draft of this card's, one copy read and written docked and in full
  // screen alike, kept across switching between them, navigation and reloads.
  const [savedComments, keepComments] = useKept(p.stateKey && `${p.stateKey}.comments`, JSON.stringify(p.initialComments ?? []));
  const [savedEditor, keepEditor] = useKept(p.stateKey && `${p.stateKey}.commentEditor`, p.initialEditor ? JSON.stringify(p.initialEditor) : '');
  const [listOpen, openList] = useKept(p.stateKey && `${p.stateKey}.commentsOpen`, '');
  const comments = readComments(savedComments);
  const editor = readEditor(savedEditor);
  // Once the card is answered its draft has gone with the answer (or is no longer wanted).
  const answered = !!p.answer;
  useEffect(() => {
    if (answered && (savedComments !== '[]' || savedEditor)) { keepComments('[]'); keepEditor(''); }
  }, [answered, savedComments, savedEditor]); // eslint-disable-line react-hooks/exhaustive-deps
  const named = p.screens.findIndex((s) => s.name === kept);
  const index = named >= 0 ? named : /^\d+$/.test(kept) && p.screens[Number(kept)] ? Number(kept) : 0;
  const select = (i: string) => keepScreen(p.screens[Number(i)]?.name ?? '');
  const screen = p.screens[index];
  const image = screen && variantShown(screen.variants, chosen || null, p.first ?? 'light');
  const ratio = useStageRatio(p.screens.flatMap((s) => s.variants.map((v) => v.url)));
  const preview = p.previewUrl && <a href={previewWithTheme(p.previewUrl, image?.label)} target="_blank" rel="noreferrer">Live preview <ExternalLink/></a>;
  const controls = screen && image && <>
    {p.screens.length > 1 ? <div className="dr-segments" role="group" aria-label="Screenshot">
      {p.screens.map((s,i)=><button key={s.name} type="button" aria-pressed={index===i} onClick={()=>select(String(i))}>{s.name}</button>)}
    </div> : screen.name}
    <div className="dr-segments" role="group" aria-label="Screenshot appearance">
      {screen.variants.map(v=><button key={v.label} type="button" aria-pressed={v===image} onClick={()=>choose(v.label)}>{v.label}</button>)}
    </div>
  </>;
  const approvalLabel = p.finalPass ? 'Looks good' : 'Looks right';
  const [keptVersion, keepVersion] = useKept(p.stateKey && `${p.stateKey}.version`, '');
  const [approvedOpen, openApproved] = useKept(p.stateKey && `${p.stateKey}.approvedOpen`, '');
  const roundsOn = !!p.drawings?.length && !p.finalPass && !p.paused;
  // Drawn screen by screen, the card is RoundsCard's, which keeps its own room.
  useDockedCardRoom(docked, roundsOn);
  const talk = () => { if (!p.answer && !p.finalPass) p.onAnswer({kind:'discuss'}); p.openDesigner(); };
  const cancel = !p.answer && p.onCancel ? p.onCancel : undefined;
  const outcome = p.answer && <Outcome answer={p.answer} approvalLabel={approvalLabel} />;
  const decisions: ReviewDecisions = {
    approvalLabel,
    talkLabel: p.finalPass ? 'Chat with designer' : 'Talk to the designer',
    ...(outcome ? { outcome } : {}),
    status: { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus },
    ...(p.paused ? { paused: pausedText(p.passes) } : {}),
    canApprove: p.canApprove !== false,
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
  const m: RoundsModel | null = roundsOn ? roundsModel({
    p, screen, chosen, comments, editor, setComments, setEditor, openEditor, busy, approvalLabel, talk, cancel, outcome,
    keptVersion, keepVersion, approvedOpen: approvedOpen === '1', openApproved: (open) => openApproved(open ? '1' : ''),
    selectName: (name) => { keepScreen(name); keepVersion(''); },
  }) : null;
  if (m && screen) return <RoundsCard p={p} m={m} index={index} select={(i) => { keepScreen(p.screens[i]?.name ?? ''); keepVersion(''); }} chosen={chosen} choose={choose}
    large={large} enlarge={enlarge} ratio={ratio} decisions={decisions} />;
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
    <div className="dr-credit interaction-context">Drawn by {p.designer} <span>· {p.model}</span><span className="dr-cost">{p.spend ?? `${p.tokens.toLocaleString()} tokens`}</span></div>
    {screen && image && <figure><button type="button" className="dr-shot" title="View full screen" style={ratio ? { aspectRatio: `1 / ${ratio}` } : undefined} onClick={()=>enlarge(true)}><img src={image.url} alt={screen.name + ' in ' + image.label}/></button>
      <figcaption>{controls}{preview}</figcaption></figure>}
    {screen && image && large && <DesignLightbox title={p.title} screens={p.screens} index={index} select={(i)=>select(String(i))}
      shotOf={(s)=>variantShown(s.variants, image.label, p.first ?? 'light')} choose={choose}
      previewHref={p.previewUrl && previewWithTheme(p.previewUrl, image.label)}
      {...(p.stateKey ? { zoomKey: `${p.stateKey}.zoom` } : {})}
      comments={comments} setComments={setComments} editor={editor} setEditor={setEditor}
      decisions={decisions} close={()=>enlarge(false)}/>}
    {commenting && <CommentsRow screens={p.screens} screen={screen} comments={comments} editor={editor} busy={busy}
      open={listOpen === '1'} setOpen={(open) => openList(open ? '1' : '')} openEditor={openEditor} />}
    {!image && <div className="dr-missing"><strong className="interaction-outcome">No screenshot available</strong><p>{p.unavailable}</p>{p.previewUrl && <a href={previewWithTheme(p.previewUrl, p.first)}>Open live preview</a>}</div>}

  </InteractionCard>;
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
        onClick={() => p.openEditor({ index: -1, screen: p.screens.length > 1 && p.screen ? p.screen.name : null, body: '' })}><Plus />Add a comment</button>
    </div>
    {shown && <div className="dr-notes-list">{p.comments.map((c, i) => <article key={i} className={`dr-comment${p.editor?.index === i ? ' editing' : ''}`}>
      <div><strong>{commentScope(c)}</strong><p>{c.body}</p></div>
      <button type="button" className="icon-button dr-comment-edit" title="Edit comment" aria-label={`Edit comment on ${commentScope(c)}`} disabled={locked}
        onClick={() => { p.openEditor({ index: i, screen: c.screen, body: c.body }); p.setOpen(false); }}><Pencil aria-hidden /></button>
    </article>)}</div>}
  </section>;
}

function pausedText(passes: number | undefined): string {
  return `You’ve sent this back ${passes === undefined || passes === 2 ? 'twice' : passes === 1 ? 'once' : `${passes} times`}. Further passes are paused until you talk it through.`;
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
    ? { cancel: { label: 'Cancel design review', effect: 'Withdraws the review and tells the requesting session. A workflow waiting for design approval pauses. Nothing is approved.' }, onExit: cancel }
    : { exitLabel: 'Close design review', onExit: close };
}

interface RoundsInput {
  p: Props;
  screen: ReviewScreen | undefined;
  chosen: string;
  comments: readonly DesignComment[];
  editor: CommentEditor | null;
  setComments: (list: readonly DesignComment[]) => void;
  setEditor: (e: CommentEditor | null) => void;
  openEditor: (e: CommentEditor) => void;
  busy: boolean;
  approvalLabel: string;
  talk: () => void;
  cancel: (() => void) | undefined;
  outcome: ReactNode;
  keptVersion: string;
  keepVersion: (v: string) => void;
  approvedOpen: boolean;
  openApproved: (open: boolean) => void;
  selectName: (name: string) => void;
}

/** One model for the docked card and the full-screen review: the screen, the version, the drafts and the decision on offer. */
function roundsModel(r: RoundsInput): RoundsModel {
  const { p } = r;
  const first = p.first ?? 'light';
  const drawings: RoundsDrawing[] = (p.drawings ?? []).map((d) => ({
    key: d.key, name: d.name, state: d.state, ...(d.approved ? { approved: d.approved } : {}),
    versions: d.versions.map((v, i) => ({
      pass: v.pass, label: `Version ${i + 1}`, url: variantShown(v.variants, r.chosen || null, first)?.url ?? '',
      ...(v.unavailable ? { unavailable: v.unavailable } : {}), ...(v.sent ? { sent: v.sent } : {}), ...(v.whole ? { whole: v.whole } : {}), ...(v.reply ? { reply: v.reply } : {}),
    })),
    thumb: variantShown(d.versions.at(-1)?.variants ?? [], r.chosen || null, first)?.url ?? '',
  }));
  const current = drawings.find((d) => d.name === r.screen?.name) ?? drawings[0];
  const pass = versionShown(current?.versions.map((v) => v.pass) ?? [], /^\d+$/.test(r.keptVersion) ? Number(r.keptVersion) : null);
  const version = current?.versions.find((v) => v.pass === pass);
  const latest = !current || version === current.versions.at(-1);
  const { open, approved } = screenGroups(drawings);
  const deciding = !p.answer && p.canApprove !== false;
  const go = (d: RoundsDrawing | undefined) => { if (d) r.selectName(d.name); };
  return {
    drawings, current, version, latest, open, approved,
    select: r.selectName,
    showVersion: (v) => r.keepVersion(v === null ? '' : String(v)),
    approvedShown: r.approvedOpen, showApproved: r.openApproved,
    comments: r.comments, setComments: r.setComments, editor: r.editor, setEditor: r.setEditor, openEditor: r.openEditor,
    deciding, busy: r.busy,
    primary: primaryAction({ drawings, current, earlier: !latest, comments: r.comments }),
    approveScreen: () => {
      if (!current) return;
      p.onScreen?.(current.key, 'approve');
      // Advance at once, counting this one approved: the card's own copy follows when the server shows it.
      go(nextOpen(drawings.map((d) => (d.key === current.key ? { ...d, state: 'approved' as const } : d)), current.name, r.comments));
    },
    reopenScreen: () => { if (current) p.onScreen?.(current.key, 'reopen'); },
    nextOpen: () => go(nextOpen(drawings, current?.name ?? '', r.comments)),
    sendBack: () => p.onAnswer({ kind: 'returned', note: composeReturnNote(r.comments), comments: r.comments }),
    looksRight: () => p.onAnswer({ kind: 'approved' }),
    talk: r.talk,
    talkLabel: 'Talk to the designer',
    ...(r.cancel ? { cancel: r.cancel } : {}),
    approvalLabel: r.approvalLabel,
    canApprove: p.canApprove !== false,
    screens: p.screens,
    ...(r.outcome ? { outcome: r.outcome } : {}),
  };
}

/** The docked card reviewed screen by screen: progress beside the credit, the version on show, its history, the decisions. */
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
  return <InteractionCard cardRef={docked} compact="wrap" title={p.title} icon={<ImageIcon />} className="design-review dr-rounds" label={<span className="dr-kicker"><ImageIcon/>Design review</span>} busy={busy} foldKey="design-review"
    status={p.answer ? { text: p.answer.kind === 'approved' ? approvalLabel : p.answer.kind === 'returned' ? 'Sent back' : 'Talking it through' } : { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus }}
    acknowledge={!!p.answer} {...cancelShell(p.answer ? undefined : cancel, p.answer ? undefined : p.onClose)}
    footer={<div className="dr-footer">
      {!p.answer && p.notice && <p className="dr-too-long" role="alert">{p.notice}</p>}
      <RoundsFooter m={dockedRounds} actionsClass="dr-actions interaction-card-actions" scopeId="dr-docked-comment-scope" autoFocus={!large} />
      {p.submissionStatus && <span role="status">{p.submissionStatus}</span>}
    </div>}>
    <div className="dr-credit interaction-context">Drawn by {p.designer} <span>· {p.model}</span><span className="dr-cost">{p.spend ?? `${p.tokens.toLocaleString()} tokens`} · {progressText(m.drawings)}</span></div>
    <figure>
      {image?.url
        ? <button type="button" className="dr-shot" title="View full screen" style={ratio ? { aspectRatio: `1 / ${ratio}` } : undefined} onClick={() => enlarge(true)}><img src={image.url} alt={`${screen.name} in ${image.label}`} /></button>
        : <div className="dr-missing">{m.version?.unavailable ?? ''}</div>}
      <figcaption><ScreenPicker m={m} />{m.version?.label}{appearance}
        {p.previewUrl && <a href={previewWithTheme(p.previewUrl, image?.label)} target="_blank" rel="noreferrer">Live preview <ExternalLink/></a>}</figcaption>
    </figure>
    <ScreenHistory m={m} />
    {large && <DesignLightbox title={p.title} screens={p.screens} index={index} select={select}
      shotOf={(s) => (s.name === screen.name ? image : variantShown(s.variants, image?.label ?? null, first))} choose={choose}
      previewHref={p.previewUrl && previewWithTheme(p.previewUrl, image?.label)}
      {...(p.stateKey ? { zoomKey: `${p.stateKey}.zoom` } : {})}
      caption={`${screen.name} · ${m.version?.label ?? ''}`} rounds={m}
      comments={m.comments} setComments={m.setComments} editor={m.editor} setEditor={m.setEditor}
      decisions={decisions} close={() => enlarge(false)} />}
  </InteractionCard>;
}

