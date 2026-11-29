// The Instructions tab's draft against the stored text (pages/ProjectInstructionsTab.tsx). The stored text can
// change while the tab is open (another window, another computer of the account): with nothing typed the editor
// shows it; with a draft, the draft is kept and the tab says the stored text changed, so nothing typed is lost.

/** What is in the editor, and the stored text it was started from. */
export interface InstructionsDraft {
  text: string;
  base: string;
}

/** What the tab says while a draft is kept over stored text that changed under it. */
export const INSTRUCTIONS_CHANGED_UNDER = 'The saved instructions changed elsewhere while you were typing. Your text is kept: Save replaces them, Discard shows them.';

/** The draft once the stored text is `stored`: taken when nothing was typed (or the draft is what was saved), else kept. */
export function followStored(draft: InstructionsDraft, stored: string): InstructionsDraft {
  if (draft.base === stored) return draft;
  if (draft.text === draft.base || draft.text === stored) return { text: stored, base: stored };
  return draft;
}

/** A draft is kept over stored text that changed since it was started. */
export const storedChangedUnder = (draft: InstructionsDraft, stored: string): boolean => draft.base !== stored && draft.text !== stored;
