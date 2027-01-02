import { followupDescription, parseFollowupItems } from '@kestrel/factories';
import type { Followup, Session } from '@kestrel/agent-contract/core';
import { turnSpans } from '@kestrel/agent-contract';
import { Refused } from '@kestrel/agent-contract/core';
import type { SuggestionKind } from './registry.ts';

export function followupKind(save: (session: Session, turn: string, checklist: Followup) => Promise<void>): SuggestionKind {
  return {
    kind: 'followup',
    optional: true,
    dismiss: 'dismiss',
    async propose(ctx, raw) {
      const title = typeof raw.title === 'string' ? raw.title.trim() : '';
      if (!title || title.length > 100 || !Array.isArray(raw.items) || !raw.items.length || raw.items.length > 20) {
        return { type: 'refuse', reason: 'Provide a title of up to 100 characters and 1–20 ordered items.' };
      }
      let items;
      let description;
      try {
        description = followupDescription(raw.description, true);
        items = parseFollowupItems(raw.items);
      } catch (error) {
        return { type: 'refuse', reason: (error as Error).message };
      }
      const span = turnSpans(ctx.messages).at(-1);
      const starter = span && ctx.messages[span.start];
      if (!starter?.id) return { type: 'refuse', reason: 'This session has no source turn.' };
      const turn = starter.id;
      if (starter.followup || ctx.messages.some(m => m.suggestion?.kind === 'followup' && m.suggestion.payload.turn === turn)) {
        return { type: 'skip', text: 'This turn already has a followup or suggestion.' };
      }
      return { type: 'show', draft: { title, payload: { turn, description, items: items.map(({ text, depth, context, decision }) => depth || context || decision ? { text, depth: depth ?? 0, ...(context ? { context } : {}), ...(decision ? { decision } : {}) } : text) },
        buttons: [{ id: 'save', label: 'Create followup', primary: true }, { id: 'dismiss', label: 'Not now' }] } };
    },
    async press(ctx, suggestion, button) {
      if (button === 'dismiss') return { state: 'dismissed', line: 'Followup dismissed' };
      const { turn, items } = suggestion.payload;
      const state = await ctx.workspace.state();
      const session = [...state.sessions, ...state.archived.sessions].find(s => s.id === ctx.sessionId);
      if (!session || typeof turn !== 'string' || !Array.isArray(items)) throw new Refused('The source turn is unavailable.');
      const description = followupDescription(suggestion.payload.description);
      await save(session, turn, { title: suggestion.title, ...(description ? { description } : {}), items: parseFollowupItems(items) });
      return { state: 'answered', line: 'Followup created' };
    },
  };
}
