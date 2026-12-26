import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FollowupItems, FollowupProgress, ProjectName } from './FollowupCard.tsx';
import { FOLLOWUP_DESCRIPTION_MAX, type FollowupRow } from '@kestrel/factories';
import { messageFor, NEW_FOLLOWUP, setEditingFollowup, useApp } from '../store.ts';
import { useHereProjects } from '../awayProjects.ts';
import { ProjectPicker } from '../components/ProjectPicker.tsx';
import { DialogShell } from '../components/DialogShell.tsx';
import { Undo2 } from 'lucide-react';
import { editFollowup, saveNewFollowup } from './actions.ts';

/** `slot`: the line's place in this editor, for focus and for the item it came from; not the item's own `key`. */
type DraftItem = { slot: number; text: string; checked: boolean; depth: number };

/** The project of a followup written by hand. One it has from another computer, or archived, is listed too, so it is named. */
function ProjectField({ value, current, busy, onSelect }: { value: string | null; current: string | null; busy: boolean; onSelect: (id: string | null) => void }) {
  const here = useHereProjects();
  const kept = useApp(s => current ? s.workspace?.projects.find(p => p.id === current) ?? s.workspace?.archived.projects.find(p => p.id === current) : undefined);
  const projects = kept && !here.includes(kept) ? [...here, kept] : here;
  return <fieldset className="fu-edit-project" title="Project" disabled={busy}><ProjectPicker value={value} onSelect={onSelect} projects={projects} /></fieldset>;
}

