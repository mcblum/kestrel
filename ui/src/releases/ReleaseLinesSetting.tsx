// A project's Settings tab → Release lines (docs/designs/release-lines-plan.md B.2; design/release-lines, approved
// 2026-12-22). "Track release lines" is the shared switch and saves as it is changed; the rest is a draft the screen's
// one Save bar saves or discards (useDraft). Each field says its problem in the library's words, and the patterns show
// the names they make. A version source is saved only once it passed its own check (B.13): the Save bar tests one that
// has not, then saves it. An agent can prepare it. Kept in the account's settings, so it is the same on every computer of the account.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { FIELD_HINTS, nextVersions, VERSION_PRESETS, VERSION_VARIABLE } from '@kestrel/release-lines';
import type { Project } from '@kestrel/agent-contract/core';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { useCardMinimized } from '../cardMinimized.ts';
import { SettingRow } from '../components/SettingRow.tsx';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import '../styles/release-lines.css';
import { saveReleaseConfig, useReleaseConfigSource, useReleaseLines } from './client.ts';
import { Progress, VersionCheck } from './VersionCheck.tsx';
import { useSourceCheck } from './useSourceCheck.ts';
import {
  checkable, checkKey, COMMANDS, configOf, draftOf, draftProblem, fieldProblems, FALLBACK_EXAMPLE, presetNamed, previews, sameConfig, setupConfig, sourceFields, STARTING_CONFIG, TAG, valueNeeded, withSource,
  type ConfigDraft, type DraftField, type Example,
} from './settings-form.ts';

const NOTES_CHOICES: readonly (readonly [ConfigDraft['notesFor'], string])[] = [['every', 'Every release'], ['minor', 'Each new minor release'], ['none', 'Never']];

/** The newest line's next patch, so the previews show the names this project's next cut will make. */
function useExample(projectId: string, enabled: boolean): Example {
  const lines = useReleaseLines(enabled ? projectId : null).value;
  return useMemo(() => {
    if (lines.state !== 'ready') return FALLBACK_EXAMPLE;
    const newest = lines.value.find(l => l.newest) ?? lines.value.find(l => !l.develop);
    if (!newest) return FALLBACK_EXAMPLE;
    const line = newest.fixed ? { kind: 'fixed' as const } : { kind: 'release' as const, major: newest.major, minor: newest.minor };
    const next = newest.version ? nextVersions(newest.version, line, { branchPattern: 'release/{major}.{minor}', prerelease: '' }) : null;
    const version = next?.ok ? next.value[0]?.version : undefined;
    if (newest.fixed) return { ...FALLBACK_EXAMPLE, version: version ?? newest.version ?? FALLBACK_EXAMPLE.version };
    return { major: newest.major, minor: newest.minor, version: version ?? newest.version ?? `${newest.major}.${newest.minor}.0` };
  }, [lines]);
}

/** Blank fields a source has just asked for: the Save bar says what is missing, and nothing is marked as wrong yet. */
const ASKED: ReadonlySet<DraftField> = new Set(['readCommand', 'setCommand', 'versionFiles']);
const FOLDED: readonly DraftField[] = ['developBranch', 'prerelease', 'notesPath'];

const TEST_AND_SAVE = { label: 'Test and save', busy: 'Testing…' };

const BRANCH_HELP = <p>The branch each release line lives on. Use {'{major}'} and {'{minor}'}, each once, for a branch per version series, such as release/{'{major}.{minor}'}. For one lasting release branch, enter its name, such as stable.</p>;

