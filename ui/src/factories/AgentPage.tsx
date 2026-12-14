// An agent's page (`#/factories/agents/<id>`; docs/designs/factories.md section 3, drawn in design/factory-agent, and in
// its factory's shell as design/factories-studio 29 and 38 draw it): what it serves and where its lessons went, its
// knowledge, its versions, the sessions it ran and its configuration. Everything typed (the instructions, what done
// means, the configuration) is one draft under the page's one Save bar; the tab in front and the version read are the
// user's, remembered for this agent.
import { useEffect, useState } from 'react';
import { MessageSquare, Trash2 } from 'lucide-react';
import type { AccountAgent, AgentText } from '@kestrel/server/account-agents';
import type { Project } from '@kestrel/server/model';
import { localAgentProject } from '@kestrel/server/account-agents';
import { defaultNotesPath } from '@kestrel/server/agent-notes';
import { kindOf } from '@kestrel/server/roles';
import { SaveBar } from '../components/SaveBar.tsx';
import { askDialog } from '../components/askDialog.ts';
import { useDraft } from '../unsaved.ts';
import { AgentAside } from './AgentAside.tsx';
import { AgentConfiguration } from './AgentConfiguration.tsx';
import { definitionOf, formChanged, formOf, notesProblem, type AgentForm } from './agentForm.ts';
import { AgentKnowledge } from './AgentKnowledge.tsx';
import { AgentSessions } from './AgentSessions.tsx';
import { deleteAgent, changeDefinition, changeInstructions, changeLesson, restoreVersion, useAgent, useAgentNotes, useAgentsView, useLearning, useRoles, useScopes } from './agentsData.ts';
import { AgentLearningChoice, AgentLessons } from './AgentLessons.tsx';
import { agentLearning, lessonTextProblem } from '@kestrel/server/account-agents';
import { AgentVersions } from './AgentVersions.tsx';
import { AgentOverview } from './AgentOverview.tsx';
import { useFactory } from './factoryData.ts';
import { Floor } from './Floor.tsx';
import { NEST_ID, NEST_NAME } from '@kestrel/server/factory-ids';
import { useRemembered } from './remembered.ts';
import { drafts } from '../store.ts';
import { openView } from '../route.ts';
import { tabActions } from '../tabsStore.ts';
import { teachPrompt, type TeachWork } from '@kestrel/server/agent-teach';
import type { AgentScope } from '@kestrel/server/agent-book-routes';
import './factories.css';

const AGENT_TABS = ['Overview', 'Knowledge', 'Versions', 'Sessions', 'Configuration'] as const;
const isAgentTab = (value: string): boolean => (AGENT_TABS as readonly string[]).includes(value);

/** The factory an agent belongs to, for the shell its page is drawn in. */
function useOwner(factory: string | undefined): { id: string; name: string } {
  const f = useFactory(factory ?? NEST_ID);
  return f ? { id: f.id, name: f.name } : { id: factory ?? NEST_ID, name: factory ? 'Factory' : NEST_NAME };
}

export function AgentPage({ id }: { id: string }) {
  const loaded = useAgentsView() !== null;
  const agent = useAgent(id);
  const owner = useOwner(agent?.def.factory ?? undefined);
  if (!agent) return <Floor factory={null} crumb="Agent" eyebrow="Factories / agent" title="Agent"><p className="note">{loaded ? 'This agent no longer exists.' : 'Loading the agent…'}</p></Floor>;
  return <AgentEditor agent={agent} owner={owner} />;
}

/**
 * Teach (design section 3, "Teaching"): a New session screen with the first message filled in and not sent, marked as
 * teaching this agent. In the agent's project; for an agent of every project the user picks one there, as usual.
 */
export function teachAgent(agent: AccountAgent, scopes: readonly AgentScope[], work: TeachWork): void {
  const projectId = agent.def.scope === 'all' ? null : (scopes.find((p) => p.keys.includes(agent.def.scope) || localAgentProject(p.projectId) === agent.def.scope)?.projectId ?? null);
  tabActions.openTeach(teachPrompt(agent.def.name, work), projectId, agent.id);
}

/** Delete, asked first (as the Agents list's Delete is): gone from every computer of the account, so there is no Undo. */
async function removeAgent(agent: AccountAgent, onBack?: () => void): Promise<void> {
  if (!(await askDialog(`"${agent.def.name}" will be deleted on every computer of the account, with every version of the instructions. This cannot be undone.`, 'Delete agent'))) return;
  if (!(await deleteAgent(agent.id))) return;
  if (onBack) onBack();
  else openView({ kind: 'factories', factory: agent.def.factory ?? undefined, section: 'teams' });
}

