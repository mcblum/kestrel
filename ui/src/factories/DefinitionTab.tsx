// A workflow's Definition & versions tab (design/factory-flow, "definition"): the chosen version's canonical text, what
// changed from the version before it (react-diff-view), and the versions kept, each with what it changed. An earlier
// version can be loaded into the current draft. Which version is chosen is remembered for this workflow.
import { WorkflowDefinitionEditor } from './WorkflowDefinitionEditor.tsx';
import { useMemo } from 'react';
import { Diff, Hunk, parseDiff } from 'react-diff-view';
import 'react-diff-view/style/index.css';
import { workflowVersion } from '@kestrel/factories';
import type { WorkflowSummary } from '@kestrel/factories';
import { shownWorkflowText, type Workflow } from '@kestrel/agent-contract/workflows';
import { versionChange } from '@kestrel/factories';
import { useVersionDiff, useWholeWorkflow } from './workflowPageData.ts';
import { useAccountComputers } from './workflowsData.ts';
import { useRemembered } from './remembered.ts';

function Changes({ id, from, to }: { id: string; from: number; to: number }) {
  const diff = useVersionDiff(id, from, to);
  const files = useMemo(() => (diff ? parseDiff(diff) : []), [diff]);
  if (diff === null) return <p className="muted">Reading what changed…</p>;
  if (files.length === 0) return null;
  return <><h2>What changed from v{from}</h2><div className="ff-changes diff-wrap diff-unified">{files.map((f, i) => <Diff key={i} viewType="unified" diffType={f.type} hunks={f.hunks}>{(hunks) => hunks.map((h) => <Hunk key={h.content} hunk={h} />)}</Diff>)}</div></>;
}

export function DefinitionTab({ workflow, raw, setRaw, setDef }: { workflow: WorkflowSummary; raw: string; setRaw: (value: string) => void; setDef: (def: Workflow) => void }) {
  const computers = useAccountComputers();
  const whole = useWholeWorkflow(workflow.id, workflow.version);
  const [chosenText, choose] = useRemembered(`factory.${workflow.id}.version`, String(workflow.version));
  const kept = useMemo(() => [workflow.version, ...workflow.versions].sort((a, b) => b - a), [workflow.version, workflow.versions]);
  const chosen = kept.includes(Number(chosenText)) ? Number(chosenText) : workflow.version;
  const defOf = (v: number): Workflow | null => (v === workflow.version ? workflow.def : whole ? workflowVersion(whole, v) : null);
  const def = defOf(chosen);
  const before = kept.find((v) => v < chosen) ?? null;
  const restore = () => {
    if (!def) return;
    setDef(def);
    choose(String(workflow.version));
  };
  return <div className="wf-versions">
    <section>
      <h2>Definition <em>v{chosen}</em></h2>
      {chosen !== workflow.version && def && !workflow.builtIn && <div className="ff-version-actions"><button type="button" className="secondary-button small" onClick={restore}>Use version {chosen} as draft</button></div>}
      {chosen !== workflow.version && before !== null && <Changes id={workflow.id} from={before} to={chosen} />}
      {def ? <WorkflowDefinitionEditor value={chosen === workflow.version ? raw : shownWorkflowText(def, computers)} version={chosen} locked={!!workflow.builtIn || chosen !== workflow.version} onChange={setRaw} /> : <p className="muted">Reading version {chosen}…</p>}
    </section>
    <aside>
      <h2>Versions</h2>
      {kept.map((v, i) => {
        const prior = kept[i + 1];
        const here = defOf(v);
        const older = prior === undefined ? null : defOf(prior);
        const line = !here ? '' : prior === undefined ? (v === 1 ? 'First version' : 'Earliest kept') : older ? versionChange(older, here) : '';
        return <button type="button" key={v} className={`ff-version${v === chosen ? ' chosen' : ''}`} aria-pressed={v === chosen} onClick={() => choose(String(v))}>
          <b>v{v}{v === workflow.version ? ' · Current' : ''}</b><small>{line}</small>
        </button>;
      })}
    </aside>
  </div>;
}
