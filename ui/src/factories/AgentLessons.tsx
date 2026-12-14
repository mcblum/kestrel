// An agent's lessons on its page (docs/designs/factories.md section 4; drawn in design/factory-agent: ask, prune, full,
// mature, selected): newest first, filtered to what waits on the user, checked in bulk as Code reviews' rows are. A lesson
// opens to what taught it and the session it came from; its answers are Keep / Not now / Edit while it is proposed, and
// Mark seen / Remove / Edit once kept. A reworded lesson is a draft under the page's one Save bar. Removing shows a toast
// whose Undo puts the lessons back by the same route the other way.
import { memo, useMemo } from 'react';
import { ArrowUpRight, Check, ChevronRight, Layers } from 'lucide-react';
import { LESSON_FROM_LABEL, LESSON_MAX, LESSONS_MAX, lessonWaits, pendingLessons, type AccountAgent, type AgentLesson, type LearningMode } from '@kestrel/server/account-agents';
import { ListingCheckbox, ListingControls, rowClick, useListingSelection, type RowSelection } from '../components/ListingSelection.tsx';
import { openSession, opener } from '../route.ts';
import { useApp } from '../store.ts';
import { toasts } from '../toasts.ts';
import { changeLesson, removeLessons, restoreLessons, setAgentLearning } from './agentsData.ts';
import { LEARNING_LABEL } from './LearningSetting.tsx';
import { selectionKey, useRemembered } from './remembered.ts';

const when = (at: number): string => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const FILTERS = ['all', 'waiting'] as const;
const isFilter = (v: string): boolean => (FILTERS as readonly string[]).includes(v);

/** Lessons removed, with a toast whose Undo puts them back. */
export async function removeWithUndo(agentId: string, keys: readonly string[]): Promise<void> {
  const answer = await removeLessons(agentId, keys);
  if (!answer) return;
  const n = answer.removed.length;
  toasts.show(n === 1 ? `Removed “${answer.removed[0]!.text}”` : `Removed ${n} lessons`, async () => void (await restoreLessons(agentId, answer.removed)));
}

interface Props {
  agent: AccountAgent;
  mode: LearningMode;
  drafts: ReadonlyMap<string, string>;
  draft: (key: string, text: string | null) => void;
  /** Starts a session that folds the lessons into the instructions (offered when the list is full). */
  fold: () => void;
}

/** The select's value for "Follow the account's setting": the agent keeps no mode of its own. */
const FOLLOW = 'account';

export function AgentLessons({ agent, mode, drafts, draft, fold }: Props) {
  const pending = pendingLessons(agent);
  const waiting = pending.proposed + pending.fresh;
  // Starts on what waits on the user while anything does, until the user picks a filter (design section 15).
  const [filter, setFilter] = useRemembered(`agent.${agent.id}.lessons`, waiting > 0 ? 'waiting' : 'all', isFilter);
  const [open, setOpen] = useRemembered(`agent.${agent.id}.lesson`, '');
  const shown = useMemo(() => (filter === 'waiting' && waiting ? agent.lessons.filter(lessonWaits) : agent.lessons), [agent.lessons, filter, waiting]);
  const ids = useMemo(() => shown.map((l) => l.key), [shown]);
  const selection = useListingSelection(ids, selectionKey(`agent.${agent.id}.lessons`));
  const full = agent.lessons.length >= LESSONS_MAX;
  const remove = async () => {
    const keys = selection.selected;
    await removeWithUndo(agent.id, keys);
    selection.selectShown(keys, false);
  };
  return <section>
    <div className="agent-section">
      <h2><Layers aria-hidden />Lessons</h2><span className="muted">{agent.lessons.length} / {LESSONS_MAX}</span><div className="space" />
      <AgentLearningChoice agent={agent} mode={mode} />
    </div>
    {full && <div className="limit"><b>All {LESSONS_MAX} lessons are in use.</b><button type="button" className="secondary-button small" onClick={fold}>Fold lessons into the instructions</button></div>}
    {waiting > 0 && <div className="lesson-filters" role="group" aria-label="Show lessons">
      <button type="button" className="secondary-button small" aria-pressed={filter !== 'waiting'} onClick={() => setFilter('all')}>All</button>
      <button type="button" className="secondary-button small" aria-pressed={filter === 'waiting'} onClick={() => setFilter('waiting')}>{filter === 'waiting' && <Check aria-hidden />}{mode === 'ask' ? 'Proposed' : 'New'} · {waiting}</button>
    </div>}
    {agent.lessons.length === 0
      ? <p className="muted">Lessons appear here when the agent learns from a correction.</p>
      : <>
        <div className="agent-lesson-tools"><ListingControls selection={selection}>{selection.selected.length > 0 && <div className="agent-bulk-actions"><button type="button" className="secondary-button small" onClick={() => void remove()}>Remove</button></div>}</ListingControls></div>
        {shown.map((l) => <LessonRow key={l.key} agentId={agent.id} lesson={l} expanded={open === l.key} toggleOpen={() => setOpen(open === l.key ? '' : l.key)}
          edited={drafts.get(l.key)} draft={draft} checked={selection.picked.has(l.key)} toggle={selection.toggle} />)}
      </>}
  </section>;
}

