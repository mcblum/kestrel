// Servers set up in other apps (Claude Code, Codex, a project's .mcp.json, …) on every computer of the account, each
// row naming its computer: bring them into Kestrel, or let that computer's sessions use them as they are.
import { useMemo, useState } from 'react';
import { KIND_LABEL, type McpComputer, type McpAccountList, type McpFoundServer, type McpServerInfo } from '@kestrel/agent-contract/connect';
import { Listing } from '../components/Listing.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { SettingHeading } from '../components/SettingHelp.tsx';
import { call, messageFor } from '../store.ts';
import { runMcpRows } from './bulk.ts';
import { foundNotes, foundUse } from './rules.ts';
import { foundPath, refreshFound, refreshMcp, useMcpFound } from './useMcp.ts';

const SOURCE: Record<McpServerInfo['scope'], string> = { user: 'Claude Code', local: 'Claude Code', project: '.mcp.json', desktop: 'Claude Desktop', opencode: 'OpenCode', codex: 'Codex', kestrel: 'Kestrel' };

const asIs = (n: number): string => `${n} as ${n === 1 ? 'it is' : 'they are'}`;

interface Row { id: string; computer: McpComputer; found: McpFoundServer }

export function FoundServers({ list }: { list: McpAccountList }) {
  const { computers } = list;
  const ids = useMemo(() => computers.map((c) => c.id), [computers]);
  const answers = useMcpFound(ids);
  const rows = useMemo(() => computers.flatMap((computer): Row[] => {
    const there = answers.get(computer.id);
    return there?.state === 'ready' ? there.servers.map((found) => ({ id: `${computer.id}|${found.key}`, computer, found })) : [];
  }), [computers, answers]);
  const selection = useListingSelection(useMemo(() => rows.map((r) => r.id), [rows]));
  const picked = rows.filter((r) => selection.picked.has(r.id));
  const usable = (on: boolean) => picked.filter(({ found }) => found.used === !on);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string[]>([]);
  const waiting = computers.some((c) => !answers.has(c.id));
  const notes = foundNotes(computers, answers);

  async function run(chosen: readonly Row[], what: 'bring' | 'use', body: (row: Row) => object, done: string) {
    if (busy || !chosen.length) return;
    setBusy(true);
    setFeedback([]);
    try {
      const failures = await runMcpRows(chosen, (row) => call(`${foundPath(row.computer.id)}/${what}`, { method: 'POST', body: JSON.stringify(body(row)) }));
      await Promise.all([refreshFound([...new Set(chosen.map((r) => r.computer.id))]), what === 'bring' ? refreshMcp() : undefined]);
      setFeedback([`${done} ${chosen.length - failures.length} of ${chosen.length}.`, ...failures.map(({ row, error }) => `${row.found.name} on ${row.computer.name}: ${messageFor(error)}`)]);
    } finally {
      setBusy(false);
    }
  }
  const use = (on: boolean) => void run(usable(on), 'use', ({ found }) => ({ name: found.name, on }), on ? 'Now used in sessions:' : 'No longer used in sessions:');

  return (
    <section className="settings-section wide">
      <SettingHeading title="Found in other apps" help={<p className="settings-help">Servers set up in Claude Code, Claude Desktop, Codex, OpenCode or a project's .mcp.json. Bringing one into Kestrel leaves the original as it is and starts it on the computer it was found on. Choose other computers on its page. Using one as it is gives it to that computer's sessions without bringing it in.</p>} />
      {rows.length > 0 && <>
        <ListingControls selection={selection} label="Select all found servers">
          <ListingActionButton label={`Bring ${picked.length} into Kestrel`} disabled={busy || !picked.length} onClick={() => void run(picked, 'bring', ({ found }) => ({ key: found.key }), 'Brought into Kestrel:')} menu={{
            label: 'More actions for the selected servers',
            disabled: busy || !picked.length,
            items: [
              { id: 'use', label: `Use ${asIs(usable(true).length)}`, disabled: !usable(true).length },
              { id: 'stop', label: `Stop using ${asIs(usable(false).length)}`, disabled: !usable(false).length },
            ],
            onPick: (item) => use(item.id === 'use'),
          }} />
        </ListingControls>
        <Listing className="mcp-import-table mcp-found-table">
          <thead><tr>
            <th scope="col"><span className="visually-hidden">Selected</span></th>
            <th scope="col">Server</th><th scope="col">Found in</th><th scope="col">Computer</th>
          </tr></thead>
          <tbody>{rows.map(({ id, computer, found }) => {
            const checked = selection.picked.has(id);
            const used = foundUse(found);
            return <tr key={id} className={checked ? 'selected' : undefined} onClick={(event) => rowClick(event, id, { checked, toggle: selection.toggle })}>
              <td><ListingCheckbox id={id} label={`${found.name} from ${SOURCE[found.scope]}${found.folder ? ` in ${found.folder}` : ''} on ${computer.name}`} checked={checked} toggle={selection.toggle} /></td>
              <td><span className="mcp-found-name">{found.name}</span><small>{KIND_LABEL[found.kind]} · {found.where}</small></td>
              <td>{SOURCE[found.scope]}{found.folder && <small>{found.folder}</small>}</td>
              <td>{computer.name}{used && <small>{used}</small>}</td>
            </tr>;
          })}</tbody>
        </Listing>
      </>}
      {waiting ? <p className="settings-help">Looking for servers…</p> : !rows.length && <p className="settings-help">Nothing to bring in.</p>}
      {notes.map((note) => <p key={note} className="settings-help">{note}</p>)}
      {feedback.length > 0 && <ul className="settings-help" role="status">{feedback.map((line) => <li key={line}>{line}</li>)}</ul>}
      <div className="mcp-table-footer"><button type="button" className="secondary-button small" disabled={busy} onClick={() => void refreshFound(ids)}>Rescan</button></div>
    </section>
  );
}
