// The Results tabs (design/factory-results, approved by Matt 2026-12-17; Factories design, section 15, "Results"): a
// workflow's and an agent's counted scores for a period, as plain read-only tables. Every number and word comes from
// shared/factory-results.ts; this page only lays them out. Bold marks the highest value of a column, as drawn; there is
// no colour for good or bad and no chart.
import { useState, type ReactNode } from 'react';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';
import {
  agentHeadlineText, doneText, durationText, headlineText, OUTCOME_WORDS, PEER_SHARE_MIN, peerShareText, periodLabel, periodShareText,
  RESULT_PERIODS, RESULTS_RUNS_MAX, RECORDED_FROM, periodWindows,
  type AgentPeriodRow, type AgentResults, type PeriodRow, type ResultPeriod, type StageColumn, type StageRow, type WorkflowResults,
} from '@kestrel/server/factory-results';
import { PageSection } from '../components/PageSection.tsx';
import { startOfTomorrow, useAgentResults, useResultPeriod, useWorkflowResults } from './resultsData.ts';
import { useRunTitle } from './runTitles.ts';
import { useRuns } from './workflowsData.ts';
import './results.css';

type Cell = ReactNode;

/** A read-only table: the first cell of a row is its heading. */
function ResultTable({ label, headers, rows }: { label: string; headers: readonly string[]; rows: readonly { key: string; cells: readonly Cell[] }[] }) {
  return <div className="result-scroll">
    <table aria-label={label}>
      <thead><tr>{headers.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key}>{r.cells.map((c, i) => (i === 0 ? <th key={i} scope="row">{c}</th> : <td key={i}>{c}</td>))}</tr>)}</tbody>
    </table>
  </div>;
}

/** The period select at the right of the headline: "Last 28 days · Nov 19 – Dec 16". */
function PeriodSelect({ period, choose, until }: { period: ResultPeriod; choose: (p: ResultPeriod) => void; until: number }) {
  return <select aria-label="Period" value={period} onChange={(e) => choose(Number(e.target.value) as ResultPeriod)}>
    {RESULT_PERIODS.map((days) => <option key={days} value={days}>Last {days} days · {periodLabel(periodWindows(until, days).now)}</option>)}
  </select>;
}

function Shell({ title, period, choose, until, children }: { title: string; period: ResultPeriod; choose: (p: ResultPeriod) => void; until: number; children: ReactNode }) {
  return <div className="results">
    <PageSection title={title} headingAction={<PeriodSelect period={period} choose={choose} until={until} />}>{children}</PageSection>
  </div>;
}

/** What shows before the first answer, or when it could not be had. */
function NotYet({ held }: { held: Sourced<unknown> }) {
  return <p className="note">{held.state === 'unavailable' ? held.reason : 'Loading results…'}</p>;
}

