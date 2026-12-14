import { useState } from 'react';
import type { Project } from '@kestrel/server/model';
import type { ProjectView } from '@kestrel/server/routes';
import { localAgentProject } from '@kestrel/server/account-agents';
import { defaultFactoryOf, projectRoleAssignments } from '@kestrel/server/account-factories';
import { projectOwnsAgent } from '@kestrel/server/agent-book-routes';
import { defaultNotesPath } from '@kestrel/server/agent-notes';
import { ListingCheckbox, useListingSelection } from '../components/ListingSelection.tsx';
import { SelectAll } from '../components/SelectAll.tsx';
import { AgentEditor } from '../factories/AgentPage.tsx';
import { createAgent, useAgentsView, useScopes } from '../factories/agentsData.ts';
import { selectionKey } from '../factories/remembered.ts';
import { runnerChoices, runnerValue, startingRunner } from '../factories/runners.ts';
import { openView, showLocal } from '../route.ts';
import { useApp } from '../store.ts';
import { tabActions } from '../tabsStore.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import './project-agents.css';

export function useProjectAgents(id?: string) {
  const book = useAgentsView();
  const project = useScopes().find((scope) => scope.projectId === id);
  const factories = useApp((state) => state.factories);
  const keys = project?.keys ?? [];
  const local = project ? localAgentProject(project.projectId) : undefined;
  const owned = project ? (book?.agents ?? []).filter((agent) => projectOwnsAgent(project, agent)) : [];
  return { book, project, keys, local, owned, factories };
}

type ProjectAgentsData = ReturnType<typeof useProjectAgents>;
const projectView = (id: string, agent?: string, role?: string): ProjectView => ({ kind: 'project', id, tab: 'agents', agent, role });

