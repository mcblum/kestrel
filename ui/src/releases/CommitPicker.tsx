// The commits of the develop branch a release line can start from, inside the Start dialog (design/long-lists): search
// over every commit read, a page at a time, one exclusive choice.
import { useMemo, useState } from 'react';
import { UNRELEASED_MAX, type UnreleasedChange } from '@kestrel/agent-contract/projects';
import { InboxSearch } from '../components/InboxList.tsx';
import { Listing } from '../components/Listing.tsx';
import { ListingMore } from '../components/ListingMore.tsx';
import { LISTING_PAGE, useListingPages } from '../components/listingPages.ts';
import { commitRef, matchingChanges } from './model.ts';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function CommitPicker({ commits, picked, develop, onPick }: {
  commits: readonly UnreleasedChange[]; picked: string; develop: string; onPick: (commit: UnreleasedChange) => void;
}) {
  const [query, setQuery] = useState('');
  const { limit, showMore } = useListingPages(query);
  const matching = useMemo(() => matchingChanges(commits, query), [commits, query]);
  const shown = matching.slice(0, limit);
  const read = commits.length >= UNRELEASED_MAX ? `Newest ${UNRELEASED_MAX} commits on ${develop}` : `${count(commits.length, 'commit', 'commits')} on ${develop}`;
  return <>
    <div className="inbox-toolbar"><InboxSearch label="Search by title, SHA or request" value={query} onChange={setQuery} /></div>
    <p className="pr-merge-note" role="status">{query.trim() ? `${count(matching.length, 'match', 'matches')} · ` : ''}{read}</p>
    {/* A new search is a new list, at its top. */}
    <div className="inbox-page start-commits" key={query}>
      <Listing layout="list" aria-label="Starting commits">
        {shown.map(c => {
          const marks = [c.sha === picked && 'Selected', c.sha === commits[0]?.sha && c.sha !== picked && 'Latest'].filter(Boolean);
          return <li key={c.sha} className={`inbox-row start-commit${c.sha === picked ? ' checked' : ''}`}>
            <button type="button" className="inbox-open" aria-current={c.sha === picked ? 'true' : undefined} title={c.subject} onClick={() => onPick(c)}>
              <span className="inbox-title">{c.subject}</span>
              <span className="inbox-meta"><span>{[commitRef(c), ...marks].join(' · ')}</span></span>
            </button>
          </li>;
        })}
      </Listing>
      {matching.length === 0 && <p className="pr-merge-note">No matching commits. Try another title or SHA.</p>}
      <ListingMore shown={shown.length} total={matching.length} next={Math.min(LISTING_PAGE, matching.length - shown.length)} onMore={() => showMore()} />
    </div>
  </>;
}
