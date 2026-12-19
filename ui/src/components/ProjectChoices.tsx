// The same searchable list serves a picker button and the Move to project submenu.
import { useId, useRef, useState, type ReactNode } from 'react';
import { FolderOpen, Check } from 'lucide-react';
import { wantsNewTab } from '../route.ts';
import { filterProjects } from '@kestrel/server/project-search';

export interface ProjectChoice {
  value: string;
  label: string;
  detail?: ReactNode;
  folders?: readonly { path: string }[];
  /** Drawn where the first letter goes (a status dot, for a pull request workflow). */
  mark?: ReactNode;
}

interface Props {
  choices: readonly ProjectChoice[];
  selected?: string | readonly string[];
  onSelect: (value: string, newTab: boolean) => void;
  usePath?: (path: string) => void;
  busy?: boolean;
  menu?: boolean;
  autoFocus?: boolean;
  /** What is listed, for the search box and the no-match line: "project" unless said. */
  noun?: string;
  /** The search box's and the list's accessible names, where the noun's plural is not just an added "s" ("Search branches", "Branches"). */
  searchLabel?: string;
  listLabel?: string;
}

export function ProjectChoices({ choices, selected, onSelect, usePath, busy, menu, autoFocus = true, noun, searchLabel, listLabel }: Props) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const multiple = Array.isArray(selected);
  const path = usePath && query.trim().startsWith('/') ? query.trim() : '';
  const matches = filterProjects(choices.map(choice => ({
    ...choice, name: choice.label, folders: choice.folders ?? [],
  })), query);
  const rows = matches.map(choice => ({
    key: 'project-' + choice.value, label: choice.label, detail: choice.detail, mark: choice.mark,
    selected: multiple ? selected.includes(choice.value) : choice.value === selected,
    disabled: false, pick: (newTab: boolean) => onSelect(choice.value, newTab),
  }));
  if (path && usePath) rows.push({ key: 'path', label: 'Use ' + path, mark: undefined, detail: <small>Select it, or add it as a project</small>,
    selected: false, disabled: !!busy, pick: () => usePath(path) });
  const index = rows.findIndex(row => row.key === active);
  return <>
    <input className="picker-search" autoFocus={autoFocus} role="combobox" aria-haspopup={menu ? "menu" : "listbox"} aria-label={searchLabel ?? (noun ? `Search ${noun}s` : 'Search projects')} aria-autocomplete="list"
      aria-expanded="true" aria-controls={id} aria-activedescendant={index >= 0 ? id + '-' + index : undefined}
      placeholder={noun ? `Find a ${noun}…` : 'Search projects…'} value={query} onChange={e => { setQuery(e.target.value); setActive(null); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          const last = rows.length - 1 - (path && busy ? 1 : 0);
          const next = e.key === 'ArrowDown' ? Math.min(index + 1, last)
            : index < 0 ? last : Math.max(0, index - 1);
          if (rows[next] && !rows[next].disabled) {
            setActive(rows[next].key);
            list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          const row = rows[index] ?? (path ? rows.at(-1) : rows[0]);
          if (row && !row.disabled) row.pick(wantsNewTab(e));
        }
      }} />
    <div ref={list} id={id} className="picker-list project-options" role={menu ? "menu" : "listbox"} aria-multiselectable={multiple || undefined} aria-label={listLabel ?? 'Projects'}>
      {rows.map((row, i) => <button key={row.key} id={id + '-' + i} type="button" role={menu ? "menuitem" : "option"} disabled={row.disabled}
        className={'picker-row' + (row.selected ? ' selected' : '')} aria-selected={menu ? undefined : row.selected}
        data-active={i === index || undefined} onPointerMove={e => { if (e.pointerType !== 'touch') setActive(row.key); }}
        onClick={e => row.pick(wantsNewTab(e))}>
        <span className="picker-mark" aria-hidden>{multiple && row.selected ? <Check /> : row.key === 'path' ? <FolderOpen /> : row.mark ?? (row.key === 'project-' ? '○' : row.label.charAt(0).toUpperCase())}</span>
        <span className="picker-text"><strong>{row.label}</strong>{row.detail}</span>
      </button>)}
      {!rows.length && <p className="picker-none">No {noun ?? 'project'} matches “{query.trim()}”.</p>}
    </div>
  </>;
}
