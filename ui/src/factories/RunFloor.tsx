// A run’s current stage, decisions and recorded history.
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { isStopping, type Run } from '@kestrel/agent-contract/workflows';
import type { WorkflowSummary } from '@kestrel/factories';
import { isBuiltInWorkflow, PR_CONTROL_REFUSAL } from '@kestrel/agent-contract/reviews';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { useCardMinimized } from '../cardMinimized.ts';
import { actions } from '../store.ts';
import { AskHere } from './RunAsk.tsx';
import { atGate } from './stageSplitModel.ts';
import { opener, openSession, openView } from '../route.ts';
import { RunArtifactsSection } from './RunArtifacts.tsx';
import { useJobRun } from './runReview.tsx';
import { useScopes } from './agentsData.ts';
import { usePushedArrivals } from './factoryData.ts';
import { Section, To } from './Floor.tsx';
import { askedByRun, canStopRun, isSessionOrigin, decisionLabel, needsYou, runStatus, sentRequests, type RunStatus } from './floorModel.ts';
import { stageSessions } from './runTrace.ts';
import { flowEvents, StageFlow, type StageSelection } from './StageFlow.tsx';
import { RunStatusCard, standingVisit } from './RunStatusCard.tsx';
import { runReference, runSpan } from './runWords.ts';
import { RunDecision } from './RunDecision.tsx';
import { useRunProject, useRunTitle } from './runTitles.ts';
import { controlRun, useRun, type RunControl } from './workflowPageData.ts';
import { DesignReview } from '../components/DesignReview.tsx';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
// A review of several designs (one per conversation) shows this designer too.
import { hasDesigner } from '@kestrel/agent-contract/reviews';
import { rootOf } from '@kestrel/agent-contract/core';
import { requestCardHome } from '@kestrel/code-review';
import { VerifyReport } from '../components/VerifyReport.tsx';
import { CardBlocks } from '../components/FactoryCardView.tsx';
import { reportPayloadOf } from '@kestrel/agent-contract/factories';
import '../styles/factory-card-view.css';
import { hostTerms, type HostKind } from '@kestrel/agent-contract/core';
import { VERIFY_KIND } from '@kestrel/agent-contract/reviews';
import { useApp } from '../store.ts';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { PAUSE_RUN } from '../cardCancels.ts';

/** The card a waiting run shows, by what it waits on. */
const CARD_LABEL: Partial<Record<RunStatus, string>> = { 'Agent question': 'Agent question', 'Design review': 'Design review', 'QA failure': 'QA failure', 'Gate': 'Gate' };

/**
 * Stop, asked twice: the run ends where it is, on whichever computer runs it; a pull request workflow's card is
 * cancelled. A run that is stopping already, finishing the steps that always run, offers Stop now, which leaves them.
 */
function StopButton({ run: w }: { run: Run }) {
  const [confirming, setConfirming] = useState(false);
  const stopping = isStopping(w);
  // Stop asked once and the run now stopping: the first press of Stop now is its own question.
  useEffect(() => setConfirming(false), [stopping]);
  if (!canStopRun(w)) return null;
  return <button type="button" className="secondary-button small" onClick={() => { if (!confirming) return setConfirming(true); setConfirming(false); void controlRun(w.id, 'stop', stopping ? { now: true } : {}); }}
    title={stopping ? 'Stop without finishing the steps that are left' : undefined}>{confirming ? 'Confirm stop' : stopping ? 'Stop now' : 'Stop workflow'}</button>;
}

/**
 * The workflow's own controls, at the right of the run's title (design/stage-split): Pause or Resume workflow and the
 * two-step Stop workflow, from any computer (each carried to the one that runs it). A stopped or ended run
 * has none: its Retry is in the split of the stage it stopped at. Retry and Skip belong to that stage, never here.
 */
export function RunControls({ run: w }: { run: Run }) {
  const onCard = isBuiltInWorkflow(w.workflow.id);
  const run = (control: RunControl) => void controlRun(w.id, control);
  return <>
    {!onCard && !isStopping(w) && (w.state === 'running' || w.state === 'waiting') && <button type="button" className="secondary-button small" onClick={() => run('pause')}>Pause workflow</button>}
    {!onCard && w.state === 'paused' && <button type="button" className="secondary-button small" onClick={() => run('resume')}>Resume workflow</button>}
    <StopButton run={w} />
  </>;
}

/**
 * A design stage's card, drawn here as in the conversation it was raised in (the top of the lead's tree, the request
 * cards' one rule): the same card, read from that conversation's copy in the store, answered the same way. Until that
 * conversation is here, the card says where it is.
 */
