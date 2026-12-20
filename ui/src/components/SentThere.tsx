// A message sent to another computer of the account, drawn at once while that computer is asked (Matt, 2026-11-28:
// optimistic UI): the message as it will stand in the conversation, and "Connecting to …" where "Thinking" shows.
// A start that was refused or not answered says why in the same place. What is on its way is the store's
// `sentThere`; the real conversation takes its place when that computer answers.
import { memo } from 'react';
import { TriangleAlert } from 'lucide-react';
import { connectingTo } from '@kestrel/agent-contract/shared/start-computer';
import { appStore, setSentThere, useApp, type SentThere } from '../store.ts';
import { WorkingFoot } from './TurnFoot.tsx';
import { UserText } from './UserText.tsx';

/**
 * How long a message that computer accepted is still drawn here while its conversation has not shown it yet: it arrives
 * on the live channel a moment after the answer, and the page must not go blank in between.
 */
export const SENT_GRACE_MS = 15_000;

/** That computer took the message: it is drawn until its conversation here shows it (`SessionWorkspace`), at most a little longer. */
export function sentUntilShown(key: string, sent: SentThere): void {
  setSentThere(key, sent);
  setTimeout(() => {
    if (appStore.get().sentThere.get(key) === sent) setSentThere(key, null);
  }, SENT_GRACE_MS);
}

export const SentThereMessage = memo(function SentThereMessage({ sent }: { sent: SentThere }) {
  return (
    <div className="sent-there">
      <div className="chat-message mine">
        <UserText text={sent.text} />
      </div>
      {sent.error ? (
        <div className="chat-message chat-error" role="alert">
          <TriangleAlert aria-hidden /> {sent.error}
        </div>
      ) : (
        <WorkingFoot text={connectingTo(sent.machine)} />
      )}
    </div>
  );
});

/** Replies waiting for the live conversation, on this computer or another. */
export function PendingReplies({ sessionId, machine }: { sessionId: string; machine?: string | null }) {
  const pending = useApp(s => s.pendingReplies.get(sessionId));
  if (!pending?.length) return null;
  return <div className="sent-there" aria-live="polite">
    {pending.map(reply => <div key={reply.key} className="chat-message mine">
      {reply.text && <UserText text={reply.text} />}
      <div className="turn-foot sent-foot">
        {reply.files > 0 && <span>{reply.files} {reply.files === 1 ? 'attachment' : 'attachments'}</span>}
        <span>{machine ? connectingTo(machine) : 'Sending…'}</span>
      </div>
    </div>)}
  </div>;
}
