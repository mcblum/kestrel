// The Artifacts library's folder level (docs/designs/kestrel-artifacts.md, Additions after approval, 2026-12-22; the
// folders, grid and scope drawings in design/artifacts/): the frame of the Factories level (Floor.tsx: its path along
// the top, its list down the left with DragDivider, its hide and show) holding the library. The path is the way up:
// the library's root, then each folder of the place, the last one where the listing is. The list is one folder tree,
// nested and folded like the app sidebar's groups (the chevron after the name), with how many files each folder holds
// (its own and those under it): no Home entry and no owner headings (Matt, 2026-12-22: "It's just a file tree / list of
// folders", "make it work exactly like our current sidebar"); the path's first step is the way back to the root. A
// project's or factory's tab shows only that owner's folders. Every name is one line, cut with the whole name in its title.
import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ChevronRight, Files, Folder, FolderOpen, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { artifactFolders, type ArtifactFolder, type ArtifactFolderPlace, type ArtifactRow } from '@kestrel/artifacts';
import { FoldToggle } from '../components/SidebarRowParts.tsx';
import { DragDivider } from '../components/DragDivider.tsx';
import { FOLDER_RAIL_MAX, FOLDER_RAIL_MIN, useFolderRail, useOpenFolders } from './folders.ts';
import '../factories/floor.css';

/** How far one arrow key moves the list's edge. */
const RAIL_NUDGE_PX = 10;
/** Narrower than this, the list starts hidden (the folders are entries of the listing too), until shown here. */
const NARROW_PX = 720;
/** How deep the list indents before it stops indenting. */
const MAX_INDENT = 4;

function PlaceLink({ place, current, title, icon, count, choose }: { place: ArtifactFolderPlace; current: ArtifactFolderPlace; title: string; icon?: ReactNode; count?: number; choose: (place: ArtifactFolderPlace) => void }) {
  const on = (place?.path ?? '') === (current?.path ?? '');
  return (
    <a href="#" title={title} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} onClick={(e) => { e.preventDefault(); choose(place); }}>
      {icon}
      <span className="rail-name">{title}</span>
      {count !== undefined && <span className="art-folder-count">{count}</span>}
    </a>
  );
}

/** Whether `path` is a folder under `parent` (any depth). */
const isUnder = (path: string, parent: string) => path.startsWith(`${parent}/`);
/** The folders above `path`, outermost first: `A/b/c` has `A` and `A/b`. */
const ancestorsOf = (path: string): string[] => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/**
 * The folders as the app's sidebar draws its groups: a folder's subfolders are folded under it, the chevron after its
 * name shows and toggles that, and clicking a folder opens it and unfolds it (clicking the open one again folds it).
 */
function FolderTree({ folders, place, choose, open, setOpen }: { folders: readonly ArtifactFolder[]; place: ArtifactFolderPlace; choose: (place: ArtifactFolderPlace) => void; open: ReadonlySet<string>; setOpen: (paths: readonly string[], open: boolean) => void }) {
  const shown = (f: ArtifactFolder) => ancestorsOf(f.path).every((a) => open.has(a));
  return (
    <>
      {folders.filter(shown).map((f) => {
        const here = place?.path === f.path;
        const hasSub = folders.some((g) => g.depth === f.depth + 1 && isUnder(g.path, f.path));
        const unfolded = hasSub && open.has(f.path);
        const onClick = (e: MouseEvent) => {
          e.preventDefault();
          if (here && hasSub) setOpen([f.path], !unfolded);
          else {
            if (hasSub) setOpen([f.path], true);
            choose({ path: f.path });
          }
        };
        return (
          <div key={f.key} className="art-tree-row" style={f.depth ? { paddingLeft: Math.min(f.depth, MAX_INDENT) * 14 } : undefined}>
            <a href="#" title={f.path} className={here ? 'on' : ''} aria-current={here ? 'page' : undefined} aria-expanded={hasSub ? unfolded : undefined} onClick={onClick}>
              {here ? <FolderOpen aria-hidden /> : <Folder aria-hidden />}
              {/* data-text reserves the name's width in the open folder's weight, so it never shifts when chosen. */}
              <span className="rail-name art-tree-name" data-text={f.name}><span>{f.name}</span></span>
              {hasSub && <FoldToggle open={unfolded} toggle={() => setOpen([f.path], !unfolded)} label={`the folders in ${f.name}`} />}
              <span className="art-folder-count">{f.count}</span>
            </a>
          </div>
        );
      })}
    </>
  );
}