function DesignHere({ run: w, designer, fallback }: { run: Run; designer: string; fallback: ReactNode }) {
  const home = useApp((s) => (s.workspace && w.lead ? rootOf(w.lead, s.workspace.links) : w.lead));
  useEffect(() => (home ? actions.watch(home) : undefined), [home]);
  const card = useApp((s) => (home ? s.live.get(home)?.messages.findLast((m) => m.suggestion?.kind === DESIGN_KIND && hasDesigner(m.suggestion.payload, designer))?.suggestion : undefined)) as Suggestion | undefined;
  // The card itself stands on the page as the gate's does; only the pointer elsewhere sits under a heading.
  if (!home || !card) return <Section title="Waiting on you">{fallback}</Section>;
  return <DesignReview sessionId={home} suggestion={card} />;
}

/** A design or a QA failure: its card is the session's own; this says so and opens it there. */
function CardElsewhere({ run: w, session, label }: { run: Run; session: string; label: string }) {
  const ask = w.ask!;
  const stage = w.def.stages[ask.stage]?.name ?? ask.stage;
  const [minimized, minimize] = useCardMinimized(`factory.ask.${w.id}.${ask.at}`);
  return <InteractionCard title={ask.line} label={`${label} · ${stage}`} minimized={minimized} onMinimize={minimize}
    cancel={PAUSE_RUN} onExit={() => void controlRun(w.id, 'pause')}
    footer={<div className="interaction-card-actions"><button type="button" className="primary-button" {...opener((newTab) => openSession(session, newTab))}>Open its card<ArrowUpRight aria-hidden /></button></div>}>
    <p>{label === 'Design review' ? 'The design, with its screenshots, is on its card in the session that drew it.' : 'What was tried, and what failed, is on its card in the session that tried it.'}</p>
  </InteractionCard>;
}

function Waiting({ run: w, status }: { run: Run; status: RunStatus }) {
  if (!needsYou(status)) return null;
  const session = w.ask?.session ?? null;
  if (status === 'Design review' && session) return <DesignHere run={w} designer={session} fallback={<CardElsewhere run={w} session={session} label={CARD_LABEL[status]!} />} />;
  return null;
}

function RunVerification({ run }: { run: Run }) {
  const home = useApp((s) => {
    if (!s.workspace || !run.lead) return run.lead;
    return requestCardHome(run.lead, s.workspace.links, s.workspace.workstreams,
      (id) => s.workspace!.sessions.some((session) => session.id === id));
  });
  useEffect(() => (home ? actions.watch(home) : undefined), [home]);
  const messages = useApp((s) => home ? s.live.get(home)?.messages : undefined);
  if (!home) return null;
  const stages = new Set(Object.values(run.stages).map((stage) => stage.session));
  const cards = messages?.flatMap(({ suggestion }) => suggestion?.kind === VERIFY_KIND &&
    stages.has(String(suggestion.payload.verifierId)) ? [<VerifyReport key={suggestion.id} sessionId={home} suggestion={suggestion} />] : []);
  if (cards?.length || run.ask?.kind !== 'verify') return cards;
  return <Section title="Waiting on you"><CardElsewhere run={run} session={home} label="QA failure" /></Section>;
}

/** What the run's stages reported on their cards this visit, drawn from the run's own record (docs/designs/factory-cards.md). */
function ReportedCards({ run }: { run: Run }) {
  const cards = Object.keys(run.def.stages).flatMap((stage) => {
    const payload = run.def.stages[stage]!.card && !run.def.stages[stage]!.card!.from ? reportPayloadOf(run, stage) : null;
    return payload ? [payload] : [];
  });
  if (cards.length === 0) return null;
  return <Section title="Reported cards" count={cards.length}>
    {cards.map((c) => <div key={c.stage} className="fc-reported">
      <h3>{c.title} <small>{c.stageName}</small></h3>
      {c.plan && <dl className="fc-fact fc-plan"><dt>{c.plan.label}</dt><dd>{c.plan.digest}</dd></dl>}
      {!c.complete && <p className="fc-held">{c.incomplete ?? 'What this card shows is incomplete.'}</p>}
      <CardBlocks blocks={c.blocks} />
    </div>)}
  </Section>;
}

/** The sessions of the stage the run is on: who asked for it, its lead, the stage's own. */
function RunSessions({ run: w }: { run: Run }) {
  const { lead, requester, stage } = stageSessions(w);
  const session = requester || lead || stage;
  return <>
    {session && <a role="link" tabIndex={0} {...opener(newTab => openSession(session, newTab))}>
      {requester ? 'Requesting session' : lead ? 'Lead session' : 'Stage session'} ↗
    </a>}
    {stage && stage !== session && <a role="link" tabIndex={0} {...opener(newTab => openSession(stage, newTab))}>Stage session ↗</a>}
  </>;
}

