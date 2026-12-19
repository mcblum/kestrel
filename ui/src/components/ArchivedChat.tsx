// An archived session's conversation read in place, read only (design/run-review, "Session access"), opened at the
// occurrence that started the run, with no Restore, no message box and no card or message actions. Read on any computer
// of the account: one archived on another computer opens from the copy kept here, and that computer, which keeps the
// archive, is asked for the rest (remote-conversation.ts); a load that fails says why, with Try again.
import { useEffect, useMemo, useRef } from 'react';
import { ChevronLeft } from 'lucide-react';
import { mergeMessages } from '@kestrel/server/merge-messages';
import { notAnsweredText } from '@kestrel/agent-contract/shared/machines';
import { actions, useApp } from '../store.ts';
import { useBehindRetry } from '../behindRetry.ts';
import { PageHeader } from '../pages/PageHeader.tsx';
import { PageSection } from './PageSection.tsx';
import { MessageList, type MessageListHandle } from './MessageList.tsx';
import { ReadOnlyTranscript } from './ReadOnlyTranscript.tsx';
import '../styles/run-report.css';
import '../styles/machines.css';

const nothing = () => undefined;
const following = () => false;

export function ArchivedChat({ sessionId, from, machine, back }: {
  sessionId: string; from: number | null; machine: string; back: { label: string; open: (newTab: boolean) => void };
}) {
  const archived = useApp((s) => s.workspace?.archived.sessions.find((x) => x.id === sessionId));
  const detail = useApp((s) => s.details.get(sessionId));
  const failure = useApp((s) => s.detailFailures.get(sessionId));
  const live = useApp((s) => s.live.get(sessionId));
  const elsewhere = Boolean(archived?.runsOn);
  useEffect(() => { if (archived) actions.loadDetail(sessionId); }, [archived, sessionId]);
  // What its computer answers arrives on the session's live channel, laid over the copy kept here.
  useEffect(() => (elsewhere ? actions.watch(sessionId) : undefined), [elsewhere, sessionId]);
  // The copy kept here is behind what its computer has: read again a few times; Try again asks that computer afresh.
  const behind = detail?.remote?.current === false;
  const askAgain = useBehindRetry(sessionId, behind);
  const tryAgain = () => (elsewhere ? askAgain() : actions.loadDetail(sessionId, true));
  const scroll = useRef<HTMLDivElement>(null);
  const list = useRef<MessageListHandle>(null);
  const messages = useMemo(() => (detail && elsewhere && live?.messages.length ? mergeMessages(detail.messages, live.messages) : detail?.messages),
    [detail, elsewhere, live]);
  const unanswered = behind && detail?.remote?.reachable === false;
  // The first message of this occurrence: a reused session holds earlier runs before it.
  const start = useMemo(() => (from === null || !messages ? -1 : messages.findIndex((m) => (m.at ?? 0) >= from)), [messages, from]);
  useEffect(() => {
    const id = start > 0 ? messages?.[start]?.id : undefined;
    if (id) requestAnimationFrame(() => list.current?.scrollToMessage(id));
  }, [start, messages]);
  const title = archived?.title ?? 'Archived session';
  const day = messages?.[Math.max(start, 0)]?.at;
  return <>
    <div className="report-back"><a role="link" tabIndex={0} onClick={(e) => back.open(e.metaKey || e.ctrlKey || e.shiftKey)}><ChevronLeft size={15} aria-hidden />{back.label}</a></div>
    <PageHeader title={title} line={`Archived session · Read only · ${machine}`} />
    {!archived ? <p className="note">This session is not archived, so it is not read here. Open it from the sidebar.</p>
      : failure && !messages ? <div className="remote-as-of" role="alert"><span>The conversation could not be loaded: {failure}</span>
        <button type="button" className="secondary-button small" onClick={tryAgain}>Try again</button></div>
      : <>{unanswered && detail?.remote && <div className="remote-as-of" role="status"><span>{notAnsweredText(machine, detail.remote.asOf)}</span>
        <button type="button" className="secondary-button small" onClick={tryAgain}>Try again</button></div>}
      <PageSection title={day ? new Date(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Conversation'}>
        <div className="archived-chat">
          {/* Focusable so the keyboard scrolls it: nothing in a read-only transcript takes focus to scroll it there. */}
          <div className="archived-chat-body" ref={scroll} tabIndex={0} aria-label={`${title}, read only`}>
            {!messages ? <p className="muted">Loading conversation…</p>
              : messages.length === 0 ? <p className="muted">{!behind ? 'This session kept no messages.' : unanswered ? `No copy of this conversation is on this computer, and ${machine} did not answer.` : `Reading this conversation from ${machine}…`}</p>
              // Read only, not inert: the text is read and selected; a card's buttons and a message's actions cannot be used.
              : <ReadOnlyTranscript label="Archived conversation, read only"><MessageList ref={list} scrollRef={scroll} isFollowing={following} initialTop={undefined} head={null}
                messages={messages} sessionId={sessionId} onChoice={nothing} onReply={nothing} onReuse={nothing}
                anchorAt={-1} anchored={null} working={false} workingText="" /></ReadOnlyTranscript>}
          </div>
        </div>
      </PageSection></>}
  </>;
}
