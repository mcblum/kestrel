// A box's settings, open in the box itself: its name, who does it, where, with which agent, its place, and what it waits
// for. Only what applies to who does it is shown, and each choice is saved as it is made.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { AGENT_LABEL, isSelectableAgent, SELECTABLE_AGENTS, type Agent, type PlanDoer, type Project } from '@kestrel/agent-contract/core';
import { BOX_NAME_MAX, computersFor, type BoxSettings as Settings, type LaidBox } from '@kestrel/factories';
import { InboxPick } from '../../components/InboxList.tsx';
import { ComputersControl } from '../../components/controls/ComputerControl.tsx';
import { useModelsOf } from '../../components/controls/useModelChoice.ts';
import { useFactories } from '../../factories/factoryData.ts';
import { useApp } from '../../store.ts';
import { boxPlaces, waitsOf, type Move } from './moves.ts';
import { machineOf, type PlanComputers } from './usePlanComputers.ts';
import type { PlanView } from './usePlan.ts';

const NO_PROJECTS: readonly Project[] = [];
const DOER: Record<PlanDoer, string> = { session: 'A session', factory: 'A factory', you: 'You' };

/** A label over its control. The control is named by the label's words alone, not by its own choices. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="plan-field"><span aria-hidden>{label}</span>{children}</label>;
}

/** Keeps what is typed until it is saved: on Enter, or when the field is left. */
function NameField({ name, save }: { name: string; save: (name: string) => Promise<boolean> }) {
  const [text, setText] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (document.activeElement !== input.current) setText(name); }, [name]);
  const keep = () => {
    const next = text.trim();
    if (!next || next === name) return setText(name);
    void save(next).then((done) => { if (!done) setText(name); });
  };
  return <input ref={input} aria-label="Name" className="form-control" value={text} maxLength={BOX_NAME_MAX} onChange={(e) => setText(e.target.value)} onBlur={keep}
    onKeyDown={(e) => {
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') { e.stopPropagation(); setText(name); }
    }} />;
}

function ModelField({ agent, model, machine, save }: { agent: Agent; model?: string; machine: string | null; save: (model: string | null) => void }) {
  const { models } = useModelsOf(agent, machine ?? undefined);
  return <Field label="Model"><InboxPick label="Model" any="Your Build choice" value={model ?? ''} choices={models.filter((m) => m.id).map((m) => ({ value: m.id, label: m.label }))} onChange={(v) => save(v || null)} /></Field>;
}

export function BoxSettings({ view, box, computers, move, done }: { view: PlanView; box: LaidBox; computers: PlanComputers; move: (to: Move | null) => void; done: () => void }) {
  const id = useId();
  const projects = useApp((s) => s.workspace?.projects) ?? NO_PROJECTS;
  const factories = useFactories().filter((f) => !f.builtIn);
  const set = (change: Settings) => view.act({ do: 'box', box: box.id, set: change });
  const project = projects.find((p) => p.id === box.project);
  const usable = projects.filter((p) => [null, ...computers.all.map((c) => c.id)].some((c) => computers.canTake(p.id, c)));
  const on = computersFor(view.plan, box) ?? computers.runner;
  const places = boxPlaces(view.layout, box);
  const waits = waitsOf(view.layout, box);

  const setDoer = (by: PlanDoer) => void set({ by, ...(by === 'factory' && !box.factory ? { factory: factories[0]?.id ?? null } : {}) });

  return <div className="plan-settings" id={id} role="group" aria-label={`Settings of ${box.name}`} onKeyDown={(e) => { if (e.key === 'Escape') done(); }}>
    <Field label="Name"><NameField name={box.name} save={(name) => set({ name })} /></Field>
    <fieldset disabled={box.locked}>
      <Field label="Who does it"><select aria-label="Who does it" className="form-control" value={box.by} onChange={(e) => setDoer(e.target.value as PlanDoer)}>
        <option value="session">{DOER.session}</option>
        {(factories.length > 0 || box.by === 'factory') && <option value="factory">{DOER.factory}</option>}
        <option value="you">{DOER.you}</option>
      </select></Field>
      {box.by === 'factory' && <Field label="Factory"><select aria-label="Factory" className="form-control" value={box.factory ?? ''} onChange={(e) => void set({ factory: e.target.value })}>
        {!factories.some((f) => f.id === box.factory) && <option value={box.factory ?? ''}>A factory that is gone</option>}
        {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select></Field>}
      {box.by !== 'you' && <Field label={box.by === 'factory' ? 'Project it is about' : 'Project'}>
        <InboxPick label="Project" any="No project" value={box.project ?? ''} choices={[...usable, ...(project && !usable.includes(project) ? [project] : [])].map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => void set({ project: v || null })} />
      </Field>}
      {box.by === 'session' && <>
        {computers.several && <Field label="Computers"><ComputersControl field value={on} follow={{ label: 'Same as the plan', following: !box.machines, value: view.plan.computers ?? computers.runner }} onChange={(machines) => set({ machines })}
          choices={computers.all.map((c) => (computers.canTake(box.project, c.id) ? c : { ...c, never: project ? `Does not have ${project.name}` : 'Work with no project stays where the list runs' }))} /></Field>}
        <Field label="Agent"><InboxPick label="Agent" any="Your Build choice" value={box.agent ?? ''} choices={SELECTABLE_AGENTS.map((a) => ({ value: a, label: AGENT_LABEL[a] }))} onChange={(v) => void set({ agent: v && isSelectableAgent(v) ? v : null })} /></Field>
        {box.agent && <ModelField key={box.agent} agent={box.agent} model={box.model} machine={machineOf(computers, on[0])} save={(model) => void set({ model })} />}
      </>}
      {!box.started && <Field label="Position"><select aria-label="Position" className="form-control" value={places.find((p) => !p.move)?.value ?? ''} onChange={(e) => move(places.find((p) => p.value === e.target.value)?.move ?? null)}>
        {places.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
      </select></Field>}
    </fieldset>
    {waits.length > 0 && <div className="plan-waits"><span>Waits for</span><ul>
      {waits.map((w) => <li key={`${w.item.key}\n${w.on.key}`}>
        <span><span className="plan-todo">#{w.on.number} {w.on.text}</span><small>{waits.some((o) => o.item !== w.item) ? `#${w.item.number}: ` : ''}{w.why}</small></span>
        {!w.item.locked && <button type="button" className="inbox-row-menu icon-button" title="Remove this wait" aria-label={`#${w.item.number} need not wait for #${w.on.number} ${w.on.text}`}
          onClick={() => void view.act({ do: 'forget', item: w.item.key, key: w.on.key })}><X aria-hidden /></button>}
      </li>)}
    </ul></div>}
    <footer>
      <span>{box.items.length} {box.items.length === 1 ? 'item' : 'items'}{box.by === 'session' ? ' in one session' : box.by === 'factory' ? ' in one request' : ' for you'}</span>
      <button type="button" className="secondary-button small" onClick={done}>Done</button>
    </footer>
  </div>;
}
