// An artifact as a document (docs/designs/kestrel-artifacts.md, section 10; the "report" and "review" drawings in
// design/artifacts/): in a tab of the session's strip when opened from a conversation, in a tab of the top strip when
// opened from a library, the same view in both. The session document surface (file-document.css) with one compact
// header: back, the name, Save a copy and the … menu beside it; at the right Use this version (for one not in use),
// Changes (which turns back to Preview) and the version picker. The document takes the page; who made it, its size and
// the session it came from are a footer under it. Changes compares the version read with any other, chosen beside it,
// by react-diff-view; a version that is not text gives sizes and hashes. Drawn with the viewers Kestrel has: Markdown,
// PDF, pictures, text and code with the one code palette, and HTML or SVG in the sandboxed frame `show_widget` uses,
// which sends nothing as the user. Its text is drawn as data: no Run button on a code block, no link into a folder.
// The bytes are opened by the server for this view only and held while the tab shows them; Save a copy saves the
// version read as the ordinary file. What is read and compared is the user's choice, kept per account, place and
// artifact (artifacts/tabChoice.ts).
import { lazy, Suspense, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Download, Ellipsis } from 'lucide-react';
import { artifactSize, isArtifactView, kindLabel, type ArtifactKind, type ArtifactView } from '@kestrel/agent-contract/artifacts';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import { agoText } from '@kestrel/agent-contract/core';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { useResource } from '../data/resources.ts';
import { opener, openSession, openView, showLocal } from '../route.ts';
import { closeSessionDocument } from '../sessionView.ts';
import { fetchFile, useApp } from '../store.ts';
import { openFrom } from './controls/anchor.ts';
import { artifactBytesPath, artifactViewPath, chooseVersion, download, removeArtifacts, restoreArtifacts, setRunnable } from '../artifacts/library.ts';
import { LIBRARY_SOURCE, readAt, tabKeys } from '../artifacts/tabChoice.ts';
import { openRename } from '../artifacts/ArtifactsLibrary.tsx';
import { openExpiry } from '../artifacts/ArtifactExpiry.tsx';
import { expiryLine } from '@kestrel/artifacts';
import type { ArtifactChanges } from '@kestrel/artifacts';
import { artifactPath } from './ArtifactCard.tsx';
import { ArtifactChange } from './ArtifactProposalCard.tsx';
import { Markdown } from './Markdown.tsx';
import { ArtifactShare } from './ArtifactShare.tsx';
import { WidgetView } from './Widget.tsx';
import '../styles/file-document.css';
import '../styles/artifacts.css';

const PdfPages = lazy(() => import('./PdfPages.tsx'));

const asView = (raw: unknown): Sourced<ArtifactView> => (isArtifactView(raw) ? ready(raw) : { state: 'unavailable', reason: 'Kestrel did not say what this artifact is.' });

type Loaded = { state: 'loading' } | { state: 'failed'; reason: string } | { state: 'ready'; blob: Blob; text: string | null };
const LOADING: Loaded = { state: 'loading' };
const TEXT_KINDS: readonly ArtifactKind[] = ['markdown', 'code', 'text', 'html', 'svg'];
/** A fenced block's language for code, by the name's extension, so it takes the code palette. */
const fenceOf = (name: string): string => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');
const nothing = () => undefined;

