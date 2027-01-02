// What a run needs from the user, above its tracks: each question and stopped step in a panel of its own, answered or
// tried again where it stands. The cards are the sessions' own (Decisions.tsx, SuggestionCard.tsx), answered at the
// session that holds them, wherever it runs. The user's own steps come first, each with the item they are on.
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUpRight, Check, ChevronRight, Factory, GitPullRequest, TriangleAlert } from 'lucide-react';
import { requestLabel, type ChatMessage } from '@kestrel/agent-contract/core';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import type { LastReply } from '@kestrel/agent-contract/sessions';
import { questionReplies } from '@kestrel/conversation';
import { canTroubleshoot, itemsToStart, itemWords, RUN_CHANGE_KIND, startedByWork, trackName, type LaidBox, type LaidItem, type PlanStand, type RunNeed } from '@kestrel/factories';
import { useCardMinimized } from '../../cardMinimized.ts';
import { NextStepBox } from '../../components/Cards.tsx';
import { InputCardView } from '../../components/Decisions.tsx';
import { isDelegationRequest } from '../../components/DelegationRequest.tsx';
import { DesignReview } from '../../components/DesignReview.tsx';
import { PageCards } from '../../components/InlineCard.tsx';
import { PageSection } from '../../components/PageSection.tsx';
import { Markdown } from '../../components/Markdown.tsx';
import { RunWords } from '../../components/RunRef.tsx';
import { useSessionMessages } from '../../components/MirroredCards.tsx';
import { KindCard } from '../../components/SuggestionCard.tsx';
import { actionClick, openSession, openView } from '../../route.ts';
import { openPullRequest } from '../../sessionView.ts';
import { actions, useApp, useCardSubmission } from '../../store.ts';
import type { PlanView } from './usePlan.ts';
import { contextOf, nextStepOf } from './item-words.ts';
import { ReplyField, ReplySent } from './RunReply.tsx';
import { proposalWords, runChangeOf } from './run-change-card.ts';
import { StartedLinks, useStartedFrom } from './RunStarted.tsx';
import { useRunReplies } from './run-replies.ts';
import { useTermsOf } from './run-terms.ts';
import { isWorkNeed, type WorkGroup } from './run-work.ts';
import { needOfMark, needPlace, repliesTo, runSessions } from './run-words.ts';

type Asks = Extract<RunNeed, { kind: 'asks' }>;
type CardAsk = Extract<Asks['ask'], { type: 'input' | 'card' | 'next' }>;
type Asked = Asks & { ask: CardAsk; session: string };

const cardId = (ask: CardAsk): string => (ask.type === 'next' ? ask.messageId : ask.id);
const isCard = (need: RunNeed): need is Asked => need.kind === 'asks' && need.session !== null && (need.ask.type === 'input' || need.ask.type === 'card' || need.ask.type === 'next');
export const askKey = (session: string, ask: CardAsk): string => `${session}/${ask.type}/${cardId(ask)}`;
/** Where a step's panel is found from the step. */
export const needsId = (box: string): string => `run-needs-${box}`;
const isShownKey = (key: string): string => `run-ask-folded.${key}`;

export function SessionLink({ id }: { id: string }) {
  const title = useApp((s) => s.sessionsById.get(id)?.title ?? s.workspace?.archived.sessions.find((x) => x.id === id)?.title);
  if (!title) return null;
  return <button type="button" className="link-button run-link" title={`Open ${title}`} {...actionClick((newTab) => openSession(id, newTab))}><span>{title}</span><ArrowUpRight aria-hidden /></button>;
}

/** Has an agent find out why a step failed, put it right and finish it. */
export function TroubleshootButton({ view, box }: { view: PlanView; box: LaidBox }) {
  return <button type="button" className="secondary-button small" title="Start an agent that finds out why this failed, fixes it and finishes the work" aria-label={`Troubleshoot ${box.name}`} disabled={view.busy} onClick={() => void view.act({ do: 'troubleshoot', box: box.id })}>Troubleshoot</button>;
}

