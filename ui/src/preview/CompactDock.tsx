// Production compact composer dock, for screenshots (design/compact-dock/). Not part of the app.
import '../styles/appearance.css';
import '../styles/prototype.css';
import '../styles/tokens.css';
import '../styles/app.css';
import '../styles/working-trace.css';
import '../styles/step-notes.css';
import '../styles/terminal-tabs.css';
import '../styles/browser-pane.css';
import '../styles/simulator-pane.css';
import '../styles/pane-layout.css';
import '../styles/queue-attention.css';
import '../styles/pictures.css';
import '../styles/approvals.css';
import '../styles/conversation-width.css';
import '../styles/conversation-list.css';
import '../styles/foot.css';
import '../styles/update-toast.css';
import '../styles/details.css';
import '../styles/pane-head.css';
import '../styles/commands.css';
import '../styles/organize.css';
import '../styles/session-connectors.css';
import '../styles/sidebar-rhythm.css';
import '../styles/sidebar-create.css';
import '../styles/sidebar-rows.css';
import '../styles/sidebar-rail.css';
import '../styles/row-request.css';
import '../styles/pull-request-group.css';
import '../styles/pull-requests-page.css';
import '../styles/review-requests.css';
import '../styles/asides.css';
import '../styles/inbox-list.css';
import '../styles/import.css';
import '../styles/tickets.css';
import '../styles/scrollbars.css';
import '../styles/crash.css';
import '../styles/project-folders.css';
import '../styles/form-page.css';
import '../styles/folder-batch.css';
import '../styles/suggestions.css';
import '../styles/sandbox-allow.css';
import '../styles/delegation-limits.css';
import '../styles/page-header.css';
import '../styles/project-page.css';
import '../styles/attachments.css';
import '../styles/turn-foot.css';
import '../styles/composer-box.css';
import '../styles/message-input.css';
import '../styles/slash-menu.css';
import '../styles/composer-controls.css';
import '../styles/background-tasks.css';
import '../styles/focus-ring.css';
import '../styles/settings.css';
import '../styles/setup-list.css';
import '../styles/colours.css';
import "../components/pr-workflow.css";
import { createRoot } from 'react-dom/client';
import { CircleHelp, ListChecks } from 'lucide-react';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { BackgroundTasks } from '../components/BackgroundTasks.tsx';
import { QueuedMessages } from '../components/QueuedMessages.tsx';
import { appStore, useApp } from '../store.ts';
import { saveCardMinimized } from '../cardMinimized.ts';

const params = new URLSearchParams(location.search);
document.documentElement.style.setProperty('color-scheme', params.get('theme') === 'dark' ? 'dark' : 'light', 'important');
saveCardMinimized(JSON.stringify(['background-tasks', 's2']), true);
const noop = () => {};

function Dock({ id, width }: { id: string; width: number }) {
  const queue = useApp(s => s.live.get(id)?.queue);
  return <div style={{ width, display: 'grid', gap: 7 }}>
    <InteractionCard title="Pull request workflow" minimized onMinimize={noop} onExit={noop}
      minimizedStatus={{ marker: <span className="pr-wf-mark waiting"><i /></span>, title: 'Pull request workflows', preview: 'DVS Upgrades · Adversarial review · Waiting for the author' }}>body</InteractionCard>
    <InteractionCard title="Needs you" minimized onMinimize={noop} onExit={noop}
      minimizedStatus={{ marker: <span className="account-attention-dot" />, title: 'Needs you', preview: 'Debounce cart recalculation' }}>body</InteractionCard>
    <InteractionCard title="Open a pull request for this branch?" minimized onMinimize={noop} onExit={noop}>body</InteractionCard>
    <InteractionCard title="Task list" icon={<ListChecks />} minimized onMinimize={noop} onExit={noop}>body</InteractionCard>
    <InteractionCard title="Task list" icon={<ListChecks />} minimized onMinimize={noop} onExit={noop} source={{ title: 'Checkout redesign', open: noop }}>body</InteractionCard>
    <InteractionCard title="Which database should the cache use?" icon={<CircleHelp />} attention minimized onMinimize={noop} onExit={noop}>body</InteractionCard>
    <BackgroundTasks sessionId={id} onOpenCommand={noop} />
    {queue && <QueuedMessages sessionId={id} queue={queue} running waiting={false} onEdit={noop} />}
  </div>;
}

appStore.get();
createRoot(document.getElementById('root')!).render(
  <div className="kestrel" style={{ background: 'var(--s-paper)', padding: 24, display: 'flex', gap: 32, alignItems: 'flex-start', minHeight: '100vh', boxSizing: 'border-box' }}>
    <Dock id="s1" width={760} />
    <div style={{ display: 'grid', gap: 24 }}>
      <Dock id="s1" width={360} />
      <div style={{ width: 360 }}><p style={{ margin: '0 0 6px', fontSize: 11, color: 'var(--s-muted)' }}>Running in the background, folded</p><BackgroundTasks sessionId="s2" onOpenCommand={noop} /></div>
    </div>
  </div>,
);
