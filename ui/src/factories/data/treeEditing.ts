// Editing in the record tree (JsonTree.tsx): what json-edit-react's editor needs to change a draft and nothing else. One
// place is edited at a time, and what is typed there is the draft's only once it is applied. The library works out each
// change with code that rounds a long number and loses a key named __proto__, so the change is made again here by the
// store's own rules (editStoreValue) and that is what is kept.
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import type { CustomTextDefinitions, EditEvent, JsonEditorHandle, JsonEditorProps, NodeData, UpdateFunction } from 'json-edit-react';
import { editStoreValue, readStoreJson, STORE_NUMBER_PROBLEM, storeNumberExact, type StoreValueEdit } from '@kestrel/factories';
import type { StoreValue } from '@kestrel/agent-contract/factories';
import { pathKey, type JsonPath } from './folds.ts';

/** The edit under way: where, what kind, and what is wrong with what was typed, once applying it was refused. */
export interface OpenEdit { path: JsonPath; op: 'edit' | 'rename' | 'add'; problem: string | null }
export interface TreeEdit {
  change: (value: StoreValue) => void;
  open: OpenEdit | null;
  setOpen: (open: OpenEdit | null) => void;
}

const nameOf = (path: JsonPath) => path.map((key) => (key === '' ? '""' : key)).join(' / ') || 'the record';
const label = (verb: string) => ({ path }: Pick<NodeData, 'path'>) => `${verb} ${nameOf(path)}`;
const EDIT = label('Edit');
const ADD = label('Add to');
const TEXTS: CustomTextDefinitions = {
  TOOLTIP_EDIT: EDIT, TOOLTIP_ADD: ADD, TOOLTIP_DELETE: label('Remove'), TOOLTIP_OK: label('Apply to'), TOOLTIP_CANCEL: label('Cancel editing'),
  TOOLTIP_EXPAND: label('Expand'), TOOLTIP_COLLAPSE: label('Collapse'),
};
/** Tab moves on as it does everywhere, rather than applying the edit and opening the next value. */
const KEYS = { tabForward: null, tabBack: null };

const STARTS = { startEdit: 'edit', startRename: 'rename', startAdd: 'add' } as const;

/** What was typed as a number, checked before the library has made another number of it. */
function numberProblem(frame: HTMLElement | null): string | null {
  const typed = frame?.querySelector<HTMLInputElement>('.jer-input-number')?.value;
  if (typed === undefined) return null;
  return typed.trim() === '' || Number.isNaN(Number(typed)) ? 'Enter a number.' : storeNumberExact(typed) ? null : STORE_NUMBER_PROBLEM;
}

type Editing = Pick<JsonEditorProps<StoreValue>, 'setData' | 'onUpdate' | 'onError' | 'onEditEvent' | 'allowEdit' | 'allowAdd' | 'allowDelete' | 'allowDrag' | 'allowTypeSelection' | 'customText' | 'keyboardControls' | 'editorRef' | 'jsonParse' | 'showErrorMessages' | 'showIconTooltips'>;

