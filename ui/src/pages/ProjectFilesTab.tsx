// A project's Files tab (docs/designs/import.md, section 7): reference material every session of the
// project can read, kept by Kestrel, never written into the project's own folders. A list (name, size,
// added) with Add (a picker, or a drop anywhere on the tab), Open and Remove; Remove says so in a toast
// with Undo. The list is held once in the store by route (data/projectMaterial.ts). The account's other computers'
// files of the same project are listed after this computer's own, opened from Kestrel Connect when their computer holds
// them there, else said to be there (issue 92), and removed on that computer like one here.
import { useRef } from 'react';
import type { Project } from '@kestrel/agent-contract/model';
import { formatSize } from '@kestrel/agent-contract/shared/attachments';
import { filesUsage, PROJECT_FILE_MAX, type ElsewhereFile, type ProjectFile } from '@kestrel/agent-contract/shared/project-files';
import { WITHHELD_HERE } from '@kestrel/agent-contract/shared/project-material-record';
import { agoText } from '@kestrel/agent-contract/shared/when';
import { SettingHeading } from '../components/SettingHelp.tsx';
import { useDropZone, type DropZoneWords } from '../components/attachments/useDropZone.tsx';
import { useResource } from '../data/resources.ts';
import { addProjectFiles, asFiles, filesPath, openElsewhereFile, openProjectFile, removeElsewhereFile, removeProjectFile } from '../data/projectMaterial.ts';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';

const DROP: DropZoneWords = { area: '.project-files', title: 'Drop to add', note: "Files are added to the project's files" };

const help = (name: string) => (
  <p className="settings-help">
    Reference material for {name} that is not in a repository: a spec, a brand guide, an export. Kestrel keeps them in a folder of its own, never in the project's folders. Every session of {name} is told their names and may read them. Only you add and remove them: a session is told not to, and its file edits there are refused. A file
    can be at most {formatSize(PROJECT_FILE_MAX)}. A session is told of them when it starts, so one already running learns of a file added now only when it is started again.
  </p>
);

const plural = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

function Row({ projectId, file, now }: { projectId: string; file: ProjectFile & { withheld?: true }; now: number }) {
  return (
    <li>
      <span className="worktree-size">{formatSize(file.size)}</span>
      <span className="archive-name worktree-name">
        <button type="button" className="link-button" title="Open it in its app" onClick={() => void openProjectFile(projectId, file.id)}>
          {file.name}
        </button>
        <small title={new Date(file.addedAt).toLocaleString()}>Added {agoText(file.addedAt, now)}</small>
        {file.withheld && <small>{WITHHELD_HERE}</small>}
      </span>
      <button type="button" className="link-button" onClick={() => void removeProjectFile(projectId, file)}>
        Remove
      </button>
    </li>
  );
}

/** Another computer's file: opened from Kestrel Connect when that computer holds it there, else said where it is; removed there. */
function ElsewhereRow({ projectId, file, now }: { projectId: string; file: ElsewhereFile; now: number }) {
  return (
    <li>
      <span className="worktree-size">{formatSize(file.size)}</span>
      <span className="archive-name worktree-name">
        {file.note ? (
          <span>{file.name}</span>
        ) : (
          <button type="button" className="link-button" title="Open it in its app" onClick={() => void openElsewhereFile(projectId, file.on.id, file.id)}>
            {file.name}
          </button>
        )}
        <small title={new Date(file.addedAt).toLocaleString()}>
          On {file.on.name} · added {agoText(file.addedAt, now)}
        </small>
        {file.note && <small>{file.note}</small>}
      </span>
      <button type="button" className="link-button" onClick={() => void removeElsewhereFile(projectId, file)}>
        Remove
      </button>
    </li>
  );
}

export function ProjectFilesTab({ project }: { project: Project }) {
  const loaded = useResource(filesPath(project.id), asFiles).value;
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const readOnly = loaded.state === 'ready' ? (loaded.value.readOnly ?? null) : null;
  // Nothing is added to a project held on another computer: no drop either.
  const add = (files: File[]) => void (readOnly ? undefined : addProjectFiles(project.id, files));
  const dropZone = useDropZone(anchor, add, DROP);
  const elsewhere = loaded.state === 'ready' ? (loaded.value.elsewhere ?? []) : [];
  const heading = `project-${project.id}-files-heading`;
  const now = Date.now();
  return (
    <div className="project-material project-files" ref={anchor}>
      <section className="settings-block" aria-labelledby={heading}>
        <SettingHeading id={heading} title="Files" help={help(project.name)} action={!readOnly && (
          <button type="button" className="secondary-button small" onClick={() => input.current?.click()}>
            Add files…
          </button>
        )} />
        <input
          ref={input}
          type="file"
          multiple
          hidden
          data-testid="project-files-input"
          onChange={(e) => {
            const files = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = ''; // the same file can be chosen again
            add(files);
          }}
        />
        {readOnly && <p className="settings-help">{readOnly}</p>}
        {loaded.state !== 'ready' ? (
          <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>
        ) : readOnly ? null : loaded.value.files.length === 0 ? (
          <p className="settings-help">{elsewhere.length ? 'None on this computer yet. Add them with Add files…, or drop them here.' : 'No files yet. Add them with Add files…, or drop them here.'}</p>
        ) : (
          <>
            <p className="settings-help">
              {plural(loaded.value.files.length)} · {filesUsage(loaded.value.total)}
            </p>
            <ul className="archive-list worktree-list">
              {loaded.value.files.map((file) => (
                <Row key={file.id} projectId={project.id} file={file} now={now} />
              ))}
            </ul>
          </>
        )}
        {elsewhere.length > 0 && (
          <ul className="archive-list worktree-list" aria-label="On other computers">
            {elsewhere.map((file) => (
              <ElsewhereRow key={`${file.on.id}/${file.id}`} projectId={project.id} file={file} now={now} />
            ))}
          </ul>
        )}
        {readOnly && elsewhere.length === 0 && loaded.state === 'ready' && <p className="settings-help">No files there.</p>}
      </section>
      {!readOnly && dropZone}
    </div>
  );
}
