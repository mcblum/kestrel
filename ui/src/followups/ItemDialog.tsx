import { startingControls, useTabs } from '../tabsStore.ts';
import { useAgentStatus } from '../components/useAgents.ts';
// Start session / Ask a question from one item of the pinned followup (design/bearings-followups/): a new session in
// the followup's project, with the source session's agent, told which followup and session the item came from
// (`itemPrompt`). Start session begins with the item's words to edit; Ask a question begins empty.
import { useState } from 'react';
import { CornerDownLeft, MessageCircleQuestion, Play } from 'lucide-react';
import type { FollowupRow } from '@kestrel/server/followups';
import { DialogShell } from '../components/DialogShell.tsx';
import { messageFor, useApp } from '../store.ts';
import { startFromItem } from './actions.ts';

export interface ItemAction {
  kind: 'start' | 'ask';
  item: number;
}

export function ItemDialog({ row, action, onClose }: { row: FollowupRow; action: ItemAction; onClose: () => void }) {
  const text = row.items[action.item]?.text ?? '';
  const asking = action.kind === 'ask';
  const available = useAgentStatus(!row.sessionId)?.available;
  const preferred = useTabs(tabs => startingControls(tabs).agent);
  const availableAgent = available?.includes(preferred) ? preferred : available?.[0];
  const source = useApp(s => row.sessionId ? s.sessionsById.get(row.sessionId) ?? s.workspace?.archived.sessions.find(session => session.id === row.sessionId) : null);
  const projects = useApp(s => s.workspace?.projects);
  const [chosenProject, setChosenProject] = useState(row.projectId);
  const projectId = row.sessionId ? row.projectId : chosenProject;
  const project = projects?.find(p => p.id === projectId);
  const sourceFolder = project?.folders.find(folder => folder.id === source?.startedFolderId);
  const [chosenFolder, setChosenFolder] = useState('');
  const folderId = sourceFolder?.id ?? (project?.folders.length === 1 ? project.folders[0]!.id : chosenFolder);
  const needsFolder = Boolean(project && project.folders.length > 1 && !sourceFolder);
  const [typed, setTyped] = useState(asking ? '' : text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function send() {
    if (busy || !typed.trim() || (needsFolder && !folderId)) return;
    setBusy(true);
    setError('');
    try {
      await startFromItem(action.kind, row, action.item, typed, { projectId, folderId: folderId || null }, availableAgent);
      onClose();
    } catch (failure) {
      setError(messageFor(failure));
      setBusy(false);
    }
  }
  const actions = <button type="button" className="pr-merge-confirm" disabled={busy || !typed.trim() || (needsFolder && !folderId)} onClick={() => void send()}>
    <CornerDownLeft size={15} aria-hidden />{asking ? 'Ask in a new session' : 'Start session'}
  </button>;
  return <DialogShell icon={asking ? <MessageCircleQuestion size={20} aria-hidden /> : <Play size={20} aria-hidden />} eyebrow={row.title}
    title={asking ? 'Ask about this item' : 'Start a session'} busy={busy} onClose={onClose} actions={actions}>
    <p className="pr-merge-title">{text}</p>
    {!row.sessionId && <label className="form-field">Project
      <select className="form-control" value={chosenProject ?? ''} disabled={busy} onChange={event => {
        setChosenProject(event.target.value || null);
        setChosenFolder('');
      }}>
        <option value="">No project (read-only)</option>
        {projects?.filter(p => !p.away).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>}
    {needsFolder && <label className="form-field">Project folder
      <select value={chosenFolder} disabled={busy} onChange={event => setChosenFolder(event.target.value)}>
        <option value="">Choose a folder</option>
        {project?.folders.map(folder => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
      </select>
    </label>}
    <textarea className="fu-prompt" aria-label="Message" autoFocus value={typed} disabled={busy}
      placeholder={asking ? 'What would you like to know?' : 'What should the session do?'}
      onChange={(e) => setTyped(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
    {error && <p className="field-error" role="alert">{error}</p>}
  </DialogShell>;
}
