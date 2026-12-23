// The three release-line dialogs (design/release-lines, approved 2026-12-22), each on the shipped DialogShell: Also ship
// to… (which lines a merged change goes to), Cut release (open the request that sets a line's next version) and Start
// a release line (create its branch on the remote at a chosen commit). Every one only asks; the work is the client's
// (client.ts), which shows it at once and runs it behind. The same for a project held on another computer.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowRight, GitBranch, GitPullRequestArrow, Tag } from 'lucide-react';
import type { HostKind } from '@kestrel/agent-contract/core';
import { hostTerms } from '@kestrel/agent-contract/core';
import type { ReleaseLineView, ReleaseRequestRef, UnreleasedChange } from '@kestrel/agent-contract/projects';
import { DialogShell } from '../components/DialogShell.tsx';
import '../styles/pull-request.css';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { backportStarted, cutRelease, startBackports, startReleaseLine, useReleaseActivity, useReleaseLines, type ReleaseActivity } from './client.ts';
import { CommitPicker } from './CommitPicker.tsx';
import { backportWords, commitRef, cutWords, PLACEHOLDER_VERSION, refText, shipTargets, type CutPlan, type OutcomeWords } from './model.ts';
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

/** Cut release: what each chosen line's request will change, and that merging it may publish through the project's CI. */
export function CutDialog({ projectId, projectName, plans, host, activity, onClose }: {
  projectId: string; projectName: string; plans: readonly CutPlan[]; host: HostKind; activity: ReleaseActivity; onClose: () => void;
}) {
  const terms = hostTerms(host);
  // The holder reports a cut opening or open only while it really is (one let go is left out of its record), so such a
  // line is shown with its cut and not cut again; nor is one this window is sending now. A cut of this window's with no
  // answer is said, and may be asked again: the holder finds it, or refuses with the reason.
  const openCut = (line: string) => activity.cuts.find(c => c.line === line && (c.state === 'opening' || c.state === 'open'));
  const unanswered = (line: string) => activity.cuts.find(c => c.line === line && c.state === 'unknown');
  const sending = (line: string) => activity.cuts.some(c => c.line === line && c.state === 'starting');
  const ready = plans.filter((p): p is Extract<CutPlan, { ok: true }> => p.ok && !sending(p.line) && !openCut(p.line));
  const confirm = () => {
    onClose();
    for (const plan of ready) void cutRelease(projectId, plan.line, plan.next, host);
  };
  const actions = ready.length > 0 ? (
    <button type="button" className="pr-merge-confirm" data-autofocus onClick={confirm}>
      {ready.length === 1 ? `Open ${terms.long}` : `Open ${plural(ready.length, terms.long)}`}
    </button>
  ) : <></>;
  return (
    <DialogShell icon={<Tag size={20} aria-hidden />} eyebrow={`${projectName} · Releases`} title="Cut release" busy={false} onClose={onClose} actions={actions} focusClose={ready.length === 0}>
      {plans.map(plan => (
        <section key={plan.line} aria-label={plan.line}>
          <p className="pr-merge-title">Target branch · {plan.line}</p>
          {sending(plan.line) ? <p className="pr-merge-note" role="status">This line's cut is being opened now.</p> : <>
          {openCut(plan.line) ? <OpenCut words={cutWords(openCut(plan.line)!)} /> : <>
          {unanswered(plan.line) && <p className="pr-merge-note" role="status">{cutWords(unanswered(plan.line)!).text} Asking again finds it, or says why not.</p>}
          {plan.ok ? <>
            <div className="pr-merge-branches"><code>{plan.current}</code><ArrowRight size={14} aria-label="to" /><code>{plan.next}</code></div>
            <p className="pr-merge-note">Update version <code>{plan.versionFile}</code>{plan.notes && <><br />Start notes <code>{plan.notes}</code></>}</p>
          </> : <p className="pr-merge-note" role="status">{plan.reason}</p>}
          </>}
          </>}
        </section>
      ))}
      {ready.length > 0 && (
        <p className="pr-merge-note">
          <strong>Merging may publish through project CI.</strong> Kestrel only opens the {terms.long}. Review the version and release notes before merging.
        </p>
      )}
    </DialogShell>
  );
}

/**
 * Start a release line at the newest develop commit, or at another one picked from the list in the dialog. It says the
 * version it goes by and where that comes from. The commit is held from when the dialog opened: a list read again
 * behind it never changes what Create branch sends.
 */
export function StartLineDialog({ projectId, branch, version, current, source, develop, commits, onClose, onStarted }: {
  projectId: string; branch: string; version: string; /** The develop branch's version now, and where it is read. */ current: string; source: string; develop: string; commits: readonly UnreleasedChange[]; onClose: () => void; onStarted: () => void;
}) {
  const [commit, setCommit] = useState<UnreleasedChange | undefined>(commits[0]);
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const newest = commits[0];
  const latest = commit?.sha === newest?.sha;
  const placeholder = current === PLACEHOLDER_VERSION;
  useEffect(() => {
    if (picking) picker.current?.querySelector('input')?.focus();
  }, [picking]);
  const closePicker = () => {
    setPicking(false);
    trigger.current?.focus();
  };
  const choose = (next: UnreleasedChange | undefined) => {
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
    if (!commit) return;
    onClose();
    void startReleaseLine(projectId, branch, commit.sha).then(started => { if (started) onStarted(); });
  };
  const openSettings = () => {
    onClose();
    openProjectSettings(projectId, 'release-lines');
  };
  const actions = (
    <button type="button" className="pr-merge-confirm" data-autofocus={placeholder ? undefined : true} disabled={!commit} onClick={confirm}>Create branch</button>
  );
  return (
    <DialogShell className="start-line-dialog" icon={<GitBranch size={20} aria-hidden />} eyebrow="NEW RELEASE LINE" title={`Start ${branch}`} busy={false} onClose={onClose} focusClose={placeholder || !commit} actions={actions}>
      <p className="pr-merge-note">{develop} version <strong>{current}</strong> from <code>{source}</code></p>
      {placeholder && <p className="pr-merge-note"><span className="pr-tone-amber">{PLACEHOLDER_VERSION} may be a placeholder. Check the version source in <button type="button" className="link-button" onClick={openSettings}>project settings</button> before creating {branch}.</span></p>}
      {commit ? <>
        <div className="start-line-commit" aria-live="polite">
          <p className="pr-merge-note">{latest ? 'Latest on' : 'Earlier commit on'} {develop} · {commitRef(commit)}</p>
          <p className="pr-merge-title">{commit.subject}</p>
        </div>
        <div className="start-line-choices">
          <button type="button" ref={trigger} className="link-button" aria-expanded={picking} onClick={() => (picking ? closePicker() : setPicking(true))}>{picking ? 'Hide commits' : 'Choose another commit'}</button>
          {!latest && <button type="button" className="link-button" onClick={() => choose(newest)}>Use latest</button>}
        </div>
        {picking && <div className="start-line-picker" ref={picker} onKeyDown={onPickerKey}><CommitPicker commits={commits} picked={commit.sha} develop={develop} onPick={choose} /></div>}
        <p className="pr-merge-note">Creates <strong>{branch}</strong> at <code>{commit.sha.slice(0, 7)}</code> on the Git host. This may trigger CI. This doesn’t release {version}. Do that next with Cut release.</p>
      </> : <p className="pr-merge-note">No commits on {develop} since the last version change.</p>}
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
