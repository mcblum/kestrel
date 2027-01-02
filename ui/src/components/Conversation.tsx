import { InteractionCard } from './InteractionCard.tsx';
import { ResultRow, SummaryCard, TranscriptCards } from './InlineCard.tsx';
import { opener, openSession } from '../route.ts';
import { ScopeReceiptCard } from '../scope/ScopeReceiptCard.tsx';
import { ImportedCard } from './ImportedCard.tsx';
import { CompactedCard } from './CompactedCard.tsx';
import { openFrom } from './controls/anchor.ts';
import { stepNote, stepsNote, stepsSummary } from '@kestrel/conversation';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, Import, Shapes, CornerDownLeft, FileDiff, Info, MessageSquareText, Plane, Split, Square, Terminal, TriangleAlert, X } from 'lucide-react';
import { isDisengagedLine } from '@kestrel/agent-contract/reviews';
import { noteLine } from '@kestrel/agent-contract/sessions';
import { messagePreview } from '@kestrel/agent-contract/sessions';
import { setExpanded, useExpanded } from '../expandedMessages.ts';
import type { ChatActivity, ChatMessage } from '@kestrel/agent-contract/core';
import { legacyReport } from '@kestrel/agent-contract/delegation';
import { DelegationReportCard } from './DelegationReport.tsx';
import { RoleProposal } from '../onboarding/RoleProposal.tsx';
import { guideLinks } from '../onboarding/links.ts';
import { Markdown } from './Markdown.tsx';
import { SentFoot } from './SentFoot.tsx';
import { UserText } from './UserText.tsx';
import { InputCardView } from './Decisions.tsx';
import { FileCardShell, NextStepBox, TaskListCard } from './Cards.tsx';
import { ArtifactCardShell, ArtifactReceiptRow } from './ArtifactCard.tsx';
import { ReviewReplyLine } from './ReviewReplyCard.tsx';
import { RoundFindingsCard } from './RoundFindingsCard.tsx';
import { ReviewEndLine } from './ReviewEndCard.tsx';
import { StartedHere } from './Lineage.tsx';
import { WidgetView } from './Widget.tsx';
import { Pictures } from './Pictures.tsx';
import { SuggestionLine } from './SuggestionCard.tsx';
import { DesignReview } from './DesignReview.tsx';
import { GateSuggestionReceipt } from './WorkflowAskCard.tsx';
import { RunHistoryList } from '../factories/RunHistoryList.tsx';
import { GATE_KIND } from '@kestrel/factories';
import { VerifyReport } from './VerifyReport.tsx';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { VERIFY_KIND } from '@kestrel/agent-contract/reviews';
import { SignInOffer } from './SignIn.tsx';
import { drafts, type AttachmentRefs, type ReplyResult } from '../store.ts';
import { SentAttachments } from './attachments/SentAttachments.tsx';
import { useAttachments } from './attachments/useAttachments.tsx';
import { MessageInput, type MessageInputHandle } from './MessageInput.tsx';
import { useSlashMenu } from './useSlashMenu.tsx';
import type { SlashCommand } from '@kestrel/agent-contract';

import { focusChange } from '../changesFocus.ts';

const ACTIVITY_ICON = { check: Check, 'file-diff': FileDiff, terminal: Terminal, split: Split, 'arrow-right': ArrowRight } as const;

/** The tools a message used, folded to one line once they have all finished. */
/**
 * One tool line. An edit that names its files opens the Changes pane at the first one's diff. When
 * Kestrel refused the step, or let it through though it would have refused it, the reason is shown
 * under the line as text (shared/steps-summary.ts `stepNote`), not only as a tooltip.
 */
function StepLine({ step, sessionId }: { step: ChatActivity; sessionId?: string }) {
  const note = stepNote(step);
  const warned = note?.kind === 'warning';
  // Only a finished step may wear its own icon (which can be a tick): a failed one is an X, a stopped one the stop square, a warned one the warning sign.
  const Icon = step.status === 'failed' ? X : step.status === 'stopped' ? Square : warned ? TriangleAlert : ACTIVITY_ICON[step.icon];
  const path = step.status !== 'failed' && sessionId ? step.paths?.[0] : undefined;
  const state = warned ? 'activity-warning' : step.status ? `activity-${step.status}` : '';
  return (
    <span className={`step-line ${state}`} title={note ? undefined : step.detail}>
      <span className="step-head">
        <Icon aria-hidden />
        {path && sessionId ? (
          <button type="button" className="step-file" title={`Show the diff of ${path}`} onClick={() => focusChange(sessionId, path)}>
            {step.text}
          </button>
        ) : (
          step.text
        )}
      </span>
      {note && <span className="step-reason">{note.text}</span>}
    </span>
  );
}

