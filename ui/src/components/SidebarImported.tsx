import { memo, useMemo } from 'react';
import { importedSidebarRows } from '@kestrel/server/imported-sessions';
import type { SessionView } from '@kestrel/agent-contract/model';
import { tildePath } from '@kestrel/server/project-search';
import { IMPORT_NO_PROJECT } from '@kestrel/server/routes';
import { activityAt } from '@kestrel/agent-contract/shared/session-order';
import { agoText } from '@kestrel/agent-contract/shared/when';
import { openSession, opener, openView } from '../route.ts';
import { useMinuteNow } from '../useNow.ts';
import { Heading, useSectionOpen } from './SidebarHeading.tsx';
import { RowMore } from './SidebarRowParts.tsx';

const ImportedSidebarRow = memo(function ImportedSidebarRow({ session, active }: { session: SessionView; active: boolean }) {
  const now = useMinuteNow();
  const title = session.title || 'Untitled session';
  const source = session.importedFrom;
  if (!source) return null;
  // A session here has no project (`inImported`): the folder it worked in, when the source said.
  const place = source.folder ? tildePath(source.folder) : null;
  const detail = [source.origin, place].filter(Boolean).join(' · ');
  const age = agoText(activityAt(session), now);
  return (
    <div className="fold-row imported-sidebar-row">
      <button
        type="button"
        className={`side-link review-link${active ? ' active' : ''}`}
        data-menu-kind="session"
        data-menu-id={session.id}
        title={`${title}\n${detail} · ${age}`}
        {...opener((newTab) => openSession(session.id, newTab))}
      >
        <span className="review-label">
          <span className="review-title">{title}</span>
          <span className="review-second">
            <span className="review-detail import-sidebar-origin">{source.origin}</span>
            {place && <span className="review-detail import-sidebar-place">· {place}</span>}
            <span className="review-age">{age}</span>
          </span>
        </span>
      </button>
      <RowMore kind="session" id={session.id} name={title} />
    </div>
  );
});

/** What "Show more" opens: the Imported tab on the sessions of no project, which is what this section holds. */
const NO_PROJECT_VIEW = { kind: 'import', tab: 'imported', project: IMPORT_NO_PROJECT } as const;

export function SidebarImported({ activeId, sessions, ids }: {
  activeId: string | null;
  sessions: readonly SessionView[];
  /** The imported sessions whose sidebar home is here, after pinning. */
  ids: ReadonlySet<string>;
}) {
  const open = useSectionOpen('imported');
  const { rows, more } = useMemo(() => importedSidebarRows(sessions.filter((session) => ids.has(session.id)), activeId, open), [sessions, ids, activeId, open]);
  if (ids.size === 0) return null;
  return (
    <>
      <Heading title="IMPORTED" id="imported" />
      {rows.map((session) => <ImportedSidebarRow key={session.id} session={session} active={session.id === activeId} />)}
      {open && more > 0 && (
        <button type="button" className="side-link review-more" title="Open the imported sessions with no project" {...opener((newTab) => openView(NO_PROJECT_VIEW, newTab))}>
          <span className="link-label">Show more</span>
          <span className="link-count">{more} more</span>
        </button>
      )}
    </>
  );
}
