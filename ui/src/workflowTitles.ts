/** Where a shared prefix may end: after a ticket key's colon, a dash or a slash, each followed by a space. */
const BREAKS = [': ', ' – ', ' — ', ' - ', '/ '] as const;

/**
 * The PR workflow list's row titles (design/workflow-hover/): a prefix every title has, exactly, is left off each row
 * ("LH-142729: " on four requests of one ticket), only when it ends at a break and what is left of every title is
 * meaningful and still different from the others. Otherwise the titles are unchanged. The full title stays in the
 * row's name, tooltip and the card's heading.
 */
export function listTitles(titles: readonly string[]): readonly string[] {
  if (titles.length < 2) return titles;
  let shared = titles[0] ?? '';
  for (const title of titles) {
    let n = 0;
    while (n < shared.length && n < title.length && shared[n] === title[n]) n++;
    shared = shared.slice(0, n);
  }
  const end = Math.max(...BREAKS.map(mark => {
    const at = shared.lastIndexOf(mark);
    return at > 0 ? at + mark.length : 0;
  }));
  if (end === 0) return titles;
  const rest = titles.map(title => title.slice(end).trim());
  const meaningful = rest.every(text => /\p{L}{2,}/u.test(text));
  return meaningful && new Set(rest).size === rest.length ? rest : titles;
}