type StepsEnd = 'running' | 'failed' | 'stopped' | 'warning' | 'done';

/** How a series of steps stands, for its folded line: the tick only when every step finished and none went through that Kestrel would have refused. */
function stepsEnd(activity: readonly ChatActivity[]): StepsEnd {
  if (activity.some((a) => a.status === 'running')) return 'running';
  if (activity.some((a) => a.status === 'failed')) return 'failed';
  if (activity.some((a) => a.status === 'stopped')) return 'stopped';
  return activity.some((a) => a.warning) ? 'warning' : 'done';
}

const END_MARK: Record<StepsEnd, ReactNode> = {
  running: <span className="working-pulse" aria-hidden />,
  failed: <X aria-hidden />,
  stopped: <Square aria-label="Stopped before it finished" />,
  warning: <TriangleAlert aria-label="Made, though Kestrel would have refused it" />,
  done: <Check aria-hidden />,
};

export function Steps({ activity, sessionId }: { activity: ChatActivity[]; /** Lets an edit line open its diff. */ sessionId?: string }) {
  const end = stepsEnd(activity);
  const last = activity.at(-1)!;
  // While it runs: what it is doing now. Afterwards: what was done (shared/steps-summary), never a bare count.
  const summary = end === 'running' ? last.text : stepsSummary(activity);
  // A Kestrel refusal or warning shows one line of its reason on the folded row, so it is seen without opening it.
  const note = end === 'running' ? null : stepsNote(activity);
  return (
    <details className="tool-activity">
      <summary className={`${end === 'failed' || end === 'stopped' || end === 'warning' ? `activity-${end}` : ''}${note ? ' with-note' : ''}`}>
        {END_MARK[end]}
        <span className="step-summary">{summary}</span>
        <ChevronDown className="step-chevron" aria-hidden />
        {note && <span className="step-note">{note.line}</span>}
      </summary>
      <div className="step-list">
        {activity.map((a, i) => (
          <StepLine key={a.id ?? i} step={a} sessionId={sessionId} />
        ))}
      </div>
    </details>
  );
}

/** Whether an agent message has anything to show. A turn where it only thought leaves nothing. */
function hasContent(m: ChatMessage): boolean {
  return Boolean(m.text || m.activity?.length || m.input || m.question || m.todos?.length || m.widget || m.file || m.artifact || m.artifactReceipt || m.review || m.roundFindings || m.next || m.started || m.scope || m.imported || m.compacted || m.images?.length);
}

export type ConversationReply = (text: string, source?: 'next') => Promise<ReplyResult> | void;

interface MessageProps {
  message: ChatMessage;
  sessionId: string;
  /** Puts a suggested answer in the composer to edit. */
  onChoice: (choice: string) => void;
  /** Sends a reply now (a next-step button, or a widget's sendPrompt). */
  onReply: ConversationReply;
  /** Put a sent message back in the message box to edit. Absent where there is no box (a folded group). */
  onReuse?: (text: string) => void;
  /** Its tool lines are drawn in the fold that follows it (shared/conversation-folds.ts, `lead`). */
  withoutSteps?: boolean;
}

/** Show all / Show less on a long message from another session, which opens or folds it in place. */
function ShowAllToggle({ sessionId, messageId, expanded }: { sessionId: string; messageId: string; expanded: boolean }) {
  return (
    <button type="button" className="link-button message-fold" aria-expanded={expanded} onClick={() => setExpanded(sessionId, messageId, !expanded)}>
      {expanded ? 'Show less' : 'Show all'}
    </button>
  );
}

/**
 * A long message from another session (a report back, a hand-back, work it sent, a note, a child's brief)
 * is drawn as its first part with Show all (shared/message-preview.ts); the text to draw and the toggle,
 * or the whole text and no toggle. Whether it is open is this window's (expandedMessages.ts).
 */
function useFolded(message: ChatMessage, sessionId: string): { text: string; toggle: ReactNode } {
  const preview = useMemo(() => (message.id ? messagePreview(message) : null), [message]);
  const expanded = useExpanded(sessionId, message.id);
  if (preview === null || !message.id) return { text: message.text, toggle: null };
  return { text: expanded ? message.text : `${preview} …`, toggle: <ShowAllToggle sessionId={sessionId} messageId={message.id} expanded={expanded} /> };
}

/** One message, its cards in the transcript's inline shell, their folds remembered by this session and message. */
export const Message = memo(function Message(props: MessageProps) {
  return (
    <TranscriptCards scope={`${props.sessionId}:${props.message.id ?? props.message.sentAt ?? 'message'}`}>
      <MessageBody {...props} />
    </TranscriptCards>
  );
});

