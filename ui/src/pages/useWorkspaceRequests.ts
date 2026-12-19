// The Pull requests page's data: GET /api/pull-requests, held once in the app store. The server
// builds it from its PR store, so it answers at once; it is asked for again whenever the server
// pushes a change to any session's pull requests (`pullRequestsVersion`) or `refreshKey` changes (the
// sessions in sight changed). What was shown stays on screen while a new answer is on its way, and is
// replaced only when the answer changed. A change that arrives while an answer is on its way asks once
// more after it (`latest`), so the sidebar's counts never rest on a list older than the last push.
// Refresh asks every host again.
import { useCallback, useMemo, useState } from 'react';
import { isWorkspaceRequests, openRequestTones, type PullRequestList, type ToneCount } from '@kestrel/server/pull-request-list';
import { ready, unavailable, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { RESTART_REASON, useApp } from '../store.ts';

const PATH = '/api/pull-requests';
const parse = (raw: unknown): Sourced<PullRequestList> => (isWorkspaceRequests(raw) ? ready(raw) : unavailable(RESTART_REASON));

export function useWorkspaceRequests(refreshKey: string): { value: Sourced<PullRequestList>; refreshing: boolean; refresh: () => void } {
  const version = useApp((s) => s.pullRequestsVersion);
  const { value, refresh: ask } = useResource(PATH, parse, `${refreshKey}:${version}`, undefined, true);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(() => {
    setRefreshing(true);
    void ask().finally(() => setRefreshing(false));
  }, [ask]);
  return { value, refreshing, refresh };
}

/** Asked again when a session's request state changes or the sessions in sight do. */
export const requestsRefreshKey = (sessions: readonly { id: string; request?: string | null }[]): string => sessions.map((s) => `${s.id}:${s.request ?? ''}`).join(',');

const NO_SESSIONS: readonly never[] = [];
const NO_COUNTS: readonly ToneCount[] = [];

/** For the sidebar's Pull requests row: the open requests of the page's own list, counted by tone (`openRequestTones`). */
export function useOpenRequestTones(): readonly ToneCount[] {
  const sessions = useApp((s) => s.workspace?.sessions ?? NO_SESSIONS);
  const refreshKey = useMemo(() => requestsRefreshKey(sessions), [sessions]);
  const { value } = useWorkspaceRequests(refreshKey);
  return useMemo(() => (value.state === 'ready' ? openRequestTones(value.value.requests) : NO_COUNTS), [value]);
}
