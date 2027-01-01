// A run's finished work under "Merge requests" on its page: for each repository what is ready to go into one, what is
// being combined, what is in the way and what can be done about it, and the requests there are. Combining is asked of the
// plan (`combine`); a request's own steps are its workflow card's, in the session that has it, wherever that runs.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, GitBranch, GitMerge, GitPullRequest, TriangleAlert } from 'lucide-react';
import type { HostTerms } from '@kestrel/agent-contract/core';
import { policyInForce, trackName, type LaidBox } from '@kestrel/factories';
import { DialogShell } from '../../components/DialogShell.tsx';
import { Listing } from '../../components/Listing.tsx';
import { ListingActionButton } from '../../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rowClick } from '../../components/ListingSelection.tsx';
import { PageSection } from '../../components/PageSection.tsx';
import { useRemembered } from '../../factories/remembered.ts';
import { actionClick, openSession } from '../../route.ts';
import { openPullRequest } from '../../sessionView.ts';
import { useApp } from '../../store.ts';
import { StandChip, StandDot } from './PlanStand.tsx';
import { Said, SessionLink } from './RunNeeds.tsx';
import { ReplyField } from './RunReply.tsx';
import type { TermsOf } from './run-terms.ts';
import { groupFacts, groupHead, requestName, unfinishedOf, type WorkGroup } from './run-work.ts';
import { canReply, placeOfSession } from './run-words.ts';
import type { PlanView } from './usePlan.ts';
import type { PlanComputers } from './usePlanComputers.ts';

/** How many sessions find the search of their list worth its room. */
const SEARCH_FROM = 6;

interface Source {
  id: string;
  name: string;
  meta: string;
  branch: string | null;
  items: string[];
}

export function useProjectName(): (id: string) => string {
  const projects = useApp((s) => s.workspace?.projects);
  return useMemo(() => (id) => projects?.find((p) => p.id === id)?.name ?? 'A project that is gone', [projects]);
}

/** Each session of some work as its row says it: its step, its items, its computer and its branch. */
function useSources(view: PlanView, computers: PlanComputers): (sessions: readonly string[], items: readonly string[]) => Source[] {
  const sessionsById = useApp((s) => s.sessionsById);
  return (sessions, keys) => sessions.map((id) => {
    const place = placeOfSession(view.layout, id);
    const session = sessionsById.get(id);
    const items = keys.filter((key) => view.needs.items[key]?.session === id);
    const numbers = view.row.items.length ? view.layout.tracks.flatMap((t) => t.boxes).flatMap((b) => b.items).filter((i) => items.includes(i.key)).map((i) => `#${i.number}`) : [];
    const at = computers.several ? computers.all.find((c) => c.id === (session?.runsOn ?? computers.here))?.name : undefined;
    return {
      id, name: place ? `${trackName(place.track)} · ${place.box.name}` : session?.title ?? 'A session that is gone',
      meta: [numbers.join(', '), at].filter(Boolean).join(' · '), branch: items.map((key) => view.needs.items[key]?.branch).find(Boolean) ?? null, items,
    };
  });
}

/** The words of a row: what it is, its branch, and where it stands. A button where there is a session to open. */
function Cells({ source, status, tone }: { source: Source; status: ReactNode; tone?: 'red' }) {
  return <span className="run-cells">
    <button type="button" className="inbox-open" title={`Open ${source.name}`} {...actionClick((newTab) => openSession(source.id, newTab))}>
      <span className="inbox-title">{source.name}<ArrowUpRight aria-hidden /></span>
      <span className="inbox-meta">{source.meta}</span>
    </button>
    <code>{source.branch}</code>
    <span className="run-cell-note" data-tone={tone}>{status}</span>
  </span>;
}