/** One message. Yours sit on the right in a bubble; the agent's run down the left, unlabelled. */
function MessageBody({ message, sessionId, onChoice, onReply, onReuse, withoutSteps }: MessageProps) {
  const mine = message.author === 'you';
  const scripted = message.id?.startsWith('onboarding-');
  const source = useMemo(() => (message.id ? { sessionId, messageId: message.id } : undefined), [sessionId, message.id]);
  const folded = useFolded(message, sessionId);
  // Start warnings stored by earlier builds; they now go to the agent output log instead.
  if (message.notice === 'warning' && message.id?.startsWith('warning-')) return null;
  const report = message.delegationReport ? { report: message.delegationReport, metadata: message.text } : legacyReport(message);
  if (report) return <DelegationReportCard {...report} />;
  // A note from another session (shared/notes.ts): a summary naming who it is from, its words, and Open on that session.
  if (message.from) {
    const lead = noteLine(message.from.title, '');
    const from = message.from;
    return (
      <SummaryCard className="chat-note" role="note" icon={<MessageSquareText aria-hidden />} type={lead.replace(/:\s*$/, '')}
        action={<button type="button" className="secondary-button" aria-label={`Open ${from.title}`} {...opener((newTab) => openSession(from.sessionId, newTab))}>Open</button>}>
        {folded.text.startsWith(lead) ? folded.text.slice(lead.length) : folded.text}
        {folded.toggle && ' '}
        {folded.toggle}
      </SummaryCard>
    );
  }
  // A notice is a receipt: its words in one wrapping line, the warning sign for a warning or an error. Sign in follows when it can help.
  if (message.notice)
    return (
      <>
        <ResultRow className={`chat-notice notice-${message.notice}`} role={message.notice === 'info' ? 'note' : 'alert'}>
          {message.notice === 'info' ? <Info aria-hidden /> : isDisengagedLine(message.text) ? <Plane aria-hidden /> : <TriangleAlert aria-hidden />}
          <span className="card-row-text">{folded.toggle ? folded.text : message.text}</span>
          {folded.toggle && <span className="card-row-actions">{folded.toggle}</span>}
        </ResultRow>
        {message.signIn && <SignInOffer sessionId={sessionId} />}
      </>
    );
  // A design card stays drawn where it was raised, as the record of what was shown and answered (DesignReview.tsx).
  if (message.suggestion?.kind === DESIGN_KIND) return <DesignReview sessionId={sessionId} suggestion={message.suggestion} docked />;
  // A verify card likewise (VerifyReport.tsx); answered or renewed, it is the quiet line any card leaves.
  if (message.suggestion?.kind === VERIFY_KIND) return <VerifyReport sessionId={sessionId} suggestion={message.suggestion} />;
  // An answered gate stays as its receipt (WorkflowAskCard.tsx), with the run's history under it on request.
  if (message.suggestion?.kind === GATE_KIND) return <GateSuggestionReceipt suggestion={message.suggestion} fallback={<SuggestionLine sessionId={sessionId} suggestion={message.suggestion} />} historyOf={(run) => <RunHistoryList run={run} />} />;
  if (message.suggestion) return <SuggestionLine sessionId={sessionId} suggestion={message.suggestion} />;
  if (message.reviewEnd && message.id) return <ReviewEndLine sessionId={sessionId} cardId={message.id} end={message.reviewEnd} />;
  if (!mine && !hasContent(message)) return null;
  return (
    <div className={`chat-message ${mine ? 'mine' : 'theirs'}`}>
      {mine && message.attachments && message.attachments.length > 0 && <SentAttachments sessionId={sessionId} attachments={message.attachments} />}
      {message.text &&
        (mine ? (
          <>
            {scripted ? (
              <div className="chat-text user-text prose"><Markdown text={guideLinks(folded.text)} linksBeside /></div>
            ) : <UserText text={folded.text} source={source} />}
            {folded.toggle}
            <SentFoot text={message.text} sentAt={message.sentAt} midTurn={message.midTurn} onReuse={onReuse} />
          </>
        ) : (
          // The streaming caret is drawn by CSS at the end of the last line of text (.streaming, app.css):
          // an element after the markdown would sit on a line of its own and move everything when it goes.
          <div className={`chat-text prose${message.streaming ? ' streaming' : ''}`}>
            {message.text.includes('```kestrel-roles')
              ? <RoleProposal text={message.text} sessionId={sessionId} messageId={message.id} streaming={message.streaming} />
              : <Markdown text={scripted ? guideLinks(message.text) : message.text} sessionId={sessionId} messageId={message.id} linksBeside={scripted} runs />}
          </div>
        ))}
      {!withoutSteps && message.activity && message.activity.length > 0 && <Steps activity={message.activity} sessionId={sessionId} />}
      {message.todos && message.todos.length > 0 && <TaskListCard todos={message.todos} />}
      {message.images && message.images.length > 0 && <Pictures sessionId={sessionId} images={message.images} />}
      {message.widget && <InteractionCard title={message.widget.title} icon={<Shapes />} label={<><Shapes aria-hidden />Widget</>} foldKey="widget" acknowledge><WidgetView widget={message.widget} onPrompt={onReply} /></InteractionCard>}
      {message.file && <FileCardShell file={message.file} sessionId={sessionId} />}
      {message.artifact && <ArtifactCardShell card={message.artifact} sessionId={sessionId} />}
      {message.artifactReceipt && <ArtifactReceiptRow receipt={message.artifactReceipt} />}
      {message.review && message.id && <ReviewReplyLine review={message.review} sessionId={sessionId} cardId={message.id} />}
      {message.roundFindings && message.id && <RoundFindingsCard round={message.roundFindings} sessionId={sessionId} cardId={message.id} />}
      {message.input && <InputCardView card={message.input} sessionId={sessionId} />}
      {message.question && (
        // Suggested choices are the card's commands: each puts its words in the message box to edit, the last drawn as the primary.
        <InteractionCard title={message.question.text} icon={<MessageSquareText />} label={<><MessageSquareText aria-hidden />Your call</>} foldKey="question" acknowledge={message.question.choices.length === 0} exitLabel="Cancel suggested choices"
          status={!scripted && message.question.choices.length > 0 ? { text: 'Awaiting choice', waiting: true } : undefined}
          footer={message.question.choices.length > 0 && <div className="interaction-card-actions">
            {message.question.choices.map((choice, i, all) => (
              <button type="button" key={choice} className={i === all.length - 1 ? 'primary-button' : 'secondary-button'} onClick={() => onChoice(choice)}>
                {choice}
              </button>
            ))}
          </div>} />
      )}
      {message.started && <StartedHere started={message.started} />}
      {message.scope && <ScopeReceiptCard receipt={message.scope} />}
      {message.compacted && <CompactedCard card={message.compacted} sessionId={sessionId} />}
      {message.imported && <InteractionCard title="Import summary" icon={<Import />} label={<><Import aria-hidden />Imported</>} status={{ text: message.imported.origin }} foldKey="imported" acknowledge><ImportedCard {...message.imported} /></InteractionCard>}
      {message.next && <NextStepBox next={message.next} messageId={message.id} sessionId={sessionId} onReply={text => onReply(text, 'next')} />}
    </div>
  );
}

