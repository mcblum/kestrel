// Which computers run a server, and how it stands on each: from checks on that computer, whichever one this window is
// on. The one button of a row is what would help there: Test, Share secret, Run setup or the value to give.
import { useEffect, useRef, useState } from 'react';
import { Check, Laptop, Server, TriangleAlert } from 'lucide-react';
import type { McpAccountList, McpComputer } from '@kestrel/agent-contract/connect';
import { SettingRow } from '../components/SettingRow.tsx';
import { useSettingsComputers } from '../settingsComputer.ts';
import { act, call } from '../store.ts';
import { filesNote, statusWords, type StatusAbout, type StatusAction, type StatusesByComputer, type StatusWords, type VaultLookup } from './rules.ts';
import { refreshStatus, serverPath } from './useMcp.ts';

export type Chosen = 'all' | readonly string[];
type Tools = { name: string; description?: string }[];
type Answer = { ok: true; tools: Tools; hidden?: number } | { ok: false; error: string };

const ACTION: Record<StatusAction, string> = { test: 'Test', share: 'Share secret', setup: 'Run setup', vault: 'Choose Vault secret', enter: 'Enter value' };
const NO_STATUS: StatusesByComputer = new Map();
const noVault: VaultLookup = () => undefined;

interface Props {
  list: McpAccountList;
  chosen: Chosen;
  /** It is for all computers, though `chosen` leaves some out: ones added later run it. */
  later?: boolean;
  onChoose: (next: Chosen) => void;
  name: string;
  /** The saved server's id; absent for one being added. */
  id?: string;
  /** Something typed is not saved yet: how the saved server stands is still said, and nothing is offered for it. */
  waiting: boolean;
  /** What the statuses are said about; absent for a server being added. */
  about?: StatusAbout;
  statuses?: StatusesByComputer;
  vault?: VaultLookup;
  /** Why it stays on this computer, or null. */
  stays: string | null;
  /** Leads to a variable, and to this computer's value of it. */
  onValue?: (key: string, computer: McpComputer) => void;
  onShare?: (computer: McpComputer) => Promise<void>;
}

