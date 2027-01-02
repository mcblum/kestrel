import { InteractionCard } from './InteractionCard.tsx';
// What the agent leaves in the conversation besides text: its task list, a file it made for
// you, and the next-step box at the end of a turn.
import { memo, useState } from 'react';
import { showInManager } from '../platform.ts';
import { ArrowUpRight, Check, FileText, FolderOpen, ListChecks } from 'lucide-react';
import { CardRow, SummaryCard, useInlineCards } from './InlineCard.tsx';
import type { FileCard, NextStep, TodoItem } from '@kestrel/agent-contract/core';
import { Markdown } from './Markdown.tsx';
import { RunWords } from './RunRef.tsx';
import { Thumb } from './Pictures.tsx';
import { CopyButton } from './CopyButton.tsx';
import { actions, submitCard, useApp, useCardSubmission, type ReplyResult } from '../store.ts';
import { opener, openSession } from '../route.ts';
import { viewableKind } from '@kestrel/code-review';
import { fileOpener } from '../sessionView.ts';

// ---- task list --------------------------------------------------------------------------

function TodoMark({ status }: { status: TodoItem['status'] }) {
  if (status === 'completed') return <Check className="todo-mark" aria-hidden />;
  if (status === 'in_progress') return <span className="todo-mark working-pulse" aria-hidden />;
  return <span className="todo-mark todo-circle" aria-hidden />;
}

const STATUS_LABEL = { completed: 'done', in_progress: 'in progress', pending: 'to do' } as const;

