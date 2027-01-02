// The offer to move a session with no project into the one project it has been working in
// (shared/session-move.ts): raised by Kestrel when such a session's turn ends, so the offer does
// not depend on the agent thinking to ask, and never holds its answer up. Asked once in a session:
// a "Not now" is not asked again. What the button does is Kestrel's (delegation.ts `moveNow`).
// Move it there answers at once (Matt, 2026-11-28: optimistic UI): the card settles as "Moving to …"
// on every window and device, and the move (a fetch, a worktree, copied files, the setup script) runs
// behind it; its line then says it moved, or that it did not, with the reason left in the conversation.
import { Refused } from '@kestrel/agent-contract/core';
import { MOVE_OFFER, MOVE_OFFER_SKIPPED, movedNotice, movedNotMovedLine, moveInterruptedLine, moveOffer, movingLine } from '../shared/session-move.ts';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export interface MoveKindDeps {
  /** Where the payload's project and folder are, in words ("Docs · web"); null when they are not a registered project's. */
  where(projectId: unknown, folderId: unknown): Promise<string | null>;
  /** Why this session cannot move itself, or null when it can. */
  refusal(sessionId: string): Promise<string | null>;
  /** Moves the session now and wakes it there; the line to leave in the conversation. Throws a reason when it cannot. */
  move(sessionId: string, projectId: string, folderId: string): Promise<string>;
  /** The move could not be made: say why in the session's conversation (`moveFailed`). */
  failed(sessionId: string, where: string, reason: string): void;
}

export const MOVE_KIND = 'move';

export function moveKind(deps: MoveKindDeps): SuggestionKind {
  return {
    kind: MOVE_KIND,
    optional: true,
    dismiss: 'skip',
    async propose(ctx, payload): Promise<Proposal> {
      const refusal = await deps.refusal(ctx.sessionId);
      if (refusal) return { type: 'refuse', reason: refusal };
      const where = await deps.where(payload.project, payload.folder);
      if (!where) return { type: 'refuse', reason: 'Name a registered project and one of its folders, by id.' };
      if (ctx.messages.some((m) => m.suggestion?.kind === MOVE_KIND)) return { type: 'skip', text: 'The user has already been asked about moving this session. Carry on.' };
      const { title, reason } = moveOffer(where);
      return { type: 'show', draft: { title, reason, payload: { project: payload.project, folder: payload.folder, where }, buttons: [{ id: 'move', label: MOVE_OFFER.move, primary: true }, { id: 'skip', label: MOVE_OFFER.skip }] } };
    },
    // The move's last step is the one write that puts the session in the project, so where it is now says which it was.
    interrupted(suggestion, session): string {
      const where = typeof suggestion.payload.where === 'string' && suggestion.payload.where ? suggestion.payload.where : 'that project';
      return session.startedIn !== null && session.startedIn === suggestion.payload.project ? movedNotice(where, session.branch) : moveInterruptedLine(where);
    },
    async press(ctx, suggestion, button): Promise<Pressed> {
      if (button === 'skip') return { state: 'dismissed', line: MOVE_OFFER_SKIPPED };
      if (button !== 'move') throw new Error(`A move offer has no button "${button}".`);
      const where = typeof suggestion.payload.where === 'string' && suggestion.payload.where ? suggestion.payload.where : 'that project';
      const sessionId = ctx.sessionId;
      return {
        state: 'answered',
        line: movingLine(where),
        after: {
          run: async () => {
            const refusal = await deps.refusal(sessionId);
            if (refusal) throw new Refused(refusal);
            return deps.move(sessionId, String(suggestion.payload.project), String(suggestion.payload.folder));
          },
          failed: (reason) => {
            deps.failed(sessionId, where, reason);
            return movedNotMovedLine(where);
          },
        },
      };
    },
  };
}