/** The end of what a session last said, for a question it only wrote. */
export function Said({ reply, session }: { reply: LastReply; session: string }) {
  return <div className="run-said prose"><Markdown text={reply.text} sessionId={session} /></div>;
}

/** The message a card is on, read from its session's conversation. */
function useAskedMessage(session: string, ask: CardAsk): { message: ChatMessage | undefined; read: boolean } {
  const holder = useApp((s) => s.sessionsById.get(session));
  const messages = useSessionMessages(holder ?? { id: session }, !!holder);
  const id = cardId(ask);
  const message = messages?.find((m) => (ask.type === 'input' ? m.input?.id === id : ask.type === 'card' ? m.suggestion?.id === id : m.id === id));
  // The row can say a card waits before the conversation held here has it: read once more, past the cache.
  const isMissing = !!messages && !message;
  useEffect(() => { if (isMissing) actions.loadDetail(session, true, true); }, [isMissing, session, id]);
  return { message, read: !!messages };
}

const isChange = (ask: CardAsk): boolean => ask.type === 'card' && ask.card === RUN_CHANGE_KIND;

function titleOf(message: ChatMessage | undefined, ask: CardAsk, textOf: (item: string) => string | undefined): string {
  const { type } = ask;
  if (isChange(ask)) return proposalWords(message?.suggestion ? runChangeOf(message.suggestion.payload) : null, textOf);
  if (type === 'input') return (message?.input?.questions?.length === 1 ? message.input.questions[0]!.question : message?.input?.title) || 'It asks something';
  if (type === 'next') return message?.next?.ask ?? message?.next?.headline ?? 'It asks what to do next';
  return message?.suggestion?.title || 'A card waits for you';
}

function AskedCard({ session, ask, message }: { session: string; ask: CardAsk; message: ChatMessage }) {
  if (ask.type === 'input' && message.input) return <PageCards bare={!isDelegationRequest(message.input)}><InputCardView card={message.input} sessionId={session} /></PageCards>;
  if (ask.type === 'next' && message.next) return <PageCards bare><NextStepBox next={message.next} messageId={message.id} sessionId={session} onReply={(text) => actions.reply(session, text)} /></PageCards>;
  if (ask.type === 'card' && message.suggestion) return <PageCards bare={isChange(ask)}>{message.suggestion.kind === DESIGN_KIND ? <DesignReview sessionId={session} suggestion={message.suggestion} /> : <KindCard sessionId={session} suggestion={message.suggestion} waiting={0} />}</PageCards>;
  return null;
}

function Ask({ need, view, place, id, sent }: { need: Asked; view: PlanView; place: string; id: string; sent: () => void }) {
  const { session, ask } = need;
  const { message, read } = useAskedMessage(session, ask);
  const submission = useCardSubmission(session, ask.type === 'card' ? 'suggestion' : ask.type, cardId(ask));
  const isSent = submission !== undefined;
  useEffect(() => { if (isSent) sent(); }, [isSent]);
  const [folded, setFolded] = useCardMinimized(isShownKey(askKey(session, ask)));
  const title = titleOf(message, ask, (key) => itemWords(view.row, key));
  const bodyId = `${id}-choices`;
  return <section className="plan-panel run-need" id={id} tabIndex={-1} aria-label={`${place}: ${title}`} data-stand="needs">
    <i className="status-dot amber" aria-hidden />
    <div>
      <div className="run-where"><span>{place}</span><SessionLink id={session} /></div>
      <div className="run-question"><strong><RunWords text={title} /></strong>
        <button type="button" className="secondary-button small" aria-expanded={!folded} aria-controls={bodyId} onClick={() => setFolded(!folded)}>{folded ? 'Answer' : 'Hide choices'}</button></div>
      {!folded && <div id={bodyId} className="run-card">{message ? <AskedCard session={session} ask={ask} message={message} /> : <p className="plan-hint" role="status">{read ? 'Open the session to answer.' : 'Loading…'}</p>}</div>}
    </div>
  </section>;
}

