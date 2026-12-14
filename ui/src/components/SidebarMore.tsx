import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, SlidersHorizontal } from 'lucide-react';
import type { MenuItem } from '@kestrel/server/sidebar';
import { act } from '../store.ts';
import { tabActions, useTabs } from '../tabsStore.ts';
import { useCliUpdates, updateCount } from '../cliUpdates.ts';
import { useUpdateState } from './UpdateNotice.tsx';
import './sidebar-more.css';

const labels: Record<MenuItem, string> = {
  overview: 'Overview', bearings: 'Bearings', 'new-session': 'New session', jobs: 'Scheduled jobs',
  'pull-requests': 'Pull requests', 'code-reviews': 'Code reviews', factories: 'Factories', tickets: 'Tickets', updates: 'Updates',
};

export function UpdateCount({ count }: { count: number }) {
  return count > 0 ? <span className="link-count sidebar-update-count" aria-label={`${count} CLI updates`}>{count}</span> : null;
}

export function useSidebarUpdateCount() {
  const { value } = useCliUpdates();
  const appUpdate = useUpdateState();
  const view = value.state === 'ready' ? value.value : undefined;
  const claude = view?.rows.find((row) => row.agent === 'claude');
  return updateCount(view) + (appUpdate?.status === 'ready' && claude && !claude.receipt ? 1 : 0);
}

export function useSidebarMenu(order: MenuItem[], rows: Record<MenuItem, ReactNode>) {
  const menuHidden = useTabs((state) => state.sidebar.menuHidden);
  const menu = order.filter((item) => !!rows[item]);
  const hidden = menu.filter((item) => menuHidden?.[item] === true);
  return { menu, hidden, pinned: menu.filter((item) => !hidden.includes(item)) };
}

export function SidebarMore({ menu, hidden, rows, count, rail = false }: {
  menu: MenuItem[]; hidden: MenuItem[]; rows: Record<MenuItem, ReactNode>; count: number; rail?: boolean;
}) {
  const [mode, setMode] = useState<'more' | 'edit' | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const flyout = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!mode || !trigger.current || !flyout.current) return;
    const button = trigger.current;
    const panel = flyout.current;
    const sidebar = button.closest('aside');
    if (!sidebar) return;
    function place() {
      const right = sidebar!.getBoundingClientRect().right;
      const anchor = mode === 'edit' ? button.closest('.rail-top, .top-menu') ?? button : button;
      panel.style.left = `${right + 4}px`;
      panel.style.maxWidth = `${window.innerWidth - right - 12}px`;
      panel.style.top = `${Math.max(8, Math.min(anchor.getBoundingClientRect().top, window.innerHeight - panel.offsetHeight - 8))}px`;
    }
    place();
    panel.querySelector<HTMLElement>('button, input')?.focus();
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setMode(null); button.focus(); }
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !button.contains(event.target)) setMode(null);
    };
    const resize = new ResizeObserver(place);
    resize.observe(sidebar);
    resize.observe(panel);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', cancel);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', cancel);
    };
  }, [mode]);
  const portal = trigger.current?.closest('.kestrel');
  const moreCount = hidden.includes('updates') ? count : 0;
  const close = () => { setMode(null); trigger.current?.focus(); };
  return <>
    <button ref={trigger} type="button" className={rail ? 'rail-button' : 'side-link'} aria-expanded={mode !== null} aria-label={moreCount ? `More, ${moreCount} updates` : 'More'} title="More" onClick={() => setMode(mode ? null : 'more')}>
      <Ellipsis aria-hidden />{!rail && <span className="link-label">More</span>}<UpdateCount count={moreCount} />
    </button>
    {mode && portal && createPortal(<div className="sidebar-more-flyout" ref={flyout} aria-label={mode === 'edit' ? 'Edit sidebar' : 'More destinations'} role="group">
      {mode === 'edit' ? <>
        <div className="sidebar-more-heading">Pin to sidebar</div>
        {menu.map((id) => <label key={id}><input type="checkbox" checked={!hidden.includes(id)} onChange={(event) => void act(() => tabActions.setMenuHidden(id, !event.currentTarget.checked))} />{labels[id]}</label>)}
        <hr /><button type="button" className="side-link" onClick={close}>Done</button>
      </> : <>
        {hidden.map((id) => <div key={id} onClick={close}>{rows[id]}</div>)}
        {!!hidden.length && <hr />}
        <button type="button" className="side-link" onClick={() => setMode('edit')}><SlidersHorizontal aria-hidden />Edit sidebar…</button>
      </>}
    </div>, portal)}
  </>;
}
