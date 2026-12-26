// Servers set up in other apps (Claude Code, Codex, a project's .mcp.json, …) on every computer of the account, one row
// for each server however many files have it (found-groups.ts; drawn in design/mcp-copies): brought into Kestrel, settled
// against the server Kestrel has, or used as they are.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { foundGroups, KIND_LABEL, type McpAccountList, type McpFoundCopy } from '@kestrel/agent-contract/connect';
import { Listing } from '../components/Listing.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { SettingHeading } from '../components/SettingHelp.tsx';
import { call, messageFor } from '../store.ts';
import { runMcpRows } from './bulk.ts';
import { CopyReview, ExistingReview } from './CopyReview.tsx';
import { actionLabel, chooseText, foundCell, foundRows, matchesFound, planOf, receiptOf, type FoundRow, type Receipt, type RowPlan, type Settled } from './found-groups.ts';
import { foundNotes } from './rules.ts';
import { foundPath, refreshFound, refreshMcp, serverPath, useMcpFound, useProjectNames } from './useMcp.ts';
import { Warning } from './Warning.tsx';

type Answer = Partial<Omit<Settled, 'covered'>> & { id?: string; pin?: string; covered?: unknown[] };
const post = (path: string, body: object) => call<Answer>(path, { method: 'POST', body: JSON.stringify(body) });

/** One row settled, in as many calls as its copies take. What was done before one of them failed stays done, and is said. */
async function settle(row: FoundRow, plan: RowPlan): Promise<Settled> {
  const done: Settled = { name: row.server?.name ?? row.group.name, covered: 0, left: [], missing: [] };
  const add = (answer: Answer): void => {
    done.covered += answer.covered?.length ?? 0;
    done.left.push(...(answer.left ?? []));
    done.missing.push(...(answer.missing ?? []));
  };
  let { server } = plan;
  // Each call names the server as it was shown, or as it was just made: one changed since is refused, not settled for.
  const cover = (part: RowPlan['parts'][number]) => post(`${serverPath(server!.id)}/cover`, { pin: server!.pin, ...part });
  const [first, ...rest] = plan.parts;
  if (plan.bring) {
    const { computer, ...copy } = plan.bring;
    const brought = await post(`${foundPath(computer)}/bring`, { ...copy, ...(first ? { covers: first.copies, run: first.run } : {}) });
    done.name = brought.name ?? done.name;
    server = brought.id === undefined || brought.pin === undefined ? null : { id: brought.id, pin: brought.pin };
    add(brought);
  } else if (first) add(await cover(first));
  for (const part of rest) {
    try { add(await cover(part)); }
    catch (error) { done.left.push(...part.copies.map(({ computer, key }) => ({ computer, key, reason: messageFor(error) }))); }
  }
  return done;
}

