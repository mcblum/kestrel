// A project's Settings tab → Release lines (docs/designs/release-lines-plan.md B.2; design/release-lines, approved
// 2026-12-22). "Track release lines" is the shared switch and saves as it is changed; the rest is a draft the screen's
// one Save bar saves or discards (useDraft). Each field says its problem in the library's words, and the patterns show
// the names they make. Kept in the account's settings, so it is the same on every computer of the account.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { nextVersions } from '@kestrel/release-lines';
import type { Project } from '@kestrel/agent-contract/core';
import type { ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { SettingRow } from '../components/SettingRow.tsx';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import '../styles/release-lines.css';
import { saveReleaseConfig, useReleaseConfigSource, useReleaseLines } from './client.ts';
import { configOf, draftOf, draftProblem, fieldProblems, FALLBACK_EXAMPLE, previews, sameConfig, STARTING_CONFIG, type ConfigDraft, type DraftField, type Example } from './settings-form.ts';

const NOTES_CHOICES: readonly (readonly [ConfigDraft['notesFor'], string])[] = [['every', 'Every release'], ['minor', 'Each new minor release'], ['none', 'Never']];

/** The newest line's next patch, so the previews show the names this project's next cut will make. */
function useExample(projectId: string, enabled: boolean): Example {
  const lines = useReleaseLines(enabled ? projectId : null).value;
  return useMemo(() => {
    if (lines.state !== 'ready') return FALLBACK_EXAMPLE;
    const newest = lines.value.find(l => l.newest) ?? lines.value.find(l => !l.develop);
    if (!newest) return FALLBACK_EXAMPLE;
    const next = newest.version ? nextVersions(newest.version, { kind: 'release', major: newest.major, minor: newest.minor }, { branchPattern: 'release/{major}.{minor}', prerelease: '' }) : null;
    const version = next?.ok ? next.value[0]?.version : undefined;
    return { major: newest.major, minor: newest.minor, version: version ?? newest.version ?? `${newest.major}.${newest.minor}.0` };
  }, [lines]);
}

function Editor({ project, stored }: { project: Project; stored: ReleaseLineConfig }) {
  const [draft, setDraft] = useState(() => draftOf(stored));
  useEffect(() => setDraft(draftOf(stored)), [stored]);
  const problems = fieldProblems(draft);
  const changed = !sameConfig(configOf(draft, stored.enabled), configOf(draftOf(stored), stored.enabled));
  const save = () => saveReleaseConfig(project.id, configOf(draft, stored.enabled));
  const anchor = useDraft({ what: 'Release lines', changed, problem: draftProblem(draft), save, discard: () => setDraft(draftOf(stored)) });
  const preview = previews(draft, useExample(project.id, stored.enabled));
  const id = (field: DraftField) => `release-lines-${project.id}-${field}`;
  const set = (field: DraftField) => (value: string) => setDraft(d => ({ ...d, [field]: value }));
  const text = (label: string, field: DraftField, placeholder = '', help?: ReactNode) => (
    <SettingRow label={label} htmlFor={id(field)} help={help}>
      <input id={id(field)} className="form-control" spellCheck={false} placeholder={placeholder} value={draft[field]}
        aria-invalid={problems[field] !== undefined} aria-describedby={problems[field] || preview[field] ? `${id(field)}-note` : undefined}
        onChange={e => set(field)(e.target.value)} />
      {problems[field]
        ? <span id={`${id(field)}-note`} className="delegation-limit-problem" role="alert">{problems[field]}</span>
        : preview[field] && <span id={`${id(field)}-note`} className="form-note">Example · {preview[field]}</span>}
    </SettingRow>
  );
  return (
    <div className="release-lines-settings">
      {text('Development branch', 'developBranch', 'The project’s base branch', <p>Where changes land first and next-version work happens. Leave it empty for the project’s base branch (Settings tab → Git).</p>)}
      {text('Release branch pattern', 'branchPattern', 'release/{major}.{minor}', <p>How the project names a release line’s branch. Use {'{major}'} and {'{minor}'}, each once, with fixed text such as release/.</p>)}
      <SettingRow label="Read version from" htmlFor={id('versionFrom')}>
        <select id={id('versionFrom')} className="form-control" value={draft.versionFrom} onChange={e => set('versionFrom')(e.target.value)}>
          <option value="file">JSON file</option>
          <option value="tag">Git tag</option>
        </select>
        {draft.versionFrom === 'tag' && <span className="form-note">Versions come from tags, which you or the project’s CI create. Kestrel shows these lines but does not cut releases on them.</span>}
      </SettingRow>
      {draft.versionFrom === 'file' ? <>
        {text('Version file', 'versionPath', 'package.json')}
        {text('JSON field', 'versionField', 'version')}
      </> : text('Tag pattern', 'tagPattern', 'v{version}')}
      {text('Prerelease label (optional)', 'prerelease', 'beta', <p>Cutting on the development branch proposes the next prerelease with this label, such as 1.5.0-beta.2.</p>)}
      <SettingRow label="Start release notes" htmlFor={id('notesFor')}>
        <select id={id('notesFor')} className="form-control" value={draft.notesFor} onChange={e => set('notesFor')(e.target.value)}>
          {NOTES_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </SettingRow>
      {draft.notesFor !== 'none' && text('Notes file', 'notesPath', 'notes/{version}.md', <p>The file a cut starts, with its title line only. Use {'{version}'}, {'{major}'} and {'{minor}'}.</p>)}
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
