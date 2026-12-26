// The foot of the Overview dashboard: the lists that ask nothing of the user, and the worktrees that can be cleaned up.
import { Archive, ChevronRight, CirclePause, History } from 'lucide-react';
import { sizeText } from '@kestrel/agent-contract/delegation';
import type { OverviewSection } from '@kestrel/navigation';
import { useWorktrees } from '../components/worktrees.ts';
import { localOpener, opener, openView } from '../route.ts';
import { useApp } from '../store.ts';
import { keepOverviewPlace } from './overviewPlace.ts';
import { SECTION_TITLE } from './previewParts.ts';

function SectionLink({ section, count }: { section: OverviewSection; count: number }) {
  const open = localOpener({ kind: 'overview', section });
  const Icon = section === 'interrupted' ? CirclePause : History;
  return (
    <button type="button" className="link-button overview-link" data-opens={section} {...open} onClick={(event) => { keepOverviewPlace({ opened: section }); open.onClick(event); }}>
      <Icon aria-hidden /> {SECTION_TITLE[section]} · {count.toLocaleString()} <ChevronRight aria-hidden />
    </button>
  );
}

/** Kestrel only suggests a cleanup: nothing is removed from here. */
function CleanupLink() {
  const held = useApp((s) => s.workspace?.sessions.filter((x) => x.worktreePath && !x.worktreeDiscarded).length ?? 0);
  const loaded = useWorktrees(String(held));
  const stale = loaded.state === 'ready' ? loaded.value.summary.stale : null;
  if (!stale?.count) return null;
  return (
    <button type="button" className="link-button overview-link overview-cleanup" {...opener((newTab) => openView({ kind: 'settings', section: 'worktrees' }, newTab))}>
      <Archive aria-hidden /> Review cleanup · {stale.count.toLocaleString()} worktree{stale.count === 1 ? '' : 's'}{stale.bytes > 0 && ` · ${sizeText(stale.bytes)}`} <ChevronRight aria-hidden />
    </button>
  );
}

export function OverviewLinks({ links, counts }: { links: readonly OverviewSection[]; counts: Readonly<Record<OverviewSection, number>> }) {
  return (
    <nav className="overview-links" aria-label="Finished sessions and cleanup">
      {links.map((section) => <SectionLink key={section} section={section} count={counts[section]} />)}
      <CleanupLink />
    </nav>
  );
}
