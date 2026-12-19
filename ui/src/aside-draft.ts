// The sidebar box's draft and its switch to another agent (AsidePane.tsx), as pure steps so they can be tested.
import { AGENT_LABEL, type Agent } from '@kestrel/agent-contract/model';
import { ASIDE_WORD } from '@kestrel/agent-contract/shared/asides';

/** Which sidebar a box is, by its parent and key: the same when it is made again with another agent. */
export const asideSlot = (of: { sessionId: string; key: string }): string => `aside:${of.sessionId}:${of.key}`;

/**
 * The key the sidebar's box keeps its draft under. A draft saved under the sidebar's session id (before boxes were
 * kept by `asideSlot`) moves to the slot, unless the slot already holds one, which is kept. When storage refuses the
 * copy (full), the old draft stays where it was and its key is the box's, so it shows, and sending or clearing it
 * empties that entry.
 */
export function adoptDraft(store: DraftStore, slot: string, sessionId: string): string {
  if (slot === sessionId || store.get(slot)) return slot;
  const old = store.get(sessionId);
  if (!old) return slot;
  store.set(slot, old);
  if (store.get(slot) !== old) return sessionId;
  store.set(sessionId, '');
  return slot;
}

type DraftStore = { get(id: string): string; set(id: string, text: string): void };

/**
 * The draft key of each sidebar's box in this window, by slot. A key `adoptDraft` fell back to (storage full) stays
 * the box's while the window is open. When the sidebar is made again with another agent (`follow`), that key becomes
 * the new sidebar's own id: the box has just emptied the old entry by sending, so there is room for the same text
 * under an id of the same length, and a reload finds it there by the sidebar's id and tries the move again.
 */
export function draftKeys(store: DraftStore) {
  const held = new Map<string, string>();
  return {
    keyOf(slot: string, sessionId: string): string {
      const kept = held.get(slot);
      if (kept) return kept;
      const key = adoptDraft(store, slot, sessionId);
      if (key !== slot) held.set(slot, key);
      return key;
    },
    /** The sidebar was made again as `to`: the key it falls back to follows it. Answers the box's key now, or null when it is the slot. */
    follow(slot: string, from: string, to: string): string | null {
      if (held.get(slot) !== from) return null;
      const text = store.get(from);
      if (text) {
        store.set(to, text);
        if (store.get(to) !== text) return from;
        store.set(from, '');
      }
      held.set(slot, to);
      return to;
    },
  };
}

/**
 * Why a message is not sent when another agent was picked and the sidebar has its own: given back unswapped, or asked
 * meanwhile (from another window) so it can no longer switch. The settings picked for the other agent do not fit it.
 */
export function switchRefusal(given: Agent, wanted: Agent): string | null {
  return given === wanted ? null
    : `This ${ASIDE_WORD} stays with ${AGENT_LABEL[given]}: a message was already on its way to it. Yours is still in the box.`;
}
