// What a pull request is called for work of a run: by the service that has the project, as far as this window knows it
// (a request's address, or what was looked up for one of the project's sessions). Not known: the app's general words.
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { gitHostKind, hostTerms, lookupHost, type HostKind, type HostTerms } from '@kestrel/agent-contract/core';
import type { RunRequest } from '@kestrel/factories';
import { projectOfSession } from '@kestrel/agent-contract/projects';
import { useApp } from '../../store.ts';

export type TermsOf = (project: string | null, session?: string | null, url?: string | null) => HostTerms;

const hostOfUrl = (url: string | null | undefined): HostKind | null => {
  try { return url ? gitHostKind(new URL(url).hostname) : null; } catch { return null; }
};

/** `requests`: those of the run, which tell the service of their project. */
export function useTermsOf(requests: readonly Pick<RunRequest, 'project' | 'url'>[]): TermsOf {
  // Flat, so the same answers are the same to the store: session, project, host, and again.
  const known = useApp(useShallow((s) => [...s.pullRequests].flatMap(([id, lookup]) => {
    const host = lookupHost(lookup);
    const session = host && s.sessionsById.get(id);
    return session ? [id, projectOfSession(session) ?? '', host] : [];
  })));
  return useMemo((): TermsOf => {
    const rows = Array.from({ length: known.length / 3 }, (_, i) => known.slice(i * 3, i * 3 + 3) as [string, string, HostKind]);
    // The run's own requests before what another session of the project was looked up for: the page then has one word.
    return (project, session, url) => hostTerms(rows.find(([id]) => id === session)?.[2] ?? hostOfUrl(url)
      ?? hostOfUrl(requests.find((r) => project !== null && r.project === project && r.url !== null)?.url)
      ?? rows.find(([, at]) => project !== null && at === project)?.[2] ?? null);
  }, [known, requests]);
}