export function ProjectAgentsTab({ project, view, data }: { project: Project; view: ProjectView; data: ProjectAgentsData }) {
  const { book, owned, keys, local, factories } = data;
  const who = useWhoDoesWhat();
  const roles = book?.roles ?? [];
  const roleIds = roles.map((role) => role.id);
  const selection = useListingSelection(roleIds, selectionKey(`project.${project.id}.agents`));
  const picked = roles.filter((role) => selection.picked.has(role.id));
  const go = (agent?: string, role?: string) => showLocal(projectView(project.id, agent, role));
  const [description, describe] = useState('');
  const factory = book?.factories && factories ? defaultFactoryOf(keys, factories.factories, factories.defaults) : null;
  const rows = projectRoleAssignments(roles, keys, factory, book?.agents ?? [], local, who);


  if (!book || !data.project) return <p className="note">Loading project agents…</p>;
  if (view.agent === 'new') return <NewProjectAgent project={project} scope={keys[0] ?? local!} initialRole={view.role} go={go} />;
  if (view.agent === 'describe') return <div className="project-agents reading form">
    <button className="secondary-button small" onClick={() => go()}>Project agents</button>
    <h2>Describe an agent</h2>
    <form onSubmit={(event) => {
      event.preventDefault();
      tabActions.openTeach(`Propose a project agent using agent_propose. Here is what I want it to do:\n\n${description.trim()}`, project.id, null);
    }}>
      <label>Your request<textarea required rows={6} value={description} onChange={(event) => describe(event.target.value)} /></label>
      <button className="primary-button small" type="submit">Draft proposal</button>
    </form>
  </div>;
  if (view.agent) {
    const agent = owned.find((candidate) => candidate.id === view.agent);
    return agent
      ? <AgentEditor key={agent.id} agent={agent} owner={project} project={project} onBack={() => go()} />
      : <><button className="secondary-button small" onClick={() => go()}>Project agents</button><p>This agent is unavailable in this project.</p></>;
  }

  return <div className="project-agents">
    <div className="project-agents-heading">
      <div><h2>Project agents</h2><p>Specialists for work handed out in {project.name}.</p></div>
      <div className="team-actions">
        <button className="secondary-button small" onClick={() => go('describe')}>Describe an agent</button>
        <button className="primary-button small" onClick={() => go('new')}>Add agent</button>
      </div>
    </div>
    {!keys.length && <p className="note">Agents for this project are kept on this computer because the project has no repository remote.</p>}
    {keys.length > 0 && owned.some(({ def }) => def.scope === local) && <p className="note">Agents created before this project had a remote are kept on this computer.</p>}
    {owned.length ? <div className="project-agent-cards">
      {owned.map((agent) => <button key={agent.id} className="project-agent-card" onClick={() => go(agent.id)}>
        <small>{roles.find((role) => role.id === agent.def.role)?.name}</small>
        <strong>{agent.def.name}</strong>
        {agent.def.done && <span>{agent.def.done}</span>}
        <span>{runnerChoices(who, agent.def.runner).find((choice) => choice.value === runnerValue(who, agent.def.runner))?.label}</span>
      </button>)}
    </div> : <div className="project-agent-card"><strong>No project agents yet</strong><span>Add a specialist for this project. The assignments below show who does the work today.</span></div>}
    <h2>Who does what in {project.name}</h2>
    <p>Every role in your account appears here, including roles you add.</p>
    {picked.length > 0 && <div className="bulk">
      <b>{picked.length} selected</b>
      <button className="secondary-button small" onClick={() => void navigator.clipboard.writeText(rows.filter(({ role }) => selection.picked.has(role.id)).map(({ role, current, preset }) => `${role.name}\t${current.agent?.def.name ?? preset?.name ?? 'Session’s agent'}`).join('\n'))}>Copy assignments</button>
    </div>}
    <table className="project-agent-roster">
      <thead><tr><td><SelectAll label="Select all roles" selection={{ keys: roleIds, state: !picked.length ? 'none' : picked.length === roles.length ? 'all' : 'some' }} onChange={selection.selectShown} /></td><th>Role</th><th>Used for handoffs</th><th>Comes from</th><th aria-label="Actions" /></tr></thead>
      <tbody>{rows.map(({ role, current, otherwise, preset }) => <tr key={role.id}>
        <td><ListingCheckbox id={role.id} label={role.name} checked={selection.picked.has(role.id)} toggle={selection.toggle} /></td>
        <th scope="row">{role.name}</th>
        <td>{current.agent?.def.name ?? preset?.name ?? 'Session’s agent'}{otherwise && <small>Otherwise {otherwise.agent?.def.name ?? preset?.name ?? 'Session’s agent'}</small>}</td>
        <td>{current.source === 'project' ? 'This project' : current.source === 'preset' ? <button className="text-button" onClick={() => openView({ kind: 'settings', section: 'presets' })}>Settings · Who does what</button> : factories?.factories.find(({ id }) => id === factory)?.name}</td>
        <td><button className="text-button" onClick={() => current.source === 'project' ? go(current.agent.id) : go('new', role.id)}>{current.source === 'project' ? 'Open agent' : 'Add agent'}</button></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function NewProjectAgent({ project, scope, initialRole, go }: { project: Project; scope: string; initialRole?: string; go: (agent?: string) => void }) {
  const roles = useAgentsView()?.roles ?? [];
  const who = useWhoDoesWhat();
  const [roleId, setRole] = useState(initialRole ?? 'design');
  const [roleName, setRoleName] = useState('');
  const [name, setName] = useState('');
  const [runnerId, setRunner] = useState('');
  const [text, setText] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const role = roles.find(({ id }) => id === roleId);
  const choices = runnerChoices(who, null);
  const runner = choices.find(({ value }) => value === runnerId)?.runner ?? startingRunner(who, role) ?? { agent: 'claude' as const, model: '', effort: '' };
  const choice = runnerValue(who, runner);
  const choicesWithDefault = runnerChoices(who, runner);

  return <div className="project-agents reading form">
    <button className="secondary-button small" onClick={() => go()}>Project agents</button>
    <h2>Add project agent</h2>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      try {
        const newRole = roleId === 'custom' ? { name: roleName.trim(), kind: 'build', about: '' } : undefined;
        const made = await createAgent({ factory: null, scope, name: name.trim(), role: roleId, runner, fallbacks: [], servers: [], notes, done: '', run: role?.kind === 'verify' ? { command: '', ready: '', url: '' } : null }, text, newRole);
        if (made) go(made.id);
      } finally {
        setSaving(false);
      }
    }}>
      <label>Role<select aria-label="Role" value={roleId} onChange={(event) => setRole(event.target.value)}>{roles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}<option value="custom">Create a role…</option></select></label>
      {roleId === 'custom' && <label>Role name<input required value={roleName} onChange={(event) => setRoleName(event.target.value)} /></label>}
      <label>Agent name<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>Primary runner<select value={choice} onChange={(event) => setRunner(event.target.value)}>{choicesWithDefault.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label>Your instructions<small>Your preferences for how the agent works are saved with your account.</small><textarea rows={6} value={text} onChange={(event) => setText(event.target.value)} /></label>
      {project.folders.some(({ isGit }) => isGit) && <label>Repository notes<input value={notes} placeholder={defaultNotesPath(role?.name ?? (roleName || roleId))} onChange={(event) => setNotes(event.target.value)} /></label>}
      <div className="team-actions"><button type="button" className="secondary-button small" onClick={() => go()}>Discard</button><button type="submit" className="primary-button small" disabled={saving}>Save agent</button></div>
    </form>
  </div>;
}
