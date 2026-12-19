import { ProjectChoicePicker } from '../components/ProjectPicker.tsx';
// The Import step's part for Claude Projects (docs/designs/import.md, section 7, "A Claude Project,
// imported"): each selected one has one choice, New project or a registered project, the one of the
// same name offered first and never chosen for the user; under it, what the import will do, from the one
// merge function (shared/claude-project-merge.ts), so what is shown is what is done.
import { memo, useId } from 'react';
import type { ClaudeProjectListed } from '@kestrel/agent-contract/shared/claude-ai-export';
import { claudeProjectMerge, intoChoices, newProjectName, sameNameProject, type MergeTarget } from '@kestrel/server/claude-project-merge';
import type { Project } from '@kestrel/agent-contract/model';
import { asFiles, asInstructions, filesPath, instructionsPath } from '../data/projectMaterial.ts';
import { useResource } from '../data/resources.ts';

const NEW_PROJECT = '';
const EMPTY: MergeTarget = { instructions: null, files: [] };

/** The project's instructions and files as the merge compares them, asked by route; null until both are held. */
function useTarget(project: Project | null): MergeTarget | null {
  const { value: instructions } = useResource(project ? instructionsPath(project.id) : null, asInstructions);
  const { value: files } = useResource(project ? filesPath(project.id) : null, asFiles);
  if (!project) return EMPTY;
  if (instructions.state !== 'ready' || files.state !== 'ready') return null;
  return { name: project.name, instructions: instructions.value.instructions?.text ?? null, files: files.value.files };
}

const ClaudeProjectChoice = memo(function ClaudeProjectChoice({ source, projects, into, onChange }: {
  source: ClaudeProjectListed;
  projects: readonly Project[];
  into: string | null;
  onChange: (id: string, into: string | null) => void;
}) {
  const id = useId();
  const chosen = into === null ? null : (projects.find((p) => p.id === into) ?? null);
  const target = useTarget(chosen);
  const same = sameNameProject(source.name, projects);
  const plan = target && claudeProjectMerge({ name: source.name, instructions: source.instructions, docs: source.docs }, target);
  return (
    <li>
      <div className="import-destination-head">
        <h3>{source.name}</h3>
        <span className="section-count">{source.docs.length} {source.docs.length === 1 ? 'file' : 'files'}</span>
      </div>
      <label className="form-label" htmlFor={`${id}-into`}>Goes into</label>
      <ProjectChoicePicker id={`${id}-into`} describedBy={`${id}-plan`} label="Goes into" value={into ?? NEW_PROJECT}
        onSelect={value => onChange(source.id, value || null)}
        choices={[{ value: NEW_PROJECT, label: `New project, “${newProjectName(source.name, projects)}”` },
          ...intoChoices(source.name, projects).map(p => ({ value: p.id, label: p.name + (p === same ? ' (same name)' : ''), folders: p.folders }))]} />
      <div className="settings-help" id={`${id}-plan`} role="status">
        {plan ? plan.lines.map((line) => <p key={line}>{line}</p>) : <p>Reading {chosen?.name}’s instructions and files…</p>}
      </div>
    </li>
  );
});

export function ImportClaudeProjects({ sources, projects, into, onChange }: {
  sources: readonly ClaudeProjectListed[];
  projects: readonly Project[];
  into: Readonly<Record<string, string | null>>;
  onChange: (id: string, into: string | null) => void;
}) {
  const id = useId();
  const open = projects.filter((p) => !p.away);
  return (
    <section className="page-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Where the Claude Projects go</h2>
      <ul className="import-destinations">
        {sources.map((source) => <ClaudeProjectChoice key={source.id} source={source} projects={open} into={into[source.id] ?? null} onChange={onChange} />)}
      </ul>
      <p className="settings-help import-connect-note">Nothing in a project is replaced: instructions are added after its own, and a file of the same name with other content is added beside it. A Claude Project brings no chats: the export does not say which chats were in it.</p>
    </section>
  );
}
