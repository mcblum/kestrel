type SessionLists = {
  sessions: readonly unknown[];
  archived: { sessions: readonly unknown[] };
};

/** The workspace session list includes sessions on other computers. */
export function showsImportOnboarding({ sessions, archived }: SessionLists): boolean {
  return sessions.length === 0 && archived.sessions.length === 0;
}
