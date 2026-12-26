// A save never puts nothing in the place of a value that works (docs/designs/mcp-servers.md, section 18.8). One rule for
// the page that is typed in (ui/src/mcp/blank.ts) and the store that saves (mcp-servers/store.ts). Pure.
//
// A value is one kind of five: shared text, a Vault secret, a template, each computer's own secret, each computer's own
// text. Saved as another kind it needs a value of that kind, or a word that it is meant to have none. Text cleared in
// place, and a variable taken out, are the person's own doing and are never refused.

/** What the rule reads of a value: a definition's (`McpValueDef`), a window's (`McpValueView`) or a row as it is sent. */
export interface ValueShape {
  key: string;
  secret: boolean;
  value?: unknown;
  vaultId?: string;
  /** A secret to be made in Vault by this save. */
  create?: unknown;
  vaultTemplate?: true;
  template?: unknown;
  vaultRef?: unknown;
  plain?: true;
}

export type ValueKind = 'text' | 'vault' | 'template' | 'own-secret' | 'own-text';

export function kindOfValue(v: ValueShape): ValueKind {
  if (!v.secret) return 'text';
  if (v.vaultId !== undefined || v.create !== undefined) return 'vault';
  if (v.vaultTemplate) return 'template';
  return v.plain ? 'own-text' : 'own-secret';
}

const isOwn = (kind: ValueKind): boolean => kind === 'own-secret' || kind === 'own-text';
/** A template known by its text is the same on every computer; any other is kept where it was typed. */
const isKnownTemplate = (v: ValueShape): boolean => v.template !== undefined || v.vaultRef !== undefined;

export interface ValueKeeping {
  /** The computer the save is made on. */
  me: string;
  /** The computers that run the server. */
  computers: readonly string[];
  header: boolean;
  /** Whether a computer has its own of a value now; true when that is not known. */
  has(key: string, computer: string): boolean;
  /** Whether the save gives a computer a value, or clears it there on purpose. */
  given(key: string, computer: string): boolean;
  /** Whether the save says a shared value is to be blank. */
  emptied(key: string): boolean;
}

/** A value a save would leave blank: on these computers, or, with none, for all of them. */
export interface BlankedValue { key: string; computers: string[] }

/** The values of `before` that `next` has as another kind with nothing in them. Empty: the save may be made. */
export function blankedValues(before: readonly ValueShape[], next: readonly ValueShape[], keeping: ValueKeeping): BlankedValue[] {
  const fold = (key: string) => (keeping.header ? key.toLowerCase() : key);
  return next.flatMap((value) => {
    const was = before.find((v) => fold(v.key) === fold(value.key));
    return was ? blankedValue(was, value, keeping) : [];
  });
}

function blankedValue(was: ValueShape, value: ValueShape, { me, computers, has, given, emptied }: ValueKeeping): BlankedValue[] {
  const from = kindOfValue(was), to = kindOfValue(value);
  if (from === to || (from === 'text' && !was.value)) return [];
  const isLocal = isOwn(from) || (from === 'template' && !isKnownTemplate(was));
  // What this computer keeps for a server it does not run goes with this save too.
  const places = [...new Set([...computers, ...(isLocal ? [me] : [])])];
  const having = isLocal ? places.filter((c) => (from === 'template' ? c === me : true) && has(was.key, c)) : [...computers];
  if (isLocal && !having.length) return [];
  if (to === 'text') return value.value || emptied(value.key) ? [] : [{ key: value.key, computers: isLocal ? having : [] }];
  if (to === 'template') return isKnownTemplate(value) || given(value.key, me) ? [] : [{ key: value.key, computers: [] }];
  if (!isOwn(to)) return [];
  if (!having.length) return given(value.key, me) ? [] : [{ key: value.key, computers: [] }];
  const left = having.filter((c) => !given(value.key, c));
  return left.length ? [{ key: value.key, computers: left }] : [];
}

const joined = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Why a save is refused, and what to do. Never a value. */
export function blankedText({ key, computers }: BlankedValue, nameOf: (computer: string) => string): string {
  const names = joined(computers.map(nameOf));
  return `Saving would leave ${key} with no value${names ? ` on ${names}` : ''}. Enter one${names ? ` for ${names}` : ''}, or keep ${key} as it was. To take it out, remove ${key}.`;
}
