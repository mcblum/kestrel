// A factory drafted by an agent (design/new-factory, "working", "session-ready", "review", "revise" and their change-
// counterparts): the drafting session's page, which shows the request and "Starting session…" at once and then what the
// agent says and does as it arrives, with a working mark through quiet stretches; and the proposal's page, which reads
// the draft as a factory (or, for a change, what it adds, changes and removes) with Discard, Request changes and Approve.
// Both are addresses (`#/factories/drafts/<session>` and `…/review`), so leaving, reloading and restarting come back to
// the same draft and session. The record and the transcript are the store's; the elapsed clock is the page's own.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Check, CircleAlert, FileText, Folder, Inbox, Route, Terminal, UserRound, Workflow as WorkflowIcon } from 'lucide-react';
import type { ChatMessage } from '@kestrel/agent-contract/core';
import { draftPhase, personWordsOf, type DraftRecord, type FactoryDraft } from '@kestrel/agent-contract/factories';
import { draftChanges, draftWorkflowView, inputLine, type DraftChange } from '@kestrel/factories';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { ThinkingMark } from '../components/ThinkingMark.tsx';
import { askDialog } from '../components/askDialog.ts';
import { openView } from '../route.ts';
import { useAgents, useRoles, useScopes } from './agentsData.ts';
import { approveDraft, askAgain, discardDraft, reviseDraft, useDraft, useDraftSession, type DraftApplied } from './draftsData.ts';
import { projectNameOf, useFactory, useFactoryWhole } from './factoryData.ts';
import { Floor, To } from './Floor.tsx';
import { useRemembered } from './remembered.ts';
import './new-factory.css';
import { DISCARD_DRAFT } from '../cardCancels.ts';

const SECOND = 1000;

/**
 * Seconds since the draft's turn began, ticking only while it works: the first turn from when the draft started, a
 * revision's from when this page first saw it working (a hand-over mid-turn rewrites the record, so its stamp is no clock).
 */
function useElapsed(r: DraftRecord): number {
  const [now, setNow] = useState(() => Date.now());
  const [turnSeen, setTurnSeen] = useState<number | null>(null);
  useEffect(() => {
    if (!r.working) return setTurnSeen(null);
    setTurnSeen((seen) => seen ?? Date.now());
    const t = setInterval(() => setNow(Date.now()), SECOND);
    return () => clearInterval(t);
  }, [r.working]);
  const since = r.state === 'drafting' ? r.startedAt : turnSeen ?? now;
  return Math.max(0, Math.floor((now - since) / SECOND));
}

const discard = async (r: DraftRecord) => {
  if (!(await askDialog('The draft is thrown away and its session archived. Nothing in the account changes.', 'Discard draft'))) return;
  if (await discardDraft(r.session)) openView(r.factory ? { kind: 'factories', factory: r.factory } : { kind: 'factories' });
};

/** Whether the user folded a draft's card (yellow), remembered per draft and card. */
function useMinimized(session: string, card: 'session' | 'review'): [boolean, (minimized: boolean) => void] {
  const [value, set] = useRemembered(`draft.${session}.${card}.minimized`, '');
  return [value === '1', useCallback((m: boolean) => set(m ? '1' : ''), [set])];
}

/** One line of the transcript: the person's words, the agent's, or a step it took. */
function Line({ m }: { m: ChatMessage }) {
  if (m.author === 'you') {
    const words = personWordsOf(m.text);
    return words === null ? null : <div className="nf-you"><b>You</b><p>{words}</p></div>;
  }
  return <>
    {m.text.trim() && <div className={m.notice ? `nf-agent nf-notice ${m.notice}` : 'nf-agent'}><b>Agent</b><p>{m.text}</p></div>}
    {(m.activity ?? []).map((a, i) => <div className="nf-step" key={a.id ?? i}><Terminal aria-hidden />{a.text}{a.status === 'done' ? <Check aria-hidden /> : a.status === 'failed' ? <CircleAlert aria-hidden /> : null}</div>)}
  </>;
}

