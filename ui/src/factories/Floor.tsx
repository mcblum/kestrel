// The frame of every page of the factory level (design/factories-studio, its top level as design/factory-floor drew
// it): the path along the top, one list down the left, and the page's heading. The list is the same column at both
// levels (Matt, 2026-12-11: "if there's a sidebar, then there should be a sidebar"): at the top, Overview, All runs and
// the factories; inside a factory, its sections under its name, the path's "Factories" the way back. Every link is a real address that opens here,
// or in a new tab the app's way.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { ChevronRight, Database, Factory, FileStack, Files, Folders, Inbox, LayoutGrid, PanelLeftClose, PanelLeftOpen, Plus, Rows3, Workflow } from 'lucide-react';
import type { View } from '../route.ts';
import { openView } from '../route.ts';
import { linkTo } from './links.ts';
import { useFactories, usePushedArrivals } from './factoryData.ts';
import { waitingByFactory } from './floorModel.ts';
import { lastTopPage, levelOf, RAIL_MAX, RAIL_MIN, RAIL_SHOWN_KEY, RAIL_WIDTH_KEY, railWidth, saveScroll, savedScroll, type TopPage } from './floorMemory.ts';
import { useRemembered } from './remembered.ts';
import { DragDivider } from '../components/DragDivider.tsx';
import { PageHeader } from '../pages/PageHeader.tsx';
import { PageSection } from '../components/PageSection.tsx';
import { NestMark } from './Marks.tsx';
import './floor.css';

type FactoriesView = Extract<View, { kind: 'factories' }>;

/** An anchor that opens a Factories page. */
export function To({ view, className, children, title }: { view: FactoriesView; className?: string; children: ReactNode; title?: string }) {
  return <a className={className} title={title} {...linkTo((newTab) => openView(view, newTab), view)}>{children}</a>;
}

/** One factory's sections, in the order its list draws them. */
export const SECTIONS = [
  { section: undefined, label: 'Overview', Icon: Factory },
  { section: 'arrivals', label: 'Arrivals', Icon: Inbox },
  { section: 'runs', label: 'Runs', Icon: Rows3 },
  { section: 'teams', label: 'Projects & agents', Icon: Folders },
  { section: 'workflows', label: 'Workflows', Icon: Workflow },
  { section: 'artifacts', label: 'Artifacts', Icon: FileStack },
  { section: 'data', label: 'Data', Icon: Database },
  { section: 'context', label: 'Context & inputs', Icon: Files },
] as const;

/** The section a page of a factory belongs to, for its list's selected row. */
const SECTION_OF: Partial<Record<NonNullable<FactoriesView['section']>, FactoriesView['section']>> = { arrival: 'arrivals', move: 'runs', start: 'runs', address: 'context' };

/** The view the path's "Factories" goes back to from inside a factory: the top-level page the person was last on. */
export const topView = (page: TopPage = lastTopPage()): FactoriesView => (page === 'all' ? { kind: 'factories', page: 'all' } : { kind: 'factories' });

/** How long the list waits after scrolling stops before it remembers where it is. */
const SCROLL_SAVE_MS = 150;
/** How far one arrow key moves the list's edge. */
const RAIL_NUDGE_PX = 16;

/** One factory in the top level's list: its mark, its name, and one dot only while something in it waits on the user. */
const FactoryItem = memo(function FactoryItem({ id, name, builtIn, waiting }: { id: string; name: string; builtIn: boolean; waiting: number }) {
  return <To view={{ kind: 'factories', factory: id }} className="rail-item" title={builtIn ? `${name} · built in` : name}>
    {builtIn ? <NestMark /> : <Factory aria-hidden />}
    <span className="rail-name">{name}</span>
    {waiting > 0 && <span className="status-dot amber rail-status" role="img" aria-label={`${waiting} waiting on you`} title={`${waiting} waiting on you`} />}
  </To>;
});

function TopList({ page }: { page: TopPage | null }) {
  const factories = useFactories();
  const arrivals = usePushedArrivals();
  const waiting = useMemo(() => waitingByFactory(factories, arrivals), [factories, arrivals]);
  const ordered = useMemo(() => [...factories.filter((f) => !f.builtIn), ...factories.filter((f) => f.builtIn)], [factories]);
  return <>
    <To view={{ kind: 'factories' }} className={page === 'overview' ? 'on' : ''}><LayoutGrid aria-hidden />Overview</To>
    <To view={{ kind: 'factories', page: 'all' }} className={page === 'all' ? 'on' : ''}><Rows3 aria-hidden />All runs</To>
    <div className="rail-label rail-head">
      <span>Factories</span>
      <To view={{ kind: 'factories', page: 'new' }} className="rail-add" title="New factory"><Plus aria-label="New factory" /></To>
    </div>
    {ordered.map((f) => <FactoryItem key={f.id} id={f.id} name={f.name} builtIn={f.builtIn === true} waiting={waiting.get(f.id) ?? 0} />)}
  </>;
}

/** The sections The Nest has no use for: it keeps no store of its own. */
const NOT_BUILT_IN: readonly FactoriesView['section'][] = ['data'];

