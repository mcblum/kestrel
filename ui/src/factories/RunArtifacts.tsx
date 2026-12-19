// Artifacts on a workflow's page and a run's (docs/designs/kestrel-artifacts.md, section 10; the "Workflows" and "Runs"
// drawings in design/artifacts/): each script a workflow runs with the version its next run will use, and a version that
// waits for the user's approval with the one amber mark; on a run, the versions it kept when it started, and what its
// stages made, each under the stage that made it. A name opens the artifact's own tab of the top strip, at the version
// the line names; "Review version N" opens it on Changes against the version in use.
import { memo } from 'react';
import { ArrowUpRight, FileCode2 } from 'lucide-react';
import type { RunArtifacts, WorkflowScript } from '@kestrel/server/artifact-views';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { openArtifact } from '../artifacts/ArtifactsLibrary.tsx';
import { LIBRARY_SOURCE, readAt } from '../artifacts/tabChoice.ts';
import { useRuns } from './workflowsData.ts';
import '../styles/artifacts.css';

const asScripts = (raw: unknown): Sourced<WorkflowScript[]> => {
  const scripts = raw && typeof raw === 'object' ? (raw as { scripts?: unknown }).scripts : null;
  return Array.isArray(scripts) ? ready(scripts as WorkflowScript[]) : { state: 'unavailable', reason: 'Kestrel did not say which scripts this workflow runs.' };
};
const asRunArtifacts = (raw: unknown): Sourced<RunArtifacts> =>
  raw && typeof raw === 'object' && Array.isArray((raw as RunArtifacts).used) && Array.isArray((raw as RunArtifacts).made)
    ? ready(raw as RunArtifacts)
    : { state: 'unavailable', reason: 'Kestrel did not say what this run used.' };

/** One artifact's line: its name and version, opening the artifact's own tab at that version (on Changes for a review). */
function ArtifactLine({ artifactId, versionId, name, words, waiting }: { artifactId: string | null; versionId?: string | null; name: string; words: string; waiting?: boolean }) {
  const text = <>{waiting ? <span className="artifact-awaiting-dot" aria-hidden /> : <FileCode2 aria-hidden />}<span>{name}{words ? ` · ${words}` : ''}</span></>;
  if (!artifactId) return <li className="run-artifact">{text}</li>;
  const open = () => {
    if (versionId) readAt(LIBRARY_SOURCE, artifactId, versionId, !!waiting);
    openArtifact(artifactId);
  };
  return (
    <li className="run-artifact">
      <button type="button" className="artifact-link" title={`Open ${name}`} onClick={open}>
        {text}
        <ArrowUpRight aria-hidden />
      </button>
    </li>
  );
}

/** "Artifacts for the next run": each script a workflow names, the version the next run uses, and one that awaits approval. */
export const WorkflowScripts = memo(function WorkflowScripts({ workflowId, stagesWithArtifacts }: { workflowId: string; stagesWithArtifacts: boolean }) {
  const latest = useRuns().filter((r) => r.workflow.id === workflowId).sort((a, b) => b.startedAt - a.startedAt)[0];
  // Asked again when its newest run moves: a run may have made what it names, or the version in use may have changed.
  const { value } = useResource(stagesWithArtifacts ? `/api/workflows/${encodeURIComponent(workflowId)}/artifacts` : null, asScripts, String(latest?.updatedAt ?? ''));
  if (!stagesWithArtifacts || value.state !== 'ready' || value.value.length === 0) return null;
  return (
    <section className="run-artifacts" aria-label="Artifacts for the next run">
      <h3>Artifacts for the next run</h3>
      <ul>
        {value.value.map((s) => (
          <ArtifactLine key={s.name} artifactId={s.artifactId} versionId={s.versionId} name={s.name}
            words={s.removed ? 'Removed' : s.version ? `Version ${s.version}` : 'Not added yet'} />
        ))}
        {value.value.filter((s) => s.awaiting).map((s) => (
          <ArtifactLine key={`${s.name}:awaiting`} artifactId={s.artifactId} versionId={s.awaiting!.versionId} name={`Review version ${s.awaiting!.version} of ${s.name}`} words="" waiting />
        ))}
      </ul>
    </section>
  );
});

/** "Used in this run" and "Results": the versions a run kept, and what its stages made, each naming its stage. */
export const RunArtifactsSection = memo(function RunArtifactsSection({ run }: { run: Run }) {
  const { value } = useResource(`/api/runs/${encodeURIComponent(run.id)}/artifacts`, asRunArtifacts, String(run.updatedAt));
  if (value.state !== 'ready') return null;
  const { used, made } = value.value;
  const stageName = (id: string) => run.def.stages[id]?.name ?? id;
  return <>
    {used.length > 0 && (
      <section className="run-artifacts" aria-label="Used in this run">
        <h3>Used in this run</h3>
        <ul>{used.map((u) => <ArtifactLine key={u.name} artifactId={u.artifactId} versionId={u.versionId} name={u.name} words={u.version ? `Version ${u.version}` : 'Not there when it started'} />)}</ul>
      </section>
    )}
    {made.length > 0 && (
      <section className="run-artifacts" aria-label="Results">
        <h3>Results</h3>
        <ul>{made.map((m) => <ArtifactLine key={`${m.artifactId}:${m.versionId}`} artifactId={m.artifactId} versionId={m.versionId} name={m.name} words={`${stageName(m.stage)} · Version ${m.version}`} />)}</ul>
      </section>
    )}
  </>;
});
