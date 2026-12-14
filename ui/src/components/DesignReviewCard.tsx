import { InteractionCard } from './InteractionCard.tsx';
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Image as ImageIcon, Pencil, Plus } from 'lucide-react';
import { previewWithTheme, variantShown } from '@kestrel/server/design-review';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { commentCount, commentScope, commentSummary, composeReturnNote, readComments, readEditor, type CommentEditor, type DesignComment } from '../designComments.ts';
import { CommentForm, commentOpener, DecisionButtons, DesignLightbox, type ReviewDecisions, type ReviewScreen } from './DesignReviewFull.tsx';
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
  /** Names this card, so the screen and appearance picked on it are kept across navigation and reloads. */
  stateKey?: string;
  /** The appearance shown until one is picked on the card (Settings → Workflow → Design review). */
  first?: 'light' | 'dark';
}

/** A choice made on the card: kept for the account when the card is named, the card's own otherwise (the preview page). */
function useKept(key: string | undefined, initial: string) {
  const [local, setLocal] = useState(initial);
  const stored = useCardSetting(key ?? 'design-review.unnamed', initial);
  return [key ? stored : local, (value: string) => (key ? saveCardSetting(key, value) : setLocal(value))] as const;
}

export function DesignReviewCard(p: Props) {
  const [kept, select] = useKept(p.stateKey && `${p.stateKey}.screen`, '0');
  const [chosen, choose] = useKept(p.stateKey && `${p.stateKey}.appearance`, p.screens[0]?.variants[p.initialVariant ?? -1]?.label ?? '');
  const [large, enlarge] = useState(false);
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
  const index = p.screens[Number(kept)] ? Number(kept) : 0;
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
  const talk = () => { if (!p.answer && !p.finalPass) p.onAnswer({kind:'discuss'}); p.openDesigner(); };
  const outcome = p.answer && <Outcome answer={p.answer} approvalLabel={approvalLabel} />;
  const decisions: ReviewDecisions = {
    approvalLabel,
    talkLabel: p.finalPass ? 'Chat with designer' : 'Talk to the designer',
    ...(outcome ? { outcome } : {}),
    status: { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus },
    ...(p.paused ? { paused: pausedText(p.passes) } : {}),
    canApprove: p.canApprove !== false,
    seen: !!image,
    finalPass: !!p.finalPass,
    busy: !!p.submissionStatus,
    approve: () => p.onAnswer({ kind: 'approved' }),
    talk,
    sendBack: (list: readonly DesignComment[]) => p.onAnswer({ kind: 'returned', note: composeReturnNote(list), comments: list }),
  };
  const setComments = (list: readonly DesignComment[]) => keepComments(JSON.stringify(list));
  const setEditor = (e: CommentEditor | null) => keepEditor(e ? JSON.stringify(e) : '');
  const openEditor = commentOpener(p.screens, (i) => select(String(i)), setEditor);
  const commenting = !p.answer && !p.finalPass && !p.paused;
  const busy = !!p.submissionStatus;
  return <InteractionCard compact="wrap" title={p.title} icon={<ImageIcon />} className="design-review" label={<span className="dr-kicker"><ImageIcon/>Design review</span>} exitLabel="Close design review" busy={busy} foldKey="design-review"
    status={p.answer ? { text: p.answer.kind === 'approved' ? approvalLabel : p.answer.kind === 'returned' ? 'Sent back' : 'Talking it through' } : { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus }}
    acknowledge={!!p.answer} onExit={p.answer ? undefined : p.onClose}
      footer={<div className="dr-footer">
        {outcome ? outcome : <>
          {p.paused && <p>{pausedText(p.passes)}</p>}
          {editor && commenting
            ? <CommentForm screens={p.screens} comments={comments} setComments={setComments} editor={editor} setEditor={setEditor} openEditor={openEditor}
                scopeId="dr-docked-comment-scope" autoFocus={!large} disabled={busy} />
            : <DecisionButtons decisions={decisions} comments={commenting ? comments : []} className="dr-actions interaction-card-actions" />}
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
