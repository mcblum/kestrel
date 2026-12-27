/** A read that failed, with why and a way to ask again: never taken for an empty store. */
export function ReadFailed({ what, reason, again, clear }: { what: string; reason: string; again: () => Promise<void>; /** Asks without the search, filters and sort, where the page has no other way to take them off. */ clear?: () => void }) {
  return <div className="empty-quiet" role="alert">
    <p className="empty-quiet-title">Couldn’t read {what}.</p>
    <p>{reason}</p>
    <button type="button" className="secondary-button small" onClick={() => void again()}>Try again</button>
    {clear && <button type="button" className="secondary-button small" onClick={clear}>Clear search, filters and sort</button>}
  </div>;
}
