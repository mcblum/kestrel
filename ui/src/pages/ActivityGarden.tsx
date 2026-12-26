// The last 30 days at the foot of the Overview dashboard: how many sessions finished on each day and in each project.
// Picking a day or a project lists its sessions, in place of nothing: the foot grows downward for them.
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { ArrowRight, X } from 'lucide-react';
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { activityDayKey, activityGarden } from '@kestrel/navigation';
import { keepOverviewPlace, overviewPlace, type ActivityPick } from '../overview/overviewPlace.ts';
import { opener, openSession } from '../route.ts';
import './activity-garden.css';

/** Below this many finished sessions the empty days are outlined, so the chart still reads as one. */
const SPARSE_BELOW = 3;
/** How many projects show before "+N more". */
const TOP_PROJECTS = 3;

const dateLabel = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const timeLabel = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const countLabel = (count: number) => `${count.toLocaleString()} session${count === 1 ? '' : 's'} finished`;

interface ProjectActivity {
  key: string;
  name: string;
  sessions: SessionView[];
}

const projectKey = (session: SessionView) => (session.filing.projectId ? `project:${session.filing.projectId}` : 'unscoped');

function byProject(sessions: readonly SessionView[], nameOf: (session: SessionView) => string): ProjectActivity[] {
  const grouped = new Map<string, ProjectActivity>();
  for (const session of sessions) {
    const key = projectKey(session);
    const group = grouped.get(key);
    if (group) group.sessions.push(session);
    else grouped.set(key, { key, name: nameOf(session), sessions: [session] });
  }
  return [...grouped.values()].sort((a, b) => b.sessions.length - a.sessions.length || a.name.localeCompare(b.name));
}

