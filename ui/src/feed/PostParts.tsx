// The pieces of a post that are the same whatever it asks: where it is from, when and what it is, its pictures, the
// parts of one piece of work, and the reply box. Each is a shipped control given a post's words.
import { ArrowUpRight, ChevronDown, ChevronUp, CircleCheck, Folder, Reply } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FileCard, SessionView } from '@kestrel/agent-contract/core';
import { FEED_KIND_LABEL, resultContent, type FeedKind, type FeedPost } from '@kestrel/navigation';
import { markdownToText } from '@kestrel/conversation';
import { useSessionTint } from '../colours.ts';
import { useSessionMessages } from '../components/MirroredCards.tsx';
import { ThumbButton } from '../components/Thumb.tsx';
import { useViewer } from '../components/PictureViewer.tsx';
import type { PictureRef } from '../components/useBlobUrl.ts';
import { projectName } from '../labels.ts';
import { opener } from '../route.ts';
import { drafts, useApp } from '../store.ts';
import { feedDraftId, openPost, type Told } from './feedActions.ts';

const NO_PROJECTS: readonly never[] = [];
const DAY_MS = 24 * 60 * 60_000;

/** A post's time as the reader writes one: the hour today, the day with it before that. */
export function postTime(at: number, now = Date.now()): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (new Date(now).toDateString() === when.toDateString()) return time;
  const day = when.toLocaleDateString(undefined, now - at < 6 * DAY_MS ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
  return `${day} ${time}`;
}

/** The project, tinted as everywhere, and the session, opening at what the post is about. */
export function PostSource({ post, told, session, at }: { post: FeedPost; told: Told; session: SessionView; at?: string }) {
  const project = useApp((s) => projectName(session, s.workspace?.projects ?? NO_PROJECTS));
  const workstream = useApp((s) => (post.type === 'result' && post.workstreamId
    ? [...(s.workspace?.workstreams ?? []), ...(s.workspace?.archivedWorkstreams ?? [])].find((w) => w.id === post.workstreamId)?.name : undefined));
  const tint = useSessionTint(session);
  return (
    <span className="feed-source">
      <span className="feed-project"><Folder aria-hidden className={`feed-folder${tint.className}`} style={tint.style} />{project}</span>
      <span aria-hidden className="feed-slash">/</span>
      <button type="button" className="link-button feed-session" aria-label={`Open session: ${session.title}`} {...opener((newTab) => openPost(post, told, session.id, at, newTab))}>
        <span className="feed-session-name">{workstream ?? session.title}</span><ArrowUpRight aria-hidden />
      </button>
    </span>
  );
}

const TONE: Partial<Record<FeedKind, string>> = { result: 'green', interrupted: 'amber', stopped: 'idle' };

/** The dot is the new mark: gone once the post's session is read, though the post may still wait. */
export function PostMeta({ at, kind, handled, unread }: { at: number; kind: FeedKind; handled?: boolean; unread?: boolean }) {
  return (
    <span className="feed-meta">
      <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{postTime(at)}</time>
      {handled ? <CircleCheck aria-hidden /> : unread && <span className={`status-dot ${TONE[kind] ?? 'amber'}`} role="img" aria-label="New" title="New" />}
      <span className={!handled && kind === 'failed' ? 'pr-tone-red' : undefined}>{handled ? 'Handled' : FEED_KIND_LABEL[kind]}</span>
    </span>
  );
}

/** The control that opens and closes what is behind a post. */
export function Expander({ open, more, onClick, controls }: { open: boolean; more: string; onClick: () => void; controls?: string }) {
  const Icon = open ? ChevronUp : ChevronDown;
  return <button type="button" className="link-button feed-link" aria-expanded={open} aria-controls={controls} onClick={onClick}>{open ? 'Show less' : more}<Icon aria-hidden /></button>;
}

