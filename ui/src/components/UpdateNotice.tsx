import { opener, openView } from '../route.ts';
// "Restart to update · Kestrel <ver> is ready": a small toast at the foot of the sidebar, directly
// above Settings, as Shrike and Vireo show theirs. Shown once the packaged app has downloaded an
// update (app/updater.mjs). The manual Restart button waits while a session on this
// computer is working (`workingHere`, shared/quit-check.ts), so an update never cuts an agent off
// mid-turn. A session on another computer of the account is not stopped by restarting here, so it
// never holds Restart up. Dismissing it only hides it until the
// next launch; the update is also installed when Kestrel quits. With the sidebar hidden the same
// toast floats at the window's bottom-left, lifted above the message box when they would meet.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PanelsTopLeft, RefreshCw, Sparkles, X } from 'lucide-react';
import { workingHere } from '@kestrel/server/quit-check';
import { releaseOf } from '@kestrel/server/whats-new';
import type { UpdateState } from '../store.ts';
import { act, setApp, useApp } from '../store.ts';
import { awaitingRelaunch, cliAction, cliNames, useCliUpdates } from '../cliUpdates.ts';
import { useTabs } from '../tabsStore.ts';
import { applyPlacement } from './usePopupPlacement.ts';

const updateShell = typeof window === 'undefined' ? undefined : window.kestrelShell;
if (updateShell?.onUpdate && updateShell.updateState) {
  let pushed = false;
  updateShell.onUpdate((appUpdate) => {
    pushed = true;
    setApp({ appUpdate });
  });
  void updateShell.updateState().then((appUpdate) => {
    if (!pushed) setApp({ appUpdate });
  }).catch(() => undefined);
}

export function useUpdateState(): UpdateState | null {
  return useApp((state) => state.appUpdate);
}

// Dismissals outlive the toast itself: hiding the sidebar moves the toast, and it
// must not come back from a dismissal by moving.
let dismissedNotices: ReadonlySet<string> = new Set();
const dismissListeners = new Set<() => void>();
const dismiss = (key: string) => {
  dismissedNotices = new Set([...dismissedNotices, key]);
  dismissListeners.forEach((l) => l());
};
const subscribeDismissed = (l: () => void) => (dismissListeners.add(l), () => void dismissListeners.delete(l));
const useDismissed = () => useSyncExternalStore(subscribeDismissed, () => dismissedNotices);

const waitingText = (working: number) => `Waits for ${working === 1 ? 'a working session' : `${working} working sessions`}`;

