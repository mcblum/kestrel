type SessionLists = {
  sessions: readonly unknown[];
  archived: { sessions: readonly unknown[] };
};

/** The workspace session list includes sessions on other computers. */
export function showsImportOnboarding({ sessions, archived }: SessionLists): boolean {
  const sample = (s: unknown) => typeof s === 'object' && s !== null && 'purpose' in s && s.purpose === 'onboarding';
  return sessions.every(sample) && archived.sessions.every(sample);
}