interface StoredAgentDraft {
  text: string | null;
  definition: AgentForm | null;
  restored: AgentText | null;
  lessons: [string, string][];
}

function readAgentDraft(key: string): Partial<StoredAgentDraft> {
  try {
    return JSON.parse(drafts.get(key)) as StoredAgentDraft;
  } catch {
    return {};
  }
}

export function AgentEditor({ agent, owner, project, onBack }: { agent: AccountAgent; owner: { id: string; name: string }; project?: Project; onBack?: () => void }) {
  const storageKey = project ? `project-agent:${agent.id}` : null;
  const [initialDraft] = useState(() => storageKey ? readAgentDraft(storageKey) : {});
  const roles = useRoles();
  const scopes = useScopes();
  const [tab, setTab] = useRemembered(`agent.${agent.id}.tab`, 'Overview', isAgentTab);
  const [shownVersion, showVersion] = useRemembered(`agent.${agent.id}.version`, String(agent.text.version));
  // The draft: null where the user has typed nothing, so a change from another computer shows as it arrives.
  const [text, setText] = useState<string | null>(initialDraft.text ?? null);
  const [editing, setEditing] = useState(false);
  const [restored, setRestored] = useState<AgentText | null>(initialDraft.restored ?? null);
  const [edits, setEdits] = useState<AgentForm | null>(initialDraft.definition ?? null);
  // Lessons being reworded, by key: part of the one draft the Save bar saves.
  const [lessonDrafts, setLessonDrafts] = useState<ReadonlyMap<string, string>>(() => new Map(initialDraft.lessons));
  const draftLesson = (key: string, value: string | null) => setLessonDrafts((prev) => {
    const next = new Map(prev);
    if (value === null) next.delete(key); else next.set(key, value);
    return next;
  });
  const learning = useLearning();
  const notes = useAgentNotes(agent.id);
  const lessonEdits = [...lessonDrafts].filter(([key, value]) => agent.lessons.some((l) => l.key === key && l.text !== value.trim()));
  const form = edits ?? formOf(agent.def);
  const role = roles.find((r) => r.id === form.role);
  const verify = (role?.kind ?? kindOf(form.role, roles)) === 'verify';
  const instructions = text ?? agent.text.text;
  const textChanged = instructions !== agent.text.text;
  const defChanged = formChanged(form, agent, verify);
  const changed = textChanged || defChanged || lessonEdits.length > 0;
  useEffect(() => {
    if (!storageKey) return;
    const draft: StoredAgentDraft = { text, restored, definition: edits, lessons: [...lessonDrafts] };
    drafts.set(storageKey, changed ? JSON.stringify(draft) : '');
  }, [storageKey, text, restored, edits, lessonDrafts, changed]);
  const change = (next: Partial<AgentForm>) => setEdits({ ...form, ...next });
  const saveChoice = async (changes: Partial<AgentForm>) => {
    const next = { ...formOf(agent.def), ...changes };
    const nextVerify = kindOf(next.role, roles) === 'verify';
    if (await changeDefinition(agent.id, definitionOf(next, nextVerify))) {
      setEdits((draft) => draft && { ...draft, ...changes });
    }
  };
  const discard = () => { setText(null); setEditing(false); setRestored(null); setEdits(null); setLessonDrafts(new Map()); };
  const anchor = useDraft({
    what: agent.def.name,
    persistent: !!project,
    changed,
    problem: !form.name.trim() ? 'Give the agent a name.' : notesProblem(form) ?? (lessonEdits.map(([, value]) => lessonTextProblem(value)).find((p) => p !== null) ?? null),
    discard,
    save: async () => {
      if (defChanged && !(await changeDefinition(agent.id, definitionOf(form, verify)))) return false;
      for (const [key, value] of lessonEdits) if (!(await changeLesson(agent.id, key, { text: value }))) return false;
      if (textChanged) {
        const saved = restored && instructions === restored.text ? await restoreVersion(agent.id, restored.version) : await changeInstructions(agent.id, instructions);
        if (!saved) return false;
        showVersion(String(saved.text.version));
      }
      discard();
      return true;
    },
  });
  const roleName = role?.name ?? agent.def.role;
  const notesPath = form.notes.trim() || defaultNotesPath(roleName);
  const answer = notes.find((row) => row.repo === agent.def.scope && row.path === notesPath);
  const repositoryNotes = project?.folders.some(({ isGit }) => isGit) ? <section className="project-repository-notes">
    <h3>Repository notes</h3>
    <p>Keep codebase facts here. Anyone who clones the repository can read them and change them by commit.</p>
    <label className="config-field">File in {project.name}<input className="form-control" value={form.notes} placeholder={defaultNotesPath(roleName)} onChange={(event) => change({ notes: event.target.value })} /></label>
    <p>{answer?.state === 'yes' ? 'Found in repository' : answer?.state === 'no' ? 'No notes file yet' : 'File status unavailable'}</p>
    {answer?.state === 'no' && <button className="secondary-button small" onClick={() => tabActions.openRepositoryNotes(`Study ${project.name} and draft ${notesPath} for the ${roleName} agent. Document what its role needs to know about this codebase, then open a pull request for review.`, project.id)}>Draft in a session</button>}
  </section> : null;
  const teach = <button type="button" className="primary-button small" onClick={() => project ? tabActions.openTeach(teachPrompt(agent.def.name, 'teach'), project.id, agent.id) : teachAgent(agent, scopes, 'teach')}><MessageSquare aria-hidden />{project ? 'Describe a change' : 'Teach this agent'}</button>;
  const content = <>
    <span ref={anchor} className="draft-anchor" />
    <nav className={project ? 'local-tabs' : 'detail-tabs'} aria-label="Agent sections">{AGENT_TABS.map((t) => <button type="button" key={t} className={project ? `local-tab${tab === t ? ' selected' : ''}` : undefined} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>{t}</button>)}</nav>
    {tab === 'Overview' ? (project ? <div className="reading"><h2>{roleName} for {project.name}</h2><h3>What done means</h3><p>{form.done}</p>{repositoryNotes}</div> : <AgentOverview agent={agent} factory={owner} roleName={roleName} scopes={scopes} />)
      : <div className="factory-page agent-tab"><div className={tab === 'Sessions' ? 'agent-history-page' : 'agent-columns'}><div className="agent-work">
        {tab === 'Knowledge' && <AgentKnowledge name={agent.def.name} version={agent.text.version} text={instructions} project={!!project} editing={editing || !!project} edit={() => setEditing(true)} change={setText} done={form.done} changeDone={(done) => change({ done })}
          lessons={<AgentLessons agent={agent} mode={agentLearning(agent, learning)} drafts={lessonDrafts} draft={draftLesson} fold={() => project ? tabActions.openTeach(teachPrompt(agent.def.name, 'fold'), project.id, agent.id) : teachAgent(agent, scopes, 'fold')} />} />}
        {tab === 'Versions' && <AgentVersions current={agent.text} versions={agent.versions} shown={Number(shownVersion)} show={(v) => showVersion(String(v))}
          restore={(v) => { setText(v.text); setRestored(v); setEditing(true); setTab('Knowledge'); }} />}
        {tab === 'Sessions' && <AgentSessions agentId={agent.id} />}
        {tab === 'Configuration' && <><AgentConfiguration form={form} change={change} roles={roles} scopes={scopes} verify={verify} factory={owner} served={notes.length} project={!!project} saveChoice={project ? (choice) => void saveChoice(choice) : undefined} />{project && <><label className="config-field">Learning from corrections<AgentLearningChoice agent={agent} mode={learning} /></label>{repositoryNotes}</>}
          <div className="agent-delete"><button type="button" className="secondary-button small" onClick={() => void removeAgent(agent, onBack)}><Trash2 aria-hidden />Delete agent</button></div></>}
      </div>{tab !== 'Sessions' && <div><AgentAside showFiles={!project || agent.files.length > 0} agentId={agent.id} version={agent.text.version} files={agent.files} showSessions={() => setTab('Sessions')} />{tab === 'Knowledge' && repositoryNotes}</div>}</div></div>}
    {(editing || changed || lessonDrafts.size > 0 || tab === 'Configuration') && <SaveBar watch={tab} />}
  </>;
  return project ? <div className="project-agents"><button className="secondary-button small" onClick={onBack}>Project agents</button><p className="project-agent-role">{project.name} · {roleName} agent</p><div className="project-agents-heading"><h2>{agent.def.name}</h2>{teach}</div>{content}</div>
    : <Floor factory={owner} section="teams" crumb={agent.def.name} eyebrow={`${owner.name} factory / agent`} title={agent.def.name} line={`Agent · ${owner.name} factory`} actions={teach}>{content}</Floor>;
}