/** `floating`: the sidebar is hidden, so the toast sits at the window's bottom-left instead. */
export function UpdateNotice({ floating = false }: { floating?: boolean }) {
  const update = useUpdateState();
  const { value } = useCliUpdates();
  const view = value.state === 'ready' ? value.value : undefined;
  const awaiting = awaitingRelaunch(view);
  const working = useApp((s) => (s.workspace ? workingHere(s.workspace.sessions).length : 0));
  const dismissed = useDismissed();
  // The notes of the release being installed, when this copy already carries them (a beta of the same release).
  const notesRelease = update?.version ? releaseOf(update.version) : null;
  const hasNotes = useApp((s) => notesRelease !== null && (s.whatsNew?.releases.some((r) => r.release === notesRelease) ?? false));
  const [restarting, setRestarting] = useState<string>();
  const [restartFailed, setRestartFailed] = useState<string>();
  const host = useRef<HTMLDivElement>(null);
  const appKey = update?.status === 'ready' && update.version ? `app:${update.version}` : undefined;
  const cliKey = awaiting.length ? `cli:${awaiting.map(({ agent, receipt }) => `${agent}:${receipt?.at}`).join(',')}` : undefined;
  const appReady = !!appKey && !dismissed.has(appKey);
  const restartKey = appReady ? appKey : cliKey && !dismissed.has(cliKey) ? cliKey : undefined;
  const modelChanges = view?.modelChanges ?? [];
  useClearOfComposer(host, floating && (!!restartKey || modelChanges.length > 0));
  const className = `update-toast${floating ? ' floating' : ''}`;
  if (!restartKey) {
    if (!modelChanges.length) return null;
    const added = modelChanges.flatMap(({ agent, added }) => added.length ? [`${cliNames[agent]} added ${added.join(', ')}`] : []);
    const removed = modelChanges.flatMap(({ agent, removed }) => removed.length ? [`${cliNames[agent]} removed ${removed.join(', ')}`] : []);
    const title = added.length && removed.length ? 'Models added and removed' : added.length ? 'New models available' : 'Models removed';
    const detail = [...added, ...removed].join(' · ');
    const clearModels = (action: 'models-seen' | 'acknowledge') =>
      void act(() => Promise.all(modelChanges.map(({ agent }) => cliAction(action, agent))));
    const openModels = (newTab: boolean) => {
      openView({ kind: 'settings', section: 'presets' }, newTab);
      clearModels('acknowledge');
    };
    return (
      <div ref={host} className={`${className} whole-hover`} role="status">
        <button type="button" className="update-restart" title={`${detail}. Open Models & roles.`} {...opener(openModels)}>
          <PanelsTopLeft aria-hidden />
          <span className="update-lines">
            <span className="update-action">{title}</span>
            <span className="update-detail">{detail}</span>
          </span>
        </button>
        <button type="button" className="update-dismiss" aria-label="Dismiss model changes" onClick={() => clearModels('models-seen')}>
          <X aria-hidden />
        </button>
      </div>
    );
  }

  const restart = async () => {
    setRestarting(restartKey);
    setRestartFailed(undefined);
    try {
      const shell = window.kestrelShell;
      const ok = appReady ? await shell?.restartToUpdate?.(!!cliKey) : await shell?.relaunchForCli?.();
      if (ok) return;
    } catch {
      // The shell can refuse the restart if work started after the notice was drawn.
    }
    setRestarting(undefined);
    setRestartFailed(restartKey);
  };
  const waiting = working > 0 ? waitingText(working) : cliKey ? view?.relaunchBlocked : undefined;
  const installed = awaiting.map(({ agent, receipt }) => `${cliNames[agent]} ${receipt?.to}`).join(', ');
  const ready = [appReady ? `Kestrel ${update?.version} is ready` : '', installed ? `${installed} installed` : ''].filter(Boolean).join(' · ');
  const detail = waiting ?? (restartFailed === restartKey ? 'Could not restart. Try again.' : ready);
  return (
    <div ref={host} className={className} role="status">
      <button type="button" className="update-restart" disabled={!!waiting || restarting === restartKey} title={waiting ? `${ready}. ${waiting}` : `${ready}. Restart Kestrel to update.`} onClick={() => void restart()}>
        <RefreshCw aria-hidden />
        <span className="update-lines">
          <span className="update-action">{restarting === restartKey ? 'Restarting…' : 'Restart to update'}</span>
          <span className="update-detail">{detail}</span>
        </span>
      </button>
      {appReady && hasNotes && (
        <button type="button" className="update-dismiss" aria-label="What’s new" title={`What’s new in Kestrel ${notesRelease}`} {...opener(newTab => openView({ kind: 'whats-new', release: notesRelease! }, newTab))}>
          <Sparkles aria-hidden />
        </button>
      )}
      <button type="button" className="update-dismiss" aria-label="Not now" title={appReady ? 'Not now: it installs when you quit' : 'Not now: the CLI loads the next time Kestrel opens'} onClick={() => dismiss(restartKey)}>
        <X aria-hidden />
      </button>
    </div>
  );
}

const EDGE = 12;
const GAP = 8;

/**
 * Keeps the floating toast clear of the message box: at the bottom-left corner while the box is
 * further right, else just above the box, and inside the window either way (a tall box in a short
 * window). Follows the window, the box's own size, and the tab.
 */
function useClearOfComposer(host: React.RefObject<HTMLDivElement | null>, active: boolean) {
  const tab = useTabs((v) => v.state.activeId);
  useLayoutEffect(() => {
    const el = host.current;
    if (!active || !el) return;
    const box = document.querySelector<HTMLElement>('.composer-wrap');
    const place = () => {
      const r = box?.getBoundingClientRect();
      const meets = r !== undefined && r.width > 0 && r.left < EDGE + el.offsetWidth + GAP;
      // Hung above a point at the left edge: the box's top, or the window's bottom corner.
      const y = meets ? r.top : window.innerHeight - EDGE + GAP;
      applyPlacement(el, { anchor: { left: EDGE, right: EDGE, top: y, bottom: y }, side: 'above', gap: GAP, margin: EDGE });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    if (box) observer.observe(box);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [host, active, tab]);
}
