// The frame of every page of the factory level (design/factories-studio, its top level as design/factory-floor drew
// it): the path along the top, one list down the left, and the page's heading. The list is the same column at both
// levels (Matt, 2026-12-11: "if there's a sidebar, then there should be a sidebar"): at the top, Overview, All runs and
// the factories; inside a factory, its sections under "All factories". Every link is a real address that opens here,
// or in a new tab the app's way.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { ChevronRight, Factory, Files, Folders, Inbox, LayoutGrid, Plus, Rows3, Workflow } from 'lucide-react';
import type { View } from '../route.ts';
import { openView } from '../route.ts';
import { linkTo } from './links.ts';
import { useFactories, usePushedArrivals } from './factoryData.ts';
import { waitingByFactory } from './floorModel.ts';
import { lastTopPage, levelOf, saveScroll, savedScroll, type TopPage } from './floorMemory.ts';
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
  { section: 'context', label: 'Context & inputs', Icon: Files },
] as const;

/** The section a page of a factory belongs to, for its list's selected row. */
const SECTION_OF: Partial<Record<NonNullable<FactoriesView['section']>, FactoriesView['section']>> = { arrival: 'arrivals', move: 'runs', start: 'runs', address: 'context' };

/** The view "All factories" goes back to: the top-level page the person was last on. */
export const topView = (page: TopPage = lastTopPage()): FactoriesView => (page === 'all' ? { kind: 'factories', page: 'all' } : { kind: 'factories' });

/** How long the list waits after scrolling stops before it remembers where it is. */
const SCROLL_SAVE_MS = 150;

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

function FactoryList({ factory, selected }: { factory: { id: string; name: string }; selected: FactoriesView['section'] | null }) {
  return <>
    <To view={topView()} className="back">‹　All factories</To>
    <div className="rail-label">{factory.name}</div>
    {SECTIONS.map(({ section: s, label, Icon }) => <To key={label} view={{ kind: 'factories', factory: factory.id, ...(s ? { section: s } : {}) }} className={selected === s ? 'on' : ''}><Icon aria-hidden />{label}</To>)}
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

export interface FloorProps {
  /** The factory whose pages these are, or null for the top level (Overview, All runs, New factory and the rest). */
  factory: { id: string; name: string } | null;
  /** At the top level, which of its own pages this is (none for New factory and the pages that belong to no row). */
  page?: TopPage;
  section?: FactoriesView['section'];
  /** The page's own step on the path, after the factory (none for its Overview). */
  crumb?: string;
  /** A step between the factory and the page's own, with where it opens (a run's workflow). */
  parent?: { label: string; view: FactoriesView };
  eyebrow: string;
  title: string;
  line?: string | null;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /**
   * The page's own header in place of the eyebrow and large title: the shipped PageHeader with its tabs, as a
   * workflow's pages draw it (design/run-trace). `eyebrow` and `title` are then not drawn.
   */
  header?: ReactNode;
}

export function Floor({ factory, page, section, crumb, parent, eyebrow, title, line, actions, children, className, header }: FloorProps) {
  // Change <factory> belongs to no one section, so none is marked (design/factories-studio 05 to 07).
  const selected = section === 'change' ? null : section && section in SECTION_OF ? SECTION_OF[section] : section;
  return <div className={className ? `floor ${className}` : 'floor'}>
    <header className="top">
      <Factory size={16} aria-hidden />
      <To view={{ kind: 'factories' }}>Factories</To>
      {factory && <><ChevronRight aria-hidden /><To view={{ kind: 'factories', factory: factory.id }}>{factory.name}</To></>}
      {parent && <><ChevronRight aria-hidden /><To view={parent.view}>{parent.label}</To></>}
      {crumb && <><ChevronRight aria-hidden /><span>{crumb}</span></>}
    </header>
    <div className="layout">
      <Rail level={levelOf(factory?.id ?? null)} label={factory ? `${factory.name} sections` : 'Factories'}>
        {factory ? <FactoryList factory={factory} selected={selected} /> : <TopList page={page ?? null} />}
      </Rail>
      <main className="page">
        <div className="paper">
          {header ?? <div className="heading">
            <div>
              <div className="eyebrow">{eyebrow}</div>
              <h1>{title}</h1>
              {line ? <p>{line}</p> : null}
            </div>
            {actions && <div className="head-actions">{actions}</div>}
          </div>}
          {children}
        </div>
      </main>
    </div>
  </div>;
}

/** A titled part of a page, with its count and an action at its end. */
export function Section({ title, count, action, children }: { title: string; count?: number | string; action?: ReactNode; children: ReactNode }) {
  return <section className="block">
    <div className="section-title">
      <h2>{title}</h2>
      {count != null && <span className="num">{count}</span>}
      {action && <div className="end">{action}</div>}
    </div>
    {children}
  </section>;
}
