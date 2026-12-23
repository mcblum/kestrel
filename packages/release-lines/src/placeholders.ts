// The `{name}` placeholders of a branch, tag or file pattern: which ones a pattern uses, and its fixed text between
// them. Pure. Every pattern of the library is read through `splitPattern`, so a brace means the same thing in each.

export type Piece = { readonly text: string } | { readonly name: string };

/** The pattern cut into fixed text and placeholders, or why it cannot be (a brace that is not part of `{name}`). */
export function splitPattern(pattern: string, what: string): { readonly pieces: readonly Piece[] } | { readonly problem: string } {
  const pieces: Piece[] = [];
  const token = /\{([A-Za-z]*)\}/g;
  let at = 0;
  for (const m of pattern.matchAll(token)) {
    if (m.index > at) pieces.push({ text: pattern.slice(at, m.index) });
    pieces.push({ name: m[1]! });
    at = m.index + m[0].length;
  }
  if (at < pattern.length) pieces.push({ text: pattern.slice(at) });
  if (pieces.some(p => 'text' in p && /[{}]/.test(p.text))) return { problem: `A brace in the ${what} must be part of a placeholder such as {version}.` };
  return { pieces };
}

/** Why `pieces` use a placeholder outside `allowed`, or one of `once` not exactly once; null when they do not. */
export function placeholderProblem(pieces: readonly Piece[], what: string, allowed: readonly string[], once: readonly string[]): string | null {
  const names = pieces.flatMap(p => ('name' in p ? [p.name] : []));
  const list = allowed.map(n => `{${n}}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
  const stranger = names.find(n => !allowed.includes(n));
  if (stranger !== undefined) return `The ${what} takes only ${list}; {${stranger}} is not one of them.`;
  for (const name of once) {
    const count = names.filter(n => n === name).length;
    if (count === 0) return `The ${what} needs {${name}}.`;
    if (count > 1) return `The ${what} can use {${name}} only once.`;
  }
  return null;
}

/** The pattern with each placeholder replaced by its value. */
export const fill = (pieces: readonly Piece[], values: Readonly<Record<string, string>>): string => pieces.map(p => ('text' in p ? p.text : values[p.name] ?? '')).join('');

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
