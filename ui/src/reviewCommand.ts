import type { ChatMessage } from '@kestrel/agent-contract/model';

/**
 * The command a review is running now, from its live conversation: its text, null when none is running (the latest
 * command finished or the agent is between commands), undefined when the conversation is not known here.
 */
export function commandRunning(messages: readonly ChatMessage[] | undefined): string | null | undefined {
  if (!messages) return undefined;
  const message = messages.findLast(m => m.author === 'agent' && !m.notice && (m.activity?.length || m.text.trim()));
  const step = message?.activity?.findLast(item => item.icon === 'terminal' && item.text.trim());
  if (!step) return null;
  const live = step.status === 'running' || (step.status === undefined && !!message?.streaming);
  return live ? step.text.trim() : null;
}
