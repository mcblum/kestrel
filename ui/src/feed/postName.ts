import type { FeedPost } from '@kestrel/navigation';
import type { appStore } from '../store.ts';

/** What a post goes by: its session, or the workstream whose parts finished together. */
export function postName(post: FeedPost, { workspace, sessionsById }: Pick<ReturnType<typeof appStore.get>, 'workspace' | 'sessionsById'>): string {
  const workstream = post.type === 'result' && post.workstreamId
    ? [...(workspace?.workstreams ?? []), ...(workspace?.archivedWorkstreams ?? [])].find((w) => w.id === post.workstreamId)?.name : undefined;
  return workstream ?? sessionsById.get(post.sessionId)?.title ?? 'Session';
}
