// An agent's Versions tab: any kept version of its instructions, read whole, and an earlier one brought back as a draft
// (saved, it becomes the next version). Each is dated by when it was saved, where the book still says.
import { History } from 'lucide-react';
import type { AgentText } from '@kestrel/agent-contract/shared/account-agents';

const savedOn = (at: number | undefined): string => (at === undefined ? '' : ` · ${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`);

export function AgentVersions({ current, versions, shown, show, restore }: { current: AgentText; versions: readonly AgentText[]; shown: number; show: (version: number) => void; restore: (version: AgentText) => void }) {
  const all = [current, ...versions];
  const selected = all.find((v) => v.version === shown) ?? current;
  return <section>
    <div className="agent-section"><h2><History aria-hidden />Instruction history</h2>
      <select aria-label="Instruction version" value={selected.version} onChange={(e) => show(Number(e.target.value))}>{all.map((v) => <option value={v.version} key={v.version}>Version {v.version}{savedOn(v.at)}{v.version === current.version ? ' · Current' : ''}</option>)}</select></div>
    <div className="instruction-paper">{selected.text ? selected.text.split('\n\n').map((p, i) => <p key={i}>{p}</p>) : <p>No instructions yet.</p>}</div>
    {selected.version !== current.version && <button type="button" className="secondary-button small" onClick={() => restore(selected)}>Restore as draft</button>}
  </section>;
}