function TodoList({ todos }: { todos: readonly TodoItem[] }) {
  return (
    <ul className="todo-list">
      {todos.map((t, i) => (
        <li key={t.id ?? i} className={`todo-${t.status}`}>
          <span className="todo-slot">
            <TodoMark status={t.status} />
          </span>
          <span className="todo-text">
            {t.text}
            <span className="visually-hidden"> ({STATUS_LABEL[t.status]})</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The agent's checklist. Once every item is done it folds to one line that opens on click. */
export const TodoCard = memo(function TodoCard({ todos }: { todos: readonly TodoItem[] }) {
  const done = todos.filter((t) => t.status === 'completed').length;
  if (todos.length > 0 && done === todos.length)
    return (
      <details className="tool-activity todo-folded">
        <summary>
          <Check aria-hidden />
          <span className="step-summary">
            {todos.length} {todos.length === 1 ? 'task' : 'tasks'} done
          </span>
        </summary>
        <TodoList todos={todos} />
      </details>
    );
  return (
    <div className="todo-card" role="group" aria-label="Tasks">
      <div className="todo-head">
        Tasks · {done} of {todos.length}
      </div>
      <TodoList todos={todos} />
    </div>
  );
});

/** The agent's checklist as a card: in the transcript, one row once every item is done, else its count as the card's status. */
export function TaskListCard({ todos }: { todos: readonly TodoItem[] }) {
  const inline = useInlineCards();
  const done = todos.filter((t) => t.status === 'completed').length;
  if (!inline) return <InteractionCard compact title="Task list" icon={<ListChecks />} acknowledge><TodoCard todos={todos} /></InteractionCard>;
  if (done === todos.length)
    return (
      <CardRow foldKey="tasks" icon={<Check aria-hidden />} summary={`${todos.length} ${todos.length === 1 ? 'task' : 'tasks'} done`}>
        <TodoList todos={todos} />
      </CardRow>
    );
  return (
    <InteractionCard title="Task list" icon={<ListChecks />} foldKey="tasks" label={<><ListChecks aria-hidden />Tasks</>} status={{ text: `${done} of ${todos.length} done` }} acknowledge>
      <TodoList todos={todos} />
    </InteractionCard>
  );
}

// ---- a file the agent made --------------------------------------------------------------

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${UNITS[unit]}`;
}

/**
 * A file the agent made, as a card. In the transcript a file the viewer can open is a summary (design/card-style-guide/
 * inline.md): its type and size, its name as the subject, its caption, and Open, with reveal and copy beside it and an
 * image's thumbnail under it. One the viewer cannot open keeps its path in an expanded card.
 */
export function FileCardShell({ file, sessionId }: { file: FileCard; sessionId: string }) {
  const inline = useInlineCards();
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1];
  if (inline && viewableKind(file.name)) return <FileSummary file={file} sessionId={sessionId} ext={ext} />;
  return (
    <InteractionCard title={file.name} icon={<FileText />} foldKey={`file:${file.path}`} label={inline ? <><FileText aria-hidden />File</> : undefined}
      status={inline && ext ? { text: [ext.toUpperCase(), file.bytes !== undefined ? formatBytes(file.bytes) : null].filter(Boolean).join(' · ') } : undefined} acknowledge={inline}>
      <FileCardView file={file} sessionId={sessionId} />
    </InteractionCard>
  );
}

function FileSummary({ file, sessionId, ext }: { file: FileCard; sessionId: string; ext: string | undefined }) {
  const status = [ext?.toUpperCase(), file.bytes !== undefined ? formatBytes(file.bytes) : null].filter(Boolean).join(' · ');
  return (
    <SummaryCard className="file-summary" icon={<FileText aria-hidden />} type="File" status={status ? { text: status } : undefined}
      subject={file.name} meta={file.caption}
      action={<>
        <button type="button" className="secondary-button" title={`Open ${file.path} in a tab`} aria-label={`Open ${file.name}`} {...fileOpener(sessionId, file.path)}>Open</button>
        <button type="button" className="copy-button" aria-label={showInManager()} onClick={() => void actions.revealFile(file.path, sessionId)}>
          <FolderOpen aria-hidden />
        </button>
        <CopyButton value={file.path} label="path" />
      </>}
      below={IMAGE_EXT.test(file.name) && (
        <div className="thumb-row card-summary-thumbs">
          <Thumb sessionId={sessionId} kind="raw" name={file.path} alt={file.name} quiet />
        </div>
      )} />
  );
}

export const FileCardView = memo(function FileCardView({ file, sessionId }: { file: FileCard; sessionId: string }) {
  const note = file.caption ?? (file.bytes !== undefined ? formatBytes(file.bytes) : null);
  // In the transcript the card's subject already names the file: its row offers Open instead of repeating it.
  const inline = useInlineCards();
  return (
    <div className={`file-card${inline ? ' file-card-inline' : ''}`}>
      <div className="file-card-row">
        {!inline && <FileText className="file-card-icon" aria-hidden />}
        {inline ? (viewableKind(file.name) ? (
          <button type="button" className="secondary-button small" title={`Open ${file.path} in a tab`} {...fileOpener(sessionId, file.path)}>
            Open
          </button>
        ) : (
          <span className="file-card-path" title={file.path}>{file.path}</span>
        )) : viewableKind(file.name) ? (
          <button type="button" className="file-card-name file-card-open" title={`Open ${file.path} in a tab`} {...fileOpener(sessionId, file.path)}>
            {file.name}
          </button>
        ) : (
          <span className="file-card-name" title={file.path}>
            {file.name}
          </span>
        )}
        {note && <span className="file-card-note">{note}</span>}
        <span className="file-card-actions">
          <button type="button" className="copy-button" aria-label={showInManager()} onClick={() => void actions.revealFile(file.path, sessionId)}>
            <FolderOpen aria-hidden />
          </button>
          <CopyButton value={file.path} label="path" />
        </span>
      </div>
      {IMAGE_EXT.test(file.name) && (
        <div className="thumb-row">
          <Thumb sessionId={sessionId} kind="raw" name={file.path} alt={file.name} quiet />
        </div>
      )}
    </div>
  );
});

// ---- next step --------------------------------------------------------------------------

/** A session the question is about (its report or review started the turn): opens it. Nothing when it is gone. */
function AboutLink({ id }: { id: string }) {
  const title = useApp((s) => s.sessionsById.get(id)?.title);
  if (!title) return null;
  return (
    <button type="button" className="next-about-link" title="Open that session to see what this is about" {...opener((newTab) => openSession(id, newTab))}>
      <span>{title}</span>
      <ArrowUpRight size={12} aria-hidden />
    </button>
  );
}

/** The sessions a question follows from, each a press away. */
export function NextAbout({ about }: { about: readonly string[] | undefined }) {
  if (!about?.length) return null;
  return (
    <div className="next-about">
      <span>This follows from</span>
      {about.map((id) => <AboutLink key={id} id={id} />)}
    </div>
  );
}

/** Closes a next step's question. */
export const DISMISS_NEXT = { label: 'Dismiss', effect: 'Dismiss this question without sending a reply.' } as const;

/** Whether a reply to this next step is on its way, or held in the session's queue: the card and the feed's post alike. */
export function useNextStepReply(sessionId: string, messageId: string | undefined, next: Pick<NextStep, 'done'> | undefined) {
  const submission = useCardSubmission(sessionId, 'next', messageId ?? '');
  // The queue owns a held answer. Removing it makes both views actionable again.
  const held = useApp(s => messageId && next && !next.done
    ? (s.live.get(sessionId)?.queue ?? s.details.get(sessionId)?.queue)?.items.find(m => m.nextStepId === messageId)?.text
    : undefined);
  return { submission, held, busy: !!submission || !!held };
}

/** The replies the agent suggests, its recommendation last. */
export function NextReplies({ next, state, onReply }: { next: NextStep; state: ReturnType<typeof useNextStepReply>; onReply: (text: string) => void }) {
  return <>{[...next.replies.slice(1), ...next.replies.slice(0, 1)].map((reply, i) => (
    <button type="button" key={reply} className={i === next.replies.length - 1 ? 'primary-button' : 'secondary-button'} disabled={state.busy} onClick={() => onReply(reply)}>
      {state.held === reply ? 'Queued' : state.submission?.optionId === reply ? 'Sending…' : reply}
    </button>
  ))}</>;
}

/** What the agent kept behind its recap, one press away: the same words the feed's post has. */
function NextDetails({ text, sessionId }: { text: string; sessionId: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'More context'}</button>
    {open && <div className="next-recap prose"><Markdown text={text} sessionId={sessionId} runs /></div>}
  </>;
}

/** Where the turn left things, and the replies the agent suggests. Spent once you have replied. */
export function NextStepBox({ next, messageId, sessionId, onReply }: {
  next: NextStep; messageId?: string; sessionId: string; onReply: (text: string) => Promise<ReplyResult> | void;
}) {
  const state = useNextStepReply(sessionId, messageId, next);
  const { submission, held } = state;
  const replyToStep = (text: string) => {
    if (!messageId) return void onReply(text);
    void submitCard(sessionId, 'next', messageId, text, async () => onReply(text), accepted => accepted === true);
  };
  const live = !next.done && next.replies.length > 0;
  const inline = useInlineCards();
  if (next.cancelled || (live && submission?.sent)) return null;
  const cancelId = live && messageId;
  // The question while it is open, else the one line the agent wrote. A headline the title does not say leads the recap.
  const title = next.done ? undefined : next.ask ?? next.headline;
  const lead = next.headline && next.headline !== title ? next.headline : undefined;
  return (
    <InteractionCard compact="wrap" icon={<ArrowUpRight />} title={title ?? 'Next step'} heading={title && <RunWords text={title} />} label={title ? 'Next step' : undefined} foldKey="next" busy={state.busy}
      status={live && held ? { text: 'Reply queued' } : inline ? (live ? { text: 'Waiting on you', waiting: true } : { text: next.done ? 'Replied' : 'Done' }) : undefined}
      defaultFolded={next.done}
      cancel={cancelId ? DISMISS_NEXT : undefined}
      onExit={cancelId ? () => void actions.cancelNextStep(sessionId, cancelId) : undefined}
      acknowledge={!live}
      footer={live && <div className="interaction-card-actions">
        <NextReplies next={next} state={state} onReply={replyToStep} />
      </div>}>
      <div className="next-recap prose">{lead && <p><strong><RunWords text={lead} /></strong></p>}<Markdown text={next.recap} sessionId={sessionId} runs /></div>
      {next.details && <NextDetails text={next.details} sessionId={sessionId} />}
      {live && <NextAbout about={next.about} />}
    </InteractionCard>
  );
}
