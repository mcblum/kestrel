import { opener } from '../route.ts';
// One moment as the live page lists it (docs/designs/bearings.md, section 9): the designer's compact item, the kind as
// a small label, the sentence, then the project chip, the session's title and the time on a quieter line. A click
// opens the exchange. No menu yet: a moment's menu is corrections, stage 4.
import { Bookmark, GitPullRequestArrow, Signpost } from 'lucide-react';
import { memo, useMemo } from 'react';
import type { BearingsMomentRow } from '@kestrel/server/bearings-status';
import type { WorkspaceState } from '@kestrel/agent-contract/model';
import { useSessionTint } from '../colours.ts';
import { useApp } from '../store.ts';
import { momentTime } from './liveView.ts';

const projectName = (workspace: WorkspaceState | null, id: string): string | undefined =>
  workspace?.projects.find((p) => p.id === id)?.name ?? workspace?.archived.projects.find((p) => p.id === id)?.name;

/** The project a moment belongs to, as a chip in its colour (`sessionColour`'s palette); nothing for one not known here. */
function ProjectChip({ projectId }: { projectId: string }) {
  const name = useApp((s) => projectName(s.workspace, projectId));
  const filed = useMemo(() => ({ filing: { projectId } }), [projectId]);
  const tint = useSessionTint(filed);
  if (!name) return null;
  return (
    <span className={`tag-chip${tint.className}`} style={tint.style}>
      {name}
    </span>
  );
}

const kindIcons = { decision: Signpost, change: GitPullRequestArrow, deferred: Bookmark };

export const MomentItem = memo(function MomentItem({ moment: m, open }: { moment: BearingsMomentRow; open: (moment: BearingsMomentRow, newTab: boolean) => void }) {
  const brief = m.brief?.role === 'omit' ? undefined : m.brief;
  const Icon = kindIcons[m.kind];
  return (
    <div className="br-moment" data-kind={m.kind}>
      <button className="br-moment-open" {...opener(newTab => open(m, newTab))}>
        <small className="br-kind"><Icon size={15} aria-hidden />{m.kind}</small>
        {brief && <strong>{brief.headline}</strong>}
        <span>{brief?.summary ?? m.text}</span>
        <span className="br-source">
          {m.projectId && <ProjectChip projectId={m.projectId} />}
          <span className="br-source-title" title={m.title}>
            {m.title}
          </span>
          <time dateTime={new Date(m.at).toISOString()}>{momentTime(m.at)}</time>
        </span>
      </button>
    </div>
  );
});
