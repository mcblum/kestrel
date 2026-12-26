import { Listing } from '../components/Listing.tsx';
import { ArrowLeft, ArrowUpRight, Bot, ChevronRight, Layers, MessageSquareText, Plus, ScanEye, SquarePen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '@kestrel/agent-contract/core';
import type { ProjectView } from '@kestrel/navigation';
import { localAgentProject } from '@kestrel/agent-contract/factories';
import { defaultFactoryOf, projectRoleAssignments } from '@kestrel/agent-contract/factories';
import { projectOwnsAgent } from '@kestrel/factories';
import { defaultNotesPath } from '@kestrel/agent-contract/sessions';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rangeClick, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { useChosenFolder } from '../components/FolderPicker.tsx';
import { AgentEditor, AgentPageHeader } from '../factories/AgentPage.tsx';
import { createAgent, useAgentsView, useScopes } from '../factories/agentsData.ts';
import { rememberChoice, selectionKey } from '../factories/remembered.ts';
import { runnerChoices, runnerLabel, runnerValue, startingRunner } from '../factories/runners.ts';
import { localOpener, openSession, pathFor, showLocal } from '../route.ts';
import { routedNow } from '../smartRouting.ts';
import { actions, useApp } from '../store.ts';
import { startingControls, tabActions, useTabs } from '../tabsStore.ts';
import { useStartBase } from '../components/StartBaseDialog.tsx';
import { useModelNames } from '../components/controls/useModelChoice.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import { isRunningForAgent } from '../factories/agentSessions.ts';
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
const ROLE_ICONS = { design: SquarePen, build: Layers, review: ScanEye };
/** The header's New agent button, which Cancel in creation gives focus back to. */
export const NEW_AGENT_ID = 'project-new-agent';
const CREATION_PAGES: readonly string[] = ['choose', 'new', 'describe'];
/** Whether the view is one agent's own page, which has its own heading in place of the project's, as a ticket's has. */
export const isAgentPage = (view: ProjectView): boolean => view.tab === 'agents' && !!view.agent && !CREATION_PAGES.includes(view.agent);
export const projectView = (id: string, agent?: string, role?: string): ProjectView => ({ kind: 'project', id, tab: 'agents', agent, role });

export function ProjectAgentsTab({ project, view, data }: { project: Project; view: ProjectView; data: ProjectAgentsData }) {
  const { book, owned, keys, local, factories } = data;
  const sessions = useApp((state) => state.workspace?.sessions);
  const activeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of sessions ?? []) {
      if (!session.ranBy || !isRunningForAgent(session, session.ranBy.id)) continue;
      const id = session.ranBy.id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [sessions]);
  const who = useWhoDoesWhat();
  const nameOf = useModelNames();
  const roles = book?.roles ?? [];
  const idsKey = owned.map(({ id }) => id).join('\n');
  const agentIds = useMemo(() => (idsKey ? idsKey.split('\n') : []), [idsKey]);
  const selection = useListingSelection(agentIds, selectionKey(`project.${project.id}.agentRoster`));
  const go = (agent?: string, role?: string) => showLocal(projectView(project.id, agent, role));
  // One creation draft for both methods: going back to the choice keeps it, Cancel discards it.
  const [draft, setDraft] = useState<CreationDraft>({});
  const returnToAdd = useRef(false);
  useEffect(() => setDraft({}), [project.id]);
  useEffect(() => {
    if (view.agent || !returnToAdd.current) return;
    returnToAdd.current = false;
    document.getElementById(NEW_AGENT_ID)?.focus();
  }, [view.agent]);
  const creation: Creation = {
    draft,
    change: (patch) => setDraft((current) => ({ ...current, ...patch })),
    methods: () => go('choose'),
    cancel: () => { setDraft({}); returnToAdd.current = true; go(); },
    done: (agent) => { setDraft({}); if (agent) go(agent); },
  };
  const factory = book?.factories && factories ? defaultFactoryOf(keys, factories.factories, factories.defaults) : null;
  const rows = projectRoleAssignments(roles, keys, factory, book?.agents ?? [], local, who);
  const openAgent = (id: string, sessions = false) => {
    if (sessions) rememberChoice(`agent.${id}.tab`, 'Sessions');
    go(id);
  };
  // Open takes the selection to the agents' pages: the first here, each other in a workspace tab of its own.
  const openSelected = (sessions: boolean) => {
    const chosen = owned.filter(({ id }) => selection.picked.has(id));
    const [first, ...rest] = chosen;
    if (!first) return;
    if (sessions) for (const { id } of chosen) rememberChoice(`agent.${id}.tab`, 'Sessions');
    go(first.id);
    for (const { id } of rest.reverse()) tabActions.openBeside(pathFor(projectView(project.id, id)), false);
  };

  if (!book || !data.project) return <p className="note">Loading project agents…</p>;
  if (view.agent === 'choose') return <ChooseCreation go={go} cancel={creation.cancel} />;
  if (view.agent === 'new') return <NewProjectAgent project={project} scope={keys[0] ?? local!} initialRole={view.role} creation={creation} />;
  if (view.agent === 'describe') return <DescribeProjectAgent key={project.id} project={project} creation={creation} />;
  if (view.agent) {
    const projectAgent = owned.find((candidate) => candidate.id === view.agent);
    const agent = projectAgent ?? rows.find(({ current }) => current.agent?.id === view.agent)?.current.agent;
    const owner = agent?.def.factory ? factories?.factories.find(({ id }) => id === agent.def.factory) : project;
    return agent && owner
      ? <AgentEditor key={agent.id} agent={agent} owner={owner} project={projectAgent ? project : undefined} projectContext={project} onBack={() => go()} />
      : <><AgentPageHeader title="Agent" onBack={() => go()} /><p className="note">This agent is unavailable in this project.</p></>;
  }

  const selected = selection.selected.length;
  return <div className="project-agents project-agent-directory">
    {!keys.length && <p className="note">Agents for this project are kept on this computer because the project has no repository remote.</p>}
    {keys.length > 0 && owned.some(({ def }) => def.scope === local) && <p className="note">Agents created before this project had a remote are kept on this computer.</p>}
    {owned.length === 0 ? <button type="button" className="tile tile-add project-agents-empty" onClick={() => go('choose')}>
      <strong>No project agents yet</strong>
      <span className="secondary-button small"><Plus aria-hidden />Add an agent</span>
    </button> : <>
      <ListingControls selection={selection}>
        <ListingActionButton label="Open" disabled={!selected} onClick={() => openSelected(false)} menu={{
          label: 'More actions for selected agents',
          disabled: !selected,
          items: [{ id: 'sessions', label: 'View sessions' }],
          onPick: () => openSelected(true),
        }} />
      </ListingControls>
      <Listing layout="list">{owned.map((agent) => {
        const role = roles.find(({ id }) => id === agent.def.role);
        const Icon = ROLE_ICONS[role?.kind as keyof typeof ROLE_ICONS] ?? Bot;
        const checked = selection.picked.has(agent.id);
        const count = activeCounts.get(agent.id) ?? 0;
        const toAgent = localOpener(projectView(project.id, agent.id));
        return <li key={agent.id} className={`inbox-row review-select-row project-agent-row${checked ? ' checked' : ''}`} onClick={(event) => rowClick(event, agent.id, { checked, toggle: selection.toggle })}>
          <ListingCheckbox id={agent.id} label={agent.def.name} checked={checked} toggle={selection.toggle} />
          <span className="inbox-indicator"><Icon aria-hidden /></span>
          <div className="inbox-open">
            <button type="button" className="inbox-title review-title-link" title={agent.def.name} onClickCapture={(event) => rangeClick(event, agent.id, selection.toggle)} {...toAgent}>{agent.def.name}</button>
            <span className="inbox-meta"><span>{role?.name ?? agent.def.role}</span><span>{runnerLabel(who, agent.def.runner, nameOf)}</span></span>
          </div>
          <span className="inbox-status">
            {count ? <button type="button" className="project-agent-activity link-button" onClick={() => openAgent(agent.id, true)}>
              <span className="status-dot working" aria-hidden="true" />{count} running
            </button> : <span className="inbox-status-note">Idle</span>}
          </span>
          <button type="button" className="icon-button inbox-row-menu project-agent-open" aria-label={`Open ${agent.def.name}`} {...toAgent}><ChevronRight aria-hidden /></button>
        </li>;
      })}</Listing>
    </>}
  </div>;
}

