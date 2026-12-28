// A record's JSON as a tree, by json-edit-react: read, or with `edit` given, edited (treeEditing.ts). Loaded with the
// first tree drawn. The library's own chevrons leave the Tab order, so names are buttons through its `keyComponent`, its
// supported way to draw a name: reachable, named, and saying whether a branch is open. What is folded is this page's to
// say, so the chevrons, the names and Expand all agree.
import { createContext, useCallback, useContext, useMemo, useRef, type KeyboardEvent } from 'react';
import { JsonEditor, JsonViewer, type CustomKeyProps, type CustomNodeDefinition, type NodeData, type ThemeStyles } from 'json-edit-react';
import 'json-edit-react/style.css';
import { storeEntries } from '@kestrel/factories';
import type { StoreValue } from '@kestrel/agent-contract/factories';
import '../../styles/code-tokens.css';
import { CopyButton } from '../../components/CopyButton.tsx';
import { branchPaths, isFolded, pathKey, useFolds, type JsonPath } from './folds.ts';
import { useTreeEditing, type TreeEdit } from './treeEditing.ts';
import './json-tree.css';

/** Longer than any value a record can hold: a value is always shown whole. */
const NEVER_CUT = 1_000_000;

const Toggle = createContext<(path: JsonPath, folded: boolean) => void>(() => undefined);

/** On the record's own page, under a listing row, or a branch of its collection's tree. In the last two what is above it opens and folds the whole. */
type Place = 'page' | 'row' | 'branch';

const isBranch = (value: unknown): boolean => storeEntries(value as StoreValue).length > 0;

/** A branch's name folds and opens it. In the editor F2 or a double click renames either kind, and a plain value's name is pressed to. */
function Name({ nodeData, name, path, styles, canEditKey, startEditingKey }: CustomKeyProps) {
  const toggle = useContext(Toggle);
  const branch = isBranch(nodeData.value);
  if (!branch && !canEditKey) return path.length > 0 && <span className="jer-key-text" style={styles}>{name}:</span>;
  const folded = nodeData.collapsed === true;
  const at = path.join(' / ') || 'the whole record';
  const rename = canEditKey ? {
    title: branch ? 'F2 or double-click to rename' : 'Rename', 'aria-keyshortcuts': 'F2', onDoubleClick: startEditingKey,
    onKeyDown: (event: KeyboardEvent) => { if (event.key === 'F2') startEditingKey(); },
  } : {};
  return <button type="button" className={path.length ? 'json-branch' : 'json-branch json-root'} style={styles} {...rename}
    {...(branch ? { 'aria-expanded': !folded, 'aria-label': `${folded ? 'Expand' : 'Collapse'} ${at}` } : { 'aria-label': `Rename ${at}` })}
    onClick={(event) => {
      event.stopPropagation();
      if (branch) toggle(path, !folded);
      else startEditingKey();
    }}>{path.length > 0 && `${name}:`}</button>;
}

const themeOf = (place: Place): ThemeStyles => ({
  container: { backgroundColor: 'transparent', color: 'var(--s-ink)', fontFamily: 'var(--mono)', lineHeight: 1.6, ...(place === 'page' ? {} : { padding: 0 }) },
  property: { color: 'var(--code-name)', fontWeight: 400 },
  bracket: { color: 'var(--code-punct)', fontWeight: 400 },
  // Guide lines on a record's page, in its editor and in its collection's tree; none in a listing row, whose own fold already frames the tree.
  collectionInner: { borderLeft: place === 'row' ? 'none' : '1px solid var(--s-line)' },
  headerRow: { minHeight: '24px' },
  valueRow: { minHeight: '24px' },
  itemCount: { color: 'var(--s-muted)', fontStyle: 'normal' },
  string: 'var(--code-string)',
  number: 'var(--code-constant)',
  boolean: 'var(--code-constant)',
  null: 'var(--code-constant)',
  input: { color: 'var(--s-ink)', backgroundColor: 'var(--s-paper)' },
  iconEdit: 'var(--s-muted)', iconDelete: 'var(--s-muted)', iconAdd: 'var(--s-muted)', iconOk: 'var(--s-ink)', iconCancel: 'var(--s-muted)',
  iconCollection: 'var(--s-muted)',
});
const THEMES = { page: themeOf('page'), row: themeOf('row'), branch: themeOf('branch') };

