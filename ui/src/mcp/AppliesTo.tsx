// Which projects a server is for. It saves at once for a saved server, and is part of the draft for a new one.
import { useApp } from '../store.ts';
import { ProjectChoicePicker } from '../components/ProjectPicker.tsx';
import { SettingRow } from '../components/SettingRow.tsx';
import { scopeText } from './rules.ts';
import { useProjectNames } from './useMcp.ts';

/** Applies to: several projects, or all of them. */
export function AppliesTo({ projects, keptOff, onPick }: { projects: 'all' | readonly string[]; keptOff: ReadonlySet<string>; onPick: (id: string) => void }) {
  const listed = useApp((s) => s.workspace?.projects) ?? [];
  const nameOf = useProjectNames();
  const chosen = projects === 'all' ? [''] : projects;
  // One another computer has and this one does not list yet stays among the choices, so it can be taken off.
  const unlisted = projects === 'all' ? [] : projects.filter((id) => !listed.some((p) => p.id === id));
  return (
    <SettingRow label="Applies to" htmlFor="mcp-applies-to"><ProjectChoicePicker id="mcp-applies-to" label="Applies to" dialogLabel="Choose projects" value="" selectedValues={chosen} onSelect={onPick}
      selectedLabel={scopeText({ everyProject: projects === 'all', projects: projects === 'all' ? [] : [...projects] }, nameOf)}
      choices={[{ value: '', label: 'All projects' },
        ...listed.map((p) => ({ value: p.id, label: p.name, folders: p.folders, detail: keptOff.has(p.id) ? <small>Off Kestrel Connect. The server stays on this computer.</small> : undefined })),
        ...unlisted.map((id) => ({ value: id, label: nameOf(id) }))]} /></SettingRow>
  );
}
