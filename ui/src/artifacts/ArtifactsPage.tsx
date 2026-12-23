// The Artifacts page (docs/designs/kestrel-artifacts.md, section 10; the "library" and "add" drawings in
// design/artifacts/): All and Removed as its tabs, Add file at its head; Add file and an artifact's Rename are pages of
// their own in the main canvas, never a panel from the side.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Upload } from 'lucide-react';
import { artifactNameKey, artifactNameProblem } from '@kestrel/agent-contract/artifacts';
import { artifactBaseName, scopeChoiceLabel } from '@kestrel/artifacts';
import { projectTab, type ArtifactOwner, type View } from '@kestrel/navigation';
import { PageHeader, PageHeaderTab } from '../pages/PageHeader.tsx';
import { localOpener, showLocal } from '../route.ts';
import { addArtifact, heldRow, ownerScope, renameArtifact, takeDrop, useArtifactLibrary } from './library.ts';
import { ArtifactsLibrary, ArtifactViewSwitch, renameReturn } from './ArtifactsLibrary.tsx';
import { AddFileButton } from './AddFileButton.tsx';
import { tabActions } from '../tabsStore.ts';
import { usePlace } from './folders.ts';
import '../styles/artifacts-library.css';

/** Where a library with this owner lives: the Artifacts page, a project's Artifacts tab, a factory's. */
export function libraryView(owner?: ArtifactOwner): View {
  if (!owner) return { kind: 'artifacts' };
  if (owner.kind === 'project') return projectTab(owner.id, 'artifacts');
  return { kind: 'factories', factory: owner.id, section: 'artifacts' };
}

export function ArtifactsPage({ filter }: { filter?: 'removed' }) {
  const removed = filter === 'removed';
  // In a folder the heading is the folder's name, so it says where you are; the path above goes back up (Matt,
  // 2026-12-22: "No matter what folder I'm in, it says 'Artifacts'").
  const [place] = usePlace(undefined, removed ? 'removed' : 'all');
  const title = place ? artifactBaseName(place.path) : 'Artifacts';
  const head = (
    <PageHeader
      title={title}
      actions={
        <>
          <ArtifactViewSwitch />
          <AddFileButton removed={removed} />
        </>
      }
      views={
        <div className="local-tabs" role="group" aria-label="Artifacts view">
          <PageHeaderTab label="All" selected={!removed} aria-pressed={!removed} {...localOpener({ kind: 'artifacts' })} />
          <PageHeaderTab label="Removed" selected={removed} aria-pressed={removed} {...localOpener({ kind: 'artifacts', filter: 'removed' })} />
        </div>
      }
    />
  );
  // All and Removed are one view in the folder frame, its heading inside it beside the folders (the folders drawing):
  // Removed is the same listing of removed files (Matt, 2026-12-22).
  return (
    <div className="artifacts-page art-page-frame">
      <ArtifactsLibrary key={removed ? 'removed' : 'all'} list={removed ? 'removed' : 'all'} head={head} />
    </div>
  );
}

/** Back to where Add file or Rename was opened from, in the same tab. */
const goBack = (view: View) => showLocal(view);

