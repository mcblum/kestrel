// The workflow as a proposal would make it (design/factory-flow, "proposal"): a rail from
// shared/workflow-flow.ts, each stage named beside it, and what the proposal adds marked (new).
import { memo, useMemo } from 'react';
import { parseWorkflow, STORED, stepIdOf, stepName } from '@kestrel/agent-contract/workflows';
import { FlowRail } from './FlowRail.tsx';
import { pictureOf, useWorkflow } from './workflowPageData.ts';

const ROW = 30;

export const ProposalFlow = memo(function ProposalFlow({ text, workflowId }: { text: string; workflowId: string | null }) {
  const parsed = useMemo(() => parseWorkflow(text, STORED), [text]);
  const current = useWorkflow(workflowId ?? '');
  if (!parsed.ok) return null;
  const picture = pictureOf(parsed.workflow);
  const before = current?.def.stages;
  const stepsOf = (id: string) => {
    const old = new Set((before?.[id]?.after ?? []).map((step) => JSON.stringify(step)));
    return (parsed.workflow.stages[id]?.after ?? []).map((step, i) => ({ id: stepIdOf(step, i), name: stepName(step), added: !!before?.[id] && !old.has(JSON.stringify(step)) }));
  };
  const isNew = (id: string, to: string): boolean => !!before && !(before[id]?.to.some((t) => t.stage === to) ?? false);
  return <div className="ff-proposal-flow" style={{ '--row': `${ROW}px` } as React.CSSProperties} aria-label="Proposed flow">
    <FlowRail picture={picture} start={0} end={picture.rows.length} row={ROW} />
    <ol>{picture.rows.map((r) => {
      const added = !!before && !before[r.id];
      const newWays = added ? [] : r.ways.filter((w) => isNew(r.id, w.to));
      const steps = stepsOf(r.id);
      return <li key={r.id}>{r.name}{added && <small>(new)</small>}{newWays.map((w) => <small key={w.to}>{w.back ? '↶' : '→'} {w.name ?? 'Finish'} (new)</small>)}{steps.length > 0 && <small className="ff-proposal-steps" title={steps.map((s) => s.name).join(', ')}>After: {steps.map((s) => `${s.name}${s.added ? ' (new)' : ''}`).join(', ')}</small>}</li>;
    })}</ol>
  </div>;
});
