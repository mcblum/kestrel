// A run's history as Design drew it (design/workflow-inputs): newest first, each line its time, what happened and what
// came of it, down to how the run started. An answered gate's line says what was chosen and where the run went. Drawn
// on the run's page and under a workflow card docked in a conversation.
import { opener, openSession } from '../route.ts';
import type { Run } from '@kestrel/agent-contract/workflows';
import { usePushedArrivals } from './factoryData.ts';
import { historyOf } from './runHistory.ts';
import { RunSteps } from './RunSteps.tsx';
import { receiptOf } from '../components/WorkflowAskCard.tsx';

const timeOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function RunHistoryList({ run: w, links = false }: { run: Run; links?: boolean }) {
  const arrival = usePushedArrivals().find((a) => a.runs.includes(w.id));
  const lines = historyOf(w).map((h) => {
    if (h.step?.outcome === 'answered') {
      const r = receiptOf(w, h.step);
      return { ...h, title: r.title, text: r.next ? `Next · ${r.next}` : h.text };
    }
    return { ...h, title: w.def.stages[h.stage]?.name ?? h.stage };
  }).reverse();
  const started = arrival ? (arrival.source.kind === 'you' ? 'Started by hand' : arrival.decision === 'routed' ? 'Foreman routed the request' : 'Request received') : 'Run started';
  return <section className="wa-history" aria-label="Run history">
    <h2>Run history</h2>
    {lines.map((h, i) => <div key={i}><time>{timeOf(h.at)}</time><div><b>{h.title}</b><small>{h.text}{h.tries > 1 ? ` · Try ${h.tries}` : ''}</small>{h.steps && <RunSteps steps={h.steps} />}</div>
      {links && h.session && <a className="end" role="link" tabIndex={0} {...opener((newTab) => openSession(h.session!, newTab))}>Open session ↗</a>}</div>)}
    <div><time>{timeOf(w.startedAt)}</time><span><b>{started}</b><small>{w.startWait ? 'Waiting for start options' : w.def.name}</small></span></div>
  </section>;
}
