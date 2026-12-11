import { InteractionCard } from './InteractionCard.tsx';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ExternalLink, Image as ImageIcon, MessageSquare, Pencil } from 'lucide-react';
import { previewWithTheme, variantShown } from '@kestrel/server/design-review';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import '../styles/design-review.css';

export type DesignAnswer = { kind: 'approved' | 'discuss' } | { kind: 'returned'; note: string };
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
  initialNote?: boolean;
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

/** A screenshot over the whole window, with the card's own switches; Escape or Close puts it away. */
function DesignLightbox({ name, src, alt, controls, close }: { name: string; src: string; alt: string; controls: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className="kestrel dr-lightbox" aria-label={`${name}, full screen`} onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="dr-lightbox-bar">{controls}<span className="dr-lightbox-gap" /><button type="button" className="secondary-button small" onClick={close}>Close</button></div>
      <div className="dr-lightbox-shot" onClick={close}><img src={src} alt={alt} /></div>
    </dialog>, document.body,
  );
}

export function DesignReviewCard(p: Props) {
  const [kept, select] = useKept(p.stateKey && `${p.stateKey}.screen`, '0');
  const [chosen, choose] = useKept(p.stateKey && `${p.stateKey}.appearance`, p.screens[0]?.variants[p.initialVariant ?? -1]?.label ?? '');
  const [large, enlarge] = useState(false);
  const [editing, edit] = useState(p.initialNote ?? false);
  const [note, write] = useState('');
  const index = p.screens[Number(kept)] ? Number(kept) : 0;
  const screen = p.screens[index];
  const image = screen && variantShown(screen.variants, chosen || null, p.first ?? 'light');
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
  const talkButton = <button className={image ? 'secondary-button small' : 'primary-button small'} onClick={talk}><MessageSquare/>{p.finalPass ? 'Chat with designer' : 'Talk to the designer'}</button>;
  return <InteractionCard compact="wrap" title={p.title} icon={<ImageIcon />} className="design-review" label={<span className="dr-kicker"><ImageIcon/>Design review</span>} exitLabel="Close design review" busy={!!p.submissionStatus} foldKey="design-review"
    status={p.answer ? { text: p.answer.kind === 'approved' ? approvalLabel : p.answer.kind === 'returned' ? 'Sent back' : 'Talking it through' } : { text: p.submissionStatus ?? 'Awaiting review', waiting: !p.submissionStatus }}
    acknowledge={!!p.answer} onExit={p.answer ? undefined : p.onClose}
      footer={<div className="dr-footer">
        {p.answer ? <><b>{p.answer.kind==='approved'?approvalLabel:p.answer.kind==='returned'?'Sent back with your note':'Opened the designer’s conversation'}</b>{p.answer.kind==='returned' && <blockquote>{p.answer.note}</blockquote>}</> :
    p.paused ? <><p>You’ve sent this back {p.passes === undefined || p.passes === 2 ? 'twice' : p.passes === 1 ? 'once' : `${p.passes} times`}. Further passes are paused until you talk it through.</p><div className="interaction-card-actions"><button className="primary-button small" onClick={talk}><MessageSquare/>Talk to the designer</button></div></> :
    editing && !p.finalPass ? <><label htmlFor="design-note">What should change?</label><textarea id="design-note" autoFocus value={note} disabled={!!p.submissionStatus} onChange={e=>write(e.target.value)}/><div className="dr-actions interaction-card-actions"><button className="secondary-button small" disabled={!!p.submissionStatus} onClick={()=>edit(false)}>Cancel</button><button className="primary-button small" disabled={!!p.submissionStatus || !note.trim()} onClick={()=>p.onAnswer({kind:'returned',note})}>Send note to designer</button></div></> :
    <div className="dr-actions interaction-card-actions">{!p.finalPass && <button className="secondary-button small" disabled={!!p.submissionStatus} onClick={()=>edit(true)}><Pencil/>Send back with a note</button>}{image && talkButton}{p.canApprove !== false && <button className={image ? 'primary-button small' : 'secondary-button small'} disabled={!!p.submissionStatus} onClick={()=>p.onAnswer({kind:'approved'})}><Check/>{approvalLabel}</button>}{!image && talkButton}</div>}{p.submissionStatus && <span role="status">{p.submissionStatus}</span>}
      </div>}>
    <div className="dr-credit interaction-context">Drawn by {p.designer} <span>· {p.model}</span><span className="dr-cost">{p.spend ?? `${p.tokens.toLocaleString()} tokens`}</span></div>
    {screen && image && <figure><button type="button" className="dr-shot" title="View full screen" onClick={()=>enlarge(true)}><img src={image.url} alt={screen.name + ' in ' + image.label}/></button>
      <figcaption>{controls}{preview}</figcaption></figure>}
    {screen && image && large && <DesignLightbox name={screen.name} src={image.url} alt={screen.name + ' in ' + image.label} controls={<>{controls}{preview}</>} close={()=>enlarge(false)}/>}
    {!image && <div className="dr-missing"><strong className="interaction-outcome">No screenshot available</strong><p>{p.unavailable}</p>{p.previewUrl && <a href={previewWithTheme(p.previewUrl, p.first)}>Open live preview</a>}</div>}

  </InteractionCard>;
}
