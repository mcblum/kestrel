// New session's session presets (design/session-presets/, approved): a caret on the question folds the list of presets
// under it, each naming its project; an editor in place, and the summary above the message box. Applying a preset changes this draft
// only (shared/session-presets.ts); nothing starts until the message is sent. The presets are the account's
// (session-presets/api.ts), held once through useResource; whether the list is shown is one choice for every New
// session draft (`remembered.presetsHidden`).
import { useState, type ReactNode } from 'react';
import { ChevronDown, GitBranch, Pencil, Pin, Plus, X } from 'lucide-react';
import { tagColour } from '@kestrel/navigation';
import { TAG_MAX, addTag, hasTag, parseTag, removeTag } from '@kestrel/session-tags';
import { PRESET_NAME_MAX, PRESET_TAGS_MAX, SESSION_PRESETS_MAX, type SessionPreset } from '@kestrel/agent-contract';
import type { GitChoices } from '@kestrel/git-defaults';
import type { ShownAgent } from '@kestrel/factories';
import type { ModelPreset } from '@kestrel/agent-contract';
import type { Controls } from '@kestrel/agent-contract/sidebar';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import { useResource } from '../data/resources.ts';
import { act, call, putResource } from '../store.ts';
import { tabActions, useTabs } from '../tabsStore.ts';
import { useHereProjects } from '../awayProjects.ts';
import { defaultFolder } from '@kestrel/agent-contract/projects';
import type { Project } from '@kestrel/agent-contract/core';
import { useSessionChoices } from './useSessionAgent.ts';
import { tintFor, useColours } from '../colours.ts';
import { useKnownTags } from './SessionTags.tsx';
import { ProjectChoicePicker } from './ProjectPicker.tsx';
import { askDialog } from './askDialog.ts';
import { usePresetText } from './controls/usePresetText.ts';
import '../styles/session-presets.css';

export const SESSION_PRESETS_PATH = '/api/session-presets';
const NONE: readonly SessionPreset[] = [];
const asPresets = (raw: unknown): Sourced<readonly SessionPreset[]> => {
  const list = (raw as { presets?: unknown })?.presets;
  return ready(Array.isArray(list) ? (list as SessionPreset[]) : NONE);
};

/** Every session preset this computer can show; null until they have been read. */
export function useSessionPresets(): readonly SessionPreset[] | null {
  const held = useResource(SESSION_PRESETS_PATH, asPresets).value;
  return held.state === 'ready' ? held.value : null;
}

/** The presets once asked for: none when they could not be read, null only while they are being read. */
export function useSessionPresetsSettled(): readonly SessionPreset[] | null {
  const held = useResource(SESSION_PRESETS_PATH, asPresets).value;
  return held.state === 'ready' ? held.value : held.state === 'unavailable' ? NONE : null;
}

/** Save one; the list the server stored comes back, or null after a refusal shown as the app's error. */
async function savePreset(preset: SessionPreset): Promise<readonly SessionPreset[] | null> {
  const stored = await act(() => call<{ presets: SessionPreset[] }>(SESSION_PRESETS_PATH, { method: 'PUT', body: JSON.stringify({ preset }) }));
  if (!stored) return null;
  putResource(SESSION_PRESETS_PATH, ready(stored.presets));
  return stored.presets;
}

