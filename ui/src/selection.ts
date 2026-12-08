export function updateSelection(picked: ReadonlySet<string>, keys: readonly string[], checked: boolean): ReadonlySet<string> {
  const next = new Set(picked);
  for (const key of keys) checked ? next.add(key) : next.delete(key);
  return next;
}

/** Inclusive range in the displayed order. A missing or filtered-out anchor starts a new range. */
export function selectionRange(keys: readonly string[], anchor: string | null, key: string): string[] {
  const from = anchor === null ? -1 : keys.indexOf(anchor);
  const to = keys.indexOf(key);
  if (from < 0 || to < 0) return [key];
  return keys.slice(Math.min(from, to), Math.max(from, to) + 1);
}