export function ServerComputers({ list, chosen, later = false, onChoose, name, id, waiting, about, statuses = NO_STATUS, vault = noVault, stays, onValue, onShare }: Props) {
  const kinds = useSettingsComputers().list;
  const me = list.computers.find((c) => c.here)!;
  const several = list.computers.length > 1;
  const isOn = (computer: McpComputer) => chosen === 'all' || chosen.includes(computer.id);
  /** The computer an action is under way on. */
  const [busy, setBusy] = useState<Partial<Record<string, StatusAction>>>({});
  const [result, setResult] = useState<{ computer: McpComputer; answer: Answer } | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => void (live.current = false); }, []);

  const run = async (computer: McpComputer, action: StatusAction) => {
    if (action === 'vault' || action === 'enter') {
      const status = statuses.get(computer.id)?.[name];
      const key = status?.state === 'needs-secret' ? status.values[0] : status?.state === 'needs-vault' ? status.values[0]?.key : undefined;
      if (key !== undefined) onValue?.(key, computer);
      return;
    }
    setBusy((b) => ({ ...b, [computer.id]: action }));
    try {
      if (action === 'share') await onShare?.(computer);
      if (action === 'setup') await act(() => call(`${serverPath(id!)}/setup`, { method: 'POST', body: JSON.stringify({ computer: computer.id }) }));
      if (action === 'test') {
        const answer = await act(() => call<Answer>(`${serverPath(id!)}/test`, { method: 'POST', body: JSON.stringify({ computer: computer.id }) }));
        if (live.current) setResult(answer ? { computer, answer } : null);
      }
      await refreshStatus(computer.id);
    } finally {
      if (live.current) setBusy((b) => ({ ...b, [computer.id]: undefined }));
    }
  };

  const toggle = (computer: McpComputer) => {
    const now = chosen === 'all' ? list.computers.map((c) => c.id) : chosen;
    const next = now.includes(computer.id) ? now.filter((c) => c !== computer.id) : [...now, computer.id];
    // The last one left out of a server for all computers is put back: it is for all of them again.
    onChoose(later && list.computers.every((c) => next.includes(c.id)) ? 'all' : next);
  };
  // One that stays here has nothing to choose, except to run here again when it is off.
  const rows = stays !== null ? [me] : list.computers;
  const switches = stays !== null ? !isOn(me) : several && chosen !== 'all';
  const note = id ? filesNote(rows.filter(isOn).map((c) => statuses.get(c.id)?.[name])) : null;
  return (
    <>
      {stays !== null ? <p className="settings-help">{stays}</p> : several && (
        <SettingRow label="Run on" htmlFor="mcp-run-on">
          <select id="mcp-run-on" className="form-control" value={chosen === 'all' ? 'all' : 'some'} onChange={(e) => onChoose(e.target.value === 'all' ? 'all' : list.computers.map((c) => c.id).filter((c) => chosen === 'all' || chosen.includes(c)))}>
            <option value="all">All computers</option>
            <option value="some">Selected computers</option>
          </select>
          {(chosen === 'all' || later) && <small className="mcp-note">Includes computers added later.</small>}
        </SettingRow>
      )}
      <div className="mcp-machines">
        {rows.map((computer) => {
          const Icon = kinds.find((c) => c.id === computer.id)?.kind === 'node' ? Server : Laptop;
          const on = isOn(computer);
          const doing = busy[computer.id];
          const said: StatusWords = !on ? { tone: 'quiet', text: 'Off', action: null }
            : !id ? { tone: 'quiet', text: 'Test after saving', action: null }
            : statusWords(statuses.get(computer.id)?.[name], computer, vault, about);
          const label = <>
            <Icon aria-hidden />
            <span className="mcp-machine-name">{computer.name}</span>
            {computer.here && several && <small>Here</small>}
          </>;
          return (
            <div key={computer.id} className="mcp-machine" role="group" aria-label={computer.name}>
              {switches ? <label className="tag-rule-switch"><input type="checkbox" role="switch" checked={on} onChange={() => toggle(computer)} />{label}</label> : <span className="mcp-machine-label">{label}</span>}
              <span className={`mcp-machine-status ${said.tone}`} role="status">
                {!doing && said.tone === 'ready' && <Check aria-hidden />}
                {!doing && said.tone === 'warn' && <TriangleAlert aria-hidden />}
                <span>{doing === 'test' ? 'Testing…' : doing === 'share' ? 'Sharing…' : doing === 'setup' ? 'Starting setup…' : <>{said.text}{said.detail && <small>{said.detail}</small>}</>}</span>
              </span>
              {said.action && id && !waiting && <button type="button" className="secondary-button small" disabled={doing !== undefined} aria-label={`${ACTION[said.action]} on ${computer.name}`} onClick={() => void run(computer, said.action!)}>{ACTION[said.action]}</button>}
            </div>
          );
        })}
      </div>
      {note && <p className="settings-help">{note}</p>}
      {result && !waiting && <TestResult computer={result.computer} answer={result.answer} />}
    </>
  );
}

function TestResult({ computer, answer }: { computer: McpComputer; answer: Answer }) {
  if (!answer.ok) return <><p className="settings-help">Test failed on {computer.name}.</p><pre className="mcp-test-error" role="alert">{answer.error}</pre></>;
  // What a server on another computer says is not sent over: its count is.
  const count = answer.hidden ?? answer.tools.length;
  return (
    <div className="mcp-test-result" role="status">
      <p className="settings-help">Test passed on {computer.name} with {count} tool{count === 1 ? '' : 's'}{answer.tools.length ? ':' : '.'}</p>
      {answer.tools.length > 0 && <ul className="mcp-tools">
        {answer.tools.map((tool) => <li key={tool.name}><code>{tool.name}</code>{tool.description && <small> {tool.description.split('\n')[0]}</small>}</li>)}
      </ul>}
    </div>
  );
}
