// The Feed row of the sidebar's top menu, and its button on the folded rail: how many posts wait on the user, in the
// filled amber bubble the other rows of the menu use for what is asked of them (PullRequestsLink.tsx).
import { Rows3 } from 'lucide-react';
import { openView, opener } from '../route.ts';
import { useFeedCount } from './useFeed.ts';

const open = opener((newTab) => openView({ kind: 'feed' }, newTab));

export function FeedLink({ active }: { active: boolean }) {
  const count = useFeedCount();
  const text = `${count} waiting for you`;
  return (
    <button type="button" className={`side-link${active ? ' active' : ''}`} {...open}>
      <Rows3 aria-hidden />
      <span className="link-label">Feed</span>
      {count > 0 && <span className="pr-count pr-tone-amber" aria-label={text} title={text}><span aria-hidden>{count}</span></span>}
    </button>
  );
}

export function FeedRailButton({ active }: { active: boolean }) {
  const count = useFeedCount();
  const label = count > 0 ? `Feed, ${count} waiting for you` : 'Feed';
  return (
    <button type="button" className={`rail-button${active ? ' active' : ''}`} aria-label={label} title={count > 0 ? `Feed · ${count} waiting for you` : 'Feed'} aria-current={active ? 'page' : undefined} {...open}>
      <Rows3 aria-hidden />
      {count > 0 && <span className="status-dot rail-dot amber" aria-hidden />}
    </button>
  );
}
