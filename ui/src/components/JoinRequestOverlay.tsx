// A device asking to join the account, drawn over whatever page is open (issue 72): the same card Settings →
// Connections draws (JoinRequestCard.tsx), floating at the top of the main canvas, never a side panel and never a
// change of page. It can be put aside (its Put aside button, or Escape inside it), which is this window's view state only:
// the request stays in Settings → Connections. It goes by itself when the request is answered on another device,
// withdrawn or runs out, because it is drawn from the store's `connect` slice, which the server pushes. On the
// Connections page the page's own card is enough, so nothing floats there.
import { useEffect, useRef } from 'react';
import type { ConnectJoinRequest } from '@kestrel/agent-contract/shared/connect';
import type { Route } from '../route.ts';
import { joinOverlay, usePutAside } from '../joinOverlay.ts';
import { useApp } from '../store.ts';
import { StorageReminder } from './StorageReminder.tsx';
import { JoinRequestCard } from './JoinRequestCard.tsx';

const NONE: readonly ConnectJoinRequest[] = [];

/** Whether the page in front is Settings → Connections, which draws the requests itself. */
const onConnections = (route: Route | null): boolean => route?.view.kind === 'settings' && route.view.section === 'connections';

function Floating({ request, minimized }: { request: ConnectJoinRequest; minimized: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = `join-overlay-${request.id}`;
  // Reachable from the keyboard without taking it from someone typing: focused when it comes only if nothing else is.
  useEffect(() => {
    if (document.activeElement === document.body || document.activeElement === null) ref.current?.focus();
  }, [request.id]);
  return (
    <div
      ref={ref}
      className="join-request-float"
      role="dialog"
      aria-modal="false"
      aria-label={`Device request from ${request.name}`}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (!minimized) ref.current?.querySelector<HTMLButtonElement>('button:has([data-color="yellow"])')?.click();
      }}
    >
      <JoinRequestCard request={request} as="section" titleId={titleId} minimized={minimized} onMinimize={small => small ? joinOverlay.putAside(request.id) : joinOverlay.bringBack(request.id)} />
    </div>
  );
}

export function JoinRequestOverlay({ route }: { route: Route | null }) {
  const requests = useApp((s) => s.connect?.requests ?? NONE);
  const aside = usePutAside();
  const shown = onConnections(route) ? [] : requests;
  return (
    <div className="join-request-anchor">
      <div className="join-request-overlay" role="region" aria-label="Notifications">
        {shown.map((request) => (
          <Floating key={request.id} request={request} minimized={aside.has(request.id)} />
        ))}
        <StorageReminder onStorage={route?.view.kind === 'settings' && route.view.section === 'worktrees'} />
      </div>
    </div>
  );
}
