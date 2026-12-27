// Work added to a run while it goes on: a step in a track, or a track of its own. What is typed is kept, for this
// account, until it is added or cancelled.
import { useEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import type { Project } from '@kestrel/agent-contract/core';
import { TRACK_NAME_MAX, trackName, type LaidTrack } from '@kestrel/factories';
import { InboxPick } from '../../components/InboxList.tsx';
import { useApp } from '../../store.ts';
import { WORK_MAX, type NewStep, type NewTrackWork } from './run-changes.ts';
import type { PlanComputers } from './usePlanComputers.ts';

export interface Draft {
  /** The track it goes in; null: a new one. */
  track: string | null;
  name: string;
  text: string;
  by: NewStep['by'];
  project: string | null;
  before: string;
}

const NO_PROJECTS: readonly Project[] = [];

/** A draft as it was kept, or null when it is not one. */
export function draftOf(saved: string): Draft | null {
  try {
    const d = JSON.parse(saved) as Partial<Draft> | null;
    if (!d || typeof d.text !== 'string' || typeof d.name !== 'string' || typeof d.before !== 'string') return null;
    return { track: typeof d.track === 'string' ? d.track : null, name: d.name, text: d.text, by: d.by === 'you' ? 'you' : 'session', project: typeof d.project === 'string' ? d.project : null, before: d.before };
  } catch {
    return null;
  }
}

function ProjectPick({ value, computers, onChange }: { value: string | null; computers: PlanComputers; onChange: (project: string | null) => void }) {
  const projects = useApp((s) => s.workspace?.projects) ?? NO_PROJECTS;
  const usable = projects.filter((p) => p.id === value || [null, ...computers.all.map((c) => c.id)].some((c) => computers.canTake(p.id, c)));
  return <label className="plan-field"><span aria-hidden>Project</span>
    <InboxPick label="Project" any="No project" value={value ?? ''} choices={usable.map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => onChange(v || null)} /></label>;
}

function Form({ title, beside, note, submit, ready, onSubmit, onCancel, children }: { title: string; /** Another way to do it, beside the title. */ beside?: ReactNode; note: string; submit: string; ready: boolean; onSubmit: () => void; onCancel: () => void; children: ReactNode }) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.scrollIntoView({ block: 'nearest' });
    form.current?.querySelector<HTMLElement>('input, textarea')?.focus();
  }, []);
  const send = (e: FormEvent | KeyboardEvent) => { e.preventDefault(); if (ready) onSubmit(); };
  return <form ref={form} className="plan-panel run-add" aria-label={title} onSubmit={send} onKeyDown={(e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onCancel(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(e);
  }}>
    <Plus aria-hidden />
    <div className="plan-settings">
      {beside ? <div className="run-question"><strong>{title}</strong>{beside}</div> : <strong>{title}</strong>}
      {children}
      <footer><small>{note}</small><div className="plan-panel-actions">
        <button type="button" className="secondary-button small" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button small" disabled={!ready}>{submit}</button>
      </div></footer>
    </div>
  </form>;
}

export const linesOf = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean);

function TrackForm({ draft, set, computers, add, cancel, talk }: { talk: ReactNode; draft: Draft; set: (draft: Draft) => void; computers: PlanComputers; add: (track: NewTrackWork) => void; cancel: () => void }) {
  const items = linesOf(draft.text);
  return <Form title="New track" beside={talk} note="One session does these in order, alongside the other tracks." submit="Add and start track" ready={items.length > 0 && draft.name.trim() !== ''} onCancel={cancel}
    onSubmit={() => add({ name: draft.name.trim(), project: draft.project, items: items.map((text) => ({ key: crypto.randomUUID(), text })) })}>
    <div className="run-fields">
      <label className="plan-field"><span aria-hidden>Track name</span><input aria-label="Track name" className="form-control" value={draft.name} maxLength={TRACK_NAME_MAX} onChange={(e) => set({ ...draft, name: e.target.value })} /></label>
      <ProjectPick value={draft.project} computers={computers} onChange={(project) => set({ ...draft, project })} />
    </div>
    <label className="plan-field"><span aria-hidden>Work items, one per line</span><textarea aria-label="Work items, one per line" className="form-control" rows={4} value={draft.text} onChange={(e) => set({ ...draft, text: e.target.value })} /></label>
  </Form>;
}

function StepForm({ draft, set, track, computers, add, cancel }: { draft: Draft; set: (draft: Draft) => void; track: LaidTrack; computers: PlanComputers; add: (step: NewStep) => void; cancel: () => void }) {
  const queued = track.boxes.filter((b) => !b.started);
  const before = queued.find((b) => b.id === draft.before);
  const above = (before ? track.boxes.slice(0, track.boxes.indexOf(before)) : track.boxes).filter((b) => b.items.some((i) => !i.checked)).at(-1);
  const isDone = track.boxes.every((b) => b.items.every((i) => i.checked));
  const isYours = draft.by === 'you';
  const note = above ? `Runs after “${above.name}”.` : isDone ? `This track has finished. ${isYours ? 'You can do it now.' : 'The new step can start now.'}` : isYours ? 'You can do it now.' : 'The new step can start now.';
  return <Form title={`Add a step to ${trackName(track)}`} note={note} submit={above ? 'Add to queue' : isYours ? 'Add step' : 'Add and start step'} ready={draft.text.trim() !== ''} onCancel={cancel}
    onSubmit={() => add({ key: crypto.randomUUID(), text: draft.text, track: track.id, ...(before ? { before: before.id } : {}), by: draft.by, project: draft.project })}>
    <label className="plan-field"><span aria-hidden>Work to add</span><textarea aria-label="Work to add" className="form-control" rows={3} maxLength={WORK_MAX} placeholder="Describe the task…" value={draft.text} onChange={(e) => set({ ...draft, text: e.target.value })} /></label>
    <div className="run-fields">
      <label className="plan-field"><span aria-hidden>Who does it</span><InboxPick label="Who does it" any="A session" value={isYours ? 'you' : ''} choices={[{ value: 'you', label: 'You' }]} onChange={(v) => set({ ...draft, by: v === 'you' ? 'you' : 'session' })} /></label>
      {!isYours && <ProjectPick value={draft.project} computers={computers} onChange={(project) => set({ ...draft, project })} />}
      <label className="plan-field"><span aria-hidden>Position</span><InboxPick label="Position" any="End of track" value={before?.id ?? ''} choices={queued.map((b) => ({ value: b.id, label: `Before ${b.name}` }))} onChange={(v) => set({ ...draft, before: v })} /></label>
    </div>
  </Form>;
}

export function AddWork({ draft, set, tracks, computers, addStep, addTrack, talk }: { /** Opens the orchestrator's conversation, where a track can be asked for in words. */ talk: ReactNode; draft: Draft; set: (draft: Draft | null) => void; tracks: readonly LaidTrack[]; computers: PlanComputers; addStep: (step: NewStep) => void; addTrack: (track: NewTrackWork) => void }) {
  const cancel = () => set(null);
  if (draft.track === null) return <TrackForm draft={draft} set={set} computers={computers} add={addTrack} cancel={cancel} talk={talk} />;
  // Its track can be gone since: what was typed becomes no other track's by itself.
  const track = tracks.find((t) => t.id === draft.track);
  return track ? <StepForm key={track.id} draft={draft} set={set} track={track} computers={computers} add={addStep} cancel={cancel} /> : null;
}
