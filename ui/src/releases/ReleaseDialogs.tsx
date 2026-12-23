// The three release-line dialogs (design/release-lines, approved 2026-12-22), each on the shipped DialogShell: Also ship
// to… (which lines a merged change goes to), Cut release (open the request that sets a line's next version, which the
// person chooses) and Start release line (create its branch on the remote, for a chosen version at a chosen commit). Every one only asks; the work is the client's
// (client.ts), which shows it at once and runs it behind. The same for a project held on another computer.
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { GitBranch, GitPullRequestArrow, Tag } from 'lucide-react';
import type { HostKind } from '@kestrel/agent-contract/core';
import { hostTerms } from '@kestrel/agent-contract/core';
import type { ReleaseLineConfig, ReleaseLineView, ReleaseRequestRef, UnreleasedChange } from '@kestrel/agent-contract/projects';
import { DialogShell } from '../components/DialogShell.tsx';
import '../styles/pull-request.css';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { backportStarted, cutRelease, pushReleaseTag, startBackports, startReleaseLine, useReleaseActivity, useReleaseLines, type Answered, type OnAnswer, type ReleaseActivity } from './client.ts';
import { CommitPicker } from './CommitPicker.tsx';
import { backportWords, checkCuts, cutDraft, cutWords, refText, shipTargets, startDraft, tagWords, versionSource, type CutPlan, type OutcomeWords, type StartPlan } from './model.ts';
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

/** What became of a line's cut or tag, with its request (or session) to open. */
function Outcome({ words, lead }: { words: OutcomeWords; lead?: string }) {
  const link = words.link;
  return <p className="pr-merge-note" role="status">{lead && `${lead} `}{words.text}{link && <> <button type="button" className="link-button" onClick={(e) => {
    if (link.url) window.open(link.url, '_blank', 'noreferrer');
    else if (link.sessionId) openSession(link.sessionId, e.metaKey || e.ctrlKey);
  }}>{link.label}</button></>}</p>;
}

const eyebrowOf = (projectName: string) => `${projectName} · Releases`.toLocaleUpperCase();

/** The version a person chooses, starting as the suggestion; one changed can go back to it. Its problem, else a note, is
    said under it (`invalid`: it is the version's own). The text is as typed: whoever reads it trims the ends, so a version may have a space inside. */
