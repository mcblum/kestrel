// The project control: a searchable popover. Unscoped first, then each project with its path,
// then "Browse for project…". Browsing opens the system picker at once; a directory that is
// already a project selects that project, a new one is registered and selected. Typing a path
// is an alternative, not a step on the way.
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, FolderOpen, Plus } from 'lucide-react';
import { ProjectChoices, type ProjectChoice } from './ProjectChoices.tsx';
import { defaultFolder, NO_FOLDER_YET } from '@kestrel/agent-contract/projects';
import type { Project } from '@kestrel/agent-contract/core';
import { PathDetail } from './PathDetail.tsx';
import { Popup } from './Popup.tsx';
import { actions } from '../store.ts';
import { useHereProjects } from '../awayProjects.ts';

interface Props {
  /** The selected project id, or null for Unscoped. */
  value: string | null;
  onSelect: (projectId: string | null) => void;
  /** Offer these instead of this computer's: another computer's, when the session runs there. No browsing then. */
  projects?: readonly Project[];
  /** Named in the empty search's words and the foot, when the projects are another computer's. */
  computer?: string;
  /** For a project that computer does not have yet but clones when the session starts: what is said under its name. */
  cloned?: (project: Project) => string | null;
}

interface ChoiceProps {
  choices: readonly ProjectChoice[];
  value: string;
  onSelect: (value: string) => void;
  label?: string;
  id?: string;
  describedBy?: string;
  selectedValues?: readonly string[];
}

/** Under a project's name: its default directory, how many it has, or that it has none yet. */
function PickerDetail({ p, cloned }: { p: Project; cloned?: string | null }) {
  // A project the computer chosen clones when the session starts (a worker node).
  if (cloned) return <small>{cloned}</small>;
  // Another computer's project: its folder there, as that computer told of it.
  if (p.away) {
    const there = p.elsewhere?.folders[0];
    return <small>{there ? (there.path ?? there.name) : `On ${p.elsewhere?.machines.map((m) => m.name).join(' and ') || 'another computer'}`}</small>;
  }
  const first = defaultFolder(p);
  if (!first) return <small>{NO_FOLDER_YET}</small>;
  return <PathDetail path={first.path} note={p.folders.length > 1 ? ` · ${p.folders.length} folders` : first.isGit ? '' : ' · plain folder'} />;
}

export function ProjectPicker({ value, onSelect, projects: offered, computer, cloned }: Props) {
  const here = useHereProjects();
  const projects = offered ?? here;
  const [busy, setBusy] = useState(false);
  const choices = [
    { value: '', label: 'Unscoped', detail: <small>No repository</small>, folders: [{ path: 'no repository' }] },
    ...projects.map(p => ({ value: p.id, label: p.name, folders: p.folders, detail: <PickerDetail p={p} cloned={cloned?.(p)} /> })),
  ];
  const useDirectory = async (path: string) => {
    setBusy(true);
    try {
      const picked = await actions.ensureProject(path);
      return picked?.project.id;
    } finally {
      setBusy(false);
    }
  };
  return <ProjectChoicePicker value={value ?? ''} onSelect={id => onSelect(id || null)} choices={choices}
    directory={computer ? undefined : useDirectory} computer={computer} busy={busy} />;
}

export function ProjectChoicePicker({ choices, value, onSelect, label = 'Project', id, describedBy, selectedValues, directory, computer, busy, dialogLabel = 'Choose a project', noun, selectedLabel, searchLabel, listLabel, create }: ChoiceProps & {
  dialogLabel?: string;
  selectedLabel?: string;
  /** What is listed ("followup"), for the finder's search box; projects unless said. */
  noun?: string;
  /** The search box's and the list's accessible names (ProjectChoices). */
  searchLabel?: string;
  listLabel?: string;
  /** Makes a new one of what is listed: a row under the list, as Browse for project is. */
  create?: { label: string; run: () => void };
  directory?: (path: string) => Promise<string | undefined>;
  computer?: string;
  busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const selected = selectedLabel ?? (selectedValues ? value : choices.find(choice => choice.value === value)?.label ?? value);
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !host.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', esc);
    document.addEventListener('mousedown', away);
    return () => {
      document.removeEventListener('keydown', esc);
      document.removeEventListener('mousedown', away);
    };
  }, [open]);

  const choose = (id: string) => {
    onSelect(id);
    if (selectedValues) return;
    close();
    button.current?.focus();
  };
  const useDirectory = async (path: string) => {
    const id = await directory?.(path);
    if (id) choose(id);
  };
  const browse = async () => {
    const path = await window.kestrelShell?.pickFolder();
    if (path) await useDirectory(path);
  };

  return (
    <div className="picker" ref={host} onKeyDown={e => {
      if (open && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        button.current?.focus();
      }
    }}>
      <button id={id} aria-describedby={describedBy} ref={button} type="button" className="picker-button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${selected}`} onClick={() => (open ? close() : setOpen(true))}>
        <span className="picker-value">{selected}</span>
        <ChevronDown aria-hidden />
      </button>
      {open && (
        <Popup anchor={button} className="picker-pop" role="dialog" aria-label={dialogLabel}>
          <ProjectChoices choices={choices} selected={selectedValues ?? value} onSelect={choose} busy={busy} usePath={directory ? useDirectory : undefined} noun={noun} searchLabel={searchLabel} listLabel={listLabel} />
          {(directory || computer) && <div className="picker-foot">
            {computer ? (
              <p className="picker-none">The projects {computer} has. Add one there to start in it.</p>
            ) : window.kestrelShell ? (
              <button type="button" className="picker-row browse" disabled={busy} onClick={() => void browse()}>
                <FolderOpen aria-hidden /> <span>Browse for project…</span>
              </button>
            ) : (
              <p className="picker-none">Type a full path above to add a project from this browser.</p>
            )}
          </div>}
          {create && <div className="picker-foot">
            <button type="button" className="picker-row browse" onClick={() => { close(); create.run(); }}><Plus aria-hidden /> <span>{create.label}</span></button>
          </div>}
        </Popup>
      )}
    </div>
  );
}
