// The three release-line dialogs (design/release-lines, approved 2026-12-22), each on the shipped DialogShell: Also ship
// to… (which lines a merged change goes to), Cut release (open the request that sets a line's next version, which the
// person chooses) and Start release line (create its branch on the remote, for a chosen version at a chosen commit). Every one only asks; the work is the client's
// (client.ts), which shows it at once and runs it behind. The same for a project held on another computer.
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { GitBranch, GitPullRequestArrow, Tag } from 'lucide-react';
import type { HostKind } from '@kestrel/agent-contract/core';
import { hostTerms } from '@kestrel/agent-contract/core';
import type { ReleaseLineConfig, ReleaseLineView, ReleaseRequestRef, UnreleasedChange } from '@kestrel/agent-contract/projects';
import { DialogShell } from '../components/DialogShell.tsx';
import '../styles/pull-request.css';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { backportStarted, cutRelease, startBackports, startReleaseLine, useReleaseActivity, useReleaseLines, type ReleaseActivity } from './client.ts';
import { CommitPicker } from './CommitPicker.tsx';
import { backportWords, cutDraft, cutWords, refText, shipTargets, startDraft, versionSource, type CutPlan, type OutcomeWords, type StartPlan } from './model.ts';
import { openSession } from '../route.ts';
import { openProjectSettings } from '../projectNav.ts';

/** A merged change offered for shipping: its request and what to call it. */
export interface ShipSource {
  source: ReleaseRequestRef;
  subject: string;
  /** The session the change was made in, when known: each backport becomes its delegate child (B.10, 5). */
  fromSession?: string;
  /** The develop commit it was shipped from (a commit row): the holder checks it is the request's own change. */
  fromCommit?: string;
  /** Release lines that already have the change, by patch: not offered for it. Absent when the holder did not say. */
  onLines?: readonly string[];
}

/** What a started backport says beside its line in the picker: its words without the line's name, link text included. */
const hintOf = (outcome: Parameters<typeof backportWords>[0], line: string): string => {
  const words = backportWords(outcome);
  return `${words.text}${words.link ? ` ${words.link.label}` : ''}`.slice(line.length).replace(/^ · /, '');
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Also ship to…: the release branches each change can go to. A pair already started is shown with its outcome and
 * skipped; confirming starts one backport per remaining pair, each opening its own request (Build resolves conflicts).
 */
export function ShipToDialog({ projectId, develop, changes, lines, activity, onClose }: {
  projectId: string; develop: string; changes: readonly ShipSource[]; lines: readonly ReleaseLineView[]; activity: ReleaseActivity; onClose: () => void;
}) {
  const targets = useMemo(() => shipTargets(lines), [lines]);
  // Every line starts checked, as drawn; the person unchecks the ones the change should not go to.
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(targets.map(t => t.branch)));
  /** The changes still to ship to `line`: not started there and not already on it. */
  const open = (line: string) => changes.filter(c => !backportStarted(activity, c.source, line) && !c.onLines?.includes(line));
  const pairs = targets.filter(t => picked.has(t.branch)).flatMap(t => open(t.branch).map(c => ({ source: c.source, line: t.branch, ...(c.fromSession ? { fromSession: c.fromSession } : {}), ...(c.fromCommit ? { fromCommit: c.fromCommit } : {}) })));
  const host = changes[0]?.source.host;
  const toggle = (branch: string, on: boolean) => setPicked(prev => {
    const next = new Set(prev);
    if (on) next.add(branch); else next.delete(branch);
    return next;
  });
  const confirm = () => {
    onClose();
    void startBackports(projectId, pairs);
  };
  const actions = (
    <button type="button" className="pr-merge-confirm" data-autofocus disabled={pairs.length === 0} onClick={confirm}>
      {pairs.length === 0 ? 'Start backports' : `Start ${plural(pairs.length, 'backport')}`}
    </button>
  );
  const one = changes.length === 1 ? changes[0] : null;
  return (
    <DialogShell icon={<GitPullRequestArrow size={20} aria-hidden />} eyebrow={`MERGED INTO ${develop}`} title="Also ship to…" busy={false} onClose={onClose} actions={actions}>
      <p className="pr-merge-title">{one ? `${refText(one.source)} · ${one.subject}` : `${plural(changes.length, 'merged change')}`}</p>
      {targets.length === 0
        ? <p className="pr-merge-note">There is no release line to ship to yet. Start one from the Releases tab.</p>
        : <fieldset className="pr-merge-method">
          <legend>Release branches</legend>
          {targets.map(t => {
            const waiting = open(t.branch).length;
            const done = changes.length - waiting;
            const shown = one ? backportStarted(activity, one.source, t.branch) : undefined;
            return (
              <label key={t.branch} className={`pr-merge-option${picked.has(t.branch) && waiting ? ' selected' : ''}`}>
                <input type="checkbox" checked={picked.has(t.branch) && waiting > 0} disabled={waiting === 0} onChange={e => toggle(t.branch, e.target.checked)} />
                <span>{t.branch}</span>
                {one?.onLines?.includes(t.branch) ? <span className="start-base-hint">Already on it</span>
                  : shown ? <span className="start-base-hint">{hintOf(shown, t.branch)}</span>
                  : done > 0 && <span className="start-base-hint">{plural(done, 'change')} already there or started</span>}
              </label>
            );
          })}
        </fieldset>}
      <p className="pr-merge-note">
        Kestrel copies each merged change to a new branch and opens a {host ? hostTerms(host).long : 'pull request'} against each selected release. Build resolves conflicts first.
      </p>
    </DialogShell>
  );
}