function SessionCard({ r }: { r: DraftRecord }) {
  const live = useDraftSession(r.session);
  const messages = live?.messages ?? [];
  const phase = draftPhase(r);
  const said = messages.some((m) => m.author === 'agent' && (m.text.trim() || m.activity?.length));
  const seconds = useElapsed(r);
  const shown = messages.length ? messages : [{ author: 'you', text: r.request, time: '' } satisfies ChatMessage];
  const status = phase === 'ready' ? 'Proposal ready' : r.working ? (said ? 'Agent working…' : 'Starting session…') : phase === 'ended' ? (r.state === 'applied' ? 'Approved' : 'Discarded') : 'No draft yet';
  const back = r.factory ? { kind: 'factories' as const, factory: r.factory } : { kind: 'factories' as const };
  const [minimized, minimize] = useMinimized(r.session, 'session');
  return <InteractionCard label="Agent session" title={r.factory ? `Draft changes to ${r.factoryName ?? 'the factory'}` : 'Draft a new factory'} minimized={minimized} onMinimize={minimize} minimizedStatus={{ title: r.factory ? 'Draft changes' : 'Factory draft', preview: status }}
    onExit={phase === 'ended' ? null : () => void discard(r)} {...(phase === 'ended' ? {} : { cancel: DISCARD_DRAFT })}
    footer={<div className="interaction-card-actions">
      <To className={phase === 'ready' ? 'secondary-button' : 'primary-button'} view={back}>{r.factory ? 'Return to factory' : 'Return to overview'}</To>
      {phase === 'no-draft' && r.note && <button type="button" className="secondary-button" onClick={() => void askAgain(r.session)}>Ask again</button>}
      {phase === 'ready' && <To className="primary-button" view={{ kind: 'factories', draft: r.session, review: true }}>Review proposal</To>}
      {r.state === 'applied' && r.applied && <To className="primary-button" view={{ kind: 'factories', factory: r.applied }}>Open the factory</To>}
    </div>}>
    <div className="nf-transcript" role="log" aria-label="Drafting session output" aria-live="polite">
      {shown.map((m, i) => <Line key={m.id ?? i} m={m} />)}
    </div>
    {r.note && phase !== 'ready' && <p className="nf-note"><CircleAlert aria-hidden />{r.note}</p>}
    <div className="nf-status" role="status">{r.working ? <ThinkingMark status={status} /> : phase === 'ready' ? <Check aria-hidden /> : null}<b>{status}</b>{r.working && <span>{seconds}s</span>}</div>
    {r.working && <p className="nf-hint">You can leave and return to this draft from {r.factory ? 'the factory’s overview' : 'Factory overview'}.</p>}
  </InteractionCard>;
}

// ---- the proposal -----------------------------------------------------------------------------------------------------

function Fact({ Icon, label, children }: { Icon: typeof Folder; label: string; children: ReactNode }) {
  return <div className="nf-fact"><Icon aria-hidden /><b>{label}</b><span>{children}</span></div>;
}

function Workflows({ draft }: { draft: FactoryDraft }) {
  const roles = useRoles();
  const agents = useAgents();
  const named = useMemo(() => agents.map((a) => ({ id: a.id, name: a.def.name })), [agents]);
  return <>{draft.workflows.map((w) => {
    const view = draftWorkflowView(w.text, roles, draft, named);
    return <section className="nf-workflow" key={w.name}>
      <div className="nf-kicker"><WorkflowIcon aria-hidden /> Workflow</div>
      <h2>{view.name}</h2>
      {view.problem && <p className="note">{view.problem}</p>}
      {view.stages.map((s, i) => <div className="nf-stage" key={s.id}>
        <span className="nf-ordinal">{i + 1}</span>
        <div><b>{s.name}</b><p>{s.text}</p>{s.facts.map((line, i) => <p key={`fact-${i}`}>{line}</p>)}{s.ways.map((way, i) => <p key={i}>{way.when ? `${way.when} → ` : '→ '}{way.to}</p>)}</div>
        <span>{s.who}</span>
      </div>)}
    </section>;
  })}</>;
}