interface RowProps extends RowSelection {
  agentId: string;
  lesson: AgentLesson;
  expanded: boolean;
  toggleOpen: () => void;
  /** The reworded text while it is a draft; undefined when it is not being edited. */
  edited: string | undefined;
  draft: (key: string, text: string | null) => void;
}

const stateLabel = (l: AgentLesson): string | null => (l.state === 'proposed' ? 'Proposed' : l.seen ? null : 'New');

const LessonRow = memo(function LessonRow({ agentId, lesson, expanded, toggleOpen, edited, draft, checked, toggle }: RowProps) {
  const sessionTitle = useApp((s) => (lesson.session ? s.sessionsById.get(lesson.session)?.title : undefined));
  const state = stateLabel(lesson);
  const meta = [LESSON_FROM_LABEL[lesson.from.kind], when(lesson.at), `v${lesson.version}`].join(' · ');
  const quoted = lesson.from.kind === 'design' || lesson.from.kind === 'user';
  return <div className="lesson" onClick={(e) => rowClick(e, lesson.key, { checked, toggle })}>
    <ListingCheckbox id={lesson.key} label={lesson.text} checked={checked} toggle={toggle} />
    <div className="lesson-body">
      <button type="button" className="lesson-title" aria-expanded={expanded} onClick={toggleOpen}><span>{lesson.text}</span><ChevronRight size={15} aria-hidden /></button>
      <small>{state && <span className={`lesson-state ${state}`}>{state} · </span>}{meta}</small>
      {expanded && <div className="lesson-evidence">
        {lesson.from.note && <p>{quoted ? `“${lesson.from.note}”` : lesson.from.note}</p>}
        {lesson.session && <button type="button" className="text-action" {...opener((newTab) => openSession(lesson.session!, newTab))}>{sessionTitle ?? 'The session it came from'}<ArrowUpRight size={13} aria-hidden /></button>}
        {edited !== undefined && <textarea aria-label="Lesson" autoFocus maxLength={LESSON_MAX} value={edited} onChange={(e) => draft(lesson.key, e.target.value)} />}
        <div className="lesson-actions">
          {lesson.state === 'proposed'
            ? <><button type="button" className="secondary-button small" onClick={() => void changeLesson(agentId, lesson.key, { keep: true })}>Keep</button>
              <button type="button" className="secondary-button small" onClick={() => void removeWithUndo(agentId, [lesson.key])}>Not now</button></>
            : <>{!lesson.seen && <button type="button" className="secondary-button small" onClick={() => void changeLesson(agentId, lesson.key, { seen: true })}>Mark seen</button>}
              <button type="button" className="secondary-button small" onClick={() => void removeWithUndo(agentId, [lesson.key])}>Remove</button></>}
          {edited === undefined && <button type="button" className="secondary-button small" onClick={() => draft(lesson.key, lesson.text)}>Edit</button>}
        </div>
      </div>}
    </div>
  </div>;
});

export function AgentLearningChoice({ agent, mode }: { agent: AccountAgent; mode: LearningMode }) {
  return <select aria-label="How this agent learns" value={agent.learn ?? FOLLOW} onChange={(e) => void setAgentLearning(agent.id, e.target.value === FOLLOW ? null : e.target.value as LearningMode)}>
        <option value={FOLLOW}>Follow the account's setting{agent.learn ? '' : ` (${LEARNING_LABEL[mode]})`}</option>
        {(Object.keys(LEARNING_LABEL) as LearningMode[]).map((m) => <option key={m} value={m}>{LEARNING_LABEL[m]}</option>)}
      </select>;
}
