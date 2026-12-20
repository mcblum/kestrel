import { Listing } from '../components/Listing.tsx';
// A factory's Arrivals (design/factories-studio 18) and one arrival (11, 19, 33): what came in, the foreman's decision,
// and where it went. An arrival waiting on the user is answered here, whether or not the foreman's card is open (a
// foreman no runner could start leaves one with no card), by the same route the card's answer takes. Older arrivals than
// the pushed newest come a page at a time.
import { useMemo } from 'react';
import { ArrowRight, Inbox } from 'lucide-react';
import { InboxSearch } from '../components/InboxList.tsx';
import type { FactorySummary } from '@kestrel/server/factories';
import type { ArrivalSummary } from '@kestrel/agent-contract/shared/arrivals';
import type { AgentScope } from '@kestrel/server/agent-book-routes';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { useApp } from '../store.ts';
import { useScopes } from './agentsData.ts';
import { answerArrival, projectNameOf, useFactoryWhole, useOlderArrivals, usePushedArrivals } from './factoryData.ts';
import { Section, To } from './Floor.tsx';
import { ProjectByKey, StateWords } from './Marks.tsx';
import { ago, arrivalQuestion, arrivalTitle, arrivalShown, arrivalStatus, decisionLine, mergedArrivals, NO_ARRIVAL_FILTER, SOURCE_WORDS, sourceLine, type ArrivalFilter, type ArrivalStatus } from './floorModel.ts';
import { Choices, useChoices } from './RouteForm.tsx';
import { useRemembered } from './remembered.ts';
import { useMinuteNow as useNow } from '../useNow.ts';
import { DECLINE_ARRIVAL } from '../cardCancels.ts';

const STATUSES: readonly ArrivalStatus[] = ['Needs a decision', 'With the foreman', 'Routed', 'Declined', 'Could not start'];

function useFilter(factory: string): [ArrivalFilter, (change: Partial<ArrivalFilter>) => void] {
  const [saved, save] = useRemembered(`arrivals.${factory}.filter`, JSON.stringify(NO_ARRIVAL_FILTER));
  const filter = useMemo((): ArrivalFilter => {
    try {
      const value = { ...NO_ARRIVAL_FILTER, ...(JSON.parse(saved) as Partial<ArrivalFilter>) };
      if (value.status !== 'all' && !STATUSES.includes(value.status)) value.status = 'all';
      return value;
    } catch { return NO_ARRIVAL_FILTER; }
  }, [saved]);
  return [filter, (change) => save(JSON.stringify({ ...filter, ...change }))];
}

function Filters({ filter, set, projects, scopes }: { filter: ArrivalFilter; set: (c: Partial<ArrivalFilter>) => void; projects: readonly string[]; scopes: readonly AgentScope[] }) {
  const pick = (set: boolean) => `form-control inbox-pick${set ? ' set' : ''}`;
  return <div className="inbox-toolbar arrival-filters" role="group" aria-label="Filter arrivals">
    <InboxSearch label="Search arrivals" value={filter.text} onChange={(text) => set({ text })} />
    <select aria-label="Source" className={pick(filter.source !== 'all')} value={filter.source} onChange={(e) => set({ source: e.target.value as ArrivalFilter['source'] })}>
      <option value="all">Every source</option>
      {Object.entries(SOURCE_WORDS).map(([k, w]) => <option key={k} value={k}>{w}</option>)}
    </select>
    <select aria-label="Decision" className={pick(filter.status !== 'all')} value={filter.status} onChange={(e) => set({ status: e.target.value as ArrivalFilter['status'] })}>
      <option value="all">Every decision</option>
      {STATUSES.map((s) => <option key={s}>{s}</option>)}
    </select>
    <select aria-label="Project" className={pick(filter.project !== 'all')} value={filter.project} onChange={(e) => set({ project: e.target.value })}>
      <option value="all">Every project</option>
      {projects.map((p) => <option key={p} value={p}>{projectNameOf(p, scopes)}</option>)}
    </select>
  </div>;
}

export function ArrivalsList({ f }: { f: FactorySummary }) {
  const scopes = useScopes();
  const pushed = usePushedArrivals();
  const now = useNow();
  const { older, more, loading, loadMore } = useOlderArrivals(f.id, pushed);
  const [filter, set] = useFilter(f.id);
  const name = (key: string) => projectNameOf(key, scopes);
  const all = useMemo(() => mergedArrivals(pushed, older, f.id), [pushed, older, f.id]);
  const shown = all.filter((a) => arrivalShown(a, filter, name));
  return <>
    {all.length > 0 && <Filters filter={filter} set={set} projects={f.projects} scopes={scopes} />}
    {shown.length > 0 && <Listing>
      <thead><tr><th>What arrived</th><th>Foreman decision</th><th>Received</th></tr></thead>
      <tbody>{shown.map((a) => <tr key={a.id}>
        <td><To view={{ kind: 'factories', factory: f.id, section: 'arrival', item: a.id }}><b>{arrivalTitle(a)}</b><small>{sourceLine(a)}</small></To></td>
        <td><StateWords status={arrivalStatus(a.decision)} /><small>{decisionLine(a, name)}</small></td>
        <td>{ago(a.at, now)}</td>
      </tr>)}</tbody>
    </Listing>}
    {all.length === 0 && <p className="note">Nothing has arrived yet. What comes in through the factory’s inputs, and requests typed on its overview, are listed here.</p>}
    {all.length > 0 && shown.length === 0 && <p className="note">No arrivals match.</p>}
    {more && <button type="button" className="secondary-button small arrivals-older" disabled={loading} onClick={loadMore}>{loading ? 'Loading older arrivals…' : 'Show older arrivals'}</button>}
  </>;
}