function VersionField({ label, value, suggestion, problem, invalid = problem !== null, note, autoFocus, onChange }: {
  label: string; value: string; suggestion: string | null; problem: string | null; invalid?: boolean; note?: string | undefined; autoFocus: boolean; onChange: (version: string) => void;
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
      aria-invalid={invalid} aria-describedby={problem || note ? `${id}-said` : undefined} onFocus={e => e.target.select()} onChange={e => onChange(e.target.value)} />
    <div id={`${id}-said`} aria-live="polite">{problem ? <p className="worktree-warning">{problem}</p> : note && <p className="pr-merge-note">{note}</p>}</div>
  </>;
}

type Fact = readonly [name: string, value: ReactNode];

/** The project's settings that decide what the dialog does. The title opens them. */
function ProjectSettings({ projectId, facts, onClose }: { projectId: string; facts: readonly Fact[]; onClose: () => void }) {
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
type Refusal = Extract<Answered, { kind: 'refused' }>;

/** The branch's own commit as the list has it, or alone when it is not one of the unreleased changes. */
const tipOf = (line: ReleaseLineView): UnreleasedChange => line.unreleased.find(c => c.sha === line.head) ?? { sha: line.head, subject: '' };

const UNORDERED = 'Enter any version. Kestrel can’t tell which one is newer.';

/**
 * The commit list a dialog opens under its link, with the keyboard moved into it and back. Escape in the list closes
 * the list; the next one closes the dialog.
 */
function useCommitList(picking: boolean, setPicking: (picking: boolean) => void) {
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (picking) picker.current?.querySelector('input')?.focus();
  }, [picking]);
  const close = () => {
    setPicking(false);
    trigger.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  const toggle = () => (picking ? close() : setPicking(true));
  return { picker, trigger, close, toggle, onKeyDown };
}

/** The commit a tag goes on: the branch's newest, or another of its unreleased ones. */
function TagCommit({ line, commit, picking, onPicking, onPick }: { line: ReleaseLineView; commit: UnreleasedChange; picking: boolean; onPicking: (picking: boolean) => void; onPick: (commit: UnreleasedChange) => void }) {
  const list = useCommitList(picking, onPicking);
  const tip = tipOf(line);
  const choose = (next: UnreleasedChange) => {
    onPick(next);
    list.close();
  };
  return <>
    <div className="start-line-choices">
      {line.unreleased.length > 0 && <button type="button" ref={list.trigger} className="link-button" aria-expanded={picking} onClick={list.toggle}>{picking ? 'Hide commits' : 'Choose another commit'}</button>}
      {commit.sha !== tip.sha && <button type="button" className="link-button" onClick={() => choose(tip)}>Use latest</button>}
    </div>
    {picking && <div className="start-line-picker" ref={list.picker} onKeyDown={list.onKeyDown}><CommitPicker commits={line.unreleased} picked={commit.sha} develop={line.branch} onPick={choose} /></div>}
  </>;
}

/**
 * One branch's version to cut, with what the settings make of it. `tagAt`: the commit, for a project released by tags.
 * `files`: what a cut changes when that is more than the version file. `refused`: why it was not cut, and
 * whether that is the version's own fault.
 */
function CutFields({ projectId, config, plan, typed, tagAt, files, refused, autoFocus, onChange, onClose }: {
  projectId: string; config: ReleaseLineConfig; plan: OpenPlan; typed: string | undefined; tagAt: UnreleasedChange | null; files: readonly string[]; refused: Refusal | null; autoFocus: boolean; onChange: (version: string) => void; onClose: () => void;
}) {
  const value = typed ?? plan.suggestion ?? '';
  const { problem, notes, tag, unordered } = cutDraft(config, plan, value.trim());
  // Nothing touched the empty field yet: not a mistake.
  const own = value === '' && typed === undefined ? null : problem;
  const said = refused?.version ? refused.reason : own ?? refused?.reason ?? null;
  const label = plan.target.kind === 'develop' && config.prerelease ? 'Prerelease version' : 'Release version';
  const changed = config.version.from === 'commands' ? config.version.files : files;
  const facts: Fact[] = tagAt
    ? [['Git tag', <strong>{tag ?? '—'}</strong>], ['Commit', <><code>{tagAt.sha.slice(0, 7)}</code>{tagAt.subject && ` · ${tagAt.subject}`}</>], ['Remote', 'origin']]
    : [['Version source', versionSource(config)], ...(changed.length ? [['Changed files', changed.join('\n')] as const] : []), ...(notes ? [['Release notes', notes] as const] : [])];
  return <>
    <VersionField label={label} value={value} suggestion={plan.suggestion} problem={said} invalid={own !== null || !!refused?.version} note={unordered ? UNORDERED : undefined} autoFocus={autoFocus} onChange={onChange} />
    <ProjectSettings projectId={projectId} onClose={onClose} facts={facts} />
  </>;
}

/**
 * Cut release: the version each chosen line's request sets, starting as the suggested one, or for a project released by
 * tags the tag it pushes and the commit that gets it. Each line keeps its own draft. The commit is held from when the
 * dialog opened (`views`): a list read again behind it never changes what is pushed. It stays open until every line is
 * answered: a refusal is shown under the line's version, to change or, when the version is not why, to send again; a line that was
 * opened, or whose outcome is not known, is not sent again from here. Closed meanwhile, a refusal is the app's to say.
 */
export function CutDialog({ projectId, projectName, config, plans, views, host, activity, onClose }: {
  projectId: string; projectName: string; config: ReleaseLineConfig; plans: readonly CutPlan[]; views: readonly ReleaseLineView[]; host: HostKind; activity: ReleaseActivity; onClose: () => void;
}) {
  const terms = hostTerms(host);
  const byTag = config.version.from === 'tag';
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [commits, setCommits] = useState<Readonly<Record<string, UnreleasedChange>>>({});
  const [picking, setPicking] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Readonly<Record<string, Answered>>>({});
  // The answers as they are now, for one that arrives while another is being drawn; null once the dialog has closed.
  const now = useRef<Readonly<Record<string, Answered>> | null>(null);
  useEffect(() => {
    now.current = {};
    return () => { now.current = null; };
  }, []);
  const answer = (line: string, next: Answered | null) => {
    const { [line]: _old, ...rest } = now.current ?? {};
    now.current = next ? { ...rest, [line]: next } : rest;
    setAnswers(now.current);
  };
  /** Sent from here with no answer yet, as far as the holder's record says too: not sent again from here. */
  const leftOpen = (line: string): boolean => answers[line]?.kind === 'unknown' && !!(unanswered(line) || unansweredTag(line));
  const refusedOn = (line: string): Refusal | null => {
    const was = answers[line];
    return was?.kind === 'refused' ? was : null;
  };
  const versionOf = (plan: OpenPlan) => (drafts[plan.line] ?? plan.suggestion ?? '').trim();
  const viewOf = (line: string) => views.find(v => v.branch === line);
  const commitOf = (line: string): UnreleasedChange | null => {
    const view = byTag ? viewOf(line) : undefined;
    return commits[line] ?? (view ? tipOf(view) : null);
  };
  // The holder reports a cut opening or open only while it really is (one let go is left out of its record), so such a
  // line is shown with its cut and not cut again; nor is one this window is sending now. A cut of this window's with no
  // answer is said, and may be asked again: the holder finds it, or refuses with the reason.
  const openCut = (line: string) => activity.cuts.find(c => c.line === line && (c.state === 'opening' || c.state === 'open'));
  const unanswered = (line: string) => activity.cuts.find(c => c.line === line && c.state === 'unknown');
  const sending = (line: string) => activity.cuts.some(c => c.line === line && c.state === 'starting') || !!activity.tags?.some(t => t.line === line && t.state === 'starting');
  const unansweredTag = (line: string) => activity.tags?.find(t => t.line === line && t.state === 'unknown');
  const open = plans.filter((p): p is OpenPlan => p.ok && !sending(p.line) && !openCut(p.line) && answers[p.line]?.kind !== 'done' && !leftOpen(p.line));
  // A version refused for itself is not sent again as it is: changing it makes its line ready. After any other refusal
  // (a lock file since fixed) the same one may be, and everything is checked again.
  const ready = open.filter(p => !refusedOn(p.line)?.version);
  const working = plans.some(p => sending(p.line));
  const refusedFirst = useRef<HTMLElement>(null);
  const wasWorking = useRef(false);
  useEffect(() => {
    // Once all are answered, the keyboard goes to the first version to correct.
    if (wasWorking.current && !working) refusedFirst.current?.querySelector('input')?.focus();
    wasWorking.current = working;
  }, [working]);
  const firstRefused = open.find(p => refusedOn(p.line) !== null)?.line;
  const blocked = picking !== null || ready.length === 0 || ready.some(plan => {
    const draft = cutDraft(config, plan, versionOf(plan));
    return draft.problem !== null || (byTag && (draft.tag === null || commitOf(plan.line) === null));
  });
  const confirm = () => {
    const waiting = new Set(ready.map(p => p.line));
    const answered = (line: string): OnAnswer => next => {
      if (!now.current) return false;
      answer(line, next);
      waiting.delete(line);
      if (!waiting.size && Object.values(now.current).every(a => a.kind === 'done')) onClose();
      return true;
    };
    for (const plan of ready) {
      const version = versionOf(plan);
      const { tag } = cutDraft(config, plan, version);
      const commit = commitOf(plan.line);
      answer(plan.line, null);
      if (!byTag) void cutRelease(projectId, plan.line, version, host, undefined, answered(plan.line));
      else if (tag && commit) void pushReleaseTag(projectId, plan.line, version, tag, commit.sha, undefined, answered(plan.line));
    }
  };
  const count = ready.length || open.length;
  const verb = byTag
    ? count === 1 ? 'Create and push tag' : `Create and push ${count} tags`
    : count === 1 ? `Open ${terms.long}` : `Open ${plural(count, terms.long)}`;
  const actions = open.length > 0 ? <button type="button" className="pr-merge-confirm" disabled={blocked} onClick={confirm}>{verb}</button> : <></>;
  const body = (plan: CutPlan) => {
    if (sending(plan.line)) return <p className="pr-merge-note" role="status">{byTag ? 'This line’s tag is being pushed now.' : 'This line’s cut is being opened now.'}</p>;
    const cut = openCut(plan.line);
    const done = answers[plan.line]?.kind === 'done';
    if (cut) return <Outcome words={cutWords(cut)} {...(done ? {} : { lead: 'This line already has an open cut.' })} />;
    if (done) {
      const tag = activity.tags?.find(t => t.line === plan.line);
      return <Outcome words={tag ? tagWords(tag) : { text: `Opened the ${terms.long}.` }} />;
    }
    const waiting = unanswered(plan.line);
    const waitingTag = unansweredTag(plan.line);
    const unknown = <>
      {waiting && <p className="pr-merge-note" role="status">{cutWords(waiting).text} {checkCuts(host)}</p>}
      {waitingTag && <p className="pr-merge-note" role="status">{tagWords(waitingTag).text}</p>}
    </>;
    if (leftOpen(plan.line)) return unknown;
    const view = viewOf(plan.line);
    const commit = commitOf(plan.line);
    return <>
      {plan.current !== null ? <p className="pr-merge-note">Current version <strong>{plan.current}</strong></p> : plan.ok && <p className="pr-merge-note">No release tag yet</p>}
      {unknown}
      {plan.ok
        ? <>
          <CutFields projectId={projectId} config={config} plan={plan} typed={drafts[plan.line]} tagAt={commit} files={view?.files ?? []} refused={refusedOn(plan.line)} autoFocus={open[0] === plan} onClose={onClose}
            onChange={version => {
              setDrafts(prev => ({ ...prev, [plan.line]: version }));
              if (refusedOn(plan.line) !== null) answer(plan.line, null);
            }} />
          {byTag && view && commit && <TagCommit line={view} commit={commit} picking={picking === plan.line} onPicking={on => setPicking(on ? plan.line : null)}
            onPick={next => {
              setCommits(prev => ({ ...prev, [plan.line]: next }));
              if (refusedOn(plan.line) !== null) answer(plan.line, null);
            }} />}
        </>
        : <>
          <p className="pr-merge-note" role="status">{plan.reason}</p>
          <ProjectSettings projectId={projectId} onClose={onClose} facts={[['Version source', versionSource(config)]]} />
        </>}
    </>;
  };
  return (
    <DialogShell className="start-line-dialog version-dialog" icon={<Tag size={20} aria-hidden />} eyebrow={eyebrowOf(projectName)} title="Cut release" busy={false} closeLabel={open.length === 0 && (working || Object.keys(answers).length > 0) ? 'Close' : 'Cancel'} onClose={onClose} actions={actions} focusClose={open.length === 0}>
      {plans.map(plan => (
        <section key={plan.line} aria-label={plan.line} ref={plan.line === firstRefused ? refusedFirst : undefined}>
          <p className="pr-merge-title">Target: {plan.line}</p>
          {body(plan)}
        </section>
      ))}
      {working && <p className="pr-merge-note">You can close this while it runs. Kestrel says if it is refused.</p>}
      {open.length > 0 && <p className="pr-merge-note publish">
        {byTag
          ? <><strong>Pushing {count === 1 ? 'this tag' : 'these tags'} may publish immediately.</strong> There’s no {terms.long}. Deleting {count === 1 ? 'the tag' : 'a tag'} won’t undo a publication.</>
          : <>{config.version.from === 'commands' && 'Kestrel checks the version after writing it. A mismatch stops the request. '}Merging may publish through project CI.</>}
      </p>}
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
  const list = useCommitList(picking, setPicking);
  const latest = commit.sha === newest.sha;
  const { branch, problem } = startDraft(config, lines, plan.current, version.trim());
  const choose = (next: UnreleasedChange) => {
    setCommit(next);
    list.close();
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
        {commits.length > 0 && <button type="button" ref={list.trigger} className="link-button" aria-expanded={picking} onClick={list.toggle}>{picking ? 'Hide commits' : 'Choose another commit'}</button>}
        {!latest && <button type="button" className="link-button" onClick={() => choose(newest)}>Use latest</button>}
      </div>
      {picking && <div className="start-line-picker" ref={list.picker} onKeyDown={list.onKeyDown}><CommitPicker commits={commits} picked={commit.sha} develop={develop} onPick={choose} /></div>}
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
