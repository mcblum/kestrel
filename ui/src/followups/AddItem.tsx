// The line at the foot of the sidebar's checklist that adds an item without opening the editor. It stays in place while
// the list scrolls, and what is typed is kept for its followup until it is added, since the sidebar follows the session.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Plus } from 'lucide-react';
import { FOLLOWUP_ITEM_MAX, type FollowupRow } from '@kestrel/factories';
import { drafts, messageFor, reportRefusal } from '../store.ts';
import { addItem } from './actions.ts';

interface AddItemProps {
  row: FollowupRow;
  /** The part of the column that scrolls, brought to the new item. */
  list: RefObject<HTMLElement | null>;
}

export function AddItem({ row, list }: AddItemProps) {
  const draftKey = `followup-item:${row.id}`;
  const [text, setText] = useState(() => drafts.get(draftKey));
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

  async function add(): Promise<void> {
    const item = text.trim();
    if (!item) return;
    // Cleared at once, so the next one can be typed while this one is saved.
    keep('');
    input.current?.focus();
    showsNewest.current = true;
    try {
      await addItem(row, item);
    } catch (error) {
      showsNewest.current = false;
      // Its words come back, before anything typed since.
      keep([item, drafts.get(draftKey)].filter(Boolean).join(' '));
      reportRefusal(messageFor(error));
    }
  }

  function keys(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void add();
  }

  return <form className="fu-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
    <Plus size={14} aria-hidden />
    <textarea ref={input} rows={1} aria-label="Add an item" placeholder="Add an item" maxLength={FOLLOWUP_ITEM_MAX} value={text}
      onChange={(e) => keep(e.target.value)} onKeyDown={keys} />
    {text.trim() && <button type="submit" className="secondary-button small">Add</button>}
  </form>;
}
