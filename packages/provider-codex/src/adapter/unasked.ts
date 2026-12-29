/**
 * Said, with the edit rule's own reason, of a file change Codex applied without asking: one inside the
 * folders its sandbox lets it write (Auto), which Kestrel only sees once it is made.
 */
export const appliedUnasked = (reason: string): string =>
  `Kestrel could not refuse this change before it was made: the file is inside a folder Codex's sandbox lets it write without asking. It should not have been made from this session. ${reason}`;