function Waiting({ box, track, numbers, view }: { box: LaidBox; track: string; numbers: string; view: { stand: Parameters<typeof StandDot>[0]['stand'] } }) {
  const session = box.open?.kind === 'session' ? box.open.id : null;
  return <li className="inbox-row run-source">
    <StandDot stand={view.stand} />
    <span className="run-cells">
      <span className="inbox-open run-still"><span className="inbox-title">{track} · {box.name}</span><span className="inbox-meta">{numbers}</span></span>
      <code />
      <span className="run-cell-note"><StandChip stand={view.stand} {...(session ? { open: (newTab: boolean) => openSession(session, newTab), openLabel: 'Open its session' } : {})} /></span>
    </span>
  </li>;
}

const sentence = (why: string): string => `${why.slice(0, 1).toUpperCase()}${why.slice(1)}`;

type Asking = { kind: 'combine' | 'split'; sessions: string[] };

function Confirm({ opens, asking, sources, project, terms, combine, close }: { /** Kestrel starts the workflow itself. */ opens: boolean; asking: Asking; sources: readonly Source[]; project: string; terms: HostTerms; combine: () => void; close: () => void }) {
  const chosen = sources.filter((s) => asking.sessions.includes(s.id));
  const left = sources.filter((s) => !asking.sessions.includes(s.id));
  const isSplit = asking.kind === 'split';
  return <DialogShell className="run-remove" icon={<GitBranch size={20} aria-hidden />} eyebrow={`${project} · ${terms.longTitle}s`} busy={false} onClose={close}
    title={isSplit ? `Keep this work in a separate ${terms.short}?` : `Combine ${chosen.length} ${chosen.length === 1 ? 'session' : 'sessions'} now?`}
    actions={<button type="button" className="pr-merge-confirm" data-autofocus onClick={() => { combine(); close(); }}>{isSplit ? `Prepare separate ${terms.short}` : 'Combine now'}</button>}>
    <p><strong>{chosen.map((s) => s.name).join(', ')}</strong></p>
    {left.length > 0 && <p>{left.map((s) => s.name).join(', ')} will go into {isSplit ? 'another' : 'a later'} {terms.short}.</p>}
    <p>A session merges the selected branches and runs the project’s checks. {opens ? `Then Kestrel opens the ${terms.short}, as you allowed.` : `Then you get the ${terms.short} workflow.`}</p>
  </DialogShell>;
}

/** What the user ticked or unticked, kept with the run; a session nobody touched is in, unless it is in the way. */
function useChosen(key: string, ids: readonly string[], blocked: ReadonlySet<string>) {
  const [saved, save] = useRemembered(key, '{}');
  const touched = useMemo((): Record<string, boolean> => { try { return JSON.parse(saved) as Record<string, boolean>; } catch { return {}; } }, [saved]);
  const anchor = useRef<string | null>(null);
  const picked = new Set(ids.filter((id) => touched[id] ?? !blocked.has(id)));
  const set = (some: readonly string[], on: boolean) => save(JSON.stringify({ ...touched, ...Object.fromEntries(some.map((id) => [id, on])) }));
  return {
    picked, set,
    toggle: (visible: readonly string[]) => (id: string, on: boolean, range: boolean) => {
      const [a, b] = [visible.indexOf(anchor.current ?? id), visible.indexOf(id)];
      anchor.current = id;
      set(range && a >= 0 ? visible.slice(Math.min(a, b), Math.max(a, b) + 1) : [id], on);
    },
  };
}