/** A suggested reply chosen in the conversation, to be placed in the composer for editing. */
export interface Inject {
  id: string;
  text: string;
  n: number;
  /** Add to what is already in the box (a held message taken back to edit) instead of replacing it. */
  append?: boolean;
}

/** Whether the session waits on the user to answer a card in its conversation: the message box is closed until then. */
export function waitsOnCard(state: string, messages: readonly ChatMessage[] | undefined): boolean {
  return state === 'attention' && (messages?.some((m) => m.input && !m.input.resolved) ?? false);
}

interface ComposerProps {
  /** Where the draft is kept: the session id, or `tab:<id>` for an unsent tab. */
  draftKey: string;
  running: boolean;
  waiting: boolean;
  disabledReason?: string;
  interrupted: boolean;
  inject?: Inject | null;
  autoFocus?: boolean;
  /** Sends the text and the attached files; returns whether it went (the draft is cleared only then). */
  onSend: (text: string, files: AttachmentRefs | null) => Promise<ReplyResult>;
  onStop?: () => void;
  /** The controls row, attached under the text box. */
  controls: ReactNode;
  /** Shown just above the text box: messages held for the agent's next turn. */
  above?: ReactNode;
  /** The slash commands the session's agent offers; typing "/" lists them. Absent or empty: no menu. */
  slashCommands?: readonly SlashCommand[];
  idlePlaceholder?: string;
  /**
   * Other places the typed text can go instead of the session's own agent (a role's agent, in this
   * worktree): a small menu beside Send. `send` returns whether it went; the text is cleared only then.
   */
  sendTo?: { options: readonly { id: string; label: string; hint: string }[]; send: (id: string, text: string) => Promise<boolean> };
}

