// The computer a conversation's files are on, when the session runs on another computer of the account
// (account-sessions.md, section 19). Its pictures, files and diffs are carried from there through the same routes as
// a session here's; this says only where they come from, for the few places that act on this computer's own disk
// (Show in Finder offers Download instead).
import { createContext, useContext } from 'react';

/** The computer a conversation's files are on, when they are not on this one; null for a session here. */
export const FilesElsewhere = createContext<string | null>(null);

/** Where this conversation's files are, when they are on another computer. */
export const useFilesElsewhere = (): string | null => useContext(FilesElsewhere);
