// The names to choose on a suggestion card that offers some (`Suggestion.picks`; a tag card's tags):
// a field that holds what is chosen as chips (the suggested tag to begin with) and takes typed names, and
// under it the other existing tags as "+ TAG" to click, each tag shown once (design/compact-card-source/). Enter or a comma makes a chip of what was
// typed (an existing tag in its own writing, whatever the case typed); Backspace in the empty field
// takes the last chip off. A "+ TAG" always adds, from the first click; a chip's × takes one off. Focus then goes
// to the next "+ TAG", or to the field when none is left, so a keyboard stays in the picker.
// The choice is the card's draft: nothing is tagged until a button is pressed.
// A chip's colour is its tag's (Settings → Colours); everything else is grey.
import { useLayoutEffect, useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { tagColour } from '@kestrel/server/colours';
import type { SuggestionPicks as Picks } from '@kestrel/agent-contract/shared/suggestions';
import { MAX_PICKED_TAGS, withClicked, withTyped } from '@kestrel/server/tag-match';
import { TAG_MAX, hasTag, removeTag } from '@kestrel/session-tags';
import { tintFor, useColours } from '../colours.ts';

interface SuggestionPicksProps {
  picks: Picks;
  /** Every tag in use, so a typed name follows the existing tag's writing. */
  known: readonly string[];
  chosen: readonly string[];
  typing: string;
  disabled: boolean;
  onChosen: (chosen: readonly string[]) => void;
  onTyping: (text: string) => void;
}

/** What is chosen once a "+ TAG" is pressed: that tag as well, never instead. */
export const withOffered = (chosen: readonly string[], tag: string): readonly string[] => withClicked(chosen, tag, false);

/** Where focus goes when the "+ TAG" at `index` leaves the list of `remaining`: the one that took its place, the last one, or the field. */
export const focusAfterOffer = (index: number, remaining: number): number | 'field' => (remaining > 0 ? Math.min(index, remaining - 1) : 'field');

export function SuggestionPicks({ picks, known, chosen, typing, disabled, onChosen, onTyping }: SuggestionPicksProps) {
  const colours = useColours();
  const full = chosen.length >= MAX_PICKED_TAGS;
  const tint = (tag: string) => tintFor(tagColour(colours, tag));
  const commit = (text: string) => {
    onChosen(withTyped(chosen, text, known));
    onTyping('');
  };
  const offered = [...picks.chosen, ...picks.offered].filter((tag) => !hasTag(chosen, tag));
  const box = useRef<HTMLDivElement>(null);
  // The index of the "+ TAG" just pressed: its button is gone after the render, and focus must not go with it.
  const pressed = useRef<number | null>(null);
  const add = (tag: string, index: number) => {
    pressed.current = index;
    onChosen(withOffered(chosen, tag));
  };
  useLayoutEffect(() => {
    const index = pressed.current;
    pressed.current = null;
    if (index === null || !box.current) return;
    const buttons = box.current.querySelectorAll<HTMLButtonElement>('.suggestion-pick:enabled');
    const to = focusAfterOffer(index, buttons.length);
    // At the most tags the field and the offers are off: the last chip's × is what can still be used.
    const field = box.current.querySelector<HTMLElement>('.suggestion-field-input:enabled') ?? [...box.current.querySelectorAll<HTMLElement>('.tag-chip-remove')].at(-1);
    (to === 'field' ? field : buttons[to])?.focus();
  }, [chosen]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // The window's own shortcuts are not for a field being typed into.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit(typing);
    } else if (event.key === 'Backspace' && typing === '' && chosen.length) {
      event.preventDefault();
      onChosen(chosen.slice(0, -1));
    }
  };
  // Pasted names split at their commas, as typed ones do.
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (!text.includes(',')) return;
    event.preventDefault();
    commit(typing + text);
  };
  return (
    <div className="suggestion-picks" ref={box}>
      <label className="suggestion-field">
        {chosen.map((tag) => {
          const t = tint(tag);
          return (
            <span key={tag} className={`tag-chip${t.className}`} style={t.style}>
              <span className="suggestion-chip-name">{tag}</span>
              <button type="button" className="tag-chip-remove" aria-label={`Do not tag with ${tag}`} title="Remove" disabled={disabled} onClick={() => onChosen(removeTag(chosen, tag))}>
                <X aria-hidden />
              </button>
            </span>
          );
        })}
        <input
          className="suggestion-field-input"
          value={typing}
          maxLength={TAG_MAX}
          disabled={disabled || full}
          aria-label="Add a tag"
          placeholder={full ? `${MAX_PICKED_TAGS} tags at most` : chosen.length ? 'Add a tag' : 'Type a tag, then Enter'}
          onChange={(e) => onTyping(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
      </label>
      {/* Each tag once: a chosen one is in the field above, the others here to add. */}
      {offered.length > 0 && <div className="suggestion-offered" role="group" aria-label="Tags to choose">
        {offered.map((tag, index) => (
          <button key={tag} type="button" className="suggestion-pick" disabled={disabled || full} title={hasTag(picks.chosen, tag) ? `Suggested: ${tag}` : `Tag with ${tag} too`} onClick={() => add(tag, index)}>
            + <span>{tag}</span>
          </button>
        ))}
      </div>}
    </div>
  );
}