function Group({ group, view, computers, terms, stands, opened, open }: { group: WorkGroup; view: PlanView; computers: PlanComputers; terms: HostTerms; stands: ReadonlyMap<string, Parameters<typeof StandDot>[0]['stand']>; opened: boolean; open: (on: boolean) => void }) {
  const { work, loose } = group;
  const project = useProjectName()(work.project);
  const sourcesOf = useSources(view, computers);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [query, setQuery] = useState('');
  const blocked = useMemo(() => new Set((work.blocked ?? []).map((b) => b.session)), [work.blocked]);
  const sources = loose ? sourcesOf(loose.sessions, loose.items) : sourcesOf(work.sessions, work.items);
  const { picked, set, toggle } = useChosen(`run.${view.row.id}.${work.project}.${work.track ?? ''}.combine`, sources.map((s) => s.id), blocked);
  const isCombining = view.combining.has(work.project);
  const waits = loose ? unfinishedOf(view.layout, work) : [];
  const isLed = view.plan.policy?.granted !== undefined && policyInForce(view.plan).combine === (work.track === null ? 'repository' : 'track');
  const track = work.track === null ? null : view.layout.tracks.find((t) => t.id === work.track);
  const isStuck = work.stage === 'blocked' || work.stage === 'stopped' || work.stage === 'failed';
  const waitsForUser = group.need !== null && !isStuck;
  const chosen = sources.filter((s) => picked.has(s.id));
  const visible = sources.filter((s) => `${s.name} ${s.meta} ${s.branch ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()));

  const combine = (sessions: readonly string[]) => {
    const items = sources.filter((s) => sessions.includes(s.id)).flatMap((s) => s.items);
    // All of it is asked for as that: what finishes meanwhile is then in it too.
    void view.combine({ do: 'combine', project: work.project, ...(work.track === null ? {} : { track: work.track }), ...(sessions.length === sources.length ? {} : { items }) });
  };
  const holder = work.combine ?? (work.request ? work.sessions[0] ?? null : null);
  const reply = group.need?.kind === 'combine' ? group.need.reply : null;
  // One that never began has no session of its own.
  const own = group.need?.kind === 'combine' ? group.need.session : holder;
  const openWork = own === null ? undefined : actionClick((newTab) => {
    if (work.request?.number != null && ['open', 'draft', 'merged', 'closed'].includes(work.stage)) openPullRequest(own, { number: work.request.number });
    openSession(own, newTab);
  });
  const goes = work.stage === 'start' ? 'Review workflow' : work.stage === 'input' || work.stage === 'failed' || work.stage === 'working' ? 'Open workflow'
    : work.request ? `View ${requestName(work.request, terms)}` : 'Open session';
  const branch = useApp((s) => (work.combine === null ? null : s.sessionsById.get(work.combine)?.branch ?? null));
  const Mark = isStuck ? TriangleAlert : work.stage === 'merged' ? GitMerge : GitPullRequest;
  const head = isCombining && loose ? `Combining ${chosen.length === 1 ? '1 session' : `${chosen.length} sessions`}` : groupHead(group, terms);

  return <section className="plan-panel run-work" aria-label={[project, track && trackName(track), head].filter(Boolean).join(' · ')} data-stand={isStuck ? 'stopped' : undefined} data-run-work={holder ?? undefined} data-needs={group.need !== null || undefined} tabIndex={-1}>
    <Mark className={isStuck ? 'run-stopped' : undefined} aria-hidden />
    <div className="run-work-text">
      <div className="run-work-head"><strong>{[project, track ? trackName(track) : null, group.part && `Group ${group.part}`].filter(Boolean).join(' · ')}</strong>
        <span role="status">{waitsForUser && <i className="status-dot amber" aria-hidden />}{(isCombining && loose !== null) || ['starting', 'combining', 'working'].includes(work.stage) ? <i className="working-pulse" aria-hidden /> : null}{head}</span></div>
      <p>{isCombining && loose ? 'Kestrel is asking each session’s computer where its branch is.' : [branch, groupFacts(group, waits, isLed, terms)].filter(Boolean).join(' · ')}</p>
    </div>
    <div className="plan-panel-actions">
      <button type="button" className="link-button run-reveal" aria-expanded={opened} onClick={() => open(!opened)}>{loose ? 'Choose sessions' : work.sessions.length === 1 ? '1 session' : `${work.sessions.length} sessions`}<ChevronRight aria-hidden /></button>
      {isStuck && loose && <button type="button" className="secondary-button small" disabled={isCombining} onClick={() => combine(sources.map((s) => s.id))}>Try again</button>}
      {loose && !opened && chosen.length > 0 && !(isStuck && chosen.length === sources.length) && <button type="button" className="secondary-button small" disabled={isCombining} onClick={() => setAsking({ kind: 'combine', sessions: chosen.map((s) => s.id) })}>Combine {chosen.length} now…</button>}
      {openWork && <button type="button" className={`${work.stage === 'start' ? 'primary' : 'secondary'}-button small`} {...openWork}>{goes}<ArrowUpRight aria-hidden /></button>}
    </div>
    {work.blocked?.length ? <ul className="run-blocks" aria-label="In the way">{work.blocked.map((b) => <li key={b.session}><SessionLink id={b.session} /><span>{sentence(b.why)}</span></li>)}</ul> : null}
    {own !== null && group.need?.kind === 'combine' && <div className="run-work-reply">
      {reply && <Said reply={reply} session={own} />}
      {canReply(own, view.facts) && <ReplyField session={own} from="panel" />}
    </div>}
    {opened && <div className="run-work-list">
      {loose && <ListingControls label="Select all finished sessions" selection={{ visible: visible.map((s) => s.id), picked, selected: visible.filter((s) => picked.has(s.id)).map((s) => s.id), toggle: toggle(visible.map((s) => s.id)), selectShown: set }}
        {...(sources.length >= SEARCH_FROM || query ? { search: { label: 'Search sessions', value: query, onChange: setQuery } } : {})}>
        <ListingActionButton label="Combine selected…" disabled={!chosen.length || isCombining} onClick={() => setAsking({ kind: 'combine', sessions: chosen.map((s) => s.id) })}
          menu={{ label: 'More actions for the selected sessions', disabled: !chosen.length || chosen.length === sources.length || isCombining, items: [{ id: 'split', label: `Set aside for a separate ${terms.short}…` }], onPick: () => setAsking({ kind: 'split', sessions: chosen.map((s) => s.id) }) }} />
      </ListingControls>}
      <Listing layout="list">
        {visible.map((s) => <li key={s.id} className="inbox-row run-source" onClick={loose ? (e) => rowClick(e, s.id, { checked: picked.has(s.id), toggle: toggle(visible.map((v) => v.id)) }) : undefined}>
          {loose ? <ListingCheckbox id={s.id} label={s.name} checked={picked.has(s.id)} toggle={toggle(visible.map((v) => v.id))} /> : <StandDot stand="done" />}
          <Cells source={s} status={blocked.has(s.id) ? 'In the way' : loose ? 'Finished' : 'Included'} {...(blocked.has(s.id) ? { tone: 'red' as const } : {})} />
        </li>)}
        {!visible.length && query && <li className="plan-hint run-none">No matching sessions.</li>}
        {!query && !loose && (work.left ?? []).map((l) => {
          const [source] = sourcesOf([l.session], l.items);
          return <li key={`left-${l.session}`} className="inbox-row run-source"><StandDot stand="later" label="Left out" /><Cells source={source!} status={sentence(l.why)} /></li>;
        })}
        {!query && waits.map(({ box, items }) => <Waiting key={box.id} box={box} view={{ stand: stands.get(box.id) ?? 'waiting' }} track={trackName(view.layout.tracks.find((t) => t.id === box.track)!)} numbers={items.map((i) => `#${i.number}`).join(', ')} />)}
      </Listing>
    </div>}
    {asking && <Confirm opens={policyInForce(view.plan).open} asking={asking} sources={sources} project={project} terms={terms} combine={() => combine(asking.sessions)} close={() => setAsking(null)} />}
  </section>;
}

export function RunWork({ view, groups, computers, termsOf, stands, opened, open }: { view: PlanView; groups: readonly WorkGroup[]; computers: PlanComputers; termsOf: TermsOf; stands: ReadonlyMap<string, Parameters<typeof StandDot>[0]['stand']>; opened: ReadonlySet<string>; open: (id: string, on: boolean) => void }) {
  if (!groups.length) return null;
  const terms = (g: WorkGroup): HostTerms => termsOf(g.work.project, g.work.combine ?? g.work.sessions[0], g.work.request?.url);
  return <PageSection title={`${terms(groups[0]!).longTitle}s`} className="run-works">
    {groups.map((g) => {
      const id = `work:${g.work.project}:${g.id}`;
      return <Group key={g.id} group={g} view={view} computers={computers} terms={terms(g)} stands={stands} opened={opened.has(id)} open={(on) => open(id, on)} />;
    })}
  </PageSection>;
}
