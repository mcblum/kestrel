// Writing back to a session of a run where its words are read: the question card's own field and button.
import type { ReactNode } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { useCardSetting, saveCardSetting } from '../../cardMinimized.ts';
import { TypedAnswer } from '../../components/Decisions.tsx';
import { CardCancelRow } from '../../components/InteractionCard.tsx';
import { useApp } from '../../store.ts';
import { replyDraftKey, replyInRun, useRunReplies } from './run-replies.ts';
import type { RunReply } from './run-words.ts';

const SENT: Record<RunReply['stage'], string> = { sending: 'Sending to', sent: 'Sent to', queued: 'Queued for' };

/** `aside`: what else can be done instead, before the button that sends. */
export function ReplyField({ session, from, aside }: { session: string; from: RunReply['from']; aside?: ReactNode }) {
  const title = useApp((s) => s.sessionsById.get(session)?.title);
  const key = replyDraftKey(session);
  const text = useCardSetting(key, '');
  const isBusy = useRunReplies().get(session)?.stage === 'sending';
  const send = () => void replyInRun(session, text, from);
  return <div className="run-card"><div className="card-bare" role="group" aria-label={`Reply to ${title ?? 'its session'}`}>
    <TypedAnswer label={`Reply to ${title ?? 'its session'}`} placeholder="Write a reply…" value={text} disabled={isBusy} onChange={(value) => saveCardSetting(key, value)} onEnter={send} />
    <CardCancelRow cancel={aside}><div className="interaction-card-actions"><button type="button" className="primary-button" disabled={isBusy || !text.trim()} onClick={send}>Send reply</button></div></CardCancelRow>
  </div></div>;
}

/** What was written back, while its session has it. */
export function ReplySent({ session, reply }: { session: string; reply: RunReply }) {
  const title = useApp((s) => s.sessionsById.get(session)?.title);
  return <p className="run-receipt" role="status">{reply.stage === 'sending' ? <LoaderCircle className="plan-spin" aria-hidden /> : <Check aria-hidden />}{SENT[reply.stage]} {title ?? 'its session'} · {reply.text}</p>;
}