export function FoundServers({ list }: { list: McpAccountList }) {
  const { computers } = list;
  const ids = useMemo(() => computers.map((c) => c.id), [computers]);
  const answers = useMcpFound(ids);
  const nameOf = useProjectNames();
  const [choices, setChoices] = useState<ReadonlyMap<string, string>>(new Map());
  const [runs, setRuns] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  /** Being settled: gone from the list at once, and back with the reason when it could not be. */
  const [going, setGoing] = useState<ReadonlySet<string>>(new Set());
  const [receipts, setReceipts] = useState<readonly Receipt[]>([]);
  const busy = going.size > 0;

  const groups = useMemo(() => foundGroups(computers.flatMap(({ id }) => {
    const there = answers.get(id);
    return there?.state === 'ready' ? [{ computer: id, servers: there.servers }] : [];
  })), [computers, answers]);
  const rows = useMemo(() => foundRows(groups, choices, list).filter((r) => !going.has(r.group.id)), [groups, choices, list, going]);
  const shown = useMemo(() => rows.filter((r) => matchesFound(r, query, computers)), [rows, query, computers]);
  const selection = useListingSelection(useMemo(() => shown.filter((r) => r.state !== 'blocked').map((r) => r.key), [shown]));
  const picked = shown.filter((r) => selection.selected.includes(r.key));
  const doable = picked.filter((r) => r.state === 'ready' || r.state === 'existing');
  const warning = chooseText(picked);
  // What a copy differs in was said of the server as it was: asked again once Kestrel has another.
  const pins = JSON.stringify(list.servers.flatMap((s) => s.versions.map((v) => v.pin)));
  const compared = useRef(pins);
  useEffect(() => {
    if (compared.current === pins) return;
    compared.current = pins;
    void refreshFound(ids);
  }, [pins, ids]);
  const waiting = computers.some((c) => !answers.has(c.id));
  const notes = foundNotes(computers, answers);
  const usable = (on: boolean) => picked.flatMap((r) => r.copies).filter(({ found }) => found.used === !on);
  const hasExisting = shown.some((r) => r.state === 'existing');

  const show = (which: readonly string[], on: boolean) => setOpen((was) => new Set(on ? [...was, ...which] : [...was].filter((id) => !which.includes(id))));

  async function bring() {
    if (busy || !doable.length) return;
    setGoing(new Set(doable.map((r) => r.group.id)));
    setReceipts([]);
    const said: Receipt[] = [];
    try {
      const failures = await runMcpRows(doable, async (row) => {
        const plan = planOf(row, runs, computers)!;
        said.push(receiptOf(row, plan, await settle(row, plan), computers));
      });
      await Promise.all([refreshFound([...new Set(doable.flatMap((r) => r.copies.map((c) => c.computer)))]), refreshMcp()]);
      said.push(...failures.map(({ row, error }): Receipt => ({ title: `${row.group.name} is not in Kestrel yet`, detail: messageFor(error), warn: true })));
    } finally {
      setReceipts(said);
      setGoing(new Set());
    }
  }

  async function use(copies: readonly McpFoundCopy[], on: boolean) {
    if (busy || !copies.length) return;
    setReceipts([]);
    const failures = await runMcpRows(copies, async ({ computer, found }) => void (await call(`${foundPath(computer)}/use`, { method: 'POST', body: JSON.stringify({ name: found.name, on }) })));
    await refreshFound([...new Set(copies.map((c) => c.computer))]);
    const done = copies.length - failures.length;
    setReceipts([
      ...(done ? [{ title: `${on ? 'Used in sessions as configured' : 'No longer used in sessions'} · ${done} ${done === 1 ? 'copy' : 'copies'}`, detail: 'Other apps’ files are unchanged.', warn: false }] : []),
      ...failures.map(({ row, error }): Receipt => ({ title: `${row.found.name} on ${computers.find((c) => c.id === row.computer)?.name ?? 'a computer'}`, detail: messageFor(error), warn: true })),
    ]);
  }

  const pickedIds = picked.map((r) => r.group.id);
  return (
    <section className="settings-section wide mcp-found">
      <SettingHeading title="Found in other apps" help={<p className="settings-help">Servers set up in Claude Code, Claude Desktop, Codex, OpenCode or a project's .mcp.json. One brought in runs where its copy was found, in the projects it was for. Choose other computers on its page. Using one as configured gives it to that computer's sessions without bringing it in.</p>} />
      <p className="settings-help">{hasExisting && shown.every((r) => r.state === 'existing') ? 'Keep the existing Kestrel server and stop offering these copies. Other apps’ files stay unchanged.' : 'Bring in one definition per server. The original files stay unchanged.'}</p>
      {receipts.map((r) => (
        <div key={r.title} className={`computer-notice${r.warn ? ' warn' : ''}`} role="status"><div><strong>{r.title}</strong><p>{r.detail}</p></div></div>
      ))}
      {(rows.length > 0 || query !== '') && <>
        <ListingControls selection={selection} label="Select all found servers" search={{ value: query, onChange: setQuery, label: 'Search found servers' }}>
          <ListingActionButton label={actionLabel(picked, runs, computers)} disabled={busy || !doable.length} onClick={() => void bring()} menu={{
            label: 'More actions for the selected servers',
            disabled: busy || !picked.length,
            items: [
              { id: 'use', label: 'Use as configured', disabled: !usable(true).length },
              { id: 'stop', label: 'Stop using', disabled: !usable(false).length },
              { id: 'show', label: 'Show copies', disabled: pickedIds.every((id) => open.has(id)) },
              { id: 'hide', label: 'Hide copies', disabled: !pickedIds.some((id) => open.has(id)) },
            ],
            onPick: ({ id }) => { if (id === 'show' || id === 'hide') show(pickedIds, id === 'show'); else void use(usable(id === 'use'), id === 'use'); },
          }} />
        </ListingControls>
        {warning && <p className="mcp-found-warning" role="status"><Warning>{warning}</Warning></p>}
        <Listing className="mcp-import-table mcp-found-table">
          <thead><tr>
            <th scope="col"><span className="visually-hidden">Selected</span></th>
            <th scope="col">Server</th><th scope="col">Found in</th><th scope="col" className="mcp-col-status">{hasExisting ? 'Status' : 'Import'}</th>
          </tr></thead>
          <tbody>{shown.map((row) => {
            const { key, group, state } = row;
            const checked = selection.picked.has(key), isOpen = open.has(group.id);
            const cell = foundCell(row, computers);
            const status = <RowStatus row={row} enable={(runs.get(key) ?? []).map((id) => computers.find((c) => c.id === id)?.name ?? '')} />;
            const panelId = `mcp-copies-${group.id}`;
            return <Fragment key={group.id}>
              <tr className={checked ? 'selected' : undefined} onClick={(event) => { if (state !== 'blocked') rowClick(event, key, { checked, toggle: selection.toggle }); }}>
                <td>{state !== 'blocked' && <ListingCheckbox id={key} label={group.name} checked={checked} toggle={selection.toggle} />}</td>
                <td>
                  <button type="button" className="mcp-copies-toggle" aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined} onClick={() => show([group.id], !isOpen)}>
                    <ChevronRight className="mcp-value-caret" aria-hidden /><span className="mcp-found-name">{group.name}</span>
                  </button>
                  {group.sameName.length > 0 && <small className="mcp-copies-under">{KIND_LABEL[row.copies[0]!.found.kind]} · {row.copies[0]!.found.where}</small>}
                  <span className="mcp-compact-status mcp-copies-under">{status}</span>
                </td>
                <td>{cell.title}<small>{cell.detail}</small></td>
                <td className="mcp-col-status">{status}</td>
              </tr>
              {isOpen && <tr className="mcp-copies" id={panelId}><td colSpan={4}>
                {state === 'existing'
                  ? <ExistingReview row={row} computers={computers} nameOf={nameOf} runs={runs.get(key) ?? []} onRun={(computer, on) => {
                    setRuns((was) => new Map(was).set(key, on ? [...(was.get(key) ?? []), computer] : (was.get(key) ?? []).filter((id) => id !== computer)));
                    if (on && !checked) selection.toggle(key, true, false);
                  }} />
                  : <CopyReview row={row} computers={computers} choice={choices.get(key)} busy={busy} onUse={(copy, on) => void use([copy], on)} onChoose={(option) => {
                    setChoices((was) => new Map(was).set(key, option));
                    if (!checked) selection.toggle(key, true, false);
                  }} />}
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </Listing>
        {!shown.length && <p className="settings-help">No matching servers.</p>}
      </>}
      {waiting ? <p className="settings-help">Looking for servers…</p> : !rows.length && !query && !busy && <p className="settings-help">Nothing to bring in.</p>}
      {notes.map((note) => <p key={note} className="settings-help">{note}</p>)}
      <div className="mcp-table-footer"><button type="button" className="secondary-button small" disabled={busy} onClick={() => void Promise.all([refreshFound(ids), refreshMcp()])}>Rescan</button></div>
    </section>
  );
}

/** The last column, and the line under the name in a narrow pane. */
function RowStatus({ row, enable }: { row: FoundRow; enable: readonly string[] }) {
  if (row.state === 'existing') return <>Already in Kestrel{enable.length > 0 && <small>Enable on {enable.join(', ')}</small>}</>;
  if (row.state === 'choose') return <Warning>Choose a copy</Warning>;
  if (row.state === 'blocked') return <><Warning>Can’t import</Warning><small>{row.options[0]!.blocked!.split('. ')[0]}</small></>;
  return <>Ready</>;
}