/** A cut already open on a line, with its request (or session) to open. */
function OpenCut({ words }: { words: OutcomeWords }) {
  const link = words.link;
  return <p className="pr-merge-note" role="status">This line already has an open cut. {words.text}{link && <> <button type="button" className="link-button" onClick={(e) => {
    if (link.url) window.open(link.url, '_blank', 'noreferrer');
    else if (link.sessionId) openSession(link.sessionId, e.metaKey || e.ctrlKey);
  }}>{link.label}</button></>}</p>;
}

const eyebrowOf = (projectName: string) => `${projectName} · Releases`.toLocaleUpperCase();

/** The version a person chooses, starting as the suggestion; one changed can go back to it. Its problem is said under it. */
function VersionField({ label, value, suggestion, problem, autoFocus, onChange }: {
  label: string; value: string; suggestion: string | null; problem: string | null; autoFocus: boolean; onChange: (version: string) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const restore = () => {
    if (suggestion === null) return;
    onChange(suggestion);
    // The button goes once the suggestion is back, so the keyboard returns to the field.
    field.current?.focus();
  };
  return <>
    <div className="version-label">
      <label htmlFor={id}>{label}</label>
      {suggestion !== null && value !== suggestion && <button type="button" className="link-button" onClick={restore}>Use {suggestion}</button>}
    </div>
    <input ref={field} id={id} className="form-control" value={value} data-autofocus={autoFocus || undefined} spellCheck={false} autoComplete="off" autoCapitalize="off"
      aria-invalid={problem !== null} aria-describedby={problem ? `${id}-problem` : undefined} onFocus={e => e.target.select()} onChange={e => onChange(e.target.value.trim())} />
    <div aria-live="polite">{problem && <p id={`${id}-problem`} className="worktree-warning">{problem}</p>}</div>
  </>;
}

/** The project's settings that decide what the dialog does. The title opens them. */
function ProjectSettings({ projectId, facts, onClose }: { projectId: string; facts: readonly (readonly [string, string])[]; onClose: () => void }) {
  const open = () => {
    onClose();
    openProjectSettings(projectId, 'release-lines');
  };
  return (
    <div className="release-settings">
      <button type="button" className="link-button" onClick={open}>Project settings</button>
      <dl>{facts.map(([name, value]) => <Fragment key={name}><dt>{name}</dt><dd>{value}</dd></Fragment>)}</dl>
    </div>
  );
}

type OpenPlan = Extract<CutPlan, { ok: true }>;

/** One branch's version to cut, with what the settings make of it. */
function CutFields({ projectId, config, plan, version, autoFocus, onChange, onClose }: {
  projectId: string; config: ReleaseLineConfig; plan: OpenPlan; version: string; autoFocus: boolean; onChange: (version: string) => void; onClose: () => void;
}) {
  const { problem, notes } = cutDraft(config, plan, version);
  const label = plan.target.kind === 'develop' && config.prerelease ? 'Prerelease version' : 'Release version';
  return <>
    <VersionField label={label} value={version} suggestion={plan.suggestion} problem={problem} autoFocus={autoFocus} onChange={onChange} />
    <ProjectSettings projectId={projectId} onClose={onClose} facts={[['Version source', versionSource(config)], ...(notes ? [['Release notes', notes] as const] : [])]} />
  </>;
}

/** Cut release: the version each chosen line's request sets, starting as the suggested one. Each line keeps its own draft. */
export function CutDialog({ projectId, projectName, config, plans, host, activity, onClose }: {
  projectId: string; projectName: string; config: ReleaseLineConfig; plans: readonly CutPlan[]; host: HostKind; activity: ReleaseActivity; onClose: () => void;
}) {
  const terms = hostTerms(host);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const versionOf = (plan: OpenPlan) => drafts[plan.line] ?? plan.suggestion ?? '';
  // The holder reports a cut opening or open only while it really is (one let go is left out of its record), so such a
  // line is shown with its cut and not cut again; nor is one this window is sending now. A cut of this window's with no
  // answer is said, and may be asked again: the holder finds it, or refuses with the reason.
  const openCut = (line: string) => activity.cuts.find(c => c.line === line && (c.state === 'opening' || c.state === 'open'));
  const unanswered = (line: string) => activity.cuts.find(c => c.line === line && c.state === 'unknown');
  const sending = (line: string) => activity.cuts.some(c => c.line === line && c.state === 'starting');
  const ready = plans.filter((p): p is OpenPlan => p.ok && !sending(p.line) && !openCut(p.line));
  const blocked = ready.some(plan => cutDraft(config, plan, versionOf(plan)).problem !== null);
  const confirm = () => {
    onClose();
    for (const plan of ready) void cutRelease(projectId, plan.line, versionOf(plan), host);
  };
  const actions = ready.length > 0 ? (
    <button type="button" className="pr-merge-confirm" disabled={blocked} onClick={confirm}>
      {ready.length === 1 ? `Open ${terms.long}` : `Open ${plural(ready.length, terms.long)}`}
    </button>
  ) : <></>;
  const body = (plan: CutPlan) => {
    if (sending(plan.line)) return <p className="pr-merge-note" role="status">This line's cut is being opened now.</p>;
    const open = openCut(plan.line);
    if (open) return <OpenCut words={cutWords(open)} />;
    const waiting = unanswered(plan.line);
    return <>
      {plan.current !== null && <p className="pr-merge-note">Current version <strong>{plan.current}</strong></p>}
      {waiting && <p className="pr-merge-note" role="status">{cutWords(waiting).text} Asking again finds it, or says why not.</p>}
      {plan.ok
        ? <CutFields projectId={projectId} config={config} plan={plan} version={versionOf(plan)} autoFocus={ready[0] === plan} onClose={onClose}
          onChange={version => setDrafts(prev => ({ ...prev, [plan.line]: version }))} />
        : <>
          <p className="pr-merge-note" role="status">{plan.reason}</p>
          <ProjectSettings projectId={projectId} onClose={onClose} facts={[['Version source', versionSource(config)]]} />
        </>}
    </>;
  };
  return (
    <DialogShell className="start-line-dialog version-dialog" icon={<Tag size={20} aria-hidden />} eyebrow={eyebrowOf(projectName)} title="Cut release" busy={false} onClose={onClose} actions={actions} focusClose={ready.length === 0}>
      {plans.map(plan => (
        <section key={plan.line} aria-label={plan.line}>
          <p className="pr-merge-title">Target: {plan.line}</p>
          {body(plan)}
        </section>
      ))}
    </DialogShell>
  );
}

/**
 * Start a release line at a version the person chooses, on the newest develop commit or another one picked from the
 * list in the dialog. Its branch follows the version by the project's pattern; only the branch and the commit are sent.
 * The commit is held from when the dialog opened: a list read again behind it never changes what Create branch sends.
 * `head` is the develop branch's own commit, started from when nothing was merged since its version last changed.
 */
export function StartLineDialog({ projectId, projectName, config, plan, lines, develop, head, commits, onClose, onStarted }: {
  projectId: string; projectName: string; config: ReleaseLineConfig; plan: StartPlan; lines: readonly ReleaseLineView[]; develop: string; head: string; commits: readonly UnreleasedChange[]; onClose: () => void; onStarted: () => void;
}) {
  const [version, setVersion] = useState(plan.suggestion ?? '');
  const newest: UnreleasedChange = commits[0] ?? { sha: head, subject: '' };
  const [commit, setCommit] = useState(newest);
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const latest = commit.sha === newest.sha;
  const { branch, problem } = startDraft(config, lines, plan.current, version);
  useEffect(() => {
    if (picking) picker.current?.querySelector('input')?.focus();
  }, [picking]);
  const closePicker = () => {
    setPicking(false);
    trigger.current?.focus();
  };
  const choose = (next: UnreleasedChange) => {
    setCommit(next);
    closePicker();
  };
  // Escape in the list closes the list; the next one closes the dialog.
  const onPickerKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closePicker();
  };
  const confirm = () => {
    if (!branch || problem) return;
    onClose();
    void startReleaseLine(projectId, branch, commit.sha).then(started => { if (started) onStarted(); });
  };
  const actions = <button type="button" className="pr-merge-confirm" disabled={!branch || problem !== null} onClick={confirm}>Create branch</button>;
  return (
    <DialogShell className="start-line-dialog version-dialog" icon={<GitBranch size={20} aria-hidden />} eyebrow={eyebrowOf(projectName)} title="Start release line" busy={false} onClose={onClose} actions={actions}>
      <p className="pr-merge-title" aria-live="polite">Target: {branch ?? '—'}</p>
      <p className="pr-merge-note">Current version <strong>{plan.current}</strong> on {develop}</p>
      <VersionField label="Starting version" value={version} suggestion={plan.suggestion} problem={problem} autoFocus onChange={setVersion} />
      <ProjectSettings projectId={projectId} onClose={onClose} facts={[['Version source', versionSource(config)], ['Branch pattern', config.branchPattern]]} />
      <div className="start-line-choices">
        <span title={commit.subject || undefined} aria-live="polite">{latest ? 'Latest' : 'Commit'} · {commit.sha.slice(0, 7)}</span>
        {commits.length > 0 && <button type="button" ref={trigger} className="link-button" aria-expanded={picking} onClick={() => (picking ? closePicker() : setPicking(true))}>{picking ? 'Hide commits' : 'Choose another commit'}</button>}
        {!latest && <button type="button" className="link-button" onClick={() => choose(newest)}>Use latest</button>}
      </div>
      {picking && <div className="start-line-picker" ref={picker} onKeyDown={onPickerKey}><CommitPicker commits={commits} picked={commit.sha} develop={develop} onPick={choose} /></div>}
    </DialogShell>
  );
}