export function ArtifactFolders({ rows, place, choose, root, children }: {
  /** The library's files (not removed), the owner's alone on a tab. */
  rows: readonly ArtifactRow[];
  place: ArtifactFolderPlace;
  choose: (place: ArtifactFolderPlace) => void;
  /** The path's first step: "Artifacts", or the owner's name on its tab. */
  root: string;
  children: ReactNode;
}) {
  const saved = useFolderRail();
  // In a narrow frame (a factory's or project's tab beside its own list) the list starts hidden; showing it there is
  // this frame's choice only, so the remembered one for wide frames stays as it was.
  const frame = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [shownNarrow, setShownNarrow] = useState(false);
  useEffect(() => {
    const node = frame.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setNarrow(node.clientWidth < NARROW_PX));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const rail = { ...saved, shown: narrow ? shownNarrow : saved.shown, setShown: narrow ? setShownNarrow : saved.setShown };
  const folders = artifactFolders(rows);
  const [openFolders, setOpenFolder] = useOpenFolders();
  // When the place changes, however it was reached (the rail, a folder entry, the path, a reload), the folders above it
  // are unfolded so it shows. Only then: folding one of them afterwards stays folded.
  useEffect(() => {
    const closedAbove = place ? ancestorsOf(place.path).filter((a) => !openFolders.has(a)) : [];
    if (closedAbove.length) setOpenFolder(closedAbove, true);
  }, [place?.path]);
  const parts = place ? place.path.split('/') : [];
  const toggleLabel = rail.shown ? 'Hide folders' : 'Show folders';
  return (
    <div ref={frame} className="floor art-folders">
      <header className="top">
        <button type="button" className="icon-button rail-toggle" aria-label={toggleLabel} title={toggleLabel} aria-expanded={rail.shown} onClick={() => rail.setShown(!rail.shown)}>
          {rail.shown ? <PanelLeftClose aria-hidden /> : <PanelLeftOpen aria-hidden />}
        </button>
        <Files size={16} aria-hidden />
        <nav className="art-path" aria-label="Folder path">
          {parts.length ? <PlaceLink place={null} current={place} title={root} choose={choose} /> : <span className="rail-name" aria-current="page" title={root}>{root}</span>}
          {parts.map((part, i) => (
            <Fragment key={i}>
              <ChevronRight aria-hidden />
              {i === parts.length - 1 ? <span className="rail-name" aria-current="page" title={part}>{part}</span> : <PlaceLink place={{ path: parts.slice(0, i + 1).join('/') }} current={place} title={part} choose={choose} />}
            </Fragment>
          ))}
        </nav>
      </header>
      <div className={rail.shown ? 'layout' : 'layout rail-hidden'} style={rail.shown ? { gridTemplateColumns: `${rail.width}px auto minmax(0, 1fr)` } : undefined}>
        {rail.shown && <>
          <aside className="rail" aria-label="Folders">
            {folders.length === 0 && <p className="art-folders-empty">No folders yet</p>}
            <FolderTree folders={folders} place={place} choose={choose} open={openFolders} setOpen={setOpenFolder} />
          </aside>
          <DragDivider orientation="vertical" label="Resize folders" value={rail.width} min={FOLDER_RAIL_MIN} max={FOLDER_RAIL_MAX} nudge={RAIL_NUDGE_PX}
            onDragStart={() => (moved) => rail.setWidth(rail.width + moved)} onNudge={(by) => rail.setWidth(rail.width + by)} onReset={() => rail.setWidth(null)} />
        </>}
        <div className="art-file-pane">{children}</div>
      </div>
    </div>
  );
}

/** A folder's identity, for keys and the listing's entries. */
export const placeKey = (place: ArtifactFolderPlace): string => place?.path ?? '';
