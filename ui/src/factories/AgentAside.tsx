import { Listing } from '../components/Listing.tsx';
// The column beside an agent's page: its scorecard and its reference files (design/factory-agent, "mature" and "empty").
// The scorecard is the server's (shared/agent-parts.ts `scorecardOf`): the headline for the agent's kind, a bar per
// version with the count behind it, and the table for the version before and the one in use. Only the version in use
// is bold, as drawn; nothing else is emphasised as better or worse.
import { ArrowUpRight, FileText } from 'lucide-react';
import type { AgentFile } from '@kestrel/agent-contract/shared/account-agents';
import { currentScore, headlineOf, SCORE_ROWS, scoreBars, scoreColumns, type Scorecard } from '@kestrel/server/agent-parts';
import { useScorecard } from './agentsData.ts';

const sizeText = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
/** The tallest bar, in pixels, as drawn. */
const BAR_HEIGHT = 50;

interface Props {
  agentId: string;
  version: number;
  showFiles?: boolean;
  files: readonly AgentFile[];
  /** Opens the agent's Sessions tab. */
  showSessions: () => void;
}

export function AgentAside({ agentId, version, files, showFiles = true, showSessions }: Props) {
  const card = useScorecard(agentId);
  return <aside>
    <div className="agent-section"><h2>Scorecard</h2><small>Version {version}</small></div>
    {card?.started ? <ScorecardBody card={card} showSessions={showSessions} /> : <p className="muted">The first completed part will start this version’s scorecard.</p>}
    {showFiles && <><div className="agent-section refs"><h2>Reference files</h2><small>Read only</small></div>
    {files.length === 0 ? <p className="muted">No files attached.</p> : files.map((f) => <div className="file-row" key={f.name}><FileText size={15} aria-hidden />{f.name}<small>{sizeText(f.size)}</small></div>)}</>}
  </aside>;
}

function ScorecardBody({ card, showSessions }: { card: Scorecard; showSessions: () => void }) {
  const headline = headlineOf(card.kind, currentScore(card));
  const columns = scoreColumns(card);
  return <>
    <div className="trend">
      {headline.value ? <><b>{headline.value}</b> {headline.label}</> : <span>{headline.label}</span>}
      {headline.amount !== null && <div className="plot" role="list" aria-label={`${headline.label}, by version`}>
        {scoreBars(card).map((bar) => <div role="listitem" key={bar.version} title={`Version ${bar.version}: ${bar.headline.behind}`} aria-label={`Version ${bar.version}: ${bar.headline.value} ${bar.headline.label}, ${bar.headline.behind}`}>
          <span>{bar.headline.value}</span>
          <i style={{ height: `${Math.max(bar.height * BAR_HEIGHT, bar.headline.amount === null ? 0 : 6)}px` }} />
          <span>v{bar.version}</span>
        </div>)}
      </div>}
    </div>
    <Listing className={columns.length === 1 ? 'single' : undefined}>
      <thead><tr><th>Measure</th>{columns.map((c) => <th key={c.version}>v{c.version}</th>)}</tr></thead>
      <tbody>{SCORE_ROWS.map((row) => <tr key={row.label}><td>{row.label}</td>{columns.map((c) => <td key={c.version}>{row.value(c)}</td>)}</tr>)}</tbody>
    </Listing>
    <button type="button" className="text-action" onClick={showSessions}>See recent sessions<ArrowUpRight size={14} aria-hidden /></button>
  </>;
}
