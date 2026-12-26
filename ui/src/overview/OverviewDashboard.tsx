// The Overview dashboard (docs/designs/kestrel.md, "Overview dashboard"): what asks for the user in the wide column, what
// runs and what waits on review beside it, a page of each at a time, over the last 30 days and the links that keep to
// the foot. Which section goes where, how many it shows and when its rows may move are rules of @kestrel/navigation.
import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { RequestAttention } from '@kestrel/agent-contract/sessions';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { overviewLayout, type OverviewLayout, type OverviewPreview, type OverviewSections } from '@kestrel/navigation';
import { ActivityGarden } from '../pages/ActivityGarden.tsx';
import { NeedsYouPreview } from './NeedsYouPreview.tsx';
import { OverviewLinks } from './OverviewLinks.tsx';
import { keepOverviewPlace, overviewPlace } from './overviewPlace.ts';
import { focusIsFree } from './previewParts.ts';
import { PreviewSection } from './PreviewSection.tsx';
import { ResultsPreview } from './ResultsPreview.tsx';
import { ReviewPreview } from './ReviewPreview.tsx';
import { usePreview, type Preview } from './usePreview.ts';
import { WorkingPreview } from './WorkingPreview.tsx';

/** The dashboard's scroll, put back as it was left, with the focus on the heading that was opened from it. */
function usePlace() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Short panes scroll the whole body; taller ones only the work above the foot.
    const scrollers = [root.current, root.current?.parentElement].filter((e): e is HTMLElement => !!e);
    const { scroll, opened } = overviewPlace();
    for (const element of scrollers) element.scrollTop = scroll;
    if (opened) {
      keepOverviewPlace({ opened: null });
      if (focusIsFree()) root.current?.parentElement?.querySelector<HTMLElement>(`[data-opens="${opened}"]`)?.focus({ preventScroll: true });
    }
    const keep = () => keepOverviewPlace({ scroll: Math.max(...scrollers.map((element) => element.scrollTop)) });
    for (const element of scrollers) element.addEventListener('scroll', keep, { passive: true });
    return () => {
      for (const element of scrollers) element.removeEventListener('scroll', keep);
    };
  }, []);
  return root;
}

/** While the user is on a section no other one appears, goes or changes place around it. */
function useLayoutHeld(live: OverviewLayout, still: boolean): OverviewLayout {
  const held = useRef(live);
  const layout = still ? held.current : live;
  useLayoutEffect(() => {
    held.current = layout;
  });
  return layout;
}

export function OverviewDashboard({ workspace, sections: { rows, counts }, attention }: { workspace: WorkspaceState; sections: OverviewSections<SessionView>; attention: ReadonlyMap<string, RequestAttention> }) {
  const byId = useMemo(() => new Map(workspace.sessions.map((s) => [s.id, s])), [workspace.sessions]);
  const previews: Record<OverviewPreview, Preview> = {
    'needs-you': usePreview('needs-you', rows['needs-you'], byId),
    unread: usePreview('unread', rows.unread, byId),
    working: usePreview('working', rows.working, byId),
    review: usePreview('review', rows.review, byId),
    done: usePreview('done', rows.done, byId),
  };
  const all = Object.values(previews);
  const listed = { ...counts, ...Object.fromEntries(all.map((p) => [p.section, p.total])) };
  const { main, side, links } = useLayoutHeld(overviewLayout(listed), all.some((p) => p.still));
  const root = usePlace();

  const draw: Record<OverviewPreview, (preview: Preview) => ReactNode> = {
    'needs-you': (preview) => <NeedsYouPreview preview={preview} workspace={workspace} attention={attention} />,
    unread: ({ rows: shown }) => <ResultsPreview sessions={shown} workspace={workspace} />,
    done: ({ rows: shown }) => <ResultsPreview sessions={shown} workspace={workspace} />,
    working: ({ rows: shown }) => <WorkingPreview sessions={shown} workspace={workspace} />,
    review: ({ rows: shown }) => <ReviewPreview sessions={shown} workspace={workspace} />,
  };
  const column = (keys: readonly OverviewPreview[]) => keys.length > 0 && (
    <div className="overview-column">
      {keys.map((key) => <PreviewSection key={key} preview={previews[key]}>{draw[key](previews[key])}</PreviewSection>)}
    </div>
  );
  return (
    <>
      <div className="overview-scroll" ref={root}>
        <div className="column inbox-page overview-content">
          {main.length + side.length === 0
            ? <p className="empty-quiet">No sessions are active right now.</p>
            : <div className="overview-columns" data-single={!main.length || !side.length || undefined}>{column(main)}{column(side)}</div>}
        </div>
      </div>
      <footer className="overview-activity" aria-label="Recent activity">
        <div className="column">
          <ActivityGarden workspace={workspace} />
          <OverviewLinks links={links} counts={counts} />
        </div>
      </footer>
    </>
  );
}
