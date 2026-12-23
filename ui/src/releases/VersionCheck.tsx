// The Version check row of the Release lines settings (release-lines-plan.md, B.13): one button, and what the test of
// the source in the form found. The same row for a file, commands and tags.
import type { ReactNode } from 'react';
import type { ReleaseLineConfig, SourceCheck } from '@kestrel/agent-contract/projects';
import { SettingRow } from '../components/SettingRow.tsx';
import { versionSource } from './model.ts';
import type { Checked, SourceCheckState } from './useSourceCheck.ts';

/** What is running, with a way to stop it. */
export function Progress({ children, onCancel }: { children: ReactNode; onCancel: () => void }) {
  return (
    <div className="source-actions" role="status">
      {children}
      <button type="button" className="link-button" onClick={onCancel}>Cancel</button>
    </div>
  );
}

/** `a`, `b` and `c`. */
const codes = (names: readonly string[]) => names.map((name, n) => <span key={name}>{n > 0 && (n === names.length - 1 ? ' and ' : ', ')}<code>{name}</code></span>);

function Passed({ config, check }: { config: ReleaseLineConfig; check: Extract<SourceCheck, { state: 'passed' }> }) {
  if (check.tag !== undefined) {
    return (
      <div className="source-proof">
        <strong>{check.current === null ? `No release tag on ${check.branch} yet` : `Current version ${check.current} · ${check.branch}`}</strong>
        <span>A release of {check.test} would push <code>{check.tag}</code>.</span>
        <span className="form-note">Nothing was pushed. Choose the version later in Cut release.</span>
      </div>
    );
  }
  const source = config.version;
  // One file: the place in it. Several: each by name, the version file first.
  const several = check.files.length > 1;
  const places = source.from !== 'file' ? check.files
    : several ? [...check.files.filter(f => f === source.path), ...check.files.filter(f => f !== source.path)]
      : source.field ? [source.field] : check.files;
  return (
    <div className="source-proof">
      <strong>Current version {check.current} · {source.from === 'file' ? source.path : versionSource(config)}</strong>
      <span>In the copy, Kestrel wrote {check.test} to {codes(places)}{several && ','} and read back {check.test}.</span>
      <span className="form-note">Your files are unchanged. Choose the version later in Cut release.</span>
    </div>
  );
}

function Found({ config, checked, cancelled }: { config: ReleaseLineConfig; checked: Checked | null; cancelled: string | null }) {
  if (checked?.problem) return <span className="delegation-limit-problem">{checked.problem}</span>;
  if (checked?.check?.state === 'passed') return <Passed config={config} check={checked.check} />;
  if (checked?.check?.taken) return <span className="form-note">The tag {checked.check.taken} is on the host already, so a release could not create it. Enter a test value whose tag is free.</span>;
  if (checked?.check?.local) return <span className="form-note">The project’s checkout has a tag {checked.check.local} that is not on the host, so a release could not create it. Enter another test value, or delete that tag and test again.</span>;
  if (checked?.check) return <span className="form-note">The current version is {checked.check.current}. Kestrel can’t tell which version comes next, so enter a test value.</span>;
  if (cancelled) return <span className="form-note">{cancelled}</span>;
  return <span className="form-note">{config.version.from === 'tag' ? 'Check the tag a release would create before saving.' : 'Check that Kestrel can read and update the version before saving.'}</span>;
}

export function VersionCheck({ id, config, state, checked, ready, testValue, onTestValue, onTest }: {
  id: string; config: ReleaseLineConfig; state: SourceCheckState;
  /** The result, when it is for the source in the form. */
  checked: Checked | null;
  /** The source is filled in far enough to be tested. */
  ready: boolean;
  /** Asked for only when Kestrel cannot pick a value itself; null otherwise. Left blank for tags, Kestrel picks again: the tag in the way may be gone. */
  testValue: string | null; onTestValue: (value: string) => void; onTest: () => void;
}) {
  const tag = config.version.from === 'tag';
  const where = config.developBranch || (!tag && checked?.check?.branch) || 'the development branch';
  return <>
    <SettingRow label="Version check">
      <div className="source-actions">
        <button type="button" className="secondary-button small" disabled={state.running !== null || !ready || (!tag && testValue?.trim() === '')} onClick={onTest}>{checked ? 'Test again' : 'Test setup'}</button>
        <span className="form-note">{state.proposal && 'Agent proposal · '}{tag ? 'The test reads the project’s tags and never pushes one.' : `Tests run in a temporary copy of ${where}.`}</span>
      </div>
      <div aria-live="polite">
        {state.running === 'checking'
          ? <Progress onCancel={state.cancel}>{tag ? 'Checking tags…' : 'Testing in a scratch worktree…'}</Progress>
          : <Found config={config} checked={checked} cancelled={state.cancelled} />}
      </div>
    </SettingRow>
    {testValue !== null && (
      <SettingRow label="Test value" htmlFor={id}>
        <input id={id} className="form-control" spellCheck={false} autoComplete="off" value={testValue} onChange={e => onTestValue(e.target.value)} />
        <span className="form-note">Used only for this test. It is not saved or released.</span>
      </SettingRow>
    )}
  </>;
}
