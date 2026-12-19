import { useEffect, useRef, useState } from 'react';
import { ListChecks, MessageCircleQuestion } from 'lucide-react';
import { itemDraft, type FollowupRow } from '@kestrel/server/followups';
import { switchAgent } from '@kestrel/server/model-picker';
import type { Controls } from '@kestrel/agent-contract/shared/tabs';
import { startingControls, tabActions, tabsView } from '../tabsStore.ts';
import { useAgentStatus } from '../components/useAgents.ts';
import { DialogShell } from '../components/DialogShell.tsx';
import { NewSessionComposer } from '../components/NewSessionTab.tsx';
import { draftFiles } from '../components/attachments/draftStore.ts';
import { openSession } from '../route.ts';
import { useApp } from '../store.ts';
import { linkItemLaunch, registerItemLaunch } from './actions.ts';

export interface ItemAction {
  kind: 'start' | 'ask';
  item: number;
}

export function ItemDialog({ row: latest, action, onClose }: { row: FollowupRow; action: ItemAction; onClose: () => void }) {
  const [row] = useState(latest);
  const entry = row.items[action.item];
  const launchKey = useRef(entry?.launchKey);
  const asking = action.kind === 'ask';
  const available = useAgentStatus(!row.sessionId)?.available;
  const source = useApp(s => row.sessionId ? s.sessionsById.get(row.sessionId) ?? s.workspace?.archived.sessions.find(session => session.id === row.sessionId) : null);
  const projectId = useApp(s => s.workspace?.projects.some(project => project.id === row.projectId)) ? row.projectId : null;
  const [controls, setControls] = useState<Controls>(() => {
    const tabs = tabsView();
    const preferred = startingControls(tabs);
    const agent = source?.agent ?? (available?.includes(preferred.agent) ? preferred.agent : available?.[0]) ?? preferred.agent;
    return {
      ...switchAgent(preferred, agent, tabs.remembered),
      projectId,
      folderId: source?.startedIn === projectId ? source?.startedFolderId ?? undefined : undefined,
      groupId: null,
      permission: 'auto',
    };
  });
  const [draftKey] = useState(() => `followup:${crypto.randomUUID()}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => draftFiles.discard(draftKey), [draftKey]);

  async function beforeCreate() {
    setError('');
    if (!entry) throw new Error('That item was removed.');
    if (!asking) {
      launchKey.current ??= crypto.randomUUID();
      await registerItemLaunch(row, action.item, launchKey.current);
    }
  }

  return <DialogShell className="fu-composer-dialog"
    icon={asking ? <MessageCircleQuestion size={20} aria-hidden /> : <ListChecks size={20} aria-hidden />}
    eyebrow={row.title} title={asking ? 'Ask about this item' : 'Start a session'} busy={busy} onClose={onClose}>
    <NewSessionComposer controls={controls} onChange={setControls} draftKey={draftKey}
      initialText={itemDraft(row, action.item)}
      label={asking ? 'Question about this item' : undefined}
      placeholder={asking ? 'What would you like to know?' : 'Describe your task…'}
      submitLabel={asking ? 'Ask in a new session (Enter)' : undefined}
      onBusy={setBusy} onError={setError} beforeCreate={beforeCreate}
      onCreated={async id => {
        if (!asking && launchKey.current) await linkItemLaunch(row, launchKey.current, id, entry?.launchedSessionId ?? null);
        onClose();
        // Not in the pushed workspace yet: without this its tab is pruned as a missing session and Overview shows.
        tabActions.expect(id);
        openSession(id);
      }} />
    {error && <p className="field-error" role="alert">{error}</p>}
  </DialogShell>;
}
