// A project's Instructions tab (docs/designs/import.md, section 7): one editor for what every session of
// the project is told, in the user's own words. What is typed is a draft (unsaved.ts): the page's one
// Save bar saves or discards it, and leaving with changes asks first. The stored text is held once in
// the store by route (data/projectMaterial.ts). A project held on another computer of the account shows the
// text its computers published, read only, and says where it is changed (issue 92).
import { useEffect, useState } from 'react';
import type { Project } from '@kestrel/agent-contract/model';
import { instructionsCount, instructionsProblem, type InstructionsView } from '@kestrel/agent-contract/shared/project-instructions';
import { SaveBar } from '../components/SaveBar.tsx';
import { SettingHeading } from '../components/SettingHelp.tsx';
import { useResource } from '../data/resources.ts';
import { asInstructions, instructionsPath, saveInstructions } from '../data/projectMaterial.ts';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { followStored, INSTRUCTIONS_CHANGED_UNDER, storedChangedUnder, type InstructionsDraft } from '../instructionsDraft.ts';

const help = (name: string) => (
  <>
    <p className="settings-help">
      What every session of {name} is told, whichever agent runs it: what the project is, how to work in it, what to leave alone. It comes on top of the repository's own CLAUDE.md or AGENTS.md, never instead of them, so keep here what does not belong in the
      repository. Sessions started by another session in {name} get them too; a review of somebody else's pull request does not.
    </p>
    <p className="settings-help">A session is told them when it starts. One already running keeps what it started with until it is started again (when Kestrel restarts, say); a new session gets what you save now.</p>
  </>
);

function Editor({ projectId, stored }: { projectId: string; stored: string }) {
  const [draft, setDraft] = useState<InstructionsDraft>(() => ({ text: stored, base: stored }));
  // The stored text changed (here, another window, another computer): taken only when nothing is typed.
  useEffect(() => setDraft((previous) => followStored(previous, stored)), [stored]);
  const { text } = draft;
  const setText = (next: string) => setDraft((previous) => ({ ...previous, text: next }));
  const problem = instructionsProblem(text);
  const anchor = useDraft({ what: 'Instructions', changed: text !== stored, problem, save: () => saveInstructions(projectId, text), discard: () => setDraft({ text: stored, base: stored }) });
  return (
    <>
      <textarea
        aria-label="Project instructions"
        className="form-control project-instructions-text"
        rows={16}
        spellCheck
        placeholder="What is this project, and how should an agent work in it?"
        value={text}
        aria-invalid={problem !== null}
        aria-describedby={`project-instructions-count-${projectId}`}
        onChange={(e) => setText(e.target.value)}
      />
      {storedChangedUnder(draft, stored) && <p className="settings-help" role="status">{INSTRUCTIONS_CHANGED_UNDER}</p>}
      <p id={`project-instructions-count-${projectId}`} className={problem ? 'field-error' : 'settings-help'} role={problem ? 'alert' : undefined}>
        {problem ?? instructionsCount(text)}
      </p>
      <span ref={anchor} className="draft-anchor" />
    </>
  );
}

/** What is said about the text: not sent for a key, newer elsewhere, where it was written. */
function Notes({ notes }: { notes: readonly string[] | undefined }) {
  return (notes ?? []).map((note) => (
    <p key={note} className="settings-help">
      {note}
    </p>
  ));
}

/** A project held on another computer: its text as published, never edited here. */
function ReadOnly({ view }: { view: InstructionsView & { readOnly: string } }) {
  return (
    <>
      <p className="settings-help">{view.readOnly}</p>
      {view.instructions?.text ? <pre className="form-control project-instructions-text project-instructions-read">{view.instructions.text}</pre> : <p className="settings-help">No instructions there.</p>}
      <Notes notes={view.notes} />
    </>
  );
}

export function ProjectInstructionsTab({ project }: { project: Project }) {
  const loaded = useResource(instructionsPath(project.id), asInstructions).value;
  const heading = `project-${project.id}-instructions-heading`;
  const readOnly = loaded.state === 'ready' && loaded.value.readOnly ? loaded.value.readOnly : null;
  return (
    <div className="project-material">
      <section className="settings-block" aria-labelledby={heading}>
        <SettingHeading id={heading} title="Instructions" help={help(project.name)} />
        {loaded.state !== 'ready' ? (
          <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>
        ) : readOnly ? (
          <ReadOnly view={{ ...loaded.value, readOnly }} />
        ) : (
          <>
            <Editor key={project.id} projectId={project.id} stored={loaded.value.instructions?.text ?? ''} />
            <Notes notes={loaded.value.notes} />
          </>
        )}
      </section>
      {!readOnly && <SaveBar watch="instructions" sticky />}
    </div>
  );
}