const capNote = (row: { capped: boolean }) => row.capped && <p>Only the newest {RESULTS_RUNS_MAX} runs of this period are counted.</p>;
const recordedFrom = new Date(`${RECORDED_FROM}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

// ---- a workflow ------------------------------------------------------------------------------------------------------

const STAGE_HEADERS: readonly [string, StageColumn | null][] = [['Stage', null], ['Runs', null], ['Retries', 'retries'], ['Failures', 'failures'], ['Working', 'workingMs'], ['Waiting', 'waitingMs'], ['Asked you', 'asked'], ['Sent back', 'sentBack']];

function stageCell(row: StageRow, column: StageColumn): Cell {
  const v = row[column];
  const text = column === 'workingMs' || column === 'waitingMs' ? durationText(v) : v === null ? '—' : String(v);
  return row.top.includes(column) ? <strong>{text}</strong> : text;
}

function periodCells(row: PeriodRow): Cell[] {
  return [periodLabel(row), row.runs, doneText(row), row.failed, row.stopped, durationText(row.totalMs), durationText(row.workingMs), durationText(row.waitingMs)];
}

function WorkflowTables({ r }: { r: WorkflowResults }) {
  const runs = useRuns();
  const titleOf = useRunTitle();
  const label = periodLabel(r.now);
  return <>
    {r.few ? <>
      <p>Too few runs ended in this period to compare completion rates.</p>
      <ResultTable label="Runs" headers={['Run', 'Ended', 'Outcome', 'Total', 'Working', 'Waiting', 'Retries', 'Asked you']}
        rows={r.runs.map((row) => {
          const run = runs.find((x) => x.id === row.id);
          return { key: row.id, cells: [run ? titleOf(run) : 'Run', new Date(row.endedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), OUTCOME_WORDS[row.outcome],
            durationText(row.totalMs), durationText(row.workingMs), durationText(row.waitingMs), row.retries ?? '—', row.asked ?? '—'] };
        })} />
    </> : <>
      <p>Runs ending in each period, across all versions. Times are medians per run.</p>
      <ResultTable label="Periods" headers={['Period', 'Runs', 'Done', 'Failed', 'Stopped', 'Total', 'Working', 'Waiting']}
        rows={[{ key: 'now', cells: periodCells(r.now) }, { key: 'before', cells: periodCells(r.before) }]} />
    </>}
    {capNote(r.now)}
    <PageSection title="Stages" headingAction={<span>{label}</span>}>
      <p>Each run counts once per stage reached. Times are medians per run, including retries.{!r.few && ' Bold marks the highest value in each column after Runs.'}</p>
      <ResultTable label="Stages" headers={STAGE_HEADERS.map(([h]) => h)}
        rows={r.stages.map((row) => ({ key: row.id, cells: [row.name, row.runs, ...STAGE_HEADERS.slice(2).map(([, c]) => stageCell(row, c!))] }))} />
      <p>“Asked you” counts gates, questions and cards that needed your answer. “Sent back” counts requests for changes.</p>
      {r.untallied > 0 && <p>{r.untallied === 1 ? '1 run' : `${r.untallied} runs`} started before {recordedFrom}, when stage times, retries, asks and send-backs began to be recorded; {r.untallied === 1 ? 'it counts' : 'they count'} only toward Runs and Failures.</p>}
    </PageSection>
    {r.verification && <PageSection title="Verification">
      <div><strong>{r.verification.failed} of {r.verification.tried} claims failed</strong> · {r.verification.worked} worked. Claims the agent couldn’t try are excluded.</div>
    </PageSection>}
  </>;
}

export function WorkflowResultsTab({ workflowId }: { workflowId: string }) {
  const [period, choose] = useResultPeriod(`workflow.${workflowId}`);
  const [until] = useState(startOfTomorrow);
  const held = useWorkflowResults(workflowId, period, until);
  if (held.state !== 'ready') return <Shell title="Results" period={period} choose={choose} until={until}><NotYet held={held} /></Shell>;
  const r = held.value;
  return <Shell title={headlineText(r.headline)} period={period} choose={choose} until={until}>
    {r.now.runs === 0
      ? <p>No runs ended during this period.{period !== RESULT_PERIODS[0] && ` Choose the last ${RESULT_PERIODS[0]} days to see earlier runs.`}</p>
      : <WorkflowTables r={r} />}
  </Shell>;
}

// ---- an agent --------------------------------------------------------------------------------------------------------

function agentCells(row: AgentPeriodRow): Cell[] {
  return [periodLabel(row), row.completed, row.sentBack, periodShareText(row), row.claimsTried, row.claimsFailed];
}

function AgentTables({ r, agentId }: { r: AgentResults; agentId: string }) {
  return <>
    <p>Completed parts across all versions. A part counts once even if it came back more than once.</p>
    <ResultTable label="Periods" headers={['Period', 'Completed parts', 'Sent back', 'Share sent back', 'Claims tried', 'Claims failed']}
      rows={[{ key: 'now', cells: agentCells(r.now) }, { key: 'before', cells: agentCells(r.before) }]} />
    <p>Verifiers checked this agent’s work. Only claims they could try count toward the total.</p>
    <PageSection title={`${r.roleName} agents in this factory`} headingAction={<span>{periodLabel(r.now)}</span>}>
      <p>By share of completed parts sent back, across all workflows.</p>
      <ResultTable label="Agents" headers={['Agent', 'Completed parts', 'Sent back', 'Share sent back']}
        rows={r.peers.map((p) => ({ key: p.id, cells: [p.id === agentId ? <strong>{p.name}</strong> : p.name, p.completed, p.sentBack, peerShareText(p)] }))} />
      <p>Shares appear after {PEER_SHARE_MIN} completed parts.</p>
    </PageSection>
  </>;
}

export function AgentResultsTab({ agentId }: { agentId: string }) {
  const [period, choose] = useResultPeriod(`agent.${agentId}`);
  const [until] = useState(startOfTomorrow);
  const held = useAgentResults(agentId, period, until);
  if (held.state !== 'ready') return <Shell title="Results" period={period} choose={choose} until={until}><NotYet held={held} /></Shell>;
  const r = held.value;
  return <Shell title={agentHeadlineText(r.now)} period={period} choose={choose} until={until}>
    {r.now.completed === 0 && r.before.completed === 0 && r.peers.every((p) => p.completed === 0)
      ? <p>No parts were completed during this period.{period !== RESULT_PERIODS[0] && ` Choose the last ${RESULT_PERIODS[0]} days to see earlier parts.`}</p>
      : <AgentTables r={r} agentId={agentId} />}
  </Shell>;
}
