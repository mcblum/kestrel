import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { isBuiltInWorkflow } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { workflowRef } from '@kestrel/agent-contract/shared/pr-workflow';
import { runFactoryOf } from '@kestrel/agent-contract/shared/account-factories';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { openSession, openView } from '../route.ts';
import { actions, useApp } from '../store.ts';
import { revealDockWorkflow } from '../workflowDock.ts';
import { To } from './Floor.tsx';
import { decisionLabel, runDecisionOwner } from './floorModel.ts';
import { isHere, useMachineHere, useMachineName } from './workflowPageData.ts';

function openDecision(sessionId: string, runId: string): void {
  revealDockWorkflow(sessionId, workflowRef(sessionId, { id: runId }));
  openSession(sessionId);
}

export function RunDecision({ run, detail = false }: { run: Run; detail?: boolean }) {
  const label = decisionLabel(run);
  const builtIn = isBuiltInWorkflow(run.workflow.id);
  const here = isHere(run, useMachineHere());
  const machine = useMachineName(run.machine);
  const owner = useApp(useShallow((s) => builtIn && s.workspace
    ? runDecisionOwner(run, s.sessionsById.get(run.lead ?? ''), s.workspace.archived, s.putAway)
    : null));
  const cardSession = owner?.kind === 'card' ? owner.session.id : null;
  const factory = useApp((s) => runFactoryOf(run, s.workflows?.workflows ?? []));
  const [restoring, setRestoring] = useState(false);
  const [restoreAccepted, setRestoreAccepted] = useState(false);
  useEffect(() => {
    if (restoreAccepted && cardSession) {
      setRestoreAccepted(false);
      openDecision(cardSession, run.id);
    }
  }, [restoreAccepted, cardSession, run.id]);
  const view = { kind: 'factories' as const, workflow: run.workflow.id, run: run.id };
  if (!label) return null;
  if (!here) return detail ? null : <To view={view} title={machine}>On {machine}</To>;
  if (!builtIn) return detail ? null : <To view={view}>{label} ↗</To>;
  if (!owner) return null;

  if (owner.kind === 'card') return <button className={detail ? "secondary-button small" : "run-text-action"} type="button" onClick={() => openDecision(owner.session.id, run.id)}>{label} <ArrowUpRight aria-hidden /></button>;
  const archived = owner.kind === 'archived' ? owner.session : undefined;
  const archivedContainer = owner.kind === 'archived' ? owner.container : undefined;
  if (!detail) return <To view={view}>{archived && !archivedContainer ? 'Restore session' : 'View run'} →</To>;
  const back = <To view={factory ? { kind: 'factories', factory, section: 'runs' } : { kind: 'factories', page: 'all' }}>Back to Runs</To>;
  if (archived && archivedContainer) return <div className="notice run-owner-notice">
    <p>{archived.title} is under {archivedContainer}. Restore {archivedContainer} from Archived to open the workflow card.</p>
    <div className="run-row-actions">
      <button type="button" className="secondary-button small" onClick={() => openView({ kind: 'settings', section: 'archived' })}>Open Archived</button>
      {back}
    </div>
  </div>;
  if (archived) return <div className="notice run-owner-notice">
    <p>{archived.title} is archived. Restore it to open the workflow card.</p>
    <div className="run-row-actions">
      <button type="button" className="secondary-button small" disabled={restoring || restoreAccepted} onClick={async () => {
        setRestoring(true);
        try {
          setRestoreAccepted(await actions.archive('session', archived.id, false, false));
        } finally {
          setRestoring(false);
        }
      }}>{restoring || restoreAccepted ? 'Restoring…' : 'Restore session'}</button>
      {back}
    </div>
  </div>;
  return <div className="notice run-owner-notice">
    <p>{owner.kind === 'unavailable' ? `The workflow card in ${owner.session.title} is unavailable.` : `The owning session${run.lead ? ` (${run.lead})` : ''} could not be found.`}</p>
    {back}
  </div>;
}