/** What was sent from this page, once the session took it. */
function Receipt({ session, ask }: { session: string; ask: CardAsk }) {
  const { message } = useAskedMessage(session, ask);
  const title = useApp((s) => s.sessionsById.get(session)?.title);
  const replies = message?.input?.resolved ? questionReplies(message.input) : null;
  const said = replies?.flatMap((r) => r.reply ?? []).join(' · ');
  const changed = isChange(ask) ? message?.suggestion?.line : undefined;
  if (changed) return <p className="run-receipt" role="status"><Check aria-hidden />{changed}</p>;
  return <p className="run-receipt" role="status"><Check aria-hidden />Sent to {title ?? 'its session'}{said ? ` · ${said}` : ''}</p>;
}

/** What a session wrote as its turn ended, or waits on with no card: read and written back to where it stands. */
function Prose({ need, session, place, id, again }: { need: Extract<RunNeed, { reply: LastReply | null }>; session: string; place: string; id: string; again: ReactNode }) {
  const title = need.kind === 'open' ? 'Its session finished its turn, and this is still open.' : 'Its session waits for your reply.';
  return <section className="plan-panel run-need" id={id} tabIndex={-1} aria-label={[place, title].filter(Boolean).join(': ')} data-stand="needs">
    <i className="status-dot amber" aria-hidden />
    <div>
      <div className="run-where"><span>{place}</span><SessionLink id={session} /></div>
      <div className="run-question"><strong>{title}</strong></div>
      {need.reply && <Said reply={need.reply} session={session} />}
      <ReplyField session={session} from="panel" aside={again && <span className="run-again">{again}<small>Starts this work over in a new session.</small></span>} />
    </div>
  </section>;
}

function Row({ id, stand, icon, title, children, actions: end }: { id: string; stand?: 'stopped' | 'needs'; icon: ReactNode; title: string; children?: ReactNode; actions: ReactNode }) {
  return <section className="plan-panel run-need" id={id} tabIndex={-1} aria-label={title} data-stand={stand}>
    {icon}<div><p><strong>{title}</strong></p>{children}</div><div className="plan-panel-actions">{end}</div>
  </section>;
}

/** What the user does with an item of their own. */
export interface OwnWork {
  start: (item: LaidItem) => void;
  done: (item: LaidItem) => Promise<void>;
  /** Opens it in its track and goes to it. */
  show: (item: string) => void;
}

export function OwnActions({ item, start, done }: { item: LaidItem } & Pick<OwnWork, 'start' | 'done'>) {
  return <>
    <button type="button" className="secondary-button small" aria-label={`Start session for #${item.number}`} onClick={() => start(item)}>Start session</button>
    <button type="button" className="primary-button small" aria-label={`Mark as done: #${item.number}`} onClick={() => void done(item)}>Mark as done</button>
  </>;
}