type CreationDraft = { description?: string; name?: string; roleId?: string; roleName?: string; runnerId?: string; text?: string; notes?: string };
type Creation = {
  draft: CreationDraft;
  change: (patch: CreationDraft) => void;
  methods: () => void;
  cancel: () => void;
  /** Creation finished: the draft is discarded, and with an agent its page opens. */
  done: (agent?: string) => void;
};

/** The section's heading takes focus when a creation page opens, so keyboard and screen reader land on it. */
function CreationHeading({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <div className="setting-heading project-section-heading"><h2 ref={heading} tabIndex={-1}>{children}</h2></div>;
}

function BackToMethods({ creation }: { creation: Creation }) {
  return <button type="button" className="link-button agent-row-action creation-back" onClick={creation.methods}><ArrowLeft aria-hidden />Creation methods</button>;
}

function ChooseCreation({ go, cancel }: { go: (agent: string) => void; cancel: () => void }) {
  return <section className="project-agents agent-creation">
    <CreationHeading>Add an agent</CreationHeading>
    <div className="creation-methods">
      <button type="button" className="creation-method" onClick={() => go('new')}>
        <span className="creation-method-icon"><SquarePen aria-hidden /></span>
        <span className="creation-method-copy"><strong>Set up manually</strong><small>Choose the role and runner, then write the agent’s instructions.</small></span>
        <ChevronRight aria-hidden />
      </button>
      <button type="button" className="creation-method" onClick={() => go('describe')}>
        <span className="creation-method-icon"><MessageSquareText aria-hidden /></span>
        <span className="creation-method-copy"><strong>Describe an agent</strong><small>Tell a drafting agent what you need. Review its proposal before saving.</small></span>
        <ChevronRight aria-hidden />
      </button>
    </div>
    <div><button type="button" className="secondary-button" onClick={cancel}>Cancel</button></div>
  </section>;
}

function DescribeProjectAgent({ project, creation }: { project: Project; creation: Creation }) {
  const defaults = useTabs(startingControls);
  const controls = { ...defaults, projectId: project.id, groupId: null };
  const { folder } = useChosenFolder(controls);
  const startBase = useStartBase();
  const description = creation.draft.description ?? '';
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  return <section className="project-agents agent-creation">
    <BackToMethods creation={creation} />
    <CreationHeading>Describe an agent</CreationHeading>
    <p>A drafting session will turn your description into a proposal for {project.name}.</p>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (starting || !description.trim()) return;
      setStarting(true);
      setError('');
      try {
        const where = await startBase.ask(project.id, folder?.id ?? null);
        if (!where) return;
        const prompt = `Draft a new agent for this project. Propose the role and full instructions using agent_propose so I can review them on its card. Here is what I want the agent to do:\n\n${description}`;
        const sent = routedNow(controls);
        const created = await actions.createSession({
          ...where, prompt, projectId: project.id, groupId: null, folderId: folder?.id,
          agent: sent.agent, model: sent.model || undefined, modelChosen: controls.modelChosen || undefined,
          effort: sent.effort || undefined, fast: sent.fast, permission: sent.permission,
        }, setError, startBase.askLocalWork);
        if (created) {
          creation.done();
          tabActions.expect(created.id);
          openSession(created.id);
        }
      } finally {
        setStarting(false);
      }
    }}>
      <label>What work should the agent do?
        <textarea rows={5} placeholder="Describe the work and what a good result looks like." value={description} onChange={(event) => creation.change({ description: event.target.value })} />
      </label>
      <footer>
        {error && <span role="alert">{error}</span>}
        <button className="secondary-button" type="button" disabled={starting} onClick={creation.cancel}>Cancel</button>
        <button className="primary-button" type="submit" disabled={starting || !description.trim()}>{starting ? 'Starting…' : 'Start drafting session'} <ArrowUpRight aria-hidden /></button>
      </footer>
    </form>
    {startBase.dialog}
  </section>;
}