export function ReplyLink({ onClick }: { onClick: () => void }) {
  return <button type="button" className="link-button feed-link" aria-expanded={false} onClick={onClick}><Reply aria-hidden />Reply</button>;
}

/** One picture across the post, or several side by side; each opens the app's viewer, or what `onOpen` opens for it. */
export function PostPictures({ pictures, onOpen }: { pictures: readonly PictureRef[]; onOpen?: (index: number) => void }) {
  const { open, viewer } = useViewer(pictures as PictureRef[]);
  if (pictures.length === 0) return null;
  return (
    <div className="feed-pictures" data-count={Math.min(pictures.length, 3)}>
      {pictures.map((p, i) => <ThumbButton key={`${p.sessionId}:${p.name}`} picture={p} onOpen={(el) => (onOpen ? onOpen(i) : open(i, el))} />)}
      {viewer}
    </div>
  );
}

export const filePictures = (sessionId: string, files: readonly FileCard[]): PictureRef[] => files.map((f) => ({ sessionId, kind: 'raw', name: f.path, alt: f.caption ?? f.name }));

/** One part of a piece of work several sessions finished: its session, and what it came to. */
function PartRow({ post, told, session, reading }: { post: FeedPost; told: Told; session: SessionView; reading: boolean }) {
  const messages = useSessionMessages(session, reading);
  const content = messages && resultContent(messages, session, markdownToText);
  const says = content && content.headline !== session.title ? content.headline : undefined;
  return (
    <li>
      <button type="button" className="link-button feed-session" aria-label={`Open session: ${session.title}`} {...opener((newTab) => openPost(post, told, session.id, content?.at, newTab))}>
        <span className="feed-session-name">{session.title}</span><ArrowUpRight aria-hidden />
      </button>
      {says && <span className="feed-part-says">{says}</span>}
    </li>
  );
}

export function PostPieces({ post, told, reading }: { post: Extract<FeedPost, { type: 'result' }>; told: Told; reading: boolean }) {
  const byId = useApp((s) => s.sessionsById);
  // Named by its workstream, the post lists every part; under its lead's own name, the others.
  const parts = (post.workstreamId ? post.sessionIds : post.sessionIds.slice(1)).flatMap((id) => byId.get(id) ?? []);
  if (parts.length === 0) return null;
  return <ul className="feed-parts" aria-label="Parts">{parts.map((s) => <PartRow key={s.id} post={post} told={told} session={s} reading={reading} />)}</ul>;
}

/** What is typed in a post, kept as every draft is: by what the post is about. */
export function usePostDraft(post: FeedPost): readonly [string, (text: string) => void] {
  const id = feedDraftId(post);
  const [text, setText] = useState(() => drafts.get(id));
  useEffect(() => {
    setText(drafts.get(id));
    return drafts.subscribe(id, setText);
  }, [id]);
  return [text, (value) => {
    setText(value);
    drafts.set(id, value);
  }];
}

/** Words of the user's own, in the post. `send` returns nothing: the post answers for it (feedActions.ts). */
export function ReplyBox({ post, label, sendLabel, opened, onSend, onCancel }: {
  post: FeedPost; label: string; sendLabel: string;
  /** Opened by the user just now: it takes the cursor. One that was open already, or is the only answer, does not. */
  opened: boolean;
  onSend: (text: string) => void; onCancel?: () => void;
}) {
  const [text, setText] = usePostDraft(post);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (opened) box.current?.focus({ preventScroll: true });
    // Only as it appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const send = () => text.trim() && onSend(text.trim());
  return (
    <div className="feed-reply">
      <textarea ref={box} className="form-control" rows={3} aria-label={label} placeholder={label} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
          if (e.key === 'Escape' && onCancel) { e.stopPropagation(); onCancel(); }
        }} />
      <div className="interaction-card-actions">
        {onCancel && <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>}
        <button type="button" className="primary-button" disabled={!text.trim()} onClick={send}>{sendLabel}</button>
      </div>
    </div>
  );
}