export function useTreeEditing(frame: RefObject<HTMLDivElement | null>, value: StoreValue, edit: TreeEdit | undefined): Editing | null {
  const editor = useRef<JsonEditorHandle>(null);
  const badJson = useRef('');
  /** Where the focus goes once the edit's own field is gone: the button's name. */
  const goTo = useRef<string | null>(null);
  const editable = edit !== undefined;
  const open = edit?.open ?? null;

  // The library keeps its buttons out of the Tab order and leaves its fields unnamed.
  useLayoutEffect(() => {
    const root = frame.current;
    if (!root || !editable) return;
    const reach = () => {
      for (const button of root.querySelectorAll<HTMLButtonElement>('.jer-edit-buttons button, .jer-confirm-buttons button')) button.tabIndex = 0;
      for (const field of root.querySelectorAll<HTMLElement>('.jer-editor-container :is(input, textarea, select)')) {
        if (!field.hasAttribute('aria-label')) field.setAttribute('aria-label', field.matches('select') ? 'Value type' : field.matches('.jer-key-edit, .jer-input-new-key') ? 'Key' : 'Value');
      }
    };
    reach();
    const watch = new MutationObserver(reach);
    watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [frame, editable]);

  useLayoutEffect(() => {
    if (open || goTo.current === null) return;
    const wanted = goTo.current;
    const target = [...frame.current?.querySelectorAll<HTMLButtonElement>('.jer-edit-buttons button') ?? []].find((button) => button.getAttribute('aria-label') === wanted);
    if (!target) return;
    goTo.current = null;
    target.focus({ preventScroll: true });
  }, [frame, open, value]);

  // A name is applied with Enter; left as it was, it needs nothing.
  useLayoutEffect(() => {
    const root = frame.current;
    if (!root || open?.op !== 'rename') return;
    const left = ({ target }: FocusEvent) => {
      if (target instanceof HTMLInputElement && target.matches('.jer-key-edit') && target.value === target.defaultValue) editor.current?.cancel();
    };
    root.addEventListener('focusout', left);
    return () => root.removeEventListener('focusout', left);
  }, [frame, open]);

  // The library closes a value it is told is wrong and drops what was typed, so a wrong number is stopped before it is applied.
  useLayoutEffect(() => {
    const root = frame.current;
    if (!root || !edit || open?.op !== 'edit') return;
    const applied = (event: Event) => {
      const target = event.target as HTMLElement;
      const applies = event instanceof KeyboardEvent ? event.key === 'Enter' && target.matches('.jer-input-number') : target.closest('.jer-confirm-buttons > button:first-child');
      const problem = applies ? numberProblem(root) : null;
      if (!problem) return;
      event.preventDefault();
      event.stopPropagation();
      edit.setOpen({ ...open, problem });
    };
    root.addEventListener('keydown', applied, true);
    root.addEventListener('click', applied, true);
    return () => {
      root.removeEventListener('keydown', applied, true);
      root.removeEventListener('click', applied, true);
    };
  }, [frame, edit, open]);

  const where = open && pathKey(open.path);
  return useMemo(() => {
    if (!edit) return null;
    const free = ({ path }: NodeData) => where === null || pathKey(path) === where;
    const update: UpdateFunction<StoreValue> = (change) => {
      const { path, fullData } = change;
      const made = (next: StoreValueEdit) => ({ data: editStoreValue(fullData, path, next) });
      if (change.event === 'delete') return made('remove');
      if (change.event === 'rename') return made({ rename: change.newKey });
      if (change.event === 'add') return made({ insert: change.newValue as StoreValue });
      return change.event === 'edit' ? made({ set: change.newValue as StoreValue }) : false;
    };
    const happened = (event: EditEvent) => {
      const { path } = event;
      if (event.event in STARTS) edit.setOpen({ path, op: STARTS[event.event as keyof typeof STARTS], problem: null });
      if (event.event === 'cancelAdd') goTo.current = ADD(event);
      else if (event.event === 'delete') goTo.current = ADD({ path: path.slice(0, -1) });
      else if (event.event === 'commitRename') goTo.current = EDIT({ path: [...path.slice(0, -1), event.newKey] });
      else if (/^(?:cancel|commit)/.test(event.event)) goTo.current = EDIT(event);
      if (/^(?:cancel|commit)/.test(event.event)) edit.setOpen(null);
    };
    return {
      editorRef: editor, setData: edit.change, onUpdate: update, onEditEvent: happened,
      onError: ({ path, error }) => { if (open) edit.setOpen({ ...open, path, problem: error.message }); },
      // While one place is edited the others offer nothing: opening another would end this one.
      allowEdit: (node) => node.path.length > 0 && free(node), allowDelete: (node) => node.path.length > 0 && free(node), allowAdd: free,
      allowDrag: false, allowTypeSelection: true, showErrorMessages: false, showIconTooltips: true, keyboardControls: KEYS,
      customText: { ...TEXTS, ERROR_INVALID_JSON: () => badJson.current, ERROR_KEY_EXISTS: () => 'There is already a key with that name here.' },
      jsonParse: (text) => {
        const read = readStoreJson(text);
        if ('value' in read) return read.value;
        badJson.current = read.problem;
        throw new Error(read.problem);
      },
    };
    // `edit`'s functions are the draft's own and never change what they do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, editable, where, open?.op]);
}
