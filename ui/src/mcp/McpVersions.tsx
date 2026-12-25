// Computers whose copies of one server differ (docs/designs/mcp-servers.md, section 18): what differs, any number of
// copies, and the user's choice: one for every computer that had any, or each kept under a name of its own. Until then
// each computer uses its own as before. A secret is only ever said to be typed or in Vault.
import { useState } from 'react';
import { KIND_LABEL, type McpAccountList, type McpAccountServer } from '@kestrel/agent-contract/connect';
import { SettingRow } from '../components/SettingRow.tsx';
import { PageHeader } from '../pages/PageHeader.tsx';
import { openView } from '../route.ts';
import { act, call } from '../store.ts';
import { toasts } from '../toasts.ts';
import { availableName } from './bulk.ts';
import { hasTypedSecret, joined, namesProblem, scopeText, versionComputers, versionLines, versionsHelp, versionsQuestion } from './rules.ts';
import { refreshMcp, serverPath, useProjectNames, useVaultSecrets } from './useMcp.ts';

const KEEP = 'keep';
const toList = () => openView({ kind: 'settings', section: 'agent-setup' }, false);

/** A free name for each version, the first keeping the one they share. */
function firstNames(server: McpAccountServer, taken: ReadonlySet<string>): Record<string, string> {
  const used = new Set([...taken, server.name]);
  return Object.fromEntries(server.versions.map((version, i) => {
    const name = i === 0 ? server.name : availableName(server.name, used);
    used.add(name);
    return [version.id, name];
  }));
}

export function McpVersions({ list, server }: { list: McpAccountList; server: McpAccountServer }) {
  const nameOf = useProjectNames();
  const { lookup } = useVaultSecrets();
  const { versions, differs } = server;
  const taken = new Set(list.servers.filter((s) => s !== server).map((s) => s.name));
  const [choice, setChoice] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>(() => firstNames(server, taken));
  const [busy, setBusy] = useState(false);
  const both = versions.length === 2;
  const chosen = versions.find((v) => v.id === choice) ?? null;
  const kept = versions.map((v) => (names[v.id] ?? server.name).trim());
  const problem = choice === KEEP ? namesProblem(kept, taken) : null;
  const running = list.computers.filter((c) => versions.some((v) => v.runsOn.includes(c.id)));
  const others = chosen ? running.filter((c) => !chosen.runsOn.includes(c.id)).map((c) => c.name) : [];
  const first = versions[0]!;

  const apply = async () => {
    if (busy || (!chosen && choice !== KEEP) || problem) return;
    setBusy(true);
    try {
      const body = chosen ? { use: chosen.id } : { names: Object.fromEntries(versions.map((v, i) => [v.id, kept[i]!])) };
      const done = await act(async () => { await call(`${serverPath(server.id)}/resolve`, { method: 'POST', body: JSON.stringify(body) }); return true; });
      await refreshMcp();
      if (!done) return;
      toasts.show(chosen ? `${joined(running.map((c) => c.name)) || 'Your computers'} now use${running.length === 1 ? 's' : ''} the same ${server.name}.` : `Kept ${joined(kept)}.`);
      if (!chosen) toList();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={server.name} line={`${[...new Set(versions.map((v) => KIND_LABEL[v.server.kind]))].join(' or ')} · ${differs.includes('projects') ? 'Projects differ' : scopeText(first, nameOf)}`} />
      <section className="settings-section wide mcp-versions">
        <h2>{versionsQuestion(server.name, differs)}</h2>
        <p className="settings-help">{versionsHelp(differs, versions.length)}</p>
        <div role="radiogroup" aria-label={versionsQuestion(server.name, differs)}>
          {versions.map((version) => (
            <SettingRow key={version.id} label={versionComputers(version, list.computers)}>
              <label className="settings-choice">
                <input type="radio" name="mcp-version" checked={choice === version.id} onChange={() => setChoice(version.id)} />
                <span className="mcp-version-lines">{versionLines(version, differs, nameOf, lookup).map(({ label, text }) => (
                  <span key={label}>{differs.length > 1 && <small>{label}</small>}<span>{text}</span></span>
                ))}</span>
              </label>
            </SettingRow>
          ))}
          <SettingRow label={both ? 'Keep both' : 'Keep all'}>
            <label className="settings-choice">
              <input type="radio" name="mcp-version" checked={choice === KEEP} onChange={() => setChoice(KEEP)} />
              Give each its own name
            </label>
            {choice === KEEP && versions.map((version) => (
              <label key={version.id} className="mcp-version-name">
                <small>{versionComputers(version, list.computers)}</small>
                <input className="form-control" spellCheck={false} value={names[version.id] ?? ''} onChange={(e) => setNames({ ...names, [version.id]: e.target.value })} />
              </label>
            ))}
          </SettingRow>
        </div>
        {problem ? <span className="delegation-limit-problem" role="alert">{problem}</span> : (
          <p className="settings-help">
            {choice === KEEP ? 'Each server stays on its current computers.'
              : !chosen ? `Choose one for ${both ? 'both' : 'all of them'} or keep ${both ? 'two' : ''} separate servers.`.replace('  ', ' ')
              : `${others.length ? `${joined(others)} will use ${differs.length === 1 && differs[0] !== 'variables' && differs[0] !== 'headers' ? versionLines(chosen, differs, nameOf, lookup)[0]!.text : 'this version'} in new sessions.` : 'New sessions use this version.'}${hasTypedSecret(chosen) ? ' A secret typed on one computer stays there. The others say what they need.' : ''}`}
          </p>
        )}
        <div className="mcp-version-actions">
          <button type="button" className="secondary-button small" onClick={toList}>Decide later</button>
          <button type="button" className="primary-button small" disabled={busy || choice === null || problem !== null} onClick={() => void apply()}>
            {choice === KEEP ? (both ? 'Keep both' : 'Keep all') : running.length === 2 ? 'Use on both computers' : running.length > 2 ? `Use on all ${running.length} computers` : 'Use this version'}
          </button>
        </div>
      </section>
    </>
  );
}