/** The answer card of an arrival waiting on the user: a project and workflow to route it to, or words for the foreman. */
function AnswerCard({ f, a }: { f: FactorySummary; a: ArrivalSummary }) {
  const whole = useFactoryWhole(f.id);
  // The computer that took the arrival routes it, in a workflow that runs there.
  const choices = useChoices(whole, a.machine);
  const [mini, setMini] = useRemembered(`arrival.${a.id}.card`, '');
  const [project, setProject] = useRemembered(`arrival.${a.id}.project`, '');
  const [workflow, setWorkflow] = useRemembered(`arrival.${a.id}.workflow`, '');
  const [text, setText] = useRemembered(`arrival.${a.id}.answer`, '');
  const p = project || choices.projects[0]?.key || '';
  const valid = choices.workflowsFor(p);
  const w = valid.some((x) => x.id === workflow) ? workflow : valid[0]?.id ?? '';
  const decline = () => void answerArrival(f.id, a.id, { decline: true });
  return <InteractionCard label={`${f.name} foreman`} title={a.by === 'foreman' ? 'The foreman asks' : 'Routing needs attention'}
    minimized={mini === 'yes'} onMinimize={(m) => setMini(m ? 'yes' : '')} cancel={DECLINE_ARRIVAL} onExit={decline}
    footer={<div className="interaction-card-actions">
      {text.trim()
        ? <button type="button" className="primary-button" onClick={() => void answerArrival(f.id, a.id, { text: text.trim() }).then((r) => { if (r) setText(''); })}>Send to the foreman</button>
        : <button type="button" className="primary-button" disabled={!p || !w} onClick={() => void answerArrival(f.id, a.id, { project: p, workflow: w })}>Route request</button>}
    </div>}>
    <p>{arrivalQuestion(a)}</p>
    <Choices choices={choices} project={p} setProject={setProject} workflow={w} setWorkflow={setWorkflow} />
    <label>Or answer the foreman<textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="Tell the foreman what to do with it…" /></label>
  </InteractionCard>;
}

function Routed({ f, a, scopes }: { f: FactorySummary; a: ArrivalSummary; scopes: readonly AgentScope[] }) {
  const runs = useApp((s) => s.workflows?.runs);
  return <>{a.routes.map((r, i) => {
    const run = runs?.find((x) => x.id === a.runs[i]) ?? runs?.find((x) => a.runs.includes(x.id) && x.workflow.id === r.workflow);
    const over = run ? run.state === 'ended' || run.state === 'stopped' : true;
    return <div className="decision" key={`${r.project}:${r.workflow}`}>
      <ProjectByKey repo={r.project} scopes={scopes} />
      <ArrowRight aria-hidden />
      <To view={{ kind: 'factories', workflow: r.workflow }}>{r.workflowName}</To>
      {run && <To className="end" view={{ kind: 'factories', workflow: run.workflow.id, run: run.id }}>Open run ↗</To>}
      {run && !over && !f.builtIn && <To view={{ kind: 'factories', factory: f.id, section: 'move', item: run.id }}>Move run</To>}
    </div>;
  })}</>;
}

export function ArrivalPage({ f, id }: { f: FactorySummary; id: string }) {
  const scopes = useScopes();
  const pushed = usePushedArrivals();
  const { older, more, loading, loadMore } = useOlderArrivals(f.id, pushed);
  const now = useNow();
  const a = pushed.find((x) => x.id === id) ?? older.find((x) => x.id === id);
  if (!a) return <div className="reading"><p className="note">This arrival is not among the newest of {f.name}.</p>{more && <button type="button" className="secondary-button small" disabled={loading} onClick={loadMore}>Look in older arrivals</button>}</div>;
  const status = arrivalStatus(a.decision);
  return <div className="reading">
    <p className="byline"><Inbox aria-hidden />{sourceLine(a)} <span>·</span> {ago(a.at, now)}</p>
    <Section title="Foreman decision">
      <StateWords status={status} />
      {a.decision === 'asked' ? <AnswerCard f={f} a={a} />
        : a.routes.length > 0 ? <Routed f={f} a={a} scopes={scopes} />
        : <p className="note">{decisionLine(a, (k) => projectNameOf(k, scopes))}</p>}
    </Section>
  </div>;
}