export function Editor({ row: latest, header }: { row: FollowupRow; header: (close: () => void, busy: boolean) => ReactNode }) {
  const [row] = useState(latest);
  const creating = row.id === NEW_FOLLOWUP;
  // A reply's followup is its session's project's, a run keeps the project it started with, and one a workflow keeps is
  // in the project its results come from (followups/service.ts).
  const choosesProject = row.sessionId === null && !row.runSessionId && !row.source;
  const close = () => setEditingFollowup(null);
  const [projectId, setProjectId] = useState(row.projectId);
  const [title, setTitle] = useState(row.title);
  const [description, setDescription] = useState(row.description ?? '');
  const [items, setItems] = useState<DraftItem[]>(() => row.items.map((item, slot) => ({ text: item.text, checked: item.checked, slot, depth: item.depth ?? 0 })));
  const nextSlot = useRef(items.length);
  const list = useRef<HTMLDivElement>(null);
  const focus = useRef<{ slot: number; caret: number } | null>(creating ? null : { slot: 0, caret: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  function cancel() {
    if (busy) return;
    const changed = projectId !== row.projectId || title !== row.title || description !== (row.description ?? '') || items.length !== row.items.length || items.some((item, index) => {
      const initial = row.items[index]!;
      return item.text !== initial.text || item.checked !== initial.checked || item.depth !== (initial.depth ?? 0);
    });
    if (changed) setDiscard(true);
    else close();
  }
  useLayoutEffect(() => {
    if (!focus.current) return;
    const { slot, caret } = focus.current;
    const input = list.current?.querySelector<HTMLTextAreaElement>(`[data-slot="${slot}"]`);
    input?.focus();
    input?.setSelectionRange(caret, caret);
    focus.current = null;
  }, [items]);
  async function save() {
    if (busy) return;
    if (!title.trim() || !items.some(item => item.text.trim())) {
      setError('Enter a title and at least one todo.');
      return;
    }
    // An empty last line is a place to keep typing. Other empty items may have children.
    const saved = [...items];
    while (saved.length && !saved.at(-1)!.text.trim()) saved.pop();
    if (saved.some(item => !item.text.trim())) {
      setError('Fill in the empty todo or delete its line.');
      return;
    }
    setBusy(true);
    try {
      const checklist = { title, description, items: saved.map(({ text, depth, checked }) => ({ text, depth, checked })) };
      if (creating) await saveNewFollowup(checklist, projectId);
      else await editFollowup(row.sessionId, row.turn, { title: row.title, description: row.description, items: row.items }, checklist, saved.map(({ slot }) => slot < row.items.length ? slot : null), projectId === row.projectId ? undefined : projectId);
      close();
    } catch (failure) {
      setError(messageFor(failure));
      setBusy(false);
    }
  }
  function keys(e: KeyboardEvent<HTMLTextAreaElement>, i: number) {
    if (e.nativeEvent.isComposing) return;
    const item = items[i]!;
    const input = e.currentTarget;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const atStart = start === 0 && end === 0;
    const erase = e.key === 'Backspace' || e.key === 'Delete';
    let stop = i + 1;
    while (stop < items.length && items[stop]!.depth > item.depth) stop++;
    const branch = items.slice(i, stop);
    const before = items.slice(0, i);
    const after = items.slice(stop);
    const changeDepth = (delta: number) => branch.map(entry => ({ ...entry, depth: entry.depth + delta }));
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      if (i && items[i - 1]!.depth >= item.depth) {
        focus.current = { slot: item.slot, caret: start };
        setItems([...before, ...changeDepth(1), ...after]);
      }
    } else if (item.depth && ((e.key === 'Tab' && e.shiftKey) || (atStart && !e.shiftKey && e.metaKey && e.key === 'ArrowLeft') || (erase && atStart && item.text))) {
      e.preventDefault();
      // Place the branch after its old parent's other children.
      const boundary = after.findIndex(entry => entry.depth < item.depth);
      const split = boundary < 0 ? after.length : boundary;
      focus.current = { slot: item.slot, caret: start };
      setItems([...before, ...after.slice(0, split), ...changeDepth(-1), ...after.slice(split)]);
    } else if (erase && !item.text && items.length > 1) {
      e.preventDefault();
      const target = items[i - 1] ?? items[i + 1]!;
      focus.current = { slot: target.slot, caret: i ? target.text.length : 0 };
      setItems([...before, ...changeDepth(-1).slice(1), ...after]);
    } else if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      const sibling = { slot: nextSlot.current++, depth: items[i + 1] && items[i + 1]!.depth > item.depth ? item.depth + 1 : item.depth, text: item.text.slice(end), checked: false };
      focus.current = { slot: sibling.slot, caret: 0 };
      setItems([...before, { ...item, text: item.text.slice(0, start) }, sibling, ...items.slice(i + 1)]);
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      let target = e.key === 'ArrowUp' ? i - 1 : stop;
      if (e.key === 'ArrowUp') while (target >= 0 && items[target]!.depth > item.depth) target--;
      if (items[target]?.depth !== item.depth) return;
      focus.current = { slot: item.slot, caret: start };
      if (target < i) setItems([...items.slice(0, target), ...branch, ...items.slice(target, i), ...after]);
      else {
        target++;
        while (target < items.length && items[target]!.depth > item.depth) target++;
        setItems([...before, ...items.slice(stop, target), ...branch, ...items.slice(target)]);
      }
    }
  }
  return <>
    {header(cancel, busy)}
    <section className="fu-railbody"><fieldset className="fu-editor" disabled={busy} aria-label="Edit followup"
    onKeyDown={e => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void save(); }
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    }}>
    <h2><textarea className="fu-edit-title" rows={1} aria-label="Followup title" placeholder="Followup title" autoFocus={creating} value={title} maxLength={100}
      onChange={e => setTitle(e.target.value)} /></h2>
    {/* Where the followup shows its project when it is not being edited. A new one's is in the foot (Matt, 2026-12-06). */}
    {!creating && (choosesProject ? <ProjectField value={projectId} current={row.projectId} busy={busy} onSelect={setProjectId} />
      : <small className="rc-sub"><ProjectName projectId={row.projectId} /></small>)}
    <label className="fu-description-editor">Description
      <textarea rows={2} value={description} maxLength={FOLLOWUP_DESCRIPTION_MAX}
        placeholder="What is this checklist for?" onChange={e => setDescription(e.target.value)} />
    </label>
    <FollowupProgress followup={{ title, items }} />
    <div ref={list}><FollowupItems followup={{ title, items }} where={null} className="fu-items fu-pin-items"
      trailing={() => <span className="fu-menu-space" aria-hidden />}
      editing={{
        check: (index, checked) => setItems(items.map((item, i) => i === index ? { ...item, checked } : item)),
        text: index => <textarea data-slot={items[index]!.slot} rows={1} aria-label={`Todo ${index + 1}`} maxLength={500}
          value={items[index]!.text} placeholder="New todo"
          onChange={e => setItems(items.map((item, i) => i === index ? { ...item, text: e.target.value } : item))}
          onKeyDown={e => keys(e, index)} />,
      }} /></div>
    </fieldset></section>
    <footer className="fu-origin fu-edit-footer">
      {error && <p role="alert" className="field-error">{error}</p>}
      <div>{creating && <ProjectField value={projectId} current={null} busy={busy} onSelect={setProjectId} />}
        <button type="button" className="secondary-button small" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" className="primary-button small" disabled={busy} onClick={() => void save()}>Save</button></div>
    </footer>
    {discard && <DialogShell icon={<Undo2 size={20} />} eyebrow="Followup" title="Discard your changes?"
      busy={false} danger closeLabel="Keep editing" onClose={() => setDiscard(false)}
      actions={<button type="button" className="pr-merge-confirm" onClick={close}>Discard changes</button>}>
      <p className="pr-merge-title">{creating ? 'Your new followup hasn’t been saved.' : `Your edits to “${row.title}” haven’t been saved.`}</p>
    </DialogShell>}
  </>;
}
