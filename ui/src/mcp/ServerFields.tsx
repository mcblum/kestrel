// What a server is: its kind, command or address, and its variables or headers (ServerValues.tsx).
import { KIND_LABEL, pathsInOtherHomes, type ComputerHome, type McpAccountList, type McpKind } from '@kestrel/agent-contract/connect';
import { TriangleAlert } from 'lucide-react';
import { SettingRow } from '../components/SettingRow.tsx';
import type { Draft } from './draft.ts';
import { homeWarning } from './homes.ts';
import { KINDS } from './rules.ts';
import { ServerValues, type ValuesProps } from './ServerValues.tsx';

interface FieldsProps {
  draft: Draft;
  onChange: (next: Draft) => void;
  fresh?: boolean;
  list: McpAccountList;
  /** What its variables or headers are drawn from beside the draft. */
  values: Omit<ValuesProps, 'rows' | 'onChange' | 'header'>;
  /** Every computer's user folder, as far as it is known. */
  homes: readonly ComputerHome[];
  /** What it is saved as, to say what a change of kind does. */
  storedKind?: McpKind;
}

export function ServerFields({ draft, onChange, fresh = false, list, values, homes, storedKind }: FieldsProps) {
  const command = draft.kind === 'stdio';
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const here = list.computers.find((c) => c.here)!.name;
  // What is typed, on the computers chosen now: it changes with both, and never keeps a Save back.
  const elsewhere = pathsInOtherHomes({ kind: draft.kind, command: draft.command, args: draft.args.split('\n') }, values.hosts.map((h) => h.id), homes);
  return (
    <>
      {fresh && <SettingRow label="Name" htmlFor="mcp-name"><input id="mcp-name" className="form-control" spellCheck={false} placeholder="documentation" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></SettingRow>}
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
          <HomeNotice said={homeWarning(elsewhere, 'command', list.computers)} />
        </SettingRow>
        <SettingRow label="Arguments" htmlFor="mcp-args">
          <textarea id="mcp-args" className="form-control project-script" rows={Math.min(8, Math.max(2, draft.args.split('\n').length))} spellCheck={false} placeholder={'-y\n@example/notes-mcp'} value={draft.args} onChange={(e) => set({ args: e.target.value })} />
          <small className="mcp-note">One argument per line.</small>
          <HomeNotice said={homeWarning(elsewhere, 'argument', list.computers)} />
        </SettingRow>
      </> : (
        <SettingRow label="Address" htmlFor="mcp-url"><input id="mcp-url" className="form-control" spellCheck={false} placeholder="https://example.com/mcp" value={draft.url} onChange={(e) => set({ url: e.target.value })} /></SettingRow>
      )}
      <ServerValues {...values} rows={draft.values} onChange={(rows) => set({ values: rows })} header={!command} />
    </>
  );
}

function HomeNotice({ said }: { said: ReturnType<typeof homeWarning> }) {
  if (!said) return null;
  return <div className="computer-notice warn mcp-home-notice" role="status"><TriangleAlert aria-hidden /><div><strong>{said.title}</strong><p>{said.text}</p></div></div>;
}
