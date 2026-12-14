import { Listing } from '../components/Listing.tsx';
// A factory's Projects & agents (design/factories-studio 28, 37): its projects and its agents; one project opened shows
// the team that takes its work, role by role, with where each falls back (an agent of the project, the factory's, or the
// role's preset), as the server's `whoDoes` says it.
import { ArrowUpRight, Bot, ChevronRight } from 'lucide-react';
import type { FactorySummary } from '@kestrel/server/factories';
import { useRoles, useScopes } from './agentsData.ts';
import { useFactories, useFactoryWhole } from './factoryData.ts';
import { Section, To } from './Floor.tsx';
import { ProjectByKey } from './Marks.tsx';

const ASSIGNMENT = { project: 'Project agent', factory: 'Factory agent', preset: 'Role preset' } as const;

export function FactoryTeams({ f, project }: { f: FactorySummary; project: string | null }) {
  const scopes = useScopes();
  const whole = useFactoryWhole(f.id);
  const factories = useFactories();
  const roles = useRoles();
  const roleName = (id: string) => roles.find((r) => r.id === id)?.name ?? id;
  const p = project && f.projects.includes(project) ? project : null;
  const agents = whole?.agentList ?? [];
  const at = (item?: string) => ({ kind: 'factories' as const, factory: f.id, section: 'teams' as const, ...(item ? { item } : {}) });
  const actions = !f.builtIn && <div className="team-actions">
    <To className="secondary-button small" view={{ kind: 'factories', factory: f.id, section: 'change', item: 'projects' }}>Add project<ArrowUpRight aria-hidden /></To>
    <To className="secondary-button small" view={{ kind: 'factories', factory: f.id, section: 'change', item: 'agents' }}>Add agent<ArrowUpRight aria-hidden /></To>
  </div>;
  const factoryAgents = <Section title="Factory agents" count={p ? undefined : agents.filter((a) => a.scope === 'all').length}>
    {agents.filter((a) => a.scope === 'all').map((a) => <To className="line" key={a.id} view={{ kind: 'factories', agent: a.id }}><Bot aria-hidden />{a.name}<span className="end">{roleName(a.role)}</span></To>)}
    {!agents.some((a) => a.scope === 'all') && <p className="note">{f.builtIn ? 'The Nest has no agents: its pull request workflow’s parts go to the roles’ presets.' : 'No agent serves every project yet: each role goes to its preset unless a project has its own.'}</p>}
  </Section>;
  if (!p) return <>{actions}<div className="context-grid">
    <Section title="Projects" count={f.projects.length}>
      {f.projects.map((k) => <To className="line" key={k} view={at(k)}><ProjectByKey repo={k} scopes={scopes} /><ChevronRight className="end" aria-hidden /></To>)}
      {f.projects.length === 0 && <p className="note">{f.builtIn ? 'Pull request runs work in the project of the session that starts them.' : 'No projects yet.'}</p>}
    </Section>
    {factoryAgents}
  </div></>;
  const row = whole?.projectRows.find((r) => r.key === p);
  const others = factories.filter((x) => x.id !== f.id && x.projects.includes(p));
  const own = agents.filter((a) => a.scope === p);
  return <>{actions}<div className="teams">
    <div className="project-list">
      <div className="rail-label">Projects · {f.projects.length}</div>
      {f.projects.map((k) => <To key={k} view={at(k)} className={k === p ? 'on' : ''}><ProjectByKey repo={k} scopes={scopes} /><ChevronRight aria-hidden /></To>)}
    </div>
    <div>
      <div className="team-title"><ProjectByKey repo={p} scopes={scopes} /></div>
      {others.map((x) => <small key={x.id}>Also in <To view={{ kind: 'factories', factory: x.id, section: 'teams', item: p }}>{x.name} factory ↗</To></small>)}
      <Section title="Project team">
        <Listing>
          <thead><tr><th>Role</th><th>Who takes the work</th><th>Assignment</th></tr></thead>
          <tbody>{(row?.roles ?? []).map((r) => <tr key={r.role}>
            <td>{r.name}</td>
            <td>{r.agent ? <To view={{ kind: 'factories', agent: r.agent.id }}><Bot aria-hidden />{r.agent.name} ↗</To> : <span>{r.name} model preset</span>}</td>
            <td>{ASSIGNMENT[r.from]}</td>
          </tr>)}</tbody>
        </Listing>
        <p className="note">A project agent takes the role first. An unassigned role uses the factory agent, then the role’s model preset.</p>
      </Section>
      {own.length > 0 && <Section title="Project agents">
        {own.map((a) => <To className="line" key={a.id} view={{ kind: 'factories', agent: a.id }}><Bot aria-hidden />{a.name}<span className="end">{roleName(a.role)}</span></To>)}
      </Section>}
      {factoryAgents}
    </div>
  </div></>;
}
