// An archived session's conversation read in place, read only (design/run-review, "Session access"): the transcript as
// this computer keeps it, opened at the occurrence that started the run, with no Restore, no message box and no card or
// message actions. Only for a session archived on this computer: one kept on another computer is never drawn here.
import { useEffect, useMemo, useRef } from 'react';
import { ChevronLeft } from 'lucide-react';
import { actions, useApp } from '../store.ts';
import { PageHeader } from '../pages/PageHeader.tsx';
import { PageSection } from './PageSection.tsx';
import { MessageList, type MessageListHandle } from './MessageList.tsx';
import { ReadOnlyTranscript } from './ReadOnlyTranscript.tsx';
import '../styles/run-report.css';

const nothing = () => undefined;
const following = () => false;

export function ArchivedChat({ sessionId, from, machine, back }: {
  sessionId: string; from: number | null; machine: string; back: { label: string; open: (newTab: boolean) => void };
}) {
  const archived = useApp((s) => s.workspace?.archived.sessions.find((x) => x.id === sessionId));
  const detail = useApp((s) => s.details.get(sessionId));
  useEffect(() => { if (archived && !archived.runsOn) actions.loadDetail(sessionId); }, [archived, sessionId]);
  const scroll = useRef<HTMLDivElement>(null);
  const list = useRef<MessageListHandle>(null);
  const messages = detail?.messages;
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
    {!archived ? <p className="note">This session is not archived on this computer, so its chat cannot be read here.</p>
      : archived.runsOn ? <p className="note">This chat is kept on another computer and has not been brought here.</p>
      : <PageSection title={day ? new Date(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Conversation'}>
        <div className="archived-chat">
          {/* Focusable so the keyboard scrolls it: nothing in a read-only transcript takes focus to scroll it there. */}
          <div className="archived-chat-body" ref={scroll} tabIndex={0} aria-label={`${title}, read only`}>
            {!messages ? <p className="muted">Loading conversation…</p> : messages.length === 0 ? <p className="muted">This session kept no messages.</p>
              // Read only, not inert: the text is read and selected; a card's buttons and a message's actions cannot be used.
              : <ReadOnlyTranscript label="Archived conversation, read only"><MessageList ref={list} scrollRef={scroll} isFollowing={following} initialTop={undefined} head={null}
                messages={messages} sessionId={sessionId} onChoice={nothing} onReply={nothing} onReuse={nothing}
                anchorAt={-1} anchored={null} working={false} workingText="" /></ReadOnlyTranscript>}
          </div>
        </div>
      </PageSection>}
  </>;
}