function FactoryList({ factory, selected }: { factory: FloorFactory; selected: FactoriesView['section'] | null }) {
  return <>
    <div className="rail-label">{factory.name}</div>
    {SECTIONS.filter(({ section }) => !factory.builtIn || !NOT_BUILT_IN.includes(section)).map(({ section: s, label, Icon }) => <To key={label} view={{ kind: 'factories', factory: factory.id, ...(s ? { section: s } : {}) }} className={selected === s ? 'on' : ''}><Icon aria-hidden />{label}</To>)}
  </>;
}

/** The list down the left, scrolling inside the frame; where each level's list was scrolled is remembered. */
function Rail({ level, label, children }: { level: string; label: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = savedScroll(level);
  }, [level]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const onScroll = () => {
    const top = ref.current?.scrollTop ?? 0;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => saveScroll(level, top), SCROLL_SAVE_MS);
  };
  return <aside ref={ref} className="rail" aria-label={label} onScroll={onScroll}>{children}</aside>;
}

type FloorFactory = { id: string; name: string; builtIn?: boolean | undefined };

export interface FloorProps {
  /** The factory whose pages these are, or null for the top level (Overview, All runs, New factory and the rest). */
  factory: FloorFactory | null;
  /** At the top level, which of its own pages this is (none for New factory and the pages that belong to no row). */
  page?: TopPage;
  section?: FactoriesView['section'];
  /** The page's own step on the path, after the factory (none for its Overview). */
  crumb?: string;
  /** A step between the factory and the page's own, with where it opens (a run's workflow). */
  parent?: { label: string; view: FactoriesView };
  title: string;
  line?: string | null;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  views?: ReactNode;
  /** Workflow pages put machine and version context above their PageHeader. */
  header?: ReactNode;
  /** A pane below the page (a run's stage details): the page then scrolls above it, each on its own. */
  lower?: ReactNode;
}

export function Floor({ factory, page, section, crumb, parent, title, line, actions, views, children, className, header, lower }: FloorProps) {
  // Change <factory> belongs to no one section, so none is marked (design/factories-studio 05 to 07).
  const selected = section === 'change' ? null : section && section in SECTION_OF ? SECTION_OF[section] : section;
  // The list can be hidden and dragged wider or narrower; both are remembered per account, for both levels.
  const [shownValue, setShown] = useRemembered(RAIL_SHOWN_KEY, '1', (v) => v === '1' || v === '0');
  const [savedWidth, setWidth] = useRemembered(RAIL_WIDTH_KEY, '');
  const shown = shownValue === '1';
  const width = railWidth(savedWidth);
  const resize = (px: number) => setWidth(String(railWidth(String(px))));
  const toggleLabel = shown ? 'Hide the list' : 'Show the list';
  const paper = <div className="paper column">
    {header ?? <PageHeader title={title} line={line} actions={actions} views={views} />}
    {children}
  </div>;
  return <div className={className ? `floor ${className}` : 'floor'}>
    <header className="top">
      <button type="button" className="icon-button rail-toggle" aria-label={toggleLabel} title={toggleLabel} aria-expanded={shown} onClick={() => setShown(shown ? '0' : '1')}>
        {shown ? <PanelLeftClose aria-hidden /> : <PanelLeftOpen aria-hidden />}
      </button>
      <Factory size={16} aria-hidden />
      {/* The way back out of a factory (Matt, 2026-12-20): to the top-level page the person was last on. */}
      <To view={topView()}>Factories</To>
      {factory && <><ChevronRight aria-hidden /><To view={{ kind: 'factories', factory: factory.id }}>{factory.name}</To></>}
      {parent && <><ChevronRight aria-hidden /><To view={parent.view}>{parent.label}</To></>}
      {crumb && <><ChevronRight aria-hidden /><span>{crumb}</span></>}
    </header>
    <div className={shown ? 'layout' : 'layout rail-hidden'} style={shown ? { gridTemplateColumns: `${width}px auto minmax(0, 1fr)` } : undefined}>
      {shown && <>
        <Rail level={levelOf(factory?.id ?? null)} label={factory ? `${factory.name} sections` : 'Factories'}>
          {factory ? <FactoryList factory={factory} selected={selected} /> : <TopList page={page ?? null} />}
        </Rail>
        <DragDivider orientation="vertical" label="Resize the list" value={width} min={RAIL_MIN} max={RAIL_MAX} nudge={RAIL_NUDGE_PX}
          onDragStart={() => (moved) => resize(width + moved)} onNudge={(by) => resize(width + by)} onReset={() => setWidth('')} />
      </>}
      {lower === undefined ? <main className="page">{paper}</main>
        : <main className="page split"><div className="page-upper">{paper}</div>{lower}</main>}
    </div>
  </div>;
}

/** A titled part of a page, with its count and an action at its end. */
export function Section({ title, count, action, children }: { title: string; count?: number | string; action?: ReactNode; children: ReactNode }) {
  return <PageSection className="block" title={<>{title}{count != null && <span className="num">{count}</span>}</>}
    headingAction={action && <div className="end">{action}</div>}>
    <div className="block-body">{children}</div>
  </PageSection>;
}
