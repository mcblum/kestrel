// A row in the "Needs you" queue: the actual question or blocker. An approval is answered right
// here with the card's own options (ApprovalDecision.tsx), with "View in chat" beside it; anything
// else (a question, a plan to review, a failure) has one action that opens the session at that
// card. The question comes from the session's detail, fetched once and cached. A session listed only
// because its pull request needs the user (failed checks, conflicts, requested changes:
// @kestrel/agent-contract/sessions) says
// so instead, with the request's mark in red and a cross, and needs no detail.
import { memo, useEffect } from 'react';
import { ArrowUpRight, GitPullRequest, X } from 'lucide-react';
import { attentionLine, type RequestAttention } from '@kestrel/agent-contract/sessions';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { rowWaits, statusOf } from '@kestrel/agent-contract/core';
import { dotFor, waitsClass } from '../components/useRowDot.ts';
import { age, AGENT_LABEL, filingMark, projectName } from '../labels.ts';
import { FilingTag } from '../components/FilingTag.tsx';
import { opener, openSession } from '../route.ts';
import { actions, focusRequests, useApp } from '../store.ts';
import { ApprovalDecision } from './ApprovalDecision.tsx';
import { askText, cardIsMissing, failureText, isDecidable, openCard } from '../waitingAsk.ts';

const firstLine = (text: string, max = 160) => {
  const line = (text.split('\n').find((l) => l.trim()) ?? '').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

interface Props {
  session: SessionView;
  workspace: WorkspaceState;
  /** What its pull request needs of the user; null when nothing. */
  attention?: RequestAttention | null;
  /** One of a page of previews: a conversation that cannot be read is no error, and the row does with what it knows. */
  quiet?: boolean;
}

export const AttentionRow = memo(function AttentionRow({ session, workspace, attention = null, quiet = false }: Props) {
  const status = statusOf(session);
  // Listed for its pull request alone: the session itself waits on nothing.
  const forRequest = attention !== null && status !== 'needs-you' && status !== 'failed';
  const detail = useApp((s) => s.details.get(session.id));
  const liveMessages = useApp((s) => s.live.get(session.id)?.messages);
  // The row can say a card waits before the conversation held here has it: read once more, past the cache.
  // Ahead of the ordinary read, which would only bring the same copy.
  const missing = !forRequest && cardIsMissing(session, detail?.messages);
  const asks = session.pendingInputIds?.join();
  useEffect(() => {
    if (missing && !quiet) actions.loadDetail(session.id, true, true);
  }, [missing, quiet, session.id, asks]);
  useEffect(() => {
    if (forRequest) return;
    if (quiet) actions.readPreview(session.id);
    else actions.loadDetail(session.id);
  }, [session, forRequest, quiet, detail]);
  // After a change the held copy stays until it is read again, so an approval being answered here keeps its state.
  // The conversation may already have the resolution while this row still shows cached detail.
  const card = openCard(detail?.messages, liveMessages);
  const asked = detail?.messages.findLast((m) => m.question)?.question;
  const failed = status === 'failed';
  const approval = !failed && isDecidable(card) ? card : null;

  const reason = failed ? failureText(session.note) : askText(card, detail?.messages, session.note);
  // A plan's first line hints at it; the whole plan is read in the chat.
  const planLine = !failed && card?.kind === 'approval' && card.markdown ? firstLine(card.detail) : '';
  const action = approval ? 'View in chat' : failed ? 'See why' : card?.kind === 'question' || asked ? 'Answer' : card ? 'Review' : 'Open';
  const mark = filingMark(session.filing.status, session.filing.discarded);

  const open = (newTab: boolean) => {
    focusRequests.add(session.id);
    openSession(session.id, newTab);
  };
  const top = (
    <span className="qrow-top">
      {/* Its title carries the waiting sweep while the session itself waits on the user (status.ts, `rowWaits`); not when it is listed for its pull request alone. */}
      <strong className={`inbox-title${waitsClass(rowWaits([dotFor(session, null)]))}`}>{session.title}</strong>
      <span className="qrow-meta">
        {projectName(session, workspace.projects)}
        <FilingTag mark={mark} /> · {AGENT_LABEL[session.agent]} · {age(session.updatedAt)}
      </span>
    </span>
  );
  const why = forRequest ? (
    <span className="qrow-reason">
      <span className="qrow-request pr-tone-red" aria-hidden>
        <GitPullRequest />
        <X className="qrow-request-alert" />
      </span>
      {attentionLine(attention)}
    </span>
  ) : (
    <span className="qrow-reason">
      <span className="status-dot amber" />
      {reason}
    </span>
  );
  return (
    <div className={`qrow${approval ? ' qrow-approval' : ''}`} data-session={session.id}>
      {approval ? (
        // Buttons cannot sit inside the row's own button, so here the title is the link to the session.
        <div className="qrow-main">
          <button type="button" className="qrow-open" {...opener(open)}>
            {top}
            {why}
          </button>
          <ApprovalDecision sessionId={session.id} card={approval} />
        </div>
      ) : (
        <button type="button" className="qrow-main" {...opener(open)}>
          {top}
          {why}
          {planLine && <code className="qrow-detail">{planLine}</code>}
        </button>
      )}
      <button type="button" className="secondary-button small qrow-action" {...opener(open)}>
        {action} <ArrowUpRight aria-hidden />
      </button>
    </div>
  );
});
