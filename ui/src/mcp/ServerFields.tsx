// What a server is: its kind, command or address, and its variables or headers (ServerValues.tsx).
import type { ReactNode } from 'react';
import { KIND_LABEL, type McpAccountList, type McpKind } from '@kestrel/agent-contract/connect';
import { useApp } from '../store.ts';
import { ProjectChoicePicker } from '../components/ProjectPicker.tsx';
import { SettingRow } from '../components/SettingRow.tsx';
import type { Draft } from './draft.ts';
import { KINDS, scopeText } from './rules.ts';
import { ServerValues, type ValuesProps } from './ServerValues.tsx';
import { useProjectNames } from './useMcp.ts';

/** Several projects, or all of them. */
export function AppliesTo({ projects, keptOff, onPick }: { projects: 'all' | readonly string[]; keptOff: ReadonlySet<string>; onPick: (id: string) => void }) {
  const listed = useApp((s) => s.workspace?.projects) ?? [];
  const nameOf = useProjectNames();
  const chosen = projects === 'all' ? [''] : projects;
  // One another computer has and this one does not list yet stays among the choices, so it can be taken off.
  const unlisted = projects === 'all' ? [] : projects.filter((id) => !listed.some((p) => p.id === id));
  return (
    <ProjectChoicePicker id="mcp-applies-to" label="Applies to" dialogLabel="Choose projects" value="" selectedValues={chosen} onSelect={onPick}
      selectedLabel={scopeText({ everyProject: projects === 'all', projects: projects === 'all' ? [] : [...projects] }, nameOf)}
      choices={[{ value: '', label: 'All projects' },
        ...listed.map((p) => ({ value: p.id, label: p.name, folders: p.folders, detail: keptOff.has(p.id) ? <small>Off Kestrel Connect. The server stays on this computer.</small> : undefined })),
        ...unlisted.map((id) => ({ value: id, label: nameOf(id) }))]} />
  );
}

interface FieldsProps {
  draft: Draft;
  onChange: (next: Draft) => void;
  fresh?: boolean;
  list: McpAccountList;
  /** What its variables or headers are drawn from beside the draft. */
  values: Omit<ValuesProps, 'rows' | 'onChange' | 'header'>;
  /** What it is saved as, to say what a change of kind does. */
  storedKind?: McpKind;
  appliesTo: ReactNode;
}

export function ServerFields({ draft, onChange, fresh = false, list, values, storedKind, appliesTo }: FieldsProps) {
  const command = draft.kind === 'stdio';
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const here = list.computers.find((c) => c.here)!.name;
  return (
    <>
      {fresh && <SettingRow label="Name" htmlFor="mcp-name"><input id="mcp-name" className="form-control" spellCheck={false} placeholder="documentation" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></SettingRow>}
      <SettingRow label="Applies to" htmlFor="mcp-applies-to">{appliesTo}</SettingRow>
      <SettingRow label="Kind">
        <div className="settings-choices inline mcp-kind" role="radiogroup" aria-label="Kind">
          {KINDS.map((kind) => (
            <label key={kind} className="settings-choice"><input type="radio" name="mcp-kind" checked={draft.kind === kind} onChange={() => set({ kind })} />{KIND_LABEL[kind]}</label>
          ))}
        </div>
        {draft.kind === 'sse' && <small className="mcp-note">Codex speaks only streamable HTTP, so its sessions do not get this server. Claude and OpenCode sessions do.</small>}
        {command && storedKind !== undefined && storedKind !== 'stdio' && list.computers.length > 1 && <small className="mcp-note">A command starts on {here} only. Choose other computers after saving.</small>}
      </SettingRow>
      {command ? <>
        <SettingRow label="Command" htmlFor="mcp-command">
          <input id="mcp-command" className="form-control" spellCheck={false} placeholder="npx" value={draft.command} onChange={(e) => set({ command: e.target.value })} />
          <small className="mcp-note">Runs as you, outside the session's sandbox.</small>
        </SettingRow>
        <SettingRow label="Arguments" htmlFor="mcp-args">
          <textarea id="mcp-args" className="form-control project-script" rows={Math.min(8, Math.max(2, draft.args.split('\n').length))} spellCheck={false} placeholder={'-y\n@example/notes-mcp'} value={draft.args} onChange={(e) => set({ args: e.target.value })} />
          <small className="mcp-note">One argument per line.</small>
        </SettingRow>
      </> : (
        <SettingRow label="Address" htmlFor="mcp-url"><input id="mcp-url" className="form-control" spellCheck={false} placeholder="https://example.com/mcp" value={draft.url} onChange={(e) => set({ url: e.target.value })} /></SettingRow>
      )}
      <ServerValues {...values} rows={draft.values} onChange={(rows) => set({ values: rows })} header={!command} />
    </>
  );
}
