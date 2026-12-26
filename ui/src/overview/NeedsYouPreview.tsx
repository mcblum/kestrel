// Needs you on the Overview dashboard: the sessions that have waited longest, in that order. One of them is open, the
// first whose approval can be given here, else the first; the others say what they wait on and open their session. Once
// the open one is answered the next comes forward.
import { useEffect, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { ArrowUpRight, ChevronRight, CircleAlert, GitPullRequest } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { attentionLine, type RequestAttention } from '@kestrel/agent-contract/sessions';
import type { InputCard, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { statusOf } from '@kestrel/agent-contract/core';
import { Listing } from '../components/Listing.tsx';
import { age, AGENT_LABEL, projectName } from '../labels.ts';
import { ApprovalDecision, type AnswerStep } from '../pages/ApprovalDecision.tsx';
import { AttentionRow } from '../pages/AttentionRow.tsx';
import { actions, useApp } from '../store.ts';
import { askText, cardIsMissing, failureText, isDecidable, openCard } from '../waitingAsk.ts';
import { PreviewRow } from './PreviewRow.tsx';
import { focusIsFree, sessionLink } from './previewParts.ts';
import type { Preview } from './usePreview.ts';

type Attention = ReadonlyMap<string, RequestAttention>;
type Asks = ReadonlyMap<string, InputCard | undefined>;

const waits = (session: SessionView): boolean => statusOf(session) === 'needs-you';

/**
 * What each session on show asks, from its conversation, read quietly and once more when its row knows of a newer card.
 * The live conversation may already have the answer to a card the copy read still shows as open.
 */
function useAsks(rows: readonly SessionView[]): Asks {
  const details = useApp((s) => s.details);
  const live = useApp(useShallow((s) => rows.map((r) => s.live.get(r.id)?.messages)));
  const missing = rows.filter((s) => waits(s) && cardIsMissing(s, details.get(s.id)?.messages)).map((s) => `${s.id}:${s.pendingInputIds?.join()}`).join(' ');
  useEffect(() => {
    for (const key of missing.split(' ')) if (key) actions.readPreview(key.slice(0, key.indexOf(':')), true);
  }, [missing]);
  // After the ones asked afresh: an ordinary read of those would only bring the same copy.
  useEffect(() => {
    for (const session of rows) if (waits(session)) actions.readPreview(session.id);
  }, [rows, details]);
  return new Map(rows.map((s, i) => [s.id, waits(s) ? openCard(details.get(s.id)?.messages, live[i]) : undefined]));
}

/** One that waits its turn: what it asks, over whose it is. */
function Waiting({ session, workspace, card, attention }: { session: SessionView; workspace: WorkspaceState; card: InputCard | undefined; attention: RequestAttention | undefined }) {
  const messages = useApp((s) => s.details.get(session.id)?.messages);
  const status = statusOf(session);
  const failed = status === 'failed';
  const forRequest = attention !== undefined && !failed && status !== 'needs-you';
  const said = forRequest ? attentionLine(attention) : failed ? failureText(session.note) : askText(card, messages, session.note);
  const mark = forRequest ? <GitPullRequest className="pr-tone-red" aria-hidden /> : failed ? <CircleAlert className="pr-tone-red" aria-hidden /> : <span className={`status-dot ${status === 'needs-you' ? 'amber' : 'idle'}`} />;
  return <PreviewRow id={session.id} mark={mark} title={said || session.title} line={`${projectName(session, workspace.projects)} · ${session.title} · ${age(session.updatedAt)}`} end={<ChevronRight aria-hidden />} />;
}

/** The second click of a double-click on one request's button would land on the next one's. */
const onlyFirstClick = (event: MouseEvent) => {
  if (event.detail <= 1) return;
  event.preventDefault();
  event.stopPropagation();
};

/**
 * The open request's approval. `card` is undefined when the one that was on show is settled elsewhere while the user is
 * on it: it says so in its place, rather than put another one under their hand.
 */
function Approval({ session, workspace, card, onStep }: { session: SessionView; workspace: WorkspaceState; card: InputCard | undefined; onStep: (step: AnswerStep) => void }) {
  return (
    <article className="overview-request" data-session={session.id}>
      <header className="overview-request-head">
        <span className={`status-dot ${card ? 'amber' : 'idle'}`} aria-hidden />
        <button type="button" className="link-button overview-link" title={session.title} {...sessionLink(session.id)}><span>{session.title}</span> <ArrowUpRight aria-hidden /></button>
        <span className="overview-request-meta">{projectName(session, workspace.projects)} · {AGENT_LABEL[session.agent]} · {age(session.updatedAt)}</span>
      </header>
      {card ? <div onClickCapture={onlyFirstClick}><ApprovalDecision sessionId={session.id} card={card} onStep={onStep} /></div> : <p className="overview-meta">This request is no longer waiting.</p>}
    </article>
  );
}

interface Open {
  session: string;
  card: InputCard | undefined;
}

/**
 * Which session is open, with the card it shows. It stays while the user is on the section, unless they answered it: not
 * even an earlier session whose conversation is read only now may put its approval under the pointer instead.
 */
function useOpen(preview: Preview, rows: readonly SessionView[], asks: Asks): { open: Open | null; settled: boolean } {
  const shown = useRef<Open | null>(null);
  const first = rows.find((s) => isDecidable(asks.get(s.id))) ?? rows[0];
  const was = shown.current;
  const answered = was?.card !== undefined && preview.answeredCard(was.session) === was.card.id;
  const stays = !!was && preview.still && !answered && rows.some((s) => s.id === was.session);
  const session = stays ? was.session : first?.id;
  const now = session === undefined ? undefined : asks.get(session);
  const settled = stays && isDecidable(was.card) && now?.id !== was.card.id;
  const open: Open | null = session === undefined ? null : { session, card: settled ? was!.card : now };
  useLayoutEffect(() => {
    shown.current = open;
    // The session's next request is on show, so leaving is no longer due to the answer before it.
    if (open?.card && preview.answeredCard(open.session) !== undefined && preview.answeredCard(open.session) !== open.card.id) preview.settle(open.session);
  });
  return { open, settled };
}

export function NeedsYouPreview({ preview, workspace, attention }: { preview: Preview; workspace: WorkspaceState; attention: Attention }) {
  const host = useRef<HTMLDivElement>(null);
  const asks = useAsks(preview.rows);
  // One whose answer was taken is done with, though its row takes a moment to say it works again.
  const rows = preview.rows.filter((s) => !(waits(s) && preview.answeredCard(s.id) !== undefined && !asks.get(s.id)));
  const { open, settled } = useOpen(preview, rows, asks);
  const session = open && rows.find((s) => s.id === open.session);

  // The button that had the focus went with the request it answered: the next one takes it.
  const answeredBefore = useRef<string | null>(null);
  useEffect(() => {
    const answered = answeredBefore.current;
    if (!answered || !open || open.session === answered) return;
    answeredBefore.current = null;
    if (focusIsFree()) host.current?.querySelector<HTMLElement>('.overview-request button, .qrow button')?.focus({ preventScroll: true });
  }, [open]);

  if (!session) return null;
  const card = open.card;
  const others = (list: readonly SessionView[]) => list.length > 0 && (
    <Listing layout="list" className="overview-waiting">
      {list.map((s) => <Waiting key={s.id} session={s} workspace={workspace} card={asks.get(s.id)} attention={attention.get(s.id)} />)}
    </Listing>
  );
  const at = rows.indexOf(session);
  return (
    <div className="overview-requests" ref={host}>
      {others(rows.slice(0, at))}
      {isDecidable(card)
        ? <Approval key={session.id} session={session} workspace={workspace} card={settled ? undefined : card} onStep={(step) => {
            if (step === 'taken') answeredBefore.current = session.id;
            preview.onAnswer(session.id, card.id, step);
          }} />
        : <AttentionRow key={session.id} quiet session={session} workspace={workspace} attention={attention.get(session.id) ?? null} />}
      {others(rows.slice(at + 1))}
    </div>
  );
}