/**
 * Also ship to… for one merged request, from wherever it is offered (Pull requests' row menu): the project's lines are
 * read first, through the same client as the Releases tab.
 */
export function ShipRequestDialog({ projectId, develop, source, subject, fromSession, onClose }: { projectId: string; develop: string; source: ReleaseRequestRef; subject: string; fromSession?: string; onClose: () => void }) {
  const lines = useReleaseLines(projectId).value;
  const activity = useReleaseActivity(projectId);
  if (lines.state !== 'ready') {
    return (
      <DialogShell icon={<GitPullRequestArrow size={20} aria-hidden />} eyebrow={`MERGED INTO ${develop}`} title="Also ship to…" busy={false} onClose={onClose} actions={<></>} focusClose>
        <p className="pr-merge-note" role="status">{lines.state === 'loading' ? 'Reading the release lines…' : lines.reason === RESTART_REASON ? OLDER_SERVER : lines.reason}</p>
      </DialogShell>
    );
  }
  // The develop line's record of this change says which lines already have it.
  const onLines = lines.value.find(l => l.develop)?.unreleased.find(c => c.request?.host === source.host && c.request.number === source.number)?.onLines;
  return <ShipToDialog projectId={projectId} develop={develop} changes={[{ source, subject, ...(fromSession ? { fromSession } : {}), ...(onLines ? { onLines } : {}) }]} lines={lines.value} activity={activity} onClose={onClose} />;
}