export function RunFloor({ run: w, workflow, factory, selection }: { run: Run; workflow: WorkflowSummary; factory: { id: string; builtIn: boolean }; selection: StageSelection }) {
  const status = runStatus(w);
  const onCard = isBuiltInWorkflow(w.workflow.id);
  const over = w.state === 'ended' || w.state === 'stopped';
  const askedBy = askedByRun(w);
  const scheduled = useJobRun(w);
  const last = standingVisit(w, flowEvents(w));
  return <div className="reading">
    <div className="decision run-links">
      {!over && <RunSessions run={w} />}
      {over && w.lead && <a role="link" tabIndex={0} {...opener((newTab) => openSession(w.lead!, newTab))}>Open session ↗</a>}
      <To view={{ kind: 'factories', workflow: workflow.id }}>Workflow ↗</To>
      {w.input.chain && w.input.chain.run !== askedBy && !isSessionOrigin(w.input.chain.run) && <RunLink id={w.input.chain.run} words={(name) => `Started by ${name}`} />}
      {startedRuns(w).map((id) => <RunLink key={id} id={id} words={(name) => `Started ${name}`} />)}
      {askedBy && <RunLink id={askedBy} words={(name) => `Asked by ${name}`} />}
      {sentRequests(w).map((r) => <AskedLink key={r.arrival} {...r} />)}
      <RequestLink run={w} />
      {scheduled && <a role="link" tabIndex={0} {...opener((newTab) => openView({ kind: 'jobs', id: scheduled.job.id, run: scheduled.row.occurrence }, newTab))}>Scheduled run ↗</a>}
      {w.state !== 'ended' && !factory.builtIn && <To view={{ kind: 'factories', factory: factory.id, section: 'move', item: w.id }}>Move run</To>}
    </div>
    <RunStatusCard run={w} last={last} selection={selection}>
      {!over && onCard && (decisionLabel(w) ? <div className="run-status-row"><RunDecision key={w.id} run={w} detail /></div> : <p className="run-status-row note">{PR_CONTROL_REFUSAL}</p>)}
    </RunStatusCard>
    {/* A gate is answered in its stage's split; the options a run waits for, and a gate's receipt, stay here. */}
    {!onCard && !atGate(w) && <div className="wa-region"><AskHere run={w} /></div>}
    {!onCard && w.state === 'waiting' && w.wait && <p className="note">{w.wait.line}</p>}
    {w.notes?.map((note) => <p className="note" key={note.id}>From {note.fromTitle}: {note.text}</p>)}
    {!onCard && <Waiting run={w} status={status} />}
    {!onCard && <RunArtifactsSection run={w} />}
    {!onCard && <RunVerification run={w} />}
    {!onCard && <ReportedCards run={w} />}
    {/* Always shown: the flow is the run's page, so no preference (an older history choice) hides it. */}
    <StageFlow run={w} selection={selection} />
  </div>;
}

function RequestLink({ run }: { run: Run }) {
  const lookup = useApp((s) => run.lead ? s.pullRequests.get(run.lead) : undefined);
  const { number, host } = (run.data.request ?? {}) as { number?: number; host?: HostKind };
  const request = lookup?.state === 'ready' ? lookup.value.pullRequests.find((pr) => pr.number === number) : undefined;
  return request ? <a href={request.url} target="_blank" rel="noreferrer">{hostTerms(host).long} #{request.number} ↗</a> : null;
}

/** The runs this run's workflow stages started (workflows/chain.ts keeps them under `data.chained`). */
const startedRuns = (w: Run): string[] => [...new Set(Object.values((w.data.chained ?? {}) as Record<string, string>))];

/** A link to another run of the account's: the one that started this, or one this started. */
function RunLink({ id, words }: { id: string; words: (name: string) => string }) {
  const other = useRun(id);
  if (!other) return null;
  return <To view={{ kind: 'factories', workflow: other.workflow.id, run: other.id }}>{words(other.workflow.name)} ↗</To>;
}

/**
 * A request this run sent to another factory (section 15, "A request to another factory"): the runs it became, or,
 * until the foreman routed it, the factory's page where its arrival is listed.
 */
function AskedLink({ arrival, factory, factoryName }: { arrival: string; factory: string; factoryName: string }) {
  const runs = usePushedArrivals().find((a) => a.id === arrival)?.runs ?? NO_IDS;
  if (runs.length > 0) return <>{runs.map((id) => <RunLink key={id} id={id} words={(name) => `Asked ${factoryName || 'a factory'}: ${name}`} />)}</>;
  return <To view={{ kind: 'factories', factory, section: 'runs' }}>Asked {factoryName || 'a factory'} ↗</To>;
}
const NO_IDS: readonly string[] = [];

/** The title and line of a run's page: its request, then project and request number, workflow and version, and when. */
export function useRunHeading(w: Run): { title: string; line: string } {
  const scopes = useScopes();
  const titleOf = useRunTitle();
  const local = useRunProject(w)?.name;
  const project = local ?? (w.project ? scopes.find((p) => p.projectId === w.project)?.name : undefined);
  const where = [project, runReference(w)].filter(Boolean).join(' ');
  return { title: titleOf(w), line: [where, `${w.workflow.name} v${w.workflow.version}`, runSpan(w)].filter(Boolean).join(' · ') };
}