/** A step that is the user's own: the item they are on and what to do, and the way to the step's others. */
function Yours({ box, track, view, id, own }: { box: LaidBox; track: string; view: PlanView; id: string; own: OwnWork }) {
  const [isMore, setMore] = useState(false);
  const [first, ...others] = itemsToStart(box);
  if (!first) return null;
  const next = nextStepOf(contextOf(view.row, first));
  const show = (item: LaidItem) => <button type="button" className="link-button run-link" aria-label={`View #${item.number} in its track`} onClick={() => own.show(item.key)}><span>View in track</span><ArrowDown aria-hidden /></button>;
  return <section className="plan-panel run-need run-own" id={id} tabIndex={-1} aria-label={`Yours to do: #${first.number} ${first.text}`} data-stand="needs">
    <i className="status-dot amber" aria-hidden />
    <div>
      <div className="run-where"><strong className="run-own-mark">Yours to do</strong><span>{track}{others.length > 0 && ` · ${others.length + 1} open`}</span></div>
      <p><strong>#{first.number} {first.text}</strong></p>
      {next && <p className="run-own-next">{next}</p>}
      <div className="run-own-links">{show(first)}
        {others.length > 0 && <button type="button" className="link-button run-reveal" aria-expanded={isMore} onClick={() => setMore(!isMore)}>{isMore ? 'Hide other items' : `${others.length} more ${others.length === 1 ? 'item' : 'items'}`}<ChevronRight aria-hidden /></button>}
      </div>
    </div>
    <div className="plan-panel-actions"><OwnActions item={first} start={own.start} done={own.done} /></div>
    {isMore && others.length > 0 && <ul className="run-activity" aria-label="Other items of this step">{others.map((item) => <li key={item.key}><span>#{item.number} {item.text}</span>{show(item)}</li>)}</ul>}
  </section>;
}

function RequestRow({ need, id, place, project, view }: { view: PlanView; need: Extract<RunNeed, { kind: 'request' }>; id: string; place: string; project: string | null }) {
  const { session, stage, number, title, line } = need.request;
  const terms = useTermsOf(view.needs.requests)(project, session, need.request.url);
  const label = number === null ? terms.longTitle : requestLabel(terms, number);
  const words = stage === 'start' ? `The ${terms.long} workflow is ready to start` : stage === 'open' ? `${label} is open` : stage === 'failed' ? `The ${terms.long} workflow stopped` : `The ${terms.long} workflow waits for you`;
  const isOpen = stage === 'open' && number !== null;
  return <Row id={id} {...(stage === 'failed' ? { stand: 'stopped' as const } : {})} title={words} icon={stage === 'failed' ? <TriangleAlert className="run-stopped" aria-hidden /> : <GitPullRequest aria-hidden />}
    actions={<><SessionLink id={session} /><button type="button" className="secondary-button small" {...actionClick((newTab) => {
      if (isOpen) openPullRequest(session, { number });
      openSession(session, newTab);
    })}>{isOpen ? `View ${label}` : 'Open workflow'}</button></>}>
    <p>{[place, line ?? title].filter(Boolean).join(' · ')}</p>
  </Row>;
}

function Need({ need, view, id, sent }: { need: RunNeed; view: PlanView; id: string; sent: () => void }) {
  const at = needPlace(view.layout, need, view.row.runSessionId, view.plan);
  const place = [at.track, at.items].filter(Boolean).join(' · ');
  const box = need.step === null ? undefined : view.layout.tracks.flatMap((t) => t.boxes).find((b) => b.id === need.step);
  // Its own latest try, which the plan can make again; a session the user gave an item to is theirs to go on with.
  const isRetried = box?.open && (box.open.kind === 'request' || box.open.id === need.session);
  const answered = repliesTo(need, view.facts);
  const again = isRetried ? <button type="button" className={answered ? 'link-button' : 'secondary-button small'} disabled={view.busy} onClick={() => void view.act({ do: 'retry', box: box.id })}>Try again</button> : null;
  const from = useStartedFrom();
  const link = need.session !== null ? <SessionLink id={need.session} /> : box?.open?.kind === 'request' ? <StartedLinks started={startedByWork(box.open, box.factory, from)} /> : null;
  if (answered !== null && (need.kind === 'open' || need.kind === 'asks')) return <Prose need={need} session={answered} place={place} id={id} again={again} />;
  switch (need.kind) {
    // The user's own has a panel of its own (Yours), and what bringing work together needs is with that work.
    case 'yours': case 'combine': return null;
    case 'request': return <RequestRow view={view} need={need} id={id} place={place} project={need.request.project} />;
    case 'stopped': return <Row id={id} stand="stopped" icon={<TriangleAlert className="run-stopped" aria-hidden />} title={[at.track ? `${at.track} stopped` : 'Stopped', at.items].filter(Boolean).join(' · ')} actions={<>{link}{isRetried && canTroubleshoot(box.open!, view.facts) && <TroubleshootButton view={view} box={box} />}{again}</>}><p>{need.why}</p></Row>;
    case 'open': return <Row id={id} stand="needs" icon={<i className="status-dot amber" aria-hidden />} title={place} actions={<>{link}{again}</>}>
      <p>{need.session === null ? 'The request came back, and this is still open.' : 'Its session finished its turn, and this is still open.'}</p>
      {need.reply && need.session !== null && <Said reply={need.reply} session={need.session} />}
    </Row>;
    case 'factory': {
      const { arrival } = need;
      const factory = box?.factory;
      return <Row id={id} stand="needs" icon={<Factory aria-hidden />} title={need.asks} actions={factory && <button type="button" className="secondary-button small" {...actionClick((newTab) => openView({ kind: 'factories', factory, ...(arrival ? { section: 'arrival' as const, item: arrival } : {}) }, newTab))}>Open the request</button>}><p>{place}</p></Row>;
    }
    case 'asks': return isCard(need) ? <Ask need={need} view={view} place={place} id={id} sent={sent} />
      : <Row id={id} stand="needs" icon={<i className="status-dot amber" aria-hidden />} title={need.ask.type === 'review' ? 'A review of its work waits for your decision' : 'Its session waits for you'}
        actions={need.session !== null && <button type="button" className="secondary-button small" {...actionClick((newTab) => openSession(need.session!, newTab))}>Open session</button>}>
        <p>{place}</p>{need.reply && need.session !== null && <Said reply={need.reply} session={need.session} />}
      </Row>;
  }
}

const keyOf = (need: RunNeed, i: number): string => (isCard(need) ? askKey(need.session, need.ask) : need.kind === 'yours' ? `yours/${need.step}` : need.kind === 'request' ? `request/${need.session}/${need.request.workflow ?? need.request.number}` : `${need.kind}/${need.step}/${need.session}/${i}`);

/** What is shown here, the user's own first. What needs the user of finished work is with that work (`groups`). */
export function shownNeeds(view: Pick<PlanView, 'needs'>, groups: readonly WorkGroup[]): RunNeed[] {
  const needs = view.needs.needs.filter((n) => !isWorkNeed(n, groups));
  return [...needs.filter((n) => n.kind === 'yours'), ...needs.filter((n) => n.kind !== 'yours')];
}

export function RunNeeds({ view, groups, stands, own }: { view: PlanView; groups: readonly WorkGroup[]; stands: ReadonlyMap<string, PlanStand>; own: OwnWork }) {
  const needs = shownNeeds(view, groups);
  const [answered, setAnswered] = useState<readonly { key: string; session: string; ask: CardAsk }[]>([]);
  const open = new Set(needs.map(keyOf));
  const inRun = new Set(runSessions(view.row));
  // What each step's mark leads to, wherever it is in the order here.
  const marked = new Map(view.layout.tracks.flatMap((t) => t.boxes).map((box) => [box.id, needOfMark(box, view.needs.steps[box.id]?.needs ?? [], stands.get(box.id))]));
  const idOf = (need: RunNeed, key: string): string => (need.step !== null && marked.get(need.step) === need ? needsId(need.step) : `run-need-${key}`);
  const receipts = answered.filter((a) => !open.has(a.key));
  const replied = [...useRunReplies()].filter(([id, r]) => r.from === 'panel' && inRun.has(id) && view.facts.sessionOf(id)?.status === 'working');
  if (!receipts.length && !replied.length && !needs.length) return null;
  const panels = <div className="run-needs">
    {receipts.map((a) => <Receipt key={a.key} session={a.session} ask={a.ask} />)}
    {replied.map(([id, reply]) => <ReplySent key={id} session={id} reply={reply} />)}
    {needs.map((need, i) => {
      const key = keyOf(need, i);
      if (need.kind === 'yours') {
        const track = view.layout.tracks.find((t) => t.id === need.track);
        const box = track?.boxes.find((b) => b.id === need.step);
        return track && box && <Yours key={key} box={box} track={trackName(track)} view={view} id={idOf(need, key)} own={own} />;
      }
      return <Need key={key} need={need} view={view} id={idOf(need, key)} sent={() => { if (isCard(need)) setAnswered((all) => (all.some((a) => a.key === key) ? all : [...all, { key, session: need.session, ask: need.ask }])); }} />;
    })}
  </div>;
  // What was just sent has its receipt here when nothing else is left.
  return needs.length ? <PageSection title={<>Needs you <span className="chip-count">{needs.length}</span></>} className="run-works run-attention">{panels}</PageSection> : panels;
}
