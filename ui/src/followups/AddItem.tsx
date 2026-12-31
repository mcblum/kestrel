// The line at the foot of the sidebar's checklist that adds an item without opening the editor. It stays in place while
// the list scrolls, and what is typed is kept for its followup until it is added, since the sidebar follows the session.
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Plus } from 'lucide-react';
import type { FollowupRow } from '@kestrel/factories';
import { drafts, messageFor, reportRefusal } from '../store.ts';
import { addItem } from './actions.ts';
import { DetailsFields, DetailsToggle } from './ItemDetails.tsx';

interface AddItemProps {
  row: FollowupRow;
  /** The part of the column that scrolls, brought to the new item. */
  list: RefObject<HTMLElement | null>;
}

export function AddItem({ row, list }: AddItemProps) {
  const draftKey = `followup-item:${row.id}`;
  const [text, setText] = useState(() => drafts.get(draftKey));
  const detailsKey = `${draftKey}:details`;
  const [details, setDetails] = useState(() => drafts.get(detailsKey));
  const [open, setOpen] = useState(() => details !== '');
  const form = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const showsNewest = useRef(false);
  const count = row.items.length;
  useLayoutEffect(() => {
    if (!showsNewest.current) return;
    showsNewest.current = false;
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [count, list]);

  function keep(next: string): void {
    setText(next);
    drafts.set(draftKey, next);
  }

  function keepDetails(next: string): void {
    setDetails(next);
    drafts.set(detailsKey, next);
  }

  async function add(): Promise<void> {
    const item = text.trim();
    if (!item) return;
    // Cleared at once, so the next one can be typed while this one is saved.
    const said = details.trim();
    keep('');
    keepDetails('');
    setOpen(false);
    input.current?.focus();
    showsNewest.current = true;
    try {
      await addItem(row, item, said);
    } catch (error) {
      showsNewest.current = false;
      // Its words come back, before anything typed since.
      keep([item, drafts.get(draftKey)].filter(Boolean).join(' '));
      const back = [said, drafts.get(detailsKey)].filter(Boolean).join('\n');
      keepDetails(back);
      if (back) setOpen(true);
      reportRefusal(messageFor(error));
    }
  }

  function keys(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void add();
  }

  return <div className="fu-quick">
    <form id={form} className="fu-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      {!open && <Plus size={14} aria-hidden />}
      <label className={open ? 'fu-title-field wa-field' : 'fu-title-line'}>{open && <b>Item title</b>}
        <textarea ref={input} className={open ? 'wa-entry' : undefined} rows={1} aria-label="Add an item" placeholder="Add an item" value={text}
          onChange={(e) => keep(e.target.value)} onKeyDown={keys} /></label>
      <DetailsToggle open={open} filled={details.trim() !== ''} title="the new item" onClick={() => setOpen(!open)} />
      {!open && text.trim() && <button type="submit" className="secondary-button small">Add</button>}
    </form>
    {open && <div className="fu-add-details">
      <DetailsFields item={{ context: details }} onChange={({ context = '' }) => keepDetails(context)} />
      <button type="submit" form={form} className="secondary-button small" disabled={!text.trim()}>Add</button>
    </div>}
  </div>;
}
