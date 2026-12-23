// The in-place rename box: a sidebar row's, and the Artifacts library's folders and files.
import type { KeyboardEvent } from 'react';
import { actions } from '../store.ts';

/**
 * A name edited in place, in its own row. Enter or leaving the box keeps it; Escape puts it back.
 * It is a span, not a nested button, and keeps clicks and keys to itself so the row does not act.
 * With no `value` it names something new (`placeholder` says what), and leaving it empty makes nothing.
 * `stem`: a file's name starts with all but its extension selected, so typing over it keeps the kind.
 */
export function RenameInput({ label, value, placeholder, stem, onDone }: { label: string; value: string; placeholder?: string; stem?: boolean; onDone: (name: string) => void }) {
  const finish = (name: string | null) => {
    actions.startRename(null);
    const trimmed = name?.trim();
    if (trimmed) onDone(trimmed);
  };
  return (
    <input
      className="inline-input"
      defaultValue={value}
      autoFocus
      aria-label={label}
      placeholder={placeholder}
      onFocus={(e) => {
        const dot = stem ? value.lastIndexOf('.') : -1;
        if (dot > 0) e.currentTarget.setSelectionRange(0, dot);
        else e.currentTarget.select();
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
    />
  );
}
