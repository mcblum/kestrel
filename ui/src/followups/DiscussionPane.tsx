// A question's sidebar in the tools column at the workspace's right edge, so just left of the pinned followup
// (docs/designs/followup-decisions.md, "The sidebar"; design/followup-options). The window is its host, over every page and
// session: a session's own sidebar stays in the session's own column. It shows while its question's list does, pinned
// or on the Followups tab, and which one is open is remembered. There is no message box beside it, so what it
// concludes stays in it: the user chooses in the list.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { NO_PANES } from '@kestrel/agent-contract/sidebar';
import { AsidePane } from '../components/AsidePane.tsx';
import { focusAtEnd } from '../components/messageInputDom.ts';
import { PaneArea } from '../components/PaneArea.tsx';
import type { PaneState } from '../paneState.ts';
import { reportColumn, WINDOW_PANES } from '../sidebarRail.ts';
import { useApp } from '../store.ts';
import { DiscussionContext, useDiscussion, useListsShown, type Discussion, type DiscussionHost } from './discussion.ts';

/** The pane draws its message box a moment after it opens, once the new sidebar's row arrives. */
const FRAMES_TO_WAIT = 120;

function focusBox(area: () => Element | null, frames = FRAMES_TO_WAIT): number {
  return requestAnimationFrame(() => {
    // Its own column's: the page beside it may be a session with a sidebar of its own.
    const box = area()?.querySelector<HTMLElement>(':scope > .pane-columns .aside-pane .composer-input');
    if (box) focusAtEnd(box);
    else if (frames > 0) focusBox(area, frames - 1);
  });
}

/** Where the focus goes back to when the link it came from is gone: the same question's link, else the question on show. */
const PRESSED = '.finding-aside[aria-pressed="true"]';
const linkNow = () => document.querySelector<HTMLElement>(`.fu-pinned ${PRESSED}`) ?? document.querySelector<HTMLElement>(`.fu-wall ${PRESSED}`);
const questionNow = () => document.querySelector<HTMLElement>('.fu-pinned [data-decision] :is(.finding-aside, input)');

interface Pane {
  open: Discussion | null;
  owner: string | null;
  mark: RefObject<HTMLSpanElement | null>;
  follow: (id: string, key?: string | null) => void;
  leave: () => void;
}
const PaneContext = createContext<Pane | null>(null);

/** Around the workspace and the pinned column: lets a question in either open its sidebar. */
export function DiscussionProvider({ children }: { children: ReactNode }) {
  const { kept, keep, close } = useDiscussion();
  const onTab = useListsShown();
  const pinned = useApp((s) => {
    const id = s.editingFollowup ?? s.followupShown;
    return id !== null && s.followups?.rows.some((row) => row.id === id) ? id : null;
  });
  const open = kept && (onTab || (kept.list !== null && kept.list === pinned)) ? kept : null;
  const mark = useRef<HTMLSpanElement>(null);
  // The sidebar's parent, a session or the followup itself, by the row or, once that was made again, by its key.
  const owner = useApp((s) => open && ((s.sessionsById.get(open.asideId) ?? s.workspace?.sessions.find((x) => x.aside?.key === open.asideKey))?.aside?.sessionId ?? null));
  // One opened now is awaited; one remembered that is gone since is closed.
  const asked = useRef(false);
  const loaded = useApp((s) => s.workspace !== null);
  useEffect(() => { if (open && loaded && owner === null && !asked.current) close(); }, [open, loaded, owner, close]);
  const opened = useRef<HTMLElement | null>(null);
  const host = useMemo((): DiscussionHost => ({ open, show: (discussion, from) => {
    asked.current = true;
    opened.current = from;
    keep(discussion);
    focusBox(() => mark.current?.closest('.pane-layout') ?? null);
  } }), [open, keep]);
  const leave = useCallback(() => {
    const from = opened.current;
    const link = linkNow();
    opened.current = null;
    close();
    // The link is pressed, and so off, until the pane is closed.
    requestAnimationFrame(() => (from?.isConnected ? from : link ?? questionNow())?.focus());
  }, [close]);
  const pane = useMemo((): Pane => ({ open, owner, mark, leave, follow: (id, key) => { if (open) keep({ ...open, asideId: id, asideKey: key ?? open.asideKey }); } }), [open, owner, leave, keep]);
  return <DiscussionContext.Provider value={host}><PaneContext.Provider value={pane}>{children}</PaneContext.Provider></DiscussionContext.Provider>;
}

/** The workspace, with the sidebar beside it while one is open. `column` is the kept width of the window's right column, 0 without one. */
export function DiscussionArea({ column, children }: { column: number; children: ReactNode }) {
  const { open, owner, mark, follow, leave } = useContext(PaneContext)!;
  const isOpen = open !== null;
  // With both there, a narrow window draws the app's sidebar as its rail sooner; then the column gives way (useRightColumnWidth).
  useEffect(() => {
    reportColumn(isOpen ? column : 0);
    return () => reportColumn(0);
  }, [isOpen, column]);
  const state = useMemo((): PaneState => ({ open: { ...NO_PANES, aside: isOpen }, agentId: null, commandId: null, asideId: null, asideKey: null, report: null }), [isOpen]);
  return <PaneArea scopeKey={WINDOW_PANES} state={state} mainLabel="Open pages" main={<>{children}<span hidden ref={mark} /></>} onClosePane={leave}
    aside={open && <AsidePane sessionId={owner ?? ''} asideId={open.asideId} asideKey={open.asideKey} onShow={follow} onClose={leave} />} />;
}