const namesWhere = (condition: (node: NodeData) => boolean): CustomNodeDefinition[] => [{ condition, keyComponent: Name }];
const INNER_NAMES = namesWhere(({ value, path }) => isBranch(value) && path.length > 0);
const NAMES = { page: namesWhere(({ value }) => isBranch(value)), row: INNER_NAMES, branch: INNER_NAMES };
const EDITED_NAMES = namesWhere(() => true);

/** Levels open before anything is folded or opened. */
const OPEN_DEPTH = { page: 3, row: 1, branch: 1 };

export default function JsonTree({ value, store, record, place, edit }: {
  value: StoreValue;
  /** Where the collection's folds are remembered, and which record these are of. */
  store: string;
  record: string;
  place: Place;
  /** Given, the tree is a draft's, and each edit applied in it is handed back. */
  edit?: TreeEdit;
}) {
  const [folds, setFolds] = useFolds(store, record, !edit);
  const branches = useMemo(() => branchPaths(value), [value]);
  const inRow = place !== 'page';
  const folded = useCallback(({ path }: Pick<NodeData, 'path'>) => !(inRow && !path.length) && isFolded(folds, path, OPEN_DEPTH[place]), [folds, inRow, place]);
  const frame = useRef<HTMLDivElement>(null);
  const editing = useTreeEditing(frame, value, edit);
  const busy = edit?.open != null;
  const fold = (path: JsonPath, closed: boolean, inside = false) => {
    if (busy) return;
    const at = pathKey(path);
    const also = inside ? branches.filter((branch) => branch.startsWith(`${at}/`)) : [];
    setFolds({ ...folds, at: { ...folds.at, ...Object.fromEntries([at, ...also].map((branch) => [branch, closed])) } });
  };
  const foldAll = (all: boolean) => setFolds({ all, at: {} });
  const inner = inRow ? branches.filter(Boolean) : branches;
  const allOpen = inner.every((branch) => !(folds.at[branch] ?? folds.all ?? branch.split('/').length - 1 >= OPEN_DEPTH[place]));
  const tree = {
    data: value, rootName: '', theme: THEMES[place], minWidth: 0, maxWidth: '100%', baseFontSize: 12, indent: 4,
    collapse: folded, collapseAnimationTime: 0, collapseClickZones: inRow || busy ? [] : edit ? ['header' as const] : ['header' as const, 'left' as const],
    onCollapse: ({ path, collapsed, includeChildren }: NodeData & { collapsed: boolean; includeChildren: boolean }) => { if (!inRow || path.length) fold(path, collapsed, includeChildren); },
    showCollectionCount: 'when-collapsed' as const, showClipboardButton: false, stringTruncateLength: NEVER_CUT,
  };
  return <Toggle.Provider value={fold}>
    <div ref={frame} className={inRow ? `json-tree in-row${place === 'branch' ? ' in-branch' : ''}` : edit ? 'json-tree editable' : 'json-tree'}>
      {inRow ? place === 'row' && inner.length > 0 && <button type="button" className="link-button json-tree-all" aria-expanded={allOpen} onClick={() => foldAll(allOpen)}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
        : <div className="json-tree-actions">
          <button type="button" className="link-button" disabled={busy} onClick={() => foldAll(false)}>Expand all</button>
          <button type="button" className="link-button" disabled={busy} onClick={() => foldAll(true)}>Collapse all</button>
          <CopyButton value={JSON.stringify(value, null, 2)} label="JSON" />
        </div>}
      {editing ? <JsonEditor {...tree} {...editing} customNodeDefinitions={EDITED_NAMES} />
        : <JsonViewer {...tree} customNodeDefinitions={NAMES[place]} showIconTooltips={false} />}
    </div>
  </Toggle.Provider>;
}