/** Add file (the "add" drawing): the file, where it belongs, its name, and whether it may be run. */
export function ArtifactAddPage({ owner }: { owner?: ArtifactOwner }) {
  const { value } = useArtifactLibrary();
  const library = value.state === 'ready' ? value.value : null;
  const ownerKey = library ? ownerScope(library, owner)?.key : undefined;
  // The file goes in the folder the library is in: its name starts there, and may be changed.
  const [place] = usePlace(owner);
  const [folder] = useState(place ? `${place.path}/` : '');
  const [file, setFile] = useState<File | null>(() => takeDrop());
  const [scope, setScope] = useState('');
  const [name, setName] = useState(folder + (file?.name ?? ''));
  const [runnable, setRunnable] = useState(false);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const chosenScope = scope || ownerKey || library?.scopes[0]?.key || 'account';
  const choice = library?.scopes.find((s) => s.key === chosenScope);
  const back = libraryView(owner);
  const match = library?.artifacts.find((r) => r.removedAt === null && r.scope.key === chosenScope && artifactNameKey(r.name) === artifactNameKey(name));
  const unnamed = !name.trim() || name === folder;
  const problem = unnamed ? null : artifactNameProblem(name);
  const pick = (picked: File | undefined | null) => {
    if (!picked) return;
    setFile(picked);
    if (unnamed || name === folder + file?.name) setName(folder + picked.name);
  };
  useEffect(() => {
    if (!choice || choice.kind !== 'factory') setRunnable(false);
  }, [choice?.kind]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || unnamed || problem || busy) return;
    setBusy(true);
    const added = await addArtifact(file, chosenScope, name.trim(), runnable || !!match?.runnable);
    setBusy(false);
    if (added) goBack(owner ? back : { kind: 'artifacts' });
  };
  return (
    <form className="page column narrow art-form" onSubmit={(e) => void submit(e)}>
      <PageHeader title="Add file" />
      <div
        className={`art-drop${over ? ' over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files[0]);
        }}
      >
        <Upload aria-hidden />
        <span>{file ? file.name : 'Drop a file here · Up to 100 MB'}</span>
        <button className="secondary-button small" type="button" onClick={() => input.current?.click()}>
          Choose file
        </button>
        <input type="file" hidden ref={input} onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      <label className="art-field">
        Save to
        <select className="form-control" value={chosenScope} onChange={(e) => setScope(e.target.value)}>
          {(library?.scopes ?? []).map((s) => (
            <option key={s.key} value={s.key}>
              {scopeChoiceLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <label className="art-field">
        Name
        <input required className="form-control" placeholder="reports/release.md" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!problem} />
        {problem && <span className="art-hint">{problem}</span>}
      </label>
      {choice?.kind === 'factory' && (
        <div className="art-check">
          <label>
            <input type="checkbox" checked={runnable || !!match?.runnable} disabled={!!match?.runnable} onChange={(e) => setRunnable(e.target.checked)} />
            May be run
          </label>
          <small>Workflows can use this file. Only you can approve changes to it.</small>
        </div>
      )}
      {match && <p className="art-hint">Version {match.version + 1} will become current immediately. Existing runs keep their versions.</p>}
      <div className="detail-actions">
        <button type="button" className="secondary-button" onClick={() => goBack(back)}>
          Cancel
        </button>
        <button type="submit" className="primary-button" disabled={!file || !!problem || unnamed || busy}>
          {match ? 'Add version' : 'Add file'}
        </button>
      </div>
    </form>
  );
}

/** Rename (the drawing's Rename artifact): one field; a rename shows where it was done and gets no toast. */
export function ArtifactRenamePage({ id }: { id: string }) {
  const { value } = useArtifactLibrary();
  const row = value.state === 'ready' ? value.value.artifacts.find((r) => r.id === id) : heldRow(id);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const current = name ?? row?.name ?? '';
  const library = value.state === 'ready' ? value.value : null;
  const taken = !!row && !!library?.artifacts.some((r) => r.id !== id && r.removedAt === null && r.scope.key === row.scope.key && artifactNameKey(r.name) === artifactNameKey(current));
  const problem = current.trim() ? artifactNameProblem(current) : null;
  const back = () => {
    const from = renameReturn(id);
    if (from) tabActions.showInPlace(from);
    else goBack({ kind: 'artifact', id });
  };
  if (!row) return <div className="page column narrow"><p className="empty-quiet">{value.state === 'unavailable' ? value.reason : value.state === 'ready' ? 'That artifact is not on this computer.' : 'Loading…'}</p></div>;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || taken || busy) return;
    setBusy(true);
    const kept = await renameArtifact(id, current.trim());
    setBusy(false);
    if (kept) back();
  };
  return (
    <form className="page column narrow art-form" onSubmit={(e) => void submit(e)}>
      <PageHeader title="Rename artifact" line={`${row.scope.name} · ${row.kindLabel}`} />
      <label className="art-field">
        Name
        <input required autoFocus className="form-control" value={current} onChange={(e) => setName(e.target.value)} aria-invalid={!!problem || taken} />
        {(problem || taken) && <span className="art-hint">{problem ?? `There is already an artifact named “${current.trim()}” there.`}</span>}
      </label>
      <div className="detail-actions">
        <button type="button" className="secondary-button" onClick={back}>
          Cancel
        </button>
        <button type="submit" className="primary-button" disabled={!!problem || taken || !current.trim() || current.trim() === row.name || busy}>
          Rename
        </button>
      </div>
    </form>
  );
}