function NewProposal({ draft }: { draft: FactoryDraft }) {
  const scopes = useScopes();
  const f = draft.factory;
  return <>
    {f.purpose && <p className="nf-lede">{f.purpose}</p>}
    <Fact Icon={Folder} label="Projects">{(f.projects ?? []).map((k) => projectNameOf(k, scopes)).join(', ') || 'None yet'}</Fact>
    {f.context && <Fact Icon={FileText} label="Context">{f.context}</Fact>}
    <Fact Icon={Inbox} label="Inputs">{draft.inputs.length ? draft.inputs.map((i) => `${i.name}: ${inputLine(i.spec, i.pin, i.collect)}`).join(' · ') : 'Requests you type on its overview'}</Fact>
    <Fact Icon={Route} label="Foreman">{f.foremanInstructions || 'Routes what comes in to a workflow and project, or asks you.'}</Fact>
    {draft.roles.length > 0 && <Fact Icon={UserRound} label="New roles">{draft.roles.map((r) => `${r.name} (${r.kind})${r.about ? `: ${r.about}` : ''}`).join(' · ')}</Fact>}
    <Workflows draft={draft} />
    <Fact Icon={UserRound} label="Agents">{draft.agents.length ? draft.agents.map((a) => `${a.name} · ${a.role}${a.instructions ? `: ${a.instructions}` : ''}`).join(' · ') : 'None: each role runs on its preset'}</Fact>
  </>;
}

function ChangeRow({ c }: { c: DraftChange }) {
  return <div>
    <div className="nf-diff-kind"><b>{c.area}</b><small>{c.op}</small></div>
    <section><strong>{c.item}</strong>{c.detail !== null ? <p>{c.detail}</p> : c.proposed !== undefined && <dl><dt>Current</dt><dd>{c.current || '—'}</dd><dt>Proposed</dt><dd>{c.proposed}</dd></dl>}</section>
  </div>;
}

function ChangeProposal({ r, draft }: { r: DraftRecord; draft: FactoryDraft }) {
  const f = useFactory(r.factory ?? '');
  const whole = useFactoryWhole(r.factory ?? '');
  const scopes = useScopes();
  const changes = useMemo(() => (f ? draftChanges(draft, {
    name: f.name, purpose: f.purpose, projects: f.projects, context: f.context, foremanInstructions: f.foreman.instructions,
    agents: whole?.agentList.map((a) => a.name) ?? [], workflows: whole?.workflowList.map((w) => w.name) ?? [], inputs: f.inputs.map((i) => i.name),
  }, (k) => projectNameOf(k, scopes)) : []), [f, whole, draft, scopes]);
  if (!f) return <p className="note">This factory is not in the account any more. Discard the draft.</p>;
  return <>
    <p className="nf-lede">Review these changes to {f.name}.</p>
    <div className="nf-diff">{changes.map((c, i) => <ChangeRow key={`${c.area}|${c.item}|${i}`} c={c} />)}</div>
    {draft.workflows.length > 0 && <Workflows draft={draft} />}
  </>;
}

/** Request changes keeps the whole proposal in place and opens the note under it (design/new-factory, "revise"). */
function ProposalActions({ r, approve }: { r: DraftRecord; approve: () => void }) {
  const [editing, setEditing] = useRemembered(`draft.${r.session}.revising`, '');
  const [note, setNote] = useRemembered(`draft.${r.session}.note`, '');
  const send = async () => {
    if (!(await reviseDraft(r.session, note.trim()))) return;
    setNote('');
    setEditing('');
    openView({ kind: 'factories', draft: r.session });
  };
  if (editing) return <div className="nf-revise">
    <label>What should the agent change?<textarea autoFocus rows={2} value={note} placeholder="Refer to any part of the proposal above…" onChange={(e) => setNote(e.target.value)} /></label>
    <div className="interaction-card-actions">
      <button type="button" className="secondary-button" onClick={() => setEditing('')}>Cancel</button>
      <button type="button" className="primary-button" disabled={!note.trim()} onClick={() => void send()}>Send revision note</button>
    </div>
  </div>;
  return <div className="interaction-card-actions">
    <button type="button" className="secondary-button" onClick={() => setEditing('yes')}>Request changes</button>
    <button type="button" className="primary-button" onClick={approve}>{r.factory ? 'Approve and apply' : 'Approve and create'}</button>
  </div>;
}

