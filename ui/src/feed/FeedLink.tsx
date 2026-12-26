// The Feed row of the sidebar's top menu, and its button on the folded rail: how many posts it holds, in the filled
// bubbles the other rows of the menu use (SidebarReviews.tsx): amber for what waits on the user, green for new results.
import { Rows3 } from 'lucide-react';
import { feedCounts } from '@kestrel/navigation';
import { openView, opener } from '../route.ts';
import { useFeedCounts } from './useFeed.ts';

const open = opener((newTab) => openView({ kind: 'feed' }, newTab));

function Bubble({ tone, count, text }: { tone: 'amber' | 'green'; count: number; text: string }) {
  return <span className={`pr-count pr-tone-${tone}`} aria-label={text} title={text}><span aria-hidden>{count}</span></span>;
}

export function FeedLink({ active }: { active: boolean }) {
  const { waiting, results } = useFeedCounts();
  return (
    <button type="button" className={`side-link${active ? ' active' : ''}`} {...open}>
      <Rows3 aria-hidden />
      <span className="link-label">Feed</span>
      {waiting > 0 && <Bubble tone="amber" count={waiting} text={feedCounts({ waiting, results: 0, running: 0 }).join()} />}
      {results > 0 && <Bubble tone="green" count={results} text={feedCounts({ waiting: 0, results, running: 0 }).join()} />}
    </button>
  );
}

export function FeedRailButton({ active }: { active: boolean }) {
  const { waiting, results } = useFeedCounts();
  const text = feedCounts({ waiting, results, running: 0 }).join(', ');
  return (
    <button type="button" className={`rail-button${active ? ' active' : ''}`} aria-label={text ? `Feed, ${text}` : 'Feed'} title={text ? `Feed · ${text}` : 'Feed'} aria-current={active ? 'page' : undefined} {...open}>
      <Rows3 aria-hidden />
      {waiting + results > 0 && <span className={`status-dot rail-dot ${waiting > 0 ? 'amber' : 'green'}`} aria-hidden />}
    </button>
  );
}
