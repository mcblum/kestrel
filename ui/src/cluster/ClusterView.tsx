// Overview → Cluster (design/cluster, approved 2026-12-21): the map of the account's computers around Kestrel Connect,
// then one read-only Listing of the same computers in the same order, updated in place on each beat. The same on every
// computer of the account and in a plain browser: everything comes from the store (useCluster.ts).
import { Monitor, Server } from 'lucide-react';
import {
  CLUSTER_STATE_LABEL, clusterCounts, clusterFootnote, computerFacts, countsLine, reportAge, toneOf, type ClusterComputer,
} from '@kestrel/agent-contract/computers';
import { Listing } from '../components/Listing.tsx';
import { opener, openView } from '../route.ts';
import { ClusterMap } from './ClusterMap.tsx';
import { useClusterData, useNow } from './useCluster.ts';
import './cluster.css';

const DASH = '—';
/** Report ages are in seconds. */
const TICK_MS = 1000;

const DOT = { live: 'green', high: 'amber', quiet: 'idle' } as const;

function Reading({ value, high, quiet }: { value: number | null; high: boolean; quiet: boolean }) {
  if (value === null) return <>{DASH}</>;
  return (
    <span className={`cluster-reading${high ? ' high' : ''}`}>
      <span className={`cluster-bar${quiet ? ' last' : ''}`}><i style={{ width: `${Math.min(100, value)}%` }} /></span>
      <span>{value}%</span>
    </span>
  );
}

function ComputerRow({ c, now }: { c: ClusterComputer; now: number }) {
  const tone = toneOf(c.state);
  const quiet = tone === 'quiet';
  const live = !quiet;
  const Icon = c.kind === 'node' ? Server : Monitor;
  const takes = !live || c.takesWork === 'unknown' ? DASH : c.takesWork ? 'Yes' : 'No';
  return (
    <tr className={`cluster-row ${tone}`} data-computer={c.id}>
      <td>
        <div className="cluster-identity">
          <Icon aria-hidden />
          <div>
            <strong>{c.name}</strong>
            <small>{computerFacts(c)}</small>
          </div>
        </div>
      </td>
      <td><span className="cluster-condition"><span className={`status-dot ${DOT[tone]}`} aria-hidden />{CLUSTER_STATE_LABEL[c.state]}</span></td>
      <td data-label="CPU"><Reading value={c.cpu} high={live && c.state === 'high-cpu'} quiet={quiet} /></td>
      <td data-label="Memory"><Reading value={c.memory} high={live && c.state === 'high-memory'} quiet={quiet} /></td>
      <td data-label="Load (1m)">{c.load1 === null ? DASH : c.load1.toFixed(2)}</td>
      <td data-label="Sessions">{live ? c.sessions : DASH}</td>
      <td data-label="Takes work">{takes}</td>
      <td data-label="Last report">{reportAge(c.at, now)}</td>
    </tr>
  );
}

const openConnections = opener((newTab) => openView({ kind: 'settings', section: 'connections' }, newTab));

export function ClusterView() {
  const { computers, paused, statusMs } = useClusterData();
  const now = useNow(TICK_MS);
  const counts = clusterCounts(computers);
  const pausedNote = paused && (
    <p className="cluster-paused" role="status">Updates paused: this window is not connected to Kestrel Connect. Readings keep ageing until it is again.</p>
  );
  // Only this computer, or none: there is nothing to compare yet.
  if (!computers.some((c) => !c.here)) {
    return (
      <div className="page column cluster">
        {pausedNote}
        <div className="empty-quiet">
          <p className="empty-quiet-title">No other computers on this account yet</p>
          <p>Add a computer or a worker node in <button type="button" className="link-button" {...openConnections}>Settings → Connections</button>.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="page column cluster">
      <section className="page-section cluster-health" aria-labelledby="cluster-computers">
        <div className="cluster-field">
          {pausedNote}
          <ClusterMap computers={computers} now={now} />
          <div className="cluster-caption">
            <h2 id="cluster-computers">Computers <span className="section-count">· {counts.total}</span></h2>
            <span>{countsLine(counts)}</span>
          </div>
        </div>
        <Listing className="cluster-table" aria-label="Computer health">
          <thead>
            <tr>
              <th>Computer</th><th>Status</th><th>CPU</th><th>Memory</th><th>Load (1m)</th><th>Sessions</th><th>Takes work</th><th>Last report</th>
            </tr>
          </thead>
          <tbody>{computers.map((c) => <ComputerRow key={c.id} c={c} now={now} />)}</tbody>
        </Listing>
        <p className="cluster-key">{clusterFootnote(counts, statusMs)}</p>
      </section>
    </div>
  );
}