/** What approving answered: the addresses made, each shown this once, and what was left to do by hand. */
function Applied({ applied }: { applied: DraftApplied }) {
  const [copied, setCopied] = useState('');
  return <InteractionCard label="Factory ready" title={applied.addresses.length ? "Copy these addresses now" : "Review what needs attention"} minimizable={false} onExit={() => openView({ kind: 'factories', factory: applied.factory })}
    footer={<div className="interaction-card-actions"><To className="primary-button" view={{ kind: 'factories', factory: applied.factory }}>Open the factory</To></div>}>
    {applied.addresses.length > 0 && <p>Each incoming address is shown once. Give the full address, including its secret, to the service that sends to it.</p>}
    {applied.addresses.map((a) => <div className="nf-address" key={a.name}><b>{a.name}</b><code>{a.address}</code>
      <button type="button" className="secondary-button small" onClick={() => void navigator.clipboard.writeText(a.address).then(() => setCopied(a.name))}>{copied === a.name ? 'Copied' : 'Copy address'}</button></div>)}
    {applied.notes.map((n) => <p className="note" key={n}>{n}</p>)}
  </InteractionCard>;
}

function ReviewCard({ r }: { r: DraftRecord }) {
  const [applied, setApplied] = useState<DraftApplied | null>(null);
  const [minimized, minimize] = useMinimized(r.session, 'review');
  const draft = r.draft;
  if (applied) return <Applied applied={applied} />;
  if (!draft) return <p className="note">There is no proposal yet. <To view={{ kind: 'factories', draft: r.session }}>Back to the session →</To></p>;
  const approve = async () => {
    const answer = await approveDraft(r.session);
    if (!answer) return;
    if (answer.addresses.length || answer.notes.length) setApplied(answer);
    else openView({ kind: 'factories', factory: answer.factory });
  };
  const phase = draftPhase(r);
  return <InteractionCard label={r.factory ? 'Proposed changes' : 'Proposed factory'} title={draft.title} minimized={minimized} onMinimize={minimize}
    onExit={phase === 'ended' ? null : () => void discard(r)} {...(phase === 'ended' ? {} : { cancel: DISCARD_DRAFT })}
    footer={phase === 'ready' ? <ProposalActions r={r} approve={() => void approve()} />
      : phase === 'working' ? <div className="interaction-card-actions"><To className="secondary-button" view={{ kind: 'factories', draft: r.session }}>The agent is revising it: open the session <ArrowRight aria-hidden /></To></div>
        : undefined}>
    {r.factory ? <ChangeProposal r={r} draft={draft} /> : <NewProposal draft={draft} />}
    {(draft.artifacts?.length ?? 0) > 0 && <Fact Icon={Terminal} label="Scripts">
      {draft.artifacts!.map((a) => <div key={a.name}><code>{a.name}</code>{a.description ? ` · ${a.description}` : ''} · {a.content.split('\n').length} lines</div>)}
      <div className="note">Saved as the factory's artifacts when you approve. No run can change them.</div>
    </Fact>}
    {draft.leftOut && <Fact Icon={CircleAlert} label="Left out">{draft.leftOut}</Fact>}
  </InteractionCard>;
}

export function DraftPage({ session, review }: { session: string; review: boolean }) {
  const r = useDraft(session);
  const f = useFactory(r?.factory ?? '');
  if (!r) return <Floor factory={null} crumb="Factory draft" title="No such draft"><p className="note">This draft is not in the account, or it ended more than a week ago.</p></Floor>;
  const title = review ? (r.factory ? 'Review factory changes' : 'Review the proposal') : r.factory ? 'Drafting changes' : 'Factory draft';
  return <Floor factory={f ?? null} section={f ? 'change' : undefined} crumb={title} title={title}>
    <div className="nf">{review ? <ReviewCard r={r} /> : <SessionCard r={r} />}</div>
  </Floor>;
}
