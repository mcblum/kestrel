// A session's outputs (docs/designs/kestrel-artifacts.md, sections 7 and 10; the "session" drawing in design/artifacts/):
// what it and the sessions under it saved as artifacts, from the session bar, after the pane icons, only while there are
// any. Each opens the artifact in a tab of this session's strip. Asked again whenever an artifact card arrives here.
import { memo, useRef } from 'react';
import { Files } from 'lucide-react';
import type { SessionOutput } from '@kestrel/server/artifact-views';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { contextMenu } from '../menuState.ts';
import { openSessionArtifact } from '../sessionView.ts';
import { useApp } from '../store.ts';

const asOutputs = (raw: unknown): Sourced<SessionOutput[]> => {
  const outputs = raw && typeof raw === 'object' ? (raw as { outputs?: unknown }).outputs : null;
  return Array.isArray(outputs) ? ready(outputs as SessionOutput[]) : { state: 'unavailable', reason: 'Kestrel did not say what this session made.' };
};

export const OutputsButton = memo(function OutputsButton({ sessionId }: { sessionId: string }) {
  // How many artifact cards this conversation shows: a new one asks for the list again.
  const cards = useApp((s) => s.live.get(sessionId)?.messages.reduce((n, m) => n + (m.artifact || m.artifactReceipt ? 1 : 0), 0) ?? 0);
  const { value } = useResource(`/api/sessions/${encodeURIComponent(sessionId)}/outputs`, asOutputs, String(cards));
  const button = useRef<HTMLButtonElement>(null);
  const outputs = value.state === 'ready' ? value.value : [];
  if (outputs.length === 0) return null;
  const open = () => {
    if (!button.current) return;
    contextMenu.openFrom(button.current, outputs.map((o) => ({ id: o.artifactId, label: `${o.name} · Version ${o.version}` })), {
      onPick: (item) => {
        const picked = outputs.find((o) => o.artifactId === item.id);
        if (picked) openSessionArtifact(sessionId, picked.artifactId, picked.name);
      },
      returnFocus: button.current,
    });
  };
  const label = `Outputs · ${outputs.length}`;
  return (
    <button ref={button} type="button" className="bar-button outputs-trigger" aria-haspopup="menu" aria-label={label} title={label} onClick={open}>
      <Files aria-hidden />
    </button>
  );
});
