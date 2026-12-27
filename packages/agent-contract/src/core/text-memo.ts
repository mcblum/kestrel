// What a pure function made of a text, remembered by the text itself: the same text is answered from memory, a changed
// one is worked out again, so nothing has to be told when something changed. For what the account's records go through
// again and again though almost none of them changed: reading a run or a workflow, and looking for a key in one. Pure.

export interface TextMemoOptions<T> {
  /** At most twice this many characters of text are held; past it the least recently asked go. A longer text is worked out each time. */
  chars: number;
  /** A text shorter than this is worked out each time. */
  from?: number;
  /** An answer that is not to be remembered, and its text not held (a text a key was found in). */
  keep?(value: T): boolean;
}

export function memoByText<T>(make: (text: string) => T, options: TextMemoOptions<T>): (text: string) => T {
  // Two halves: what is asked goes in the newer; when that is full the older, not asked since, is let go whole.
  let newer = new Map<string, T>();
  let older = new Map<string, T>();
  let held = 0;
  return (text) => {
    if (text.length < (options.from ?? 0) || text.length > options.chars) return make(text);
    const known = newer.has(text) ? newer : older.has(text) ? older : null;
    const value = known ? known.get(text)! : make(text);
    if (known === newer || (!known && options.keep && !options.keep(value))) return value;
    if (held + text.length > options.chars) {
      older = newer;
      newer = new Map();
      held = 0;
    }
    newer.set(text, value);
    held += text.length;
    return value;
  };
}

/** Freezes a value and everything in it: what is remembered is shared, so whoever would change it must copy it. */
export function deepFrozen<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const part of Object.values(value)) deepFrozen(part);
  return value;
}