function Editor({ project, stored }: { project: Project; stored: ReleaseLineConfig }) {
  const saved = useMemo(() => draftOf(stored), [stored]);
  const [draft, setDraft] = useState(saved);
  const [value, setValue] = useState('');
  useEffect(() => setDraft(saved), [saved]);
  // The proposal's source goes into the draft as it is then; every other choice stays as typed.
  const check = useSourceCheck(project.id, proposed => setDraft(d => ({ ...d, ...sourceFields(proposed.version) })));
  const [expanded, setExpanded] = useCardMinimized(`release-lines.options.${project.id}`);

  const config = configOf(draft, stored.enabled);
  const key = checkKey(config);
  const checked = check.checked?.key === key ? check.checked : null;
  const problems = fieldProblems(draft);
  const changed = !sameConfig(config, configOf(saved, stored.enabled));
  // Settings already kept stay as they are; a source is only saved once it passed its own check.
  const tested = checked?.check?.state === 'passed' || key === checkKey(stored);
  const [asksValue, setAsksValue] = useState(false);
  const asked = checked?.check?.state === 'needs-value' ? valueNeeded(checked.check) : null;
  const needsValue = asked !== null;
  useEffect(() => { if (needsValue) setAsksValue(true); }, [needsValue]);

  const forget = () => {
    check.reset();
    setAsksValue(false);
    setValue('');
  };
  const edit = (next: ConfigDraft) => {
    setDraft(next);
    if (checkKey(configOf(next, stored.enabled)) !== key) forget();
  };
  // What is on the form once a test is over: a field the source does not read may have been edited while it ran.
  const latest = useRef(draft);
  latest.current = draft;
  const runTest = () => check.test(config, (asksValue && value.trim()) || undefined);
  const save = async (): Promise<boolean> => {
    if (tested) return saveReleaseConfig(project.id, config);
    const found = await runTest();
    const next = configOf(latest.current, stored.enabled);
    // Only the source that passed is saved: one edited, or replaced by newly loaded settings, meanwhile is tested again.
    if (found?.check?.state !== 'passed' || found.key !== checkKey(next) || draftProblem(latest.current)) return false;
    return saveReleaseConfig(project.id, next);
  };
  // A tag may be free by now, so only a file or commands cannot be tested again without a value.
  const missingValue = !tested && needsValue && draft.source !== TAG && !value.trim();
  const failure = checked?.problem ?? asked;
  const anchor = useDraft({
    what: 'Release lines', changed, blocked: check.running !== null, problem: draftProblem(draft) ?? (missingValue ? asked : null),
    ...(tested ? {} : { action: TEST_AND_SAVE, failure: failure && `Not saved. ${failure}` }),
    save,
    discard: () => {
      setDraft(saved);
      forget();
    },
  });

  const preview = previews(draft, useExample(project.id, stored.enabled));
  const id = (field: DraftField | 'testValue') => `release-lines-${project.id}-${field}`;
  const set = (field: DraftField) => (text: string) => edit({ ...draft, [field]: text });
  const text = (label: string, field: DraftField, { placeholder = '', help, note }: { placeholder?: string; help?: ReactNode; note?: string } = {}) => {
    const problem = ASKED.has(field) && !draft[field].trim() ? undefined : problems[field];
    const under = [note, preview[field] && `Example · ${preview[field]}`].filter(Boolean).join(' ');
    return (
      <SettingRow label={label} htmlFor={id(field)} help={help}>
        <input id={id(field)} className="form-control" spellCheck={false} placeholder={placeholder} value={draft[field]}
          aria-invalid={problem !== undefined} aria-describedby={problem || under ? `${id(field)}-note` : undefined}
          onChange={e => set(field)(e.target.value)} />
        {problem
          ? <span id={`${id(field)}-note`} className="delegation-limit-problem" role="alert">{problem}</span>
          : under && <span id={`${id(field)}-note`} className="form-note">{under}</span>}
      </SettingRow>
    );
  };

  const tag = draft.source === TAG;
  const preset = presetNamed(draft.source);
  const hint = FIELD_HINTS[preset.format];
  // A tag project has no prereleases or notes to set, but a label kept from before can still be seen and removed.
  const labels = !tag || saved.prerelease !== '' || draft.prerelease !== '';
  // A field that stops the save is never folded away.
  const open = expanded || FOLDED.some(f => problems[f]);
  const Arrow = open ? ChevronDown : ChevronRight;
  const agentRuns = check.running === 'inspecting' || check.running === 'testing';
  return (
    <div className="release-lines-settings">
      {agentRuns
        ? <Progress onCancel={check.cancel}>{check.running === 'testing' ? 'Testing the proposal in a scratch worktree…' : `Inspecting ${project.name}…`}</Progress>
        : <div className="source-actions">
          <button type="button" className="secondary-button small" disabled={check.running !== null} onClick={() => void check.setUp(setupConfig(draft))}>Ask agent to set up</button>
          <span role="status" className="form-note">{check.agentStatus ?? 'The agent inspects the repository and tests a draft. Only you can save it.'}</span>
        </div>}
      <SettingRow label="Version source" htmlFor={id('source')}>
        <select id={id('source')} className="form-control" value={draft.source} onChange={e => edit(withSource(draft, e.target.value, saved))}>
          <optgroup label="File presets">{VERSION_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
          <option value={COMMANDS}>Custom commands</option>
          <option value={TAG}>Git tags only</option>
        </select>
        <span className="form-note">{tag ? 'A release pushes a Git tag directly. No files or pull request.' : 'A release opens a pull request against the release branch.'}</span>
      </SettingRow>
      {draft.source === COMMANDS ? <>
        {text('Read command', 'readCommand', { note: 'Print the current version on one line.' })}
        {text('Set command', 'setCommand', { note: `Kestrel passes the new version in ${VERSION_VARIABLE}.` })}
        {text('Version files', 'versionFiles', { note: 'Separate repository paths with commas.' })}
      </> : tag ? text('Tag pattern', 'tagPattern', { placeholder: 'v{version}', note: 'Use {version} once.' }) : <>
        {text('Version file', 'versionPath', { placeholder: preset.path })}
        {hint && text(hint.label, 'versionField', { placeholder: hint.example })}
      </>}
      <VersionCheck id={id('testValue')} config={config} state={check} checked={checked} ready={checkable(draft, problems)}
        testValue={asksValue ? value : null} onTestValue={next => { setValue(next); if (!needsValue) check.reset(); }}
        onTest={() => void runTest()} />
      {text('Release branch', 'branchPattern', { placeholder: 'release/{major}.{minor}', help: BRANCH_HELP })}
      <div className="source-actions">
        <button type="button" className="link-button source-fold" aria-expanded={open} onClick={() => setExpanded(!open)}>
          <Arrow size={14} aria-hidden />{tag ? 'Development branch' : 'Development branch, prereleases and notes'}
        </button>
      </div>
      {open && <>
        {text('Development branch', 'developBranch', { placeholder: 'The project’s base branch', help: <p>Where changes land first and next-version work happens. Leave it empty for the project’s base branch (Settings tab → Git).</p> })}
        {labels && text('Prerelease label (optional)', 'prerelease', { placeholder: 'beta', help: <p>Cutting on the development branch proposes the next prerelease with this label, such as 1.5.0-beta.2.</p> })}
        {!tag && <SettingRow label="Start release notes" htmlFor={id('notesFor')}>
          <select id={id('notesFor')} className="form-control" value={draft.notesFor} onChange={e => set('notesFor')(e.target.value)}>
            {NOTES_CHOICES.map(([choice, label]) => <option key={choice} value={choice}>{label}</option>)}
          </select>
        </SettingRow>}
        {!tag && draft.notesFor !== 'none' && text('Notes file', 'notesPath', { placeholder: 'notes/{version}.md', help: <p>The file a cut starts, with its title line only. Use {'{version}'}, {'{major}'} and {'{minor}'}.</p> })}
      </>}
      <span ref={anchor} className="draft-anchor" />
    </div>
  );
}

export function ReleaseLinesSetting({ project }: { project: Project }) {
  const loaded = useReleaseConfigSource(project.id).value;
  const [pending, setPending] = useState<boolean | null>(null);
  if (loaded.state !== 'ready') return <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>;
  const stored = loaded.value;
  // The switch shows the click at once; the stored settings replace it when the server answers, or put it back.
  const enabled = pending ?? !!stored?.enabled;
  const toggle = (on: boolean) => {
    setPending(on);
    void saveReleaseConfig(project.id, { ...(stored ?? STARTING_CONFIG), enabled: on }).finally(() => setPending(null));
  };
  return (
    <>
      <label className="tag-rule-switch">
        <input type="checkbox" checked={enabled} onChange={e => toggle(e.target.checked)} />
        Track release lines
      </label>
      {enabled && stored?.enabled && <Editor key={project.id} project={project} stored={stored} />}
    </>
  );
}
