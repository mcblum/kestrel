// A factory's card templates (docs/designs/factory-cards.md, "A factory's library"), on its Workflows page: each with what
// fills it, what it shows, and the workflows that name it, marked where a workflow still holds an older copy (saving that
// workflow again takes the library's). Read only: templates are added and changed by a factory draft (Change factory) or
// the factory's cards route, never typed here.
import { ChevronDown, ChevronRight, LayoutTemplate } from 'lucide-react';
import type { FactorySummary } from '@kestrel/server/factories';
import type { CardTemplateListing } from '@kestrel/agent-contract/shared/factory-card-library';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { useWorkflows } from './workflowsData.ts';
import { Section, To } from './Floor.tsx';
import { useRemembered } from './remembered.ts';
import '../styles/factory-card-view.css';

const asCards = (raw: unknown): Sourced<CardTemplateListing[]> => ready(((raw as { cards?: CardTemplateListing[] }).cards ?? []));

function Template({ factory, card }: { factory: string; card: CardTemplateListing }) {
  const [open, setOpen] = useRemembered(`card-template.${factory}.${card.id}`, '0');
  const t = card.template;
  const slots = Object.entries(t.slots);
  const stale = card.usedBy.filter((u) => !u.current);
  return <div className="card-template">
    <button type="button" className="line" aria-expanded={open === '1'} onClick={() => setOpen(open === '1' ? '0' : '1')}>
      <LayoutTemplate aria-hidden /><b>{t.title}</b><small className="stage-count">{card.id}</small>
      <span className="end">{card.usedBy.length === 0 ? 'Not used' : `${card.usedBy.length} workflow${card.usedBy.length === 1 ? '' : 's'}`}{stale.length > 0 ? ` · ${stale.length} older` : ''}</span>
      {open === '1' ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
    </button>
    {open === '1' && <div className="card-template-body">
      {t.summary && <p className="note">{t.summary}</p>}
      <table className="fc-table">
        <thead><tr><th scope="col">Slot</th><th scope="col">Kind</th><th scope="col">Label</th><th scope="col">Required</th></tr></thead>
        <tbody>{slots.map(([id, s]) => <tr key={id}><td><code>{id}</code></td><td>{s.kind}{id === t.plan ? ' · plan' : id === t.expires ? ' · expires' : ''}</td><td>{s.label}</td><td>{s.required ? 'Yes' : 'No'}</td></tr>)}</tbody>
      </table>
      <p className="note">Shows {t.blocks.map((b) => (b.from ? `${b.type} of ${t.slots[b.from]?.label ?? b.from}` : b.type)).join(', ')}.</p>
      {card.usedBy.length > 0 && <ul className="card-template-uses">
        {card.usedBy.map((u) => <li key={u.workflow}><To view={{ kind: 'factories', workflow: u.workflow }}>{u.name}</To>{!u.current && <small> holds an older copy; saving it again takes this one</small>}</li>)}
      </ul>}
    </div>}
  </div>;
}

/** The library, asked again whenever a template or a workflow of the factory changes. */
export function FactoryCardTemplates({ f }: { f: FactorySummary }) {
  const workflows = useWorkflows();
  const versions = workflows.filter((w) => w.factory === f.id).map((w) => `${w.id}:${w.version}`).join(',');
  const key = `${f.cards?.key ?? ''}|${versions}`;
  const held = useResource(f.builtIn ? null : `/api/factories/${encodeURIComponent(f.id)}/cards`, asCards, key, undefined, true).value;
  if (f.builtIn) return null;
  const cards = held.state === 'ready' ? held.value : [];
  return <Section title="Card templates" count={f.cards?.count ?? cards.length}>
    {held.state === 'loading' && cards.length === 0 && <p className="note">Loading…</p>}
    {held.state === 'ready' && cards.length === 0 && <p className="note">No card templates yet. A workflow’s report and decision cards are drawn from templates; Change factory adds them.</p>}
    {cards.map((c) => <Template key={c.id} factory={f.id} card={c} />)}
  </Section>;
}
