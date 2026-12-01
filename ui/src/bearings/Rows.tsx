import { memo, type MouseEvent } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { InboxRowMenu } from '../components/InboxList.tsx';
import { tintFor } from '../colours.ts';
import type { Moment, Project, Thread } from './sample.ts';



export function Chip({ project }: { project: Project }) {
  return (
    <span className="tag-chip tinted" style={tintFor(project.colour).style}>
      {project.name}
    </span>
  );
}
type Menu = (e: MouseEvent) => void;
export const ThreadRow = memo(function ThreadRow({
  thread,
  lead,
  projects,
  age,
  open,
  toggle,
  menu,
  rename,
  save,
}: {
  thread: Thread;
  lead: { text: string; wait?: string };
  projects: Project[];
  age: string;
  open: boolean;
  toggle: () => void;
  menu: Menu;
  rename: boolean;
  save: (text?: string) => void;
}) {
  return (
    <div className="br-row" onContextMenu={menu}>
      {rename ? (
        <Editor value={thread.title} limit={80} save={save} label="Thread title" keepOnBlur />
      ) : (
        <button className="br-open" aria-expanded={open} onClick={toggle}>
          {open ? <ChevronDown /> : <ChevronRight />}
          <span>
            <strong>
              {thread.title}
              {thread.done && <em> · Done</em>}
            </strong>
            {!open && <small>
              {lead.text}
              {lead.wait && ' · ' + lead.wait}
            </small>}
          </span>
        </button>
      )}
      <div className="br-chips">
        {projects.map((p) => (
          <Chip key={p.name} project={p} />
        ))}
        <small>{age}</small>
      </div>
      <InboxRowMenu label={'Actions for ' + thread.title} onClick={menu} />
    </div>
  );
});
export function Editor({
  value,
  limit,
  save,
  label,
  keepOnBlur,
}: {
  keepOnBlur?: boolean;
  value: string;
  limit: number;
  save: (text?: string) => void;
  label: string;
}) {
  return (
    <input
      autoFocus
      aria-label={label}
      defaultValue={value}
      maxLength={limit}
      onFocus={(e) => e.target.select()}
      className="inline-input"
      onBlur={(e) => save(keepOnBlur ? e.currentTarget.value.trim() : undefined)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) save(e.currentTarget.value.trim());
        if (e.key === 'Escape') save();
      }}
    />
  );
}
export const MomentRow = memo(function MomentRow({ moment: m, open, menu, showProject, wait }: { moment: Moment; showProject: boolean; wait?: string; open: () => void; menu: Menu }) {
  return (
    <div className="br-moment" onContextMenu={menu}>
      <button className="br-moment-open" onClick={open}>
        <small>
          {wait ? 'Waiting · ' + wait : m.kind}
          {m.mine ? ' · Added by you' : ''}
        </small>
        <span>{m.text}</span>
        <span className="br-source">
          {showProject && <Chip project={m.project} />}
          <span className="br-source-title" title={m.sessionTitle}>{m.sessionTitle}</span>
          <time>{new Date(m.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
        </span>
        {(m.source === 'waiting' || m.source === 'nearest') && (
          <>
            {m.quote !== m.text && <q>{m.quote}</q>}
            <small>
              {m.source === 'waiting'
                ? 'This exchange has not arrived from Mac mini yet.'
                : 'The original message is missing. Open the nearest message by time.'}
            </small>
          </>
        )}
      </button>
      <InboxRowMenu label={'Actions for ' + m.text} onClick={menu} />
    </div>
  );
});
