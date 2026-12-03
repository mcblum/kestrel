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
  const source = useApp(s => s.sessionsById.get(row.sessionId) ?? s.workspace?.archived.sessions.find(session => session.id === row.sessionId));
  const project = useApp(s => s.workspace?.projects.find(p => p.id === row.projectId));
  const sourceFolder = project?.folders.find(folder => folder.id === source?.startedFolderId);
  const [chosenFolder, setChosenFolder] = useState('');
  const folderId = sourceFolder?.id ?? chosenFolder;
  const needsFolder = Boolean(project?.folders.length && !sourceFolder);
  const [typed, setTyped] = useState(asking ? '' : text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function send() {
    if (!typed.trim() || (needsFolder && !folderId)) return;
    setBusy(true);
    setError('');
    try {
      await startFromItem(action.kind, row, action.item, typed, folderId || null);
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
    {needsFolder && <label>Project folder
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