/** One version's bytes, read when it is first shown and dropped with the tab (they are held nowhere else). */
function useVersion(bytesPath: (versionId: string) => string, versionId: string | null, kind: ArtifactKind | null): Loaded {
  const [loaded, setLoaded] = useState<Loaded>(LOADING);
  useEffect(() => {
    if (!versionId || !kind) return;
    let current = true;
    setLoaded(LOADING);
    fetchFile(bytesPath(versionId)).then(
      async (blob) => current && setLoaded({ state: 'ready', blob, text: TEXT_KINDS.includes(kind) ? await blob.text() : null }),
      (error: unknown) => current && setLoaded({ state: 'failed', reason: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      current = false;
    };
    // The path follows the version; a new function each draw is not a new question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionId, kind]);
  return loaded;
}

/** An object URL for a picture or a PDF, revoked when it is no longer shown. */
function useObjectUrl(blob: Blob | null): string | null {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  return url;
}

function Body({ kind, name, loaded, elsewhere }: { kind: ArtifactKind; name: string; loaded: Loaded; elsewhere?: boolean }) {
  const blob = loaded.state === 'ready' ? loaded.blob : null;
  const url = useObjectUrl(kind === 'image' ? blob : null);
  const [pdf, setPdf] = useState<Uint8Array | null>(null);
  useEffect(() => {
    setPdf(null);
    if (kind === 'pdf' && blob) void blob.arrayBuffer().then((b) => setPdf(new Uint8Array(b)));
  }, [kind, blob]);
  if (loaded.state === 'loading') return <p className="file-document-note">{elsewhere ? 'Downloading…' : 'Loading…'}</p>;
  if (loaded.state === 'failed') return <p className="file-document-note">{loaded.reason}</p>;
  const text = loaded.text ?? '';
  if (kind === 'markdown') return <div className="prose">{text.trim() ? <Markdown text={text} /> : <p className="muted">This file is empty.</p>}</div>;
  if (kind === 'code' || kind === 'text') return <div className="prose"><Markdown text={`\`\`\`${kind === 'code' ? fenceOf(name) : ''}\n${text.replace(/```/g, '`​``')}\n\`\`\``} /></div>;
  if (kind === 'html' || kind === 'svg') return <WidgetView widget={{ title: '', code: text }} onPrompt={nothing} />;
  if (kind === 'image') return url ? <img className="artifact-full-picture" src={url} alt={name} draggable={false} /> : null;
  if (kind === 'pdf') return pdf ? <Suspense fallback={<p className="file-document-note">Loading…</p>}><PdfPages data={pdf} /></Suspense> : <p className="file-document-note">Loading…</p>;
  return <p className="file-document-note">Kestrel does not draw this kind of file. Save a copy to open it in another app.</p>;
}

const asChanges = (raw: unknown): Sourced<ArtifactChanges> => (raw && typeof raw === 'object' && typeof (raw as ArtifactChanges).from === 'number' ? ready(raw as ArtifactChanges) : { state: 'unavailable', reason: 'Kestrel did not say what changed.' });

/** "Release checks uses version 2. Only future runs will change." (the review drawing's line). */
const inUseLine = (usedBy: readonly string[], inUse: number): string =>
  `${usedBy.length === 0 ? 'Runs use' : usedBy.length === 1 ? `${usedBy[0]} uses` : `${usedBy.slice(0, -1).join(', ')} and ${usedBy[usedBy.length - 1]} use`} version ${inUse}. Only future runs will change.`;

/**
 * A held artifact's waiting version (section 8; the "review" drawing in design/artifacts/): the one amber mark, what runs
 * use now, Not now (kept, per account and version, so the line does not come back) and "Use version N", the user's word.
 */
function AwaitingBanner({ artifactId, view, reading, onUsed, onRead }: { artifactId: string; view: ArtifactView; reading: boolean; onUsed: () => void; onRead: () => void }) {
  const awaiting = view.awaiting!;
  const notNowKey = `artifact-not-now:${artifactId}:${awaiting.id}`;
  const putAway = useCardSetting(notNowKey, '') === '1';
  const [busy, setBusy] = useState(false);
  const inUse = view.versions.find((v) => v.id === view.current)?.version ?? 0;
  if (putAway) return null;
  const use = async () => {
    setBusy(true);
    try {
      if (await chooseVersion(artifactId, awaiting.id)) onUsed();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="artifact-awaiting" role="status">
      <div>
        <b><span className="artifact-awaiting-dot" aria-hidden />Version {awaiting.version} awaits your approval</b>
        <span>{inUseLine(view.usedBy ?? [], inUse)}</span>
      </div>
      <span className="interaction-card-actions">
        {!reading && <button type="button" className="secondary-button" onClick={onRead}>Changes</button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => saveCardSetting(notNowKey, '1')}>Not now</button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => void use()}>Use version {awaiting.version}</button>
      </span>
    </div>
  );
}

/** Changes: the version read against the version in use, by react-diff-view; a file that is not text gives sizes and hashes. */
function VersionChanges({ artifactId, from, to }: { artifactId: string; from: string; to: string }) {
  const { value } = useResource(`/api/artifacts/${encodeURIComponent(artifactId)}/changes?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, asChanges, '', () => true);
  if (value.state !== 'ready') return <p className="file-document-note">{value.state === 'unavailable' ? value.reason : 'Loading…'}</p>;
  if (!value.value.diff && !value.value.bytes) return <p className="file-document-note">These versions are the same.</p>;
  return <ArtifactChange diff={value.value.diff} bytes={value.value.bytes} from={value.value.from} to={value.value.to} />;
}

/** Where the tab is: a session's strip (closing it goes back to the conversation) or the top strip (back to the library). */
type Place = { sessionId: string; documentId: string } | { sessionId?: undefined; documentId?: undefined };

/** The version picker: newest first, each marked when it is in use or waits for approval. */
function VersionPicker({ view, value, label, onChange, disabled }: { view: ArtifactView; value: string; label: string; onChange: (id: string) => void; disabled?: string }) {
  return (
    <select className="artifact-version-picker" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {view.versions.map((v) => (
        <option key={v.id} value={v.id} disabled={v.id === disabled}>
          Version {v.version}
          {v.id === view.current ? ' · Current' : v.id === view.awaiting?.id ? ' · Awaits approval' : ''}
        </option>
      ))}
    </select>
  );
}

export function ArtifactDocumentView({ sessionId, artifactId, documentId }: { artifactId: string } & Place) {
  const source = sessionId ?? LIBRARY_SOURCE;
  const viewPath = sessionId ? artifactPath(sessionId, artifactId) : artifactViewPath(artifactId);
  const bytesPath = (versionId: string) => (sessionId ? artifactPath(sessionId, artifactId, versionId) : artifactBytesPath(artifactId, versionId));
  const { value, refresh } = useResource(viewPath, asView);
  // A later save may have added a version since this was last asked: ask again whenever the tab opens.
  useEffect(() => void refresh(), [refresh]);
  const keys = tabKeys(source, artifactId);
  const chosen = useCardSetting(keys.version, '');
  const view = value.state === 'ready' ? value.value : null;
  const version = view ? (view.versions.find((v) => v.id === chosen) ?? view.versions.find((v) => v.id === view.current) ?? view.versions[0] ?? null) : null;
  const loaded = useVersion(bytesPath, version?.id ?? null, version?.kind ?? null);
  // Changes, and the version compared with, are the user's choice per artifact, kept as the version read is.
  const showChanges = useCardSetting(keys.changes, '') === '1';
  const compareChosen = useCardSetting(keys.compare, '');
  const fromTitle = useApp((s) => (version?.session && version.session !== sessionId ? s.sessionsById.get(version.session)?.title : undefined));
  const close = () => (sessionId ? closeSessionDocument(sessionId, documentId!) : showLocal({ kind: 'artifacts' }));
  const saveCopy = () => {
    if (loaded.state === 'ready' && view) download(loaded.blob, view.name);
  };
  if (!view || !version) {
    return (
      <div className="file-document artifact-reader">
        <p className="file-document-note">{value.state === 'unavailable' ? value.reason : view ? 'This artifact has no version kept here.' : 'Loading…'}</p>
      </div>
    );
  }
  const isPdf = version.kind === 'pdf';
  const others = view.versions.filter((v) => v.id !== version.id);
  // Compared with: what the user chose, else the version in use, else the one before the version read.
  const fallback = version.id !== view.current && view.current ? view.current : (view.versions[view.versions.findIndex((v) => v.id === version.id) + 1] ?? others[0])?.id;
  const compare = others.find((v) => v.id === compareChosen)?.id ?? fallback ?? null;
  const comparing = showChanges && !!compare;
  const readAwaiting = () => {
    if (view.awaiting) readAt(source, artifactId, view.awaiting.id, true);
  };
  const pick = (id: string) => {
    saveCardSetting(keys.version, id === view.current ? '' : id);
    saveCardSetting(keys.compare, '');
  };
  const use = async () => {
    if (await chooseVersion(artifactId, version.id)) {
      saveCardSetting(keys.version, '');
      void refresh();
    }
  };
  const menu = (event: MouseEvent<HTMLButtonElement>) => {
    const items = view.removed
      ? [{ id: 'restore', label: 'Restore' }]
      : [
          { id: 'rename', label: 'Rename' },
          { id: 'expire', label: view.expires ? 'Change expiration date…' : 'Expiration date…' },
          ...(view.scopeKind === 'factory' ? [{ id: 'run', label: 'May be run', checked: view.runnable }] : []),
          { id: 'remove', label: 'Remove' },
        ];
    openFrom(event.currentTarget, items, (item) => {
      if (item.id === 'restore') void restoreArtifacts([artifactId], view.name).then(() => void refresh());
      else if (item.id === 'rename') (sessionId ? openView({ kind: 'artifact', id: artifactId, rename: true }, true) : openRename(artifactId));
      else if (item.id === 'expire') openExpiry([{ id: artifactId, name: view.name, expires: view.expires ?? null }], () => void refresh());
      else if (item.id === 'run') void setRunnable(artifactId, !view.runnable).then(() => void refresh());
      else if (item.id === 'remove') void removeArtifacts([artifactId], view.name).then(() => (sessionId ? void refresh() : close()));
    });
  };
  const footer = (
    <footer>
      {view.removed ? <span className="artifact-place">Removed · Restore it from the … menu within 30 days</span> : view.placeLine && <span className="artifact-place">{view.placeLine}</span>}
      {!view.removed && view.expires ? <span className={expiryLine(view.expires, Date.now()).soon ? 'artifact-place art-expiry soon' : 'artifact-place art-expiry'} title={new Date(view.expires).toLocaleString()}>{expiryLine(view.expires, Date.now()).text}</span> : null}
      <span>{[view.scope, kindLabel(version.kind), artifactSize(version.size), version.by, agoText(version.at, Date.now())].join(' · ')}</span>
      {fromTitle && version.session && (
        <button type="button" className="artifact-link" {...opener((newTab) => openSession(version.session!, newTab))}>
          {fromTitle}
          <ArrowUpRight aria-hidden />
        </button>
      )}
    </footer>
  );
  return (
    <article className="file-document artifact-reader">
      <header className="file-document-head">
        <button type="button" className="copy-button" aria-label={sessionId ? 'Back to the conversation' : 'Back to artifacts'} title={sessionId ? 'Back to the conversation' : 'Back to artifacts'} onClick={close}>
          <ArrowLeft aria-hidden />
        </button>
        <span className="file-document-name" title={view.name}>{view.name}</span>
        <span className="file-document-actions">
          <button type="button" className="copy-button" aria-label="Save a copy" title="Save a copy" disabled={loaded.state !== 'ready'} onClick={saveCopy}>
            <Download aria-hidden />
          </button>
          <button type="button" className="copy-button" aria-label="More" title="More" aria-haspopup="menu" onClick={menu}>
            <Ellipsis aria-hidden />
          </button>
        </span>
        <span className="artifact-tools">
          {view.current && version.id !== view.current && version.id !== view.awaiting?.id && !view.removed && (
            <button type="button" className="secondary-button small" onClick={() => void use()}>Use this version</button>
          )}
          {!view.removed && view.share && <ArtifactShare artifactId={artifactId} share={view.share} onChanged={() => void refresh()} />}
          {others.length > 0 && (
            <button type="button" className="secondary-button small" aria-pressed={comparing} onClick={() => saveCardSetting(keys.changes, comparing ? '' : '1')}>{comparing ? 'Preview' : 'Changes'}</button>
          )}
          <VersionPicker view={view} value={version.id} label="Version" onChange={pick} />
        </span>
      </header>
      {view.awaiting && !view.removed && <AwaitingBanner key={view.awaiting.id} artifactId={artifactId} view={view} reading={comparing && version.id === view.awaiting.id} onUsed={() => { saveCardSetting(keys.version, ''); saveCardSetting(keys.changes, ''); void refresh(); }} onRead={readAwaiting} />}
      {comparing ? (
        <div className="file-document-scroll" key={`changes-${version.id}-${compare}`}>
          <div className="artifact-body">
            <div className="artifact-compare">
              Compare with <VersionPicker view={view} value={compare!} label="Compare with" disabled={version.id} onChange={(id) => saveCardSetting(keys.compare, id)} />
            </div>
            <VersionChanges artifactId={artifactId} from={compare!} to={version.id} />
            {footer}
          </div>
        </div>
      ) : isPdf ? (
        <Body kind={version.kind} name={view.name} loaded={loaded} elsewhere={version.elsewhere} />
      ) : (
        <div className="file-document-scroll" key={version.id}>
          <div className="artifact-body">
            <Body kind={version.kind} name={view.name} loaded={loaded} elsewhere={version.elsewhere} />
            {footer}
          </div>
        </div>
      )}
    </article>
  );
}