function NewProjectAgent({ project, scope, initialRole, creation }: { project: Project; scope: string; initialRole?: string; creation: Creation }) {
  const roles = useAgentsView()?.roles ?? [];
  const who = useWhoDoesWhat();
  const nameOf = useModelNames();
  const { draft, change } = creation;
  const roleId = draft.roleId ?? initialRole ?? 'design';
  const roleName = draft.roleName ?? '';
  const name = draft.name ?? '';
  const text = draft.text ?? '';
  const notes = draft.notes ?? '';
  const [saving, setSaving] = useState(false);
  const role = roles.find(({ id }) => id === roleId);
  const choices = runnerChoices(who, null, nameOf);
  const runner = choices.find(({ value }) => value === draft.runnerId)?.runner ?? startingRunner(who, role) ?? { agent: 'claude' as const, model: '', effort: '' };
  const choice = runnerValue(who, runner);
  const choicesWithDefault = runnerChoices(who, runner, nameOf);
  const ready = !!name.trim() && (roleId !== 'custom' || !!roleName.trim());

  return <section className="project-agents agent-creation">
    <BackToMethods creation={creation} />
    <CreationHeading>Set up manually</CreationHeading>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (saving || !ready) return;
      setSaving(true);
      try {
        const newRole = roleId === 'custom' ? { name: roleName.trim(), kind: 'build', about: '' } : undefined;
        const made = await createAgent({ factory: null, scope, name: name.trim(), role: roleId, runner, fallbacks: [], servers: [], notes, done: '', run: role?.kind === 'verify' ? { command: '', ready: '', url: '' } : null }, text, newRole);
        if (made) creation.done(made.id);
      } finally {
        setSaving(false);
      }
    }}>
      <label>Agent name<input required value={name} placeholder="e.g. Accessibility reviewer" onChange={(event) => change({ name: event.target.value })} /></label>
      <div className="creation-pair">
        <label>Role<select aria-label="Role" value={roleId} onChange={(event) => change({ roleId: event.target.value })}>{roles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}<option value="custom">Create a role…</option></select></label>
        <label>Primary runner<select aria-label="Primary runner" value={choice} onChange={(event) => change({ runnerId: event.target.value })}>{choicesWithDefault.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      </div>
      {roleId === 'custom' && <label>Role name<input required value={roleName} onChange={(event) => change({ roleName: event.target.value })} /></label>}
      <label>Instructions<textarea rows={3} placeholder="How should the agent approach its work?" value={text} onChange={(event) => change({ text: event.target.value })} /></label>
      {project.folders.some(({ isGit }) => isGit) && <label>Repository notes <small>(optional)</small><input value={notes} placeholder={defaultNotesPath(role?.name ?? (roleName || roleId))} onChange={(event) => change({ notes: event.target.value })} /></label>}
      <footer>
        <button type="button" className="secondary-button" disabled={saving} onClick={creation.cancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving || !ready}>{saving ? 'Saving…' : 'Save agent'}</button>
      </footer>
    </form>
  </section>;
}
