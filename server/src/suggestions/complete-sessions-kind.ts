import type { Workspace } from '../workspace.ts';
import type { SuggestionKind } from './registry.ts';

export function completeSessionsKind(workspace: Pick<Workspace, 'setSessionComplete'>): SuggestionKind {
  return {
    kind: 'complete-sessions',
    kestrelOnly: true,
    dismiss: 'skip',
    async propose(_ctx, payload) {
      return { type: 'show', draft: { title: 'Complete sessions', payload, buttons: [{ id: 'complete', label: 'Complete' }] }, apply: 'complete' };
    },
    async press(ctx, suggestion) {
      const roots = suggestion.payload.sessions as string[];
      const changed = await workspace.setSessionComplete(roots, true, { callerId: ctx.sessionId });
      const count = changed.length;
      return {
        state: 'answered',
        line: count ? `Marked ${count} session${count === 1 ? '' : 's'} complete` : 'Sessions already complete',
        ...(count ? { undo: { changed } } : {}),
      };
    },
    async undo(_ctx, suggestion) {
      const ids = suggestion.undo!.changed as string[];
      await workspace.setSessionComplete(ids, false, ids);
      return `Reopened ${ids.length} session${ids.length === 1 ? '' : 's'}`;
    },
  };
}
