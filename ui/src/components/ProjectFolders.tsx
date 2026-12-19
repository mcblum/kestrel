// The Folders section of a project's Settings tab: the heading with "Add folder" at its right, one
// line about the default, then the saved folders (add, remove, make one the default, drag to reorder;
// order means nothing else; Show in Finder or Copy path on each). A refusal shows beside its row.
// Change location points a folder moved on disk at its new place (GitHub issue 1); when other folders
// moved the same way, a dialog offers to move them too (MoveOthersDialog.tsx) (server/src/project-relocate.ts). In the app Change
// location opens the folder chooser at once; a browser has no chooser, so the path field opens instead.
import { SettingHeading } from './SettingHelp.tsx';
import { showInManager } from '../platform.ts';
import { useState } from 'react';
import type { Project } from '@kestrel/agent-contract/model';
import { defaultFolder, placeFolder } from '@kestrel/agent-contract/shared/project-folders';
import { runMenuAction } from '../commands.ts';
import type { FolderMove, FolderMoveOffer } from '@kestrel/server/folder-moves';
import { projectCalls, relocateFolder, relocateMoved } from '../projectActions.ts';
import { AddFolderInput } from './AddFolderInput.tsx';
import { MoveOthersDialog } from './MoveOthersDialog.tsx';
import { useMissingFolders } from '../missingFolders.ts';
import { FolderList } from './FolderList.tsx';

/** Show in Finder (File Explorer, the file manager) where the desktop app can; Copy path in a browser. */
const pathAction = () =>
  window.kestrelShell?.reveal
    ? { label: showInManager(), run: (path: string) => void runMenuAction({ type: 'reveal', path }) }
    : { label: 'Copy path', run: (path: string) => void runMenuAction({ type: 'copy', text: path, what: 'path' }) };

export function ProjectFolders({ project, headingId }: { project: Project; headingId: string }) {
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // With no folder yet the add controls show at once; otherwise "Add folder" opens them.
  const [adding, setAdding] = useState(false);
  // The folder whose new place is being asked for, and what the last move said.
  const [relocating, setRelocating] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ move: FolderMove; offers: readonly FolderMoveOffer[] } | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const canPick = Boolean(window.kestrelShell?.pickFolder);

  /** One change to the saved folders; its refusal goes beside `rowKey`. */
  const change = async (rowKey: string, call: () => ReturnType<typeof projectCalls.removeFolder>) => {
    setBusy(true);
    const result = await call();
    setBusy(false);
    setRowErrors(result.ok ? {} : { [rowKey]: result.error });
  };
  const add = async (path: string) => {
    const result = await projectCalls.addFolder(project.id, path);
    if (result.ok) setAdding(false);
    return result.ok ? null : result.error;
  };
  const relocate = async (folderId: string, path: string) => {
    const answer = await relocateFolder(project.id, folderId, path);
    if (!answer.ok) return answer.error;
    setRelocating(null);
    setRowErrors({});
    setNotes(answer.value.problems);
    setOffer(answer.value.move && answer.value.offers.length > 0 ? { move: answer.value.move, offers: answer.value.offers } : null);
    return null;
  };
  /** Change location: the chooser at once in the app; the path field under the row in a browser. */
  const changeLocation = async (folderId: string) => {
    if (!canPick) return setRelocating((open) => (open === folderId ? null : folderId));
    const picked = await window.kestrelShell?.pickFolder();
    if (!picked) return;
    setBusy(true);
    const problem = await relocate(folderId, picked);
    setBusy(false);
    if (problem) setRowErrors({ [folderId]: problem });
  };
  const moveOthers = async (shown: readonly FolderMoveOffer[]) => {
    setBusy(true);
    const answer = await relocateMoved(shown);
    setBusy(false);
    setOffer(null);
    setNotes(answer.ok ? [`Moved ${answer.value.moved} folder${answer.value.moved === 1 ? '' : 's'}.`, ...answer.value.problems] : [answer.error]);
  };
  const missing = useMissingFolders();
  const rows = project.folders.map((f) => ({ key: f.id, path: f.path, isGit: f.isGit, ...(missing.some((m) => m.folderId === f.id) ? { missing: true } : {}), ...(rowErrors[f.id] ? { error: rowErrors[f.id] } : {}) }));
  const showAdd = adding || rows.length === 0;

  return (
    <section className="project-dirs settings-block" aria-labelledby={headingId}>
      <div className="settings-block-head">
        <div><SettingHeading id={headingId} title="Folders" help={<p>New sessions start in the default folder. Add folders for this project, choose a default, or drag to reorder them.</p>} /></div>
        {rows.length > 0 && (
          <button type="button" className="link-button" aria-expanded={showAdd} onClick={() => setAdding((a) => !a)}>
            {adding ? 'Cancel' : 'Add folder'}
          </button>
        )}
      </div>
      <FolderList
        rows={rows}
        defaultKey={defaultFolder(project)?.id ?? null}
        onMakeDefault={(id) => void change(id, () => projectCalls.setDefaultFolder(project.id, id))}
        onRemove={(id) => void change(id, () => projectCalls.removeFolder(project.id, id))}
        onMove={(key, target, after) => void change(key, () => projectCalls.reorderFolders(project.id, placeFolder(project.folders.map((f) => f.id), key, target, after)))}
        busy={busy}
        pathAction={pathAction()}
        onRelocate={(id) => void changeLocation(id)}
        relocating={relocating ? { key: relocating, editor: <AddFolderInput key={relocating} onAdd={(path) => relocate(relocating, path)} busy={busy} submitLabel="Use this folder" placeholder="Where the folder is now, e.g. ~/Projects/website" /> } : undefined}
      />
      {offer && <MoveOthersDialog move={offer.move} offers={offer.offers} busy={busy} onMove={() => void moveOthers(offer.offers)} onClose={() => setOffer(null)} />}
      {notes.map((note) => (
        <p key={note} className="form-note">{note}</p>
      ))}
      {showAdd && <AddFolderInput onAdd={add} busy={busy} />}
    </section>
  );
}