/** The day it is, kept right while the page stays open over midnight. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function Picked({ name, sessions, metaOf, onClose }: { name: string; sessions: readonly SessionView[]; metaOf: (session: SessionView) => string; onClose: () => void }) {
  return (
    <div className="activity-garden-selection">
      <div className="activity-garden-selection-heading">
        <h3>{name} <span>· {countLabel(sessions.length)}</span></h3>
        <button type="button" className="icon-button inbox-row-menu" aria-label="Close activity details" title="Close" onClick={onClose}><X aria-hidden /></button>
      </div>
      {sessions.length === 0 ? <p>No sessions finished on this day.</p> : (
        <ul>
          {sessions.map((session) => (
            <li key={session.id}>
              <button type="button" title={session.title} {...opener((newTab) => openSession(session.id, newTab))}>
                <span>{session.title}</span>
                <span className="activity-garden-when">{metaOf(session)}</span>
                <ArrowRight aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ActivityGarden({ workspace }: { workspace: WorkspaceState }) {
  const now = useNow();
  const { days, total, peak } = useMemo(() => activityGarden([...workspace.sessions, ...workspace.archived.sessions], now), [workspace.sessions, workspace.archived.sessions, now]);
  const nameOf = useMemo(() => {
    const names = new Map([...workspace.projects, ...workspace.archived.projects].map((p) => [p.id, p.name]));
    return ({ filing }: SessionView) => (filing.projectId ? names.get(filing.projectId) ?? 'Unknown project' : 'No project');
  }, [workspace.projects, workspace.archived.projects]);
  const projects = useMemo(() => byProject(days.flatMap((day) => day.sessions), nameOf), [days, nameOf]);
  const [showAllProjects, setShowAllProjects] = useState(false);
  const today = activityDayKey(now);
  const [selected, setSelected] = useState<ActivityPick | null>(() => overviewPlace().picked);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);

  const isPicked = (kind: ActivityPick['kind'], key: string) => selected?.kind === kind && selected.key === key;
  const pick = (next: ActivityPick | null) => {
    setSelected(next);
    keepOverviewPlace({ picked: next });
  };
  const toggle = (kind: ActivityPick['kind'], key: string) => pick(isPicked(kind, key) ? null : { kind, key });
  const pickedDay = days.find((day) => isPicked('day', day.key));
  const pickedProject = projects.find((project) => isPicked('project', project.key));
  const preview = days.find((day) => day.key === (hovered ?? focused));
  const tabDay = days.some((day) => day.key === focused) ? focused : today;
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -index, End: days.length - 1 - index };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    const target = days[Math.max(0, Math.min(days.length - 1, index + offsets[event.key]!))]!;
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-day="${target.key}"]`)?.focus();
  };

  return (
    <section className="page-section activity-garden" data-sparse={total < SPARSE_BELOW || undefined} aria-labelledby="activity-garden-title">
      <div className="activity-garden-figures">
        <div className="activity-garden-summary">
          <h2 id="activity-garden-title">Last 30 days</h2>
          <p><strong>{total.toLocaleString()}</strong> session{total === 1 ? '' : 's'} finished</p>
        </div>
        <div className="activity-garden-calendar">
          <div className="activity-garden-caption">
            <span>{preview ? `${dateLabel(preview.date)} · ${countLabel(preview.sessions.length)}` : 'Sessions finished per day'}</span>
            <span>{dateLabel(days[0]!.date)} – Today</span>
          </div>
          <div className="activity-garden-grid" role="group" aria-label="Finished sessions over the last 30 days, oldest first. Use the left and right arrow keys to explore days, Enter to view sessions.">
            {days.map((day, index) => {
              const label = `${dateLabel(day.date)}: ${countLabel(day.sessions.length)}`;
              return (
                <button key={day.key} type="button" className="activity-garden-day" data-day={day.key} data-empty={day.sessions.length === 0 || undefined} data-today={day.key === today || undefined}
                  tabIndex={day.key === tabDay ? 0 : -1} aria-label={label} aria-pressed={isPicked('day', day.key)}
                  onMouseEnter={() => setHovered(day.key)} onMouseLeave={() => setHovered(null)} onFocus={() => setFocused(day.key)} onBlur={() => setFocused(null)}
                  onKeyDown={(event) => move(event, index)} onClick={() => toggle('day', day.key)}>
                  <span style={{ height: `${peak ? (day.sessions.length / peak) * 100 : 0}%` }} />
                </button>
              );
            })}
          </div>
        </div>
        <div className="activity-garden-projects">
          <div className="activity-garden-caption">
            <span>By project</span>
            {projects.length > TOP_PROJECTS && (
              <button type="button" className="link-button activity-garden-project-more" aria-label={showAllProjects ? 'Show fewer projects' : `Show ${projects.length - TOP_PROJECTS} more projects`} aria-expanded={showAllProjects} aria-controls="activity-garden-project-list" onClick={() => setShowAllProjects(!showAllProjects)}>
                {showAllProjects ? 'Show fewer' : `+${projects.length - TOP_PROJECTS} more`}
              </button>
            )}
          </div>
          <div className="activity-garden-project-list" data-all={showAllProjects || undefined} id="activity-garden-project-list" role="group" aria-label="Finished sessions by project over the last 30 days">
            {(showAllProjects ? projects : projects.slice(0, TOP_PROJECTS)).map((project) => (
              <button type="button" className="activity-garden-project-row" key={project.key} title={`${project.name} · ${countLabel(project.sessions.length)}`} aria-label={`${project.name}: ${countLabel(project.sessions.length)}`}
                aria-pressed={isPicked('project', project.key)} onClick={() => toggle('project', project.key)}>
                <span className="activity-garden-project-name">{project.name}</span>
                <span className="activity-garden-project-track" aria-hidden><span style={{ width: `${(project.sessions.length / total) * 100}%` }} /></span>
                <b>{project.sessions.length.toLocaleString()}</b>
              </button>
            ))}
            {projects.length === 0 && <p className="activity-garden-detail">Your finished work will appear here.</p>}
          </div>
        </div>
      </div>
      {pickedDay && <Picked name={dateLabel(pickedDay.date)} sessions={pickedDay.sessions} metaOf={(s) => `${nameOf(s)} · ${timeLabel(s.completedAt!)}`} onClose={() => pick(null)} />}
      {pickedProject && <Picked name={pickedProject.name} sessions={pickedProject.sessions} metaOf={(s) => `${dateLabel(new Date(s.completedAt!))} · ${timeLabel(s.completedAt!)}`} onClose={() => pick(null)} />}
    </section>
  );
}
