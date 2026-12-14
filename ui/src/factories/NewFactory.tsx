// New factory (design/new-factory; Matt, 2026-12-12: "make it very, very clear that there are two ways to create a
// factory -- create it manually and define the steps OR say what you want it to do and the agent will create it"): two
// equal choices; Build it by hand, where Create factory makes it at once and opens its empty overview; and Describe it to
// an agent (DescribeFactory.tsx). The way chosen is the page's address; what is typed is remembered per account until the
// factory is made.
import { ArrowRight, MessagesSquare, PencilRuler } from 'lucide-react';
import type { NewFactoryWay } from '@kestrel/server/routes';
import { draftIsOpen } from '@kestrel/server/factory-draft';
import { openView } from '../route.ts';
import { createFactory, useFactories } from './factoryData.ts';
import { DescribeFactory } from './DescribeFactory.tsx';
import { useOpenDraft } from './draftsData.ts';
import { Floor, To } from './Floor.tsx';
import { ProjectChecklist, readKeys } from './ProjectChecklist.tsx';
import { useRemembered } from './remembered.ts';
import './new-factory.css';

const DRAFT = 'new-factory';

/** Why the factory cannot be created yet, or null when it can. */
export function draftProblem(name: string, purpose: string, taken: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return 'Name the factory.';
  if (taken.some((t) => t.toLowerCase() === n.toLowerCase())) return `There is a factory called ${n} already.`;
  if (!purpose.trim()) return 'Say what it should cover.';
  return null;
}

function Choice() {
  const open = useOpenDraft(null);
  const option = (Icon: typeof PencilRuler, title: string, line: string, label: string, way: NewFactoryWay) => <article className="nf-way">
    <Icon aria-hidden strokeWidth={1.4} />
    <h2>{title}</h2>
    <p>{line}</p>
    <div><To className="secondary-button" view={{ kind: 'factories', page: 'new', way }}>{label}<ArrowRight aria-hidden /></To></div>
  </article>;
  return <>
    <p className="nf-intro">How would you like to create your factory?</p>
    <div className="nf-ways">
      {option(PencilRuler, 'Build it by hand', 'Name an empty factory and open it right away. Add its agents, workflows and stages yourself.', 'Set up manually', 'manual')}
      {option(MessagesSquare, 'Describe it to an agent', 'Tell an agent what the factory should do. Review its proposed workflows, agents and routing before creating anything.', 'Describe the work', 'describe')}
    </div>
    {open && draftIsOpen(open) && <To className="nf-resume" view={{ kind: 'factories', draft: open.session }}>Return to your draft <ArrowRight aria-hidden /></To>}
  </>;
}

function ByHand() {
  const factories = useFactories();
  const [name, setName] = useRemembered(`${DRAFT}.name`, '');
  const [purpose, setPurpose] = useRemembered(`${DRAFT}.purpose`, '');
  const [picked, setPicked] = useRemembered(`${DRAFT}.projects`, '[]');
  const projects = readKeys(picked);
  const problem = draftProblem(name, purpose, factories.map((f) => f.name));
  const create = async () => {
    const made = await createFactory({ name: name.trim(), purpose: purpose.trim(), projects });
    if (!made) return;
    setName('');
    setPurpose('');
    setPicked('[]');
    openView({ kind: 'factories', factory: made.id });
  };
  return <div className="nf-sheet">
    <To className="nf-back" view={{ kind: 'factories', page: 'new' }}>‹ Choose another way</To>
    <label>Factory name<input value={name} placeholder="e.g. Notes bug desk" onChange={(e) => setName(e.target.value)} /></label>
    <label>What does it cover?<textarea rows={3} value={purpose} placeholder="Which work belongs in this factory?" onChange={(e) => setPurpose(e.target.value)} /></label>
    <fieldset>
      <legend>Projects</legend>
      <ProjectChecklist factory={null} picked={projects} pick={(next) => setPicked(JSON.stringify(next))} />
    </fieldset>
    <p>Create the factory now, then add agents, workflows, foreman instructions and inputs from its pages.</p>
    <button type="button" className="primary-button" disabled={problem !== null} title={problem ?? undefined} onClick={() => void create()}>Create factory</button>
  </div>;
}

const TITLES: Record<NewFactoryWay | 'choice', string> = { choice: 'New factory', manual: 'Create a factory by hand', describe: 'Describe your factory' };

export function NewFactory({ way }: { way?: NewFactoryWay }) {
  const title = TITLES[way ?? 'choice'];
  return <Floor factory={null} crumb="New factory" eyebrow={way ? 'New factory' : 'Factories'} title={title}>
    <div className="nf">
      {way === 'manual' ? <ByHand /> : way === 'describe' ? <DescribeFactory f={null} /> : <Choice />}
    </div>
  </Floor>;
}
