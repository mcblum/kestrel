import type { ChatMessage } from '@kestrel/agent-contract/model';

// A next step has a unique message id and cannot be reopened. An older live snapshot
// can arrive after the account copy (or the patch) that already recorded the reply.
function updated(previous: ChatMessage, incoming: ChatMessage): ChatMessage {
  if ((previous.reviewRevision ?? 0) > (incoming.reviewRevision ?? 0)) return previous;
  if (previous.next?.done && incoming.next && !incoming.next.done) return previous;
  return incoming;
}

/** Replace a message at its first matching id. New and unkeyed messages append in arrival order. */
export function mergeMessages(previous: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] {
  const next = [...previous];
  // Streaming one message needs no index. A whole snapshot would repeatedly scan the full conversation.
  if (incoming.length <= 1) {
    const message = incoming[0];
    if (!message) return next;
    const index = message.id === undefined ? -1 : next.findIndex(item => item.id === message.id);
    if (index < 0) next.push(message);
    else next[index] = updated(next[index]!, message);
    return next;
  }
  const positions = new Map<string, number>();
  next.forEach(({ id }, index) => {
    if (id !== undefined && !positions.has(id)) positions.set(id, index);
  });
  for (const message of incoming) {
    const index = message.id === undefined ? undefined : positions.get(message.id);
    if (index === undefined) {
      if (message.id !== undefined) positions.set(message.id, next.length);
      next.push(message);
    } else next[index] = updated(next[index]!, message);
  }
  return next;
}
