// What an item says under its title (docs/designs/followup-details.md; design/followup-details): the title opens it, apart
// from the checkbox, which alone completes the item. A workflow's evidence and the user's notes are told apart, here, where
// they are edited and where an agent gets them. A title cut to two lines opens to its full words too.
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Pencil } from 'lucide-react';
import type { Followup } from '@kestrel/agent-contract/core';
import { accountStorageKey } from '../account-storage.ts';
import { decisionRev } from '@kestrel/factories';
import { AskField, type FoldedOptions } from '../components/WorkflowAskCard.tsx';
import { useApp } from '../store.ts';

type Item = Followup['items'][number];
type Said = Pick<Item, 'context' | 'notes' | 'source'>;

const OPEN = 'kestrel.followups.open.';
const OPTIONS = 'kestrel.followups.options.';
/** Where a list is drawn: each keeps which of its items are open. */
export type ItemsHost = 'column' | 'card' | 'reply';

function readOpen(key: string | null): ReadonlySet<string> {
  if (!key) return new Set();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

/** What is open under `name`, remembered by account; with no name, while it is shown. Only `known` keys are kept. */
function useOpen(name: string | null, known: () => readonly string[]): [ReadonlySet<string>, (key: string) => void] {
  const place = name === null ? null : accountStorageKey(name);
  const [held, setHeld] = useState(() => ({ place, open: readOpen(place) }));
  const open = held.place === place ? held.open : readOpen(place);
  const toggle = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    setHeld({ place, open: next });
    if (!place) return;
    const listed = known().filter((k) => next.has(k));
    try {
      if (listed.length) localStorage.setItem(place, JSON.stringify(listed));
      else localStorage.removeItem(place);
    } catch { /* Storage is unavailable. */ }
  };
  return [open, toggle];
}

/** The items of a list that are open, remembered by account, list and place; for a list not saved yet, while it is shown. */
export const useOpenItems = (list: string | null, host: ItemsHost, items: Followup['items']): [ReadonlySet<string>, (key: string) => void] =>
  useOpen(list === null ? null : `${OPEN}${host}.${list}`, () => items.flatMap((item) => item.key ?? []));

/** The options of a question that are open to their full words, remembered likewise. A question asked anew starts closed. */
export function useOpenOptions(list: string | null, host: ItemsHost, item: Item): FoldedOptions {
  const rev = decisionRev(item);
  const keyOf = (option: string) => `${rev}:${option}`;
  const options = item.decision?.options ?? [];
  const [open, toggle] = useOpen(list === null || !item.key ? null : `${OPTIONS}${host}.${list}.${item.key}`, () => options.map((o) => keyOf(o.id)));
  return { open: new Set(options.flatMap((o) => (open.has(keyOf(o.id)) ? [o.id] : []))), toggle: (option) => toggle(keyOf(option)) };
}

/** Brings what was opened into view above the line that stays at the column's foot; one too tall for it, from its title. */
function reveal(node: Element | null): void {
  const group = node?.closest('li') ?? node;
  const scroller = node?.closest('.fu-railbody, .fu-quick');
  if (!group || !scroller) return;
  const [rect, bounds] = [group.getBoundingClientRect(), scroller.getBoundingClientRect()];
  if (rect.bottom > bounds.bottom || rect.top < bounds.top) group.scrollIntoView({ block: rect.height > bounds.height ? 'start' : 'nearest' });
}

/** An item's title: with its details, or cut to two lines, a button that opens them. */
export function ItemTitle({ text, item, expanded, onToggle }: { text: string; item: Said; expanded: boolean; onToggle: () => void }) {
  const label = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);
  const [isCut, setIsCut] = useState(false);
  const hasMore = Boolean(item.context || item.notes) || isCut || expanded;
  useLayoutEffect(() => {
    const node = label.current;
    if (expanded || !node) return;
    const measure = () => setIsCut(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded, text, hasMore]);
  useLayoutEffect(() => {
    if (expanded && pressed.current) reveal(label.current);
    pressed.current = false;
  }, [expanded]);
  const words = <span ref={label} className="fu-item-text" data-whole={expanded || undefined}>{text}</span>;
  if (!hasMore) return words;
  const Arrow = expanded ? ChevronDown : ChevronRight;
  return <button type="button" className="fu-title" aria-expanded={expanded} title={expanded ? 'Hide details' : 'Show details'}
    onClick={() => { pressed.current = true; onToggle(); }}>
    {words}<Arrow size={14} aria-hidden />
  </button>;
}

function Section({ name, text }: { name: string; text: string }) {
  return <div><b>{name}</b><p>{text}</p></div>;
}

/** An open item's details, with who wrote them. `onEdit` absent: they are only read here. */
export function ItemDetails({ item, onEdit }: { item: Said; onEdit?: () => void }) {
  const isEditing = useApp((s) => s.editingFollowup !== null);
  if (!item.context && !item.notes) return null;
  return <div className="fu-details">
    {item.context && <Section name={item.source ? 'From the workflow' : 'Details'} text={item.context} />}
    {item.notes && <Section name="Your notes" text={item.notes} />}
    <div className="fu-details-foot">
      <small className="fu-count">The agent gets the title and {item.context && item.notes ? 'both sections' : item.notes ? 'your notes' : 'these details'}.</small>
      {onEdit && !isEditing && <button type="button" className="fu-source" onClick={onEdit}><Pencil size={12} aria-hidden />Edit item</button>}
    </div>
  </div>;
}

/** The user's notes on a question, which is drawn with its evidence and options and has nothing to open. */
export const QuestionNotes = ({ notes }: { notes: string }) => <div className="fu-details fu-question-notes"><Section name="Your notes" text={notes} /></div>;

const GETS_DETAILS = 'The agent gets the title and any details you add.';
const GETS_NOTES = 'The agent gets the title, workflow details and your notes.';

/** The fields for an item's details: its own, or beside what a workflow wrote, the user's notes. */
export function DetailsFields({ item, onChange }: { item: Said; onChange: (change: Pick<Item, 'context' | 'notes'>) => void }) {
  const id = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { reveal(wrapper.current); }, []);
  const field = (part: 'context' | 'notes', label: string, help: string) => <AskField field={{ id: `${id}-${part}`, label, help, kind: 'text', multiline: true }}
    value={item[part] ?? ''} busy={false} onChange={(value) => onChange({ [part]: typeof value === 'string' ? value : '' })} />;
  const byWorkflow = Boolean(item.source);
  return <div className="fu-details-fields" ref={wrapper}>
    {byWorkflow && item.context && <div className="fu-details-source"><Section name="From the workflow" text={item.context} /></div>}
    {!byWorkflow && field('context', 'Details', GETS_DETAILS)}
    {(byWorkflow || item.notes !== undefined) && field('notes', 'Your notes', byWorkflow && item.context ? GETS_NOTES : 'The agent gets the title and your notes.')}
  </div>;
}

/** Opens the details of an item that is being written. `filled`: closed, it holds some. */
export function DetailsToggle({ open, filled = false, title, onClick }: { open: boolean; filled?: boolean; title?: string; onClick: () => void }) {
  const Arrow = open ? ChevronDown : ChevronRight;
  return <button type="button" className="fu-source fu-details-toggle" aria-expanded={open}
    aria-label={`${open ? 'Hide details' : filled ? 'Show details, written' : 'Show details'}${title ? ` for ${title}` : ''}`} onClick={onClick}>
    {open ? 'Hide details' : filled ? 'With details' : 'Details'}<Arrow size={13} aria-hidden />
  </button>;
}
