// Describe your factory, or the change to one (design/new-factory, "describe", "starter-*" and "change-describe"): what
// the person wants, in their words, and Ask agent to draft, which starts the drafting session (factories/drafts.ts) and
// opens its page. For a new factory the starting descriptions (shared/factory-starters.ts) fill an empty box; over
// different text the replacement is shown beside the person's own and waits for their choice. The text and the starter
// chosen are remembered per account until the draft starts.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { BookOpen, Check, ChevronDown } from 'lucide-react';
import type { FactorySummary } from '@kestrel/server/factories';
import { FACTORY_STARTERS, starterById, starterFill, type FactoryStarter } from '@kestrel/server/factory-starters';
import { DRAFT_REQUEST_MAX } from '@kestrel/agent-contract/shared/factory-draft';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { openView } from '../route.ts';
import { startDraft, useOpenDraft } from './draftsData.ts';
import { To } from './Floor.tsx';
import { useRemembered } from './remembered.ts';
import { changeTitle, useChangeSection } from './changeSections.ts';

/** The change example (design/new-factory, "change-describe"): several related changes in one request. */
export const CHANGE_EXAMPLE = 'Add our documentation project to this factory. Give documentation reports their own workflow and a technical writer. Have the foreman ask me which project to use when a report is ambiguous.';

function StarterPicker({ chosen, choose }: { chosen: FactoryStarter | null; choose: (s: FactoryStarter) => void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    list.current?.focus();
    const outside = (e: PointerEvent) => { if (!picker.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => { if (open) list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active, open]);
  const pick = (s: FactoryStarter) => { setOpen(false); choose(s); trigger.current?.focus(); };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Tab') return setOpen(false);
    if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'Enter' || e.key === ' ') return pick(FACTORY_STARTERS[active]!);
    const last = FACTORY_STARTERS.length - 1;
    setActive(e.key === 'Home' ? 0 : e.key === 'End' ? last : Math.min(last, Math.max(0, active + (e.key === 'ArrowDown' ? 1 : -1))));
  };
  return <div className="nf-starter" ref={picker}>
    <label id="nf-starter-label">Starting description <small>Optional</small></label>
    <button type="button" ref={trigger} className="secondary-button" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? 'nf-starter-list' : undefined}
      onClick={() => { setActive(Math.max(0, FACTORY_STARTERS.findIndex((s) => s.id === chosen?.id))); setOpen(!open); }}
      onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); } }}>
      <BookOpen aria-hidden />{chosen?.name ?? 'Choose a starting description'}<ChevronDown aria-hidden />
    </button>
    {open && <div ref={list} id="nf-starter-list" role="listbox" aria-labelledby="nf-starter-label" aria-activedescendant={`nf-starter-${active}`} tabIndex={-1} onKeyDown={keys} className="nf-starter-list">
      {FACTORY_STARTERS.map((s, i) => <div id={`nf-starter-${i}`} key={s.id} role="option" aria-selected={chosen?.id === s.id} data-active={active === i} onPointerMove={() => setActive(i)} onClick={() => pick(s)}>
        <span><b>{s.name}</b><small>{s.line}</small></span>{chosen?.id === s.id && <Check aria-hidden />}
      </div>)}
    </div>}
  </div>;
}

export function DescribeFactory({ f }: { f: FactorySummary | null }) {
  const [changing] = useChangeSection(f?.id ?? 'new');
  const scope = f?.id ?? 'new';
  const [text, setText] = useRemembered(`describe.${scope}.text`, '');
  const [starterId, setStarter] = useRemembered(`describe.${scope}.starter`, '');
  const [candidate, setCandidate] = useState<FactoryStarter | null>(null);
  const [busy, setBusy] = useState(false);
  const open = useOpenDraft(f?.id ?? null);
  const box = useRef<HTMLTextAreaElement>(null);
  const chosen = starterById(starterId);
  const apply = (s: FactoryStarter) => { setText(s.text); setStarter(s.id); setCandidate(null); box.current?.focus(); };
  const choose = (s: FactoryStarter) => {
    const fill = starterFill(text, s);
    if (fill.kind === 'fill') apply(s);
    else setCandidate(s);
  };
  const keep = () => { setCandidate(null); box.current?.focus(); };
  const ask = async () => {
    setBusy(true);
    const started = await startDraft(text.trim(), f?.id ?? null);
    setBusy(false);
    if (!started) return;
    setText('');
    setStarter('');
    openView({ kind: 'factories', draft: started.session });
  };
  const back = f ? <To className="nf-back" view={{ kind: 'factories', factory: f.id, section: 'change' }}>‹ {changeTitle(changing)}</To> : <To className="nf-back" view={{ kind: 'factories', page: 'new' }}>‹ Choose another way</To>;
  const over = text.length > DRAFT_REQUEST_MAX;
  return <div className="nf-brief">
    {back}
    {!f && <StarterPicker chosen={chosen} choose={choose} />}
    <div className="nf-brief-body">
      <label htmlFor="nf-brief-text">{f ? `What should change in ${f.name}?` : 'What should your factory do?'}</label>
      <textarea id="nf-brief-text" ref={box} rows={f ? 5 : 7} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={f ? 'Describe one change or several related changes.' : 'Describe the work that comes in, who handles it and when to ask for approval.'} />
      {over && <p className="note">Say it in at most {DRAFT_REQUEST_MAX.toLocaleString('en-US')} characters.</p>}
    </div>
    {f && <aside className="nf-example">
      <div><b>Example request</b><button type="button" className="secondary-button small" disabled={!!text.trim()} onClick={() => setText(CHANGE_EXAMPLE)}>Use example</button></div>
      <p>{CHANGE_EXAMPLE}</p>
    </aside>}
    {candidate ? <InteractionCard label="Starting description" title="Replace your description?" onExit={keep} exitLabel="Keep my text"
      footer={<div className="interaction-card-actions">
        <button type="button" className="secondary-button" onClick={keep}>Keep my text</button>
        <button type="button" className="primary-button" onClick={() => apply(candidate)}>Replace with {candidate.name}</button>
      </div>}>
      <b>{candidate.name}</b><p className="nf-starter-preview">{candidate.text}</p>
    </InteractionCard>
      : open ? <p className="nf-launch">An agent is already drafting {f ? `changes to ${f.name}` : 'a factory'}. <To view={{ kind: 'factories', draft: open.session }}>Return to that draft →</To></p>
        : <div className="nf-launch">
          <p>An agent will draft {f ? 'the changes' : 'the factory'} in a session. You can leave while it works, and you review its proposal before anything {f ? 'changes' : 'is created'}.</p>
          <button type="button" className="primary-button" disabled={!text.trim() || over || busy} onClick={() => void ask()}>{f ? 'Ask agent to draft changes' : 'Ask agent to draft'}</button>
        </div>}
  </div>;
}