export function Composer({ draftKey, running, waiting, disabledReason, interrupted, inject, autoFocus, onSend, onStop, controls, above, idlePlaceholder, slashCommands, sendTo }: ComposerProps) {
  const sendToButton = useRef<HTMLButtonElement>(null);
  const [text, setText] = useState(() => drafts.get(draftKey));
  // The key can change under a mounted box (a sidebar made again with another agent): what is written after an await
  // (a message that did not go, put back) goes where the box reads now.
  const key = useRef(draftKey);
  key.current = draftKey;
  useEffect(() => {
    setText(drafts.get(draftKey));
    return drafts.subscribe(draftKey, setText);
  }, [draftKey]);
  const inputRef = useRef<MessageInputHandle>(null);
  const update = (value: string) => {
    drafts.set(key.current, value);
  };
  useEffect(() => {
    if (!inject || inject.id !== draftKey) return;
    const before = drafts.get(draftKey).trim();
    update(inject.append && before ? `${before}\n\n${inject.text}` : inject.text);
    inputRef.current?.focus();
  }, [inject, draftKey]);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus, draftKey]);
  // While the agent works the box stays open: Enter sends the message into the running turn, and the
  // agent reads it when it can (shared/mid-turn.ts). A pending card or an unavailable provider can block it.
  const blocked = waiting || Boolean(disabledReason);
  // Files attached to the message: tiles in the box, the paperclip, paste and the page's drop zone.
  const files = useAttachments(draftKey, blocked);
  const attached = useRef(files);
  attached.current = files;
  const empty = !text.trim() && !files.hasFiles;
  const send = async () => {
    const message = text.trim() ? text : '';
    const refs = files.refs();
    if ((!message && !refs) || blocked || files.blocked) return;
    // Cleared at once, so what is typed while the message is on its way starts a new one (a quick
    // second message to queue must not carry the first). Put back if it did not go and the box is still empty.
    update('');
    const went = await onSend(message, refs);
    if (went) attached.current.sent();
    else if (!drafts.get(key.current).trim()) update(message);
  };
  // The typed text goes to a role's agent instead (Send to Design): put back if it did not go.
  const sendElsewhere = async (id: string) => {
    const message = text.trim() ? text : '';
    if (!message || !sendTo) return;
    update('');
    if (!(await sendTo.send(id, message)) && !drafts.get(draftKey).trim()) update(message);
  };
  // Typing a slash command: the menu of what the agent offers (useSlashMenu.tsx).
  const slash = useSlashMenu(text, slashCommands, blocked, (next) => {
    update(next);
    inputRef.current?.focus();
  });
  return (
    <div className="composer-wrap" ref={files.anchor}>
      {above}
      <div className={`composer-box${files.hasFiles ? ' has-attachments' : ''}`}>
        {slash.menu}
        {files.tiles}
        <MessageInput
          ref={inputRef}
          onPaste={files.onPaste}
          label="Message the agent"
          placeholder={disabledReason ?? (waiting ? 'Answer the question above first…' : running ? 'Message the agent. It is working, and will read this when it can…' : interrupted ? 'Reply to resume this session…' : (idlePlaceholder ?? 'Give a little direction…'))}
          value={text}
          disabled={blocked}
          onChange={(value) => {
            update(value);
            slash.onText();
          }}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && slash.onKey(e)) return void e.preventDefault();
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="composer-actions">
          {files.button}
          {sendTo && sendTo.options.length > 0 && !running && (
            <button
              ref={sendToButton}
              type="button"
              className="send-icon send-to"
              aria-haspopup="menu"
              aria-label="Send this to another agent, in this worktree"
              title="Send what you typed to the agent you chose for Design or Build. It works in this session's worktree and hands back."
              disabled={blocked || !text.trim()}
              onClick={() => openFrom(sendToButton.current!, sendTo.options.map((o) => ({ id: o.id, label: o.label, hint: o.hint })), (item) => void sendElsewhere(item.id))}
            >
              <Split aria-hidden />
            </button>
          )}
          {running && (
            <button className="send-icon stop" aria-label="Stop the agent" title="Stop the agent" onClick={onStop}>
              <Square aria-hidden />
            </button>
          )}
          <button
            className="send-icon"
            aria-label={running ? 'Send (Enter): the agent reads it while it works' : interrupted ? 'Resume (Enter)' : 'Send (Enter). Shift Enter adds a new line'}
            title={files.blocked ?? (running ? 'Send: the agent reads it while it works' : undefined)}
            disabled={blocked || empty || files.blocked !== null}
            onClick={() => void send()}
          >
            <CornerDownLeft aria-hidden />
          </button>
        </div>
      </div>
      <div className="composer-under">{controls}</div>
      {files.dropZone}
    </div>
  );
}
