// The Followups tab with a question's sidebar beside its lists, in the tools column a session's sidebars use
// (docs/designs/followup-decisions.md, "The sidebar"). Which one is open is remembered. There is no message box beside
// it, so what it concludes stays in it: the user chooses in the list.
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { NO_PANES } from '@kestrel/agent-contract/sidebar';
import { AsidePane } from '../components/AsidePane.tsx';
import { focusAtEnd } from '../components/messageInputDom.ts';
import { PaneArea } from '../components/PaneArea.tsx';
import type { PaneState } from '../paneState.ts';
import { useApp } from '../store.ts';
import { DiscussionContext, useDiscussion, type DiscussionHost } from './discussion.ts';

const SCOPE = 'followup-questions';
/** The pane draws its message box a moment after it opens, once the new sidebar's row arrives. */
const FRAMES_TO_WAIT = 120;

function focusBox(root: Element | null, frames = FRAMES_TO_WAIT): number {
  return requestAnimationFrame(() => {
    const box = root?.querySelector<HTMLElement>('.aside-pane .composer-input');
    if (box) focusAtEnd(box);
    else if (frames > 0) focusBox(root, frames - 1);
  });
}

export function DiscussionPane({ shown, children }: { /** The tab with the lists is the one shown. */ shown: boolean; children: ReactNode }) {
  const { host, close } = useDiscussion();
  const mark = useRef<HTMLSpanElement>(null);
  /** The lists and the pane beside them. */
  const area = () => mark.current?.closest('.pane-layout') ?? null;
  const { open } = host;
  // The sidebar's parent, a session or the followup itself, by the row or, once that was made again, by its key.
  const owner = useApp((s) => open && ((s.sessionsById.get(open.asideId) ?? s.workspace?.sessions.find((x) => x.aside?.key === open.asideKey))?.aside?.sessionId ?? null));
  // One opened now is awaited; one remembered that is gone since is closed.
  const asked = useRef(false);
  const loaded = useApp((s) => s.workspace !== null);
  useEffect(() => { if (open && loaded && owner === null && !asked.current) close(); }, [open, loaded, owner, close]);
  const opened = useRef<HTMLElement | null>(null);
  const lists = useMemo((): DiscussionHost => ({ open: shown ? host.open : null, show: (id, key) => {
    asked.current = true;
    opened.current = document.activeElement?.closest<HTMLElement>('[data-decision]') ?? null;
    host.show(id, key);
    focusBox(area());
  } }), [host, shown]);
  const leave = () => {
    const from = opened.current;
    const question = open && area()?.querySelector<HTMLElement>('.finding-aside[aria-pressed="true"]')?.closest<HTMLElement>('[data-decision]');
    close();
    // The link is pressed, and so off, until the pane is closed.
    requestAnimationFrame(() => (question || from)?.querySelector<HTMLElement>('.finding-aside')?.focus());
  };
  const isOpen = shown && open !== null;
  const state = useMemo((): PaneState => ({ open: { ...NO_PANES, aside: isOpen }, agentId: null, commandId: null, asideId: null, asideKey: null, report: null }), [isOpen]);
  return <DiscussionContext.Provider value={lists}>
    <PaneArea scopeKey={SCOPE} state={state} mainLabel="Bearings" main={<>{children}<span hidden ref={mark} /></>} onClosePane={leave}
      aside={open && <AsidePane sessionId={owner ?? ''} asideId={open.asideId} asideKey={open.asideKey} onShow={(id, key) => host.show(id, key ?? open.asideKey)} onClose={leave} />} />
  </DiscussionContext.Provider>;
}