async function deletePreset(id: string): Promise<boolean> {
  const stored = await act(() => call<{ presets: SessionPreset[] }>(`${SESSION_PRESETS_PATH}/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  if (stored) putResource(SESSION_PRESETS_PATH, ready(stored.presets));
  return Boolean(stored);
}

type RunnerOf = Pick<SessionPreset, 'projectAgent' | 'agent' | 'model' | 'effort' | 'fast'> & { projectId?: string | null };

/** Who runs a preset: its named agent in its own project (and the model that agent runs on), else the agent and model it names. */
export function usePresetRunner(): (preset: RunnerOf, choices?: readonly ShownAgent[]) => string {
  const describe = usePresetText();
  const { choicesFor } = useSessionChoices();
  return (preset, given) => {
    if (preset.projectAgent) {
      const choices = given ?? choicesFor(preset.projectId ?? null);
      const agent = choices.find((c) => c.id === preset.projectAgent);
      if (!agent) return 'Agent unavailable';
      return agent.runner ? `${agent.name} · ${modelPart(describe(agent.runner))}` : agent.name;
    }
    return describe(preset);
  };
}
/** "Claude · Opus · High effort" without the agent, for a named agent whose name already says who it is. */
const modelPart = (detail: string) => detail.split(' · ').slice(1).join(' · ') || detail;

// ---- tags -----------------------------------------------------------------------------------

function TagChips({ tags, onChange, label = 'tag' }: { tags: readonly string[]; onChange?: (next: readonly string[]) => void; label?: string }) {
  const colours = useColours();
  const known = useKnownTags();
  const [adding, setAdding] = useState(false);
  return (
    <>
      {tags.map((tag) => {
        const tint = tintFor(tagColour(colours, tag));
        return (
          <span key={tag} className={`tag-chip${tint.className}`} style={tint.style}>
            <span className="sp-tag-text">{tag}</span>
            {onChange && (
              <button type="button" className="tag-chip-remove" aria-label={`Remove the tag ${tag}`} title="Remove tag" onClick={() => onChange(removeTag(tags, tag))}>
                <X aria-hidden />
              </button>
            )}
          </span>
        );
      })}
      {onChange && tags.length < PRESET_TAGS_MAX && (adding ? (
        <span className="tag-input-wrap">
          <input
            autoFocus
            className="inline-input tag-input"
            aria-label="New tag"
            placeholder="Tag"
            list="session-preset-tags"
            maxLength={TAG_MAX}
            onBlur={() => setAdding(false)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key !== 'Enter' && e.key !== 'Escape') return;
              e.preventDefault();
              const parsed = parseTag(e.currentTarget.value);
              if (e.key === 'Enter' && 'tag' in parsed) onChange(addTag(tags, parsed.tag));
              setAdding(false);
            }}
          />
          <datalist id="session-preset-tags">
            {known.filter((t) => !hasTag(tags, t)).map((t) => <option key={t} value={t} />)}
          </datalist>
        </span>
      ) : (
        <button type="button" className="tag-add" title={`Add a ${label}`} onClick={() => setAdding(true)}>
          <Plus aria-hidden />
          tag
        </button>
      ))}
    </>
  );
}

// ---- the editor -----------------------------------------------------------------------------

type Runner = Pick<SessionPreset, 'projectAgent' | 'agent' | 'model' | 'effort' | 'fast'>;
interface RunnerChoice {
  key: string;
  label: string;
  runner: Runner;
}

const runnerKey = (r: Runner) => (r.projectAgent ? `agent:${r.projectAgent}` : `plain:${r.agent}|${r.model}|${r.effort}|${r.fast ? 1 : 0}`);

/** What the Agent and model select offers: the project's named agents, the model presets, and the preset's own runner. */
function useRunnerChoices(own: Runner, agents: readonly ShownAgent[], presets: readonly ModelPreset[]): RunnerChoice[] {
  const describe = usePresetText();
  const runnerOf = usePresetRunner();
  const out: RunnerChoice[] = agents.map((a) => ({
    key: `agent:${a.id}`,
    label: a.runner ? `${a.name} · ${modelPart(describe(a.runner))}` : a.name,
    runner: { projectAgent: a.id, agent: a.runner?.agent ?? own.agent, model: a.runner?.model ?? own.model, effort: a.runner?.effort ?? own.effort, fast: a.runner?.fast ?? own.fast },
  }));
  for (const p of presets) {
    const runner = { projectAgent: null, agent: p.agent, model: p.model, effort: p.effort, fast: p.fast };
    if (!out.some((c) => c.key === runnerKey(runner))) out.push({ key: runnerKey(runner), label: `${p.name} · ${describe(p)}`, runner });
  }
  if (!out.some((c) => c.key === runnerKey(own))) out.unshift({ key: runnerKey(own), label: runnerOf(own, agents), runner: own });
  return out;
}

interface EditorProps {
  initial: SessionPreset;
  isNew: boolean;
  /** The projects a preset can start in: this computer's git projects. */
  projects: readonly Project[];
  modelPresets: readonly ModelPreset[];
  onSaved: (preset: SessionPreset) => void;
  onDeleted: (id: string) => void;
  onCancel: () => void;
}

const branchesPath = (projectId: string, folderId: string | null) =>
  `/api/git-defaults/choices?project=${encodeURIComponent(projectId)}&folder=${encodeURIComponent(folderId ?? '')}`;

function PresetEditor({ initial, isNew, projects, modelPresets, onSaved, onDeleted, onCancel }: EditorProps) {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const { choicesFor } = useSessionChoices();
  // The named agents offered are the chosen project's own.
  const agents = value.projectId !== null ? choicesFor(value.projectId) : [];
  const choices = useRunnerChoices(value, agents, modelPresets);
  const chosen = runnerKey(value);
  const scoped = value.projectId !== null;
  const { choices: branches, problem: branchProblem } = useBranches(scoped ? branchesPath(value.projectId!, value.folderId) : null);
  const projectName = scoped ? projects.find((p) => p.id === value.projectId)?.name ?? 'this project' : 'Unscoped';
  const projectChoices = [
    ...projects.map((p) => ({ value: p.id, label: p.name, folders: p.folders })),
    { value: '', label: 'Unscoped', detail: <small>No repository, so no branch</small>, folders: [{ path: 'no repository' }] },
  ];
  // Another project: its default folder, and a named agent of the old project gives way to the agent and model it ran on.
  const chooseProject = (picked: string) => {
    const projectId = picked || null;
    if (projectId === value.projectId) return;
    const keepsAgent = projectId !== null && value.projectAgent !== null && choicesFor(projectId).some((a) => a.id === value.projectAgent);
    setValue({ ...value, projectId, folderId: null, ...(keepsAgent ? {} : { projectAgent: null }) });
  };
  const branchChoices = [...new Set([...(branches?.branches ?? []), ...(value.startBranch ? [value.startBranch] : [])])].map((name) => ({ value: name, label: name, mark: <GitBranch size={13} /> }));
  const canSave = Boolean(value.name.trim() && (value.projectId === null || value.startBranch)) && !saving;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const stored = await savePreset({ ...value, name: value.name.trim() });
      const saved = stored?.find((p) => p.id === value.id);
      if (saved) onSaved(saved);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!(await askDialog(`“${initial.name}” is removed from New session on every computer of your account. Sessions started from it are not changed.`, 'Delete preset'))) return;
    if (await deletePreset(initial.id)) onDeleted(initial.id);
  };
  return (
    <form
      className="sp-editor"
      aria-label={isNew ? 'New preset' : `Edit preset ${initial.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <strong className="sp-editor-title">{isNew ? 'New preset' : 'Edit preset'}</strong>
      <label>
        Name
        <input autoFocus required maxLength={PRESET_NAME_MAX} value={value.name} onChange={(e) => setValue({ ...value, name: e.target.value })} />
      </label>
      <div className="sp-field">
        <label htmlFor="session-preset-project">Project</label>
        <ProjectChoicePicker
          id="session-preset-project"
          choices={projectChoices}
          value={value.projectId ?? ''}
          selectedLabel={projectName}
          onSelect={chooseProject}
        />
      </div>
      <label>
        Agent and model
        <select value={chosen} onChange={(e) => {
          const pick = choices.find((c) => c.key === e.target.value);
          if (pick) setValue({ ...value, ...pick.runner });
        }}>
          {choices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
      </label>
      {scoped && <div className="sp-field">
        <label htmlFor="session-preset-branch">Start worktree from</label>
        <ProjectChoicePicker
          id="session-preset-branch"
          label="Start worktree from"
          dialogLabel="Choose a branch"
          noun="branch"
          searchLabel="Search branches"
          listLabel="Branches"
          choices={branchChoices}
          value={value.startBranch}
          selectedLabel={value.startBranch || (branches ? 'Choose a branch…' : 'Reading branches…')}
          onSelect={(startBranch) => setValue({ ...value, startBranch })}
        />
        {branchProblem && <small className="sp-problem">{branchProblem}</small>}
        {branches && value.startBranch && !branches.branches.includes(value.startBranch) && (
          <small className="sp-problem">{value.startBranch} is not among {projectName}’s branches here. Choose another, or it is looked for on the remote when the session starts.</small>
        )}
      </div>}
      <label className="sp-pin-choice">
        <input type="checkbox" checked={value.pinned} onChange={(e) => setValue({ ...value, pinned: e.target.checked })} />
        Pin new sessions
      </label>
      <div className="sp-field">
        <span>Tags for new sessions</span>
        <div className="sp-tag-line">
          <TagChips tags={value.tags} onChange={(tags) => setValue({ ...value, tags: [...tags] })} />
        </div>
      </div>
      <footer className="interaction-card-actions sp-editor-foot">
        {!isNew && <button type="button" className="secondary-button small sp-delete" onClick={() => void remove()}>Delete preset</button>}
        <button type="button" className="secondary-button small" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button small" disabled={!canSave}>{saving ? 'Saving…' : 'Save and apply'}</button>
      </footer>
    </form>
  );
}

// ---- the list -------------------------------------------------------------------------------

/** Whether New session's presets list is folded: one choice for every New session draft, kept across restarts. */
export function usePresetsHidden(): boolean {
  return useTabs((v) => Boolean(v.remembered.presetsHidden));
}

/** The caret beside the question that folds the presets list, so the question stays put either way. */
export function SessionPresetsCaret() {
  const hidden = usePresetsHidden();
  return (
    <button type="button" className="sp-caret" aria-expanded={!hidden} aria-label={hidden ? 'Show session presets' : 'Hide session presets'}
      title={hidden ? 'Show session presets' : 'Hide session presets'} onClick={() => tabActions.setPresetsHidden(!hidden)}>
      <ChevronDown size={18} aria-hidden />
    </button>
  );
}

/** The projects a preset can start in: this computer's projects whose default folder is a git repository. */
export function usePresetProjects(): readonly Project[] {
  return useHereProjects().filter((p) => defaultFolder(p)?.isGit === true);
}

interface ShelfProps {
  /** The draft; its project's presets are listed first and a new preset starts in it. */
  draft: Controls;
  presets: readonly SessionPreset[] | null;
  modelPresets: readonly ModelPreset[];
  hidden: boolean;
  apply: (preset: SessionPreset | null) => void;
  /** Return focus to the task. */
  focusTask: () => void;
}

/** A fresh preset from the draft as it is: its project (Unscoped unless that can cut a worktree), agent and model, its pin, no branch yet. */
function presetFromDraft(draft: Controls, projectId: string | null, runner: Runner): SessionPreset {
  const sameProject = projectId !== null && projectId === draft.projectId;
  return { id: crypto.randomUUID(), name: '', projectId, folderId: sameProject ? draft.folderId ?? null : null, ...runner, ...(sameProject ? {} : { projectAgent: null }), startBranch: '', pinned: Boolean(draft.pinned), tags: [...(draft.tags ?? [])] };
}

/** Every preset, the draft's project's first, each kept in name order. */
export function presetsInOrder(presets: readonly SessionPreset[], projectId: string | null): SessionPreset[] {
  // The draft's own project (or Unscoped) first.
  return [...presets.filter((p) => p.projectId === projectId), ...presets.filter((p) => p.projectId !== projectId)];
}

export function SessionPresetShelf({ draft, presets, modelPresets, hidden, apply, focusTask }: ShelfProps) {
  const [editing, setEditing] = useState<SessionPreset | null>(null);
  const describe = usePresetRunner();
  const projects = usePresetProjects();
  const allProjects = useHereProjects();
  const list = presetsInOrder(presets ?? NONE, draft.projectId);
  const draftRunner: Runner = { projectAgent: draft.projectAgent ?? null, agent: draft.agent, model: draft.model, effort: draft.effort ?? '', fast: Boolean(draft.fast) };
  const close = () => {
    setEditing(null);
    focusTask();
  };

  if (hidden) return null;
  if (editing) {
    const isNew = !list.some((p) => p.id === editing.id);
    // The preset's own project stays offered even if it is not a git repository here any more.
    const offered = projects.some((p) => p.id === editing.projectId) ? projects : [...allProjects.filter((p) => p.id === editing.projectId), ...projects];
    return (
      <PresetEditor
        key={editing.id}
        initial={editing}
        isNew={isNew}
        projects={offered}
        modelPresets={modelPresets}
        onCancel={close}
        onSaved={(saved) => {
          setEditing(null);
          apply(saved);
          focusTask();
        }}
        onDeleted={(id) => {
          setEditing(null);
          if (draft.sessionPreset === id) apply(null);
          focusTask();
        }}
      />
    );
  }

  const newPreset = () => {
    const current = list.find((p) => p.id === draft.sessionPreset);
    const projectId = projects.some((p) => p.id === draft.projectId) ? draft.projectId : null;
    setEditing(current ? { ...current, id: crypto.randomUUID(), name: '' } : presetFromDraft(draft, projectId, draftRunner));
  };
  // The limit counts the account's presets; one of a project this computer lacks is not listed, so the server has the last word.
  const full = list.length >= SESSION_PRESETS_MAX;
  const projectName = (id: string | null) => (id === null ? 'Unscoped' : allProjects.find((p) => p.id === id)?.name ?? 'Project not on this computer');
  return (
    <section className="sp-shelf" aria-label="Session presets">
      {presets === null && <p className="muted sp-empty">Reading presets…</p>}
      {presets !== null && list.length === 0 && <p className="muted sp-empty">Save a project, starting branch, agent, pin and tags to start sessions from.</p>}
      {list.map((p) => {
        const active = p.id === draft.sessionPreset;
        return (
          <div className="sp-entry" key={p.id}>
            <button type="button" className="sp-pick" aria-pressed={active} onClick={() => {
              apply(active ? null : p);
              focusTask();
            }}>
              <span>
                <span className="sp-name">
                  <strong>{p.name}</strong>
                  {p.pinned && <Pin size={13} aria-label="Pinned" role="img" />}
                  <TagChips tags={p.tags} />
                </span>
                <span className="sp-sub">{projectName(p.projectId)} · {describe(p)}</span>
              </span>
              <span className="sp-base">
                {p.startBranch && (
                  <span className="sp-from">
                    <GitBranch size={14} aria-hidden />
                    {p.startBranch}
                  </span>
                )}
                {active && <span className="sp-applied">Applied to this draft</span>}
              </span>
            </button>
            <button type="button" className="sp-modify" aria-label={`Edit ${p.name}`} title={`Edit ${p.name}`} onClick={() => setEditing(p)}>
              <Pencil size={14} aria-hidden />
            </button>
          </div>
        );
      })}
      <footer className="sp-shelf-foot">
        <button type="button" className="secondary-button small" onClick={newPreset} disabled={full}
          title={full ? `There are at most ${SESSION_PRESETS_MAX} session presets. Delete one to add another.` : undefined}>
          <Plus aria-hidden />
          New preset
        </button>
      </footer>
    </section>
  );
}

function useBranches(path: string | null): { choices: GitChoices | null; problem: string | null } {
  const held = useResource(path, asChoices).value;
  if (held.state === 'ready') return { choices: held.value, problem: null };
  if (held.state === 'unavailable') return { choices: { remotes: [], branches: [], automaticBranch: null }, problem: held.reason };
  return { choices: null, problem: null };
}
const asChoices = (raw: unknown): Sourced<GitChoices> => {
  const r = raw as Partial<GitChoices>;
  return ready({ remotes: Array.isArray(r?.remotes) ? r.remotes : [], branches: Array.isArray(r?.branches) ? r.branches : [], automaticBranch: typeof r?.automaticBranch === 'string' ? r.automaticBranch : null });
};

// ---- the summary above the message box -------------------------------------------------------

/** The effective branch, pin and tags of the draft, with Clear preset when a preset is applied. */
export function SessionPresetSummary({ draft, problem, onClear }: { draft: Controls; problem: string | null; onClear: () => void }): ReactNode {
  if (!draft.sessionPreset && !draft.pinned) return null;
  return (
    <div className="sp-confirmation" role="status">
      <div className="sp-details">
        {draft.startBranch && (
          <span className="sp-from">
            <GitBranch size={14} aria-hidden />
            <span>New worktree from <strong>{draft.startBranch}</strong></span>
          </span>
        )}
        {draft.pinned && (
          <span className="sp-from">
            <Pin size={13} aria-hidden />
            Pinned
          </span>
        )}
        {draft.tags && draft.tags.length > 0 && <TagChips tags={draft.tags} />}
        {problem && <span className="sp-problem">{problem}</span>}
      </div>
      {draft.sessionPreset && (
        <button type="button" className="secondary-button small" onClick={onClear}>Clear preset</button>
      )}
    </div>
  );
}
