// A project's Releases tab (docs/designs/release-lines-plan.md B.3; design/release-lines, approved 2026-12-22): one
// table, a row per branch (develop first, then the lines newest first) with its version, how many changes are
// unreleased and how many develop changes it lacks. Opening a branch lists its changes directly beneath it, indented
// with the table's branch connectors (SessionTable). The develop branch's changes carry Also ship to…, one at a time or
// selected together in that list's own selection bar; each change's backports stay on its row and link to the request
// or session they opened. Cut release sits beside each branch, Start beside the section's heading. It works the same
// for a project held on another computer: the server asks the computer that holds it.
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { Project } from '@kestrel/agent-contract/core';
import { DEFAULT_HOST, type HostKind } from '@kestrel/agent-contract/core';
import { UNRELEASED_MAX, type ReleaseLineConfig, type ReleaseLineView, type UnreleasedChange } from '@kestrel/agent-contract/projects';
import { accountStorageKey } from '../account-storage.ts';
import { saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { Listing } from '../components/Listing.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingMore, NestedListingMore } from '../components/ListingMore.tsx';
import { LISTING_PAGE, useListingPages } from '../components/listingPages.ts';
import { ListingCheckbox, ListingControls, useListingSelection, type RowSelection } from '../components/ListingSelection.tsx';
import { PageSection } from '../components/PageSection.tsx';
import { OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { openSession } from '../route.ts';
import { NO_ACTIVITY, useReleaseActivity, useReleaseConfig, useReleaseLines, type ReleaseActivity } from './client.ts';
import { backportWords, cutPlan, cutWords, developOf, matchingChanges, orderLines, refText, startPlan, tagWords, unreleasedCount, type CutPlan, type OutcomeWords, type StartPlan } from './model.ts';
import { CutDialog, ShipToDialog, StartLineDialog, type ShipSource } from './ReleaseDialogs.tsx';
import '../styles/release-lines.css';

type Dialog =
  | { kind: 'ship'; changes: ShipSource[] }
  | { kind: 'cut'; plans: CutPlan[]; views: readonly ReleaseLineView[] }
  | { kind: 'start'; plan: StartPlan };

/** The branches a user opened, by project; the develop branch is open until they choose. */
function useOpenBranches(projectId: string, develop: string | undefined) {
  const key = `release-lines.open.${projectId}`;
  const stored = useCardSetting(key, '');
  const open = useMemo<ReadonlySet<string>>(() => {
    if (!stored) return new Set(develop ? [develop] : []);
    try {
      const list: unknown = JSON.parse(stored);
      return new Set(Array.isArray(list) ? list.filter((b): b is string => typeof b === 'string') : []);
    } catch { return new Set(); }
  }, [stored, develop]);
  const toggle = (branch: string) => {
    const next = new Set(open);
    if (next.has(branch)) next.delete(branch); else next.add(branch);
    saveCardSetting(key, JSON.stringify([...next]));
  };
  return [open, toggle] as const;
}

/** What a row says happened, with its request or session as a link. */
function Outcome({ words }: { words: OutcomeWords }) {
  const link = words.link;
  return (
    <span className="trow-sub release-outcome" role="status">
      <span>
        {words.text}
        {link && <> <button type="button" className="link-button" onClick={(e) => {
          e.stopPropagation();
          if (link.url) window.open(link.url, '_blank', 'noreferrer');
          else if (link.sessionId) openSession(link.sessionId, e.metaKey || e.ctrlKey);
        }}>{link.label}</button></>}
      </span>
    </span>
  );
}

const shortSha = (sha: string) => sha.slice(0, 7);
/** "#475 · 15fba31 · On release/0.4": the lines that already have it, as the holder found by patch. */
const changeLabel = (c: UnreleasedChange) => [c.request && refText(c.request), shortSha(c.sha), c.onLines?.length ? `On ${c.onLines.join(', ')}` : ''].filter(Boolean).join(' · ');

/** One change under its branch: indented on the table's connectors, its backports on lines of their own. */
function ChangeRow({ change, last, selection, activity, onShip }: {
  change: UnreleasedChange; last: boolean; selection: RowSelection | null; activity: ReleaseActivity; onShip: ((change: ShipSource) => void) | null;
}) {
  const source = change.request;
  const outcomes = source ? activity.backports.filter(b => b.source.host === source.host && b.source.number === source.number) : [];
  return (
    <div className={`trow nested release-change${last ? ' last-nested' : ''}${selection?.checked ? ' checked' : ''}`} role="row" aria-level={2}>
      <span className="table-guides" aria-hidden><span className={`table-branch${last ? ' last' : ''}`} style={{ '--depth': 1 } as CSSProperties} /></span>
      <span className="release-rule" aria-hidden />
      <span className="tcell tcell-main" role="cell" style={{ '--depth': 1 } as CSSProperties}>
        {selection && <ListingCheckbox id={change.sha} label={change.subject} checked={selection.checked} toggle={selection.toggle} />}
        <span className="release-text">
          <span className="trow-title-line"><span className="trow-title" title={change.subject}>{change.subject}</span></span>
          <span className="trow-sub"><span>{changeLabel(change)}</span></span>
          {outcomes.map(o => <Outcome key={o.line} words={backportWords(o)} />)}
        </span>
      </span>
      <span className="tcell release-row-action" role="cell">
        {onShip && <button type="button" className="secondary-button small" disabled={!source}
          title={source ? undefined : 'This commit has no merged request to ship from.'}
          onClick={() => source && onShip({ source, subject: change.subject, fromCommit: change.sha, ...(change.onLines ? { onLines: change.onLines } : {}) })}>Also ship to…</button>}
      </span>
    </div>
  );
}

/** The develop branch's changes: their own selection bar, then a row each. */
function DevelopChanges({ projectId, line, activity, onShip }: { projectId: string; line: ReleaseLineView; activity: ReleaseActivity; onShip: (changes: ShipSource[]) => void }) {
  const [query, setQuery] = useState('');
  // The search looks through every change read, not only those drawn; a new search starts at its first page.
  const { limit, showMore } = useListingPages(query);
  const matching = useMemo(() => matchingChanges(line.unreleased, query), [line.unreleased, query]);
  const shown = useMemo(() => matching.slice(0, limit), [matching, limit]);
  const bounded = line.unreleased.length >= UNRELEASED_MAX;
  const more = matching.length > shown.length;
  const keys = useMemo(() => shown.map(c => c.sha), [shown]);
  const selection = useListingSelection(keys, accountStorageKey(`release-lines.changes.${projectId}`));
  const chosen = shown.filter(c => selection.picked.has(c.sha) && c.request).map(c => ({ source: c.request!, subject: c.subject, fromCommit: c.sha, ...(c.onLines ? { onLines: c.onLines } : {}) }));
  return <>
    <div className="release-changes-bar" role="row">
      <span className="table-guides" aria-hidden><span className="table-rail" style={{ '--depth': 1 } as CSSProperties} /></span>
      <div className="release-changes-indent" role="cell">
        {bounded && <p className="settings-help release-scope">Search covers the newest {UNRELEASED_MAX} changes on {line.branch}.</p>}
        <ListingControls selection={selection} scoped label={`Select all ${shown.length} shown`} search={{ label: `Search ${line.unreleased.length} ${line.unreleased.length === 1 ? 'change' : 'changes'}`, value: query, onChange: setQuery }}>
          <ListingActionButton label="Also ship to…" disabled={chosen.length === 0} onClick={() => onShip(chosen)} />
        </ListingControls>
      </div>
    </div>
    {shown.length === 0 && <div className="trow nested release-change last-nested" role="row"><span className="tcell tcell-main" role="cell" style={{ '--depth': 1 } as CSSProperties}><span className="trow-sub">{query ? 'No matching changes.' : 'All merged changes have shipped.'}</span></span></div>}
    {shown.map((c, n) => (
      <ChangeRow key={c.sha} change={c} last={!more && n === shown.length - 1} activity={activity}
        selection={{ checked: selection.picked.has(c.sha), toggle: selection.toggle }} onShip={(one) => onShip([one])} />
    ))}
    <NestedListingMore shown={shown.length} total={matching.length} next={Math.min(LISTING_PAGE, matching.length - shown.length)} of={`changes on ${line.branch}`} onMore={() => showMore()} />
  </>;
}

/** A release line's unreleased changes: read only, nothing to act on one by one. */
function LineChanges({ line }: { line: ReleaseLineView }) {
  const { limit, showMore } = useListingPages();
  if (line.unreleased.length === 0) {
    return <div className="trow nested release-change last-nested" role="row"><span className="table-guides" aria-hidden><span className="table-branch last" style={{ '--depth': 1 } as CSSProperties} /></span><span className="tcell tcell-main" role="cell" style={{ '--depth': 1 } as CSSProperties}><span className="trow-sub">Nothing merged since {line.version ?? 'its last release'}.</span></span></div>;
  }
  // A line's own commits are not shipped anywhere from here, so no backport is said on them.
  const shown = line.unreleased.slice(0, limit);
  const bounded = line.unreleased.length >= UNRELEASED_MAX;
  const more = bounded || line.unreleased.length > shown.length;
  return <>
    {shown.map((c, n) => <ChangeRow key={c.sha} change={c} last={!more && n === shown.length - 1} selection={null} activity={NO_ACTIVITY} onShip={null} />)}
    <NestedListingMore shown={shown.length} total={line.unreleased.length} next={Math.min(LISTING_PAGE, line.unreleased.length - shown.length)} of={`changes on ${line.branch}`}
      note={bounded ? `Only the newest ${UNRELEASED_MAX} changes are listed.` : undefined} onMore={() => showMore()} />
  </>;
}

function BranchRow({ line, open, toggle, selection, activity, lacksLabel, onCut }: {
  line: ReleaseLineView; open: boolean; toggle: () => void; selection: RowSelection; activity: ReleaseActivity; lacksLabel: string; onCut: () => void;
}) {
  const cuts = activity.cuts.filter(c => c.line === line.branch);
  const tags = activity.tags?.filter(t => t.line === line.branch) ?? [];
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <div className={`trow release-branch${selection.checked ? ' checked' : ''}`} role="row" aria-expanded={open}>
      <span className="tcell tcell-main" role="cell">
        <ListingCheckbox id={line.branch} label={line.branch} checked={selection.checked} toggle={selection.toggle} />
        <span className="release-text">
          <span className="trow-title-line">
            <button type="button" className="trow-title trow-title-button release-fold" aria-expanded={open} onClick={toggle}>
              <Arrow size={14} aria-hidden />{line.branch}
            </button>
            {line.develop && <span className="trow-sub"><span>Development</span></span>}
          </span>
          {cuts.map((c, n) => <Outcome key={`${c.sessionId ?? c.state}-${n}`} words={cutWords(c)} />)}
          {tags.map(t => <Outcome key={t.tag} words={tagWords(t)} />)}
          {line.reading ? <span className="trow-sub" role="status"><span>Reading the version…</span></span> : line.versionProblem && <span className="trow-sub"><span title={line.versionProblem}>{line.versionProblem}</span></span>}
        </span>
      </span>
      <span className="tcell release-num" role="cell"><span className="release-fact">Version </span>{line.version ?? '—'}</span>
      <span className="tcell release-num" role="cell" aria-label={`${unreleasedCount(line)} unreleased`}>{unreleasedCount(line)}<span className="release-fact"> unreleased</span></span>
      <span className={`tcell release-num${line.develop ? ' release-none' : ''}`} role="cell" aria-label={line.develop ? undefined : `${line.lacks} ${lacksLabel}`}>{line.develop ? '—' : line.lacks}{!line.develop && <span className="release-fact"> {lacksLabel}</span>}</span>
      <span className="tcell release-row-action" role="cell">
        <button type="button" className="secondary-button small" onClick={onCut}>Cut release…</button>
      </span>
    </div>
  );
}

/** The project's host, from any request its lines mention; GitHub's words until one is seen. */
const hostOf = (lines: readonly ReleaseLineView[]): HostKind => lines.flatMap(l => l.unreleased).find(c => c.request)?.request?.host ?? DEFAULT_HOST;

function Table({ project, config, lines, activity, refresh }: { project: Project; config: ReleaseLineConfig; lines: ReleaseLineView[]; activity: ReleaseActivity; refresh: () => void }) {
  const ordered = useMemo(() => orderLines(lines), [lines]);
  const develop = developOf(config, lines);
  const developLine = ordered.find(l => l.develop);
  const [query, setQuery] = useState('');
  const { limit, showMore } = useListingPages(query);
  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? ordered.filter(l => l.branch.toLowerCase().includes(q)) : ordered;
  }, [ordered, query]);
  const shown = useMemo(() => matching.slice(0, limit), [matching, limit]);
  const keys = useMemo(() => shown.map(l => l.branch), [shown]);
  const selection = useListingSelection(keys, accountStorageKey(`release-lines.branches.${project.id}`));
  const [open, toggle] = useOpenBranches(project.id, developLine?.branch);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const start = startPlan(config, lines);
  const cut = (branches: readonly ReleaseLineView[]) => setDialog({ kind: 'cut', plans: branches.map(l => cutPlan(config, l, lines)), views: branches });
  // What the dialog opened with stays put, except a line whose version was still being read: it takes the answer, once.
  useEffect(() => setDialog(was => {
    if (was?.kind !== 'cut') return was;
    const plans = was.plans.map(p => {
      const now = p.ok || !p.reading ? undefined : lines.find(l => l.branch === p.line && !l.reading);
      return now ? cutPlan(config, now, lines) : p;
    });
    return plans.some((p, n) => p !== was.plans[n]) ? { ...was, plans } : was;
  }), [config, lines]);
  const picked = shown.filter(l => selection.picked.has(l.branch));
  const lacksLabel = `missing changes from ${develop}`;
  return (
    <PageSection title="Release lines" headingAction={start && (
      <button type="button" className="secondary-button small" onClick={() => setDialog({ kind: 'start', plan: start })}>Start release line…</button>
    )}>
      <p className="settings-help">Each release branch ships its own updates. Open a branch to see what’s merged since its last release.</p>
      {activity.unread && <p className="settings-help" role="status">Earlier backports and cuts could not be read just now: {activity.unread}</p>}
      <ListingControls selection={selection} scoped label={`Select all ${shown.length} shown`} search={{ label: 'Search branches', value: query, onChange: setQuery }}>
        <ListingActionButton label="Cut release…" disabled={picked.length === 0} onClick={() => cut(picked)} />
      </ListingControls>
      {shown.length === 0 ? <p className="settings-help">No matching branches.</p> : (
        <Listing layout="grid" className="release-lines-table" aria-label={`${project.name} release lines`}>
          <div className="thead" role="row">
            <span className="thead-cell tcell-main" role="columnheader">Branch</span>
            <span className="thead-cell" role="columnheader">Version</span>
            <span className="thead-cell" role="columnheader">Unreleased</span>
            <span className="thead-cell release-missing" role="columnheader" title={`Missing changes from ${develop}`}>Missing changes from {develop}</span>
            <span className="thead-cell" role="columnheader"><span className="visually-hidden">Actions</span></span>
          </div>
          {shown.map(line => (
            <Fragment key={line.branch}>
              <BranchRow line={line} open={open.has(line.branch)} toggle={() => toggle(line.branch)} activity={activity} lacksLabel={lacksLabel}
                selection={{ checked: selection.picked.has(line.branch), toggle: selection.toggle }} onCut={() => cut([line])} />
              {open.has(line.branch) && (line.develop
                ? <DevelopChanges projectId={project.id} line={line} activity={activity} onShip={(changes) => setDialog({ kind: 'ship', changes })} />
                : <LineChanges line={line} />)}
            </Fragment>
          ))}
        </Listing>
      )}
      {shown.length > 0 && <ListingMore shown={shown.length} total={matching.length} next={Math.min(LISTING_PAGE, matching.length - shown.length)} of="branches" onMore={() => showMore()} />}
      {dialog?.kind === 'ship' && <ShipToDialog projectId={project.id} develop={develop} changes={dialog.changes} lines={lines} activity={activity} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'cut' && <CutDialog projectId={project.id} projectName={project.name} config={config} plans={dialog.plans} views={dialog.views} host={hostOf(lines)} activity={activity} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'start' && developLine && <StartLineDialog projectId={project.id} projectName={project.name} config={config} plan={dialog.plan} lines={lines} develop={develop}
        head={developLine.head} commits={developLine.unreleased} onClose={() => setDialog(null)} onStarted={refresh} />}
    </PageSection>
  );
}

/** How often the lines are read again while a version is still being read. */
const READING_REFRESH_MS = 3_000;

export function ReleasesTab({ project }: { project: Project }) {
  const config = useReleaseConfig(project.id);
  const lines = useReleaseLines(config?.enabled ? project.id : null);
  const activity = useReleaseActivity(config?.enabled ? project.id : null);
  // A version a slow command prints comes after the lines themselves: they are read again until it is there.
  const reading = lines.value.state === 'ready' && lines.value.value.some(l => l.reading);
  const { refresh } = lines;
  const again = useRef(refresh);
  again.current = refresh;
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => void again.current(), READING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [reading, project.id]);
  if (!config?.enabled) return <p className="settings-help">{project.name} does not track release lines. Turn them on in the Settings tab.</p>;
  const loaded = lines.value;
  if (loaded.state !== 'ready') return <p className="settings-help">{loaded.state === 'loading' ? 'Reading release lines…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>;
  return <Table project={project} config={config} lines={loaded.value} activity={activity} refresh={() => void lines.refresh()} />;
}
